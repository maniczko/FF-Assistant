import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  analyzeJournalistProsody,
  extractDeclarativeSentenceEndsMs,
  synthesizeScoreGuideWav
} from '../coach/prosody-score.mjs';
import { buildCoachCrossCorrelation } from '../coach/coach-cross-correlation.mjs';
import { buildLocalCoachDraft } from '../coach/coach-report-engine.mjs';
import { safeForDelivery } from '../coach/coach-evidence.mjs';
import { CoachProfileVault } from '../coach/profile-vault.mjs';
import { CoachBudgetGuard } from '../coach/coach-budget-guard.mjs';
import { CoachOrchestrator } from '../coach/coach-orchestrator.mjs';
import { createCoachApiHandler } from '../coach/explorer-coach-routes.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const SR = 16000;

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function synthVoiceWav(filePath, specs) {
  const parts = [];
  for (const s of specs) {
    const n = Math.round(s.sec * SR);
    const tail = Math.round(0.45 * SR);
    const buf = new Int16Array(n);
    let phase = 0;
    for (let i = 0; i < n; i += 1) {
      const k = i < n - tail ? 0 : (i - (n - tail)) / Math.max(1, tail);
      const vib = 1 + 0.025 * Math.sin((2 * Math.PI * 5.2 * i) / SR);
      const f0 = (s.f0 || 150) * vib * (1 + (s.end === 'rise' ? 0.32 : s.end === 'fall' ? -0.24 : 0) * k);
      phase += (2 * Math.PI * f0) / SR;
      const env = 0.6 + 0.4 * Math.abs(Math.sin((2 * Math.PI * 4 * i) / SR));
      buf[i] = Math.round((s.amp || 7000) * env * (Math.sin(phase) + 0.25 * Math.sin(2 * phase)));
    }
    parts.push(buf, new Int16Array(Math.round((s.pauseAfter ?? 0.6) * SR)));
  }
  const total = parts.reduce((a, p) => a + p.length, 0);
  const wav = Buffer.alloc(44 + total * 2);
  wav.write('RIFF', 0, 'ascii'); wav.writeUInt32LE(36 + total * 2, 4); wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii'); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(SR, 24); wav.writeUInt32LE(SR * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 'ascii'); wav.writeUInt32LE(total * 2, 40);
  let off = 44;
  for (const p of parts) {
    for (let i = 0; i < p.length; i += 1) {
      wav.writeInt16LE(p[i], off);
      off += 2;
    }
  }
  fs.writeFileSync(filePath, wav);
  return filePath;
}

function makeCoachBudgetGuard(tmpDir) {
  const cfgPath = path.join(ROOT, 'config', 'coach-budget-2026-12-31.json');
  const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  const validUntil = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
  raw.validUntil = validUntil;
  return new CoachBudgetGuard({ config: raw, ledgerPath: path.join(tmpDir, 'coach-ledger.json') });
}

test('FF-260: extractDeclarativeSentenceEndsMs excludes questions/abbreviations and wires directly into buildLocalCoachDraft', () => {
  const windows = [
    {
      turnId: 't0',
      text: 'Budżet to ok. 15 mln PLN. Czy to wystarczy? Decyzja zapadła dzisiaj.',
      localStartMs: 0,
      localEndMs: 7000,
      timingSource: 'import',
      alignedWords: [
        { text: 'Budżet', startMs: 100, endMs: 500 },
        { text: 'to', startMs: 520, endMs: 650 },
        { text: 'ok.', startMs: 680, endMs: 900 },
        { text: '15', startMs: 950, endMs: 1200 },
        { text: 'mln', startMs: 1250, endMs: 1500 },
        { text: 'PLN.', startMs: 1550, endMs: 1950 },
        { text: 'Czy', startMs: 2500, endMs: 2700 },
        { text: 'to', startMs: 2750, endMs: 2900 },
        { text: 'wystarczy?', startMs: 2950, endMs: 3600 },
        { text: 'Decyzja', startMs: 4200, endMs: 4700 },
        { text: 'zapadła', startMs: 4750, endMs: 5300 },
        { text: 'dzisiaj.', startMs: 5350, endMs: 6200 }
      ]
    },
    // Single declarative turn without word timings -> exact turn end included
    { turnId: 't1', text: 'Potwierdzam harmonogram wdrożenia.', localStartMs: 7200, localEndMs: 9100 },
    // Single question turn without word timings -> excluded!
    { turnId: 't2', text: 'Czy akceptujemy ten termin?', localStartMs: 9500, localEndMs: 11200 },
    // Multi-sentence turn without word timings -> fail-closed (no guessing intermediate ends)
    { turnId: 't3', text: 'Pierwsze zdanie. Drugie zdanie.', localStartMs: 11500, localEndMs: 14500 },
    // Astra-estimated word timings are NOT trusted for sentence alignment
    {
      turnId: 't4',
      text: 'Szacunek modelu.',
      localStartMs: 15000,
      localEndMs: 16500,
      timingSource: 'astra',
      alignedWords: [{ text: 'modelu.', startMs: 15500, endMs: 16400 }]
    }
  ];

  const ends = extractDeclarativeSentenceEndsMs(windows);
  assert.deepEqual(ends, [1950, 6200, 9100], 'only verified declarative ends extracted; ok., ?, multi-sentence, and astra estimates excluded');

  // Feed segments where question end rises (3600 ms -> ignored!) and 3 declarative ends have 2 rises + 1 fall (67% anticadence)
  const segments = [
    { startMs: 100, endMs: 1980, ending: { contour: 'rise' } },
    { startMs: 2500, endMs: 3600, ending: { contour: 'rise' } }, // question -> must NOT be counted
    { startMs: 4200, endMs: 6180, ending: { contour: 'rise' } },
    { startMs: 7200, endMs: 9050, ending: { contour: 'fall' } }
  ];
  const draft = buildLocalCoachDraft({
    meetingId: 'ff260-e2e',
    profileId: 'prywatne',
    mode: 'audio_plus_transcript',
    hasAudio: true,
    userSpeaker: 'Marek',
    transcriptText: 'Marek 00:00: Budżet to ok. 15 mln PLN. Czy to wystarczy? Decyzja zapadła dzisiaj.\nMarek 00:07: Potwierdzam harmonogram wdrożenia.',
    durationMs: 10000,
    windows: windows.slice(0, 2),
    acousticMetrics: { phraseCount: 4, hesitationCount: 0, rhetoricalCount: 3, speechMs: 8500, segments }
  });
  assert.equal(draft.prosody.cadence.status, 'measured');
  assert.equal(draft.prosody.cadence.alignment, 'sentence_verified');
  assert.equal(draft.prosody.cadence.phrases, 3);
  assert.equal(draft.prosody.cadence.anticadenceCount, 2);
  assert.equal(draft.prosody.cadence.anticadencePct, 67);
});

test('FF-261: analyze_local_file, analyze_post_meeting_candidate, and Stream Deck enforce speaker isolation and slice multi-speaker WAV', async () => {
  const dir = makeTempDir('ff261-routes-');
  try {
    const vault = new CoachProfileVault({ rootDir: path.join(dir, 'vault'), masterSecret: 'secret-ff261-isolation-0123456789' });
    const budgetGuard = makeCoachBudgetGuard(dir);
    const orchestrator = new CoachOrchestrator({ budgetGuard, vault, stateDir: path.join(dir, 'jobs') });
    const handler = createCoachApiHandler({ vault, budgetGuard, orchestrator, recordingsDir: path.join(dir, 'rec') });

    const wav = synthVoiceWav(path.join(dir, 'meeting.wav'), [
      { sec: 2.5, f0: 135, end: 'fall', pauseAfter: 0.5 }, // 0.0 - 3.0s: Anna
      { sec: 2.5, f0: 210, end: 'fall', pauseAfter: 0.5 }  // 3.0 - 6.0s: Marek
    ]);
    const transcript = 'Anna 00:00: Rekomenduję zatwierdzenie etapu pierwszego.\nMarek 00:03: Zgadzam się, zaczynamy w poniedziałek.';

    // 1. analyze_local_file without confirmed speaker -> blocked fail-closed
    const blockedLocal = await handler({
      action: 'analyze_local_file',
      profileId: 'prywatne',
      filePath: wav,
      transcriptText: transcript,
      recordingConsent: true,
      cloudAiAuthorized: false,
      mode: 'offline_local'
    });
    assert.equal(blockedLocal.ok, false);
    assert.equal(blockedLocal.status, 'blocked_speaker_isolation');
    assert.equal(blockedLocal.reason, 'speaker_selection_required');

    // 2. analyze_local_file with unknown speaker -> speaker_selection_invalid
    const invalidSpk = await handler({
      action: 'analyze_local_file',
      profileId: 'prywatne',
      filePath: wav,
      transcriptText: transcript,
      userSpeaker: 'Nieistniejacy',
      speakerConfirmed: true,
      recordingConsent: true,
      cloudAiAuthorized: false,
      mode: 'offline_local'
    });
    assert.equal(invalidSpk.ok, false);
    assert.equal(invalidSpk.reason, 'speaker_selection_invalid');

    // 3. analyze_local_file with confirmed speaker Marek -> slices strictly Marek's track and completes!
    const okLocal = await handler({
      action: 'analyze_local_file',
      profileId: 'prywatne',
      filePath: wav,
      transcriptText: transcript,
      userSpeaker: 'Marek',
      speakerConfirmed: true,
      recordingConsent: true,
      cloudAiAuthorized: false,
      mode: 'offline_local'
    });
    assert.equal(okLocal.ok, true);
    assert.equal(okLocal.result.status, 'completed');
    assert.ok(okLocal.result.report.speakerDurationMs <= 3500, `sliced Marek audio duration should be ~3s, got ${okLocal.result.report.speakerDurationMs}`);

    // 4. Stream Deck analyze_last_meeting on multi-speaker audio without speakerConfirmed -> blocked
    const blockedSd = await handler({
      action: 'stream_deck',
      streamDeckAction: 'analyze_last_meeting',
      profileId: 'prywatne',
      audioFilePath: wav,
      transcriptText: transcript,
      recordingConsent: true,
      mode: 'offline_local'
    });
    assert.equal(blockedSd.ok, false);
    assert.equal(blockedSd.reason, 'speaker_selection_required');

    // 5. Post-meeting queue candidate with multi-speaker audio without speakerConfirmed -> blocked & stays in queue
    await handler({
      action: 'enqueue_post_meeting_candidate',
      id: 'cand-multi-261',
      title: 'Prywatne Multi',
      wavPath: wav,
      transcriptText: transcript
    });
    const blockedQueue = await handler({
      action: 'analyze_post_meeting_candidate',
      candidateId: 'cand-multi-261',
      profileId: 'prywatne',
      recordingConsent: true,
      cloudAiAuthorized: true
    });
    assert.equal(blockedQueue.ok, false);
    assert.equal(blockedQueue.status, 'blocked_speaker_isolation');
    assert.equal(blockedQueue.reason, 'speaker_selection_required');
    const stillQueued = await handler({ action: 'list_post_meeting_queue', profileId: 'prywatne' });
    assert.equal(stillQueued.items.length, 1, 'blocked candidate remains in queue');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FF-277: generate_score_guide ($0.00), save_score_reference WAV validation, and compare_score_takes A/B work end-to-end', async () => {
  const dir = makeTempDir('ff277-ab-');
  try {
    const vault = new CoachProfileVault({ rootDir: path.join(dir, 'vault'), masterSecret: 'secret-ff277-reference-ab-0123456' });
    const takeWav = synthVoiceWav(path.join(dir, 'user-take.wav'), [
      { sec: 1.4, f0: 150, end: 'rise', pauseAfter: 0.35 },
      { sec: 1.5, f0: 150, end: 'fall', pauseAfter: 0.72 }
    ]);
    const handler = createCoachApiHandler({
      vault,
      recordingsDir: path.join(dir, 'rec'),
      captureStartFn: ({ wavPath }) => {
        fs.mkdirSync(path.dirname(wavPath), { recursive: true });
        return { pid: 9277, wavPath, stop: async () => { fs.copyFileSync(takeWav, wavPath); return { wavPath, exists: true }; } };
      }
    });
    const markup = '[informujesz] Wydatki wzrosną o *piętnaście procent* ↑ / do końca roku. ↓ //';

    // 1. Offline synthesized reference guide ($0.00)
    const guide = synthesizeScoreGuideWav(markup);
    assert.equal(guide.wavBuffer.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.equal(guide.phraseCount, 2);
    assert.ok(guide.durationSec > 1.5);

    const genRes = await handler({ action: 'generate_score_guide', profileId: 'prywatne', markup });
    assert.equal(genRes.ok, true);
    assert.equal(genRes.reference, true);
    assert.equal(genRes.referenceKind, 'cadence_guide');
    assert.equal(genRes.costUsd, 0);

    const resolvedRef = await handler({ action: 'resolve_score_take', profileId: 'prywatne', take: 'reference' });
    assert.equal(resolvedRef.ok, true);
    assert.ok(fs.existsSync(resolvedRef.path));

    // 2. Invalid non-WAV upload rejected fail-closed
    const badRef = await handler({ action: 'save_score_reference', profileId: 'prywatne', wavBase64: Buffer.from('not-a-wav').toString('base64') });
    assert.equal(badRef.ok, false);
    assert.equal(badRef.reason, 'invalid_reference_audio');

    // 3. Valid WAV upload saved as reference (ready for K1-K2 lector recordings)
    const refWav = fs.readFileSync(takeWav);
    const upRef = await handler({ action: 'save_score_reference', profileId: 'prywatne', wavBase64: refWav.toString('base64') });
    assert.equal(upRef.ok, true);
    assert.equal(upRef.referenceKind, 'uploaded_wav');

    // 4. Record user take & compare A/B against reference ($0.00)
    await handler({ action: 'stream_deck', streamDeckAction: 'start_training', profileId: 'prywatne', recordingConsent: true });
    await handler({ action: 'stream_deck', streamDeckAction: 'stop_recording', profileId: 'prywatne' });
    const savedAfter = await handler({ action: 'save_score_take', profileId: 'prywatne', take: 'after' });
    assert.equal(savedAfter.ok, true);
    assert.equal(savedAfter.reference, true);
    assert.equal(savedAfter.after, true);

    const cmp = await handler({ action: 'compare_score_takes', profileId: 'prywatne', takeA: 'reference', takeB: 'after', markup });
    assert.equal(cmp.ok, true);
    assert.equal(cmp.takeA, 'reference');
    assert.equal(cmp.takeB, 'after');
    assert.equal(cmp.costUsd, 0);
    assert.ok(cmp.a.durationSec > 0 && cmp.b.durationSec > 0);
    assert.equal(typeof cmp.deltas.endingFadeDelta, 'number');

    // Cross-profile isolation preserved
    assert.equal((await handler({ action: 'resolve_score_take', profileId: 'onedynamics', take: 'reference' })).ok, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Voice Coach V2 (FF-RA-11): buildCoachCrossCorrelation links CO x JAK x REAKCJA and gates text_only / poor audio honestly', () => {
  const turns = [
    { turnId: 't0', speaker: 'Klient', mine: false, startMs: 0, endMs: 4000, text: 'Ten koszt jest za wysoki, mam poważne wątpliwości.' },
    { turnId: 't1', speaker: 'Anna', mine: true, startMs: 4000, endMs: 12000, text: 'Wydaje mi się, że chyba możemy to rozbić na dwa etapy za 12000 PLN.' },
    { turnId: 't2', speaker: 'Klient', mine: false, startMs: 12000, endMs: 16000, text: 'Ale czy możecie zagwarantować termin w maju?' }
  ];
  const windows = [
    {
      turnId: 't1',
      sourceStartMs: 4000,
      sourceEndMs: 12000,
      localStartMs: 0,
      localEndMs: 8000,
      metrics: { status: 'measured', paceWpm: 185, fadePct: 50, pauseCount600ms: 0, blufLatencySec: 7 }
    }
  ];
  const report = {
    analysisMode: 'audio_plus_transcript',
    voiceCoach: {
      status: 'evaluated',
      audioQualityBlocked: false,
      objectiveMeasurements: { qualityGrade: 'good', snrDb: 24, clippingRatioPct: 0, paceWpm: 185, endingCadenceDropPct: 50 }
    },
    executiveCoach: {
      rewrites: [
        {
          turnId: 't1',
          timestampMs: 4000,
          framework: 'BLUF',
          originalUtterance: 'Wydaje mi się, że chyba możemy to rozbić na dwa etapy za 12000 PLN.',
          improvedExecutiveVersion: 'Rekomenduję podział na dwa etapy w budżecie 12000 PLN.',
          weaknessReason: 'Zmiękczenie tezy na otwarciu osłabia rekomendację.',
          reaction: { turnId: 't2', timestampMs: 12000, text: 'Ale czy możecie zagwarantować termin w maju?' }
        }
      ]
    },
    voiceReview: {
      practice: [
        { turnId: 't1', kind: 'ending_fade', word: 'PLN', note: 'Końcówka frazy wyraźnie cichnie.' }
      ],
      keep: [],
      signals: []
    },
    evidence: { notesByTurn: [] }
  };

  const cc = buildCoachCrossCorrelation({ report, windows, turns });
  assert.equal(cc.status, 'evaluated');
  assert.equal(cc.audioAvailable, true);
  assert.equal(cc.items.length, 1);
  assert.equal(cc.items[0].turnId, 't1');
  assert.equal(cc.items[0].patternId, 'hedging_plus_ending_fade');
  assert.equal(cc.items[0].reakcja.kind, 'clarification_or_pushback');
  assert.ok(cc.items[0].jak.signals.some(s => /cichnąc/i.test(s)));
  assert.ok(cc.items[0].jak.afterObjection === true);
  assert.match(cc.items[0].coachingLink, /współwystępuje/i);
  assert.doesNotMatch(cc.items[0].coachingLink, /spowodowało|diagnoz|obniż głos/i);

  // Text-only gating: zero acoustic correlation items
  const ccText = buildCoachCrossCorrelation({ report: { ...report, analysisMode: 'text_only' }, windows, turns });
  assert.equal(ccText.status, 'text_only');
  assert.equal(ccText.audioAvailable, false);
  assert.deepEqual(ccText.items, []);

  // safeForDelivery strips crossCorrelation on poor audio SNR
  const poorSafe = safeForDelivery({
    ...report,
    voiceCoach: {
      ...report.voiceCoach,
      objectiveMeasurements: { qualityGrade: 'poor', snrDb: 6, clippingRatioPct: 2 }
    },
    crossCorrelation: cc
  });
  assert.equal(poorSafe.crossCorrelation.status, 'audio_quality_blocked');
  assert.equal(poorSafe.crossCorrelation.audioAvailable, false);
  assert.deepEqual(poorSafe.crossCorrelation.items, []);
});

test('FF-134: Coach web UI translates all API unavailability, quota, pricing, and speaker-isolation error codes into Polish', () => {
  const src = fs.readFileSync(path.join(ROOT, 'integration', 'calendar', 'web', 'coach.mjs'), 'utf8');
  for (const code of [
    'ai_quota_exhausted',
    'openai_quota_exhausted',
    'ai_rate_limited',
    'openai_rate_limited',
    'ai_unauthorized',
    'openai_unauthorized',
    'ai_timeout',
    'ai_unavailable',
    'pricing_unavailable',
    'paused_live_reserve',
    'blocked_speaker_isolation',
    'notion_rate_limited',
    'notion_timeout',
    'notion_unavailable',
    'notion_unauthorized'
  ]) {
    assert.ok(src.includes(`${code}:`), `formatCoachError must include Polish message for ${code}`);
  }
  assert.ok(src.includes('renderCrossCorrelation'), 'Coach UI renders CO x JAK x REAKCJA cross-correlation section');
  assert.ok(src.includes('generate_score_guide') && src.includes('save_score_reference') && src.includes('compare_score_takes'), 'Coach UI wires FF-277 reference audio and A/B comparison');
});
