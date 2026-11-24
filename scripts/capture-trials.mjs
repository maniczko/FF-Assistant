#!/usr/bin/env node
/** Interactive Windows acceptance runner: one trial by default, no network, report metadata only. */
import {execFile} from 'node:child_process';
import {lstatSync, mkdirSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {defaultJournalPath, validTarget} from '../integration/capture/capture-journal.mjs';
import {createDesktopReader, workerEnvironment} from '../integration/capture/desktop-reader.mjs';

const probeScript = fileURLToPath(new URL('./Inspect-FirefliesLayout.ps1', import.meta.url));
const starts = {
  collapsed: {panel: 'collapsed', tab: 'none', prompt: 'Zwin panel przyciskiem Notes i odsun kursor od pastylki.'},
  transcript: {panel: 'expanded', tab: 'transcript', prompt: 'Pozostaw panel na zakladce Transcript.'},
  other: {panel: 'expanded', tab: 'other', prompt: 'Przelacz rozwiniety panel na Notes.'}
};
const probeCodes = new Set(['probe_failed', 'script_policy_blocked', 'fireflies_not_running', 'no_active_recording', 'multiple_windows',
  'multiple_controls', 'panel_state_unknown', 'transcript_tab_required', 'source_changed', 'source_unconfirmed', 'capture_unavailable']);
const probeDetail = /^(?:v2:(?:surface|window|stop|anchors|panel|error)|no_window|window_offscreen|no_assist_window,windows=\d+|probe_failed|no_stop_button|stop_disabled)$/;
const restored = new Set(['restored', 'restored_by_recovery']);
const restoreOK = new Set(['not_needed', ...restored]);
const answers = new Map([['t', 'yes'], ['n', 'no']]);

function tailSample(r) {
  if (typeof r.text !== 'string' || !Number.isSafeInteger(r.lastSeconds) || r.lastSeconds < 0 ||
      !Number.isSafeInteger(r.utteranceCount) || r.utteranceCount < 1) return null;
  // selectTranscriptContext keeps the newest end; its final line can be a truncated utterance.
  const tail = r.text.trim().split(/\r?\n/u).at(-1).trim();
  return tail ? {tail, seconds: r.lastSeconds} : null;
}

function compareSamples(manual, automatic) {
  if (automatic.seconds < manual.seconds) return 'older_timestamp';
  if (automatic.seconds > manual.seconds) return 'newer_timestamp';
  return automatic.tail === manual.tail ? 'same_tail_and_time' : 'different_tail_same_time';
}

export async function windowsPreflight(env, signal, run = promisify(execFile)) {
  const ps = join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    const {stdout} = await run(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-File', probeScript, '-Preflight'],
      {env: workerEnvironment(env), windowsHide: true, timeout: 8000, maxBuffer: 4096, signal});
    return JSON.parse(stdout);
  } catch (error) {
    const blocked = [error?.stderr, error?.stdout].some(stream => typeof stream === 'string' && /\bPSSecurityException\b/i.test(stream));
    return blocked ? {code: 'script_policy_blocked'} : null;
  }
}

export async function runCaptureTrials({reader, probe, ask, save, log, signal, count = 1, intervalMs = 5000,
  start = 'collapsed', showTail = false, settings = {}, compare = false, hasPendingJournal = () => false,
  wait = () => sleep(intervalMs, undefined, {signal})}) {
  if (compare) count = 2;
  const report = {tool: 'capture-trials', version: 2, count, intervalMs: compare ? null : intervalMs,
    start: compare ? 'transcript' : start, ...settings, preflight: null,
    ...(compare ? {mode: 'compare', comparison: null} : {}),
    outcome: 'incomplete', attempted: 0, ok: 0, grey: 0, unknownPill: 0, trials: [],
    note: 'Metadata only. UIA restore and source verification do not measure responsiveness; BitBlt metrics are not calibrated.'};
  const finish = outcome => { report.outcome = outcome; save(report); return report; };
  const ready = async message => !signal?.aborted && (await ask(`${message}\nEnter = gotowe, k = zakoncz: `)) === '';
  let reference;
  try {
    save(report);
    const prompt = compare
      ? 'Powiedz krotkie, niepoufne zdanie testowe i upewnij sie, ze widac je na Transcript. Zamilknij na czas obu odczytow. '
      : 'Poczekaj, az bedzie widac wypowiedzi. ';
    if (!await ready('W aktywnym TESTOWYM nagraniu recznie rozwin Notes i otworz Transcript. ' +
      `${prompt}Wroc do konsoli klawiatura.`)) return finish('operator_cancelled');
    const raw = await probe();
    const panel = ['expanded', 'collapsed'].includes(raw?.panel) ? raw.panel : null;
    const tab = ['transcript', 'none', 'other'].includes(raw?.tab) ? raw.tab : null;
    const passed = raw?.ok === true && panel === 'expanded' && tab === 'transcript' && raw.active === true &&
      raw.detail === 'v2:surface' && validTarget(raw.target);
    report.preflight = {ok: passed, panel, tab, active: raw?.active === true,
      stopOffscreen: typeof raw?.stopOffscreen === 'boolean' ? raw.stopOffscreen : null,
      detail: probeDetail.test(raw?.detail) ? raw.detail : null,
      code: passed ? null : probeCodes.has(raw?.code) ? raw.code : 'probe_failed'};
    save(report);
    log(`Preflight: ${passed ? 'OK' : report.preflight.code} panel=${panel} tab=${tab} active=${report.preflight.active}`);
    if (!passed) {
      if (!signal?.aborted && (report.preflight.code === 'script_policy_blocked' || !raw)) {
        const reason = raw ? 'Polityka zablokowala skrypt PowerShell.' : 'Preflight PowerShell nie wystartowal lub nie zwrocil wyniku.';
        log(`${reason} Uruchom tylko w srodowisku, ktore zezwala na uruchamianie skryptow.`);
      }
      return finish(signal?.aborted ? 'operator_cancelled' : 'preflight_failed');
    }
    if (!compare && !await ready(`${starts[start].prompt} Wroc do konsoli klawiatura. Plan: ${count} prob.`)) {
      return finish('operator_cancelled');
    }
    for (let trial = 1; trial <= count; trial++) {
      const phase = compare ? (trial === 1 ? 'manual' : 'automatic') : null;
      const stepStart = compare ? (phase === 'manual' ? 'transcript' : 'collapsed') : start;
      if (phase === 'automatic' && !await ready(`${starts.collapsed.prompt} Wroc do konsoli klawiatura. Nadal nie mow.`)) {
        return finish('operator_cancelled');
      }
      if (signal?.aborted) return finish('operator_cancelled');
      // The reference must not trigger recovery of a previous interrupted capture.
      if (compare && hasPendingJournal()) {
        log('Przerwano: istnieje dziennik poprzedniego odczytu. Nie zostal zmieniony.');
        return finish('pending_recovery');
      }
      const {panel: wantPanel, tab: wantTab} = starts[stepStart];
      const expectedStart = {target: raw.target, panel: wantPanel, tab: wantTab};
      const started = performance.now();
      const r = await reader.capture({signal, expectedStart});
      const captureMs = Math.round(performance.now() - started);
      const unexpectedSource = compare && r.ok && r.sourceId !== raw.target.recordingId;
      let verifyOk = null, verifyMs = null, verifyCode = null;
      if (r.ok && !unexpectedSource) {
        const v0 = performance.now();
        const v = await reader.verify({sourceId: r.sourceId, signal});
        verifyMs = Math.round(performance.now() - v0);
        verifyOk = v.ok === true;
        verifyCode = v.code ?? null;
      }
      const restore = r.restore?.panel ?? null;
      const restoreValid = phase === 'manual' ? restore === 'not_needed' :
        phase === 'automatic' ? restored.has(restore) : restoreOK.has(restore);
      const sample = compare && r.ok ? tailSample(r) : null;
      const captureValid = !compare || (sample && r.effects?.clipboard === 'untouched' &&
        !r.notices?.includes('previous_state_recovered'));
      const changed = compare && (unexpectedSource || [r.code, verifyCode, restore].some(c => c === 'source_changed' || c === 'target_gone'));
      const code = changed ? 'source_changed' : !r.ok ? r.code : !restoreValid ? 'restore_unconfirmed' :
        !verifyOk ? 'verify_failed' : !captureValid ? 'invalid_read' : null;
      const ok = r.ok === true && code === null;
      if (compare) {
        if (!ok) report.comparison = changed ? 'source_changed' : 'invalid_read';
        else if (phase === 'manual') reference = sample;
        else report.comparison = compareSamples(reference, sample);
      }
      const row = {trial, at: new Date().toISOString(), ok, code,
        ...(compare ? {phase, lastSeconds: sample?.seconds ?? null} : {}),
        restore, focus: r.effects?.focus ?? null, clipboard: r.effects?.clipboard ?? null,
        notices: r.notices ?? [], diag: r.diag ?? null, captureMs, textChars: r.ok && typeof r.text === 'string' ? r.text.length : 0,
        utteranceCount: r.ok ? r.utteranceCount : 0, verifyOk, verifyMs, pill: 'not_checked', latest: 'not_checked'};
      report.trials.push(row);
      report.attempted++;
      if (ok) report.ok++; else report.outcome = 'trial_failed';
      save(report);
      log(`${phase ?? `${trial}/${count}`} ${ok ? 'OK' : 'FAIL ' + row.code} restore=${restore} focus=${row.focus} ` +
        `clipboard=${row.clipboard} ${captureMs} ms chars=${row.textChars} verify=${verifyOk}${row.diag ? ' [' + row.diag + ']' : ''}`);
      if (signal?.aborted) return finish('operator_cancelled');
      if (stepStart === 'collapsed' && (restored.has(restore) || ok)) {
        const answer = await ask('Bez najezdzania: czy pastylka wyglada normalnie? t / n (szara) / ? (nie wiem): ');
        row.pill = answer === 't' ? 'normal' : answer === 'n' ? 'grey' : 'uncertain';
        if (row.pill === 'grey') report.grey++;
        if (row.pill === 'uncertain') report.unknownPill++;
        save(report);
      }
      if (!ok) return finish('trial_failed');
      if (!compare && showTail) {
        log(`      koniec: ...${r.text.replace(/\s+/gu, ' ').trim().slice(-70)}`);
        row.latest = answers.get(await ask('Czy to najnowsza wypowiedz? t / n / ?: ')) ?? 'uncertain';
        save(report);
      }
      if (row.pill === 'grey') return finish('pill_grey');
      if (row.pill === 'uncertain' || ['no', 'uncertain'].includes(row.latest)) return finish('operator_check_failed');
      if (phase === 'automatic' && report.comparison !== 'same_tail_and_time') return finish('comparison_not_matched');
      if (!compare && trial < count) await wait();
    }
    return finish('completed');
  } catch {
    return finish(signal?.aborted ? 'operator_cancelled' : 'runner_error');
  } finally {
    await reader.stop();
  }
}

export function captureTrialOptions(argv, baseEnv = process.env) {
  const compare = argv.includes('--compare');
  if (compare && argv.some(arg => arg !== '--compare' && arg !== '--no-visual')) {
    throw Error('--compare: jeden odczyt reczny i jeden automatyczny; jedyna dodatkowa opcja to --no-visual.');
  }
  const option = (name, fallback) => {
    const i = argv.lastIndexOf(name);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
  };
  const count = Math.min(Math.max(Number.parseInt(option('--count', '1'), 10) || 1, 1), 100);
  const intervalMs = Math.min(Math.max(Number.parseInt(option('--interval-ms', '5000'), 10) || 5000, 1000), 60000);
  const folder = join(baseEnv.LOCALAPPDATA || '.', 'FfAssistant-P0');
  const out = compare ? join(folder, 'capture-compare.json') : option('--out', join(folder, 'capture-trials.json'));
  const start = option('--start', 'collapsed');
  const repaint = option('--repaint', '');
  const minOpenRaw = option('--min-open-ms', '');
  if (!Object.hasOwn(starts, start) || (repaint && !['redraw', 'framechanged', 'resize', 'hover'].includes(repaint)) ||
      (minOpenRaw && !/^\d{1,4}$/.test(minOpenRaw))) {
    throw Error('--start: collapsed | transcript | other; --repaint: redraw | framechanged | resize | hover; --min-open-ms: 0-5000');
  }
  const clipboardFallback = argv.includes('--clipboard-fallback');
  const visual = !argv.includes('--no-visual');
  const minOpenMs = minOpenRaw ? Math.min(Number.parseInt(minOpenRaw, 10), 5000) : null;
  const env = {...baseEnv};
  for (const key of Object.keys(env)) {
    if (/^FF_CAPTURE_(?:CLIPBOARD_FALLBACK|REPAINT)$/i.test(key)) delete env[key];
  }
  if (clipboardFallback) env.FF_CAPTURE_CLIPBOARD_FALLBACK = '1';
  if (repaint) env.FF_CAPTURE_REPAINT = repaint;
  if (visual) env.FF_CAPTURE_VISUAL = '1'; else delete env.FF_CAPTURE_VISUAL;
  if (minOpenMs !== null) env.FF_CAPTURE_MIN_OPEN_MS = String(minOpenMs); else delete env.FF_CAPTURE_MIN_OPEN_MS;
  return {compare, count, start, intervalMs, out, env, showTail: argv.includes('--show-tail'),
    settings: {clipboardFallback, repaint: repaint || null, visual, minOpenMs: minOpenMs ?? 'default (2000)'}};
}

async function main() {
  if (process.platform !== 'win32') {
    console.error('Run on Windows with an active Fireflies Desktop test recording.');
    return 2;
  }
  let options;
  try { options = captureTrialOptions(process.argv.slice(2)); } catch (error) { console.error(error.message); return 2; }
  const {out, env, compare} = options;
  mkdirSync(dirname(out), {recursive: true});
  console.log(`Raport: ${out}`);
  if (compare) console.log('Porownanie: bez schowka, odswiezania i wyswietlania tekstu.');
  const stop = new AbortController();
  const rl = createInterface({input: process.stdin, output: process.stdout});
  const cancel = () => { stop.abort(); rl.close(); };
  rl.on('SIGINT', cancel);
  process.on('SIGINT', cancel);
  const lines = rl[Symbol.asyncIterator]();
  try {
    const report = await runCaptureTrials({...options, reader: createDesktopReader({env}),
      probe: () => windowsPreflight(env, stop.signal), signal: stop.signal,
      hasPendingJournal: () => Boolean(lstatSync(defaultJournalPath(env), {throwIfNoEntry: false})),
      ask: async prompt => { process.stdout.write(prompt); return (await lines.next()).value?.trim().toLowerCase(); },
      save: report => writeFileSync(out, JSON.stringify(report, null, 2) + '\n', 'utf8'), log: console.log});
    if (compare) {
      console.log(`\n${report.outcome}: porownanie=${report.comparison ?? 'not_run'}; potwierdzone odczyty=${report.ok}/2; ` +
        `pastylka=${report.trials.find(t => t.phase === 'automatic')?.pill ?? 'not_checked'}`);
    } else {
      console.log(`\n${report.outcome}: OK ${report.ok}/${report.attempted} (plan ${report.count}); szara=${report.grey}, niepewna=${report.unknownPill}`);
    }
    return report.outcome === 'completed' ? 0 : 1;
  } finally {
    rl.close();
    process.removeListener('SIGINT', cancel);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await main(); } catch { console.error('capture_trials_failed'); process.exitCode = 1; }
}
