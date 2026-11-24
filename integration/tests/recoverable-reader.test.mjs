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
    const {reader, cleanup} = setup(ui);
    let clock = 0;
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
