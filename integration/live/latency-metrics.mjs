export function getWorkerWorkingSetMb() {
  const rss = typeof process?.memoryUsage === 'function' ? process.memoryUsage().rss : null;
  return typeof rss === 'number' && Number.isFinite(rss) && rss >= 0
    ? Math.round((rss / (1024 * 1024)) * 1000) / 1000
    : null;
}

export function buildWorkerLatency(latency = null, { operationId = null, started = null, includeExtended = true, extra = null } = {}) {
  const base = latency && typeof latency === 'object' ? latency : {};
  const t0 = typeof started === 'number' && Number.isFinite(started) ? started : base.started;
  const workerMs = typeof t0 === 'number' && Number.isFinite(t0) ? performance.now() - t0 : base.worker_ms;
  const transcriptAgeKnown = base.transcript_age_known === true;
  const transcriptAgeMs = transcriptAgeKnown && typeof base.transcript_age_ms === 'number' && Number.isFinite(base.transcript_age_ms)
    ? Math.max(0, Math.round(base.transcript_age_ms * 1000) / 1000)
    : null;
  const opId = operationId ?? base.operationId ?? null;
  const out = {};
  for (const [k, v] of Object.entries(base)) {
    if (k === 'started') continue;
    if (!includeExtended && ['retrieval_ms', 'headers_ms', 'socket_reused', 'budget_reserve_ms', 'budget_settle_ms', 'ttft_ms', 'input_tokens', 'output_tokens', 'reasoning_tokens', 'transcript_age_known', 'transcript_age_ms', 'worker_working_set_mb'].includes(k)) {
      continue;
    }
    if (v !== undefined) out[k] = v;
  }
  if (opId !== null) out.operationId = opId;
  if (typeof workerMs === 'number' && Number.isFinite(workerMs)) out.worker_ms = workerMs;
  if (includeExtended) {
    out.transcript_age_known = transcriptAgeKnown;
    out.transcript_age_ms = transcriptAgeMs;
    out.worker_working_set_mb = getWorkerWorkingSetMb();
  }
  if (extra && typeof extra === 'object') {
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined) out[k] = v;
    }
  }
  return out;
}
