/**
 * FF-172 / FF-180: Strictly allowlisted Notion read-only source configuration & mapping.
 * Never logs secrets or raw note content; normalizes Notion page/database/data_source IDs.
 */
import { readFileSync } from 'node:fs';

const NOTION_ID_RE = /^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i;
const SOURCE_KINDS = new Set(['page', 'database', 'data_source']);
const SOURCE_ROLES = new Set(['client_notes', 'knowledge_base']);
const ACCESS_SCOPES = new Set(['workspace', 'allowlist']);
const MAX_SOURCES = 25;
const MAX_PINNED_DOCS = 10;

export function normalizeNotionId(rawValue) {
  if (typeof rawValue !== 'string') return '';
  let candidate = rawValue.trim();
  if (!candidate) return '';
  const urlMatch = /([a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})(?:[?#].*)?$/i.exec(candidate);
  if (urlMatch) candidate = urlMatch[1];
  const hex = candidate.replace(/-/g, '').toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(hex)) return '';
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function isValidNotionId(rawValue) {
  if (typeof rawValue !== 'string') return false;
  const trimmed = rawValue.trim();
  if (!NOTION_ID_RE.test(trimmed)) return normalizeNotionId(trimmed) !== '';
  return true;
}

export const DEFAULT_FIELD_MAPPING = Object.freeze({
  title: 'Name|Title|Nazwa|Tytuł|Meeting',
  date: 'Date|Data|Meeting Date|Termin',
  client: 'Client|Klient|Account|Customer|Firma',
  project: 'Project|Projekt|Engagement',
  attendees: 'Attendees|Participants|Uczestnicy',
  summary: 'Summary|Overview|Podsumowanie',
  decisions: 'Decisions|Decyzje|Ustalenia',
  actionItems: 'Action Items|Zadania|Tasks'
});

function sanitizeHint(value, maxLen = 80) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\x00-\x1F\x7F]/g, '').trim().slice(0, maxLen);
}

export function normalizeNotionSourcesConfig(rawConfig = {}) {
  const cfg = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};
  const listRaw = Array.isArray(cfg.sources) ? cfg.sources : [];
  const sources = [];
  const seenIds = new Set();

  for (const item of listRaw) {
    if (sources.length >= MAX_SOURCES) break;
    if (!item || typeof item !== 'object') continue;
    const id = normalizeNotionId(String(item.id ?? item.url ?? ''));
    if (!id || seenIds.has(id)) continue;
    const rawKind = String(item.kind ?? 'page').trim().toLowerCase();
    const kind = SOURCE_KINDS.has(rawKind) ? rawKind : 'page';
    const rawRole = String(item.role ?? 'client_notes').trim().toLowerCase();
    const role = SOURCE_ROLES.has(rawRole) ? rawRole : 'client_notes';
    const enabled = item.enabled !== false;
    seenIds.add(id);
    sources.push(Object.freeze({
      id,
      kind,
      role,
      label: sanitizeHint(item.label ?? item.name ?? `Źródło ${sources.length + 1}`, 80) || `Źródło ${sources.length + 1}`,
      clientHint: sanitizeHint(item.clientHint ?? item.client ?? '', 80),
      projectHint: sanitizeHint(item.projectHint ?? item.project ?? '', 80),
      enabled
    }));
  }

  const rawMap = cfg.mapping && typeof cfg.mapping === 'object' ? cfg.mapping : {};
  const mapping = Object.freeze({
    title: sanitizeHint(rawMap.title ?? DEFAULT_FIELD_MAPPING.title, 120) || DEFAULT_FIELD_MAPPING.title,
    date: sanitizeHint(rawMap.date ?? DEFAULT_FIELD_MAPPING.date, 120) || DEFAULT_FIELD_MAPPING.date,
    client: sanitizeHint(rawMap.client ?? DEFAULT_FIELD_MAPPING.client, 120) || DEFAULT_FIELD_MAPPING.client,
    project: sanitizeHint(rawMap.project ?? DEFAULT_FIELD_MAPPING.project, 120) || DEFAULT_FIELD_MAPPING.project,
    attendees: sanitizeHint(rawMap.attendees ?? DEFAULT_FIELD_MAPPING.attendees, 120) || DEFAULT_FIELD_MAPPING.attendees,
    summary: sanitizeHint(rawMap.summary ?? DEFAULT_FIELD_MAPPING.summary, 120) || DEFAULT_FIELD_MAPPING.summary,
    decisions: sanitizeHint(rawMap.decisions ?? DEFAULT_FIELD_MAPPING.decisions, 120) || DEFAULT_FIELD_MAPPING.decisions,
    actionItems: sanitizeHint(rawMap.actionItems ?? DEFAULT_FIELD_MAPPING.actionItems, 120) || DEFAULT_FIELD_MAPPING.actionItems
  });

  const rawScope = String(cfg.accessScope ?? '').trim().toLowerCase();
  const accessScope = ACCESS_SCOPES.has(rawScope)
    ? rawScope
    : 'allowlist';

  const pinnedRaw = Array.isArray(cfg.pinnedDocs) ? cfg.pinnedDocs : [];
  const pinnedDocs = [];
  const seenPinned = new Set();
  for (const p of pinnedRaw) {
    if (pinnedDocs.length >= MAX_PINNED_DOCS) break;
    const clean = sanitizeHint(typeof p === 'string' ? p : String(p?.title ?? p?.pageId ?? ''), 120);
    const key = clean.toLowerCase();
    if (clean && !seenPinned.has(key)) {
      seenPinned.add(key);
      pinnedDocs.push(clean);
    }
  }

  return Object.freeze({
    schemaVersion: 1,
    readOnly: true,
    accessScope,
    strictIsolation: cfg.strictIsolation !== false,
    allowUnmatchedGlobalSearch: false,
    sources: Object.freeze(sources),
    pinnedDocs: Object.freeze(pinnedDocs),
    mapping
  });
}

export function loadNotionSourcesConfigFromFile(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    return normalizeNotionSourcesConfig({});
  }
  try {
    const raw = readFileSync(filePath.trim(), 'utf8').replace(/^\uFEFF/, '');
    if (!raw.trim() || raw.length > 131072) return normalizeNotionSourcesConfig({});
    return normalizeNotionSourcesConfig(JSON.parse(raw));
  } catch {
    return normalizeNotionSourcesConfig({});
  }
}
