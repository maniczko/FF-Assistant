/**
 * Idempotent 1-Click Single-Item Notion Write (Decision/Task/Risk) & Coach 3-Priority Export,
 * plus Database Property Metadata & Optional Page Comments Extraction (graceful 403 fallback).
 * Strictly Zero Auto-Write: every write requires explicit user approval of a prepared preview.
 */
import { createHash } from 'node:crypto';

const VALID_KINDS = new Set(['decision', 'task', 'risk']);

export function createQuickNotionWriteService() {
  const committedKeys = new Map();

  function prepareSingleItemPreview({
    kind = 'decision',
    client = '',
    meetingId = '',
    title = '',
    summary = '',
    quote = '',
    owner = '',
    dueDate = '',
    targetId = ''
  } = {}) {
    const k = VALID_KINDS.has(kind) ? kind : 'decision';
    const cleanClient = String(client || '').trim();
    const cleanTarget = String(targetId || '').trim();
    const cleanSummary = String(summary || '').trim();
    if (!cleanClient) return Object.freeze({ ok: false, code: 'client_required' });
    if (!cleanTarget) return Object.freeze({ ok: false, code: 'target_required' });
    if (!cleanSummary) return Object.freeze({ ok: false, code: 'summary_required' });

    const idempotencyKey = createHash('sha256')
      .update(JSON.stringify([k, cleanClient.toLowerCase(), String(meetingId || ''), cleanSummary.toLowerCase(), String(dueDate || '')]))
      .digest('hex')
      .slice(0, 24);

    return Object.freeze({
      ok: true,
      requiresApproval: true,
      idempotencyKey,
      kind: k,
      client: cleanClient,
      meetingId: String(meetingId || ''),
      targetId: cleanTarget,
      title: String(title || `${k.toUpperCase()} · ${cleanClient}`).slice(0, 120),
      summary: cleanSummary.slice(0, 600),
      quote: String(quote || '').slice(0, 400),
      owner: String(owner || '').slice(0, 80),
      dueDate: String(dueDate || '').slice(0, 20)
    });
  }

  async function commitApprovedSingleItem({ preview, approved = false, writerFn, onIndexed = null } = {}) {
    if (approved !== true) {
      return Object.freeze({ ok: false, code: 'explicit_approval_required', duplicate: false });
    }
    if (!preview?.ok || !preview.idempotencyKey) {
      return Object.freeze({ ok: false, code: 'invalid_preview', duplicate: false });
    }
    if (committedKeys.has(preview.idempotencyKey)) {
      return Object.freeze({ ok: true, duplicate: true, ...committedKeys.get(preview.idempotencyKey) });
    }
    if (typeof writerFn !== 'function') {
      return Object.freeze({ ok: false, code: 'writer_missing', duplicate: false });
    }

    const res = await writerFn(preview);
    if (!res?.ok) {
      return Object.freeze({ ok: false, code: res?.code || 'write_failed', duplicate: false });
    }
    const saved = Object.freeze({
      pageId: String(res.pageId || ''),
      url: String(res.url || ''),
      idempotencyKey: preview.idempotencyKey
    });
    committedKeys.set(preview.idempotencyKey, saved);
    if (typeof onIndexed === 'function') {
      onIndexed(preview, saved);
    }
    return Object.freeze({ ok: true, duplicate: false, ...saved });
  }

  function prepareCoachPlanExport({
    profileId = '',
    reportId = '',
    client = '',
    priorities = [],
    weeklyDrill = '',
    targetPageId = ''
  } = {}) {
    const prof = String(profileId || '').trim();
    const rep = String(reportId || '').trim();
    const target = String(targetPageId || '').trim();
    if (!prof || !rep || !target) return Object.freeze({ ok: false, code: 'coach_export_scope_required' });

    // Strictly 3 sanitized priorities + 1 drill — never raw audio, transcripts, or third-party PII.
    const cleanPriorities = (Array.isArray(priorities) ? priorities : [])
      .map(p => String(typeof p === 'string' ? p : (p?.title || p?.text || '')).trim().slice(0, 160))
      .filter(Boolean)
      .slice(0, 3);
    if (cleanPriorities.length === 0) return Object.freeze({ ok: false, code: 'priorities_required' });

    const idempotencyKey = createHash('sha256')
      .update(JSON.stringify(['coach_plan', prof.toLowerCase(), rep]))
      .digest('hex')
      .slice(0, 24);

    return Object.freeze({
      ok: true,
      requiresApproval: true,
      idempotencyKey,
      profileId: prof,
      reportId: rep,
      client: String(client || '').trim(),
      targetPageId: target,
      priorities: Object.freeze(cleanPriorities),
      weeklyDrill: String(weeklyDrill || '').trim().slice(0, 240)
    });
  }

  async function commitCoachPlanExport({ preview, approved = false, writerFn } = {}) {
    if (approved !== true) return Object.freeze({ ok: false, code: 'explicit_approval_required', duplicate: false });
    if (!preview?.ok || !preview.idempotencyKey) return Object.freeze({ ok: false, code: 'invalid_preview', duplicate: false });
    if (committedKeys.has(preview.idempotencyKey)) {
      return Object.freeze({ ok: true, duplicate: true, ...committedKeys.get(preview.idempotencyKey) });
    }
    const res = await writerFn(preview);
    if (!res?.ok) return Object.freeze({ ok: false, code: res?.code || 'write_failed', duplicate: false });
    const saved = Object.freeze({ pageId: String(res.pageId || ''), url: String(res.url || ''), idempotencyKey: preview.idempotencyKey });
    committedKeys.set(preview.idempotencyKey, saved);
    return Object.freeze({ ok: true, duplicate: false, ...saved });
  }

  return {
    prepareSingleItemPreview,
    commitApprovedSingleItem,
    prepareCoachPlanExport,
    commitCoachPlanExport
  };
}

/**
 * Extracts structured DB properties (Status, Owner, Due, Priority, Relations) as a dedicated
 * `property_metadata` chunk so queries about DB columns match even if not repeated in body text.
 */
export function buildPropertyMetadataChunk({ pageId, sourceId = '', title = '', url = '', client = '', project = '', meetingDate = '', updatedAt = '', properties = {} } = {}) {
  const parts = [];
  for (const [key, val] of Object.entries(properties || {})) {
    if (val === null || val === undefined || val === '') continue;
    const text = Array.isArray(val) ? val.filter(Boolean).join(', ') : String(val).trim();
    if (text) parts.push(`${key}: ${text}`);
  }
  if (!parts.length) return null;
  return Object.freeze({
    chunkId: `${pageId}::prop_meta`,
    pageId,
    sourceId,
    title,
    url,
    client,
    project,
    meetingDate,
    updatedAt,
    heading: 'Właściwości bazy',
    evidenceKind: 'property_metadata',
    text: parts.join(' · ')
  });
}

/**
 * Converts Notion page comments into `comment` chunks; gracefully falls back on HTTP 403
 * (when integration lacks `read_comments` capability) without failing page sync.
 */
export async function fetchPageCommentsSafe({ fetchImpl, token, pageId, title = '', url = '', client = '', project = '', sourceId = '' } = {}) {
  if (typeof fetchImpl !== 'function' || !token || !pageId) {
    return Object.freeze({ ok: true, permissionMissing: false, chunks: Object.freeze([]) });
  }
  try {
    const res = await fetchImpl(`https://api.notion.com/v1/comments?block_id=${encodeURIComponent(pageId)}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, 'Notion-Version': '2022-06-28' }
    });
    if (res.status === 403) {
      return Object.freeze({ ok: true, permissionMissing: true, warning: 'comments_read_forbidden', chunks: Object.freeze([]) });
    }
    if (!res.ok) {
      return Object.freeze({ ok: false, permissionMissing: false, code: `http_${res.status}`, chunks: Object.freeze([]) });
    }
    const data = await res.json();
    const chunks = (Array.isArray(data?.results) ? data.results : [])
      .map((c, idx) => {
        const text = (Array.isArray(c?.rich_text) ? c.rich_text.map(r => r?.plain_text || '').join('') : String(c?.text || '')).trim();
        if (!text) return null;
        return Object.freeze({
          chunkId: `${pageId}::comment_${idx + 1}`,
          pageId,
          sourceId,
          title,
          url,
          client,
          project,
          meetingDate: '',
          updatedAt: String(c?.created_time || ''),
          heading: 'Komentarz Notion',
          evidenceKind: 'comment',
          text
        });
      })
      .filter(Boolean);
    return Object.freeze({ ok: true, permissionMissing: false, chunks: Object.freeze(chunks) });
  } catch {
    return Object.freeze({ ok: false, permissionMissing: false, code: 'comments_fetch_failed', chunks: Object.freeze([]) });
  }
}
