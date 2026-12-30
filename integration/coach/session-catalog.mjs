/**
 * FF-236 / FF-213 / FF-220: Read-only Fireflies Pro + Google Drive Session Catalog,
 * Timestamp Pairing (.mp3 <-> Fireflies sentences), and Pure-Node Speaker PCM16 Slicer.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { listDriveFolderFiles, driveFetchWithBackoff } from './google-drive-source.mjs';

const execFileAsync = promisify(execFile);
const FIREFLIES_GRAPHQL_URL = 'https://api.fireflies.ai/graphql';
export const DRIVE_RECORDINGS_FOLDER_ID = '1ewj1chebn5S8QX0owXcITd4GQ24YnC7Q';

export function parseDriveRecordingTimestampMs(fileName) {
  // Pattern: "Dec 09, 10-33 AM-2026-12-09T09-33-26.000Z.mp3"
  const m = /-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})(?:\.\d+)?Z\.mp3$/i.exec(String(fileName || ''));
  if (!m) return null;
  const iso = `${m[1]}T${m[2]}:${m[3]}:${m[4]}.000Z`;
  const ts = Date.parse(iso);
  return Number.isFinite(ts) ? ts : null;
}

export async function fetchRecentFirefliesMetadata({
  apiKey,
  limit = 50,
  fetchImpl = globalThis.fetch
} = {}) {
  if (!apiKey || !String(apiKey).trim()) {
    return { ok: false, errorCode: 'fireflies_key_missing', sessions: [] };
  }
  const safeLimit = Math.max(1, Math.min(50, Math.round(Number(limit) || 50)));
  const query = `
    query RecentCoachSessions($limit: Int!) {
      transcripts(limit: $limit) {
        id
        title
        date
        duration
        speakers { id name }
        sentences { speaker_name start_time end_time }
      }
    }
  `;
  const res = await fetchImpl(FIREFLIES_GRAPHQL_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${String(apiKey).trim()}`
    },
    body: JSON.stringify({ query, variables: { limit: safeLimit } })
  });
  if (!res.ok) {
    return { ok: false, errorCode: res.status === 401 ? 'fireflies_unauthorized' : `fireflies_http_${res.status}`, sessions: [] };
  }
  const body = await res.json();
  const rows = Array.isArray(body?.data?.transcripts) ? body.data.transcripts : [];
  const sessions = rows.map(t => {
    const speakerSeconds = {};
    for (const s of (t.sentences || [])) {
      const n = s.speaker_name || 'Unknown';
      speakerSeconds[n] = Number(((speakerSeconds[n] || 0) + Math.max(0, Number(s.end_time || 0) - Number(s.start_time || 0))).toFixed(1));
    }
    const dateMs = t.date ? Number(t.date) : null;
    return {
      id: String(t.id),
      title: String(t.title || t.id),
      dateIso: Number.isFinite(dateMs) ? new Date(dateMs).toISOString() : null,
      dateMs: Number.isFinite(dateMs) ? dateMs : null,
      durationMinutes: Number(Number(t.duration || 0).toFixed(2)),
      sentenceCount: Array.isArray(t.sentences) ? t.sentences.length : 0,
      speakerSeconds
    };
  });
  return { ok: true, errorCode: null, sessions };
}

export function discoverLocalAudioDirectories({
  baseLocalDirs = [],
  env = process.env
} = {}) {
  const candidates = [...(Array.isArray(baseLocalDirs) ? baseLocalDirs : [])];
  const userProfile = String(env.USERPROFILE || '').trim();
  const oneDrive = String(env.OneDriveCommercial || env.OneDrive || '').trim();
  if (userProfile) {
    candidates.push(
      path.join(userProfile, 'Google Drive', 'Fireflies Meetings', 'Recordings'),
      path.join(userProfile, 'Mój dysk', 'Fireflies Meetings', 'Recordings'),
      path.join(userProfile, 'My Drive', 'Fireflies Meetings', 'Recordings')
    );
  }
  for (const driveLetter of ['G:', 'H:', 'D:', 'E:', 'F:']) {
    candidates.push(
      `${driveLetter}\\Mój dysk\\Fireflies Meetings\\Recordings`,
      `${driveLetter}\\My Drive\\Fireflies Meetings\\Recordings`,
      `${driveLetter}\\Mój dysk`,
      `${driveLetter}\\My Drive`
    );
  }
  if (oneDrive) {
    candidates.push(
      path.join(oneDrive, 'Recordings'),
      path.join(oneDrive, 'Nagrania'),
      path.join(oneDrive, 'Fireflies Meetings', 'Recordings')
    );
  }
  const seen = new Set();
  const out = [];
  for (const dir of candidates) {
    if (!dir) continue;
    const norm = path.resolve(dir);
    if (seen.has(norm.toLowerCase())) continue;
    seen.add(norm.toLowerCase());
    if (fs.existsSync(norm)) out.push(norm);
  }
  return out;
}

export function resolveLocalAudioForReport({
  meetingId = '',
  title = '',
  localDirs = [],
  env = process.env
} = {}) {
  const dirs = discoverLocalAudioDirectories({ baseLocalDirs: localDirs, env });
  const cleanTitle = String(title || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const cleanMeeting = String(meetingId || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (cleanTitle.length < 4 && cleanMeeting.length < 6) return null;

  for (const dir of dirs) {
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !/\.(?:mp3|wav|m4a)$/i.test(entry.name)) continue;
        const cleanName = entry.name.toLowerCase().replace(/[^a-z0-9]/g, '');
        if ((cleanTitle.length >= 4 && cleanName.includes(cleanTitle))
          || (cleanMeeting.length >= 6 && cleanName.includes(cleanMeeting))) {
          return path.join(dir, entry.name);
        }
      }
    } catch {}
  }
  return null;
}

export function annotateSessionsWithVault({
  sessions = [],
  vault = null,
  profileId = 'prywatne'
} = {}) {
  const byMeetingId = new Map();
  if (vault) {
    for (const rid of vault.listProfileRecordIds({ profileId, kind: 'reports' })) {
      try {
        const rec = vault.readEncryptedRecord({ profileId, kind: 'reports', recordId: rid });
        const mid = rec?.report?.meetingId;
        if (mid) {
          const prev = byMeetingId.get(mid);
          if (!prev || String(rec.report.generatedAtUtc || '') > String(prev.analyzedAtUtc || '')) {
            byMeetingId.set(mid, {
              analyzedRecordId: rid,
              analyzedReportId: rec.report.reportId,
              analyzedAtUtc: rec.report.generatedAtUtc || null,
              analyzedScore: rec.report.executiveCoach?.overallScore ?? null
            });
          }
        }
      } catch {}
    }
  }
  return (Array.isArray(sessions) ? sessions : []).map(s => {
    const hit = byMeetingId.get(String(s.id || '')) || null;
    return {
      ...s,
      analyzedRecordId: hit?.analyzedRecordId || null,
      analyzedReportId: hit?.analyzedReportId || null,
      analyzedAtUtc: hit?.analyzedAtUtc || null,
      analyzedScore: hit?.analyzedScore ?? null,
      isNewUnanalyzed: !hit
    };
  });
}

export function listLocalRecordingsInDirs({ dirs = [] } = {}) {
  const localFound = [];
  for (const dir of (Array.isArray(dirs) ? dirs : [])) {
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !/\.(?:mp3|wav|m4a)$/i.test(entry.name)) continue;
        const full = path.join(dir, entry.name);
        const st = fs.statSync(full);
        localFound.push({
          id: `local:${full}`,
          name: entry.name,
          localPath: full,
          size: st.size,
          sizeBytes: st.size,
          sizeMiB: Number((st.size / (1024 * 1024)).toFixed(2)),
          modifiedTime: st.mtime.toISOString(),
          timestampMs: parseDriveRecordingTimestampMs(entry.name) ?? st.mtimeMs
        });
      }
    } catch {}
  }
  return localFound.sort((a, b) => Number(b.timestampMs || 0) - Number(a.timestampMs || 0));
}

export function findMatchingAudioByTimestamp({
  dirs = [],
  targetTimestampMs = Date.now(),
  windowMinutes = 3
} = {}) {
  const items = listLocalRecordingsInDirs({ dirs });
  const maxDiffMs = Math.max(1, Number(windowMinutes) || 3) * 60_000;
  let best = null;
  let bestDiff = Infinity;
  for (const it of items) {
    const ts = Number(it.timestampMs);
    if (!Number.isFinite(ts)) continue;
    const diff = Math.abs(ts - Number(targetTimestampMs));
    if (diff <= maxDiffMs && diff < bestDiff) {
      bestDiff = diff;
      best = { ...it, matchDiffMs: diff };
    }
  }
  return best;
}

export async function listDriveRecordingsViaCli({
  folderId = DRIVE_RECORDINGS_FOLDER_ID,
  accountEmail = 'iwo.czajka@gmail.com',
  indexCachePath = null,
  localDirs = [],
  driveAccessToken = '',
  fetchImpl = globalThis.fetch,
  execFileImpl = execFileAsync
} = {}) {
  const normalizeList = items => {
    const byName = new Map();
    for (const f of (Array.isArray(items) ? items : [])) {
      if (!/\.(?:mp3|wav|m4a)$/i.test(String(f.name || '')) && f.mimeType !== 'audio/mpeg') continue;
      const key = String(f.name).toLowerCase();
      if (byName.has(key)) continue; // Keep local file priority when present in Downloads/Coach
      const sizeBytes = Number(f.size ?? f.sizeBytes ?? 0);
      byName.set(key, {
        id: String(f.id),
        name: String(f.name),
        localPath: f.localPath || null,
        sizeBytes,
        sizeMiB: Number((sizeBytes / (1024 * 1024)).toFixed(2)),
        modifiedTime: f.modifiedTime || null,
        timestampMs: parseDriveRecordingTimestampMs(f.name) ?? (f.timestampMs || null)
      });
    }
    return [...byName.values()]
      .sort((a, b) => (b.timestampMs || Date.parse(b.modifiedTime || 0)) - (a.timestampMs || Date.parse(a.modifiedTime || 0)));
  };

  const effectiveDirs = discoverLocalAudioDirectories({ baseLocalDirs: localDirs });
  const localFound = listLocalRecordingsInDirs({ dirs: effectiveDirs });

  try {
    const token = String(driveAccessToken || process.env.GOOGLE_DRIVE_ACCESS_TOKEN || '').trim();
    if (token) {
      const apiFiles = await listDriveFolderFiles({ folderId, accessToken: token, fetchImpl });
      const mp3s = normalizeList([...localFound, ...(Array.isArray(apiFiles) ? apiFiles : [])]);
      if (indexCachePath) {
        try {
          fs.mkdirSync(path.dirname(indexCachePath), { recursive: true });
          fs.writeFileSync(indexCachePath, JSON.stringify(mp3s), 'utf8');
        } catch {}
      }
      return { ok: true, errorCode: null, source: 'gdrive_api', files: mp3s };
    }
    const { stdout } = await execFileImpl('gdrive', ['readonly', 'ls', folderId, '--max', '0', '--json'], {
      env: { ...process.env, AGY_ACCOUNT: accountEmail },
      encoding: 'utf8',
      timeout: 20_000
    });
    const parsed = JSON.parse(String(stdout || '[]'));
    const mp3s = normalizeList([...localFound, ...(Array.isArray(parsed) ? parsed : [])]);
    return { ok: true, errorCode: null, source: 'gdrive_cli', files: mp3s };
  } catch (err) {
    if (localFound.length > 0) {
      return { ok: true, errorCode: null, source: 'local_folder', files: normalizeList(localFound) };
    }
    if (indexCachePath && fs.existsSync(indexCachePath)) {
      try {
        const cached = JSON.parse(fs.readFileSync(indexCachePath, 'utf8'));
        const mp3s = normalizeList([...localFound, ...(Array.isArray(cached) ? cached : [])]);
        return { ok: true, errorCode: null, source: 'drive_index_cache', files: mp3s };
      } catch {}
    }
    const msg = String(err?.stderr || err?.message || '');
    const isQuota = /403|rateLimitExceeded|gdrive_http_(?:403|429)/i.test(msg);
    const isAuth = /gdrive_http_401/i.test(msg);
    return {
      ok: false,
      errorCode: isQuota ? 'gdrive_rate_limited' : (isAuth ? 'gdrive_unauthorized' : 'gdrive_unavailable'),
      source: 'none',
      files: []
    };
  }
}

export async function downloadDriveMp3ViaCli({
  fileId,
  destPath,
  accountEmail = 'iwo.czajka@gmail.com',
  driveAccessToken = '',
  fetchImpl = globalThis.fetch,
  execFileImpl = execFileAsync
} = {}) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const token = String(driveAccessToken || process.env.GOOGLE_DRIVE_ACCESS_TOKEN || '').trim();
  if (token) {
    const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(String(fileId))}?alt=media`;
    const res = await driveFetchWithBackoff(url, { accessToken: token, fetchImpl });
    const ab = await res.arrayBuffer();
    const buf = Buffer.from(ab);
    if (!buf.length) throw Error('gdrive_download_empty');
    fs.writeFileSync(destPath, buf);
    return { destPath: path.resolve(destPath), sizeBytes: buf.length };
  }
  await execFileImpl('gdrive', ['readonly', 'download', String(fileId), '--out', path.resolve(destPath)], {
    env: { ...process.env, AGY_ACCOUNT: accountEmail },
    encoding: 'utf8',
    timeout: 120_000
  });
  if (!fs.existsSync(destPath) || fs.statSync(destPath).size === 0) {
    throw Error('gdrive_download_empty');
  }
  return { destPath: path.resolve(destPath), sizeBytes: fs.statSync(destPath).size };
}

export function pairSessionsWithDrive(ffSessions = [], driveMp3s = []) {
  const toleranceMs = 15 * 60_000;
  return ffSessions.map(s => {
    let matched = null;
    if (s.dateMs) {
      let bestDelta = Infinity;
      for (const mp3 of driveMp3s) {
        if (!mp3.timestampMs) continue;
        const delta = Math.abs(s.dateMs - mp3.timestampMs);
        if (delta <= toleranceMs && delta < bestDelta) {
          bestDelta = delta;
          matched = mp3;
        }
      }
    }
    if (!matched) {
      const cleanTitle = String(s.title || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      if (cleanTitle.length >= 6) {
        matched = driveMp3s.find(m => m.name.toLowerCase().replace(/[^a-z0-9]/g, '').includes(cleanTitle)) || null;
      }
    }
    return {
      ...s,
      driveMp3: matched,
      mediaAvailability: matched ? 'mp3_plus_sentences' : 'take_notes_text_only'
    };
  });
}

export function sliceWavBySpeakerIntervals({
  wavPath,
  outWavPath,
  sentences = [],
  userSpeaker = 'Speaker 1'
} = {}) {
  const fullWav = fs.readFileSync(wavPath);
  const dataMarker = fullWav.indexOf(Buffer.from('data', 'ascii'));
  const pcmStart = dataMarker >= 0 ? dataMarker + 8 : 44;
  const pcmFull = fullWav.subarray(pcmStart);

  const wanted = String(userSpeaker || '').trim().toLowerCase();
  const entries = Array.isArray(sentences) ? sentences : [];
  if (!wanted || entries.some(s => !String(s.speaker_name || s.speaker || '').trim()
    || s.start_time == null || s.end_time == null || !Number.isFinite(Number(s.start_time))
    || !Number.isFinite(Number(s.end_time)) || Number(s.start_time) < 0 || Number(s.end_time) <= Number(s.start_time))) {
    throw Error('speaker_specific_audio_required');
  }
  const foreignSpans = entries
    .filter(s => String(s.speaker_name || s.speaker || '').trim().toLowerCase() !== wanted)
    .map(s => ({ startMs: Math.round(Number(s.start_time) * 1000), endMs: Math.round(Number(s.end_time) * 1000) }));
  const ownSpans = entries.filter(s => String(s.speaker_name || s.speaker || '').trim().toLowerCase() === wanted);
  if (ownSpans.some(s => foreignSpans.some(f => Number(s.start_time) * 1000 < f.endMs && Number(s.end_time) * 1000 > f.startMs))) {
    throw Error('speaker_overlap_requires_manual_review');
  }
  const rawSpans = ownSpans
    .filter(s => !wanted || String(s.speaker_name || s.speaker || '').trim().toLowerCase() === wanted)
    .filter(s => s.start_time != null && s.end_time != null && Number.isFinite(Number(s.start_time))
      && Number.isFinite(Number(s.end_time)) && Number(s.start_time) >= 0 && Number(s.end_time) > Number(s.start_time))
    .map(s => ({
      startMs: Math.max(0, Math.round(Number(s.start_time || 0) * 1000) - 150),
      endMs: Math.round(Number(s.end_time || 0) * 1000) + 150
    }))
    .filter(r => r.endMs > r.startMs)
    .sort((a, b) => a.startMs - b.startMs);

  const merged = [];
  for (const sp of rawSpans) {
    const prev = merged[merged.length - 1];
    if (prev && sp.startMs <= prev.endMs + 250) {
      prev.endMs = Math.max(prev.endMs, sp.endMs);
    } else {
      merged.push({ ...sp });
    }
  }

  const bytesPerMs = 32; // 16kHz * 1ch * 16-bit
  const chunks = [];
  const spanMappings = [];
  let slicedCursorMs = 0;
  // Never reintroduce another speaker through padding or short-gap merging.
  const safeSpans = merged.flatMap(sp => foreignSpans.reduce((parts, other) => parts.flatMap(part => {
    if (other.endMs <= part.startMs || other.startMs >= part.endMs) return [part];
    return [
      ...(other.startMs > part.startMs ? [{ startMs: part.startMs, endMs: other.startMs }] : []),
      ...(other.endMs < part.endMs ? [{ startMs: other.endMs, endMs: part.endMs }] : [])
    ];
  }), [sp]));
  for (const sp of safeSpans) {
    const bStart = Math.max(0, Math.floor(sp.startMs * bytesPerMs) & ~1);
    const bEnd = Math.min(pcmFull.length, Math.floor(sp.endMs * bytesPerMs) & ~1);
    if (bEnd > bStart) {
      const sliceBuf = pcmFull.subarray(bStart, bEnd);
      const chunkMs = Math.round(sliceBuf.length / bytesPerMs);
      chunks.push(sliceBuf);
      spanMappings.push({
        slicedStartMs: slicedCursorMs,
        slicedEndMs: slicedCursorMs + chunkMs,
        originalStartMs: Math.round(bStart / bytesPerMs),
        originalEndMs: Math.round(bEnd / bytesPerMs)
      });
      slicedCursorMs += chunkMs;
    }
  }
  if (!chunks.length) throw Error('speaker_specific_audio_required');
  const slicedPcm = Buffer.concat(chunks);

  const hdr = Buffer.alloc(44);
  hdr.write('RIFF', 0, 'ascii');
  hdr.writeUInt32LE(36 + slicedPcm.length, 4);
  hdr.write('WAVE', 8, 'ascii');
  hdr.write('fmt ', 12, 'ascii');
  hdr.writeUInt32LE(16, 16);
  hdr.writeUInt16LE(1, 20);
  hdr.writeUInt16LE(1, 22);
  hdr.writeUInt32LE(16000, 24);
  hdr.writeUInt32LE(32000, 28);
  hdr.writeUInt16LE(2, 32);
  hdr.writeUInt16LE(16, 34);
  hdr.write('data', 36, 'ascii');
  hdr.writeUInt32LE(slicedPcm.length, 40);

  fs.mkdirSync(path.dirname(outWavPath), { recursive: true });
  fs.writeFileSync(outWavPath, Buffer.concat([hdr, slicedPcm]));
  return {
    outWavPath: path.resolve(outWavPath),
    sourceDurationMs: Math.round(pcmFull.length/bytesPerMs),
    spanCount: safeSpans.length,
    slicedDurationMs: Math.round(slicedPcm.length / bytesPerMs),
    spanMappings
  };
}

export function mapSlicedMsToOriginalMs(slicedMs, spanMappings = []) {
  const ms = Math.max(0, Number(slicedMs) || 0);
  if (!Array.isArray(spanMappings) || !spanMappings.length) return Math.round(ms);
  for (const sp of spanMappings) {
    if (ms >= sp.slicedStartMs && ms <= sp.slicedEndMs) {
      return Math.round(sp.originalStartMs + Math.min(sp.originalEndMs - sp.originalStartMs, ms - sp.slicedStartMs));
    }
  }
  const last = spanMappings[spanMappings.length - 1];
  return Math.round(last.originalEndMs);
}

function fmtMmSs(ms) {
  const total = Math.max(0, Math.round(Number(ms || 0) / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

export function remapSlicedNotesToOriginal(notes = [], spanMappings = []) {
  if (!Array.isArray(notes) || !Array.isArray(spanMappings) || !spanMappings.length) return notes;
  return notes.map(raw => {
    const str = String(raw || '');
    const m = /^(\d{2}):(\d{2})(?:\s*[–-]\s*(\d{2}):(\d{2}))?(.*)$/.exec(str.trim());
    if (!m) return str;
    const s1 = (Number(m[1]) * 60 + Number(m[2])) * 1000;
    const orig1 = mapSlicedMsToOriginalMs(s1, spanMappings);
    if (m[3] && m[4]) {
      const s2 = (Number(m[3]) * 60 + Number(m[4])) * 1000;
      const orig2 = Math.max(orig1, mapSlicedMsToOriginalMs(s2, spanMappings));
      return `${fmtMmSs(orig1)}–${fmtMmSs(orig2)}${m[5]}`;
    }
    return `${fmtMmSs(orig1)}${m[5]}`;
  });
}
