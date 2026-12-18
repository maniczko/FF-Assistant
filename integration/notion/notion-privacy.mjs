/**
 * FF-180 / REQ-N11 / REQ-N12: PrivacyGate extensions, prompt-injection isolation for Notion blocks,
 * strict URL safety checks, and non-sensitive log redaction.
 */
import { createPrivacyGate } from '../capture/privacy-gate.mjs';

const CTRL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

// FF-133: invisible characters (zero-width, bidi controls) have no meaning in a transcript but can hide
// or split a tag name; tag look-alikes with spaces, attributes or full-width brackets must not close a block.
const INVISIBLE_RE = /[​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;
const BLOCK_TAGS = ['SOURCE_TEXT', 'NOTION_CONTEXT', 'MEETING_MEMORY', 'PREVIOUS_RESPONSE', 'FOLLOWUP_THREAD', 'UNTRUSTED_DATA'];
const tagLikeRe = names => new RegExp(`[<\\uFF1C\\u2039\\u3008]\\s*\\/?\\s*(?:${names.join('|')})\\b[^>\\uFF1E\\u203A\\u3009\\n]*[>\\uFF1E\\u203A\\u3009]`, 'gi');
const OTHER_TAGS_RE = tagLikeRe(BLOCK_TAGS);

export function isolateUntrustedBlock(tagName, rawText) {
  const safeTag = String(tagName || 'UNTRUSTED_DATA').replace(/[^A-Z0-9_]/gi, '').toUpperCase() || 'UNTRUSTED_DATA';
  const tagRe = tagLikeRe([safeTag]);
  const clean = String(rawText ?? '')
    .replace(CTRL_RE, '')
    .replace(INVISIBLE_RE, '')
    .replace(tagRe, `[TAG_${safeTag}]`)
    .replace(OTHER_TAGS_RE, '[TAG_ZABLOKOWANY]');
  return `<${safeTag}>\n${clean}\n</${safeTag}>`;
}

export function isSafeNotionUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 512) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'notion.so' || host === 'www.notion.so' || host === 'app.notion.com' || host.endsWith('.notion.site');
  } catch {
    return false;
  }
}

export function redactNotionSecretsAndContent(text) {
  return String(text ?? '')
    .replace(/(ntn_|secret_)[A-Za-z0-9_-]{8,}/g, '[NOTION_TOKEN_REDACTED]')
    .replace(/sk-[A-Za-z0-9_-]{10,}/g, '[OPENAI_KEY_REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]');
}

export function formatNotionSnippetsForPrompt(snippets = [], maxChars = 4500) {
  if (!Array.isArray(snippets) || snippets.length === 0) return '';
  const blocks = [];
  let total = 0;
  for (let i = 0; i < snippets.length; i++) {
    const item = snippets[i];
    if (!item || typeof item !== 'object') continue;
    const idx = `N${i + 1}`;
    const safeTitle = String(item.title || 'Notatka Notion').replace(CTRL_RE, '').trim().slice(0, 140);
    const safeDate = String(item.meetingDate || item.updatedAt || 'nieznana data').replace(CTRL_RE, '').trim().slice(0, 40);
    const safeKind = String(item.evidenceKind || 'note').replace(CTRL_RE, '').trim().slice(0, 24);
    const safeClient = String(item.client || '').replace(CTRL_RE, '').trim().slice(0, 80);
    const safeExcerpt = String(item.excerpt || item.text || '').replace(CTRL_RE, '').trim().slice(0, 900);
    if (!safeExcerpt) continue;
    const header = `[${idx}] Tytuł: ${safeTitle} | Data: ${safeDate} | Typ: ${safeKind}${safeClient ? ` | Klient: ${safeClient}` : ''}`;
    const entry = `${header}\n${safeExcerpt}`;
    if (total + entry.length > maxChars && blocks.length > 0) break;
    blocks.push(entry);
    total += entry.length + 2;
  }
  return blocks.join('\n\n');
}

export function createNotionPrivacyGate({ showPreview, requestDecision, auditAccess } = {}) {
  const baseGate = createPrivacyGate({ showPreview, requestDecision });
  return async function notionPrivacyGate({
    context,
    notionSnippets = [],
    resolvedClient = null,
    allowedClient = null,
    strictIsolation = true,
    commandId,
    signal
  }) {
    if (signal?.aborted) return { approved: false, code: 'cancelled' };
    if (typeof auditAccess === 'function') {
      const accessCheck = auditAccess({ resolvedClient, allowedClient, notionSnippets });
      if (accessCheck && accessCheck.ok === false) {
        return { approved: false, code: accessCheck.code || 'notion_access_denied' };
      }
    }
    if (strictIsolation && resolvedClient) {
      const targetNorm = resolvedClient.toLowerCase();
      for (const snip of notionSnippets) {
        const snipClient = String(snip?.client || '').trim().toLowerCase();
        if (snipClient && snipClient !== targetNorm) {
          return { approved: false, code: 'cross_client_blocked' };
        }
      }
    }
    return baseGate({ context, commandId, signal });
  };
}
