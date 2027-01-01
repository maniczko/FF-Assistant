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

function normalizeSentenceLines(text) {
  return String(text ?? '')
    .split(/\r?\n+/)
    .map(line => line.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim())
    .filter(line => line.length >= 6);
}

function isSameChromiumAxTree(a, b) {
  // Chromium WebContentsView AX RuntimeId: "42.<hwnd>.<tag>.<tree>.<sub>.<node>" (>=5 integer segments).
  // Fireflies 2.1.2 reparents live_window on blur/reopen, keeping the tree prefix and incrementing only the node ID.
  const pa = String(a || '').split('.');
  const pb = String(b || '').split('.');
  if (pa.length < 5 || pa.length !== pb.length) return false;
  for (let i = 0; i < pa.length; i++) {
    if (!/^-?\d+$/.test(pa[i]) || !/^-?\d+$/.test(pb[i])) return false;
  }
  for (let i = 0; i < pa.length - 1; i++) {
    if (pa[i] !== pb[i]) return false;
  }
  return pa.at(-1) !== pb.at(-1);
}

export function extractExternalMeetingId(hint = null) {
  if (typeof hint !== 'string') return '';
  const trimmed = hint.trim();
  const urlMatch = /fireflies\.ai\/(?:view|live)\/([A-Za-z0-9_-]{8,64})/i.exec(trimmed);
  if (urlMatch) return urlMatch[1];
  return EXTERNAL_ID_RE.test(trimmed) ? trimmed : '';
}

export function createMeetingIdentityResolver({ maxGapSameSourceMs = 30 * 60 * 1000, maxGapAxRemountSingleLineMs = 3 * 60 * 1000 } = {}) {
  let currentMeetingId = '';
  let currentEpoch = 0;
  let currentStability = 'unverified';
  let lastSourceId = '';
  let lastExternalId = '';
  let lastCapturedAt = 0;
  // A replaced client label overrides generic overlap. Retain only fingerprints.
  const clientLabels = lines => new Set(lines.filter(line => /^(?:client|klient) /u.test(line)).map(sha256Hex));
  let lastClients = new Set();
  let lastTranscriptHash = "";
  let lastLineHashes = new Set();
  let lastFirstLineHash = '';
  let lastFirstLineLen = 0;

  function rememberLines(lines, hashes) {
    // Keep a bounded tail of irreversible SHA-256 line hashes so live ASR finishing or
    // correcting the very last utterance does not trigger a false meeting boundary.
    lastClients = clientLabels(lines);
    lastTranscriptHash = sha256Hex(lines.join(' '));
    lastLineHashes = new Set(hashes.slice(-12));
    lastFirstLineHash = hashes[0] || '';
    lastFirstLineLen = lines[0]?.length || 0;
  }

  // UIA can recycle a RuntimeId. Require strong multi-line SHA-256 overlap (>=3 distinct lines)
  // before bridging an unrelated RuntimeId automatically; for same-WebContentsView AX node churn
  // (Fireflies 2.1.2 live_window blur/reopen), require >=2 matching lines (or a strict short-gap
  // verbatim first-line match when only 1 line has been spoken so far). Otherwise ask the operator.
  function boundaryReason({sourceId, text, externalMeetingId, nowMs = Date.now()}) {
    if (!currentMeetingId || extractExternalMeetingId(externalMeetingId)) return '';
    const source = typeof sourceId === 'string' ? sourceId.trim() : '';
    if (lastExternalId) return 'lost_external_id';
    if (!source) return 'missing_source';
    if (
        !Number.isFinite(nowMs) || nowMs < lastCapturedAt || nowMs - lastCapturedAt > maxGapSameSourceMs) return 'time_gap';
    if (lastLineHashes.size === 0) return 'empty_history';
    const sourceChanged = (source !== lastSourceId);
    const sameAxTree = sourceChanged && isSameChromiumAxTree(source, lastSourceId);
    const lines = normalizeSentenceLines(text);
    const clients = clientLabels(lines);
    if (clients.size && lastClients.size && ![...clients].some(h => lastClients.has(h))) return "client_changed";
    const currentHashes = lines.map(sha256Hex);
    // Reopening the same panel can merge or split two complete long lines.
    if ((!sourceChanged || sameAxTree) && nowMs-lastCapturedAt <= maxGapAxRemountSingleLineMs) {
      if (lines.join(' ').length >= 61 && sha256Hex(lines.join(' ')) === lastTranscriptHash) return '';
    }
    if (sameAxTree && lastLineHashes.size === 1) {
      if (nowMs - lastCapturedAt > maxGapAxRemountSingleLineMs) return 'remount_timeout';
      if (!lastFirstLineHash || currentHashes.length === 0 || currentHashes[0] !== lastFirstLineHash) return 'remount_changed';
      // Allow repeating the exact same 1-line transcript, or growing from a substantive non-greeting utterance (>=30 chars).
      if (currentHashes.length === 1 || lastFirstLineLen >= 30) return '';
      return 'short_greeting';
    }
    if (lastLineHashes.size === 1 && currentHashes.length > 1 && /^(dzien dobry|dzie\u0144 dobry|good morning|bonjour|hello everyone)$/u.test(lines[0])) return 'short_greeting';
    let matches = 0;
    const seen = new Set();
    const required = (sourceChanged && !sameAxTree) ? 3 : (lastLineHashes.size >= 2 ? 2 : 1);
    if (sourceChanged && !sameAxTree && lastLineHashes.size < required) return 'new_source_short_history';
    for (const h of currentHashes) {
      if (lastLineHashes.has(h) && !seen.has(h)) {
        seen.add(h);
        matches++;
        if (matches >= required) return '';
      }
    }
    return sourceChanged && !sameAxTree ? 'new_source_overlap' : 'insufficient_overlap';
  }

  function needsConfirmation(input) { return Boolean(boundaryReason(input)); }

  function resolve({
    confirmedContinuation = false,
    sourceId = '',
    text = '',
    externalMeetingId = '',
    nowMs = Date.now()
  } = {}) {
    const cleanSource = typeof sourceId === 'string' ? sourceId.trim() : '';
    const cleanExternal = extractExternalMeetingId(externalMeetingId);
    const lines = normalizeSentenceLines(text);
    const fingerprints = lines.map(line => sha256Hex(line));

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
      rememberLines(lines, fingerprints);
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
      rememberLines(lines, fingerprints);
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
      rememberLines(lines, fingerprints);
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
    rememberLines(lines, fingerprints);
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
    lastClients.clear();
    lastTranscriptHash = "";
    lastLineHashes = new Set();
    lastFirstLineHash = '';
    lastFirstLineLen = 0;
  }

  return { resolve, current, reset, needsConfirmation, boundaryReason };
}
