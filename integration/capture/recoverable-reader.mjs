import {circuit} from './reliability.mjs';
import {setTimeout as delayRetry} from 'node:timers/promises';
/**
 * Recoverable desktop capture host (FF-009 / FF-010 / FF-011).
 *
 * Problem solved: the UIA worker may be killed on timeout or cancellation.
 * A `finally` block inside the killed worker never runs, so a Fireflies panel
 * opened for the capture could stay expanded.
 *
 * Protocol (JSON lines, no transcript is ever logged):
 *   host   -> worker  {cmd:'capture', op, budgetMs, clipboard}
 *   worker -> host    {ev:'observed', op, target, state}
 *   worker -> host    {ev:'intent', op, action, target, before, expect}   (waits)
 *   host   -> worker  {cmd:'proceed'|'abort', op}  -- only after the journal is on disk
 *   worker -> host    {ev:'mutated', op, action, state}
 *   worker -> host    {ev:'checkpoint', op, step}                          (waits)
 *   worker -> host    {ev:'result', op, ok, code?, sourceId?, rows?|tokens?|clipboardText?, restore, effects, diag?}
 *   host   -> worker  {cmd:'verify', op, sourceId}  -> {ev:'verified', op, ok, code?}
 *
 * Every UI mutation is journaled before it happens (write-ahead). If the worker
 * does not return in time, the host kills it and starts a separate restore
 * process with the journal. The operation lock is held until that restore
 * has finished, so operations never overlap. Success is only reported when the
 * source and the restoration of the Fireflies state are both confirmed.
 */
import {randomBytes} from 'node:crypto';
import {readFrames} from './capture-policy.mjs';
import {validTarget} from './capture-journal.mjs';

const ID = /^-?\d+(?:\.-?\d+){0,15}$/;
const PANEL = new Set(['expanded', 'collapsed']);
const TAB = new Set(['transcript', 'other', 'none']);
const ACTIONS = new Set(['expand', 'select_transcript']);
const RESTORE_OK = new Set(['not_needed', 'restored']);
const RESTORE_ALL = new Set(['not_needed', 'restored', 'user_changed', 'target_gone', 'unconfirmed']);
const EFFECT = {
  focus: new Set(['unchanged', 'restored', 'not_restored']),
  clipboard: new Set(['untouched', 'restored', 'not_restored', 'user_changed'])
};
const READERS = new Set(['v1', 'v2', 'clip', 'none']);
const TIMING_NUM_KEYS = ['observe_ms', 'expand_ms', 'tab_switch_ms', 'read_ms', 'settle_ms', 'restore_ms', 'obs_count'];
export const WORKER_CODES = new Set(['fireflies_not_running', 'no_active_recording', 'transcript_closed',
  'transcript_tab_required', 'source_unconfirmed', 'capture_unavailable', 'multiple_windows',
  'multiple_controls', 'copy_unavailable', 'clipboard_unchanged', 'clipboard_changed',
  'busy', 'clipboard_busy', 'clipboard_owner_missing', 'clipboard_owner_mismatch', 'clipboard_empty', 'clipboard_rich_content',
  'source_changed', 'panel_state_unknown', 'expand_failed', 'tab_switch_failed', 'user_changed',
  'capture_timeout', 'cancelled']);

function state(s) {
  if (!s || typeof s !== 'object' || !PANEL.has(s.panel) || !TAB.has(s.tab)) return null;
  const tabName = typeof s.tabName === 'string' && s.tabName.length <= 40 && !s.tabName.includes('\0') ? s.tabName : null;
  return {panel: s.panel, tab: s.tab, tabName};
}
function sameTarget(a, b) {
  return validTarget(a) && validTarget(b) && a.pid === b.pid && a.windowId === b.windowId && a.recordingId === b.recordingId;
}
function restoreInfo(r) {
  return {panel: RESTORE_ALL.has(r?.panel) ? r.panel : 'unconfirmed'};
}
function effectsInfo(e) {
  return {
    focus: EFFECT.focus.has(e?.focus) ? e.focus : 'unchanged',
    clipboard: EFFECT.clipboard.has(e?.clipboard) ? e.clipboard : 'untouched'
  };
}
function timingInfo(raw, spawnMs) {
  const out = {};
  let hasAny = false;
  if (Number.isFinite(spawnMs) && spawnMs >= 0) {
    out.worker_spawn_ms = Math.round(spawnMs * 100) / 100;
    hasAny = true;
  }
  if (raw && typeof raw === 'object') {
    for (const k of TIMING_NUM_KEYS) {
      const v = raw[k];
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 120000) {
        out[k] = Math.round(v * 100) / 100;
        hasAny = true;
      }
    }
    if (typeof raw.reader === 'string' && READERS.has(raw.reader)) {
      out.reader = raw.reader;
      hasAny = true;
    }
  }
  return hasAny ? out : null;
}
function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return {promise, resolve};
}

/**
 * @param {object} o
 * @param {() => import('node:child_process').ChildProcess} o.spawnWorker   persistent UIA worker
 * @param {() => import('node:child_process').ChildProcess} o.spawnRestorer one-shot restore process
 * @param {ReturnType<import('./capture-journal.mjs').createCaptureJournal>} o.journal
 * @param {(data: object) => object} o.validate  validates the captured text frame
 */
export function createRecoverableReader({spawnWorker, spawnRestorer, journal, validate,
  timeoutMs = 15000, graceMs = 3000, restoreTimeoutMs = 8000, verifyTimeoutMs = 5000,
  onRetry=null, preserveUnrestored = false, allowClipboard = false, onTelemetry = null, newOp = () => randomBytes(16).toString('hex'), now = () => Date.now()} = {}) {
  if (typeof spawnWorker !== 'function' || typeof spawnRestorer !== 'function' || !journal || typeof validate !== 'function') {
    throw Error('invalid_reader_configuration');
  }
  if (!(graceMs > 0 && timeoutMs > graceMs && restoreTimeoutMs > 0 && verifyTimeoutMs > 0)) throw Error('invalid_reader_timeouts');

  let idleRepair, idleFailures=0, keepWarm=false;
  function repairIdle(){
    if(!keepWarm||stopping||busy||child||idleFailures>=3)return;
    clearTimeout(idleRepair);
    idleRepair=setTimeout(()=>{
      if(stopping||busy||child||!keepWarm)return;
      try{
        startWorker();
        if(send({cmd:'ping',op:newOp()}))return;
      }catch{}
      killWorker();
      repairIdle();
    },500*2**idleFailures++).unref();
  }
  let child = null;
  let job = null;
  let busy = false;
  let activeMinimize = null;
  let stopping = false;
  let lastVerifiedCaptureMeta = null;
  const breaker=circuit({now});
  const retryable=new WeakSet();
  let layoutFailures = 0;

  function send(message) {
    if (!child) return false;
    try { child.stdin.write(JSON.stringify(message) + '\n'); return true; } catch { return false; }
  }
  function killWorker() {
    const p = child;
    child = null;
    // Keep the last recording hint for verification by the replacement worker.
    try { p?.kill(); } catch { /* already gone */ }
  }
  function startWorker() {
    const p = spawnWorker();
    child = p;
    const lost = () => {
      if (child !== p) return;
      killWorker();
      job?.onLost();
      if(!busy)repairIdle();
    };
    p.stdout.on('error', lost);
    p.stdout.once('end', lost);
    p.once('error', lost);
    p.once('close', lost);
    p.stdin.on('error', lost);
    readFrames(p.stdout,line => {
      if (child !== p || !job) return;
      let msg;
      try {
        if (line.length > 650000) throw Error('frame');
        msg = JSON.parse(line);
      } catch { job.onProtocolError(); return; }
      if (!msg || typeof msg !== 'object' || msg.op !== job.op) return;
      job.onMessage(msg);
    },lost);
  }

  /** Run the separate restore process for a journal entry. Never throws. */
  function runRestorer(entry) {
    return new Promise(resolve => {
      let done = false, p = null;
      const finish = result => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { p?.kill(); } catch { /* ignore */ }
        resolve(restoreInfo(result));
      };
      const timer = setTimeout(() => finish({panel: 'unconfirmed'}), restoreTimeoutMs);
      try {
        p = spawnRestorer();
        p.once('error', () => finish({panel: 'unconfirmed'}));
        p.once('close', () => finish({panel: 'unconfirmed'}));
        p.stdin.on('error', () => finish({panel: 'unconfirmed'}));
        readFrames(p.stdout,line => {
          try {
            const msg = JSON.parse(line);
            finish(msg?.ev === 'restore' && msg.op === entry.op ? msg : {panel: 'unconfirmed'});
          } catch { finish({panel: 'unconfirmed'}); }
        },()=>finish({panel:'unconfirmed'}));
        p.stdin.write(JSON.stringify({cmd: 'restore', ...entry}) + '\n');
      } catch { finish({panel: 'unconfirmed'}); }
    });
  }

  function clearAfter(panel) {
    if (RESTORE_OK.has(panel) || (!preserveUnrestored && panel !== 'unconfirmed')) journal.clear();
  }

  /** Apply the journal left by an interrupted operation or a previous crash. */
  async function recoverJournal() {
    const entry = journal.read();
    if (!entry) return {panel: 'not_needed', recovery: 'none'};
    if (entry.invalid === true || journal.isStale(entry)) {
      // Too old or unreadable: acting now could undo a deliberate user change.
      if (preserveUnrestored) return {panel: 'unconfirmed', recovery: 'retained'};
      journal.clear();
      return {panel: 'not_needed', recovery: 'stale_discarded'};
    }
    const result = await runRestorer(entry);
    clearAfter(result.panel);
    return {...result, recovery: 'performed'};
  }

  async function settle(j, primary, workerResult) {
    // Resolve the restoration first: it decides whether anything may be reported as success.
    let restore = workerResult ? restoreInfo(workerResult.restore) : {panel: 'unconfirmed'};
    const entry = journal.read();
    const journaled = !!entry && !entry.invalid && entry.op === j.op;
    if (!journaled && !j.intentSent) {
      // No mutation was ever announced, so Fireflies was not changed by FF Assistant.
      restore = {panel: 'not_needed'};
    } else if (RESTORE_OK.has(restore.panel) || restore.panel === 'user_changed' || restore.panel === 'target_gone') {
      clearAfter(restore.panel);
    } else if (journaled) {
      const recovered = await runRestorer(entry);
      restore = recovered.panel === 'restored' ? {panel: 'restored_by_recovery'} : recovered;
      clearAfter(recovered.panel);
    } else {
      // An intent was acknowledged but its journal entry is missing: cannot prove anything.
      restore = {panel: 'unconfirmed'};
    }
    const effects = effectsInfo(workerResult?.effects);
    const mergedTimingRaw = j.earlyTiming || workerResult?.timing
      ? {...(j.earlyTiming || {}), ...(workerResult?.timing || {})}
      : null;
    const timing = timingInfo(mergedTimingRaw, j.spawnMs);
    const base = {restore, effects, ...(timing ? {timing} : {})};
    // Reader stage codes from the worker (never text), kept for diagnostics of real runs.
    const diagStr = workerResult?.diag ?? j.earlyDiag;
    if (typeof diagStr === 'string' && /^[A-Za-z0-9_:=;,.-]{1,300}$/.test(diagStr)) base.diag = diagStr;
    const rawHint = workerResult?.meetingHint ?? j.earlyMeetingHint;
    if (typeof rawHint === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(rawHint)) base.meetingHint = rawHint;
    if (restore.panel === 'unconfirmed') return {ok: false, code: 'restore_unconfirmed', ...base};
    if (restore.panel === 'user_changed') return {ok: false, code: 'user_changed', ...base};
    if (primary) return {ok: false, code: primary, ...base};
    if (restore.panel === 'target_gone') return {ok: false, code: 'source_changed', ...base};
    if (!workerResult || workerResult.ok !== true) {
      const code = WORKER_CODES.has(workerResult?.code) ? workerResult.code : 'capture_unavailable';
      return {ok: false, code, ...base};
    }
    const hasResultPayload = Object.hasOwn(workerResult, 'clipboardText') ||
      Object.hasOwn(workerResult, 'tokens') ||
      Object.hasOwn(workerResult, 'rows');
    if (!hasResultPayload && j.earlyChecked) {
      if (!j.earlyChecked.ok) return {ok: false, code: j.earlyChecked.code || 'source_unconfirmed', ...base};
      if (!j.observedTarget || j.earlyChecked.sourceId !== j.observedTarget.recordingId) {
        return {ok: false, code: 'source_changed', ...base};
      }
      const notices = [];
      if (effects.clipboard === 'not_restored' || effects.clipboard === 'user_changed') notices.push('clipboard_not_restored');
      if (effects.focus === 'not_restored') notices.push('focus_not_restored');
      return {...j.earlyChecked, capturedAt: j.earlyCapturedAt ?? now(), ...base, notices};
    }
    const frame = {ok: true, sourceId: workerResult.sourceId};
    if (Object.hasOwn(workerResult, 'clipboardText')) frame.clipboardText = workerResult.clipboardText;
    else if (Object.hasOwn(workerResult, 'tokens')) frame.tokens = workerResult.tokens;
    else frame.rows = workerResult.rows;
    const checked = validate(frame);
    if (!checked?.ok) return {ok: false, code: checked?.code || 'source_unconfirmed', ...base};
    // The captured recording must be the one observed before any mutation.
    if (!j.observedTarget || checked.sourceId !== j.observedTarget.recordingId) {
      return {ok: false, code: 'source_changed', ...base};
    }
    const notices = [];
    if (effects.clipboard === 'not_restored' || effects.clipboard === 'user_changed') notices.push('clipboard_not_restored');
    if (effects.focus === 'not_restored') notices.push('focus_not_restored');
    return {...checked, capturedAt: now(), ...base, notices};
  }

  function runCapture(signal, expectedStart, onCaptured, bounds) {
    const boundedTokens = Number.isInteger(bounds?.maxTokens) ? Math.min(4000, Math.max(100, bounds.maxTokens)) : null;
    const boundedChars = Number.isInteger(bounds?.maxChars) ? Math.min(400000, Math.max(4000, bounds.maxChars)) : null;
    return new Promise(resolve => {
      const op = newOp();
      const done = deferred();
      const j = {op, observedTarget: null, intentSent: false, cancelled: false, timedOut: false,
        finished: false, awaiting: false, spawnMs: 0, capturedSeen: false, earlyChecked: null,
        earlyTiming: null, earlyDiag: null, earlyMeetingHint: null, earlyCapturedAt: null, settled: done.promise};
      let graceTimer = null;
      const finish = async (primary, workerResult, startDiag) => {
        if (j.finished) return;
        j.finished = true;
        clearTimeout(hardTimer);
        clearTimeout(graceTimer);
        signal?.removeEventListener('abort', onAbort);
        // Without a final frame the worker state is unknown: end it before any restore.
        if (!workerResult) killWorker();
        const result = await settle(j, primary, workerResult).catch(() => ({
          ok:false,code:'restore_unconfirmed',restore:{panel:'unconfirmed'}
        }));
        if (result.code==='capture_timeout' || result.code==='restore_unconfirmed') killWorker();
        if(!workerResult&&!j.observedTarget&&!j.intentSent&&!j.cancelled&&result.code==='capture_unavailable'&&result.restore?.panel==='not_needed')retryable.add(result);
        if (startDiag) result.diag = startDiag;
        // Only structural UI failures count. Empty speech, pauses and timeouts are not UI changes.
        const structural = !result.ok && ['panel_state_unknown','multiple_controls','source_unconfirmed','no_active_recording'].includes(result.code)
          && (['panel_state_unknown','multiple_controls'].includes(result.code) ||
              /^(?:v2:(?:anchors|panel|stop|region_count)|obs:no_stop_button)(?:[,;]|$)/.test(result.diag||''));
        layoutFailures = structural ? layoutFailures+1 : 0;
        if (layoutFailures>=3) {
          result.diag='layout:suspected;'+(result.diag||result.code).slice(0,260);
          result.code='fireflies_layout_changed';
        }
        if (job === j) job = null;
        if (typeof onTelemetry === 'function') {
          try {
            onTelemetry({
              kind: 'capture',
              ok: Boolean(result?.ok),
              code: result?.code ?? null,
              diag: result?.diag ?? null,
              timing: result?.timing ?? null,
              meta: workerResult?.meta ?? null
            });
          } catch { /* diagnostics must never fail capture */ }
        }
        done.resolve();
        resolve(result);
      };
      const reply = cmd => {
        j.awaiting = false;
        if (!send({cmd, op})) finish(j.cancelled ? 'cancelled' : 'capture_unavailable');
      };
      const onAbort = () => {
        if (j.finished || j.cancelled) return;
        j.cancelled = true;
        if (j.awaiting) reply('abort');
        // Give the worker a bounded chance to restore by itself, then take over.
        graceTimer = setTimeout(() => finish('cancelled'), graceMs);
      };
      const hardTimer = setTimeout(() => { j.timedOut = true; finish('capture_timeout'); }, timeoutMs);
      j.cancel = onAbort;
      j.onLost = () => finish(j.cancelled ? 'cancelled' : j.timedOut ? 'capture_timeout' : 'capture_unavailable');
      j.onProtocolError = () => finish('capture_unavailable');
      j.onMessage = msg => {
        if (j.finished) return;
        if (msg.ev === 'observed') {
          const seen = state(msg.state);
          if (!validTarget(msg.target) || !seen) return j.onProtocolError();
          if (expectedStart) {
            const code = !sameTarget(msg.target, expectedStart.target) ? 'source_changed' :
              seen.panel !== expectedStart.panel || seen.tab !== expectedStart.tab ? 'trial_start_unconfirmed' : null;
            if (code) return finish(code, undefined, `start:panel=${seen.panel},tab=${seen.tab}`);
          }
          j.observedTarget = {pid: msg.target.pid, windowId: msg.target.windowId, recordingId: msg.target.recordingId};
        } else if (msg.ev === 'intent') {
          const before = state(msg.before), expect = state(msg.expect);
          if (!ACTIONS.has(msg.action) || !before || !expect ||
              !j.observedTarget || !sameTarget(msg.target, j.observedTarget)) return j.onProtocolError();
          j.awaiting = true;
          if (j.cancelled || j.timedOut || stopping) return reply('abort');
          try {
            journal.record({op, target: j.observedTarget, before, expect, action: msg.action});
          } catch { j.journalFailed = true; return reply('abort'); }
          j.intentSent = true;
          reply('proceed');
        } else if (msg.ev === 'mutated') {
          const after = state(msg.state);
          if (after) { try { journal.confirm({op, expect: after}); } catch { /* the intent entry remains */ } }
        } else if (msg.ev === 'checkpoint') {
          j.awaiting = true;
          reply(j.cancelled || j.timedOut || stopping ? 'abort' : 'proceed');
        } else if (msg.ev === 'captured') {
          if (j.capturedSeen || j.cancelled || j.timedOut || stopping || j.journalFailed || !j.observedTarget) return;
          j.capturedSeen = true;
          if (typeof msg.diag === 'string' && /^[A-Za-z0-9_:=;,.-]{1,300}$/.test(msg.diag)) j.earlyDiag = msg.diag;
          if (typeof msg.meetingHint === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(msg.meetingHint)) j.earlyMeetingHint = msg.meetingHint;
          j.earlyTiming = timingInfo(msg.timing, j.spawnMs);
          const frame = {ok: true, sourceId: msg.sourceId};
          if (Object.hasOwn(msg, 'clipboardText')) frame.clipboardText = msg.clipboardText;
          else if (Object.hasOwn(msg, 'tokens')) frame.tokens = msg.tokens;
          else frame.rows = msg.rows;
          const checked = validate(frame);
          if (!checked?.ok || checked.sourceId !== j.observedTarget.recordingId) {
            j.earlyChecked = !checked?.ok
              ? {ok: false, code: checked?.code || 'source_unconfirmed'}
              : {ok: false, code: 'source_changed'};
            return;
          }
          j.earlyChecked = checked;
          j.earlyCapturedAt = now();
          if (typeof onCaptured === 'function') {
            try {
              onCaptured({
                ...checked,
                capturedAt: j.earlyCapturedAt,
                ...(j.earlyTiming ? {timing: j.earlyTiming} : {}),
                ...(j.earlyDiag ? {diag: j.earlyDiag} : {}),
                ...(j.earlyMeetingHint ? {meetingHint: j.earlyMeetingHint} : {}),
                notices: []
              });
            } catch { /* host callback error must never interrupt worker restoration */ }
          }
        } else if (msg.ev === 'result') {
          finish(j.cancelled ? 'cancelled' : j.journalFailed ? 'journal_unavailable' :
            msg.code === 'capture_timeout' ? 'capture_timeout' : null, msg);
        }
      };
      job = j;
      signal?.addEventListener('abort', onAbort, {once: true});
      try {
        if (!child) {
          const spawnStarted = performance.now();
          startWorker();
          j.spawnMs = performance.now() - spawnStarted;
        }
        const reqFrame = {
          cmd: 'capture',
          op,
          budgetMs: timeoutMs - graceMs,
          clipboard: allowClipboard ? 'text-only' : 'never',
          ...(typeof onCaptured === 'function' ? {pipeline: true} : {}),
          ...(boundedTokens !== null ? {maxTokens: boundedTokens} : {}),
          ...(boundedChars !== null ? {maxChars: boundedChars} : {})
        };
        if (!send(reqFrame)) {
          finish('capture_unavailable');
        }
      } catch { finish('capture_unavailable'); }
      if (signal?.aborted) onAbort();
    });
  }

  function runVerify(sourceId, signal) {
    return new Promise(resolve => {
      const op = newOp();
      const done = deferred();
      const j = {op, finished: false, settled: done.promise};
      const finish = result => {
        if (j.finished) return;
        j.finished = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (job === j) job = null;
        if (typeof onTelemetry === 'function') {
          try {
            onTelemetry({ kind: 'verify', ok: Boolean(result?.ok), code: result?.code ?? null });
          } catch { /* diagnostics must never fail verify */ }
        }
        done.resolve();
        resolve(result);
      };
      // Verification never changes Fireflies, so ending the worker is always safe.
      const onAbort = () => { killWorker(); finish({ok: false, code: 'cancelled'}); };
      const timer = setTimeout(() => { killWorker(); finish({ok: false, code: 'capture_timeout'}); }, verifyTimeoutMs);
      j.cancel = onAbort;
      j.onLost = () => finish({ok: false, code: 'capture_unavailable'});
      j.onProtocolError = () => { killWorker(); finish({ok: false, code: 'capture_unavailable'}); };
      j.onMessage = msg => {
        if (msg.ev !== 'verified') return;
        if (msg.ok === true) finish({ok: true});
        else finish({ok: false, code: WORKER_CODES.has(msg.code) ? msg.code : 'source_changed'});
      };
      job = j;
      signal?.addEventListener('abort', onAbort, {once: true});
      try {
        if (!child) startWorker();
        const matchLast = Boolean(sourceId && lastVerifiedCaptureMeta && lastVerifiedCaptureMeta.sourceId === sourceId);
        const verifyFrame = {
          cmd: 'verify',
          op,
          sourceId,
          ...(matchLast && lastVerifiedCaptureMeta.isV2 ? {allowDockedV2: true} : {}),
          ...(matchLast && lastVerifiedCaptureMeta.meetingHint ? {meetingHint: lastVerifiedCaptureMeta.meetingHint} : {})
        };
        if (!send(verifyFrame)) finish({ok: false, code: 'capture_unavailable'});
      } catch { finish({ok: false, code: 'capture_unavailable'}); }
    });
  }

  function runSimpleWorkerCmd({cmd, expectEv, signal = null, timeoutMs = 8000, failCode = 'open_failed', timeoutCode = 'open_timeout', telemetryKind = null}) {
    return new Promise(resolve => {
      const op = newOp();
      const done = deferred();
      const started = performance.now();
      const wasWarm = Boolean(child);
      const j = {op, finished: false, settled: done.promise};
      const finish = (result, meta = null) => {
        if (j.finished) return;
        j.finished = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (job === j) job = null;
        if (telemetryKind && typeof onTelemetry === 'function') {
          try {
            onTelemetry({
              kind: telemetryKind,
              ok: Boolean(result?.ok),
              code: result?.code ?? null,
              timing: {
                [telemetryKind==='hide_sidebar'?'hide_ms':'open_live_ms']: Math.round((performance.now() - started) * 100) / 100,
                warm: wasWarm,
                single_worker: true
              },
              ...(meta ? {meta} : {})
            });
          } catch {}
        }
        done.resolve();
        resolve(result);
      };
      const onAbort = () => { killWorker(); finish({ok: false, code: 'cancelled'}); };
      const timer = setTimeout(() => { killWorker(); finish({ok: false, code: timeoutCode}); }, Math.max(1000, timeoutMs));
      j.cancel = onAbort;
      j.onLost = () => finish({ok: false, code: failCode});
      j.onProtocolError = () => { killWorker(); finish({ok: false, code: failCode}); };
      j.onMessage = msg => {
        if (msg.ev !== expectEv) return;
        const cleanCode = typeof msg.code === 'string' && /^[a-z0-9_]+$/.test(msg.code) ? msg.code : null;
        finish({ok: msg.ok === true, code: msg.ok === true ? null : (cleanCode || failCode)}, msg.meta ?? null);
      };
      job = j;
      signal?.addEventListener('abort', onAbort, {once: true});
      try {
        if (!child) startWorker();
        if (!send({cmd, op})) finish({ok: false, code: failCode});
      } catch { finish({ok: false, code: failCode}); }
      if (signal?.aborted) onAbort();
    });
  }

  async function waitForMinimize(signal) {
    while (activeMinimize && !stopping) {
      if (signal?.aborted) return {ok: false, code: 'cancelled'};
      const current = activeMinimize;
      if (signal) {
        let onAbort;
        const aborted = new Promise(resolve => {
          onAbort = () => resolve('aborted');
          signal.addEventListener('abort', onAbort, {once: true});
        });
        const outcome = await Promise.race([current.then(() => 'done', () => 'done'), aborted]);
        signal.removeEventListener('abort', onAbort);
        if (outcome === 'aborted' || signal.aborted) return {ok: false, code: 'cancelled'};
      } else {
        await current.catch(() => {});
      }
    }
    return null;
  }

  return {
    get busy() { return busy; },
    /** Capture once; the lock covers restoration. Trials may pin the state/target before any intent. */
    coolingDown: () => Boolean(onRetry) && !breaker.ready(),
    resetCircuit(){breaker.reset()},
    async capture({signal, expectedStart, onCaptured, maxTokens, maxChars} = {}) {
      if (signal?.aborted) return {ok: false, code: 'cancelled'};
      if (activeMinimize && !stopping) {
        const waited = await waitForMinimize(signal);
        if (waited) return waited;
      }
      if (busy || stopping) return {ok: false, code: 'busy'};
      if (expectedStart && (!validTarget(expectedStart.target) || !state(expectedStart))) {
        return {ok: false, code: 'trial_start_unconfirmed'};
      }
      busy = true;
      try {
        lastVerifiedCaptureMeta=null;
        const pre = await recoverJournal().catch(()=>({panel:'unconfirmed'}));
        if (pre.panel === 'unconfirmed') return {ok: false, code: 'restore_unconfirmed', restore: {panel: 'unconfirmed'}, previous: true};
        if (signal?.aborted) return {ok: false, code: 'cancelled'};
        if(onRetry&&!breaker.ready())return {ok:false,code:'capture_unavailable',diag:'worker:cooldown'};
        let result=await runCapture(signal,expectedStart,onCaptured,{maxTokens,maxChars});
        if(onRetry&&!expectedStart&&retryable.has(result)&&!signal?.aborted&&!stopping){
          await delayRetry(100,null,{signal:signal??undefined}).catch(()=>{});
          if(signal?.aborted||stopping)return {ok:false,code:'cancelled'};
          result=await runCapture(signal,expectedStart,onCaptured,{maxTokens,maxChars});
          try{onRetry(result.ok===true)}catch{}
        }
        if(onRetry)breaker.finish(result);
        if (result.ok) {
          idleFailures=0;
          lastVerifiedCaptureMeta = {
            sourceId: result.sourceId || null,
            isV2: result.timing?.reader === 'v2',
            meetingHint: typeof result.meetingHint === 'string' ? result.meetingHint : ''
          };
        }
        if (pre.recovery === 'performed' && result.ok) result.notices = [...(result.notices || []), 'previous_state_recovered'];
        return result;
      } finally {
        busy = false;
      }
    },
    /** Observe only: confirm that the same recording is still active. No UI changes. */
    async verify({signal, sourceId} = {}) {
      if (signal?.aborted) return {ok: false, code: 'cancelled'};
      if (activeMinimize && !stopping) {
        const waited = await waitForMinimize(signal);
        if (waited) return waited;
      }
      if (busy || stopping) return {ok: false, code: 'busy'};
      if (typeof sourceId !== 'string' || !ID.test(sourceId)) return {ok: false, code: 'source_unconfirmed'};
      busy = true;
      try { return await runVerify(sourceId, signal); } finally { busy = false; }
    },
    /** Explicit manual-only open of a docked Fireflies live surface inside the same warm STA worker. */
    async openLive({signal = null, timeoutMs = 8000} = {}) {
      if (signal?.aborted) return {ok: false, code: 'cancelled'};
      if (activeMinimize && !stopping) {
        const waited = await waitForMinimize(signal);
        if (waited) return waited;
      }
      if (busy || stopping) return {ok: false, code: 'busy'};
      busy = true;
      try {
        return await runSimpleWorkerCmd({
          cmd: 'open_live',
          expectEv: 'opened',
          signal,
          timeoutMs,
          failCode: 'open_failed',
          timeoutCode: 'open_timeout',
          telemetryKind: 'open_live'
        });
      } finally {
        busy = false;
      }
    },
    /** Push auto-opened Fireflies window behind user windows inside the same warm STA worker. */
    async minimizeLive({timeoutMs = 3500} = {}) {
      if (activeMinimize && !stopping) return activeMinimize;
      if (busy || stopping) return {ok: false, code: 'busy'};
      busy = true;
      const run = (async () => {
        try {
          return await runSimpleWorkerCmd({
            cmd: 'minimize_live', telemetryKind:'hide_sidebar',
            expectEv: 'minimized',
            timeoutMs,
            failCode: 'minimize_failed',
            timeoutCode: 'minimize_timeout'
          });
        } finally {
          busy = false;
          if (activeMinimize === run) activeMinimize = null;
        }
      })();
      activeMinimize = run;
      return run;
    },
    /** Run journal recovery explicitly, e.g. at application start. */
    async recover() {
      if (busy) return {panel: 'unconfirmed', recovery: 'busy'};
      busy = true;
      try { return await recoverJournal(); } finally { busy = false; }
    },
    /** Pre-warm the resident UIA worker process without touching Fireflies UI or WAL. */
    warmUp() {
      keepWarm=true;
      if (stopping || child || busy) return false;
      try {
        startWorker();
        if (send({cmd: 'ping', op: newOp()})) return true;
      } catch {}
      killWorker();
      repairIdle();
      return false;
    },
    /** Stop: cancel a running operation, wait for its restoration (bounded), end the worker. */
    async stop() {
      stopping = true;
      keepWarm=false;clearTimeout(idleRepair);
      const j = job;
      if (j && !j.finished && typeof j.cancel === 'function') {
        j.cancel();
        await j.settled;
      }
      send({cmd: 'exit'});
      killWorker();
    }
  };
}
