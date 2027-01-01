/**
 * FF-173 / FF-174 / FF-175 / FF-176 / FF-181:
 * Ephemeral RAM-only Notion Knowledge Index with incremental pageId sync,
 * fail-closed multi-client meeting resolution & isolation, PL/EN/FR hybrid retrieval
 * (lexical + concept synonyms + character trigrams + optional metered embeddings),
 * and source conflict detection. Zero disk writes of user notes.
 */

const DIACRITIC_MAP = Object.freeze({
  ą: 'a', ć: 'c', ę: 'e', ł: 'l', ń: 'n', ó: 'o', ś: 's', ź: 'z', ż: 'z',
  à: 'a', â: 'a', ä: 'a', ç: 'c', é: 'e', è: 'e', ê: 'e', ë: 'e', î: 'i', ï: 'i',
  ô: 'o', ö: 'o', ù: 'u', û: 'u', ü: 'u', ÿ: 'y', œ: 'oe', æ: 'ae'
});

const STOPWORDS = new Set([
  'i', 'a', 'o', 'u', 'w', 'z', 'na', 'do', 'po', 'od', 'za', 'nie', 'tak', 'czy', 'jak', 'co', 'to', 'jest', 'sa', 'są', 'byc', 'dla', 'oraz', 'lub', 'ale', 'ze', 'że', 'ten', 'ta', 'te', 'tym', 'tego', 'juz', 'już',
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were', 'have', 'has', 'not', 'but', 'what', 'when', 'which', 'about',
  'le', 'la', 'les', 'de', 'des', 'du', 'un', 'une', 'et', 'est', 'pour', 'dans', 'sur', 'pas', 'que', 'qui', 'avec'
]);

// Cross-lingual PL / EN / FR concept buckets so queries match across languages.
const CONCEPT_GROUPS = [
  ['decyzja', 'decyzje', 'ustalono', 'ustalenia', 'uzgodniono', 'zadecydowano', 'zaakceptowano', 'zatwierdzono', 'decision', 'decisions', 'decided', 'agreed', 'approved', 'validation'],
  ['termin', 'data', 'piatek', 'grudnia', 'grudzien', 'harmonogram', 'deadline', 'date', 'schedule', 'timeline', 'echeance', 'calendrier'],
  ['budzet', 'koszt', 'koszty', 'cena', 'ceny', 'cene', 'kwota', 'kwoty', 'wycena', 'budget', 'cost', 'costs', 'price', 'amount', 'cout', 'prix', 'montant'],
  ['wdrozenie', 'wdrozenia', 'preprodukcja', 'produkcja', 'uruchomienie', 'deployment', 'deploy', 'rollout', 'golive', 'release', 'deploiement', 'miseenproduction'],
  ['ryzyko', 'ryzyka', 'bloker', 'blokery', 'zagrozenie', 'uwaga', 'risk', 'risks', 'blocker', 'issue', 'concern', 'risque', 'risques', 'blocage'],
  ['zadanie', 'zadania', 'akcja', 'wlasciciel', 'kto', 'task', 'tasks', 'action', 'owner', 'assignee', 'tache', 'responsable'],
  ['portfel', 'portal', 'klient', 'kontrakt', 'umowa', 'aneks', 'client', 'customer', 'contract', 'addendum', 'portail', 'contrat', 'avenant'],
  ['test', 'testy', 'regresja', 'qa', 'weryfikacja', 'testing', 'regression', 'verification', 'qa']
];

const WORD_TO_CONCEPTS = new Map();
for (let cIdx = 0; cIdx < CONCEPT_GROUPS.length; cIdx++) {
  const cid = `_c${cIdx}`;
  for (const term of CONCEPT_GROUPS[cIdx]) {
    if (!WORD_TO_CONCEPTS.has(term)) WORD_TO_CONCEPTS.set(term, []);
    WORD_TO_CONCEPTS.get(term).push(cid);
  }
}

export function foldDiacritics(input) {
  return String(input ?? '').toLowerCase().replace(/[^\x00-\x7F]/g, ch => DIACRITIC_MAP[ch] || ch);
}

const LATEST_MEETING_RE = /\b(ostatni(?:e|m|ego)?\s+(?:spotkani\w*|rozmow\w*|call\w*|notatk\w*)|najnowsz(?:e|ym|ego)?\s+(?:spotkani\w*|rozmow\w*|notatk\w*)|kiedy\s+ostatnio|last\s+meeting|latest\s+(?:meeting|call|note|update)|most\s+recent\s+(?:meeting|call)|dernier\w*\s+(?:reunion|appel))\b/i;
const TIMELINE_RE = /\b(jak\s+zmienial\w*|historia\s+zmian|os\s+czasu|ewolucj\w*|timeline|how\s+did\s+.*\s+change|evolution|historique)\b/i;
const SYNTHESIS_RE = /\b(podsumuj|porownaj|wszystkie|przeglad|ryzyk\w*|sprzeczn\w*|konflikt\w*|brief|summarize|compare|all\s+decisions|risks|conflicts|synthese)\b/i;
const SIMPLE_FACT_RE = /\b(kiedy|jaka\s+kwot\w*|ile\s+koszt\w*|kto\s+odpowiad\w*|jaki\s+termin|jaki\s+budzet|when|what\s+price|who\s+owns|deadline|budget|quel\s+prix|quand)\b/i;

export function classifyNotionQueryComplexity(query) {
  const folded = foldDiacritics(String(query || '').trim());
  const isLatestMeetingQuery = LATEST_MEETING_RE.test(folded);
  const isTimelineQuery = TIMELINE_RE.test(folded);
  if (isTimelineQuery) {
    return Object.freeze({ kind: 'timeline', suggestedLimit: 6, maxCharsBudget: 3600, isLatestMeetingQuery, isTimelineQuery: true });
  }
  if (SYNTHESIS_RE.test(folded) && !isLatestMeetingQuery) {
    return Object.freeze({ kind: 'synthesis', suggestedLimit: 5, maxCharsBudget: 3200, isLatestMeetingQuery: false, isTimelineQuery: false });
  }
  if (isLatestMeetingQuery) {
    return Object.freeze({ kind: 'date_lookup', suggestedLimit: 3, maxCharsBudget: 1800, isLatestMeetingQuery: true, isTimelineQuery: false });
  }
  if (SIMPLE_FACT_RE.test(folded) || (folded.length > 0 && folded.length <= 65)) {
    return Object.freeze({ kind: 'simple_fact', suggestedLimit: 3, maxCharsBudget: 1800, isLatestMeetingQuery: false, isTimelineQuery: false });
  }
  return Object.freeze({ kind: 'synthesis', suggestedLimit: 5, maxCharsBudget: 3200, isLatestMeetingQuery: false, isTimelineQuery: false });
}

function parseExplicitMeetingDateMs(meetingDate) {
  const s = String(meetingDate || '').trim();
  if (!s) return 0;
  const iso = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) {
    const t = Date.parse(`${iso[1]}T12:00:00Z`);
    return Number.isFinite(t) ? t : 0;
  }
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : 0;
}

function stemPolishSimple(tok) {
  if (tok.length <= 4) return tok;
  return tok
    .replace(/(?:ami|ach|owi|iem|emu|ego|ych|imi|ej|om|ow|ów)$/, '')
    .replace(/(?:cia|cie|niu|nia|nie|ing|tion|ment)$/, '');
}

export function tokenizeText(text) {
  const folded = foldDiacritics(text);
  const raw = folded.match(/[a-z0-9][a-z0-9._-]{1,}/g) || [];
  const tokens = [];
  const concepts = new Set();
  for (const item of raw) {
    const clean = item.replace(/^[._-]+|[._-]+$/g, '');
    if (clean.length < 2 || STOPWORDS.has(clean)) continue;
    tokens.push(clean);
    const stem = stemPolishSimple(clean);
    if (stem !== clean && stem.length >= 3) tokens.push(stem);
    const cids = WORD_TO_CONCEPTS.get(clean) || WORD_TO_CONCEPTS.get(stem);
    if (cids) {
      for (const cid of cids) concepts.add(cid);
    }
  }
  for (const cid of concepts) tokens.push(cid);
  return tokens;
}

function buildTrigrams(text) {
  const s = ` ${foldDiacritics(text).replace(/[^a-z0-9]+/g, ' ').trim()} `;
  const set = new Set();
  if (s.length < 3) return set;
  for (let i = 0; i <= s.length - 3; i++) {
    set.add(s.slice(i, i + 3));
  }
  return set;
}

function jaccardSimilarity(setA, setB) {
  if (!setA.size || !setB.size) return 0;
  let inter = 0;
  const [small, large] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  for (const item of small) {
    if (large.has(item)) inter++;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

function extractFactsSignature(text) {
  const s = foldDiacritics(text);
  const dates = new Set(s.match(/\b\d{4}-\d{2}-\d{2}\b/g) || []);
  const amounts = new Set(
    (s.match(/\b\d[\d\s]{1,12}(?:pln|eur|usd|zl|zlotych|tys|mln|%)\b/g) || [])
      .map(x => x.replace(/\s+/g, ''))
  );
  return { dates, amounts };
}

export function detectConflicts(chunks) {
  const conflicts = [];
  if (!Array.isArray(chunks) || chunks.length < 2) return conflicts;
  for (let i = 0; i < chunks.length; i++) {
    for (let j = i + 1; j < chunks.length; j++) {
      const a = chunks[i];
      const b = chunks[j];
      if (!a || !b || a.pageId === b.pageId) continue;
      if (a.client && b.client && a.client.toLowerCase() !== b.client.toLowerCase()) continue;

      const textA = String(a.text ?? a.excerpt ?? '');
      const textB = String(b.text ?? b.excerpt ?? '');
      const sharedTerms = [];
      const setA = new Set(a._tokens || tokenizeText(textA));
      const setB = new Set(b._tokens || tokenizeText(textB));
      for (const tok of setA) {
        if (!tok.startsWith('_c') && setB.has(tok) && tok.length >= 3) sharedTerms.push(tok);
      }
      if (sharedTerms.length < 2) continue;

      const fa = extractFactsSignature(textA);
      const fb = extractFactsSignature(textB);
      const differingDates = fa.dates.size > 0 && fb.dates.size > 0 && ![...fa.dates].some(d => fb.dates.has(d));
      const differingAmounts = fa.amounts.size > 0 && fb.amounts.size > 0 && ![...fa.amounts].some(m => fb.amounts.has(m));
      const conflictingStatus = (a.evidenceKind === 'decision' && (b.evidenceKind === 'decision' || b.evidenceKind === 'unconfirmed')) &&
        (differingDates || differingAmounts || /\b(wczesniejsz\w*|zmiana|anulowan\w*|zamiast|przed zmian|replaced|superseded|conflict)\b/i.test(foldDiacritics(textA + ' ' + textB)));

      if (differingDates || differingAmounts || conflictingStatus) {
        conflicts.push(Object.freeze({
          topicHints: sharedTerms.slice(0, 4),
          reason: differingDates ? 'date_changed' : differingAmounts ? 'amount_changed' : 'status_conflict',
          newer: { pageId: a.pageId, title: a.title, meetingDate: a.meetingDate, url: a.url, evidenceKind: a.evidenceKind },
          older: { pageId: b.pageId, title: b.title, meetingDate: b.meetingDate, url: b.url, evidenceKind: b.evidenceKind }
        }));
      }
    }
  }
  return conflicts;
}

export function parseDocumentReference(rawQuery = '') {
  const q = String(rawQuery || '').trim();
  if (!q) return { type: 'none', docQuery: '', docs: [], sectionQuery: '', remainingQuery: '' };

  // Extract optional #section or #"Section Name"
  let sectionQuery = '';
  let working = q.replace(/#(?:"([^"]{1,80})"|([^\s,.;:?]{2,60}))/u, (_, quoted, bare) => {
    if (!sectionQuery) sectionQuery = String(quoted || bare || '').replace(/_/g, ' ').trim();
    return ' ';
  }).replace(/\s+/g, ' ').trim();

  // Extract all explicit @"Doc Title" or @Doc_Title mentions
  const mentions = [];
  const mentionRe = /@(?:"([^"]{1,120})"|([^\s,.;:?#]{2,80}))/gu;
  let m;
  while ((m = mentionRe.exec(working)) !== null) {
    const val = String(m[1] || m[2] || '').replace(/_/g, ' ').trim();
    if (val) mentions.push(val);
  }
  if (mentions.length >= 2) {
    const remaining = working.replace(mentionRe, ' ').replace(/\b(?:vs\.?|versus|porównaj|porownaj|różnice|roznice|między|miedzy|oraz|i|a)\b/giu, ' ').replace(/\s+/g, ' ').trim();
    return { type: 'compare', docQuery: mentions[0], docs: [mentions[0], mentions[1]], sectionQuery, remainingQuery: remaining };
  }
  if (mentions.length === 1) {
    const remaining = working.replace(mentionRe, ' ').replace(/\s+/g, ' ').trim();
    return { type: 'direct', docQuery: mentions[0], docs: [mentions[0]], sectionQuery, remainingQuery: remaining };
  }

  // Natural language PL/EN document reference: "w dokumencie XYZ jaki jest opis..." / "in document XYZ ..."
  const natQuoted = /(?:w\s+dokumencie|z\s+dokumentu|w\s+pliku|na\s+stronie|dokument|strona|in\s+document|from\s+document)\s+["„«]([^"”»]{2,120})["”»]/iu.exec(working);
  if (natQuoted) {
    const docQuery = natQuoted[1].trim();
    const remaining = working.replace(natQuoted[0], ' ').replace(/\s+/g, ' ').trim();
    return { type: 'direct', docQuery, docs: [docQuery], sectionQuery, remainingQuery: remaining };
  }
  const natBare = /(?:w\s+dokumencie|z\s+dokumentu|w\s+pliku|na\s+stronie|in\s+document|from\s+document)\s+([^\n?:,;]{2,80}?)(?=\s+(?:jaki|jakie|jaka|co\b|kiedy|kto|ile|gdzie|czy|podaj|poka[zż]|stre[sś][cć]|sprawd[zź]|opis\b|what|how|where|when|describe)\b|[?:,;]|$)/iu.exec(working);
  if (natBare) {
    const docQuery = natBare[1].trim();
    if (docQuery.length >= 2) {
      const remaining = working.replace(natBare[0], ' ').replace(/\s+/g, ' ').trim();
      return { type: 'direct', docQuery, docs: [docQuery], sectionQuery, remainingQuery: remaining };
    }
  }

  if (sectionQuery) {
    return { type: 'section_only', docQuery: '', docs: [], sectionQuery, remainingQuery: working };
  }
  return { type: 'none', docQuery: '', docs: [], sectionQuery: '', remainingQuery: q };
}

export function createNotionKnowledgeIndex({ now = () => Date.now() } = {}) {
  const notesById = new Map();
  let entries = []; // pre-tokenized chunk entries in RAM
  let indexVersion = 0;
  let lastSyncedAt = '';
  let lastStatus = 'idle';
  let lastErrorCode = '';
  let allowedSourceIds = new Set();

  function rebuildEntries() {
    const next = [];
    for (const note of notesById.values()) {
      for (const ch of note.chunks || []) {
        const searchBlob = `${note.title} ${note.client} ${note.project} ${(note.attendees || []).join(' ')} ${(note.keywords || []).join(' ')} ${ch.headingPath || ch.heading} ${ch.text}`;
        const tokens = tokenizeText(searchBlob);
        const tf = new Map();
        for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
        const normChunk = {
          ...ch,
          pageId: ch.pageId ?? note.pageId,
          sourceId: ch.sourceId ?? note.sourceId,
          sourceRole: ch.sourceRole ?? note.sourceRole ?? 'client_notes',
          title: ch.title ?? note.title,
          url: ch.url ?? note.url,
          client: ch.client ?? note.client,
          project: ch.project ?? note.project,
          headingPath: ch.headingPath ?? ch.heading ?? '',
          headingLevel: Number.isInteger(ch.headingLevel) ? ch.headingLevel : 0,
          meetingDate: ch.meetingDate ?? note.meetingDate,
          updatedAt: ch.updatedAt ?? note.updatedAt
        };
        next.push({
          chunk: normChunk,
          tf,
          tokenSet: new Set(tokens),
          trigrams: buildTrigrams(searchBlob),
          timestampMs: parseExplicitMeetingDateMs(normChunk.meetingDate) || Date.parse(normChunk.updatedAt || '') || 0
        });
      }
    }
    entries = next;
  }

  function applySync({ notes = [], unchangedPageIds = [], activeSourceIds = null, syncedAt = new Date(now()).toISOString() } = {}) {
    if (Array.isArray(activeSourceIds)) {
      allowedSourceIds = new Set(activeSourceIds.map(s => String(s).trim()).filter(Boolean));
    }
    const keepUnchanged = new Set(unchangedPageIds.map(s => String(s).trim()));
    const incomingIds = new Set(notes.map(n => n.pageId));

    for (const [pid, existing] of notesById.entries()) {
      const stillAllowedSource = allowedSourceIds.size === 0 || !existing.sourceId || allowedSourceIds.has(existing.sourceId);
      if (!stillAllowedSource || (!keepUnchanged.has(pid) && !incomingIds.has(pid))) {
        notesById.delete(pid);
      }
    }
    for (const note of notes) {
      if (!note?.pageId) continue;
      if (allowedSourceIds.size > 0 && note.sourceId && !allowedSourceIds.has(note.sourceId)) continue;
      notesById.set(note.pageId, note);
    }
    rebuildEntries();
    indexVersion++;
    lastSyncedAt = syncedAt;
    lastStatus = 'synced';
    lastErrorCode = '';
    return status();
  }

  function setAllowedSources(sourceIds = []) {
    allowedSourceIds = new Set(sourceIds.map(s => String(s).trim()).filter(Boolean));
    let removed = false;
    for (const [pid, note] of notesById.entries()) {
      if (allowedSourceIds.size > 0 && (!note.sourceId || !allowedSourceIds.has(note.sourceId))) {
        notesById.delete(pid);
        removed = true;
      }
    }
    if (removed) {
      rebuildEntries();
      indexVersion++;
    }
  }

  function invalidate(reasonCode = 'invalidated') {
    notesById.clear();
    entries = [];
    indexVersion++;
    lastStatus = 'invalidated';
    lastErrorCode = String(reasonCode || 'invalidated');
  }

  function listClients() {
    const clients = new Set();
    for (const note of notesById.values()) {
      if (note.sourceRole === 'knowledge_base') continue;
      if (note.client) clients.add(note.client);
    }
    return [...clients].sort((a, b) => a.localeCompare(b));
  }

  function hasKnowledgeBaseNotes() {
    for (const note of notesById.values()) {
      if (note.sourceRole === 'knowledge_base') return true;
    }
    return false;
  }

  function scoreTitleMatch(docQuery, noteTitle) {
    const qFold = foldDiacritics(docQuery).trim();
    const tFold = foldDiacritics(noteTitle).trim();
    if (!qFold || !tFold) return 0;
    if (tFold === qFold) return 100;
    if (tFold.startsWith(qFold)) return 82;
    if (tFold.includes(qFold)) return 68;
    const qToks = tokenizeText(qFold).filter(t => !t.startsWith('_c'));
    const tToks = new Set(tokenizeText(tFold).filter(t => !t.startsWith('_c')));
    if (qToks.length === 0) return 0;
    let hits = 0;
    for (const qt of qToks) {
      if (tToks.has(qt)) hits++;
      else {
        for (const tt of tToks) {
          if (tt.startsWith(qt) || (qt.length >= 4 && tt.includes(qt))) { hits += 0.8; break; }
        }
      }
    }
    const ratio = hits / qToks.length;
    if (ratio >= 0.99) return 58 + Math.min(10, qToks.length * 2);
    if (ratio >= 0.6 && hits >= 1) return Math.round(ratio * 45);
    return 0;
  }

  function matchSingleDocument(docQuery) {
    if (!docQuery) return { status: 'none', note: null, candidates: [] };
    const scored = [];
    for (const note of notesById.values()) {
      if (allowedSourceIds.size > 0 && note.sourceId && !allowedSourceIds.has(note.sourceId)) continue;
      const sc = scoreTitleMatch(docQuery, note.title);
      if (sc >= 30) scored.push({ note, score: sc });
    }
    if (scored.length === 0) return { status: 'none', note: null, candidates: [] };
    scored.sort((a, b) => b.score - a.score || parseExplicitMeetingDateMs(b.note.meetingDate) - parseExplicitMeetingDateMs(a.note.meetingDate));
    const top = scored[0];
    const second = scored[1];
    if (second && second.score >= top.score - 4 && (top.score < 100 || second.score === 100)) {
      return {
        status: 'ambiguous',
        note: null,
        candidates: scored.slice(0, 6).map(s => s.note.title),
        notes: scored.slice(0, 6).map(s => s.note)
      };
    }
    return { status: 'matched', note: top.note, score: top.score, candidates: [top.note.title] };
  }

  function resolveDirectDocument({ query = '' } = {}) {
    const parsed = parseDocumentReference(query);
    if (parsed.type === 'compare') {
      const mA = matchSingleDocument(parsed.docs[0]);
      const mB = matchSingleDocument(parsed.docs[1]);
      if (mA.status === 'matched' && mB.status === 'matched' && mA.note.pageId !== mB.note.pageId) {
        return {
          status: 'compare',
          notes: [mA.note, mB.note],
          sectionQuery: parsed.sectionQuery,
          remainingQuery: parsed.remainingQuery
        };
      }
      if (mA.status === 'ambiguous') return { status: 'ambiguous', candidates: mA.candidates, sectionQuery: parsed.sectionQuery, remainingQuery: parsed.remainingQuery };
      if (mB.status === 'ambiguous') return { status: 'ambiguous', candidates: mB.candidates, sectionQuery: parsed.sectionQuery, remainingQuery: parsed.remainingQuery };
      return { status: 'none', note: null, sectionQuery: parsed.sectionQuery, remainingQuery: parsed.remainingQuery };
    }
    if (parsed.type === 'direct') {
      const m = matchSingleDocument(parsed.docQuery);
      return { ...m, docQuery: parsed.docQuery, sectionQuery: parsed.sectionQuery, remainingQuery: parsed.remainingQuery };
    }
    return { status: 'none', note: null, docQuery: '', sectionQuery: parsed.sectionQuery, remainingQuery: parsed.remainingQuery };
  }

  function listDocumentTitles({ query = '', limit = 12, pinnedDocs = [] } = {}) {
    const maxItems = Number.isInteger(limit) ? Math.min(50, Math.max(1, limit)) : 12;
    const pinnedSet = new Set((Array.isArray(pinnedDocs) ? pinnedDocs : []).map(p => foldDiacritics(p).trim()).filter(Boolean));
    const qClean = String(query || '').trim();
    const arr = [];
    for (const n of notesById.values()) {
      if (allowedSourceIds.size > 0 && n.sourceId && !allowedSourceIds.has(n.sourceId)) continue;
      const isPinned = pinnedSet.has(foldDiacritics(n.title).trim()) || pinnedSet.has(String(n.pageId || '').toLowerCase());
      const score = qClean ? scoreTitleMatch(qClean, n.title) : (isPinned ? 90 : 50);
      if (qClean && score < 20) continue;
      arr.push({
        pageId: n.pageId,
        title: n.title,
        url: n.url,
        meetingDate: n.meetingDate || '',
        client: n.client || '',
        sourceRole: n.sourceRole || 'client_notes',
        pinned: isPinned,
        score: score + (isPinned ? 15 : 0),
        _dateMs: parseExplicitMeetingDateMs(n.meetingDate)
      });
    }
    arr.sort((a, b) => b.score - a.score || b._dateMs - a._dateMs || a.title.localeCompare(b.title));
    return arr.slice(0, maxItems).map(({ _dateMs, ...pub }) => Object.freeze(pub));
  }

  function getDocumentOutline({ pageId = '', title = '' } = {}) {
    let note = null;
    const cleanId = String(pageId || '').trim();
    if (cleanId && notesById.has(cleanId)) {
      note = notesById.get(cleanId);
    } else if (title) {
      const m = matchSingleDocument(title);
      if (m.status === 'matched') note = m.note;
    }
    if (!note) return Object.freeze({ ok: false, code: 'document_not_found', sections: Object.freeze([]) });
    const grouped = [];
    const byHeading = new Map();
    for (const ch of note.chunks || []) {
      const key = ch.headingPath || ch.heading || 'Overview';
      let sec = byHeading.get(key);
      if (!sec) {
        sec = {
          heading: ch.heading || 'Overview',
          headingPath: key,
          headingLevel: Number.isInteger(ch.headingLevel) ? ch.headingLevel : 0,
          evidenceKind: ch.evidenceKind || 'note',
          parts: []
        };
        byHeading.set(key, sec);
        grouped.push(sec);
      }
      if (ch.text) sec.parts.push(ch.text);
    }
    const sections = grouped.map(s => Object.freeze({
      heading: s.heading,
      headingPath: s.headingPath,
      headingLevel: s.headingLevel,
      evidenceKind: s.evidenceKind,
      text: s.parts.join('\n').slice(0, 2500)
    }));
    return Object.freeze({
      ok: true,
      pageId: note.pageId,
      title: note.title,
      url: note.url,
      meetingDate: note.meetingDate || '',
      client: note.client || '',
      sourceRole: note.sourceRole || 'client_notes',
      sections: Object.freeze(sections)
    });
  }

  function instantSectionLookup({ query = '', client = '', pinnedClient = '' } = {}) {
    const t0 = performance.now();
    const direct = resolveDirectDocument({ query });
    if (direct.status === 'ambiguous') {
      return Object.freeze({
        ok: true,
        status: 'ambiguous',
        candidates: Object.freeze(direct.candidates || []),
        retrievalMs: Number((performance.now() - t0).toFixed(3)),
        sections: Object.freeze([]),
        sources: Object.freeze([])
      });
    }
    let targetPageId = '';
    let sectionQuery = direct.sectionQuery || '';
    let searchQuery = direct.remainingQuery || query;
    if (direct.status === 'matched' && direct.note) {
      targetPageId = direct.note.pageId;
    }
    const effClient = String(client || pinnedClient || '').trim();
    const sr = search({
      query: searchQuery,
      client: targetPageId ? null : (effClient || null),
      pageIds: targetPageId ? [targetPageId] : null,
      sectionQuery,
      limit: 6,
      requireClientWhenTagged: !targetPageId && !hasKnowledgeBaseNotes(),
      onlyKnowledgeBase: !targetPageId && !effClient && hasKnowledgeBaseNotes() && listClients().length > 0
    });

    let bestItem = sr.items[0] || null;
    if (!bestItem && targetPageId) {
      const outline = getDocumentOutline({ pageId: targetPageId });
      if (outline.ok && outline.sections.length > 0) {
        const firstSec = outline.sections[0];
        return Object.freeze({
          ok: true,
          status: 'ready',
          mode: 'instant_no_llm',
          pageId: outline.pageId,
          title: outline.title,
          url: outline.url,
          meetingDate: outline.meetingDate,
          client: outline.client || null,
          heading: firstSec.headingPath || firstSec.heading,
          content: firstSec.text,
          outline: Object.freeze(outline.sections.map(s => s.headingPath || s.heading)),
          sources: Object.freeze([Object.freeze({
            pageId: outline.pageId,
            title: outline.title,
            url: outline.url,
            meetingDate: outline.meetingDate,
            evidenceKind: firstSec.evidenceKind,
            heading: firstSec.heading,
            excerpt: firstSec.text.slice(0, 320)
          })]),
          retrievalMs: Number((performance.now() - t0).toFixed(3))
        });
      }
    }
    if (!bestItem) {
      return Object.freeze({
        ok: true,
        status: 'no_matches',
        mode: 'instant_no_llm',
        retrievalMs: Number((performance.now() - t0).toFixed(3)),
        content: '',
        outline: Object.freeze([]),
        sources: Object.freeze([])
      });
    }
    const outline = getDocumentOutline({ pageId: bestItem.pageId });
    const targetHeadingKey = bestItem.headingPath || bestItem.heading || 'Overview';
    const matchedSection = outline.ok
      ? (outline.sections.find(s => (s.headingPath || s.heading) === targetHeadingKey) || outline.sections[0])
      : null;
    const fullText = matchedSection ? matchedSection.text : bestItem.excerpt;
    return Object.freeze({
      ok: true,
      status: 'ready',
      mode: 'instant_no_llm',
      pageId: bestItem.pageId,
      title: bestItem.title,
      url: bestItem.url,
      meetingDate: bestItem.meetingDate || '',
      client: bestItem.client || null,
      heading: targetHeadingKey,
      content: fullText,
      outline: Object.freeze(outline.ok ? outline.sections.map(s => s.headingPath || s.heading) : []),
      sources: Object.freeze([Object.freeze({
        pageId: bestItem.pageId,
        title: bestItem.title,
        url: bestItem.url,
        meetingDate: bestItem.meetingDate || '',
        evidenceKind: bestItem.evidenceKind || 'note',
        heading: bestItem.heading || '',
        excerpt: fullText.slice(0, 320)
      })]),
      retrievalMs: Number((performance.now() - t0).toFixed(3))
    });
  }

  function exportSnapshot() {
    return {
      notes: [...notesById.values()],
      lastSyncedAt,
      indexVersion
    };
  }

  function importSnapshot(snapshot = null) {
    if (!snapshot || !Array.isArray(snapshot.notes) || snapshot.notes.length === 0) return false;
    notesById.clear();
    for (const n of snapshot.notes) {
      if (!n?.pageId) continue;
      if (allowedSourceIds.size > 0 && n.sourceId && !allowedSourceIds.has(n.sourceId)) continue;
      notesById.set(n.pageId, n);
    }
    rebuildEntries();
    indexVersion++;
    lastSyncedAt = String(snapshot.lastSyncedAt || '');
    lastStatus = 'synced';
    lastErrorCode = '';
    return notesById.size > 0;
  }

  function listProjects(client = '') {
    const projects = new Set();
    const cNorm = String(client || '').trim().toLowerCase();
    for (const note of notesById.values()) {
      if (cNorm && note.client.toLowerCase() !== cNorm) continue;
      if (note.project) projects.add(note.project);
    }
    return [...projects].sort((a, b) => a.localeCompare(b));
  }

  function containsWords(haystack, phrase) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u').test(haystack);
  }

  function resolveMeetingContext({
    sessionId = '',
    meetingTitle = '',
    attendees = [],
    recentText = '',
    pinnedClient = ''
  } = {}) {
    const knownClients = listClients();
    if (pinnedClient) {
      const match = knownClients.find(c => c.toLowerCase() === String(pinnedClient).trim().toLowerCase());
      return {
        status: 'resolved',
        client: match || String(pinnedClient).trim(),
        confidence: 1,
        method: 'manual_pin',
        candidates: knownClients
      };
    }

    if (knownClients.length === 0) {
      return {
        status: notesById.size > 0 ? 'allowlist_untagged' : 'empty_index',
        client: null,
        confidence: 0,
        method: 'source_allowlist',
        candidates: []
      };
    }

    if (sessionId) {
      for (const note of notesById.values()) {
        if (note.firefliesViewUrl && note.firefliesViewUrl.includes(sessionId) && note.client) {
          return {
            status: 'resolved',
            client: note.client,
            confidence: 1,
            method: 'session_id',
            candidates: knownClients
          };
        }
      }
    }

    const haystack = foldDiacritics(`${meetingTitle} ${(attendees || []).join(' ')} ${recentText}`);
    const hayTokens = new Set(tokenizeText(haystack).filter(t => !t.startsWith('_c')));
    const scored = [];
    const namedClients = [];

    for (const cName of knownClients) {
      let score = 0;
      const cFold = foldDiacritics(cName);
      if (cFold && haystack.includes(cFold)) score += 6.0;
      if (cFold && containsWords(haystack, cFold)) namedClients.push(cName);

      const cTokens = tokenizeText(cName).filter(t => !t.startsWith('_c'));
      let matchedClientTokens = 0;
      for (const ct of cTokens) {
        if (hayTokens.has(ct)) matchedClientTokens++;
      }
      score += matchedClientTokens * 2.0;

      // Aggregate project, attendee & keyword evidence belonging strictly to this client.
      const projTerms = new Set();
      const attTerms = new Set();
      const projects = new Set();
      for (const note of notesById.values()) {
        if (note.client !== cName) continue;
        if (note.project) {
          projects.add(foldDiacritics(note.project));
          for (const pt of tokenizeText(note.project)) if (!pt.startsWith('_c')) projTerms.add(pt);
        }
        for (const att of note.attendees || []) {
          const aFold = foldDiacritics(att);
          if (aFold && aFold.length >= 3 && haystack.includes(aFold)) attTerms.add(aFold);
        }
      }
      // Each project counts once: a client must not win just because it has more notes.
      for (const pFold of projects) {
        if (pFold && containsWords(haystack, pFold)) score += 3.5;
      }
      for (const pt of projTerms) {
        if (hayTokens.has(pt)) score += 1.2;
      }
      score += Math.min(3, attTerms.size * 1.5);

      if (score > 0) scored.push({ client: cName, score });
    }

    scored.sort((a, b) => b.score - a.score);
    // Two clients called by name is always a question for the user, whatever else scores.
    if (namedClients.length > 1) {
      return { status: 'ambiguous', client: null, confidence: 0.45, method: 'ambiguous_candidates', candidates: namedClients };
    }
    if (scored.length === 0) {
      return {
        status: 'unmatched',
        client: null,
        confidence: 0,
        method: 'no_match_fail_closed',
        candidates: knownClients
      };
    }

    const top = scored[0];
    const second = scored[1];
    if (top.score < 2.0) {
      return {
        status: 'unmatched',
        client: null,
        confidence: top.score / 6,
        method: 'low_confidence',
        candidates: scored.map(s => s.client)
      };
    }
    if (second && second.score >= top.score * 0.6) {
      return {
        status: 'ambiguous',
        client: null,
        confidence: 0.45,
        method: 'ambiguous_candidates',
        candidates: scored.filter(s => s.score >= top.score * 0.5).map(s => s.client)
      };
    }
    return {
      status: 'resolved',
      client: top.client,
      confidence: Math.min(1, top.score / 8),
      method: 'context_match',
      candidates: [top.client]
    };
  }

  function search({
    query = '',
    recentText = '',
    client = null,
    project = '',
    mode = 'auto',
    limit = 5,
    dateFrom = '',
    dateTo = '',
    pageIds = null,
    sectionQuery = '',
    onlyKnowledgeBase = false,
    requireClientWhenTagged = true,
    excludeTaggedClients = false
  } = {}) {
    const t0 = performance.now();
    const maxItems = Number.isInteger(limit) ? Math.min(8, Math.max(1, limit)) : 5;
    const clientNorm = typeof client === 'string' && client.trim() ? client.trim().toLowerCase() : '';
    const projNorm = typeof project === 'string' && project.trim() ? project.trim().toLowerCase() : '';
    const pageIdSet = Array.isArray(pageIds) && pageIds.length > 0 ? new Set(pageIds.map(p => String(p).trim()).filter(Boolean)) : null;
    const sectionFold = foldDiacritics(sectionQuery).trim();
    const hasTaggedClients = listClients().length > 0;

    // REQ-N03 / REQ-N11: if tagged clients exist in the index and caller required tenant resolution
    // without resolving a client, fail closed with 0 results instead of global search.
    if (requireClientWhenTagged && hasTaggedClients && !clientNorm && !excludeTaggedClients && !pageIdSet && !onlyKnowledgeBase) {
      return {
        ok: true,
        blockedReason: 'client_not_resolved',
        indexVersion,
        resolvedClient: null,
        items: [],
        conflicts: [],
        retrievalMs: performance.now() - t0
      };
    }

    const combinedQuery = `${query} ${recentText}`.trim();
    const qClass = classifyNotionQueryComplexity(query || combinedQuery);
    const qTokens = tokenizeText(combinedQuery);
    const qUnique = [...new Set(qTokens)];
    const qTrigrams = buildTrigrams(combinedQuery);
    const qFolded = foldDiacritics(query).trim();
    const refTimeMs = now();

    const modePreferredKinds = new Set(
      mode === 'decisions' ? ['decision', 'unconfirmed']
        : mode === 'tasks' ? ['task']
        : mode === 'risks' ? ['unconfirmed', 'proposal', 'decision']
        : mode === 'reply' ? ['decision', 'task', 'note']
        : []
    );

    const scored = [];
    let missingMeetingDateCount = 0;
    const seenMissingPages = new Set();
    for (const item of entries) {
      const ch = item.chunk;
      if (allowedSourceIds.size > 0 && ch.sourceId && !allowedSourceIds.has(ch.sourceId)) continue;
      if (pageIdSet && !pageIdSet.has(ch.pageId)) continue;
      if (onlyKnowledgeBase && ch.sourceRole !== 'knowledge_base') continue;
      if (excludeTaggedClients && ch.client && ch.sourceRole !== 'knowledge_base') continue;
      if (clientNorm) {
        if (String(ch.client || '').trim().toLowerCase() !== clientNorm) continue;
      }
      if (projNorm) {
        if (String(ch.project || '').trim().toLowerCase() !== projNorm) continue;
      }
      if (dateFrom && ch.meetingDate && ch.meetingDate < dateFrom) continue;
      if (dateTo && ch.meetingDate && ch.meetingDate > dateTo) continue;

      const explicitDateMs = parseExplicitMeetingDateMs(ch.meetingDate);
      if (explicitDateMs === 0 && !seenMissingPages.has(ch.pageId)) {
        seenMissingPages.add(ch.pageId);
        missingMeetingDateCount++;
      }

      if ((qClass.isLatestMeetingQuery || (!combinedQuery && !sectionFold)) && !pageIdSet) {
        // Strict chronological ordering by explicit meetingDate DESC (never updatedAt).
        const hasDateBonus = explicitDateMs > 0 ? 100 : 0;
        const recScore = explicitDateMs > 0 ? (explicitDateMs / 1e13) : 0;
        scored.push({ item, explicitDateMs, score: 1 + hasDateBonus + recScore });
        continue;
      }

      let lexScore = 0;
      let directMatches = 0;
      for (const qt of qUnique) {
        const tfCount = item.tf.get(qt) || 0;
        if (tfCount > 0) {
          const isConcept = qt.startsWith('_c');
          lexScore += (isConcept ? 1.15 : 2.1) * (1 + Math.log1p(tfCount - 1));
          if (!isConcept) directMatches++;
        }
      }

      const triScore = jaccardSimilarity(qTrigrams, item.trigrams) * 4.5;
      let phraseBonus = 0;
      if (qFolded.length >= 4 && foldDiacritics(`${ch.title} ${ch.text}`).includes(qFolded)) {
        phraseBonus = 3.5;
      }

      // N-DOC-04: strong boost for #section / headingPath & table column key match
      let headingBoost = 0;
      const headFold = foldDiacritics(`${ch.headingPath || ''} ${ch.heading || ''}`).trim();
      if (sectionFold && headFold) {
        if (headFold === sectionFold) headingBoost += 8.0;
        else if (headFold.includes(sectionFold)) headingBoost += 6.0;
        else {
          const secToks = tokenizeText(sectionFold).filter(t => !t.startsWith('_c'));
          for (const st of secToks) {
            if (headFold.includes(st)) headingBoost += 3.0;
          }
        }
      } else if (headFold && qUnique.length > 0) {
        for (const qt of qUnique) {
          if (!qt.startsWith('_c') && headFold.includes(qt)) headingBoost += 1.6;
        }
      }
      // Boost table row key match (e.g. "Parametr: wartość | Opis: ...")
      if (ch.text && ch.text.includes(': ') && ch.text.includes(' | ')) {
        const textFold = foldDiacritics(ch.text);
        for (const qt of qUnique) {
          if (!qt.startsWith('_c') && textFold.includes(`${qt}:`)) headingBoost += 2.2;
        }
      }

      const rawMatch = lexScore + triScore + phraseBonus + headingBoost;
      if (!pageIdSet && rawMatch < 0.75 && directMatches === 0 && headingBoost === 0) continue;

      let kindBoost = 0;
      if (modePreferredKinds.size > 0 && modePreferredKinds.has(ch.evidenceKind)) kindBoost = 1.25;
      else if (ch.evidenceKind === 'decision') kindBoost = 0.4;

      const ageDays = explicitDateMs > 0 ? Math.max(0, (refTimeMs - explicitDateMs) / 86400000) : 30;
      const recencyBoost = 1 / (1 + ageDays / 21);

      const totalScore = rawMatch + kindBoost + recencyBoost * 0.75 + (pageIdSet ? 0.5 : 0);
      scored.push({ item, explicitDateMs, score: totalScore });
    }

    if (qClass.isLatestMeetingQuery) {
      scored.sort((a, b) => b.explicitDateMs - a.explicitDateMs || b.score - a.score);
    } else {
      scored.sort((a, b) => b.score - a.score || b.explicitDateMs - a.explicitDateMs);
    }

    // Keep diversity across distinct notes first unless a single note dominates strongly
    const selected = [];
    const perPageCounts = new Map();
    for (const candidate of scored) {
      if (selected.length >= maxItems) break;
      const pid = candidate.item.chunk.pageId;
      const prevCount = perPageCounts.get(pid) || 0;
      if (prevCount >= 2 && scored.length > maxItems) continue;
      perPageCounts.set(pid, prevCount + 1);
      selected.push({
        chunkId: candidate.item.chunk.chunkId,
        pageId: candidate.item.chunk.pageId,
        sourceId: candidate.item.chunk.sourceId,
        title: candidate.item.chunk.title,
        url: candidate.item.chunk.url,
        meetingDate: candidate.item.chunk.meetingDate,
        updatedAt: candidate.item.chunk.updatedAt,
        client: candidate.item.chunk.client,
        project: candidate.item.chunk.project,
        heading: candidate.item.chunk.heading,
        headingPath: candidate.item.chunk.headingPath || candidate.item.chunk.heading,
        evidenceKind: candidate.item.chunk.evidenceKind,
        excerpt: candidate.item.chunk.text,
        score: Number(candidate.score.toFixed(3)),
        _tokens: [...candidate.item.tokenSet]
      });
    }

    const conflicts = detectConflicts(selected);
    const items = selected.map(({ _tokens, ...pub }) => Object.freeze(pub));

    return {
      ok: true,
      blockedReason: null,
      indexVersion,
      resolvedClient: clientNorm ? items[0]?.client || client : null,
      queryComplexity: qClass.kind,
      chronologicalMode: qClass.isLatestMeetingQuery,
      missingMeetingDateCount,
      items,
      conflicts,
      retrievalMs: Number((performance.now() - t0).toFixed(3))
    };
  }

  function buildDecisionTimeline({ client = '', topicQuery = '', limit = 6 } = {}) {
    const cNorm = String(client || '').trim().toLowerCase();
    if (!cNorm) {
      return Object.freeze({ ok: false, reason: 'client_required', entries: Object.freeze([]), undatedEntries: Object.freeze([]) });
    }
    const maxItems = Number.isInteger(limit) ? Math.min(12, Math.max(1, limit)) : 6;
    const qTokens = topicQuery ? [...new Set(tokenizeText(topicQuery))] : [];
    const dated = [];
    const undated = [];
    for (const item of entries) {
      const ch = item.chunk;
      if (allowedSourceIds.size > 0 && ch.sourceId && !allowedSourceIds.has(ch.sourceId)) continue;
      if (String(ch.client || '').trim().toLowerCase() !== cNorm) continue;
      if (qTokens.length > 0) {
        let hits = 0;
        for (const qt of qTokens) {
          if ((item.tf.get(qt) || 0) > 0) hits++;
        }
        if (hits === 0) continue;
      }
      const explicitDateMs = parseExplicitMeetingDateMs(ch.meetingDate);
      const stage = ch.evidenceKind === 'decision' ? 'decyzja'
        : (ch.evidenceKind === 'proposal' ? 'propozycja'
          : (ch.evidenceKind === 'unconfirmed' ? 'niepotwierdzone' : 'notatka'));
      const rec = {
        pageId: ch.pageId,
        title: ch.title,
        url: ch.url,
        meetingDate: ch.meetingDate || null,
        hasExplicitMeetingDate: explicitDateMs > 0,
        updatedAt: ch.updatedAt || null,
        evidenceKind: ch.evidenceKind,
        stage,
        excerpt: ch.text,
        _ms: explicitDateMs
      };
      if (explicitDateMs > 0) dated.push(rec);
      else undated.push(rec);
    }
    dated.sort((a, b) => a._ms - b._ms);
    const trimmedDated = dated.slice(-maxItems).map(({ _ms, ...pub }, idx) => Object.freeze({ ref: `N${idx + 1}`, ...pub }));
    const trimmedUndated = undated.slice(0, 3).map(({ _ms, ...pub }) => Object.freeze(pub));
    return Object.freeze({
      ok: true,
      client,
      topicQuery,
      indexVersion,
      entries: Object.freeze(trimmedDated),
      undatedEntries: Object.freeze(trimmedUndated)
    });
  }

  function status() {
    return Object.freeze({
      state: lastStatus,
      indexVersion,
      noteCount: notesById.size,
      chunkCount: entries.length,
      clients: listClients(),
      lastSyncedAt,
      errorCode: lastErrorCode || null
    });
  }

  function listNotesSummary({ client = '', limit = 50 } = {}) {
    const cNorm = String(client || '').trim().toLowerCase();
    const arr = [];
    for (const n of notesById.values()) {
      if (cNorm && n.client.toLowerCase() !== cNorm) continue;
      arr.push({
        pageId: n.pageId,
        title: n.title,
        url: n.url,
        meetingDate: n.meetingDate,
        updatedAt: n.updatedAt,
        client: n.client,
        project: n.project,
        chunkCount: (n.chunks || []).length
      });
    }
    arr.sort((a, b) => {
      const am = parseExplicitMeetingDateMs(a.meetingDate);
      const bm = parseExplicitMeetingDateMs(b.meetingDate);
      if (am !== bm) return bm - am;
      return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
    });
    return arr.slice(0, limit);
  }

    return {
      applySync,
      setAllowedSources,
      invalidate,
      clear: () => invalidate('cleared'),
      buildDecisionTimeline,
      resolveDirectDocument,
      listDocumentTitles,
      getDocumentOutline,
      instantSectionLookup,
      hasKnowledgeBaseNotes,
      exportSnapshot,
      importSnapshot,
      hasUntaggedNotes: () => {
        for (const n of notesById.values()) {
          if (!n.client) return true;
        }
        return false;
      },
      listClients,
      listProjects,
      projectNotes(client,project,{calendar=false}={}){
        if(!client||(!calendar&&!project)||lastStatus!=='synced')return [];
        return [...notesById.values()].filter(n=>n.client===client&&n.project&&(calendar||n.project===project))
          .map(({pageId,meetingDate,startAt,url,client,project,chunks})=>({pageId,meetingDate,startAt,url,client,project,
            chunks:calendar?[]:(chunks||[]).map(({text,reviewLines})=>({text:reviewLines||text}))}));
      },
      listNotesSummary,
      resolveMeetingContext,
      search,
      status
    };
}
