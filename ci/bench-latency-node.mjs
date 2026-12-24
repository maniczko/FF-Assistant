/**
 * Offline Node latency micro-benchmarks (FF-148 / FF-156 / FF-164 / FF-170).
 * Safe: zero network requests, zero Fireflies/OpenAI secrets, temp files cleaned up.
 */
import { performance } from 'node:perf_hooks';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { LiveBudgetGuard, readLiveBudgetConfig } from '../integration/live/budget-guard.mjs';
import { createCaptureJournal } from '../integration/capture/capture-journal.mjs';
import { validateDesktopCapture } from '../integration/capture/windows-text-reader.mjs';

const repo = resolve(import.meta.dirname, '..');
const scratch = mkdtempSync(join(tmpdir(), 'ff-bench-node-'));

function summarize(values) {
  const s = [...values].sort((a, b) => a - b);
  const n = s.length;
  const avg = n ? s.reduce((a, b) => a + b, 0) / n : 0;
  return {
    n,
    avg: +avg.toFixed(2),
    p50: n ? +s[Math.floor((n - 1) * 0.5)].toFixed(2) : null,
    p95: n ? +s[Math.min(n - 1, Math.ceil(n * 0.95) - 1)].toFixed(2) : null,
    max: n ? +s[n - 1].toFixed(2) : null
  };
}

try {
  const cfg = readLiveBudgetConfig(resolve(repo, 'config/acceptance-budget-2026-11-24.json'), Date.parse('2026-11-27T00:00:00Z'));
  const guard = new LiveBudgetGuard({
    config: {
      ...cfg,
      limits: {
        ...cfg.limits,
        maxRequestsPerMinute: 600,
        maxRequestsPerSession: 600,
        maxRequestsPerDay: 1000,
        maxEstimatedCostPerMeetingUsd: 50,
        maxEstimatedCostPerDayUsd: 100
      }
    },
    ledgerPath: join(scratch, 'budget.json'),
    clock: () => Date.parse('2026-11-27T12:00:00Z')
  });

  const reserveTimes = [];
  const settleTimes = [];
  const sampleCtx = 'Speaker 1: '.repeat(150);
  for (let i = 0; i < 20; i++) {
    let t0 = performance.now();
    const res = guard.reserve({ meetingId: 'bench-meeting', context: sampleCtx });
    reserveTimes.push(performance.now() - t0);
    t0 = performance.now();
    guard.settle({ reservationId: res.reservationId, usage: { input_tokens: 500, output_tokens: 200 } });
    settleTimes.push(performance.now() - t0);
  }

  const journal = createCaptureJournal({ path: join(scratch, 'journal.json') });
  const walTimes = [];
  const target = { pid: 1234, windowId: '42.100', recordingId: '42.200' };
  for (let i = 0; i < 20; i++) {
    const op = String(i).padStart(32, '0');
    const t0 = performance.now();
    journal.record({ op, target, before: { panel: 'collapsed', tab: 'none' }, expect: { panel: 'expanded', tab: 'other' }, action: 'expand' });
    journal.confirm({ op, expect: { panel: 'expanded', tab: 'other' } });
    journal.record({ op, target, before: { panel: 'collapsed', tab: 'none' }, expect: { panel: 'expanded', tab: 'transcript' }, action: 'select_transcript' });
    journal.confirm({ op, expect: { panel: 'expanded', tab: 'transcript' } });
    journal.read();
    journal.clear();
    walTimes.push(performance.now() - t0);
  }

  // Benchmark segmentTranscriptTokens + validateDesktopCapture on 1,500 realistic tokens (~500 utterances).
  const benchTokens = [];
  for (let u = 0; u < 500; u++) {
    const mins = Math.floor((u * 5) / 60);
    const secs = String((u * 5) % 60).padStart(2, '0');
    benchTokens.push(u % 2 === 0 ? 'Speaker 1' : 'Speaker 2');
    benchTokens.push(`${mins}:${secs}`);
    benchTokens.push(`Ustaliliśmy harmonogram wdrożenia etapu numer ${u} oraz warunki akceptacji dla klienta.`);
  }
  const segTimes = [];
  for (let i = 0; i < 20; i++) {
    const t0 = performance.now();
    const res = validateDesktopCapture({ ok: true, sourceId: '42.100.1', tokens: benchTokens }, { maxChars: 12000 });
    if (!res.ok) throw Error('bench_segment_failed');
    segTimes.push(performance.now() - t0);
  }

  const tSpawn = performance.now();
  const worker = spawn('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
    '-File', resolve(repo, 'scripts/FirefliesCaptureWorker.ps1')
  ], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const rl = createInterface({ input: worker.stdout });
  const sendWait = obj => new Promise(res => {
    const t0 = performance.now();
    rl.once('line', line => res({ ms: +(performance.now() - t0).toFixed(2), line }));
    worker.stdin.write(JSON.stringify(obj) + '\n');
  });
  await sendWait({ cmd: 'verify', op: '00000000000000000000000000000001', sourceId: '1.2' });
  const workerColdMs = +(performance.now() - tSpawn).toFixed(2);
  const warmRuns = [];
  for (let i = 0; i < 10; i++) {
    const r = await sendWait({ cmd: 'verify', op: String(i + 2).padStart(32, '0'), sourceId: '1.2' });
    warmRuns.push(r.ms);
  }
  worker.stdin.write(JSON.stringify({ cmd: 'exit' }) + '\n');
  rl.close();
  worker.kill();

  const tNode = performance.now();
  const lm = spawn(process.execPath, [resolve(repo, 'integration/live-manual.mjs'), '--desktop-demo'], {
    stdio: ['pipe', 'pipe', 'ignore'],
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
    windowsHide: true
  });
  const lmRl = createInterface({ input: lm.stdout });
  const waitType = want => new Promise(res => {
    const onLine = line => {
      try {
        const m = JSON.parse(line);
        if (m.type === want) {
          lmRl.off('line', onLine);
          res({ at: performance.now(), msg: m });
        }
      } catch {}
    };
    lmRl.on('line', onLine);
  });
  const readyEv = await waitType('session.status');
  const nodeReadyMs = +(readyEv.at - tNode).toFixed(2);
  const op1 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const tReq1 = performance.now();
  const pStarted1 = waitType('hint.started');
  const pReady1 = waitType('hint.ready');
  lm.stdin.write(`hint summarize ${op1} fast\n`);
  const evS1 = await pStarted1;
  const evR1 = await pReady1;
  await new Promise(r => setTimeout(r, 1250));
  const op2 = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const tReq2 = performance.now();
  const pStarted2 = waitType('hint.started');
  const pReady2 = waitType('hint.ready');
  lm.stdin.write(`rerun answer-short ${op2}\n`);
  const evS2 = await pStarted2;
  const evR2 = await pReady2;
  lm.stdin.write('stop\n');
  lmRl.close();
  lm.kill();

  const report = {
    scope: 'offline_node_benchmarks',
    node: process.version,
    budget_reserve_ms: summarize(reserveTimes),
    budget_settle_ms: summarize(settleTimes),
    capture_journal_cycle_ms: summarize(walTimes),
    segment_tokens_1500_ms: summarize(segTimes),
    capture_worker_cold_first_reply_ms: workerColdMs,
    capture_worker_warm_verify_ms: summarize(warmRuns),
    node_worker_startup_to_ready_ms: nodeReadyMs,
    demo_hint_fast: {
      to_started_ms: +(evS1.at - tReq1).toFixed(2),
      to_ready_ms: +(evR1.at - tReq1).toFixed(2),
      worker_ms: +(evR1.msg.latency?.worker_ms ?? 0).toFixed(2)
    },
    demo_rerun: {
      to_started_ms: +(evS2.at - tReq2).toFixed(2),
      to_ready_ms: +(evR2.at - tReq2).toFixed(2),
      worker_ms: +(evR2.msg.latency?.worker_ms ?? 0).toFixed(2)
    }
  };
  console.log(JSON.stringify(report, null, 2));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
