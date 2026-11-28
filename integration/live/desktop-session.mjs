/** In-memory session for an explicitly captured desktop transcript. */
import { selectTranscriptContext } from './transcript-context.mjs';
export class DesktopSession {
  #text = '';
  #revision = 0;
  #stopped = false;

  get status() { return this.#stopped ? 'stopped' : 'connected'; }
  get gapDetected() { return false; }

  update(text) {
    if (this.#stopped || typeof text !== 'string' || !text.trim() || text.includes('\0')) {
      return false;
    }
    // Limit the amount kept in memory and preserve the most recent context.
    this.#text = selectTranscriptContext(text, 12000);
    this.#revision++;
    return true;
  }

  safeSnapshot({ maxChars = 3000 } = {}) {
    if (this.#stopped) return { ok: false };
    const text = selectTranscriptContext(this.#text, maxChars);
    return { ok: true, snapshot: {
      // Without a reliable desktop meeting ID, share a conservative budget bucket.
      meetingId: 'fireflies-desktop', epoch: 0, changeSequence: this.#revision,
      latestEndSeconds: 0, text,
      chunks: text ? [{ chunkId: 'desktop', revision: this.#revision }] : []
    } };
  }

  acknowledgeGap() { return false; }
  clear() { this.#text = ''; }
  stop() { this.#stopped = true; this.#text = ''; }
}
