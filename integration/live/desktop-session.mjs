/** In-memory session for an explicitly captured desktop transcript. */
import { selectTranscriptContext } from './transcript-context.mjs';
export class DesktopSession {
  #text = '';
  #chunks = null;
  #revision = 0;
  #meetingId = 'fireflies-desktop';
  #epoch = 0;
  #stopped = false;

  get status() { return this.#stopped ? 'stopped' : 'connected'; }
  get gapDetected() { return false; }

  update(text, { meetingId = null, epoch = null, chunks = null } = {}) {
    if (this.#stopped || typeof text !== 'string' || !text.trim() || text.includes('\0')) {
      return false;
    }
    if (typeof meetingId === 'string' && meetingId.trim() && meetingId.trim().length <= 80 && !meetingId.includes('\0')) {
      this.#meetingId = meetingId.trim();
    }
    if (Number.isInteger(epoch) && epoch >= 0) {
      this.#epoch = epoch;
    }
    // Limit the amount kept in memory and preserve the most recent context.
    this.#text = selectTranscriptContext(text, 12000);
    if (Array.isArray(chunks)) {
      this.#chunks = chunks
        .filter(c => c && typeof c.chunkId === 'string' && c.chunkId.trim() && typeof c.text === 'string' && c.text.trim())
        .map(c => ({
          chunkId: c.chunkId.trim(),
          text: c.text,
          ...(typeof c.speakerLabel === 'string' && c.speakerLabel.trim() ? { speakerLabel: c.speakerLabel.trim() } : {}),
          revision: this.#revision + 1
        }));
    } else {
      this.#chunks = null;
    }
    this.#revision++;
    return true;
  }

  safeSnapshot({ maxChars = 3000 } = {}) {
    if (this.#stopped) return { ok: false };
    const text = selectTranscriptContext(this.#text, maxChars);
    return { ok: true, snapshot: {
      // Uses the resolved recording/session bucket (FF-060) when identified, else conservative default.
      meetingId: this.#meetingId, epoch: this.#epoch, changeSequence: this.#revision,
      latestEndSeconds: 0, text,
      chunks: text ? (this.#chunks ?? [{ chunkId: 'desktop', revision: this.#revision }]) : []
    } };
  }

  acknowledgeGap() { return false; }
  clear() { this.#text = ''; this.#chunks = null; }
  stop() { this.#stopped = true; this.#text = ''; this.#chunks = null; this.#meetingId = 'fireflies-desktop'; this.#epoch = 0; }
}
