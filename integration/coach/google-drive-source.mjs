/**
 * FF-236 / REQ-VC24: Google Drive Archive ("Fireflies Meetings") Delta-Sync,
 * Pairing (.mp3 <-> -transcript-.pdf <-> -summary-.pdf), Watermark & Rate-Limit Backoff.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { MAX_FILES_API_BYTES } from './manual-audio-source.mjs';

export const DEFAULT_FIREFLIES_DRIVE_ROOT_ID = '1UQEygnMOh27PSs4rA5QDffzALI_Ccaub';
export const EXPECTED_DRIVE_ACCOUNT = 'iwo.czajka@gmail.com';

const RETRYABLE_HTTP = new Set([403, 429, 500, 502, 503, 504]);

export function normalizeSessionStem(fileName) {
  let s = String(fileName || '').trim();
  s = s.replace(/\.(?:mp3|wav|m4a|mp4|pdf)$/i, '');
  s = s.replace(/-(?:transcript|summary)-[a-z0-9-]+$/i, '');
  s = s.replace(/\s*\(\d+\)\s*$/, '');
  return s.toLowerCase().replace(/\s+/g, ' ').trim();
}

export function classifyDriveArtifact(file) {
  const name = String(file?.name || '').trim();
  const mime = String(file?.mimeType || '').toLowerCase();
  if (/\.mp3$/i.test(name) || mime === 'audio/mpeg') return 'recording_mp3';
  if (/-transcript-.*\.pdf$/i.test(name) || (/\.pdf$/i.test(name) && /transcript/i.test(name))) return 'transcript_pdf';
  if (/-summary-.*\.pdf$/i.test(name) || (/\.pdf$/i.test(name) && /summary/i.test(name))) return 'summary_pdf';
  return 'other';
}

export async function driveFetchWithBackoff(url, {
  accessToken,
  fetchImpl = globalThis.fetch,
  maxRetries = 4,
  baseDelayMs = 250,
  signal = null
} = {}) {
  let attempt = 0;
  while (true) {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
      signal
    });
    if (res.ok) return res;

    let isRateLimit = res.status === 429 || res.status >= 500;
    if (res.status === 403) {
      try {
        const bodyText = await res.clone?.().text?.() ?? await res.text();
        if (/rateLimitExceeded|userRateLimitExceeded|quotaExceeded/i.test(bodyText)) {
          isRateLimit = true;
        }
      } catch {}
    }

    if (!RETRYABLE_HTTP.has(res.status) || !isRateLimit || attempt >= maxRetries) {
      const err = Error(`gdrive_http_${res.status}`);
      err.httpStatus = res.status;
      throw err;
    }

    const jitterMs = Math.round(Math.random() * 60);
    const waitMs = Math.min(8000, baseDelayMs * (2 ** attempt) + jitterMs);
    attempt += 1;
    await delay(waitMs, undefined, signal ? { signal } : undefined);
  }
}

export async function listDriveFolderFiles({
  folderId,
  accessToken,
  fetchImpl = globalThis.fetch,
  signal = null
} = {}) {
  const files = [];
  let pageToken = null;
  let pages = 0;
  do {
    const q = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
    const fields = encodeURIComponent('nextPageToken,files(id,name,mimeType,size,md5Checksum,createdTime,modifiedTime)');
    const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
    const url = `https://www.googleapis.com/drive/v3/files?q=${q}&pageSize=100&fields=${fields}${tokenParam}`;
    const res = await driveFetchWithBackoff(url, { accessToken, fetchImpl, signal });
    const body = await res.json();
    if (Array.isArray(body?.files)) files.push(...body.files);
    pageToken = body?.nextPageToken || null;
    pages += 1;
  } while (pageToken && pages < 50);
  return files;
}

export function pairAndDeduplicateDriveArtifacts(files = []) {
  const sessions = new Map();
  const duplicateExports = [];
  const seenAudioSignatures = new Map();

  for (const f of files) {
    const kind = classifyDriveArtifact(f);
    if (kind === 'other') continue;
    const stem = normalizeSessionStem(f.name);
    if (!stem) continue;

    const sizeNum = Number(f.size || 0);
    if (kind === 'recording_mp3') {
      const dedupSig = f.md5Checksum ? `md5:${f.md5Checksum}` : `stem_size:${stem}:${sizeNum}`;
      const existing = seenAudioSignatures.get(dedupSig);
      if (existing) {
        duplicateExports.push({ skippedFileId: f.id, keptFileId: existing.id, name: f.name, sizeBytes: sizeNum, reason: 'duplicate_drive_export' });
        continue;
      }
      seenAudioSignatures.set(dedupSig, f);
    }

    const session = sessions.get(stem) || {
      stem,
      sessionKey: crypto.createHash('sha256').update(stem).digest('hex').slice(0, 16),
      recording: null,
      transcriptPdf: null,
      summaryPdf: null,
      createdTime: f.createdTime || null,
      modifiedTime: f.modifiedTime || null
    };

    const recMeta = {
      id: f.id,
      name: f.name,
      mimeType: f.mimeType,
      sizeBytes: sizeNum,
      md5Checksum: f.md5Checksum || null,
      createdTime: f.createdTime || null,
      modifiedTime: f.modifiedTime || null,
      requiresChunkingBeforeUpload: sizeNum > MAX_FILES_API_BYTES
    };

    if (kind === 'recording_mp3') session.recording = recMeta;
    else if (kind === 'transcript_pdf') session.transcriptPdf = recMeta;
    else if (kind === 'summary_pdf') session.summaryPdf = recMeta;

    if (!session.createdTime || (f.createdTime && f.createdTime < session.createdTime)) {
      session.createdTime = f.createdTime || session.createdTime;
    }
    if (!session.modifiedTime || (f.modifiedTime && f.modifiedTime > session.modifiedTime)) {
      session.modifiedTime = f.modifiedTime || session.modifiedTime;
    }
    sessions.set(stem, session);
  }

  const paired = [...sessions.values()].map(s => ({
    ...s,
    mediaAvailability: s.recording ? (s.transcriptPdf ? 'audio_plus_pdf' : 'audio_only') : 'pdf_only'
  }));
  return { sessions: paired, duplicateExports };
}

export class GoogleDriveArchiveSource {
  constructor({
    rootFolderId = DEFAULT_FIREFLIES_DRIVE_ROOT_ID,
    accountEmail = EXPECTED_DRIVE_ACCOUNT,
    statePath,
    ingestAfterUtc = new Date().toISOString()
  } = {}) {
    if (!accountEmail || String(accountEmail).toLowerCase() !== EXPECTED_DRIVE_ACCOUNT) {
      throw Error(`invalid_drive_account:${accountEmail}:expected_${EXPECTED_DRIVE_ACCOUNT}`);
    }
    this.rootFolderId = rootFolderId;
    this.accountEmail = accountEmail;
    this.statePath = statePath ? path.resolve(statePath) : null;
    this.ingestAfterUtc = ingestAfterUtc;
    this.state = this._loadState();
  }

  _loadState() {
    if (this.statePath && fs.existsSync(this.statePath)) {
      try {
        return JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      } catch {}
    }
    return {
      version: 1,
      ingestAfterUtc: this.ingestAfterUtc,
      lastSyncUtc: null,
      processedSessionKeys: {}
    };
  }

  _saveState() {
    if (!this.statePath) return;
    fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
    fs.writeFileSync(this.statePath, JSON.stringify(this.state, null, 2), { encoding: 'utf8', mode: 0o600 });
  }

  async syncCatalog({
    accessToken,
    fetchImpl = globalThis.fetch,
    allowHistoricalBackfill = false,
    signal = null
  } = {}) {
    const topItems = await listDriveFolderFiles({
      folderId: this.rootFolderId,
      accessToken,
      fetchImpl,
      signal
    });

    const targetSubfolders = topItems.filter(f =>
      String(f.mimeType) === 'application/vnd.google-apps.folder' &&
      /^(Recordings|Transcripts|Summaries)$/i.test(String(f.name || ''))
    );

    const allFiles = [];
    for (const folder of targetSubfolders) {
      const subFiles = await listDriveFolderFiles({
        folderId: folder.id,
        accessToken,
        fetchImpl,
        signal
      });
      allFiles.push(...subFiles);
    }

    const { sessions, duplicateExports } = pairAndDeduplicateDriveArtifacts(allFiles);
    const watermarkMs = Date.parse(this.state.ingestAfterUtc || this.ingestAfterUtc);

    const queueableSessions = [];
    const catalogOnlyHistorical = [];

    for (const s of sessions) {
      if (this.state.processedSessionKeys[s.sessionKey]) continue;
      const createdMs = Date.parse(s.createdTime || '');
      const isHistorical = Number.isFinite(createdMs) && Number.isFinite(watermarkMs) && createdMs < watermarkMs;
      if (isHistorical && !allowHistoricalBackfill) {
        catalogOnlyHistorical.push({ ...s, backfillBlockedByWatermark: true });
      } else {
        queueableSessions.push(s);
      }
    }

    this.state.lastSyncUtc = new Date().toISOString();
    this._saveState();

    return {
      accountEmail: this.accountEmail,
      totalSessionsDiscovered: sessions.length,
      duplicateExportsSkipped: duplicateExports.length,
      queueableSessions,
      catalogOnlyHistorical,
      watermarkUtc: this.state.ingestAfterUtc
    };
  }

  markSessionProcessed(sessionKey, metadata = {}) {
    this.state.processedSessionKeys[sessionKey] = {
      processedAtUtc: new Date().toISOString(),
      ...metadata
    };
    this._saveState();
  }

  async downloadFileToTemp({
    fileId,
    expectedSizeBytes = null,
    destPath,
    accessToken,
    fetchImpl = globalThis.fetch,
    signal = null
  } = {}) {
    const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
    const res = await driveFetchWithBackoff(url, { accessToken, fetchImpl, signal });
    const ab = await res.arrayBuffer();
    const buf = Buffer.from(ab);
    if (expectedSizeBytes && buf.length !== Number(expectedSizeBytes)) {
      throw Error(`gdrive_download_size_mismatch:expected_${expectedSizeBytes}_got_${buf.length}`);
    }
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.writeFileSync(destPath, buf, { mode: 0o600 });
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    return { destPath, sizeBytes: buf.length, sha256 };
  }
}
