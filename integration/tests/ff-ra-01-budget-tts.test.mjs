import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LiveBudgetGuard, estimateInputTokens } from '../live/budget-guard.mjs';
import { ManualHintService } from '../live/manual-hint-service.mjs';
import { createAudioTtsService } from '../live/audio-tts-service.mjs';
import { TranscriptBuffer } from '../../modules/live-copilot/src/transcript-buffer.js';

const NOW = Date.parse('2026-12-31T10:00:00.000Z');

function makeConfig(overrides = {}) {
  return {
    version: 1,
    limits: {
      maxRequestsPerMinute: 20,
      maxRequestsPerSession: 60,
      maxRequestsPerDay: 100,
      maxInputTokens: 24576,
      maxOutputTokens: 1600,
      maxEstimatedCostPerMeetingUsd: 0.1,
      maxEstimatedCostPerDayUsd: 0.25,
      maxEstimatedCostPerMonthUsd: 5.0,
      currency: 'USD',
      ...(overrides.limits || {})
    },
    pricing: {
      modelId: 'gpt-5.4-mini',
      inputUsdPerMillionTokens: 0.75,
      outputUsdPerMillionTokens: 4.5,
      updatedAt: '2026-12-23',
      validUntil: '2027-01-22',
      source: 'https://developers.openai.com/api/docs/models/gpt-5.4-mini'
    },
    additionalPricing: [
      {
        modelId: 'gpt-5.4',
        inputUsdPerMillionTokens: 2.5,
        outputUsdPerMillionTokens: 15.0,
        updatedAt: '2026-12-23',
        validUntil: '2027-01-22',
        source: 'https://developers.openai.com/api/docs/models/gpt-5.4'
      },
      {
        modelId: 'gpt-4o-mini-tts',
        inputUsdPerMillionTokens: 0.6,
        outputUsdPerMillionTokens: 12.0,
        updatedAt: '2026-12-23',
        validUntil: '2027-01-22',
        source: 'https://developers.openai.com/api/docs/models/gpt-4o-mini-tts'
      }
    ]
  };
}

function withTempLedger(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ff-ra01-'));
  const ledgerPath = join(dir, 'ledger.json');
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  try {
    const res = fn(ledgerPath);
    if (res && typeof res.then === 'function') return res.finally(cleanup);
    cleanup();
    return res;
  } catch (err) {
    cleanup();
    throw err;
  }
}

test('FF-RA-01: realistic input estimation prevents 24k ceiling from blocking $0.10 meetings', () => withTempLedger(ledgerPath => {
  const guard = new LiveBudgetGuard({ config: makeConfig(), ledgerPath, clock: () => NOW });
  const shortText = 'Potwierdzamy termin wdrozenia na 15 stycznia.';
  const est = estimateInputTokens(shortText, 24576);
  assert.ok(est >= 1200 && est < 1300);

  // Even gpt-5.4 can reserve 3 times inside $0.10 (previously 1 call held $0.0854 and blocked the 2nd!)
  for (let i = 0; i < 3; i += 1) {
    const r = guard.reserve({ meetingId: 'm-gpt54', context: shortText, modelId: 'gpt-5.4', maxOutputTokens: 1600 });
    assert.equal(r.ok, true, `gpt-5.4 call #${i + 1} failed with ${r.code}`);
    assert.ok(r.reservedMicros < 30000, `expected <$0.03 hold, got ${r.reservedMicros}`);
  }
}));

test('FF-RA-01: pre-first-byte cancel and connection failures refund 100% of reservation', async () => withTempLedger(async ledgerPath => {
  const guard = new LiveBudgetGuard({ config: makeConfig(), ledgerPath, clock: () => NOW });
  const b = new TranscriptBuffer({ meetingId: 'cancel-meeting' });
  b.ingest({ transcript_id: 'cancel-meeting', chunk_id: '1', text: 'Krotki kontekst rozmowy.', start_time: 0, end_time: 1 });
  const session = { safeSnapshot: o => ({ ok: true, snapshot: b.snapshot(o) }) };

  // 6 consecutive pre-first-byte cancellations must refund 100% -> 0 micros burned!
  for (let i = 0; i < 6; i += 1) {
    let svc;
    svc = new ManualHintService({
      session,
      enabled: true,
      cooldownMs: 0,
      clock: () => NOW,
      budgetGuard: guard,
      generate: async ({ signal }) => {
        svc.cancel();
        if (signal.aborted) throw new Error('aborted');
        return { text: 'unused' };
      }
    });
    const res = await svc.request({ commandId: 'answer-short' });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'cancelled');
  }
  const ledgerAfterCancels = JSON.parse(readFileSync(ledgerPath, 'utf8'));
  assert.equal(ledgerAfterCancels.daily.micros, 0);
  assert.equal(ledgerAfterCancels.monthly.micros, 0);

  // Connection error before headers also refunds 100%
  const svcFail = new ManualHintService({
    session,
    enabled: true,
    cooldownMs: 0,
    clock: () => NOW,
    budgetGuard: guard,
    generate: async () => { throw new Error('openai_network_error'); }
  });
  const failRes = await svcFail.request({ commandId: 'answer-short' });
  assert.equal(failRes.ok, false);
  assert.equal(JSON.parse(readFileSync(ledgerPath, 'utf8')).daily.micros, 0);
}));

test('FF-RA-01: createAudioTtsService enforces budgetGuard, settles by PCM bytes, blocks on cap, and refunds on pre-first-chunk abort', async () => withTempLedger(async ledgerPath => {
  const guard = new LiveBudgetGuard({
    config: makeConfig({ limits: { maxEstimatedCostPerMeetingUsd: 0.01, maxEstimatedCostPerDayUsd: 0.05 } }),
    ledgerPath,
    clock: () => NOW
  });

  const events = [];
  let ttsCalls = 0;
  let shouldAbortBeforeChunk = false;
  const headphones = [{ id: 'hp-1', name: 'USB Headphones', isHeadphones: true, isVirtual: false, isDefault: true }];
  const svc = createAudioTtsService({
    selector: { resolve: async () => ({ ok: true, output: headphones[0] }) },
    listDetailedOutputs: async () => headphones,
    listCaptureDevices: async () => [],
    getConfig: () => ({ volume: 0.8, duckingOptIn: false, duckFactor: 0.55, model: 'gpt-4o-mini-tts' }),
    budgetGuard: guard,
    emit: e => events.push(e),
    ttsClient: {
      async streamPcmSpeech({ onChunk }) {
        ttsCalls += 1;
        if (shouldAbortBeforeChunk) throw new Error('openai_network_error');
        // 48,000 bytes = 1 second of 24kHz 16-bit mono PCM (~25 audio tokens)
        const buf = Buffer.alloc(48000);
        await onChunk(buf, { tts_first_chunk_ms: 12 });
        return { source: 'openai_tts', bytes: buf.length };
      }
    },
    player: {
      async playStream({ streamChunks }) {
        await streamChunks(() => {});
        return { ok: true, first_audible_ms: 25 };
      }
    }
  });
  svc.startSession('tts-session-1');

  // 1. Pre-first-chunk error refunds 100%
  shouldAbortBeforeChunk = true;
  const failRes = await svc.speak({ sessionId: 'tts-session-1', mode: 'manual', manualApproved: true, text: 'Test audio error.' });
  assert.equal(failRes.ok, false);
  assert.equal(JSON.parse(readFileSync(ledgerPath, 'utf8')).daily.micros, 0);

  // 2. Successful TTS settles realistically based on actual PCM bytes (~25 audio out tokens * 12 = 300 micros + input)
  shouldAbortBeforeChunk = false;
  const okRes = await svc.speak({ sessionId: 'tts-session-1', mode: 'manual', manualApproved: true, text: 'Potwierdz termin.' });
  assert.equal(okRes.ok, true);
  const afterOne = JSON.parse(readFileSync(ledgerPath, 'utf8')).daily.micros;
  assert.ok(afterOne > 0 && afterOne < 1000, `expected small realistic TTS settle, got ${afterOne}`);

  // 3. Budget exhausted blocks TTS BEFORE calling ttsClient
  const callsBeforeBlock = ttsCalls;
  const tinyGuard = new LiveBudgetGuard({
    config: makeConfig({ limits: { maxEstimatedCostPerMeetingUsd: 0.0001, maxEstimatedCostPerDayUsd: 0.0001 } }),
    ledgerPath: ledgerPath + '.tiny',
    clock: () => NOW
  });
  svc.setBudgetGuard(tinyGuard);
  const blockedRes = await svc.speak({ sessionId: 'tts-session-1', mode: 'manual', manualApproved: true, text: 'Dluzszy tekst przekraczajacy limit.' });
  assert.equal(blockedRes.ok, false);
  assert.equal(blockedRes.code, 'budget_cost_limit');
  assert.equal(ttsCalls, callsBeforeBlock, 'TTS client must not be invoked when budgetGuard rejects');
  assert.ok(events.some(e => e.type === 'audio.blocked' && e.code === 'budget_cost_limit'));
}));
