#!/usr/bin/env node
/** Interactive Windows acceptance runner: one trial by default, no network, report metadata only. */
import {execFile} from 'node:child_process';
import {lstatSync, mkdirSync, realpathSync, writeFileSync} from 'node:fs';
import {dirname, join, relative} from 'node:path';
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
const readinessSeconds = 25;
const readinessProcessMs = readinessSeconds * 1000 + 5000;
const probeCodes = new Set(['probe_failed', 'probe_timeout', 'readiness_timeout', 'script_policy_blocked',
  'fireflies_not_running', 'no_active_recording', 'multiple_windows', 'multiple_controls', 'panel_state_unknown',
  'transcript_tab_required', 'collapse_required', 'source_changed', 'source_unconfirmed', 'capture_unavailable']);
const probeDetail = /^(?:v2:(?:surface|window|stop|anchors|panel|error)|collapsed:anchors|no_window|window_offscreen|no_assist_window,windows=\d+|probe_failed|no_stop_button|stop_disabled)$/;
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

function probeStatus(raw, expected) {
  const panel = ['expanded', 'collapsed'].includes(raw?.panel) ? raw.panel : null;
  const tab = ['transcript', 'none', 'other'].includes(raw?.tab) ? raw.tab : null;
  const active = raw?.active === true;
  const hasTarget = validTarget(raw?.target);
  const changed = expected && hasTarget && ['pid', 'windowId', 'recordingId'].some(key => expected[key] !== raw.target[key]);
  const ready = expected ? panel === 'collapsed' && tab === 'none' && raw?.detail === 'collapsed:anchors' :
    panel === 'expanded' && tab === 'transcript' && raw?.detail === 'v2:surface';
  const ok = raw?.ok === true && active && hasTarget && !changed && ready;
  return {ok, panel, tab, active, stopOffscreen: typeof raw?.stopOffscreen === 'boolean' ? raw.stopOffscreen : null,
    detail: probeDetail.test(raw?.detail) ? raw.detail : null,
    code: ok ? null : changed ? 'source_changed' : probeCodes.has(raw?.code) ? raw.code : 'probe_failed'};
}

export async function windowsPreflight(env, signal, {waitFor, expectedTarget, run = promisify(execFile)} = {}) {
  const ps = join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-File', probeScript, '-Preflight'];
  const childEnv = workerEnvironment(env);
  for (const key of Object.keys(childEnv)) if (/^FF_CAPTURE_PREFLIGHT_TARGET$/i.test(key)) delete childEnv[key];
  if (waitFor) args.push('-WaitFor', waitFor, '-WaitSeconds', String(readinessSeconds));
  if (waitFor === 'collapsed') {
    if (!validTarget(expectedTarget)) return {code: 'probe_failed'};
    const {pid, windowId, recordingId} = expectedTarget;
    childEnv.FF_CAPTURE_PREFLIGHT_TARGET = JSON.stringify({pid, windowId, recordingId});
  }
  try {
    const {stdout} = await run(ps, args,
      {env: childEnv, windowsHide: true, timeout: waitFor ? readinessProcessMs : 8000, maxBuffer: 4096, signal});
    return JSON.parse(stdout);
  } catch (error) {
    if (signal?.aborted) return null;
    const blocked = [error?.stderr, error?.stdout].some(stream => typeof stream === 'string' && /\bPSSecurityException\b/i.test(stream));
    if (blocked) return {code: 'script_policy_blocked'};
    return waitFor && error?.killed === true ? {code: 'probe_timeout'} : null;
  }
}

export async function runCaptureTrials({reader, probe, ask, save, log, signal, count = 1, intervalMs = 5000,
  start = 'collapsed', showTail = false, settings = {}, compare = false, hasPendingJournal = () => false,
  profileGuard, wait = () => sleep(intervalMs, undefined, {signal})}) {
  if (profileGuard && (compare || count !== 1 || start !== 'collapsed' || showTail)) throw Error('invalid_profile_trial');
  if (compare) count = 2;
  const report = {tool: 'capture-trials', version: 2, count, intervalMs: compare ? null : intervalMs,
    start: compare ? 'transcript' : start, ...settings, preflight: null,
    ...(compare ? {mode: 'compare', comparison: null, collapse: null} : {}),
    outcome: 'incomplete', attempted: 0, ok: 0, grey: 0, unknownPill: 0, trials: [],
    note: 'Metadata only. UIA restore and source verification do not measure responsiveness; BitBlt metrics are not calibrated.'};
  const finish = outcome => { report.outcome = outcome; save(report); return report; };
  const ready = async message => !signal?.aborted && (await ask(`${message}\nEnter = gotowe, k = zakoncz: `)) === '';
  const ratePill = async () => {
    const answer = await ask('Bez najezdzania ani ruchu myszy: t = zwykla pastylka BEZ paska, n = szara, p = pasek hover, ? = niepewne/inny wyglad: ');
    return answer === 't' ? 'normal' : answer === 'n' ? 'grey' : answer === 'p' ? 'hover' : 'uncertain';
  };
  let reference;
  try {
    save(report);
    const prompt = compare
      ? 'Ustaw konsole i Fireflies obok siebie. W aktywnym nagraniu sprawdz na Transcript krotkie, niepoufne zdanie testowe. ' +
        'Zamilknij na czas obu odczytow. Wroc do konsoli tylko teraz, aby uruchomic oczekiwanie.'
      : 'W aktywnym TESTOWYM nagraniu recznie rozwin Notes i otworz Transcript. ' +
        'Poczekaj, az bedzie widac wypowiedzi. Wroc do konsoli klawiatura.';
    if (!await ready(prompt) || signal?.aborted) return finish('operator_cancelled');
    if (compare) log(`Etap 1 (do ${readinessProcessMs / 1000} s): otworz Notes -> Transcript i zostaw otwarte. Nie wracaj do konsoli.`);
    const raw = compare ? await probe({waitFor: 'transcript'}) : await probe();
    if (signal?.aborted) return finish('operator_cancelled');
    const preflight = report.preflight = probeStatus(raw);
    save(report);
    log(`Preflight: ${preflight.ok ? 'OK' : preflight.code} panel=${preflight.panel} tab=${preflight.tab} active=${preflight.active}`);
    if (!preflight.ok) {
      if (!signal?.aborted && (report.preflight.code === 'script_policy_blocked' || !raw)) {
        const reason = raw ? 'Polityka zablokowala skrypt PowerShell.' : 'Preflight PowerShell nie wystartowal lub nie zwrocil wyniku.';
        log(`${reason} Uruchom tylko w srodowisku, ktore zezwala na uruchamianie skryptow.`);
      }
      return finish(signal?.aborted ? 'operator_cancelled' : 'preflight_failed');
    }
    if (profileGuard && !(await profileGuard(raw.target.pid))) return finish('instance_unconfirmed');
    const baseline = profileGuard ? ' Pastylka musi JUZ wygladac zwyczajnie, bez paska. Jesli nie, przerwij. Od teraz nie ruszaj mysza.' : '';
    if (!compare && !await ready(`${starts[start].prompt}${baseline} Wroc do konsoli klawiatura. Plan: ${count} prob.`)) {
      return finish('operator_cancelled');
    }
    for (let trial = 1; trial <= count; trial++) {
      const phase = compare ? (trial === 1 ? 'manual' : 'automatic') : null;
      const stepStart = compare ? (phase === 'manual' ? 'transcript' : 'collapsed') : start;
      if (signal?.aborted) return finish('operator_cancelled');
      if (phase === 'automatic') {
        log(`Etap 2 (do ${readinessProcessMs / 1000} s): ${starts.collapsed.prompt} Nadal nie mow. Nie wracaj do konsoli.`);
        const settled = await probe({waitFor: 'collapsed', expectedTarget: raw.target});
        if (signal?.aborted) return finish('operator_cancelled');
        const collapse = report.collapse = probeStatus(settled, raw.target);
        log(`Zwiniecie: ${collapse.ok ? 'OK' : collapse.code} panel=${collapse.panel} tab=${collapse.tab}`);
        if (!collapse.ok) {
          if (collapse.code === 'source_changed') report.comparison = 'source_changed';
          return finish('collapse_check_failed');
        }
        save(report);
      }
      // A controlled trial must not trigger recovery of a previous interrupted capture.
      if (profileGuard && !(await profileGuard(raw.target.pid))) return finish('instance_unconfirmed');
      if ((compare || profileGuard) && hasPendingJournal()) {
        log('Przerwano: istnieje dziennik poprzedniego odczytu. Nie zostal zmieniony.');
        return finish('pending_recovery');
      }
      const {panel: wantPanel, tab: wantTab} = starts[stepStart];
      const expectedStart = {target: raw.target, panel: wantPanel, tab: wantTab};
      const started = performance.now();
      const r = await reader.capture({signal, expectedStart});
      const captureMs = Math.round(performance.now() - started);
      // For the profile trial, rate the restored pill before any follow-up UIA observation.
      const immediatePill = profileGuard && restored.has(r.restore?.panel) && !signal?.aborted ? await ratePill() : null;
      const unexpectedSource = r.ok && r.sourceId !== raw.target.recordingId;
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
        stepStart === 'collapsed' ? restored.has(restore) : restoreOK.has(restore);
      const sample = compare && r.ok ? tailSample(r) : null;
      const profileRead = profileGuard && typeof r.text === 'string' && /\S/u.test(r.text) && Number.isSafeInteger(r.utteranceCount) && r.utteranceCount > 0;
      const captureValid = (!compare && !profileGuard) || ((compare ? sample : profileRead) && r.effects?.clipboard === 'untouched' &&
        !r.notices?.includes('previous_state_recovered'));
      const changed = unexpectedSource || (compare && [r.code, verifyCode, restore].some(c => c === 'source_changed' || c === 'target_gone'));
      const sameInstance = !profileGuard || await profileGuard(raw.target.pid);
      const code = !sameInstance ? 'instance_unconfirmed' : changed ? 'source_changed' : !r.ok ? r.code : !restoreValid ? 'restore_unconfirmed' :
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
        row.pill = immediatePill ?? await ratePill();
        if (signal?.aborted) return finish('operator_cancelled');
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
      if (row.pill === 'hover') return finish('pill_hover');
      if (row.pill === 'uncertain' || ['no', 'uncertain'].includes(row.latest)) return finish('operator_check_failed');
      if (phase === 'automatic' && report.comparison !== 'same_tail_and_time') return finish('comparison_not_matched');
      if (!compare && trial < count) await wait();
    }
    return finish('completed');
  } catch (e) {
    if (profileGuard && ['storage_unsafe','storage_unavailable'].includes(e?.message)) return finish(e.message);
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
    if (/^FF_CAPTURE_(?:CLIPBOARD_FALLBACK|REPAINT|VISUAL|MIN_OPEN_MS)$/i.test(key)) delete env[key];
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
      probe: waitOptions => windowsPreflight(env, stop.signal, waitOptions), signal: stop.signal,
      hasPendingJournal: () => Boolean(lstatSync(defaultJournalPath(env), {throwIfNoEntry: false})),
      ask: async prompt => { process.stdout.write(prompt); return (await lines.next()).value?.trim().toLowerCase(); },
      save: report => writeFileSync(out, JSON.stringify(report, null, 2) + '\n', 'utf8'), log: console.log});
    if (compare) {
      console.log(`\n${report.outcome}: porownanie=${report.comparison ?? 'not_run'}; potwierdzone odczyty=${report.ok}/2; ` +
        `pastylka=${report.trials.find(t => t.phase === 'automatic')?.pill ?? 'not_checked'}`);
    } else {
      console.log(`\n${report.outcome}: OK ${report.ok}/${report.attempted} (plan ${report.count}); szara=${report.grey}, niepewna=${report.unknownPill}`);
    }
    return report.outcome === 'completed' ? 0 : compare && report.outcome === 'operator_cancelled' ? 130 : 1;
  } finally {
    rl.close();
    process.removeListener('SIGINT', cancel);
  }
}

export function isEntrypoint(url) {
  try { return !!process.argv[1] && relative(realpathSync.native(process.argv[1]), realpathSync.native(fileURLToPath(url))) === ''; }
  catch { return false; }
}

if (isEntrypoint(import.meta.url)) {
  try { process.exitCode = await main(); } catch { console.error('capture_trials_failed'); process.exitCode = 1; }
}
