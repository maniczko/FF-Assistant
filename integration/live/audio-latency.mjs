/** FF-129: audio pipeline latency instrumentation and p50/p95/max evaluation (3 s / 6 s gates). */

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export function normalizeAudioLatencySample(sample = {}) {
  const s = sample && typeof sample === 'object' ? sample : {};
  const val = key => {
    const v = Number(s[key]);
    return Number.isFinite(v) && v >= 0 ? Math.round(v * 100) / 100 : null;
  };
  const sourceMs = val('source_capture_ms');
  const endTurnMs = val('end_turn_ms');
  const aiFirstMs = val('ai_first_token_ms');
  const ttsChunkMs = val('tts_first_chunk_ms');
  const firstAudibleMs = val('first_audible_ms');
  const parts = [sourceMs, endTurnMs, aiFirstMs, ttsChunkMs, firstAudibleMs].filter(x => x !== null);
  const explicitTotal = val('total_pipeline_ms');
  const totalPipelineMs = explicitTotal !== null
    ? explicitTotal
    : (parts.length ? Math.round(parts.reduce((a, b) => a + b, 0) * 100) / 100 : null);

  return Object.freeze({
    source: s.source === 'openai_live' ? 'openai_live' : 'offline_mock',
    source_capture_ms: sourceMs,
    end_turn_ms: endTurnMs,
    ai_first_token_ms: aiFirstMs,
    tts_first_chunk_ms: ttsChunkMs,
    first_audible_ms: firstAudibleMs,
    playback_stop_ms: val('playback_stop_ms'),
    total_pipeline_ms: totalPipelineMs,
    stageSources: Object.freeze({ ...(s.stageSources || {}) })
  });
}

export function summarizeAudioLatency(samples = [], { targetFastMs = 3000, targetMaxMs = 6000 } = {}) {
  const normalized = samples.map(normalizeAudioLatencySample);
  const totals = normalized.map(x => x.total_pipeline_ms).filter(x => x !== null).sort((a, b) => a - b);
  const firstAudibles = normalized.map(x => x.first_audible_ms).filter(x => x !== null).sort((a, b) => a - b);
  const within3s = totals.filter(v => v <= targetFastMs).length;
  const within6s = totals.filter(v => v <= targetMaxMs).length;
  const p95Total = percentile(totals, 95);
  return Object.freeze({
    count: normalized.length,
    measuredCount: totals.length,
    p50_total_ms: percentile(totals, 50),
    p95_total_ms: p95Total,
    max_total_ms: totals.length ? totals[totals.length - 1] : null,
    p50_first_audible_ms: percentile(firstAudibles, 50),
    p95_first_audible_ms: percentile(firstAudibles, 95),
    max_first_audible_ms: firstAudibles.length ? firstAudibles[firstAudibles.length - 1] : null,
    within_3s_count: within3s,
    within_6s_count: within6s,
    meets_3s_target: p95Total !== null && p95Total <= targetFastMs,
    meets_6s_target: p95Total !== null && p95Total <= targetMaxMs,
    samples: normalized
  });
}
