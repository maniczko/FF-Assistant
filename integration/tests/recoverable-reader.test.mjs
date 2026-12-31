// Synthetic tests only: a simulated Fireflies UI and in-process fake workers.
// They verify the host protocol, the write-ahead journal and recovery logic.
// They are NOT evidence that the real Fireflies Desktop application behaves this way.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough, Writable} from 'node:stream';
import {mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createCaptureJournal} from '../capture/capture-journal.mjs';
import {createRecoverableReader} from '../capture/recoverable-reader.mjs';
import {validateDesktopCapture} from '../capture/windows-text-reader.mjs';
import {createDesktopRequests} from '../capture/desktop-requests.mjs';

const SECRET_LINE = 'Synthetic secret sentence 4711.';
const TARGET = {pid: 4242, windowId: '42.1001', recordingId: '42.1007'};

function fakeUi(panel = 'collapsed') {
  return {
    state: panel === 'collapsed' ? {panel, tab: 'none', tabName: null} : {panel, tab: 'transcript', tabName: null},
    target: {...TARGET},
    rows: [['', 'Anna', '0:05', SECRET_LINE], ['', 'Jan', '0:12', 'Jakie sa nastepne kroki?']],
    actions: []
  };
}
const same = (a, b) => a.panel === b.panel && a.tab === b.tab;

class FakeChild extends EventEmitter {
  constructor(onLine) {
    super();
    this.stdout = new PassThrough();
    this.killed = false;
    let buffer = '';
    this.stdin = new Writable({write: (chunk, _enc, cb) => {
      buffer += chunk;
      let cut;
      while ((cut = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, cut); buffer = buffer.slice(cut + 1);
        if (!this.killed) queueMicrotask(() => onLine(JSON.parse(line), this));
      }
      cb();
    }});
  }
  send(frame) { if (!this.killed) this.stdout.write(JSON.stringify(frame) + '\n'); }
  kill() {
    if (this.killed) return;
    this.killed = true;
    this.stdout.end();
    setImmediate(() => this.emit('close'));
  }
}

// Simulates the restore logic of Restore-FirefliesState.ps1 on the fake UI.
function restoreOnUi(ui, entry) {
  if (entry.target.windowId !== ui.target.windowId) return 'target_gone';
  if (same(ui.state, entry.before)) return 'not_needed';
  if (!same(ui.state, entry.expect)) return 'user_changed';
  ui.state = {...entry.before};
  ui.actions.push('restore:' + entry.before.panel);
  return 'restored';
}

function makeRestorer(ui, {hang = false, counter = {n: 0}} = {}) {
  return () => {
    counter.n++;
    return new FakeChild((msg, child) => {
      if (hang) return;
      child.send({ev: 'restore', op: msg.op, panel: restoreOnUi(ui, msg)});
    });
  };
}

/** Fake worker that follows the FirefliesCaptureWorker.ps1 protocol. */
function makeWorker(ui, behaviour = {}) {
  return () => {
    let waiting = null;
    const child = new FakeChild((msg, c) => {
      if (waiting && (msg.cmd === 'proceed' || msg.cmd === 'abort')) { const w = waiting; waiting = null; w(msg.cmd === 'proceed'); return; }
      if (msg.cmd === 'verify') {
        c.send({ev: 'verified', op: msg.op, ok: msg.sourceId === ui.target.recordingId, code: msg.sourceId === ui.target.recordingId ? null : 'source_changed'});
        return;
      }
      if (msg.cmd === 'capture') run(msg, c);
    });
    const ask = () => new Promise(r => { waiting = r; });
    async function run(req, c) {
      const op = req.op;
      const before = {...ui.state};
      let left = {...before}, mutated = false, code = null, rows = null;
      c.send({ev: 'observed', op, target: behaviour.observedTarget ?? ui.target, state: before});
      try {
        if (before.panel === 'collapsed') {
          behaviour.onIntent?.();
          c.send({ev: 'intent', op, action: 'expand', target: ui.target, before, expect: {panel: 'expanded', tab: 'other'}});
          if (!(await ask())) throw Error('cancelled');
          mutated = true;
          ui.state = {panel: 'expanded', tab: 'other', tabName: null}; ui.actions.push('expand');
          left = {...ui.state};
          c.send({ev: 'mutated', op, action: 'expand', state: left});
        }
        if (left.tab !== 'transcript') {
          c.send({ev: 'intent', op, action: 'select_transcript', target: ui.target, before, expect: {panel: 'expanded', tab: 'transcript'}});
          if (!(await ask())) throw Error('cancelled');
          mutated = true;
          ui.state = {panel: 'expanded', tab: 'transcript', tabName: null}; ui.actions.push('select_transcript');
          left = {...ui.state};
          c.send({ev: 'mutated', op, action: 'select_transcript', state: left});
        }
        c.send({ev: 'checkpoint', op, step: 'read'});
        if (!(await ask())) throw Error('cancelled');
        if (behaviour.userChangesDuringRead) ui.state = {panel: 'expanded', tab: 'other', tabName: 'Notes'};
        if (behaviour.blockRead) return; // blocked UIA call: never answers
        rows = ui.rows;
      } catch (e) { code = e.message; }
      let panel = 'not_needed';
      if (mutated) panel = behaviour.selfRestoreFails ? 'unconfirmed' : restoreOnUi(ui, {target: ui.target, before, expect: left});
      const frame = {ev: 'result', op, ok: !code, code, restore: {panel}, effects: {focus: 'unchanged', clipboard: 'untouched'}};
      if (!code) {
        frame.sourceId = behaviour.resultSource ?? ui.target.recordingId;
        if (behaviour.tokens) frame.tokens = behaviour.tokens; else frame.rows = rows;
      }
      if (behaviour.diag) frame.diag = behaviour.diag;
      c.send(frame);
    }
    return child;
  };
}

function setup(ui, {behaviour, restorer, journalOptions, readerOptions} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ff-capture-'));
  const journal = createCaptureJournal({path: join(dir, 'capture-journal.json'), ...journalOptions});
  const restoreCount = {n: 0};
  const reader = createRecoverableReader({
    spawnWorker: makeWorker(ui, behaviour),
    spawnRestorer: restorer ?? makeRestorer(ui, {counter: restoreCount}),
    journal, validate: validateDesktopCapture,
    timeoutMs: 600, graceMs: 200, restoreTimeoutMs: 300, verifyTimeoutMs: 300,
    ...readerOptions
  });
  return {reader, journal, dir, restoreCount, cleanup: () => rmSync(dir, {recursive: true, force: true})};
}

test('collapsed pill: expands, reads newest utterance, collapses again and confirms it', async () => {
  const ui = fakeUi('collapsed');
  const {reader, journal, cleanup, restoreCount} = setup(ui);
  try {
    const result = await reader.capture();
    assert.equal(result.ok, true);
    assert.equal(result.restore.panel, 'restored');
    assert.match(result.text, /Jakie sa nastepne kroki\?$/);
    assert.deepEqual(ui.state.panel, 'collapsed');
    assert.deepEqual(ui.actions, ['expand', 'select_transcript', 'restore:collapsed']);
    assert.equal(journal.read(), null, 'journal is cleared after confirmed restore');
    assert.equal(restoreCount.n, 0, 'no separate restore process needed');
    await reader.stop();
  } finally { cleanup(); }
});

test('expanded pill on Transcript: no UI change at all', async () => {
  const ui = fakeUi('expanded');
  const {reader, cleanup} = setup(ui);
  try {
    const result = await reader.capture();
    assert.equal(result.ok, true);
    assert.equal(result.restore.panel, 'not_needed');
    assert.deepEqual(ui.actions, []);
    await reader.stop();
  } finally { cleanup(); }
});

test('preflight trial lock rejects a different initial layout or recording before journal or UI changes', async () => {
  const ui = fakeUi('collapsed');
  const {reader, journal, cleanup, restoreCount} = setup(ui);
  try {
    const start = {...ui.state, target: {...TARGET}};
    const moved = await reader.capture({expectedStart: {...start, panel: 'expanded', tab: 'transcript'}});
    assert.equal(moved.code, 'trial_start_unconfirmed');
    assert.equal(moved.diag, 'start:panel=collapsed,tab=none');
    ui.target.recordingId = '42.1008';
    assert.equal((await reader.capture({expectedStart: start})).code, 'source_changed');
    assert.deepEqual(ui.actions, []);
    assert.equal(journal.read(), null);
    assert.equal(restoreCount.n, 0);
    ui.target.recordingId = TARGET.recordingId;
    assert.equal((await reader.capture({expectedStart: start})).ok, true);
  } finally { await reader.stop(); cleanup(); }
});

test('worker killed on timeout after expanding: separate process restores the pill before the lock is released', async () => {
  const ui = fakeUi('collapsed');
  const {reader, journal, cleanup, restoreCount} = setup(ui, {behaviour: {blockRead: true}});
  try {
    const first = reader.capture();
    await new Promise(r => setTimeout(r, 100));
    assert.equal(ui.state.panel, 'expanded');
    const journalText = readFileSync(journal.path, 'utf8');
    assert.ok(!journalText.includes(SECRET_LINE), 'journal never contains transcript');
    assert.deepEqual((await reader.capture()).code, 'busy', 'no overlapping operation');
    const result = await first;
    assert.equal(result.ok, false);
    assert.equal(result.code, 'capture_timeout');
    assert.equal(result.restore.panel, 'restored_by_recovery');
    assert.equal(ui.state.panel, 'collapsed');
    assert.equal(restoreCount.n, 1);
    assert.equal(journal.read(), null);
    assert.equal(Object.hasOwn(result, 'text'), false);
    await reader.stop();
  } finally { cleanup(); }
});

test('cancellation while UIA is blocked: grace period, kill, restore, then report cancelled', async () => {
  const ui = fakeUi('collapsed');
  const {reader, cleanup} = setup(ui, {behaviour: {blockRead: true}, readerOptions: {timeoutMs: 5000}});
  try {
    const controller = new AbortController();
    const pending = reader.capture({signal: controller.signal});
    await new Promise(r => setTimeout(r, 80));
    controller.abort();
    const result = await pending;
    assert.equal(result.code, 'cancelled');
    assert.equal(result.restore.panel, 'restored_by_recovery');
    assert.equal(ui.state.panel, 'collapsed');
    await reader.stop();
  } finally { cleanup(); }
});

test('cancellation before the first UI change: nothing is touched and no restore process runs', async () => {
  const ui = fakeUi('collapsed');
  const c2 = new AbortController();
  // Cancel exactly when the worker announces its first UI change.
  const {reader, journal, cleanup, restoreCount} = setup(ui, {behaviour: {onIntent: () => c2.abort()}});
  try {
    const controller = new AbortController();
    controller.abort();
    assert.equal((await reader.capture({signal: controller.signal})).code, 'cancelled');
    const result = await reader.capture({signal: c2.signal});
    assert.equal(result.code, 'cancelled');
    assert.deepEqual(ui.actions, []);
    assert.equal(restoreCount.n, 0);
    assert.equal(journal.read(), null);
    await reader.stop();
  } finally { cleanup(); }
});

test('a deliberate user change during the operation is kept and reported, never reverted', async () => {
  const ui = fakeUi('collapsed');
  const {reader, cleanup} = setup(ui, {behaviour: {userChangesDuringRead: true, blockRead: true}});
  try {
    const result = await reader.capture();
    assert.equal(result.ok, false);
    assert.equal(result.code, 'user_changed');
    assert.deepEqual(ui.state, {panel: 'expanded', tab: 'other', tabName: 'Notes'});
    await reader.stop();
  } finally { cleanup(); }
});

test('unconfirmed restoration is reported as failure; journal is kept and retried before the next capture', async () => {
  const ui = fakeUi('collapsed');
  let hang = true;
  const restorer = () => new FakeChild((msg, child) => { if (!hang) child.send({ev: 'restore', op: msg.op, panel: restoreOnUi(ui, msg)}); });
  const {reader, journal, cleanup} = setup(ui, {behaviour: {blockRead: true}, restorer});
  try {
    const result = await reader.capture();
    assert.equal(result.code, 'restore_unconfirmed');
    assert.equal(ui.state.panel, 'expanded');
    assert.notEqual(journal.read(), null, 'journal kept for a later recovery');
    hang = false;
    const retry = await reader.capture();
    // Recovery collapsed the pill first; the blocked worker then timed out again and was recovered too.
    assert.equal(retry.code, 'capture_timeout');
    assert.equal(ui.state.panel, 'collapsed');
    assert.equal(journal.read(), null);
    await reader.stop();
  } finally { cleanup(); }
});

test('worker-side restore failure is retried once by the separate restore process', async () => {
  const ui = fakeUi('collapsed');
  const {reader, cleanup, restoreCount} = setup(ui, {behaviour: {selfRestoreFails: true}});
  try {
    const result = await reader.capture();
    assert.equal(result.ok, true);
    assert.equal(result.restore.panel, 'restored_by_recovery');
    assert.equal(ui.state.panel, 'collapsed');
    assert.equal(restoreCount.n, 1);
    await reader.stop();
  } finally { cleanup(); }
});

test('fast mode blocks generation when the Fireflies window disappears during restoration', async () => {
  const ui = fakeUi('collapsed');
  const restorer = () => new FakeChild((msg, child) => {
    ui.target.windowId = '42.2001';
    child.send({ev: 'restore', op: msg.op, panel: restoreOnUi(ui, msg)});
  });
  const {reader, cleanup} = setup(ui, {behaviour: {selfRestoreFails: true}, restorer});
  let generationCalls = 0;
  const messages = [];
  const desktop = createDesktopRequests({
    reader,
    session: {update: () => true, clear() {}},
    service: {async request() { generationCalls++; return {ok: false, code: 'unexpected_request'}; }},
    emit: message => messages.push(message)
  });
  try {
    await desktop.run('answer-short', 'a'.repeat(32), {fast: true});
    assert.equal(generationCalls, 0);
    assert.equal(messages.at(-1).type, 'desktop.error');
    assert.equal(messages.at(-1).code, 'source_changed');
  } finally {
    await reader.stop();
    cleanup();
  }
});

test('after a host crash a fresh journal is applied before the next capture; a stale one is discarded', async () => {
  const ui = fakeUi('collapsed');
  ui.state = {panel: 'expanded', tab: 'transcript', tabName: null}; // left open by a crashed host
  const {reader, journal, cleanup, restoreCount} = setup(ui);
  try {
    journal.record({op: 'a'.repeat(32), target: TARGET, before: {panel: 'collapsed', tab: 'none'},
      expect: {panel: 'expanded', tab: 'transcript'}, action: 'expand'});
    const result = await reader.capture();
    assert.equal(result.ok, true);
    assert.ok(result.notices.includes('previous_state_recovered'));
    assert.equal(ui.state.panel, 'collapsed');
    assert.equal(restoreCount.n, 1);
    await reader.stop();
  } finally { cleanup(); }
  const ui2 = fakeUi('expanded');
  let clock = 1_000_000;
  const s2 = setup(ui2, {journalOptions: {now: () => clock, maxAgeMs: 1000}});
  try {
    s2.journal.record({op: 'b'.repeat(32), target: TARGET, before: {panel: 'collapsed', tab: 'none'},
      expect: {panel: 'expanded', tab: 'transcript'}, action: 'expand'});
    clock += 5000;
    const result = await s2.reader.capture();
    assert.equal(result.ok, true);
    assert.equal(s2.restoreCount.n, 0, 'stale journal is not acted upon');
    assert.equal(ui2.state.panel, 'expanded', 'a panel the user may have opened later is left alone');
    await s2.reader.stop();
  } finally { s2.cleanup(); }
});

test('journal failure blocks every UI change', async () => {
  const ui = fakeUi('collapsed');
  const dir = mkdtempSync(join(tmpdir(), 'ff-capture-'));
  try {
    writeFileSync(join(dir, 'blocker'), 'x');
    const journal = createCaptureJournal({path: join(dir, 'blocker', 'capture-journal.json')});
    const reader = createRecoverableReader({spawnWorker: makeWorker(ui), spawnRestorer: makeRestorer(ui), journal,
      validate: validateDesktopCapture, timeoutMs: 600, graceMs: 200, restoreTimeoutMs: 300});
    const result = await reader.capture();
    assert.equal(result.ok, false);
    assert.equal(result.code, 'journal_unavailable');
    assert.deepEqual(ui.actions, []);
    await reader.stop();
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('a result for a different recording than the observed one is rejected', async () => {
  const ui = fakeUi('expanded');
  const {reader, cleanup} = setup(ui, {behaviour: {resultSource: '42.9999'}});
  try {
    const result = await reader.capture();
    assert.equal(result.ok, false);
    assert.equal(result.code, 'source_changed');
    await reader.stop();
  } finally { cleanup(); }
});

test('stop() during an operation waits for restoration and ends the worker', async () => {
  const ui = fakeUi('collapsed');
  const {reader, cleanup} = setup(ui, {behaviour: {blockRead: true}, readerOptions: {timeoutMs: 5000}});
  try {
    const pending = reader.capture();
    await new Promise(r => setTimeout(r, 80));
    await reader.stop();
    const result = await pending;
    assert.equal(result.code, 'cancelled');
    assert.equal(ui.state.panel, 'collapsed');
    assert.equal((await reader.capture()).code, 'busy', 'a stopped reader accepts nothing');
  } finally { cleanup(); }
});

test('verify observes only and detects a different recording', async () => {
  const ui = fakeUi('collapsed');
  const {reader, cleanup} = setup(ui);
  try {
    assert.deepEqual(await reader.verify({sourceId: TARGET.recordingId}), {ok: true});
    assert.deepEqual(await reader.verify({sourceId: '1.2'}), {ok: false, code: 'source_changed'});
    assert.deepEqual(await reader.verify({sourceId: 'x'}), {ok: false, code: 'source_unconfirmed'});
    assert.deepEqual(ui.actions, []);
    await reader.stop();
  } finally { cleanup(); }
});

test('desktop request sends exactly the approved preview without reopening Fireflies; stale or changed source sends nothing', async () => {
  for (const scenario of ['ok', 'changed', 'old']) {
    const ui = fakeUi('collapsed');
    let clock = 0;
    const {reader, cleanup} = setup(ui,{readerOptions:{now:()=>clock}});
    const sent = [];
    const service = {cancel() {}, async request() { sent.push(session.text); return {ok: true, hint: {type: 'hint.ready', jobId: 'manual-1', shortAnswer: 'x'}}; }};
    const session = {text: '', update(t) { this.text = t; return true; }, clear() { this.text = ''; }};
    const messages = [];
    const desktop = createDesktopRequests({reader, session, service, now: () => clock, maxContextAgeMs: 1000, emit(m) {
      messages.push(m);
      if (m.type === 'desktop.preview') {
        if (scenario === 'changed') ui.target.recordingId = '42.2000';
        if (scenario === 'old') clock += 5000;
        queueMicrotask(() => desktop.decide(m.approvalId, 'approve'));
      }
    }});
    try {
      const realNow = Date.now;
      clock = realNow();
      await desktop.run('answer-short', 'c'.repeat(32));
      const actionsAfter = [...ui.actions];
      if (scenario === 'ok') {
        assert.equal(sent.length, 1);
        assert.equal(sent[0], messages.find(m => m.type === 'desktop.preview').context);
        assert.deepEqual(actionsAfter, ['expand', 'select_transcript', 'restore:collapsed'], 'Fireflies is opened only once');
      } else {
        assert.equal(sent.length, 0, 'nothing is sent');
        assert.equal(messages.at(-1).code, 'stale_context');
      }
      await desktop.stop();
    } finally { cleanup(); }
  }
});

test('journal stores identifiers and states only and rejects malformed entries', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-journal-'));
  try {
    const journal = createCaptureJournal({path: join(dir, 'j.json')});
    assert.throws(() => journal.record({op: 'x', target: TARGET, before: {panel: 'collapsed', tab: 'none'}, expect: {panel: 'expanded', tab: 'other'}, action: 'expand'}));
    assert.throws(() => journal.record({op: 'd'.repeat(32), target: TARGET, before: {panel: 'collapsed', tab: 'none'}, expect: {panel: 'expanded', tab: 'other'}, action: 'minimize'}));
    journal.record({op: 'd'.repeat(32), target: TARGET, before: {panel: 'collapsed', tab: 'none', text: SECRET_LINE}, expect: {panel: 'expanded', tab: 'other'}, action: 'expand'});
    const raw = readFileSync(join(dir, 'j.json'), 'utf8');
    assert.ok(!raw.includes(SECRET_LINE));
    assert.deepEqual(Object.keys(JSON.parse(raw)).sort(), ['actions', 'before', 'createdAt', 'expect', 'op', 'target', 'updatedAt', 'version']);
    writeFileSync(join(dir, 'j.json'), '{"version":1,"op":"zz"}');
    assert.equal(journal.read().invalid, true);
    journal.clear();
    assert.equal(existsSync(join(dir, 'j.json')), false);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('Fireflies 2.x token frame: newest utterance is read, stage codes are passed through, nothing else', async () => {
  const ui = fakeUi('collapsed');
  const tokens = ['Notes', 'Transcript', 'S', 'Speaker 1', '\u00b7', '03:14', SECRET_LINE,
    'S', 'Speaker 2', '\u00b7', '03:22', 'Jakie sa', 'nastepne kroki?',
    "System audio doesn't support speaker labels, audio & video recording."];
  const {reader, cleanup} = setup(ui, {behaviour: {tokens, diag: 'v1:no_active_recording;v2:ok,root=scroll,tokens=14'}});
  try {
    const result = await reader.capture();
    assert.equal(result.ok, true);
    assert.equal(result.utteranceCount, 2);
    assert.match(result.text, /Jakie sa nastepne kroki\?$/);
    assert.doesNotMatch(result.text, /System audio|Speaker|03:22/);
    assert.equal(result.diag, 'v1:no_active_recording;v2:ok,root=scroll,tokens=14');
    assert.equal(result.restore.panel, 'restored');
    await reader.stop();
  } finally { cleanup(); }
});

test('token frame in an unknown layout fails closed and keeps the restore result', async () => {
  const ui = fakeUi('collapsed');
  // Speaker label missing (e.g. rendered as a button): the piece before the time is speech.
  const tokens = ['Speaker 1', '03:14', 'Pierwsze zdanie.', '03:22', 'Drugie zdanie.'];
  const {reader, cleanup} = setup(ui, {behaviour: {tokens, diag: 'bad diag with spaces'}});
  try {
    const result = await reader.capture();
    assert.equal(result.ok, false);
    assert.equal(result.code, 'source_unconfirmed');
    assert.equal(result.restore.panel, 'restored');
    assert.equal(result.diag, undefined, 'diag with unexpected characters is dropped');
    assert.equal(ui.state.panel, 'collapsed');
    await reader.stop();
  } finally { cleanup(); }
});

test('FF-011 picture numbers in the stage codes are passed through; over-long codes are dropped', async () => {
  const tokens = ['S', 'Speaker 1', '\u00b7', '03:14', 'Pierwsze zdanie.'];
  const vis = 'v1:source_unconfirmed;v2:ok,root=scroll,tokens=5;paint:hover;vis:d=41,c=78,s0=35,s1=3,sz=0,w=190,h=52,cur=00';
  for (const [diag, expected] of [[vis, vis], ['v1:x;' + 'a'.repeat(300), undefined]]) {
    const ui = fakeUi('collapsed');
    const {reader, cleanup} = setup(ui, {behaviour: {tokens, diag}});
    try {
      const result = await reader.capture();
      assert.equal(result.ok, true);
      assert.equal(result.diag, expected);
      await reader.stop();
    } finally { cleanup(); }
  }
});

test('FF-011 open time and backdrop-window counts in the stage codes are passed through', async () => {
  const tokens = ['S', 'Speaker 1', '\u00b7', '03:14', 'Pierwsze zdanie.'];
  const diag = 'v1:source_unconfirmed;v2:ok,root=panel,tokens=334;open=2104;vis:d=3,c=0,s0=41,s1=40,sz=0,w=190,h=52,cur=00,ul=1-1';
  const ui = fakeUi('collapsed');
  const {reader, cleanup} = setup(ui, {behaviour: {tokens, diag}});
  try {
    const result = await reader.capture();
    assert.equal(result.ok, true);
    assert.equal(result.diag, diag);
    await reader.stop();
  } finally { cleanup(); }
});

test('the separate restore process receives the journal time the panel was opened (FF-011 minimum open time)', async () => {
  const ui = fakeUi('collapsed');
  const seen = [];
  const restorer = () => new FakeChild((msg, child) => {
    seen.push(msg);
    child.send({ev: 'restore', op: msg.op, panel: restoreOnUi(ui, msg)});
  });
  const {reader, cleanup} = setup(ui, {behaviour: {blockRead: true}, restorer});
  try {
    const result = await reader.capture();
    assert.equal(result.code, 'capture_timeout');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].cmd, 'restore');
    assert.equal(typeof seen[0].createdAt, 'number');
    assert.ok(seen[0].createdAt <= Date.now() && Date.now() - seen[0].createdAt < 5000);
    await reader.stop();
  } finally { cleanup(); }
});

test('FF-150 / FF-149: warmUp pre-spawns once via ping and timingInfo propagates allowlisted metrics', async () => {
  const { createRecoverableReader } = await import('../capture/recoverable-reader.mjs');
  let spawns = 0;
  const cmds = [];
  const fakeJournal = { read: () => null, isStale: () => false, record() {}, confirm() {}, clear() {} };
  const reader = createRecoverableReader({
    journal: fakeJournal,
    validate: frame => ({ ok: true, sourceId: frame.sourceId, text: 'Speaker: Cześć', chunks: [] }),
    spawnRestorer: () => new FakeChild((_m, c) => c.send({ ev: 'restore', panel: 'not_needed' })),
    spawnWorker: () => {
      spawns++;
      return new FakeChild((msg, child) => {
        cmds.push(msg.cmd);
        if (msg.cmd === 'ping') {
          child.send({ ev: 'pong', op: msg.op });
        } else if (msg.cmd === 'capture') {
          child.send({
            ev: 'observed',
            op: msg.op,
            target: { pid: 10, windowId: '1.1', recordingId: '1.2' },
            state: { panel: 'expanded', tab: 'transcript' }
          });
          child.send({
            ev: 'result',
            op: msg.op,
            ok: true,
            sourceId: '1.2',
            tokens: ['Speaker', 'Cześć'],
            restore: { panel: 'not_needed' },
            effects: { focus: 'unchanged', clipboard: 'untouched' },
            timing: { observe_ms: 12.3456, read_ms: 8.5, obs_count: 1, reader: 'v2', secret_leak: 999, restore_ms: -4 }
          });
        }
      });
    }
  });

  assert.equal(reader.warmUp(), true);
  assert.equal(reader.warmUp(), false);
  assert.equal(spawns, 1);

  const result = await reader.capture();
  assert.equal(result.ok, true);
  assert.equal(spawns, 1);
  assert.deepEqual(cmds, ['ping', 'capture']);
  assert.deepEqual(result.timing, {
    worker_spawn_ms: 0,
    observe_ms: 12.35,
    read_ms: 8.5,
    obs_count: 1,
    reader: 'v2'
  });
  await reader.stop();
});

test('FF-157: pipelined captured frame delivers early transcript while holding busy and WAL until restore confirms', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-pipe-ok-'));
  const journal = createCaptureJournal({ path: join(dir, 'capture-journal.json') });
  let releaseRestore;
  const restoreGate = new Promise(r => { releaseRestore = r; });
  const reader = createRecoverableReader({
    journal,
    validate: validateDesktopCapture,
    spawnRestorer: () => new FakeChild((m, c) => c.send({ ev: 'restore', op: m.op, panel: 'not_needed' })),
    spawnWorker: () => new FakeChild((msg, child) => {
      if (msg.cmd === 'capture') {
        assert.equal(msg.pipeline, true);
        child.send({ ev: 'observed', op: msg.op, target: TARGET, state: { panel: 'collapsed', tab: 'none' } });
        child.send({ ev: 'intent', op: msg.op, action: 'expand', target: TARGET, before: { panel: 'collapsed', tab: 'none' }, expect: { panel: 'expanded', tab: 'transcript' } });
      } else if (msg.cmd === 'proceed') {
        if (!child.sentCaptured) {
          child.sentCaptured = true;
          child.send({ ev: 'checkpoint', op: msg.op, step: 'read' });
        } else {
          child.send({
            ev: 'captured',
            op: msg.op,
            sourceId: TARGET.recordingId,
            rows: [['', 'Jan', '0:12', 'Czy termin piątkowy aktualny?']],
            timing: { observe_ms: 10, expand_ms: 20, read_ms: 5, obs_count: 2, reader: 'v1' },
            diag: 'v1:ok'
          });
          restoreGate.then(() => {
            child.send({
              ev: 'result',
              op: msg.op,
              ok: true,
              sourceId: TARGET.recordingId,
              restore: { panel: 'restored' },
              effects: { focus: 'restored', clipboard: 'untouched' },
              timing: { settle_ms: 0, restore_ms: 35 }
            });
          });
        }
      }
    })
  });
  try {
    let early = null;
    const capturePromise = reader.capture({
      onCaptured: frame => { early = frame; }
    });
    for (let i = 0; i < 40 && !early; i++) await new Promise(r => setTimeout(r, 10));
    assert.ok(early, 'onCaptured fired before result/restore finished');
    assert.equal(early.ok, true);
    assert.match(early.text, /Czy termin piątkowy aktualny\?/);
    assert.equal(reader.busy, true);
    assert.notEqual(journal.read(), null, 'WAL stays on disk while Fireflies is collapsing');
    assert.equal((await reader.capture()).code, 'busy', 'concurrent capture stays locked until restore ends');

    releaseRestore();
    const finalRes = await capturePromise;
    assert.equal(finalRes.ok, true);
    assert.equal(finalRes.restore.panel, 'restored');
    assert.equal(finalRes.effects.focus, 'restored');
    assert.equal(finalRes.timing.observe_ms, 10);
    assert.equal(finalRes.timing.restore_ms, 35);
    assert.equal(journal.read(), null, 'WAL cleared once restore confirmed');
    await reader.stop();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('FF-157: unconfirmed restore after early captured fails closed and retains WAL', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-pipe-fail-'));
  const journal = createCaptureJournal({ path: join(dir, 'capture-journal.json') });
  let releaseRestore;
  const restoreGate = new Promise(r => { releaseRestore = r; });
  const reader = createRecoverableReader({
    journal,
    validate: validateDesktopCapture,
    spawnRestorer: () => new FakeChild((m, c) => c.send({ ev: 'restore', op: m.op, panel: 'unconfirmed' })),
    spawnWorker: () => new FakeChild((msg, child) => {
      if (msg.cmd === 'capture') {
        child.send({ ev: 'observed', op: msg.op, target: TARGET, state: { panel: 'collapsed', tab: 'none' } });
        child.send({ ev: 'intent', op: msg.op, action: 'expand', target: TARGET, before: { panel: 'collapsed', tab: 'none' }, expect: { panel: 'expanded', tab: 'transcript' } });
      } else if (msg.cmd === 'proceed') {
        if (!child.sentCaptured) {
          child.sentCaptured = true;
          child.send({ ev: 'checkpoint', op: msg.op, step: 'read' });
        } else {
          child.send({
            ev: 'captured',
            op: msg.op,
            sourceId: TARGET.recordingId,
            rows: [['', 'Jan', '0:12', 'Sekwencja testowa']]
          });
          restoreGate.then(() => {
            child.send({
              ev: 'result',
              op: msg.op,
              ok: true,
              sourceId: TARGET.recordingId,
              restore: { panel: 'unconfirmed' },
              effects: { focus: 'unchanged', clipboard: 'untouched' }
            });
          });
        }
      }
    })
  });
  try {
    let early = null;
    const p = reader.capture({ onCaptured: f => { early = f; } });
    for (let i = 0; i < 40 && !early; i++) await new Promise(r => setTimeout(r, 10));
    assert.ok(early);
    releaseRestore();
    const res = await p;
    assert.equal(res.ok, false);
    assert.equal(res.code, 'restore_unconfirmed');
    assert.equal(Object.hasOwn(res, 'text'), false);
    assert.notEqual(journal.read(), null, 'WAL kept for retry after unconfirmed restore');
    await reader.stop();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('reader propagates and clamps bounded maxTokens and maxChars in capture requests', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-cap-bounds-'));
  const journal = createCaptureJournal({ path: join(dir, 'capture-journal.json') });
  const sentRequests = [];
  const reader = createRecoverableReader({
    journal,
    validate: validateDesktopCapture,
    spawnRestorer: () => new FakeChild((m, c) => c.send({ ev: 'restore', op: m.op, panel: 'not_needed' })),
    spawnWorker: () => new FakeChild((msg, child) => {
      if (msg.cmd === 'capture') {
        sentRequests.push({ maxTokens: msg.maxTokens, maxChars: msg.maxChars });
        child.send({ ev: 'observed', op: msg.op, target: TARGET, state: { panel: 'expanded', tab: 'transcript' } });
        child.send({ ev: 'checkpoint', op: msg.op, step: 'read' });
      } else if (msg.cmd === 'proceed') {
        child.send({
          ev: 'result',
          op: msg.op,
          ok: true,
          sourceId: TARGET.recordingId,
          tokens: ['Jan', '0:12', 'Test'],
          restore: { panel: 'not_needed' },
          effects: { focus: 'unchanged', clipboard: 'untouched' }
        });
      }
    })
  });
  try {
    const r1 = await reader.capture({ maxTokens: 700, maxChars: 24000 });
    const r2 = await reader.capture({ maxTokens: 10, maxChars: 999999 });
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert.deepEqual(sentRequests, [
      { maxTokens: 700, maxChars: 24000 },
      { maxTokens: 100, maxChars: 400000 }
    ]);
    await reader.stop();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ST-03/04/07: broken stdout releases lock, only failed helper dies, next request starts fresh', async()=>{
  const ui=fakeUi('expanded');
  let first,starts=0;
  const {reader,cleanup}=setup(ui,{readerOptions:{spawnWorker:()=>{
    if (++starts===1) return first=new FakeChild((msg,c)=>c.stdout.end());
    return makeWorker(ui)();
  }}});
  try {
    const pending=reader.capture();
    assert.equal((await reader.capture()).code,'busy');
    assert.equal((await pending).code,'capture_unavailable');
    assert.equal(first.killed,true);
    assert.equal((await reader.capture()).ok,true);
    assert.equal(starts,2);
  } finally {await reader.stop();cleanup();}
});

test('ST-08: unreadable journal during settle cannot wedge next operation',async()=>{
  const ui=fakeUi('expanded');
  let reads=0;
  const {reader,cleanup}=setup(ui,{readerOptions:{journal:{read(){if(++reads===2)throw Error('IO');return null;}}}});
  try{
    assert.equal((await reader.capture()).code,'restore_unconfirmed');
    assert.equal(reader.busy,false);
    assert.equal((await reader.capture()).ok,true);
  } finally {await reader.stop();cleanup();}
});

test('ST-10: repeated missing UI anchors flag layout, empty speech resets counter',async()=>{
  let diag='v2:anchors';
  const {reader,cleanup}=setup(fakeUi(),{readerOptions:{spawnWorker:()=>new FakeChild(({op},c)=>
    c.send({ev:'result',op,ok:false,code:'source_unconfirmed',diag}))}});
  try{
    for(const code of ['source_unconfirmed','source_unconfirmed','fireflies_layout_changed'])
      assert.equal((await reader.capture()).code,code);
    diag='v2:empty,root=live';
    for(let i=0;i<4;i++)assert.equal((await reader.capture()).code,'source_unconfirmed');
    diag='v2:anchors';
    assert.equal((await reader.capture()).code,'source_unconfirmed');
  } finally {await reader.stop();cleanup();}
});

test('ST-05/06: finish hide before verification and never send stale or unconfirmed capture',async()=>{
  for(const scenario of ['ok','changed','delay','hide_failed']){
    const events=[];
    let clock=100,attempt=0;
    const reader={
      async capture(){return ++attempt===1?{ok:false,code:'no_active_recording',diag:'obs:live_panel_closed'}:
        Object.freeze({ok:true,text:SECRET_LINE,sourceId:'42.1007',capturedAt:100})},
      async openLiveSurface(){return {ok:true}},
      async minimizeLiveSurface(){await new Promise(r=>setImmediate(r));events.push('hide');return {ok:scenario!=='hide_failed'}},
      async verify(){events.push('verify');if(scenario==='delay')clock+=5000;return {ok:scenario!=='changed',code:'source_changed'}},
      async stop(){}
    };
    const desktop=createDesktopRequests({reader,now:()=>clock,maxContextAgeMs:1000,emit(){},
      session:{update:()=>true,clear(){}},service:{cancel(){},async request(){events.push('send');return {ok:true,hint:{type:'hint.ready'}}}}});
    await desktop.run('answer-short','b'.repeat(32),{fast:true});
    assert.deepEqual(events,scenario==='ok'?['hide','verify','send']:scenario==='hide_failed'?['hide']:['hide','verify']);
    await desktop.stop();
  }
});

test('ST-07: 1000 synthetic read cycles with simultaneous duplicates and no UI mutation',async()=>{
  const ui=fakeUi('expanded'),{reader,cleanup}=setup(ui);
  try{
    for(let i=0;i<1000;i++){
      const [a,b]=await Promise.all([reader.capture(),reader.capture()]);
      assert.equal(a.ok,true);
      assert.equal(b.code,'busy');
    }
    assert.deepEqual(ui.actions,[]);
  } finally {await reader.stop();cleanup();}
});

test('ST-06: repeated verification preserves the last capture identity until worker exit',async()=>{
  const ui=fakeUi('expanded'),frames=[];
  const {reader,cleanup}=setup(ui,{readerOptions:{spawnWorker:()=>new FakeChild((m,c)=>{
    if(m.cmd==='capture'){
      c.send({ev:'observed',op:m.op,target:ui.target,state:ui.state});
      c.send({ev:'result',op:m.op,ok:true,sourceId:TARGET.recordingId,rows:ui.rows,
        meetingHint:'meeting12345',timing:{reader:'v2'},restore:{panel:'not_needed'}});
    }else{
      frames.push(m);
      c.send({ev:'verified',op:m.op,ok:true});
    }
  })}});
  try{
    assert.equal((await reader.capture()).ok,true);
    for(let i=0;i<2;i++)assert.equal((await reader.verify({sourceId:TARGET.recordingId})).ok,true);
    assert.deepEqual(frames.map(x=>x.meetingHint),['meeting12345','meeting12345']);
  }finally{await reader.stop();cleanup();}
});

test('ST-02: changing the recording while opening must not trigger unpinned recapture',async()=>{
  let reads=0,sent=0;
  const reader={
    async capture(){
      if(++reads===1)return {ok:false,code:'no_active_recording',diag:'obs:live_panel_closed'};
      if(reads===2)return {ok:false,code:'user_changed'};
      return {ok:true,text:SECRET_LINE,sourceId:'another',capturedAt:Date.now()};
    },
    async openLiveSurface(){return {ok:true}},
    async minimizeLiveSurface(){return {ok:true}},
    async stop(){}
  };
  const desktop=createDesktopRequests({reader,emit(){},session:{update:()=>true,clear(){}},
    service:{cancel(){},async request(){sent++;return {ok:true,hint:{type:'hint.ready'}}}}});
  await desktop.run('answer-short','b'.repeat(32),{fast:true});
  assert.equal(reads,2);
  assert.equal(sent,0);
  await desktop.stop();
});

test('ST-02/06/09: isolated Windows PowerShell worker checks', {skip:process.platform!=='win32'}, async()=>{
  const {execFileSync}=await import('node:child_process');
  const {fileURLToPath}=await import('node:url');
  const script=fileURLToPath(new URL('../../scripts/Test-FfCaptureStability.ps1',import.meta.url));
  const output=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-STA','-File',script],{timeout:30000});
  assert.match(output.toString(),/PASS: 6 isolated/);
});

test('A-08: restart only after worker dies before observation; restore once',async()=>{
 const ui=fakeUi(),events=[];let calls=0;
 const healthy=makeWorker(ui);
 const {reader,cleanup}=setup(ui,{readerOptions:{
   onRetry:ok=>events.push(ok),spawnWorker:()=>++calls===1?new FakeChild((msg,c)=>c.emit('close',1)):healthy()
 }});
 try{
   const result=await reader.capture();
   assert.ok(result.ok,String(result.code));assert.deepEqual(events,[true]);
   assert.equal(calls,2);assert.equal(ui.actions.length,3);
 }finally{await reader.stop();cleanup()}
});

test('FF-RA-04: verify() and capture() queue behind active minimizeLive() instead of failing with busy, and respect abort', async () => {
  const ui = fakeUi('expanded');
  const cmds = [];
  const { reader, cleanup } = setup(ui, {
    readerOptions: {
      spawnWorker: () => new FakeChild((m, c) => {
        cmds.push(m.cmd);
        if (m.cmd === 'minimize_live') {
          setTimeout(() => c.send({ ev: 'minimized', op: m.op, ok: true }), 35);
        } else if (m.cmd === 'verify') {
          c.send({ ev: 'verified', op: m.op, ok: true });
        } else if (m.cmd === 'capture') {
          c.send({ ev: 'observed', op: m.op, target: ui.target, state: ui.state });
          c.send({ ev: 'result', op: m.op, ok: true, sourceId: TARGET.recordingId, rows: ui.rows, restore: { panel: 'not_needed' } });
        }
      })
    }
  });
  try {
    // 1. Concurrent minimizeLive() coalesces, and verify() waits behind it instead of returning busy
    const [m1, m2, v1] = await Promise.all([
      reader.minimizeLive(),
      reader.minimizeLive(),
      reader.verify({ sourceId: TARGET.recordingId })
    ]);
    assert.equal(m1.ok, true);
    assert.equal(m2.ok, true);
    assert.equal(v1.ok, true);
    assert.deepEqual(cmds, ['minimize_live', 'verify']);

    // 2. capture() waits behind active minimizeLive() instead of returning busy
    cmds.length = 0;
    const [m3, c1] = await Promise.all([
      reader.minimizeLive(),
      reader.capture()
    ]);
    assert.equal(m3.ok, true);
    assert.equal(c1.ok, true);
    assert.deepEqual(cmds, ['minimize_live', 'capture']);

    // 3. Aborted verify() waiting on minimizeLive() cancels immediately without killing minimizeLive()
    cmds.length = 0;
    const ac = new AbortController();
    const minP = reader.minimizeLive();
    const verP = reader.verify({ sourceId: TARGET.recordingId, signal: ac.signal });
    setTimeout(() => ac.abort(), 5);
    const [minRes, verRes] = await Promise.all([minP, verP]);
    assert.equal(minRes.ok, true);
    assert.equal(verRes.ok, false);
    assert.equal(verRes.code, 'cancelled');
    assert.deepEqual(cmds, ['minimize_live']);
  } finally {
    await reader.stop();
    cleanup();
  }
});
