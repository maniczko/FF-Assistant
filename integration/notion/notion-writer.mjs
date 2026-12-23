/**
 * Explicitly user-triggered, preview-first Notion writer (opt-in write-back only).
 * Intentionally separate from read-only notion-client.mjs so read/search paths remain strictly read-only.
 */
import { setTimeout as delay } from 'node:timers/promises';
import { normalizeNotionId } from './notion-config.mjs';
import { isSafeNotionUrl } from './notion-privacy.mjs';

const NOTION_BASE = 'https://api.notion.com/v1';
const NOTION_VERSION = '2022-06-28';
const NOTION_DATA_SOURCE_VERSION = '2025-09-03';
const ALLOWED_TARGET_KINDS = new Set(['page', 'database', 'data_source']);

function sanitizePlain(text, maxLen = 1850) {
  return String(text ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function richText(text, maxLen = 1850) {
  const content = sanitizePlain(text, maxLen);
  return content ? [{ type: 'text', text: { content } }] : [{ type: 'text', text: { content: ' ' } }];
}

export function parseNotionWriteTarget(rawTarget = {}) {
  const t = rawTarget && typeof rawTarget === 'object' ? rawTarget : { id: String(rawTarget || '') };
  const id = normalizeNotionId(String(t.id ?? t.url ?? ''));
  const rawKind = String(t.kind ?? 'page').trim().toLowerCase();
  const kind = ALLOWED_TARGET_KINDS.has(rawKind) ? rawKind : 'page';
  const label = sanitizePlain(t.label ?? '', 100);
  return { id, kind, label };
}

export function markdownToNotionBlocks(markdown, { maxBlocks = 90 } = {}) {
  const lines = String(markdown ?? '').replace(/\r\n/g, '\n').split('\n');
  const blocks = [];

  for (const rawLine of lines) {
    if (blocks.length >= maxBlocks) break;
    const line = rawLine.trim();
    if (!line) continue;

    if (/^---+$/.test(line)) {
      blocks.push({ object: 'block', type: 'divider', divider: {} });
    } else if (/^###\s+/.test(line)) {
      blocks.push({ object: 'block', type: 'heading_3', heading_3: { rich_text: richText(line.replace(/^###\s+/, '')) } });
    } else if (/^#{1,2}\s+/.test(line)) {
      blocks.push({ object: 'block', type: 'heading_2', heading_2: { rich_text: richText(line.replace(/^#{1,2}\s+/, '')) } });
    } else if (/^-\s+\[(x|X| )\]\s+/.test(line)) {
      const checked = /^-\s+\[(x|X)\]\s+/.test(line);
      blocks.push({
        object: 'block',
        type: 'to_do',
        to_do: { rich_text: richText(line.replace(/^-\s+\[(?:x|X| )\]\s+/, '')), checked }
      });
    } else if (/^[-*•]\s+/.test(line)) {
      blocks.push({
        object: 'block',
        type: 'bulleted_list_item',
        bulleted_list_item: { rich_text: richText(line.replace(/^[-*•]\s+/, '')) }
      });
    } else if (/^\d+\.\s+/.test(line)) {
      blocks.push({
        object: 'block',
        type: 'numbered_list_item',
        numbered_list_item: { rich_text: richText(line.replace(/^\d+\.\s+/, '')) }
      });
    } else if (/^>\s+/.test(line)) {
      blocks.push({
        object: 'block',
        type: 'quote',
        quote: { rich_text: richText(line.replace(/^>\s+/, '')) }
      });
    } else {
      const cleaned = line.replace(/^\|/, '').replace(/\|$/, '').trim();
      if (/^[-:\s|]+$/.test(cleaned)) continue;
      blocks.push({
        object: 'block',
        type: 'paragraph',
        paragraph: { rich_text: richText(cleaned) }
      });
    }
  }
  return blocks;
}

export function buildNotionWritePreview({
  target,
  title = 'Podsumowanie spotkania',
  contentMarkdown = '',
  clientName = '',
  dateIso = new Date().toISOString().slice(0, 10)
} = {}) {
  const parsedTarget = parseNotionWriteTarget(target);
  const cleanTitle = sanitizePlain(title, 120) || 'Podsumowanie spotkania';
  const cleanClient = sanitizePlain(clientName, 80);
  const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(String(dateIso || '').trim())
    ? String(dateIso).trim()
    : new Date().toISOString().slice(0, 10);
  const cleanBody = String(contentMarkdown ?? '').replace(/\0/g, '').trim().slice(0, 12000);

  const headerBlocks = [];
  if (parsedTarget.kind === 'page') {
    headerBlocks.push({ object: 'block', type: 'divider', divider: {} });
    headerBlocks.push({
      object: 'block',
      type: 'heading_2',
      heading_2: { rich_text: richText(`${cleanTitle} (${cleanDate})`) }
    });
    if (cleanClient) {
      headerBlocks.push({
        object: 'block',
        type: 'paragraph',
        paragraph: { rich_text: richText(`Klient: ${cleanClient}`) }
      });
    }
  }
  const bodyBlocks = markdownToNotionBlocks(cleanBody, { maxBlocks: Math.max(10, 92 - headerBlocks.length) });
  const blocks = [...headerBlocks, ...bodyBlocks];

  return {
    targetId: parsedTarget.id,
    targetKind: parsedTarget.kind,
    targetLabel: parsedTarget.label || parsedTarget.id,
    title: cleanTitle,
    clientName: cleanClient,
    dateIso: cleanDate,
    blocks,
    blockCount: blocks.length,
    previewMarkdown: cleanBody
  };
}

async function requestNotionWrite(token, fetchImpl, path, { method = 'GET', body = undefined, version = NOTION_VERSION, signal, timeoutMs = 15000 } = {}) {
  let attempt = 0;
  while (true) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(Error('timeout')), timeoutMs);
    const effectiveSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    try {
      const res = await fetchImpl(`${NOTION_BASE}${path}`, {
        method,
        signal: effectiveSignal,
        headers: {
          Authorization: `Bearer ${token}`,
          'Notion-Version': version,
          'Content-Type': 'application/json'
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      });
      if (res.status === 429 && attempt < 2) {
        const retryAfter = Number.parseInt(String(res.headers?.get?.('retry-after') || '1'), 10);
        const waitMs = Math.min(10000, Math.max(500, (Number.isFinite(retryAfter) ? retryAfter : 1) * 1000));
        attempt++;
        await delay(waitMs, undefined, { signal });
        continue;
      }
      if ((res.status === 500 || res.status === 502 || res.status === 503 || res.status === 504) && attempt < 2) {
        attempt++;
        await delay(650 * attempt, undefined, { signal });
        continue;
      }
      const rawText = await res.text();
      if (!res.ok) {
        if (res.status === 401) throw Error('notion_unauthorized');
        if (res.status === 403) throw Error('notion_write_permission_denied');
        if (res.status === 404) throw Error('notion_target_not_found');
        if (res.status === 400) throw Error('notion_write_validation_error');
        if (res.status === 429) throw Error('notion_rate_limited');
        throw Error('notion_write_failed');
      }
      return rawText ? JSON.parse(rawText) : {};
    } catch (err) {
      if (signal?.aborted) throw Error('cancelled');
      if (err?.message?.startsWith?.('notion_')) throw err;
      throw Error('notion_unavailable');
    } finally {
      clearTimeout(timeoutId);
    }
  }
}

function extractPlainTitle(titleArr) {
  if (!Array.isArray(titleArr)) return '';
  return titleArr.map(t => String(t?.plain_text || t?.text?.content || '')).join('').trim();
}

function getPropertyOptionNames(propDef) {
  if (!propDef || typeof propDef !== 'object') return [];
  const rawOpts = propDef.status?.options || propDef.select?.options || propDef.multi_select?.options || [];
  if (!Array.isArray(rawOpts)) return [];
  return rawOpts
    .map(o => sanitizePlain(o?.name ?? '', 60))
    .filter(Boolean)
    .slice(0, 25);
}

export function inspectDatabaseSchemaProperties(schemaProps = {}) {
  let titleProp = '';
  let clientProp = null;
  let dateProp = null;
  let fallbackDateProp = null;
  let projectProp = null;
  let statusProp = null;
  let tagsProp = null;
  const fields = [];

  for (const [propName, propDef] of Object.entries(schemaProps || {})) {
    if (!propDef || typeof propDef !== 'object') continue;
    const t = String(propDef.type || '');
    const options = getPropertyOptionNames(propDef);
    let role = 'other';

    if (t === 'title' && !titleProp) {
      titleProp = propName;
      role = 'title';
    } else if (t === 'date') {
      if (/^(?:date|data|meeting\s*date|termin)$/i.test(propName) && !dateProp) {
        dateProp = propName;
        role = 'date';
      } else if (!fallbackDateProp) {
        fallbackDateProp = propName;
        role = 'date';
      }
    } else if (/^(?:client|klient|account|customer|firma|konto)$/i.test(propName) && !clientProp && ['rich_text', 'select', 'multi_select'].includes(t)) {
      clientProp = { name: propName, type: t, options };
      role = 'client';
    } else if (/^(?:project|projekt|obszar|area|temat)$/i.test(propName) && !projectProp && ['rich_text', 'select', 'multi_select'].includes(t)) {
      projectProp = { name: propName, type: t, options };
      role = 'project';
    } else if (/^(?:status|stan|etap)$/i.test(propName) && !statusProp && ['status', 'select'].includes(t)) {
      statusProp = { name: propName, type: t, options };
      role = 'status';
    } else if (/^(?:tags|tagi|labels|kategoria)$/i.test(propName) && !tagsProp && t === 'multi_select') {
      tagsProp = { name: propName, type: t, options };
      role = 'tags';
    }

    fields.push({ name: sanitizePlain(propName, 60), type: t, role, options });
  }

  return {
    matched: {
      titleProp: titleProp || 'Name',
      dateProp: dateProp || fallbackDateProp || null,
      clientProp,
      projectProp,
      statusProp,
      tagsProp
    },
    fields
  };
}

function buildTextOrSelectPropertyValue(propDef, rawVal) {
  const val = sanitizePlain(rawVal, 100);
  if (!propDef || !val) return null;
  if (propDef.type === 'rich_text') return { rich_text: richText(val, 120) };
  if (propDef.type === 'select') return { select: { name: val.slice(0, 80) } };
  if (propDef.type === 'status') return { status: { name: val.slice(0, 80) } };
  if (propDef.type === 'multi_select') return { multi_select: [{ name: val.slice(0, 80) }] };
  return null;
}

function buildDatabaseProperties(schemaProps = {}, { title, clientName = '', projectName = '', statusName = '', tags = [], dateIso = '' }) {
  const { matched } = inspectDatabaseSchemaProperties(schemaProps);
  const properties = {};
  properties[matched.titleProp] = { title: richText(title, 200) };
  if (matched.dateProp && dateIso) {
    properties[matched.dateProp] = { date: { start: dateIso } };
  }
  const clientVal = buildTextOrSelectPropertyValue(matched.clientProp, clientName);
  if (clientVal) properties[matched.clientProp.name] = clientVal;

  const projectVal = buildTextOrSelectPropertyValue(matched.projectProp, projectName);
  if (projectVal) properties[matched.projectProp.name] = projectVal;

  if (matched.statusProp && statusName) {
    const cleanStatus = sanitizePlain(statusName, 80);
    const opts = matched.statusProp.options || [];
    const exactOrCase = opts.length
      ? (opts.find(o => o.toLowerCase() === cleanStatus.toLowerCase()) || '')
      : cleanStatus;
    if (exactOrCase) {
      const statusVal = buildTextOrSelectPropertyValue(matched.statusProp, exactOrCase);
      if (statusVal) properties[matched.statusProp.name] = statusVal;
    }
  }

  if (matched.tagsProp) {
    const tagArr = Array.isArray(tags)
      ? tags
      : String(tags || '').split(/[,;]/);
    const cleanTags = tagArr
      .map(x => sanitizePlain(x, 40))
      .filter(Boolean)
      .slice(0, 8);
    if (cleanTags.length) {
      properties[matched.tagsProp.name] = { multi_select: cleanTags.map(name => ({ name })) };
    }
  }
  return properties;
}

export async function inspectNotionWriteTarget({
  token = '',
  demo = false,
  fetchImpl = globalThis.fetch,
  signal,
  target
} = {}) {
  const parsed = parseNotionWriteTarget(target);
  if (!parsed.id) return { ok: false, code: 'notion_target_required' };
  if (demo) {
    if (parsed.kind === 'page') {
      return {
        ok: true,
        demo: true,
        targetId: parsed.id,
        targetKind: 'page',
        title: parsed.label || 'Strona notatek (Demo)',
        appendMode: true,
        fields: []
      };
    }
    return {
      ok: true,
      demo: true,
      targetId: parsed.id,
      targetKind: parsed.kind,
      title: parsed.label || 'Baza spotkań (Demo)',
      appendMode: false,
      fields: [
        { name: 'Temat spotkania', type: 'title', role: 'title', options: [] },
        { name: 'Klient', type: 'select', role: 'client', options: ['Klient Alfa', 'Klient Beta'] },
        { name: 'Projekt', type: 'select', role: 'project', options: ['CPA', 'SSO'] },
        { name: 'Data', type: 'date', role: 'date', options: [] },
        { name: 'Status', type: 'status', role: 'status', options: ['Nowe', 'Do przeglądu', 'Zakończone'] },
        { name: 'Tagi', type: 'multi_select', role: 'tags', options: ['MoM', 'ActionItems'] }
      ]
    };
  }
  const cleanToken = typeof token === 'string' ? token.trim() : '';
  if (!cleanToken) return { ok: false, code: 'notion_token_required' };
  if (typeof fetchImpl !== 'function') return { ok: false, code: 'notion_unavailable' };
  try {
    if (parsed.kind === 'page') {
      const pageMeta = await requestNotionWrite(cleanToken, fetchImpl, `/pages/${parsed.id}`, {
        method: 'GET',
        version: NOTION_VERSION,
        signal
      });
      const titlePropEntry = Object.values(pageMeta?.properties || {}).find(p => p?.type === 'title');
      const title = extractPlainTitle(titlePropEntry?.title) || parsed.label || 'Strona Notion';
      return { ok: true, targetId: parsed.id, targetKind: 'page', title, appendMode: true, fields: [] };
    }
    const schemaVersion = parsed.kind === 'data_source' ? NOTION_DATA_SOURCE_VERSION : NOTION_VERSION;
    const schemaPath = parsed.kind === 'data_source' ? `/data_sources/${parsed.id}` : `/databases/${parsed.id}`;
    const meta = await requestNotionWrite(cleanToken, fetchImpl, schemaPath, {
      method: 'GET',
      version: schemaVersion,
      signal
    });
    const inspected = inspectDatabaseSchemaProperties(meta?.properties || {});
    return {
      ok: true,
      targetId: parsed.id,
      targetKind: parsed.kind,
      title: extractPlainTitle(meta?.title) || parsed.label || parsed.id,
      appendMode: false,
      fields: inspected.fields
    };
  } catch (err) {
    return {
      ok: false,
      code: err?.message?.startsWith?.('notion_') || err?.message === 'cancelled'
        ? err.message
        : 'notion_write_failed'
    };
  }
}

export async function commitNotionWrite({
  token = '',
  demo = false,
  fetchImpl = globalThis.fetch,
  signal,
  target,
  title = 'Podsumowanie spotkania',
  contentMarkdown = '',
  clientName = '',
  projectName = '',
  statusName = '',
  tags = [],
  dateIso = ''
} = {}) {
  const preview = buildNotionWritePreview({ target, title, contentMarkdown, clientName, dateIso });
  if (!preview.previewMarkdown) {
    return { ok: false, code: 'notion_empty_write_content' };
  }
  if (demo) {
    return {
      ok: true,
      demo: true,
      id: preview.targetId || 'demo-wrapup-page',
      targetKind: preview.targetKind,
      title: preview.title,
      url: 'https://www.notion.so/ff-assistant-demo-wrapup',
      blocksWritten: preview.blockCount
    };
  }
  const cleanToken = typeof token === 'string' ? token.trim() : '';
  if (!cleanToken) return { ok: false, code: 'notion_token_required' };
  if (!preview.targetId) return { ok: false, code: 'notion_target_required' };
  if (typeof fetchImpl !== 'function') return { ok: false, code: 'notion_unavailable' };

  try {
    if (preview.targetKind === 'database' || preview.targetKind === 'data_source') {
      const schemaVersion = preview.targetKind === 'data_source' ? NOTION_DATA_SOURCE_VERSION : NOTION_VERSION;
      const schemaPath = preview.targetKind === 'data_source'
        ? `/data_sources/${preview.targetId}`
        : `/databases/${preview.targetId}`;
      const dbMeta = await requestNotionWrite(cleanToken, fetchImpl, schemaPath, {
        method: 'GET',
        version: schemaVersion,
        signal
      });
      const props = buildDatabaseProperties(dbMeta?.properties, {
        title: preview.title,
        clientName: preview.clientName,
        projectName,
        statusName,
        tags,
        dateIso: preview.dateIso
      });
      const parent = preview.targetKind === 'data_source'
        ? { type: 'data_source_id', data_source_id: preview.targetId }
        : { database_id: preview.targetId };
      const created = await requestNotionWrite(cleanToken, fetchImpl, '/pages', {
        method: 'POST',
        version: schemaVersion,
        signal,
        body: {
          parent,
          properties: props,
          children: preview.blocks.slice(0, 95)
        }
      });
      const createdId = String(created?.id || preview.targetId);
      const safeUrl = isSafeNotionUrl(created?.url)
        ? created.url
        : `https://www.notion.so/${createdId.replace(/-/g, '')}`;
      return {
        ok: true,
        id: createdId,
        targetKind: preview.targetKind,
        title: preview.title,
        url: safeUrl,
        blocksWritten: preview.blocks.length
      };
    }

    await requestNotionWrite(cleanToken, fetchImpl, `/blocks/${preview.targetId}/children`, {
      method: 'PATCH',
      version: NOTION_VERSION,
      signal,
      body: {
        children: preview.blocks.slice(0, 95)
      }
    });
    return {
      ok: true,
      id: preview.targetId,
      targetKind: 'page',
      title: preview.title,
      url: `https://www.notion.so/${preview.targetId.replace(/-/g, '')}`,
      blocksWritten: preview.blocks.length
    };
  } catch (err) {
    return {
      ok: false,
      code: err?.message?.startsWith?.('notion_') || err?.message === 'cancelled'
        ? err.message
        : 'notion_write_failed'
    };
  }
}
