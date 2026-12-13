/**
 * FF-094. Contracts for the Fireflies realtime transcription event.
 * Docs: https://docs.fireflies.ai/realtime-api/event-schema
 * The source does NOT expose a revision number or a guaranteed end-of-turn signal.
 */
export class ValidationError extends Error {
  constructor(code) {
    // Deliberately do not include user-provided text, token or event values.
    super(`Invalid Fireflies event: ${code}`);
    this.name = 'ValidationError';
    this.code = code;
  }
}

function requiredString(value, field, maxLength = 256) {
  if (typeof value !== 'string' || !value.trim()) throw new ValidationError(field);
  if (value.length > maxLength) throw new ValidationError(`${field}_too_long`);
  return value.trim();
}

function nonnegativeFinite(value, field) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new ValidationError(field);
  }
  return value;
}

/**
 * Normalize without logging or persisting contents. Unknown fields are ignored.
 * @param {unknown} input
 * @param {string} expectedMeetingId
 * @returns {{meetingId:string,chunkId:string,text:string,speakerLabel:string|null,startSeconds:number,endSeconds:number}}
 */
export function normalizeBroadcast(input, expectedMeetingId) {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new ValidationError('payload');
  }
  const p = input;
  const meetingId = requiredString(p.transcript_id, 'transcript_id');
  if (meetingId !== requiredString(expectedMeetingId, 'active_meeting_id')) {
    throw new ValidationError('other_meeting');
  }
  const chunkId = requiredString(p.chunk_id, 'chunk_id');
  if (typeof p.text !== 'string' || p.text.length > 20_000) {
    throw new ValidationError('text');
  }
  const startSeconds = nonnegativeFinite(p.start_time, 'start_time');
  const endSeconds = nonnegativeFinite(p.end_time, 'end_time');
  if (endSeconds < startSeconds) throw new ValidationError('time_range');
  const speakerLabel = typeof p.speaker_name === 'string'
    ? p.speaker_name.slice(0, 128).trim() || null
    : null;
  return Object.freeze({
    meetingId, chunkId, text: p.text, speakerLabel, startSeconds, endSeconds
  });
}

/** @param {string} meetingId */
export function newSessionState(meetingId) {
  return Object.freeze({ meetingId: requiredString(meetingId, 'meeting_id'), status: 'idle' });
}

export const SESSION_STATUSES = Object.freeze([
  'idle', 'connecting', 'connected', 'disconnected', 'paused', 'stopped', 'error'
]);
