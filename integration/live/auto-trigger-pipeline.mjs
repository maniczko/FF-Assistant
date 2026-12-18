/**
 * FF-115 / FF-116: Live Copilot L2 trigger pipeline.
 *   Fireflies chunk -> TurnDetector (FF-112) -> classifyTurn (FF-113/114) -> hint policy (FF-115)
 * Emits actions for the UI / hint generator; it never calls a model itself.
 *
 * Modes:
 *   'semi' (default, FF-116) – a detected question only shows a discreet "Przygotować podpowiedź?".
 *          Nothing leaves the machine and no paid request is made until accept(offerId).
 *   'auto' (FF-117)          – clear questions to the user start a hint at once; uncertain ones are offers.
 *
 * Actions (no transcript text except `context` on hint.start, which the caller passes straight to
 * the generator and must not log):
 *   { type:'hint.start', jobId, turnId, chunkIds, intent, context, accepted }
 *   { type:'hint.offer', offerId, turnId, chunkIds, intent, suggested, uncertain, expiresAtMs }
 *   { type:'hint.offer.withdraw', offerId, reason }   // hide the offer: expired|superseded|updated|source_revised|paused|stopped|dismissed
 *   { type:'offer.rejected', offerId, reason }        // accept() was too late or invalid; nothing was sent
 *   { type:'hint.queued', turnId, reason }
 *   { type:'hint.cancel', jobId, reason }             // stop generating
 *   { type:'hint.invalidate', jobId, reason }         // hide/mark stale a shown hint
 *   { type:'trigger.dropped', turnId, reason }        // for metrics only
 * The clock is the caller's monotonic arrival time, so replays are deterministic.
 */
import { TurnDetector } from './turn-detector.mjs';
import { classifyTurn } from './intent-classifier.mjs';
import { createHintPolicy } from './hint-policy.mjs';

export const PIPELINE_MODES = Object.freeze(['semi', 'auto']);

export function createAutoTriggerPipeline({
  selfSpeakerLabels = [], selfNames = [], participants = [], turn = {}, policy = {}, contextTurns = 2,
  mode = 'semi', offerTtlMs = 30_000, offerHoldMs = 1_200
} = {}) {
  if (!PIPELINE_MODES.includes(mode)) throw new Error(`Unknown Live trigger mode: ${mode}`);
  let clock = 0;
  const detector = new TurnDetector({ selfSpeakerLabels, ...turn });
  const hp = createHintPolicy({ now: () => clock, ...policy });
  const declaredRoster = participants.filter(Boolean);
  const seen = new Set(declaredRoster);
  const recent = [];      // last few closed turns, for the generator's context
  const byTurn = new Map();
  const chunksOf = new Map();   // turnId -> source chunk ids (ids only), for evaluation and audit
  // offerId -> { offerId, turnId, turn, cls, chunkIds, visible, showAt, expiresAt }. An offer waits offerHoldMs
  // unseen: if the speaker goes on talking (the turn is revised or continued) it is dropped before anyone sees it.
  const offers = new Map();
  let offerSeq = 0;
  let lastSpeakerIsSelf = false;
  let paused = false;            // LC-Q21: while paused nothing is analysed or kept

  const emitCancel = (out, list) => { for (const c of list || []) out.push({ type: 'hint.cancel', jobId: c.jobId, reason: c.reason }); };
  const emitInvalidate = (out, list) => { for (const c of list || []) out.push({ type: 'hint.invalidate', jobId: c.jobId, reason: c.reason }); };
  const ctxFor = prevSelf => ({ selfNames, participants: [...seen], previousSpeakerIsSelf: prevSelf, rosterDeclared: declaredRoster.length > 0 });

  /** Remove matching offers; only offers already shown produce a withdraw event. */
  function withdraw(out, pred, reason) {
    for (const [id, of] of [...offers]) {
      if (!pred(of)) continue;
      offers.delete(id);
      if (of.visible) out.push({ type: 'hint.offer.withdraw', offerId: id, reason: typeof reason === 'function' ? reason(of) : reason });
    }
  }

  function showDueOffers(out) {
    for (const of of [...offers.values()].filter(x => !x.visible && clock >= x.showAt)) {
      // One visible offer at a time: the newest question wins. An afterthought updates its offer.
      withdraw(out, x => x.visible, x => (x.turnId === of.turn.continuationOf ? 'updated' : 'superseded'));
      of.visible = true;
      of.expiresAt = clock + offerTtlMs;
      out.push({ type: 'hint.offer', offerId: of.offerId, turnId: of.turnId, chunkIds: of.chunkIds, intent: of.cls.intent,
        suggested: of.cls.suggested, uncertain: Boolean(of.cls.uncertain), expiresAtMs: of.expiresAt });
    }
  }

  /** In semi mode nothing starts by itself: a would-be automatic hint becomes an offer. */
  function gate(cls) {
    if (mode === 'semi' && cls.trigger === 'auto') return Object.freeze({ ...cls, trigger: 'offer', suggested: 'auto' });
    return cls.suggested ? cls : Object.freeze({ ...cls, suggested: cls.trigger });
  }

  function contextFor(turnId) {
    const i = recent.findIndex(t => t.turnId === turnId);
    const slice = i < 0 ? [] : recent.slice(Math.max(0, i - contextTurns), i + 1);
    return slice.map(t => `${t.isSelf ? 'Ja' : (t.speakerLabel || 'Mówca')}: ${t.text}`).join('\n');
  }

  function onDecision(out, decision, t, considered, cls) {
    emitCancel(out, decision.cancel);
    emitInvalidate(out, decision.invalidate);
    const chunkIds = chunksOf.get(decision.turnId) || [];
    if (decision.action === 'start') {
      out.push({ type: 'hint.start', jobId: decision.jobId, turnId: decision.turnId, chunkIds, intent: decision.intent, context: contextFor(decision.turnId), accepted: false });
    } else if (decision.action === 'offer') {
      // A newer question replaces offers still on hold; a visible one is replaced when this one shows.
      withdraw(out, x => !x.visible, 'superseded');
      const offerId = `o${++offerSeq}`;
      offers.set(offerId, { offerId, turnId: decision.turnId, turn: considered, cls, chunkIds, visible: false, showAt: clock + offerHoldMs, expiresAt: Infinity });
      if (offerHoldMs <= 0) showDueOffers(out);
    } else if (decision.action === 'queue') out.push({ type: 'hint.queued', turnId: decision.turnId, reason: decision.reason });
    else out.push({ type: 'trigger.dropped', turnId: t?.turnId ?? null, reason: decision.reason });
  }

  function handle(events) {
    const out = [];
    for (const e of events) {
      const t = e.turn;
      chunksOf.set(t.turnId, t.chunkIds);
      while (chunksOf.size > 50) chunksOf.delete(chunksOf.keys().next().value);
      if (e.type === 'turn.revised') {
        const idx = recent.findIndex(r => r.turnId === t.turnId);
        if (idx >= 0) recent[idx] = t;
        if (!byTurn.has(t.turnId)) continue;           // nothing was triggered on it
        withdraw(out, of => of.turnId === t.turnId, 'source_revised');
        const r = hp.revise(t.turnId);
        emitCancel(out, r.cancel);
        emitInvalidate(out, r.invalidate);
        const cls = gate(classifyTurn(t, ctxFor(byTurn.get(t.turnId).prevSelf)));
        onDecision(out, hp.consider(t, cls), t, t, cls);
        continue;
      }
      if (t.speakerLabel) seen.add(t.speakerLabel);
      recent.push(t);
      while (recent.length > 12) recent.shift();
      const prevSelf = lastSpeakerIsSelf;
      lastSpeakerIsSelf = t.isSelf;
      let considered = t;
      let cls = classifyTurn(t, ctxFor(prevSelf));
      if (t.continuationOf) {
        // An afterthought ("…? Ten z zeszłego tygodnia.") completes a question we already reacted
        // to: re-run it on the merged text and replace the old hint/offer. A turn that is a question
        // or request on its own is a new question, not an afterthought, and waits its turn.
        const base = recent.find(r => r.turnId === t.continuationOf);
        if (base && byTurn.has(base.turnId) && cls.intent === 'none' && !t.isSelf) {
          considered = Object.freeze({ ...t, text: `${base.text} ${t.text}` });
          cls = classifyTurn(considered, ctxFor(byTurn.get(base.turnId).prevSelf));
        } else {
          considered = Object.freeze({ ...t, continuationOf: null });
        }
      }
      cls = gate(cls);
      const decision = hp.consider(considered, cls);
      if (decision.action !== 'drop') byTurn.set(t.turnId, { prevSelf });
      while (byTurn.size > 50) byTurn.delete(byTurn.keys().next().value);
      onDecision(out, decision, t, considered, cls);
    }
    return out;
  }

  function tickPolicy() {
    const out = [];
    withdraw(out, of => of.visible && clock >= of.expiresAt, 'expired');
    showDueOffers(out);
    const r = hp.tick();
    emitInvalidate(out, r.invalidate);
    if (r.start) onDecision(out, r.start, null, null, null);
    return out;
  }

  return {
    mode,
    /** Feed a normalized Fireflies chunk (normalizeBroadcast shape). */
    ingest(chunk, arrivalMs) {
      clock = arrivalMs;
      if (paused) return [];
      return [...handle(detector.ingest(chunk, arrivalMs)), ...tickPolicy()];
    },
    /** Call about once a second. */
    poll(nowMs) {
      clock = nowMs;
      if (paused) return [];
      return [...handle(detector.poll(nowMs)), ...tickPolicy()];
    },
    /**
     * FF-116: the user clicked "Przygotować podpowiedź?". Only now is the context handed out
     * (in hint.start) for the generator to send. Late or withdrawn offers are rejected.
     */
    accept(offerId, nowMs) {
      if (Number.isFinite(nowMs)) clock = nowMs;
      const out = [];
      if (paused) return [{ type: 'offer.rejected', offerId, reason: 'paused' }];
      const of = offers.get(offerId);
      if (!of || !of.visible) return [{ type: 'offer.rejected', offerId, reason: 'withdrawn' }];
      if (clock >= of.expiresAt) {
        withdraw(out, x => x.offerId === offerId, 'expired');
        out.push({ type: 'offer.rejected', offerId, reason: 'expired' });
        return out;
      }
      const d = hp.accept(of.turn, of.cls);
      if (d.action !== 'start') return [{ type: 'offer.rejected', offerId, reason: d.reason }];
      offers.delete(offerId);
      emitCancel(out, d.cancel);
      emitInvalidate(out, d.invalidate);
      out.push({ type: 'hint.start', jobId: d.jobId, turnId: d.turnId, chunkIds: chunksOf.get(d.turnId) || [],
        intent: d.intent, context: contextFor(d.turnId), accepted: true, offerId });
      return out;
    },
    /** The user closed the offer. The question is still remembered, so it is not offered again. */
    dismiss(offerId) {
      const out = [];
      if (!offers.has(offerId)) return out;
      hp.dismiss();
      withdraw(out, x => x.offerId === offerId, 'dismissed');
      return out;
    },
    /** The generator finished job `jobId`. */
    complete(jobId, result, nowMs) {
      if (Number.isFinite(nowMs)) clock = nowMs;
      return { ...hp.complete(jobId, result), followUp: tickPolicy() };
    },
    pause() {
      paused = true; detector.reset(); recent.length = 0;
      const withdrawn = [];
      withdraw(withdrawn, () => true, 'paused');
      return { ...hp.pause(), withdraw: withdrawn };
    },
    resume() { paused = false; hp.resume(); },
    /** Stop Live or meeting change: forget text and history. */
    stop() {
      paused = false; detector.reset(); recent.length = 0; byTurn.clear(); seen.clear();
      for (const p of declaredRoster) seen.add(p);
      lastSpeakerIsSelf = false;
      const withdrawn = [];
      withdraw(withdrawn, () => true, 'stopped');
      return { ...hp.stop(), withdraw: withdrawn };
    },
    get busy() { return hp.busy; },
    get pendingOffers() { return offers.size; },
    stats() { return hp.stats(); }
  };
}
