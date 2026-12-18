/**
 * FF-115: when may an automatic hint run, and how long is it valid.
 *
 *  - single-flight: at most one hint is generated at a time,
 *  - queue of at most 1: a newer trigger replaces the queued one ("superseded"),
 *  - cooldown between automatic triggers, and a budget per rolling window,
 *  - dedupe: the same question asked again within a few minutes does not fire,
 *  - validity: a delivered hint expires after a TTL; a newer hint, a revised or
 *    continued source turn, pause and stop invalidate it,
 *  - no loops: own speech never triggers, and a turn that repeats a hint we just
 *    showed (read aloud by the user or leaking back as audio) is ignored.
 * Covers LC-Q17, Q20, Q21, Q22 together with the turn detector and classifier.
 *
 * Only hashed tokens are kept for dedupe/echo checks, never the text itself.
 */
import { createHash } from 'node:crypto';

export const POLICY_DEFAULTS = Object.freeze({
  cooldownMs: 20_000,
  windowMs: 600_000,
  maxPerWindow: 6,          // automatic starts per 10 minutes
  maxOffersPerWindow: 10,   // FF-116 offers shown per 10 minutes (an offer sends nothing; it only costs attention)
  dedupeWindowMs: 300_000,
  dedupeThreshold: 0.6,
  echoWindowMs: 120_000,
  echoThreshold: 0.7,
  hintTtlMs: 90_000,        // a shown hint goes stale after this
  queueTtlMs: 30_000,       // a queued question older than this is no longer worth answering
  jobTimeoutMs: 20_000      // generation that takes longer is abandoned
});

const STOP = new Set(('a i w we z ze o na do to ten ta te tego tej czy jak co sie nie tak jest sa bedzie byl byla ' +
  'mozemy mozesz moze prosze juz tez jeszcze no ale bo ze the a an of to in on at for is are be can could would you we i it this that do does').split(' '));
const fold = s => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').replace(/ł/g, 'l').toLowerCase();
const h = s => createHash('sha256').update(s).digest('hex').slice(0, 16);

// Facts that make two similar questions different: numbers, number words, months, weekdays, negation.
const FACT = /^(\d[\d.,:]*%?|jed(?:en|na|no)|dw(?:a|ie|óch|och)|trz(?:y|ech)|czter(?:y|ech)|piec|pieciu|szesc|siedem|osiem|dziewiec|dziesiec|pol|one|two|three|four|five|six|seven|eight|nine|half|stycz\w*|lut\w*|marc\w*|kwiet\w*|maj\w*|czerw\w*|lip\w*|sierp\w*|wrzes\w*|pazdzier\w*|listopad\w*|grud\w*|january|february|march|april|may|june|july|august|september|october|november|december|poniedzial\w*|wtor\w*|srod\w*|czwart\w*|piat\w*|sobot\w*|niedziel\w*|monday|tuesday|wednesday|thursday|friday|saturday|sunday|jutr\w*|dzis\w*|tomorrow|today|nie|not|never|nigdy|bez|without)$/;
// 'ten' and 'no' are left out on purpose: in Polish they are 'this' and 'well'.

/** Hashed content tokens (stems) plus a hashed set of facts; never the text itself. */
export function topicKey(text) {
  const words = fold(text).match(/[\p{L}\p{N}]+/gu) || [];
  const key = new Set(words.filter(w => /\d/.test(w) || (w.length > 2 && !STOP.has(w))).map(w => h(w.length > 5 && !/\d/.test(w) ? w.slice(0, 5) : w)));
  key.facts = h(JSON.stringify(words.filter(w => FACT.test(w)).map(w => (/\d/.test(w) ? w : w.slice(0, 5))).sort()));
  return key;
}

/** 0..1 overlap of content tokens; 0 when the facts differ (another date, number or a negation). */
export function similarity(a, b) {
  if (!a.size || !b.size) return 0;
  if (a.facts !== undefined && b.facts !== undefined && a.facts !== b.facts) return 0;
  let common = 0;
  for (const x of a) if (b.has(x)) common++;
  return common / Math.min(a.size, b.size);
}

export function createHintPolicy({ now = Date.now, ...options } = {}) {
  const o = { ...POLICY_DEFAULTS, ...options };
  let seq = 0;
  let paused = false;
  let active = null;      // { jobId, turnId, key, startedAt }
  let queued = null;      // { turn, classification, key, at }
  let shown = null;       // { jobId, turnId, expiresAt }
  let triggers = [];      // { turnId, key, at, kind }
  let echoes = [];        // { key, at }
  const counts = {};
  const count = k => { counts[k] = (counts[k] || 0) + 1; };
  const drop = reason => { count(`drop_${reason}`); return Object.freeze({ action: 'drop', reason }); };

  function prune(t) {
    triggers = triggers.filter(x => t - x.at < Math.max(o.windowMs, o.dedupeWindowMs));
    echoes = echoes.filter(x => t - x.at < o.echoWindowMs);
    if (active && t - active.startedAt > o.jobTimeoutMs) { count('job_timeout'); active = null; }
  }

  function invalidateShown(reason) {
    if (!shown) return [];
    const inv = { jobId: shown.jobId, reason };
    shown = null;
    count(`invalidate_${reason}`);
    return [inv];
  }

  /** Forget a trigger so its revised/continued version is not a "duplicate"; refund its budget slot. */
  function release(turnId) {
    const out = { cancel: [], invalidate: [] };
    triggers = triggers.filter(x => x.turnId !== turnId);
    if (active?.turnId === turnId) { out.cancel.push({ jobId: active.jobId, reason: 'source_revised' }); active = null; count('cancel_source_revised'); }
    if (queued?.turn.turnId === turnId) queued = null;
    if (shown?.turnId === turnId) out.invalidate.push(...invalidateShown('source_revised'));
    return out;
  }

  function start(turn, classification, key, t, extra = {}, kind = 'auto') {
    const jobId = `j${++seq}`;
    const invalidate = [...(extra.invalidate || []), ...invalidateShown('superseded')];
    active = { jobId, turnId: turn.turnId, key, startedAt: t };
    if (kind === 'accepted') {
      // The trigger is already recorded as an offer; mark it so the auto budget and cooldown ignore it.
      const rec = triggers.find(x => x.turnId === turn.turnId && x.kind === 'offer');
      if (rec) rec.kind = 'accepted'; else triggers.push({ turnId: turn.turnId, key, at: t, kind });
    } else triggers.push({ turnId: turn.turnId, key, at: t, kind });
    count(kind === 'accepted' ? 'start_accepted' : 'start');
    return Object.freeze({ action: 'start', jobId, turnId: turn.turnId, intent: classification.intent,
      cancel: Object.freeze(extra.cancel || []), invalidate: Object.freeze(invalidate) });
  }

  function admit(turn, classification, key, t, extra) {
    const recent = triggers.filter(x => t - x.at < o.windowMs);
    const isOffer = classification.trigger === 'offer';
    if (isOffer ? recent.filter(x => x.kind !== 'auto').length >= o.maxOffersPerWindow
      : recent.filter(x => x.kind === 'auto').length >= o.maxPerWindow) return drop(isOffer ? 'offer_budget' : 'budget');
    if (isOffer) {
      triggers.push({ turnId: turn.turnId, key, at: t, kind: 'offer' });
      count('offer');
      return Object.freeze({ action: 'offer', turnId: turn.turnId, intent: classification.intent,
        cancel: Object.freeze(extra.cancel || []), invalidate: Object.freeze(extra.invalidate || []) });
    }
    const last = triggers.filter(x => x.kind === 'auto').at(-1);
    const cooling = last && t - last.at < o.cooldownMs && !extra.bypassCooldown;
    if (active || cooling) {
      if (queued) count('drop_superseded');
      queued = { turn, classification, key, at: t, extra };
      count('queue');
      return Object.freeze({ action: 'queue', reason: active ? 'busy' : 'cooldown', turnId: turn.turnId,
        cancel: Object.freeze(extra.cancel || []), invalidate: Object.freeze(extra.invalidate || []) });
    }
    return start(turn, classification, key, t, extra);
  }

  function pause() {
    paused = true;
    const out = { cancel: active ? [{ jobId: active.jobId, reason: 'paused' }] : [], invalidate: invalidateShown('paused') };
    active = null;
    queued = null;
    return Object.freeze(out);
  }

  return {
    /**
     * @param {object} turn closed turn from TurnDetector
     * @param {object} classification result of classifyTurn
     * @returns {{action:'start'|'offer'|'queue'|'drop', reason?:string, jobId?:string, cancel?:object[], invalidate?:object[]}}
     */
    consider(turn, classification) {
      const t = now();
      prune(t);
      if (paused) return drop('paused');
      if (!turn || !classification) return drop('invalid');
      if (turn.isSelf) return drop('own_speech');
      const key = topicKey(turn.text);
      if (echoes.some(e => similarity(e.key, key) >= o.echoThreshold)) return drop('echo_of_hint');
      if (classification.trigger === 'none') return drop('no_trigger');

      // Afterthought to a question we already reacted to: replace, don't add.
      let extra = {};
      if (turn.continuationOf && triggers.some(x => x.turnId === turn.continuationOf)) {
        const r = release(turn.continuationOf);
        extra = { ...r, bypassCooldown: true };
        count('continuation');
      } else if (triggers.some(x => t - x.at < o.dedupeWindowMs && similarity(x.key, key) >= o.dedupeThreshold)) {
        return drop('duplicate');
      }
      return admit(turn, classification, key, t, extra);
    },

    /**
     * FF-116: the user accepted an offer for `turn`. The user asked for it, so the auto cooldown,
     * budget and queue do not apply; the single-flight rule does: a running job is cancelled.
     */
    accept(turn, classification) {
      const t = now();
      prune(t);
      if (paused) return drop('paused');
      if (!turn || turn.isSelf) return drop('invalid');
      const extra = { cancel: [] };
      if (active) { extra.cancel.push({ jobId: active.jobId, reason: 'superseded_by_user' }); count('cancel_superseded_by_user'); active = null; }
      if (queued) { queued = null; count('drop_superseded'); }
      return start(turn, classification, topicKey(turn.text), t, extra, 'accepted');
    },

    /** The user dismissed an offer: it stays recorded, so the same question is not offered again (dedupe). */
    dismiss() { count('offer_dismissed'); },

    /** A closed turn was corrected (turn.revised). Returns jobs to cancel / hints to invalidate. */
    revise(turnId) {
      const r = release(turnId);
      return Object.freeze({ cancel: Object.freeze(r.cancel), invalidate: Object.freeze(r.invalidate) });
    },

    /**
     * Generation finished. deliver=false when the job was cancelled, superseded or timed out.
     * hintText is used only to build a hashed echo guard.
     */
    complete(jobId, { ok = true, hintText = '' } = {}) {
      const t = now();
      prune(t);
      if (!active || active.jobId !== jobId) { count('late_result'); return Object.freeze({ deliver: false, reason: 'stale_job' }); }
      const turnId = active.turnId;
      active = null;
      if (!ok) { count('failed'); return Object.freeze({ deliver: false, reason: 'failed' }); }
      if (paused) return Object.freeze({ deliver: false, reason: 'paused' });
      shown = { jobId, turnId, expiresAt: t + o.hintTtlMs };
      if (hintText) echoes.push({ key: topicKey(hintText), at: t });
      count('delivered');
      return Object.freeze({ deliver: true, expiresAt: shown.expiresAt });
    },

    /**
     * Call on a timer (e.g. every second): expires the shown hint and starts the
     * queued trigger once the slot and cooldown allow it.
     */
    tick() {
      const t = now();
      prune(t);
      const out = { invalidate: [], start: null };
      if (shown && t >= shown.expiresAt) out.invalidate.push(...invalidateShown('expired'));
      if (!paused && queued && !active) {
        if (t - queued.at > o.queueTtlMs) { queued = null; count('drop_queue_expired'); }
        else {
          const last = triggers.filter(x => x.kind === 'auto').at(-1);
          if (!last || t - last.at >= o.cooldownMs || queued.extra?.bypassCooldown) {
            const q = queued;
            queued = null;
            out.start = start(q.turn, q.classification, q.key, t);
          }
        }
      }
      return Object.freeze({ invalidate: Object.freeze(out.invalidate), start: out.start });
    },

    /** Pause Live: nothing new runs, the running job is cancelled, the shown hint is cleared. */
    pause,
    resume() { paused = false; },
    /** Stop Live / meeting change: as pause, and forget history (LC-Q21). */
    stop() {
      const out = pause();
      paused = false;
      triggers = [];
      echoes = [];
      return out;
    },
    get busy() { return Boolean(active); },
    get hasQueued() { return Boolean(queued); },
    stats() { return Object.freeze({ ...counts }); }
  };
}
