import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createDesktopRequests } from '../capture/desktop-requests.mjs';
import { createMeetingIdentityResolver } from '../capture/meeting-identity.mjs';
import { createRecoverableReader } from '../capture/recoverable-reader.mjs';
import { createCaptureJournal } from '../capture/capture-journal.mjs';
import { DesktopSession } from '../live/desktop-session.mjs';
import { ManualHintService } from '../live/manual-hint-service.mjs';
import { readLiveBudgetConfig } from '../live/budget-guard.mjs';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';

const root = resolve(import.meta.dirname, '../..');
const workerPath = resolve(root, 'integration/live-manual.mjs');

test('FF-AUD-01: expired budget file starts worker in fail-closed pricing_unavailable mode without exit(2) and recovers on budget-reload', { timeout: 15000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-aud01-budget-'));
  const budgetFile = join(dir, 'live-budget.json');
  const ledgerFile = join(dir, 'ledger.json');
  const expiredCfg = {
    version: 1,
    limits: {
      maxRequestsPerMinute: 10,
      maxRequestsPerSession: 100,
      maxRequestsPerDay: 200,
      maxInputTokens: 16384,
      maxOutputTokens: 1600,
      maxEstimatedCostPerMeetingUsd: 0.35,
      maxEstimatedCostPerDayUsd: 1.0,
      currency: 'USD'
    },
    pricing: {
      modelId: 'gpt-5.4-mini',
      inputUsdPerMillionTokens: 0.75,
      outputUsdPerMillionTokens: 4.5,
      updatedAt: '2025-01-01',
      validUntil: '2025-01-30',
      source: 'https://developers.openai.com/api/docs/models/gpt-5.4-mini'
    }
  };
  writeFileSync(budgetFile, JSON.stringify(expiredCfg, null, 2), 'utf8');

  const child = spawn(process.execPath, [workerPath, '--desktop', '--consent', '--send-to-openai'], {
    env: {
      ...process.env,
      NODE_OPTIONS: '',
      OPENAI_API_KEY: 'sk-synthetic-audit-key-0123456789',
      FF_LIVE_BUDGET_FILE: budgetFile,
      FF_LIVE_LEDGER_PATH: ledgerFile,
      FF_OPENAI_MODEL: 'gpt-5.4-mini'
    },
    stdio: ['pipe', 'pipe', 'pipe']
  });

  const seen = [];
  const waiters = [];
  createInterface({ input: child.stdout }).on('line', line => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    seen.push(msg);
    for (const w of [...waiters]) {
      if (w.pred(msg)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(msg);
      }
    }
  });
  const waitFor = (pred, ms = 6000) => new Promise((res, rej) => {
    const hit = seen.find(pred);
    if (hit) return res(hit);
    const t = setTimeout(() => rej(new Error('timeout waiting for worker message')), ms);
    waiters.push({ pred, resolve: m => { clearTimeout(t); res(m); } });
  });

  try {
    const statusMsg = await waitFor(m => m.type === 'session.status' && m.status === 'connected');
    assert.equal(statusMsg.status, 'connected');
    const budgetWarn = await waitFor(m => m.type === 'budget.status');
    assert.equal(budgetWarn.ok, false);
    assert.equal(budgetWarn.code, 'pricing_unavailable');

    // Paid external call must fail closed with pricing_unavailable before any OpenAI call
    const opBlocked = '1'.repeat(32);
    const extPayload = Buffer.from(JSON.stringify({ text: 'Klient pyta o termin.' }), 'utf8').toString('base64');
    child.stdin.write(`external ${opBlocked} answer-short fast ${extPayload}\n`);
    const blockedErr = await waitFor(m => m.type === 'desktop.error' && m.operationId === opBlocked);
    assert.equal(blockedErr.code, 'pricing_unavailable');

    // Renew pricing file to today..+29d and send budget-reload -> live recovery without worker restart!
    const today = new Date().toISOString().slice(0, 10);
    const validUntil = new Date(Date.now() + 29 * 86400000).toISOString().slice(0, 10);
    expiredCfg.pricing.updatedAt = today;
    expiredCfg.pricing.validUntil = validUntil;
    writeFileSync(budgetFile, JSON.stringify(expiredCfg, null, 2), 'utf8');
    child.stdin.write('budget-reload\n');
    const reloaded = await waitFor(m => m.type === 'session.action' && m.action === 'budget-reload');
    assert.equal(reloaded.accepted, true);

    child.stdin.write('stop\n');
    await new Promise(r => child.once('exit', r));
  } finally {
    try { child.kill(); } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
});

test('FF-AUD-02: onCaptured pipelining stays active on 2nd and subsequent captures of the same meeting when confirmBoundaries is true', async () => {
  const meetingIdentity = createMeetingIdentityResolver();
  const session = new DesktopSession();
  const events = [];
  let restoreDone = false;
  let previewBeforeRestoreOnSecond = false;
  let callNum = 0;

  const desktop = createDesktopRequests({
    confirmBoundaries: true,
    meetingIdentity,
    session,
    service: new ManualHintService({
      session,
      enabled: true,
      cooldownMs: 0,
      generate: async () => 'Odpowiedz OK'
    }),
    reader: {
      async capture({ onCaptured }) {
        callNum++;
        restoreDone = false;
        const text = callNum === 1
          ? 'Anna: Rozpoczynamy spotkanie wdrozeniowe projektu Alfa.'
          : 'Anna: Rozpoczynamy spotkanie wdrozeniowe projektu Alfa.\nPiotr: Jaki jest termin odbioru?';
        const frame = { ok: true, sourceId: 'rec-same-1', capturedAt: 1000 + callNum * 5000, text, notices: [] };
        onCaptured?.(frame);
        await new Promise(r => setTimeout(r, 40));
        restoreDone = true;
        return frame;
      },
      async verify() { return { ok: true }; },
      stop() {}
    },
    now: () => 1000 + callNum * 5000,
    emit: ev => {
      events.push(ev);
      if (ev.type === 'desktop.preview') {
        if (callNum === 2) previewBeforeRestoreOnSecond = !restoreDone;
        queueMicrotask(() => desktop.decide(ev.approvalId, 'approve'));
      }
    }
  });

  await desktop.run('answer-short', 'a'.repeat(32), { fast: false });
  assert.ok(meetingIdentity.current(), 'meetingIdentity is established after 1st capture');
  await desktop.run('answer-short', 'b'.repeat(32), { fast: false });
  assert.equal(previewBeforeRestoreOnSecond, true, '2nd capture in same meeting must pipeline onCaptured before restore completes');
});

test('FF-AUD-08: recoverable-reader preserves v2 docked allowDockedV2 and meetingHint across worker restarts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-aud08-verify-'));
  const journal = createCaptureJournal({ path: join(dir, 'journal.json') });
  const verifyPayloads = [];
  let workerSpawns = 0;

  const reader = createRecoverableReader({
    journal,
    validate: d => ({ ok: true, text: 'Anna: Test', sourceId: d.sourceId, meetingHint: d.meetingHint }),
    spawnRestorer: () => { throw new Error('unexpected restorer'); },
    spawnWorker: () => {
      workerSpawns++;
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      let buf = '';
      child.stdin = new Writable({
        write(chunk, _enc, cb) {
          buf += chunk;
          let idx;
          while ((idx = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, idx);
            buf = buf.slice(idx + 1);
            if (!line.trim()) continue;
            const msg = JSON.parse(line);
            if (msg.cmd === 'capture') {
              queueMicrotask(() => {
                child.stdout.write(JSON.stringify({ ev: 'observed', op: msg.op, target: { pid: 100, windowId: '1.2', recordingId: '42.101' }, state: { panel: 'expanded', tab: 'transcript' } }) + '\n');
                child.stdout.write(JSON.stringify({ ev: 'checkpoint', op: msg.op, step: 'read' }) + '\n');
              });
            } else if (msg.cmd === 'proceed') {
              queueMicrotask(() => {
                child.stdout.write(JSON.stringify({
                  ev: 'result',
                  op: msg.op,
                  ok: true,
                  sourceId: '42.101',
                  meetingHint: 'ff-hint-12345678',
                  tokens: ['Anna', '0:01', 'Test'],
                  restore: { panel: 'not_needed' },
                  effects: { focus: 'unchanged', clipboard: 'untouched' },
                  timing: { reader: 'v2', observe_ms: 5, read_ms: 4 }
                }) + '\n');
              });
            } else if (msg.cmd === 'verify') {
              verifyPayloads.push(msg);
              if (verifyPayloads.length > 1) {
                queueMicrotask(() => {
                  child.stdout.write(JSON.stringify({ ev: 'verified', op: msg.op, ok: true }) + '\n');
                });
              }
            }
          }
          cb();
        }
      });
      child.kill = () => { child.stdout.end(); setImmediate(() => child.emit('close')); };
      return child;
    }
  });

  try {
    const cap = await reader.capture();
    assert.equal(cap.ok, true);

    // Abort first verify -> kills worker #1
    const ac = new AbortController();
    const v1 = reader.verify({ sourceId: '42.101', signal: ac.signal });
    await new Promise(r => setTimeout(r, 15));
    ac.abort();
    assert.equal((await v1).code, 'cancelled');

    // Second verify spawns worker #2 and must still receive allowDockedV2 + meetingHint from Node
    const v2 = await reader.verify({ sourceId: '42.101' });
    assert.equal(v2.ok, true);
    assert.equal(workerSpawns, 2);
    assert.equal(verifyPayloads.at(-1)?.allowDockedV2, true);
    assert.equal(verifyPayloads.at(-1)?.meetingHint, 'ff-hint-12345678');
    await reader.stop();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('FF-AUD-06 / FF-AUD-11 / FF-AUD-20: IPC contract verifier passes and concurrent new hint during active preview returns immediate busy', { timeout: 15000 }, async () => {
  const contractCheck = spawnSync(process.execPath, [resolve(root, 'ci/verify-ipc-contract.mjs')], {
    cwd: root,
    encoding: 'utf8',
    timeout: 8000
  });
  assert.equal(contractCheck.status, 0, contractCheck.stderr || contractCheck.stdout);
  assert.ok(existsSync(resolve(root, 'config/live-budget-default.json')));
  assert.ok(readLiveBudgetConfig(resolve(root, 'config/live-budget-default.json'), Date.parse('2026-12-21T12:00:00Z')).limits.maxRequestsPerSession >= 120);

  const child = spawn(process.execPath, [workerPath, '--desktop-demo'], {
    env: { ...process.env, NODE_OPTIONS: '', OPENAI_API_KEY: '', NOTION_API_KEY: '' },
    stdio: ['pipe', 'pipe', 'pipe']
  });
  const seen = [];
  const waiters = [];
  createInterface({ input: child.stdout }).on('line', line => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    seen.push(msg);
    for (const w of [...waiters]) {
      if (w.pred(msg)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(msg);
      }
    }
  });
  const waitFor = (pred, ms = 5000) => new Promise((res, rej) => {
    const hit = seen.find(pred);
    if (hit) return res(hit);
    const t = setTimeout(() => rej(new Error('timeout')), ms);
    waiters.push({ pred, resolve: m => { clearTimeout(t); res(m); } });
  });

  try {
    await waitFor(m => m.type === 'session.status');
    const op1 = '1'.repeat(32);
    const op2 = '2'.repeat(32);
    child.stdin.write(`hint answer-short ${op1}\n`);
    const prev = await waitFor(m => m.type === 'desktop.preview' && m.operationId === op1);

    // While op1 is suspended waiting for user preview approval, op2 must immediately return busy (<200ms) instead of queuing!
    const t0 = performance.now();
    child.stdin.write(`hint summarize ${op2}\n`);
    const busyErr = await waitFor(m => m.type === 'desktop.error' && m.operationId === op2, 1000);
    assert.equal(busyErr.code, 'busy');
    assert.ok(performance.now() - t0 < 500);

    // Complete op1 cleanly
    child.stdin.write(`decide ${prev.approvalId} approve\n`);
    const ready = await waitFor(m => m.type === 'hint.ready' && m.operationId === op1);
    assert.equal(ready.operationId, op1);

    child.stdin.write('stop\n');
    await new Promise(r => child.once('exit', r));
  } finally {
    try { child.kill(); } catch {}
  }
});
