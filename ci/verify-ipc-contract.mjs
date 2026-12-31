/**
 * Contract guard between Node.js JSONL worker modules and PowerShell UI (LiveManualUi.ps1),
 * plus production budget template validity and L3 audio runtime wiring checks.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readLiveBudgetConfig } from '../integration/live/budget-guard.mjs';
import { readCoachBudgetConfig } from '../integration/coach/coach-budget-guard.mjs';

const root = resolve(import.meta.dirname, '..');
const read = rel => readFileSync(resolve(root, rel), 'utf8');

const ui = read('apps/desktop-windows-test/LiveManualUi.ps1');
const liveManual = read('integration/live-manual.mjs');
const desktopRequests = read('integration/capture/desktop-requests.mjs');
const audioTts = read('integration/live/audio-tts-service.mjs');
const liveControls = read('integration/live/live-controls.mjs');
const heartbeat = read('integration/live/heartbeat.mjs');

function collectEmittedTypes(source) {
  const types = new Set();
  for (const m of source.matchAll(/\bemit\(\s*\{\s*(?:schemaVersion\s*:\s*\d+\s*,\s*)?type\s*:\s*['"]([a-zA-Z0-9._-]+)['"]/g)) {
    types.add(m[1]);
  }
  return types;
}

const allEmitted = new Set([
  ...collectEmittedTypes(liveManual),
  ...collectEmittedTypes(desktopRequests),
  ...collectEmittedTypes(audioTts),
  ...collectEmittedTypes(liveControls),
  ...collectEmittedTypes(heartbeat)
]);

const missingInUi = [];
for (const evtType of allEmitted) {
  const escaped = evtType.replace(/\./g, '\\.');
  const eqRe = new RegExp(`\\$msg\\.type\\s*-eq\\s*'${escaped}'`);
  const inRe = new RegExp(`\\$msg\\.type\\s*-in\\s*@\\([^)]*'${escaped}'`);
  if (!eqRe.test(ui) && !inRe.test(ui)) {
    missingInUi.push(evtType);
  }
}

if (missingInUi.length > 0) {
  throw new Error(`IPC contract mismatch: worker event types missing in LiveManualUi.ps1: ${missingInUi.join(', ')}`);
}

if (/throw\s+['"]Unknown event/.test(ui)) {
  throw new Error('LiveManualUi.ps1 still throws fatal Unknown event on unrecognized worker JSONL frames');
}

if (!/createAudioTtsService/.test(liveManual) || !/createOpenAiTtsClient/.test(liveManual)) {
  throw new Error('L3 Audio TTS stack is not wired into integration/live-manual.mjs');
}

const rawNowOverride = process.env.FF_VERIFY_NOW_MS;
const nowMs = rawNowOverride && Number.isFinite(Number(rawNowOverride)) ? Number(rawNowOverride) : Date.now();
const todayUtc = new Date(nowMs).toISOString().slice(0, 10);

function daysUntilExpiry(validUntilIso) {
  const endMs = Date.parse(`${validUntilIso}T23:59:59.999Z`);
  return Math.floor((endMs - nowMs) / 86_400_000);
}

function warnIfExpiringSoon(label, validUntilIso) {
  const days = daysUntilExpiry(validUntilIso);
  if (days < 7) {
    const msg = `WARN: ${label} expires in ${Math.max(0, days)} day(s) (validUntil=${validUntilIso}) — renew pricing config before expiry.`;
    console.warn(msg);
    if (process.env.GITHUB_ACTIONS === 'true') {
      console.log(`::warning::${msg}`);
    }
  }
}

function verifyLiveBudgetFile(relPath, requiredModels) {
  const fullPath = resolve(root, relPath);
  const cfg = readLiveBudgetConfig(fullPath, nowMs);
  if (!cfg?.pricing?.modelId || !Array.isArray(cfg?.additionalPricing) || cfg.additionalPricing.length < 4) {
    throw new Error(`${relPath} is incomplete or expired`);
  }
  const allEntries = [cfg.pricing, ...cfg.additionalPricing];
  const byId = new Set(allEntries.map(e => e.modelId));
  for (const modelId of requiredModels) {
    if (!byId.has(modelId)) {
      throw new Error(`${relPath} missing required model pricing entry: ${modelId}`);
    }
  }
  const earliestValidUntil = allEntries.map(e => e.validUntil).sort()[0];
  warnIfExpiringSoon(relPath, earliestValidUntil);
  return { cfg, earliestValidUntil };
}

const requiredLiveModels = ['gpt-5.4-mini', 'gpt-5.4', 'gpt-4o-mini-tts'];
const prodCheck = verifyLiveBudgetFile('config/live-budget-default.json', requiredLiveModels);
const acceptanceCheck = verifyLiveBudgetFile('config/acceptance-budget-2026-12-23.json', requiredLiveModels);

const coachBudgetRel = 'config/coach-budget-2026-12-31.json';
const coachBudget = readCoachBudgetConfig(resolve(root, coachBudgetRel), { today: todayUtc });
warnIfExpiringSoon(coachBudgetRel, coachBudget.validUntil);

console.log(
  `IPC & production budget contract PASS: ${allEmitted.size} worker event types verified; L3 TTS wired; ` +
  `live-budget-default valid until ${prodCheck.earliestValidUntil}; ` +
  `acceptance-budget valid until ${acceptanceCheck.earliestValidUntil}; ` +
  `coach-budget valid until ${coachBudget.validUntil} (checked at ${todayUtc})`
);
