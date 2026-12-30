/**
 * FF-218 / FF-219: Personal Progress Tracker & SM-2 Spaced Repetition Training Plan (5-15 min daily).
 * Strictly isolated per tenant profile via CoachProfileVault.
 */
import crypto from 'node:crypto';
import { HOURLY_RATE_PLN } from './coach-report-engine.mjs';
import { buildArticulationCards } from './polish-orthophony.mjs';
import { evaluateTrainingCriteria } from './training-criteria.mjs';

export const EXERCISE_CATEGORIES = Object.freeze([
  'diction',
  'polish_language',
  'english_pronunciation',
  'english_grammar',
  'rhetoric',
  'client_simulation',
  'executive_board_sim',
  'difficult_questions',
  'bluf_summary',
  'top_error_review'
]);

export function applySm2Step(card, quality, now = new Date()) {
  const q = Math.max(0, Math.min(5, Math.round(Number(quality) || 0)));
  let repetitions = Number(card?.repetitions ?? 0);
  let intervalDays = Number(card?.intervalDays ?? 0);
  let easeFactor = Number(card?.easeFactor ?? 2.5);

  if (q < 3) {
    repetitions = 0;
    intervalDays = 1;
  } else {
    if (repetitions === 0) intervalDays = 1;
    else if (repetitions === 1) intervalDays = 6;
    else intervalDays = Math.round(intervalDays * easeFactor);
    repetitions += 1;
  }

  easeFactor = Number(
    Math.max(1.3, easeFactor + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02))).toFixed(4)
  );

  const nextDueMs = now.getTime() + intervalDays * 86_400_000;
  return {
    ...card,
    repetitions,
    intervalDays,
    easeFactor,
    lastQuality: q,
    lastReviewedAtUtc: now.toISOString(),
    dueAtUtc: new Date(nextDueMs).toISOString()
  };
}

export function summarizeProfileProgress({
  vault,
  profileId,
  now = new Date()
} = {}) {
  const recordIds = vault.listProfileRecordIds({ profileId, kind: 'reports' });
  const reports = [];
  for (const id of recordIds) {
    if (String(id).startsWith('__')) continue;
    const rec = vault.readEncryptedRecord({ profileId, kind: 'reports', recordId: id });
    if (rec?.report?.meetingId) reports.push(rec.report);
  }
  reports.sort((a, b) => String(a.generatedAtUtc || '').localeCompare(String(b.generatedAtUtc || '')));

  const weekAgoMs = now.getTime() - 7 * 86_400_000;
  const monthAgoMs = now.getTime() - 30 * 86_400_000;

  const execScores = [];
  const weeklyExecScores = [];
  const monthlyExecScores = [];
  const paceWpmSeries = [];
  const enCountsSeries = [];
  const series = [];
  const englishErrorCounts = new Map();
  const topImprovementCounts = new Map();
  let totalWasteMinutes = null;

  const optionalNumber = value => {
    if (value == null || typeof value === 'boolean' || (typeof value === 'string' && !value.trim())) return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  };

  for (const r of reports) {
    const ts = Date.parse(r.generatedAtUtc || '') || now.getTime();
    const execScore = optionalNumber(r.executiveCoach?.overallScore);
    if (execScore !== null) {
      execScores.push(execScore);
      if (ts >= weekAgoMs) weeklyExecScores.push(execScore);
      if (ts >= monthAgoMs) monthlyExecScores.push(execScore);
    }
    const wpm = optionalNumber(r.voiceCoach?.objectiveMeasurements?.paceWpm);
    const validWpm = r.voiceCoach?.status === 'evaluated' ? wpm : null;
    if (validWpm !== null) {
      paceWpmSeries.push(validWpm);
    }
    const enCount = Array.isArray(r.englishCoach?.items) ? r.englishCoach.items.length : 0;
    enCountsSeries.push(enCount);
    for (const err of r.englishCoach?.items || []) {
      const rule = String(err.grammarRule || 'general');
      englishErrorCounts.set(rule, (englishErrorCounts.get(rule) || 0) + 1);
    }
    for (const imp of r.postMeetingSummary?.topImprovements || []) {
      const key = String(imp);
      topImprovementCounts.set(key, (topImprovementCounts.get(key) || 0) + 1);
    }
    const candidate=optionalNumber(r.meetingPerformanceCoach?.estimatedWasteMinutes);
    const wasteMin=candidate===0 || (candidate>0 && r.meetingPerformanceCoach?.wasteEvidence?.length)?candidate:null;
    if(wasteMin!==null) totalWasteMinutes=(totalWasteMinutes??0)+wasteMin;
    const rhetPct = optionalNumber(r.voiceCoach?.objectiveMeasurements?.rhetoricalPauseRatioPct);
    series.push({
      reportId: r.reportId,
      meetingId: r.meetingId,
      dateIso: r.generatedAtUtc || null,
      executiveScore: execScore,
      paceWpm: validWpm,
      rhetoricalPauseRatioPct: r.voiceCoach?.status === 'evaluated' ? rhetPct : null,
      englishErrorCount: enCount,
      wasteMinutes: wasteMin
    });
  }

  const avg = arr => (arr.length ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(2)) : null);
  const firstHalf = execScores.slice(0, Math.floor(execScores.length / 2));
  const secondHalf = execScores.slice(Math.floor(execScores.length / 2));
  const execDelta = firstHalf.length && secondHalf.length
    ? Number((avg(secondHalf) - avg(firstHalf)).toFixed(2))
    : null;
  const enFirst = enCountsSeries.slice(0, Math.floor(enCountsSeries.length / 2));
  const enSecond = enCountsSeries.slice(Math.floor(enCountsSeries.length / 2));
  const englishErrorTrendDelta = enFirst.length && enSecond.length
    ? Number((avg(enSecond) - avg(enFirst)).toFixed(2))
    : null;

  return {
    profileId,
    reportsAnalyzed: reports.length,
    weeklyAvgExecutiveScore: avg(weeklyExecScores),
    monthlyAvgExecutiveScore: avg(monthlyExecScores),
    overallAvgExecutiveScore: avg(execScores),
    executiveTrendDelta: execDelta,
    englishErrorTrendDelta,
    avgPaceWpm: avg(paceWpmSeries),
    series: series.slice(-30),
    recurringEnglishRules: [...englishErrorCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([rule, count]) => ({ rule, count })),
    recurringImprovements: [...topImprovementCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([area, count]) => ({ area, count })),
    estimatedTotalWasteCostPln: totalWasteMinutes===null?null:Number(((totalWasteMinutes / 60) * HOURLY_RATE_PLN).toFixed(2))
  };
}

export class TrainingPlanner {
  constructor({ vault, nowFn = () => new Date() } = {}) {
    if (!vault) throw Error('training_planner_vault_required');
    this.vault = vault;
    this.nowFn = nowFn;
  }

  _loadDeck(profileId) {
    const rec = this.vault.readEncryptedRecord({
      profileId,
      kind: 'training',
      recordId: 'sm2-deck'
    });
    return rec || { cards: [], benchmarks: [] };
  }

  _saveDeck(profileId, deck) {
    this.vault.saveEncryptedRecord({
      profileId,
      kind: 'training',
      recordId: 'sm2-deck',
      payload: deck
    });
  }

  ingestReport({ profileId, report }) {
    const now = this.nowFn();
    const deck = this._loadDeck(profileId);
    const added = [];

    const candidateCards = (report?.memory?.open || []).slice(0,2).map(h=>({
      category:'client_simulation',estimatedMinutes:5,prompt:h.text,referenceAnswer:report.postMeetingSummary?.drillSpec?.referenceExcerpt,
      targetDurationSec:30,sourceReportId:report.reportId,passCriteria:'20–40 s. Porównaj zmianę na tej samej wypowiedzi.',
      validationRules:[{metric:'durationSec',operator:'min',value:20},{metric:'durationSec',operator:'max',value:40},
        h.id==='endings'?{metric:'fadePct',operator:'max',value:25}:h.id==='bluf'?{metric:'blufLatencySec',operator:'max',value:5}:{metric:'hedgingPer100Words',operator:'max',value:2}]
    }));
    if (report?.postMeetingSummary?.nextDayDrill) {
      const ds = report.postMeetingSummary.drillSpec || {};
      candidateCards.push({
        category: 'bluf_summary',
        estimatedMinutes: 5,
        prompt: report.postMeetingSummary.nextDayDrill,
        referenceAnswer: ds.referenceExcerpt || null,
        passCriteria: ds.passCriteria || 'Czas <= 35 s · tempo 130–155 WPM · min. 2 pauzy >= 600 ms.',
        validationRules: ds.validationRules ?? (ds.passCriteria ? null : [
          { metric: 'durationSec', operator: 'max', value: 35 },
          { metric: 'paceWpm', operator: 'min', value: 130 },
          { metric: 'paceWpm', operator: 'max', value: 155 },
          { metric: 'pauseCount600ms', operator: 'min', value: 2 }
        ]),
        targetDurationSec: Number(ds.targetDurationSec || 35),
        referenceExcerpt: ds.referenceExcerpt || null,
        sourceReportId: report.reportId
      });
    }
    for (const item of (report?.englishCoach?.items || []).filter(i=>!i.asrSuspect && !i.incompleteSource).slice(0, 3)) {
      candidateCards.push({
        category: 'english_grammar',
        estimatedMinutes: 4,
        prompt: item.drillExercise || `Rewrite to Executive English: "${item.originalUtterance}"`,
        referenceAnswer: item.executiveVersion || item.correctedVersion,
        passCriteria: 'Wypowiedz bez błędu kolokacji i zachowaj naturalny ton i zaznacz sens zdania.',
        targetDurationSec: 25,
        referenceExcerpt: item.executiveVersion || item.correctedVersion,
        sourceReportId: report.reportId
      });
    }
    if (report?.voiceCoach?.status === 'evaluated') {
      candidateCards.push({
        category: 'diction',
        estimatedMinutes: 4,
        prompt: 'Przedstaw 30-sekundową informację o stanie projektu, robiąc pauzę co najmniej 600 ms przed liczbami.',
        passCriteria: 'Zero zaników końcówek dB, tempo 130–155 WPM, pauzy >= 600 ms.',
        targetDurationSec: 30,
        referenceExcerpt: null,
        sourceReportId: report.reportId
      });
    }
    // FF-254: diction drills linked to the habits detected by the local Polish orthophony analysis.
    for (const card of buildArticulationCards(report?.polishCoach?.orthophony)) {
      candidateCards.push({ ...card, sourceReportId: report.reportId });
    }
    for (const rw of (report?.executiveCoach?.rewrites || []).slice(0, 2)) {
      candidateCards.push({
        category: 'client_simulation',
        estimatedMinutes: 5,
        prompt: `Deliver C-level (${rw.framework || 'BLUF'}) answer replacing: "${rw.originalUtterance}"`,
        referenceAnswer: rw.improvedExecutiveVersion,
        passCriteria: 'Teza w pierwszych 5 sekundach (BLUF), zachowane liczby/terminy.',
        targetDurationSec: 30,
        referenceExcerpt: rw.improvedExecutiveVersion,
        sourceReportId: report.reportId
      });
    }

    const tomorrow=new Date(now);
    tomorrow.setDate(tomorrow.getDate()+1);
    tomorrow.setHours(0,0,0,0);
    const priorities=(report?.focusPlan?.items||[]).slice(0,3).map(item=>({
      category:'client_simulation',estimatedMinutes:5,prompt:[item.exercise,item.original].filter(Boolean).join(' · '),
      referenceExcerpt:item.reference,passCriteria:item.criterion,targetDurationSec:30,
      sourceReportId:report.reportId,priority:true,dueAtUtc:tomorrow.toISOString()
    }));
    for (const cand of [...priorities,...candidateCards]) {
      const fingerprint = crypto.createHash('sha256').update(`${cand.category}:${cand.prompt}`).digest('hex').slice(0, 12);
      if (deck.cards.some(c => c.fingerprint === fingerprint)) continue;
      const card = {
        cardId: `card-${fingerprint}`,
        fingerprint,
        category: cand.category,
        estimatedMinutes: cand.estimatedMinutes,
        prompt: cand.prompt,
        referenceAnswer: cand.referenceAnswer || null,
        passCriteria: cand.passCriteria || null,
        validationRules: cand.validationRules || null,
        targetDurationSec: cand.targetDurationSec || null,
        referenceExcerpt: cand.referenceExcerpt || null,
        sourceReportId: cand.sourceReportId || null,
        repetitions: 0,
        intervalDays: 0,
        easeFactor: 2.5,
        createdAtUtc: now.toISOString(),
        priority:cand.priority===true,
        dueAtUtc: cand.dueAtUtc||now.toISOString()
      };
      deck.cards.push(card);
      added.push(card);
    }

    this._saveDeck(profileId, deck);
    return { addedCount: added.length, totalCards: deck.cards.length, added };
  }

  addCustomCard({
    profileId,
    category = 'client_simulation',
    prompt,
    referenceAnswer = null,
    passCriteria = null,
    targetDurationSec = null,
    referenceExcerpt = null,
    estimatedMinutes = 4,
    sourceReportId = null
  } = {}) {
    if (!prompt || !String(prompt).trim()) throw Error('training_card_prompt_required');
    const now = this.nowFn();
    const deck = this._loadDeck(profileId);
    const cleanCategory = EXERCISE_CATEGORIES.includes(category) ? category : 'client_simulation';
    const cleanPrompt = String(prompt).trim().slice(0, 600);
    const fingerprint = crypto.createHash('sha256').update(`${cleanCategory}:${cleanPrompt}`).digest('hex').slice(0, 12);
    const existing = deck.cards.find(c => c.fingerprint === fingerprint);
    if (existing) {
      return { added: false, card: existing, totalCards: deck.cards.length };
    }
    const card = {
      cardId: `card-${fingerprint}`,
      fingerprint,
      category: cleanCategory,
      estimatedMinutes: Math.max(1, Math.min(15, Number(estimatedMinutes) || 4)),
      prompt: cleanPrompt,
      referenceAnswer: referenceAnswer ? String(referenceAnswer).trim().slice(0, 800) : null,
      passCriteria: passCriteria ? String(passCriteria).trim().slice(0, 300) : null,
      targetDurationSec: Number.isFinite(Number(targetDurationSec)) ? Math.max(10, Math.min(300, Math.round(Number(targetDurationSec)))) : null,
      referenceExcerpt: referenceExcerpt ? String(referenceExcerpt).trim().slice(0, 800) : null,
      sourceReportId: sourceReportId || null,
      repetitions: 0,
      intervalDays: 0,
      easeFactor: 2.5,
      createdAtUtc: now.toISOString(),
      dueAtUtc: now.toISOString()
    };
    deck.cards.push(card);
    this._saveDeck(profileId, deck);
    return { added: true, card, totalCards: deck.cards.length };
  }

  getDueDailyPlan({ profileId, maxMinutes = 15 } = {}) {
    const nowMs = this.nowFn().getTime();
    const deck = this._loadDeck(profileId);
    const due = deck.cards
      .filter(c => (Date.parse(c.dueAtUtc || '') || 0) <= nowMs)
      .sort((a, b) => Number(!!b.priority)-Number(!!a.priority)||Date.parse(a.dueAtUtc || '') - Date.parse(b.dueAtUtc || ''));

    const selected = [];
    let accumulatedMinutes = 0;
    for (const c of due) {
      const mins = Math.max(2, Number(c.estimatedMinutes || 5));
      if (selected.length > 0 && accumulatedMinutes + mins > maxMinutes) break;
      selected.push(c);
      accumulatedMinutes += mins;
    }

    return {
      profileId,
      dueTotalCount: due.length,
      selectedMinutes: accumulatedMinutes,
      exercises: selected
    };
  }

  evaluateCard({ profileId, cardId, measurements }) {
    const card = this._loadDeck(profileId).cards.find(c => c.cardId === cardId);
    if (!card) throw Error('training_card_not_found');
    return evaluateTrainingCriteria(card.validationRules, measurements);
  }

  recordReview({ profileId, cardId, quality }) {
    const now = this.nowFn();
    const deck = this._loadDeck(profileId);
    const idx = deck.cards.findIndex(c => c.cardId === cardId);
    if (idx < 0) throw Error(`training_card_not_found:${cardId}`);
    deck.cards[idx] = applySm2Step(deck.cards[idx], quality, now);
    this._saveDeck(profileId, deck);
    return deck.cards[idx];
  }

  recordComparisonBenchmark({ profileId, skillArea, preScore, postScore, notes = '' }) {
    const now = this.nowFn();
    const deck = this._loadDeck(profileId);
    const entry = {
      benchmarkId: crypto.randomUUID(),
      recordedAtUtc: now.toISOString(),
      skillArea: String(skillArea || 'executive'),
      preScore: Number(preScore),
      postScore: Number(postScore),
      delta: Number((Number(postScore) - Number(preScore)).toFixed(2)),
      notes: String(notes || '').slice(0, 300)
    };
    deck.benchmarks.push(entry);
    this._saveDeck(profileId, deck);
    return entry;
  }

  listBenchmarks({ profileId }) {
    return this._loadDeck(profileId).benchmarks || [];
  }
}
