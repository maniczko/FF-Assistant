import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {
  inspectSignedAudioUrlExpiry,
  acquireFirefliesSessionAudio
} from '../coach/fireflies-api-source.mjs';
import { computeVadAndAcoustics, compareVoiceAcoustics } from '../coach/vad-segmenter.mjs';
import { CoachOrchestrator } from '../coach/coach-orchestrator.mjs';
import { CoachProfileVault } from '../coach/profile-vault.mjs';
import { readCoachBudgetConfig, CoachBudgetGuard } from '../coach/coach-budget-guard.mjs';
import { createCoachApiHandler } from '../coach/explorer-coach-routes.mjs';
import { serveCalendar } from '../calendar/server.mjs';

test('FF-213: Fireflies API adapter detects expiring 24h audio_url, refreshes it, handles 429 & Take Notes null fallback', async () => {
  const nowSec = Math.floor(Date.parse('2026-12-13T20:00:00Z') / 1000);
  const expSoon = `https://cdn.fireflies.ai/audio.mp3?Expires=${nowSec + 600}`;
  const expFresh = `https://cdn.fireflies.ai/audio.mp3?Expires=${nowSec + 20 * 3600}`;
  assert.equal(inspectSignedAudioUrlExpiry(expSoon, nowSec * 1000).needsRefresh, true);
  assert.equal(inspectSignedAudioUrlExpiry(expFresh, nowSec * 1000).needsRefresh, false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-ffapi-'));
  const mp3Buf = Buffer.alloc(4096);
  mp3Buf[0] = 0xff; mp3Buf[1] = 0xfb; mp3Buf[2] = 0x90; mp3Buf[3] = 0x00;

  let gqlCalls = 0;
  let dlCalls = 0;
  const mockFetch = async (url, init) => {
    const u = String(url);
    if (u.includes('graphql')) {
      gqlCalls += 1;
      const payload = JSON.parse(init.body);
      if (payload.variables.id === 'take-notes-id') {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              data: {
                transcript: {
                  id: 'take-notes-id',
                  title: 'Take Notes Meeting',
                  duration: 5,
                  audio_url: null,
                  sentences: [{ index: 0, speaker_name: 'Iwo', start_time: 5, end_time: 9, text: 'Potwierdzam zakres.' }]
                }
              }
            };
          }
        };
      }
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            data: {
              transcript: {
                id: 'audio-id',
                title: 'Audio Meeting',
                duration: 4,
                audio_url: gqlCalls === 1 ? expSoon : expFresh,
                sentences: [{ index: 0, speaker_name: 'Iwo', start_time: 1, end_time: 4, text: 'Dzien dobry.' }]
              }
            }
          };
        }
      };
    }

    dlCalls += 1;
    if (dlCalls === 1) {
      return { ok: false, status: 429, headers: { get: () => '0' } };
    }
    return {
      ok: true,
      status: 200,
      async arrayBuffer() { return mp3Buf.buffer.slice(mp3Buf.byteOffset, mp3Buf.byteOffset + mp3Buf.byteLength); }
    };
  };

  // Take Notes fallback (no audio_url)
  const takeNotes = await acquireFirefliesSessionAudio({
    transcriptId: 'take-notes-id',
    apiKey: 'ff-test-api-token-001',
    destPath: path.join(dir, 'tn.mp3'),
    fetchImpl: mockFetch
  });
  assert.equal(takeNotes.mediaAvailability, 'text_only_take_notes');
  assert.equal(takeNotes.hasAudio, false);

  // Near-expiry URL triggers refresh before download + 429 retry recovers
  gqlCalls = 0;
  const audioRes = await acquireFirefliesSessionAudio({
    transcriptId: 'audio-id',
    apiKey: 'ff-test-api-token-001',
    destPath: path.join(dir, 'ok.mp3'),
    cachedAudioUrl: expSoon,
    fetchImpl: mockFetch,
    nowFn: () => nowSec * 1000
  });
  assert.equal(audioRes.hasAudio, true);
  assert.equal(audioRes.refreshedUrl, true);
  assert.equal(dlCalls, 2);
  assert.equal(audioRes.audioMeta.valid, true);
});

test('FF-224 DSP: autocorrelation F0 pitch detects 220 Hz sine wave and separates flat vs modulated intonation', () => {
  const sr = 16000;
  const len = sr * 1; // 1 second
  const flatPcm = new Int16Array(len);
  const modPcm = new Int16Array(len);

  for (let i = 0; i < len; i += 1) {
    const t = i / sr;
    flatPcm[i] = Math.round(12000 * Math.sin(2 * Math.PI * 220 * t));
    const f = i < len / 2 ? 140 : 250;
    modPcm[i] = Math.round(12000 * Math.sin(2 * Math.PI * f * t));
  }

  const flatRes = computeVadAndAcoustics({ pcm16Samples: flatPcm, sampleRateHz: sr });
  const modRes = computeVadAndAcoustics({ pcm16Samples: modPcm, sampleRateHz: sr });

  assert.ok(flatRes.objectiveMetrics.pitchMeanHz >= 205 && flatRes.objectiveMetrics.pitchMeanHz <= 235,
    `Expected ~220 Hz, got ${flatRes.objectiveMetrics.pitchMeanHz}`);
  assert.ok(flatRes.objectiveMetrics.pitchStdDevHz < 5, 'Monotone sine wave has near-zero pitch stdDev');
  assert.ok(modRes.objectiveMetrics.pitchStdDevHz > 30, 'Two-pitch signal shows high modulation stdDev');
});

test('FF-220 / FF-222: serveCalendar exposes Dark Premium 11-view /coach-ui, /coach.mjs & /coach.css under strict CSP', async () => {
  const mockArchive = { status: () => ({ ready: true }), entries: () => [], getPrefs: async () => ({}) };
  const { server, url } = await serveCalendar(mockArchive, {});
  const origin = new URL(url).origin;

  const getPath = route => new Promise((resolve, reject) => {
    http.get(`${origin}${route}`, res => {
      let body = '';
      res.on('data', c => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });

  try {
    const htmlRes = await getPath('/coach-ui');
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers['content-security-policy'], /default-src 'self'/);
    assert.ok(!/<script[^>]*>[\s\S]+<\/script>/i.test(htmlRes.body), 'No inline scripts allowed');
    for (const viewId of ['dashboard', 'meeting_review', 'voice_coach', 'executive_coach', 'english_coach', 'polish_coach', 'training_center', 'progress', 'audio_library', 'settings', 'api_usage']) {
      assert.ok(htmlRes.body.includes(`data-view="${viewId}"`), `Missing view ${viewId}`);
    }
    const jsRes = await getPath('/coach.mjs');
    const cssRes = await getPath('/coach.css');
    assert.equal(jsRes.status, 200);
    assert.equal(cssRes.status, 200);
  } finally {
    await new Promise(ok => server.close(ok));
  }
});

function buildPcm16WavBuffer(samples, sampleRateHz = 16000) {
  const dataBytes = samples.length * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 4, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 4, 'ascii');
  buf.write('fmt ', 12, 4, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRateHz, 24);
  buf.writeUInt32LE(sampleRateHz * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 4, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples.length; i += 1) {
    buf.writeInt16LE(samples[i], 44 + i * 2);
  }
  return buf;
}

test('Voice Coach DSP: detects ending fade, uptalk, hesitation vs rhetorical pause split, syllable variability, and A/B deltas', () => {
  const sr = 16000;
  // Build 4.5s clip:
  // 0.0 - 1.4s: phrase 1 with loud body (~14000, 150 Hz) fading cleanly by >10 dB in last 0.4s (~2200) -> endingFadeCount >= 1
  // 1.4 - 1.85s: 450 ms short hesitation pause
  // 1.85 - 3.25s: phrase 2 rising in pitch (140 Hz -> 220 Hz at tail) -> endingUptalkCount >= 1
  // 3.25 - 4.15s: 900 ms rhetorical pause
  // 4.15 - 5.35s: phrase 3 with amplitude-modulated syllable bursts (5 Hz envelope)
  const totalSamples = Math.round(5.4 * sr);
  const pcm = new Int16Array(totalSamples);
  for (let i = 0; i < totalSamples; i += 1) {
    const t = i / sr;
    if (t < 1.4) {
      const amp = t < 1.0 ? 14000 : 2000;
      pcm[i] = Math.round(amp * Math.sin(2 * Math.PI * 150 * t));
    } else if (t >= 1.85 && t < 3.25) {
      const freq = t < 2.85 ? 140 : 225;
      pcm[i] = Math.round(10000 * Math.sin(2 * Math.PI * freq * t));
    } else if (t >= 4.15) {
      const mod = 0.55 + 0.45 * Math.sin(2 * Math.PI * 4.5 * t);
      pcm[i] = Math.round(12000 * mod * Math.sin(2 * Math.PI * 180 * t));
    }
  }

  const res = computeVadAndAcoustics({ pcm16Samples: pcm, sampleRateHz: sr });
  const m = res.objectiveMetrics;
  assert.equal(m.phraseCount, 3);
  assert.ok(m.endingFadeCount >= 1, `Expected endingFadeCount >= 1, got ${m.endingFadeCount}`);
  assert.ok(m.endingUptalkCount >= 1, `Expected endingUptalkCount >= 1, got ${m.endingUptalkCount}`);
  assert.ok(m.hesitationCount >= 1, `Expected hesitationCount >= 1, got ${m.hesitationCount}`);
  assert.ok(m.rhetoricalCount >= 1, `Expected rhetoricalCount >= 1, got ${m.rhetoricalCount}`);
  assert.ok(m.rhetoricalPauseRatioPct > 0 && m.rhetoricalPauseRatioPct <= 100);
  assert.ok(m.syllableRateHz !== null && m.syllableRateHz > 1);

  const cmp = compareVoiceAcoustics(
    { avgPauseMs: 280, pitchStdDevHz: 18, endingFadeCount: 3, rhetoricalPauseRatioPct: 20, maxBreathRunMs: 11000 },
    { avgPauseMs: 520, pitchStdDevHz: 32, endingFadeCount: 1, rhetoricalPauseRatioPct: 60, maxBreathRunMs: 6500 }
  );
  assert.equal(cmp.deltas.avgPauseMsDelta, 240);
  assert.equal(cmp.deltas.pitchStdDevHzDelta, 14);
  assert.equal(cmp.deltas.endingFadeCountDelta, -2);
  assert.equal(cmp.deltas.rhetoricalPauseRatioDelta, 40);
  assert.ok(cmp.improvements.length >= 2);
});

test('Voice Coach MP3 WMF fallback & zero-cost analyze_ab_practice route compare WAV drill against Vault baseline', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-ab-'));
  const vault = new CoachProfileVault({
    rootDir: path.join(dir, 'vault'),
    masterSecret: 'test-ab-secret-key-0123456789'
  });
  const guard = new CoachBudgetGuard({
    config: readCoachBudgetConfig(path.resolve('config/coach-budget-2026-12-13.json'), { today: '2026-12-14' }),
    ledgerPath: path.join(dir, 'ledger.json')
  });

  // Synthetic WAV (1.2s loud modulated wave) emitted when mediaConvertFn converts MP3
  const sr = 16000;
  const wavSamples = new Int16Array(Math.round(1.6 * sr));
  for (let i = 0; i < wavSamples.length; i += 1) {
    const t = i / sr;
    const f = t < 0.8 ? 130 : 210;
    wavSamples[i] = Math.round(11000 * Math.sin(2 * Math.PI * f * t));
  }
  const wavBuf = buildPcm16WavBuffer(wavSamples, sr);

  const fakeMp3Path = path.join(dir, 'meeting-clip.mp3');
  const fakeMp3Buf = Buffer.alloc(16000);
  fakeMp3Buf[0] = 0xff; fakeMp3Buf[1] = 0xfb; fakeMp3Buf[2] = 0x90; fakeMp3Buf[3] = 0x00;
  fs.writeFileSync(fakeMp3Path, fakeMp3Buf);

  const orchestrator = new CoachOrchestrator({
    budgetGuard: guard,
    vault,
    stateDir: path.join(dir, 'jobs'),
    mediaConvertFn: async ({ outputWavPath }) => {
      fs.writeFileSync(outputWavPath, wavBuf);
      return { ok: true, outputPath: outputWavPath };
    }
  });

  const run = await orchestrator.runPipeline({
    meetingId: 'mp3-dsp-check',
    title: 'Trening emisji mp3',
    explicitProfile: 'prywatne',
    recordingConsent: true,
    cloudAiAuthorized: false,
    audioFilePath: fakeMp3Path,
    transcriptText: 'Iwo 00:00: Decyzja: zamykamy ten etap do piątku.',
    userSpeaker: 'Iwo',
    mode: 'offline_local'
  });
  assert.equal(run.status, 'completed');
  const recId = vault.listProfileRecordIds({ profileId: 'prywatne', kind: 'reports' })[0];
  assert.ok(recId, 'Saved report recordId exists in Vault');
  const stored = vault.readEncryptedRecord({ profileId: 'prywatne', kind: 'reports', recordId: recId });
  assert.equal(stored.report.analysisProvider, 'mock_offline');
  assert.equal(stored.report.voiceCoach.objectiveMeasurements.paceWpm, null);
  assert.equal(stored.report.voiceCoach.objectiveMeasurements.pitchMeanHz, null);
  assert.equal(stored.report.voiceCoach.subjectiveObservations.dictionScore, null);
  assert.equal(stored.report.voiceCoach.subjectiveObservations.intonationScore, null);
  assert.equal(stored.report.voiceCoach.audioQualityBlocked,true);
  assert.equal(stored.report.voiceCoach.objectiveMeasurements.pitchStdDevHz,null);

  const practiceWav = path.join(dir, 'practice-b.wav');
  fs.writeFileSync(practiceWav, wavBuf);
  const api = createCoachApiHandler({ vault, budgetGuard: guard, orchestrator });
  const abRes = await api({
    action: 'analyze_ab_practice',
    profileId: 'prywatne',
    recordId: recId,
    wavPath: practiceWav
  });
  assert.equal(abRes.ok, true);
  assert.match(abRes.comparisonWarning, /Warunki i źródła/);
  assert.equal(abRes.practice.status,'not_evaluated','continuous tone has no reliable speech/noise contrast');
  assert.equal(abRes.matched.status,'not_evaluated');
  assert.equal(abRes.baseline,null);
  assert.ok(abRes.comparison && abRes.comparison.deltas);
});
