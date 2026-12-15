import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  planWarmup,
  computeWarmthLowBandRatio,
  emptyWarmupState,
  recordSss,
  recordHum,
  recordHygiene,
  summarizeWarmupState,
  VOICE_HYGIENE_CHECKLIST,
  PHONIATRIC_ALERT
} from '../coach/voice-warmup.mjs';
import { CoachProfileVault } from '../coach/profile-vault.mjs';
import { createCoachApiHandler } from '../coach/explorer-coach-routes.mjs';

const SR = 16000;

// Hum-like tone: f0 plus harmonics; `brightness` scales the high harmonics (>600 Hz).
function synthHum({ f0 = 150, seconds = 3, amp = 6000, brightness = 0.2, leadSilenceSec = 0.5 } = {}) {
  const lead = Math.round(leadSilenceSec * SR);
  const n = lead + Math.round(seconds * SR);
  const out = new Int16Array(n);
  let seed = 3;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff - 0.5; };
  for (let i = 0; i < n; i += 1) {
    let v = 0;
    if (i >= lead) {
      const t = (i - lead) / SR;
      for (let h = 1; h <= 20; h += 1) {
        const hz = f0 * h;
        if (hz > 4000) break;
        const gain = hz <= 600 ? 1 / h : brightness;
        v += gain * Math.sin(2 * Math.PI * hz * t);
      }
      v *= amp / 2;
    }
    out[i] = Math.max(-32767, Math.min(32767, Math.round(v + 30 * rnd())));
  }
  return out;
}

function writeWav(file, samples) {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write('RIFF', 0, 'ascii'); buf.writeUInt32LE(36 + samples.length * 2, 4); buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii'); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii'); buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i += 1) buf.writeInt16LE(samples[i], 44 + i * 2);
  fs.writeFileSync(file, buf);
}

test('FF-252: full plan fits 5-10 min, quick plan is ~3 min, both with 4 steps', () => {
  const full = planWarmup('full');
  const quick = planWarmup('quick');
  assert.equal(full.steps.length, 4);
  assert.deepEqual(full.steps.map(s => s.id), ['release', 'sss', 'hum', 'articulation']);
  assert.ok(full.totalMinutes >= 5 && full.totalMinutes <= 10, `full ${full.totalMinutes}`);
  assert.ok(quick.totalMinutes >= 2.5 && quick.totalMinutes <= 3.5, `quick ${quick.totalMinutes}`);
  assert.equal(full.steps[3].tongueTwisters.length, 2);
});

test('FF-252 DSP: warmthLowBandRatio is high for a dark hum, lower for a bright one, null for silence', () => {
  const dark = computeWarmthLowBandRatio({ pcm16Samples: synthHum({ brightness: 0.02 }), sampleRateHz: SR });
  const bright = computeWarmthLowBandRatio({ pcm16Samples: synthHum({ brightness: 0.6 }), sampleRateHz: SR });
  assert.ok(dark.warmthLowBandRatio > 0.9, `dark ${dark.warmthLowBandRatio}`);
  assert.ok(bright.warmthLowBandRatio < dark.warmthLowBandRatio - 0.2, `bright ${bright.warmthLowBandRatio}`);
  assert.ok(dark.voicedSec >= 2.5 && dark.voicedSec <= 3.2, `voiced ${dark.voicedSec}`);
  // Regression: a continuous hum with no leading silence must still be measured.
  const continuous = computeWarmthLowBandRatio({ pcm16Samples: synthHum({ brightness: 0.02, leadSilenceSec: 0 }), sampleRateHz: SR });
  assert.ok(continuous.warmthLowBandRatio > 0.9, `continuous ${continuous.warmthLowBandRatio}`);
  const roomNoiseOnly = new Int16Array(SR * 2);
  for (let i = 0; i < roomNoiseOnly.length; i += 1) roomNoiseOnly[i] = Math.round(Math.sin(i * 12.9898) * 40);
  assert.equal(computeWarmthLowBandRatio({ pcm16Samples: roomNoiseOnly, sampleRateHz: SR }).warmthLowBandRatio, null, 'room noise below -50 dBFS is not measured');
  const silent = computeWarmthLowBandRatio({ pcm16Samples: new Int16Array(SR), sampleRateHz: SR });
  assert.equal(silent.warmthLowBandRatio, null);
  assert.equal(computeWarmthLowBandRatio({ pcm16Samples: new Int16Array(10) }).warmthLowBandRatio, null);
});

test('FF-252: sss record keeps the best exhale and rejects implausible values', () => {
  let s = emptyWarmupState('prywatne');
  let r = recordSss(s, 18.24, '2026-12-15T08:00:00Z');
  assert.equal(r.isRecord, true);
  assert.equal(r.state.sssBestSec, 18.2);
  r = recordSss(r.state, 12, '2026-12-15T08:01:00Z');
  assert.equal(r.isRecord, false);
  assert.equal(r.state.sssBestSec, 18.2);
  r = recordSss(r.state, 25.5, '2026-12-15T08:02:00Z');
  assert.equal(r.state.sssBestSec, 25.5);
  assert.equal(r.state.sssHistory.length, 3);
  assert.throws(() => recordSss(s, 0.2), /invalid_sss_seconds/);
  assert.throws(() => recordSss(s, 500), /invalid_sss_seconds/);
  assert.throws(() => recordSss(s, 'abc'), /invalid_sss_seconds/);
  s = r.state;
  assert.equal(summarizeWarmupState(s).sssLastSec, 25.5);
});

test('FF-252: hygiene checklist is stored per day, ignores unknown keys and counts a streak', () => {
  let s = emptyWarmupState('prywatne');
  const all = Object.fromEntries(VOICE_HYGIENE_CHECKLIST.map(c => [c.id, true]));
  s = recordHygiene(s, { checks: all, date: '2026-12-13' });
  s = recordHygiene(s, { checks: { hydration: true, no_throat_clearing: true, voice_rest: true, hack: true }, date: '2026-12-14' });
  s = recordHygiene(s, { checks: { hydration: true }, date: '2026-12-15' });
  s = recordHygiene(s, { checks: all, date: '2026-12-15' });
  assert.equal(s.hygieneLog.length, 3);
  assert.equal(Object.hasOwn(s.hygieneLog[1].checks, 'hack'), false);
  const sum = summarizeWarmupState(s, '2026-12-15');
  assert.equal(sum.hygieneToday.done, VOICE_HYGIENE_CHECKLIST.length);
  assert.equal(sum.hygieneStreakDays, 3);
  assert.equal(summarizeWarmupState(recordHygiene(s, { checks: { hydration: true }, date: '2026-12-15' }), '2026-12-15').hygieneStreakDays, 0);
  assert.match(PHONIATRIC_ALERT, /foniatr/);
});

test('FF-252: hum entry returns the previous measurement of the same syllable', () => {
  let s = emptyWarmupState('prywatne');
  s = recordHum(s, { syllable: 'm', measurement: { warmthLowBandRatio: 0.7 } }).state;
  s = recordHum(s, { syllable: 'n', measurement: { warmthLowBandRatio: 0.6 } }).state;
  const r = recordHum(s, { syllable: 'm', measurement: { warmthLowBandRatio: 0.8 } });
  assert.equal(r.previous.warmthLowBandRatio, 0.7);
  assert.equal(summarizeWarmupState(r.state).latestHum.m.warmthLowBandRatio, 0.8);
  assert.throws(() => recordHum(s, { syllable: 'x', measurement: {} }), /invalid_hum_syllable/);
});

test('FF-252 routes: offline $0.00, consent gate for hums, encrypted per-profile vault state', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-voice-warmup-'));
  const vault = new CoachProfileVault({ rootDir: path.join(dir, 'vault'), masterSecret: 'secret-ff252-voice-warmup-0123456789' });
  const budgetGuard = {
    config: { models: {} },
    getWalletStatus: () => ({ remainingUsd: 1 }),
    reserve: () => { throw Error('budget must not be used by the warm-up'); },
    commit: () => { throw Error('budget must not be used by the warm-up'); }
  };
  const handler = createCoachApiHandler({ vault, budgetGuard });
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => { throw Error('warm-up must stay offline'); };
  try {
    const wav = path.join(dir, 'hum-m.wav');
    writeWav(wav, synthHum({ brightness: 0.05 }));

    const plan = await handler({ action: 'get_voice_warmup', profileId: 'prywatne' });
    assert.equal(plan.ok, true);
    assert.equal(plan.costUsd, 0);
    assert.equal(plan.hygieneChecklist.length, VOICE_HYGIENE_CHECKLIST.length);
    assert.equal(plan.summary.sssBestSec, null);

    const sss = await handler({ action: 'save_sss_record', profileId: 'prywatne', seconds: 21.3 });
    assert.equal(sss.ok, true);
    assert.equal(sss.isRecord, true);
    assert.equal((await handler({ action: 'save_sss_record', profileId: 'prywatne', seconds: 999 })).reason, 'invalid_sss_seconds');

    const refused = await handler({ action: 'analyze_hum', profileId: 'prywatne', syllable: 'm', recordingConsent: false, audioFilePath: wav });
    assert.equal(refused.reason, 'recording_consent_required');
    const hum = await handler({ action: 'analyze_hum', profileId: 'prywatne', syllable: 'm', recordingConsent: true, audioFilePath: wav });
    assert.equal(hum.ok, true);
    assert.ok(hum.measurement.warmthLowBandRatio > 0.8);
    assert.equal(hum.costUsd, 0);
    assert.equal((await handler({ action: 'analyze_hum', profileId: 'prywatne', syllable: 'm', recordingConsent: true })).reason, 'no_hum_recording');

    await handler({ action: 'save_voice_hygiene', profileId: 'prywatne', checks: { hydration: true } });
    const done = await handler({ action: 'complete_voice_warmup', profileId: 'prywatne', warmupMode: 'quick', completedSteps: ['release', 'sss', 'bogus'] });
    assert.deepEqual(done.summary.lastSession.completedSteps, ['release', 'sss']);
    assert.equal(done.summary.lastSession.mode, 'quick');

    const view = await handler({ action: 'get_view_data', view: 'training_center', profileId: 'prywatne' });
    assert.equal(view.voiceWarmup.summary.sssBestSec, 21.3);
    assert.equal(view.voiceWarmup.summary.latestHum.m.syllable, 'm');
    assert.equal(view.voiceWarmup.summary.hygieneToday.checks.hydration, true);

    const other = await handler({ action: 'get_voice_warmup', profileId: 'onedynamics' });
    assert.equal(other.summary.sssBestSec, null, 'state is isolated per profile');

    const file = path.join(dir, 'vault', 'profiles', 'prywatne', 'voice_warmup', 'state.enc.json');
    assert.ok(fs.existsSync(file));
    assert.ok(!fs.readFileSync(file, 'utf8').includes('sssBestSec'), 'stored encrypted');
  } finally {
    globalThis.fetch = realFetch;
  }
});
