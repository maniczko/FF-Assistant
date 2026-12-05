/**
 * FF-060: In-memory Fireflies Desktop meeting identity & boundary resolver.
 * Keeps ONLY irreversible normalized sentence SHA-256 fingerprints in RAM (never raw transcript text or disk storage).
 * Safely distinguishes consecutive captures in the same meeting from switching to a different Fireflies recording.
 */
import { createHash } from 'node:crypto';

const EXTERNAL_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_LINE_HASHES = 400;

function sha256Hex(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex');
}

function normalizeSentenceFingerprints(text) {
  const lines = String(text ?? '')
    .split(/\r?\n+/)
    .map(line => line.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim())
    .filter(line => line.length >= 6);

  const hashes = [];
  const seen = new Set();
  for (const line of lines) {
    // Also hash 40-char prefix windows so partial tail trims at window boundaries still match.
    const sig = sha256Hex(line.slice(0, 120)).slice(0, 16);
    if (!seen.has(sig)) {
      seen.add(sig);
      hashes.push(sig);
    }
    if (line.length >= 48) {
      const pfx = sha256Hex(line.slice(0, 48)).slice(0, 16);
      if (!seen.has(pfx)) {
        seen.add(pfx);
        hashes.push(pfx);
      }
    }
  }
  return hashes;
}

export function extractExternalMeetingId(hint = null) {
  if (typeof hint !== 'string') return '';
  const trimmed = hint.trim();
  const urlMatch = /fireflies\.ai\/(?:view|live)\/([A-Za-z0-9_-]{8,64})/i.exec(trimmed);
  if (urlMatch) return urlMatch[1];
  return EXTERNAL_ID_RE.test(trimmed) ? trimmed : '';
}

export function createMeetingIdentityResolver({ maxGapSameSourceMs = 30 * 60 * 1000 } = {}) {
  let currentMeetingId = '';
  let currentEpoch = 0;
  let currentStability = 'unverified';
  let lastSourceId = '';
  let lastExternalId = '';
  let lastCapturedAt = 0;
  let seenHashes = new Set();

  function rememberHashes(hashes) {
    for (const h of hashes) {
      seenHashes.add(h);
      if (seenHashes.size > MAX_LINE_HASHES) {
        const oldest = seenHashes.values().next().value;
        seenHashes.delete(oldest);
      }
    }
  }

  function resolve({
    sourceId = '',
    text = '',
    externalMeetingId = '',
    nowMs = Date.now()
  } = {}) {
    const cleanSource = typeof sourceId === 'string' ? sourceId.trim() : '';
    const cleanExternal = extractExternalMeetingId(externalMeetingId);
    const fingerprints = normalizeSentenceFingerprints(text);

    if (cleanExternal) {
      const changed = currentMeetingId !== `ff-${cleanExternal}` || lastExternalId !== cleanExternal;
      if (changed) {
        currentEpoch++;
        currentMeetingId = `ff-${cleanExternal}`;
        seenHashes = new Set();
      }
      currentStability = 'confirmed_cloud_id';
      lastExternalId = cleanExternal;
      lastSourceId = cleanSource || lastSourceId;
      lastCapturedAt = nowMs;
      rememberHashes(fingerprints);
      return Object.freeze({
        meetingId: currentMeetingId,
        epoch: currentEpoch,
        stability: currentStability,
        changed,
        reason: changed ? 'external_id' : 'same_external_id',
        sourceId: lastSourceId || null
      });
    }

    const overlapCount = fingerprints.reduce((acc, h) => acc + (seenHashes.has(h) ? 1 : 0), 0);

    if (!currentMeetingId) {
      currentEpoch = 1;
      const seed = `${cleanSource || 'nosrc'}|${fingerprints[0] || sha256Hex(text).slice(0, 16)}|${nowMs}`;
      currentMeetingId = `desktop-${sha256Hex(seed).slice(0, 12)}`;
      currentStability = 'session_scoped';
      lastSourceId = cleanSource;
      lastExternalId = '';
      lastCapturedAt = nowMs;
      rememberHashes(fingerprints);
      return Object.freeze({
        meetingId: currentMeetingId,
        epoch: currentEpoch,
        stability: currentStability,
        changed: true,
        reason: 'initial',
        sourceId: cleanSource || null
      });
    }

    const sameSource = Boolean(cleanSource && lastSourceId && cleanSource === lastSourceId);
    const timeSinceLast = Number.isFinite(nowMs - lastCapturedAt) ? (nowMs - lastCapturedAt) : 0;

    // Confirmed same conversation if normalized utterance fingerprints overlap across captures
    // (survives Chromium UIA Stop-button RuntimeId churn or panel toggle within the same meeting).
    if (overlapCount >= 1 && (sameSource || timeSinceLast <= maxGapSameSourceMs)) {
      currentStability = 'session_scoped';
      if (cleanSource) lastSourceId = cleanSource;
      lastCapturedAt = nowMs;
      rememberHashes(fingerprints);
      return Object.freeze({
        meetingId: currentMeetingId,
        epoch: currentEpoch,
        stability: currentStability,
        changed: false,
        reason: sameSource ? 'overlap_confirmed' : 'overlap_across_source_churn',
        sourceId: lastSourceId || null
      });
    }

    // Without overlap: same UIA Stop recording ID shortly afterward implies speech progressed past
    // the visible tail window unless a brand-new recording took over with a different sourceId.
    if (sameSource && seenHashes.size > 0 && fingerprints.length === 0) {
      lastCapturedAt = nowMs;
      return Object.freeze({
        meetingId: currentMeetingId,
        epoch: currentEpoch,
        stability: currentStability,
        changed: false,
        reason: 'same_source_continued',
        sourceId: lastSourceId || null
      });
    }

    // Zero overlap with previous session -> treat safely as a distinct recording to prevent cross-meeting leaks.
    currentEpoch++;
    const nextSeed = `${cleanSource || 'nosrc'}|${fingerprints[0] || sha256Hex(text).slice(0, 16)}|${currentEpoch}|${nowMs}`;
    currentMeetingId = `desktop-${sha256Hex(nextSeed).slice(0, 12)}`;
    currentStability = 'session_scoped';
    const reason = cleanSource !== lastSourceId ? 'source_changed' : 'content_reset';
    lastSourceId = cleanSource;
    lastExternalId = '';
    lastCapturedAt = nowMs;
    seenHashes = new Set();
    rememberHashes(fingerprints);
    return Object.freeze({
      meetingId: currentMeetingId,
      epoch: currentEpoch,
      stability: currentStability,
      changed: true,
      reason,
      sourceId: cleanSource || null
    });
  }

  function current() {
    if (!currentMeetingId) return null;
    return Object.freeze({
      meetingId: currentMeetingId,
      epoch: currentEpoch,
      stability: currentStability,
      sourceId: lastSourceId || null
    });
  }

  function reset() {
    currentMeetingId = '';
    currentEpoch = 0;
    currentStability = 'unverified';
    lastSourceId = '';
    lastExternalId = '';
    lastCapturedAt = 0;
    seenHashes = new Set();
  }

  return { resolve, current, reset };
}
