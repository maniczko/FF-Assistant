import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { LiveBudgetGuard, readLiveBudgetConfig } from '../live/budget-guard.mjs';
import { readCoachBudgetConfig } from '../coach/coach-budget-guard.mjs';
import { resolveCoachBudgetFile } from '../calendar/server.mjs';

const ROOT = resolve(import.meta.dirname, '..', '..');

test('FF-RA-05: renewed coach-budget-2026-12-31.json validates through 2027-01-30 and fails closed after expiry', () => {
  const path = resolve(ROOT, 'config/coach-budget-2026-12-31.json');
  const cfg = readCoachBudgetConfig(path, { today: '2026-12-31' });
  assert.equal(cfg.updatedAt, '2026-12-31');
  assert.equal(cfg.validUntil, '2027-01-30');
  assert.ok(cfg.models['gpt-6.3-astra'] && cfg.models['gpt-6.1-terra'] && cfg.models['gpt-5.4-mini']);

  const lastValidDay = readCoachBudgetConfig(path, { today: '2027-01-30' });
  assert.equal(lastValidDay.validUntil, '2027-01-30');
  assert.throws(() => readCoachBudgetConfig(path, { today: '2027-01-31' }), /coach_pricing_expired/);
});

test('FF-RA-05: acceptance-budget-2026-12-23.json includes gpt-4o-mini-tts and permits TTS budget reservation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-ra05-tts-'));
  try {
    const cfgPath = resolve(ROOT, 'config/acceptance-budget-2026-12-23.json');
    const now = Date.parse('2026-12-31T10:00:00.000Z');
    const cfg = readLiveBudgetConfig(cfgPath, now);
    const ttsEntry = cfg.additionalPricing.find(p => p.modelId === 'gpt-4o-mini-tts');
    assert.ok(ttsEntry, 'gpt-4o-mini-tts must exist in acceptance-budget-2026-12-23.json');
    assert.equal(ttsEntry.inputUsdPerMillionTokens, 0.6);
    assert.equal(ttsEntry.outputUsdPerMillionTokens, 12.0);

    const guard = new LiveBudgetGuard({ config: cfg, ledgerPath: join(dir, 'ledger.json'), clock: () => now });
    const res = guard.reserve({ meetingId: 'm-tts', context: 'Krotka podpowiedz glosowa.', modelId: 'gpt-4o-mini-tts', maxOutputTokens: 120 });
    assert.equal(res.ok, true);
    guard.settle({ reservationId: res.reservationId, usage: { input_tokens: 10, output_tokens: 40 } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('FF-RA-05: resolveCoachBudgetFile seeds profile copy, preserves valid custom copy, and auto-refreshes expired copy', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-ra05-seed-'));
  try {
    const bundled = resolve(ROOT, 'config/coach-budget-2026-12-31.json');
    const seeded = resolveCoachBudgetFile(dir, { bundledPath: bundled, envPath: '', today: '2026-12-31' });
    assert.equal(seeded, join(dir, 'coach-budget.json'));
    const seededObj = JSON.parse(readFileSync(seeded, 'utf8'));
    assert.equal(seededObj.validUntil, '2027-01-30');

    // Valid custom wallet cap must be preserved
    seededObj.wallet.pocMaxUsd = 1.75;
    writeFileSync(seeded, JSON.stringify(seededObj, null, 2), 'utf8');
    resolveCoachBudgetFile(dir, { bundledPath: bundled, envPath: '', today: '2026-12-31' });
    assert.equal(JSON.parse(readFileSync(seeded, 'utf8')).wallet.pocMaxUsd, 1.75);

    // Expired user copy must be refreshed automatically from valid bundled config
    const expiredObj = JSON.parse(readFileSync(resolve(ROOT, 'config/coach-budget-2026-12-13.json'), 'utf8'));
    writeFileSync(seeded, JSON.stringify(expiredObj, null, 2), 'utf8');
    resolveCoachBudgetFile(dir, { bundledPath: bundled, envPath: '', today: '2027-01-15' });
    assert.equal(JSON.parse(readFileSync(seeded, 'utf8')).validUntil, '2027-01-30');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('FF-RA-05: verify-ipc-contract.mjs checks real clock, warns <7 days before expiry, and fails when expired', () => {
  const script = resolve(ROOT, 'ci/verify-ipc-contract.mjs');

  // 1. Real clock (current date) passes cleanly
  const okOut = execFileSync(process.execPath, [script], { encoding: 'utf8', env: { ...process.env, FF_VERIFY_NOW_MS: '' } });
  assert.match(okOut, /IPC & production budget contract PASS/);
  assert.match(okOut, /coach-budget valid until 2027-01-30/);

  // 2. Within 7 days of live-budget-default expiry (2027-01-19) -> passes with WARN on stderr
  let warnStderr = '';
  const warnRes = execFileSync(process.execPath, [script], {
    encoding: 'utf8',
    env: { ...process.env, FF_VERIFY_NOW_MS: String(Date.parse('2027-01-16T12:00:00Z')) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  assert.match(warnRes, /IPC & production budget contract PASS/);

  // Also capture stderr explicitly via spawnSync to verify warning text
  const warnRun = execFileSync(
    process.execPath,
    ['-e', `const {spawnSync}=require('node:child_process'); const r=spawnSync(process.execPath,[${JSON.stringify(script)}],{env:{...process.env,FF_VERIFY_NOW_MS:'${Date.parse('2027-01-16T12:00:00Z')}'},encoding:'utf8'}); process.stdout.write(r.stderr); if(r.status!==0) process.exit(1);`],
    { encoding: 'utf8' }
  );
  warnStderr = warnRun;
  assert.match(warnStderr, /WARN: config\/live-budget-default\.json expires in \d+ day\(s\)/);

  // 3. Past expiry -> hard non-zero exit
  let failed = false;
  try {
    execFileSync(process.execPath, [script], {
      encoding: 'utf8',
      env: { ...process.env, FF_VERIFY_NOW_MS: String(Date.parse('2027-01-25T12:00:00Z')) },
      stdio: ['ignore', 'pipe', 'pipe']
    });
  } catch (err) {
    failed = err.status !== 0;
  }
  assert.equal(failed, true, 'verify-ipc-contract.mjs must fail closed when pricing configs are expired');
});
