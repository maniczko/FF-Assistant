/**
 * FF-275 (Spike): Polish Montreal Forced Aligner (MFA) TextGrid parser,
 * local articulation rate estimator (syllables/s & phones/s per speech span),
 * Polish lexical stress placement check, and Windows integration feasibility gate.
 *
 * Read-only research/spike module; does not bundle external Python/Conda binaries
 * and does not declare production readiness without human-corpus calibration (FF-266 T-05).
 */

const SILENCE_LABELS = new Set(['', 'sp', 'sil', 'spn', '<eps>', '<sil>', 'pau']);

const PL_VOWEL_GRAPH_RE = /[aąeęioóuy]/gi;
const MFA_PL_VOWEL_PHONE_RE = /^(?:a|e|i|o|u|y|ɛ|ɔ|ɨ|ɘ|ɪ|ʊ|ə|ɐ|ɑ|ɒ|æ|ø|œ|ɒ̃|ɔ̃|ɛ̃|ũ|ĩ|ɑ̃)(?:ː|̃)?$/i;
const ANTEPENULTIMATE_PL_RE = /(?:yka|ika|yką|iką|yki|iki|yce|ice|ykę|ikę)$/i;

function round3(value) {
  return Number(Number(value).toFixed(3));
}

function unquote(raw) {
  const s = String(raw || '').trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    return s.slice(1, -1).replace(/""/g, '"');
  }
  return s;
}

/**
 * Parses a Praat ooTextFile TextGrid containing IntervalTier tracks (such as MFA output).
 */
export function parsePraatTextGrid(textGridContent) {
  if (typeof textGridContent !== 'string' || !textGridContent.trim()) {
    throw Error('invalid_textgrid_empty');
  }
  const lines = textGridContent.split(/\r?\n/);
  const tiers = [];
  let currentTier = null;
  let pendingInterval = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;

    if (/^item\s*\[\d+\]\s*:?$/i.test(line)) {
      if (currentTier) {
        if (pendingInterval && pendingInterval.xmax > pendingInterval.xmin) {
          currentTier.intervals.push(pendingInterval);
        }
        tiers.push(currentTier);
      }
      currentTier = { name: '', class: '', intervals: [] };
      pendingInterval = null;
      continue;
    }

    if (!currentTier) continue;

    let m;
    if ((m = /^class\s*=\s*(.+)$/i.exec(line))) {
      currentTier.class = unquote(m[1]);
    } else if ((m = /^name\s*=\s*(.+)$/i.exec(line))) {
      currentTier.name = unquote(m[1]);
    } else if (/^intervals\s*\[\d+\]\s*:?$/i.test(line)) {
      if (pendingInterval && pendingInterval.xmax > pendingInterval.xmin) {
        currentTier.intervals.push(pendingInterval);
      }
      pendingInterval = { xmin: 0, xmax: 0, text: '' };
    } else if (pendingInterval && (m = /^xmin\s*=\s*([0-9]+(?:\.[0-9]+)?)$/i.exec(line))) {
      pendingInterval.xmin = Number(m[1]);
    } else if (pendingInterval && (m = /^xmax\s*=\s*([0-9]+(?:\.[0-9]+)?)$/i.exec(line))) {
      pendingInterval.xmax = Number(m[1]);
    } else if (pendingInterval && (m = /^text\s*=\s*(.+)$/i.exec(line))) {
      pendingInterval.text = unquote(m[1]);
      if (pendingInterval.xmax <= pendingInterval.xmin) {
        throw Error(`invalid_textgrid_interval_bounds:${pendingInterval.xmin}->${pendingInterval.xmax}`);
      }
      currentTier.intervals.push(pendingInterval);
      pendingInterval = null;
    }
  }

  if (currentTier) {
    if (pendingInterval && pendingInterval.xmax > pendingInterval.xmin) {
      currentTier.intervals.push(pendingInterval);
    }
    tiers.push(currentTier);
  }

  if (tiers.length === 0) {
    throw Error('invalid_textgrid_no_tiers');
  }

  const byName = Object.create(null);
  for (const tier of tiers) {
    const key = (tier.name || '').toLowerCase();
    if (key) byName[key] = tier.intervals;
  }

  return {
    tiers,
    words: byName.words || byName.word || [],
    phones: byName.phones || byName.phone || []
  };
}

export function isSilenceLabel(label) {
  return SILENCE_LABELS.has(String(label || '').trim().toLowerCase());
}

export function isPolishVowelPhone(phoneLabel) {
  const clean = String(phoneLabel || '').trim();
  if (!clean || isSilenceLabel(clean)) return false;
  if (MFA_PL_VOWEL_PHONE_RE.test(clean)) return true;
  return /^[aąeęioóuy]$/i.test(clean);
}

/**
 * Estimates Polish syllable count from orthography when phoneme tier is absent,
 * avoiding Polish soft-sign 'i' before another vowel (e.g. "nie", "dzien" -> 1 nucleus).
 */
export function estimatePolishSyllablesFromText(word) {
  const raw = String(word || '').trim().toLowerCase();
  if (!raw || isSilenceLabel(raw)) return 0;
  // Treat "i" directly before another Polish vowel as palatalization, not a separate syllable,
  // except "ii"/"ji" endings or standalone clusters where both vocalize.
  const collapsed = raw.replace(/i(?=[aąeęoóuy])/g, '');
  const matches = collapsed.match(PL_VOWEL_GRAPH_RE);
  return matches ? matches.length : 0;
}

/**
 * Groups speech word intervals into continuous speech windows separated by pauses
 * >= pauseThresholdMs, and computes true local articulation rate (syllables/s, phones/s).
 */
export function computeLocalArticulationRate({
  words = [],
  phones = [],
  pauseThresholdMs = 250
} = {}) {
  const speechWords = (Array.isArray(words) ? words : []).filter(w => !isSilenceLabel(w.text) && w.xmax > w.xmin);
  if (speechWords.length === 0) {
    return {
      windows: [],
      speechTimeSec: 0,
      meanArticulationSyllPerSec: 0,
      minWindowSyllPerSec: 0,
      maxWindowSyllPerSec: 0
    };
  }

  const pauseThresholdSec = Math.max(0.05, Number(pauseThresholdMs) / 1000);
  const windows = [];
  let current = [speechWords[0]];

  for (let i = 1; i < speechWords.length; i += 1) {
    const prev = speechWords[i - 1];
    const next = speechWords[i];
    const gap = next.xmin - prev.xmax;
    if (gap >= pauseThresholdSec) {
      windows.push(current);
      current = [next];
    } else {
      current.push(next);
    }
  }
  windows.push(current);

  const validPhones = (Array.isArray(phones) ? phones : []).filter(p => !isSilenceLabel(p.text) && p.xmax > p.xmin);
  const summaries = windows.map((winWords, idx) => {
    const startSec = winWords[0].xmin;
    const endSec = winWords[winWords.length - 1].xmax;
    const spanPhones = validPhones.filter(p => p.xmin >= startSec - 0.002 && p.xmax <= endSec + 0.002);
    const activeSpeechSec = spanPhones.length > 0
      ? spanPhones.reduce((acc, p) => acc + (p.xmax - p.xmin), 0)
      : winWords.reduce((acc, w) => acc + (w.xmax - w.xmin), 0);

    const syllables = spanPhones.length > 0
      ? spanPhones.filter(p => isPolishVowelPhone(p.text)).length
      : winWords.reduce((acc, w) => acc + estimatePolishSyllablesFromText(w.text), 0);

    const safeSec = Math.max(0.001, activeSpeechSec);
    return {
      windowIndex: idx,
      startSec: round3(startSec),
      endSec: round3(endSec),
      activeSpeechSec: round3(activeSpeechSec),
      wordCount: winWords.length,
      syllableCount: syllables,
      phoneCount: spanPhones.length,
      syllablesPerSec: round3(syllables / safeSec),
      phonesPerSec: round3(spanPhones.length / safeSec),
      text: winWords.map(w => w.text).join(' ')
    };
  });

  const totalSpeechSec = summaries.reduce((acc, w) => acc + w.activeSpeechSec, 0);
  const totalSyllables = summaries.reduce((acc, w) => acc + w.syllableCount, 0);
  const rates = summaries.map(w => w.syllablesPerSec);

  return {
    windows: summaries,
    speechTimeSec: round3(totalSpeechSec),
    meanArticulationSyllPerSec: totalSpeechSec > 0 ? round3(totalSyllables / totalSpeechSec) : 0,
    minWindowSyllPerSec: Math.min(...rates),
    maxWindowSyllPerSec: Math.max(...rates)
  };
}

/**
 * Evaluates expected Polish lexical stress position (penultimate default, or antepenultimate
 * for documented -yka/-ika stems) and compares against aligned syllable prominence if acoustic
 * observations (duration/F0/energy) are supplied. Fails closed to "unobserved_acoustics" when
 * no acoustic prominence contours are provided.
 */
export function evaluatePolishStressPlacement(wordInterval, phoneIntervals = [], syllableAcoustics = []) {
  if (!wordInterval || isSilenceLabel(wordInterval.text)) {
    return { status: 'not_speech', word: '', syllableCount: 0 };
  }
  const wordPhones = (Array.isArray(phoneIntervals) ? phoneIntervals : []).filter(
    p => !isSilenceLabel(p.text) && p.xmin >= wordInterval.xmin - 0.002 && p.xmax <= wordInterval.xmax + 0.002
  );
  const vowelPhones = wordPhones.filter(p => isPolishVowelPhone(p.text));
  const syllableCount = vowelPhones.length > 0
    ? vowelPhones.length
    : estimatePolishSyllablesFromText(wordInterval.text);

  if (syllableCount < 2) {
    return {
      status: 'monosyllabic_or_short',
      word: wordInterval.text,
      syllableCount,
      expectedStressedIndexFromEnd: 1
    };
  }

  const isAntepenultimateException = syllableCount >= 3 && ANTEPENULTIMATE_PL_RE.test(wordInterval.text.trim());
  const expectedIndexFromEnd = isAntepenultimateException ? 3 : 2;
  const expectedIndexFromStart = syllableCount - expectedIndexFromEnd;

  const hasValidAcousticEntry = s => Boolean(
    s && typeof s === 'object' &&
    ['f0ZScore', 'energyZScore', 'durationZScore'].some(k => typeof s[k] === 'number' && Number.isFinite(s[k]))
  );
  if (!Array.isArray(syllableAcoustics) || syllableAcoustics.length !== syllableCount || !syllableAcoustics.every(hasValidAcousticEntry)) {
    return {
      status: 'unobserved_acoustics',
      confidence: 'textgrid_only',
      word: wordInterval.text,
      syllableCount,
      expectedIndexFromStart,
      expectedIndexFromEnd,
      stressMatched: null
    };
  }

  let peakIdx = 0;
  let bestScore = -Infinity;
  for (let i = 0; i < syllableAcoustics.length; i += 1) {
    const s = syllableAcoustics[i] || {};
    const normScore = Number(s.f0ZScore ?? 0) * 0.45 + Number(s.energyZScore ?? 0) * 0.35 + Number(s.durationZScore ?? 0) * 0.20;
    if (normScore > bestScore) {
      bestScore = normScore;
      peakIdx = i;
    }
  }

  return {
    status: 'evaluated',
    confidence: 'aligned_acoustic',
    word: wordInterval.text,
    syllableCount,
    expectedIndexFromStart,
    expectedIndexFromEnd,
    observedPeakIndex: peakIdx,
    stressMatched: peakIdx === expectedIndexFromStart
  };
}

/**
 * Evaluates MFA feasibility on Windows for FF Assistant Coach based on measured local
 * host capabilities and corpus validation gates (FF-266 T-05).
 */
export function evaluateMfaFeasibilityDecision({
  hasMfaBinary = false,
  hasPolishAcousticModel = false,
  hasPolishDictionary = false,
  corpusValidationMedianBoundaryMs = null,
  trainerAgreementRate = null
} = {}) {
  const hostReady = Boolean(hasMfaBinary && hasPolishAcousticModel && hasPolishDictionary);
  const corpusValidated =
    Number.isFinite(corpusValidationMedianBoundaryMs) &&
    corpusValidationMedianBoundaryMs <= 25 &&
    Number.isFinite(trainerAgreementRate) &&
    trainerAgreementRate >= 0.85;

  return {
    spikeId: 'FF-275',
    architectureMode: 'optional_external_post_session_batch',
    bundleInDesktopP0Installer: false,
    hostReady,
    corpusValidated,
    readyForProduction: Boolean(hostReady && corpusValidated),
    decision: (hostReady && corpusValidated) ? 'GO_OPTIONAL_MODULE' : 'HOLD_PENDING_HOST_AND_CORPUS_T05'
  };
}
