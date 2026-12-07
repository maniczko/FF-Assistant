import { normalizeNotionId } from '../notion/notion-config.mjs';
import { isSafeNotionUrl } from '../notion/notion-privacy.mjs';
import { normalizeNotionPageToNote, extractRichTextPlain } from '../notion/fireflies-note-parser.mjs';

export const catalogTitle = 'Notatki Fireflies — klienci, projekty i tematy';
const linkFor = id => 'https://www.notion.so/' + id.replaceAll('-', '');
export function safeFireflies(url) {
  try {
    const u = new URL(url);
    return u.origin === 'https://app.fireflies.ai' && /^\/view\/[^/]+\/?$/.test(u.pathname) ? u.href : '';
  } catch { return ''; }
}
export function catalogRow(page, mapping = {}) {
  const props = page.properties || {};
  const note = normalizeNotionPageToNote({page, mapping});
  if (!note) throw Error('invalid_catalog_row');
  const rawUrl = props['Oryginał']?.url;
  const original = isSafeNotionUrl(rawUrl) && normalizeNotionId(rawUrl);
  const start = props['Data w tytule']?.date?.start || '';
  const tags = (props.Tematy?.multi_select || []).map(x => x.name);
  return {rowId:note.pageId, id:original || note.pageId, title:note.title, start,
    notionUrl:original ? rawUrl : linkFor(note.pageId), client:note.client, project:note.project,
    category:props.Obszar?.select?.name || '', tags, attendees:note.attendees,
    summary:note.chunks.filter(c => c.heading === 'Overview').map(c => c.text).join('\n'),
    updated:page.last_edited_time || ''};
}

function timestamp(value) {
  const raw = value.trim().replace(/\bCEST\b/i, '+0200').replace(/\bCET\b/i, '+0100');
  if (!/(Z|[+-]\d{2}:?\d{2}|GMT|UTC)\s*$/i.test(raw)) return '';
  const time = Date.parse(raw);
  return Number.isFinite(time) ? new Date(time).toISOString() : '';
}

// The archive has both native Notion sections and an older one-block Fireflies export.
export function parseContent(blocks, page = {}) {
  const detail = {summary:'', decisions:'', tasks:'', transcript:'', attendees:[], duration:'', start:'', firefliesUrl:'', meetingId:'', notes:'', transcriptPage:''};
  let section = '';
  const append = (key, value) => { if (key && value) detail[key] += (detail[key] ? '\n' : '') + value; };
  function walk(list) {
    for (const b of list) {
      const field = b[b.type] || {};
      const raw = extractRichTextPlain(field.rich_text).trim();
      const links = (field.rich_text || []).map(r => r.href || r.text?.link?.url).concat(field.url || '');
      for (const u of links) {
        if (!detail.firefliesUrl) detail.firefliesUrl = safeFireflies(u);
        if (isSafeNotionUrl(u) && /transkrypcj|transcript/i.test(raw)) detail.transcriptPage ||= normalizeNotionId(u);
      }
      if (b.type === 'child_page' && /transkrypcj|transcript/i.test(field.title)) detail.transcriptPage = normalizeNotionId(b.id);
      if (/^heading_\d$/.test(b.type)) {
        if (/transkrypcj|transcript/i.test(raw)) section = 'transcript';
        else if (/podsumowanie|summary|overview/i.test(raw)) section = 'summary';
        else if (/decyzj|decision|ustalenia/i.test(raw)) section = 'decisions';
        else if (/action items|zadania|tasks/i.test(raw)) section = 'tasks';
        else section = /notes|notatki/i.test(raw) ? 'notes' : '';
      } else if (section === 'transcript') {
        if (!/^Źródło: Fireflies/i.test(raw)) append(section, raw);
      } else {
        const date = raw.match(/(?:Date|Data (?:źródłowa|według Fireflies) \(UTC\)):\s*([^\n]+)/i);
        if (date) detail.start ||= timestamp(date[1]);
        const duration = raw.match(/(?:Duration|Czas trwania):\s*([^\n]+)/i);
        if (duration) detail.duration ||= duration[1];
        const people = raw.match(/(?:Participants|Uczestnicy(?: według Fireflies)?):\s*([^\n]+)/i);
        if (people) detail.attendees.push(...people[1].split(/[,;]/).map(x => x.trim()).filter(Boolean));
        const id = raw.match(/Identyfikator (?:spotkania )?Fireflies:\s*(\w+)/i);
        if (id) detail.meetingId = id[1];
        const url = raw.match(/https:\/\/app\.fireflies\.ai\/view\/[A-Za-z0-9_-]+/);
        if (url) detail.firefliesUrl ||= safeFireflies(url[0]);
        if (b.type === 'to_do') append('tasks', (field.checked ? '[x] ' : '[ ] ') + raw);
        else if (b.type === 'code' && section === 'summary') {
          let target = section;
          for (const piece of raw.split(/\b(Action Items|Overview|Summary|Decisions|Notes|Keywords):\s*/i)) {
            const next = { 'action items':'tasks',overview:'summary',summary:'summary',decisions:'decisions',notes:'notes',keywords:'' }[piece.toLowerCase()];
            if (next !== undefined) target = next; else append(target, piece.trim());
          }
        } else append(section, raw);
      }
      if (b.children) walk(b.children);
    }
  }
  walk(blocks);
  detail.attendees = [...new Set(detail.attendees)];
  if (!detail.decisions) {
    detail.decisions = detail.notes.split('\n').filter(l => /\b(?:ustalono|uzgodniono|zatwierdzono|agreed|decided)\b/i.test(l) && !/\bnie (?:ustalono|uzgodniono|zatwierdzono)/i.test(l)).join('\n');
  }
  detail.meetingId ||= detail.firefliesUrl.split('/').filter(Boolean).pop()?.split('?')[0]?.split('::').pop() || '';
  detail.updated = page.last_edited_time || '';
  return detail;
}

export async function resolveCatalog(client, config) {
  const allowed = new Set(config.sources.filter(x => x.enabled).map(x => x.id));
  if (config.accessScope !== 'workspace' && !allowed.size) throw Error('notion_no_sources');
  let cursor, found = [], seen = new Set();
  do {
    const result = await client.requestJson('/search', {method:'POST', body:{query:catalogTitle, filter:{property:'object',value:'database'}, ...(cursor ? {start_cursor:cursor} : {})}});
    for (const db of result.results || []) {
      if (extractRichTextPlain(db.title) !== catalogTitle || !db.properties?.['Oryginał'] || !db.properties?.['Data w tytule']) continue;
      const id = normalizeNotionId(db.id);
      let permitted = config.accessScope === 'workspace' || allowed.has(id);
      if (!permitted && config.sources.some(s => s.enabled && s.kind === 'data_source')) {
        const modern = await client.requestJson('/databases/' + id, {notionVersion:'2025-09-03'});
        permitted = modern.data_sources?.some(s => allowed.has(normalizeNotionId(s.id)));
      }
      let parent = db.parent;
      const ancestors = new Set();
      while (!permitted && parent?.type === 'page_id') {
        const p = normalizeNotionId(parent.page_id);
        if (!p || ancestors.has(p)) break;
        if (allowed.has(p)) { permitted = true; break; }
        ancestors.add(p);
        parent = (await client.requestJson('/pages/' + p)).parent;
      }
      if (permitted) found.push(id);
    }
    cursor = result.has_more ? result.next_cursor : '';
    if (result.has_more && (!cursor || seen.has(cursor))) throw Error('notion_invalid_pagination');
    seen.add(cursor);
  } while (cursor);
  if (found.length !== 1) throw Error(found.length ? 'ambiguous_catalog' : 'catalog_not_found');
  return found[0];
}
