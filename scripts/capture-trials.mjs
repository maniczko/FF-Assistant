#!/usr/bin/env node
/** Interactive Windows acceptance runner: one trial by default, no network, report metadata only. */
import {execFile} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {validTarget} from '../integration/capture/capture-journal.mjs';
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
const restoreOK = new Set(['not_needed', 'restored', 'restored_by_recovery']);
const answers = new Map([['t', 'yes'], ['n', 'no']]);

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
  start = 'collapsed', showTail = false, settings = {}, wait = () => sleep(intervalMs, undefined, {signal})}) {
  const report = {tool: 'capture-trials', version: 2, count, intervalMs, start, ...settings, preflight: null,
    outcome: 'incomplete', attempted: 0, ok: 0, grey: 0, unknownPill: 0, trials: [],
    note: 'Metadata only. UIA restore and source verification do not measure responsiveness; BitBlt metrics are not calibrated.'};
  const finish = outcome => { report.outcome = outcome; save(report); return report; };
  const ready = async message => !signal?.aborted && (await ask(`${message}\nEnter = gotowe, k = zakoncz: `)) === '';
  try {
    save(report);
    if (!await ready('W aktywnym TESTOWYM nagraniu recznie rozwin Notes i otworz Transcript. ' +
      'Poczekaj, az bedzie widac wypowiedzi, i wroc do konsoli klawiatura.')) return finish('operator_cancelled');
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
    const {panel: wantPanel, tab: wantTab, prompt} = starts[start];
    if (!await ready(`${prompt} Wroc do konsoli klawiatura. Plan: ${count} prob.`)) return finish('operator_cancelled');
    const expectedStart = {target: raw.target, panel: wantPanel, tab: wantTab};
    for (let trial = 1; trial <= count; trial++) {
      if (signal?.aborted) return finish('operator_cancelled');
      const started = performance.now();
      const r = await reader.capture({signal, expectedStart});
      const captureMs = Math.round(performance.now() - started);
      let verifyOk = null, verifyMs = null;
      if (r.ok) {
        const v0 = performance.now();
        const v = await reader.verify({sourceId: r.sourceId, signal});
        verifyMs = Math.round(performance.now() - v0);
        verifyOk = v.ok === true;
      }
      const restore = r.restore?.panel ?? null;
      const ok = r.ok === true && verifyOk === true && restoreOK.has(restore);
      const row = {trial, at: new Date().toISOString(), ok,
        code: r.ok ? (!restoreOK.has(restore) ? 'restore_unconfirmed' : verifyOk ? null : 'verify_failed') : r.code,
        restore, focus: r.effects?.focus ?? null, clipboard: r.effects?.clipboard ?? null,
        notices: r.notices ?? [], diag: r.diag ?? null, captureMs, textChars: r.ok ? r.text.length : 0,
        utteranceCount: r.ok ? r.utteranceCount : 0, verifyOk, verifyMs, pill: 'not_checked', latest: 'not_checked'};
      report.trials.push(row);
      report.attempted++;
      if (ok) report.ok++; else report.outcome = 'trial_failed';
      save(report);
      log(`${trial}/${count} ${ok ? 'OK' : 'FAIL ' + row.code} restore=${restore} focus=${row.focus} ` +
        `clipboard=${row.clipboard} ${captureMs} ms chars=${row.textChars} verify=${verifyOk}${row.diag ? ' [' + row.diag + ']' : ''}`);
      if (signal?.aborted) return finish('operator_cancelled');
      if (start === 'collapsed' && (restore === 'restored' || restore === 'restored_by_recovery' || ok)) {
        const answer = await ask('Bez najezdzania: czy pastylka wyglada normalnie? t / n (szara) / ? (nie wiem): ');
        row.pill = answer === 't' ? 'normal' : answer === 'n' ? 'grey' : 'uncertain';
        if (row.pill === 'grey') report.grey++;
        if (row.pill === 'uncertain') report.unknownPill++;
        save(report);
      }
      if (!ok) return finish('trial_failed');
      if (showTail) {
        log(`      koniec: ...${r.text.replace(/\s+/gu, ' ').trim().slice(-70)}`);
        row.latest = answers.get(await ask('Czy to najnowsza wypowiedz? t / n / ?: ')) ?? 'uncertain';
        save(report);
      }
      if (row.pill === 'grey') return finish('pill_grey');
      if (row.pill === 'uncertain' || ['no', 'uncertain'].includes(row.latest)) return finish('operator_check_failed');
      if (trial < count) await wait();
    }
    return finish('completed');
  } catch {
    return finish(signal?.aborted ? 'operator_cancelled' : 'runner_error');
  } finally {
    await reader.stop();
  }
}

async function main() {
  if (process.platform !== 'win32') {
    console.error('Run on Windows with an active Fireflies Desktop test recording.');
    return 2;
  }
  const argv = process.argv.slice(2);
  const option = (name, fallback) => {
    const i = argv.lastIndexOf(name);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
  };
  const count = Math.min(Math.max(Number.parseInt(option('--count', '1'), 10) || 1, 1), 100);
  const intervalMs = Math.min(Math.max(Number.parseInt(option('--interval-ms', '5000'), 10) || 5000, 1000), 60000);
  const out = option('--out', '');
  const start = option('--start', 'collapsed');
  const repaint = option('--repaint', '');
  const minOpenRaw = option('--min-open-ms', '');
  if (!Object.hasOwn(starts, start) || (repaint && !['redraw', 'framechanged', 'resize', 'hover'].includes(repaint)) ||
      (minOpenRaw && !/^\d{1,4}$/.test(minOpenRaw))) {
    console.error('--start: collapsed | transcript | other; --repaint: redraw | framechanged | resize | hover; --min-open-ms: 0-5000');
    return 2;
  }
  const clipboardFallback = argv.includes('--clipboard-fallback');
  const visual = !argv.includes('--no-visual');
  const minOpenMs = minOpenRaw ? Math.min(Number.parseInt(minOpenRaw, 10), 5000) : null;
  const env = {...process.env};
  if (clipboardFallback) env.FF_CAPTURE_CLIPBOARD_FALLBACK = '1'; else delete env.FF_CAPTURE_CLIPBOARD_FALLBACK;
  if (repaint) env.FF_CAPTURE_REPAINT = repaint; else delete env.FF_CAPTURE_REPAINT;
  if (visual) env.FF_CAPTURE_VISUAL = '1'; else delete env.FF_CAPTURE_VISUAL;
  if (minOpenMs !== null) env.FF_CAPTURE_MIN_OPEN_MS = String(minOpenMs); else delete env.FF_CAPTURE_MIN_OPEN_MS;
  if (out) mkdirSync(dirname(out), {recursive: true});
  const stop = new AbortController();
  const rl = createInterface({input: process.stdin, output: process.stdout});
  const cancel = () => { stop.abort(); rl.close(); };
  rl.on('SIGINT', cancel);
  process.on('SIGINT', cancel);
  const lines = rl[Symbol.asyncIterator]();
  try {
    const report = await runCaptureTrials({reader: createDesktopReader({env}), probe: () => windowsPreflight(env, stop.signal),
      signal: stop.signal, start, count, intervalMs, showTail: argv.includes('--show-tail'),
      settings: {clipboardFallback, repaint: repaint || null, visual, minOpenMs: minOpenMs ?? 'default (2000)'},
      ask: async prompt => { process.stdout.write(prompt); return (await lines.next()).value?.trim().toLowerCase(); },
      save: report => { if (out) writeFileSync(out, JSON.stringify(report, null, 2) + '\n', 'utf8'); }, log: console.log});
    console.log(`\n${report.outcome}: OK ${report.ok}/${report.attempted} (plan ${report.count}); szara=${report.grey}, niepewna=${report.unknownPill}`);
    return report.outcome === 'completed' ? 0 : 1;
  } finally {
    rl.close();
    process.removeListener('SIGINT', cancel);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await main(); } catch { console.error('capture_trials_failed'); process.exitCode = 1; }
}
