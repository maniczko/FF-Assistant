/**
 * FF-172 / FF-173 / REQ-N01 / REQ-N02 / REQ-N06:
 * Parses BOTH Fireflies Notion child pages (Overview / Notes / Keywords / Action Items)
 * AND structured Notion database rows into normalized notes, chunks, and evidence categories.
 */
import { DEFAULT_FIELD_MAPPING, normalizeNotionId } from './notion-config.mjs';
import { isSafeNotionUrl } from './notion-privacy.mjs';

const MONTHS = Object.freeze({
  jan: '01', january: '01', sty: '01', stycznia: '01',
  feb: '02', february: '02', lut: '02', lutego: '02',
  mar: '03', march: '03', marca: '03',
  apr: '04', april: '04', kwi: '04', kwietnia: '04',
  may: '05', maj: '05', maja: '05',
  jun: '06', june: '06', cze: '06', czerwca: '06',
  jul: '07', july: '07', lip: '07', lipca: '07',
  aug: '08', august: '08', sie: '08', sierpnia: '08',
  sep: '09', sept: '09', september: '09', wrz: '09', wrzesnia: '09', września: '09',
  oct: '10', october: '10', paz: '10', paź: '10', października: '10',
  nov: '11', november: '11', lis: '11', listopada: '11',
  dec: '12', december: '12', gru: '12', grudnia: '12'
});

const CTRL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

function cleanText(value) {
  return String(value ?? '').replace(CTRL_RE, '').replace(/\s+/g, ' ').trim();
}

export function extractRichTextPlain(richTextArray) {
  if (!Array.isArray(richTextArray)) return '';
  return richTextArray.map(item => String(item?.plain_text ?? item?.text?.content ?? '')).join('');
}

export function parseDateToIso(rawText) {
  const s = cleanText(rawText);
  if (!s) return '';
  const isoMatch = /\b(\d{4}-\d{2}-\d{2})\b/.exec(s);
  if (isoMatch) return isoMatch[1];
  const enMatch = /\b([A-Za-ząćęłńóśźżĄĆĘŁŃÓŚŹŻ]{3,12})\s+(\d{1,2}),?\s+(\d{4})\b/i.exec(s);
  if (enMatch) {
    const m = MONTHS[enMatch[1].toLowerCase()];
    if (m) return `${enMatch[3]}-${m}-${String(enMatch[2]).padStart(2, '0')}`;
  }
  const euMatch = /\b(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{4})\b/.exec(s);
  if (euMatch) {
    return `${euMatch[3]}-${String(euMatch[2]).padStart(2, '0')}-${String(euMatch[1]).padStart(2, '0')}`;
  }
  return '';
}

function readPropertyValue(prop) {
  if (!prop || typeof prop !== 'object') return '';
  switch (prop.type) {
    case 'title': return extractRichTextPlain(prop.title);
    case 'rich_text': return extractRichTextPlain(prop.rich_text);
    case 'select': return String(prop.select?.name ?? '');
    case 'status': return String(prop.status?.name ?? '');
    case 'multi_select': return Array.isArray(prop.multi_select) ? prop.multi_select.map(o => o?.name).filter(Boolean).join(', ') : '';
    case 'date': return String(prop.date?.start ?? '');
    case 'people': return Array.isArray(prop.people) ? prop.people.map(p => p?.name || p?.id).filter(Boolean).join(', ') : '';
    case 'url': return String(prop.url ?? '');
    case 'checkbox': return prop.checkbox ? 'true' : 'false';
    case 'number': return prop.number === null || prop.number === undefined ? '' : String(prop.number);
    default: return '';
  }
}

function resolveMappedProperty(properties, candidatesSpec) {
  if (!properties || typeof properties !== 'object') return '';
  const names = String(candidatesSpec || '').split('|').map(s => s.trim().toLowerCase()).filter(Boolean);
  for (const cand of names) {
    for (const [propName, propVal] of Object.entries(properties)) {
      if (propName.toLowerCase() === cand) {
        const val = readPropertyValue(propVal);
        if (val) return cleanText(val);
      }
    }
  }
  return '';
}

export function classifyEvidenceKind(text, sectionHeading = '', isTask = false) {
  if (isTask) return 'task';
  const h = cleanText(sectionHeading).toLowerCase();
  const t = cleanText(text).toLowerCase();
  if (/action\s*items|zadania|to-?do|checklist/.test(h) || /^\[[ x]\]/i.test(t)) return 'task';
  if (/niepotwierdzon|do ustalenia|do potwierdzenia|wymaga potwierdzenia|open question|tbd|unconfirmed|wątpliw|pytanie otwarte/.test(t)) {
    return 'unconfirmed';
  }
  if (/rozważan|proponowan|propozycj|opcjonaln|potencjaln|można|considered|proposed|option|suggested|maybe/.test(t)) {
    return 'proposal';
  }
  if (/decyzj|ustalono|uzgodniono|zadecydowano|zaakceptowano|zatwierdzono|decided|agreed|approved|decision|wchodzi na produkcj|go-live/.test(h + ' ' + t)) {
    return 'decision';
  }
  return 'note';
}

export function extractLinesFromNotionBlocks(blocks = []) {
  const lines = [];
  if (!Array.isArray(blocks)) return lines;
  for (const blk of blocks) {
    if (!blk || typeof blk !== 'object') continue;
    const type = String(blk.type || '');
    const data = blk[type];
    let txt = '';
    if (data && Array.isArray(data.rich_text)) {
      txt = extractRichTextPlain(data.rich_text);
    }
    const clean = cleanText(txt);
    if (clean) {
      let url = '';
      if (Array.isArray(data?.rich_text)) {
        for (const rt of data.rich_text) {
          const linkUrl = rt?.href || rt?.text?.link?.url;
          if (typeof linkUrl === 'string' && linkUrl.includes('fireflies.ai/view/')) {
            url = linkUrl;
            break;
          }
        }
      }
      lines.push({
        type,
        headingLevel: type === 'heading_1' ? 1 : type === 'heading_2' ? 2 : type === 'heading_3' ? 3 : 0,
        checked: type === 'to_do' ? Boolean(data?.checked) : null,
        isBullet: type === 'bulleted_list_item' || type === 'numbered_list_item',
        text: clean,
        firefliesLink: url
      });
    }
    if (Array.isArray(blk.children) && blk.children.length > 0) {
      lines.push(...extractLinesFromNotionBlocks(blk.children));
    }
  }
  return lines;
}

function splitMarkdownOrLines(markdownOrBlocks) {
  if (Array.isArray(markdownOrBlocks)) return extractLinesFromNotionBlocks(markdownOrBlocks);
  const raw = String(markdownOrBlocks ?? '').replace(/\r\n/g, '\n');
  const out = [];
  for (const rawLine of raw.split('\n')) {
    const s = rawLine.trim();
    if (!s || s === '---' || s === '<p />') continue;
    const hMatch = /^(#{1,3})\s+(.+)$/.exec(s);
    if (hMatch) {
      out.push({ type: `heading_${hMatch[1].length}`, headingLevel: hMatch[1].length, checked: null, text: cleanText(hMatch[2]), firefliesLink: '' });
      continue;
    }
    const todoMatch = /^[-*]?\s*\[([ xX])\]\s+(.+)$/.exec(s);
    if (todoMatch) {
      out.push({ type: 'to_do', headingLevel: 0, checked: todoMatch[1].toLowerCase() === 'x', isBullet: false, text: cleanText(todoMatch[2]), firefliesLink: '' });
      continue;
    }
    const isBullet = /^[-*•]\s+/.test(s) || /^\d+\.\s+/.test(s);
    const stripped = cleanText(s.replace(/<\/?(?:b|i|u|s|span|date)[^>]*>/gi, ' ').replace(/\\\[/g, '[').replace(/\\\]/g, ']'));
    const linkMatch = /(https:\/\/app\.fireflies\.ai\/view\/[A-Za-z0-9]+)/.exec(s);
    if (stripped) {
      out.push({ type: 'paragraph', headingLevel: 0, checked: null, isBullet, text: stripped, firefliesLink: linkMatch ? linkMatch[1] : '' });
    }
  }
  return out;
}

function extractClientHintFromTitle(title, defaultHint = '') {
  if (defaultHint) return defaultHint;
  const bracketMatch = /^\[([A-Za-z0-9ĄĆĘŁŃÓŚŹŻąćęłńóśźż ._-]{2,40})\]/.exec(title);
  if (bracketMatch) return bracketMatch[1].trim();
  return '';
}

export function normalizeNotionPageToNote({
  page,
  blocksOrMarkdown = [],
  sourceConfig = {},
  mapping = {}
}) {
  if (!page || typeof page !== 'object') return null;
  const pageId = normalizeNotionId(String(page.id || page.url || ''));
  if (!pageId) return null;
  const effectiveMapping = { ...DEFAULT_FIELD_MAPPING, ...(mapping && typeof mapping === 'object' ? mapping : {}) };

  const props = page.properties && typeof page.properties === 'object' ? page.properties : {};
  let title = cleanText(page.title || resolveMappedProperty(props, effectiveMapping.title) || '');
  if (!title) {
    for (const v of Object.values(props)) {
      if (v?.type === 'title') {
        title = cleanText(extractRichTextPlain(v.title));
        break;
      }
    }
  }
  if (!title) title = `Notatka ${pageId.slice(0, 8)}`;

  const updatedAt = cleanText(page.last_edited_time || page.updatedAt || '');
  const propDate = resolveMappedProperty(props, effectiveMapping.date);
  const propClient = resolveMappedProperty(props, effectiveMapping.client);
  const propProject = resolveMappedProperty(props, effectiveMapping.project);
  const propAttendees = resolveMappedProperty(props, effectiveMapping.attendees);
  const propSummary = resolveMappedProperty(props, effectiveMapping.summary);
  const propDecisions = resolveMappedProperty(props, effectiveMapping.decisions);
  const propActionItems = resolveMappedProperty(props, effectiveMapping.actionItems);

  const lines = splitMarkdownOrLines(blocksOrMarkdown);
  let meetingDate = parseDateToIso(propDate) || parseDateToIso(title);
  let firefliesViewUrl = '';
  const attendeesSet = new Set(
    propAttendees ? propAttendees.split(/[,;]/).map(s => cleanText(s)).filter(Boolean) : []
  );

  const chunks = [];
  let currentSection = 'Overview';
  let currentSubSection = '';
  let bodyBuffer = [];
  let keywords = [];

  const flushBuffer = () => {
    const joined = cleanText(bodyBuffer.join(' '));
    bodyBuffer = [];
    if (!joined || joined.length < 4) return;
    const heading = currentSubSection ? `${currentSection} / ${currentSubSection}` : currentSection;
    const kind = classifyEvidenceKind(joined, heading, false);
    chunks.push({ heading, text: joined.slice(0, 1200), evidenceKind: kind });
  };

  for (const line of lines) {
    if (!meetingDate && /Date:/i.test(line.text)) {
      meetingDate = parseDateToIso(line.text) || meetingDate;
      continue;
    }
    if (line.firefliesLink && !firefliesViewUrl) {
      firefliesViewUrl = line.firefliesLink;
    }
    if (/^(?:Date|Meeting Link|Duration):/i.test(line.text) || /^\[\d{1,2}:\d{2}(?:\s*-\s*\d{1,2}:\d{2})?\]$/.test(line.text)) {
      continue;
    }
    if (line.headingLevel >= 2 && line.headingLevel <= 3) {
      flushBuffer();
      currentSection = line.text.replace(/^#+\s*/, '');
      currentSubSection = '';
      continue;
    }
    if (line.type === 'to_do') {
      flushBuffer();
      const prefix = currentSubSection ? `[${currentSubSection}] ` : '';
      const statusTag = line.checked ? '[x]' : '[ ]';
      chunks.push({
        heading: currentSection || 'Action Items',
        text: `${prefix}${statusTag} ${line.text}`.slice(0, 600),
        evidenceKind: 'task'
      });
      continue;
    }
    if (/^👤\s*(.+)$/.test(line.text)) {
      flushBuffer();
      const person = cleanText(line.text.replace(/^👤\s*/, ''));
      currentSubSection = person;
      if (person && person.toLowerCase() !== 'unassigned') attendeesSet.add(person);
      continue;
    }
    if (/^Keywords$/i.test(currentSection)) {
      keywords.push(...line.text.split(/[,;]/).map(s => cleanText(s)).filter(Boolean));
      continue;
    }
    const subTopicMatch = /^(?:🧪|🔧|🧩|✅|📋|🚀|🏗️|⏱️|🤖|🌱|📈|⚠️|💡|📌)\s*(.+)$/.exec(line.text);
    if (subTopicMatch && line.text.length < 100) {
      flushBuffer();
      currentSubSection = cleanText(subTopicMatch[1]);
      continue;
    }
    if (line.isBullet && bodyBuffer.length > 0) {
      const prevJoined = cleanText(bodyBuffer.join(' '));
      const heading = currentSubSection ? `${currentSection} / ${currentSubSection}` : currentSection;
      if (prevJoined.length >= 220 || classifyEvidenceKind(prevJoined, heading, false) !== classifyEvidenceKind(line.text, heading, false)) {
        flushBuffer();
      }
    }
    bodyBuffer.push(line.text);
    if (bodyBuffer.join(' ').length > 750) flushBuffer();
  }
  flushBuffer();

  if (propSummary) chunks.unshift({ heading: 'Overview', text: propSummary.slice(0, 1200), evidenceKind: classifyEvidenceKind(propSummary, 'Overview') });
  if (propDecisions) chunks.unshift({ heading: 'Decisions', text: propDecisions.slice(0, 1200), evidenceKind: 'decision' });
  if (propActionItems) chunks.push({ heading: 'Action Items', text: propActionItems.slice(0, 800), evidenceKind: 'task' });

  const resolvedClient = cleanText(propClient || extractClientHintFromTitle(title, sourceConfig.clientHint || ''));
  const resolvedProject = cleanText(propProject || sourceConfig.projectHint || '');
  const canonicalUrl = isSafeNotionUrl(page.url)
    ? page.url
    : `https://www.notion.so/${pageId.replace(/-/g, '')}`;

  const indexedChunks = chunks.map((c, idx) => Object.freeze({
    chunkId: `${pageId}#c${idx + 1}`,
    pageId,
    sourceId: sourceConfig.id || '',
    title,
    url: canonicalUrl,
    meetingDate: meetingDate || updatedAt.slice(0, 10),
    updatedAt,
    client: resolvedClient,
    project: resolvedProject,
    attendees: Object.freeze([...attendeesSet]),
    keywords: Object.freeze(keywords.slice(0, 12)),
    heading: c.heading,
    evidenceKind: c.evidenceKind,
    text: c.text
  }));

  return Object.freeze({
    pageId,
    sourceId: sourceConfig.id || '',
    sourceLabel: sourceConfig.label || '',
    title,
    url: canonicalUrl,
    meetingDate: meetingDate || updatedAt.slice(0, 10),
    updatedAt,
    client: resolvedClient,
    project: resolvedProject,
    attendees: Object.freeze([...attendeesSet]),
    keywords: Object.freeze(keywords.slice(0, 12)),
    firefliesViewUrl,
    chunks: Object.freeze(indexedChunks)
  });
}
