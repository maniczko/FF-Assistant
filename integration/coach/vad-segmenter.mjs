/**
 * FF-215: Pure-Node PCM16 Voice Activity Detector (VAD), Objective Acoustic Metrics & Offset Mapper.
 */

import fs from 'node:fs';

import { analyzePhonation } from './phonation-onset.mjs';

/**
 * FF-283: Single source of truth for acoustic & speaking-pace thresholds shared across
 * vad-segmenter, voice-baseline, prosody-score, and training criteria.
 */
export const COACH_VOICE_THRESHOLDS = Object.freeze({
  shortPauseMinMs: 300,
  shortPauseMaxMs: 599,
  longPauseMinMs: 600,
  endingFadeDropDb: 6,
  paceFastWpmBaseline: 170,
  paceSlowWpmBaseline: 105,
  paceFastMarginWpm: 15,
  maxBreathRunMs: 9500,
  lufsTargetLow: -23,
  lufsTargetHigh: -14,
  sentenceEndToleranceMs: 450,
  defaultAdaptiveMarginDb: 8,
  strictPitchSnrDb: 15
});

/**
 * FF-281: Deterministic ITU-R BS.1770 K-weighted loudness estimator (pure JS, $0.00).
 * Computes integratedLufs (gated -70 LUFS abs / -10 LU rel), shortTermMaxLufs (3 s window
 * or full clip if shorter), peakDbfs (sample peak), and loudnessRangeLu (P95 - P10).
 */
export function computeLoudnessLufs(pcm16Samples, sampleRateHz = 16000) {
  if (!pcm16Samples || !pcm16Samples.length || !(sampleRateHz > 0)) {
    return { integratedLufs: null, shortTermMaxLufs: null, peakDbfs: null, loudnessRangeLu: null };
  }
  const sr = Number(sampleRateHz);
  // Compute K-weighting biquad coefficients via ITU-R BS.1770-4 analog prototypes + bilinear transform
  // (exact match to BS.1770 table at 48 kHz and accurate across 16 kHz / 24 kHz / 44.1 kHz).
  let s1b0, s1b1, s1b2, s1a1, s1a2;
  let s2b0, s2b1, s2b2, s2a1, s2a2;
  if (Math.round(sr) === 48000) {
    s1b0 = 1.53512485958697; s1b1 = -2.69169618940638; s1b2 = 1.19839281085285;
    s1a1 = -1.69065929318241; s1a2 = 0.73248077421585;
    s2b0 = 1.0; s2b1 = -2.0; s2b2 = 1.0;
    s2a1 = -1.99004745483398; s2a2 = 0.99007225036621;
  } else {
    // Stage 1: pre-filter high-shelf (+4 dB, f0 = 1681.97 Hz, Q = 0.707175)
    const f0 = 1681.974450955533;
    const G = 3.999843853973347;
    const Q = 0.7071752369554196;
    const K = Math.tan(Math.PI * f0 / sr);
    const Vh = Math.pow(10, G / 20);
    const Vb = Math.pow(Vh, 0.4996667741545416);
    const a0 = 1 + K / Q + K * K;
    s1b0 = (Vh + Vb * K / Q + K * K) / a0;
    s1b1 = 2 * (K * K - Vh) / a0;
    s1b2 = (Vh - Vb * K / Q + K * K) / a0;
    s1a1 = 2 * (K * K - 1) / a0;
    s1a2 = (1 - K / Q + K * K) / a0;
    // Stage 2: RLB high-pass (f0 = 38.135 Hz, Q = 0.500327)
    const f0h = 38.13547087602444;
    const Qh = 0.5003270373238773;
    const Kh = Math.tan(Math.PI * f0h / sr);
    const a0h = 1 + Kh / Qh + Kh * Kh;
    s2b0 = 1 / a0h;
    s2b1 = -2 / a0h;
    s2b2 = 1 / a0h;
    s2a1 = 2 * (Kh * Kh - 1) / a0h;
    s2a2 = (1 - Kh / Qh + Kh * Kh) / a0h;
  }

  const len = pcm16Samples.length;
  let peakAbs = 0;
  let z1a = 0, z1b = 0, z2a = 0, z2b = 0;
  const blockSamples = Math.max(1, Math.round(sr * 0.4));
  const stepSamples = Math.max(1, Math.round(sr * 0.1));
  const prefix = new Float64Array(len+1);

  for (let i = 0; i < len; i += 1) {
    const raw = pcm16Samples[i];
    const abs = Math.abs(raw);
    if (abs > peakAbs) peakAbs = abs;
    const x = raw / 32768;
    // Direct Form II transposed biquad stage 1
    const y1 = s1b0 * x + z1a;
    z1a = s1b1 * x - s1a1 * y1 + z1b;
    z1b = s1b2 * x - s1a2 * y1;
    // Stage 2
    const y2 = s2b0 * y1 + z2a;
    z2a = s2b1 * y1 - s2a1 * y2 + z2b;
    z2b = s2b2 * y1 - s2a2 * y2;
    prefix[i+1]=prefix[i]+y2*y2;
    // Flush subnormal IIR tails in long silent sections, far below the LUFS floor.
    if((i&127)===0 && raw===0 && Math.max(Math.abs(z1a),Math.abs(z1b),Math.abs(z2a),Math.abs(z2b))<1e-100) {
      z1a=z1b=z2a=z2b=0;
    }
  }

  const peakDbfs = peakAbs > 0 ? Number((20 * Math.log10(peakAbs / 32768)).toFixed(2)) : -96;
  const meanSqRange = (a, b) => (b > a ? (prefix[b] - prefix[a]) / (b - a) : 0);
  const toLufs = ms => (ms > 1e-12 ? -0.691 + 10 * Math.log10(ms) : -96);

  // 400 ms overlapping blocks (75% overlap / 100 ms step)
  const blocks = [];
  if (len < blockSamples) {
    blocks.push(meanSqRange(0, len));
  } else {
    for (let pos = 0; pos + blockSamples <= len; pos += stepSamples) {
      blocks.push(meanSqRange(pos, pos + blockSamples));
    }
  }
  const absGateLinear = Math.pow(10, (-70 + 0.691) / 10);
  const absPassed = blocks.filter(ms => ms > absGateLinear);
  if (!absPassed.length) {
    return { integratedLufs: -70, shortTermMaxLufs: -70, peakDbfs, loudnessRangeLu: 0 };
  }
  const absMean = absPassed.reduce((a, b) => a + b, 0) / absPassed.length;
  const relGateLufs = toLufs(absMean) - 10;
  const relGateLinear = Math.pow(10, (relGateLufs + 0.691) / 10);
  const relPassed = absPassed.filter(ms => ms > relGateLinear);
  const integratedMs = relPassed.length
    ? relPassed.reduce((a, b) => a + b, 0) / relPassed.length
    : absMean;
  const integratedLufs = Number(Math.max(-70, Math.min(6, toLufs(integratedMs))).toFixed(2));

  // Short-term max (3 s window or full clip if shorter)
  const stWin = Math.min(len, Math.max(blockSamples, Math.round(sr * 3)));
  let stMaxMs = 0;
  if (len <= stWin) {
    stMaxMs = meanSqRange(0, len);
  } else {
    for (let pos = 0; pos + stWin <= len; pos += stepSamples) {
      const m = meanSqRange(pos, pos + stWin);
      if (m > stMaxMs) stMaxMs = m;
    }
  }
  const shortTermMaxLufs = Number(Math.max(-70, Math.min(6, toLufs(stMaxMs))).toFixed(2));

  const sortedLufs = relPassed.map(toLufs).sort((a, b) => a - b);
  let loudnessRangeLu = 0;
  if (sortedLufs.length >= 2) {
    const q = p => {
      const idx = (sortedLufs.length - 1) * p;
      const lo = Math.floor(idx);
      const hi = Math.ceil(idx);
      return sortedLufs[lo] + (sortedLufs[hi] - sortedLufs[lo]) * (idx - lo);
    };
    loudnessRangeLu = Number(Math.max(0, q(0.95) - q(0.1)).toFixed(2));
  }
  return { integratedLufs, shortTermMaxLufs, peakDbfs, loudnessRangeLu };
}

function meanOf(arr) {
  if (!arr || !arr.length) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

function stdDevOf(arr, precomputedMean = null) {
  if (!arr || arr.length < 2) return 0;
  const m = precomputedMean === null ? meanOf(arr) : precomputedMean;
  return Math.sqrt(arr.reduce((acc, v) => acc + (v - m) ** 2, 0) / arr.length);
}

/**
 * Reads a 16-bit PCM WAV file into Int16Array samples (supports standard RIFF WAV chunks).
 */
export function readWavPcm16FromFile(filePath, declaredSampleRateHz = 16000) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const buf = fs.readFileSync(filePath);
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    return null;
  }
  let offset = 12;
  let sampleRateHz = declaredSampleRateHz;
  let channels = 1;
  let dataStart = -1;
  let dataEnd = buf.length;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const sz = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    const next = body + sz + (sz % 2);
    if (id === 'fmt ' && body + 16 <= buf.length) {
      if(buf.readUInt16LE(body)!==1 || buf.readUInt16LE(body+14)!==16)return null;
      channels = Math.max(1, buf.readUInt16LE(body + 2));
      sampleRateHz = Math.max(8000, buf.readUInt32LE(body + 4));
    } else if (id === 'data') {
      dataStart = body;
      dataEnd = Math.min(buf.length, body + sz);
      break;
    }
    if (next <= offset) break;
    offset = next;
  }
  if (dataStart < 0) {
    dataStart = 44;
    dataEnd = buf.length;
  }
  const frameStep = 2 * channels;
  const sampleCount = Math.floor(Math.max(0, dataEnd - dataStart) / frameStep);
  if (!sampleCount) return null;
  const samples = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    const base = dataStart + i * frameStep;
    if (channels === 1) {
      samples[i] = buf.readInt16LE(base);
    } else {
      let acc = 0;
      for (let c = 0; c < channels; c += 1) {
        acc += buf.readInt16LE(base + c * 2);
      }
      samples[i] = Math.round(acc / channels);
    }
  }
  return { samples, sampleRateHz };
}

export function computeVadAndAcoustics({
  pcm16Samples,
  sampleRateHz = 16000,
  frameMs = 20,
  speechThresholdDb = -38,
  minSilencePauseMs = 300,
  hangoverMs = 120,
  minPitchSnrDb = 10, cutPointsMs = [],
  adaptiveNoiseThreshold = true,
  adaptiveMarginDb = COACH_VOICE_THRESHOLDS.defaultAdaptiveMarginDb
} = {}) {
  if (!pcm16Samples || !pcm16Samples.length) {
    return {
      durationMs: 0,
      speechMs: 0,
      silenceMs: 0,
      speechRatio: 0,
      segments: [],
      pauseRangesMs: [],
      objectiveMetrics: {
        avgPauseMs: 0,
        dynamicRangeDb: 0,
        voicedFrames: 0,
        pitchMeanHz: null,
        pitchStdDevHz: null,
        pitchMinHz: null,
        pitchMaxHz: null,
        pitchComfortLowHz: null,
        pitchComfortHighHz: null,
        pitchRangeSemitones: null,
        pitchGatedFrames: 0,
        pitchStabilityPct: null,
        spectralCentroidHz: null,
        warmthLowBandRatio: null,
        paceSpikeCount: 0,
        estimatedZcr: 0,
        phraseCount: 0,
        avgPhraseMs: 0,
        maxBreathRunMs: 0,
        endingFadeCount: 0,
        endingUptalkCount: 0,
        endingCadenceDropPct: 0,
        endingFadeDbAvg: 0,
        hesitationCount: 0,
        rhetoricalCount: 0,
        rhetoricalPauseRatioPct: 0,
        syllableRateHz: null,
        syllableRateStdDev: null,
        paceVariabilityPct: null,
        noiseFloorDb: null,
        effectiveSpeechThresholdDb: speechThresholdDb,
        snrDb: null,
        clippingRatioPct: 0,
        integratedLufs: null,
        shortTermMaxLufs: null,
        peakDbfs: null,
        loudnessRangeLu: null,
        qualityGrade: 'poor',
        qualityWarnings: ['empty_audio'],
        contour: null,
        phonation: null
      }
    };
  }

  const samplesPerFrame = Math.max(80, Math.round((sampleRateHz * frameMs) / 1000));
  const totalFrames = Math.floor(pcm16Samples.length / samplesPerFrame);
  const frameDb = [];
  const rawActive = [];
  let clippingCount = 0;

  for (let f = 0; f < totalFrames; f += 1) {
    const start = f * samplesPerFrame;
    let sumSq = 0;
    for (let i = start; i < start + samplesPerFrame; i += 1) {
      const raw = pcm16Samples[i];
      if (Math.abs(raw) >= 32400) clippingCount += 1;
      const s = raw / 32768;
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / samplesPerFrame);
    const db = rms > 1e-6 ? 20 * Math.log10(rms) : -120;
    frameDb.push(db);
  }

  let effectiveSpeechThresholdDb = speechThresholdDb;
  if (adaptiveNoiseThreshold && frameDb.length >= 10) {
    const sortedDb = [...frameDb].sort((a, b) => a - b);
    const p05 = sortedDb[Math.floor((sortedDb.length - 1) * 0.05)];
    const p95 = sortedDb[Math.floor((sortedDb.length - 1) * 0.95)];
    if (p95 > -65) {
      if ((p95 - p05) >= 5) {
        // Gain-invariant threshold anchored to both background floor (p05) and speech peak (p95).
        const noiseBased = p05 + adaptiveMarginDb;
        const peakBased = p95 - 22;
        effectiveSpeechThresholdDb = Number(Math.max(-62, Math.min(-18, Math.max(noiseBased, peakBased))).toFixed(1));
      } else {
        // Flat-level clip: distinguish constant broadband room noise (high ZCR) from continuous voiced tone/hum.
        let flatZcr = 0;
        const probeStep = Math.max(1, Math.floor(totalFrames / 20));
        let probeN = 0;
        for (let f = 0; f < totalFrames; f += probeStep) {
          const st = f * samplesPerFrame;
          let zc = 0;
          for (let i = 1; i < samplesPerFrame; i += 1) {
            const a = pcm16Samples[st + i - 1];
            const b = pcm16Samples[st + i];
            if ((a >= 0 && b < 0) || (a < 0 && b >= 0)) zc += 1;
          }
          flatZcr += zc / samplesPerFrame;
          probeN += 1;
        }
        const meanFlatZcr = probeN ? flatZcr / probeN : 0;
        if (meanFlatZcr >= 0.2) {
          effectiveSpeechThresholdDb = Number(Math.max(speechThresholdDb, Math.min(-18, p05 + adaptiveMarginDb)).toFixed(1));
        } else {
          effectiveSpeechThresholdDb = Number(Math.max(-62, Math.min(speechThresholdDb, p95 - 12)).toFixed(1));
        }
      }
    }
  }
  for (let f = 0; f < totalFrames; f += 1) {
    rawActive.push(frameDb[f] >= effectiveSpeechThresholdDb);
  }

  // Hangover smoothing
  const hangoverFrames = Math.max(0, Math.round(hangoverMs / frameMs));
  const active = [...rawActive];
  let hang = 0;
  for (let i = 0; i < totalFrames; i += 1) {
    if (rawActive[i]) hang = hangoverFrames;
    else if (hang > 0) {
      active[i] = true;
      hang -= 1;
    }
  }

  // Group into speech segments (hangover-smoothed) and pauses (rawActive so hangoverMs never clips -120ms off pauses)
  const segments = [];
  const pauseRangesMs = [];
  let inSpeech = false;
  let segStart = 0;

  for (let f = 0; f < totalFrames; f += 1) {
    const tMs = f * frameMs;
    if (active[f] && !inSpeech) {
      segStart = tMs;
      inSpeech = true;
    } else if (!active[f] && inSpeech) {
      segments.push({ startMs: segStart, endMs: tMs, durationMs: tMs - segStart });
      inSpeech = false;
    }
  }
  const totalMs = Math.round((pcm16Samples.length / sampleRateHz) * 1000);
  if (inSpeech) {
    segments.push({ startMs: segStart, endMs: totalMs, durationMs: totalMs - segStart });
  }
  // Measure pause gaps on rawActive between raw speech frames so hangover doesn't shrink real 600 ms pauses.
  let inRawSpeech = false;
  let rawSilStart = 0;
  let seenRawSpeech = false;
  for (let f = 0; f < totalFrames; f += 1) {
    const tMs = f * frameMs;
    if (rawActive[f] && !inRawSpeech) {
      if (seenRawSpeech && (tMs - rawSilStart) >= minSilencePauseMs) {
        pauseRangesMs.push({ startMs: rawSilStart, endMs: tMs, durationMs: tMs - rawSilStart });
      }
      inRawSpeech = true;
      seenRawSpeech = true;
    } else if (!rawActive[f] && inRawSpeech) {
      rawSilStart = tMs;
      inRawSpeech = false;
    }
  }
  if (!inRawSpeech && seenRawSpeech && (totalMs - rawSilStart) >= minSilencePauseMs) {
    pauseRangesMs.push({ startMs: rawSilStart, endMs: totalMs, durationMs: totalMs - rawSilStart });
  }

  // A break between two concatenated speaker slices is not a rhetorical pause.
  const cuts=[...cutPointsMs].sort((a,b)=>a-b);
  for(let i=pauseRangesMs.length-1;i>=0;i--){
    const p=pauseRangesMs[i];
    if(p.startMs<=0 || p.endMs>=totalMs || cuts.some(c=>c>=p.startMs && c<=p.endMs)) pauseRangesMs.splice(i,1);
  }
  const speechMs = segments.reduce((acc, s) => acc + s.durationMs, 0);
  const silenceMs = Math.max(0, totalMs - speechMs);
  const speechRatio = totalMs > 0 ? Number((speechMs / totalMs).toFixed(4)) : 0;

  const speechDbs = frameDb.filter((_, idx) => active[idx]);
  const maxDb = speechDbs.length ? Math.max(...speechDbs) : -90;
  const minSpeechDb = speechDbs.length ? Math.min(...speechDbs) : -90;
  const avgPauseMs = pauseRangesMs.length
    ? Math.round(pauseRangesMs.reduce((a, p) => a + p.durationMs, 0) / pauseRangesMs.length)
    : 0;

  // Build compacted VAD timeline offset map: compactMs -> originalMs
  let compactCursor = 0;
  const offsetMap = segments.map(s => {
    const entry = {
      compactStartMs: compactCursor,
      compactEndMs: compactCursor + s.durationMs,
      originalStartMs: s.startMs,
      originalEndMs: s.endMs
    };
    compactCursor += s.durationMs;
    return entry;
  });

  const mapCompactToOriginalMs = (compactMs) => {
    const target = Math.max(0, Math.round(compactMs));
    for (const m of offsetMap) {
      if (target >= m.compactStartMs && target <= m.compactEndMs) {
        return m.originalStartMs + (target - m.compactStartMs);
      }
    }
    return offsetMap.length ? offsetMap[offsetMap.length - 1].originalEndMs : target;
  };

  // Pure-Node F0 pitch estimation (autocorrelation 75-350 Hz), windowed DFT spectral warmth/centroid & ZCR
  const pitchSamplesHz = [];
  const framePitchHz = new Array(totalFrames).fill(null);
  let zcrSum = 0;
  let zcrCount = 0;
  const minLag = Math.max(16, Math.floor(sampleRateHz / 350));
  const maxLag = Math.min(samplesPerFrame - 1, Math.ceil(sampleRateHz / 75));
  const spectralBandsHz = [160, 240, 340, 460, 680, 980, 1400, 1950, 2600, 3400].filter(hz => hz < sampleRateHz * 0.48);
  const hann = new Float64Array(samplesPerFrame);
  for (let i = 0; i < samplesPerFrame; i += 1) {
    hann[i] = samplesPerFrame > 1 ? 0.5 * (1 - Math.cos((2 * Math.PI * i) / (samplesPerFrame - 1))) : 1;
  }
  const cosTables = spectralBandsHz.map(hz => {
    const arr = new Float64Array(samplesPerFrame);
    const w = (2 * Math.PI * hz) / sampleRateHz;
    for (let i = 0; i < samplesPerFrame; i += 1) arr[i] = hann[i] * Math.cos(w * i);
    return arr;
  });
  const sinTables = spectralBandsHz.map(hz => {
    const arr = new Float64Array(samplesPerFrame);
    const w = (2 * Math.PI * hz) / sampleRateHz;
    for (let i = 0; i < samplesPerFrame; i += 1) arr[i] = hann[i] * Math.sin(w * i);
    return arr;
  });
  const bandPowerSums = new Array(spectralBandsHz.length).fill(0);
  let spectralFrameCount = 0;
  // Radix-2 FFT (power-of-2 size >= samplesPerFrame, capped at 512) for vocal brilliance (alphaRatioDb),
  // speaker's formant energy (2.5-3.5 kHz), and narrowband/telephone audio detection (>= 3.4 kHz).
  let fftSize = 256;
  while (fftSize < samplesPerFrame && fftSize < 512) fftSize *= 2;
  const fftRe = new Float64Array(fftSize);
  const fftIm = new Float64Array(fftSize);
  const runFft = (re, im) => {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i += 1) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        const tr = re[i]; re[i] = re[j]; re[j] = tr;
        const ti = im[i]; im[i] = im[j]; im[j] = ti;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (-2 * Math.PI) / len;
      const wLenRe = Math.cos(ang);
      const wLenIm = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let wRe = 1;
        let wIm = 0;
        const half = len >> 1;
        for (let j = 0; j < half; j += 1) {
          const uRe = re[i + j];
          const uIm = im[i + j];
          const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
          const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
          re[i + j] = uRe + vRe;
          im[i + j] = uIm + vIm;
          re[i + j + half] = uRe - vRe;
          im[i + j + half] = uIm - vIm;
          const nextWRe = wRe * wLenRe - wIm * wLenIm;
          wIm = wRe * wLenIm + wIm * wLenRe;
          wRe = nextWRe;
        }
      }
    }
  };
  let eLowAlpha = 0; // 50-1000 Hz
  let eHighAlpha = 0; // 1000-5000 Hz
  let eSpeakersFormant = 0; // 2500-3500 Hz
  let eVoiceTotal = 0; // 100-5000 Hz
  let eTelBase = 0; // 300-3400 Hz
  let eAboveTel = 0; // 3400-7500 Hz
  let activePeakAbs = 0;
  let activeSampleCount = 0;
  let activeRmsSumSq = 0;
  // Reuse frame buffers. PCM16 integer products and energy sums are exact in Float64.
  const energyPrefix=new Float64Array(samplesPerFrame+1);
  const corrByLag=new Float64Array(maxLag+1);

  for (let f = 0; f < totalFrames; f += 1) {
    if (!active[f]) continue;
    const start = f * samplesPerFrame;
    let zeroCrossings = 0;
    let energy0 = 0;
    for (let i = 0; i < samplesPerFrame; i += 1) {
      const rawAbs = Math.abs(pcm16Samples[start + i]);
      if (rawAbs > activePeakAbs) activePeakAbs = rawAbs;
      const s = pcm16Samples[start + i] / 32768;
      energy0 += s * s;
      activeRmsSumSq += s * s;
      activeSampleCount += 1;
      energyPrefix[i+1]=energyPrefix[i]+pcm16Samples[start+i]*pcm16Samples[start+i];
      if (i > 0) {
        const prev = pcm16Samples[start + i - 1];
        if ((prev >= 0 && pcm16Samples[start + i] < 0) || (prev < 0 && pcm16Samples[start + i] >= 0)) {
          zeroCrossings += 1;
        }
      }
    }
    zcrSum += zeroCrossings / samplesPerFrame;
    zcrCount += 1;

    if (energy0 > 1e-6 && spectralBandsHz.length > 0) {
      for (let b = 0; b < spectralBandsHz.length; b += 1) {
        const cTbl = cosTables[b];
        const sTbl = sinTables[b];
        let re = 0;
        let im = 0;
        for (let i = 0; i < samplesPerFrame; i += 1) {
          const x = pcm16Samples[start + i] / 32768;
          re += x * cTbl[i];
          im += x * sTbl[i];
        }
        bandPowerSums[b] += re * re + im * im;
      }
      // Shared FFT spectral timbre & bandwidth diagnostics (alpha ratio, speaker's formant, narrowband).
      fftRe.fill(0);
      fftIm.fill(0);
      const copyN = Math.min(fftSize, samplesPerFrame);
      for (let i = 0; i < copyN; i += 1) fftRe[i] = (pcm16Samples[start + i] / 32768) * hann[i];
      runFft(fftRe, fftIm);
      const binHz = sampleRateHz / fftSize;
      const maxBin = fftSize >> 1;
      for (let k = 1; k <= maxBin; k += 1) {
        const hz = k * binHz;
        const p = fftRe[k] * fftRe[k] + fftIm[k] * fftIm[k];
        if (hz >= 50 && hz < 1000) eLowAlpha += p;
        else if (hz >= 1000 && hz <= 5000) eHighAlpha += p;
        if (hz >= 100 && hz <= 5000) eVoiceTotal += p;
        if (hz >= 2500 && hz <= 3500) eSpeakersFormant += p;
        if (hz >= 300 && hz <= 3400) eTelBase += p;
        else if (hz > 3400 && hz <= 7500) eAboveTel += p;
      }
      spectralFrameCount += 1;
    }

    if (energy0 > 1e-6 && maxLag > minLag) {
      let bestLag = -1;
      let bestCorr = 0.35;
      for (let lag = minLag; lag <= maxLag; lag += 1) {
        let dot = 0;
        const winLen=samplesPerFrame-lag;
        const e1=energyPrefix[winLen],e2=energyPrefix[samplesPerFrame]-energyPrefix[lag];
        const end=start+winLen;
        let k=start;
        for(;k+3<end;k+=4) {
          dot+=pcm16Samples[k]*pcm16Samples[k+lag]+pcm16Samples[k+1]*pcm16Samples[k+lag+1]
             +pcm16Samples[k+2]*pcm16Samples[k+lag+2]+pcm16Samples[k+3]*pcm16Samples[k+lag+3];
        }
        for(;k<end;k++) dot+=pcm16Samples[k]*pcm16Samples[k+lag];
        const denom=Math.sqrt(e1*e2);
        const normCorr = denom > 1e-9*32768*32768 ? dot / denom : 0;
        corrByLag[lag] = normCorr;
        if (normCorr > bestCorr) {
          bestCorr = normCorr;
          bestLag = lag;
        }
      }
      // FF-251: a periodic voice correlates almost as well at 2T/3T as at T, which made ~half the frames
      // report an octave too low. Prefer the true period when a sub-multiple lag is nearly as strong.
      if (bestLag > 0) {
        for (const div of [3, 2]) {
          const centre = Math.round(bestLag / div);
          let subLag = -1;
          let subCorr = 0;
          for (let l = centre - 1; l <= centre + 1; l += 1) {
            if (l >= minLag && corrByLag[l] > subCorr) { subCorr = corrByLag[l]; subLag = l; }
          }
          if (subLag > 0 && subCorr >= 0.85 * bestCorr) {
            bestLag = subLag;
            break;
          }
        }
      }
      if (bestLag > 0) {
        const f0 = sampleRateHz / bestLag;
        framePitchHz[f] = f0;
        pitchSamplesHz.push(f0);
      }
    }
  }

  let pitchMeanHz = null;
  let pitchStdDevHz = null;
  let pitchStabilityPct = null;
  if (pitchSamplesHz.length) {
    const mean = meanOf(pitchSamplesHz);
    pitchMeanHz = Number(mean.toFixed(1));
    pitchStdDevHz = Number(stdDevOf(pitchSamplesHz, mean).toFixed(2));
    if (pitchSamplesHz.length >= 2) {
      let smoothTransitions = 0;
      for (let i = 1; i < pitchSamplesHz.length; i += 1) {
        const jumpRatio = Math.abs(pitchSamplesHz[i] - pitchSamplesHz[i - 1]) / Math.max(60, pitchSamplesHz[i - 1]);
        if (jumpRatio <= 0.25) smoothTransitions += 1;
      }
      pitchStabilityPct = Math.round((smoothTransitions / (pitchSamplesHz.length - 1)) * 100);
    } else {
      pitchStabilityPct = 100;
    }
  }

  let spectralCentroidHz = null;
  let warmthLowBandRatio = null;
  let alphaRatioDb = null;
  let speakersFormantRatio = null;
  let highBandEnergyRatio = null;
  if (spectralFrameCount > 0 && spectralBandsHz.length > 0) {
    let totalBandPower = 0;
    let weightedFreqSum = 0;
    let lowChestPower = 0;
    let highTensionPower = 0;
    for (let b = 0; b < spectralBandsHz.length; b += 1) {
      const p = bandPowerSums[b];
      const hz = spectralBandsHz[b];
      totalBandPower += p;
      weightedFreqSum += p * hz;
      if (hz <= 450) lowChestPower += p;
      else if (hz >= 1000) highTensionPower += p;
    }
    if (totalBandPower > 1e-9) {
      spectralCentroidHz = Math.round(weightedFreqSum / totalBandPower);
      warmthLowBandRatio = Number((lowChestPower / Math.max(1e-6, highTensionPower)).toFixed(2));
    }
    if (eLowAlpha > 1e-9 && eHighAlpha > 1e-12) {
      alphaRatioDb = Number((10 * Math.log10(eHighAlpha / eLowAlpha)).toFixed(2));
    }
    if (eVoiceTotal > 1e-9) {
      speakersFormantRatio = Number((eSpeakersFormant / eVoiceTotal).toFixed(4));
    }
    if (sampleRateHz >= 16000 && eTelBase > 1e-9) {
      highBandEnergyRatio = Number((eAboveTel / eTelBase).toFixed(4));
    }
  }
  const estimatedZcr = zcrCount ? Number((zcrSum / zcrCount).toFixed(4)) : 0;

  // Audio Quality / SNR / Clipping / Soft-clipping / Reverb / Narrowband diagnostics
  const silenceDbs = frameDb.filter((_, idx) => !active[idx]);
  const speechMeanDbVal = speechDbs.length ? meanOf(speechDbs) : -90;
  const noiseFloorDbVal = silenceDbs.length
    ? Math.max(-90, meanOf(silenceDbs))
    : Math.max(-90, minSpeechDb - 6);
  const snrDb = speechDbs.length ? Number(Math.max(0, speechMeanDbVal - noiseFloorDbVal).toFixed(1)) : null;
  const noiseFloorDb = Number(noiseFloorDbVal.toFixed(1));

  // FF-251: free F0 range from SNR-gated voiced frames with octave-jump folding.
  // Done BEFORE phrase-ending contour classification so noisy tails & octave errors don't corrupt uptalk counts.
  const voicedIdx = [];
  for (let f = 0; f < totalFrames; f += 1) {
    if (framePitchHz[f] !== null && (frameDb[f] - noiseFloorDbVal) >= minPitchSnrDb) voicedIdx.push(f);
  }
  const framePitchClean = new Array(totalFrames).fill(null);
  const gatedPitches = [];
  for (let k = 0; k < voicedIdx.length; k += 1) {
    let hz = framePitchHz[voicedIdx[k]];
    const neigh = [];
    for (let j = Math.max(0, k - 3); j <= Math.min(voicedIdx.length - 1, k + 3); j += 1) {
      if (j !== k) neigh.push(framePitchHz[voicedIdx[j]]);
    }
    if (neigh.length >= 2) {
      neigh.sort((a, b) => a - b);
      const med = neigh[Math.floor(neigh.length / 2)];
      const ratio = hz / med;
      if (ratio > 0.42 && ratio < 0.6) hz *= 2;
      else if (ratio > 1.7 && ratio < 2.4) hz /= 2;
    }
    framePitchClean[voicedIdx[k]] = hz;
    gatedPitches.push(hz);
  }

  // Phrase-level prosody: breath-run lengths, ending fade/uptalk, pause split, syllable-burst variance
  const phraseCount = segments.length;
  const avgPhraseMs = phraseCount ? Math.round(speechMs / phraseCount) : 0;
  const maxBreathRunMs = phraseCount ? Math.max(...segments.map(s => s.durationMs)) : 0;

  let hesitationCount = 0;
  let rhetoricalCount = 0;
  for (const p of pauseRangesMs) {
    if (p.durationMs <= COACH_VOICE_THRESHOLDS.shortPauseMaxMs) hesitationCount += 1;
    else rhetoricalCount += 1;
  }
  const rhetoricalPauseRatioPct = pauseRangesMs.length
    ? Math.round((rhetoricalCount / pauseRangesMs.length) * 100)
    : 0;

  let evaluatedEndings = 0;
  let endingFadeCount = 0;
  let endingUptalkCount = 0;
  const fadeDropsDb = [];
  const phraseSyllableRates = [];
  const tailTargetFrames = Math.max(8, Math.round(360 / frameMs));
  const minPeakGapFrames = Math.max(4, Math.round(100 / frameMs));

  for (const seg of segments) {
    if (seg.durationMs < 900) continue;
    const startF = Math.max(0, Math.floor(seg.startMs / frameMs));
    const endF = Math.min(totalFrames, Math.ceil(seg.endMs / frameMs));
    const segFrames = endF - startF;
    if (segFrames < 30) continue;

    // 1. Terminal cadence & energy fade check (body 20-70% vs final ~360ms tail)
    const bodyStart = startF + Math.floor(segFrames * 0.2);
    const bodyEnd = Math.max(bodyStart + 6, Math.min(endF - tailTargetFrames, startF + Math.floor(segFrames * 0.72)));
    let tailEnd = endF;
    while (tailEnd > bodyEnd && !rawActive[tailEnd - 1]) tailEnd -= 1;
    const tailStart = Math.max(bodyEnd, tailEnd - tailTargetFrames);
    const bodyDbs = [];
    const tailDbs = [];
    const bodyPitches = [];
    const tailPitches = [];

    for (let f = bodyStart; f < bodyEnd; f += 1) {
      if (rawActive[f]) {
        bodyDbs.push(frameDb[f]);
        const pClean = framePitchClean[f] ?? (silenceDbs.length === 0 ? framePitchHz[f] : null);
        if (pClean !== null) bodyPitches.push(pClean);
      }
    }
    for (let f = tailStart; f < tailEnd; f += 1) {
      if (rawActive[f]) {
        tailDbs.push(frameDb[f]);
        const pClean = framePitchClean[f] ?? (silenceDbs.length === 0 ? framePitchHz[f] : null);
        if (pClean !== null) tailPitches.push(pClean);
      }
    }
    // FF-255: per-phrase ending classification so a reading score can be checked phrase by phrase.
    const ending = { contour: null, f0Ratio: null, dropDb: null };
    if (bodyDbs.length >= 4 && tailDbs.length >= 3) {
      evaluatedEndings += 1;
      const dropDb = meanOf(bodyDbs) - meanOf(tailDbs);
      fadeDropsDb.push(dropDb);
      if (dropDb >= COACH_VOICE_THRESHOLDS.endingFadeDropDb) endingFadeCount += 1;
      ending.dropDb = Number(dropDb.toFixed(1));
    }
    if (bodyPitches.length >= 3 && tailPitches.length >= 2) {
      const f0Ratio = meanOf(tailPitches) / Math.max(1, meanOf(bodyPitches));
      if (f0Ratio >= 1.08) endingUptalkCount += 1;
      ending.f0Ratio = Number(f0Ratio.toFixed(3));
      ending.contour = f0Ratio >= 1.08 ? 'rise' : (f0Ratio <= 0.94 ? 'fall' : 'level');
    }
    seg.ending = ending;

    // 2. Amplitude-envelope syllable burst rate per phrase (peaks >= 2.5 dB prominence)
    if (seg.durationMs >= 1000) {
      const smoothed = [];
      for (let f = startF; f < endF; f += 1) {
        const prev = frameDb[Math.max(startF, f - 1)];
        const curr = frameDb[f];
        const next = frameDb[Math.min(endF - 1, f + 1)];
        smoothed.push((prev + curr + next) / 3);
      }
      let peaks = 0;
      let lastPeakIdx = -minPeakGapFrames;
      for (let i = 1; i < smoothed.length - 1; i += 1) {
        if (!active[startF + i]) continue;
        if (smoothed[i] > smoothed[i - 1] && smoothed[i] >= smoothed[i + 1] && (i - lastPeakIdx) >= minPeakGapFrames) {
          const leftMin = Math.min(...smoothed.slice(Math.max(0, i - 4), i));
          const rightMin = Math.min(...smoothed.slice(i + 1, Math.min(smoothed.length, i + 5)));
          const prom = smoothed[i] - Math.max(leftMin, rightMin);
          if (prom >= 2.5) {
            peaks += 1;
            lastPeakIdx = i;
          }
        }
      }
      if (peaks >= 2) {
        phraseSyllableRates.push(peaks / (seg.durationMs / 1000));
      }
    }
  }

  const endingCadenceDropPct = evaluatedEndings ? Math.round((endingFadeCount / evaluatedEndings) * 100) : 0;
  const endingFadeDbAvg = fadeDropsDb.length ? Number(meanOf(fadeDropsDb).toFixed(2)) : 0;
  let syllableRateHz = null;
  let syllableRateStdDev = null;
  let paceVariabilityPct = null;
  let paceSpikeCount = 0;
  if (phraseSyllableRates.length) {
    const rateMean = meanOf(phraseSyllableRates);
    const rateStd = phraseSyllableRates.length >= 2 ? stdDevOf(phraseSyllableRates, rateMean) : 0;
    syllableRateHz = Number(rateMean.toFixed(2));
    syllableRateStdDev = Number(rateStd.toFixed(2));
    paceVariabilityPct = rateMean > 0 ? Math.round((rateStd / rateMean) * 100) : 0;
    for (let i = 1; i < phraseSyllableRates.length; i += 1) {
      const prev = phraseSyllableRates[i - 1];
      const curr = phraseSyllableRates[i];
      if (prev > 0 && ((curr - prev) / prev >= 0.3 || curr >= rateMean * 1.32)) {
        paceSpikeCount += 1;
      }
    }
  }

  // Soft-clipping (crest factor + flat-top ceiling) & room reverb decay proxy ($0.00)
  const activeRms = activeSampleCount > 0 ? Math.sqrt(activeRmsSumSq / activeSampleCount) : 0;
  const crestFactorDb = activeRms > 1e-6 && activePeakAbs > 0
    ? Number((20 * Math.log10((activePeakAbs / 32768) / activeRms)).toFixed(2))
    : null;
  let softClipCount = 0;
  const softCeiling = Math.max(22000, Math.round(activePeakAbs * 0.94));
  if (activePeakAbs >= 22000 && activeSampleCount > 0) {
    for (let f = 0; f < totalFrames; f += 1) {
      if (!active[f]) continue;
      const start = f * samplesPerFrame;
      for (let i = start; i < start + samplesPerFrame; i += 1) {
        if (Math.abs(pcm16Samples[i]) >= softCeiling) softClipCount += 1;
      }
    }
  }
  const softClipped = activePeakAbs >= 22000 && activeSampleCount > 0 && (softClipCount / activeSampleCount) >= 0.025 && crestFactorDb !== null && crestFactorDb < 6.5;

  // Reverb decay proxy: measure 20 dB decay time after speech offsets into quiet pauses
  const decayEstimatesMs = [];
  const decayLookFrames = Math.max(6, Math.round(300 / frameMs));
  for (let f = 2; f < totalFrames - decayLookFrames; f += 1) {
    if (rawActive[f - 1] && !rawActive[f] && frameDb[f - 1] > noiseFloorDbVal + 14) {
      const startDb = frameDb[f - 1];
      let droppedAt = -1;
      let interrupted = false;
      for (let d = 1; d <= decayLookFrames; d += 1) {
        if (rawActive[f + d]) { interrupted = true; break; }
        if (startDb - frameDb[f + d] >= 15) { droppedAt = d; break; }
      }
      if (!interrupted) {
        const dtMs = (droppedAt > 0 ? droppedAt : decayLookFrames) * frameMs;
        const drop = droppedAt > 0 ? (startDb - frameDb[f + droppedAt]) : Math.max(1, startDb - frameDb[f + decayLookFrames]);
        // Extrapolate equivalent 20 dB decay (T20 proxy)
        decayEstimatesMs.push(Math.round((dtMs * 20) / Math.max(1, drop)));
      }
    }
  }
  decayEstimatesMs.sort((a, b) => a - b);
  const reverbDecayMs = decayEstimatesMs.length >= 2 ? decayEstimatesMs[Math.floor(decayEstimatesMs.length / 2)] : null;
  const highReverb = reverbDecayMs !== null && reverbDecayMs >= 350;
  const narrowbandAudio = sampleRateHz >= 16000 && highBandEnergyRatio !== null && highBandEnergyRatio < 0.002 && estimatedZcr > 0.06;

  gatedPitches.sort((a, b) => a - b);
  const pct = q => {
    if (!gatedPitches.length) return null;
    const pos = (gatedPitches.length - 1) * q;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    return gatedPitches[lo] + (gatedPitches[hi] - gatedPitches[lo]) * (pos - lo);
  };
  const enoughPitch = gatedPitches.length >= 5;
  const pitchMinHz = enoughPitch ? Number(pct(0.05).toFixed(1)) : null;
  const pitchMaxHz = enoughPitch ? Number(pct(0.95).toFixed(1)) : null;
  const pitchComfortLowHz = enoughPitch ? Number(pct(0.25).toFixed(1)) : null;
  const pitchComfortHighHz = enoughPitch ? Number(pct(0.75).toFixed(1)) : null;
  const pitchRangeSemitones = enoughPitch && pitchMinHz > 0
    ? Number((12 * Math.log2(pitchMaxHz / pitchMinHz)).toFixed(1))
    : null;
  const totalAnalyzedSamples = Math.max(1, totalFrames * samplesPerFrame);
  const clippingRatioPct = Number(((clippingCount / totalAnalyzedSamples) * 100).toFixed(3));
  const loudness = computeLoudnessLufs(pcm16Samples, sampleRateHz);
  const qualityWarnings = [];
  if (snrDb !== null && snrDb < 12) qualityWarnings.push('low_snr');
  if (clippingRatioPct > 0.5) qualityWarnings.push('clipping_detected');
  if (softClipped && !qualityWarnings.includes('clipping_detected')) qualityWarnings.push('soft_clipping_suspected');
  if (highReverb) qualityWarnings.push('high_reverb');
  if (narrowbandAudio) qualityWarnings.push('narrowband_audio');
  if (speechMs < 1200) qualityWarnings.push('short_clip');
  const qualityGrade = (clippingRatioPct > 1.5 || (snrDb !== null && snrDb < 8) || speechDbs.length === 0)
    ? 'poor'
    : (qualityWarnings.length ? 'warn' : 'good');

  // Compact prosody contour (<= 100 bins) for Canvas visualization
  let contour = null;
  if (totalFrames > 0) {
    const targetBins = Math.min(100, Math.max(12, totalFrames));
    const binSize = totalFrames / targetBins;
    const points = [];
    for (let b = 0; b < targetBins; b += 1) {
      const f0Idx = Math.floor(b * binSize);
      const fEnd = Math.min(totalFrames, Math.max(f0Idx + 1, Math.floor((b + 1) * binSize)));
      const dbs = [];
      const f0s = [];
      for (let f = f0Idx; f < fEnd; f += 1) {
        dbs.push(frameDb[f]);
        if (framePitchHz[f] !== null) f0s.push(framePitchHz[f]);
      }
      points.push({
        tSec: Number((((f0Idx + fEnd) * 0.5 * frameMs) / 1000).toFixed(2)),
        db: Number(Math.max(-90, meanOf(dbs)).toFixed(1)),
        f0: f0s.length ? Math.round(meanOf(f0s)) : null
      });
    }
    contour = {
      stepMs: Math.round(binSize * frameMs),
      points
    };
  }

  return {
    durationMs: totalMs,
    speechMs,
    silenceMs,
    speechRatio,
    segments,
    pauseRangesMs,
    offsetMap,
    mapCompactToOriginalMs,
    objectiveMetrics: {
      avgPauseMs,
      dynamicRangeDb: Number(Math.max(0, maxDb - minSpeechDb).toFixed(2)),
      voicedFrames: speechDbs.length,
      pitchMeanHz,
      pitchStdDevHz,
      pitchMinHz,
      pitchMaxHz,
      pitchComfortLowHz,
      pitchComfortHighHz,
      pitchRangeSemitones,
      pitchGatedFrames: gatedPitches.length,
      pitchStabilityPct,
      spectralCentroidHz,
      warmthLowBandRatio,
      alphaRatioDb,
      speakersFormantRatio,
      highBandEnergyRatio,
      crestFactorDb,
      softClipped,
      reverbDecayMs,
      highReverb,
      narrowbandAudio,
      paceSpikeCount,
      estimatedZcr,
      phraseCount,
      avgPhraseMs,
      maxBreathRunMs,
      endingFadeCount,
      endingUptalkCount,
      endingCadenceDropPct,
      endingFadeDbAvg,
      hesitationCount,
      rhetoricalCount, pauseCount600ms:rhetoricalCount, evaluatedEndings,
      rhetoricalPauseRatioPct,
      syllableRateHz,
      syllableRateStdDev,
      paceVariabilityPct,
      noiseFloorDb,
      effectiveSpeechThresholdDb,
      snrDb,
      clippingRatioPct,
      integratedLufs: loudness.integratedLufs,
      shortTermMaxLufs: loudness.shortTermMaxLufs,
      peakDbfs: loudness.peakDbfs,
      loudnessRangeLu: loudness.loudnessRangeLu,
      qualityGrade,
      qualityWarnings,
      contour,
      // FF-253 / REQ-VC27: phonation onset + stability estimate (phrase starts only), SNR-gated.
      phonation: analyzePhonation({ pcm16Samples, sampleRateHz, segments, snrDb, noiseFloorDb })
    }
  };
}

/**
 * Computes zero-cost A/B vocal rehearsal deltas between a baseline measurement object
 * and a follow-up drill recording.
 */
export function compareVoiceAcoustics(before = {}, after = {}) {
  const numDelta = (a, b, digits = 1) => {
    if (a === null || a === undefined || b === null || b === undefined) return null;
    if (!Number.isFinite(Number(a)) || !Number.isFinite(Number(b))) return null;
    return Number((Number(b) - Number(a)).toFixed(digits));
  };

  const deltas = {
    paceWpmDelta: numDelta(before?.paceWpm, after?.paceWpm, 0),
    avgPauseMsDelta: numDelta(before?.avgPauseMs, after?.avgPauseMs, 0),
    pitchStdDevHzDelta: numDelta(before?.pitchStdDevHz, after?.pitchStdDevHz, 2),
    dynamicRangeDbDelta: numDelta(before?.dynamicRangeDb, after?.dynamicRangeDb, 2),
    maxBreathRunMsDelta: numDelta(before?.maxBreathRunMs, after?.maxBreathRunMs, 0),
    endingFadeCountDelta: numDelta(before?.endingFadeCount, after?.endingFadeCount, 0),
    rhetoricalPauseRatioDelta: numDelta(before?.rhetoricalPauseRatioPct, after?.rhetoricalPauseRatioPct, 0),
    syllableRateStdDevDelta: numDelta(before?.syllableRateStdDev, after?.syllableRateStdDev, 2)
  };

  const improvements = [];
  const watchouts = [];

  if (deltas.pitchStdDevHzDelta !== null) {
    if (deltas.pitchStdDevHzDelta >= 3) {
      improvements.push(`Wyraźnie większa modulacja intonacji (+${deltas.pitchStdDevHzDelta} Hz F0 stdDev).`);
    } else if (deltas.pitchStdDevHzDelta <= -4) {
      watchouts.push(`Spadek zmienności intonacji (${deltas.pitchStdDevHzDelta} Hz F0 stdDev) — uważaj na monotonię.`);
    }
  }
  if (deltas.avgPauseMsDelta !== null) {
    if (deltas.avgPauseMsDelta >= 60 && Number(after?.avgPauseMs) <= 1100) {
      improvements.push(`Lepsze osadzenie myśli pauzą (+${deltas.avgPauseMsDelta} ms, obecnie ${after.avgPauseMs} ms).`);
    } else if (Number(before?.avgPauseMs) < 350 && Number(after?.avgPauseMs) < 350) {
      watchouts.push('Pauzy między frazami nadal poniżej 350 ms — wydłuż oddech po tezie.');
    }
  }
  if (deltas.endingFadeCountDelta !== null) {
    if (deltas.endingFadeCountDelta < 0) {
      improvements.push(`Mniej opadających końcówek zdań (${deltas.endingFadeCountDelta}).`);
    } else if (Number(after?.endingFadeCount) > 0 && deltas.endingFadeCountDelta > 0) {
      watchouts.push(`Przybyło cichnących końcówek zdań (+${deltas.endingFadeCountDelta}) — porównaj czytelność ostatniego słowa po krótkiej pauzie.`);
    }
  }
  if (deltas.rhetoricalPauseRatioDelta !== null && deltas.rhetoricalPauseRatioDelta >= 10) {
    improvements.push(`Większy udział świadomych pauz retorycznych (+${deltas.rhetoricalPauseRatioDelta} pp).`);
  }
  if (deltas.maxBreathRunMsDelta !== null && Number(after?.maxBreathRunMs) > 9500) {
    watchouts.push(`Najdłuższa nieprzerwana fraza to ${(Number(after.maxBreathRunMs) / 1000).toFixed(1)} s — rób krótsze bloki oddechowe (< 8 s).`);
  }
  if (!improvements.length && !watchouts.length) {
    improvements.push('Parametry akustyczne zbliżone do próby bazowej — powtórz ćwiczenie z wyraźniejszą pauzą przed tezą.');
  }

  return {
    deltas,
    improvements,
    watchouts
  };
}
