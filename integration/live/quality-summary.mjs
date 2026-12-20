/**
 * FF-069 / FF-135: Privacy-safe quality, trigger, cost, and latency dashboard aggregator.
 * Never consumes or emits raw transcript text, meeting IDs, or window titles.
 */

const WARSAW_TZ = 'Europe/Warsaw';

function toWarsawDay(dateMs) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: WARSAW_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date(dateMs));
}

function calcPercentiles(values) {
  const valid = values
    .filter(v => typeof v === 'number' && Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  if (!valid.length) return { n: 0, p50: null, p95: null };
  const mid = Math.floor(valid.length / 2);
  const p50 = valid.length % 2 ? valid[mid] : (valid[mid - 1] + valid[mid]) / 2;
  const p95Idx = Math.max(0, Math.min(valid.length - 1, Math.ceil(0.95 * valid.length) - 1));
  return {
    n: valid.length,
    p50: Math.round(p50 * 1000) / 1000,
    p95: Math.round(valid[p95Idx] * 1000) / 1000
  };
}

export function summarizeQualityDashboard(rows = [], {
  period = 'all',
  nowMs = Date.now(),
  budgetLimitUsd = null,
  spentUsd = null,
  triggerStats = null
} = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const todayWarsaw = toWarsawDay(nowMs);
  const hourCutoff = nowMs - 3600 * 1000;
  let undatedCount = 0;
  const filtered = [];

  for (const r of list) {
    if (!r || typeof r !== 'object') continue;
    const rawTs = r.recorded_at_utc;
    const parsedMs = typeof rawTs === 'string' ? Date.parse(rawTs) : NaN;
    if (!Number.isFinite(parsedMs)) {
      undatedCount++;
      if (period === 'all') filtered.push(r);
      continue;
    }
    if (period === 'hour' && parsedMs < hourCutoff) continue;
    if (period === 'today' && toWarsawDay(parsedMs) !== todayWarsaw) continue;
    filtered.push(r);
  }

  const outcomes = { shown: 0, cancelled: 0, timeout: 0, error: 0, no_result: 0 };
  for (const r of filtered) {
    const out = String(r.outcome || 'no_result');
    outcomes[out] = (outcomes[out] || 0) + 1;
  }
  const total = filtered.length;
  const successRatePct = total > 0 ? Math.round((outcomes.shown / total) * 1000) / 10 : null;

  const latency = {
    capture_ms: calcPercentiles(filtered.map(r => r.capture_ms)),
    generation_ms: calcPercentiles(filtered.map(r => r.generation_ms)),
    card_paint_ms: calcPercentiles(filtered.map(r => r.card_paint_ms)),
    click_to_widget_ms: calcPercentiles(filtered.map(r => r.click_to_widget_ms)),
    capture_age_ms: calcPercentiles(filtered.map(r => r.capture_age_ms)),
    app_working_set_mb: calcPercentiles(filtered.map(r => r.app_working_set_mb)),
    worker_working_set_mb: calcPercentiles(filtered.map(r => r.worker_working_set_mb))
  };

  const hasBudgetLimit = typeof budgetLimitUsd === 'number' && Number.isFinite(budgetLimitUsd) && budgetLimitUsd > 0;
  const hasSpent = typeof spentUsd === 'number' && Number.isFinite(spentUsd) && spentUsd >= 0;

  return Object.freeze({
    schemaVersion: 1,
    period,
    totalSamples: total,
    undatedExcludedCount: period === 'all' ? 0 : undatedCount,
    outcomes: Object.freeze(outcomes),
    successRatePct,
    triggers: Object.freeze({
      accepted: Number.isFinite(Number(triggerStats?.accepted)) ? Number(triggerStats.accepted) : total,
      suppressed: Number.isFinite(Number(triggerStats?.suppressed)) ? Number(triggerStats.suppressed) : 0
    }),
    cost: Object.freeze({
      status: hasSpent ? 'known' : 'nieznany',
      spentUsd: hasSpent ? Math.round(spentUsd * 1_000_000) / 1_000_000 : null,
      budgetLimitUsd: hasBudgetLimit ? Math.round(budgetLimitUsd * 1_000_000) / 1_000_000 : null
    }),
    latency: Object.freeze(latency)
  });
}
