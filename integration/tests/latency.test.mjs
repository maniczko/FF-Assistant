import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeLatency } from '../../scripts/summarize-latency.mjs';
import { ManualHintService } from '../live/manual-hint-service.mjs';

test('median and nearest-rank p95 exclude missing values and separate scenarios', () => {
  const rows = Array.from({length:20}, (_,i) => ({mode:'offline_demo',outcome:'shown',snapshot_ms:i+1}));
  rows.push({mode:'offline_demo',outcome:'shown',snapshot_ms:null});
  rows.push({mode:'openai_fixture',outcome:'shown',snapshot_ms:100});
  rows.push({mode:'offline_demo',outcome:'cancelled',snapshot_ms:200});
  const [demo,cancelled,api] = summarizeLatency(rows);
  assert.equal(demo.n,21);
  assert.deepEqual(demo.metrics.snapshot_ms,{n:20,p50:10.5,p95:19});
  assert.deepEqual(demo.metrics.capture_ms,{n:0,p50:null,p95:null});
  assert.equal(cancelled.metrics.snapshot_ms.p50,200);
  assert.equal(api.metrics.snapshot_ms.p50,100);
});

test('failed or cancelled generation is measured once, and missing context never invokes the model', async () => {
  const snapshot = {meetingId:'private meeting',chunks:[{chunkId:'secret chunk'}],text:'private transcript'};
  for (const expected of ['ai_timeout','cancelled','empty_context']) {
    let calls = 0;
    let service;
    service = new ManualHintService({
      enabled:true,
      session:{safeSnapshot:()=>({ok:true,snapshot:expected==='empty_context'?{chunks:[]}:snapshot})},
      generate:async ()=>{
        calls++;
        if (expected==='cancelled') service.cancel();
        throw new Error('openai_timeout');
      }
    });
    const latency = {started:performance.now()};
    const result = await service.request({latency});
    assert.equal(result.code,expected);
    assert.equal(calls,expected==='empty_context'?0:1);
    assert.ok(latency.snapshot_ms>=0);
    if(expected==='empty_context') assert.equal(latency.generation_ms,undefined);
    else assert.ok(latency.generation_ms>=0);
    assert.doesNotMatch(JSON.stringify(latency),/private|secret/);
  }
});

test('FF-149: ManualHintService records budget/ttft/reasoning metrics and summarizeLatency supports fireflies_desktop', async () => {
  const snapshot = { meetingId: 'm1', epoch: 1, changeSequence: 1, latestEndSeconds: 12, chunks: [{ chunkId: 'c1', revision: 1 }], text: 'Klient pyta o cenę.' };
  const budgetGuard = {
    reserve: () => ({ ok: true, reservationId: 'res-1' }),
    settle: () => true
  };
  const service = new ManualHintService({
    enabled: true,
    budgetGuard,
    session: { safeSnapshot: () => ({ ok: true, snapshot }) },
    generate: async ({ timings }) => {
      if (timings) timings.headers_ms = 42.5;
      return {
        text: 'Odpowiedź testowa.',
        usage: { input_tokens: 100, output_tokens: 25, output_tokens_details: { reasoning_tokens: 7 } }
      };
    }
  });
  const latency = { started: performance.now() };
  const res = await service.request({ latency });
  assert.equal(res.ok, true);
  assert.ok(typeof latency.budget_reserve_ms === 'number' && latency.budget_reserve_ms >= 0);
  assert.ok(typeof latency.budget_settle_ms === 'number' && latency.budget_settle_ms >= 0);
  assert.equal(latency.ttft_ms, 42.5);
  assert.equal(latency.input_tokens, 100);
  assert.equal(latency.output_tokens, 25);
  assert.equal(latency.reasoning_tokens, 7);

  const summary = summarizeLatency([
    {
      mode: 'fireflies_desktop',
      outcome: 'shown',
      click_to_busy_card_ms: 14,
      worker_spawn_ms: 0,
      observe_ms: 120,
      read_ms: 40,
      ttft_ms: 210,
      clipboard_ms: 2,
      click_to_first_token_ms: 500,
      click_to_widget_ms: 520
    },
    {
      mode: 'fireflies_desktop',
      outcome: 'shown',
      click_to_busy_card_ms: 18,
      worker_spawn_ms: -5,
      observe_ms: 140,
      read_ms: 60,
      ttft_ms: 250,
      clipboard_ms: 4,
      click_to_first_token_ms: 600,
      click_to_widget_ms: 620
    }
  ]);
  assert.equal(summary.length, 1);
  assert.equal(summary[0].mode, 'fireflies_desktop');
  assert.deepEqual(summary[0].metrics.click_to_busy_card_ms, { n: 2, p50: 16, p95: 18 });
  assert.deepEqual(summary[0].metrics.worker_spawn_ms, { n: 1, p50: 0, p95: 0 });
  assert.deepEqual(summary[0].metrics.ttft_ms, { n: 2, p50: 230, p95: 250 });
  assert.deepEqual(summary[0].metrics.clipboard_ms, { n: 2, p50: 3, p95: 4 });
  assert.deepEqual(summary[0].metrics.click_to_first_token_ms, { n: 2, p50: 550, p95: 600 });
});

test('FF-163 / FF-158: ManualHintService supports rerunCooldownMs and external abort signal cleanly', async () => {
  let nowMs = 1000;
  let aborted = false;
  const snapshot = { meetingId: 'm-cd', epoch: 1, changeSequence: 1, latestEndSeconds: 5, chunks: [{ chunkId: 'c1', revision: 1 }], text: 'Pytanie o termin.' };
  const service = new ManualHintService({
    enabled: true,
    cooldownMs: 1200,
    rerunCooldownMs: 250,
    clock: () => nowMs,
    session: { safeSnapshot: () => ({ ok: true, snapshot }) },
    generate: ({ commandId, signal }) => {
      if (commandId === 'translate-fr') {
        return new Promise((_res, rej) => {
          signal.addEventListener('abort', () => { aborted = true; rej(Error('abort')); }, { once: true });
        });
      }
      return Promise.resolve('Krótka odpowiedź.');
    }
  });

  assert.equal((await service.request({ commandId: 'answer-short' })).ok, true);
  nowMs = 1100;
  assert.equal((await service.request({ commandId: 'summarize', isRerun: true })).code, 'cooldown');
  nowMs = 1300;
  assert.equal((await service.request({ commandId: 'summarize', isRerun: true })).ok, true);
  nowMs = 1800;
  assert.equal((await service.request({ commandId: 'answer-short' })).code, 'cooldown');

  nowMs = 4000;
  const ctl = new AbortController();
  const pending = service.request({ commandId: 'translate-fr', signal: ctl.signal });
  ctl.abort();
  const abortedRes = await pending;
  assert.equal(aborted, true);
  assert.equal(abortedRes.code, 'cancelled');
  assert.equal(service.stats.active, false);
});

test('Pakiet 1A: summarizeLatency includes retrieval_ms, headers_ms and token counts, and ManualHintService preserves socket_reused', async () => {
  const rows = [
    { mode: 'fireflies_desktop', outcome: 'shown', retrieval_ms: 14, headers_ms: 82, input_tokens: 320, output_tokens: 45, reasoning_tokens: 0, api_attempts: 1, obs_count: 3 }
  ];
  const report = summarizeLatency(rows);
  assert.equal(report[0].metrics.retrieval_ms.p50, 14);
  assert.equal(report[0].metrics.headers_ms.p50, 82);
  assert.equal(report[0].metrics.input_tokens.p50, 320);
  assert.equal(report[0].metrics.output_tokens.p50, 45);
  assert.equal(report[0].metrics.api_attempts.p50, 1);
  assert.equal(report[0].metrics.obs_count.p50, 3);

  const snapshot = { meetingId: 'm-sock', epoch: 1, changeSequence: 1, latestEndSeconds: 5, chunks: [{ chunkId: 'c1', revision: 1 }], text: 'Pytanie o status.' };
  const service = new ManualHintService({
    enabled: true,
    cooldownMs: 0,
    session: { safeSnapshot: () => ({ ok: true, snapshot }) },
    generate: async ({ timings }) => {
      timings.headers_ms = 31;
      timings.socket_reused = true;
      return { text: 'Krótko: status OK.' };
    }
  });
  const latency = { started: performance.now() };
  const res = await service.request({ commandId: 'answer-short', latency });
  assert.equal(res.ok, true);
  assert.equal(latency.headers_ms, 31);
  assert.equal(latency.socket_reused, true);
});

test('FF-202: buildWorkerLatency and summarizeLatency track app/worker footprint, paint stages and leave unconfirmed transcript_age_ms unknown', async () => {
  const { buildWorkerLatency } = await import('../live/latency-metrics.mjs');
  const snapshotNoEnd = { meetingId: 'm-uia', epoch: 1, changeSequence: 2, latestEndSeconds: 0, chunks: [{ chunkId: 'c1', revision: 1 }], text: 'Klient omawia harmonogram bez znacznika końca wypowiedzi.' };
  const service = new ManualHintService({
    enabled: true,
    cooldownMs: 0,
    session: { safeSnapshot: () => ({ ok: true, snapshot: snapshotNoEnd }) },
    generate: async () => ({ text: 'Ustalmy termin potwierdzenia zakresu.' })
  });
  const started = performance.now();
  const latency = { started, capture_ms: 85, focus_check_ms: 3.2, shortcut_ready_ms: 1.4 };
  const res = await service.request({ commandId: 'answer-short', latency });
  assert.equal(res.ok, true);
  assert.equal(latency.transcript_age_known, false);
  assert.equal(latency.transcript_age_ms, null);

  const payload = buildWorkerLatency(latency, { operationId: 'a'.repeat(32), started });
  assert.equal(payload.transcript_age_known, false);
  assert.equal(payload.transcript_age_ms, null);
  assert.ok(typeof payload.worker_working_set_mb === 'number' && payload.worker_working_set_mb > 0);
  assert.equal(payload.focus_check_ms, 3.2);
  assert.equal(payload.shortcut_ready_ms, 1.4);
  assert.doesNotMatch(JSON.stringify(payload), /harmonogram|Okno|Meeting/i);

  const report = summarizeLatency([
    {
      mode: 'fireflies_desktop',
      outcome: 'shown',
      shortcut_ready_ms: 1.2,
      focus_check_ms: 2.5,
      card_paint_ms: 6.4,
      full_paint_ms: 14.0,
      capture_age_ms: 180,
      transcript_age_ms: null,
      app_cpu_ms: 19.5,
      app_working_set_mb: 78.5,
      worker_working_set_mb: payload.worker_working_set_mb
    },
    {
      mode: 'fireflies_desktop',
      outcome: 'shown',
      shortcut_ready_ms: 1.8,
      focus_check_ms: 4.5,
      card_paint_ms: 8.6,
      full_paint_ms: 18.0,
      capture_age_ms: 240,
      transcript_age_ms: null,
      app_cpu_ms: 24.5,
      app_working_set_mb: 82.5,
      worker_working_set_mb: payload.worker_working_set_mb
    }
  ]);
  const row = report[0];
  assert.deepEqual(row.metrics.shortcut_ready_ms, { n: 2, p50: 1.5, p95: 1.8 });
  assert.deepEqual(row.metrics.focus_check_ms, { n: 2, p50: 3.5, p95: 4.5 });
  assert.deepEqual(row.metrics.card_paint_ms, { n: 2, p50: 7.5, p95: 8.6 });
  assert.deepEqual(row.metrics.capture_age_ms, { n: 2, p50: 210, p95: 240 });
  assert.deepEqual(row.metrics.transcript_age_ms, { n: 0, p50: null, p95: null });
  assert.deepEqual(row.metrics.app_working_set_mb, { n: 2, p50: 80.5, p95: 82.5 });
  assert.equal(row.metrics.worker_working_set_mb.n, 2);
});

test('Stream timing separates delivery, text, event loop and Windows queue',()=>{
  const [r]=summarizeLatency([{mode:'fireflies_desktop',outcome:'shown',max_chunk_gap_ms:320,max_text_gap_ms:550,max_loop_lag_ms:9,max_ui_delay_ms:15}]);
  assert.deepEqual(['max_chunk_gap_ms','max_text_gap_ms','max_loop_lag_ms','max_ui_delay_ms'].map(k=>r.metrics[k].p95),[320,550,9,15]);
});
