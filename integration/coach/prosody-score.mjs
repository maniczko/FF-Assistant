/**
 * FF-255 / REQ-VC29 + REQ-VC30: journalist prosody analysis and the reading score ("partytura").
 *
 * Score markup (plain text, editable by hand):
 *   /        short pause            //      long pause (ends the sentence unit)
 *   ↑        anticadence (suspend)  ↓       cadence (close the thesis)
 *   *słowo*  logical stress (may span words: *piętnaście procent*)
 *   ^        breath in the pause     [przekonujesz]  sentence intent
 *
 * Measurement honesty (REQ-VC19): cadence, pauses, tempo and ending dynamics come only from the local
 * acoustic analysis. Logical and word stress cannot be measured without word alignment, so they are shown
 * only as AI observations anchored to a quote from the transcript, or as text hints. Without audio every
 * acoustic item is "brak pomiaru akustycznego".
 */

import { COACH_VOICE_THRESHOLDS } from './vad-segmenter.mjs';

export const SCORE_INTENTS = Object.freeze(['informujesz', 'ostrzegasz', 'przekonujesz', 'relacjonujesz']);
export const NO_ACOUSTIC_MEASUREMENT = 'brak pomiaru akustycznego';

export const WPM_REFERENCE = Object.freeze({
  news: { label: 'serwis informacyjny', min: 150, max: 170 },
  announcement: { label: 'zapowiedź', min: 140, max: 160 },
  expert_comment: { label: 'komentarz ekspercki', min: 130, max: 155 },
  interview: { label: 'wywiad / Q&A', min: 135, max: 160 },
  executive: { label: 'prezentacja executive', min: 120, max: 145 },
  meeting: { label: 'rozmowa na spotkaniu', min: 130, max: 165 }
});

/** FF-280: Polish articulation rate reference bands (syllables per second, orientation only). */
export const SYLLABLE_RATE_REFERENCE_PL = Object.freeze({
  slow: 3.0,
  optimalMin: 3.5,
  optimalMax: 5.5,
  fast: 6.0,
  unit: 'syl/s',
  note: 'Orientacyjna norma polska (do końcowej kalibracji na korpusie T-05).'
});

export function classifyPolishSyllableRate(syllableRateHz) {
  const r = Number(syllableRateHz);
  if (syllableRateHz === null || syllableRateHz === undefined || !Number.isFinite(r) || r <= 0) {
    return { rateHz: null, band: 'unknown', reference: SYLLABLE_RATE_REFERENCE_PL };
  }
  const band = r < SYLLABLE_RATE_REFERENCE_PL.optimalMin ? 'slow'
    : r > SYLLABLE_RATE_REFERENCE_PL.optimalMax ? 'fast'
    : 'optimal';
  return { rateHz: Number(r.toFixed(2)), band, reference: SYLLABLE_RATE_REFERENCE_PL };
}

/** FF-273: Speaker-independent intonation range & monotony classification in semitones. */
export function classifyIntonationSemitones({ pitchRangeSemitones = null, pitchMeanHz = null, pitchStdDevHz = null } = {}) {
  const rangeSt = pitchRangeSemitones !== null && pitchRangeSemitones !== undefined && Number.isFinite(Number(pitchRangeSemitones))
    ? Number(Number(pitchRangeSemitones).toFixed(1))
    : null;
  const meanHz = Number(pitchMeanHz);
  const stdHz = Number(pitchStdDevHz);
  const stdDevSemitones = Number.isFinite(meanHz) && meanHz > 0 && Number.isFinite(stdHz) && stdHz >= 0
    ? Number((12 * Math.log2((meanHz + stdHz) / meanHz)).toFixed(2))
    : null;
  if (rangeSt === null && stdDevSemitones === null) {
    return { semitones: null, stdDevSemitones: null, band: 'unknown', note: NO_ACOUSTIC_MEASUREMENT };
  }
  if ((rangeSt !== null && rangeSt < 5) || (stdDevSemitones !== null && stdDevSemitones < 1.2)) {
    return { semitones: rangeSt, stdDevSemitones, band: 'monotone', note: 'Wąski zakres intonacji w półtonach (orientacyjnie do kalibracji na korpusie T-05..T-07).' };
  }
  if ((rangeSt !== null && rangeSt < 7) || (stdDevSemitones !== null && stdDevSemitones < 1.8)) {
    return { semitones: rangeSt, stdDevSemitones, band: 'narrow', note: 'Umiarkowanie wąska modulacja — warto wzmocnić akcent logiczny.' };
  }
  if (rangeSt !== null && rangeSt >= 12) {
    return { semitones: rangeSt, stdDevSemitones, band: 'expressive', note: 'Szeroki, wyraźny zakres intonacji.' };
  }
  return { semitones: rangeSt, stdDevSemitones, band: 'balanced', note: 'Zrównoważona modulacja intonacyjna.' };
}

export const SCORE_GENRES = Object.freeze([
  { id: 'news', title: 'Serwis informacyjny', intent: 'informujesz',
    text: 'Rada nadzorcza zatwierdziła dziś budżet na przyszły rok. Wydatki na rozwój wzrosną o piętnaście procent, do czterdziestu dwóch milionów złotych. Największa część trafi do zespołu obsługi klienta. Zarząd zapowiada pierwsze rekrutacje jeszcze w styczniu.' },
  { id: 'announcement', title: 'Zapowiedź', intent: 'informujesz',
    text: 'Za chwilę połączymy się z naszym biurem w Gdańsku. Opowiemy, jak nowy system planowania skrócił czas dostaw o trzy dni. A po przerwie: czy sztuczna inteligencja zmieni pracę działu finansów?' },
  { id: 'expert_comment', title: 'Komentarz ekspercki', intent: 'przekonujesz',
    text: 'Te liczby wyglądają dobrze, ale nie mówią wszystkiego. Marża rośnie tylko dlatego, że odłożyliśmy inwestycje. Jeśli nie wrócimy do nich w drugim kwartale, za rok zapłacimy za to utratą klientów.' },
  { id: 'interview', title: 'Wywiad / Q&A', intent: 'relacjonujesz',
    text: 'Pyta pan, dlaczego projekt się opóźnił. Odpowiem wprost: dostawca nie dotrzymał terminu, a my za późno to zauważyliśmy. Od marca każdy kamień milowy sprawdzamy co tydzień, nie co miesiąc.' },
  { id: 'executive', title: 'Prezentacja executive', intent: 'przekonujesz',
    text: 'Rekomenduję jedną decyzję: przenieśmy obsługę zamówień do jednego systemu do końca czerwca. To oszczędność dwóch milionów złotych rocznie i o połowę mniej reklamacji. Ryzyko jest jedno: krótki przestój w maju, który zaplanujemy na weekend.' }
]);

const STOPWORDS = new Set(('i a o w z na do od po za przez dla że to jest są był była było być się nie ale lub oraz czy jak tak już jeszcze ten ta te tego tej tym tych który która które których jego jej ich my wy oni ono co gdy gdzie bo więc też tylko '
  + 'przy pod nad przed między u ze we ku jako aby żeby by mamy ma mają będzie będą').split(/\s+/));
const CONJ_BREAK = new Set(['ale', 'lecz', 'jednak', 'więc', 'dlatego', 'ponieważ', 'bo', 'że', 'który', 'która', 'które', 'którzy', 'gdy', 'jeśli', 'jeżeli', 'aby', 'żeby', 'a']);
const CONTRAST_CUES = new Set(['nie', 'tylko', 'jedynie', 'wyłącznie', 'aż', 'zaledwie', 'najważniejsze', 'kluczowe', 'jedną', 'jeden', 'jedno']);
const NUMERAL_WORD = new RegExp('^(?:\\d[\\d.,]*%?|zero|jeden|jedna|jedno|jednego|jednej|jednym|jedną|dwa|dwie|dwóch|dwu|dwom|dwoma|dwun\\p{L}*|dwudzie\\p{L}*|dwie\\p{L}*|'
  + 'trzy|trzech|trzem|trzema|trzyna\\p{L}*|trzydzie\\p{L}*|trzysta|trzeci\\p{L}*|czter\\p{L}*|czwart\\p{L}*|pięć\\p{L}*|pięćdzie\\p{L}*|piętna\\p{L}*|piąt\\p{L}*|'
  + 'sześć\\p{L}*|szesna\\p{L}*|szóst\\p{L}*|siedem\\p{L}*|siedm\\p{L}*|siódm\\p{L}*|osiem\\p{L}*|ośmi\\p{L}*|ósm\\p{L}*|dziewię\\p{L}*|dziewiąt\\p{L}*|dziesię\\p{L}*|dziesiąt\\p{L}*|'
  + 'sto|stu|set|tysi\\p{L}*|milion\\p{L}*|miliard\\p{L}*|procent\\p{L}*|półtor\\p{L}*|pierwsz\\p{L}*|połow\\p{L}*)$', 'iu');

const bare = w => String(w).replace(/^[„"'(\[]+|[”"'),.;:!?…\]]+$/gu, '');
const isNumberish = w => NUMERAL_WORD.test(bare(w));

// ---------- Word stress (REQ-VC29) ----------

const VOWELS = 'aąeęioóuy';
function nuclei(word) {
  const w = word.toLowerCase();
  const idx = [];
  for (let i = 0; i < w.length; i += 1) {
    if (!VOWELS.includes(w[i])) continue;
    if (w[i] === 'i' && i + 1 < w.length && VOWELS.includes(w[i + 1])) continue; // "i" before a vowel only softens
    if (w[i] === 'u' && i > 0 && 'ae'.includes(w[i - 1])) continue; // au / eu diphthong-like
    idx.push(i);
  }
  return idx;
}

// Consonant clusters that can begin a Polish syllable (maximal-onset syllabification for display only).
const ONSETS = new Set(('pr br tr dr kr gr fr wr pl bl kl gl fl wł pł bł kł gł sł zł chł ch chr cz sz rz dz dż dź '
  + 'st sk sp sm sn sł zd zg zb zm zn zw sw tw dw kw gw śl śr śc śm śn źr źd ść ćw cj sj zj nj tj dj pj bj rj mj lj '
  + 'str strz spr skr skł zdr zgr zbr szk szcz szt szp szw szcz trz drz krz grz prz brz chrz wstr pstr ps').split(/\s+/));
const DIGRAPHS = ['ch', 'cz', 'sz', 'rz', 'dz', 'dż', 'dź'];

function isOnset(cluster) {
  const c = cluster.toLowerCase();
  if (!c) return true;
  const core = c.endsWith('i') ? c.slice(0, -1) : c; // softening "i" before a vowel (dzie, sie, cie)
  if (!core) return true;
  if (core.length === 1 || DIGRAPHS.includes(core)) return true;
  return ONSETS.has(core);
}

export function syllabify(word) {
  const w = bare(word);
  const n = nuclei(w);
  if (n.length <= 1) return [w];
  const parts = [];
  let start = 0;
  for (let k = 0; k < n.length - 1; k += 1) {
    const from = n[k] + 1;
    const to = n[k + 1];
    let cut = to;
    for (let i = from; i <= to; i += 1) {
      if (isOnset(w.slice(i, to))) { cut = i; break; }
    }
    parts.push(w.slice(start, cut));
    start = cut;
  }
  parts.push(w.slice(start));
  return parts.filter(Boolean);
}

const STRESS_EXCEPTIONS = Object.freeze([
  { re: /^(?:mate|fi|gra|poli|muzy|tech|logi|staty|informa|repu|bota|ety|prakty|dyna|klini|ceram|grafi)\p{L}*(?:yka|ika|yki|iki|ykę|ikę|yce|ice)$/iu, fromEnd: 3, why: 'wyrazy pochodzenia greckiego na -yka/-ika (akcent na trzeciej sylabie od końca)' },
  { re: /^uniwersytet$/iu, fromEnd: 3, why: 'wymowa wzorcowa z akcentem na trzeciej sylabie od końca' },
  { re: /^rzeczpospolit\p{L}$/iu, fromEnd: 3, why: 'wymowa wzorcowa z akcentem na trzeciej sylabie od końca' },
  { re: /\p{L}(?:li|ły)byśmy$|\p{L}(?:li|ły)byście$/iu, fromEnd: 4, why: 'tryb przypuszczający, 1. i 2. os. lm. — akcent na czwartej sylabie od końca' },
  { re: /\p{L}(?:li|ły)(?:by)$/iu, fromEnd: 3, why: 'tryb przypuszczający, 3. os. lm. — akcent na trzeciej sylabie od końca' },
  { re: /\p{L}(?:li|ły)śmy$|\p{L}(?:li|ły)ście$/iu, fromEnd: 3, why: 'czas przeszły, 1. i 2. os. lm. — akcent na trzeciej sylabie od końca' },
  { re: /^(?:czterysta|siedemset|osiemset|dziewięćset)$/iu, fromEnd: 3, why: 'liczebniki setek — akcent na pierwszej sylabie' }
]);

export function wordStressHint(word) {
  const w = bare(word);
  const syl = syllabify(w);
  if (syl.length < 2) return { word: w, syllables: syl, stressedFromEnd: 1, display: w.toUpperCase(), exception: null };
  const ex = STRESS_EXCEPTIONS.find(e => e.re.test(w));
  const fromEnd = ex ? Math.min(ex.fromEnd, syl.length) : 2;
  const idx = syl.length - fromEnd;
  return {
    word: w,
    syllables: syl,
    stressedFromEnd: fromEnd,
    display: syl.map((s, i) => (i === idx ? s.toUpperCase() : s)).join('-'),
    exception: ex ? ex.why : null
  };
}

export function findStressExceptions(text, limit = 8) {
  const seen = new Map();
  for (const m of String(text || '').matchAll(/\p{L}{5,}/gu)) {
    const hint = wordStressHint(m[0]);
    if (!hint.exception) continue;
    const key = hint.word.toLowerCase();
    if (!seen.has(key)) seen.set(key, { ...hint, confidence: 'text_hint' });
  }
  return [...seen.values()].slice(0, limit);
}

// ---------- Score markup ----------

export function parseScore(markup) {
  const sentences = [];
  let sentence = null;
  let phrase = null;
  let stressOpen = false;
  const ensureSentence = () => {
    if (!sentence) {
      sentence = { intent: null, phrases: [] };
      sentences.push(sentence);
    }
    return sentence;
  };
  const ensurePhrase = () => {
    ensureSentence();
    if (!phrase) {
      phrase = { words: [], endPause: null, contour: null, breathAfter: false };
      sentence.phrases.push(phrase);
    }
    return phrase;
  };
  const lastPhrase = () => {
    for (let s = sentences.length - 1; s >= 0; s -= 1) {
      const ps = sentences[s].phrases;
      if (ps.length) return ps[ps.length - 1];
    }
    return null;
  };
  const tokens = String(markup || '').replace(/([↑↓^])/g, ' $1 ').replace(/(\/\/|\/)/g, ' $1 ').split(/\s+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok === '//' || tok === '/') {
      if (phrase) phrase.endPause = tok === '//' ? 'long' : 'short';
      phrase = null;
      if (tok === '//') sentence = null;
      continue;
    }
    if (tok === '↑' || tok === '↓') {
      const p = phrase || lastPhrase();
      if (p) p.contour = tok === '↑' ? 'rise' : 'fall';
      continue;
    }
    if (tok === '^') {
      const p = phrase || lastPhrase();
      if (p) p.breathAfter = true;
      continue;
    }
    const intent = /^\[(\p{L}+)\]$/u.exec(tok);
    if (intent && SCORE_INTENTS.includes(intent[1].toLowerCase())) {
      if (phrase && phrase.words.length) { phrase = null; sentence = null; }
      ensureSentence().intent = intent[1].toLowerCase();
      continue;
    }
    let text = tok;
    let stressed = stressOpen;
    if (text.startsWith('*')) { stressOpen = true; stressed = true; text = text.slice(1); }
    if (text.endsWith('*') || /\*[,.;:!?…”"]*$/.test(text)) { stressed = true; stressOpen = false; text = text.replace(/\*(?=[,.;:!?…”"]*$)/, ''); }
    if (!text) continue;
    ensurePhrase().words.push({ text, stressed });
  }
  const all = sentences.flatMap(s => s.phrases);
  const stats = {
    sentenceCount: sentences.length,
    phraseCount: all.length,
    wordCount: all.reduce((a, p) => a + p.words.length, 0),
    stressedWords: all.reduce((a, p) => a + p.words.filter(w => w.stressed).length, 0),
    pausesShort: all.filter(p => p.endPause === 'short').length,
    pausesLong: all.filter(p => p.endPause === 'long').length,
    rises: all.filter(p => p.contour === 'rise').length,
    falls: all.filter(p => p.contour === 'fall').length,
    breaths: all.filter(p => p.breathAfter).length
  };
  return { sentences, stats };
}

export function serializeScore(parsed) {
  const out = [];
  for (const s of parsed.sentences) {
    const parts = [];
    if (s.intent) parts.push(`[${s.intent}]`);
    for (const p of s.phrases) {
      const words = [];
      for (let i = 0; i < p.words.length; i += 1) {
        const w = p.words[i];
        const prev = p.words[i - 1];
        const next = p.words[i + 1];
        let t = w.text;
        if (w.stressed && !(prev && prev.stressed)) t = `*${t}`;
        if (w.stressed && !(next && next.stressed)) t = /[,.;:!?…]$/.test(t) ? t.replace(/([,.;:!?…]+)$/, '*$1') : `${t}*`;
        words.push(t);
      }
      parts.push(words.join(' '));
      if (p.contour) parts.push(p.contour === 'rise' ? '↑' : '↓');
      if (p.endPause) parts.push(p.endPause === 'long' ? '//' : '/');
      if (p.breathAfter) parts.push('^');
    }
    out.push(parts.join(' '));
  }
  return out.join('\n');
}

function guessIntent(sentence) {
  const s = sentence.toLowerCase();
  if (/uwag|ryzyk|zagroż|nie wolno|ostrzeg|grozi|niebezpie|zapłacimy/.test(s)) return 'ostrzegasz';
  if (/rekomend|propon|warto|powinni|zachęcam|przenieśmy|zróbmy|decyzj/.test(s)) return 'przekonujesz';
  if (/\b(?:wczoraj|tydzień temu|odpowiem|zauważyliśmy|zdarzyło|był[aoy]?|powiedział)/.test(s)) return 'relacjonujesz';
  return 'informujesz';
}

/** Rule-based score proposal ($0.00, offline). The UI labels it "propozycja automatyczna (reguły lokalne)". */
export function proposeScore(text, { intent = null } = {}) {
  const sentences = String(text || '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?…])\s+/u).filter(Boolean);
  const parsed = { sentences: [] };
  let wordsSinceBreath = 0;
  for (const sText of sentences) {
    const words = sText.split(' ').filter(Boolean);
    const isQuestion = /\?\s*$/.test(sText);
    const s = { intent: intent && SCORE_INTENTS.includes(intent) ? intent : guessIntent(sText), phrases: [] };
    let cur = { words: [], endPause: null, contour: null, breathAfter: false };
    const close = (pause, contour) => {
      if (!cur.words.length) return;
      cur.endPause = pause;
      cur.contour = contour;
      wordsSinceBreath += cur.words.length;
      if (pause === 'long' || wordsSinceBreath >= 14) {
        cur.breathAfter = true;
        wordsSinceBreath = 0;
      }
      s.phrases.push(cur);
      cur = { words: [], endPause: null, contour: null, breathAfter: false };
    };
    words.forEach((w, i) => {
      const lower = bare(w).toLowerCase();
      if (CONJ_BREAK.has(lower) && cur.words.length >= 4) close('short', 'rise');
      cur.words.push({ text: w, stressed: false });
      const last = i === words.length - 1;
      // Break at punctuation; force a break only in very long phrases and never right after a number
      // (so "o trzy / dni" is not split from its unit).
      const longPhrase = cur.words.length >= 11 && !isNumberish(w) && !isNumberish(words[i + 1] || '');
      if (!last && (/[,;:–—]$/.test(w) || longPhrase)) close('short', 'rise');
    });
    close('long', isQuestion ? 'rise' : 'fall');

    // Logical stress: numbers with their unit first, then the word after a contrast cue, else the last
    // content word of the sentence (new information usually comes last in Polish news style).
    const flat = s.phrases.flatMap(p => p.words);
    let marked = false;
    for (let i = 0; i < flat.length; i += 1) {
      if (isNumberish(flat[i].text)) {
        flat[i].stressed = true;
        marked = true;
      }
    }
    if (!marked) {
      const cueIdx = flat.findIndex((w, i) => CONTRAST_CUES.has(bare(w.text).toLowerCase()) && i + 1 < flat.length);
      if (cueIdx >= 0) {
        const target = flat.slice(cueIdx + 1).find(w => {
          const b = bare(w.text).toLowerCase();
          return b.length >= 3 && !STOPWORDS.has(b) && b !== 'co';
        });
        if (target) {
          target.stressed = true;
          marked = true;
        }
      }
    }
    if (!marked) {
      for (let i = flat.length - 1; i >= 0; i -= 1) {
        const b = bare(flat[i].text).toLowerCase();
        if (b.length >= 4 && !STOPWORDS.has(b)) { flat[i].stressed = true; break; }
      }
    }
    parsed.sentences.push(s);
  }
  return serializeScore(parsed);
}

// ---------- Reading evaluation (score vs recorded take) ----------

const contourWord = c => (c === 'rise' ? '↑ kontur wznoszący' : c === 'fall' ? '↓ kontur opadający' : c === 'level' ? 'płasko' : 'brak pomiaru');

export function evaluateScoreReading({ markup, analysis, allowApproximate = false }) {
  const parsed = parseScore(markup);
  const segs = Array.isArray(analysis?.segments) ? analysis.segments : [];
  const durationMs = Number(analysis?.durationMs || 0);
  const speechMs = Number(analysis?.speechMs || 0);
  const phrases = parsed.sentences.flatMap(s => s.phrases);
  const sentenceUnits = parsed.sentences.map(s => ({
    words: s.phrases.flatMap(p => p.words),
    contour: s.phrases.length ? s.phrases[s.phrases.length - 1].contour : null,
    endPause: 'long'
  }));
  const phraseUnits = phrases.map(p => ({ words: p.words, contour: p.contour, endPause: p.endPause }));
  let units = null;
  let alignedSegs = segs;
  let alignment = 'none';
  if (phraseUnits.length && segs.length === phraseUnits.length) { units = phraseUnits; alignment = 'phrase'; }
  else if (sentenceUnits.length && segs.length === sentenceUnits.length) { units = sentenceUnits; alignment = 'sentence'; }
  else if (allowApproximate && phraseUnits.length >= 2 && segs.length >= 2 && Math.abs(segs.length - phraseUnits.length) <= Math.max(2, Math.floor(phraseUnits.length * 0.35))) {
    // Proportional alignment when speaker merged/split 1-2 pauses vs score markup.
    units = phraseUnits;
    alignedSegs = phraseUnits.map((_, i) => segs[Math.min(segs.length - 1, Math.round((i * (segs.length - 1)) / Math.max(1, phraseUnits.length - 1)))]);
    alignment = 'approximate';
  }

  const overallWpm = speechMs > 0 ? Math.round(parsed.stats.wordCount / (speechMs / 60000)) : null;
  const result = {
    alignment,
    segmentCount: segs.length,
    phraseCount: phraseUnits.length,
    sentenceCount: sentenceUnits.length,
    wordCount: parsed.stats.wordCount,
    durationSec: Number((durationMs / 1000).toFixed(1)),
    overallWpm,
    units: [],
    numericWpm: null,
    otherWpm: null,
    contourMatchPct: null,
    longPauseOkPct: null,
    costUsd: 0
  };
  if (!units) {
    result.note = `Nie dopasowano fraz: nagranie ma ${segs.length} odcinków mowy, partytura ${phraseUnits.length} fraz i ${sentenceUnits.length} zdań. Wydłuż pauzy // (≥ 0,5 s), aby pomiar fraz zadziałał.`;
    return result;
  }
  let numW = 0; let numMs = 0; let othW = 0; let othMs = 0; let cmpN = 0; let cmpOk = 0; let lpN = 0; let lpOk = 0;
  units.forEach((u, i) => {
    const seg = alignedSegs[i];
    const next = alignedSegs[i + 1];
    const words = u.words.length;
    const hasNumber = u.words.some(w => isNumberish(w.text));
    const wpm = seg.durationMs > 0 ? Math.round(words / (seg.durationMs / 60000)) : null;
    const actual = seg.ending?.contour || null;
    const match = u.contour && actual ? ((u.contour === 'fall' && actual !== 'rise') || (u.contour === 'rise' && actual === 'rise')) : null;
    const pauseAfterMs = next ? next.startMs - seg.endMs : null;
    if (match !== null) { cmpN += 1; if (match) cmpOk += 1; }
    if (u.endPause === 'long' && pauseAfterMs !== null) { lpN += 1; if (pauseAfterMs >= 500) lpOk += 1; }
    if (hasNumber) { numW += words; numMs += seg.durationMs; } else { othW += words; othMs += seg.durationMs; }
    result.units.push({
      text: u.words.map(w => w.text).join(' '),
      words,
      wpm,
      hasNumber,
      intended: u.contour,
      actual,
      actualLabel: contourWord(actual),
      contourMatch: match,
      endingDropDb: seg.ending?.dropDb ?? null,
      pauseAfterMs,
      intendedPause: u.endPause
    });
  });
  result.numericWpm = numMs ? Math.round(numW / (numMs / 60000)) : null;
  result.otherWpm = othMs ? Math.round(othW / (othMs / 60000)) : null;
  result.contourMatchPct = cmpN ? Math.round((cmpOk / cmpN) * 100) : null;
  result.longPauseOkPct = lpN ? Math.round((lpOk / lpN) * 100) : null;
  if (result.numericWpm && result.otherWpm && result.numericWpm > result.otherWpm * 1.15) {
    result.note = `Na frazach z liczbami przyspieszasz (${result.numericWpm} vs ${result.otherWpm} słów/min) — postaw / przed liczbą i wymów ją wolniej.`;
  }
  return result;
}

// ---------- Report-level journalist prosody (REQ-VC29) ----------

function anchoredAiObservations(aiProsody, transcriptLower) {
  const out = [];
  for (const o of Array.isArray(aiProsody?.observations) ? aiProsody.observations : []) {
    const kind = String(o?.kind || '');
    if (!['logical_stress', 'word_stress', 'number_tempo'].includes(kind)) continue;
    const quote = String(o?.quote || '').trim();
    if (!quote || !transcriptLower.includes(quote.toLowerCase())) continue;
    const entry = { kind, quote: quote.slice(0, 240), confidence: 'ai_observation' };
    if (kind === 'logical_stress') {
      const actual = String(o?.stressedWord || '').trim();
      const expected = String(o?.expectedWord || '').trim();
      const n = Number(o?.sentenceIndex);
      if (!actual || !expected || !quote.toLowerCase().includes(actual.toLowerCase()) || !quote.toLowerCase().includes(expected.toLowerCase())) continue;
      entry.stressedWord = actual;
      entry.expectedWord = expected;
      entry.sentenceIndex = Number.isFinite(n) && n > 0 ? Math.round(n) : null;
      entry.text = `${entry.sentenceIndex ? `W ${entry.sentenceIndex}. zdaniu` : 'W tym zdaniu'} akcentujesz „${actual}” zamiast „${expected}”, przez co gubi się sens.`;
    } else {
      entry.text = String(o?.note || '').slice(0, 300);
    }
    out.push(entry);
  }
  return out.slice(0, 8);
}

function matchSentenceEndings(segments, sentenceEndsMs, toleranceMs = COACH_VOICE_THRESHOLDS.sentenceEndToleranceMs) {
  if (!Array.isArray(segments) || !segments.length || !Array.isArray(sentenceEndsMs) || !sentenceEndsMs.length) {
    return [];
  }
  const used = new Set();
  const matched = [];
  for (const rawEnd of sentenceEndsMs) {
    const endMs = Number(rawEnd);
    if (!Number.isFinite(endMs) || endMs < 0) continue;
    let bestIdx = -1;
    let bestDiff = toleranceMs + 1;
    for (let i = 0; i < segments.length; i += 1) {
      if (used.has(i)) continue;
      const seg = segments[i];
      if (!seg?.ending?.contour || !Number.isFinite(Number(seg.endMs))) continue;
      const diff = Math.abs(Number(seg.endMs) - endMs);
      if (diff <= toleranceMs && diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      used.add(bestIdx);
      matched.push({ segIndex: bestIdx, contour: segments[bestIdx].ending.contour, endMs: segments[bestIdx].endMs });
    }
  }
  return matched;
}

const NON_SENTENCE_ABBREV_RE = /^(?:np|tzn|itd|itp|ok|dr|mgr|prof|ul|godz|al|pl|os|tel|art|ust|pkt|nr|str|vs|mr|ms|mrs|sr|jr|st|m\.in|e\.g|i\.e|r|w)\.$/i;

/**
 * FF-260: extract verified declarative sentence end timestamps (in local audio ms)
 * from speaker-isolated windows. Questions ("?") and abbreviations are strictly excluded,
 * and multi-sentence turns without word-level timings never guess intermediate endings.
 */
export function extractDeclarativeSentenceEndsMs(windows = []) {
  if (!Array.isArray(windows) || !windows.length) return [];
  const ends = [];
  for (const w of windows) {
    if (!w || typeof w !== 'object') continue;
    if (w.timingSource === 'astra') continue;
    const lo = Number(w.localStartMs);
    const hi = Number(w.localEndMs);
    const validBounds = Number.isFinite(lo) && Number.isFinite(hi) && hi > lo;
    const wordList = Array.isArray(w.alignedWords) && w.alignedWords.length
      ? w.alignedWords
      : (Array.isArray(w.words) && w.words.length ? w.words : null);
    if (wordList) {
      for (const word of wordList) {
        const token = String(word?.text || '').trim();
        const endMs = Number(word?.endMs);
        if (!token || !Number.isFinite(endMs) || endMs <= 0) continue;
        if (/\?["'”»)\]]*$/.test(token)) continue;
        if (!/[.!…]["'”»)\]]*$/.test(token)) continue;
        const cleanTok = token.replace(/["'”»)\]]+$/g, '');
        if (NON_SENTENCE_ABBREV_RE.test(cleanTok)) continue;
        if (/^\d+(?:\.\d+)+$/.test(cleanTok)) continue;
        const clamped = validBounds ? Math.max(lo, Math.min(hi, Math.round(endMs))) : Math.round(endMs);
        ends.push(clamped);
      }
      continue;
    }
    if (!validBounds) continue;
    const text = String(w.text || '').trim();
    if (!text || text.includes('?')) continue;
    if (!/[.!…]["'”»)\]]*$/.test(text)) continue;
    // Fail-closed: only single-sentence declarative turns have a verified turn-end timestamp without word timings.
    const internalBreaks = text.match(/[.!?…]["'”»)\]]*\s+[A-ZĄĆĘŁŃÓŚŹŻ]/g);
    if (internalBreaks && internalBreaks.length > 0) continue;
    const lastWord = text.split(/\s+/).pop()?.replace(/["'”»)\]]+$/g, '') || '';
    if (NON_SENTENCE_ABBREV_RE.test(lastWord)) continue;
    ends.push(Math.round(hi));
  }
  return [...new Set(ends)].sort((a, b) => a - b);
}

/**
 * FF-277: synthesize an offline ($0.00) 16 kHz PCM16 WAV prosody & pause guide
 * directly from a reading score ("partytura") so A/B reference listening works
 * offline even before human lector reference clips (K1-K2) are attached.
 */
export function synthesizeScoreGuideWav(markup, { sampleRateHz = 16000, baseF0Hz = 155 } = {}) {
  const parsed = parseScore(markup);
  const phrases = parsed.sentences.flatMap(s => s.phrases);
  if (!phrases.length) throw Error('score_empty');
  const chunks = [];
  for (const ph of phrases) {
    const wordCount = Math.max(1, ph.words.length);
    const durSec = Math.max(0.65, Math.min(6.0, wordCount * 0.4));
    const n = Math.round(durSec * sampleRateHz);
    const tail = Math.min(n, Math.round(0.45 * sampleRateHz));
    const buf = new Int16Array(n);
    let phase = 0;
    const hasStress = ph.words.some(w => w.stressed);
    const contour = ph.contour || (ph.endPause === 'long' ? 'fall' : 'rise');
    for (let i = 0; i < n; i += 1) {
      const t = i / sampleRateHz;
      const k = i < n - tail ? 0 : (i - (n - tail)) / Math.max(1, tail);
      const vib = 1 + 0.025 * Math.sin(2 * Math.PI * 5.2 * t);
      const stressBump = hasStress && i > n * 0.25 && i < n * 0.55 ? 1.09 : 1.0;
      const endSlope = contour === 'rise' ? 0.28 : (contour === 'fall' ? -0.24 : 0);
      const f0 = baseF0Hz * vib * stressBump * (1 + endSlope * k);
      phase += (2 * Math.PI * f0) / sampleRateHz;
      const fadeIn = Math.min(1, i / (0.03 * sampleRateHz));
      const fadeOut = Math.min(1, (n - 1 - i) / (0.03 * sampleRateHz));
      const sylEnv = 0.62 + 0.38 * Math.abs(Math.sin(2 * Math.PI * 3.8 * t));
      const sample = 7600 * fadeIn * fadeOut * sylEnv * (Math.sin(phase) + 0.25 * Math.sin(2 * phase));
      buf[i] = Math.max(-32767, Math.min(32767, Math.round(sample)));
    }
    const pauseSec = ph.endPause === 'long' ? 0.72 : 0.34;
    chunks.push(buf, new Int16Array(Math.round(pauseSec * sampleRateHz)));
  }
  const totalSamples = chunks.reduce((acc, c) => acc + c.length, 0);
  const wav = Buffer.alloc(44 + totalSamples * 2);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36 + totalSamples * 2, 4);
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
  wav.writeUInt32LE(totalSamples * 2, 40);
  let offset = 44;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i += 1) {
      wav.writeInt16LE(chunk[i], offset);
      offset += 2;
    }
  }
  return { wavBuffer: wav, durationSec: Number((totalSamples / sampleRateHz).toFixed(2)), phraseCount: phrases.length };
}

export function analyzeJournalistProsody({
  mode = 'audio_plus_transcript',
  hasAudio = false,
  acousticMetrics = null,
  transcriptText = '',
  aiProsody = null,
  genre = 'meeting',
  segments = null,
  sentenceEndsMs = null,
  windows = null,
  baseline = null
} = {}) {
  const audio = Boolean(hasAudio && acousticMetrics && mode !== 'text_only' && mode !== 'pdf_only');
  const transcriptLower = String(transcriptText || '').toLowerCase();
  const reference = WPM_REFERENCE[genre] || WPM_REFERENCE.meeting;
  const out = {
    status: audio ? 'measured' : 'no_acoustic_measurement',
    label: audio ? 'Pomiar lokalny z nagrania' : NO_ACOUSTIC_MEASUREMENT,
    cadence: { status: NO_ACOUSTIC_MEASUREMENT },
    pauses: { status: NO_ACOUSTIC_MEASUREMENT },
    tempo: { status: NO_ACOUSTIC_MEASUREMENT, reference },
    endings: { status: NO_ACOUSTIC_MEASUREMENT },
    logicalStress: { status: 'not_measured', note: 'Akcent logiczny wymaga wyrównania słów do nagrania — pokazujemy tylko obserwacje AI zakotwiczone w cytacie.', observations: [] },
    wordStress: { status: 'text_hint', exceptions: findStressExceptions(transcriptText) },
    priorities: []
  };
  const ai = anchoredAiObservations(aiProsody, transcriptLower);
  out.logicalStress.observations = audio ? ai.filter(o => o.kind === 'logical_stress') : [];
  if (audio) out.logicalStress.status = out.logicalStress.observations.length ? 'ai_observation' : 'not_measured';

  const candidates = [];
  if (audio) {
    const m = acousticMetrics;
    const phrases = Number(m.phraseCount || 0);
    const effectiveSentenceEndsMs = Array.isArray(sentenceEndsMs) && sentenceEndsMs.length
      ? sentenceEndsMs
      : (Array.isArray(windows) && windows.length ? extractDeclarativeSentenceEndsMs(windows) : null);
    const verifiedEnds = Array.isArray(segments) && Array.isArray(effectiveSentenceEndsMs) && effectiveSentenceEndsMs.length
      ? matchSentenceEndings(segments, effectiveSentenceEndsMs)
      : (Array.isArray(segments)
          ? segments.filter(s => s?.isSentenceEnd === true && s?.ending?.contour).map((s, idx) => ({ segIndex: idx, contour: s.ending.contour, endMs: s.endMs }))
          : []);
    if (verifiedEnds.length > 0) {
      const anticadenceCount = verifiedEnds.filter(e => e.contour === 'rise').length;
      const anticadencePct = Math.round((anticadenceCount / verifiedEnds.length) * 100);
      out.cadence = {
        status: 'measured',
        alignment: 'sentence_verified',
        reason: null,
        phrases: verifiedEnds.length,
        anticadenceCount,
        anticadencePct
      };
      if (verifiedEnds.length >= 3 && anticadencePct >= 35) {
        candidates.push({ id: 'anticadence', severity: 4, source: 'measured',
          title: 'Antykadencja na końcach zdań oznajmujących',
          evidence: `Kontur wznoszący (↑) na ${anticadenceCount} z ${verifiedEnds.length} dopasowanych końców zdań (${anticadencePct}%).`,
          cause: 'Zdanie kończy się melodią pytania zamiast zamknięcia tezy.',
          drill: 'Partytura: postaw ↓ na końcu tezy i powtórz 3 zdania z wyraźnym obniżeniem ostatniej sylaby.' });
      }
    } else {
      out.cadence = {
        status: 'not_measured',
        reason: 'sentence_timing_unavailable',
        note: 'Brak wiarygodnego dopasowania końców zdań do nagrania; kontur końca frazy nie jest oceną antykadencji.',
        phrases,
        anticadenceCount: null,
        anticadencePct: null
      };
    }
    out.pauses = {
      status: 'measured',
      logicalOrPsychological: Number(m.rhetoricalCount || 0),
      shortPauses: Number(m.hesitationCount || 0),
      filled: null,
      transcriptFillers: (String(transcriptText || '').match(/(?<!\p{L})(?:y{2,}|e{2,})(?!\p{L})/giu) || []).length,
      avgPauseMs: m.avgPauseMs ?? null,
      rhetoricalPauseRatioPct: m.rhetoricalPauseRatioPct ?? null
    };
    const baselineWpm = Number.isFinite(Number(baseline?.map?.wpm)) ? Number(baseline.map.wpm) : null;
    const baselineDeltaWpm = (baselineWpm !== null && Number.isFinite(Number(m.paceWpm)))
      ? Math.round(Number(m.paceWpm) - baselineWpm)
      : null;
    out.tempo = {
      status: m.paceWpm || m.syllableRateHz ? 'measured' : 'not_measured',
      wpm: m.paceWpm ?? null,
      baselineWpm,
      baselineDeltaWpm,
      variabilityPct: m.paceVariabilityPct ?? null,
      paceSpikeCount: Number(m.paceSpikeCount || 0),
      maxBreathRunMs: m.maxBreathRunMs ?? null,
      syllableRate: classifyPolishSyllableRate(m.syllableRateHz ?? null),
      reference
    };
    out.intonation = classifyIntonationSemitones({
      pitchRangeSemitones: m.pitchRangeSemitones ?? null,
      pitchMeanHz: m.pitchMeanHz ?? null,
      pitchStdDevHz: m.pitchStdDevHz ?? null
    });
    out.endings = { status: 'measured', fadeCount: Number(m.endingFadeCount || 0), cadenceDropPct: m.endingCadenceDropPct ?? 0, fadeDbAvg: m.endingFadeDbAvg ?? null };
    if (out.intonation.band === 'monotone') {
      candidates.push({ id: 'monotony', severity: 3, source: 'measured',
        title: 'Monotonia intonacyjna (półtony)',
        evidence: `Zakres intonacji: ${out.intonation.semitones ?? 'n/a'} półtonu (stdDev ${out.intonation.stdDevSemitones ?? 'n/a'} półtonu).`,
        cause: 'Zbyt mała różnica wysokości między słowem kluczowym a tłem wypowiedzi.',
        drill: 'Ćwicz akcent logiczny w górę i w dół od komfortowego tonu średniego (w granicach własnego zakresu).' });
    }

    if (Number(m.endingCadenceDropPct || 0) >= 40) {
      candidates.push({ id: 'ending_fade', severity: 4, source: 'measured',
        title: 'Gaśnięcie końcówek',
        evidence: `Głośność spada o ≥ ${COACH_VOICE_THRESHOLDS.endingFadeDropDb} dB na końcu ${m.endingCadenceDropPct}% fraz.`,
        cause: 'Kończy się powietrze przed końcem frazy — ostatnie słowa (często kluczowe) giną.',
        drill: 'Partytura z ^ (oddech) przed długą frazą i *akcentem* na ostatnim słowie tezy.' });
    }
    if (m.paceWpm && m.paceWpm > reference.max + COACH_VOICE_THRESHOLDS.paceFastMarginWpm) {
      candidates.push({ id: 'tempo_fast', severity: 4, source: 'measured',
        title: 'Za szybkie tempo',
        evidence: `${m.paceWpm} słów/min przy orientacyjnym zakresie ${reference.min}–${reference.max} (${reference.label}).`,
        cause: 'Tempo pod presją rośnie, zwłaszcza na liczbach i końcach zdań („gonienie końca zdania”).',
        drill: 'Partytura: // po każdej liczbie i dacie; przeczytaj wolniej o 10–15%.' });
    }
    if (Number(m.rhetoricalCount || 0) === 0 && phrases >= 6) {
      candidates.push({ id: 'no_logical_pause', severity: 3, source: 'measured',
        title: 'Brak pauzy logicznej przed tezą',
        evidence: `Żadna z ${phrases} fraz nie jest poprzedzona dłuższą pauzą.`,
        cause: 'Kluczowa teza nie jest wydzielona — słuchacz nie wie, co jest najważniejsze.',
        drill: 'Postaw // przed najważniejszym zdaniem i *akcent* na słowie niosącym sens.' });
    }
    if (Number(m.maxBreathRunMs || 0) >= 9500) {
      candidates.push({ id: 'long_breath_run', severity: 3, source: 'measured',
        title: 'Zbyt długie bloki bez wdechu',
        evidence: `Najdłuższa nieprzerwana fraza trwała ${(Number(m.maxBreathRunMs) / 1000).toFixed(1)} s (bezpieczny komfort: < 8 s).`,
        cause: 'Długi ciąg mowy bez oddechu sprzyja przyspieszaniu i cichnięciu końcówki zdania.',
        drill: 'Wstaw znak oddechu ^ co 12–16 słów i domknij zdanie przed wzięciem wdechu.' });
    }
    if (Number(m.paceSpikeCount || 0) >= 3) {
      candidates.push({ id: 'pace_spikes', severity: 3, source: 'measured',
        title: 'Nagłe skoki tempa w trakcie wypowiedzi',
        evidence: `Wykryto ${m.paceSpikeCount} wyraźne skoki tempa (+30% vs poprzednia fraza).`,
        cause: 'Pod presją lub na detalach następuje przyspieszenie, przez co słuchacz gubi kluczową liczbę.',
        drill: 'Przed liczbą lub trudną odpowiedzią zrób 600 ms pauzy i zwolnij tempo o 15%.' });
    }
    for (const o of out.logicalStress.observations.slice(0, 2)) {
      candidates.push({ id: 'logical_stress', severity: 4, source: 'ai_observation',
        title: 'Akcent logiczny na niewłaściwym słowie',
        quote: o.quote,
        evidence: o.text,
        cause: 'Akcent pada na słowo pomocnicze, a nie na to, które niesie nową informację.',
        drill: `Partytura: oznacz *${o.expectedWord}* i przeczytaj zdanie 3 razy z pauzą / przed nim.` });
    }
  }
  out.priorities = candidates.sort((a, b) => b.severity - a.severity).slice(0, 3);
  return out;
}
