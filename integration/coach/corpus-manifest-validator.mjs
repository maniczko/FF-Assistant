/**
 * FF-262..FF-267 (T-01..T-06): Offline voice corpus specification, WAV/manifest validator,
 * anonymous appRun extractor for validation-comparator.mjs, and FF-267 blind trainer pack builder.
 *
 * Privacy fail-closed guarantee:
 *   - Runs 100% locally ($0.00, zero network).
 *   - Enforces written consent confirmation for external lector recordings (K1–K2, FF-263).
 *   - Emitted anonymous summaries and appRuns contain ZERO file paths, WAV names, speaker names, or transcripts.
 */

import fs from 'node:fs';
import path from 'node:path';
import { readWavPcm16FromFile, computeVadAndAcoustics } from './vad-segmenter.mjs';
import { READING_TEXT, PRESSURE_QUESTIONS } from './voice-baseline.mjs';
import { blindCards } from './blind-assessment.mjs';
import { DSP_METRICS } from './validation-comparator.mjs';

export const CORPUS_SCRIPTS = Object.freeze({
  readingText: READING_TEXT,
  pressureQuestions: PRESSURE_QUESTIONS
});

export const CORPUS_SPEC = Object.freeze([
  // FF-262 (T-01): User corpus I1–I4
  { id: 'I1', task: 'FF-262', group: 'T01', takeType: 'corpus', minSec: 25, maxSec: 75, minSnrDb: 15, maxClipPct: 0.5, writtenConsentRequired: false, defaultLanguage: 'pl', defaultScenario: 'update', label: 'Czytanie tekstu z Mapy głosu (~45 s, mikrofon ~15 cm)' },
  { id: 'I2', task: 'FF-262', group: 'T01', takeType: 'corpus', minSec: 40, maxSec: 90, minSnrDb: 15, maxClipPct: 0.5, writtenConsentRequired: false, defaultLanguage: 'pl', defaultScenario: 'update', label: 'Mowa swobodna (~60 s)' },
  { id: 'I3', task: 'FF-262', group: 'T01', takeType: 'corpus', minSec: 18, maxSec: 50, minSnrDb: 15, maxClipPct: 0.5, writtenConsentRequired: false, defaultLanguage: 'pl', defaultScenario: 'objection', label: 'Odpowiedź pod presją (~30 s)' },
  { id: 'I4', task: 'FF-262', group: 'T01', takeType: 'corpus', minSec: 90, maxSec: 240, minSnrDb: 12, maxClipPct: 0.8, writtenConsentRequired: false, defaultLanguage: 'pl', defaultScenario: 'decision', label: 'Fragment spotkania 2–3 min z Fireflies (też dla FF-261)' },

  // FF-263 (T-02): Positive controls K1–K2 (external lector)
  { id: 'K1', task: 'FF-263', group: 'T02', takeType: 'corpus', minSec: 25, maxSec: 75, minSnrDb: 18, maxClipPct: 0.3, writtenConsentRequired: true, defaultLanguage: 'pl', defaultScenario: 'update', label: 'Lektor / dziennikarz radiowy #1 (tekst I1, pisemna zgoda)' },
  { id: 'K2', task: 'FF-263', group: 'T02', takeType: 'corpus', minSec: 25, maxSec: 75, minSnrDb: 18, maxClipPct: 0.3, writtenConsentRequired: true, defaultLanguage: 'pl', defaultScenario: 'update', label: 'Lektor / dziennikarz radiowy #2 (tekst I1, pisemna zgoda)' },

  // FF-264 (T-03): Negative controls N1–N6 (one deliberate issue each on text I1)
  { id: 'N1', task: 'FF-264', group: 'T03', takeType: 'corpus', minSec: 18, maxSec: 65, minSnrDb: 15, maxClipPct: 0.5, writtenConsentRequired: false, defaultLanguage: 'pl', defaultScenario: 'update', label: 'Kontrola negatywna: o ~25% szybciej' },
  { id: 'N2', task: 'FF-264', group: 'T03', takeType: 'corpus', minSec: 25, maxSec: 75, minSnrDb: 15, maxClipPct: 0.5, writtenConsentRequired: false, defaultLanguage: 'pl', defaultScenario: 'update', label: 'Kontrola negatywna: monotonnie (FF-273)' },
  { id: 'N3', task: 'FF-264', group: 'T03', takeType: 'corpus', minSec: 25, maxSec: 75, minSnrDb: 15, maxClipPct: 0.5, writtenConsentRequired: false, defaultLanguage: 'pl', defaultScenario: 'update', label: 'Kontrola negatywna: antykadencja na końcach zdań (FF-260)' },
  { id: 'N4', task: 'FF-264', group: 'T03', takeType: 'corpus', minSec: 25, maxSec: 75, minSnrDb: 15, maxClipPct: 0.5, writtenConsentRequired: false, defaultLanguage: 'pl', defaultScenario: 'update', label: 'Kontrola negatywna: połykanie końcówek' },
  { id: 'N5', task: 'FF-264', group: 'T03', takeType: 'corpus', minSec: 25, maxSec: 80, minSnrDb: 15, maxClipPct: 0.5, writtenConsentRequired: false, defaultLanguage: 'pl', defaultScenario: 'update', label: 'Kontrola negatywna: ok. 5 „yyy”/min (FF-258)' },
  { id: 'N6', task: 'FF-264', group: 'T03', takeType: 'corpus', minSec: 25, maxSec: 75, minSnrDb: 5, maxClipPct: 0.5, writtenConsentRequired: false, defaultLanguage: 'pl', defaultScenario: 'update', label: 'Kontrola negatywna: mikrofon ~1 m od ust (FF-272)' },

  // FF-265 (T-04): Mic gain pair for R1 stability test
  { id: 'I1_gain_low', task: 'FF-265', group: 'T04', takeType: 'gain_low', baseSampleId: 'I1', minSec: 25, maxSec: 75, minSnrDb: 12, maxClipPct: 0.5, writtenConsentRequired: false, defaultLanguage: 'pl', defaultScenario: 'update', label: 'I1 przy obniżonym wzmocnieniu mikrofonu (R1)' },
  { id: 'I1_gain_high', task: 'FF-265', group: 'T04', takeType: 'gain_high', baseSampleId: 'I1', minSec: 25, maxSec: 75, minSnrDb: 15, maxClipPct: 0.5, writtenConsentRequired: false, defaultLanguage: 'pl', defaultScenario: 'update', label: 'I1 przy podwyższonym wzmocnieniu mikrofonu bez przesteru (R1)' }
]);

const SPEC_BY_ID = new Map(CORPUS_SPEC.map(s => [s.id, s]));
const SAFE_ID_RE = /^[A-Za-z0-9_.-]{1,48}$/;
const FORBIDDEN_AUDIO_OR_PATH_RE = /(?:data:audio\/|\.(?:wav|mp3|m4a|flac|ogg|opus)\b|[A-Za-z]:\\|\/Users\/|\/home\/)/i;
const FORBIDDEN_KEY_RE = /audio|wav|filePath|path|transcript|speakerName|email/i;

function roundNum(val, digits = 3) {
  return typeof val === 'number' && Number.isFinite(val) ? Number(val.toFixed(digits)) : null;
}

function assertPrivacyClean(value, hint = 'output') {
  if (typeof value === 'string') {
    if (FORBIDDEN_AUDIO_OR_PATH_RE.test(value)) {
      throw new Error(`corpus_privacy_violation:${hint}`);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) assertPrivacyClean(value[i], `${hint}[${i}]`);
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEY_RE.test(k) && v !== null && v !== undefined) {
        throw new Error(`corpus_forbidden_field:${k}`);
      }
      assertPrivacyClean(v, `${hint}.${k}`);
    }
  }
}

/**
 * Maps local vad-segmenter.mjs acoustics to the anonymous validation-comparator.mjs DSP_METRICS table.
 * Missing or unmeasurable metrics remain strictly null (never coerced to 0).
 */
export function extractDspMetricsFromAnalysis(analysis) {
  const m = analysis?.objectiveMetrics || {};
  const meanHz = typeof m.pitchMeanHz === 'number' && m.pitchMeanHz > 0 ? m.pitchMeanHz : null;
  const stdHz = typeof m.pitchStdDevHz === 'number' && m.pitchStdDevHz >= 0 ? m.pitchStdDevHz : null;
  const f0StdSemitones = meanHz !== null && stdHz !== null
    ? roundNum(12 * Math.log2((meanHz + stdHz) / meanHz), 3)
    : null;

  const evaluatedEndings = Number(m.evaluatedEndings || 0);
  // vad-segmenter.mjs stores dropDb = bodyDb - tailDb (positive = fade).
  // validation-comparator.mjs & Measure-PraatGold.py use tailDb - bodyDb (negative = fade).
  const endingFadeDb = evaluatedEndings > 0 && typeof m.endingFadeDbAvg === 'number' && Number.isFinite(m.endingFadeDbAvg)
    ? roundNum(-m.endingFadeDbAvg, 2)
    : null;

  const segments = Array.isArray(analysis?.segments) ? analysis.segments : [];
  const contoured = segments.filter(s => s?.ending?.contour === 'fall' || s?.ending?.contour === 'level' || s?.ending?.contour === 'rise');
  const cadenceRate = contoured.length
    ? roundNum(contoured.filter(s => s.ending.contour === 'fall').length / contoured.length, 3)
    : null;

  const raw = {
    f0MedianHz: roundNum(meanHz, 2),
    f0StdSemitones,
    pitchRangeSt: roundNum(m.pitchRangeSemitones, 2),
    speechRateSps: roundNum(m.syllableRateHz, 3),
    endingFadeDb,
    cadenceRate,
    fillerCount: null, // acoustic-only DSP never invents lexical filler counts
    hnrDb: roundNum(m.phonation?.hnrDbMedian, 2),
    lufs: roundNum(m.integratedLufs, 2)
  };
  return Object.fromEntries(DSP_METRICS.map(k => [k, raw[k] ?? null]));
}

export function validateCorpusSample({
  sampleId,
  filePath,
  meta = {},
  allowShortTestOverride = false
} = {}) {
  if (typeof sampleId !== 'string' || !SAFE_ID_RE.test(sampleId) || FORBIDDEN_AUDIO_OR_PATH_RE.test(sampleId)) {
    throw new Error('corpus_invalid_sample_id');
  }
  const spec = SPEC_BY_ID.get(sampleId) || {
    id: sampleId,
    task: 'CUSTOM',
    group: 'CUSTOM',
    takeType: 'corpus',
    minSec: 15,
    maxSec: 300,
    minSnrDb: 12,
    maxClipPct: 0.5,
    writtenConsentRequired: false,
    defaultLanguage: 'pl',
    defaultScenario: 'update'
  };

  const issues = [];
  const warnings = [];

  if (spec.writtenConsentRequired) {
    if (meta?.writtenConsentConfirmed !== true) {
      issues.push('missing_written_consent');
    }
    if (typeof meta?.cloudExportAllowed !== 'boolean') {
      issues.push('missing_cloud_export_policy');
    }
  }

  const parsed = readWavPcm16FromFile(filePath);
  if (!parsed) {
    return {
      sampleId,
      task: spec.task,
      group: spec.group,
      ok: false,
      issues: [...issues, 'invalid_or_missing_pcm16_wav'],
      warnings,
      technical: null,
      appRun: null
    };
  }

  const { samples, sampleRateHz } = parsed;
  if (sampleRateHz < 16000 || sampleRateHz > 48000) {
    issues.push(`unsupported_sample_rate:${sampleRateHz}`);
  }

  const analysis = computeVadAndAcoustics({
    pcm16Samples: samples,
    sampleRateHz,
    adaptiveNoiseThreshold: true
  });
  const m = analysis.objectiveMetrics;
  const durationSec = roundNum(analysis.durationMs / 1000, 2);
  const speechRatio = roundNum(analysis.speechRatio, 3);

  if (!allowShortTestOverride) {
    if (durationSec < spec.minSec) issues.push(`duration_too_short:${durationSec}s<${spec.minSec}s`);
    if (durationSec > spec.maxSec) issues.push(`duration_too_long:${durationSec}s>${spec.maxSec}s`);
  } else if (durationSec <= 0.4) {
    issues.push(`duration_too_short:${durationSec}s`);
  }

  if (speechRatio < 0.15) {
    issues.push(`low_speech_ratio:${speechRatio}`);
  }
  if (typeof m.clippingRatioPct === 'number' && m.clippingRatioPct > spec.maxClipPct) {
    issues.push(`clipping_exceeded:${m.clippingRatioPct}%>${spec.maxClipPct}%`);
  }
  if (typeof m.snrDb === 'number' && m.snrDb < spec.minSnrDb) {
    issues.push(`low_snr:${m.snrDb}dB<${spec.minSnrDb}dB`);
  }
  if (typeof m.snrDb === 'number' && m.snrDb < 30 && sampleId !== 'N6') {
    warnings.push('snr_below_30db_hnr_gated');
  }

  const metrics = extractDspMetricsFromAnalysis(analysis);
  const appRun = {
    sampleId: spec.baseSampleId || sampleId,
    takeType: spec.takeType,
    metrics,
    scores: {}
  };

  const result = {
    sampleId,
    task: spec.task,
    group: spec.group,
    ok: issues.length === 0,
    issues,
    warnings,
    technical: {
      sampleRateHz,
      durationSec,
      speechRatio,
      snrDb: roundNum(m.snrDb, 1),
      clippingRatioPct: roundNum(m.clippingRatioPct, 3),
      peakDbfs: roundNum(m.peakDbfs, 2),
      integratedLufs: roundNum(m.integratedLufs, 2),
      qualityGrade: m.qualityGrade || 'poor'
    },
    consent: spec.writtenConsentRequired
      ? {
          writtenConsentConfirmed: meta?.writtenConsentConfirmed === true,
          cloudExportAllowed: meta?.cloudExportAllowed === true
        }
      : null,
    blindMeta: {
      permission: ['synthetic', 'approved'].includes(meta?.permission) ? meta.permission : 'approved',
      language: ['pl', 'en'].includes(meta?.language) ? meta.language : spec.defaultLanguage,
      scenario: ['objection', 'update', 'decision', 'escalation', 'question'].includes(meta?.scenario)
        ? meta.scenario
        : spec.defaultScenario
    },
    appRun
  };
  assertPrivacyClean(result, `sample[${sampleId}]`);
  return result;
}

export function validateCorpusDirectory({
  corpusDir,
  manifest = null,
  minGainSeparationDb = 4.0,
  allowShortTestOverride = false
} = {}) {
  if (!corpusDir || !fs.existsSync(corpusDir)) {
    throw new Error('corpus_dir_not_found');
  }

  let manifestObj = manifest;
  if (!manifestObj) {
    const manifestPath = path.join(corpusDir, 'manifest.json');
    if (fs.existsSync(manifestPath)) {
      manifestObj = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    }
  }

  const entryById = new Map();
  if (manifestObj && Array.isArray(manifestObj.samples)) {
    for (const item of manifestObj.samples) {
      if (!item || typeof item !== 'object') continue;
      const sid = String(item.sampleId || '').trim();
      if (!sid) continue;
      if (entryById.has(sid)) throw new Error(`corpus_duplicate_sample:${sid}`);
      entryById.set(sid, item);
    }
  } else {
    for (const spec of CORPUS_SPEC) {
      const candidate = path.join(corpusDir, `${spec.id}.wav`);
      if (fs.existsSync(candidate)) {
        entryById.set(spec.id, { sampleId: spec.id, file: `${spec.id}.wav` });
      }
    }
  }

  const results = [];
  const byId = new Map();
  const missingIds = [];

  for (const spec of CORPUS_SPEC) {
    const entry = entryById.get(spec.id);
    if (!entry) {
      missingIds.push(spec.id);
      continue;
    }
    const rel = typeof entry.file === 'string' && entry.file.trim() ? entry.file.trim() : `${spec.id}.wav`;
    const resolved = path.resolve(corpusDir, rel);
    const checked = validateCorpusSample({
      sampleId: spec.id,
      filePath: resolved,
      meta: entry,
      allowShortTestOverride
    });
    results.push(checked);
    byId.set(spec.id, checked);
  }

  // Also validate any additional custom samples declared in manifest
  for (const [sid, entry] of entryById.entries()) {
    if (SPEC_BY_ID.has(sid)) continue;
    const rel = typeof entry.file === 'string' && entry.file.trim() ? entry.file.trim() : `${sid}.wav`;
    const resolved = path.resolve(corpusDir, rel);
    const checked = validateCorpusSample({
      sampleId: sid,
      filePath: resolved,
      meta: entry,
      allowShortTestOverride
    });
    results.push(checked);
    byId.set(sid, checked);
  }

  // FF-265 (T-04): Gain pair separation check
  const gainLow = byId.get('I1_gain_low') || null;
  const gainHigh = byId.get('I1_gain_high') || null;
  let gainDeltaLufs = null;
  const gainIssues = [];
  if (!gainLow || !gainHigh) {
    gainIssues.push('missing_gain_pair');
  } else if (gainLow.technical && gainHigh.technical) {
    const lo = gainLow.technical.integratedLufs;
    const hi = gainHigh.technical.integratedLufs;
    if (typeof lo === 'number' && typeof hi === 'number') {
      gainDeltaLufs = roundNum(hi - lo, 2);
      if (gainDeltaLufs < minGainSeparationDb) {
        gainIssues.push(`gain_separation_too_small:${gainDeltaLufs}dB<${minGainSeparationDb}dB`);
      }
    } else {
      gainIssues.push('gain_lufs_unavailable');
    }
    if (!gainLow.ok) gainIssues.push('gain_low_failed_quality');
    if (!gainHigh.ok) gainIssues.push('gain_high_failed_quality');
  } else {
    gainIssues.push('gain_pair_unreadable');
  }

  const groupReady = (ids, extraIssues = []) => {
    const missing = ids.filter(id => !byId.has(id));
    const failed = ids.filter(id => byId.has(id) && !byId.get(id).ok);
    return {
      required: ids.length,
      present: ids.length - missing.length,
      passed: ids.filter(id => byId.get(id)?.ok).length,
      missing,
      failed,
      extraIssues,
      ready: missing.length === 0 && failed.length === 0 && extraIssues.length === 0
    };
  };

  const gates = {
    T01_FF262: groupReady(['I1', 'I2', 'I3', 'I4']),
    T02_FF263: groupReady(['K1', 'K2']),
    T03_FF264: groupReady(['N1', 'N2', 'N3', 'N4', 'N5', 'N6']),
    T04_FF265: groupReady(['I1', 'I1_gain_low', 'I1_gain_high'], gainIssues)
  };

  const corpusRuns = results
    .filter(r => r.ok && r.appRun && r.appRun.takeType === 'corpus')
    .map(r => r.appRun);

  const repeatabilityRuns = [];
  if (byId.get('I1')?.ok && byId.get('I1')?.appRun) {
    repeatabilityRuns.push({ ...byId.get('I1').appRun, sampleId: 'I1', takeType: 'repeat', runIndex: 1 });
  }
  if (gainLow?.ok && gainLow?.appRun) {
    repeatabilityRuns.push({ ...gainLow.appRun, sampleId: 'I1', takeType: 'gain_low', runIndex: 4 });
  }
  if (gainHigh?.ok && gainHigh?.appRun) {
    repeatabilityRuns.push({ ...gainHigh.appRun, sampleId: 'I1', takeType: 'gain_high', runIndex: 5 });
  }

  const report = {
    schemaVersion: 1,
    task: 'FF-262_to_FF-265_CORPUS_VALIDATION',
    generatedAtUtc: new Date().toISOString(),
    allReady: Object.values(gates).every(g => g.ready),
    gainPairCheck: {
      deltaLufs: gainDeltaLufs,
      minRequiredDb: minGainSeparationDb,
      ok: gainIssues.length === 0,
      issues: gainIssues
    },
    gates,
    missingIds,
    samples: results.map(({ sampleId, task, group, ok, issues, warnings, technical, consent }) => ({
      sampleId,
      task,
      group,
      ok,
      issues,
      warnings,
      technical,
      ...(consent ? { consent } : {})
    })),
    appRuns: corpusRuns,
    repeatabilitySeedRuns: repeatabilityRuns
  };

  assertPrivacyClean(report, 'corpus_validation_report');
  return report;
}

/**
 * FF-267 (T-06): Builds two shuffled blind trainer decks + coordinator key compatible with scoreBlind().
 */
export function buildTrainerBlindPack(samples = []) {
  if (!Array.isArray(samples) || !samples.length) {
    throw new Error('blind_pack_samples_required');
  }
  const sampleOrder = [];
  const normalized = samples.map((s) => {
    const sid = String(s.sampleId || '').trim();
    if (!SAFE_ID_RE.test(sid) || FORBIDDEN_AUDIO_OR_PATH_RE.test(sid)) {
      throw new Error(`blind_pack_invalid_sample_id:${sid}`);
    }
    sampleOrder.push(sid);
    return {
      permission: ['synthetic', 'approved'].includes(s.permission) ? s.permission : 'approved',
      language: ['pl', 'en'].includes(s.language) ? s.language : 'pl',
      scenario: ['objection', 'update', 'decision', 'escalation', 'question'].includes(s.scenario) ? s.scenario : 'update'
    };
  });

  const { cards, key } = blindCards(normalized);
  const pack = {
    schemaVersion: 1,
    task: 'FF-267_T06',
    sampleOrder,
    trainerA: cards[0],
    trainerB: cards[1],
    key
  };
  assertPrivacyClean(pack, 'trainer_blind_pack');
  return pack;
}
