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

function buildDatabaseProperties(schemaProps = {}, { title, clientName, dateIso }) {
  const properties = {};
  let titleKey = '';
  let clientProp = null;
  let dateProp = null;

  for (const [propName, propDef] of Object.entries(schemaProps || {})) {
    if (!propDef || typeof propDef !== 'object') continue;
    if (propDef.type === 'title' && !titleKey) {
      titleKey = propName;
    } else if (propDef.type === 'date' && /^(date|data|meeting date|termin)$/i.test(propName) && !dateProp) {
      dateProp = propName;
    } else if (/^(client|klient|account|customer|firma)$/i.test(propName) && !clientProp) {
      clientProp = { name: propName, type: propDef.type };
    }
  }

  properties[titleKey || 'Name'] = { title: richText(title, 200) };
  if (dateProp && dateIso) {
    properties[dateProp] = { date: { start: dateIso } };
  }
  if (clientProp && clientName) {
    if (clientProp.type === 'rich_text') {
      properties[clientProp.name] = { rich_text: richText(clientName, 120) };
    } else if (clientProp.type === 'select') {
      properties[clientProp.name] = { select: { name: sanitizePlain(clientName, 80) } };
    } else if (clientProp.type === 'multi_select') {
      properties[clientProp.name] = { multi_select: [{ name: sanitizePlain(clientName, 80) }] };
    }
  }
  return properties;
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
