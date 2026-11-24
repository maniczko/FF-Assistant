#!/usr/bin/env node
/**
 * Real-Windows acceptance helper for FF-009 / FF-010 / FF-011 (no OpenAI, no network).
 * Runs N captures against the running Fireflies Desktop recording through the same
 * recoverable reader used by FF Assistant and records ONLY metadata:
 * outcome code, restore status, focus/clipboard effects, timings, text length and
 * utterance count. Transcript text is never printed or written.
 *
 *   node scripts/capture-trials.mjs --count 20 --interval-ms 5000 --out C:\Temp\ff-trials.json
 *   add --clipboard-fallback to allow the plain-text clipboard fallback for this run only
 *   add --repaint redraw|framechanged|resize|hover to try one FF-011 repaint nudge after collapsing
 *   FF-011 picture check of the collapsed pill is ON in trials (numbers only, see FirefliesVisual.ps1);
 *   add --no-visual to switch it off
 *   add --min-open-ms N to set how long the panel stays open at least before it is collapsed again
 *   (FF-011 hypothesis test; default 2000 in the worker, 0 switches the wait off)
 *   add --show-tail (TEST recordings only) to print the last 70 characters of each capture to the
 *   console so the newest utterance can be checked; it is never written to the report file
 */
import {mkdirSync, writeFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {createDesktopReader} from '../integration/capture/desktop-reader.mjs';

const argv = process.argv.slice(2);
const option = (name, fallback) => {
  const i = argv.lastIndexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
};
const count = Math.min(Math.max(Number.parseInt(option('--count', '20'), 10) || 20, 1), 100);
const intervalMs = Math.min(Math.max(Number.parseInt(option('--interval-ms', '5000'), 10) || 5000, 1000), 60000);
const out = option('--out', '');
if (process.platform !== 'win32') {
  process.stderr.write('Run on Windows with an active Fireflies Desktop test recording.\n');
  process.exit(2);
}
const env = {...process.env};
if (argv.includes('--clipboard-fallback')) env.FF_CAPTURE_CLIPBOARD_FALLBACK = '1';
// FF-011 experiment: repaint nudge after the pill is collapsed again (off unless chosen here).
const repaint = option('--repaint', '');
if (repaint && !['redraw', 'framechanged', 'resize', 'hover'].includes(repaint)) {
  process.stderr.write('--repaint: redraw | framechanged | resize | hover\n');
  process.exit(2);
}
if (repaint) env.FF_CAPTURE_REPAINT = repaint; else delete env.FF_CAPTURE_REPAINT;
// FF-011 measurement: compare the collapsed pill picture before/after each trial (numbers only).
const visual = !argv.includes('--no-visual');
if (visual) env.FF_CAPTURE_VISUAL = '1'; else delete env.FF_CAPTURE_VISUAL;
// FF-011 hypothesis test: minimum time the panel stays open (worker default 2000 ms when unset).
const minOpenRaw = option('--min-open-ms', '');
if (minOpenRaw && !/^\d{1,4}$/.test(minOpenRaw)) {
  process.stderr.write('--min-open-ms: 0-5000\n');
  process.exit(2);
}
const minOpenMs = minOpenRaw ? Math.min(Number.parseInt(minOpenRaw, 10), 5000) : null;
if (minOpenMs !== null) env.FF_CAPTURE_MIN_OPEN_MS = String(minOpenMs); else delete env.FF_CAPTURE_MIN_OPEN_MS;
// Opt-in, TEST recordings only: print the last few characters of each capture to this console
// so the operator can confirm it is the newest utterance. Never written to the report file.
const showTail = argv.includes('--show-tail');
const tail = text => text.replace(/\s+/gu, ' ').trim().slice(-70);
const reader = createDesktopReader({env});
const trials = [];
for (let i = 1; i <= count; i++) {
  const started = performance.now();
  const r = await reader.capture();
  const captureMs = Math.round(performance.now() - started);
  let verifyOk = null, verifyMs = null;
  if (r.ok) {
    // Responsiveness probe after the operation: observation only, no UI change.
    const v0 = performance.now();
    const v = await reader.verify({sourceId: r.sourceId});
    verifyMs = Math.round(performance.now() - v0);
    verifyOk = v.ok;
  }
  const row = {trial: i, at: new Date().toISOString(), ok: !!r.ok, code: r.ok ? null : r.code,
    restore: r.restore?.panel ?? null, focus: r.effects?.focus ?? null, clipboard: r.effects?.clipboard ?? null,
    notices: r.notices ?? [], diag: r.diag ?? null, captureMs, textChars: r.ok ? r.text.length : 0,
    utteranceCount: r.ok ? r.utteranceCount : 0, verifyOk, verifyMs};
  trials.push(row);
  process.stdout.write(`${i}/${count} ${row.ok ? 'OK' : 'FAIL ' + row.code} restore=${row.restore} focus=${row.focus} ` +
    `clipboard=${row.clipboard} ${captureMs} ms chars=${row.textChars} utt=${row.utteranceCount} verify=${verifyOk}` +
    `${row.diag ? ' [' + row.diag + ']' : ''}\n`);
  if (showTail && r.ok) process.stdout.write(`      koniec: ...${tail(r.text)}\n`);
  if (i < count) await new Promise(resolve => setTimeout(resolve, intervalMs));
}
await reader.stop();
const summary = {
  tool: 'capture-trials', version: 1, count, intervalMs,
  clipboardFallback: env.FF_CAPTURE_CLIPBOARD_FALLBACK === '1',
  repaint: repaint || null,
  visual,
  minOpenMs: minOpenMs ?? 'default (2000)',
  ok: trials.filter(t => t.ok).length,
  restoreConfirmed: trials.filter(t => ['not_needed', 'restored', 'restored_by_recovery'].includes(t.restore)).length,
  failures: trials.filter(t => !t.ok).map(t => ({trial: t.trial, code: t.code, restore: t.restore})),
  note: 'Metadata only. restore=restored is a UI Automation check and does NOT detect a grey (frozen) pill: observe the pill yourself after each trial without hovering it. ' +
    'vis:d=..,c=.. compares the collapsed pill picture before and after (d = mean grey-level difference, c = percent of changed cells, s0/s1 = spread before/after, cur = cursor over the pill before/after, ul = visible Fireflies backdrop windows before/after); not calibrated yet. ' +
    'open=<ms> is how long the panel stayed open before it was collapsed again.',
  trials
};
if (out) {
  mkdirSync(dirname(out), {recursive: true});
  writeFileSync(out, JSON.stringify(summary, null, 2), 'utf8');
}
process.stdout.write(`\nOK ${summary.ok}/${count}; restore confirmed ${summary.restoreConfirmed}/${count}\n`);
process.exit(summary.ok === count && summary.restoreConfirmed === count ? 0 : 1);
