import { TranscriptBuffer } from './transcript-buffer.js';
import { ValidationError } from './contracts.js';

/**
 * FF-098 / FF-095: safe, deterministic Socket.IO session lifecycle.
 * Socket.IO's built-in reconnection MUST be disabled when this controller is used.
 * No transcript, speaker, event payload, or authentication token is logged here.
 * Do not infer end-of-turn from transport-level silence or heartbeat.
 */
export class RealtimeSession {
  #socket;
  #scheduler;
  #buffer;
  #status = 'idle';
  #reasonCode = 'idle';
  #isStarted = false;
  #terminal = false;
  #authenticated = false;
  #established = false;
  #everReady = false;
  #gapDetected = false;
  #handshakeTimer = null;
  #retryTimer = null;
  #retryCount = 0;
  #handlingFailure = false;
  #totalAttempts = 0;
  #totalEvents = 0;
  #maxRetries;
  #baseDelayMs;
  #maxDelayMs;
  #handshakeTimeoutMs;
  #onStatus;
  #onEvent;
  #random;

  constructor({
    meetingId, socket, maxChunks = 500, maxRetries = 5, baseDelayMs = 500,
    maxDelayMs = 5000, handshakeTimeoutMs = 10000,
    scheduler = { setTimeout: (callback, ms) => setTimeout(callback, ms), clearTimeout: id => clearTimeout(id) },
    random = Math.random, onStatus = () => {}, onEvent = () => {}
  } = {}) {
    if (!socket || typeof socket.on !== 'function' || typeof socket.connect !== 'function' ||
        typeof socket.disconnect !== 'function') throw new TypeError('Socket.IO-like client required');
    if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 20) throw new RangeError('invalid maxRetries');
    if (![baseDelayMs, maxDelayMs, handshakeTimeoutMs].every(x => Number.isInteger(x) && x > 0) ||
        maxDelayMs < baseDelayMs) throw new RangeError('invalid timer settings');
    if (typeof scheduler?.setTimeout !== 'function' || typeof scheduler?.clearTimeout !== 'function')
      throw new TypeError('invalid scheduler');
    if (typeof onStatus !== 'function' || typeof onEvent !== 'function') throw new TypeError('invalid observer');
    if (typeof random !== 'function') throw new TypeError('invalid random generator');
    this.#buffer = new TranscriptBuffer({ meetingId, maxChunks });
    this.#socket = socket;
    this.#scheduler = scheduler;
    this.#maxRetries = maxRetries;
    this.#baseDelayMs = baseDelayMs;
    this.#maxDelayMs = maxDelayMs;
    this.#handshakeTimeoutMs = handshakeTimeoutMs;
    this.#onStatus = onStatus;
    this.#onEvent = onEvent;
    this.#random = random;
  }

  get status() { return this.#status; }
  get reasonCode() { return this.#reasonCode; }
  get meetingId() { return this.#buffer.meetingId; }
  get gapDetected() { return this.#gapDetected; }
  get contextReady() { return this.#status === 'connected' && this.#buffer.size > 0; }
  get stats() {
    return Object.freeze({ status: this.#status, reasonCode: this.#reasonCode,
      attempts: this.#totalAttempts, retryCount: this.#retryCount,
      acceptedEvents: this.#totalEvents, gapDetected: this.#gapDetected,
      buffer: this.#buffer.stats, chunks: this.#buffer.size });
  }

  start({ consent = false } = {}) {
    if (!consent) throw new Error('explicit_consent_required');
    if (this.#terminal) throw new Error('session_cannot_restart');
    if (this.#isStarted) throw new Error('session_already_started');
    this.#isStarted = true;
    this.#wireEvents();
    this.#connect();
  }

  /** Requires explicit acceptance of the possibility of missing transcription during outage. */
  acknowledgeGap() {
    if (!this.#gapDetected || this.#status !== 'degraded') return false;
    this.#gapDetected = false;
    this.#setStatus('connected', 'gap_acknowledged');
    return true;
  }

  /** Never return a promptable transcript while reconnecting or with an unacknowledged gap. */
  safeSnapshot(options = {}) {
    if (!this.contextReady) return Object.freeze({ ok: false, reason: 'not_ready' });
    return Object.freeze({ ok: true, snapshot: this.#buffer.snapshot(options) });
  }

  stop() {
    if (this.#terminal) return;
    this.#terminal = true;
    this.#clearTimers();
    this.#authenticated = false;
    this.#established = false;
    this.#socket.disconnect();
    this.#buffer.reset();
    this.#setStatus('stopped', 'manual_stop');
  }

  #setStatus(status, reasonCode) {
    if (this.#status === status && this.#reasonCode === reasonCode) return;
    this.#status = status;
    this.#reasonCode = reasonCode;
    // Emit strictly bounded codes and integer counters, not Fireflies contents.
    this.#onStatus(Object.freeze({ status, reasonCode, attempt: this.#totalAttempts,
      retryCount: this.#retryCount, gapDetected: this.#gapDetected }));
  }

  #clearTimers() {
    if (this.#handshakeTimer !== null) this.#scheduler.clearTimeout(this.#handshakeTimer);
    if (this.#retryTimer !== null) this.#scheduler.clearTimeout(this.#retryTimer);
    this.#handshakeTimer = null;
    this.#retryTimer = null;
  }

  #connect() {
    if (this.#terminal) return;
    this.#authenticated = false;
    this.#established = false;
    this.#totalAttempts++;
    this.#setStatus(this.#totalAttempts > 1 ? 'reconnecting' : 'connecting', 'connect_attempt');
    this.#handshakeTimer = this.#scheduler.setTimeout(() => {
      this.#handshakeTimer = null;
      this.#failAndRetry('handshake_timeout');
    }, this.#handshakeTimeoutMs);
    try { this.#socket.connect(); }
    catch { this.#failAndRetry('transport_error'); }
  }

  #lostContinuity() {
    if (this.#everReady && !this.#gapDetected) {
      this.#gapDetected = true;
      // An old context is unsafe after an outage; drop it even if reconnect will succeed.
      this.#buffer.reset();
    }
  }

  #failAndRetry(reasonCode) {
    if (this.#terminal || this.#retryTimer !== null || this.#handlingFailure) return;
    this.#handlingFailure = true;
    this.#lostContinuity();
    this.#authenticated = false;
    this.#established = false;
    if (this.#handshakeTimer !== null) this.#scheduler.clearTimeout(this.#handshakeTimer);
    this.#handshakeTimer = null;
    // Manual disconnect is deliberate: prevent the Socket.IO automatic reconnection from racing us.
    this.#socket.disconnect();
    if (this.#retryCount >= this.#maxRetries) {
      this.#terminal = true;
      this.#buffer.reset();
      this.#setStatus('error', 'retries_exhausted');
      this.#handlingFailure = false;
      return;
    }
    const baseDelay = Math.min(this.#maxDelayMs, this.#baseDelayMs * 2 ** this.#retryCount);
    const fraction = this.#random();
    const safeFraction = typeof fraction === 'number' && Number.isFinite(fraction) &&
      fraction >= 0 && fraction <= 1 ? fraction : 0.5;
    // +/-20% jitter with a hard upper limit; injection enables deterministic tests.
    const delay = Math.min(this.#maxDelayMs, Math.max(1, Math.round(baseDelay * (0.8 + 0.4 * safeFraction))));
    this.#retryCount++;
    this.#setStatus('reconnecting', reasonCode);
    this.#retryTimer = this.#scheduler.setTimeout(() => {
      this.#retryTimer = null;
      this.#connect();
    }, delay);
    this.#handlingFailure = false;
  }

  #ready() {
    if (this.#terminal || !this.#authenticated || !this.#established) return;
    if (this.#handshakeTimer !== null) this.#scheduler.clearTimeout(this.#handshakeTimer);
    this.#handshakeTimer = null;
    this.#retryCount = 0;
    this.#everReady = true;
    this.#setStatus(this.#gapDetected ? 'degraded' : 'connected',
      this.#gapDetected ? 'gap_requires_acknowledgement' : 'stream_ready');
  }

  #failAuth() {
    if (this.#terminal) return;
    this.#terminal = true;
    this.#clearTimers();
    this.#authenticated = false;
    this.#established = false;
    this.#socket.disconnect();
    this.#buffer.reset();
    this.#setStatus('error', 'auth_failed');
  }

  #wireEvents() {
    this.#socket.on('auth.success', () => {
      if (this.#terminal || this.#retryTimer !== null) return;
      this.#authenticated = true;
      this.#ready();
    });
    this.#socket.on('connection.established', () => {
      if (this.#terminal || this.#retryTimer !== null) return;
      this.#established = true;
      this.#ready();
    });
    this.#socket.on('auth.failed', () => this.#failAuth());
    this.#socket.on('connection.error', () => this.#failAndRetry('server_error'));
    this.#socket.on('connect_error', () => this.#failAndRetry('transport_error'));
    this.#socket.on('disconnect', () => this.#failAndRetry('transport_disconnect'));
    this.#socket.on('transcription.broadcast', raw => {
      if (this.#terminal || !this.#authenticated || !this.#established ||
          (this.#status !== 'connected' && this.#status !== 'degraded')) return;
      try {
        const r = this.#buffer.ingest(raw);
        this.#totalEvents++;
        this.#onEvent(Object.freeze({kind: r.kind, revision: r.revision,
          chunks: r.size, eventNumber: this.#totalEvents}));
      } catch (error) {
        this.#onEvent(Object.freeze({ kind: 'rejected',
          reasonCode: error instanceof ValidationError ? error.code : 'invalid_event',
          eventNumber: this.#totalEvents }));
      }
    });
  }
}
