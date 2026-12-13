/**
 * Shared transcript parsing, privacy/client isolation, citation, and quality primitives
 * for FF-188..FF-195 Meeting Productivity modules.
 */
import { createHash } from 'node:crypto';
import { isSafeNotionUrl } from '../notion/notion-privacy.mjs';

export const PRODUCTIVITY_STOPPED_MESSAGE = 'Sesja zatrzymana — nowe wywołania AI są zablokowane; analiza offline po spotkaniu pozostaje dostępna.';

export function sanitizePlain(value, maxLen = 600) {
  return String(value ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function foldDiacritics(value) {
  return sanitizePlain(value, 1000)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
}

export function stableFingerprint(...parts) {
  const joined = parts.map(p => foldDiacritics(p)).join('|');
  return createHash('sha256').update(joined).digest('hex').slice(0, 16);
}

export function safeSourceUrl(url) {
  const s = typeof url === 'string' ? url.trim() : '';
  return s && isSafeNotionUrl(s) ? s : '';
}

export function filterClientIsolatedRefs(refs = [], client = '') {
  const target = sanitizePlain(client, 80).toLowerCase();
  if (!Array.isArray(refs) || refs.length === 0) return [];
  if (!target) return []; // Fail-closed when client is unknown to prevent cross-client leaks.
  return refs.filter(ref => {
    if (!ref || typeof ref !== 'object') return false;
    const refClient = sanitizePlain(ref.client, 80).toLowerCase();
    return Boolean(refClient) && refClient === target;
  });
}

const NON_SPEAKER_LABELS = /^(?:transcript|copy|search|notes|summary|overview|action items?|decisions|unassigned|unknown|unknown speaker|unlabeled(?:\s+line)?|unattributed|no speaker|anonymous|speaker|rozmowca|uczestnik|nierozpoznany|brak mowcy|tytul|klient|projekt|zrodlo|data|status|uwaga|pytanie|odpowiedz|blad|cel|zakres|decyzja|zadanie|ryzyko|todo|note)$/i;

/**
 * Parses lines of Fireflies/Notion/plaintext transcripts into normalized turns:
 * supports `[MM:SS] Speaker: text`, `Speaker · MM:SS text`, `Speaker (MM:SS): text`,
 * `Speaker: text`, and unattributed lines (`speaker: ''`, `ambiguousSpeaker: true`).
 */
export function parseTranscriptTurns(transcriptText) {
  const lines = String(transcriptText ?? '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map(l => sanitizePlain(l, 1200))
    .filter(Boolean);

  const turns = [];
  const timestampsSec = [];

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    let tsText = '';
    let tsSeconds = null;
    let speaker = '';
    let text = raw;
    let speakerConfidence = 'none';

    const mBracketTsSpeaker = /^\[(\d{1,2}:\d{2}(?::\d{2})?)\]\s+([^\[:]{2,40}):\s+(.+)$/.exec(raw);
    const mSpeakerDotTs = /^([\p{L}\p{N}][\p{L}\p{N}._' -]{1,36})\s*[·|]\s*(\d{1,2}:\d{2}(?::\d{2})?)\s+(.+)$/u.exec(raw);
    const mSpeakerParenTs = /^([\p{L}\p{N}][\p{L}\p{N}._' -]{1,36})\s*\((\d{1,2}:\d{2}(?::\d{2})?)\):\s*(.+)$/u.exec(raw);
    const mTsOnly = /^\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?\s+(.+)$/.exec(raw);
    const mSpeakerColon = /^([\p{L}][\p{L}\p{N}._' -]{1,34}):\s+(.+)$/u.exec(raw);

    if (mBracketTsSpeaker) {
      tsText = mBracketTsSpeaker[1];
      speaker = sanitizePlain(mBracketTsSpeaker[2], 40);
      text = sanitizePlain(mBracketTsSpeaker[3], 1000);
    } else if (mSpeakerDotTs) {
      speaker = sanitizePlain(mSpeakerDotTs[1], 40);
      tsText = mSpeakerDotTs[2];
      text = sanitizePlain(mSpeakerDotTs[3], 1000);
    } else if (mSpeakerParenTs) {
      speaker = sanitizePlain(mSpeakerParenTs[1], 40);
      tsText = mSpeakerParenTs[2];
      text = sanitizePlain(mSpeakerParenTs[3], 1000);
    } else if (mTsOnly) {
      tsText = mTsOnly[1];
      text = sanitizePlain(mTsOnly[2], 1000);
    } else if (mSpeakerColon && !NON_SPEAKER_LABELS.test(foldDiacritics(mSpeakerColon[1]))) {
      speaker = sanitizePlain(mSpeakerColon[1], 40);
      text = sanitizePlain(mSpeakerColon[2], 1000);
    }

    if (speaker && NON_SPEAKER_LABELS.test(foldDiacritics(speaker))) {
      speaker = '';
    }
    if (speaker && !/^speaker\s*\d*$/i.test(speaker) && !/^m[oó]wca\s*\d*$/i.test(speaker)) {
      speakerConfidence = 'explicit';
    } else if (speaker) {
      // Generic "Speaker 1" / "Mówca A" is low confidence for identity attribution.
      speakerConfidence = 'generic';
    }

    if (tsText) {
      const parts = tsText.split(':').map(n => Number.parseInt(n, 10));
      if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
        tsSeconds = parts[0] * 60 + parts[1];
      } else if (parts.length === 3 && parts.every(Number.isFinite)) {
        tsSeconds = parts[0] * 3600 + parts[1] * 60 + parts[2];
      }
      if (Number.isFinite(tsSeconds)) timestampsSec.push(tsSeconds);
    }

    turns.push({
      index: i,
      raw,
      speaker,
      speakerConfidence,
      ambiguousSpeaker: speakerConfidence !== 'explicit',
      timestamp: tsText,
      timestampSeconds: tsSeconds,
      text
    });
  }

  let monotonicCount = 0;
  for (let i = 1; i < timestampsSec.length; i++) {
    if (timestampsSec[i] >= timestampsSec[i - 1]) monotonicCount++;
  }
  const hasReliableTimestamps = timestampsSec.length >= 2 && monotonicCount === timestampsSec.length - 1;
  const durationSeconds = hasReliableTimestamps
    ? Math.max(0, timestampsSec[timestampsSec.length - 1] - timestampsSec[0])
    : null;

  const explicitSpeakers = turns.filter(t => !t.ambiguousSpeaker).length;
  const speakerAttributionCoverage = turns.length > 0 ? Number((explicitSpeakers / turns.length).toFixed(2)) : 0;

  return {
    turns,
    hasReliableTimestamps,
    durationSeconds,
    speakerAttributionCoverage,
    timestampCount: timestampsSec.length
  };
}

export function extractExplicitOwner(text, fallbackSpeaker = '') {
  const s = sanitizePlain(text, 500);
  const explicitMatch =
    /(?:właściciel|wlasciciel|owner|odpowiada|odpowiedzialny|assigned to|przypisano do)\s*[:=]?\s*([A-ZŁŚŻŹĆŃ][\p{L}.'-]{1,28}(?:\s+[A-ZŁŚŻŹĆŃ][\p{L}.'-]{1,28})?)/iu.exec(s)
    || /@([\p{L}][\p{L}._-]{1,28})/u.exec(s);
  if (explicitMatch) {
    const candidate = sanitizePlain(explicitMatch[1], 40);
    if (candidate && !NON_SPEAKER_LABELS.test(foldDiacritics(candidate))) {
      return { owner: candidate, missing: false };
    }
  }
  // Direct self-commitment ("Ja wyślę / Przygotuję / I'll send") when speaker is explicitly known.
  if (fallbackSpeaker && /(?<![\p{L}\p{N}_])(?:ja\s+(?:zrobi|wyśl|przygotuj|sprawdz|ogarn|napisz|dostarcz|prześl|zaktualizuj|odpowie|założ)|(?:wyślę|przygotuję|prześlę|sprawdzę|dostarczę|zaktualizuję|zrobię|odpowiem|założę)(?![\p{L}\p{N}_])|i\s*(?:'ll|will)\s+(?:send|prepare|check|share|create|update|follow|deliver))/iu.test(s)) {
    return { owner: fallbackSpeaker, missing: false };
  }
  return { owner: '', missing: true };
}

export function extractExplicitDeadline(text) {
  const s = sanitizePlain(text, 500);
  const isoMatch = /(?<![\p{L}\p{N}_])(20\d{2}-\d{2}-\d{2})(?![\p{L}\p{N}_])/.exec(s);
  if (isoMatch) return { deadline: isoMatch[1], missing: false };

  const plDateMatch = /(?<![\p{L}\p{N}_])(\d{1,2}\.\d{2}(?:\.20\d{2})?|\d{1,2}\s+(?:stycznia|lutego|marca|kwietnia|maja|czerwca|lipca|sierpnia|września|października|listopada|grudnia))(?![\p{L}\p{N}_])/iu.exec(s);
  if (plDateMatch) return { deadline: sanitizePlain(plDateMatch[1], 40), missing: false };

  const weekdayOrRel = /(?<![\p{L}\p{N}_])((?:do|by|before|przed|due|na|jusqu'(?:au|à))\s+(?:poniedziałku|wtorku|środy|czwartku|piątku|końca tygodnia|końca dnia|jutra|Monday|Tuesday|Wednesday|Thursday|Friday|tomorrow|EOD|EOW|lundi|mardi|mercredi|jeudi|vendredi|demain)(?:\s+\d{1,2}:\d{2})?|tomorrow|jutro|EOD|EOW)(?![\p{L}\p{N}_])/iu.exec(s);
  if (weekdayOrRel) return { deadline: sanitizePlain(weekdayOrRel[1], 40), missing: false };

  return { deadline: '', missing: true };
}
