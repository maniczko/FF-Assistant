/**
 * FF-256 / REQ-VC31: 12-week voice emission programme in 5 stages, a daily 10–15 min session made of
 * exactly 3 elements (diagnosis priority + corrective drill + comparison take), checkpoint A/B tests at
 * T4/T8/T12 that repeat the FF-251 diagnosis, and a microphone / camera / posture station checklist.
 *
 * Everything here is local and $0.00. Progression is driven by the user's "Mapa głosu" priorities
 * (FF-251), so the drill of the day changes with the diagnosis instead of rotating a static list.
 */
import { compareVoiceBaselines } from './voice-baseline.mjs';
import { evaluateTrainingCriteria } from './training-criteria.mjs';

export const VOICE_PROGRAM_KIND = 'voice_program';
export const PROGRAM_WEEKS = 12;
export const CHECKPOINT_WEEKS = Object.freeze([4, 8, 12]);
const DAY_MS = 86_400_000;

// Each exercise lists the FF-251 priority ids it addresses; `levels` gives the progression (easier → harder).
export const PROGRAM_STAGES = Object.freeze([
  {
    stage: 1, title: 'Fundament', weeks: [1, 3],
    focus: 'Oddech dolnożebrowo-przeponowy, postawa, rozluźnienie karku i żuchwy, atak miękki.',
    exercises: [
      { id: 'breath_costal', title: 'Oddech dolnożebrowy', minutes: 4, targets: ['ending_fade', 'pressure_pace', 'pressure_short'],
        criteria: [{ metric: 'endingFadeCount', operator: 'max', value: 1 }, { metric: 'integratedLufs', operator: 'min', value: -24 }, { metric: 'integratedLufs', operator: 'max', value: -13 }],
        levels: ['Dłonie na dolnych żebrach: wdech nosem 3 s (żebra na boki), wydech na „sss” 10 s. 6 powtórzeń.',
          'Wydech na „sss” 15–20 s ze stałą siłą; bez unoszenia barków. 6 powtórzeń.',
          'Wdech 2 s, wydech liczeniem na głos do 15 na jednym oddechu, równa głośność do końca.'] },
      { id: 'posture_release', title: 'Postawa i rozluźnienie', minutes: 3, targets: ['recording_quality', 'warmup'],
        criteria: [{ metric: 'integratedLufs', operator: 'min', value: -24 }, { metric: 'integratedLufs', operator: 'max', value: -13 }],
        levels: ['Stopy na szerokość bioder, kolana luźne, „nitka” ciągnie czubek głowy w górę. Krążenia barków i żuchwy po 30 s.',
          'To samo w pozycji siedzącej przy biurku: dwie stopy na podłodze, przepona nieściśnięta.',
          'Wypowiedz 3 zdania stojąc, potem siedząc — porównaj, czy głos nie traci nośności.'] },
      { id: 'soft_onset', title: 'Atak miękki', minutes: 3, targets: ['natural_range'],
        criteria: [{ metric: 'endingFadeCount', operator: 'max', value: 1 }, { metric: 'rhetoricalPauseRatioPct', operator: 'min', value: 25 }],
        levels: ['Westchnienie na „ha”, potem słowa na samogłoskę: „ale, oto, imię” — bez twardego uderzenia krtani.',
          'Zdania zaczynające się samogłoską, płynnie, bez „kliknięcia” na starcie.',
          'Odpowiedź na pytanie z 1 s pauzą i miękkim startem — bez „yyy”.'] }
    ]
  },
  {
    stage: 2, title: 'Brzmienie', weeks: [4, 6],
    focus: 'Rezonans klatka/maska, nośność bez krzyku, barwa, stabilność w naturalnym tonie średnim.',
    exercises: [
      { id: 'resonance_hum', title: 'Rezonans — mruczanki', minutes: 4, targets: ['natural_range', 'monotony'],
        levels: ['„Mmm” w komfortowym tonie, czuj wibrację warg i nosa. 6 × 5 s.',
          '„Mmm–ma, mmm–mo, mmm–mi” — przenieś wibrację z mruczanki na samogłoskę.',
          'Przeczytaj zdanie, zaczynając każdą frazę od krótkiego „mmm” w tym samym tonie.'] },
      { id: 'projection', title: 'Nośność bez krzyku', minutes: 4, targets: ['ending_fade', 'recording_quality'],
        levels: ['Policz do 10, kierując głos do osoby 1 m, 3 m i 6 m od siebie — bez napinania szyi.',
          'To samo zdanie na trzech odległościach; głośność rośnie z oddechu, nie z gardła.',
          'Minuta mówienia „do końca sali” z zachowaniem barwy z mruczanek.'] },
      { id: 'center_tone', title: 'Ton średni', minutes: 3, targets: ['natural_range', 'pitch_range'],
        levels: ['„Mhm” potakujące — to Twój ton średni. Mów od niego 5 zdań.',
          'Glissando w górę i w dół od tonu średniego, powrót zawsze do niego.',
          'Akcentuj słowo kluczowe wyżej, a resztę zdania w tonie średnim.'] }
    ]
  },
  {
    stage: 3, title: 'Wyrazistość', weeks: [7, 8],
    focus: 'Artykulacja, dykcja, ortofonia, akcent wyrazowy, brak połykania końcówek.',
    exercises: [
      { id: 'articulation_gym', title: 'Gimnastyka artykulacyjna', minutes: 4, targets: ['hesitations', 'pace_fast'],
        criteria: [{ metric: 'endingFadeCount', operator: 'max', value: 1 }, { metric: 'rhetoricalPauseRatioPct', operator: 'min', value: 30 }],
        levels: ['Rozluźnij żuchwę (2 swobodne ziewnięcia) i przeczytaj 4 zdania z wyraźnym otwarciem samogłosek oraz precyzyjną pracą warg i języka bez zaciskania szczęki.',
          'Łamańce: „Trzy pstre przepiórki przefrunęły nad trzema pstrymi przepiórkami” — wolno, potem w tempie.',
          'Tekst biznesowy w tempie 150 słów/min z pełnymi końcówkami.'] },
      { id: 'word_endings', title: 'Pełne końcówki', minutes: 3, targets: ['ending_fade', 'pace_fast'],
        criteria: [{ metric: 'endingFadeCount', operator: 'max', value: 1 }],
        levels: ['Słowa na -ę, -ą, -ć: wymawiaj ostatnią sylabę wyraźnie i z tą samą głośnością.',
          'Zdania, których ostatnie słowo niesie sens; nagraj i sprawdź, czy go słychać.',
          'Minuta mowy spontanicznej — po każdym zdaniu słychać jego ostatnie słowo.'] },
      { id: 'word_stress', title: 'Akcent wyrazowy', minutes: 3, targets: ['monotony'],
        levels: ['Akcent na przedostatnią sylabę: pre-zen-TA-cja, BU-dżet, in-for-MA-cja.',
          'Wyjątki: ma-te-MA-ty-ka, u-ni-WER-sy-tet, zro-BI-li-byś-my.',
          'Przeczytaj akapit raportu, kontrolując akcent na liczebnikach i nazwach.'] }
    ]
  },
  {
    stage: 4, title: 'Ekspresja', weeks: [9, 10],
    focus: 'Kadencja/antykadencja, akcent logiczny, tempo na liczbach, pauza logiczna i psychologiczna, dynamika.',
    exercises: [
      { id: 'cadence', title: 'Kadencja zamiast „pytania”', minutes: 4, targets: ['uptalk', 'pitch_range'],
        levels: ['5 zdań oznajmujących z wyraźnym ↓ na końcu; potem to samo jako pytania z ↑.',
          'Partytura: ↑ na końcu wtrąceń, ↓ na końcu tezy (Edytor Partytury).',
          'Rekomendacja w 3 zdaniach — każde domknięte kadencją, bez wznoszenia.'] },
      { id: 'logical_stress', title: 'Akcent logiczny', minutes: 4, targets: ['monotony', 'pitch_range'],
        levels: ['Jedno zdanie, 4 różne słowa akcentowane — usłysz zmianę sensu.',
          'Oznacz *akcent* w partyturze i przeczytaj z / przed akcentowanym słowem.',
          'Mowa spontaniczna: każda myśl ma jedno słowo wyróżnione wysokością i tempem.'] },
      { id: 'pause_numbers', title: 'Pauza i tempo na liczbach', minutes: 3, targets: ['pace_fast', 'pressure_pace', 'hesitations'],
        levels: ['Zdania z liczbami: / przed liczbą, liczba wolniej, // po niej.',
          'Serwis informacyjny z liczbami w tempie 150 słów/min, liczby o 20% wolniej.',
          'Pytanie „ile i kiedy?” — odpowiedź z pauzą psychologiczną przed kluczową liczbą.'] }
    ]
  },
  {
    stage: 5, title: 'Poziom dziennikarski', weeks: [11, 12],
    focus: 'Interpretacja tekstu (partytura), mowa spontaniczna pod presją, odwrócona piramida, mikrofon i kamera.',
    exercises: [
      { id: 'score_reading', title: 'Interpretacja z partyturą', minutes: 5, targets: ['monotony', 'uptalk', 'pitch_range'],
        levels: ['Gatunek „Serwis informacyjny” z Edytora Partytury: Przed/Po.',
          'Gatunek „Komentarz ekspercki” — intencja „przekonujesz”.',
          'Własny brief: zaproponuj partyturę, popraw ręcznie, nagraj Przed/Po.'] },
      { id: 'pressure_answers', title: 'Odpowiedzi pod presją', minutes: 4, targets: ['pressure_pace', 'pressure_short', 'hesitations'],
        levels: ['Pytanie trudne, 30 s na odpowiedź: odpowiedź → uzasadnienie → następny krok.',
          'To samo w 20 s, z oddechem i 1 s pauzy przed startem.',
          'Seria 3 pytań bez przygotowania; tempo nie rośnie o więcej niż 10%.'] },
      { id: 'inverted_pyramid', title: 'Odwrócona piramida + kamera', minutes: 4, targets: ['pace_slow', 'pressure_short', 'recording_quality'],
        levels: ['Najważniejsza informacja w pierwszym zdaniu, szczegóły potem — 45 s do kamery.',
          'To samo z kontaktem wzrokowym z obiektywem i uśmiechem słyszalnym w głosie.',
          'Nagranie 60 s „na wizji” po checkliście stanowiska — oceń Przed/Po.'] }
    ]
  }
]);

export const EIGHT_STEP_LESSON = Object.freeze([
  'Rozmowa wstępna: cel spotkania i samopoczucie głosu (1 min)',
  'Rozgrzewka: oddech + rozluźnienie (3 min)',
  'Próba diagnostyczna: krótkie nagranie na start (1 min)',
  'Omówienie priorytetu z Mapy głosu (1 min)',
  'Ćwiczenie naprawcze etapu (4 min)',
  'Transfer: to samo na tekście biznesowym lub odpowiedzi na pytanie (3 min)',
  'Nagranie porównawcze Po i odsłuch Przed/Po (2 min)',
  'Podsumowanie i zadanie na jutro (1 min)'
]);

export const STATION_CHECKLIST = Object.freeze([
  { id: 'mic_distance', group: 'Mikrofon', text: 'Odległość od mikrofonu ok. 15 cm (szerokość dłoni z kciukiem).' },
  { id: 'mic_off_axis', group: 'Mikrofon', text: 'Mikrofon lekko obok osi ust — spółgłoski p/b nie „pykają”.' },
  { id: 'proximity_effect', group: 'Mikrofon', text: 'Nie za blisko kapsuły: brak nadmiaru basu (efekt zbliżeniowy).' },
  { id: 'room_quiet', group: 'Mikrofon', text: 'Ciche pomieszczenie, wyłączone powiadomienia, brak echa.' },
  { id: 'camera_eye_level', group: 'Kamera', text: 'Kamera na wysokości oczu, obiektyw jako „rozmówca”.' },
  { id: 'eye_contact', group: 'Kamera', text: 'Kontakt wzrokowy z obiektywem przy kluczowych tezach.' },
  { id: 'smile_voice', group: 'Kamera', text: 'Mimika spójna z treścią — uśmiech słychać w głosie.' },
  { id: 'posture', group: 'Ciało', text: 'Postawa bez zapadania przepony: plecy proste, barki luźne, stopy na podłodze.' },
  { id: 'water_breath', group: 'Ciało', text: 'Woda pod ręką; 3 spokojne oddechy dolnożebrowe przed startem.' }
]);
const CHECKLIST_IDS = new Set(STATION_CHECKLIST.map(c => c.id));

const toDate = (v) => (v instanceof Date ? v : new Date(v));

export function stageForWeek(week) {
  return PROGRAM_STAGES.find(s => week >= s.weeks[0] && week <= s.weeks[1]) || PROGRAM_STAGES[PROGRAM_STAGES.length - 1];
}

/** Current week (1–12) honouring manual progression adjustments (weekShift), plus the day within it. */
export function computeProgramPosition(state, now = new Date()) {
  if (!state?.startedAtUtc) return null;
  const days = Math.floor((toDate(now).getTime() - Date.parse(state.startedAtUtc)) / DAY_MS);
  const rawWeek = Math.floor(Math.max(0, days) / 7) + 1 + (Number(state.weekShift) || 0);
  const week = Math.min(PROGRAM_WEEKS, Math.max(1, rawWeek));
  const stage = stageForWeek(week);
  return {
    week,
    dayOfWeek: (Math.max(0, days) % 7) + 1,
    stage: stage.stage,
    stageTitle: stage.title,
    stageFocus: stage.focus,
    finished: rawWeek > PROGRAM_WEEKS,
    progressPct: Math.round((Math.min(PROGRAM_WEEKS, Math.max(1, rawWeek)) / PROGRAM_WEEKS) * 100)
  };
}

export function createProgramState({ now = new Date(), week0BaselineId = null } = {}) {
  return {
    kind: 'VoiceProgramState',
    version: 1,
    startedAtUtc: toDate(now).toISOString(),
    weekShift: 0,
    week0BaselineId,
    sessions: [],
    checklist: null
  };
}

/** Manual progression: repeat the current week (-1) or move on (+1); clamped to the programme span. */
export function adjustProgram(state, delta, now = new Date()) {
  const step = Math.sign(Number(delta) || 0);
  if (!state?.startedAtUtc || !step) return state;
  const pos = computeProgramPosition(state, now);
  const target = Math.min(PROGRAM_WEEKS, Math.max(1, pos.week + step));
  return { ...state, weekShift: (Number(state.weekShift) || 0) + (target - pos.week) };
}

/**
 * Daily session: exactly 3 elements. The drill is the stage exercise that best matches the open
 * priorities of the latest voice map; the previous session's drill is skipped when another candidate
 * exists. Unverified practice sessions do not advance the exercise level.
 */
const HABIT_TO_TARGETS = Object.freeze({
  endings: ['ending_fade'],
  bluf: ['pressure_short', 'pressure_pace'],
  hedging: ['pressure_pace', 'hesitations'],
  anticadence: ['uptalk'],
  tempo_fast: ['pace_fast'],
  monotony: ['monotony', 'pitch_range']
});

export function getExerciseCriteria(exerciseId) {
  for (const st of PROGRAM_STAGES) {
    const ex = st.exercises.find(e => e.id === exerciseId);
    if (ex) {
      return Array.isArray(ex.criteria) && ex.criteria.length
        ? ex.criteria
        : [{ metric: 'integratedLufs', operator: 'min', value: -24 }, { metric: 'integratedLufs', operator: 'max', value: -13 }, { metric: 'endingFadeCount', operator: 'max', value: 1 }];
    }
  }
  return null;
}

export function buildDailySession({ state, baseline = null, habit = null, reportPriorities = [], now = new Date() } = {}) {
  const pos = computeProgramPosition(state, now);
  if (!pos) return null;
  const stage = PROGRAM_STAGES[pos.stage - 1];
  const priorities = Array.isArray(baseline?.priorities) ? baseline.priorities : [];
  const habitTargets = habit?.id && HABIT_TO_TARGETS[habit.id] ? HABIT_TO_TARGETS[habit.id] : [];
  const extraTargets = (Array.isArray(reportPriorities) ? reportPriorities : [])
    .flatMap(id => HABIT_TO_TARGETS[id] || [id])
    .filter(Boolean);
  const priorityIds = [...new Set([...habitTargets, ...extraTargets, ...priorities.map(p => p.id)])];
  const sessions = Array.isArray(state.sessions) ? state.sessions : [];
  // Only the previous drill is skipped: the priority drill comes back every other session at a rising
  // level, while the stage's other drills fill the gaps (no back-to-back repetition).
  const recent = new Set(sessions.slice(-1).map(s => s.exerciseId));
  const doneCount = (id) => sessions.filter(s => s.exerciseId === id).length;
  const passedCount = (id) => sessions.filter(s => s.exerciseId === id
    && s.evaluation?.status === 'passed' && s.evaluation?.source === 'validated_metrics').length;
  const score = (ex) => ex.targets.reduce((a, t) => {
    const idx = priorityIds.indexOf(t);
    return a + (idx < 0 ? 0 : Math.max(1, 12 - idx));
  }, 0);
  const ranked = stage.exercises
    .map((ex, i) => ({ ex, i, s: score(ex), n: doneCount(ex.id) }))
    .sort((a, b) => (b.s - a.s) || (a.n - b.n) || (a.i - b.i));
  const fresh = ranked.filter(r => !recent.has(r.ex.id));
  const pick = (fresh.length ? fresh : ranked)[0];
  const ex = pick.ex;
  const level = Math.min(ex.levels.length, 1 + Math.floor(passedCount(ex.id) / 2));
  const matched = priorities.find(p => ex.targets.includes(p.id))
    || (habitTargets.some(t => ex.targets.includes(t)) ? { id: habit.id, text: habit.text } : null);
  const diagnosis = matched || priorities[0] || null;
  const minutes = 2 + ex.minutes + 3;
  return {
    week: pos.week,
    stage: pos.stage,
    stageTitle: pos.stageTitle,
    totalMinutes: Math.min(15, Math.max(10, minutes + 2)),
    elements: [
      { kind: 'diagnosis', title: habit ? 'Nawyk z ostatnich spotkań' : 'Priorytet z Mapy głosu', minutes: 2,
        text: habit?.text || (diagnosis ? diagnosis.text : 'Brak Mapy głosu — zrób diagnozę startową (3 próby), aby dopasować ćwiczenia.'),
        priorityId: diagnosis?.id || null },
      { kind: 'drill', title: ex.title, minutes: ex.minutes, exerciseId: ex.id, level, levelCount: ex.levels.length,
        criteria: getExerciseCriteria(ex.id),
        text: (habit ? habit.text+" " : "")+ex.levels[level - 1], matchedPriority: matched?.id || null },
      { kind: 'comparison_take', title: 'Nagranie porównawcze', minutes: 3,
        text: `Nagraj 30–45 s Przed i Po ćwiczeniu „${ex.title}” (Training Center → nagranie) i odsłuchaj różnicę.` }
    ],
    personalised: Boolean(matched)
  };
}

export function recordProgramSession(state, { exerciseId, now = new Date(), criteria = null, measurements = null } = {}) {
  const pos = computeProgramPosition(state, now);
  if (!pos) throw Error('voice_program_not_started');
  const known = PROGRAM_STAGES.some(s => s.exercises.some(e => e.id === exerciseId));
  if (!known) throw Error('unknown_program_exercise');
  let evaluation = { status: 'not_evaluated', source: null };
  if (Array.isArray(criteria) && criteria.length > 0 && measurements && typeof measurements === 'object') {
    const res = evaluateTrainingCriteria(criteria, measurements);
    evaluation = {
      status: res.status,
      source: res.status === 'not_evaluated' ? null : 'validated_metrics',
      checks: res.checks
    };
  }
  const sessions = [...(state.sessions || []), { atUtc: toDate(now).toISOString(), week: pos.week, exerciseId,
    evaluation }].slice(-200);
  return { ...state, sessions };
}

export function recordStationChecklist(state, { checkedIds = [], now = new Date() } = {}) {
  const checked = [...new Set((Array.isArray(checkedIds) ? checkedIds : []).filter(id => CHECKLIST_IDS.has(id)))];
  return {
    ...(state || {}),
    checklist: {
      atUtc: toDate(now).toISOString(),
      checked,
      complete: checked.length === STATION_CHECKLIST.length,
      missing: STATION_CHECKLIST.filter(c => !checked.includes(c.id)).map(c => c.id)
    }
  };
}

/**
 * Checkpoints T4/T8/T12: due when the programme reached the week and no voice map was recorded since
 * that week started. Trend compares the week-0 voice map with the latest one (FF-251 comparison).
 */
export function buildProgramCheckpoints({ state, baselines = [], now = new Date() } = {}) {
  const pos = computeProgramPosition(state, now);
  if (!pos) return null;
  const started = Date.parse(state.startedAtUtc);
  const shiftMs = (Number(state.weekShift) || 0) * 7 * DAY_MS;
  const sorted = [...baselines].filter(b => b?.createdAtUtc).sort((a, b) => a.createdAtUtc.localeCompare(b.createdAtUtc));
  const week0 = (state.week0BaselineId && sorted.find(b => b.recordId === state.week0BaselineId))
    || [...sorted].reverse().find(b => Date.parse(b.createdAtUtc) <= started + DAY_MS)
    || sorted[0]
    || null;
  const checkpoints = CHECKPOINT_WEEKS.map((w) => {
    const weekStartMs = started - shiftMs + (w - 1) * 7 * DAY_MS;
    const taken = sorted.find(b => Date.parse(b.createdAtUtc) >= weekStartMs && b !== week0) || null;
    const reached = pos.week >= w;
    return {
      week: w,
      label: `T${w}`,
      reached,
      done: Boolean(taken),
      // Without a week-0 map there is nothing to compare with; the daily session asks for the diagnosis.
      due: reached && !taken && Boolean(week0),
      baselineCreatedAtUtc: taken?.createdAtUtc || null,
      comparison: taken && week0 ? compareVoiceBaselines(week0, taken) : null
    };
  });
  const latest = sorted[sorted.length - 1] || null;
  return {
    week0CreatedAtUtc: week0?.createdAtUtc || null,
    hasWeek0: Boolean(week0),
    checkpoints,
    dueCheckpoint: checkpoints.filter(c => c.due).pop() || null,
    trendVsWeek0: week0 && latest && latest !== week0 ? compareVoiceBaselines(week0, latest) : null
  };
}
