/**
 * FF-179 (REQ-N10): Client-isolated Pre-Meeting Brief builder over Notion index & Calendar archive.
 * Guarantees zero cross-client leakage, traceable Notion links, and explicit missing-field markers.
 */
import { createHash } from 'node:crypto';
import { isSafeNotionUrl } from './notion-privacy.mjs';

function cleanText(raw, maxLen = 500) {
  return String(raw ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function fold(text) {
  return cleanText(text, 800)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
}

function lineKey(text) {
  const normalized = fold(text).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  return createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

function normalizeOwnerAndDeadline(line) {
  let owner = '';
  let deadline = '';

  const ownerMatch = /(?:owner|właściciel|wlasciciel|odpowiedzialny|assigned)\s*[:=]\s*([A-ZŁŚŻŹĆŃ][\p{L}.' -]{1,36})/iu.exec(line)
    || /\[([^\]|]{2,32})\]/.exec(line)
    || /@([\p{L}][\p{L}._-]{1,28})/u.exec(line);
  if (ownerMatch) {
    const candidate = cleanText(ownerMatch[1], 40);
    if (candidate && !/^(?:todo|open|tbd|n\/a|brak|nieznany|unassigned|do potwierdzenia)$/i.test(candidate)) {
      owner = candidate;
    }
  }

  const isoMatch = /\b(20\d{2}-\d{2}-\d{2})\b/.exec(line);
  const plDateMatch = /\b(\d{1,2}\.\d{2}\.20\d{2}|\d{1,2}\s+(?:stycznia|lutego|marca|kwietnia|maja|czerwca|lipca|sierpnia|września|października|listopada|grudnia))\b/iu.exec(line);
  const enDateMatch = /\b((?:by|before|due)\s+(?:Monday|Tuesday|Wednesday|Thursday|Friday|EOD|EOW|[A-Z][a-z]{2,8}\s+\d{1,2}))\b/iu.exec(line);
  if (isoMatch) deadline = isoMatch[1];
  else if (plDateMatch) deadline = cleanText(plDateMatch[1], 36);
  else if (enDateMatch) deadline = cleanText(enDateMatch[1], 36);

  return {
    owner,
    deadline,
    ownerMissing: !owner,
    deadlineMissing: !deadline
  };
}

function toSafeSource(rec) {
  const url = typeof rec?.url === 'string' && isSafeNotionUrl(rec.url)
    ? rec.url
    : (typeof rec?.notionUrl === 'string' && isSafeNotionUrl(rec.notionUrl) ? rec.notionUrl : '');
  return {
    title: cleanText(rec?.title || 'Notatka Notion', 100) || 'Notatka Notion',
    url,
    dateIso: cleanText(rec?.meetingDate || rec?.start || rec?.updatedAt || '', 32).slice(0, 10)
  };
}

function classifyBriefLine(line, headingHint = '', kindHint = '') {
  const trimmed = cleanText(line, 400);
  if (!trimmed || trimmed.length < 4) return null;
  if (/^-\s*\[[xX]\]/.test(trimmed)) return null; // Completed tasks are not open commitments.

  const h = fold(headingHint);
  const k = fold(kindHint);
  const f = fold(trimmed);
  const wb = '(?<![a-z0-9_])';
  const we = '(?![a-z0-9_])';

  if (trimmed.endsWith('?') || new RegExp(`${wb}(?:pytanie|question|open question|do wyjasnienia|to clarify)[:\\s]`, 'i').test(f) || /question|pytan/.test(h)) {
    return 'question';
  }
  if (/risk|ryzy|bloker|blocker|zagroz/.test(k) || /risk|ryzy|bloker|blocker/.test(h) || new RegExp(`${wb}(?:ryzyk\\w*|bloker\\w*|opoznien\\w*|eskalac\\w*|blocker\\w*|risk\\w*|delay\\w*|scope creep|sla)${we}`, 'i').test(f)) {
    return 'risk';
  }
  if (/decision|decyzj|ustalen/.test(k) || /decyz|ustalen|decision/.test(h) || new RegExp(`${wb}(?:ustal\\w*|decyz\\w*|zatwierdz\\w*|uzgodn\\w*|decided|agreed|approved|confirmed)${we}`, 'i').test(f)) {
    return 'decision';
  }
  if (/task|zadan|action|zobowiaz/.test(k) || /task|zadan|action|zobowiaz/.test(h) || /^-\s*\[\s\]\s+/.test(trimmed) || new RegExp(`${wb}(?:todo|action item|przygotow\\w*|wysl\\w*|sprawdz\\w*|dostarcz\\w*|owner|deadline|termin\\w*)${we}`, 'i').test(f)) {
    return 'commitment';
  }
  return null;
}

export function normalizeBriefRecords({ snippets = [], calendarDetails = [] } = {}) {
  const out = [];
  for (const s of Array.isArray(snippets) ? snippets : []) {
    if (!s || typeof s !== 'object') continue;
    const text = String(s.excerpt ?? s.text ?? '').trim();
    if (!text) continue;
    out.push({
      client: cleanText(s.client, 80),
      project: cleanText(s.project, 80),
      title: cleanText(s.title, 100),
      url: typeof s.url === 'string' && isSafeNotionUrl(s.url) ? s.url : '',
      dateIso: cleanText(s.meetingDate || s.updatedAt || '', 32).slice(0, 10),
      heading: cleanText(s.heading, 80),
      kind: cleanText(s.evidenceKind, 32),
      text
    });
  }
  for (const d of Array.isArray(calendarDetails) ? calendarDetails : []) {
    if (!d || typeof d !== 'object') continue;
    const sections = [
      { heading: 'Decyzje', kind: 'decisions', text: d.decisions || '' },
      { heading: 'Zadania', kind: 'tasks', text: d.tasks || '' },
      { heading: 'Podsumowanie', kind: 'summary', text: d.summary || '' },
      { heading: 'Notatki', kind: 'notes', text: d.notes || '' }
    ];
    for (const sec of sections) {
      if (!String(sec.text).trim()) continue;
      out.push({
        client: cleanText(d.client, 80),
        project: cleanText(d.project, 80),
        title: cleanText(d.title, 100),
        url: typeof d.notionUrl === 'string' && isSafeNotionUrl(d.notionUrl) ? d.notionUrl : '',
        dateIso: cleanText(d.start || d.updated || '', 32).slice(0, 10),
        heading: sec.heading,
        kind: sec.kind,
        text: String(sec.text)
      });
    }
  }
  return out;
}

export function buildPreMeetingBrief({
  client = '',
  project = '',
  meetingTitle = '',
  attendees = [],
  knownClients = [],
  snippets = [],
  calendarDetails = [],
  maxItemsPerSection = 6
} = {}) {
  const cap = Number.isInteger(maxItemsPerSection) && maxItemsPerSection >= 1 && maxItemsPerSection <= 20
    ? maxItemsPerSection
    : 6;
  const records = normalizeBriefRecords({ snippets, calendarDetails });

  const allClients = Array.from(new Set([
    ...(Array.isArray(knownClients) ? knownClients : []),
    ...records.map(r => r.client)
  ].map(c => cleanText(c, 80)).filter(c => c && !/nie ustalono|do sprawdzenia|do potwierdzenia/i.test(c))));

  let resolvedClient = cleanText(client, 80);
  if (resolvedClient) {
    const exact = allClients.find(c => c.toLowerCase() === resolvedClient.toLowerCase());
    if (exact) resolvedClient = exact;
  } else if (allClients.length > 0) {
    const hintText = fold(`${meetingTitle} ${project} ${(Array.isArray(attendees) ? attendees : []).join(' ')}`);
    const matched = allClients.filter(c => {
      const f = fold(c);
      return f && hintText.includes(f);
    });
    if (matched.length === 1) {
      resolvedClient = matched[0];
    } else if (matched.length > 1) {
      return {
        ok: true,
        status: 'ambiguous',
        needsClientPick: true,
        resolvedClient: null,
        candidates: matched,
        brief: null,
        markdown: ''
      };
    } else {
      return {
        ok: true,
        status: 'unmatched',
        needsClientPick: true,
        resolvedClient: null,
        candidates: allClients,
        brief: null,
        markdown: ''
      };
    }
  }

  // Strict client boundary: never mix records from another client or untagged notes when client is resolved.
  const scoped = records
    .filter(r => {
      if (resolvedClient) {
        return r.client && r.client.toLowerCase() === resolvedClient.toLowerCase();
      }
      return true;
    })
    .filter(r => {
      if (!project) return true;
      return !r.project || r.project.toLowerCase() === cleanText(project, 80).toLowerCase();
    })
    .sort((a, b) => String(b.dateIso || '').localeCompare(String(a.dateIso || '')));

  const buckets = {
    decision: [],
    commitment: [],
    risk: [],
    question: []
  };
  const seenKeys = new Set();
  const sourceMap = new Map();

  for (const rec of scoped) {
    const src = toSafeSource(rec);
    const srcKey = `${src.url}|${src.title}|${src.dateIso}`;
    if (!sourceMap.has(srcKey)) sourceMap.set(srcKey, src);

    const lines = String(rec.text || '')
      .split(/\r?\n+/)
      .map(l => cleanText(l.replace(/^[-*•]\s*(?:\[\s\]\s*)?/, ''), 320))
      .filter(Boolean);

    for (const line of lines) {
      const kind = classifyBriefLine(line, rec.heading, rec.kind);
      if (!kind || buckets[kind].length >= cap) continue;
      const k = `${kind}:${lineKey(line)}`;
      if (seenKeys.has(k)) continue;
      seenKeys.add(k);

      const meta = kind === 'commitment' ? normalizeOwnerAndDeadline(line) : null;
      buckets[kind].push({
        text: line,
        sourceTitle: src.title,
        sourceUrl: src.url,
        meetingDate: src.dateIso,
        ...(meta ? meta : {})
      });
    }
  }

  const gaps = [];
  if (scoped.length === 0) {
    gaps.push(resolvedClient
      ? `Brak wcześniejszych notatek z Notion przypisanych do klienta "${resolvedClient}".`
      : 'Brak zweryfikowanych notatek z Notion dla tego spotkania.');
  } else {
    if (buckets.decision.length === 0) gaps.push('Brak jawnych decyzji w odczytanych notatkach.');
    if (buckets.commitment.length === 0) {
      gaps.push('Brak otwartych zobowiązań w odczytanych notatkach.');
    } else {
      const missingOwners = buckets.commitment.filter(c => c.ownerMissing).length;
      const missingDates = buckets.commitment.filter(c => c.deadlineMissing).length;
      if (missingOwners > 0) gaps.push(`Brak potwierdzonego właściciela w źródłach dla ${missingOwners} zobowiązań (oznaczono do potwierdzenia).`);
      if (missingDates > 0) gaps.push(`Brak potwierdzonego terminu w źródłach dla ${missingDates} zobowiązań (oznaczono do potwierdzenia).`);
    }
    if (buckets.risk.length === 0) gaps.push('Brak aktywnych ryzyk/blokerów w ostatnich notatkach.');
  }

  const sources = Array.from(sourceMap.values()).slice(0, 12);
  const titleLabel = cleanText(meetingTitle, 100) || (resolvedClient ? `Brief przed spotkaniem: ${resolvedClient}` : 'Brief przed spotkaniem');

  const mdLines = [`# ${titleLabel}`, ''];
  if (resolvedClient) mdLines.push(`- **Klient:** ${resolvedClient}`);
  if (project) mdLines.push(`- **Projekt:** ${cleanText(project, 80)}`);
  mdLines.push('');

  const fmtLink = it => it.sourceUrl ? ` ([${it.sourceTitle}${it.meetingDate ? `, ${it.meetingDate}` : ''}](${it.sourceUrl}))` : (it.sourceTitle ? ` (${it.sourceTitle}${it.meetingDate ? `, ${it.meetingDate}` : ''})` : '');

  mdLines.push('## Ostatnie decyzje');
  if (buckets.decision.length === 0) {
    mdLines.push('- Brak potwierdzonych decyzji w historii tego klienta.');
  } else {
    for (const d of buckets.decision) mdLines.push(`- ${d.text}${fmtLink(d)}`);
  }

  mdLines.push('', '## Otwarte zobowiązania i ustalenia');
  if (buckets.commitment.length === 0) {
    mdLines.push('- Brak otwartych zobowiązań w historii.');
  } else {
    for (const c of buckets.commitment) {
      const ownerTag = c.owner ? `właściciel: ${c.owner}` : 'właściciel: do potwierdzenia';
      const dateTag = c.deadline ? `termin: ${c.deadline}` : 'termin: do potwierdzenia';
      mdLines.push(`- [ ] ${c.text} — *${ownerTag}; ${dateTag}*${fmtLink(c)}`);
    }
  }

  mdLines.push('', '## Otwarte ryzyka i blokery');
  if (buckets.risk.length === 0) {
    mdLines.push('- Brak odnotowanych otwartych ryzyk.');
  } else {
    for (const r of buckets.risk) mdLines.push(`- ${r.text}${fmtLink(r)}`);
  }

  mdLines.push('', '## Otwarte pytania');
  if (buckets.question.length === 0) {
    mdLines.push('- Brak otwartych pytań z poprzednich spotkań.');
  } else {
    for (const q of buckets.question) mdLines.push(`- ${q.text}${fmtLink(q)}`);
  }

  if (gaps.length > 0) {
    mdLines.push('', '## Luki w danych (do doprecyzowania)');
    for (const g of gaps) mdLines.push(`- ${g}`);
  }

  if (sources.length > 0) {
    mdLines.push('', '## Źródła z Notion');
    sources.forEach((s, idx) => {
      const ref = s.url ? `[${s.title}](${s.url})` : s.title;
      mdLines.push(`${idx + 1}. ${ref}${s.dateIso ? ` (${s.dateIso})` : ''}`);
    });
  }

  return {
    ok: true,
    status: scoped.length > 0 ? 'ready' : 'empty_history',
    needsClientPick: false,
    resolvedClient: resolvedClient || null,
    project: project ? cleanText(project, 80) : null,
    recentDecisions: buckets.decision,
    openCommitments: buckets.commitment,
    openRisks: buckets.risk,
    openQuestions: buckets.question,
    gaps,
    sources,
    markdown: mdLines.join('\n')
  };
}
