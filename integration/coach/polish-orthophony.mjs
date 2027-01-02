/**
 * FF-254 / REQ-VC28: Polish model articulation, orthophony and spoken inflection.
 *
 * Two evidence classes are kept strictly apart (REQ-VC19):
 *  - transcript-confirmable errors (włanczać, wziąść, tą+biernik, liczebniki, słowa-wytrychy) are detected
 *    locally from the user's own turns, always with the original quote and the corrected form;
 *  - errors audible only in audio (swallowed endings, nasal endings, merged s/sz/ś series) are NEVER inferred
 *    from spelling. Without audio the report says "brak danych akustycznych"; with audio only AI observations
 *    anchored to a word that really occurs in the transcript are kept, labelled as such.
 */
import { extractSpeakerTurnSpans } from './coach-report-engine.mjs';

const L = '\\p{L}';
const W = (body, flags = 'giu') => new RegExp(`(?<!${L})${body}(?!${L})`, flags);

const WORD_FIXES = Object.freeze({
  'wziąść': ['wziąć', 'lexical_form'],
  'zdjąść': ['zdjąć', 'lexical_form'],
  'przyjąść': ['przyjąć', 'lexical_form'],
  'podjąść': ['podjąć', 'lexical_form'],
  'czeba': ['trzeba', 'lexical_form'],
  'poszłem': ['poszedłem', 'inflection'],
  'wyszłem': ['wyszedłem', 'inflection'],
  'weszłem': ['wszedłem', 'inflection'],
  'przyszłem': ['przyszedłem', 'inflection'],
  'doszłem': ['doszedłem', 'inflection'],
  'poszłeś': ['poszedłeś', 'inflection'],
  'wyszłeś': ['wyszedłeś', 'inflection'],
  'przyszłeś': ['przyszedłeś', 'inflection']
});

const FEMININE_NOUNS = 'osoby|kobiety|firmy|godziny|minuty|strony|opcje|wersje|spółki|umowy|faktury|prezentacje|decyzje|propozycje|oferty|zmiany';
const ORDINAL_STEMS = 'pierwsz|drug|trzec|czwart|piąt|szóst|siódm|ósm|dziewiąt|dziesiąt|jedenast|dwunast|trzynast|czternast|piętnast|szesnast|siedemnast|osiemnast|dziewiętnast|dwudziest|trzydziest';

export const ORTHOPHONY_RULES = Object.freeze([
  {
    id: 'wlaczac',
    category: 'lexical_form',
    label: 'włanczać → włączać',
    re: W('((?:w|wy|prze|za|od)?)łancz(\\p{L}*)'),
    fix: m => `${m[1]}łącz${m[2]}`,
    rule: 'Transkrypcja wskazuje możliwą nienormatywną formę czasownika. Sprawdź nagranie: sam zapis nie potwierdza wymowy.'
  },
  {
    id: 'word_fix',
    category: null,
    label: 'forma normatywna',
    re: W(`(${Object.keys(WORD_FIXES).join('|')})`),
    fix: m => WORD_FIXES[m[1].toLowerCase()][0],
    categoryOf: m => WORD_FIXES[m[1].toLowerCase()][1],
    rule: 'Forma niezgodna z normą wzorcową polszczyzny (np. wziąć, trzeba, poszedłem).'
  },
  {
    id: 'te_ta',
    category: 'accusative',
    label: 'tą → tę (biernik)',
    re: W('(?<!\\bz\\s)tą\\s+(?!się(?!\\p{L})|cię(?!\\p{L})|mię(?!\\p{L})|idę(?!\\p{L})|jadę(?!\\p{L})|mogę(?!\\p{L})|muszę(?!\\p{L})|chcę(?!\\p{L})|będę(?!\\p{L})|zrobię(?!\\p{L})|wezmę(?!\\p{L}))(\\p{L}+ę)'),
    fix: m => `tę ${m[1]}`,
    rule: 'W bierniku liczby pojedynczej rodzaju żeńskiego: „tę książkę, tę ofertę” (forma „tą” to narzędnik: „z tą ofertą”).'
  },
  {
    id: 'poltora',
    category: 'numeral',
    label: 'półtorej/półtora',
    re: W('półtorej\\s+(roku|miesiąca|dnia|tygodnia|procenta|miliona|tysiąca|kwartału)'),
    fix: m => `półtora ${m[1]}`,
    rule: '„Półtora” łączy się z rzeczownikami męskimi i nijakimi (półtora roku), „półtorej” z żeńskimi (półtorej godziny).'
  },
  {
    id: 'poltorej',
    category: 'numeral',
    label: 'półtora/półtorej',
    re: W('półtora\\s+(godziny|minuty|sekundy|doby|strony|złotówki)'),
    fix: m => `półtorej ${m[1]}`,
    rule: '„Półtorej” stosujemy z rzeczownikami żeńskimi: półtorej godziny, półtorej strony.'
  },
  {
    id: 'dwie',
    category: 'numeral',
    label: 'dwa → dwie',
    re: W(`dwa\\s+(${FEMININE_NOUNS})`),
    fix: m => `dwie ${m[1]}`,
    rule: 'Z rzeczownikami żeńskimi liczebnik ma formę „dwie”: dwie osoby, dwie opcje.'
  },
  {
    id: 'obie',
    category: 'numeral',
    label: 'oba → obie',
    re: W(`oba\\s+(${FEMININE_NOUNS})`),
    fix: m => `obie ${m[1]}`,
    rule: 'Z rzeczownikami żeńskimi: „obie strony”, „obie wersje”.'
  },
  {
    id: 'year_ordinal',
    category: 'numeral',
    label: 'dwutysięczny dwudziesty → dwa tysiące dwudziesty',
    re: W(`dwutysięczn\\p{L}*\\s+((?:${ORDINAL_STEMS})\\p{L}*)`),
    fix: m => `dwa tysiące ${m[1]}`,
    rule: 'W liczebnikach porządkowych złożonych odmienia się tylko końcowe człony: „w dwa tysiące dwudziestym piątym roku”.'
  },
  {
    id: 'ilosc_liczba',
    category: 'lexical',
    label: 'ilość → liczba',
    re: W('(ilość|ilości|ilością)\\s+(osób|ludzi|pracowników|klientów|spotkań|projektów|zadań|uczestników|błędów)'),
    fix: m => `${{ 'ilość': 'liczba', 'ilości': 'liczby', 'ilością': 'liczbą' }[m[1].toLowerCase()]} ${m[2]}`,
    rule: '„Liczba” dla rzeczy policzalnych (liczba osób), „ilość” dla niepoliczalnych (ilość wody).'
  }
]);

export const BUZZWORDS = Object.freeze([
  { id: 'generalnie', re: W('generalnie'), label: 'generalnie' },
  { id: 'tak_naprawde', re: W('tak\\s+naprawdę'), label: 'tak naprawdę' },
  { id: 'jakby', re: W('(?:tak\\s+)?jakby'), label: 'jakby' },
  { id: 'w_zasadzie', re: W('w\\s+zasadzie'), label: 'w zasadzie' }
]);
export const BUZZWORD_HABIT_MIN_COUNT = 2;

export const AUDIO_ONLY_CATEGORIES = Object.freeze(['ending_swallowing', 'nasal_endings', 'sibilant_series_merge', 'consonant_cluster_reduction', 'vowel_reduction', 'lexical_stress']);
export const NO_ACOUSTIC_DATA_LABEL = 'brak danych akustycznych';

const SERIES = Object.freeze({
  hissing: { label: 's/z/c', re: /(?<![sc])[szc](?![zhi])|dz(?![iźż])/giu },
  hushing: { label: 'sz/ż/cz', re: /sz|ż|cz|rz|dż/giu },
  soft: { label: 'ś/ź/ć', re: /[śźć]|dź|(?:s|z|c)i/giu }
});
const HARD_CLUSTER_RE = /źdź|szcz|strz|wstrz|zgrz|chrz|pstr|bezwzgl|ść|źdź/iu;

function lineSnippet(text, index, len) {
  const start = Math.max(0, index - 50);
  const end = Math.min(text.length, index + len + 50);
  return `${start > 0 ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`;
}

function selectUserTurns(transcriptText, userSpeaker) {
  const turns = extractSpeakerTurnSpans(transcriptText).filter(t => String(t.text || '').trim());
  const who = String(userSpeaker || '').trim().toLowerCase();
  if (who) {
    const mine = turns.filter(t => String(t.speaker || '').toLowerCase().startsWith(who));
    if (mine.length) return { turns: mine, scope: 'user_turns' };
  }
  if (turns.length) return { turns, scope: 'all_turns' };
  const raw = String(transcriptText || '').trim();
  return { turns: raw ? [{ speaker: '', startMs: null, text: raw }] : [], scope: 'all_turns' };
}

export function detectSeries(word) {
  const w = String(word || '').toLowerCase();
  const tags = [];
  for (const [id, s] of Object.entries(SERIES)) {
    s.re.lastIndex = 0;
    if (s.re.test(w)) tags.push(id);
  }
  return tags;
}

/**
 * Words in the user's speech that are demanding for sibilant series or consonant clusters. This is a
 * practice hint from text, never an error report.
 */
export function findArticulationHotspots(turns, limit = 8) {
  const counts = new Map();
  for (const t of turns) {
    for (const m of String(t.text || '').matchAll(/\p{L}{4,}/gu)) {
      const word = m[0].toLowerCase();
      const series = detectSeries(word);
      const cluster = HARD_CLUSTER_RE.test(word);
      if (!cluster && series.length < 2) continue;
      const prev = counts.get(word) || { word, count: 0, series, cluster };
      prev.count += 1;
      counts.set(word, prev);
    }
  }
  return [...counts.values()]
    .sort((a, b) => (Number(b.cluster) - Number(a.cluster)) || (b.series.length - a.series.length) || (b.count - a.count))
    .slice(0, limit)
    .map(h => ({ ...h, confidence: 'text_only_hint' }));
}

function normalizeAudioObservations(aiAudioObservations, fullTextLower) {
  const out = [];
  for (const obs of Array.isArray(aiAudioObservations) ? aiAudioObservations : []) {
    const category = String(obs?.category || '');
    if (!AUDIO_ONLY_CATEGORIES.includes(category)) continue;
    const word = String(obs?.word || obs?.originalUtterance || '').trim();
    if (!word || !fullTextLower.includes(word.toLowerCase())) continue; // must be anchored in what was said
    out.push({
      category,
      word: word.slice(0, 80),
      timestampMs: Number.isFinite(Number(obs?.timestampMs)) ? Math.max(0, Math.round(Number(obs.timestampMs))) : null,
      note: String(obs?.note || '').slice(0, 300),
      confidence: obs?.phoneticComparison === true ? 'phonetic_comparison' : 'ai_observation'
    });
  }
  return out.slice(0, 12);
}

export function analyzePolishOrthophony({ transcriptText = '', userSpeaker = '', hasAudio = false, aiAudioObservations = [] } = {}) {
  const { turns, scope } = selectUserTurns(transcriptText, userSpeaker);
  const findings = [];
  const seen = new Set();
  for (const turn of turns) {
    const text = String(turn.text || '');
    for (const rule of ORTHOPHONY_RULES) {
      rule.re.lastIndex = 0;
      for (const m of text.matchAll(rule.re)) {
        const wrong = m[0];
        const corrected = rule.fix(m);
        if (corrected.toLowerCase() === wrong.toLowerCase()) continue;
        const key = `${rule.id}:${wrong.toLowerCase()}:${turn.startMs}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const snippet = lineSnippet(text, m.index, wrong.length);
        findings.push({
          id: rule.id,
          category: rule.categoryOf ? rule.categoryOf(m) : rule.category,
          label: rule.id === 'word_fix' ? `${wrong.toLowerCase()} → ${corrected}` : rule.label,
          timestampMs: turn.startMs ?? null,
          speaker: turn.speaker || null,
          originalUtterance: snippet,
          wrongForm: wrong,
          correctedForm: corrected,
          correctedUtterance: snippet.replace(wrong, corrected),
          rule: rule.rule,
          evidence: 'transcript',
          confidence: 'text_rule'
        });
      }
    }
  }

  const buzzwords = [];
  for (const bw of BUZZWORDS) {
    let count = 0;
    let first = null;
    for (const turn of turns) {
      const text = String(turn.text || '');
      bw.re.lastIndex = 0;
      for (const m of text.matchAll(bw.re)) {
        count += 1;
        if (!first) first = { timestampMs: turn.startMs ?? null, originalUtterance: lineSnippet(text, m.index, m[0].length) };
      }
    }
    if (count >= BUZZWORD_HABIT_MIN_COUNT) {
      buzzwords.push({
        id: bw.id,
        word: bw.label,
        count,
        ...first,
        suggestion: `Zastąp „${bw.label}” krótką pauzą albo konkretem (liczbą, faktem, decyzją).`
      });
    }
  }

  const fullTextLower = turns.map(t => t.text).join(' ').toLowerCase();
  const acoustic = hasAudio
    ? {
        status: 'ai_observation_only',
        label: 'Obserwacje AI z nagrania (bez porównania fonetycznego) — traktuj jako wskazówkę do odsłuchu.',
        items: normalizeAudioObservations(aiAudioObservations, fullTextLower)
      }
    : {
        status: 'no_acoustic_data',
        label: NO_ACOUSTIC_DATA_LABEL,
        note: 'Połykanie końcówek, wymowa nosówek i zlewanie szeregów s/sz/ś wymagają nagrania audio — nie oceniamy ich z samej transkrypcji.',
        items: []
      };

  const hotspots = findArticulationHotspots(turns);
  const habits = deriveArticulationHabits({ findings, buzzwords, acoustic, hotspots });
  return {
    status: turns.length ? 'evaluated' : 'not_applicable',
    scope,
    findings: findings.slice(0, 30),
    buzzwords,
    acoustic,
    hotspots,
    habits,
    recommendedDrillIds: selectArticulationDrills(habits).map(d => d.id)
  };
}

export function deriveArticulationHabits({ findings = [], buzzwords = [], acoustic = { items: [] }, hotspots = [] } = {}) {
  const habits = new Set();
  for (const f of findings) {
    if (f.category === 'numeral') habits.add('numerals');
    else habits.add('normative_forms');
  }
  if (buzzwords.length) habits.add('buzzwords');
  for (const a of acoustic.items || []) {
    if (a.category === 'sibilant_series_merge') habits.add('sibilant_series');
    if (a.category === 'consonant_cluster_reduction') habits.add('clusters');
    if (a.category === 'ending_swallowing' || a.category === 'nasal_endings') habits.add('endings');
    if (a.category === 'nasal_endings') habits.add('nasal');
  }
  const seriesHits = { hissing: 0, hushing: 0, soft: 0 };
  for (const h of hotspots) {
    if (h.cluster) habits.add('clusters');
    for (const s of h.series) seriesHits[s] += h.count;
  }
  for (const [s, n] of Object.entries(seriesHits)) if (n >= 2) habits.add(`series_${s}`);
  return [...habits];
}

export const ARTICULATION_EXERCISES = Object.freeze([
  { id: 'gym_lips_pout_smile', group: 'gymnastics', area: 'wargi', title: 'Dzióbek – uśmiech', minutes: 1, targets: ['endings', 'series_hushing', 'series_soft'],
    instructions: 'Wysuń wargi w dzióbek, potem szeroki uśmiech bez napinania szyi. 10 powtórzeń, rytmicznie.' },
  { id: 'gym_lips_trill', group: 'gymnastics', area: 'wargi', title: 'Parskanie „brrr”', minutes: 1, targets: ['endings'],
    instructions: 'Rozluźnione wargi wibrują na wydechu „brrr” przez 5–8 s; 4 serie, możesz płynnie zmieniać wysokość tonu.' },
  { id: 'gym_tongue_sweep', group: 'gymnastics', area: 'język', title: 'Język po przedsionku', minutes: 1, targets: ['clusters', 'series_hissing'],
    instructions: 'Przy zamkniętych ustach obrysuj językiem dziąsła po wewnętrznej stronie warg: 5 okrążeń w każdą stronę.' },
  { id: 'gym_tongue_ridge', group: 'gymnastics', area: 'język', title: 'Czubek języka do wałka dziąsłowego', minutes: 1, targets: ['series_hushing', 'sibilant_series'],
    instructions: 'Szybko dotykaj czubkiem języka wałka za górnymi zębami: „t-d-t-d”, potem „sz-cz-sz-cz” — 3 serie po 10.' },
  { id: 'gym_jaw_drop', group: 'gymnastics', area: 'żuchwa', title: 'Swobodna żuchwa „ja-ja-ja”', minutes: 1, targets: ['endings', 'clusters'],
    instructions: 'Opuszczaj żuchwę bez wysuwania do przodu, mówiąc „ja-je-ji-jo-ju” — 5 razy wolno, 5 razy szybciej.' },
  { id: 'gym_jaw_chew', group: 'gymnastics', area: 'żuchwa', title: 'Żucie z mruczeniem', minutes: 1, targets: ['endings'],
    instructions: 'Wykonuj ruchy żucia z luźnymi ustami i mrucz „mmm” — 30 s, rozluźnia żuchwę przed mówieniem.' },
  { id: 'gym_soft_palate', group: 'gymnastics', area: 'podniebienie miękkie', title: 'Ziewanie i „ka-ga-nga”', minutes: 1, targets: ['endings', 'nasal'],
    instructions: 'Ziewnij z otwartym gardłem, potem wyraźnie: „ka-ga-nga, ke-ge-nge” — czuj pracę podniebienia miękkiego.' },
  { id: 'tw_hissing', group: 'twister', area: 's/z/c', title: 'Szereg syczący s/z/c', minutes: 2, targets: ['series_hissing', 'sibilant_series'],
    instructions: 'Wolno, z czubkiem języka za dolnymi zębami, potem w tempie rozmowy.',
    text: 'Cezary sam zasłał sofę zestawem cytrynowych poduszek. Cesarz cyzelował cenne cacka.' },
  { id: 'tw_hushing', group: 'twister', area: 'sz/ż/cz', title: 'Szereg szumiący sz/ż/cz', minutes: 2, targets: ['series_hushing', 'sibilant_series'],
    instructions: 'Lekko zaokrąglone wargi, czubek języka uniesiony. Najpierw sylabami, potem płynnie.',
    text: 'Żółte żaby żwawo żują szczaw w szuwarach. Czarny kot szybko czmychnął przez żywopłot.' },
  { id: 'tw_soft', group: 'twister', area: 'ś/ź/ć', title: 'Szereg ciszący ś/ź/ć', minutes: 2, targets: ['series_soft', 'sibilant_series'],
    instructions: 'Środek języka uniesiony do podniebienia, wargi w uśmiechu.',
    text: 'Ćwierć świeżych śliwek leży na ścieżce. Ziewająca źrebna klacz śni o ciepłej stajni.' },
  { id: 'tw_contrast', group: 'twister', area: 's / sz / ś', title: 'Kontrast trzech szeregów', minutes: 2, targets: ['sibilant_series', 'series_hissing', 'series_hushing', 'series_soft'],
    instructions: 'Wyraźnie rozróżnij trzy szeregi; nagraj A/B i posłuchaj, czy „s”, „sz” i „ś” brzmią inaczej.',
    text: 'Sasza szuka szyszek, a Sasia sieje siano. Kasa, kasza, Kasia.' },
  { id: 'tw_clusters', group: 'twister', area: 'grupy spółgłoskowe', title: 'Trudne zbitki', minutes: 2, targets: ['clusters'],
    instructions: 'Każde słowo 3 razy wolno, potem całe zdanie w tempie rozmowy — bez gubienia spółgłosek.',
    text: 'Źdźbło, bezwzględny, przestrzeń, wstrząs. Wstrząśnięty pstrąg przestraszył bezwzględnego strażnika.' },
  { id: 'tw_numbers', group: 'twister', area: 'liczby i daty', title: 'Liczby i daty', minutes: 2, targets: ['numerals'],
    instructions: 'Czytaj z pauzą przed każdą liczbą i pełną odmianą liczebników.',
    text: 'W dwa tysiące dwudziestym szóstym roku przychody wzrosły o czterdzieści siedem i pół procent; półtorej godziny, półtora roku, dwie osoby.' },
  { id: 'tw_dates', group: 'twister', area: 'liczby i daty', title: 'Daty i kwoty', minutes: 2, targets: ['numerals'],
    instructions: 'Wyraźnie domknij końcówki liczebników porządkowych.',
    text: 'Spotkanie dwudziestego trzeciego grudnia o piętnastej trzydzieści; budżet: trzysta czterdzieści pięć tysięcy sześćset złotych.' },
  { id: 'tw_endings', group: 'twister', area: 'końcówki i nosówki', title: 'Domykanie końcówek ą/ę', minutes: 2, targets: ['endings', 'nasal'],
    instructions: 'Nie połykaj końcówek: wyraźne „ą” na końcu, „ę” lekko osłabione, ale słyszalne.',
    text: 'Idą, mówią, robią. Robię, mówię, idę. Wezmę tę książkę i przyniosę ją jutro.' },
  { id: 'tw_normative', group: 'twister', area: 'formy wzorcowe', title: 'Formy wzorcowe', minutes: 2, targets: ['normative_forms'],
    instructions: 'Powiedz każde zdanie 3 razy, akcentując poprawną formę.',
    text: 'Włączam mikrofon. Trzeba wziąć tę ofertę. Poszedłem na spotkanie, a liczba osób wzrosła.' },
  { id: 'tw_pause_not_filler', group: 'twister', area: 'słowa-wytrychy', title: 'Pauza zamiast wytrycha', minutes: 2, targets: ['buzzwords'],
    instructions: 'Opowiedz 30 s o projekcie bez „generalnie / tak naprawdę / jakby / w zasadzie” — w ich miejscu zrób 1 s pauzy.' }
]);

const HABIT_PRIORITY = Object.freeze([
  'normative_forms', 'numerals', 'sibilant_series', 'endings', 'clusters', 'series_hushing', 'series_soft', 'series_hissing', 'buzzwords'
]);

/** One targeted drill per detected habit (in priority order), preceded by one warm-up gymnastics drill. */
export function selectArticulationDrills(habits = [], limit = 5) {
  const set = new Set(habits);
  if (!set.size) return [];
  const ordered = HABIT_PRIORITY.filter(h => set.has(h)).concat([...set].filter(h => !HABIT_PRIORITY.includes(h)));
  const coverage = ex => ex.targets.filter(t => set.has(t)).length;
  const picked = [];
  const gym = ARTICULATION_EXERCISES.filter(ex => ex.group === 'gymnastics' && coverage(ex) > 0)
    .sort((a, b) => coverage(b) - coverage(a));
  if (gym.length) picked.push(gym[0]);
  for (const habit of ordered) {
    if (picked.length >= limit) break;
    if (picked.some(ex => ex.group === 'twister' && ex.targets.includes(habit))) continue;
    const best = ARTICULATION_EXERCISES
      .filter(ex => ex.group === 'twister' && ex.targets.includes(habit) && !picked.includes(ex))
      .sort((a, b) => coverage(b) - coverage(a) || b.targets.length - a.targets.length)[0];
    if (best) picked.push(best);
  }
  return picked;
}

/** Training-planner cards linking detected habits to concrete drills (category "diction"). */
export function buildArticulationCards(orthophony, { limit = 3 } = {}) {
  if (!orthophony || orthophony.status !== 'evaluated') return [];
  const cards = [];
  for (const f of (orthophony.findings || []).slice(0, 2)) {
    cards.push({
      category: 'polish_language',
      estimatedMinutes: 2,
      prompt: `Forma wzorcowa: powiedz 3 razy na głos „${f.correctedUtterance}” (zamiast: „${f.wrongForm}”). ${f.rule}`,
      referenceAnswer: f.correctedForm
    });
  }
  for (const id of orthophony.recommendedDrillIds || []) {
    if (cards.length >= limit) break;
    const ex = ARTICULATION_EXERCISES.find(e => e.id === id);
    if (!ex) continue;
    cards.push({
      category: 'diction',
      estimatedMinutes: ex.minutes,
      prompt: `${ex.title} (${ex.area}): ${ex.instructions}${ex.text ? ` Tekst: ${ex.text}` : ''}`,
      referenceAnswer: null
    });
  }
  return cards.slice(0, limit);
}
