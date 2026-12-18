// Shared by the Live L2 tests (FF-115, FF-120). Not a test file itself.
// Replays a scripted conversation through createAutoTriggerPipeline the way the
// Fireflies stream delivers it: each utterance arrives in growing partial chunks
// (same chunk_id, corrected as words come in), polled every `pollMs`, with a fake
// hint generator that answers after `genLatencyMs`.
import { createAutoTriggerPipeline } from '../live/auto-trigger-pipeline.mjs';

/**
 * @param {Array<{speaker:string|null,text:string,at:number,dur?:number,overlapWith?:boolean}>} script  at/dur in seconds
 * @param {object} [o]
 */
export function replayConversation(script, {
  selfSpeakerLabels = ['Ja'], selfNames = ['Iwo'], participants = [], policy = {}, turn = {},
  pollMs = 250, latencyMs = 400, genLatencyMs = 2500, wordsPerChunk = 4, endPaddingMs = 30000,
  mode = 'auto', offerTtlMs, offerHoldMs, acceptOffer = null, acceptDelayMs = 1500, genOk = () => true,
  hintTextFor = () => 'Potwierdź termin i właściciela zadania.', pipeline: given
} = {}) {
  const pipeline = given || createAutoTriggerPipeline({ selfSpeakerLabels, selfNames, participants, policy, turn, mode, ...(offerTtlMs ? { offerTtlMs } : {}), ...(offerHoldMs !== undefined ? { offerHoldMs } : {}) });
  // Build chunk arrivals.
  const arrivals = [];
  script.forEach((u, i) => {
    const words = u.text.split(/\s+/);
    const dur = u.dur ?? Math.max(1, words.length * 0.35);
    const parts = Math.max(1, Math.ceil(words.length / wordsPerChunk));
    for (let p = 1; p <= parts; p++) {
      const end = u.at + (dur * p) / parts;
      arrivals.push({
        ms: Math.round(end * 1000 + latencyMs),
        chunk: { chunkId: `u${i}`, speakerLabel: u.speaker, text: words.slice(0, p * wordsPerChunk).join(' '), startSeconds: u.at, endSeconds: end },
        utterance: i
      });
    }
  });
  arrivals.sort((a, b) => a.ms - b.ms);
  const endMs = (arrivals.at(-1)?.ms ?? 0) + endPaddingMs;

  const log = [];
  const jobs = new Map();       // jobId -> doneAt
  let concurrent = 0, maxConcurrent = 0;
  const accepts = [];           // { offerId, at }
  const handle = (actions, t) => {
    for (const a of actions) {
      log.push({ ...a, t });
      if (a.type === 'hint.start') { jobs.set(a.jobId, t + genLatencyMs); concurrent++; maxConcurrent = Math.max(maxConcurrent, concurrent); }
      if (a.type === 'hint.cancel' && jobs.has(a.jobId)) { jobs.delete(a.jobId); concurrent--; }
      // FF-116: a simulated user decides whether to click the offer, after acceptDelayMs.
      if (a.type === 'hint.offer' && acceptOffer && acceptOffer(a)) accepts.push({ offerId: a.offerId, at: t + acceptDelayMs });
    }
  };
  let next = 0;
  for (let t = 0; t <= endMs; t += pollMs) {
    while (next < arrivals.length && arrivals[next].ms <= t) {
      handle(pipeline.ingest(arrivals[next].chunk, arrivals[next].ms), arrivals[next].ms);
      next++;
    }
    for (const [jobId, doneAt] of [...jobs]) {
      if (doneAt <= t) {
        jobs.delete(jobId); concurrent--;
        const ok = genOk(jobId);
        const r = pipeline.complete(jobId, { ok, hintText: ok ? hintTextFor(jobId) : '' }, t);
        log.push({ type: 'hint.done', jobId, deliver: r.deliver, reason: r.reason, t });
        handle(r.followUp, t);
      }
    }
    for (const acc of accepts.filter(x => x.at <= t)) { accepts.splice(accepts.indexOf(acc), 1); handle(pipeline.accept(acc.offerId, t), t); }
    handle(pipeline.poll(t), t);
  }
  const of = type => log.filter(a => a.type === type);
  return { log, pipeline, maxConcurrent, starts: of('hint.start'), offers: of('hint.offer'), drops: of('trigger.dropped'),
    delivered: log.filter(a => a.type === 'hint.done' && a.deliver), invalidations: of('hint.invalidate'), cancels: of('hint.cancel'),
    withdrawals: of('hint.offer.withdraw'), rejected: of('offer.rejected'), endMs };
}
