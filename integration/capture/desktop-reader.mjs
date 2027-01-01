/** Windows wiring for the recoverable Fireflies desktop reader. No network, no secrets. */
import {createPassiveObserver} from './passive-observer.mjs';
import {spawn} from 'node:child_process';
import {appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';
import {createCaptureJournal, defaultJournalPath} from './capture-journal.mjs';
import {createRecoverableReader} from './recoverable-reader.mjs';
import {validateDesktopCapture} from './windows-text-reader.mjs';

const worker = fileURLToPath(new URL('../../scripts/FirefliesCaptureWorker.ps1', import.meta.url));
const restorer = fileURLToPath(new URL('../../scripts/Restore-FirefliesState.ps1', import.meta.url));
const openSurfaceScript = fileURLToPath(new URL('../../scripts/Open-FirefliesLiveSurface.ps1', import.meta.url));
const MAX_DIAG_LOG_LINES = 200;

/** Child processes never receive OpenAI, Fireflies, or Notion credentials. */
export function workerEnvironment(env = process.env) {
  const copy = {...env};
  for (const key of Object.keys(copy)) {
    if (/^(?:openai_|fireflies_|notion_|ff_live_|node_options$)/i.test(key)) delete copy[key];
  }
  return copy;
}

function sanitizeStderr(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  return raw
    .replace(/[A-Za-z]:\\Users\\[^\\\r\n]+/gi, '<user>')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 400);
}

const ALLOW_CONTROLS = new Set(['Stop_recording','Recording','Resume','Open_Fireflies','Hide_Recording_continues','Show_meeting_controls','Transcript','AskFred','Show_transcript_and_AskFred','Hide_transcript_and_AskFred','Find_in_transcript','Copy','Copy_transcript','Search']);

function sanitizeMeta(meta) {
  if (!meta || typeof meta !== 'object') return null;
  const pidCount = Number.isInteger(meta.pidCount) ? meta.pidCount : null;
  const winCount = Number.isInteger(meta.winCount) ? meta.winCount : null;
  const rawWins = Array.isArray(meta.windows) ? meta.windows.slice(0, 8) : [];
  const windows = rawWins.map(w => {
    const kind = w?.kind === 'Live Assist' || w?.kind === 'Fireflies.ai' ? w.kind : 'other';
    const off = Boolean(w?.off);
    const sz = typeof w?.sz === 'string' && /^\d{1,5}x\d{1,5}$/.test(w.sz) ? w.sz : '';
    const controls = {};
    if (w?.controls && typeof w.controls === 'object') {
      for (const [k, v] of Object.entries(w.controls)) {
        if (ALLOW_CONTROLS.has(k) && (v === 'on' || v === 'offscreen' || v === 'disabled')) {
          controls[k] = v;
        }
      }
    }
    return {kind, off, sz, controls};
  });
  return {pidCount, winCount, windows};
}

export function createDiagWriter(logPath) {
  const path = typeof logPath === 'string' ? logPath.trim() : '';
  if (!path) return () => {};
  let writes = 0;
  return entry => {
    try {
      mkdirSync(dirname(path), {recursive: true});
      const safe = {
        ts: new Date().toISOString(),
        kind: typeof entry?.kind === 'string' ? entry.kind : 'event',
        ok: Boolean(entry?.ok),
        ...(entry?.code ? {code: String(entry.code)} : {}),
        ...(entry?.diag ? {diag: String(entry.diag).slice(0, 300)} : {}),
        ...(entry?.timing && typeof entry.timing === 'object' ? {timing: entry.timing} : {}),
        ...(entry?.meta ? {meta: sanitizeMeta(entry.meta)} : {}),
        ...(entry?.stderr ? {stderr: sanitizeStderr(entry.stderr)} : {})
      };
      appendFileSync(path, JSON.stringify(safe) + '\n', 'utf8');
      writes++;
      let shouldTrim = writes % 25 === 0;
      if (!shouldTrim && (writes === 1 || writes % 10 === 0)) {
        try { shouldTrim = statSync(path).size > 196608; } catch {}
      }
      if (shouldTrim) {
        const lines = readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean);
        if (lines.length > MAX_DIAG_LOG_LINES) {
          writeFileSync(path, lines.slice(-MAX_DIAG_LOG_LINES).join('\n') + '\n', 'utf8');
        }
      }
    } catch { /* logging must never interrupt capture */ }
  };
}

export function createDesktopReader({env = process.env, spawnProcess = spawn, preserveUnrestored = false, onRetry=null, onPassiveStatus=null, enablePassiveObserver=false} = {}) {
  const executable = join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const childEnv = workerEnvironment(env);
  const writeDiag = createDiagWriter(env.FF_CAPTURE_DIAG_LOG);
  let lastWorkerStderr = '';
  const attachStderr = (p, onText) => {
    try {
      p?.stderr?.on?.('data', chunk => {
        const s = String(chunk);
        onText(s);
      });
    } catch {}
  };
  const processes=new Set();
  const launch = (file, extraArgs = []) => {
    const p = spawnProcess(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-File', file, ...extraArgs],
      {env: childEnv, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']});
    if(Number.isInteger(p.pid)&&p.pid>0){
      processes.add(p.pid);
      p.once('close',()=>processes.delete(p.pid));
    }
    return p;
  };
  const recoverable = createRecoverableReader({
    onRetry,
    spawnWorker: () => {
      lastWorkerStderr = '';
      const p = launch(worker);
      attachStderr(p, chunk => {
        if (lastWorkerStderr.length < 1024) lastWorkerStderr += String(chunk).slice(0,1024-lastWorkerStderr.length);
      });
      return p;
    },
    spawnRestorer: () => launch(restorer),
    journal: createCaptureJournal({path: defaultJournalPath(env)}), preserveUnrestored,
    validate: data => validateDesktopCapture(data, { maxChars: 12000 }),
    // Off by default: the plain-text clipboard fallback must be enabled explicitly.
    allowClipboard: env.FF_P0_TECHNICAL !== '1' && env.FF_CAPTURE_CLIPBOARD_FALLBACK === '1',
    timeoutMs: 15000,
    graceMs: 3000,
    restoreTimeoutMs: 8000,
    onTelemetry: info => {
      if (info?.kind === 'verify' && info?.ok) return;
      writeDiag({
        ...info,
        ...(!info?.ok && lastWorkerStderr ? {stderr: lastWorkerStderr} : {})
      });
    }
  });

  const useSingleWorkerOpen = (spawnProcess === spawn && process.platform === 'win32');

  function openLiveSurface({signal = null, timeoutMs = 8000} = {}) {
    if (signal?.aborted) return Promise.resolve({ok: false, code: 'cancelled'});
    if (useSingleWorkerOpen && typeof recoverable.openLive === 'function') {
      return recoverable.openLive({signal, timeoutMs});
    }
    const started = performance.now();
    return new Promise(resolve => {
      let settled = false;
      let stdout = '';
      let stderr = '';
      let timer = null;
      let child = null;
      const done = (payload, meta = null) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        writeDiag({
          kind: 'open_live',
          ok: Boolean(payload?.ok),
          code: payload?.code ?? null,
          timing: {open_live_ms: Math.round((performance.now() - started) * 100) / 100},
          meta,
          stderr: payload?.ok ? '' : stderr
        });
        resolve(payload);
      };
      const killChild = () => {
        try { child?.kill?.(); } catch {}
      };
      const onAbort = () => {
        killChild();
        done({ok: false, code: 'cancelled'});
      };
      try {
        child = launch(openSurfaceScript);
      } catch {
        return done({ok: false, code: 'open_failed'});
      }
      if (!child) return done({ok: false, code: 'open_failed'});
      attachStderr(child, chunk => {
        if (stderr.length < 1024) stderr += String(chunk).slice(0,1024-stderr.length);
      });
      if (signal) signal.addEventListener('abort', onAbort, {once: true});
      timer = setTimeout(() => {
        killChild();
        done({ok: false, code: 'open_timeout'});
      }, Math.max(1000, timeoutMs));
      child.stdout?.on('data', chunk => {
        if (stdout.length < 8192) stdout += String(chunk).slice(0,8192-stdout.length);
      });
      child.on('error', () => done({ok: false, code: 'open_failed'}));
      child.on('close', () => {
        if (settled) return;
        const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
        const last = lines.at(-1) || '';
        try {
          const parsed = JSON.parse(last);
          if (parsed && typeof parsed === 'object' && typeof parsed.ok === 'boolean') {
            return done({
              ok: parsed.ok,
              code: typeof parsed.code === 'string' && /^[a-z0-9_]+$/.test(parsed.code) ? parsed.code : null
            }, parsed.meta ?? null);
          }
        } catch {}
        done({ok: false, code: 'open_failed'});
      });
    });
  }

  const methodStats=new Map();
  const observer=(useSingleWorkerOpen || enablePassiveObserver) && typeof onPassiveStatus==='function' &&
    env.FF_CAPTURE_PASSIVE!=='0' && env.FF_P0_TECHNICAL!=='1' ? createPassiveObserver({
      launch:()=>launch(fileURLToPath(new URL('../../scripts/FirefliesPassive.ps1',import.meta.url))),
      idle:()=>!recoverable.busy,
      status:state=>onPassiveStatus(state)
    }):null;

  function minimizeLiveSurface() {
    if (useSingleWorkerOpen && typeof recoverable.minimizeLive === 'function') {
      return recoverable.minimizeLive();
    }
    return Promise.resolve({ok: false, code: 'daemon_not_ready'});
  }

  return {
    ...recoverable,
    isHung:()=>observer?.isHung()??false,
    childIds:()=>[...processes],
    resetPassive(){methodStats.clear();observer?.stop()},
    async readPassive(signal){return observer&&!recoverable.busy?observer.fresh(signal):null},
    async takePassive(signal,commandId){
      if(!observer||signal?.aborted||recoverable.busy)return null;
      const stats=methodStats.get(commandId)??{n:0,misses:0,ms:0,skipUntil:0,penalty:0};
      if(stats.skipUntil>Date.now())return null;
      const start=performance.now();
      const sample=await (commandId==='translate-fr'?observer.takePanel(signal):observer.firstOrCached(signal));
      // Never turn a source change, cancellation or other explicit refusal into an active read.
      if(signal?.aborted||sample?.ok===false)return sample;
      stats.n++;stats.ms+=performance.now()-start;
      if(!sample)stats.misses++;else stats.penalty=0;
      if(stats.n>=6){
        const slow=stats.ms/stats.n>250;
        const unreliable=stats.misses>=5;
        // Skip slow, repeatedly empty passive probes only. Try the passive path
        // again after a bounded cooldown, and restore normal cadence on success.
        stats.penalty=slow&&unreliable?Math.min(3,stats.penalty+1):0;
        stats.skipUntil=stats.penalty?Date.now()+5000*2**stats.penalty:0;
        stats.n=stats.misses=stats.ms=0;
      }
      if(!methodStats.has(commandId)&&methodStats.size>=128)methodStats.delete(methodStats.keys().next().value);
      methodStats.set(commandId,stats);
      return sample;
    },
    verify(options={}){
      if(String(options.sourceId).startsWith('passive:')){
        return observer?.verify(options)??Promise.resolve({ok:false,code:'source_changed'});
      }
      return recoverable.verify(options);
    },
    get busy() { return recoverable.busy; },
    warmUp() {
      observer?.warmUp();
      return typeof recoverable.warmUp === 'function' ? recoverable.warmUp() : true;
    },
    async stop() {
      observer?.stop();
      return await recoverable.stop();
    },
    openLiveSurface,
    minimizeLiveSurface,
    writeDiag
  };
}
