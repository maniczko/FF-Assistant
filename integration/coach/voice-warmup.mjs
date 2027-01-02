/**
 * FF-252 / REQ-VC26: guided 5-10 min (or quick 3 min) voice warm-up and daily voice hygiene.
 * Everything here is local DSP and static content: no OpenAI call, $0.00 budget.
 */

export const VOICE_WARMUP_KIND = 'voice_warmup';
export const VOICE_WARMUP_RECORD_ID = 'state';
export const HUM_SYLLABLES = Object.freeze(['m', 'n', 'ng']);
export const SSS_MIN_SEC = 1;
export const SSS_MAX_SEC = 120;

export const WARMUP_STEPS = Object.freeze([
  {
    id: 'release',
    step: 1,
    title: 'Rozluźnienie i oddech',
    fullMinutes: 2,
    quickMinutes: 0.75,
    instructions: [
      'Powoli przechyl głowę na boki i do przodu (bez odchylania do tyłu), 3 razy w każdą stronę.',
      'Unieś barki do uszu, przytrzymaj 2 s i opuść — 5 powtórzeń.',
      'Rozmasuj żuchwę i pozwól jej opaść; ziewnij z otwartym gardłem.',
      'Oddech dolnożebrowo-przeponowy: dłonie na dolnych żebrach, wdech nosem rozszerza je na boki, barki zostają w miejscu.'
    ]
  },
  {
    id: 'sss',
    step: 2,
    title: 'Równy wydech „sss”',
    fullMinutes: 2,
    quickMinutes: 0.75,
    instructions: [
      'Weź spokojny wdech dolnożebrowy i wydychaj na równym, cichym „sss”.',
      'Utrzymuj stały strumień — bez pchania na końcu. Zatrzymaj stoper, gdy dźwięk słabnie.',
      'Powtórz 3 razy; zapisujemy Twój rekord.'
    ]
  },
  {
    id: 'hum',
    step: 3,
    title: 'Mruczanki „m” / „n” / „ng”',
    fullMinutes: 3,
    quickMinutes: 1,
    instructions: [
      'Mrucz w swoim wygodnym tonie z luźno złączonymi ustami — poczuj wibrację na wargach i w nosie.',
      'Nagraj 5–10 s na każdą głoskę; lokalny pomiar pokaże udział niskiego pasma (ciepło rezonansu).',
      'Nie dociskaj krtani i nie obniżaj sztucznie tonu — liczy się swobodny, dźwięczny rezonans.'
    ]
  },
  {
    id: 'articulation',
    step: 4,
    title: 'Łamańce rozruchowe',
    fullMinutes: 1.5,
    quickMinutes: 0.5,
    instructions: ['Powiedz każdy łamaniec 2 razy: najpierw wolno i wyraźnie, potem w tempie rozmowy.'],
    tongueTwisters: [
      'Stół z powyłamywanymi nogami.',
      'Król Karol kupił królowej Karolinie korale koloru koralowego.'
    ]
  }
]);

export const VOICE_HYGIENE_CHECKLIST = Object.freeze([
  { id: 'hydration', label: 'Nawodnienie: ok. 1,5–2 l wody w ciągu dnia, łyk wody przed i w trakcie spotkań.' },
  { id: 'no_throat_clearing', label: 'Zamiast odchrząkiwania: łyk wody albo przełknięcie śliny.' },
  { id: 'voice_rest', label: 'Regeneracja: po długim dniu mówienia 15–30 min ciszy głosowej (bez szeptu).' },
  { id: 'humidity', label: 'Nawilżone powietrze; ograniczona kawa i alkohol przed ważnym wystąpieniem.' },
  { id: 'no_shouting', label: 'Bez przekrzykiwania hałasu — podejdź bliżej albo użyj mikrofonu.' }
]);

export const PHONIATRIC_ALERT = 'Chrypka trwająca dłużej niż 2 tygodnie, ból lub pieczenie krtani oraz utrata głosu '
  + 'wymagają konsultacji foniatrycznej lub laryngologicznej. Krwioplucie lub duszność wymagają pilnej pomocy medycznej. '
  + 'Ćwiczenia w aplikacji nie zastępują diagnozy lekarskiej — '
  + 'przy bólu przerwij rozgrzewkę.';

export function planWarmup(mode = 'full') {
  const quick = mode === 'quick';
  const steps = WARMUP_STEPS.map(s => ({ ...s, minutes: quick ? s.quickMinutes : s.fullMinutes }));
  const totalMinutes = Number(steps.reduce((a, s) => a + s.minutes, 0).toFixed(2));
  return { mode: quick ? 'quick' : 'full', totalMinutes, steps };
}

// In-place iterative radix-2 FFT on real input; returns the power spectrum for bins 0..n/2.
function powerSpectrum(frame) {
  const n = frame.length;
  const re = Float64Array.from(frame);
  const im = new Float64Array(n);
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k += 1) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
  const out = new Float64Array(n / 2 + 1);
  for (let k = 0; k <= n / 2; k += 1) out[k] = re[k] * re[k] + im[k] * im[k];
  return out;
}

/**
 * Resonance "warmth" of a hum: share of spectral energy in the low band (70-600 Hz) relative to the
 * voice band (70-4000 Hz), summed over frames within rangeDb of the loudest frames and above minLevelDb.
 * Higher = more energy in the fundamental and nasal resonance region.
 */
export function computeWarmthLowBandRatio({
  pcm16Samples,
  sampleRateHz = 16000,
  frameSize = 1024,
  lowBandHz = [70, 600],
  voiceBandHz = [70, 4000],
  rangeDb = 25,
  minLevelDb = -50
} = {}) {
  const samples = pcm16Samples || new Int16Array(0);
  const frames = Math.floor(samples.length / frameSize);
  const empty = { warmthLowBandRatio: null, voicedFrames: 0, durationSec: Number((samples.length / sampleRateHz).toFixed(2)), levelDb: null };
  if (frames < 1) return empty;
  const window = new Float64Array(frameSize);
  for (let i = 0; i < frameSize; i += 1) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (frameSize - 1));
  const dbs = new Float64Array(frames);
  for (let f = 0; f < frames; f += 1) {
    let acc = 0;
    for (let i = 0; i < frameSize; i += 1) {
      const v = samples[f * frameSize + i] / 32768;
      acc += v * v;
    }
    dbs[f] = 10 * Math.log10(acc / frameSize + 1e-12);
  }
  // Gate relative to the loudest frames (a hum is mostly continuous sound, so a low percentile is not a
  // reliable noise floor) plus an absolute floor so silence or room noise alone is never measured.
  const sortedDb = Array.from(dbs).sort((a, b) => a - b);
  const peakDb = sortedDb[Math.floor((sortedDb.length - 1) * 0.95)];
  const gate = Math.max(peakDb - rangeDb, minLevelDb);
  const binHz = sampleRateHz / frameSize;
  const toBin = hz => Math.min(frameSize / 2, Math.max(0, Math.round(hz / binHz)));
  const [lo0, lo1] = lowBandHz.map(toBin);
  const [v0, v1] = voiceBandHz.map(toBin);
  let low = 0;
  let voice = 0;
  let voiced = 0;
  let levelAcc = 0;
  const frame = new Float64Array(frameSize);
  for (let f = 0; f < frames; f += 1) {
    if (dbs[f] < gate) continue;
    for (let i = 0; i < frameSize; i += 1) frame[i] = (samples[f * frameSize + i] / 32768) * window[i];
    const p = powerSpectrum(frame);
    for (let k = v0; k <= v1; k += 1) {
      voice += p[k];
      if (k >= lo0 && k <= lo1) low += p[k];
    }
    voiced += 1;
    levelAcc += dbs[f];
  }
  if (!voiced || voice <= 0) return { ...empty };
  return {
    warmthLowBandRatio: Number((low / voice).toFixed(3)),
    voicedFrames: voiced,
    durationSec: empty.durationSec,
    voicedSec: Number(((voiced * frameSize) / sampleRateHz).toFixed(2)),
    levelDb: Number((levelAcc / voiced).toFixed(1))
  };
}

export function emptyWarmupState(profileId) {
  return { kind: 'VoiceWarmupState', version: 1, profileId, sssBestSec: null, sssHistory: [], hums: [], hygieneLog: [], sessions: [] };
}

const keepLast = (arr, n) => arr.slice(Math.max(0, arr.length - n));

export function recordSss(state, seconds, nowIso = new Date().toISOString()) {
  const sec = Number(seconds);
  if (!Number.isFinite(sec) || sec < SSS_MIN_SEC || sec > SSS_MAX_SEC) throw Error('invalid_sss_seconds');
  const rounded = Number(sec.toFixed(1));
  const isRecord = state.sssBestSec === null || rounded > state.sssBestSec;
  return {
    state: {
      ...state,
      sssBestSec: isRecord ? rounded : state.sssBestSec,
      sssHistory: keepLast([...state.sssHistory, { atUtc: nowIso, seconds: rounded }], 30)
    },
    isRecord
  };
}

/**
 * Local $0.00 measurement of a sustained "sss" breath-support exhale take:
 * detects continuous high-frequency fricative energy (3.0-7.5 kHz) vs low band,
 * reports continuous duration, loudness stability (stdDevDb) and fade slope (dB/s).
 */
export function analyzeSssTake({ pcm16Samples, sampleRateHz = 16000, frameSize = 512 } = {}) {
  const samples = pcm16Samples;
  const empty = { durationSec: 0, stdDevDb: null, fadeSlopeDbPerSec: null, fricativeRatio: null, verdict: 'too_short' };
  if (!samples?.length || sampleRateHz < 8000) return empty;
  const frames = Math.floor(samples.length / frameSize);
  if (frames < 4) return empty;
  const window = new Float64Array(frameSize);
  for (let i = 0; i < frameSize; i += 1) window[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (frameSize - 1)));
  const toBin = (hz) => Math.max(1, Math.min(frameSize / 2 - 1, Math.round((hz * frameSize) / sampleRateHz)));
  const [f0, f1] = [toBin(3000), toBin(Math.min(7500, sampleRateHz * 0.47))];
  const [l0, l1] = [toBin(100), toBin(1200)];
  const frameDbs = [];
  const fricActive = [];
  const fricRatios = [];
  const frameBuf = new Float64Array(frameSize);
  for (let f = 0; f < frames; f += 1) {
    let sumSq = 0;
    for (let i = 0; i < frameSize; i += 1) {
      const s = samples[f * frameSize + i] / 32768;
      sumSq += s * s;
      frameBuf[i] = s * window[i];
    }
    const rms = Math.sqrt(sumSq / frameSize);
    const db = rms > 1e-6 ? 20 * Math.log10(rms) : -120;
    frameDbs.push(db);
    if (db < -48) { fricActive.push(false); continue; }
    const p = powerSpectrum(frameBuf);
    let hi = 0;
    let lo = 0;
    for (let k = f0; k <= f1; k += 1) hi += p[k];
    for (let k = l0; k <= l1; k += 1) lo += p[k];
    const ratio = hi / Math.max(1e-12, hi + lo);
    fricRatios.push(ratio);
    fricActive.push(ratio >= 0.45);
  }
  // Find longest continuous fricative run (allowing 1-frame micro-dip)
  let bestStart = 0;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;
  let gap = 0;
  for (let f = 0; f < frames; f += 1) {
    if (fricActive[f]) {
      if (curStart < 0) curStart = f;
      curLen += 1 + gap;
      gap = 0;
      if (curLen > bestLen) { bestLen = curLen; bestStart = curStart; }
    } else if (curStart >= 0 && gap < 1) {
      gap += 1;
    } else {
      curStart = -1; curLen = 0; gap = 0;
    }
  }
  const frameSec = frameSize / sampleRateHz;
  const durationSec = Number((bestLen * frameSec).toFixed(1));
  if (durationSec < SSS_MIN_SEC) {
    return { ...empty, durationSec, fricativeRatio: fricRatios.length ? Number((fricRatios.reduce((a, b) => a + b, 0) / fricRatios.length).toFixed(3)) : null };
  }
  const runDbs = frameDbs.slice(bestStart, bestStart + bestLen).filter(v => v > -90);
  const meanDb = runDbs.reduce((a, b) => a + b, 0) / Math.max(1, runDbs.length);
  const stdDevDb = Number(Math.sqrt(runDbs.reduce((a, b) => a + (b - meanDb) ** 2, 0) / Math.max(1, runDbs.length)).toFixed(2));
  const third = Math.max(1, Math.floor(runDbs.length / 3));
  const headMean = runDbs.slice(0, third).reduce((a, b) => a + b, 0) / third;
  const tailMean = runDbs.slice(-third).reduce((a, b) => a + b, 0) / third;
  const fadeSlopeDbPerSec = Number(((tailMean - headMean) / Math.max(0.5, durationSec * 0.67)).toFixed(2));
  const verdict = stdDevDb <= 3.5 && fadeSlopeDbPerSec >= -1.2 ? 'steady' : 'fading';
  return {
    durationSec,
    stdDevDb,
    fadeSlopeDbPerSec,
    fricativeRatio: fricRatios.length ? Number((fricRatios.reduce((a, b) => a + b, 0) / fricRatios.length).toFixed(3)) : null,
    verdict
  };
}

export function recordHum(state, { syllable, measurement, nowIso = new Date().toISOString() }) {
  if (!HUM_SYLLABLES.includes(syllable)) throw Error('invalid_hum_syllable');
  const entry = { atUtc: nowIso, syllable, ...measurement };
  const previous = [...state.hums].reverse().find(h => h.syllable === syllable) || null;
  return {
    state: { ...state, hums: keepLast([...state.hums, entry], 60) },
    entry,
    previous
  };
}

export function recordHygiene(state, { checks = {}, date, nowIso = new Date().toISOString() }) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? date : nowIso.slice(0, 10);
  const known = Object.fromEntries(VOICE_HYGIENE_CHECKLIST.map(c => [c.id, Boolean(checks[c.id])]));
  const log = state.hygieneLog.filter(h => h.date !== day);
  log.push({ date: day, checks: known, done: Object.values(known).filter(Boolean).length });
  log.sort((a, b) => a.date.localeCompare(b.date));
  return { ...state, hygieneLog: keepLast(log, 60) };
}

export function recordWarmupSession(state, { mode, completedSteps = [], nowIso = new Date().toISOString() }) {
  const steps = completedSteps.filter(id => WARMUP_STEPS.some(s => s.id === id));
  return { ...state, sessions: keepLast([...state.sessions, { atUtc: nowIso, mode: mode === 'quick' ? 'quick' : 'full', completedSteps: steps }], 60) };
}

export function summarizeWarmupState(state, today = new Date().toISOString().slice(0, 10)) {
  const latestHum = Object.fromEntries(HUM_SYLLABLES.map(s => [s, [...state.hums].reverse().find(h => h.syllable === s) || null]));
  return {
    sssBestSec: state.sssBestSec,
    sssLastSec: state.sssHistory.length ? state.sssHistory[state.sssHistory.length - 1].seconds : null,
    sssHistory: keepLast(state.sssHistory, 10),
    latestHum,
    hygieneToday: state.hygieneLog.find(h => h.date === today) || null,
    hygieneStreakDays: hygieneStreak(state.hygieneLog, today),
    lastSession: state.sessions.length ? state.sessions[state.sessions.length - 1] : null,
    sessionCount: state.sessions.length
  };
}

function hygieneStreak(log, today) {
  const done = new Set(log.filter(h => h.done >= 3).map(h => h.date));
  let streak = 0;
  const d = new Date(`${today}T00:00:00Z`);
  while (done.has(d.toISOString().slice(0, 10))) {
    streak += 1;
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return streak;
}
