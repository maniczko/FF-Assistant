/** Windows wiring for the recoverable Fireflies desktop reader. No network, no secrets. */
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {createCaptureJournal, defaultJournalPath} from './capture-journal.mjs';
import {createRecoverableReader} from './recoverable-reader.mjs';
import {validateDesktopCapture} from './windows-text-reader.mjs';

const worker = fileURLToPath(new URL('../../scripts/FirefliesCaptureWorker.ps1', import.meta.url));
const restorer = fileURLToPath(new URL('../../scripts/Restore-FirefliesState.ps1', import.meta.url));
const openSurfaceScript = fileURLToPath(new URL('../../scripts/Open-FirefliesLiveSurface.ps1', import.meta.url));

/** Child processes never receive OpenAI, Fireflies, or Notion credentials. */
export function workerEnvironment(env = process.env) {
  const copy = {...env};
  for (const key of Object.keys(copy)) {
    if (/^(?:openai_|fireflies_|notion_|ff_live_|node_options$)/i.test(key)) delete copy[key];
  }
  return copy;
}

export function createDesktopReader({env = process.env, spawnProcess = spawn, preserveUnrestored = false} = {}) {
  const executable = join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const childEnv = workerEnvironment(env);
  const launch = file => spawnProcess(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-File', file],
    {env: childEnv, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']});
  const recoverable = createRecoverableReader({
    spawnWorker: () => launch(worker),
    spawnRestorer: () => launch(restorer),
    journal: createCaptureJournal({path: defaultJournalPath(env)}), preserveUnrestored,
    validate: data => validateDesktopCapture(data, { maxChars: 12000 }),
    // Off by default: the plain-text clipboard fallback must be enabled explicitly.
    allowClipboard: env.FF_P0_TECHNICAL !== '1' && env.FF_CAPTURE_CLIPBOARD_FALLBACK === '1',
    timeoutMs: 15000,
    graceMs: 3000,
    restoreTimeoutMs: 8000
  });

  function openLiveSurface({signal = null, timeoutMs = 6500} = {}) {
    if (signal?.aborted) return Promise.resolve({ok: false, code: 'cancelled'});
    return new Promise(resolve => {
      let settled = false;
      let stdout = '';
      let timer = null;
      let child = null;
      const done = payload => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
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
      if (signal) signal.addEventListener('abort', onAbort, {once: true});
      timer = setTimeout(() => {
        killChild();
        done({ok: false, code: 'open_timeout'});
      }, Math.max(1000, timeoutMs));
      child.stdout?.on('data', chunk => {
        if (stdout.length < 8192) stdout += String(chunk);
      });
      child.on('error', () => done({ok: false, code: 'open_failed'}));
      child.on('close', exitCode => {
        if (settled) return;
        const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
        const last = lines.at(-1) || '';
        try {
          const parsed = JSON.parse(last);
          if (parsed && typeof parsed === 'object' && typeof parsed.ok === 'boolean') {
            return done({
              ok: parsed.ok,
              code: typeof parsed.code === 'string' && /^[a-z0-9_]+$/.test(parsed.code) ? parsed.code : null
            });
          }
        } catch {}
        done({ok: false, code: 'open_failed'});
      });
    });
  }

  return {...recoverable, openLiveSurface};
}
