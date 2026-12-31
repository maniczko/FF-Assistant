// FF-265 (T-04) & FF-270 (T-09): Offline Coach validation comparator.
// Compares structured JSON outputs from Voice Coach against:
//   - T-04 (FF-265): 3 repeated runs of the same sample (I1) + 2 microphone gain takes (gain_low vs gain_high)
//   - T-09 (FF-270): Praat/parselmouth reference tables, blind trainer decks (blind-assessment.mjs),
//                    and listener panel ratings (listenability & listeningEffort, 1..5).
// Operates strictly on anonymous JSON tables — ZERO WAV/audio files, ZERO personal paths or names.
// Missing values are always null (never coerced to 0).

import { dimensions as COACH_DIMENSIONS, agreement, scoreBlind } from './blind-assessment.mjs';

export { COACH_DIMENSIONS };

export const DSP_METRICS = Object.freeze([
  'f0MedianHz',
  'f0StdSemitones',
  'pitchRangeSt',
  'speechRateSps',
  'endingFadeDb',
  'cadenceRate',
  'fillerCount',
  'hnrDb',
  'lufs'
]);

export const LISTENER_METRICS = Object.freeze(['listenability', 'listeningEffort']);

const SAFE_ID_RE = /^[A-Za-z0-9_.-]{1,48}$/;
const FORBIDDEN_AUDIO_OR_PATH_RE = /(?:data:audio\/|\.(?:wav|mp3|m4a|flac|ogg|opus)\b|[A-Za-z]:\\|\/Users\/|\/home\/)/i;

function assertSafeId(value, label = 'id') {
  if (typeof value !== 'string' || !SAFE_ID_RE.test(value) || FORBIDDEN_AUDIO_OR_PATH_RE.test(value)) {
    throw new Error(`validation_invalid_${label}`);
  }
  return value;
}

function assertNoAudioOrPaths(value, pathHint = 'input') {
  if (typeof value === 'string') {
    if (FORBIDDEN_AUDIO_OR_PATH_RE.test(value)) {
      throw new Error(`validation_personal_or_audio_ref_blocked:${pathHint}`);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) assertNoAudioOrPaths(value[i], `${pathHint}[${i}]`);
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (/audio|wav|filePath|path|transcript|speakerName|email/i.test(k) && v !== null && v !== undefined) {
        throw new Error(`validation_forbidden_field:${k}`);
      }
      assertNoAudioOrPaths(v, `${pathHint}.${k}`);
    }
  }
}

function finiteOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function round4(value) {
  return typeof value === 'number' && Number.isFinite(value) ? Number(value.toFixed(4)) : null;
}

function mean(values) {
  return values.length ? values.reduce((s, x) => s + x, 0) / values.length : null;
}

function ranks(values) {
  return values.map(x => 1 + values.filter(y => y < x).length + (values.filter(y => y === x).length - 1) / 2);
}

export function pearsonCorrelation(xs, ys) {
  if (!Array.isArray(xs) || !Array.isArray(ys) || xs.length !== ys.length || xs.length < 2) return null;
  const mx = mean(xs);
  const my = mean(ys);
  let num = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < xs.length; i += 1) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    num += dx * dy;
    vx += dx * dx;
    vy += dy * dy;
  }
  const denom = Math.sqrt(vx * vy);
  return denom > 0 ? round4(num / denom) : null;
}

export function spearmanCorrelation(xs, ys) {
  if (!Array.isArray(xs) || !Array.isArray(ys) || xs.length !== ys.length || xs.length < 2) return null;
  return pearsonCorrelation(ranks(xs), ranks(ys));
}

export function continuousPairStats(pairs) {
  const valid = (Array.isArray(pairs) ? pairs : []).filter(
    pair => Array.isArray(pair) && pair.length === 2 && finiteOrNull(pair[0]) !== null && finiteOrNull(pair[1]) !== null
  );
  if (!valid.length) {
    return { n: 0, mae: null, rmse: null, bias: null, maxAbsError: null, pearson: null, spearman: null };
  }
  const appVals = valid.map(p => p[0]);
  const refVals = valid.map(p => p[1]);
  const diffs = valid.map(([a, r]) => a - r);
  const absDiffs = diffs.map(Math.abs);
  const sqDiffs = diffs.map(d => d * d);
  return {
    n: valid.length,
    mae: round4(mean(absDiffs)),
    rmse: round4(Math.sqrt(mean(sqDiffs))),
    bias: round4(mean(diffs)),
    maxAbsError: round4(Math.max(...absDiffs)),
    pearson: pearsonCorrelation(appVals, refVals),
    spearman: spearmanCorrelation(appVals, refVals)
  };
}

function sanitizeMetricMap(raw, allowlist) {
  const out = {};
  for (const key of allowlist) {
    out[key] = finiteOrNull(raw?.[key]);
  }
  return out;
}

function normalizeRun(run, idx) {
  if (!run || typeof run !== 'object') throw new Error(`validation_invalid_run:${idx}`);
  assertNoAudioOrPaths(run, `run[${idx}]`);
  const sampleId = assertSafeId(run.sampleId, 'sampleId');
  const takeType = ['repeat', 'gain_low', 'gain_high', 'corpus'].includes(run.takeType) ? run.takeType : 'corpus';
  const runIndex = Number.isInteger(run.runIndex) && run.runIndex >= 0 ? run.runIndex : idx;
  return {
    sampleId,
    takeType,
    runIndex,
    metrics: sanitizeMetricMap(run.metrics, DSP_METRICS),
    scores: sanitizeMetricMap(run.scores, COACH_DIMENSIONS)
  };
}

function checkThresholdPair({ repeatSpread, gainAbsDiff, spec, approvedByHuman, hasRepeat, hasGain }) {
  if (!hasRepeat && !hasGain) return 'PENDING_DATA';
  if (!spec || typeof spec !== 'object') return 'PENDING_THRESHOLD';
  const needRepeat = finiteOrNull(spec.maxRepeatSpread) !== null;
  const needGain = finiteOrNull(spec.maxGainDiff) !== null;
  if (!needRepeat && !needGain) return spec.informational ? 'INFORMATIONAL' : 'PENDING_THRESHOLD';
  if ((needRepeat && !hasRepeat) || (needGain && !hasGain)) return 'PENDING_DATA';
  const repeatOk = !needRepeat || repeatSpread <= spec.maxRepeatSpread;
  const gainOk = !needGain || gainAbsDiff <= spec.maxGainDiff;
  if (!repeatOk || !gainOk) return 'FAIL';
  return approvedByHuman ? 'PASS' : 'PENDING_THRESHOLD_APPROVAL';
}

/**
 * FF-265 (T-04): Evaluates repeatability (3 runs of the same sample I1) and
 * microphone gain stability (gain_low vs gain_high) across DSP metrics and 1..5 scores.
 */
export function evaluateRepeatabilityAndGain({
  sampleId,
  appRuns = [],
  thresholds = null
} = {}) {
  const safeSampleId = assertSafeId(sampleId, 'sampleId');
  if (thresholds !== null && thresholds !== undefined) assertNoAudioOrPaths(thresholds, 'thresholds');
  const normalized = (Array.isArray(appRuns) ? appRuns : []).map(normalizeRun).filter(r => r.sampleId === safeSampleId);

  const repeatRuns = normalized.filter(r => r.takeType === 'repeat');
  const gainLowRuns = normalized.filter(r => r.takeType === 'gain_low');
  const gainHighRuns = normalized.filter(r => r.takeType === 'gain_high');
  const gainLow = gainLowRuns[0] ?? null;
  const gainHigh = gainHighRuns[0] ?? null;

  const hasRequiredRepeats = repeatRuns.length >= 3;
  const hasRequiredGainPair = Boolean(gainLow && gainHigh);
  const approvedByHuman = thresholds?.approvedByHuman === true;

  const summarizeSeries = (key, getter, thresholdSpec) => {
    const repVals = repeatRuns.map(getter).filter(v => v !== null);
    const hasRepeat = repVals.length >= 3;
    const repMean = hasRepeat ? mean(repVals) : null;
    const repMin = hasRepeat ? Math.min(...repVals) : null;
    const repMax = hasRepeat ? Math.max(...repVals) : null;
    const repSpread = hasRepeat ? round4(repMax - repMin) : null;
    const repMaxDev = hasRepeat ? round4(Math.max(...repVals.map(v => Math.abs(v - repMean)))) : null;

    const lowVal = gainLow ? getter(gainLow) : null;
    const highVal = gainHigh ? getter(gainHigh) : null;
    const hasGain = lowVal !== null && highVal !== null;
    const gainSignedDiff = hasGain ? round4(highVal - lowVal) : null;
    const gainAbsDiff = hasGain ? round4(Math.abs(highVal - lowVal)) : null;

    const status = checkThresholdPair({
      repeatSpread: repSpread,
      gainAbsDiff,
      spec: thresholdSpec,
      approvedByHuman,
      hasRepeat,
      hasGain
    });

    return {
      key,
      repeat: {
        n: repVals.length,
        mean: round4(repMean),
        min: round4(repMin),
        max: round4(repMax),
        spread: repSpread,
        maxAbsDevFromMean: repMaxDev
      },
      gain: {
        low: round4(lowVal),
        high: round4(highVal),
        signedDiff: gainSignedDiff,
        absDiff: gainAbsDiff
      },
      threshold: thresholdSpec ? {
        maxRepeatSpread: finiteOrNull(thresholdSpec.maxRepeatSpread),
        maxGainDiff: finiteOrNull(thresholdSpec.maxGainDiff),
        informational: thresholdSpec.informational === true
      } : null,
      status
    };
  };

  const metrics = Object.fromEntries(
    DSP_METRICS.map(k => [k, summarizeSeries(k, r => r.metrics[k], thresholds?.metrics?.[k] ?? null)])
  );
  const scores = Object.fromEntries(
    COACH_DIMENSIONS.map(k => [k, summarizeSeries(k, r => r.scores[k], thresholds?.scores?.[k] ?? null)])
  );

  const allEntries = [...Object.values(metrics), ...Object.values(scores)];
  const gatedEntries = allEntries.filter(e => e.threshold && !e.threshold.informational);

  let verdict = 'PENDING_SAMPLES';
  if (!hasRequiredRepeats || !hasRequiredGainPair) {
    verdict = 'PENDING_SAMPLES';
  } else if (gatedEntries.some(e => e.status === 'FAIL')) {
    verdict = 'FAIL';
  } else if (!gatedEntries.length || gatedEntries.some(e => e.status === 'PENDING_DATA' || e.status === 'PENDING_THRESHOLD')) {
    verdict = 'PENDING_SAMPLES';
  } else if (!approvedByHuman || gatedEntries.some(e => e.status === 'PENDING_THRESHOLD_APPROVAL')) {
    verdict = 'PENDING_THRESHOLD_APPROVAL';
  } else {
    verdict = 'PASS';
  }

  return {
    schemaVersion: 1,
    task: 'FF-265_T04',
    sampleId: safeSampleId,
    counts: {
      repeatRuns: repeatRuns.length,
      requiredRepeats: 3,
      gainLowRuns: gainLowRuns.length,
      gainHighRuns: gainHighRuns.length
    },
    samplesReady: hasRequiredRepeats && hasRequiredGainPair,
    thresholdsApprovedByHuman: approvedByHuman,
    verdict,
    metrics,
    scores
  };
}

function evaluatePraatMetric(stats, spec, minSamples, approvedByHuman) {
  if (!stats || stats.n === 0 || stats.n < minSamples) return 'PENDING_CORPUS';
  if (!spec || typeof spec !== 'object') return 'PENDING_THRESHOLD';
  const checks = [];
  if (finiteOrNull(spec.maxMae) !== null) checks.push(stats.mae !== null && stats.mae <= spec.maxMae);
  if (finiteOrNull(spec.maxAbsBias) !== null) checks.push(stats.bias !== null && Math.abs(stats.bias) <= spec.maxAbsBias);
  if (finiteOrNull(spec.minSpearman) !== null) checks.push(stats.spearman !== null && stats.spearman >= spec.minSpearman);
  if (finiteOrNull(spec.minPearson) !== null) checks.push(stats.pearson !== null && stats.pearson >= spec.minPearson);
  if (!checks.length) return 'PENDING_THRESHOLD';
  if (checks.some(ok => !ok)) return 'FAIL';
  return approvedByHuman ? 'PASS' : 'PENDING_THRESHOLD_APPROVAL';
}

function evaluateTrainerDimension(dimStats, spec, minSamples, approvedByHuman) {
  if (!dimStats || dimStats.n === 0 || dimStats.n < minSamples) return 'PENDING_CORPUS';
  if (!spec || typeof spec !== 'object') return 'PENDING_THRESHOLD';
  const checks = [];
  if (finiteOrNull(spec.maxMae) !== null) checks.push(dimStats.mae !== null && dimStats.mae <= spec.maxMae);
  if (finiteOrNull(spec.minWithinHalf) !== null) checks.push(dimStats.withinHalf !== null && dimStats.withinHalf >= spec.minWithinHalf);
  if (finiteOrNull(spec.minSpearman) !== null) checks.push(dimStats.spearman !== null && dimStats.spearman >= spec.minSpearman);
  if (!checks.length) return 'PENDING_THRESHOLD';
  if (checks.some(ok => !ok)) return 'FAIL';
  return approvedByHuman ? 'PASS' : 'PENDING_THRESHOLD_APPROVAL';
}

/**
 * FF-270 (T-09): Evaluates Coach corpus outputs against Praat/parselmouth reference tables,
 * blind trainer ratings (via blind-assessment.mjs), and listener panel scores.
 */
export function evaluateCorpusValidation({
  appRuns = [],
  praatReference = [],
  blindTrainers = null,
  listenerPanel = [],
  thresholds = null
} = {}) {
  if (thresholds !== null && thresholds !== undefined) assertNoAudioOrPaths(thresholds, 'thresholds');
  const normalizedRuns = (Array.isArray(appRuns) ? appRuns : []).map(normalizeRun);
  const runBySample = new Map();
  for (const r of normalizedRuns) {
    if (runBySample.has(r.sampleId)) throw new Error(`validation_duplicate_sample:${r.sampleId}`);
    runBySample.set(r.sampleId, r);
  }

  const refBySample = new Map();
  for (let i = 0; i < (Array.isArray(praatReference) ? praatReference.length : 0); i += 1) {
    const row = praatReference[i];
    if (!row || typeof row !== 'object') throw new Error(`validation_invalid_praat:${i}`);
    assertNoAudioOrPaths(row, `praatReference[${i}]`);
    const sid = assertSafeId(row.sampleId, 'praat_sampleId');
    refBySample.set(sid, sanitizeMetricMap(row.metrics, DSP_METRICS));
  }

  const approvedByHuman = thresholds?.approvedByHuman === true;
  const minSamples = Number.isInteger(thresholds?.minSamples) && thresholds.minSamples > 0 ? thresholds.minSamples : 1;

  // 1. Praat / parselmouth continuous acoustic comparison
  const praat = {};
  for (const metric of DSP_METRICS) {
    const pairs = [];
    for (const [sid, run] of runBySample.entries()) {
      const ref = refBySample.get(sid);
      if (!ref) continue;
      if (run.metrics[metric] !== null && ref[metric] !== null) {
        pairs.push([run.metrics[metric], ref[metric]]);
      }
    }
    const stats = continuousPairStats(pairs);
    const spec = thresholds?.praat?.[metric] ?? null;
    praat[metric] = {
      ...stats,
      threshold: spec,
      status: evaluatePraatMetric(stats, spec, minSamples, approvedByHuman)
    };
  }

  // 2. Blind trainer comparison (reusing blind-assessment.mjs)
  let trainers = {
    source: 'none',
    ready: false,
    fullPilotReady: false,
    humanEquivalenceVerified: false,
    dimensions: {}
  };

  if (blindTrainers && typeof blindTrainers === 'object') {
    if (blindTrainers.key && Array.isArray(blindTrainers.decks)) {
      const aiScores = Array.isArray(blindTrainers.sampleOrder)
        ? blindTrainers.sampleOrder.map(sid => runBySample.get(assertSafeId(sid, 'trainer_sampleId'))?.scores ?? {})
        : normalizedRuns.map(r => r.scores);
      const blind = scoreBlind(blindTrainers.key, blindTrainers.decks, aiScores);
      const dimSummary = {};
      for (const dim of COACH_DIMENSIONS) {
        const aiMean = blind.dimensions[dim]?.aiMean ?? { n: 0, mae: null, bias: null, withinHalf: null, spearman: null };
        const human = blind.dimensions[dim]?.human ?? { n: 0, mae: null, bias: null, withinHalf: null, spearman: null };
        const spec = thresholds?.trainers?.[dim] ?? null;
        dimSummary[dim] = {
          aiVsHumanMean: {
            n: aiMean.n,
            mae: round4(aiMean.mae),
            bias: round4(aiMean.bias),
            withinHalf: round4(aiMean.withinHalf),
            spearman: round4(aiMean.spearman)
          },
          interRaterHuman: {
            n: human.n,
            mae: round4(human.mae),
            withinHalf: round4(human.withinHalf),
            spearman: round4(human.spearman)
          },
          threshold: spec,
          status: evaluateTrainerDimension(aiMean, spec, minSamples, approvedByHuman)
        };
      }
      trainers = {
        source: 'blind_decks',
        ready: blind.calibration.ready,
        fullPilotReady: blind.fullPilotReady,
        flags: blind.flags,
        evidence: blind.evidence,
        humanEquivalenceVerified: false,
        dimensions: dimSummary
      };
    } else if (Array.isArray(blindTrainers.pairs)) {
      assertNoAudioOrPaths(blindTrainers.pairs, 'blindTrainers.pairs');
      const dimSummary = {};
      for (const dim of COACH_DIMENSIONS) {
        const aiMeanPairs = [];
        const humanPairs = [];
        for (const item of blindTrainers.pairs) {
          const sid = assertSafeId(item.sampleId, 'trainer_pair_sampleId');
          const aiScore = runBySample.get(sid)?.scores?.[dim] ?? null;
          const a = finiteOrNull(item.raterA?.[dim]);
          const b = finiteOrNull(item.raterB?.[dim]);
          if (a !== null && b !== null) {
            humanPairs.push([a, b]);
            if (aiScore !== null) aiMeanPairs.push([aiScore, (a + b) / 2]);
          }
        }
        const aiMean = agreement(aiMeanPairs);
        const human = agreement(humanPairs);
        const spec = thresholds?.trainers?.[dim] ?? null;
        dimSummary[dim] = {
          aiVsHumanMean: {
            n: aiMean.n,
            mae: round4(aiMean.mae),
            bias: round4(aiMean.bias),
            withinHalf: round4(aiMean.withinHalf),
            spearman: round4(aiMean.spearman)
          },
          interRaterHuman: {
            n: human.n,
            mae: round4(human.mae),
            withinHalf: round4(human.withinHalf),
            spearman: round4(human.spearman)
          },
          threshold: spec,
          status: evaluateTrainerDimension(aiMean, spec, minSamples, approvedByHuman)
        };
      }
      trainers = {
        source: 'paired_scores',
        ready: Object.values(dimSummary).some(d => d.aiVsHumanMean.n >= minSamples),
        fullPilotReady: false,
        humanEquivalenceVerified: false,
        dimensions: dimSummary
      };
    }
  }

  // 3. Listener panel aggregation (listenability & listeningEffort 1..5)
  const listenerBuckets = new Map();
  const raterIds = new Set();
  for (let i = 0; i < (Array.isArray(listenerPanel) ? listenerPanel.length : 0); i += 1) {
    const row = listenerPanel[i];
    if (!row || typeof row !== 'object') throw new Error(`validation_invalid_listener:${i}`);
    assertNoAudioOrPaths(row, `listenerPanel[${i}]`);
    const sid = assertSafeId(row.sampleId, 'listener_sampleId');
    const rid = assertSafeId(row.raterId, 'listener_raterId');
    raterIds.add(rid);
    const list = finiteOrNull(row.listenability);
    const eff = finiteOrNull(row.listeningEffort);
    if (list !== null && (list < 1 || list > 5)) throw new Error('validation_listener_range');
    if (eff !== null && (eff < 1 || eff > 5)) throw new Error('validation_listener_range');
    const bucket = listenerBuckets.get(sid) ?? { listenability: [], listeningEffort: [] };
    if (list !== null) bucket.listenability.push(list);
    if (eff !== null) bucket.listeningEffort.push(eff);
    listenerBuckets.set(sid, bucket);
  }

  const perSampleListenability = [];
  const perSampleEffort = [];
  const voiceVsListenabilityX = [];
  const voiceVsListenabilityY = [];
  const voiceVsEffortX = [];
  const voiceVsEffortY = [];

  for (const [sid, bucket] of listenerBuckets.entries()) {
    const mList = mean(bucket.listenability);
    const mEff = mean(bucket.listeningEffort);
    if (mList !== null) perSampleListenability.push(mList);
    if (mEff !== null) perSampleEffort.push(mEff);
    const run = runBySample.get(sid);
    if (run && run.scores.voice !== null) {
      if (mList !== null) {
        voiceVsListenabilityX.push(run.scores.voice);
        voiceVsListenabilityY.push(mList);
      }
      if (mEff !== null) {
        voiceVsEffortX.push(run.scores.voice);
        voiceVsEffortY.push(mEff);
      }
    }
  }

  const listenerSummary = {
    samplesRated: listenerBuckets.size,
    uniqueRaters: raterIds.size,
    meanListenability: round4(mean(perSampleListenability)),
    meanListeningEffort: round4(mean(perSampleEffort)),
    voiceVsListenabilitySpearman: spearmanCorrelation(voiceVsListenabilityX, voiceVsListenabilityY),
    voiceVsEffortSpearman: spearmanCorrelation(voiceVsEffortX, voiceVsEffortY),
    status: 'PENDING_CORPUS'
  };

  const listenerSpec = thresholds?.listeners ?? null;
  if (listenerSummary.samplesRated >= minSamples) {
    if (!listenerSpec) {
      listenerSummary.status = 'PENDING_THRESHOLD';
    } else {
      const checks = [];
      if (finiteOrNull(listenerSpec.minSpearmanWithVoice) !== null) {
        checks.push(
          listenerSummary.voiceVsListenabilitySpearman !== null &&
          listenerSummary.voiceVsListenabilitySpearman >= listenerSpec.minSpearmanWithVoice
        );
      }
      if (finiteOrNull(listenerSpec.minListenabilityMean) !== null) {
        checks.push(
          listenerSummary.meanListenability !== null &&
          listenerSummary.meanListenability >= listenerSpec.minListenabilityMean
        );
      }
      if (!checks.length) listenerSummary.status = 'PENDING_THRESHOLD';
      else if (checks.some(ok => !ok)) listenerSummary.status = 'FAIL';
      else listenerSummary.status = approvedByHuman ? 'PASS' : 'PENDING_THRESHOLD_APPROVAL';
    }
  }

  // Build flat metric table (every metric vs threshold)
  const metricTable = [];
  for (const [metric, data] of Object.entries(praat)) {
    if (data.n > 0 || data.threshold) {
      metricTable.push({
        group: 'praat',
        metric,
        n: data.n,
        mae: data.mae,
        bias: data.bias,
        spearman: data.spearman,
        pearson: data.pearson,
        status: data.status
      });
    }
  }
  for (const [dim, data] of Object.entries(trainers.dimensions)) {
    if (data.aiVsHumanMean.n > 0 || data.threshold) {
      metricTable.push({
        group: 'trainers',
        metric: dim,
        n: data.aiVsHumanMean.n,
        mae: data.aiVsHumanMean.mae,
        bias: data.aiVsHumanMean.bias,
        withinHalf: data.aiVsHumanMean.withinHalf,
        spearman: data.aiVsHumanMean.spearman,
        status: data.status
      });
    }
  }
  if (listenerSummary.samplesRated > 0 || listenerSpec) {
    metricTable.push({
      group: 'listeners',
      metric: 'listenability',
      n: listenerSummary.samplesRated,
      meanListenability: listenerSummary.meanListenability,
      meanListeningEffort: listenerSummary.meanListeningEffort,
      spearman: listenerSummary.voiceVsListenabilitySpearman,
      status: listenerSummary.status
    });
  }

  const evaluatedRows = metricTable.filter(r => r.status !== 'PENDING_THRESHOLD');
  let overallVerdict = 'PENDING_CORPUS';
  if (!evaluatedRows.length) {
    overallVerdict = 'PENDING_CORPUS';
  } else if (evaluatedRows.some(r => r.status === 'FAIL')) {
    overallVerdict = 'FAIL';
  } else if (evaluatedRows.some(r => r.status === 'PENDING_CORPUS')) {
    overallVerdict = 'PENDING_CORPUS';
  } else if (!approvedByHuman || evaluatedRows.some(r => r.status === 'PENDING_THRESHOLD_APPROVAL')) {
    overallVerdict = 'PENDING_THRESHOLD_APPROVAL';
  } else {
    overallVerdict = 'PASS';
  }

  return {
    schemaVersion: 1,
    task: 'FF-270_T09',
    corpusSize: runBySample.size,
    praatMatchedSamples: [...runBySample.keys()].filter(k => refBySample.has(k)).length,
    thresholdsApprovedByHuman: approvedByHuman,
    humanEquivalenceVerified: false,
    overallVerdict,
    praat,
    trainers,
    listeners: listenerSummary,
    metricTable
  };
}

/**
 * Formats a T-04 or T-09 validation report into a privacy-safe Markdown summary table.
 */
export function formatValidationReport(report) {
  if (!report || typeof report !== 'object') return 'Brak raportu walidacji.';
  if (report.task === 'FF-265_T04') {
    const lines = [
      `# Raport walidacji FF-265 (T-04) · Próbka: ${report.sampleId}`,
      `Werdykt: **${report.verdict}** | Powtórzenia: ${report.counts.repeatRuns}/${report.counts.requiredRepeats} | Wzmocnienie: low=${report.counts.gainLowRuns}, high=${report.counts.gainHighRuns} | Progi zatwierdzone: ${report.thresholdsApprovedByHuman ? 'tak' : 'nie'}`,
      '',
      '| Miara | n (powt.) | Rozrzut (powt.) | Różnica wzmocnienia | Status |',
      '|---|---:|---:|---:|---|'
    ];
    for (const entry of [...Object.values(report.metrics), ...Object.values(report.scores)]) {
      if (entry.repeat.n === 0 && entry.gain.absDiff === null && !entry.threshold) continue;
      lines.push(`| ${entry.key} | ${entry.repeat.n} | ${entry.repeat.spread ?? 'brak'} | ${entry.gain.absDiff ?? 'brak'} | ${entry.status} |`);
    }
    return lines.join('\n');
  }

  const lines = [
    `# Raport walidacji FF-270 (T-09) · Korpus: ${report.corpusSize} próbek`,
    `Werdykt: **${report.overallVerdict}** | Praat: ${report.praatMatchedSamples} | Progi zatwierdzone: ${report.thresholdsApprovedByHuman ? 'tak' : 'nie'} | Równoważność z człowiekiem: ${report.humanEquivalenceVerified ? 'tak' : 'nie'}`,
    '',
    '| Grupa | Miara | n | MAE | Bias | Spearman | Status |',
    '|---|---|---:|---:|---:|---:|---|'
  ];
  for (const row of report.metricTable || []) {
    lines.push(`| ${row.group} | ${row.metric} | ${row.n} | ${row.mae ?? 'brak'} | ${row.bias ?? 'brak'} | ${row.spearman ?? 'brak'} | ${row.status} |`);
  }
  return lines.join('\n');
}
