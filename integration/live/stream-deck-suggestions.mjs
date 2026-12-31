// FF-307: Stream Deck local loopback bridge for Live Suggestions (FF-178 / FF-116 / FF-125)
// without custom user scripts.
// - Strictly binds to 127.0.0.1 (or ::1) with a random per-session X-FF-Suggestions token.
// - Exposes allowlisted suggestion actions + metadata-only status (ZERO conversation text).
// - Guarantees single execution per click via pressId idempotency + 350 ms KVM/USB anti-bounce.

import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { allCategories } from './auto-suggestions.mjs';

export const STREAM_DECK_HEADER = 'x-ff-suggestions';
export const DEFAULT_DEBOUNCE_MS = 350;
export const DEFAULT_PRESS_ID_TTL_MS = 15000;
export const MAX_BODY_BYTES = 4096;

export const STREAM_DECK_SUGGESTION_ACTIONS = Object.freeze([
  'suggest_accept',
  'suggest_dismiss',
  'suggest_pause',
  'suggest_resume',
  'suggest_toggle_pause',
  'suggest_rate_helpful',
  'suggest_rate_unhelpful',
  'suggest_status'
]);

const ACTION_SET = new Set(STREAM_DECK_SUGGESTION_ACTIONS);
const ALLOWED_STATES = new Set(['off', 'active', 'paused']);
const ALLOWED_CATEGORIES = new Set(allCategories);
const SAFE_PRESS_ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const SAFE_OFFER_ID_RE = /^o[0-9]{1,12}$/;

function tokensEqual(expected, received) {
  if (typeof expected !== 'string' || typeof received !== 'string' || !expected.length) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(received, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function sanitizeStatus(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const suggestionsState = typeof s.suggestionsState === 'string' && ALLOWED_STATES.has(s.suggestionsState)
    ? s.suggestionsState
    : 'off';
  const hasOffer = s.hasOffer === true;
  const offerCategory = hasOffer && typeof s.offerCategory === 'string' && ALLOWED_CATEGORIES.has(s.offerCategory)
    ? s.offerCategory
    : null;
  const ratings = s.ratings && typeof s.ratings === 'object'
    ? {
        helpful: Number.isSafeInteger(s.ratings.helpful) && s.ratings.helpful >= 0 ? s.ratings.helpful : 0,
        unhelpful: Number.isSafeInteger(s.ratings.unhelpful) && s.ratings.unhelpful >= 0 ? s.ratings.unhelpful : 0
      }
    : { helpful: 0, unhelpful: 0 };
  return {
    connected: s.connected !== false,
    suggestionsState,
    hasOffer,
    offerCategory,
    muted: s.muted === true,
    ratings,
    kvmReconnectCount: Number.isSafeInteger(s.kvmReconnectCount) && s.kvmReconnectCount >= 0 ? s.kvmReconnectCount : 0
  };
}

/**
 * Wraps a real createAutoSuggestions() instance (FF-178) into a metadata-only adapter
 * suitable for the Stream Deck controller. Never retains conversation text or suggestion bodies.
 */
export function createAutoSuggestionsAdapter({ auto, triggerHint = null } = {}) {
  let state = 'off';
  let openOffer = null; // { offerId, category } only — no line/transcript text
  let muted = false;

  function observeEvent(event) {
    if (!event || typeof event !== 'object') return;
    if (event.type === 'auto.status' && ALLOWED_STATES.has(event.state)) {
      state = event.state;
      if (state !== 'active') openOffer = null;
    } else if (event.type === 'auto.offer' && typeof event.offerId === 'string' && SAFE_OFFER_ID_RE.test(event.offerId)) {
      openOffer = {
        offerId: event.offerId,
        category: ALLOWED_CATEGORIES.has(event.category) ? event.category : null
      };
    } else if (event.type === 'auto.offer.withdraw' || event.type === 'auto.offer.rejected') {
      if (!event.offerId || openOffer?.offerId === event.offerId) openOffer = null;
    } else if (event.type === 'auto.suggestion') {
      if (event.offerId && openOffer?.offerId === event.offerId) openOffer = null;
    }
  }

  return {
    observeEvent,
    setMuted(value) { muted = value === true; },
    getStatus() {
      const active = typeof auto?.isActive === 'function' ? auto.isActive() : state === 'active';
      const resolvedState = active ? 'active' : state;
      return {
        connected: true,
        suggestionsState: resolvedState,
        hasOffer: Boolean(openOffer),
        offerCategory: openOffer?.category ?? null,
        muted,
        ratings: typeof auto?.ratings === 'function' ? auto.ratings() : { helpful: 0, unhelpful: 0 }
      };
    },
    async accept(explicitOfferId = null) {
      const targetId = explicitOfferId && SAFE_OFFER_ID_RE.test(explicitOfferId)
        ? explicitOfferId
        : openOffer?.offerId ?? null;
      if (targetId && typeof auto?.accept === 'function') {
        const ok = await auto.accept(targetId);
        if (ok) openOffer = null;
        return { ok: Boolean(ok), mode: 'offer_accept' };
      }
      if (typeof triggerHint === 'function') {
        const ok = await triggerHint();
        return { ok: Boolean(ok), mode: 'manual_hint_fallback' };
      }
      return { ok: false, code: 'no_active_offer' };
    },
    dismiss(explicitOfferId = null) {
      const targetId = explicitOfferId && SAFE_OFFER_ID_RE.test(explicitOfferId)
        ? explicitOfferId
        : openOffer?.offerId ?? null;
      if (!targetId || typeof auto?.dismiss !== 'function') return { ok: false, code: 'no_active_offer' };
      const ok = Boolean(auto.dismiss(targetId));
      if (ok) openOffer = null;
      return { ok, code: ok ? null : 'no_active_offer' };
    },
    pause() {
      if (typeof auto?.pause !== 'function' || state === 'off') return { ok: false, code: 'suggestions_off' };
      auto.pause('stream_deck');
      return { ok: true };
    },
    resume() {
      if (typeof auto?.resume !== 'function') return { ok: false, code: 'suggestions_off' };
      const ok = Boolean(auto.resume());
      return { ok, code: ok ? null : 'not_paused' };
    },
    rate(value) {
      if (typeof auto?.rate !== 'function') return { ok: false, code: 'not_ratable' };
      const ok = Boolean(auto.rate(value));
      return { ok, code: ok ? null : 'already_rated_or_none' };
    }
  };
}

/**
 * Stateful Stream Deck action dispatcher with pressId idempotency,
 * 350 ms anti-bounce debounce and KVM/USB reconnect accounting.
 */
export function createStreamDeckSuggestionsController({
  adapter,
  now = Date.now,
  debounceMs = DEFAULT_DEBOUNCE_MS,
  pressIdTtlMs = DEFAULT_PRESS_ID_TTL_MS,
  maxPressIds = 512
} = {}) {
  if (!adapter || typeof adapter.getStatus !== 'function') {
    throw new Error('stream_deck_adapter_required');
  }
  const seenPressIds = new Map();
  const lastActionAt = new Map();
  let kvmReconnectCount = 0;
  let lastReconnectAtMs = null;

  function prunePressIds(t) {
    for (const [id, at] of seenPressIds.entries()) {
      if (t - at > pressIdTtlMs) seenPressIds.delete(id);
    }
    while (seenPressIds.size > maxPressIds) {
      const oldest = seenPressIds.keys().next().value;
      if (oldest === undefined) break;
      seenPressIds.delete(oldest);
    }
  }

  function currentStatus() {
    return sanitizeStatus({
      ...adapter.getStatus(),
      kvmReconnectCount
    });
  }

  function notifyUsbReconnect() {
    const t = Math.floor(now());
    kvmReconnectCount += 1;
    lastReconnectAtMs = t;
    // Clear short debounce timers on physical disconnect/reconnect while KEEPING pressId memory
    // so an in-flight USB retry with the same pressId is still deduplicated cleanly.
    lastActionAt.clear();
    return {
      ok: true,
      reconnected: true,
      kvmReconnectCount,
      reconnectedAtMs: t,
      status: currentStatus()
    };
  }

  async function dispatch({ action, pressId = null, offerId = null } = {}) {
    if (typeof action !== 'string' || !ACTION_SET.has(action)) {
      return { ok: false, executed: false, code: 'unknown_action', status: currentStatus() };
    }
    if (action === 'suggest_status') {
      return { ok: true, executed: true, action, status: currentStatus() };
    }

    const t = Math.floor(now());
    prunePressIds(t);

    let cleanPressId = null;
    if (pressId !== null && pressId !== undefined && pressId !== '') {
      if (typeof pressId !== 'string' || !SAFE_PRESS_ID_RE.test(pressId)) {
        return { ok: false, executed: false, code: 'invalid_press_id', status: currentStatus() };
      }
      cleanPressId = pressId;
      if (seenPressIds.has(cleanPressId)) {
        return {
          ok: true,
          executed: false,
          deduplicated: true,
          dedupReason: 'press_id_replay',
          action,
          status: currentStatus()
        };
      }
    }

    const prevAt = lastActionAt.get(action);
    if (debounceMs > 0 && prevAt !== undefined && t >= prevAt && (t - prevAt) < debounceMs) {
      if (cleanPressId) seenPressIds.set(cleanPressId, t);
      return {
        ok: true,
        executed: false,
        deduplicated: true,
        dedupReason: 'debounce_window',
        action,
        status: currentStatus()
      };
    }

    if (cleanPressId) seenPressIds.set(cleanPressId, t);
    lastActionAt.set(action, t);

    const cleanOfferId = typeof offerId === 'string' && SAFE_OFFER_ID_RE.test(offerId) ? offerId : null;
    let outcome = { ok: false, code: 'unsupported' };
    if (action === 'suggest_accept') outcome = await adapter.accept(cleanOfferId);
    else if (action === 'suggest_dismiss') outcome = await adapter.dismiss(cleanOfferId);
    else if (action === 'suggest_pause') outcome = await adapter.pause();
    else if (action === 'suggest_resume') outcome = await adapter.resume();
    else if (action === 'suggest_toggle_pause') {
      const cur = currentStatus().suggestionsState;
      outcome = cur === 'paused' ? await adapter.resume() : await adapter.pause();
    } else if (action === 'suggest_rate_helpful') outcome = await adapter.rate('helpful');
    else if (action === 'suggest_rate_unhelpful') outcome = await adapter.rate('unhelpful');

    return {
      ok: Boolean(outcome?.ok),
      executed: true,
      deduplicated: false,
      action,
      ...(outcome?.code ? { code: String(outcome.code) } : {}),
      ...(outcome?.mode ? { mode: String(outcome.mode) } : {}),
      status: currentStatus()
    };
  }

  return {
    dispatch,
    getStatus: currentStatus,
    notifyUsbReconnect,
    getLastReconnectAtMs: () => lastReconnectAtMs
  };
}

/**
 * Generates a declarative Stream Deck button manifest (no user PowerShell scripts required;
 * never embeds session tokens or private data).
 */
export function buildStreamDeckButtonManifest({ origin = 'http://127.0.0.1:0' } = {}) {
  const safeOrigin = /^http:\/\/(?:127\.0\.0\.1|\[::1\]):\d{1,5}$/.test(String(origin || ''))
    ? String(origin)
    : 'http://127.0.0.1:0';
  return {
    schemaVersion: 1,
    bridge: 'FF-307',
    requiresHeader: 'X-FF-Suggestions',
    endpoint: `${safeOrigin}/suggestions`,
    statusEndpoint: `${safeOrigin}/suggestions/status`,
    buttons: [
      { id: 'accept', label: 'Podpowiedź / Akceptuj', action: 'suggest_accept', method: 'POST' },
      { id: 'dismiss', label: 'Odrzuć propozycję', action: 'suggest_dismiss', method: 'POST' },
      { id: 'toggle_pause', label: 'Pauza / Wznów sugestie', action: 'suggest_toggle_pause', method: 'POST' },
      { id: 'helpful', label: 'Pomocne', action: 'suggest_rate_helpful', method: 'POST' },
      { id: 'unhelpful', label: 'Niepomocne', action: 'suggest_rate_unhelpful', method: 'POST' },
      { id: 'status', label: 'Stan sesji', action: 'suggest_status', method: 'GET' }
    ]
  };
}

function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('payload_too_large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error('invalid_json'), { statusCode: 400 }));
      }
    });
    req.on('error', () => reject(Object.assign(new Error('read_error'), { statusCode: 400 })));
  });
}

function writeJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

/**
 * Local loopback HTTP bridge (127.0.0.1 only) authenticated by random per-session header token.
 */
export function createStreamDeckSuggestionsServer({
  controller,
  host = '127.0.0.1',
  port = 0,
  sessionToken = randomBytes(24).toString('hex')
} = {}) {
  if (!controller || typeof controller.dispatch !== 'function') {
    throw new Error('stream_deck_controller_required');
  }
  if (host !== '127.0.0.1' && host !== '::1') {
    throw new Error('stream_deck_loopback_only');
  }
  if (typeof sessionToken !== 'string' || sessionToken.length < 16) {
    throw new Error('stream_deck_token_too_short');
  }

  const server = http.createServer(async (req, res) => {
    const receivedToken = req.headers[STREAM_DECK_HEADER];
    if (!tokensEqual(sessionToken, Array.isArray(receivedToken) ? receivedToken[0] : receivedToken)) {
      writeJson(res, 401, { ok: false, code: 'unauthorized' });
      return;
    }

    const urlPath = String(req.url || '').split('?')[0];
    if (req.method === 'GET' && urlPath === '/suggestions/status') {
      const result = await controller.dispatch({ action: 'suggest_status' });
      writeJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && urlPath === '/suggestions/reconnect') {
      const result = controller.notifyUsbReconnect();
      writeJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && urlPath === '/suggestions') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        writeJson(res, err?.statusCode || 400, { ok: false, code: err?.message || 'invalid_json' });
        return;
      }
      const result = await controller.dispatch({
        action: body?.action,
        pressId: body?.pressId ?? null,
        offerId: body?.offerId ?? null
      });
      const statusCode = result.code === 'unknown_action' || result.code === 'invalid_press_id' ? 400 : 200;
      writeJson(res, statusCode, result);
      return;
    }

    if (urlPath === '/suggestions' || urlPath === '/suggestions/status' || urlPath === '/suggestions/reconnect') {
      writeJson(res, 405, { ok: false, code: 'method_not_allowed' });
      return;
    }
    writeJson(res, 404, { ok: false, code: 'not_found' });
  });

  return {
    server,
    sessionToken,
    async start() {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.removeListener('error', reject);
          resolve();
        });
      });
      const addr = server.address();
      const origin = host === '::1' ? `http://[::1]:${addr.port}` : `http://127.0.0.1:${addr.port}`;
      return { host, port: addr.port, origin, header: 'X-FF-Suggestions' };
    },
    async stop() {
      await new Promise(resolve => server.close(() => resolve()));
    }
  };
}
