import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runCaptureTrials, windowsPreflight} from '../../scripts/capture-trials.mjs';

const target = {pid: 42, windowId: '42.11', recordingId: '42.17'};
const manual = {ok: true, panel: 'expanded', tab: 'transcript', active: true, stopOffscreen: true,
  detail: 'v2:surface', target};
const text = 'synthetic example for console only';
const success = {ok: true, sourceId: target.recordingId, text, utteranceCount: 1, restore: {panel: 'restored'},
  effects: {focus: 'unchanged', clipboard: 'untouched'}};

async function run({answers = ['', '', 't'], preflight = manual, result = success, verified = true, ...options} = {}) {
  const events = [], snapshots = [], lines = [], starts = [];
  const report = await runCaptureTrials({
    ask: async () => { events.push('ask'); return answers.shift(); },
    probe: async () => { events.push('probe'); return preflight; },
    reader: {
      capture: async ({expectedStart}) => { events.push('capture'); starts.push(expectedStart); return result; },
      verify: async () => { events.push('verify'); return {ok: verified}; },
      stop: async () => { events.push('stop'); }
    },
    log: line => lines.push(line), save: snap => snapshots.push(JSON.stringify(snap)), wait: async () => {}, ...options
  });
  return {report, events, snapshots, lines, starts};
}

test('the operator must confirm before probing and a collapsed Transcript probe cannot start captures', async () => {
  const noOperator = await run({answers: ['k'], count: 20});
  assert.deepEqual(noOperator.events, ['ask', 'stop']);
  assert.equal(noOperator.report.outcome, 'operator_cancelled');
  const preflight = {...manual, panel: 'collapsed', tab: 'none', detail: text};
  const {report, events, snapshots} = await run({preflight, count: 20});
  assert.deepEqual(events, ['ask', 'probe', 'stop']);
  assert.equal(report.outcome, 'preflight_failed');
  assert.equal(report.preflight.ok, false);
  assert.equal(report.preflight.panel, 'collapsed');
  assert.equal(report.attempted, 0);
  assert.ok(snapshots.every(s => !s.includes(text) && !s.includes(target.windowId)));
});

test('PowerShell policy refusal ends the preflight with a safe report and no capture', async () => {
  let args;
  const privateDiagnostic = 'synthetic path not intended for the report';
  const preflight = await windowsPreflight({}, undefined, async (_exe, argv) => {
    args = argv;
    throw Object.assign(new Error('startup failed'), {stderr: `${privateDiagnostic}\n    + CategoryInfo : SecurityError: (:) [], PSSecurityException`});
  });
  assert.ok(args.includes('-File') && args.includes('-Preflight'));
  assert.ok(!args.some(arg => /ExecutionPolicy|Bypass/i.test(arg)));
  const {report, events, lines, snapshots} = await run({preflight, count: 20});
  assert.deepEqual(events, ['ask', 'probe', 'stop']);
  assert.equal(report.outcome, 'preflight_failed');
  assert.equal(report.preflight.code, 'script_policy_blocked');
  assert.equal(report.attempted, 0);
  assert.match(lines.join('\n'), /Uruchom tylko w srodowisku/);
  assert.ok([...lines, ...snapshots].every(line => !line.includes(privateDiagnostic)));
});

test('manual preflight requires active recording proof, scoped anchors and a valid identity', async () => {
  for (const missing of [{active: false}, {detail: 'v2:anchors'}, {target: null}]) {
    const {report, events} = await run({preflight: {...manual, ...missing}});
    assert.equal(report.outcome, 'preflight_failed');
    assert.ok(!events.includes('capture'));
  }
});

test('successful manual preflight enables just one guarded collapsed trial by default', async () => {
  const {report, events, starts, snapshots, lines} = await run();
  assert.deepEqual(events, ['ask', 'probe', 'ask', 'capture', 'verify', 'ask', 'stop']);
  assert.deepEqual(starts, [{target, panel: 'collapsed', tab: 'none'}]);
  assert.equal(report.outcome, 'completed');
  assert.equal(report.trials[0].latest, 'not_checked');
  assert.ok(snapshots.every(s => !s.includes(text) && !s.includes(target.recordingId)));
  assert.ok(!lines.join('\n').includes(text));
});

test('first failed capture or verification halts a planned 20 without claiming freshness', async () => {
  for (const verified of [false, true]) {
    const result = verified ? {ok: false, code: 'tab_switch_failed', restore: {panel: 'restored'}} : success;
    const {report, events, lines} = await run({result, verified, count: 20, showTail: true});
    assert.equal(report.outcome, 'trial_failed');
    assert.equal(report.attempted, 1);
    assert.equal(report.ok, 0);
    assert.equal(report.trials[0].latest, 'not_checked');
    assert.equal(events.filter(x => x === 'capture').length, 1);
    assert.ok(!lines.join('\n').includes(text));
  }
});

test('grey pill stops further captures even when read and UIA verification succeed', async () => {
  const {report} = await run({answers: ['', '', 'n'], count: 20});
  assert.equal(report.outcome, 'pill_grey');
  assert.equal(report.attempted, 1);
  assert.equal(report.grey, 1);
});

test('optional manual reading compares the same session and never puts the console tail in the report', async () => {
  const {report, starts, snapshots, lines} = await run({start: 'transcript', showTail: true});
  assert.deepEqual(starts, [{target, panel: 'expanded', tab: 'transcript'}]);
  assert.equal(report.trials[0].latest, 'yes');
  assert.ok(lines.join('\n').includes(text));
  assert.ok(snapshots.every(s => !s.includes(text)));
});
