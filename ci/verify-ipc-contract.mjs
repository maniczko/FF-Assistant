/**
 * Contract guard between Node.js JSONL worker modules and PowerShell UI (LiveManualUi.ps1),
 * plus production budget template validity and L3 audio runtime wiring checks.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readLiveBudgetConfig } from '../integration/live/budget-guard.mjs';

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

const prodBudgetPath = resolve(root, 'config/live-budget-default.json');
const rawProdBudget = JSON.parse(readFileSync(prodBudgetPath, 'utf8'));
const pinnedClock = Date.parse(`${rawProdBudget?.pricing?.updatedAt || '2026-12-20'}T12:00:00Z`);
const prodBudget = readLiveBudgetConfig(prodBudgetPath, pinnedClock);
if (!prodBudget?.pricing?.modelId || !Array.isArray(prodBudget?.additionalPricing) || prodBudget.additionalPricing.length < 4) {
  throw new Error('config/live-budget-default.json is incomplete or expired');
}

console.log(`IPC & production budget contract PASS: ${allEmitted.size} worker event types verified; L3 TTS wired; live-budget-default valid until ${prodBudget.pricing.validUntil}`);
