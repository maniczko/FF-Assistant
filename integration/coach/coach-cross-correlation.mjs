/**
 * Voice Coach V2 (FF-RA-11): deterministic cross-correlation engine linking
 * CO (content/rhetoric from Terra) x JAK (vocal delivery/prosody from Astra + local DSP)
 * x REAKCJA (observed next interlocutor turn).
 *
 * Honesty & safety rules:
 * - Zero acoustic claims in text_only / pdf_only mode or on poor-SNR/clipped audio.
 * - Zero medical diagnoses and zero forced pitch/register lowering advice.
 * - Strictly observational phrasing (co-occurrence and next-turn observation, never unverified causation).
 */

import { weakSignal } from './coach-evidence.mjs';

const HEDGING_RE = /\b(?:wydaje mi si[eę]|tak jakby|przepraszam,? [żz]e|chyba|mo[zż]e|w sumie|troszk[eę]|jakby|ewentualnie|tak naprawd[eę]|szczerze m[oó]wi[aą]c|maybe|actually|sort of|kind of|just|i think|basically|probably)\b/i;
const STRONG_OBJECTION_RE = /\b(?:nie zgadz|za drog|za wysok|zbyt wysok|za d[łl]ug|problem|ryzyk|obaw|w[aą]tpliw|nie jestem pew|nie mo[zż]emy|rabat|zni[zż]k|bud[zż]et|too expensive\b|concern|risk\b|pushback\b|not sure\b|delay|op[oó][zź]n|zagwarantowa[ćc]|over budget|cannot approve)/i;
const OBJECTION_RE = /\b(?:nie zgadz|za drog|za wysok|zbyt wysok|za d[łl]ug|problem|ryzyk|obaw|w[aą]tpliw|ale\b|jednak\b|nie jestem pew|too expensive\b|concern|risk\b|pushback\b|however\b|not sure\b|delay|op[oó][zź]n|zagwarantowa[ćc])|\?/i;
const ALIGNMENT_RE = /\b(?:zgoda\b|ok\b|dobrze\b|akceptuj|potwierdz|ustalon|zr[oó]bmy\b|wchodzimy\b|brzmi dobrze|agreed\b|sounds good|approved\b|confirmed\b|let's do|deal\b)/i;

const SIGNAL_LABELS = Object.freeze({
  logical_stress: 'akcent logiczny',
  ending_swallowing: 'połykanie końcówek',
  nasal_endings: 'końcówki nosowe',
  sibilant_series_merge: 'szeregi s/sz/ś',
  consonant_cluster_reduction: 'grupy spółgłosek',
  vowel_reduction: 'redukcja samogłosek',
  lexical_stress: 'akcent wyrazowy',
  english_sound: 'wymowa EN',
  delivery_strength: 'mocna strona emisji',
  pace_rush: 'przyspieszenie tempa',
  ending_fade: 'cichnąca końcówka',
  audible_breath: 'słyszalny wdech'
});

function classifyReaction(text) {
  const s = String(text || '').trim();
  if (!s) return 'followup_turn';
  if (OBJECTION_RE.test(s)) {
    return /\?/.test(s) ? 'clarification_or_pushback' : 'objection_or_pushback';
  }
  if (ALIGNMENT_RE.test(s)) return 'alignment_or_decision';
  return 'followup_turn';
}

function reactionSummaryPl(kind) {
  switch (kind) {
    case 'objection_or_pushback': return 'rozmówca zgłosił zastrzeżenie lub obiekcję';
    case 'clarification_or_pushback': return 'rozmówca dopytał o doprecyzowanie lub zgłosił wątpliwość';
    case 'alignment_or_decision': return 'rozmówca potwierdził kierunek lub zgodę';
    default: return 'rozmówca podjął wątek w kolejnej turze';
  }
}

function buildCombinedInsight({ patternId, co, jak, reakcja }) {
  const nextNote = reakcja ? ` W kolejnej turze ${reactionSummaryPl(reakcja.kind)}.` : '';
  switch (patternId) {
    case 'hedging_plus_ending_fade':
      return {
        coachingLink: `Zmiękczenie sformułowania współwystępuje ze spadkiem energii na końcu frazy (CO × JAK).${nextNote}`,
        combinedDrill: 'Przeczytaj wersję Executive bez słów zmiękczających, z pauzą ≥ 600 ms przed tezą i utrzymaną głośnością do ostatniej sylaby.'
      };
    case 'rush_after_objection':
      return {
        coachingLink: `W odpowiedzi po obiekcji tempo rośnie przy jednoczesnym rozbudowaniu treści — skraca to przestrzeń na wybrzmienie tezy.${nextNote}`,
        combinedDrill: 'Zrób 1-sekundową pauzę po pytaniu rozmówcy, otwórz krótką tezą (BLUF) i utrzymaj tempo ~140 WPM.'
      };
    case 'delayed_bluf_without_pause':
      return {
        coachingLink: `Późne dojście do rekomendacji współwystępuje z brakiem pauzy retorycznej (≥ 600 ms), przez co wniosek zlewa się z tłem.${nextNote}`,
        combinedDrill: 'Postaw pauzę // przed kluczową rekomendacją i wypowiedz ją jako pierwsze zdanie w 18 słowach.'
      };
    case 'anticadence_on_declarative':
      return {
        coachingLink: `Wznosząca melodia (↑) na końcu zdania oznajmującego współwystępuje z osłabioną formą rekomendacji.${nextNote}`,
        combinedDrill: 'Powtórz zdanie Executive 3 razy, domykając ostatnią sylabę naturalnym opadnięciem kadencji (↓) bez obniżania rejestru.'
      };
    case 'voice_signal_on_rewrite':
      return {
        coachingLink: `W tym samym fragmencie zbiega się uwaga treściowa (${co.area}) z obserwacją głosową (${jak.signals.slice(0, 2).join(', ')}).${nextNote}`,
        combinedDrill: 'Połącz obie korekty w 1 próbie A/B (25 s): najpierw krótka struktura zdania, potem wyraźna pauza i czysta artykulacja końcówek.'
      };
    case 'content_and_delivery_aligned':
      return {
        coachingLink: `Spójny fragment: klarowna struktura treści idzie w parze ze stabilną emisją i pauzą.${nextNote}`,
        combinedDrill: 'Zachowaj ten wzorzec (pauza przed wnioskiem + równe domknięcie frazy) jako punkt odniesienia w kolejnych spotkaniach.'
      };
    default:
      return {
        coachingLink: `Współwystępowanie korekty treściowej (${co.area}) i parametrów głosowych na tym samym znaczniku czasu.${nextNote}`,
        combinedDrill: 'Nagraj jedną 30-sekundową próbę A/B z poprawionym tekstem, kontrolując pauzę ≥ 600 ms i równe tempo.'
      };
  }
}

export function buildCoachCrossCorrelation({
  report,
  windows = [],
  turns = [],
  acousticMetrics = null
} = {}) {
  if (!report || typeof report !== 'object') {
    return { status: 'insufficient_overlap', audioAvailable: false, summary: 'Brak danych raportu do korelacji.', patterns: [], items: [] };
  }
  const mode = String(report.analysisMode || '');
  if (mode === 'text_only' || mode === 'pdf_only') {
    return {
      status: 'text_only',
      audioAvailable: false,
      summary: 'Tryb tekstowy/PDF — korelacja treści z głosem (CO × JAK × REAKCJA) wymaga nagrania audio.',
      patterns: [],
      items: []
    };
  }
  const obj = acousticMetrics || report.voiceCoach?.objectiveMeasurements || null;
  if (!obj || report.voiceCoach?.status !== 'evaluated' || report.voiceCoach?.audioQualityBlocked || weakSignal(obj)) {
    return {
      status: 'audio_quality_blocked',
      audioAvailable: false,
      summary: 'Brak wiarygodnego toru audio — pominięto korelację parametrów głosowych z treścią.',
      patterns: [],
      items: []
    };
  }

  const winByTurn = new Map();
  for (const w of Array.isArray(windows) ? windows : []) {
    if (w?.turnId) winByTurn.set(w.turnId, w);
  }
  const turnList = Array.isArray(turns) ? turns : [];
  const turnIndexById = new Map();
  turnList.forEach((t, idx) => {
    if (t?.turnId) turnIndexById.set(t.turnId, idx);
  });

  const notesByTurn = new Map();
  for (const n of Array.isArray(report.evidence?.notesByTurn) ? report.evidence.notesByTurn : []) {
    if (!n?.turnId) continue;
    const arr = notesByTurn.get(n.turnId) || [];
    arr.push(n.text);
    notesByTurn.set(n.turnId, arr);
  }

  const reviewSignalsByTurn = new Map();
  const allSignals = [
    ...(Array.isArray(report.voiceReview?.practice) ? report.voiceReview.practice : []),
    ...(Array.isArray(report.voiceReview?.keep) ? report.voiceReview.keep : []),
    ...(Array.isArray(report.voiceReview?.signals) ? report.voiceReview.signals : [])
  ];
  for (const sig of allSignals) {
    if (!sig?.turnId) continue;
    const arr = reviewSignalsByTurn.get(sig.turnId) || [];
    const label = SIGNAL_LABELS[sig.kind] || sig.kind || 'obserwacja głosowa';
    if (!arr.some(x => x.kind === sig.kind && x.word === sig.word)) {
      arr.push({ kind: sig.kind || 'other', label, word: sig.word || '', note: sig.note || '' });
    }
    reviewSignalsByTurn.set(sig.turnId, arr);
  }

  const pressureExamples = new Set((report.voiceReview?.pressure?.examples || []).map(x => x.turnId).filter(Boolean));
  const verifiedAnticadenceEnds = new Set(
    (report.prosody?.cadence?.status === 'measured' && Array.isArray(report.prosody?.cadence?.verifiedSegments))
      ? report.prosody.cadence.verifiedSegments.filter(s => s.contour === 'rise').map(s => s.turnId).filter(Boolean)
      : []
  );

  // Collect CO (content) candidates anchored to user turns
  const candidates = [];
  for (const rw of Array.isArray(report.executiveCoach?.rewrites) ? report.executiveCoach.rewrites : []) {
    if (!rw?.turnId) continue;
    candidates.push({
      turnId: rw.turnId,
      timestampMs: rw.timestampMs ?? null,
      co: {
        area: `Executive (${rw.framework || 'BLUF'})`,
        quote: String(rw.originalUtterance || '').slice(0, 220),
        issue: String(rw.weaknessReason || rw.rationale || 'Możliwe wzmocnienie struktury rekomendacji.').slice(0, 220),
        improved: String(rw.improvedExecutiveVersion || '').slice(0, 220),
        hasHedging: HEDGING_RE.test(String(rw.originalUtterance || ''))
      },
      reactionObj: rw.reaction || null
    });
  }
  for (const pl of Array.isArray(report.polishCoach?.rewrites) ? report.polishCoach.rewrites : []) {
    if (!pl?.turnId || candidates.some(c => c.turnId === pl.turnId)) continue;
    candidates.push({
      turnId: pl.turnId,
      timestampMs: pl.timestampMs ?? null,
      co: {
        area: `Polszczyzna (${pl.category || 'precyzja'})`,
        quote: String(pl.originalUtterance || '').slice(0, 220),
        issue: String(pl.rationale || 'Możliwe uproszczenie i zwiększenie precyzji.').slice(0, 220),
        improved: String(pl.executiveVersion || pl.conciseVersion || '').slice(0, 220),
        hasHedging: HEDGING_RE.test(String(pl.originalUtterance || ''))
      },
      reactionObj: null
    });
  }
  for (const en of Array.isArray(report.englishCoach?.items) ? report.englishCoach.items : []) {
    if (!en?.turnId || en.asrSuspect || candidates.some(c => c.turnId === en.turnId)) continue;
    candidates.push({
      turnId: en.turnId,
      timestampMs: en.timestampMs ?? null,
      co: {
        area: 'Business English',
        quote: String(en.originalUtterance || '').slice(0, 220),
        issue: String(en.errorExplanation || en.grammarRule || 'Korekta frazy angielskiej.').slice(0, 220),
        improved: String(en.executiveVersion || en.correctedVersion || '').slice(0, 220),
        hasHedging: HEDGING_RE.test(String(en.originalUtterance || ''))
      },
      reactionObj: null
    });
  }

  // Also include turns that have verified local DSP/Astra signals + user text even if Terra had no rewrite on them
  for (const [tId, sigs] of reviewSignalsByTurn.entries()) {
    if (candidates.some(c => c.turnId === tId)) continue;
    const idx = turnIndexById.get(tId);
    const t = idx !== undefined ? turnList[idx] : null;
    if (!t?.mine) continue;
    const isStrength = sigs.every(s => s.kind === 'delivery_strength');
    candidates.push({
      turnId: tId,
      timestampMs: t.startMs ?? null,
      co: {
        area: isStrength ? 'Spójna wypowiedź' : 'Fragment z obserwacją głosową',
        quote: String(t.text || '').slice(0, 220),
        issue: isStrength ? 'Wypowiedź spójna z obserwacją mocnej strony.' : 'Sprawdź spójność sformułowania i akcentu w tym fragmencie.',
        improved: '',
        hasHedging: HEDGING_RE.test(String(t.text || ''))
      },
      reactionObj: null
    });
  }

  const items = [];
  const patternSet = new Set();

  for (const cand of candidates) {
    const win = winByTurn.get(cand.turnId) || null;
    const tm = win?.metrics?.status === 'measured' ? win.metrics : null;
    const turnSigs = reviewSignalsByTurn.get(cand.turnId) || [];
    const turnNotes = notesByTurn.get(cand.turnId) || [];

    const idx = turnIndexById.get(cand.turnId);
    const prevTurn = idx !== undefined && idx > 0 ? turnList[idx - 1] : null;
    const nextTurn = idx !== undefined && idx + 1 < turnList.length ? turnList[idx + 1] : null;
    const afterObjection = pressureExamples.has(cand.turnId) || Boolean(
      prevTurn && !prevTurn.mine && prevTurn.speaker && !prevTurn.ambiguous && STRONG_OBJECTION_RE.test(prevTurn.text || '')
    );

    const signals = [];
    for (const s of turnSigs) {
      signals.push(s.word ? `${s.label} („${s.word}”)` : s.label);
    }
    for (const n of turnNotes.slice(0, 2)) {
      signals.push(n);
    }
    const metricsSummary = tm
      ? {
          wpm: tm.paceWpm ?? null,
          fadePct: tm.fadePct ?? null,
          pauseCount600ms: tm.pauseCount600ms ?? null,
          blufLatencySec: tm.blufLatencySec ?? null
        }
      : null;

    if (metricsSummary) {
      if (metricsSummary.fadePct >= 40) signals.push(`cichnące końcówki (${metricsSummary.fadePct}%)`);
      if (metricsSummary.wpm && metricsSummary.wpm > 170) signals.push(`szybkie tempo (${metricsSummary.wpm} WPM)`);
      if (metricsSummary.pauseCount600ms === 0 && (metricsSummary.blufLatencySec ?? 0) >= 6) {
        signals.push('brak pauzy ≥ 600 ms przed tezą');
      }
    }
    if (verifiedAnticadenceEnds.has(cand.turnId)) {
      signals.push('antykadencja (↑) na końcu zdania w tym fragmencie');
    }
    // Strictly turn-anchored: never stamp global meeting averages onto an unmeasured turn.
    if (!signals.length && !metricsSummary) continue;

    let reakcja = null;
    if (cand.reactionObj?.text) {
      reakcja = {
        turnId: cand.reactionObj.turnId || null,
        timestampMs: cand.reactionObj.timestampMs ?? null,
        kind: classifyReaction(cand.reactionObj.text),
        excerpt: String(cand.reactionObj.text).slice(0, 200)
      };
    } else if (nextTurn && !nextTurn.mine && !nextTurn.ambiguous && nextTurn.speaker && nextTurn.text) {
      reakcja = {
        turnId: nextTurn.turnId,
        timestampMs: nextTurn.startMs ?? null,
        kind: classifyReaction(nextTurn.text),
        excerpt: String(nextTurn.text).slice(0, 200)
      };
    }

    // Determine dominant pattern strictly from turn-local signals and measurements
    const hasFade = (metricsSummary?.fadePct ?? 0) >= 40 || turnSigs.some(s => s.kind === 'ending_fade');
    const hasRush = (metricsSummary?.wpm ?? 0) > 170 || turnSigs.some(s => s.kind === 'pace_rush');
    const hasAnticadenceOnTurn = verifiedAnticadenceEnds.has(cand.turnId);
    const hasDelayedBluf = (metricsSummary?.blufLatencySec ?? 0) >= 6 && (metricsSummary?.pauseCount600ms ?? 0) === 0;
    const isStrengthOnly = turnSigs.length > 0 && turnSigs.every(s => s.kind === 'delivery_strength') && !cand.co.hasHedging;

    let patternId = 'voice_signal_on_rewrite';
    if (isStrengthOnly) patternId = 'content_and_delivery_aligned';
    else if (cand.co.hasHedging && hasFade) patternId = 'hedging_plus_ending_fade';
    else if (afterObjection && hasRush) patternId = 'rush_after_objection';
    else if (hasDelayedBluf) patternId = 'delayed_bluf_without_pause';
    else if (hasAnticadenceOnTurn && cand.co.area.startsWith('Executive')) patternId = 'anticadence_on_declarative';

    patternSet.add(patternId);
    const jak = {
      signals: [...new Set(signals)].slice(0, 4),
      metrics: metricsSummary,
      afterObjection
    };
    const { coachingLink, combinedDrill } = buildCombinedInsight({ patternId, co: cand.co, jak, reakcja });
    const weight = (turnSigs.length ? 3 : 0) + (metricsSummary ? 2 : 0) + (reakcja ? 2 : 0) + (afterObjection ? 1 : 0) + (turnNotes.length ? 1 : 0);

    items.push({
      turnId: cand.turnId,
      timestampMs: cand.timestampMs ?? win?.sourceStartMs ?? null,
      patternId,
      weight,
      co: {
        area: cand.co.area,
        quote: cand.co.quote,
        issue: cand.co.issue,
        improved: cand.co.improved
      },
      jak,
      reakcja,
      coachingLink,
      combinedDrill
    });
  }

  items.sort((a, b) => b.weight - a.weight || (a.timestampMs ?? 0) - (b.timestampMs ?? 0));
  const topItems = items.slice(0, 6).map(({ weight: _w, ...rest }) => rest);
  const patterns = [...patternSet];

  if (!topItems.length) {
    return {
      status: 'insufficient_overlap',
      audioAvailable: true,
      summary: 'Brak nakładających się znaczników treści i sygnałów głosowych na tych samych wypowiedziach.',
      patterns: [],
      items: []
    };
  }

  const reactionCount = topItems.filter(i => Boolean(i.reakcja)).length;
  const lead = topItems[0];
  const primaryMechanism = lead.patternId !== 'content_and_delivery_aligned'
    ? lead.coachingLink
    : null;
  const summary = `Powiązano ${topItems.length} ${topItems.length === 1 ? 'moment' : (topItems.length < 5 ? 'momenty' : 'momentów')} treści z parametrami głosu (${reactionCount} z zaobserwowaną reakcją rozmówcy). Pierwszy priorytet: ${lead.coachingLink}`;

  return {
    status: 'evaluated',
    audioAvailable: true,
    primaryMechanism,
    summary,
    patterns,
    items: topItems
  };
}
