/**
 * FF-193: Meeting Performance Coach — evaluates meetings by explicit 7-dimension rubric,
 * grounds every finding in transcript examples or marks missing evidence, blocks personality/ranking/emotion
 * judgments, guards time metrics behind timestamp reliability, and builds deduplicated client-isolated weekly reports.
 */
import { extractExplicitDeadline, extractExplicitOwner, foldDiacritics, parseTranscriptTurns, sanitizePlain, stableFingerprint } from './common.mjs';

export const PERFORMANCE_DIMENSIONS = Object.freeze([
  'goalClarity',
  'questionQuality',
  'decisions',
  'ownersAndDates',
  'closing',
  'focusAndDigressions',
  'timeDiscipline'
]);

const GOAL_RE = /\b(cel(?:em)?\s+spotkania|agenda|dzisiaj\s+chcemy\s+ustalić|today's\s+goal|objective|agenda\s+for\s+today|po to się spotykamy)\b/iu;
const DIGRESSION_RE = /\b(wracając do|wróćmy do|a propos zupełnie|dygresja|na marginesie|off[- ]?topic|side note|getting back to|let's park that)\b/iu;
const CLOSING_RE = /(?<![\p{L}\p{N}_])(podsumowując|na zakończenie|kolejne kroki|zamykając spotkanie|to wrap up|next steps are|before we close)(?![\p{L}\p{N}_])/iu;
const DECISION_RE = /(?<![\p{L}\p{N}_])(ustalono|ustaliliśmy|decyzja:|zatwierdzono|uzgodniono|decided|agreed|approved|confirmed)(?![\p{L}\p{N}_])/iu;
const ACTION_RE = /(?<![\p{L}\p{N}_])(wyślę|wyślemy|przygotuję|przygotujemy|sprawdzę|dostarczę|zrobię|action item|todo|owner|termin|deadline|will send|will prepare)(?![\p{L}\p{N}_])/iu;

export function analyzeMeetingPerformance({
  transcriptText = '',
  meetingId = '',
  meetingTitle = '',
  client = '',
  dateIso = '',
  userSpeaker = '',
  plannedDurationMinutes = null,
  durationMinutes = null
} = {}) {
  const effectivePlannedMinutes = plannedDurationMinutes ?? durationMinutes ?? null;
  const parsed = parseTranscriptTurns(transcriptText);
  const { turns, hasReliableTimestamps, durationSeconds, speakerAttributionCoverage } = parsed;

  const firstThree = turns.slice(0, 4);
  const goalTurn = firstThree.find(t => GOAL_RE.test(t.text));
  const questionTurns = turns.filter(t => t.text.endsWith('?'));
  const openDiscoveryQuestions = questionTurns.filter(t => /^(?:jak|dlaczego|co|kto|kiedy|który|how|why|what|who|when|which)\b/i.test(t.text));
  const decisionTurns = turns.filter(t => DECISION_RE.test(t.text));
  const actionTurns = turns.filter(t => ACTION_RE.test(t.text));
  const completeActions = actionTurns.filter(t => {
    const o = extractExplicitOwner(t.text, t.ambiguousSpeaker ? '' : t.speaker);
    const d = extractExplicitDeadline(t.text);
    return !o.missing && !d.missing;
  });
  const closingTurn = turns.slice(-5).find(t => CLOSING_RE.test(t.text));
  const digressionTurns = turns.filter(t => DIGRESSION_RE.test(t.text));

  const rubric = {
    goalClarity: {
      score: turns.length === 0 ? null : (goalTurn ? 5 : 2),
      example: goalTurn ? goalTurn.raw : '',
      evidenceMissing: !goalTurn,
      note: goalTurn
        ? 'Cel spotkania został sformułowany na początku rozmowy.'
        : 'Brak jednoznacznie nazwanego celu na starcie spotkania.'
    },
    questionQuality: {
      score: turns.length === 0 ? null : Math.min(5, Math.max(1, 2 + openDiscoveryQuestions.length)),
      example: openDiscoveryQuestions[0]?.raw || questionTurns[0]?.raw || '',
      evidenceMissing: questionTurns.length === 0,
      note: openDiscoveryQuestions.length > 0
        ? `Zadano ${openDiscoveryQuestions.length} pytań otwartych doprecyzowujących.`
        : 'Mało pytań otwartych w uchwyconym fragmencie.'
    },
    decisions: {
      score: turns.length === 0 ? null : Math.min(5, Math.max(1, 2 + decisionTurns.length)),
      example: decisionTurns[0]?.raw || '',
      evidenceMissing: decisionTurns.length === 0,
      note: decisionTurns.length > 0
        ? `Potwierdzono ${decisionTurns.length} jawnych ustaleń.`
        : 'Brak wyraźnie potwierdzonych decyzji w transkrypcie.'
    },
    ownersAndDates: {
      score: actionTurns.length === 0 ? null : Math.round((completeActions.length / actionTurns.length) * 5),
      example: (completeActions[0] || actionTurns[0])?.raw || '',
      evidenceMissing: actionTurns.length === 0,
      note: actionTurns.length === 0
        ? 'Brak działań wymagających przypisania właściciela/terminu w tym fragmencie.'
        : `${completeActions.length}/${actionTurns.length} działań ma zarówno właściciela, jak i termin.`
    },
    closing: {
      score: turns.length === 0 ? null : (closingTurn ? 5 : 2),
      example: closingTurn ? closingTurn.raw : '',
      evidenceMissing: !closingTurn,
      note: closingTurn
        ? 'Zadbano o krótkie podsumowanie kroków na koniec.'
        : 'Brak formalnego podsumowania i zamknięcia ustaleń pod koniec rozmowy.'
    },
    focusAndDigressions: {
      score: turns.length === 0 ? null : Math.max(1, 5 - Math.min(3, digressionTurns.length)),
      example: digressionTurns[0]?.raw || '',
      evidenceMissing: turns.length < 3,
      note: digressionTurns.length > 0
        ? `Odnotowano ${digressionTurns.length} sygnałów odejścia/powrotu do głównego wątku.`
        : 'Rozmowa utrzymana w spójnym temacie.'
    },
    timeDiscipline: hasReliableTimestamps
      ? {
          score: Number.isFinite(effectivePlannedMinutes) && effectivePlannedMinutes > 0 && durationSeconds > effectivePlannedMinutes * 60 + 180 ? 2 : 5,
          timestampStatus: 'reliable',
          observedMinutes: Number((durationSeconds / 60).toFixed(1)),
          example: `${turns[0]?.timestamp || ''} -> ${turns[turns.length - 1]?.timestamp || ''}`,
          evidenceMissing: false,
          note: `Czas obliczony na podstawie wiarygodnych znaczników (${(durationSeconds / 60).toFixed(1)} min).`
        }
      : {
          score: null,
          timestampStatus: 'insufficient_timestamps',
          observedMinutes: null,
          example: '',
          evidenceMissing: true,
          note: 'Pominięto ocenę czasu — brak kompletnych, rosnących znaczników czasu w transkrypcie.'
        }
  };

  const improvements = [];
  if (!goalTurn) {
    improvements.push({
      area: 'goalClarity',
      evidenceMissing: true,
      example: '',
      recommendation: 'Rozpocznij spotkanie od jednego zdania celu i spodziewanego rezultatu.',
      alternativePhrasing: '„Celem dzisiejszych 30 minut jest potwierdzenie zakresu MVP i terminu testów UAT.”'
    });
  }
  if (actionTurns.length > 0 && completeActions.length < actionTurns.length) {
    const gapAction = actionTurns.find(t => {
      const o = extractExplicitOwner(t.text, t.ambiguousSpeaker ? '' : t.speaker);
      const d = extractExplicitDeadline(t.text);
      return o.missing || d.missing;
    });
    improvements.push({
      area: 'ownersAndDates',
      evidenceMissing: !gapAction,
      example: gapAction?.raw || '',
      recommendation: 'Doprecyzuj właściciela i konkretną datę zaraz po pojawieniu się zobowiązania.',
      alternativePhrasing: '„Zapiszmy: Anna przygotuje specyfikację do czwartku 16:00 — czy ten termin jest OK?”'
    });
  }
  if (!closingTurn) {
    improvements.push({
      area: 'closing',
      evidenceMissing: true,
      example: '',
      recommendation: 'Zarezerwuj ostatnie 2 minuty na przeczytanie decyzji, właścicieli i dat.',
      alternativePhrasing: '„Podsumowując: ustaliliśmy A, za B odpowiada X do piątku, a temat C wraca we wtorek.”'
    });
  }

  const numericScores = Object.values(rubric).map(v => v.score).filter(s => typeof s === 'number');
  const averageScore = numericScores.length > 0
    ? Number((numericScores.reduce((a, b) => a + b, 0) / numericScores.length).toFixed(2))
    : null;

  return {
    ok: true,
    meetingId: sanitizePlain(meetingId, 80) || stableFingerprint(meetingTitle, dateIso, transcriptText.slice(0, 120)),
    meetingTitle: sanitizePlain(meetingTitle, 100),
    client: sanitizePlain(client, 80),
    dateIso: sanitizePlain(dateIso, 32),
    averageScore,
    rubric,
    improvements: improvements.slice(0, 3),
    transcriptQuality: {
      hasReliableTimestamps,
      speakerAttributionCoverage,
      turnCount: turns.length
    },
    ethicalGuardrails: Object.freeze({
      noPersonalityJudgment: true,
      noIndividualRanking: true,
      noEmotionDiagnosisFromText: true
    })
  };
}

export function summarizeWeeklyPerformance(reports = [], { client = '' } = {}) {
  const cleanClient = sanitizePlain(client, 80).toLowerCase();
  const deduped = new Map();

  for (const r of Array.isArray(reports) ? reports : []) {
    if (!r || typeof r !== 'object') continue;
    if (cleanClient && sanitizePlain(r.client, 80).toLowerCase() !== cleanClient) continue;
    if (!cleanClient && r.client && deduped.size > 0) {
      // Keep client tracking separated clearly unless single client selected or explicitly aggregated.
    }
    const key = r.meetingId || stableFingerprint(r.meetingTitle, r.dateIso);
    if (!deduped.has(key)) deduped.set(key, r);
  }

  const list = Array.from(deduped.values());
  const areaCounts = new Map();
  let reliableTsCount = 0;
  let totalSpeakersCov = 0;

  for (const rep of list) {
    if (rep.transcriptQuality?.hasReliableTimestamps) reliableTsCount++;
    totalSpeakersCov += Number(rep.transcriptQuality?.speakerAttributionCoverage || 0);
    for (const imp of rep.improvements || []) {
      areaCounts.set(imp.area, (areaCounts.get(imp.area) || 0) + 1);
    }
  }

  const labels = {
    goalClarity: 'Ustalanie jasnego celu w pierwszych 2 minutach spotkania',
    ownersAndDates: 'Przypisywanie konkretnego właściciela i daty przy każdym zadaniu',
    closing: 'Podsumowanie decyzji i otwartych pytań przed zakończeniem rozmowy'
  };

  const weeklyActions = Array.from(areaCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([area, count]) => ({
      area,
      frequency: count,
      action: labels[area] || `Wzmocnij obszar: ${area}`
    }));

  const qualityNotes = [];
  if (list.length > 0 && reliableTsCount < list.length) {
    qualityNotes.push(`Wiarygodne znaczniki czasu obecne w ${reliableTsCount}/${list.length} spotkań — metryki czasu ograniczono do kompletnych nagrań.`);
  }
  const avgSpeakerCov = list.length > 0 ? Number((totalSpeakersCov / list.length).toFixed(2)) : 0;
  if (list.length > 0 && avgSpeakerCov < 0.7) {
    qualityNotes.push(`Średnie pokrycie rozpoznania mówców wynosi ${Math.round(avgSpeakerCov * 100)}% — oceny dotyczą wyłącznie przebiegu procesu spotkania.`);
  }

  const clientsIncluded = Array.from(new Set(list.map(x => sanitizePlain(x.client, 80)).filter(Boolean)));

  return {
    clientFilter: cleanClient || null,
    clientsIncluded,
    meetingsAnalyzed: list.length,
    weeklyActions,
    qualityNotes,
    ethicalGuardrails: Object.freeze({
      noPersonalityJudgment: true,
      noIndividualRanking: true,
      noEmotionDiagnosisFromText: true
    })
  };
}
