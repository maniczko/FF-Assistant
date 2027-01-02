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
import { gzipSync, gunzipSync } from 'node:zlib';

const CACHE_SCHEMA_VERSION = 1;
const MAX_RAW_JSON_BYTES = 64 * 1024 * 1024;
const MAX_COMPRESSED_BYTES = 16 * 1024 * 1024;
const MAX_PS_BUFFER = 32 * 1024 * 1024;

export function encodeCachePayload(jsonText) {
  const raw = Buffer.from(String(jsonText || ''), 'utf8');
  if (raw.length > MAX_RAW_JSON_BYTES) return null;
  const gz = gzipSync(raw, { level: 6 });
  if (gz.length > MAX_COMPRESSED_BYTES) return null;
  return gz;
}

export function decodeCachePayload(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return '';
  // Backward compatible: detect gzip magic bytes (0x1f 0x8b) vs legacy uncompressed UTF-8 JSON
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    return gunzipSync(buf).toString('utf8');
  }
  return buf.toString('utf8');
}

function makeFingerprint(token = '', config = null) {
  return createHash('sha256')
    .update(String(token || ''))
    .update('|')
    .update(JSON.stringify(config || {}))
    .digest('hex');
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
        const raw = await codec.read(path);
        jsonText = Buffer.isBuffer(raw) ? decodeCachePayload(raw) : String(raw || '');
      } else {
        const ps = [
          'Add-Type -AssemblyName System.Security',
          '$p = $env:FF_DPAPI_CACHE_PATH',
          'if (-not [IO.File]::Exists($p)) { exit 0 }',
          '$enc = [IO.File]::ReadAllBytes($p)',
          '$dec = [System.Security.Cryptography.ProtectedData]::Unprotect($enc, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
          '[Console]::Out.Write([Convert]::ToBase64String($dec))',
          '[Array]::Clear($dec, 0, $dec.Length)'
        ].join('; ');
        const b64Out = await new Promise((resolve, reject) => {
          execFile(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
            { timeout: 15000, maxBuffer: MAX_PS_BUFFER, windowsHide: true, env: { ...process.env, FF_DPAPI_CACHE_PATH: path } },
            (err, stdout) => (err ? reject(err) : resolve(String(stdout || '').trim()))
          );
        });
        if (!b64Out) return null;
        jsonText = decodeCachePayload(Buffer.from(b64Out, 'base64'));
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
      if (Buffer.byteLength(envelope, 'utf8') > MAX_RAW_JSON_BYTES) return false;
      if (codec && typeof codec.write === 'function') {
        await codec.write(path, envelope);
        return true;
      }
      const gzPayload = encodeCachePayload(envelope);
      if (!gzPayload) return false;
      const b64In = gzPayload.toString('base64');
      const tmpPath = `${path}.${randomBytes(6).toString('hex')}.tmp`;
      const ps = [
        'Add-Type -AssemblyName System.Security',
        '$b64 = [Console]::In.ReadToEnd().Trim()',
        '$bytes = [Convert]::FromBase64String($b64)',
        '$enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
        '[Array]::Clear($bytes, 0, $bytes.Length)',
        '[IO.File]::WriteAllBytes($env:FF_DPAPI_CACHE_TMP, $enc)',
        'if ([IO.File]::Exists($env:FF_DPAPI_CACHE_PATH)) { [IO.File]::Replace($env:FF_DPAPI_CACHE_TMP, $env:FF_DPAPI_CACHE_PATH, $null) } else { [IO.File]::Move($env:FF_DPAPI_CACHE_TMP, $env:FF_DPAPI_CACHE_PATH) }'
      ].join('; ');
      await new Promise((resolve, reject) => {
        const child = execFile(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
          { timeout: 15000, maxBuffer: 1024 * 1024, windowsHide: true, env: { ...process.env, FF_DPAPI_CACHE_PATH: path, FF_DPAPI_CACHE_TMP: tmpPath } },
          err => (err ? reject(err) : resolve())
        );
        if (child.stdin) child.stdin.end(b64In, 'ascii');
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
