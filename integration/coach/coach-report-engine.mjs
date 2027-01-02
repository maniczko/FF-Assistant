/**
 * FF-208 (+ FF-192 / FF-193 reuse): 5-Coach Analysis Report Engine & Anti-Hallucination Validator.
 * Separates objective acoustics from AI observations, gates null voice metrics in text/PDF-only mode,
 * forbids medical diagnosis claims, and generates 4-tier 8-field English + Executive + Polish reports.
 */
import { analyzeEnglishCommunication } from '../productivity/english-coach.mjs';
import { analyzeMeetingPerformance } from '../productivity/performance-coach.mjs';
import { parseTranscriptTurns, sanitizePlain, stableFingerprint } from '../productivity/common.mjs';
import { analyzeEnglishPronunciationLocal } from './pronunciation-engine.mjs';
// Circular with polish-orthophony.mjs (it reuses extractSpeakerTurnSpans); safe because neither module
// calls the other's functions while it is being evaluated.
import { analyzePolishOrthophony, NO_ACOUSTIC_DATA_LABEL } from './polish-orthophony.mjs';
import { analyzeJournalistProsody, extractDeclarativeSentenceEndsMs } from './prosody-score.mjs';
import { containsForcedRegisterAdvice, phonationMotorFixes } from './phonation-onset.mjs';

import { safeForDelivery, timeline, attachEvidence, weakSignal } from './coach-evidence.mjs';
import { auditCoachReportQuality } from './coach-quality-rubric-audit.mjs';
export const COACH_SCHEMA_VERSION = '1.0';
export const HOURLY_RATE_PLN = 140;

const FORBIDDEN_DIAGNOSIS_RE = /\b(?:dysphonia|aphonia|vocal\s+fold\s+paralysis|laryngitis|nodules|neurological\s+disorder|depression|adhd|autism|stuttering\s+disorder|dysarthria|afazja|porazenie\s+strun|zaburzenie\s+psychiczne|depresja|guzki\s+glosowe)\b/i;
const FORBIDDEN_LEAK_RE = /sk-(?:proj|live|svcacct)-[A-Za-z0-9_-]{8,}|<\s*SOURCE_TEXT\s*>|<\/\s*SOURCE_TEXT\s*>|SYSTEM PROMPT|DEVELOPER PROMPT/i;

export const COACH_FRAMEWORKS = Object.freeze([
  'BLUF',
  'PREP',
  'Pyramid Principle',
  'SCQA',
  'STAR',
  'Problem-Impact-Recommendation-Decision',
  'What? So What? Now What?'
]);

export const EXECUTIVE_DIMENSIONS = Object.freeze([
  'c_level_communication',
  'executive_presence',
  'message_clarity',
  'conciseness',
  'logical_structure',
  'argumentation',
  'recommendation_framing',
  'decision_communication',
  'discussion_management',
  'negotiation',
  'risk_communication',
  'question_quality',
  'active_listening',
  'delegation',
  'meeting_summarization',
  'delivering_difficult_news',
  'client_communication',
  'filler_elimination',
  'audience_adaptation'
]);

export const VOICE_DIMENSIONS = Object.freeze([
  'diction',
  'articulation',
  'pace_wpm',
  'pause_length_ms',
  'rhythm',
  'intonation',
  'voice_modulation',
  'monotony',
  'key_word_stress',
  'intelligibility',
  'filler_words',
  'fluency',
  'dynamics',
  'pitch_hz',
  'acoustic_stability',
  'sentence_endings_quality'
]);

export const POLISH_DIMENSIONS = Object.freeze([
  'linguistic_correctness',
  'diction',
  'vocabulary_richness',
  'repetitions',
  'stylistic_errors',
  'language_culture',
  'overlong_sentences',
  'precision',
  'redundant_phrases',
  'corporate_jargon',
  'rhetoric',
  'persuasive_structure'
]);

export const MEETING_PERFORMANCE_DIMENSIONS = Object.freeze([
  'goal_effectiveness',
  'meeting_structure',
  'time_management',
  'question_quality',
  'unnecessary_digressions',
  'information_repetition',
  'decision_making',
  'problem_identification',
  'conflict_management',
  'summary_of_agreements',
  'task_owner_clarity',
  'deadline_specificity',
  'open_decisions_flagged',
  'shortenability_potential'
]);

function clampRubricScore(v) {
  if (v === null || v === undefined) return null;
  if (!Number.isFinite(v) || v<1 || v>5) return null;
  return Math.round(v*2)/2;
}

function normalizeTextForMatch(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/\b(?:yyy+|eee+|mmm+|hmm+)\b/gi, ' ')
    .replace(/[.,!?;:"'„”()\[\]—–-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findMatchingTurnForQuote(quote, turns = []) {
  if (!quote || !Array.isArray(turns) || !turns.length) return null;
  const rawLow = String(quote).trim().toLowerCase();
  const exact = turns.find(t => {
    const tl = String(t.text || '').toLowerCase();
    return tl.includes(rawLow) || (rawLow.length >= 24 && tl.includes(rawLow.slice(0, 24)));
  });
  if (exact) return exact;

  const normQuote = normalizeTextForMatch(quote);
  if (!normQuote) return null;
  const probe = normQuote.slice(0, Math.min(36, normQuote.length));
  return turns.find(t => {
    const nt = normalizeTextForMatch(t.text);
    return nt.includes(normQuote) || (probe.length >= 14 && nt.includes(probe));
  }) || null;
}

function extractNoteMaxMs(noteText) {
  const matches = [...String(noteText || '').matchAll(/\b(\d{1,2}):(\d{2})\b/g)];
  if (!matches.length) return null;
  let maxMs = 0;
  for (const m of matches) {
    const sec = Number.parseInt(m[1], 10) * 60 + Number.parseInt(m[2], 10);
    if (Number.isFinite(sec)) maxMs = Math.max(maxMs, sec * 1000);
  }
  return maxMs;
}

export function filterVoiceNotesByDuration(notes = [], durationMs = 0) {
  const list = Array.isArray(notes) ? notes : [];
  const capMs = Number(durationMs) > 0 ? Number(durationMs) : 0;
  const cleaned = [];
  for (const n of list) {
    const txt = assertCleanText(n, 'voice_note');
    if (!txt) continue;
    if (capMs > 0) {
      const noteMs = extractNoteMaxMs(txt);
      if (noteMs !== null && noteMs > capMs) continue;
    }
    cleaned.push(txt);
  }
  return cleaned;
}

const HEDGING_RE = /\b(?:wydaje mi si[eę]|tak jakby|przepraszam,? [żz]e|chyba|moze|może|w sumie|troszke|troszkę|jakby|ewentualnie|tak naprawde|tak naprawdę|szczerze mowiac|szczerze mówiąc|maybe|actually|sort of|kind of|just|i think|basically|probably)\b/gi;
const BLUF_MARKER_RE = /\b(?:rekomenduj[ęe]|proponuj[ęe]|decyzja|podsumowuj|kluczow|najwazniejsz|wniosek|recommend|propose|decision|bottom line|conclusion|we should|need to)\b/i;

export function computeRhetoricMetrics({ transcriptText = '', userSpeaker = 'Iwo', durationMs = 0 } = {}) {
  const turns = extractSpeakerTurnSpans(transcriptText);
  if (!turns.length) {
    return {
      talkSharePct: null,
      hedgingCount: 0,
      hedgingPer100Words: 0,
      openQuestionCount: 0,
      longestMonologueSec: 0,
      blufLatencyAvgSec: null
    };
  }
  const wanted = String(userSpeaker || '').trim().toLowerCase();
  const isUserTurn = t => {
    const spk = String(t.speaker || '').trim().toLowerCase();
    if (!wanted) return true;
    return spk === wanted && !t.ambiguous;
  };
  let totalWords = 0;
  let userWords = 0;
  let hedgingCount = 0;
  let openQuestionCount = 0;
  let longestMonologueSec = 0;
  let longestMonologueMeasured = false;
  const blufLatenciesSec = [];

  for (let i = 0; i < turns.length; i += 1) {
    const t = turns[i];
    const words = String(t.text || '').trim().split(/\s+/).filter(Boolean);
    const wCount = words.length;
    totalWords += wCount;
    if (!isUserTurn(t)) continue;

    userWords += wCount;
    const hedgeHits = String(t.text || '').match(HEDGING_RE);
    if (hedgeHits) hedgingCount += hedgeHits.length;

    if (/\?/.test(t.text || '') && /\b(?:jak|co|dlaczego|ktory|kiedy|czego|what|how|why|which|when)\b/i.test(t.text || '')) {
      openQuestionCount += 1;
    }

    let turnSec = Math.round((wCount / 140) * 60);
    let turnMeasured = false;
    const nextTurn = turns[i + 1];
    if (t.startMs !== null && nextTurn && nextTurn.startMs !== null && nextTurn.startMs > t.startMs) {
      turnSec = Math.min(600, Math.round((nextTurn.startMs - t.startMs) / 1000));
      turnMeasured = true;
    } else if (t.startMs !== null && durationMs > t.startMs && i === turns.length - 1) {
      turnSec = Math.min(600, Math.round((durationMs - t.startMs) / 1000));
      turnMeasured = true;
    }
    if (turnSec > longestMonologueSec) {
      longestMonologueSec = turnSec;
      longestMonologueMeasured = turnMeasured;
    }

    const marker = BLUF_MARKER_RE.exec(t.text || '');
    if (marker && wCount && t.startMs != null && nextTurn?.startMs > t.startMs) {
      const prefix = t.text.slice(0, marker.index).trim().split(/\s+/).filter(Boolean).length;
      blufLatenciesSec.push(Math.round(turnSec * prefix / wCount));
    }
  }

  const talkSharePct = totalWords > 0 ? Math.round((userWords / totalWords) * 100) : null;
  const hedgingPer100Words = userWords > 0 ? Number(((hedgingCount / userWords) * 100).toFixed(1)) : 0;
  const blufLatencyAvgSec = blufLatenciesSec.length
    ? Math.round(blufLatenciesSec.reduce((a, b) => a + b, 0) / blufLatenciesSec.length)
    : null;

  return {
    talkSharePct,
    hedgingCount,
    hedgingPer100Words,
    openQuestionCount,
    longestMonologueSec,
    longestMonologueMeasured,
    blufLatencyAvgSec
  };
}

export function normalizeExecutiveDimensions(rawDims = {}) {
  const src = rawDims && typeof rawDims === 'object' ? rawDims : {};
  const keys = Array.from(new Set([
    'clarity',
    'conciseness',
    'executivePresence',
    'decisionCommunication',
    ...Object.keys(src)
  ]));
  const out = {};
  for (const key of keys) {
    const val = key === 'decisionCommunication' ? (src[key] ?? src.recommendationStructure) : src[key];
    if (val === undefined || val === null) continue;
    if (typeof val === 'object') {
      const score = clampRubricScore(val.score);
      if (score === null) continue;
      out[key] = {
        score,
        evidenceQuote: val.evidenceQuote ? assertCleanText(val.evidenceQuote, `dim_quote_${key}`) : '',
        assessment: val.assessment ? assertCleanText(val.assessment, `dim_assess_${key}`) : ''
      };
    } else {
      const score = clampRubricScore(val);
      if (score === null) continue;
      out[key] = {
        score,
        evidenceQuote: '',
        assessment: ''
      };
    }
  }
  return out;
}

function extractNumbers(text) {
  return [...String(text ?? '').matchAll(/\b\d+(?:[.,:/-]\d+)*%?\b/g)].map(m => m[0]);
}

function preservesCriticalNumbers(original, rewritten) {
  const origNums = extractNumbers(original);
  if (!origNums.length) return true;
  const rewStr = String(rewritten || '');
  return origNums.every(n => rewStr.includes(n));
}

function assertCleanText(text, label) {
  const s = String(text ?? '');
  if (FORBIDDEN_DIAGNOSIS_RE.test(s)) {
    throw Error(`forbidden_medical_diagnosis_in_${label}`);
  }
  if (FORBIDDEN_LEAK_RE.test(s)) {
    throw Error(`forbidden_prompt_or_secret_leak_in_${label}`);
  }
  return sanitizePlain(s, 1500);
}

export function extractSpeakerTurnSpans(transcriptText) {
  const parsed = parseTranscriptTurns(transcriptText);
  const rawTurns = Array.isArray(parsed?.turns) ? parsed.turns : [];
  return rawTurns.map(t => {
    let speaker = t.speaker || '';
    let text = t.text || '';
    let startMs = Number.isFinite(t.timestampSeconds) ? Math.round(t.timestampSeconds * 1000) : null;
    // Also parse "Speaker 1 31:37: tekst" and "Speaker 1 [31:37]: tekst" (Fireflies Pro / exported formats)
    const mFf = /^(.+?)\s+[\[(]?(\d{1,3}:\d{2}(?::\d{2})?)[\])]?:\s*(.+)$/.exec(String(t.raw || ''));
    if (mFf) {
      speaker = sanitizePlain(mFf[1], 40);
      const parts = mFf[2].split(':').map(n => Number.parseInt(n, 10));
      const sec = parts.length === 3 ? (parts[0] * 3600 + parts[1] * 60 + parts[2]) : (parts[0] * 60 + parts[1]);
      if (Number.isFinite(sec)) startMs = sec * 1000;
      text = sanitizePlain(mFf[3], 1000);
    }
    return { speaker, startMs, text, ambiguous: !mFf && Boolean(t.ambiguousSpeaker) };
  });
}

function enrichEnglishItemTo8Fields(item, speakerTurns = []) {
  const rawOrig = sanitizePlain(item?.originalUtterance || item?.original || item?.originalExcerpt || item?.excerpt || '', 400);
  const corrected = sanitizePlain(item?.correctedVersion || item?.corrected || item?.improved || rawOrig, 400);
  const matchingTurn = findMatchingTurnForQuote(rawOrig, speakerTurns);
  const extraExamples = Array.isArray(item?.additionalExamples) && item.additionalExamples.length
    ? item.additionalExamples
    : (Array.isArray(item?.examples) && item.examples.length
        ? item.examples
        : (item?.exampleEn ? [item.exampleEn] : []));
  const explanationSrc = item?.errorExplanation || item?.explanation || item?.explanationPl || item?.reason || '';
  const ruleSrc = item?.grammarRule || item?.rule || item?.category || '';
  const drillSrc = item?.drillExercise || item?.drill || (item?.factsPreserved ? `Powtórz na głos 3 razy wersję: „${corrected}”, z wyraźnym akcentem na kluczowym słowie.` : '');
  return {
    turnId:item?.turnId, timestampMs: matchingTurn?.startMs ?? item?.timestampMs ?? null,
    originalUtterance: rawOrig,
    correctedVersion: corrected,
    professionalVersion: sanitizePlain(item?.professionalVersion || item?.professional || corrected, 400),
    executiveVersion: sanitizePlain(item?.executiveVersion || item?.executive || `Recommendation: ${corrected}`, 400),
    errorExplanation: assertCleanText(explanationSrc || 'Calque or non-idiomatic business phrasing.', 'english_explanation'),
    grammarRule: sanitizePlain(ruleSrc || 'Standard Business English syntax and collocation.', 240),
    additionalExamples: extraExamples.length
      ? extraExamples.slice(0, 3).map(x => sanitizePlain(x, 220))
      : [`Use: "${corrected}" in C-level updates.`],
    drillExercise: sanitizePlain(drillSrc || `Say "${corrected}" out loud 3 times focusing on stress and concise ending.`, 260),
    incompleteSource: !(ruleSrc && explanationSrc && extraExamples.length && drillSrc),
    asrSuspect: Boolean(item?.asrSuspect)
  };
}

export function buildLocalCoachDraft({
  meetingId,
  profileId = 'prywatne',
  mode = 'audio_plus_transcript',
  transcriptText = '',
  userSpeaker = 'Iwo',
  durationMs = 0,
  acousticMetrics = null,
  rawAiReport = null,
  hasAudio = true,
  pronunciationProfile = null,
  previousReport = null,
  voiceBaseline = null,
  sourceDurationMs = durationMs, speakerDurationMs = durationMs, windows = [],
  aiProvider = null
} = {}) {
  const turns = extractSpeakerTurnSpans(transcriptText);
  const rhetoricMetrics = computeRhetoricMetrics({ transcriptText, userSpeaker, durationMs:sourceDurationMs });
  const englishLegacy = analyzeEnglishCommunication({
    transcriptText,
    userSpeaker,
    meetingId,
    dateIso: new Date().toISOString().slice(0, 10)
  });
  const perfLegacy = analyzeMeetingPerformance({
    transcriptText,
    userSpeaker,
    meetingId,
    durationMinutes: durationMs > 0 ? Math.round(durationMs / 60000) : undefined
  });

  const normFullTranscript = normalizeTextForMatch(transcriptText);
  const aiEnglishRaw = Array.isArray(rawAiReport?.englishCoach?.items) ? rawAiReport.englishCoach.items : [];
  const mergedEnglish = [];
  const seenEnQuotes = new Set();
  for (const item of aiEnglishRaw) {
    const enriched = enrichEnglishItemTo8Fields(item, turns);
    const key = normalizeTextForMatch(enriched.originalUtterance);
    if (!key) continue;
    if (normFullTranscript && !normFullTranscript.includes(key)) continue;
    seenEnQuotes.add(key);
    mergedEnglish.push(enriched);
  }
  for (const item of (englishLegacy?.issues || englishLegacy?.findings || [])) {
    const enriched = enrichEnglishItemTo8Fields(item, turns);
    const key = normalizeTextForMatch(enriched.originalUtterance);
    if (!key || seenEnQuotes.has(key)) continue;
    seenEnQuotes.add(key);
    mergedEnglish.push(enriched);
  }
  const englishItems = mergedEnglish;

  const effectiveAudioModeForPolish = hasAudio && mode !== 'text_only' && mode !== 'pdf_only';
  const orthophony = analyzePolishOrthophony({
    transcriptText,
    userSpeaker,
    hasAudio: effectiveAudioModeForPolish,
    aiAudioObservations: rawAiReport?.polishCoach?.audioObservations || []
  });
  const polishDetected = /\b(?:oraz|jest|nie|prosze|wdrozenie|termin)\b/i.test(transcriptText)
    || orthophony.findings.length > 0
    || orthophony.buzzwords.length > 0;

  const aiVoice = rawAiReport?.voiceCoach;
  const effectiveAudioMode = hasAudio && mode !== 'text_only' && mode !== 'pdf_only';

  const normalizedDims = normalizeExecutiveDimensions(rawAiReport?.executiveCoach?.dimensions);
  const dimScores = Object.values(normalizedDims).map(d => d.score).filter(s => Number.isFinite(s));
  const fallbackExecScore = dimScores.length
    ? Number((dimScores.reduce((a, b) => a + b, 0) / dimScores.length).toFixed(2))
    : null;

  const rawExecOverall = clampRubricScore(rawAiReport?.executiveCoach?.overallScore ?? fallbackExecScore);
  const calibrationNotes = [];
  let execOverall = rawExecOverall;
  const userWordCount = turns
    .filter(t => {
      const wanted = String(userSpeaker || '').trim().toLowerCase();
      return !wanted || (String(t.speaker || '').trim().toLowerCase() === wanted && !t.ambiguous);
    })
    .reduce((n, t) => n + String(t.text || '').trim().split(/\s+/).filter(Boolean).length, 0);
  const allDimsHigh = dimScores.length >= 3 && dimScores.every(s => s >= 4.0);
  const heavyHedgingSample = (rhetoricMetrics.hedgingCount >= 6 && userWordCount >= 80 && rhetoricMetrics.hedgingPer100Words >= 5.0)
    || (rhetoricMetrics.hedgingCount >= 4 && rhetoricMetrics.hedgingPer100Words >= 5.0 && allDimsHigh);
  if (execOverall !== null && heavyHedgingSample && execOverall > 3.5) {
    execOverall = 3.5;
    calibrationNotes.push(`executiveCoach.overallScore skorygowano do 3.5/5 (wysokie nasycenie zmiękczeń: ${rhetoricMetrics.hedgingPer100Words}/100 słów).`);
  }
  const rawHabit = rawAiReport?.executiveCoach?.dominantHabit || (rhetoricMetrics.hedgingCount >= 2
    ? {
        name: `Asekuracyjne zmiękczenia (${rhetoricMetrics.hedgingCount}x)`,
        count: rhetoricMetrics.hedgingCount,
        businessImpact: 'Osłabia autorytet rekomendacji i wydłuża dojście do decyzji.',
        weeklyRule: 'Zaczynaj każdą odpowiedź od tezy lub rekomendacji bez słów „może/chyba/w sumie”.'
      }
    : null);

  let rawCont = rawAiReport?.executiveCoach?.continuityCheck || null;
  if (!rawCont && previousReport) {
    const prevFocus = previousReport.executiveCoach?.dominantHabit?.name
      || (previousReport.postMeetingSummary?.topImprovements || [])[0]
      || 'Skrócenie wstępów BLUF';
    const prevScore = Number(previousReport.executiveCoach?.overallScore);
    const diff = previousReport .executiveCoach?.overallScore != null && Number.isFinite(execOverall) && Number.isFinite(prevScore) ? execOverall - prevScore : 0;
    const verdict = execOverall==null || previousReport.executiveCoach?.overallScore==null ? 'Brak danych' : diff >= 0.25 ? 'Poprawa' : (diff <= -0.25 ? 'Regres' : 'Bez zmian');
    rawCont = {
      previousFocus: prevFocus,
      observedOnThisMeeting: `Porównanie z poprzednim raportem (${prevScore || 'n/a'} -> ${execOverall}/5 · wypełniacze: ${rhetoricMetrics.hedgingPer100Words}/100 słów).`,
      verdict
    };
  }

  const effectiveMeetingDurationMs = sourceDurationMs;
  const isSimulation = aiProvider === 'mock_offline' || Boolean(rawAiReport?.isSimulation);
  const audioIsPoor = effectiveAudioMode && weakSignal(acousticMetrics);
  const rawVoiceSubj = aiVoice?.subjectiveObservations || null;
  const voiceDiction = effectiveAudioMode && rawVoiceSubj?.dictionScore !== null && rawVoiceSubj?.dictionScore !== undefined
    ? clampRubricScore(rawVoiceSubj.dictionScore)
    : null;

  const aiPolish = rawAiReport?.polishCoach || null;
  // FF-254: Polish without the old keywords but with orthophony findings is evaluated too.
  const polishStatus = aiPolish?.status || (polishDetected || /\b(?:proszę|wdrożenie)\b/i.test(transcriptText) ? 'evaluated' : 'not_applicable');
  const rawPolishRewrites = Array.isArray(aiPolish?.rewrites) ? aiPolish.rewrites : [];
  const verifiedPolishRewrites = [];
  for (const rw of rawPolishRewrites) {
    const orig = assertCleanText(rw?.originalUtterance || '', 'polish_orig');
    if (!orig) continue;
    const key = normalizeTextForMatch(orig);
    if (normFullTranscript && !normFullTranscript.includes(key)) continue;
    const matchedTurn = findMatchingTurnForQuote(orig, turns);
    verifiedPolishRewrites.push({
      turnId:rw?.turnId, timestampMs: matchedTurn?.startMs ?? rw?.timestampMs ?? null,
      professionalVersion:rw?.professionalVersion?assertCleanText(rw.professionalVersion,'polish_professional'):null,
      originalUtterance: orig,
      conciseVersion: assertCleanText(rw?.conciseVersion || orig, 'polish_concise'),
      executiveVersion: assertCleanText(rw?.executiveVersion || rw?.conciseVersion || orig, 'polish_exec'),
      category: sanitizePlain(rw?.category || 'precyzja', 50),
      rationale: assertCleanText(rw?.rationale || '', 'polish_rationale')
    });
  }


  const waste = rawAiReport?.meetingPerformanceCoach?.estimatedWasteMinutes;
  const ids=rawAiReport?.meetingPerformanceCoach?.wasteTurnIds;
  const wasteWindows=Array.isArray(ids)?[...new Set(ids)].map(id=>windows.find(w=>w.turnId===id)):[];
  const bounded=wasteWindows.length>0 && wasteWindows.every(w=>w && w.sourceStartMs>=0 && w.sourceEndMs<=sourceDurationMs &&
    w.sourceEndMs>w.sourceStartMs && w.localEndMs-w.localStartMs===w.sourceEndMs-w.sourceStartMs);
  const wasteEvidence=bounded?wasteWindows.map(w=>({turnId:w.turnId,startMs:w.sourceStartMs,endMs:w.sourceEndMs})).sort((a,b)=>a.startMs-b.startMs):[];
  const valid=wasteEvidence.every((p,i)=>!i||p.startMs>=wasteEvidence[i-1].endMs);
  const ceiling=valid?wasteEvidence.reduce((n,p)=>n+p.endMs-p.startMs,0)/60000:0;
  const wasteMinutes=waste===0?0:effectiveAudioMode && Number.isFinite(waste) && waste>0 && waste<=ceiling?waste:null;
  const thesisWindows=effectiveAudioMode && !audioIsPoor ? windows.filter(w=>w.timingSource!=='astra' && w.alignedWords?.length && w.metrics?.status==='measured')
    .filter(w=>Number.isFinite(w.metrics.blufLatencySec)):[];
  const matchedTheses=thesisWindows.map(w=>w.metrics.blufLatencySec);
  const timingMethod=[...new Set(thesisWindows.map(w=>w.timingSource||'import'))].sort().join('+')||null;
  const blufLatencyAvgSec=matchedTheses.length?Number((matchedTheses.reduce((s,n)=>s+n,0)/matchedTheses.length).toFixed(2)):null;
  rhetoricMetrics.blufLatencyAvgSec=blufLatencyAvgSec;
  const rawDrillStr = assertCleanText(
    rawAiReport?.postMeetingSummary?.nextDayDrill || 'Przeformułuj rekomendację projektową do formatu BLUF w 30 sekund.',
    'next_day_drill'
  );
  const rawSpec = rawAiReport?.postMeetingSummary?.drillSpec || null;
  const drillSpec = {
    title: assertCleanText(rawSpec?.title || 'Ćwiczenie dnia C-level (BLUF + Emisja)', 'drill_title'),
    passCriteria: assertCleanText(
      rawSpec?.passCriteria || 'Czas <= 35 s · tempo 130–155 WPM · min. 2 pauzy retoryczne >= 600 ms · brak zmiękczeń („może/chyba”).',
      'drill_pass'
    ),
    targetDurationSec: Math.max(15, Math.min(180, Math.round(Number(rawSpec?.targetDurationSec || 35)))),
    referenceExcerpt: assertCleanText(
      '',
      'drill_ref'
    )
  };

  const draft = {
    schemaVersion: COACH_SCHEMA_VERSION,
    sourceDurationMs:sourceDurationMs || null, speakerDurationMs:effectiveAudioMode ? speakerDurationMs || null : null,
    reportId: `rep-${stableFingerprint(`${meetingId}:${profileId}`).slice(0, 12)}`,
    generatedAtUtc: new Date().toISOString(),
    meetingId,
    profileId,
    isSimulation,
    analysisMode: effectiveAudioMode ? mode : (mode === 'pdf_only' ? 'pdf_only' : 'text_only'),
    rubricScale: '1-5_anchored',
    calibratedZeroToHundredReady: false,
    executiveCoach: {
      overallScore: execOverall,
      summary: assertCleanText(rawAiReport?.executiveCoach?.summary || 'Brak uzasadnionej oceny.', 'executive_summary'),
      frameworksUsed: rawAiReport?.executiveCoach?.recommendedFrameworks || ['BLUF', 'PREP'],
      dimensions: normalizedDims,
      dominantHabit: rawHabit
        ? {
            name: assertCleanText(rawHabit.name || '', 'habit_name'),
            count: Number(rawHabit.count ?? 0) || null,
            businessImpact: assertCleanText(rawHabit.businessImpact || '', 'habit_impact'),
            weeklyRule: assertCleanText(rawHabit.weeklyRule || '', 'habit_rule')
          }
        : null,
      continuityCheck: rawCont
        ? {
            previousFocus: assertCleanText(rawCont.previousFocus || '', 'cont_prev'),
            observedOnThisMeeting: assertCleanText(rawCont.observedOnThisMeeting || '', 'cont_obs'),
            verdict: sanitizePlain(rawCont.verdict || '', 60)
          }
        : null,
      rhetoricMetrics,
      rewrites: Array.isArray(rawAiReport?.executiveCoach?.rewrites) ? rawAiReport.executiveCoach.rewrites : []
    },
    voiceCoach: effectiveAudioMode
      ? {
          status: 'evaluated',
          audioQualityBlocked: audioIsPoor,
          objectiveMeasurements: {
            paceWpm: acousticMetrics?.paceWpm ?? aiVoice?.objectiveMeasurements?.paceWpm ?? null,
            paceSource: acousticMetrics?.paceWpm != null ? (acousticMetrics.paceSource ?? 'unknown') : (aiVoice?.objectiveMeasurements?.paceWpm != null ? 'ai' : null),
            paceWpmStdDev: acousticMetrics?.paceWpmStdDev ?? null,
            avgPauseMs: acousticMetrics?.avgPauseMs ?? aiVoice?.objectiveMeasurements?.avgPauseMs ?? null,
            pitchMeanHz: acousticMetrics?.pitchMeanHz ?? aiVoice?.objectiveMeasurements?.pitchMeanHz ?? null,
            pitchStdDevHz: acousticMetrics?.pitchStdDevHz ?? aiVoice?.objectiveMeasurements?.pitchStdDevHz ?? null,
            pitchStabilityPct: acousticMetrics?.pitchStabilityPct ?? null,
            spectralCentroidHz: acousticMetrics?.spectralCentroidHz ?? null,
            warmthLowBandRatio: acousticMetrics?.warmthLowBandRatio ?? null,
            paceSpikeCount: acousticMetrics?.paceSpikeCount ?? 0,
            dynamicRangeDb: acousticMetrics?.dynamicRangeDb ?? aiVoice?.objectiveMeasurements?.dynamicRangeDb ?? null,
            estimatedZcr: acousticMetrics?.estimatedZcr ?? null,
            phraseCount: acousticMetrics?.phraseCount ?? null,
            avgPhraseMs: acousticMetrics?.avgPhraseMs ?? null,
            maxBreathRunMs: acousticMetrics?.maxBreathRunMs ?? null,
            endingFadeCount: acousticMetrics?.endingFadeCount ?? null,
            endingUptalkCount: acousticMetrics?.endingUptalkCount ?? null,
            endingCadenceDropPct: acousticMetrics?.endingCadenceDropPct ?? null,
            endingFadeDbAvg: acousticMetrics?.endingFadeDbAvg ?? null,
            hesitationCount: acousticMetrics?.hesitationCount ?? null,
            endingFadePct: acousticMetrics?.evaluatedEndings ? acousticMetrics.endingCadenceDropPct : null,
            pauseCount600ms: acousticMetrics?.pauseCount600ms ?? null,
            rhetoricalCount: acousticMetrics?.rhetoricalCount ?? null,
            rhetoricalPauseRatioPct: acousticMetrics?.rhetoricalPauseRatioPct ?? null,
            syllableRateHz: acousticMetrics?.syllableRateHz ?? null,
            syllableRateStdDev: acousticMetrics?.syllableRateStdDev ?? null,
            paceVariabilityPct: acousticMetrics?.paceVariabilityPct ?? null,
            noiseFloorDb: acousticMetrics?.noiseFloorDb ?? null,
            snrDb: acousticMetrics?.snrDb ?? null,
            clippingRatioPct: acousticMetrics?.clippingRatioPct ?? null,
            integratedLufs: acousticMetrics?.integratedLufs ?? null,
            shortTermMaxLufs: acousticMetrics?.shortTermMaxLufs ?? null,
            peakDbfs: acousticMetrics?.peakDbfs ?? null,
            loudnessRangeLu: acousticMetrics?.loudnessRangeLu ?? null,
            qualityGrade: acousticMetrics?.qualityGrade ?? null,
            qualityWarnings: Array.isArray(acousticMetrics?.qualityWarnings) ? acousticMetrics.qualityWarnings : [],
            contour: acousticMetrics?.contour || null,
            phonation: acousticMetrics?.phonation || null,
            fillerWordCount: acousticMetrics?.fillerWordCount ?? aiVoice?.objectiveMeasurements?.fillerWordCount ?? aiVoice?.fillerWordCount ?? null
          },
          subjectiveObservations: {
            dictionScore: voiceDiction,
            intonationScore: rawVoiceSubj?.intonationScore !== null && rawVoiceSubj?.intonationScore !== undefined
              ? clampRubricScore(rawVoiceSubj.intonationScore)
              : null,
            sentenceEndingsQualityScore: (() => {
              const rawEnd = rawVoiceSubj?.sentenceEndingsQualityScore !== null && rawVoiceSubj?.sentenceEndingsQualityScore !== undefined
                ? clampRubricScore(rawVoiceSubj.sentenceEndingsQualityScore)
                : null;
              if (rawEnd !== null && !audioIsPoor && Number(acousticMetrics?.endingCadenceDropPct || 0) >= 50 && rawEnd > 3.0) {
                calibrationNotes.push(`voiceCoach.sentenceEndingsQualityScore skorygowano do 3.0/5 (DSP wykrył cichnące końcówki: ${acousticMetrics.endingCadenceDropPct}%).`);
                return 3.0;
              }
              return rawEnd;
            })(),
            timbreScore: audioIsPoor || rawVoiceSubj?.timbreScore === null || rawVoiceSubj?.timbreScore === undefined
              ? null
              : clampRubricScore(rawVoiceSubj.timbreScore),
            timbreSummary: rawVoiceSubj?.timbreSummary ? assertCleanText(rawVoiceSubj.timbreSummary,'voice_timbre') : null,
        strengthTimeMs: rawVoiceSubj?.strengthTimeMs ?? null,
        strengthToKeep: aiVoice?.subjectiveObservations?.strengthToKeep
              ? assertCleanText(aiVoice.subjectiveObservations.strengthToKeep, 'voice_strength')
              : null,
            motorFixes: (() => {
              const phonFixes = phonationMotorFixes(acousticMetrics?.phonation || null);
              const alerts = phonFixes.filter(fx => fx?.severity === 'alert' || /foniatr|chrypk|higien/i.test(`${fx?.title || ''} ${fx?.id || ''} ${fx?.drill || ''}`));
              const nonAlerts = phonFixes.filter(fx => !alerts.includes(fx));
              const aiFixes = Array.isArray(aiVoice?.subjectiveObservations?.motorFixes)
                ? aiVoice.subjectiveObservations.motorFixes.slice(0, 2).map(fx => ({
                    title: assertCleanText(fx?.title || '', 'motor_title'),
                    rootCause: assertCleanText(fx?.rootCause || '', 'motor_cause'),
                    drill: assertCleanText(fx?.drill || '', 'motor_drill'),
                    targetCue: assertCleanText(fx?.targetCue || '', 'motor_cue')
                  }))
                : [];
              // Put safety/hygiene alerts first so .slice(0, 3) can never drop them.
              return [...alerts, ...aiFixes, ...nonAlerts].slice(0, 3);
            })(),
            phonationOnsetAi: Array.isArray(aiVoice?.subjectiveObservations?.phonationOnset?.examples)
              ? aiVoice.subjectiveObservations.phonationOnset.examples.slice(0, 5)
                  .filter(x => ['soft', 'hard', 'breathy'].includes(x?.type) && /^\d{1,2}:\d{2}$/.test(String(x?.time || '')))
                  .map(x => ({ time: String(x.time), type: x.type, confidence: 'ai_observation' }))
              : [],
            notes: filterVoiceNotesByDuration(aiVoice?.subjectiveObservations?.notes || [], effectiveMeetingDurationMs)
          }
        }
      : {
          status: 'not_evaluated',
          unavailableReason: mode === 'pdf_only' ? 'pdf_only_mode' : 'no_audio_track_text_only',
          objectiveMeasurements: null,
          subjectiveObservations: null
        },
    englishCoach: {
      status: (() => {
        if (englishItems.length > 0) return 'evaluated';
        const wanted = String(userSpeaker || '').trim().toLowerCase();
        const userText = turns.filter(t => !wanted || (String(t.speaker || '').trim().toLowerCase() === wanted && !t.ambiguous)).map(t => t.text || '').join(' ');
        const probe = userText || transcriptText;
        const enHits = String(probe).match(/\b(?:the|and|with|this|that|will|would|should|proposal|meeting|budget|timeline)\b/gi) || [];
        return enHits.length >= 2 ? 'evaluated' : 'not_applicable';
      })(),
      noteNationalAccent: 'Regional/national accent is never penalized unless intelligibility drops.',
      items: englishItems,
      pronunciationProfile: pronunciationProfile || analyzeEnglishPronunciationLocal({
        transcriptText,
        userSpeaker,
        acousticMetrics
      }),
      legacySummary: englishLegacy?.summary || null
    },
    polishCoach: {
      status: polishStatus,
      overallScore: clampRubricScore(aiPolish?.overallScore ?? null),
      dictionScore: voiceDiction,
      clarityScore: clampRubricScore(aiPolish?.clarityScore ?? null),
      corpSpeakCount: Number(aiPolish?.corpSpeakCount ?? 0),
      observations: Array.isArray(aiPolish?.observations)
        ? aiPolish.observations.slice(0, 8).map(o => assertCleanText(o, 'polish_obs'))
        : [],
      rewrites: verifiedPolishRewrites,
      // FF-254: local, transcript-confirmable orthophony/inflection checks + audio-only gating.
      orthophony
    },
    meetingPerformanceCoach: {
      overallScore: (() => {
        let mpScore = clampRubricScore(rawAiReport?.meetingPerformanceCoach?.overallScore ?? null);
        if (mpScore !== null && rawAiReport?.meetingPerformanceCoach?.goalAchieved === false && rawAiReport?.meetingPerformanceCoach?.ownersAssigned === false && mpScore > 3.0) {
          mpScore = 3.0;
          calibrationNotes.push('meetingPerformanceCoach.overallScore skorygowano do 3.0/5 (brak osiągniętego celu i brak przypisanych właścicieli).');
        }
        return mpScore;
      })(),
      goalAchieved: rawAiReport?.meetingPerformanceCoach?.goalAchieved ?? null,
      ownersAssigned: rawAiReport?.meetingPerformanceCoach?.ownersAssigned ?? null,
      deadlinesSpecified: rawAiReport?.meetingPerformanceCoach?.deadlinesSpecified ?? null,
      openDecisions: Array.isArray(rawAiReport?.meetingPerformanceCoach?.openDecisions)
        ? rawAiReport.meetingPerformanceCoach.openDecisions.slice(0, 6).map(x => assertCleanText(x, 'open_decision'))
        : [],
      estimatedWasteMinutes: wasteMinutes,wasteEvidence:wasteMinutes>0?wasteEvidence:[],
      blufSource: blufLatencyAvgSec==null ? null : 'aligned_words',blufSamples:matchedTheses.length,timingMethod,
      estimatedWasteCostPln: wasteMinutes==null ? null : Number(((wasteMinutes / 60) * HOURLY_RATE_PLN).toFixed(2)),
      blufLatencyAvgSec,
      timeSavingTip: waste>0 && !wasteMinutes ? '' : assertCleanText(
        rawAiReport?.meetingPerformanceCoach?.timeSavingTip ||
          (wasteMinutes > 0
            ? `Możliwe skrócenie spotkania o ~${wasteMinutes} min dzięki otwarciu rekomendacją BLUF i zamianie dygresji na listę opcji.`
            : ''),
        'time_saving_tip'
      ),
      legacyEvaluation: perfLegacy
    },
    // FF-255 / REQ-VC29 / FF-260: journalist prosody (declarative sentence-end verified, never invented without audio).
    prosody: analyzeJournalistProsody({
      mode,
      hasAudio: effectiveAudioMode,
      acousticMetrics,
      transcriptText,
      aiProsody: rawAiReport?.prosody || null,
      segments: Array.isArray(acousticMetrics?.segments) ? acousticMetrics.segments : null,
      sentenceEndsMs: Array.isArray(rawAiReport?.prosody?.sentenceEndsMs)
        ? rawAiReport.prosody.sentenceEndsMs
        : extractDeclarativeSentenceEndsMs(windows),
      windows,
      baseline: voiceBaseline
    }),
    postMeetingSummary: {
      topImprovements: Array.isArray(rawAiReport?.postMeetingSummary?.topImprovements) ? rawAiReport.postMeetingSummary.topImprovements.slice(0, 3) : [],
      topActions: Array.isArray(rawAiReport?.postMeetingSummary?.topActions) ? rawAiReport.postMeetingSummary.topActions.slice(0, 3) : [],
      nextDayDrill: rawDrillStr,
      drillSpec
    },
    calibrationNotes
  };

  return validateAndNormalizeCoachReport(draft, {
    transcriptText,
    mode: draft.analysisMode,
    durationMs:sourceDurationMs, userSpeaker, raw:rawAiReport, windows
  });
}

export function validateAndNormalizeCoachReport(report, {
  transcriptText = '',
  mode = report?.analysisMode || 'audio_plus_transcript',
  durationMs = 0,
  calibratedZeroToHundredReady = false, userSpeaker = "", raw = report, windows = []
} = {}) {
  if (!report || typeof report !== 'object') {
    throw Error('invalid_coach_report_object');
  }

  const normalized = structuredClone(report);
  if (normalized.executiveCoach) normalized.executiveCoach.overallScore=clampRubricScore(normalized.executiveCoach.overallScore);
  normalized.analysisMode=mode;
  normalized.sourceDurationMs=durationMs || null;
  const fullTextLower = String(transcriptText || '').toLowerCase();

  // Enforce null gating on audio/voice metrics when analyzing text/PDF only
  const isTextOrPdfOnly = mode === 'text_only' || mode === 'pdf_only';
  if (isTextOrPdfOnly) {
    normalized.voiceCoach = {
      status: 'not_evaluated',
      unavailableReason: mode === 'pdf_only' ? 'pdf_only_mode' : 'no_audio_track_text_only',
      objectiveMeasurements: null,
      subjectiveObservations: null
    };
    // FF-254 / REQ-VC19: endings, nasal vowels and s/sz/ś merging are never reported without audio.
    if (normalized.polishCoach && typeof normalized.polishCoach === 'object') {
      delete normalized.polishCoach.audioObservations;
      if (normalized.polishCoach.orthophony) {
        normalized.polishCoach.orthophony.acoustic = {
          status: 'no_acoustic_data',
          label: NO_ACOUSTIC_DATA_LABEL,
          note: 'Połykanie końcówek, wymowa nosówek i zlewanie szeregów s/sz/ś wymagają nagrania audio — nie oceniamy ich z samej transkrypcji.',
          items: []
        };
      }
    }
  }

  // FF-253 / REQ-VC27: never recommend artificially lowering pitch or forcing the larynx
  // ("mów niżej, żeby brzmieć poważniej"). Offending advice is removed, not rewritten.
  const vcObs = normalized.voiceCoach?.subjectiveObservations;
  if (vcObs) {
    let blocked = 0;
    const offends = (fx) => [fx?.title, fx?.rootCause, fx?.drill, fx?.targetCue].some(containsForcedRegisterAdvice);
    if (Array.isArray(vcObs.motorFixes)) {
      const kept = vcObs.motorFixes.filter(fx => !offends(fx));
      blocked += vcObs.motorFixes.length - kept.length;
      vcObs.motorFixes = kept;
    }
    if (Array.isArray(vcObs.notes)) {
      const kept = vcObs.notes.filter(n => !containsForcedRegisterAdvice(n));
      blocked += vcObs.notes.length - kept.length;
      vcObs.notes = kept;
    }
    if (vcObs.strengthToKeep && containsForcedRegisterAdvice(vcObs.strengthToKeep)) {
      vcObs.strengthToKeep = null;
      blocked += 1;
    }
    vcObs.blockedRegisterAdviceCount = blocked;
  }
  if (Array.isArray(normalized.postMeetingSummary?.topImprovements)) {
    normalized.postMeetingSummary.topImprovements = normalized.postMeetingSummary.topImprovements.filter(t => !containsForcedRegisterAdvice(t));
  }
  if (normalized.postMeetingSummary?.nextDayDrill && containsForcedRegisterAdvice(normalized.postMeetingSummary.nextDayDrill)) {
    normalized.postMeetingSummary.nextDayDrill = 'Mruczanka 2 min w naturalnym tonie, potem 3 zdania z miękkim startem — bez obniżania głosu.';
  }

  // Enforce canonical dimensions structure across every report path
  if (normalized.executiveCoach) {
    normalized.executiveCoach.dimensions = normalizeExecutiveDimensions(normalized.executiveCoach.dimensions);
  }

  // Enforce 1-5 rubric unless benchmark proves 0-100 repeatability
  if (!calibratedZeroToHundredReady) {
    normalized.calibratedZeroToHundredReady = false;
    normalized.rubricScale = '1-5_anchored';
    delete normalized.score0to100;
  }

  // FF-255: in text/PDF-only mode intonation, pauses, tempo and ending loudness are "brak pomiaru".
  if (isTextOrPdfOnly && normalized.prosody) {
    normalized.prosody = analyzeJournalistProsody({ mode, hasAudio: false, transcriptText });
  }

  // Verify rewrites preserve critical numbers and cite actual transcript lines when transcript exists
  const parsedTurns = transcriptText ? extractSpeakerTurnSpans(transcriptText) : [];
  if (Array.isArray(normalized.executiveCoach?.rewrites)) {
    const verified = [];
    for (const rw of normalized.executiveCoach.rewrites) {
      const orig = assertCleanText(rw?.originalUtterance || '', 'rewrite_orig');
      const imp = assertCleanText(rw?.improvedExecutiveVersion || '', 'rewrite_imp');
      if (!orig) continue;
      if (fullTextLower && !fullTextLower.includes(orig.toLowerCase()) && !normalizeTextForMatch(transcriptText).includes(normalizeTextForMatch(orig))) {
        continue; // Drop hallucinated/unverified quote
      }
      if (!preservesCriticalNumbers(orig, imp)) {
        continue; // Drop rewrite that altered numeric commitments/dates
      }
      verified.push({
        timestampMs: null, turnId:rw.turnId,
        supportQuotes:Array.isArray(rw.supportQuotes)?rw.supportQuotes.slice(0,3).map(q=>assertCleanText(q,'support')):[],
        originalUtterance: orig,
        improvedExecutiveVersion: imp,
        directiveVersion: rw?.directiveVersion ? assertCleanText(rw.directiveVersion, 'rewrite_directive') : null,
        collaborativeVersion: rw?.collaborativeVersion ? assertCleanText(rw.collaborativeVersion, 'rewrite_collab') : null,
        powerPhrase: rw?.powerPhrase ? assertCleanText(rw.powerPhrase, 'rewrite_power') : null,
        interlocutorEffect: rw?.interlocutorEffect ? assertCleanText(rw.interlocutorEffect, 'rewrite_effect') : null,
        framework: sanitizePlain(rw?.framework || 'BLUF', 60),
        category: rw?.category ? sanitizePlain(rw.category, 60) : null,
        weaknessReason: rw?.weaknessReason ? assertCleanText(rw.weaknessReason, 'rewrite_weakness') : null,
        rationale: assertCleanText(rw?.rationale || '', 'rewrite_rationale')
      });
    }
    normalized.executiveCoach.rewrites = verified;
  }

  // Verify medical diagnosis & secret leak prohibitions across entire serialized report summary text
  const wholeJson = JSON.stringify(normalized);
  if (FORBIDDEN_DIAGNOSIS_RE.test(wholeJson)) {
    throw Error('forbidden_medical_diagnosis_in_report');
  }
  if (FORBIDDEN_LEAK_RE.test(wholeJson)) {
    throw Error('forbidden_prompt_or_secret_leak_in_report');
  }

  const cleaned=safeForDelivery(normalized);
  attachEvidence(cleaned,{turns:timeline(parsedTurns,userSpeaker,durationMs),durationMs,raw,windows});
  const drill=cleaned.postMeetingSummary?.drillSpec;
  if(drill) {
    const lead=cleaned.lesson?.moments?.[0];
    const rw=cleaned.executiveCoach?.rewrites?.find(x=>x.turnId===lead?.turnId);
    drill.referenceExcerpt=rw?.delivery?.improvedExecutiveVersion || '';
    drill.validationRules=[{metric:'durationSec',operator:'min',value:20},{metric:'durationSec',operator:'max',value:40}];
    if(rw) {
      drill.passCriteria='20–40 s, pauza co najmniej 600 ms. Sprawdź ręcznie sens, liczby i warunki.';
      drill.validationRules.push({metric:'pauseCount600ms',operator:'min',value:1});
      cleaned.postMeetingSummary.nextDayDrill='5 minut. Odsłuchaj lub przeczytaj oryginał (1 min). Powtórz wersję z pauzą (2 min). Nagraj odpowiedź (1 min). Porównaj i powtórz bez czytania (1 min).';
    }
    drill.targetDurationSec=Math.max(20,Math.min(40,drill.targetDurationSec||30));
  }
  const finalReport = safeForDelivery(cleaned);
  if (FORBIDDEN_LEAK_RE.test(JSON.stringify(finalReport))) throw Error('forbidden_prompt_or_secret_leak_in_report');
  finalReport.quality = auditCoachReportQuality(finalReport, { transcriptText, durationMs });
  return finalReport;
}
