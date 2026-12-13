import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  readCoachBudgetConfig,
  validateCoachBudgetConfig,
  preEstimateCoachCost,
  CoachBudgetGuard
} from '../coach/coach-budget-guard.mjs';

const CONFIG_PATH = path.resolve('config/coach-budget-2026-12-13.json');

function tempLedger(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ff-coach-budget-${name}-`));
  return path.join(dir, 'coach-ledger.json');
}

test('FF-233 / FF-238: official coach-budget-2026-12-13.json validates and prices Full vs VAD vs Batch accurately', () => {
  const config = readCoachBudgetConfig(CONFIG_PATH, { today: '2026-12-13' });
  assert.equal(config.wallet.initialBalanceUsd, 10);
  assert.equal(config.wallet.hardFloorReserveUsd, 2.5);
  assert.equal(config.wallet.pocMaxUsd, 2.0);
  assert.equal(config.limits.backfillMaxAutoFiles, 0);

  const est = preEstimateCoachCost({
    config,
    modelId: 'gpt-6.3-astra',
    audioMinutes: 45,
    vadSpeechRatio: 0.35,
    textInputTokens: 2000,
    expectedOutputTokens: 2000,
    mode: 'batch'
  });

  // Full 45m = 54,000 audio tokens + 2,000 text = 56,000 * $8/1M + 2k * $40/1M = $0.448 + $0.08 = $0.528
  assert.ok(est.fullSyncUsd > 0.5 && est.fullSyncUsd < 0.6);
  // VAD reduces audio to 35%; Batch applies 50% discount
  assert.ok(est.vadSyncUsd < est.fullSyncUsd);
  assert.ok(Math.abs(est.batchWithVadUsd - est.vadSyncUsd * 0.5) < 0.01);
  assert.equal(est.selectedUsd, est.batchWithVadUsd);
});

test('FF-233: rejects expired pricing file and >30d validUntil span (fail-closed)', () => {
  const base = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  assert.throws(
    () => validateCoachBudgetConfig(base, { today: '2027-01-13' }),
    /coach_pricing_expired/
  );
  assert.throws(
    () => validateCoachBudgetConfig({ ...base, validUntil: '2027-02-01' }, { today: '2026-12-13' }),
    /invalid_coach_pricing_span/
  );
});

test('FF-238 / REQ-VC23: enforces $2.50 Live P0 floor reserve and PoC $2.00 ceiling in shared $10 wallet', () => {
  const config = readCoachBudgetConfig(CONFIG_PATH, { today: '2026-12-13' });
  const guard = new CoachBudgetGuard({
    config,
    ledgerPath: tempLedger('floor'),
    nowFn: () => new Date('2026-12-13T12:00:00.000Z')
  });

  // Live Assistant consumes $7.20 out of $10 -> remaining total = $2.80, available for Coach = $0.30 (above $2.50 floor)
  let wallet = guard.recordLiveAssistantSpendUsd(7.2);
  assert.equal(wallet.availableTotalUsd, 2.8);
  assert.equal(wallet.availableForCoachUsd, 0.3);

  // Attempting a Coach reservation costing > $0.30 MUST fail closed with paused_live_reserve
  const blocked = guard.reserve({
    meetingId: 'mtg-floor-test',
    modelId: 'gpt-6.3-astra',
    audioMinutes: 15,
    textInputTokens: 4000,
    maxOutputTokens: 5000,
    mode: 'sync'
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.reason, 'paused_live_reserve');
  assert.equal(guard.getWalletStatus().pausedReason, 'paused_live_reserve');

  // Top-up recovers pause automatically
  wallet = guard.topUpWallet(5.0);
  assert.equal(wallet.pausedReason, null);
  assert.ok(wallet.availableForCoachUsd > 5.0);
});

test('FF-238: blocks PoC overrun above $2.00 and freezes cleanly on 429 insufficient_quota', () => {
  const config = readCoachBudgetConfig(CONFIG_PATH, { today: '2026-12-13' });
  let currentDay = 13;
  const guard = new CoachBudgetGuard({
    config,
    ledgerPath: tempLedger('poc'),
    nowFn: () => new Date(`2026-12-${String(currentDay).padStart(2, '0')}T12:00:00.000Z`)
  });

  // Consume ~$0.4624 per call across UTC days -> 4 calls = $1.8496 <= $2.00, 5th call exceeds $2.00 PoC cap
  for (let i = 1; i <= 4; i += 1) {
    if (i === 3) currentDay = 14;
    const res = guard.reserve({
      meetingId: `poc-${i}`,
      modelId: 'gpt-6.3-astra',
      audioMinutes: 19,
      textInputTokens: 5000,
      maxOutputTokens: 6000,
      mode: 'sync',
      isPoc: true
    });
    assert.equal(res.allowed, true);
    guard.settle({
      reservationId: res.reservationId,
      usage: { input_tokens: 5000, output_tokens: 6000 },
      reportId: `rep-${i}`
    });
  }

  currentDay = 15;
  const pocBlocked = guard.reserve({
    meetingId: 'poc-5',
    modelId: 'gpt-6.3-astra',
    audioMinutes: 19,
    textInputTokens: 5000,
    maxOutputTokens: 6000,
    mode: 'sync',
    isPoc: true
  });
  assert.equal(pocBlocked.allowed, false);
  assert.equal(pocBlocked.reason, 'poc_budget_cap_exceeded');

  // Duplicate analysis dedup blocks re-charging same meeting+content hash
  const dup = guard.reserve({
    meetingId: 'mtg-dedup',
    contentHash: 'abc123',
    modelId: 'gpt-6.1-terra',
    audioMinutes: 0,
    textInputTokens: 2000,
    maxOutputTokens: 2000,
    mode: 'batch'
  });
  assert.equal(dup.allowed, true);
  guard.settle({ reservationId: dup.reservationId, failed: false, reportId: 'rep-dedup-1' });
  const dupSecond = guard.reserve({
    meetingId: 'mtg-dedup',
    contentHash: 'abc123',
    modelId: 'gpt-6.1-terra',
    audioMinutes: 0,
    textInputTokens: 2000,
    maxOutputTokens: 2000,
    mode: 'batch'
  });
  assert.equal(dupSecond.allowed, false);
  assert.equal(dupSecond.reason, 'duplicate_analysis_reused');
  assert.equal(dupSecond.cachedReportId, 'rep-dedup-1');

  // Simulate HTTP 429 / insufficient_quota freeze
  const r429 = guard.reserve({
    meetingId: 'mtg-quota',
    modelId: 'gpt-6.1-terra',
    audioMinutes: 0,
    textInputTokens: 2000,
    maxOutputTokens: 2000,
    mode: 'batch'
  });
  assert.equal(r429.allowed, true);
  const settled = guard.settle({
    reservationId: r429.reservationId,
    failed: true,
    httpStatus: 402,
    errorCode: 'insufficient_quota'
  });
  assert.equal(settled.chargedUsd, 0);
  assert.equal(settled.wallet.pausedReason, 'insufficient_quota');

  // Historical backfill guard blocks auto-processing 151 Drive MP3s
  const bf = guard.checkHistoricalBackfillGuard({ isBackfill: true, candidateCount: 151, explicitUserApproved: false });
  assert.equal(bf.allowed, false);
  assert.equal(bf.reason, 'historical_backfill_blocked');

  // HTTP 400 validation reject refunds reservation to $0.00
  const r400 = guard.reserve({
    meetingId: 'mtg-400-test',
    modelId: 'gpt-6.1-terra',
    audioMinutes: 0,
    textInputTokens: 2000,
    maxOutputTokens: 2000,
    mode: 'batch',
    allowDuplicate: true
  });
  // Unpause from insufficient_quota earlier to verify 400 settlement
  guard.topUpWallet(1.0);
  const r400Ok = guard.reserve({
    meetingId: 'mtg-400-test-2',
    modelId: 'gpt-6.1-terra',
    audioMinutes: 0,
    textInputTokens: 2000,
    maxOutputTokens: 2000,
    mode: 'batch',
    allowDuplicate: true
  });
  assert.equal(r400.allowed, false);
  assert.equal(r400Ok.allowed, true);
  const s400 = guard.settle({ reservationId: r400Ok.reservationId, failed: true, httpStatus: 400 });
  assert.equal(s400.chargedUsd, 0);
  assert.equal(s400.wallet.pausedReason, null);
});
