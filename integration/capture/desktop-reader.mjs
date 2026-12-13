/** Windows wiring for the recoverable Fireflies desktop reader. No network, no secrets. */
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {createCaptureJournal, defaultJournalPath} from './capture-journal.mjs';
import {createRecoverableReader} from './recoverable-reader.mjs';
import {validateDesktopCapture} from './windows-text-reader.mjs';

const worker = fileURLToPath(new URL('../../scripts/FirefliesCaptureWorker.ps1', import.meta.url));
const restorer = fileURLToPath(new URL('../../scripts/Restore-FirefliesState.ps1', import.meta.url));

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
  return createRecoverableReader({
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
}
