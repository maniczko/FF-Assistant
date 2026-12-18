/**
 * Google Drive OAuth 2.0 Loopback PKCE + Encrypted Vault Token Store & Auto-Refresh.
 * Strictly read-only scope (drive.readonly), zero plaintext token persistence.
 */
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const DRIVE_READONLY_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';

const VAULT_PROFILE = 'prywatne';
const VAULT_KIND = 'oauth';
const VAULT_RECORD_ID = 'gdrive-token';

function toBase64Url(buf) {
  return Buffer.from(buf).toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export function createPkcePair() {
  const codeVerifier = toBase64Url(crypto.randomBytes(32));
  const codeChallenge = toBase64Url(crypto.createHash('sha256').update(codeVerifier).digest());
  return { codeVerifier, codeChallenge };
}

export function buildGoogleAuthUrl({
  clientId,
  redirectUri,
  state,
  codeChallenge,
  scope = DRIVE_READONLY_SCOPE
} = {}) {
  if (!clientId || !redirectUri || !state || !codeChallenge) {
    throw Error('oauth_params_missing');
  }
  const u = new URL(GOOGLE_AUTH_ENDPOINT);
  u.searchParams.set('client_id', String(clientId).trim());
  u.searchParams.set('redirect_uri', String(redirectUri));
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', scope);
  u.searchParams.set('access_type', 'offline');
  u.searchParams.set('prompt', 'consent');
  u.searchParams.set('code_challenge', codeChallenge);
  u.searchParams.set('code_challenge_method', 'S256');
  u.searchParams.set('state', state);
  return u.toString();
}

export async function exchangeCodeForTokens({
  code,
  clientId,
  clientSecret = '',
  codeVerifier,
  redirectUri,
  fetchImpl = globalThis.fetch
} = {}) {
  const form = new URLSearchParams({
    code: String(code),
    client_id: String(clientId).trim(),
    code_verifier: String(codeVerifier),
    redirect_uri: String(redirectUri),
    grant_type: 'authorization_code'
  });
  if (clientSecret && String(clientSecret).trim()) {
    form.set('client_secret', String(clientSecret).trim());
  }
  const res = await fetchImpl(GOOGLE_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString()
  });
  if (!res.ok) {
    const err = Error(`gdrive_oauth_exchange_http_${res.status}`);
    err.httpStatus = res.status;
    throw err;
  }
  const json = await res.json();
  if (!json?.access_token) {
    throw Error('gdrive_oauth_missing_access_token');
  }
  const expiresInSec = Math.max(60, Number(json.expires_in || 3600));
  return {
    accessToken: String(json.access_token),
    refreshToken: json.refresh_token ? String(json.refresh_token) : '',
    expiresAtMs: Date.now() + expiresInSec * 1000,
    scope: String(json.scope || DRIVE_READONLY_SCOPE)
  };
}

export async function refreshGoogleAccessToken({
  refreshToken,
  clientId,
  clientSecret = '',
  fetchImpl = globalThis.fetch
} = {}) {
  if (!refreshToken || !clientId) {
    throw Error('gdrive_oauth_refresh_missing_credentials');
  }
  const form = new URLSearchParams({
    refresh_token: String(refreshToken),
    client_id: String(clientId).trim(),
    grant_type: 'refresh_token'
  });
  if (clientSecret && String(clientSecret).trim()) {
    form.set('client_secret', String(clientSecret).trim());
  }
  const res = await fetchImpl(GOOGLE_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString()
  });
  if (!res.ok) {
    const err = Error(`gdrive_oauth_refresh_http_${res.status}`);
    err.httpStatus = res.status;
    throw err;
  }
  const json = await res.json();
  if (!json?.access_token) {
    throw Error('gdrive_oauth_refresh_missing_token');
  }
  const expiresInSec = Math.max(60, Number(json.expires_in || 3600));
  return {
    accessToken: String(json.access_token),
    refreshToken: json.refresh_token ? String(json.refresh_token) : String(refreshToken),
    expiresAtMs: Date.now() + expiresInSec * 1000
  };
}

function defaultOpenExternalUrl(url) {
  const child = spawn('cmd.exe', ['/c', 'start', '', url], {
    windowsHide: true,
    detached: true,
    stdio: 'ignore'
  });
  if (typeof child.unref === 'function') child.unref();
}

export async function startDriveOAuthLoopback({
  clientId,
  clientSecret = '',
  openBrowserFn = defaultOpenExternalUrl,
  fetchImpl = globalThis.fetch,
  timeoutMs = 180_000
} = {}) {
  const cleanId = String(clientId || '').trim();
  if (!cleanId) throw Error('gdrive_oauth_client_id_required');
  const { codeVerifier, codeChallenge } = createPkcePair();
  const state = toBase64Url(crypto.randomBytes(16));

  let server;
  const resultPromise = new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { server?.closeAllConnections?.(); } catch {}
      try { server?.close?.(); } catch {}
      if (err) reject(err);
      else resolve(val);
    };

    const timer = setTimeout(() => {
      finish(Error('gdrive_oauth_timeout'));
    }, Math.max(5000, timeoutMs));
    if (typeof timer.unref === 'function') timer.unref();

    server = http.createServer(async (req, res) => {
      try {
        const addr = server.address();
        const origin = `http://127.0.0.1:${addr.port}`;
        const u = new URL(req.url || '/', origin);
        if (u.pathname !== '/callback') {
          res.writeHead(404).end();
          return;
        }
        const errCode = u.searchParams.get('error');
        if (errCode) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
            .end('<!doctype html><meta charset="utf-8"><title>FF Assistant</title><body style="font-family:Segoe UI;background:#11121c;color:#f87171;padding:32px"><h2>Anulowano autoryzację Google Drive</h2><p>Możesz zamknąć tę kartę.</p></body>');
          finish(Error(`gdrive_oauth_denied:${errCode}`));
          return;
        }
        const cbState = u.searchParams.get('state');
        const code = u.searchParams.get('code');
        if (!code || cbState !== state) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
            .end('<!doctype html><meta charset="utf-8"><title>FF Assistant</title><body style="font-family:Segoe UI;background:#11121c;color:#f87171;padding:32px"><h2>Nieprawidłowy stan OAuth</h2></body>');
          finish(Error('gdrive_oauth_state_mismatch'));
          return;
        }
        const redirectUri = `${origin}/callback`;
        const tokens = await exchangeCodeForTokens({
          code,
          clientId: cleanId,
          clientSecret: String(clientSecret || '').trim(),
          codeVerifier,
          redirectUri,
          fetchImpl
        });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          .end('<!doctype html><meta charset="utf-8"><title>FF Assistant · Google Drive</title><body style="font-family:Segoe UI;background:#11121c;color:#4ade80;padding:32px"><h2>Połączono z Google Drive!</h2><p style="color:#d8d3e8">Możesz zamknąć tę kartę i wrócić do Executive Coach w FF Assistant.</p></body>');
        finish(null, {
          clientId: cleanId,
          clientSecret: String(clientSecret || '').trim(),
          ...tokens,
          connectedAtUtc: new Date().toISOString()
        });
      } catch (err) {
        try {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end('OAuth error');
        } catch {}
        finish(err);
      }
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const redirectUri = `http://127.0.0.1:${addr.port}/callback`;
      const authUrl = buildGoogleAuthUrl({
        clientId: cleanId,
        redirectUri,
        state,
        codeChallenge
      });
      Promise.resolve(openBrowserFn(authUrl)).catch(err => finish(err));
    });
  });

  return resultPromise;
}

export function loadDriveOAuthFromVault(vault) {
  if (!vault || typeof vault.readEncryptedRecord !== 'function') return null;
  try {
    return vault.readEncryptedRecord({
      profileId: VAULT_PROFILE,
      kind: VAULT_KIND,
      recordId: VAULT_RECORD_ID
    });
  } catch {
    return null;
  }
}

export function saveDriveOAuthToVault(vault, payload) {
  if (!vault || typeof vault.saveEncryptedRecord !== 'function') return null;
  return vault.saveEncryptedRecord({
    profileId: VAULT_PROFILE,
    kind: VAULT_KIND,
    recordId: VAULT_RECORD_ID,
    payload
  });
}

export function clearDriveOAuthFromVault(vault) {
  if (!vault) return false;
  try {
    saveDriveOAuthToVault(vault, { disconnected: true, accessToken: '', refreshToken: '', expiresAtMs: 0 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Ensures driveTokenRef holds a fresh access token, transparently refreshing via Vault refreshToken when near expiry.
 */
export async function resolveFreshDriveAccessToken({
  vault,
  driveTokenRef = null,
  fetchImpl = globalThis.fetch,
  nowMs = Date.now()
} = {}) {
  const oauth = loadDriveOAuthFromVault(vault);
  if (oauth && !oauth.disconnected) {
    const stillValid = oauth.accessToken && oauth.expiresAtMs && (oauth.expiresAtMs - nowMs > 120_000);
    if (stillValid) {
      if (driveTokenRef) driveTokenRef.value = oauth.accessToken;
      return { token: oauth.accessToken, source: 'oauth_cached', expiresAtMs: oauth.expiresAtMs };
    }
    if (oauth.refreshToken && oauth.clientId) {
      const refreshed = await refreshGoogleAccessToken({
        refreshToken: oauth.refreshToken,
        clientId: oauth.clientId,
        clientSecret: oauth.clientSecret || '',
        fetchImpl
      });
      const updated = {
        ...oauth,
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken,
        expiresAtMs: refreshed.expiresAtMs,
        refreshedAtUtc: new Date(nowMs).toISOString()
      };
      saveDriveOAuthToVault(vault, updated);
      if (driveTokenRef) driveTokenRef.value = refreshed.accessToken;
      return { token: refreshed.accessToken, source: 'oauth_refreshed', expiresAtMs: refreshed.expiresAtMs };
    }
  }
  const manual = String(driveTokenRef?.value || '').trim();
  return manual
    ? { token: manual, source: 'session_manual', expiresAtMs: null }
    : { token: '', source: 'none', expiresAtMs: null };
}

export function resolveDefaultDriveClientId({
  customClientId = '',
  settings = {},
  vault = null,
  env = process.env
} = {}) {
  const explicit = String(customClientId || '').trim();
  if (explicit) return explicit;
  const fromSettings = String(settings?.driveOauthClientId || '').trim();
  if (fromSettings) return fromSettings;
  const oauth = loadDriveOAuthFromVault(vault);
  if (oauth?.clientId) return String(oauth.clientId).trim();
  const fromEnv = String(env?.FF_GOOGLE_DRIVE_CLIENT_ID || '').trim();
  return fromEnv;
}
