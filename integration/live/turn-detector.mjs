/**
 * FF-112: end-of-turn detection for Live Copilot.
 *
 * The Fireflies realtime source gives no end-of-turn signal and no raw audio
 * (see modules/live-copilot/src/contracts.js). A turn is therefore inferred
 * from what the stream does expose:
 *   - a change of speaker label,
 *   - silence: no new or corrected chunk for a while (wall clock of arrival),
 *     or a gap on the source timeline between chunks of the same speaker,
 *   - how the text ends: a complete sentence closes sooner than one ending on
 *     a conjunction, comma or filler, which usually means the speaker goes on,
 *   - a hard cap for monologues.
 * Overlapping speech (time ranges of two speakers intersect) is flagged, never
 * resolved to a "certain" speaker. Corrections to a chunk of an already closed
 * turn produce `turn.revised`, so a hint built on the old text can be dropped.
 *
 * Privacy: text lives only in memory, bounded, and is never logged. reset()
 * clears it (meeting change, pause, stop).
 */

export const TURN_DEFAULTS = Object.freeze({
  quietCompleteMs: 900,      // "…?" / "…." then silence
  quietNeutralMs: 1500,      // no final punctuation
  quietIncompleteMs: 3000,   // ends on "i", "że", ",", "yyy" …
  sourceGapSeconds: 1.5,     // same speaker, gap on the source timeline
  continuationSeconds: 3,    // same speaker resumes soon after a closed turn
  overlapToleranceSeconds: 0.3,
  maxTurnSeconds: 60,
  keepClosedTurns: 30
});

const foldWord = w => w.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/ł/g, 'l');
const INCOMPLETE_WORDS = new Set(((
  'i oraz ale że bo czy albo lub który która które którzy żeby aby jeśli jeżeli gdy kiedy więc a to ten ta tego ' +
  'w we na do z ze o od po przez dla przy za pod nad u ' +
  'and but or so because that which who if when the a an to of with for in on at by from ' +
  'yyy eee yyyy eeee hmm em um uh erm ' +
  // a modal or auxiliary with nothing after it: the speaker has not said what yet
  'moge mozesz moze mozemy mozecie moga moglbym moglabym moglbys moglabys moglby moglaby moglibysmy mogliby ' +
  'chce chcesz chcemy chcialbym chcialabym chcielibysmy musze musimy musicie trzeba powinienem powinnismy bedziemy bedziesz ' +
  'can could would should will must might shall cannot couldn wouldn shouldn'
).split(' ')).map(foldWord));

/** How does the text end? 'complete' | 'neutral' | 'incomplete'. */
export function classifyEnding(text) {
  const t = String(text || '').trim();
  if (!t) return 'incomplete';
  if (/(\.\.\.|…|[,;:\-–—])["'”’)]*$/u.test(t)) return 'incomplete';
  if (/[.?!]["'”’)]*$/u.test(t)) return 'complete';
  const last = foldWord(t).match(/[\p{L}]+$/u)?.[0];
  if (last && INCOMPLETE_WORDS.has(last)) return 'incomplete';
  return 'neutral';
}

function joinText(chunks) {
  return chunks.map(c => c.text.trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

export class TurnDetector {
  #opts;
  #self;
  #open = null;          // { chunks: Map<chunkId, chunk>, speakerLabel, lastArrivalMs, overlap }
  #closed = [];          // recent closed turns (bounded)
  #chunkToTurn = new Map();
  #seq = 0;

  /**
   * @param {{ selfSpeakerLabels?: string[] } & Partial<typeof TURN_DEFAULTS>} [options]
   */
  constructor({ selfSpeakerLabels = [], ...options } = {}) {
    this.#opts = { ...TURN_DEFAULTS, ...options };
    this.#self = new Set(selfSpeakerLabels.map(s => String(s).trim().toLowerCase()).filter(Boolean));
  }

  get openTurn() { return this.#open ? this.#snapshotOpen() : null; }

  /**
   * Feed one normalized chunk (TranscriptBuffer/normalizeBroadcast shape).
   * @param {{chunkId:string,text:string,speakerLabel:string|null,startSeconds:number,endSeconds:number}} chunk
   * @param {number} arrivalMs monotonic client time of arrival
   * @returns {Array<{type:'turn.closed',turn:object}|{type:'turn.revised',turn:object}>}
   */
  ingest(chunk, arrivalMs) {
    if (!chunk || typeof chunk.chunkId !== 'string' || typeof chunk.text !== 'string') throw new TypeError('invalid_chunk');
    if (!Number.isFinite(arrivalMs)) throw new TypeError('invalid_arrival');
    const out = [];
    const item = {
      chunkId: chunk.chunkId,
      text: chunk.text,
      speakerLabel: chunk.speakerLabel ?? null,
      startSeconds: Number(chunk.startSeconds) || 0,
      endSeconds: Math.max(Number(chunk.endSeconds) || 0, Number(chunk.startSeconds) || 0)
    };

    // Poll first: a late chunk must not keep alive a turn that already went quiet,
    // and a correction arriving after that silence must revise the closed turn.
    out.push(...this.poll(arrivalMs));

    // Correction of a chunk in a turn that is already closed.
    const closedId = this.#chunkToTurn.get(item.chunkId);
    if (closedId && !(this.#open?.chunks.has(item.chunkId))) {
      const turn = this.#closed.find(t => t.turnId === closedId);
      if (turn) {
        const chunks = turn._chunks.map(c => (c.chunkId === item.chunkId ? item : c));
        const text = joinText(chunks);
        if (text !== turn.text) {
          const revised = this.#freeze({ ...turn, _chunks: chunks, text, revision: turn.revision + 1, endsAs: classifyEnding(text) });
          this.#closed[this.#closed.indexOf(turn)] = revised;
          out.push({ type: 'turn.revised', turn: this.#public(revised) });
        }
        return out;
      }
    }

    const open = this.#open;
    if (open) {
      const sameSpeaker = open.speakerLabel === item.speakerLabel;
      const correction = open.chunks.has(item.chunkId);
      const lastEnd = Math.max(...[...open.chunks.values()].map(c => c.endSeconds));
      const gap = item.startSeconds - lastEnd;
      if (correction) {
        open.chunks.set(item.chunkId, item);
        open.lastArrivalMs = arrivalMs;
        return out;
      }
      if (!sameSpeaker) {
        const overlapping = item.startSeconds < lastEnd - this.#opts.overlapToleranceSeconds;
        if (overlapping) open.overlap = true;
        out.push(this.#close('speaker_change', arrivalMs));
        this.#start(item, arrivalMs, overlapping);
        return out;
      }
      if (gap >= this.#opts.sourceGapSeconds) {
        out.push(this.#close('silence', arrivalMs));
        this.#start(item, arrivalMs, false);
        return out;
      }
      open.chunks.set(item.chunkId, item);
      open.lastArrivalMs = arrivalMs;
      const first = Math.min(...[...open.chunks.values()].map(c => c.startSeconds));
      if (item.endSeconds - first >= this.#opts.maxTurnSeconds) out.push(this.#close('max_length', arrivalMs));
      return out;
    }
    this.#start(item, arrivalMs, false);
    return out;
  }

  /** Close the open turn if it has been quiet long enough. */
  poll(nowMs) {
    const open = this.#open;
    if (!open || !Number.isFinite(nowMs)) return [];
    const ending = classifyEnding(joinText([...open.chunks.values()]));
    const quiet = ending === 'complete' ? this.#opts.quietCompleteMs
      : ending === 'neutral' ? this.#opts.quietNeutralMs : this.#opts.quietIncompleteMs;
    return nowMs - open.lastArrivalMs >= quiet ? [this.#close('silence', nowMs)] : [];
  }

  /** Close whatever is open (e.g. user pressed the hotkey, or Live stops). */
  flush(nowMs = 0) {
    return this.#open ? [this.#close('flush', nowMs)] : [];
  }

  /** Meeting change / pause / stop: drop all text from memory. */
  reset() {
    this.#open = null;
    this.#closed = [];
    this.#chunkToTurn.clear();
  }

  #start(item, arrivalMs, overlap) {
    this.#open = { chunks: new Map([[item.chunkId, item]]), speakerLabel: item.speakerLabel, lastArrivalMs: arrivalMs, overlap };
  }

  #snapshotOpen() {
    const chunks = [...this.#open.chunks.values()];
    return Object.freeze({ speakerLabel: this.#open.speakerLabel, text: joinText(chunks), endsAs: classifyEnding(joinText(chunks)) });
  }

  #close(closedBy, atMs) {
    const open = this.#open;
    this.#open = null;
    const chunks = [...open.chunks.values()].sort((a, b) => a.startSeconds - b.startSeconds || a.endSeconds - b.endSeconds);
    const text = joinText(chunks);
    const startSeconds = chunks[0].startSeconds;
    const endSeconds = Math.max(...chunks.map(c => c.endSeconds));
    const prev = this.#closed[this.#closed.length - 1];
    const continuationOf = prev && prev.speakerLabel === open.speakerLabel && open.speakerLabel !== null &&
      startSeconds - prev.endSeconds <= this.#opts.continuationSeconds ? prev.turnId : null;
    const label = open.speakerLabel;
    const turn = this.#freeze({
      turnId: `t${++this.#seq}`,
      speakerLabel: label,
      speakerKnown: label !== null,
      isSelf: label !== null && this.#self.has(label.trim().toLowerCase()),
      text,
      chunkIds: chunks.map(c => c.chunkId),
      startSeconds,
      endSeconds,
      closedBy,
      endsAs: classifyEnding(text),
      overlap: Boolean(open.overlap),
      continuationOf,
      revision: 1,
      closedAtMs: atMs,
      _chunks: chunks
    });
    this.#closed.push(turn);
    for (const c of chunks) this.#chunkToTurn.set(c.chunkId, turn.turnId);
    while (this.#closed.length > this.#opts.keepClosedTurns) {
      const old = this.#closed.shift();
      for (const id of old.chunkIds) if (this.#chunkToTurn.get(id) === old.turnId) this.#chunkToTurn.delete(id);
    }
    return { type: 'turn.closed', turn: this.#public(turn) };
  }

  #freeze(t) { return Object.freeze({ ...t }); }

  #public(t) {
    const { _chunks, ...rest } = t;
    return Object.freeze({ ...rest, chunkIds: Object.freeze([...rest.chunkIds]) });
  }
}
