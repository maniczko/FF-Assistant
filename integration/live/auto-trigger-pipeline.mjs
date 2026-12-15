/**
 * FF-115: Live Copilot L2 trigger pipeline.
 *   Fireflies chunk -> TurnDetector (FF-112) -> classifyTurn (FF-113) -> hint policy (FF-115)
 * Emits actions for the UI / hint generator; it never calls a model itself.
 *
 * Actions (no transcript text except `context` on hint.start, which the caller
 * passes straight to the generator and must not log):
 *   { type:'hint.start', jobId, turnId, chunkIds, intent, context }
 *   { type:'hint.offer', turnId, chunkIds, intent }     // FF-116 "Przygotować podpowiedź?"
 *   { type:'hint.queued', turnId, reason }
 *   { type:'hint.cancel', jobId, reason }               // stop generating
 *   { type:'hint.invalidate', jobId, reason }           // hide/mark stale a shown hint
 *   { type:'trigger.dropped', turnId, reason }          // for metrics only
 * The clock is the caller's monotonic arrival time, so replays are deterministic.
 */
import { TurnDetector } from './turn-detector.mjs';
import { classifyTurn } from './intent-classifier.mjs';
import { createHintPolicy } from './hint-policy.mjs';

export function createAutoTriggerPipeline({
  selfSpeakerLabels = [], selfNames = [], participants = [], turn = {}, policy = {}, contextTurns = 2
} = {}) {
  let clock = 0;
  const detector = new TurnDetector({ selfSpeakerLabels, ...turn });
  const hp = createHintPolicy({ now: () => clock, ...policy });
  const seen = new Set(participants.filter(Boolean));
  const recent = [];      // last few closed turns, for the generator's context
  const byTurn = new Map();
  const chunksOf = new Map();   // turnId -> source chunk ids (ids only), for evaluation and audit
  let lastSpeakerIsSelf = false;
  let paused = false;            // LC-Q21: while paused nothing is analysed or kept

  const emitCancel = (out, list) => { for (const c of list || []) out.push({ type: 'hint.cancel', jobId: c.jobId, reason: c.reason }); };
  const emitInvalidate = (out, list) => { for (const c of list || []) out.push({ type: 'hint.invalidate', jobId: c.jobId, reason: c.reason }); };

  function contextFor(turnId) {
    const i = recent.findIndex(t => t.turnId === turnId);
    const slice = i < 0 ? [] : recent.slice(Math.max(0, i - contextTurns), i + 1);
    return slice.map(t => `${t.isSelf ? 'Ja' : (t.speakerLabel || 'Mówca')}: ${t.text}`).join('\n');
  }

  function onDecision(out, decision, t) {
    emitCancel(out, decision.cancel);
    emitInvalidate(out, decision.invalidate);
    const chunkIds = chunksOf.get(decision.turnId) || [];
    if (decision.action === 'start') out.push({ type: 'hint.start', jobId: decision.jobId, turnId: decision.turnId, chunkIds, intent: decision.intent, context: contextFor(decision.turnId) });
    else if (decision.action === 'offer') out.push({ type: 'hint.offer', turnId: decision.turnId, chunkIds, intent: decision.intent });
    else if (decision.action === 'queue') out.push({ type: 'hint.queued', turnId: decision.turnId, reason: decision.reason });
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
        const r = hp.revise(t.turnId);
        emitCancel(out, r.cancel);
        emitInvalidate(out, r.invalidate);
        const cls = classifyTurn(t, { selfNames, participants: [...seen], previousSpeakerIsSelf: byTurn.get(t.turnId).prevSelf });
        onDecision(out, hp.consider(t, cls), t);
        continue;
      }
      if (t.speakerLabel) seen.add(t.speakerLabel);
      recent.push(t);
      while (recent.length > 12) recent.shift();
      const prevSelf = lastSpeakerIsSelf;
      lastSpeakerIsSelf = t.isSelf;
      const ctx = { selfNames, participants: [...seen], previousSpeakerIsSelf: prevSelf };
      let considered = t;
      let cls = classifyTurn(t, ctx);
      if (t.continuationOf) {
        // An afterthought ("…? Ten z zeszłego tygodnia.") completes a question we already reacted
        // to: re-run it on the merged text and replace the old hint. A turn that is a question or
        // request on its own is a new question, not an afterthought, and waits its turn.
        const base = recent.find(r => r.turnId === t.continuationOf);
        if (base && byTurn.has(base.turnId) && cls.intent === 'none' && !t.isSelf) {
          considered = Object.freeze({ ...t, text: `${base.text} ${t.text}` });
          cls = classifyTurn(considered, { ...ctx, previousSpeakerIsSelf: byTurn.get(base.turnId).prevSelf });
        } else {
          considered = Object.freeze({ ...t, continuationOf: null });
        }
      }
      const decision = hp.consider(considered, cls);
      if (decision.action !== 'drop') byTurn.set(t.turnId, { prevSelf });
      while (byTurn.size > 50) byTurn.delete(byTurn.keys().next().value);
      onDecision(out, decision, t);
    }
    return out;
  }

  function tickPolicy() {
    const out = [];
    const r = hp.tick();
    emitInvalidate(out, r.invalidate);
    if (r.start) onDecision(out, r.start, null);
    return out;
  }

  return {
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
    /** The generator finished job `jobId`. */
    complete(jobId, result, nowMs) {
      if (Number.isFinite(nowMs)) clock = nowMs;
      return { ...hp.complete(jobId, result), followUp: tickPolicy() };
    },
    pause() { paused = true; detector.reset(); recent.length = 0; return hp.pause(); },
    resume() { paused = false; hp.resume(); },
    /** Stop Live or meeting change: forget text and history. */
    stop() { paused = false; detector.reset(); recent.length = 0; byTurn.clear(); seen.clear(); for (const p of participants) if (p) seen.add(p); lastSpeakerIsSelf = false; return hp.stop(); },
    get busy() { return hp.busy; },
    stats() { return hp.stats(); }
  };
}
