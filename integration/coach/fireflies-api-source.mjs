/**
 * FF-213: Fireflies Pro GraphQL Audio & Transcript Source.
 * Handles audio_url extraction, signed-URL expiry detection & 24h auto-refresh,
 * Take Notes text fallback (audio_url === null), 429 Retry-After backoff, and SHA-256 verification.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ingestManualMediaFile } from './manual-audio-source.mjs';

const FIREFLIES_GRAPHQL_URL = 'https://api.fireflies.ai/graphql';

export function inspectSignedAudioUrlExpiry(audioUrl, nowMs = Date.now()) {
  if (!audioUrl || typeof audioUrl !== 'string') {
    return { valid: false, expiresAtMs: null, needsRefresh: true };
  }
  let parsed;
  try {
    parsed = new URL(audioUrl);
  } catch {
    return { valid: false, expiresAtMs: null, needsRefresh: true };
  }
  if (parsed.protocol !== 'https:') {
    return { valid: false, expiresAtMs: null, needsRefresh: true };
  }

  let expiresAtMs = null;
  const expiresParam = parsed.searchParams.get('Expires') || parsed.searchParams.get('exp');
  if (expiresParam && /^\d{10,13}$/.test(expiresParam)) {
    const n = Number(expiresParam);
    expiresAtMs = expiresParam.length === 13 ? n : n * 1000;
  } else {
    const amzDate = parsed.searchParams.get('X-Amz-Date');
    const amzExpires = parsed.searchParams.get('X-Amz-Expires');
    if (amzDate && amzExpires && /^\d{8}T\d{6}Z$/.test(amzDate) && /^\d+$/.test(amzExpires)) {
      const iso = `${amzDate.slice(0, 4)}-${amzDate.slice(4, 6)}-${amzDate.slice(6, 8)}T${amzDate.slice(9, 11)}:${amzDate.slice(11, 13)}:${amzDate.slice(13, 15)}.000Z`;
      const baseMs = Date.parse(iso);
      if (Number.isFinite(baseMs)) expiresAtMs = baseMs + Number(amzExpires) * 1000;
    }
  }

  const refreshBufferMs = 60 * 60_000;
  const remainingMs = expiresAtMs !== null ? expiresAtMs - nowMs : null;
  const needsRefresh = remainingMs !== null ? remainingMs <= refreshBufferMs : false;

  return {
    valid: true,
    expiresAtMs,
    remainingMs,
    needsRefresh
  };
}

async function fetchWithRetry(url, init, { fetchImpl = globalThis.fetch, maxRetries = 3, baseDelayMs = 200, signal = null } = {}) {
  let attempt = 0;
  while (true) {
    const res = await fetchImpl(url, { ...init, signal });
    if (res.ok) return res;

    if ((res.status === 429 || res.status >= 500) && attempt < maxRetries) {
      const retryAfterSec = Number.parseInt(String(res.headers?.get?.('retry-after') || '0'), 10);
      const backoffMs = retryAfterSec > 0
        ? Math.min(10000, retryAfterSec * 1000)
        : Math.min(8000, baseDelayMs * (2 ** attempt));
      attempt += 1;
      await delay(backoffMs, undefined, signal ? { signal } : undefined);
      continue;
    }

    const err = Error(res.status === 401 ? 'fireflies_unauthorized' : `fireflies_http_${res.status}`);
    err.httpStatus = res.status;
    throw err;
  }
}

export async function fetchFirefliesTranscriptDetail({
  transcriptId,
  apiKey,
  fetchImpl = globalThis.fetch,
  signal = null
} = {}) {
  if (!transcriptId || !String(transcriptId).trim()) throw Error('fireflies_transcript_id_required');
  if (!apiKey || !String(apiKey).trim()) throw Error('fireflies_api_key_required');

  const query = `
    query CoachTranscript($id: String!) {
      transcript(id: $id) {
        id
        title
        date
        duration
        audio_url
        speakers { id name }
        sentences {
          index
          speaker_name
          text
          start_time
          end_time
        }
      }
    }
  `;

  const res = await fetchWithRetry(FIREFLIES_GRAPHQL_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey.trim()}`
    },
    body: JSON.stringify({ query, variables: { id: String(transcriptId).trim() } })
  }, { fetchImpl, signal });

  const body = await res.json();
  if (Array.isArray(body?.errors) && body.errors.length && !body?.data?.transcript) {
    throw Error('fireflies_graphql_error');
  }
  const t = body?.data?.transcript;
  if (!t) throw Error('fireflies_transcript_not_found');

  const sentences = Array.isArray(t.sentences) ? t.sentences : [];
  const plainText = sentences.map(s => {
    const sec = Math.max(0, Math.floor(Number(s.start_time || 0)));
    const mm = String(Math.floor(sec / 60)).padStart(2, '0');
    const ss = String(sec % 60).padStart(2, '0');
    return `${s.speaker_name || 'Speaker'} ${mm}:${ss}: ${String(s.text || '').trim()}`;
  }).join('\n');

  return {
    id: String(t.id),
    title: String(t.title || ''),
    date: t.date || null,
    durationMinutes: Number(t.duration || 0),
    durationSeconds: Math.round(Number(t.duration || 0) * 60),
    audioUrl: typeof t.audio_url === 'string' && t.audio_url.startsWith('https://') ? t.audio_url : null,
    speakers: Array.isArray(t.speakers) ? t.speakers : [],
    sentences,
    transcriptText: plainText
  };
}

export async function acquireFirefliesSessionAudio({
  transcriptId,
  apiKey,
  destPath,
  cachedAudioUrl = null,
  fetchImpl = globalThis.fetch,
  nowFn = () => Date.now(),
  signal = null
} = {}) {
  let detail = await fetchFirefliesTranscriptDetail({ transcriptId, apiKey, fetchImpl, signal });
  let audioUrl = cachedAudioUrl || detail.audioUrl;

  if (!audioUrl) {
    return {
      transcriptId: detail.id,
      title: detail.title,
      mediaAvailability: 'text_only_take_notes',
      hasAudio: false,
      refreshedUrl: false,
      transcriptText: detail.transcriptText,
      audioMeta: null
    };
  }

  let refreshedUrl = false;
  const expiry = inspectSignedAudioUrlExpiry(audioUrl, nowFn());
  if (expiry.needsRefresh) {
    detail = await fetchFirefliesTranscriptDetail({ transcriptId, apiKey, fetchImpl, signal });
    audioUrl = detail.audioUrl;
    refreshedUrl = true;
    if (!audioUrl) {
      return {
        transcriptId: detail.id,
        title: detail.title,
        mediaAvailability: 'text_only_take_notes',
        hasAudio: false,
        refreshedUrl,
        transcriptText: detail.transcriptText,
        audioMeta: null
      };
    }
  }

  const dlRes = await fetchWithRetry(audioUrl, { method: 'GET' }, { fetchImpl, signal });
  const buf = Buffer.from(await dlRes.arrayBuffer());
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, buf, { mode: 0o600 });

  const audioMeta = ingestManualMediaFile({
    filePath: destPath,
    durationMsOverride: detail.durationSeconds > 0 ? Math.round(detail.durationSeconds * 1000) : null
  });

  return {
    transcriptId: detail.id,
    title: detail.title,
    mediaAvailability: 'audio_plus_transcript',
    hasAudio: true,
    refreshedUrl,
    transcriptText: detail.transcriptText,
    audioMeta,
    sha256: crypto.createHash('sha256').update(buf).digest('hex')
  };
}
