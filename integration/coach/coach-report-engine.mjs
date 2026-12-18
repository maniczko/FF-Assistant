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
import { analyzeJournalistProsody } from './prosody-score.mjs';
import { containsForcedRegisterAdvice, phonationMotorFixes } from './phonation-onset.mjs';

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
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Number(Math.min(5, Math.max(1, n)).toFixed(2));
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
    // Also parse "Speaker 1 31:37: tekst" (Fireflies Pro format)
    const mFf = /^(.+?)\s+(\d{1,2}:\d{2}(?::\d{2})?):\s*(.+)$/.exec(String(t.raw || ''));
    if (mFf) {
      speaker = sanitizePlain(mFf[1], 40);
      const parts = mFf[2].split(':').map(n => Number.parseInt(n, 10));
      const sec = parts.length === 3 ? (parts[0] * 3600 + parts[1] * 60 + parts[2]) : (parts[0] * 60 + parts[1]);
      if (Number.isFinite(sec)) startMs = sec * 1000;
      text = sanitizePlain(mFf[3], 1000);
    }
    return { speaker, startMs, text };
  });
}

function enrichEnglishItemTo8Fields(item, speakerTurns = []) {
  const rawOrig = sanitizePlain(item?.original || item?.originalExcerpt || item?.excerpt || '', 400);
  const corrected = sanitizePlain(item?.corrected || item?.improved || rawOrig, 400);
  const turnsArr = Array.isArray(speakerTurns) ? speakerTurns : [];
  const matchingTurn = turnsArr.find(t => rawOrig && String(t.text || '').toLowerCase().includes(rawOrig.toLowerCase()));
  return {
    timestampMs: matchingTurn?.startMs ?? item?.timestampMs ?? null,
    originalUtterance: rawOrig,
    correctedVersion: corrected,
    professionalVersion: sanitizePlain(item?.professional || corrected, 400),
    executiveVersion: sanitizePlain(item?.executive || `Recommendation: ${corrected}`, 400),
    errorExplanation: assertCleanText(item?.explanation || item?.reason || 'Calque or non-idiomatic business phrasing.', 'english_explanation'),
    grammarRule: sanitizePlain(item?.rule || item?.category || 'Standard Business English syntax and collocation.', 240),
    additionalExamples: Array.isArray(item?.examples) && item.examples.length
      ? item.examples.slice(0, 3).map(x => sanitizePlain(x, 220))
      : [`Use: "${corrected}" in C-level updates.`],
    drillExercise: sanitizePlain(item?.drill || `Say "${corrected}" out loud 3 times focusing on stress and concise ending.`, 260)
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
  pronunciationProfile = null
} = {}) {
  const turns = extractSpeakerTurnSpans(transcriptText);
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

  const englishItems = (englishLegacy?.issues || englishLegacy?.findings || [])
    .map(it => enrichEnglishItemTo8Fields(it, turns));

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

  const draft = {
    schemaVersion: COACH_SCHEMA_VERSION,
    reportId: `rep-${stableFingerprint(`${meetingId}:${profileId}`).slice(0, 12)}`,
    generatedAtUtc: new Date().toISOString(),
    meetingId,
    profileId,
    analysisMode: effectiveAudioMode ? mode : (mode === 'pdf_only' ? 'pdf_only' : 'text_only'),
    rubricScale: '1-5_anchored',
    calibratedZeroToHundredReady: false,
    executiveCoach: {
      overallScore: clampRubricScore(rawAiReport?.executiveCoach?.overallScore ?? 3.8),
      summary: assertCleanText(rawAiReport?.executiveCoach?.summary || 'Komunikat czytelny; warto zaczynac rekomendacje od BLUF.', 'executive_summary'),
      frameworksUsed: rawAiReport?.executiveCoach?.recommendedFrameworks || ['BLUF', 'PREP'],
      dimensions: rawAiReport?.executiveCoach?.dimensions || {},
      dominantHabit: rawAiReport?.executiveCoach?.dominantHabit
        ? {
            name: assertCleanText(rawAiReport.executiveCoach.dominantHabit.name || '', 'habit_name'),
            count: Number(rawAiReport.executiveCoach.dominantHabit.count ?? 0) || null,
            businessImpact: assertCleanText(rawAiReport.executiveCoach.dominantHabit.businessImpact || '', 'habit_impact'),
            weeklyRule: assertCleanText(rawAiReport.executiveCoach.dominantHabit.weeklyRule || '', 'habit_rule')
          }
        : null,
      continuityCheck: rawAiReport?.executiveCoach?.continuityCheck
        ? {
            previousFocus: assertCleanText(rawAiReport.executiveCoach.continuityCheck.previousFocus || '', 'cont_prev'),
            observedOnThisMeeting: assertCleanText(rawAiReport.executiveCoach.continuityCheck.observedOnThisMeeting || '', 'cont_obs'),
            verdict: sanitizePlain(rawAiReport.executiveCoach.continuityCheck.verdict || '', 60)
          }
        : null,
      rewrites: Array.isArray(rawAiReport?.executiveCoach?.rewrites) ? rawAiReport.executiveCoach.rewrites : []
    },
    voiceCoach: effectiveAudioMode
      ? {
          status: 'evaluated',
          objectiveMeasurements: {
            paceWpm: acousticMetrics?.paceWpm ?? aiVoice?.objectiveMeasurements?.paceWpm ?? null,
            paceWpmStdDev: acousticMetrics?.paceWpmStdDev ?? null,
            avgPauseMs: acousticMetrics?.avgPauseMs ?? aiVoice?.objectiveMeasurements?.avgPauseMs ?? null,
            pitchMeanHz: acousticMetrics?.pitchMeanHz ?? aiVoice?.objectiveMeasurements?.pitchMeanHz ?? null,
            pitchStdDevHz: acousticMetrics?.pitchStdDevHz ?? aiVoice?.objectiveMeasurements?.pitchStdDevHz ?? null,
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
            rhetoricalCount: acousticMetrics?.rhetoricalCount ?? null,
            rhetoricalPauseRatioPct: acousticMetrics?.rhetoricalPauseRatioPct ?? null,
            syllableRateHz: acousticMetrics?.syllableRateHz ?? null,
            syllableRateStdDev: acousticMetrics?.syllableRateStdDev ?? null,
            paceVariabilityPct: acousticMetrics?.paceVariabilityPct ?? null,
            noiseFloorDb: acousticMetrics?.noiseFloorDb ?? null,
            snrDb: acousticMetrics?.snrDb ?? null,
            clippingRatioPct: acousticMetrics?.clippingRatioPct ?? null,
            qualityGrade: acousticMetrics?.qualityGrade ?? null,
            qualityWarnings: Array.isArray(acousticMetrics?.qualityWarnings) ? acousticMetrics.qualityWarnings : [],
            contour: acousticMetrics?.contour || null,
            phonation: acousticMetrics?.phonation || null,
            fillerWordCount: acousticMetrics?.fillerWordCount ?? aiVoice?.objectiveMeasurements?.fillerWordCount ?? aiVoice?.fillerWordCount ?? null
          },
          subjectiveObservations: {
            dictionScore: clampRubricScore(aiVoice?.subjectiveObservations?.dictionScore ?? 4.0),
            intonationScore: clampRubricScore(aiVoice?.subjectiveObservations?.intonationScore ?? 3.9),
            sentenceEndingsQualityScore: clampRubricScore(aiVoice?.subjectiveObservations?.sentenceEndingsQualityScore ?? 3.8),
            strengthToKeep: aiVoice?.subjectiveObservations?.strengthToKeep
              ? assertCleanText(aiVoice.subjectiveObservations.strengthToKeep, 'voice_strength')
              : null,
            motorFixes: [
              ...(Array.isArray(aiVoice?.subjectiveObservations?.motorFixes)
                ? aiVoice.subjectiveObservations.motorFixes.slice(0, 2).map(fx => ({
                    title: assertCleanText(fx?.title || '', 'motor_title'),
                    rootCause: assertCleanText(fx?.rootCause || '', 'motor_cause'),
                    drill: assertCleanText(fx?.drill || '', 'motor_drill'),
                    targetCue: assertCleanText(fx?.targetCue || '', 'motor_cue')
                  }))
                : []),
              // FF-253: jaw/larynx release drills assigned from the measured onset pattern.
              ...phonationMotorFixes(acousticMetrics?.phonation || null)
            ].slice(0, 3),
            phonationOnsetAi: Array.isArray(aiVoice?.subjectiveObservations?.phonationOnset?.examples)
              ? aiVoice.subjectiveObservations.phonationOnset.examples.slice(0, 5)
                  .filter(x => ['soft', 'hard', 'breathy'].includes(x?.type) && /^\d{1,2}:\d{2}$/.test(String(x?.time || '')))
                  .map(x => ({ time: String(x.time), type: x.type, confidence: 'ai_observation' }))
              : [],
            notes: (aiVoice?.subjectiveObservations?.notes || []).map(n => assertCleanText(n, 'voice_note'))
          }
        }
      : {
          status: 'not_evaluated',
          unavailableReason: mode === 'pdf_only' ? 'pdf_only_mode' : 'no_audio_track_text_only',
          objectiveMeasurements: null,
          subjectiveObservations: null
        },
    englishCoach: {
      status: englishItems.length || /\bthe\b|\band\b|\bwith\b/i.test(transcriptText) ? 'evaluated' : 'not_applicable',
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
      ...(rawAiReport?.polishCoach || {
        status: polishDetected ? 'evaluated' : 'not_applicable',
        overallScore: 3.9
      }),
      // FF-254: local, transcript-confirmable orthophony/inflection checks + audio-only gating.
      orthophony
    },
    meetingPerformanceCoach: {
      overallScore: clampRubricScore(rawAiReport?.meetingPerformanceCoach?.overallScore ?? perfLegacy?.overallScore ?? 3.8),
      goalAchieved: rawAiReport?.meetingPerformanceCoach?.goalAchieved ?? null,
      ownersAssigned: rawAiReport?.meetingPerformanceCoach?.ownersAssigned ?? null,
      deadlinesSpecified: rawAiReport?.meetingPerformanceCoach?.deadlinesSpecified ?? null,
      openDecisions: Array.isArray(rawAiReport?.meetingPerformanceCoach?.openDecisions)
        ? rawAiReport.meetingPerformanceCoach.openDecisions.slice(0, 6).map(x => assertCleanText(x, 'open_decision'))
        : [],
      estimatedWasteMinutes: Number(rawAiReport?.meetingPerformanceCoach?.estimatedWasteMinutes ?? 0),
      estimatedWasteCostPln: Number((((rawAiReport?.meetingPerformanceCoach?.estimatedWasteMinutes ?? 0) / 60) * HOURLY_RATE_PLN).toFixed(2)),
      legacyEvaluation: perfLegacy
    },
    // FF-255 / REQ-VC29: journalist prosody (measured vs AI observation, never invented without audio).
    prosody: analyzeJournalistProsody({
      mode,
      hasAudio: effectiveAudioMode,
      acousticMetrics,
      transcriptText,
      aiProsody: rawAiReport?.prosody || null
    }),
    postMeetingSummary: rawAiReport?.postMeetingSummary || {
      topImprovements: [],
      topActions: [],
      nextDayDrill: 'Przeformuluj rekomendacje do formatu BLUF.'
    }
  };

  return validateAndNormalizeCoachReport(draft, {
    transcriptText,
    mode: draft.analysisMode,
    durationMs
  });
}

export function validateAndNormalizeCoachReport(report, {
  transcriptText = '',
  mode = 'audio_plus_transcript',
  durationMs = 0,
  calibratedZeroToHundredReady = false
} = {}) {
  if (!report || typeof report !== 'object') {
    throw Error('invalid_coach_report_object');
  }

  const normalized = structuredClone(report);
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
      if (fullTextLower && !fullTextLower.includes(orig.toLowerCase())) {
        continue; // Drop hallucinated/unverified quote
      }
      if (!preservesCriticalNumbers(orig, imp)) {
        continue; // Drop rewrite that altered numeric commitments/dates
      }
      const origLow = orig.toLowerCase();
      const matchedTurn = parsedTurns.find(t => {
        const tl = String(t.text || '').toLowerCase();
        return tl.includes(origLow) || (origLow.length >= 24 && tl.includes(origLow.slice(0, 24)));
      });
      let ts = null;
      if (matchedTurn && matchedTurn.startMs !== null && matchedTurn.startMs !== undefined) {
        ts = Math.max(0, Math.round(Number(matchedTurn.startMs)));
      } else if (rw.timestampMs !== undefined && rw.timestampMs !== null && Number.isFinite(Number(rw.timestampMs))) {
        const rawTs = Math.max(0, Math.round(Number(rw.timestampMs)));
        const maxTurnMs = parsedTurns.reduce((mx, t) => Math.max(mx, Number(t.startMs || 0)), 0);
        const capMs = Math.max(durationMs > 0 ? durationMs : 0, maxTurnMs);
        ts = capMs > 0 ? Math.min(capMs, rawTs) : rawTs;
      }
      verified.push({
        timestampMs: ts,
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

  return normalized;
}
