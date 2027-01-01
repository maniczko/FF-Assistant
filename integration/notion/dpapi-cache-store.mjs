/**
 * N-DOC-05: Local Windows DPAPI-encrypted Notion index cache store.
 * - Zero plaintext notes ever written to disk (ProtectedData::Protect, CurrentUser scope).
 * - Scoped by token+config SHA-256 fingerprint so token/config changes automatically invalidate cache.
 * - Immediately deleted on clear(), 401/403, or token removal.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const CACHE_SCHEMA_VERSION = 1;
const MAX_CACHE_BYTES = 16 * 1024 * 1024;

function makeFingerprint(token = '', config = null) {
  return createHash('sha256')
    .update(String(token || ''))
    .update('|')
    .update(JSON.stringify(config || {}))
    .digest('hex');
}

function runPsDpapi(script, stdinText = '', timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { timeout: timeoutMs, maxBuffer: MAX_CACHE_BYTES, windowsHide: true },
      (err, stdout) => {
        if (err) reject(err);
        else resolve(String(stdout || ''));
      }
    );
    if (child.stdin) {
      child.stdin.end(stdinText, 'utf8');
    }
  });
}

export function createDpapiNotionCacheStore({ filePath, platform = process.platform, codec = null } = {}) {
  const path = typeof filePath === 'string' ? filePath.trim() : '';
  const enabled = Boolean(path) && (codec !== null || platform === 'win32');

  async function load({ token = '', config = null } = {}) {
    if (!enabled) return null;
    if (!codec && !existsSync(path)) return null;
    try {
      let jsonText = '';
      if (codec && typeof codec.read === 'function') {
        jsonText = await codec.read(path);
      } else {
        const ps = [
          'Add-Type -AssemblyName System.Security',
          `$p = $env:FF_DPAPI_CACHE_PATH`,
          'if (-not [IO.File]::Exists($p)) { exit 0 }',
          '$enc = [IO.File]::ReadAllBytes($p)',
          '$dec = [System.Security.Cryptography.ProtectedData]::Unprotect($enc, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
          '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
          '[Console]::Out.Write([Text.Encoding]::UTF8.GetString($dec))'
        ].join('; ');
        const childRes = await new Promise((resolve, reject) => {
          execFile(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
            { timeout: 8000, maxBuffer: MAX_CACHE_BYTES, windowsHide: true, env: { ...process.env, FF_DPAPI_CACHE_PATH: path } },
            (err, stdout) => (err ? reject(err) : resolve(String(stdout || '')))
          );
        });
        jsonText = childRes;
      }
      if (!jsonText || !jsonText.trim()) return null;
      const parsed = JSON.parse(jsonText);
      if (!parsed || parsed.schemaVersion !== CACHE_SCHEMA_VERSION) return null;
      if (parsed.fingerprint !== makeFingerprint(token, config)) return null;
      if (!Array.isArray(parsed.notes)) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  async function save(snapshot, { token = '', config = null } = {}) {
    if (!enabled || !snapshot || !Array.isArray(snapshot.notes)) return false;
    try {
      const dir = dirname(path);
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      const envelope = JSON.stringify({
        schemaVersion: CACHE_SCHEMA_VERSION,
        savedAt: new Date().toISOString(),
        fingerprint: makeFingerprint(token, config),
        ...snapshot
      });
      if (Buffer.byteLength(envelope, 'utf8') > MAX_CACHE_BYTES) return false;
      if (codec && typeof codec.write === 'function') {
        await codec.write(path, envelope);
        return true;
      }
      const tmpPath = `${path}.${randomBytes(6).toString('hex')}.tmp`;
      const ps = [
        'Add-Type -AssemblyName System.Security',
        '$raw = [Console]::In.ReadToEnd()',
        '$bytes = [Text.Encoding]::UTF8.GetBytes($raw)',
        '$enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
        '[Array]::Clear($bytes, 0, $bytes.Length)',
        '[IO.File]::WriteAllBytes($env:FF_DPAPI_CACHE_TMP, $enc)',
        'if ([IO.File]::Exists($env:FF_DPAPI_CACHE_PATH)) { [IO.File]::Replace($env:FF_DPAPI_CACHE_TMP, $env:FF_DPAPI_CACHE_PATH, $null) } else { [IO.File]::Move($env:FF_DPAPI_CACHE_TMP, $env:FF_DPAPI_CACHE_PATH) }'
      ].join('; ');
      await new Promise((resolve, reject) => {
        const child = execFile(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
          { timeout: 10000, maxBuffer: 1024 * 1024, windowsHide: true, env: { ...process.env, FF_DPAPI_CACHE_PATH: path, FF_DPAPI_CACHE_TMP: tmpPath } },
          err => (err ? reject(err) : resolve())
        );
        if (child.stdin) child.stdin.end(envelope, 'utf8');
      });
      return true;
    } catch {
      return false;
    }
  }

  function clear() {
    if (!path) return;
    try {
      if (codec && typeof codec.clear === 'function') {
        codec.clear(path);
      } else if (existsSync(path)) {
        unlinkSync(path);
      }
    } catch {}
  }

  return Object.freeze({ enabled, filePath: path, load, save, clear });
}
