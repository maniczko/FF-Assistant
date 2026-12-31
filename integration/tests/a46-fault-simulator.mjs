/**
 * A-46 — Offline Fault Simulator (synthetic tests & simulator only).
 *
 * Exercises real host/reader/observer/request/reliability/auto-suggestion modules
 * under deterministic synthetic fault conditions:
 *  - hung_process: blocked capture/verify/open_live workers, hung restorer, passive observer hang & backoff
 *  - late_response_after_restart: orphaned frames/callbacks/promises from prior workers/ops/sessions after restart
 *  - source_loss: Fireflies stopped, recording ended/switched, window gone during restore, verify failure, continuity loss
 *  - bounded_retries: single pre-observe retry cap, zero retry after mutation, 3-fail circuit breaker cooldown,
 *                     passive miss cap & exponential backoff, auto-suggestion miss cap, non-retrying paid POST
 *  - protocol_and_staleness: corrupt/oversized frames, TTL/preview expiration, clock rollback, cancellation,
 *                            concurrency busy locks, permanent API failure fallback, privacy leak guard
 *
 * Offline synthetic simulation only: does NOT replace hardware/Fireflies Desktop acceptance (FF-304 / A-47 / A-49).
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { createCaptureJournal } from '../capture/capture-journal.mjs';
import { readFrames, readTranscript } from '../capture/capture-policy.mjs';
import { createDesktopRequests } from '../capture/desktop-requests.mjs';
import { createHealth } from '../capture/p0-health.mjs';
import { createPassiveObserver } from '../capture/passive-observer.mjs';
import { createRecoverableReader } from '../capture/recoverable-reader.mjs';
import { circuit, createReliability } from '../capture/reliability.mjs';
import { createWindowsTextReader, validateDesktopCapture } from '../capture/windows-text-reader.mjs';
import { createAutoSuggestions } from '../live/auto-suggestions.mjs';
import { DesktopSession } from '../live/desktop-session.mjs';
import { ManualHintService } from '../live/manual-hint-service.mjs';
import { createPersistentHttpsTransport } from '../live/openai-hint-client.mjs';

export const STALE_MARKER = 'STALE_SYNTHETIC_CONTENT_9911';
export const FRESH_MARKER = 'FRESH_SYNTHETIC_CONTENT_2244';
export const PRIVATE_MARKER = 'PRIVATE_SYNTHETIC_LINE_7788';

const TARGET = Object.freeze({ pid: 4242, windowId: '42.1001', recordingId: '42.1007' });

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class FakeChild extends EventEmitter {
  constructor(onLine, { keepStdoutOpenOnKill = false } = {}) {
    super();
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.killed = false;
    this.keepStdoutOpenOnKill = keepStdoutOpenOnKill;
    this.received = [];
    let buffer = '';
    this.stdin = new Writable({
      write: (chunk, _enc, cb) => {
        buffer += chunk.toString('utf8');
        let cut;
        while ((cut = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 1);
          if (!this.killed && line.trim()) {
            this.received.push(line);
            queueMicrotask(() => onLine(line, this));
          }
        }
        cb();
      }
    });
  }

  sendRaw(raw) {
    if (!this.stdout.destroyed && !this.stdout.writableEnded) {
      this.stdout.write(raw);
    }
  }

  send(frame) {
    this.sendRaw(JSON.stringify(frame) + '\n');
  }

  kill() {
    if (this.killed) return;
    this.killed = true;
    if (!this.keepStdoutOpenOnKill) {
      this.stdout.end();
    }
    setImmediate(() => this.emit('close'));
  }
}

function sameUiState(a, b) {
  return a.panel === b.panel && a.tab === b.tab;
}

function fakeUi(panel = 'collapsed', rows = [['Anna', '0:05', FRESH_MARKER]]) {
  return {
    state: panel === 'collapsed'
      ? { panel: 'collapsed', tab: 'none', tabName: null }
      : { panel: 'expanded', tab: 'transcript', tabName: null },
    target: { ...TARGET },
    rows,
    actions: []
  };
}

function restoreOnUi(ui, entry) {
  if (entry.target.windowId !== ui.target.windowId) return 'target_gone';
  if (sameUiState(ui.state, entry.before)) return 'not_needed';
  if (!sameUiState(ui.state, entry.expect)) return 'user_changed';
  ui.state = { ...entry.before };
  ui.actions.push('restore:' + entry.before.panel);
  return 'restored';
}

function makeRestorer(ui, { hang = false, counter = { n: 0 }, mutateWindowBeforeRestore = null } = {}) {
  return () => {
    counter.n++;
    return new FakeChild((line, child) => {
      const msg = JSON.parse(line);
      if (hang) return;
      if (mutateWindowBeforeRestore) mutateWindowBeforeRestore(ui);
      child.send({ ev: 'restore', op: msg.op, panel: restoreOnUi(ui, msg) });
    });
  };
}

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ff-a46-'));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

function makeProtocolWorker(ui, behaviour = {}) {
  return () => {
    let waiting = null;
    const child = new FakeChild((line, c) => {
      const msg = JSON.parse(line);
      if (waiting && (msg.cmd === 'proceed' || msg.cmd === 'abort')) {
        const w = waiting;
        waiting = null;
        w(msg.cmd === 'proceed');
        return;
      }
      if (msg.cmd === 'open_live') {
        if (behaviour.hangOpenLive) return;
        c.send({ ev: 'opened', op: msg.op, ok: true });
        return;
      }
      if (msg.cmd === 'verify') {
        if (behaviour.hangVerify) return;
        const ok = behaviour.verifyOk !== undefined
          ? behaviour.verifyOk
          : msg.sourceId === ui.target.recordingId;
        c.send({ ev: 'verified', op: msg.op, ok, code: ok ? null : (behaviour.verifyCode || 'source_changed') });
        return;
      }
      if (msg.cmd === 'capture') runCaptureCmd(msg, c);
    }, { keepStdoutOpenOnKill: Boolean(behaviour.keepStdoutOpenOnKill) });

    behaviour.onSpawn?.(child);
    const ask = () => new Promise(resolve => { waiting = resolve; });

    async function runCaptureCmd(req, c) {
      const op = req.op;
      behaviour.onCaptureStart?.(req, c);
      if (behaviour.crashBeforeObserve) {
        c.kill();
        return;
      }
      if (behaviour.corruptFrame) {
        c.sendRaw('{invalid-json-frame\n');
        return;
      }
      if (behaviour.oversizedFrame) {
        c.sendRaw('{"ev":"result","pad":"' + 'x'.repeat(660000) + '"}\n');
        return;
      }
      const before = { ...ui.state };
      let left = { ...before };
      let mutated = false;
      let code = null;
      c.send({ ev: 'observed', op, target: behaviour.observedTarget ?? ui.target, state: before });
      if (behaviour.crashAfterObserve) {
        c.kill();
        return;
      }
      try {
        if (before.panel === 'collapsed') {
          c.send({ ev: 'intent', op, action: 'expand', target: ui.target, before, expect: { panel: 'expanded', tab: 'other' } });
          if (!(await ask())) throw Error('cancelled');
          mutated = true;
          ui.state = { panel: 'expanded', tab: 'other', tabName: null };
          ui.actions.push('expand');
          left = { ...ui.state };
          c.send({ ev: 'mutated', op, action: 'expand', state: left });
          if (behaviour.crashAfterMutation) {
            c.kill();
            return;
          }
        }
        if (left.tab !== 'transcript') {
          c.send({ ev: 'intent', op, action: 'select_transcript', target: ui.target, before, expect: { panel: 'expanded', tab: 'transcript' } });
          if (!(await ask())) throw Error('cancelled');
          mutated = true;
          ui.state = { panel: 'expanded', tab: 'transcript', tabName: null };
          ui.actions.push('select_transcript');
          left = { ...ui.state };
          c.send({ ev: 'mutated', op, action: 'select_transcript', state: left });
        }
        c.send({ ev: 'checkpoint', op, step: 'read' });
        if (!(await ask())) throw Error('cancelled');
        if (behaviour.blockRead) return;
        if (behaviour.failCode) code = behaviour.failCode;
      } catch (e) {
        code = e.message;
      }
      let panel = 'not_needed';
      if (mutated) {
        panel = behaviour.selfRestoreFails
          ? 'unconfirmed'
          : restoreOnUi(ui, { target: ui.target, before, expect: left });
      }
      const frame = {
        ev: 'result',
        op,
        ok: !code,
        code,
        restore: { panel },
        effects: { focus: 'unchanged', clipboard: 'untouched' }
      };
      if (!code) {
        frame.sourceId = behaviour.resultSource ?? ui.target.recordingId;
        frame.rows = behaviour.rows ?? ui.rows;
      }
      c.send(frame);
    }

    return child;
  };
}

function makeScenario(id, category, description, run) {
  return Object.freeze({ id, category, description, run });
}

export const FAULT_SCENARIOS = Object.freeze([
  // =========================================================================
  // 1. HUNG PROCESS / ZAWIESZONY PROCES (6 scenarios)
  // =========================================================================
  makeScenario(
    'hung_worker_collapsed_pill_timeout_and_restore',
    'hung_process',
    'Blocked UIA worker on collapsed pill times out, gets killed, restorer collapses pill, zero stale text',
    () => withTempDir(async dir => {
      const ui = fakeUi('collapsed', [['Anna', '0:05', STALE_MARKER]]);
      const journal = createCaptureJournal({ path: join(dir, 'j.json') });
      const restoreCount = { n: 0 };
      const spawned = [];
      const reader = createRecoverableReader({
        spawnWorker: makeProtocolWorker(ui, { blockRead: true, onSpawn: c => spawned.push(c) }),
        spawnRestorer: makeRestorer(ui, { counter: restoreCount }),
        journal,
        validate: validateDesktopCapture,
        timeoutMs: 140,
        graceMs: 40,
        restoreTimeoutMs: 200,
        verifyTimeoutMs: 120
      });
      try {
        const res = await reader.capture();
        assert.equal(res.ok, false);
        assert.equal(res.code, 'capture_timeout');
        assert.equal(res.restore.panel, 'restored_by_recovery');
        assert.equal(ui.state.panel, 'collapsed');
        assert.equal(restoreCount.n, 1);
        assert.equal(spawned[0].killed, true);
        assert.equal(reader.busy, false);
        assert.equal(JSON.stringify(res).includes(STALE_MARKER), false);
        return { attempts: spawned.length, staleLeak: false };
      } finally {
        await reader.stop();
      }
    })
  ),

  makeScenario(
    'hung_worker_verify_timeout_kills_and_recovers',
    'hung_process',
    'Worker hung during verify is killed on verifyTimeoutMs and replaced cleanly on next capture',
    () => withTempDir(async dir => {
      const ui = fakeUi('expanded', [['Anna', '0:05', FRESH_MARKER]]);
      const journal = createCaptureJournal({ path: join(dir, 'j.json') });
      let spawns = 0;
      const children = [];
      const reader = createRecoverableReader({
        spawnWorker: () => {
          spawns++;
          return makeProtocolWorker(ui, {
            hangVerify: spawns === 1,
            onSpawn: c => children.push(c)
          })();
        },
        spawnRestorer: makeRestorer(ui),
        journal,
        validate: validateDesktopCapture,
        timeoutMs: 300,
        graceMs: 60,
        restoreTimeoutMs: 200,
        verifyTimeoutMs: 80
      });
      try {
        const v1 = await reader.verify({ sourceId: TARGET.recordingId });
        assert.equal(v1.ok, false);
        assert.equal(v1.code, 'capture_timeout');
        assert.equal(children[0].killed, true);
        const cap = await reader.capture();
        assert.equal(cap.ok, true);
        assert.equal(cap.text.includes(FRESH_MARKER), true);
        assert.equal(spawns, 2);
        return { attempts: spawns, staleLeak: false };
      } finally {
        await reader.stop();
      }
    })
  ),

  makeScenario(
    'hung_passive_observer_watchdog_fault_and_backoff',
    'hung_process',
    'Passive observer watchdog detects hung poll process, kills child, drops snapshot, enters recovering backoff',
    async () => {
      let clock = 10000;
      const statuses = [];
      const children = [];
      const obs = createPassiveObserver({
        launch: () => {
          const c = new FakeChild(() => { /* intentionally silent/hung */ });
          children.push(c);
          return c;
        },
        status: s => statuses.push(s),
        now: () => clock,
        timeout: 60,
        interval: 200
      });
      try {
        const first = await obs.fresh();
        assert.equal(first, null);
        assert.equal(children.length, 1);
        assert.equal(children[0].killed, true);
        assert.equal(statuses.includes('recovering'), true);
        // During backoff window (1000ms), fresh() must NOT respawn child
        clock += 500;
        const blocked = await obs.fresh();
        assert.equal(blocked, null);
        assert.equal(children.length, 1);
        return { attempts: children.length, staleLeak: false };
      } finally {
        obs.stop();
      }
    }
  ),

  makeScenario(
    'hung_fireflies_signal_blocks_active_fallback',
    'hung_process',
    'Hung Fireflies signal blocks standard/passive/prefer fallback during backoff and resumes only after backoff',
    async () => {
      let clock = 1000;
      let activeCalls = 0;
      let failHung = true;
      const obs = createPassiveObserver({
        launch: () => new FakeChild((line, c) => {
          if (line === 'poll') {
            if (failHung) {
              c.send({ ok: false, state: 'hung' });
            } else {
              c.send({ ok: true, key: 'dock', sourceId: '42.1007', rows: [['Anna', '0:05', FRESH_MARKER]] });
            }
          } else if (line === 'take') {
            c.send({ ok: true, key: 'dock', stable: true });
          }
        }),
        now: () => clock,
        timeout: 120
      });
      try {
        await obs.fresh();
        assert.equal(obs.isHung(), true);
        const readerAdapter = {
          isHung: () => obs.isHung(),
          readPassive: s => obs.fresh(s),
          takePassive: s => obs.take(s),
          capture: async () => { activeCalls++; return { ok: true, text: STALE_MARKER }; }
        };
        for (const mode of ['standard', 'passive', 'prefer']) {
          const r = await readTranscript(readerAdapter, {}, { mode });
          assert.equal(r.ok, false);
          assert.equal(r.code, 'fireflies_hung');
        }
        assert.equal(activeCalls, 0);
        // Backoff expires after 1000ms
        clock += 1100;
        assert.equal(obs.isHung(), false);
        failHung = false;
        const recovered = await obs.fresh();
        assert.equal(recovered?.ok, true);
        assert.equal(recovered.text.includes(FRESH_MARKER), true);
        return { attempts: 2, staleLeak: false };
      } finally {
        obs.stop();
      }
    }
  ),

  makeScenario(
    'hung_restorer_unconfirmed_keeps_journal_until_recovery',
    'hung_process',
    'Hung restorer fails closed with restore_unconfirmed, retains WAL journal, and recovers before next capture',
    () => withTempDir(async dir => {
      const ui = fakeUi('collapsed', [['Anna', '0:05', FRESH_MARKER]]);
      const journal = createCaptureJournal({ path: join(dir, 'j.json') });
      let restorerHang = true;
      let workerHang = true;
      const restoreCount = { n: 0 };
      const reader = createRecoverableReader({
        spawnWorker: () => makeProtocolWorker(ui, { blockRead: workerHang })(),
        spawnRestorer: () => {
          restoreCount.n++;
          return new FakeChild((line, c) => {
            if (restorerHang) return;
            const msg = JSON.parse(line);
            c.send({ ev: 'restore', op: msg.op, panel: restoreOnUi(ui, msg) });
          });
        },
        journal,
        validate: validateDesktopCapture,
        timeoutMs: 130,
        graceMs: 35,
        restoreTimeoutMs: 80,
        verifyTimeoutMs: 100
      });
      try {
        const r1 = await reader.capture();
        assert.equal(r1.ok, false);
        assert.equal(r1.code, 'restore_unconfirmed');
        assert.equal(ui.state.panel, 'expanded');
        assert.notEqual(journal.read(), null);
        // Next capture must recover journal first, then read fresh transcript
        restorerHang = false;
        workerHang = false;
        const r2 = await reader.capture();
        assert.equal(r2.ok, true);
        assert.equal(r2.notices.includes('previous_state_recovered'), true);
        assert.equal(ui.state.panel, 'collapsed');
        assert.equal(journal.read(), null);
        assert.equal(restoreCount.n, 2);
        return { attempts: 2, staleLeak: false };
      } finally {
        await reader.stop();
      }
    })
  ),

  makeScenario(
    'hung_worker_open_live_timeout',
    'hung_process',
    'Worker hung during open_live times out with open_timeout, kills worker, and leaves reader unlocked',
    () => withTempDir(async dir => {
      const ui = fakeUi('collapsed');
      const journal = createCaptureJournal({ path: join(dir, 'j.json') });
      const spawned = [];
      const reader = createRecoverableReader({
        spawnWorker: makeProtocolWorker(ui, { hangOpenLive: true, onSpawn: c => spawned.push(c) }),
        spawnRestorer: makeRestorer(ui),
        journal,
        validate: validateDesktopCapture,
        timeoutMs: 300,
        graceMs: 60,
        restoreTimeoutMs: 200
      });
      try {
        const res = await reader.openLive({ timeoutMs: 1000 });
        assert.equal(res.ok, false);
        assert.equal(res.code, 'open_timeout');
        assert.equal(spawned[0].killed, true);
        assert.equal(reader.busy, false);
        return { attempts: 1, staleLeak: false };
      } finally {
        await reader.stop();
      }
    })
  ),

  // =========================================================================
  // 2. LATE RESPONSE AFTER RESTART / SPÓŹNIONA ODPOWIEDŹ PO RESTARCIE (7 scenarios)
  // =========================================================================
  makeScenario(
    'late_worker_frame_after_restart_ignored',
    'late_response_after_restart',
    'Orphaned worker emitting late result frame with stale op/content after restart is ignored by host',
    () => withTempDir(async dir => {
      const ui = fakeUi('expanded', [['Anna', '0:05', FRESH_MARKER]]);
      const journal = createCaptureJournal({ path: join(dir, 'j.json') });
      let spawns = 0;
      let oldChild = null;
      let oldOp = null;
      const reader = createRecoverableReader({
        spawnWorker: () => {
          spawns++;
          if (spawns === 1) {
            return makeProtocolWorker(ui, {
              blockRead: true,
              keepStdoutOpenOnKill: true,
              onSpawn: c => { oldChild = c; },
              onCaptureStart: req => { oldOp = req.op; }
            })();
          }
          return makeProtocolWorker(ui, {
            onCaptureStart: () => {
              // Emit delayed stale response from previous (restarted) worker right as new capture starts!
              oldChild.send({
                ev: 'result',
                op: oldOp,
                ok: true,
                sourceId: TARGET.recordingId,
                rows: [['Anna', '0:01', STALE_MARKER]],
                restore: { panel: 'not_needed' },
                effects: { focus: 'unchanged', clipboard: 'untouched' }
              });
            }
          })();
        },
        spawnRestorer: makeRestorer(ui),
        journal,
        validate: validateDesktopCapture,
        timeoutMs: 120,
        graceMs: 30,
        restoreTimeoutMs: 150
      });
      try {
        const first = await reader.capture();
        assert.equal(first.ok, false);
        assert.equal(first.code, 'capture_timeout');
        const second = await reader.capture();
        assert.equal(second.ok, true);
        assert.equal(second.text.includes(FRESH_MARKER), true);
        assert.equal(second.text.includes(STALE_MARKER), false);
        oldChild.stdout.end();
        return { attempts: spawns, staleLeak: second.text.includes(STALE_MARKER) };
      } finally {
        await reader.stop();
      }
    })
  ),

  makeScenario(
    'late_worker_captured_event_after_timeout_and_restart',
    'late_response_after_restart',
    'Late ev:captured + ev:result from old worker after restart never fires onCaptured or leaks stale text',
    () => withTempDir(async dir => {
      const ui = fakeUi('expanded', [['Anna', '0:05', FRESH_MARKER]]);
      const journal = createCaptureJournal({ path: join(dir, 'j.json') });
      let spawns = 0;
      let oldChild = null;
      let newOp = null;
      const onCapturedTexts = [];
      const reader = createRecoverableReader({
        spawnWorker: () => {
          spawns++;
          if (spawns === 1) {
            return makeProtocolWorker(ui, {
              blockRead: true,
              keepStdoutOpenOnKill: true,
              onSpawn: c => { oldChild = c; }
            })();
          }
          return makeProtocolWorker(ui, {
            onCaptureStart: req => {
              newOp = req.op;
              // Even if old child forged the NEW op id, host guards child !== p!
              oldChild.send({
                ev: 'captured',
                op: newOp,
                sourceId: TARGET.recordingId,
                rows: [['Anna', '0:01', STALE_MARKER]]
              });
              oldChild.send({
                ev: 'result',
                op: newOp,
                ok: true,
                sourceId: TARGET.recordingId,
                rows: [['Anna', '0:01', STALE_MARKER]],
                restore: { panel: 'not_needed' },
                effects: { focus: 'unchanged', clipboard: 'untouched' }
              });
            }
          })();
        },
        spawnRestorer: makeRestorer(ui),
        journal,
        validate: validateDesktopCapture,
        timeoutMs: 120,
        graceMs: 30,
        restoreTimeoutMs: 150
      });
      try {
        const r1 = await reader.capture({ onCaptured: f => onCapturedTexts.push(f.text) });
        assert.equal(r1.ok, false);
        const r2 = await reader.capture({ onCaptured: f => onCapturedTexts.push(f.text) });
        assert.equal(r2.ok, true);
        assert.equal(r2.text.includes(FRESH_MARKER), true);
        assert.equal(r2.text.includes(STALE_MARKER), false);
        assert.equal(onCapturedTexts.some(t => t.includes(STALE_MARKER)), false);
        oldChild.stdout.end();
        return { attempts: spawns, staleLeak: false };
      } finally {
        await reader.stop();
      }
    })
  ),

  makeScenario(
    'late_passive_observer_frame_after_restart',
    'late_response_after_restart',
    'Delayed stdout JSON from restarted passive observer process is dropped without overwriting fresh snapshot',
    async () => {
      let clock = 5000;
      let launches = 0;
      let firstChild = null;
      const obs = createPassiveObserver({
        launch: () => {
          launches++;
          if (launches === 1) {
            firstChild = new FakeChild(() => { /* hang until watchdog faults */ }, { keepStdoutOpenOnKill: true });
            return firstChild;
          }
          return new FakeChild((line, c) => {
            if (line === 'poll') {
              // Old process wakes up late and emits stale transcript on stdout
              firstChild.send({
                ok: true,
                key: 'panel',
                sourceId: '42.1007',
                rows: [['Anna', '0:01', STALE_MARKER]]
              });
              c.send({
                ok: true,
                key: 'panel',
                sourceId: '42.1007',
                rows: [['Anna', '0:05', FRESH_MARKER]]
              });
            } else if (line === 'take') {
              c.send({ ok: true, key: 'panel', stable: true });
            }
          });
        },
        now: () => clock,
        timeout: 60
      });
      try {
        const failed = await obs.fresh();
        assert.equal(failed, null);
        clock += 1200; // past backoff
        const fresh = await obs.fresh();
        assert.equal(fresh?.ok, true);
        assert.equal(fresh.text.includes(FRESH_MARKER), true);
        assert.equal(fresh.text.includes(STALE_MARKER), false);
        firstChild.stdout.end();
        return { attempts: launches, staleLeak: fresh.text.includes(STALE_MARKER) };
      } finally {
        obs.stop();
      }
    }
  ),

  makeScenario(
    'late_reliability_events_from_restarted_operation_and_job',
    'late_response_after_restart',
    'Delayed error/delta/ready events from previous operation or job ID after restart cannot corrupt reliability state',
    async () => {
      let clock = 1000;
      const monitor = createReliability({ now: () => clock });
      monitor.begin('op-1');
      monitor.observe({ type: 'hint.started', operationId: 'op-1', jobId: 'job-1' });
      monitor.end('op-1');
      // Restarted new operation
      monitor.begin('op-2');
      monitor.observe({ type: 'hint.started', operationId: 'op-2', jobId: 'job-2' });
      clock += 200;
      monitor.observe({ type: 'hint.delta', operationId: 'op-2', jobId: 'job-2' });
      // Inject delayed events from op-1 and job-1
      monitor.observe({ type: 'desktop.error', operationId: 'op-1', code: 'capture_timeout' });
      monitor.observe({ type: 'hint.error', operationId: 'op-1', jobId: 'job-1', code: 'ai_timeout' });
      monitor.observe({ type: 'hint.ready', operationId: 'op-2', jobId: 'job-1' });
      monitor.observe({ type: 'hint.delta', operationId: 'op-2', jobId: 'job-1' });
      const mid = monitor.snapshot();
      assert.equal(mid.state, 'streaming');
      assert.equal(mid.session.failed, 0);
      assert.equal(mid.session.completed, 0);
      monitor.observe({ type: 'hint.ready', operationId: 'op-2', jobId: 'job-2' });
      const end = monitor.snapshot();
      assert.equal(end.state, 'idle');
      assert.equal(end.session.completed, 1);
      assert.equal(end.session.failed, 0);
      return { attempts: 2, staleLeak: false };
    }
  ),

  makeScenario(
    'late_ai_response_after_desktop_cancel_and_restart',
    'late_response_after_restart',
    'Cancelled operation whose AI promise resolves late after restart never emits stale hint.ready or deltas',
    async () => {
      const session = new DesktopSession();
      const events = [];
      let call = 0;
      const firstGen = deferred();
      const firstStarted = deferred();
      const reader = {
        capture: async () => ({
          ok: true,
          sourceId: '42.1007',
          capturedAt: 1000,
          text: call === 0 ? STALE_MARKER : FRESH_MARKER,
          restore: { panel: 'not_needed' },
          effects: { clipboard: 'untouched', focus: 'unchanged' }
        }),
        verify: async () => ({ ok: true })
      };
      const service = new ManualHintService({
        session,
        enabled: true,
        cooldownMs: 0,
        generate: async ({ onDelta }) => {
          call++;
          if (call === 1) {
            firstStarted.resolve();
            const val = await firstGen.promise;
            onDelta?.({ delta: STALE_MARKER });
            return val;
          }
          return FRESH_MARKER;
        }
      });
      const desktop = createDesktopRequests({
        reader,
        session,
        service,
        now: () => 1000,
        emit: e => events.push(e)
      });
      const op1 = '1'.repeat(32);
      const op2 = '2'.repeat(32);
      const run1 = desktop.run('answer-short', op1, { fast: true });
      await firstStarted.promise;
      assert.equal(desktop.cancel(), true);
      // Resolve stale provider response late
      firstGen.resolve(STALE_MARKER);
      await run1;
      await desktop.run('answer-short', op2, { fast: true });
      const readyEvents = events.filter(e => e.type === 'hint.ready');
      assert.equal(readyEvents.length, 1);
      assert.equal(readyEvents[0].operationId, op2);
      assert.equal(readyEvents[0].shortAnswer, FRESH_MARKER);
      assert.equal(JSON.stringify(events).includes(STALE_MARKER), false);
      return { attempts: call, staleLeak: JSON.stringify(events).includes(STALE_MARKER) };
    }
  ),

  makeScenario(
    'late_auto_suggestion_after_stop_and_restart',
    'late_response_after_restart',
    'Stopped and restarted auto-suggestions drops in-flight suggestion from prior session with stale content',
    async () => {
      let clock = 10000;
      let queued = null;
      const events = [];
      let call = 0;
      const oldGen = deferred();
      const oldGenStarted = deferred();
      const frame = {
        ok: true,
        sourceId: 'src-1',
        meetingHint: 'meeting-a46-01',
        text: 'Początek spotkania.',
        restore: { panel: 'not_needed' },
        effects: { clipboard: 'untouched' }
      };
      const auto = createAutoSuggestions({
        now: () => clock,
        emit: e => events.push(e),
        canRead: () => true,
        setTimer: fn => { queued = fn; return 1; },
        clearTimer: () => { queued = null; },
        reader: {
          capture: async () => ({ ...frame, capturedAt: clock }),
          verify: async () => ({ ok: true })
        },
        generate: async () => {
          call++;
          if (call === 1) {
            oldGenStarted.resolve();
            return oldGen.promise;
          }
          return { ok: true, text: FRESH_MARKER };
        }
      });
      const tick = async line => {
        if (line) frame.text += '\n' + line;
        clock += 60000;
        const fn = queued;
        queued = null;
        await fn?.();
      };
      assert.equal(auto.start({ token: 'a'.repeat(32), seconds: 60, paid: true }), true);
      await tick();
      const inFlight = tick('Deadline 12 May.');
      await oldGenStarted.promise;
      auto.stop('restart');
      oldGen.resolve({ ok: true, text: STALE_MARKER });
      await inFlight;
      // Start fresh session with new token
      frame.text = 'Nowa sesja po restarcie.';
      assert.equal(auto.start({ token: 'b'.repeat(32), seconds: 60, paid: true }), true);
      await tick();
      await tick('Deadline 20 May.');
      auto.stop('done');
      const cards = events.filter(e => e.type === 'auto.suggestion');
      assert.equal(cards.length, 1);
      assert.equal(cards[0].token, 'b'.repeat(32));
      assert.equal(cards[0].text, FRESH_MARKER);
      assert.equal(JSON.stringify(cards).includes(STALE_MARKER), false);
      return { attempts: call, staleLeak: JSON.stringify(cards).includes(STALE_MARKER) };
    }
  ),

  makeScenario(
    'late_manual_hint_after_session_update_and_restart',
    'late_response_after_restart',
    'ManualHintService rejects delayed deltas and final answer when session transcript updates mid-flight',
    async () => {
      const session = new DesktopSession();
      session.update(STALE_MARKER);
      const wait = deferred();
      const deltas = [];
      let provider;
      const service = new ManualHintService({
        session,
        enabled: true,
        cooldownMs: 0,
        generate: async req => {
          provider = req;
          return wait.promise;
        }
      });
      const pending = service.request({ onDelta: d => deltas.push(d.delta) });
      session.update(FRESH_MARKER);
      provider.onDelta?.({ delta: STALE_MARKER });
      wait.resolve(STALE_MARKER);
      const res = await pending;
      assert.equal(res.ok, false);
      assert.equal(res.code, 'stale_context');
      assert.equal(provider.signal.aborted, true);
      assert.deepEqual(deltas, []);
      return { attempts: 1, staleLeak: deltas.includes(STALE_MARKER) };
    }
  ),

  // =========================================================================
  // 3. SOURCE LOSS / UTRATA ŹRÓDŁA (7 scenarios)
  // =========================================================================
  makeScenario(
    'source_lost_fireflies_not_running',
    'source_loss',
    'Fireflies closed -> fireflies_not_running, zero AI requests, source diagnosis, zero stale reuse',
    async () => {
      const session = new DesktopSession();
      const events = [];
      const health = createHealth();
      const monitor = createReliability();
      let genCalls = 0;
      const reader = {
        capture: async () => ({ ok: false, code: 'fireflies_not_running' }),
        verify: async () => ({ ok: false, code: 'fireflies_not_running' })
      };
      const service = new ManualHintService({
        session,
        enabled: true,
        cooldownMs: 0,
        generate: async () => { genCalls++; return STALE_MARKER; }
      });
      const desktop = createDesktopRequests({
        monitor,
        reader,
        session,
        service,
        emit: e => { events.push(e); health.observe(e); monitor.observe(e); }
      });
      await desktop.run('answer-short', '3'.repeat(32), { fast: true });
      assert.equal(genCalls, 0);
      assert.equal(events.at(-1).type, 'desktop.error');
      assert.equal(events.at(-1).code, 'fireflies_not_running');
      assert.equal(health.summary().diagnosis, 'source');
      assert.equal(monitor.snapshot().session.failed, 1);
      return { attempts: 1, staleLeak: false };
    }
  ),

  makeScenario(
    'source_lost_no_active_recording_clears_reusable_context',
    'source_loss',
    'Recording loss after successful capture clears previous reusable context so rerun cannot leak stale text',
    async () => {
      const session = new DesktopSession();
      const events = [];
      let captureNum = 0;
      let genCalls = 0;
      const reader = {
        capture: async () => {
          captureNum++;
          if (captureNum === 1) {
            return {
              ok: true,
              sourceId: '42.1007',
              capturedAt: 1000,
              text: STALE_MARKER,
              restore: { panel: 'not_needed' },
              effects: { clipboard: 'untouched', focus: 'unchanged' }
            };
          }
          return { ok: false, code: 'no_active_recording' };
        },
        verify: async () => ({ ok: captureNum === 1, code: captureNum === 1 ? null : 'no_active_recording' })
      };
      const service = new ManualHintService({
        session,
        enabled: true,
        cooldownMs: 0,
        generate: async ({ context }) => { genCalls++; return `OK:${context}`; }
      });
      const desktop = createDesktopRequests({ reader, session, service, now: () => 1000, emit: e => events.push(e) });
      await desktop.run('answer-short', '4'.repeat(32), { fast: true });
      assert.equal(genCalls, 1);
      await desktop.run('answer-short', '5'.repeat(32), { fast: true });
      assert.equal(events.at(-1).code, 'no_active_recording');
      await desktop.rerun('summarize', '6'.repeat(32));
      assert.equal(events.at(-1).type, 'desktop.error');
      assert.equal(genCalls, 1);
      return { attempts: captureNum, staleLeak: false };
    }
  ),

  makeScenario(
    'source_lost_window_disappeared_during_restore',
    'source_loss',
    'Fireflies window disappears during restore (target_gone) -> source_changed, blocks AI generation',
    () => withTempDir(async dir => {
      const ui = fakeUi('collapsed', [['Anna', '0:05', STALE_MARKER]]);
      const journal = createCaptureJournal({ path: join(dir, 'j.json') });
      const reader = createRecoverableReader({
        spawnWorker: makeProtocolWorker(ui, { selfRestoreFails: true }),
        spawnRestorer: makeRestorer(ui, { mutateWindowBeforeRestore: u => { u.target.windowId = '42.9999'; } }),
        journal,
        validate: validateDesktopCapture,
        timeoutMs: 400,
        graceMs: 100,
        restoreTimeoutMs: 200
      });
      const events = [];
      let genCalls = 0;
      const desktop = createDesktopRequests({
        reader,
        session: { update: () => true, clear() {} },
        service: { async request() { genCalls++; return { ok: true }; } },
        emit: e => events.push(e)
      });
      try {
        await desktop.run('answer-short', '7'.repeat(32), { fast: true });
        assert.equal(genCalls, 0);
        assert.equal(events.at(-1).code, 'source_changed');
        assert.equal(JSON.stringify(events).includes(STALE_MARKER), false);
        return { attempts: 1, staleLeak: false };
      } finally {
        await reader.stop();
      }
    })
  ),

  makeScenario(
    'source_lost_recording_switched_between_observe_and_result',
    'source_loss',
    'Recording ID changes between observed and result frames -> rejected as source_changed with zero text',
    () => withTempDir(async dir => {
      const ui = fakeUi('expanded', [['Anna', '0:05', STALE_MARKER]]);
      const journal = createCaptureJournal({ path: join(dir, 'j.json') });
      const reader = createRecoverableReader({
        spawnWorker: makeProtocolWorker(ui, { resultSource: '42.8888' }),
        spawnRestorer: makeRestorer(ui),
        journal,
        validate: validateDesktopCapture,
        timeoutMs: 400,
        graceMs: 100,
        restoreTimeoutMs: 200
      });
      try {
        const res = await reader.capture();
        assert.equal(res.ok, false);
        assert.equal(res.code, 'source_changed');
        assert.equal(Object.hasOwn(res, 'text'), false);
        return { attempts: 1, staleLeak: false };
      } finally {
        await reader.stop();
      }
    })
  ),

  makeScenario(
    'source_lost_during_verify_before_send',
    'source_loss',
    'Source disappears between preview approval and pre-send verify -> zero AI calls and source_changed',
    async () => {
      const session = new DesktopSession();
      const events = [];
      let genCalls = 0;
      const reader = {
        capture: async () => ({
          ok: true,
          sourceId: '42.1007',
          capturedAt: 1000,
          text: STALE_MARKER,
          restore: { panel: 'not_needed' },
          effects: { clipboard: 'untouched', focus: 'unchanged' }
        }),
        verify: async () => ({ ok: false, code: 'source_changed' })
      };
      const service = new ManualHintService({
        session,
        enabled: true,
        cooldownMs: 0,
        generate: async () => { genCalls++; return STALE_MARKER; }
      });
      const desktop = createDesktopRequests({
        reader,
        session,
        service,
        now: () => 1000,
        emit: e => {
          events.push(e);
          if (e.type === 'desktop.preview') {
            queueMicrotask(() => desktop.decide(e.approvalId, 'approve'));
          }
        }
      });
      await desktop.run('answer-short', '8'.repeat(32), { fast: false });
      assert.equal(genCalls, 0);
      assert.equal(events.at(-1).type, 'desktop.error');
      assert.equal(events.at(-1).code, 'stale_context');
      return { attempts: 1, staleLeak: false };
    }
  ),

  makeScenario(
    'source_lost_passive_observer_missing_source_stops_cleanly',
    'source_loss',
    'Passive observer stops and discards snapshot immediately when established source disappears',
    async () => {
      let clock = 10000;
      let present = true;
      const statuses = [];
      const obs = createPassiveObserver({
        launch: () => new FakeChild((line, c) => {
          if (line === 'poll') {
            if (present) {
              c.send({ ok: true, key: 'panel', sourceId: '42.1007', rows: [['Anna', '0:05', STALE_MARKER]] });
            } else {
              c.send({ ok: false, state: 'missing' });
            }
          } else if (line === 'take') {
            c.send(present ? { ok: true, key: 'panel', stable: true } : { ok: false, state: 'changed' });
          }
        }),
        status: s => statuses.push(s),
        now: () => clock,
        timeout: 150
      });
      try {
        const first = await obs.fresh();
        assert.equal(first?.ok, true);
        present = false;
        clock += 500;
        const second = await obs.fresh();
        assert.equal(second, null);
        assert.equal(await obs.take(), null);
        assert.equal(statuses.at(-1), 'idle');
        return { attempts: 2, staleLeak: false };
      } finally {
        obs.stop();
      }
    }
  ),

  makeScenario(
    'source_lost_auto_suggestions_continuity_and_meeting_change',
    'source_loss',
    'Auto-suggestions withdraws open offer and stops on source/meeting change with zero paid calls',
    async () => {
      let clock = 10000;
      let queued = null;
      let charged = 0;
      const events = [];
      const frame = {
        ok: true,
        sourceId: 'src-a',
        meetingHint: 'meeting-one-1234',
        text: 'Początek rozmowy.',
        restore: { panel: 'not_needed' },
        effects: { clipboard: 'untouched' }
      };
      const auto = createAutoSuggestions({
        now: () => clock,
        emit: e => events.push(e),
        canRead: () => true,
        setTimer: fn => { queued = fn; return 1; },
        clearTimer: () => { queued = null; },
        reader: {
          capture: async () => ({ ...frame, capturedAt: clock }),
          verify: async () => ({ ok: false, code: 'source_changed' })
        },
        generate: async () => { charged++; return { ok: true, text: STALE_MARKER }; }
      });
      const tick = async line => {
        if (line) frame.text += '\n' + line;
        clock += 60000;
        const fn = queued;
        queued = null;
        await fn?.();
      };
      auto.start({ token: 'c'.repeat(32), seconds: 60, paid: true, confirm: true, offerTtlMs: 120000 });
      await tick();
      await tick('Kto zatwierdzi termin wdrożenia?');
      assert.equal(events.filter(e => e.type === 'auto.offer').length, 1);
      // Now source disappears / switches meeting
      frame.sourceId = 'src-b';
      frame.meetingHint = 'meeting-two-5678';
      await tick('Kolejne pytanie.');
      assert.equal(charged, 0);
      assert.equal(events.some(e => e.type === 'auto.offer.withdraw' && e.reason === 'meeting_changed'), true);
      assert.equal(events.at(-1).state, 'off');
      return { attempts: 3, staleLeak: false };
    }
  ),

  // =========================================================================
  // 4. BOUNDED RETRIES & CIRCUIT BREAKER / OGRANICZENIE PRÓB (6 scenarios)
  // =========================================================================
  makeScenario(
    'retry_cap_single_retry_on_pre_observe_crash',
    'bounded_retries',
    'Pre-observe worker crash triggers at most 1 automatic retry (2 spawns total), never an unbounded loop',
    () => withTempDir(async dir => {
      const ui = fakeUi('expanded');
      const journal = createCaptureJournal({ path: join(dir, 'j.json') });
      let spawns = 0;
      const retryResults = [];
      const reader = createRecoverableReader({
        spawnWorker: () => {
          spawns++;
          return makeProtocolWorker(ui, { crashBeforeObserve: true })();
        },
        spawnRestorer: makeRestorer(ui),
        journal,
        validate: validateDesktopCapture,
        timeoutMs: 300,
        graceMs: 60,
        restoreTimeoutMs: 150,
        onRetry: ok => retryResults.push(ok)
      });
      try {
        const res = await reader.capture();
        assert.equal(res.ok, false);
        assert.equal(res.code, 'capture_unavailable');
        assert.equal(spawns, 2, 'strictly 1 initial attempt + 1 bounded retry');
        assert.deepEqual(retryResults, [false]);
        return { attempts: spawns, staleLeak: false };
      } finally {
        await reader.stop();
      }
    })
  ),

  makeScenario(
    'retry_never_runs_after_ui_mutation_or_observed',
    'bounded_retries',
    'Worker crash after observed/UI mutation performs strictly 0 automatic retries and restores UI once',
    () => withTempDir(async dir => {
      const ui = fakeUi('collapsed');
      const journal = createCaptureJournal({ path: join(dir, 'j.json') });
      let spawns = 0;
      const retries = [];
      const restoreCount = { n: 0 };
      const reader = createRecoverableReader({
        spawnWorker: () => {
          spawns++;
          return makeProtocolWorker(ui, { crashAfterMutation: true })();
        },
        spawnRestorer: makeRestorer(ui, { counter: restoreCount }),
        journal,
        validate: validateDesktopCapture,
        timeoutMs: 300,
        graceMs: 60,
        restoreTimeoutMs: 150,
        onRetry: ok => retries.push(ok)
      });
      try {
        const res = await reader.capture();
        assert.equal(res.ok, false);
        assert.equal(res.code, 'capture_unavailable');
        assert.equal(res.restore.panel, 'restored_by_recovery');
        assert.equal(spawns, 1, 'must never retry after UI mutation');
        assert.equal(retries.length, 0);
        assert.equal(restoreCount.n, 1);
        assert.equal(ui.state.panel, 'collapsed');
        return { attempts: spawns, staleLeak: false };
      } finally {
        await reader.stop();
      }
    })
  ),

  makeScenario(
    'retry_circuit_breaker_opens_after_3_failures_and_blocks_until_cooldown',
    'bounded_retries',
    'Circuit breaker trips after 3 capture failures, blocks 4th call with 0 spawns, re-opens after 15s cooldown',
    () => withTempDir(async dir => {
      const ui = fakeUi('expanded', [['Anna', '0:05', FRESH_MARKER]]);
      const journal = createCaptureJournal({ path: join(dir, 'j.json') });
      let clock = 10000;
      let spawns = 0;
      let failMode = true;
      const reader = createRecoverableReader({
        spawnWorker: () => {
          spawns++;
          return makeProtocolWorker(ui, failMode ? { crashAfterObserve: true } : {})();
        },
        spawnRestorer: makeRestorer(ui),
        journal,
        validate: validateDesktopCapture,
        timeoutMs: 250,
        graceMs: 50,
        restoreTimeoutMs: 150,
        onRetry: () => {},
        now: () => clock
      });
      try {
        for (let i = 0; i < 3; i++) {
          const r = await reader.capture();
          assert.equal(r.ok, false);
        }
        assert.equal(spawns, 3);
        // 4th attempt during 15s cooldown must short-circuit with 0 spawns
        const blocked = await reader.capture();
        assert.equal(blocked.ok, false);
        assert.equal(blocked.code, 'capture_unavailable');
        assert.equal(blocked.diag, 'worker:cooldown');
        assert.equal(spawns, 3);
        // After 15s cooldown, next attempt succeeds
        clock += 15000;
        failMode = false;
        const ok = await reader.capture();
        assert.equal(ok.ok, true);
        assert.equal(ok.text.includes(FRESH_MARKER), true);
        assert.equal(spawns, 4);
        return { attempts: spawns, staleLeak: false };
      } finally {
        await reader.stop();
      }
    })
  ),

  makeScenario(
    'retry_passive_observer_exponential_backoff_and_miss_cap',
    'bounded_retries',
    'Passive observer stops on 4th consecutive miss and enforces exponential fault backoff capped at 60s',
    async () => {
      let clock = 1000;
      let pollCalls = 0;
      const statuses = [];
      const obs = createPassiveObserver({
        launch: () => new FakeChild((line, c) => {
          if (line === 'poll') {
            pollCalls++;
            c.send({ ok: false, state: 'missing' });
          }
        }),
        status: s => statuses.push(s),
        now: () => clock,
        timeout: 100
      });
      try {
        for (let i = 0; i < 4; i++) {
          await obs.fresh();
          clock += 100;
        }
        assert.equal(pollCalls, 4);
        assert.equal(statuses.at(-1), 'idle', '4th consecutive miss stops observer');
        // Verify exponential backoff cap on repeated child crashes (1s -> 2s -> 4s...)
        let crashSpawns = 0;
        const obs2 = createPassiveObserver({
          launch: () => {
            crashSpawns++;
            return new FakeChild((_line, c) => c.kill());
          },
          now: () => clock,
          timeout: 100
        });
        try {
          await obs2.fresh(); // fault 0 -> +1000ms
          assert.equal(crashSpawns, 1);
          clock += 999;
          await obs2.fresh(); // still blocked
          assert.equal(crashSpawns, 1);
          clock += 1;
          await obs2.fresh(); // fault 1 -> +2000ms
          assert.equal(crashSpawns, 2);
          clock += 1999;
          await obs2.fresh(); // still blocked
          assert.equal(crashSpawns, 2);
          clock += 1;
          await obs2.fresh(); // fault 2 -> +4000ms
          assert.equal(crashSpawns, 3);
          clock += 3999;
          await obs2.fresh(); // still blocked
          assert.equal(crashSpawns, 3);
        } finally {
          obs2.stop();
        }
        return { attempts: pollCalls + crashSpawns, staleLeak: false };
      } finally {
        obs.stop();
      }
    }
  ),

  makeScenario(
    'retry_auto_suggestions_passive_miss_cap_pauses_at_5',
    'bounded_retries',
    'Auto-suggestions in 2s passive mode pauses after 5 consecutive empty reads with zero further reads',
    async () => {
      let clock = 10000;
      let queued = null;
      let reads = 0;
      const events = [];
      const auto = createAutoSuggestions({
        now: () => clock,
        emit: e => events.push(e),
        canRead: () => true,
        setTimer: fn => { queued = fn; return 1; },
        clearTimer: () => { queued = null; },
        reader: {
          readPassive: async () => { reads++; return null; },
          resetPassive: () => {}
        },
        generate: async () => ({ ok: true, text: STALE_MARKER })
      });
      auto.start({ token: 'd'.repeat(32), seconds: 2, paid: false });
      for (let i = 0; i < 8; i++) {
        clock += 2000;
        const fn = queued;
        queued = null;
        await fn?.();
      }
      assert.equal(reads, 5, 'must stop polling after 5 consecutive misses');
      assert.equal(events.at(-1).state, 'paused');
      assert.equal(events.at(-1).reason, 'read_error');
      auto.stop('done');
      return { attempts: reads, staleLeak: false };
    }
  ),

  makeScenario(
    'retry_paid_post_no_double_send_on_connection_reset',
    'bounded_retries',
    'Paid POST request experiencing ECONNRESET on reused socket makes strictly 1 attempt (never double-bills)',
    async () => {
      let postAttempts = 0;
      let getAttempts = 0;
      const fakeHttps = {
        Agent: class FakeAgent extends EventEmitter {
          constructor() {
            super();
            this.freeSockets = {};
          }
          destroy() {}
        },
        request(opts, onRes) {
          const req = new EventEmitter();
          req.reusedSocket = true;
          req.write = () => {};
          req.destroy = () => {};
          req.end = () => {
            if (opts.method === 'POST') {
              postAttempts++;
              const err = Object.assign(new Error('socket reset'), { code: 'ECONNRESET' });
              queueMicrotask(() => req.emit('error', err));
              return;
            }
            getAttempts++;
            if (getAttempts === 1) {
              const err = Object.assign(new Error('socket reset'), { code: 'ECONNRESET' });
              queueMicrotask(() => req.emit('error', err));
              return;
            }
            const res = new PassThrough();
            res.statusCode = 200;
            res.headers = {};
            queueMicrotask(() => {
              onRes(res);
              res.end('ok');
            });
          };
          return req;
        }
      };
      const transport = createPersistentHttpsTransport({ httpsImpl: fakeHttps });
      try {
        await assert.rejects(
          () => transport.fetchFn('https://api.openai.com/v1/responses', { method: 'POST', body: '{}' }),
          err => err?.code === 'ECONNRESET'
        );
        assert.equal(postAttempts, 1, 'POST must never retry after ECONNRESET before headers');
        const getRes = await transport.fetchFn('https://api.openai.com/v1/models', { method: 'GET' });
        assert.equal(getRes.ok, true);
        assert.equal(getAttempts, 2, 'idempotent GET may retry once on reused socket reset');
        return { attempts: postAttempts + getAttempts, staleLeak: false };
      } finally {
        transport.close();
      }
    }
  ),

  // =========================================================================
  // 5. PROTOCOL, STALENESS, CONCURRENCY & PRIVACY RESILIENCE (10 scenarios)
  // =========================================================================
  makeScenario(
    'protocol_corrupt_json_frame_kills_and_recovers',
    'protocol_and_staleness',
    'Corrupt JSON frame from worker fails closed, kills worker, and next capture succeeds on clean restart',
    () => withTempDir(async dir => {
      const ui = fakeUi('expanded', [['Anna', '0:05', FRESH_MARKER]]);
      const journal = createCaptureJournal({ path: join(dir, 'j.json') });
      let spawns = 0;
      const reader = createRecoverableReader({
        spawnWorker: () => {
          spawns++;
          return makeProtocolWorker(ui, { corruptFrame: spawns === 1 })();
        },
        spawnRestorer: makeRestorer(ui),
        journal,
        validate: validateDesktopCapture,
        timeoutMs: 300,
        graceMs: 60,
        restoreTimeoutMs: 150
      });
      try {
        const r1 = await reader.capture();
        assert.equal(r1.ok, false);
        assert.equal(r1.code, 'capture_unavailable');
        const r2 = await reader.capture();
        assert.equal(r2.ok, true);
        assert.equal(r2.text.includes(FRESH_MARKER), true);
        assert.equal(spawns, 2);
        return { attempts: spawns, staleLeak: false };
      } finally {
        await reader.stop();
      }
    })
  ),

  makeScenario(
    'protocol_oversized_frame_dropped_without_oom',
    'protocol_and_staleness',
    'Oversized stdout frame (>limit) faults cleanly without delivering truncated/corrupt data',
    async () => {
      const input = new PassThrough();
      const frames = [];
      let faults = 0;
      readFrames(input, f => frames.push(f), () => faults++, 16);
      input.write('OK\n');
      input.write('X'.repeat(40) + '\n');
      input.write(STALE_MARKER + '\n');
      assert.deepEqual(frames, ['OK']);
      assert.equal(faults, 1);
      assert.equal(frames.some(f => f.includes(STALE_MARKER)), false);
      return { attempts: 1, staleLeak: false };
    }
  ),

  makeScenario(
    'stale_passive_ttl_expired_never_served',
    'protocol_and_staleness',
    'Passive observer snapshot older than TTL is dropped and never served on take()',
    async () => {
      let clock = 20000;
      const obs = createPassiveObserver({
        launch: () => new FakeChild((line, c) => {
          if (line === 'poll') {
            c.send({ ok: true, key: 'dock', sourceId: '42.1007', rows: [['Anna', '0:05', STALE_MARKER]] });
          } else if (line === 'take') {
            c.send({ ok: true, key: 'dock', stable: true });
          }
        }),
        now: () => clock,
        ttl: 2000,
        timeout: 100
      });
      try {
        const initial = await obs.fresh();
        assert.equal(initial?.ok, true);
        clock += 2500; // exceed TTL
        const lateTake = await obs.take();
        assert.equal(lateTake, null);
        return { attempts: 2, staleLeak: lateTake !== null };
      } finally {
        obs.stop();
      }
    }
  ),

  makeScenario(
    'stale_desktop_preview_expired_before_approval_never_sent',
    'protocol_and_staleness',
    'Preview approved after maxContextAgeMs is rejected as stale_context with zero AI calls',
    async () => {
      let clock = 1000;
      const session = new DesktopSession();
      const events = [];
      let genCalls = 0;
      const reader = {
        capture: async () => ({
          ok: true,
          sourceId: '42.1007',
          capturedAt: 1000,
          text: STALE_MARKER,
          restore: { panel: 'not_needed' },
          effects: { clipboard: 'untouched', focus: 'unchanged' }
        }),
        verify: async () => ({ ok: true })
      };
      const service = new ManualHintService({
        session,
        enabled: true,
        cooldownMs: 0,
        generate: async () => { genCalls++; return STALE_MARKER; }
      });
      const desktop = createDesktopRequests({
        reader,
        session,
        service,
        maxContextAgeMs: 5000,
        now: () => clock,
        emit: e => {
          events.push(e);
          if (e.type === 'desktop.preview') {
            clock += 6000; // context ages out before user approves
            queueMicrotask(() => desktop.decide(e.approvalId, 'approve'));
          }
        }
      });
      await desktop.run('answer-short', '9'.repeat(32), { fast: false });
      assert.equal(genCalls, 0);
      assert.equal(events.at(-1).type, 'desktop.error');
      assert.equal(events.at(-1).code, 'stale_context');
      return { attempts: 1, staleLeak: false };
    }
  ),

  makeScenario(
    'stale_context_clock_rollback_invalidates_passive_snapshot',
    'protocol_and_staleness',
    'Clock rollback invalidates passive observer snapshot so stale time-skewed sample cannot be served',
    async () => {
      let clock = 50000;
      const obs = createPassiveObserver({
        launch: () => new FakeChild((line, c) => {
          if (line === 'poll') {
            c.send({ ok: true, key: 'dock', sourceId: '42.1007', rows: [['Anna', '0:05', STALE_MARKER]] });
          } else if (line === 'take') {
            c.send({ ok: true, key: 'dock', stable: true });
          }
        }),
        now: () => clock,
        ttl: 5000,
        timeout: 100
      });
      try {
        const first = await obs.fresh();
        assert.equal(first?.ok, true);
        clock -= 1000; // clock moved backwards
        const afterRollback = await obs.take();
        assert.equal(afterRollback, null);
        return { attempts: 2, staleLeak: afterRollback !== null };
      } finally {
        obs.stop();
      }
    }
  ),

  makeScenario(
    'cancelled_capture_never_leaks_late_payload',
    'protocol_and_staleness',
    'Aborted readTranscript returns cancelled across standard/passive/prefer even if underlying read resolves with text',
    async () => {
      for (const mode of ['standard', 'passive', 'prefer']) {
        const ctl = new AbortController();
        const read = async () => {
          ctl.abort();
          return { ok: true, text: STALE_MARKER };
        };
        const res = await readTranscript(
          { capture: read, readPassive: read, takePassive: read },
          { signal: ctl.signal },
          { mode }
        );
        assert.deepEqual(res, { ok: false, code: 'cancelled' });
        assert.equal(JSON.stringify(res).includes(STALE_MARKER), false);
      }
      return { attempts: 3, staleLeak: false };
    }
  ),

  makeScenario(
    'double_concurrent_capture_rejected_busy_no_overlap',
    'protocol_and_staleness',
    'Concurrent capture while another capture is running fails fast with busy and spawns 0 extra workers',
    () => withTempDir(async dir => {
      const ui = fakeUi('collapsed');
      const journal = createCaptureJournal({ path: join(dir, 'j.json') });
      let spawns = 0;
      const reader = createRecoverableReader({
        spawnWorker: () => {
          spawns++;
          return makeProtocolWorker(ui, { blockRead: true })();
        },
        spawnRestorer: makeRestorer(ui),
        journal,
        validate: validateDesktopCapture,
        timeoutMs: 140,
        graceMs: 35,
        restoreTimeoutMs: 150
      });
      try {
        const p1 = reader.capture();
        const p2 = await reader.capture();
        assert.equal(p2.ok, false);
        assert.equal(p2.code, 'busy');
        const r1 = await p1;
        assert.equal(r1.code, 'capture_timeout');
        assert.equal(spawns, 1);
        return { attempts: spawns, staleLeak: false };
      } finally {
        await reader.stop();
      }
    })
  ),

  makeScenario(
    'double_concurrent_desktop_op_rejected_busy_same_id_ignored',
    'protocol_and_staleness',
    'Concurrent desktop request emits busy; duplicate operationId replay is silently ignored (0 extra sends)',
    async () => {
      const session = new DesktopSession();
      const events = [];
      const gate = deferred();
      let genCalls = 0;
      const reader = {
        capture: async () => ({
          ok: true,
          sourceId: '42.1007',
          capturedAt: 1000,
          text: FRESH_MARKER,
          restore: { panel: 'not_needed' },
          effects: { clipboard: 'untouched', focus: 'unchanged' }
        }),
        verify: async () => ({ ok: true })
      };
      const service = new ManualHintService({
        session,
        enabled: true,
        cooldownMs: 0,
        generate: async () => { genCalls++; await gate.promise; return FRESH_MARKER; }
      });
      const desktop = createDesktopRequests({ reader, session, service, now: () => 1000, emit: e => events.push(e) });
      const op1 = 'a1'.repeat(16);
      const op2 = 'b2'.repeat(16);
      const first = desktop.run('answer-short', op1, { fast: true });
      await new Promise(r => setImmediate(r));
      await desktop.run('answer-short', op2, { fast: true });
      assert.equal(events.some(e => e.type === 'desktop.error' && e.operationId === op2 && e.code === 'busy'), true);
      gate.resolve();
      await first;
      // Replaying op1 must be ignored
      await desktop.run('answer-short', op1, { fast: true });
      assert.equal(genCalls, 1);
      return { attempts: genCalls, staleLeak: false };
    }
  ),

  makeScenario(
    'api_permanent_failure_stops_auto_suggestions_offers_local_fallback',
    'protocol_and_staleness',
    'Permanent AI auth/quota failure stops paid auto-suggestions with fallback:local and makes 0 retries',
    async () => {
      let clock = 10000;
      let queued = null;
      let calls = 0;
      const events = [];
      const frame = {
        ok: true,
        sourceId: 'src-1',
        meetingHint: 'meeting-perm-01',
        text: 'Początek.',
        restore: { panel: 'not_needed' },
        effects: { clipboard: 'untouched' }
      };
      const auto = createAutoSuggestions({
        now: () => clock,
        emit: e => events.push(e),
        canRead: () => true,
        setTimer: fn => { queued = fn; return 1; },
        clearTimer: () => { queued = null; },
        reader: {
          capture: async () => ({ ...frame, capturedAt: clock }),
          verify: async () => ({ ok: true })
        },
        generate: async () => { calls++; return { ok: false, code: 'ai_unauthorized', attempted: true }; }
      });
      const tick = async line => {
        if (line) frame.text += '\n' + line;
        clock += 60000;
        const fn = queued;
        queued = null;
        await fn?.();
      };
      auto.start({ token: 'e'.repeat(32), seconds: 60, paid: true });
      await tick();
      await tick('Deadline 12 May.');
      await tick('Deadline 19 May.');
      assert.equal(calls, 1);
      assert.equal(events.at(-1).state, 'off');
      assert.equal(events.at(-1).reason, 'ai_unauthorized');
      assert.equal(events.at(-1).fallback, 'local');
      return { attempts: calls, staleLeak: false };
    }
  ),

  makeScenario(
    'windows_text_reader_hung_child_timeout_and_recovery',
    'hung_process',
    'Windows text reader kills hung clipboard child on timeout and recovers on next read without stale content',
    async () => {
      let spawns = 0;
      const children = [];
      const reader = createWindowsTextReader({
        timeoutMs: 80,
        spawnReader: () => {
          spawns++;
          const c = new FakeChild((_line, child) => {
            if (spawns === 1) return; // hung on first spawn
            child.send({ ok: true, sourceId: '1.2', clipboardText: FRESH_MARKER });
          });
          children.push(c);
          return c;
        }
      });
      try {
        const r1 = await reader.capture({ maxChars: 500 });
        assert.equal(r1.ok, false);
        assert.equal(r1.code, 'capture_timeout');
        assert.equal(children[0].killed, true);
        const r2 = await reader.capture({ maxChars: 500 });
        assert.equal(r2.ok, true);
        assert.equal(r2.text.includes(FRESH_MARKER), true);
        assert.equal(spawns, 2);
        return { attempts: spawns, staleLeak: false };
      } finally {
        reader.stop();
      }
    }
  ),

  makeScenario(
    'zero_private_content_leak_across_all_fault_reports_and_diagnostics',
    'protocol_and_staleness',
    'Reliability snapshot, persisted JSON, HTML export and health summary never leak transcript or private markers',
    () => withTempDir(async dir => {
      let clock = Date.UTC(2026, 11, 30, 12, 0, 0);
      const monitor = createReliability({ dir, now: () => clock });
      const health = createHealth(() => clock);
      const codes = [
        'fireflies_hung', 'capture_timeout', 'source_changed', 'restore_unconfirmed',
        'ai_timeout', 'ai_unavailable', 'stream_interrupted', 'worker_restart'
      ];
      for (const code of codes) {
        const ev = { type: 'desktop.error', code, text: PRIVATE_MARKER, diag: PRIVATE_MARKER, message: STALE_MARKER };
        monitor.observe(ev);
        health.observe(ev);
        clock += 1000;
      }
      monitor.sample();
      monitor.retry(true);
      assert.equal(monitor.save(), true);
      assert.equal(monitor.exportReport(), true);
      const blobs = [
        JSON.stringify(monitor.snapshot()),
        JSON.stringify(health.summary()),
        readFileSync(join(dir, 'reliability.json'), 'utf8'),
        readFileSync(join(dir, 'report.json'), 'utf8'),
        readFileSync(join(dir, 'report.html'), 'utf8')
      ];
      const leaked = blobs.some(b => b.includes(PRIVATE_MARKER) || b.includes(STALE_MARKER));
      assert.equal(leaked, false);
      return { attempts: codes.length, staleLeak: false, privacyLeak: leaked };
    })
  ),

  // =========================================================================
  // 6. FULL ERROR-CLASS MATRIX COVERAGE (6 additional fault-class scenarios -> 36 total)
  // =========================================================================
  makeScenario(
    'circuit_breaker_ignores_non_reader_errors_and_resets_on_success',
    'bounded_retries',
    'Circuit breaker trips only on capture_unavailable/capture_timeout and resets cleanly on success or explicit reset',
    async () => {
      let clock = 500;
      const b = circuit({ now: () => clock, threshold: 3, cooldown: 15000 });
      b.finish({ code: 'source_changed' });
      b.finish({ code: 'fireflies_not_running' });
      b.finish({ code: 'no_active_recording' });
      assert.equal(b.ready(), true, 'source errors must not trip reader circuit');
      b.finish({ code: 'capture_timeout' });
      b.finish({ code: 'capture_unavailable' });
      b.finish({ ok: true });
      b.finish({ code: 'capture_timeout' });
      assert.equal(b.ready(), true, 'success resets consecutive failure counter');
      b.finish({ code: 'capture_timeout' });
      b.finish({ code: 'capture_unavailable' });
      assert.equal(b.ready(), false, '3 consecutive reader faults open breaker');
      b.reset();
      assert.equal(b.ready(), true, 'explicit reset closes breaker');
      return { attempts: 9, staleLeak: false };
    }
  ),

  makeScenario(
    'source_lost_layout_drift_triggers_fireflies_layout_changed_at_3',
    'source_loss',
    'Three consecutive structural UI failures escalate to fireflies_layout_changed with layout:suspected diag',
    () => withTempDir(async dir => {
      const ui = fakeUi('expanded');
      const journal = createCaptureJournal({ path: join(dir, 'j.json') });
      const reader = createRecoverableReader({
        spawnWorker: makeProtocolWorker(ui, { failCode: 'panel_state_unknown' }),
        spawnRestorer: makeRestorer(ui),
        journal,
        validate: validateDesktopCapture,
        timeoutMs: 300,
        graceMs: 60,
        restoreTimeoutMs: 150
      });
      try {
        const r1 = await reader.capture();
        const r2 = await reader.capture();
        const r3 = await reader.capture();
        assert.equal(r1.code, 'panel_state_unknown');
        assert.equal(r2.code, 'panel_state_unknown');
        assert.equal(r3.code, 'fireflies_layout_changed');
        assert.match(r3.diag, /^layout:suspected;/);
        return { attempts: 3, staleLeak: false };
      } finally {
        await reader.stop();
      }
    })
  ),

  makeScenario(
    'late_verify_response_from_killed_worker_after_abort_ignored',
    'late_response_after_restart',
    'Aborted verify kills worker and ignores delayed ev:verified arriving later from that dead worker',
    () => withTempDir(async dir => {
      const ui = fakeUi('expanded', [['Anna', '0:05', FRESH_MARKER]]);
      const journal = createCaptureJournal({ path: join(dir, 'j.json') });
      let spawns = 0;
      let oldChild = null;
      const reader = createRecoverableReader({
        spawnWorker: () => {
          spawns++;
          if (spawns === 1) {
            return makeProtocolWorker(ui, {
              hangVerify: true,
              keepStdoutOpenOnKill: true,
              onSpawn: c => { oldChild = c; }
            })();
          }
          return makeProtocolWorker(ui, { verifyOk: false, verifyCode: 'source_changed' })();
        },
        spawnRestorer: makeRestorer(ui),
        journal,
        validate: validateDesktopCapture,
        timeoutMs: 300,
        graceMs: 60,
        restoreTimeoutMs: 150,
        verifyTimeoutMs: 250
      });
      try {
        const ctl = new AbortController();
        const pending = reader.verify({ sourceId: TARGET.recordingId, signal: ctl.signal });
        await new Promise(r => setImmediate(r));
        ctl.abort();
        const r1 = await pending;
        assert.deepEqual(r1, { ok: false, code: 'cancelled' });
        // Old worker emits stale ok:true after restart while new worker knows source changed
        const r2Promise = reader.verify({ sourceId: TARGET.recordingId });
        oldChild.send({ ev: 'verified', op: 'stale-op', ok: true });
        const r2 = await r2Promise;
        assert.equal(r2.ok, false);
        assert.equal(r2.code, 'source_changed');
        oldChild.stdout.end();
        return { attempts: spawns, staleLeak: false };
      } finally {
        await reader.stop();
      }
    })
  ),

  makeScenario(
    'source_lost_auto_suggestions_in_flight_correction_drops_stale_card',
    'source_loss',
    'Transcript line corrected/removed during in-flight paid generation withdraws suggestion without emitting stale card',
    async () => {
      let clock = 10000;
      let queued = null;
      const events = [];
      let text = 'Klient: Dzień dobry.';
      const auto = createAutoSuggestions({
        now: () => clock,
        emit: e => events.push(e),
        canRead: () => true,
        setTimer: fn => { queued = fn; return 1; },
        clearTimer: () => { queued = null; },
        reader: {
          capture: async () => ({
            ok: true,
            sourceId: 's1',
            capturedAt: clock,
            restore: { panel: 'not_needed' },
            effects: { clipboard: 'untouched' },
            notices: [],
            text
          }),
          verify: async () => ({ ok: true })
        },
        generate: async () => {
          text = 'Klient: Dzień dobry.\nKlient: Cofam wcześniejsze pytanie.';
          return { ok: true, text: STALE_MARKER, attempted: true };
        }
      });
      const tick = async () => {
        clock += 30000;
        const fn = queued;
        queued = null;
        await fn?.();
      };
      auto.start({ token: 'f'.repeat(32), seconds: 30, paid: true, confirm: false });
      await tick();
      text += '\nKlient: Kiedy wdrożenie?';
      await tick();
      auto.stop('done');
      assert.equal(events.filter(e => e.type === 'auto.suggestion').length, 0);
      assert.equal(events.some(e => e.type === 'auto.suggestion.withdrawn' && e.reason === 'source_corrected'), true);
      assert.equal(JSON.stringify(events).includes(STALE_MARKER), false);
      return { attempts: 1, staleLeak: JSON.stringify(events).includes(STALE_MARKER) };
    }
  ),

  makeScenario(
    'hung_reader_stop_drains_and_blocks_subsequent_captures',
    'hung_process',
    'Calling reader.stop() while worker is hung cancels cleanly, restores collapsed pill, and rejects subsequent captures',
    () => withTempDir(async dir => {
      const ui = fakeUi('collapsed', [['Anna', '0:05', STALE_MARKER]]);
      const journal = createCaptureJournal({ path: join(dir, 'j.json') });
      const reader = createRecoverableReader({
        spawnWorker: makeProtocolWorker(ui, { blockRead: true }),
        spawnRestorer: makeRestorer(ui),
        journal,
        validate: validateDesktopCapture,
        timeoutMs: 2000,
        graceMs: 60,
        restoreTimeoutMs: 200
      });
      const pending = reader.capture();
      await new Promise(r => setTimeout(r, 40));
      await reader.stop();
      const first = await pending;
      assert.equal(first.ok, false);
      assert.equal(first.code, 'cancelled');
      assert.equal(ui.state.panel, 'collapsed');
      const afterStop = await reader.capture();
      assert.equal(afterStop.ok, false);
      assert.equal(afterStop.code, 'busy');
      assert.equal(JSON.stringify(first).includes(STALE_MARKER), false);
      return { attempts: 1, staleLeak: false };
    })
  ),

  makeScenario(
    'source_lost_passive_recovery_resets_serial_on_different_surface',
    'source_loss',
    'After passive fault, reconnecting to a different surface allocates a new sourceId serial and never mixes timelines',
    async () => {
      let clock = 10000;
      let phase = 1;
      const obs = createPassiveObserver({
        launch: () => new FakeChild((line, c) => {
          if (line === 'poll') {
            if (phase === 1) {
              c.send({ ok: true, key: 'panel-A', sourceId: '42.1001', meetingHint: 'mtg-alpha-001', rows: [['Anna', '0:05', STALE_MARKER]] });
            } else if (phase === 2) {
              c.kill();
            } else {
              c.send({ ok: true, key: 'panel-B', sourceId: '42.2002', meetingHint: 'mtg-beta-002', rows: [['Jan', '0:05', FRESH_MARKER]] });
            }
          } else if (line === 'take') {
            c.send({ ok: true, key: phase === 1 ? 'panel-A' : 'panel-B', stable: true });
          }
        }),
        now: () => clock,
        timeout: 120
      });
      try {
        const s1 = await obs.fresh();
        assert.equal(s1?.ok, true);
        assert.equal(s1.text.includes(STALE_MARKER), true);
        phase = 2;
        clock += 500;
        const s2 = await obs.fresh();
        assert.equal(s2, null);
        phase = 3;
        clock += 2000;
        const s3 = await obs.fresh();
        assert.equal(s3?.ok, true);
        assert.notEqual(s3.sourceId, s1.sourceId);
        assert.equal(s3.text.includes(FRESH_MARKER), true);
        assert.equal(s3.text.includes(STALE_MARKER), false);
        return { attempts: 3, staleLeak: s3.text.includes(STALE_MARKER) };
      } finally {
        obs.stop();
      }
    }
  )
]);

export async function runFaultSimulationSuite(scenarios = FAULT_SCENARIOS) {
  const results = [];
  const byCategory = {};
  let staleContentLeaks = 0;
  let privacyLeaks = 0;

  for (const scenario of scenarios) {
    const started = performance.now();
    try {
      const outcome = await scenario.run();
      const durationMs = Math.round((performance.now() - started) * 100) / 100;
      if (outcome?.staleLeak) staleContentLeaks++;
      if (outcome?.privacyLeak) privacyLeaks++;
      results.push(Object.freeze({
        id: scenario.id,
        category: scenario.category,
        ok: true,
        attempts: outcome?.attempts ?? 1,
        durationMs
      }));
    } catch (error) {
      const durationMs = Math.round((performance.now() - started) * 100) / 100;
      results.push(Object.freeze({
        id: scenario.id,
        category: scenario.category,
        ok: false,
        error: String(error?.message || error).slice(0, 200),
        durationMs
      }));
    }
    byCategory[scenario.category] ??= { total: 0, passed: 0, failed: 0 };
    byCategory[scenario.category].total++;
    if (results.at(-1).ok) byCategory[scenario.category].passed++;
    else byCategory[scenario.category].failed++;
  }

  const passed = results.filter(r => r.ok).length;
  const failed = results.length - passed;

  return Object.freeze({
    schemaVersion: 1,
    origin: 'offline-synthetic-simulator',
    hardwareVerified: false,
    totalScenarios: results.length,
    passed,
    failed,
    staleContentLeaks,
    privacyLeaks,
    byCategory: Object.freeze(byCategory),
    results: Object.freeze(results)
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const report = await runFaultSimulationSuite();
  const serialized = JSON.stringify(report, null, 2);
  if (serialized.includes(STALE_MARKER) || serialized.includes(FRESH_MARKER) || serialized.includes(PRIVATE_MARKER)) {
    throw new Error('simulator_report_privacy_violation');
  }
  console.log(serialized);
  if (report.failed > 0 || report.totalScenarios < 30) process.exitCode = 1;
}
