/** Windows wiring for the recoverable Fireflies desktop reader. No network, no secrets. */
import {spawn} from 'node:child_process';
import {appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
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

export function createDesktopReader({env = process.env, spawnProcess = spawn, preserveUnrestored = false} = {}) {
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
  const launch = (file, extraArgs = []) => {
    const p = spawnProcess(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-File', file, ...extraArgs],
      {env: childEnv, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']});
    return p;
  };
  const recoverable = createRecoverableReader({
    spawnWorker: () => {
      lastWorkerStderr = '';
      const p = launch(worker);
      attachStderr(p, chunk => {
        if (lastWorkerStderr.length < 1024) lastWorkerStderr += chunk;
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

  let warmOpenChild = null;
  let warmOpenRl = null;
  let warmOpenReady = false;
  let warmOpenPending = null;
  let warmOpenStderr = '';

  function stopOpenDaemon() {
    const pending = warmOpenPending;
    warmOpenPending = null;
    warmOpenReady = false;
    try { warmOpenRl?.close?.(); } catch {}
    warmOpenRl = null;
    if (warmOpenChild) {
      try { warmOpenChild.stdin?.write?.('{"cmd":"exit"}\n'); } catch {}
      try { warmOpenChild.kill?.(); } catch {}
      warmOpenChild = null;
    }
    if (pending) pending({ok: false, code: 'open_failed'}, null);
  }

  function startOpenDaemon() {
    if (warmOpenChild || spawnProcess !== spawn || process.platform !== 'win32') return false;
    try {
      warmOpenStderr = '';
      const child = launch(openSurfaceScript, ['-Daemon']);
      if (!child?.stdin || !child?.stdout) return false;
      warmOpenChild = child;
      attachStderr(child, chunk => {
        if (warmOpenStderr.length < 1024) warmOpenStderr += chunk;
      });
      warmOpenRl = createInterface({input: child.stdout});
      warmOpenRl.on('line', line => {
        let parsed;
        try { parsed = JSON.parse(line); } catch { return; }
        if (parsed?.ev === 'ready') {
          warmOpenReady = true;
          return;
        }
        if (warmOpenPending && parsed && typeof parsed.ok === 'boolean') {
          const cb = warmOpenPending;
          warmOpenPending = null;
          cb({
            ok: parsed.ok,
            code: typeof parsed.code === 'string' && /^[a-z0-9_]+$/.test(parsed.code) ? parsed.code : null
          }, parsed.meta ?? null);
        }
      });
      child.on('exit', () => {
        if (warmOpenChild === child) stopOpenDaemon();
      });
      child.on('error', () => {
        if (warmOpenChild === child) stopOpenDaemon();
      });
      child.stdin?.on?.('error', () => {});
      return true;
    } catch {
      stopOpenDaemon();
      return false;
    }
  }

  function openLiveSurface({signal = null, timeoutMs = 8000} = {}) {
    if (signal?.aborted) return Promise.resolve({ok: false, code: 'cancelled'});
    const started = performance.now();
    if (warmOpenChild && warmOpenReady && !warmOpenPending && warmOpenChild.stdin) {
      return new Promise(resolve => {
        let settled = false;
        let timer = null;
        const done = (payload, meta = null) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          if (signal) signal.removeEventListener('abort', onAbort);
          writeDiag({
            kind: 'open_live',
            ok: Boolean(payload?.ok),
            code: payload?.code ?? null,
            timing: {open_live_ms: Math.round((performance.now() - started) * 100) / 100, warm: true},
            meta,
            stderr: payload?.ok ? '' : warmOpenStderr
          });
          resolve(payload);
        };
        const onAbort = () => {
          stopOpenDaemon();
          startOpenDaemon();
          done({ok: false, code: 'cancelled'});
        };
        if (signal) signal.addEventListener('abort', onAbort, {once: true});
        timer = setTimeout(() => {
          stopOpenDaemon();
          startOpenDaemon();
          done({ok: false, code: 'open_timeout'});
        }, Math.max(1000, timeoutMs));
        warmOpenPending = (payload, meta) => done(payload, meta);
        try {
          warmOpenStderr = '';
          warmOpenChild.stdin.write('{"cmd":"open"}\n');
        } catch {
          stopOpenDaemon();
          done({ok: false, code: 'open_failed'});
        }
      });
    }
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
        if (stderr.length < 1024) stderr += chunk;
      });
      if (signal) signal.addEventListener('abort', onAbort, {once: true});
      timer = setTimeout(() => {
        killChild();
        done({ok: false, code: 'open_timeout'});
      }, Math.max(1000, timeoutMs));
      child.stdout?.on('data', chunk => {
        if (stdout.length < 8192) stdout += String(chunk);
      });
      child.on('error', () => done({ok: false, code: 'open_failed'}));
      child.on('close', () => {
        if (settled) return;
        const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
        const last = lines.at(-1) || '';
        try {
          const parsed = JSON.parse(last);
          if (parsed && typeof parsed === 'object' && typeof parsed.ok === 'boolean') {
            if (!warmOpenChild && spawnProcess === spawn) startOpenDaemon();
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

  function minimizeLiveSurface() {
    if (warmOpenChild && warmOpenReady && !warmOpenPending && warmOpenChild.stdin) {
      return new Promise(resolve => {
        let settled = false;
        const finish = payload => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(payload);
        };
        const timer = setTimeout(() => {
          if (warmOpenPending === finish) warmOpenPending = null;
          finish({ok: false, code: 'minimize_timeout'});
        }, 1500);
        warmOpenPending = finish;
        try {
          warmOpenChild.stdin.write('{"cmd":"minimize"}\n');
        } catch {
          if (warmOpenPending === finish) warmOpenPending = null;
          finish({ok: false, code: 'minimize_failed'});
        }
      });
    }
    return Promise.resolve({ok: false, code: 'daemon_not_ready'});
  }

  return {
    ...recoverable,
    warmUp() {
      startOpenDaemon();
      return typeof recoverable.warmUp === 'function' ? recoverable.warmUp() : true;
    },
    async stop() {
      stopOpenDaemon();
      return await recoverable.stop();
    },
    openLiveSurface,
    minimizeLiveSurface,
    writeDiag
  };
}
