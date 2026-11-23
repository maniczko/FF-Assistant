import { normalizeBroadcast, ValidationError } from './contracts.js';

/**
 * FF-097 (mock-tested portion). Live transcription buffer.
 * - one active meeting, chunks keyed by Fireflies chunk_id
 * - same chunk_id + changed content => local revision; exact duplicates ignored
 * - chronological snapshots by start_time; bounded in-memory storage
 * - no persistence, no automated AI calls, no logging of transcript text
 * NOTE: Fireflies has no source sequence/revision field. Network-late stale updates
 * cannot be distinguished from genuine newer corrections: last arrival wins.
 */
export class TranscriptBuffer {
  #meetingId;
  #maxChunks;
  #chunks = new Map();
  #seq = 0;
  #epoch = 0;
  #changeSeq = 0;
  #stats = { inserted: 0, changed: 0, duplicates: 0, rejected: 0, evicted: 0 };

  constructor({ meetingId, maxChunks = 500 } = {}) {
    if (!Number.isInteger(maxChunks) || maxChunks < 1 || maxChunks > 10_000) {
      throw new RangeError('maxChunks must be an integer in [1, 10000]');
    }
    this.#meetingId = meetingId;
    // Validate the meeting identifier early (before reading any events).
    normalizeBroadcast({ transcript_id: meetingId, chunk_id: '_validation', text: '',
      start_time: 0, end_time: 0 }, meetingId);
    this.#maxChunks = maxChunks;
  }

  get meetingId() { return this.#meetingId; }
  get size() { return this.#chunks.size; }
  get stats() { return Object.freeze({ ...this.#stats }); }

  ingest(raw) {
    let event;
    try {
      event = normalizeBroadcast(raw, this.#meetingId);
    } catch (error) {
      this.#stats.rejected++;
      throw error;
    }
    const previous = this.#chunks.get(event.chunkId);
    if (previous && previous.text === event.text &&
        previous.startSeconds === event.startSeconds &&
        previous.endSeconds === event.endSeconds &&
        previous.speakerLabel === event.speakerLabel) {
      this.#stats.duplicates++;
      return Object.freeze({ kind: 'duplicate', chunkId: event.chunkId,
        revision: previous.revision, size: this.size });
    }

    const revision = previous ? previous.revision + 1 : 1;
    const order = previous ? previous.order : ++this.#seq;
    const item = { ...event, revision, order };
    // Refresh insertion-order on corrections, so eviction discards least recently updated.
    if (previous) this.#chunks.delete(event.chunkId);
    this.#chunks.set(event.chunkId, item);
    if (previous) this.#stats.changed++; else this.#stats.inserted++;
    this.#changeSeq++;

    while (this.#chunks.size > this.#maxChunks) {
      const first = this.#chunks.keys().next().value;
      this.#chunks.delete(first);
      this.#stats.evicted++;
    }
    return Object.freeze({ kind: previous ? 'corrected' : 'new',
      chunkId: event.chunkId, revision, size: this.size });
  }

  /** Snapshot is a copy, not a mutable reference to the buffer. */
  snapshot({ windowSeconds = 60, maxChars = 12000 } = {}) {
    if (typeof windowSeconds !== 'number' || !Number.isFinite(windowSeconds) ||
        windowSeconds <= 0 || windowSeconds > 24 * 3600) {
      throw new RangeError('invalid windowSeconds');
    }
    if (!Number.isInteger(maxChars) || maxChars < 1 || maxChars > 1_000_000) {
      throw new RangeError('invalid maxChars');
    }
    const chunks = Array.from(this.#chunks.values());
    const latest = chunks.reduce((max, c) => Math.max(max, c.endSeconds), 0);
    const minEnd = latest - windowSeconds;
    const selected = chunks.filter(c => c.endSeconds >= minEnd)
      .sort((a, b) => a.startSeconds - b.startSeconds || a.endSeconds - b.endSeconds || a.order - b.order);

    // Preserve the most recent material when exceeding token/size budget.
    // A single oversized chunk is omitted rather than silently truncated.
    let used = 0;
    const bounded = [];
    for (let i = selected.length - 1; i >= 0; i--) {
      const c = selected[i];
      const line = `${c.speakerLabel || 'Mówca'}: ${c.text}`;
      if (used + line.length + 1 > maxChars) break;
      used += line.length + 1;
      bounded.push({ ...c });
    }
    bounded.reverse();
    const result = {
      meetingId: this.#meetingId,
      epoch: this.#epoch,
      changeSequence: this.#changeSeq,
      latestEndSeconds: latest,
      chunks: bounded.map(c => Object.freeze({
        chunkId: c.chunkId, text: c.text, speakerLabel: c.speakerLabel,
        startSeconds: c.startSeconds, endSeconds: c.endSeconds, revision: c.revision
      })),
      text: bounded.map(c => `${c.speakerLabel || 'Mówca'}: ${c.text}`).join('\n'),
      truncatedByBudget: bounded.length < selected.length,
    };
    return Object.freeze({ ...result, chunks: Object.freeze(result.chunks) });
  }

  /** Detect revisions/removals/meeting switches in a previously generated hint's source. */
  isSnapshotCurrent(snapshot) {
    if (!snapshot || snapshot.meetingId !== this.#meetingId || snapshot.epoch !== this.#epoch ||
        snapshot.changeSequence !== this.#changeSeq) return false;
    return snapshot.chunks.every(c => this.#chunks.get(c.chunkId)?.revision === c.revision);
  }

  /** Meeting switches and stopping Live must clear text from in-memory state. */
  reset(meetingId = this.#meetingId) {
    normalizeBroadcast({ transcript_id: meetingId, chunk_id: '_validation', text: '',
      start_time: 0, end_time: 0 }, meetingId);
    this.#chunks.clear();
    this.#meetingId = meetingId;
    this.#seq = 0;
    this.#epoch++;
    this.#changeSeq++;
  }
}
