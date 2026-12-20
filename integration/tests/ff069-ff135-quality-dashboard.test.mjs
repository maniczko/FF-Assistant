import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeQualityDashboard } from '../live/quality-summary.mjs';

test('FF-069 / FF-135: summarizeQualityDashboard filters periods by Europe/Warsaw day and excludes raw text', () => {
  const nowMs = Date.parse('2026-12-19T14:00:00.000Z'); // 15:00 Warsaw (UTC+1)
  const rows = [
    {
      mode: 'fireflies_desktop',
      outcome: 'shown',
      recorded_at_utc: '2026-12-19T13:30:00.000Z',
      capture_ms: 90,
      generation_ms: 420,
      card_paint_ms: 6,
      click_to_widget_ms: 540,
      capture_age_ms: 120,
      app_working_set_mb: 80,
      worker_working_set_mb: 44
    },
    {
      mode: 'fireflies_desktop',
      outcome: 'error',
      recorded_at_utc: '2026-12-19T10:00:00.000Z',
      capture_ms: 110,
      click_to_widget_ms: null
    },
    {
      mode: 'fireflies_desktop',
      outcome: 'shown',
      recorded_at_utc: '2026-12-18T21:30:00.000Z', // 22:30 Warsaw yesterday
      capture_ms: 70,
      generation_ms: 300,
      click_to_widget_ms: 410
    },
    {
      mode: 'fireflies_desktop',
      outcome: 'timeout',
      recorded_at_utc: null
    }
  ];

  const all = summarizeQualityDashboard(rows, {
    period: 'all',
    nowMs,
    triggerStats: { accepted: 5, suppressed: 2 }
  });
  assert.equal(all.totalSamples, 4);
  assert.equal(all.undatedExcludedCount, 0);
  assert.equal(all.outcomes.shown, 2);
  assert.equal(all.outcomes.error, 1);
  assert.equal(all.outcomes.timeout, 1);
  assert.equal(all.successRatePct, 50);
  assert.equal(all.triggers.accepted, 5);
  assert.equal(all.triggers.suppressed, 2);
  assert.equal(all.cost.status, 'nieznany');
  assert.equal(all.cost.spentUsd, null);

  const today = summarizeQualityDashboard(rows, {
    period: 'today',
    nowMs,
    spentUsd: 0.0145,
    budgetLimitUsd: 2.0
  });
  assert.equal(today.totalSamples, 2);
  assert.equal(today.undatedExcludedCount, 1);
  assert.equal(today.outcomes.shown, 1);
  assert.equal(today.outcomes.error, 1);
  assert.equal(today.cost.status, 'known');
  assert.equal(today.cost.spentUsd, 0.0145);
  assert.equal(today.cost.budgetLimitUsd, 2);

  const hour = summarizeQualityDashboard(rows, { period: 'hour', nowMs });
  assert.equal(hour.totalSamples, 1);
  assert.equal(hour.latency.card_paint_ms.p50, 6);
  assert.equal(hour.latency.app_working_set_mb.p50, 80);
});
