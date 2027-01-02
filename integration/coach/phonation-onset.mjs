/**
 * FF-253 / REQ-VC27: phonation onset (soft / hard / breathy) and phonation stability estimates, plus the
 * guard against harmful "speak lower to sound serious" advice.
 *
 * Local, $0.00 and explicitly an ESTIMATE: onsets are measured at phrase starts only (after a pause),
 * where the first sound is not masked by co-articulation. A noisy lead with sibilant-like spectrum
 * (high zero-crossing rate) is treated as an unvoiced consonant (s, sz, f…), not as a breathy attack.
 * HNR comes from the normalised autocorrelation peak (r → 10·log10(r/(1−r))), which is lower than
 * Praat's sustained-vowel HNR on connected speech; it is a trend indicator, never a diagnosis.
 */

import { PHONIATRIC_ALERT } from './voice-warmup.mjs';

const ENV_STEP_MS = 5;
const MIN_LAG_HZ = 400;
const MAX_LAG_HZ = 75;

function envelopeDb(pcm, sr, fromSample, toSample) {
  const step = Math.max(1, Math.round((sr * ENV_STEP_MS) / 1000));
  const out = [];
  for (let s = fromSample; s + step <= toSample; s += step) {
    let sum = 0;
    for (let i = s; i < s + step; i += 1) { const v = pcm[i] / 32768; sum += v * v; }
    const rms = Math.sqrt(sum / step);
    out.push(rms > 1e-6 ? 20 * Math.log10(rms) : -120);
  }
  return out;
}

function periodicity(pcm, sr, start, len) {
  const minLag = Math.max(2, Math.floor(sr / MIN_LAG_HZ));
  const maxLag = Math.min(len - 8, Math.ceil(sr / MAX_LAG_HZ));
  if (start < 0 || start + len > pcm.length || maxLag <= minLag) return { r: 0, f0: null };
  let best = 0;
  let bestLag = -1;
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let dot = 0; let e1 = 0; let e2 = 0;
    const n = len - lag;
    for (let k = 0; k < n; k += 1) {
      const a = pcm[start + k]; const b = pcm[start + k + lag];
      dot += a * b; e1 += a * a; e2 += b * b;
    }
    const d = Math.sqrt(e1 * e2);
    const r = d > 0 ? dot / d : 0;
    if (r > best) { best = r; bestLag = lag; }
  }
  return { r: best, f0: bestLag > 0 ? sr / bestLag : null };
}

function zcr(pcm, start, end) {
  let z = 0;
  for (let i = start + 1; i < end; i += 1) if ((pcm[i - 1] >= 0) !== (pcm[i] >= 0)) z += 1;
  return end - start > 1 ? z / (end - start) : 0;
}

function fftInPlace(re, im) {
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
        const nRe = wRe * wLenRe - wIm * wLenIm;
        wIm = wRe * wLenIm + wIm * wLenRe;
        wRe = nRe;
      }
    }
  }
}

/** Cepstral Peak Prominence (CPP) and H1-H2 harmonic tilt estimate on a voiced 40 ms window ($0.00). */
function computeCppAndH1H2(pcm, sr, start, len, f0) {
  let n = 512;
  while (n < len && n < 2048) n *= 2;
  if (start < 0 || start + len > pcm.length) return { cppDb: null, h1MinusH2Db: null };
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < len; i += 1) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / Math.max(1, len - 1)));
    re[i] = (pcm[start + i] / 32768) * w;
  }
  fftInPlace(re, im);
  const logSpec = new Float64Array(n);
  const binHz = sr / n;
  for (let k = 0; k < n; k += 1) {
    const magSq = re[k] * re[k] + im[k] * im[k];
    logSpec[k] = 10 * Math.log10(Math.max(1e-12, magSq));
  }
  // H1 - H2 around f0 and 2*f0
  let h1MinusH2Db = null;
  if (f0 && f0 >= 75 && f0 * 2 < sr * 0.45) {
    const peakDbNear = (hz) => {
      const c = Math.round(hz / binHz);
      let best = -120;
      for (let b = Math.max(1, c - 1); b <= Math.min((n >> 1) - 1, c + 1); b += 1) {
        if (logSpec[b] > best) best = logSpec[b];
      }
      return best;
    };
    h1MinusH2Db = peakDbNear(f0) - peakDbNear(2 * f0);
  }
  // Real cepstrum via FFT of log-power spectrum
  const cRe = new Float64Array(logSpec);
  const cIm = new Float64Array(n);
  fftInPlace(cRe, cIm);
  const qMin = Math.max(2, Math.floor(sr / 350));
  const qMax = Math.min((n >> 1) - 2, Math.ceil(sr / 75));
  if (qMax <= qMin + 2) return { cppDb: null, h1MinusH2Db };
  let peakVal = -Infinity;
  let sumQ = 0;
  let cntQ = 0;
  for (let q = qMin; q <= qMax; q += 1) {
    const v = Math.abs(cRe[q]) / n;
    if (v > peakVal) peakVal = v;
    sumQ += v;
    cntQ += 1;
  }
  const meanQ = cntQ > 0 ? sumQ / cntQ : 0;
  const cppDb = peakVal > 0 && meanQ > 0 ? Number(((peakVal - meanQ) * 10).toFixed(2)) : null;
  return { cppDb, h1MinusH2Db };
}

const median = (arr) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const percentile = (arr, p) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round((p / 100) * (s.length - 1))))];
};

/** Classify the onset of one phrase starting near `startMs`. Returns null when it cannot be measured. */
export function measurePhraseOnset(pcm, sr, startMs) {
  const from = Math.max(0, Math.round(((startMs - 80) * sr) / 1000));
  const to = Math.min(pcm.length, Math.round(((startMs + 500) * sr) / 1000));
  const env = envelopeDb(pcm, sr, from, to);
  if (env.length < 60) return null;
  const msAt = (idx) => Math.round((from * 1000) / sr + idx * ENV_STEP_MS);
  const bodyFrom = Math.round((startMs + 150 - (from * 1000) / sr) / ENV_STEP_MS);
  const plateau = percentile(env.slice(Math.max(0, bodyFrom)), 75);
  if (plateau === null || plateau < -55) return null;
  const i0 = env.findIndex(v => v >= plateau - 25);
  const i90 = env.findIndex(v => v >= plateau - 3);
  if (i0 < 0 || i90 < i0) return null;
  const riseMs = (i90 - i0) * ENV_STEP_MS;

  const t0Sample = from + Math.round((i0 * ENV_STEP_MS * sr) / 1000);
  const win = Math.round((25 * sr) / 1000);
  const hop = Math.round((5 * sr) / 1000);
  let voicedAt = -1;
  for (let s = t0Sample; s + win <= to; s += hop) {
    if (periodicity(pcm, sr, s, win).r >= 0.7) { voicedAt = s; break; }
  }
  if (voicedAt < 0) return null;
  const leadMs = Math.round(((voicedAt - t0Sample) * 1000) / sr);
  const leadZcr = leadMs >= 30 ? zcr(pcm, t0Sample, voicedAt) : null;
  let type;
  if (leadMs >= 60) type = leadZcr !== null && leadZcr >= 0.25 ? 'consonant' : 'breathy';
  else if (riseMs <= 15) type = 'hard';
  else type = 'soft';
  return {
    tMs: msAt(i0),
    type,
    riseMs,
    voicingLeadMs: leadMs,
    leadZcr: leadZcr === null ? null : Number(leadZcr.toFixed(3)),
    sharpnessDbPer10ms: Number(((22 / Math.max(ENV_STEP_MS, riseMs)) * 10).toFixed(1))
  };
}

/**
 * Phonation summary for a recording. `segments` are the VAD speech segments; only phrases that start
 * after a pause and last ≥ 400 ms are evaluated.
 */
export function analyzePhonation({ pcm16Samples, sampleRateHz = 16000, segments = [], maxHnrWindows = 400, snrDb = null, noiseFloorDb = null } = {}) {
  const pcm = pcm16Samples;
  if (!pcm || !pcm.length || !segments.length) return null;
  const sr = sampleRateHz;
  const onsets = [];
  for (const seg of segments) {
    if (seg.durationMs < 400) continue;
    const o = measurePhraseOnset(pcm, sr, seg.startMs);
    if (o) onsets.push(o);
  }
  const evaluated = onsets.filter(o => o.type !== 'consonant');
  const counts = { soft: 0, hard: 0, breathy: 0 };
  for (const o of evaluated) counts[o.type] += 1;
  let dominantOnset = null;
  let dominantReason = null;
  if (evaluated.length < 3) {
    dominantReason = 'too_few_onsets';
  } else {
    const [top, n] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    dominantOnset = n / evaluated.length >= 0.5 ? top : 'mixed';
  }

  // HNR and F0 instability on 40 ms windows inside phrase bodies (skip first/last 150 ms).
  const winLen = Math.round((40 * sr) / 1000);
  const windows = [];
  for (const seg of segments) {
    const a = Math.round(((seg.startMs + 150) * sr) / 1000);
    const b = Math.round(((seg.endMs - 150) * sr) / 1000);
    for (let s = a; s + winLen <= b; s += winLen) windows.push({ s, seg });
  }
  const stride = Math.max(1, Math.ceil(windows.length / Math.max(1, maxHnrWindows)));
  const hnrs = [];
  const f0Steps = [];
  const cpps = [];
  const h1h2s = [];
  let prev = null;
  for (let i = 0; i < windows.length; i += stride) {
    const { s, seg } = windows[i];
    const p = periodicity(pcm, sr, s, winLen);
    if (p.r >= 0.4 && p.f0) {
      const r = Math.min(0.999, p.r);
      hnrs.push(10 * Math.log10(r / (1 - r)));
      if (stride === 1 && prev && prev.seg === seg && prev.s + winLen === s && prev.f0) {
        f0Steps.push((Math.abs(p.f0 - prev.f0) / ((p.f0 + prev.f0) / 2)) * 100);
      } else if (stride > 1) {
        // Measure adjacent window (s + winLen) even when strided so long recordings still report F0 stability.
        const segEndSample = Math.round(((seg.endMs - 150) * sr) / 1000);
        if (s + 2 * winLen <= segEndSample) {
          const pNext = periodicity(pcm, sr, s + winLen, winLen);
          if (pNext.r >= 0.4 && pNext.f0) {
            f0Steps.push((Math.abs(pNext.f0 - p.f0) / ((pNext.f0 + p.f0) / 2)) * 100);
          }
        }
      }
      if (cpps.length < 80) {
        const spec = computeCppAndH1H2(pcm, sr, s, winLen, p.f0);
        if (spec.cppDb !== null) cpps.push(spec.cppDb);
        if (spec.h1MinusH2Db !== null) h1h2s.push(spec.h1MinusH2Db);
      }
      prev = { s, seg, f0: p.f0 };
    } else {
      prev = null;
    }
  }
  const hnrDbMedian = hnrs.length ? Number(median(hnrs).toFixed(1)) : null;
  const cppDbMedian = cpps.length ? Number(median(cpps).toFixed(2)) : null;
  const h1MinusH2DbMedian = h1h2s.length ? Number(median(h1h2s).toFixed(1)) : null;
  const lowRoomSnr = Number.isFinite(Number(snrDb)) && Number(snrDb) < 16;
  return {
    confidence: 'estimate',
    evaluatedOnsets: evaluated.length,
    skippedConsonantOnsets: onsets.length - evaluated.length,
    counts,
    dominantOnset,
    dominantReason,
    onsets: onsets.slice(0, 30),
    onsetRiseMsMedian: evaluated.length ? median(evaluated.map(o => o.riseMs)) : null,
    onsetSharpness: evaluated.length ? Number(median(evaluated.map(o => o.sharpnessDbPer10ms)).toFixed(1)) : null,
    hnrDbMedian,
    cppDbMedian,
    h1MinusH2DbMedian,
    f0InstabilityPct: f0Steps.length ? Number(median(f0Steps).toFixed(1)) : null,
    roughnessFlag: hnrDbMedian !== null && hnrDbMedian < 7 && !lowRoomSnr,
    roughnessUnreliableReason: lowRoomSnr ? 'low_room_snr' : null,
    noiseFloorDbUsed: Number.isFinite(Number(noiseFloorDb)) ? Number(noiseFloorDb) : null
  };
}

// ---------- Guard: no artificial lowering of pitch, no forcing the larynx ----------

export const FORCED_REGISTER_ADVICE = /(m[óo]w(?:i[cć])?\s+(?:znacznie\s+|troch[ęe]\s+|nieco\s+)?ni[żz]ej|ni[żz]sz(?:ym|y|ego)\s+(?:g[łl]os|ton|rejestr)|obni[żz](?:y[cć]|aj|enie|aj[ąa]c)?\s+(?:sw[óo]j\s+|swoj[ąa]\s+)?(?:g[łl]os|ton|rejestr|wysoko[śs][ćc]|tonacj)|zejd[źz]\s+(?:z\s+(?:g[łl]osem|tonem)\s+)?(?:ni[żz]ej|w\s+d[óo][łl])|g[łl][ęe]bsz(?:ym|y)\s+g[łl]os|basem|forsuj|wymu[śs](?:zaj|i[cć])\s+(?:ni[żz]sz|g[łl][ęe]bsz)|przyci[śs]nij\s+krta[ńn]|speak\s+(?:in\s+a\s+)?lower|lower\s+(?:your\s+)?(?:voice|pitch|register|tone)|deeper\s+voice|deepen\s+your\s+voice|push\s+(?:your\s+)?voice\s+down)/iu;

export function containsForcedRegisterAdvice(text) {
  return FORCED_REGISTER_ADVICE.test(String(text || ''));
}

/** Local drills assigned from the measured onset pattern (never medical; roughness → rest + hydration). */
export function phonationMotorFixes(phonation) {
  if (!phonation) return [];
  const out = [];
  if (phonation.dominantOnset === 'hard') {
    out.push({
      title: 'Twardy atak głosowy',
      rootCause: 'Energia szybko narasta na początku frazy. Sprawdź w odsłuchu, czy start jest nagły.',
      drill: 'Rozluźnij żuchwę (3 ziewnięcia z opuszczoną szczęką), potem „h-ala, h-ola” z lekkim wydechem przed samogłoską i przejście do „ala, ola” bez uderzenia.',
      targetCue: 'Luźna szczęka, start na wydechu.',
      source: 'local_dsp'
    });
  } else if (phonation.dominantOnset === 'breathy') {
    out.push({
      title: 'Chuchający atak głosowy',
      rootCause: 'Początek frazy ma więcej szumu. Porównaj dwa swobodne powtórzenia.',
      drill: 'Mruczanka „mmm” przechodząca w samogłoskę („mmm-ama”, „mmm-oko”); start dźwięku w tym samym momencie co wydech.',
      targetCue: 'Dźwięk razem z oddechem, nie po nim.',
      source: 'local_dsp'
    });
  }
  if (phonation.roughnessFlag) {
    out.push({
      title: 'Szorstkie brzmienie (szacunek)',
      rootCause: 'Niski stosunek harmonicznych do szumu w nagraniu — możliwe zmęczenie głosu lub słaba jakość mikrofonu.',
      drill: 'Rozgrzewka mruczanką 2 min, nawodnienie i przerwa głosowa; powtórz nagranie bliżej mikrofonu. ' + PHONIATRIC_ALERT,
      targetCue: 'Lekko, bez forsowania.',
      source: 'local_dsp'
    });
  }
  return out;
}
