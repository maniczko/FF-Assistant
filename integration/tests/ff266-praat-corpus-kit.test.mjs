import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  DSP_METRICS,
  evaluateCorpusValidation,
  evaluateRepeatabilityAndGain
} from '../coach/validation-comparator.mjs';
import { scoreBlind } from '../coach/blind-assessment.mjs';
import {
  CORPUS_SPEC,
  validateCorpusDirectory,
  buildTrainerBlindPack
} from '../coach/corpus-manifest-validator.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function synthPhraseWav(filePath, {
  sampleRateHz = 16000,
  phrases = 3,
  phraseSec = 1.1,
  pauseSec = 0.45,
  amplitude = 7500,
  f0Start = 165,
  f0End = 135,
  noiseAmp = 25
} = {}) {
  const chunks = [];
  let seed = 42;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };
  // Leading room noise so adaptive noise floor is clean
  const leadN = Math.round(0.35 * sampleRateHz);
  const lead = new Int16Array(leadN);
  for (let i = 0; i < leadN; i += 1) lead[i] = Math.round(rand() * noiseAmp);
  chunks.push(lead);

  for (let p = 0; p < phrases; p += 1) {
    const n = Math.round(phraseSec * sampleRateHz);
    const buf = new Int16Array(n);
    let phase = 0;
    for (let i = 0; i < n; i += 1) {
      const frac = i / Math.max(1, n - 1);
      const f0 = f0Start + (f0End - f0Start) * frac;
      phase += (2 * Math.PI * f0) / sampleRateHz;
      // Gentle syllable-like amplitude modulation (~4 Hz) + smooth fade
      const sylEnv = 0.65 + 0.35 * Math.sin(2 * Math.PI * 4.0 * (i / sampleRateHz));
      const edge = Math.min(1, i / (0.04 * sampleRateHz)) * Math.min(1, (n - 1 - i) / (0.04 * sampleRateHz));
      const sample = amplitude * sylEnv * edge * (0.8 * Math.sin(phase) + 0.2 * Math.sin(2 * phase)) + rand() * noiseAmp;
      buf[i] = Math.max(-32767, Math.min(32767, Math.round(sample)));
    }
    chunks.push(buf);
    const pN = Math.round(pauseSec * sampleRateHz);
    const pause = new Int16Array(pN);
    for (let i = 0; i < pN; i += 1) pause[i] = Math.round(rand() * noiseAmp);
    chunks.push(pause);
  }

  const total = chunks.reduce((acc, c) => acc + c.length, 0);
  const wav = Buffer.alloc(44 + total * 2);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36 + total * 2, 4);
  wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii');
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRateHz, 24);
  wav.writeUInt32LE(sampleRateHz * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(total * 2, 40);
  let off = 44;
  for (const c of chunks) {
    for (let i = 0; i < c.length; i += 1) {
      wav.writeInt16LE(c[i], off);
      off += 2;
    }
  }
  fs.writeFileSync(filePath, wav);
  return filePath;
}

test('FF-266 contract: Measure-PraatGold.py exports all 9 DSP_METRICS, privacy guards, and matches validation-comparator.mjs', () => {
  const pyPath = path.join(ROOT, 'scripts', 'Measure-PraatGold.py');
  assert.ok(fs.existsSync(pyPath), 'scripts/Measure-PraatGold.py must exist');
  const src = fs.readFileSync(pyPath, 'utf8');

  for (const metric of DSP_METRICS) {
    assert.ok(src.includes(`"${metric}"`), `Measure-PraatGold.py must define DSP metric "${metric}"`);
  }
  assert.match(src, /SAFE_ID_RE\s*=/, 'Measure-PraatGold.py must enforce SAFE_ID_RE');
  assert.match(src, /FORBIDDEN_KEY_RE\s*=/, 'Measure-PraatGold.py must enforce forbidden privacy keys');
  assert.match(src, /FORBIDDEN_VALUE_RE\s*=/, 'Measure-PraatGold.py must reject audio/path references');
  assert.match(src, /assert_no_audio_or_paths/, 'Measure-PraatGold.py must run privacy guard before write');
  assert.match(src, /to_pitch_ac/, 'Measure-PraatGold.py must use Praat autocorrelation F0');
  assert.match(src, /to_harmonicity_cc/, 'Measure-PraatGold.py must use Praat harmonicity HNR');
  assert.match(src, /compute_lufs_bs1770/, 'Measure-PraatGold.py must compute BS.1770-4 LUFS');

  // Synthetic Praat payload shaped identically to Measure-PraatGold.py output passes evaluateCorpusValidation cleanly
  const praatPayload = {
    schemaVersion: 1,
    task: 'FF-266_T05',
    tool: 'praat-parselmouth',
    generatedAtUtc: '2027-01-01T12:00:00Z',
    sampleCount: 4,
    praatReference: [
      { sampleId: 'I1', metrics: { f0MedianHz: 145.2, f0StdSemitones: 2.1, pitchRangeSt: 8.4, speechRateSps: 4.2, endingFadeDb: -2.4, cadenceRate: 0.85, fillerCount: null, hnrDb: 14.8, lufs: -18.2 } },
      { sampleId: 'I2', metrics: { f0MedianHz: 151.0, f0StdSemitones: 2.4, pitchRangeSt: 9.1, speechRateSps: 4.5, endingFadeDb: -2.8, cadenceRate: 0.80, fillerCount: null, hnrDb: 14.1, lufs: -18.6 } },
      { sampleId: 'K1', metrics: { f0MedianHz: 128.4, f0StdSemitones: 2.9, pitchRangeSt: 10.6, speechRateSps: 4.1, endingFadeDb: -1.6, cadenceRate: 0.95, fillerCount: 0, hnrDb: 16.9, lufs: -17.8 } },
      { sampleId: 'N2', metrics: { f0MedianHz: 143.8, f0StdSemitones: 0.9, pitchRangeSt: 3.4, speechRateSps: 4.3, endingFadeDb: -3.1, cadenceRate: 0.60, fillerCount: null, hnrDb: 13.7, lufs: -18.9 } }
    ]
  };
  const appRuns = praatPayload.praatReference.map(r => ({
    sampleId: r.sampleId,
    takeType: 'corpus',
    metrics: {
      ...r.metrics,
      f0MedianHz: Number((r.metrics.f0MedianHz + 0.5).toFixed(2)),
      speechRateSps: Number((r.metrics.speechRateSps + 0.05).toFixed(3))
    },
    scores: { voice: 4.0 }
  }));

  const evalReport = evaluateCorpusValidation({
    appRuns,
    praatReference: praatPayload.praatReference,
    thresholds: {
      approvedByHuman: true,
      minSamples: 4,
      praat: {
        f0MedianHz: { maxMae: 1.5, minSpearman: 0.9 },
        speechRateSps: { maxMae: 0.2, minSpearman: 0.9 },
        pitchRangeSt: { maxMae: 0.5, minSpearman: 0.9 }
      }
    }
  });
  assert.equal(evalReport.praatMatchedSamples, 4);
  assert.equal(evalReport.praat.f0MedianHz.status, 'PASS');
  assert.equal(evalReport.praat.speechRateSps.status, 'PASS');
  assert.equal(evalReport.praat.fillerCount.n, 1); // nulls were preserved, never coerced to 0

  // When real Python 3 is available (e.g. Ubuntu CI), compile and execute stdlib functions in Measure-PraatGold.py
  const pyBin = process.platform === 'win32' ? null : 'python3';
  if (pyBin && spawnSync(pyBin, ['--version'], { encoding: 'utf8' }).status === 0) {
    const pyCheck = `
import ast, importlib.util, json, math, pathlib
src = pathlib.Path(${JSON.stringify(pyPath)}).read_text(encoding="utf-8")
ast.parse(src, filename="Measure-PraatGold.py")
spec = importlib.util.spec_from_file_location("praat_gold", ${JSON.stringify(pyPath)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
sine = [0.25 * math.sin(2.0 * math.pi * 200.0 * i / 16000.0) for i in range(16000)]
lufs = mod.compute_lufs_bs1770(sine, 16000)
assert lufs is not None and -25.0 < lufs < -5.0, f"unexpected lufs: {lufs}"
payload = mod.build_reference_payload([
  {"sampleId": "I1", "metrics": {"f0MedianHz": 145.2, "lufs": lufs, "fillerCount": None}},
  {"sampleId": "K1", "metrics": {"f0MedianHz": 128.4, "lufs": lufs, "fillerCount": 0}}
])
blocked = False
try:
  mod.assert_no_audio_or_paths({"sampleId": "I1", "audioFile": "I1.wav"})
except ValueError:
  blocked = True
assert blocked, "privacy guard must reject forbidden fields"
print(json.dumps(payload))
`;
    const pyOut = execFileSync(pyBin, ['-B', '-c', pyCheck], { encoding: 'utf8' }).trim();
    const pyPayload = JSON.parse(pyOut);
    assert.equal(pyPayload.task, 'FF-266_T05');
    assert.equal(pyPayload.praatReference.length, 2);
    assert.equal(pyPayload.praatReference[0].metrics.fillerCount, null);
    const crossCheck = evaluateCorpusValidation({
      appRuns: [
        { sampleId: 'I1', takeType: 'corpus', metrics: { f0MedianHz: 145.0, lufs: pyPayload.praatReference[0].metrics.lufs } },
        { sampleId: 'K1', takeType: 'corpus', metrics: { f0MedianHz: 128.5, lufs: pyPayload.praatReference[1].metrics.lufs } }
      ],
      praatReference: pyPayload.praatReference,
      thresholds: { approvedByHuman: true, minSamples: 2, praat: { f0MedianHz: { maxMae: 1.0 } } }
    });
    assert.equal(crossCheck.praat.f0MedianHz.status, 'PASS');
  }
});

test('FF-262..FF-265 corpus validator: verifies full 14-sample corpus, gain separation, privacy hygiene, and comparator handoff', () => {
  const dir = makeTempDir('ff-corpus-kit-');
  try {
    const manifestSamples = [];
    for (const spec of CORPUS_SPEC) {
      const file = `${spec.id}.wav`;
      const amp = spec.id === 'I1_gain_low' ? 3200
        : spec.id === 'I1_gain_high' ? 11500
        : spec.id === 'N6' ? 4200
        : 7500;
      const noise = spec.id === 'N6' ? 350 : 25;
      synthPhraseWav(path.join(dir, file), {
        phrases: 3,
        phraseSec: 1.05,
        pauseSec: 0.45,
        amplitude: amp,
        noiseAmp: noise
      });
      manifestSamples.push({
        sampleId: spec.id,
        file,
        language: 'pl',
        scenario: spec.defaultScenario,
        permission: 'synthetic',
        ...(spec.writtenConsentRequired ? { writtenConsentConfirmed: true, cloudExportAllowed: false } : {})
      });
    }
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ schemaVersion: 1, samples: manifestSamples }, null, 2));

    const report = validateCorpusDirectory({ corpusDir: dir, allowShortTestOverride: true });
    assert.equal(report.allReady, true, `expected all gates ready, got ${JSON.stringify(report.gates)}`);
    assert.equal(report.gates.T01_FF262.ready, true);
    assert.equal(report.gates.T02_FF263.ready, true);
    assert.equal(report.gates.T03_FF264.ready, true);
    assert.equal(report.gates.T04_FF265.ready, true);
    assert.ok(report.gainPairCheck.deltaLufs >= 8.0, `expected strong gain separation, got ${report.gainPairCheck.deltaLufs}`);

    // Privacy check: serialized report contains zero paths or .wav references
    const json = JSON.stringify(report);
    assert.doesNotMatch(json, /\.wav/i);
    assert.doesNotMatch(json, /[A-Za-z]:\\/);

    // Repeatability seed runs plug directly into evaluateRepeatabilityAndGain (FF-265)
    const i1Seed = report.repeatabilitySeedRuns.find(r => r.takeType === 'repeat');
    const gainLow = report.repeatabilitySeedRuns.find(r => r.takeType === 'gain_low');
    const gainHigh = report.repeatabilitySeedRuns.find(r => r.takeType === 'gain_high');
    assert.ok(i1Seed && gainLow && gainHigh);

    const t04 = evaluateRepeatabilityAndGain({
      sampleId: 'I1',
      appRuns: [
        i1Seed,
        { ...i1Seed, runIndex: 2 },
        { ...i1Seed, runIndex: 3 },
        gainLow,
        gainHigh
      ],
      thresholds: {
        approvedByHuman: true,
        metrics: {
          f0MedianHz: { maxRepeatSpread: 1.0, maxGainDiff: 5.0 },
          lufs: { informational: true }
        }
      }
    });
    assert.equal(t04.samplesReady, true);
    assert.equal(t04.metrics.f0MedianHz.status, 'PASS');
    assert.equal(t04.metrics.lufs.status, 'INFORMATIONAL');

    // End-to-end CLI smoke with --out and --blind-out
    const outReport = path.join(dir, 'out', 'anonymous-report.json');
    const blindDir = path.join(dir, 'out', 'blind');
    const stdout = execFileSync(
      process.execPath,
      [path.join(ROOT, 'scripts', 'Validate-VoiceCorpus.mjs'), '--dir', dir, '--out', outReport, '--blind-out', blindDir, '--allow-short'],
      { encoding: 'utf8' }
    );
    assert.match(stdout, /ALL_READY: true/);
    assert.ok(fs.existsSync(outReport));
    assert.ok(fs.existsSync(path.join(blindDir, 'trainer-a.json')));
    assert.ok(fs.existsSync(path.join(blindDir, 'trainer-b.json')));
    assert.ok(fs.existsSync(path.join(blindDir, 'blind-key.json')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FF-263 & FF-265 fail-closed guards: rejects missing lector consent and insufficient mic gain separation', () => {
  const dir = makeTempDir('ff-corpus-failclosed-');
  try {
    for (const id of ['I1', 'K1', 'I1_gain_low', 'I1_gain_high']) {
      synthPhraseWav(path.join(dir, `${id}.wav`), {
        phrases: 3,
        phraseSec: 1.0,
        pauseSec: 0.4,
        amplitude: 7500 // same gain for both gain_low and gain_high -> must fail separation
      });
    }
    const manifest = {
      schemaVersion: 1,
      samples: [
        { sampleId: 'I1', file: 'I1.wav', permission: 'synthetic', language: 'pl', scenario: 'update' },
        { sampleId: 'K1', file: 'K1.wav', permission: 'synthetic', language: 'pl', scenario: 'update', writtenConsentConfirmed: false },
        { sampleId: 'I1_gain_low', file: 'I1_gain_low.wav', permission: 'synthetic', language: 'pl', scenario: 'update' },
        { sampleId: 'I1_gain_high', file: 'I1_gain_high.wav', permission: 'synthetic', language: 'pl', scenario: 'update' }
      ]
    };
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));

    const report = validateCorpusDirectory({ corpusDir: dir, allowShortTestOverride: true });
    assert.equal(report.allReady, false);
    const k1 = report.samples.find(s => s.sampleId === 'K1');
    assert.equal(k1.ok, false);
    assert.ok(k1.issues.includes('missing_written_consent'));
    assert.ok(k1.issues.includes('missing_cloud_export_policy'));
    assert.equal(report.gates.T02_FF263.ready, false);
    assert.equal(report.gainPairCheck.ok, false);
    assert.ok(report.gainPairCheck.issues.some(i => i.startsWith('gain_separation_too_small:')));
    assert.equal(report.gates.T04_FF265.ready, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FF-267 blind trainer pack: generates two shuffled decks compatible with scoreBlind() without revealing sample IDs', () => {
  const samples = Array.from({ length: 20 }, (_, i) => ({
    sampleId: `S${String(i + 1).padStart(2, '0')}`,
    permission: 'synthetic',
    language: i % 2 === 0 ? 'pl' : 'en',
    scenario: i % 2 === 0 ? 'update' : 'objection'
  }));
  const pack = buildTrainerBlindPack(samples);
  assert.equal(pack.trainerA.length, 20);
  assert.equal(pack.trainerB.length, 20);
  assert.doesNotMatch(JSON.stringify(pack.trainerA), /S01|S02|I1|K1|N1/);

  for (const deck of [pack.trainerA, pack.trainerB]) {
    for (const card of deck) {
      card.scores.voice = 4.0;
      card.scores.prosody = 3.5;
      card.timestampMs = 2400;
      card.strength = 'Wyraźna kadencja w zakończeniu.';
      card.exercise = 'Pauza 600 ms przed liczbą.';
      card.confidence = 'high';
      card.wrongSpeaker = false;
      card.unsupportedAudio = false;
    }
  }
  const aiScores = samples.map(() => ({ voice: 4.0, prosody: 3.5 }));
  const scored = scoreBlind(pack.key, [pack.trainerA, pack.trainerB], aiScores);
  assert.equal(scored.calibration.ready, true);
  assert.equal(scored.evidence.missingEvidence, 0);
  assert.equal(scored.humanEquivalenceVerified, false);
});
