import {spawn} from 'node:child_process';
import {readFrames} from './capture-policy.mjs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {selectTranscriptContext} from '../live/transcript-context.mjs';

const script = fileURLToPath(new URL('../../scripts/Read-FirefliesClipboard.ps1', import.meta.url));
const errors = new Set(['fireflies_not_running', 'no_active_recording', 'transcript_closed',
  'transcript_tab_required', 'source_unconfirmed', 'capture_unavailable', 'multiple_windows', 'multiple_controls', 'copy_unavailable', 'clipboard_unchanged', 'clipboard_changed', 'clipboard_owner_missing', 'clipboard_owner_mismatch', 'clipboard_empty', 'source_changed']);
const uiLabels = /^(?:transcript|notes|copy|copy transcript|search|find in transcript|stop recording|show transcript and askfred|hide transcript and askfred|sync with audio|askfred|system audio doesn.t support\b.*)$/iu;

const STAMP = /^(?:\d{1,3}:)?\d{1,3}:[0-5]\d$/;
const SEPARATOR = /^[·•|]$/u;
const COMBINED = /^(.{1,80}?)\s*[·•]\s*((?:\d{1,3}:)?\d{1,3}:[0-5]\d)$/u;
const NOISE = /^(?:transcript|notes|copy|copy transcript|search|find in transcript|stop recording|show transcript and askfred|hide transcript and askfred|sync with audio|live assist|askfred|pause recording|finish recording|generate notes|system audio doesn.t support\b.*)$/iu;
const MAX_TOKENS = 5000, MAX_TOKEN_CHARS = 20000, MAX_TOTAL_CHARS = 500000, MAX_ROWS = 400;

function initials(speaker) {
  const words = speaker.split(/\s+/u).filter(w => /^\p{L}/u.test(w));
  return {one: (words[0]?.[0] ?? '').toUpperCase(), two: words.slice(0, 2).map(w => w[0]).join('').toUpperCase()};
}
/** An avatar letter rendered as text directly before the speaker label ("S" before "Speaker 1"). */
function isAvatar(token, speaker) {
  if (!token || token.length > 2 || !/^\p{L}+$/u.test(token)) return false;
  const {one, two} = initials(speaker);
  const t = token.toUpperCase();
  return t === one || t === two;
}
function speakerLike(t) {
  return t.length >= 1 && t.length <= 80 && !NOISE.test(t) && !STAMP.test(t) && !SEPARATOR.test(t) &&
    !/[.!?…,;:]$/u.test(t);
}
function chunks(text, size = 1000) {
  const out = [];
  let rest = text;
  while (rest.length > size) {
    let cut = rest.lastIndexOf(' ', size);
    if (cut < size / 2) cut = size;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * Split the ordered text pieces of the Fireflies 2.x Transcript tab into rows
 * [speaker, time, ...speech]. Pieces before the first speaker header (tab labels, partial
 * rows cut off by the tail limit) are ignored. Returns null when no complete row is found.
 * Never logs or stores the text.
 */
export function segmentTranscriptTokens(tokens) {
  if (!Array.isArray(tokens) || !tokens.length || tokens.length > MAX_TOKENS) return null;
  const items = [];
  let total = 0;
  for (const raw of tokens) {
    if (typeof raw !== 'string' || raw.includes('\0') || raw.length > MAX_TOKEN_CHARS) return null;
    total += raw.length;
    if (total > MAX_TOTAL_CHARS) return null;
    const t = raw.replace(/\s+/gu, ' ').trim();
    if (t && !NOISE.test(t)) items.push(t);
  }
  const headers = [];
  for (let i = 0; i < items.length; i++) {
    const lastEnd = headers.length ? headers.at(-1).end : -1;
    const combined = COMBINED.exec(items[i]);
    if (combined && speakerLike(combined[1].trim())) {
      const speaker = combined[1].trim();
      const start = i - 1 > lastEnd && isAvatar(items[i - 1], speaker) ? i - 1 : i;
      headers.push({start, end: i, speaker, time: combined[2], shape: `c${start < i ? 'a' : ''}`});
      continue;
    }
    if (!STAMP.test(items[i])) continue;
    let s = i - 1;
    while (s > lastEnd && SEPARATOR.test(items[s])) s--;
    if (s <= lastEnd) {
      // A time stamp without its speaker label: only acceptable for a row cut off at the start.
      if (!headers.length) continue;
      return null;
    }
    // Fail closed when the piece before the time does not look like a speaker label: the
    // layout is then not the one this splitter understands (e.g. speaker shown as a button).
    if (!speakerLike(items[s])) return null;
    const start = s - 1 > lastEnd && isAvatar(items[s - 1], items[s]) ? s - 1 : s;
    headers.push({start, end: i, speaker: items[s], time: items[i], shape: `${start < s ? 'a' : ''}${i - s - 1}`});
  }
  // Every row of the list is rendered the same way. Reject shape mismatches across rows (such as
  // unpunctuated speech before an inline timestamp), while allowing optional avatar initials ('a')
  // to differ when speakers mix loaded profile images vs fallback initials in non-empty rows.
  if (headers.length) {
    const stripAvatar = s => s.replace(/^(c?)a/, '$1');
    const want = headers.at(-1).shape;
    const baseWant = stripAvatar(want);
    for (let k = 0; k < headers.length - 1; k++) {
      const h = headers[k];
      if (h.shape === want) continue;
      if (k === 0 && h.shape === baseWant) continue;
      if (k > 0 && h.start > headers[k - 1].end + 1 && !h.shape.endsWith('1') && stripAvatar(h.shape) === baseWant) continue;
      return null;
    }
  }
  const rows = [];
  headers.forEach((h, k) => {
    const stop = k + 1 < headers.length ? headers[k + 1].start : items.length;
    const speech = items.slice(h.end + 1, stop).filter(x => !SEPARATOR.test(x)).flatMap(x => chunks(x));
    if (speech.length) rows.push([h.speaker, h.time, ...speech]);
  });
  if (!rows.length) return null;
  return rows.slice(-MAX_ROWS);
}

export function validateDesktopCapture(data, { maxChars = 3000, timed=false } = {}) {
  const boundedMax = Number.isInteger(maxChars) ? Math.min(24000, Math.max(100, maxChars)) : 3000;
  if (data?.ok !== true) return {ok:false,code:errors.has(data?.code) ? data.code : 'capture_unavailable'};
  const unconfirmed = {ok:false,code:'source_unconfirmed'};
  if (Object.hasOwn(data,'clipboardText')) {
    if (!/^-?\d+(?:\.-?\d+)*$/.test(data.sourceId ?? '') || typeof data.clipboardText !== 'string' ||
        data.clipboardText.length > 500000 || data.clipboardText.includes('\0') || !data.clipboardText.trim()) return unconfirmed;
    const text = selectTranscriptContext(data.clipboardText, boundedMax);
    if (!text) return unconfirmed;
    return {ok:true,sourceId:data.sourceId,text,utteranceCount:0,lastSeconds:0};
  }
  if (Object.hasOwn(data, 'tokens')) {
    const rows = segmentTranscriptTokens(data.tokens);
    if (!rows) return unconfirmed;
    return validateDesktopCapture({ok: true, sourceId: data.sourceId, rows}, { maxChars: boundedMax, timed });
  }
  if (!/^-?\d+(?:\.-?\d+)*$/.test(data.sourceId ?? '') || !Array.isArray(data.rows) || !data.rows.length) return unconfirmed;
  let lastSeconds = -1;
  const utterances = [];
  const timedRows=[];
  const speakers = [];
  for (const raw of data.rows) {
    if (!Array.isArray(raw) || raw.some(x => typeof x !== 'string' || x.includes('\0') || x.length > 1000)) return unconfirmed;
    // Image/avatar, speaker label, time, then one or more pieces of speech.
    const row = raw.map(x => x.trim()).filter(x => x && !/^[·•]$/u.test(x));
    const stamp = /^(?:(\d{1,3}):)?(\d{1,3}):([0-5]\d)$/.exec(row[1] ?? '');
    if (!stamp || row.length < 3 || row[0].length > 80 || uiLabels.test(row[0])) return unconfirmed;
    const [,hours,minutes,seconds] = stamp;
    if (hours && Number(minutes) >= 60) return unconfirmed;
    const at = Number(hours ?? 0) * 3600 + Number(minutes) * 60 + Number(seconds);
    if (at < lastSeconds || row.slice(2).some(x => uiLabels.test(x))) return unconfirmed;
    utterances.push(row.slice(2).join(' '));
    speakers.push([row[0], utterances.at(-1)]);
    if(timed)timedRows.push({sec:at,speaker:row[0],text:utterances.at(-1)});
    lastSeconds = at;
  }
  return {ok:true,sourceId:data.sourceId,text:selectTranscriptContext(utterances.join('\n'), boundedMax),
    ...(timed?{timedRows}:{}),utteranceCount:utterances.length,lastSeconds,
    // FF-114: [speaker label, utterance] pairs, kept in memory only, so automatic suggestions can tell
    // who asked. The label is a hint (Fireflies may mislabel), never proof.
    speakers:speakers.slice(-120)};
}

/** Keep one isolated UIA reader per session. Kill it when a call blocks. */
export function createWindowsTextReader({timeoutMs=20000, spawnReader} = {}) {
  let child = null;
  let pending = null;
  const launch = spawnReader ?? (() => {
    const executable = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const env = {...process.env};
    for (const key of Object.keys(env)) {
      if (/^(?:openai_|fireflies_|notion_|ff_live_|node_options$)/i.test(key)) delete env[key];
    }
    return spawn(executable, ['-NoLogo','-NoProfile','-NonInteractive','-STA','-File',script],
      {env,windowsHide:true,stdio:['pipe','pipe','ignore']});
  });
  function finish(result) {
    const job = pending;
    if (!job) return;
    pending = null;
    clearTimeout(job.timer);
    job.signal?.removeEventListener('abort',job.abort);
    job.resolve(result);
  }
  function stop(code='cancelled') {
    const process = child;
    child = null;
    process?.kill();
    finish({ok:false,code});
  }
  function start() {
    const process = launch();
    child = process;
    const lost = () => { if (child === process) stop('capture_unavailable'); };
    process.once('error',lost);
    process.once('close',lost);
    process.stdin.on('error',lost);
    readFrames(process.stdout,line => {
      if (child !== process || !pending) return;
      try {
        if (line.length > 650000) throw Error('invalid_frame');
        const data = JSON.parse(line);
        if (pending.command === 'verify' && data.ok === true) {
          finish(data.verifiedSourceId === pending.sourceId ? {ok:true} : {ok:false,code:'source_changed'});
        } else {
          finish(validateDesktopCapture(data, {maxChars:pending.maxChars}));
        }
      } catch { stop('capture_unavailable'); }
    },lost);
  }
  function request(command, {signal, sourceId, maxChars=3000}={}) {
    if (signal?.aborted) return Promise.resolve({ok:false,code:'cancelled'});
    if (pending) return Promise.resolve({ok:false,code:'busy'});
    return new Promise(resolve => {
      const abort = () => stop('cancelled');
      pending = {resolve, signal, abort, command, sourceId, maxChars:Math.min(3000,maxChars), timer:setTimeout(() => stop('capture_timeout'),timeoutMs)};
      signal?.addEventListener('abort',abort,{once:true});
      try {
        if (!child) start();
        child.stdin.write(command + '\n');
      } catch { stop('capture_unavailable'); }
    });
  }
  return {
    capture: options => request('capture', options),
    verifyForReuse(options) {
      if (!/^-?\d+(?:\.-?\d+)*$/.test(options?.sourceId ?? '')) return Promise.resolve({ok:false,code:'source_unconfirmed'});
      return request('verify',options);
    },
    stop
  };
}

