/**
 * FF-060: In-memory Fireflies Desktop meeting identity & boundary resolver.
 * Keeps ONLY irreversible normalized sentence SHA-256 fingerprints in RAM (never raw transcript text or disk storage).
 * Safely distinguishes consecutive captures in the same meeting from switching to a different Fireflies recording.
 */
import { createHash } from 'node:crypto';

const EXTERNAL_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;


function sha256Hex(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex');
}

function normalizeSentenceFingerprints(text) {
  const lines = String(text ?? '')
    .split(/\r?\n+/)
    .map(line => line.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim())
    .filter(line => line.length >= 6);

  // Compare whole lines. A shared prefix is not evidence of continuity.
  return lines.map(line => sha256Hex(line));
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
  let lastLineHashes = new Set();

  function rememberHashes(hashes) {
    // Keep a bounded tail of irreversible SHA-256 line hashes so live ASR finishing or
    // correcting the very last utterance does not trigger a false meeting boundary.
    lastLineHashes = new Set(hashes.slice(-12));
  }

  // UIA can recycle a RuntimeId. Require strong multi-line SHA-256 overlap (>=3 distinct lines)
  // before bridging a recycled RuntimeId automatically; otherwise ask the operator.
  function needsConfirmation({sourceId, text, externalMeetingId, nowMs = Date.now()}) {
    if (!currentMeetingId || extractExternalMeetingId(externalMeetingId)) return false;
    const source = typeof sourceId === 'string' ? sourceId.trim() : '';
    if (lastExternalId || !source ||
        !Number.isFinite(nowMs) || nowMs < lastCapturedAt || nowMs - lastCapturedAt > maxGapSameSourceMs) return true;
    if (lastLineHashes.size === 0) return true;
    const sourceChanged = (source !== lastSourceId);
    const currentHashes = normalizeSentenceFingerprints(text);
    let matches = 0;
    const seen = new Set();
    const required = sourceChanged ? 3 : (lastLineHashes.size >= 2 ? 2 : 1);
    if (sourceChanged && lastLineHashes.size < required) return true;
    for (const h of currentHashes) {
      if (lastLineHashes.has(h) && !seen.has(h)) {
        seen.add(h);
        matches++;
        if (matches >= required) return false;
      }
    }
    return true;
  }

  function resolve({
    confirmedContinuation = false,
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

    const ambiguous = needsConfirmation({sourceId, text, externalMeetingId, nowMs});
    if (!ambiguous || (confirmedContinuation === true && cleanSource)) {
      lastSourceId = cleanSource;
      lastCapturedAt = nowMs;
      rememberHashes(fingerprints);
      return Object.freeze({
        meetingId: currentMeetingId, epoch: currentEpoch, stability: currentStability,
        changed: false, reason: ambiguous ? 'operator_confirmed' : 'overlap_confirmed',
        sourceId: cleanSource
      });
    }

    // Unknown boundaries start a separate bucket unless explicitly confirmed.
    currentEpoch++;
    const nextSeed = `${cleanSource || 'nosrc'}|${fingerprints[0] || sha256Hex(text).slice(0, 16)}|${currentEpoch}|${nowMs}`;
    currentMeetingId = `desktop-${sha256Hex(nextSeed).slice(0, 12)}`;
    currentStability = 'session_scoped';
    const reason = cleanSource !== lastSourceId ? 'source_changed' : 'content_reset';
    lastSourceId = cleanSource;
    lastExternalId = '';
    lastCapturedAt = nowMs;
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
    lastLineHashes = new Set();
  }

  return { resolve, current, reset, needsConfirmation };
}
