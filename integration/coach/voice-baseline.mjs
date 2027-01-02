/**
 * FF-251 / REQ-VC25: start-up voice diagnosis ("Mapa głosu") from 3 takes and full free F0 range.
 * Pure functions: trial definitions, per-trial summary, VoiceBaselineProfile builder with 3-5 work
 * priorities and a 4-week recalibration comparison. Recommendations never push the user to lower
 * their voice: they work within the user's own measured range.
 */

import { COACH_VOICE_THRESHOLDS } from './vad-segmenter.mjs';
import { containsForcedRegisterAdvice } from './phonation-onset.mjs';

export const VOICE_BASELINE_KIND = 'voice_baseline';
export const RECALIBRATION_DAYS = 28;
// Average syllables per spoken word in Polish (used only when the word count is unknown).
export const SYLLABLES_PER_WORD_PL = 2.2;

export const READING_TEXT = 'Zarząd spółki przedstawił dziś wyniki za trzeci kwartał. Przychody wzrosły o dwanaście procent, '
  + 'a marża operacyjna poprawiła się dzięki niższym kosztom logistyki. Największy wzrost odnotowano w segmencie usług '
  + 'cyfrowych, który po raz pierwszy przekroczył jedną trzecią sprzedaży. W kolejnym kwartale firma planuje otwarcie '
  + 'dwóch nowych biur oraz rozbudowę zespołu wsparcia klienta. Prezes podkreślił, że priorytetem pozostaje stabilny '
  + 'rozwój i przewidywalność dla inwestorów.';

export const READING_WORD_COUNT = READING_TEXT.split(/\s+/).filter(Boolean).length;

export const PRESSURE_QUESTIONS = Object.freeze([
  'Dlaczego projekt jest opóźniony o dwa tygodnie i co zrobisz, żeby to nadrobić?',
  'Klient mówi, że Wasza oferta jest o 20% za droga. Co odpowiadasz?',
  'Masz 30 sekund: przekonaj zarząd, żeby nie obcinał Twojego budżetu.',
  'Co było Twoją największą porażką w tym roku i czego Cię nauczyła?'
]);

export const VOICE_DIAGNOSIS_TRIALS = Object.freeze([
  {
    id: 'reading',
    step: 1,
    title: 'Próba 1 — czytanie tekstu informacyjnego',
    instructions: 'Przeczytaj tekst na głos w swoim naturalnym tempie, jak komunikat na spotkaniu.',
    text: READING_TEXT,
    targetSeconds: 45
  },
  {
    id: 'spontaneous',
    step: 2,
    title: 'Próba 2 — mowa spontaniczna (60 s)',
    instructions: 'Opowiedz przez około minutę, nad czym teraz pracujesz i co jest w tym najtrudniejsze.',
    targetSeconds: 60
  },
  {
    id: 'pressure',
    step: 3,
    title: 'Próba 3 — odpowiedź pod presją czasu',
    instructions: 'Zacznij nagranie, wylosuj pytanie i odpowiedz od razu, bez przygotowania (ok. 30 s).',
    questions: PRESSURE_QUESTIONS,
    targetSeconds: 30
  }
]);

export const TRIAL_IDS = Object.freeze(VOICE_DIAGNOSIS_TRIALS.map(t => t.id));

const FORCED_LOWERING = /obni[żz](?:y[ćc]|aj|enie)?\s+(?:sw[óo]j\s+|swoj[ąa]\s+)?(?:g[łl]os|ton|rejestr|wysoko[śs][ćc])|ni[żz]sz\w*\s+(g[łl]os|ton|rejestr)|lower\s+(your\s+)?(pitch|voice)|deeper\s+voice/i;

const round = (v, d = 1) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(Number(v).toFixed(d)));

export function summarizeVoiceTrial({ trialId, analysis, wordCount = null } = {}) {
  if (!TRIAL_IDS.includes(trialId)) throw Error(`unknown_voice_trial:${trialId}`);
  const m = analysis?.objectiveMetrics || {};
  const durationMs = Number(analysis?.durationMs || 0);
  const speechMs = Number(analysis?.speechMs || 0);
  let wpm = null;
  let wpmSource = null;
  if (wordCount && durationMs > 0) {
    wpm = Math.round(wordCount / (durationMs / 60000));
    wpmSource = 'word_count';
  } else if (m.syllableRateHz && durationMs > 0) {
    // Articulation rate scaled by the share of time actually spent speaking.
    wpm = Math.round(((m.syllableRateHz * 60) / SYLLABLES_PER_WORD_PL) * (speechMs / durationMs));
    wpmSource = 'syllable_estimate';
  }
  return {
    trialId,
    durationSec: round(durationMs / 1000, 1),
    speechSec: round(speechMs / 1000, 1),
    pitchMinHz: m.pitchMinHz ?? null,
    pitchMaxHz: m.pitchMaxHz ?? null,
    pitchMeanHz: m.pitchMeanHz ?? null,
    pitchStdDevHz: m.pitchStdDevHz ?? null,
    pitchComfortLowHz: m.pitchComfortLowHz ?? null,
    pitchComfortHighHz: m.pitchComfortHighHz ?? null,
    pitchRangeSemitones: m.pitchRangeSemitones ?? null,
    wpm,
    wpmSource,
    endingCadenceDropPct: m.endingCadenceDropPct ?? 0,
    endingUptalkCount: m.endingUptalkCount ?? 0,
    hesitationCount: m.hesitationCount ?? 0,
    maxBreathRunMs: m.maxBreathRunMs ?? null,
    avgPauseMs: m.avgPauseMs ?? null,
    warmthLowBandRatio: m.warmthLowBandRatio ?? null,
    spectralCentroidHz: m.spectralCentroidHz ?? null,
    alphaRatioDb: m.alphaRatioDb ?? null,
    integratedLufs: m.integratedLufs ?? null,
    phonation: m.phonation
      ? {
          dominantOnset: m.phonation.dominantOnset ?? null,
          hnrDbMedian: m.phonation.hnrDbMedian ?? null,
          cppDbMedian: m.phonation.cppDbMedian ?? null
        }
      : null,
    snrDb: m.snrDb ?? null,
    qualityGrade: m.qualityGrade || 'poor',
    qualityWarnings: Array.isArray(m.qualityWarnings) ? m.qualityWarnings : []
  };
}

function weightedMean(items, valueKey, weightKey) {
  let num = 0;
  let den = 0;
  for (const it of items) {
    const v = Number(it[valueKey]);
    const w = Math.max(0.001, Number(it[weightKey]) || 0);
    if (!Number.isFinite(v) || it[valueKey] === null) continue;
    num += v * w;
    den += w;
  }
  return den ? num / den : null;
}

function mean(values) {
  const v = values.filter(x => x !== null && x !== undefined && Number.isFinite(Number(x))).map(Number);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

export function derivePriorities(map, trials) {
  const out = [];
  const byId = Object.fromEntries(trials.map(t => [t.trialId, t]));
  const poor = trials.filter(t => t.qualityGrade === 'poor').map(t => t.trialId);
  if (poor.length) {
    out.push({ id: 'recording_quality', severity: 5, text: `Powtórz próby (${poor.join(', ')}) w cichszym miejscu i bliżej mikrofonu — słaba jakość nagrania zaniża wiarygodność pomiaru.` });
  }
  if (map.pitchRangeSemitones !== null && map.pitchRangeSemitones < 7) {
    out.push({ id: 'pitch_range', severity: 4, text: `Poszerz swobodny zakres intonacji (teraz ${map.pitchRangeSemitones} półtonu): ćwicz glissanda i akcent logiczny w górę i w dół od swojego naturalnego tonu.` });
  }
  if (map.pitchMeanHz && map.pitchStdDevHz !== null && map.pitchStdDevHz / map.pitchMeanHz < 0.08) {
    out.push({ id: 'monotony', severity: 3, text: 'Dodaj więcej melodii w zdaniu: wyróżniaj słowo kluczowe zmianą wysokości i tempa, żeby uniknąć monotonii.' });
  }
  if (map.wpm !== null && map.wpm > COACH_VOICE_THRESHOLDS.paceFastWpmBaseline) {
    out.push({ id: 'pace_fast', severity: 4, text: `Zwolnij do ok. 140–160 słów/min (teraz ~${map.wpm}): stawiaj pauzę po każdej kluczowej myśli.` });
  } else if (map.wpm !== null && map.wpm < COACH_VOICE_THRESHOLDS.paceSlowWpmBaseline) {
    out.push({ id: 'pace_slow', severity: 3, text: `Przyspiesz i skróć przerwy (teraz ~${map.wpm} słów/min): docelowo 130–150 w prezentacji.` });
  }
  if (map.pressureWpmShiftPct !== null && Math.abs(map.pressureWpmShiftPct) >= 15) {
    out.push({ id: 'pressure_pace', severity: 4, text: `Ustabilizuj tempo pod presją (${map.pressureWpmShiftPct > 0 ? '+' : ''}${map.pressureWpmShiftPct}% wobec mowy spontanicznej): weź oddech i 1 s pauzy przed odpowiedzią.` });
  }
  const maxFade = Math.max(0, ...trials.map(t => Number(t.endingCadenceDropPct) || 0));
  if (maxFade >= 40) {
    out.push({ id: 'ending_fade', severity: 3, text: `Domykaj zdania energią — ${maxFade}% zakończeń gaśnie: utrzymaj głośność do ostatniej sylaby.` });
  }
  const totalUptalk = trials.reduce((acc, t) => acc + (Number(t.endingUptalkCount) || 0), 0);
  if (totalUptalk >= 3) {
    out.push({ id: 'uptalk', severity: 3, text: `Domykaj zdania oznajmujące kadencją w dół (↓) — wykryto ${totalUptalk} wznoszących końcówek w próbach bazowych.` });
  }
  const totalHesitations = trials.reduce((acc, t) => acc + (Number(t.hesitationCount) || 0), 0);
  if (totalHesitations >= 9) {
    out.push({ id: 'hesitations', severity: 3, text: `Zamień krótkie zawahania (${totalHesitations} w 3 próbach) na jedną świadomą pauzę ≥ 600 ms przed kluczową myślą.` });
  }
  if (byId.pressure && byId.pressure.qualityGrade !== 'poor' && byId.pressure.speechSec !== null && byId.pressure.speechSec < 10) {
    out.push({ id: 'pressure_short', severity: 2, text: 'Pod presją odpowiadasz bardzo krótko — ćwicz strukturę odpowiedź → uzasadnienie → następny krok.' });
  }

  const comfort = map.pitchComfortLowHz && map.pitchComfortHighHz
    ? `${Math.round(map.pitchComfortLowHz)}–${Math.round(map.pitchComfortHighHz)} Hz`
    : 'swoim naturalnym zakresie';
  const fillers = [
    { id: 'natural_range', severity: 1, text: `Pracuj w swoim komfortowym zakresie (${comfort}) — rozwijamy modulację, nie zmieniamy naturalnej wysokości głosu.` },
    { id: 'warmup', severity: 1, text: 'Rób 5-minutową rozgrzewkę głosu przed ważnym spotkaniem (oddech, mruczanki, artykulacja).' },
    { id: 'weekly_take', severity: 1, text: 'Nagrywaj krótką próbę raz w tygodniu, żeby widzieć postęp przed rekalibracją za 4 tygodnie.' }
  ];
  const sorted = out.filter(p => !FORCED_LOWERING.test(p.text) && !containsForcedRegisterAdvice(p.text)).sort((a, b) => b.severity - a.severity).slice(0, 5);
  for (const f of fillers) {
    if (sorted.length >= 3) break;
    sorted.push(f);
  }
  return sorted;
}

export function buildVoiceBaselineProfile({ profileId, trials = [], now = new Date() } = {}) {
  const ids = trials.map(t => t.trialId);
  const missing = TRIAL_IDS.filter(id => !ids.includes(id));
  if (missing.length) throw Error(`voice_diagnosis_incomplete:${missing.join(',')}`);
  const ordered = TRIAL_IDS.map(id => trials.find(t => t.trialId === id));
  const usable=ordered.filter(t=>t.qualityGrade!=='poor');
  const mins = usable.map(t => t.pitchMinHz).filter(v => v !== null);
  const maxs = usable.map(t => t.pitchMaxHz).filter(v => v !== null);
  const pitchMinHz = mins.length ? Math.min(...mins) : null;
  const pitchMaxHz = maxs.length ? Math.max(...maxs) : null;
  const byId = Object.fromEntries(usable.map(t => [t.trialId, t]));
  const spontaneous = byId.spontaneous?.wpm ?? null;
  const pressure = byId.pressure?.wpm ?? null;
  const map = {
    pitchMinHz,
    pitchMaxHz,
    pitchMeanHz: round(weightedMean(usable, 'pitchMeanHz', 'speechSec'), 1),
    pitchStdDevHz: round(weightedMean(usable, 'pitchStdDevHz', 'speechSec'), 2),
    pitchComfortLowHz: round(mean(usable.map(t => t.pitchComfortLowHz)), 1),
    pitchComfortHighHz: round(mean(usable.map(t => t.pitchComfortHighHz)), 1),
    pitchRangeSemitones: pitchMinHz && pitchMaxHz ? round(12 * Math.log2(pitchMaxHz / pitchMinHz), 1) : null,
    wpm: round(mean(usable.map(t => t.wpm)), 0),
    wpmByTrial: Object.fromEntries(ordered.map(t => [t.trialId, t.wpm])),
    pressureWpmShiftPct: spontaneous && pressure ? Math.round(((pressure - spontaneous) / spontaneous) * 100) : null,
    endingCadenceDropPct: round(mean(usable.map(t => t.endingCadenceDropPct)), 1),
    avgPauseMs: round(mean(usable.map(t => t.avgPauseMs)), 0),
    maxBreathRunMs: round(mean(usable.map(t => t.maxBreathRunMs)), 0),
    warmthLowBandRatio: round(mean(usable.map(t => t.warmthLowBandRatio)), 2),
    spectralCentroidHz: round(mean(usable.map(t => t.spectralCentroidHz)), 0),
    alphaRatioDb: round(mean(usable.map(t => t.alphaRatioDb)), 2),
    integratedLufs: round(mean(usable.map(t => t.integratedLufs)), 1),
    hnrDbMedian: round(mean(usable.map(t => t.phonation?.hnrDbMedian)), 1)
  };
  const createdAt = now instanceof Date ? now : new Date(now);
  return {
    kind: 'VoiceBaselineProfile',
    version: 1,
    profileId,
    createdAtUtc: createdAt.toISOString(),
    recalibrateAfterUtc: new Date(createdAt.getTime() + RECALIBRATION_DAYS * 86_400_000).toISOString(),
    map,
    priorities: derivePriorities(map, ordered),
    trials: ordered
  };
}

export function isRecalibrationDue(baseline, now = new Date()) {
  if (!baseline?.recalibrateAfterUtc) return true;
  return (now instanceof Date ? now : new Date(now)).getTime() >= Date.parse(baseline.recalibrateAfterUtc);
}

export function compareVoiceBaselines(previous, latest) {
  if (!previous?.map || !latest?.map) return null;
  const d = (k, digits = 1) => (previous.map[k] === null || latest.map[k] === null || previous.map[k] === undefined || latest.map[k] === undefined)
    ? null
    : round(latest.map[k] - previous.map[k], digits);
  const prevIds = new Set((previous.priorities || []).map(p => p.id));
  const nextIds = new Set((latest.priorities || []).map(p => p.id));
  return {
    previousCreatedAtUtc: previous.createdAtUtc,
    latestCreatedAtUtc: latest.createdAtUtc,
    daysBetween: Math.round((Date.parse(latest.createdAtUtc) - Date.parse(previous.createdAtUtc)) / 86_400_000),
    deltas: {
      pitchRangeSemitones: d('pitchRangeSemitones'),
      pitchMinHz: d('pitchMinHz'),
      pitchMaxHz: d('pitchMaxHz'),
      pitchMeanHz: d('pitchMeanHz'),
      pitchStdDevHz: d('pitchStdDevHz', 2),
      wpm: d('wpm', 0),
      pressureWpmShiftPct: d('pressureWpmShiftPct', 0)
    },
    resolvedPriorities: [...prevIds].filter(id => !nextIds.has(id)),
    newPriorities: [...nextIds].filter(id => !prevIds.has(id))
  };
}

export function containsForcedLowering(text) {
  return FORCED_LOWERING.test(String(text || ''));
}
