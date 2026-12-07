import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {basename} from 'node:path';
import {promisify} from 'node:util';
import {captureTrialOptions, runCaptureTrials, windowsPreflight} from '../../scripts/capture-trials.mjs';

const target = {pid: 42, windowId: '42.11', recordingId: '42.17'};
const manual = {ok: true, panel: 'expanded', tab: 'transcript', active: true, stopOffscreen: true,
  detail: 'v2:surface', target};
const collapsed = {...manual, panel: 'collapsed', tab: 'none', detail: 'collapsed:anchors'};
const text = 'synthetic example for console only';
const success = {ok: true, sourceId: target.recordingId, text, utteranceCount: 1, restore: {panel: 'restored'},
  effects: {focus: 'unchanged', clipboard: 'untouched'}};

async function run({answers, preflight = manual, collapse = collapsed, result = success, verified = true,
  results, verificationResults, ...options} = {}) {
  answers ??= options.compare ? ['', 't'] : ['', '', 't'];
  const events = [], snapshots = [], lines = [], starts = [], verifiedIds = [], prompts = [], probes = [];
  const report = await runCaptureTrials({
    ask: async prompt => { events.push('ask'); prompts.push(prompt); return answers.shift(); },
    probe: async request => {
      events.push('probe'); probes.push(request);
      const sample = request?.waitFor === 'collapsed' ? collapse : preflight;
      return typeof sample === 'function' ? sample() : sample;
    },
    reader: {
      capture: async ({expectedStart}) => {
        events.push('capture'); starts.push(expectedStart);
        return results?.[starts.length - 1] ?? result;
      },
      verify: async ({sourceId}) => {
        events.push('verify'); verifiedIds.push(sourceId);
        return verificationResults?.[verifiedIds.length - 1] ?? {ok: verified};
      },
      stop: async () => { events.push('stop'); }
    },
    log: line => lines.push(line), save: snap => snapshots.push(JSON.stringify(snap)), wait: async () => {}, ...options
  });
  return {report, events, snapshots, lines, starts, verifiedIds, prompts, probes};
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
  const preflight = await windowsPreflight({}, undefined, {run: async (_exe, argv, options) => {
    args = argv;
    assert.equal(options.timeout, 8000);
    throw Object.assign(new Error('startup failed'), {stderr: `${privateDiagnostic}\n    + CategoryInfo : SecurityError: (:) [], PSSecurityException`});
  }});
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

const reference = {...success, text: 'different reference context\nprivate synthetic fragment B\r\n \n',
  utteranceCount: 2, lastSeconds: 17, restore: {panel: 'not_needed'}};
const automatic = {...success, text: 'private synthetic fragment B', lastSeconds: 17};

test('compare: two readiness waits and locked reads without returning to the console, text, or hashes', async () => {
  const {report, events, starts, verifiedIds, prompts, snapshots, lines, probes} = await run({
    compare: true, count: 20, showTail: true, results: [reference, automatic],
    wait: async () => { throw new Error('a comparison must not start a series'); }
  });
  assert.deepEqual(events, ['ask', 'probe', 'capture', 'verify', 'probe', 'capture', 'verify', 'ask', 'stop']);
  assert.deepEqual(probes, [{waitFor: 'transcript'}, {waitFor: 'collapsed', expectedTarget: target}]);
  assert.deepEqual(starts, [{target, panel: 'expanded', tab: 'transcript'}, {target, panel: 'collapsed', tab: 'none'}]);
  assert.deepEqual(verifiedIds, [target.recordingId, target.recordingId]);
  assert.match(prompts[0], /krotkie, niepoufne zdanie.*Zamilknij/);
  assert.match(prompts[1], /Bez najezdzania/);
  assert.match(lines[0], /otworz Notes.*Nie wracaj do konsoli/);
  assert.ok(lines.some(line => /Zwin panel.*Nie wracaj do konsoli/.test(line)));
  assert.equal(report.collapse.ok, true);
  assert.equal(report.mode, 'compare');
  assert.equal(report.count, 2);
  assert.equal(report.outcome, 'completed');
  assert.equal(report.comparison, 'same_tail_and_time');
  assert.deepEqual(report.trials.map(({phase, lastSeconds, pill, latest}) => [phase, lastSeconds, pill, latest]),
    [['manual', 17, 'not_checked', 'not_checked'], ['automatic', 17, 'normal', 'not_checked']]);
  for (const output of [...lines, ...snapshots]) {
    assert.ok(!output.includes('synthetic fragment') && !output.includes('reference context'));
    assert.ok(!output.includes(target.recordingId) && !output.includes(target.windowId));
    assert.doesNotMatch(output, /"(?:hash|digest|tail|tailText|sha256)":/i);
  }
});

test('compare: timestamp movement or same-length revised text never counts as a match', async () => {
  const revised = 'private synthetic fragment C';
  assert.equal(revised.length, automatic.text.length);
  for (const [patch, expected] of [
    [{lastSeconds: 16}, 'older_timestamp'],
    [{lastSeconds: 18}, 'newer_timestamp'],
    [{text: revised}, 'different_tail_same_time']
  ]) {
    const {report} = await run({compare: true, results: [reference, {...automatic, ...patch}]});
    assert.equal(report.comparison, expected);
    assert.equal(report.outcome, 'comparison_not_matched');
    assert.equal(report.trials[1].pill, 'normal');
  }
});

test('compare: missing tail/time, clipboard, and unconfirmed collapse are invalid reads', async () => {
  for (const patch of [{text: ' \n '}, {lastSeconds: undefined}, {utteranceCount: 0},
    {effects: {clipboard: 'restored'}}, {restore: {panel: 'not_needed'}}]) {
    const {report} = await run({compare: true, results: [reference, {...automatic, ...patch}]});
    assert.equal(report.comparison, 'invalid_read');
    assert.equal(report.outcome, 'trial_failed');
    assert.equal(report.ok, 1);
  }
  const grey = await run({compare: true, results: [reference, automatic], answers: ['', 'n']});
  assert.equal(grey.report.comparison, 'same_tail_and_time');
  assert.equal(grey.report.outcome, 'pill_grey');
});

test('compare: recording change in capture or verification is not a valid comparison', async () => {
  for (const inputs of [
    {results: [reference, {...automatic, sourceId: '42.88'}]},
    {results: [reference, {ok: false, code: 'source_changed'}]},
    {results: [reference, automatic], verificationResults: [{ok: true}, {ok: false, code: 'source_changed'}]}
  ]) {
    const {report, verifiedIds, snapshots} = await run({compare: true, ...inputs});
    assert.equal(report.comparison, 'source_changed');
    assert.equal(report.outcome, 'trial_failed');
    assert.ok(verifiedIds.every(id => id === target.recordingId));
    assert.ok(snapshots.every(s => !s.includes('42.88')));
  }
});

test('compare: failed manual read stops before collapse and a pending journal is left alone', async () => {
  for (const result of [{ok: false, code: 'capture_timeout'}, {...reference, restore: {panel: 'restored'}},
    {...reference, notices: ['previous_state_recovered']}]) {
    const {report, events} = await run({compare: true, result});
    assert.equal(report.comparison, 'invalid_read');
    assert.equal(report.attempted, 1);
    assert.equal(events.filter(e => e === 'ask').length, 1);
  }
  const pending = await run({compare: true, hasPendingJournal: () => true});
  assert.equal(pending.report.outcome, 'pending_recovery');
  assert.deepEqual(pending.events, ['ask', 'probe', 'stop']);
});

test('compare options reserve a separate report, reject overrides, and scrub clipboard and repaint', () => {
  const base = {LOCALAPPDATA: 'localdata', ff_capture_clipboard_fallback: '1', FF_CAPTURE_REPAINT: 'hover'};
  const options = captureTrialOptions(['--compare', '--no-visual'], base);
  assert.equal(basename(options.out), 'capture-compare.json');
  assert.equal(basename(captureTrialOptions([], base).out), 'capture-trials.json');
  assert.equal(options.showTail, false);
  assert.equal(options.settings.clipboardFallback, false);
  assert.equal(options.settings.repaint, null);
  assert.deepEqual(options.env, {LOCALAPPDATA: 'localdata'});
  for (const extra of [['--show-tail'], ['--clipboard-fallback'], ['--repaint', 'hover'], ['--count', '20'],
    ['--out', 'capture-trials.json']]) {
    assert.throws(() => captureTrialOptions(['--compare', ...extra], base), /jeden odczyt reczny i jeden automatyczny/);
  }
});

test('compare stops with 0/2 when Transcript never opens or the probe process times out', async () => {
  for (const code of ['readiness_timeout', 'probe_timeout']) {
    const {report, events} = await run({compare: true, preflight: {...collapsed, ok: false, code, target: null}});
    assert.equal(report.outcome, 'preflight_failed');
    assert.equal(report.preflight.code, code);
    assert.equal(report.attempted, 0);
    assert.equal(report.grey, 0);
    assert.deepEqual(events, ['ask', 'probe', 'stop']);
  }
});

test('compare never starts an automatic read if collapse is not proven on the exact target', async () => {
  for (const [collapse, code] of [
    [{...manual, ok: false, code: 'readiness_timeout'}, 'readiness_timeout'],
    [{...collapsed, detail: 'v2:surface'}, 'probe_failed'],
    [{...collapsed, target: {...target, windowId: '42.88'}}, 'source_changed'],
    [{...collapsed, target: {...target, recordingId: '42.99'}}, 'source_changed']
  ]) {
    const {report, events, lines, snapshots} = await run({compare: true, collapse, result: reference});
    assert.equal(report.outcome, 'collapse_check_failed');
    assert.equal(report.collapse.code, code);
    assert.equal(report.comparison, code === 'source_changed' ? code : null);
    assert.equal(report.ok, 1);
    assert.equal(report.grey, 0);
    assert.deepEqual(events, ['ask', 'probe', 'capture', 'verify', 'probe', 'stop']);
    assert.ok([...lines, ...snapshots].every(s => !s.includes('42.88') && !s.includes('42.99')));
  }
});

test('comparison cancellation wins against concurrent readiness at either stage', async () => {
  for (const stage of ['preflight', 'collapse']) {
    const cancel = new AbortController();
    const {report, events} = await run({compare: true, result: reference, signal: cancel.signal,
      [stage]: () => { cancel.abort(); return stage === 'preflight' ? manual : collapsed; }});
    assert.equal(report.outcome, 'operator_cancelled');
    assert.equal(events.filter(e => e === 'capture').length, stage === 'preflight' ? 0 : 1);
    assert.equal(events.at(-1), 'stop');
  }
});

test('readiness uses a single bounded child and passes collapse identity only to that child', async () => {
  const baseEnv = {ff_capture_preflight_target: 'old'};
  const calls = [];
  const run = async (_exe, args, options) => { calls.push({args, options}); return {stdout: '{}'}; };
  await windowsPreflight(baseEnv, undefined, {waitFor: 'transcript', run});
  await windowsPreflight(baseEnv, undefined, {waitFor: 'collapsed', expectedTarget: target, run});
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].args.slice(-5), ['-Preflight', '-WaitFor', 'transcript', '-WaitSeconds', '25']);
  assert.deepEqual(calls[1].args.slice(-5), ['-Preflight', '-WaitFor', 'collapsed', '-WaitSeconds', '25']);
  assert.ok(calls.every(call => call.options.timeout === 30000 && !call.args.includes(target.recordingId)));
  assert.deepEqual(calls[0].options.env, {});
  assert.deepEqual(JSON.parse(calls[1].options.env.FF_CAPTURE_PREFLIGHT_TARGET), target);
  assert.deepEqual(baseEnv, {ff_capture_preflight_target: 'old'});
});

test('a stuck child is actually terminated by the timeout or abort signal', {timeout: 2000}, async () => {
  const nativeRun = promisify(execFile);
  const args = ['-e', 'setInterval(() => {}, 1000)'];
  const timed = await windowsPreflight(process.env, undefined, {waitFor: 'transcript',
    run: (_exe, _args, options) => nativeRun(process.execPath, args, {...options, timeout: 60})});
  assert.deepEqual(timed, {code: 'probe_timeout'});
  const cancel = new AbortController();
  const cancelled = await windowsPreflight(process.env, cancel.signal, {waitFor: 'transcript',
    run: (_exe, _args, options) => {
      const pending = nativeRun(process.execPath, args, options);
      setTimeout(() => cancel.abort(), 40);
      return pending;
    }});
  assert.equal(cancelled, null);
  assert.equal(cancel.signal.aborted, true);
});

test('PowerShell readiness is read-only, uses a monotonic deadline, and confirms collapse twice', () => {
  const source = readFileSync(new URL('../../scripts/Inspect-FirefliesLayout.ps1', import.meta.url), 'utf8');
  const start = source.indexOf('if ($Preflight)');
  const ps = source.slice(start, source.indexOf('\n}\n', start));
  assert.match(ps, /Test-FfSameTarget \$Expected \$seen.target/);
  assert.match(ps, /\[Diagnostics.Stopwatch\]::StartNew\(\)/);
  assert.match(ps, /\$WaitFor -eq 'transcript' -or \$matchedOnce/);
  assert.match(ps, /Start-Sleep -Milliseconds \(\[int\]\[Math\]::Min\(1000, \$remaining\)\)/);
  assert.match(ps, /'readiness_timeout'/);
  assert.doesNotMatch(ps, /Toggle\(|Invoke-FfElement|Get-FirefliesTranscript|Get-FfTranscriptTokens|SetFocus|SetCursorPos|Clipboard/);
});
