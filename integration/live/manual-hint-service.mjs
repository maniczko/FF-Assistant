/**
 * FF-106: one manually triggered request per active job; no automatic trigger.
 * A genuine connected session is required. It is deliberately separate from
 * Windows GUI and any local transcript storage.
 */
import { getCommand } from './commands.mjs';
import {createHash,randomUUID} from 'node:crypto';

const ERROR_CODES = new Set([
  'ai_disabled', 'not_ready', 'busy', 'cooldown', 'quota_exceeded',
  'empty_context', 'stale_context', 'cancelled', 'ai_unavailable', 'ai_unauthorized', 'ai_timeout',
  'budget_unavailable','budget_rate_limit','budget_cost_limit','budget_input_too_large','pricing_unavailable'
]);
const error = (code, jobId = null) => Object.freeze(jobId ? { ok: false, code, jobId } : { ok: false, code });

export class ManualHintService {
  #session;
  #generate;
  #enabled;
  #clock;
  #limit;
  #cooldown;
  #requests = 0;
  #lastAttemptMs = Number.NEGATIVE_INFINITY;
  #active = null;
  #closed = false;
  #serial = 0;
  #windowSeconds;
  #maxChars;
  #origin;
  #budgetGuard;
  #sessionId = randomUUID();

  constructor({ session, generate, enabled = false, clock = () => Date.now(),
    maxRequests = 20, cooldownMs = 8000, windowSeconds = 60, maxChars = 3000, origin = 'openai-manual', budgetGuard = null } = {}) {
    if (!session || typeof session.safeSnapshot !== 'function') throw TypeError('session_required');
    if (typeof generate !== 'function') throw TypeError('generator_required');
    if (!Number.isInteger(maxRequests) || maxRequests < 1 || maxRequests > 1000) throw RangeError('invalid_request_limit');
    if (!Number.isInteger(cooldownMs) || cooldownMs < 0 || cooldownMs > 3600000) throw RangeError('invalid_cooldown');
    if (!Number.isInteger(windowSeconds) || windowSeconds < 1 || windowSeconds > 600) throw RangeError('invalid_window');
    if (!Number.isInteger(maxChars) || maxChars < 200 || maxChars > 12000) throw RangeError('invalid_context_budget');
    if (!['openai-manual','synthetic-fixture-only'].includes(origin)) throw RangeError('invalid_origin');
    if (budgetGuard && (typeof budgetGuard.reserve !== 'function' || typeof budgetGuard.settle !== 'function')) throw TypeError('invalid_budget_guard');
    this.#budgetGuard = budgetGuard;
    this.#origin = origin;
    this.#session = session;
    this.#generate = generate;
    this.#enabled = enabled === true;
    this.#clock = clock;
    this.#limit = maxRequests;
    this.#cooldown = cooldownMs;
    this.#windowSeconds = windowSeconds;
    this.#maxChars = maxChars;
  }
  get stats() {
    return Object.freeze({ requests: this.#requests, maxRequests: this.#limit,
      active: this.#active !== null, enabled: this.#enabled && !this.#closed });
  }
  cancel() {
    if (!this.#active) return false;
    this.#active.cancelled = true;
    this.#active.controller.abort();
    // Keep job locked until the underlying generator settles (bounded by its timeout).
    return true;
  }
  stop() {
    this.#closed = true;
    this.cancel();
  }
  async request({ commandId = 'answer-short', onAccepted, latency } = {}) {
    getCommand(commandId);
    if (onAccepted !== undefined && typeof onAccepted !== 'function') throw TypeError('invalid_acceptance_callback');
    if (!this.#enabled || this.#closed) return error('ai_disabled');
    if (this.#active) return error('busy');
    const now = this.#clock();
    if (now - this.#lastAttemptMs < this.#cooldown) return error('cooldown');
    if (this.#requests >= this.#limit) return error('quota_exceeded');
    const snapshotStarted = latency ? performance.now() : null;
    const source = this.#session.safeSnapshot({ windowSeconds: this.#windowSeconds, maxChars: this.#maxChars });
    if (latency) {
      latency.worker_to_snapshot_ms = snapshotStarted - latency.started;
      latency.snapshot_ms = performance.now() - snapshotStarted;
    }
    if (!source.ok) return error('not_ready');
    const { snapshot } = source;
    if (!snapshot.chunks?.length || !snapshot.text?.trim()) return error('empty_context');

    // Fail closed before the HTTP call; reserve accounting is persisted across restarts.
    const allowance = this.#budgetGuard ? this.#budgetGuard.reserve({meetingId: snapshot.meetingId, context: snapshot.text}) : null;
    if (allowance && !allowance.ok) return error(allowance.code);
    const controller = new AbortController();
    const job = { id: ++this.#serial, cancelled: false, controller };
    const jobId = `manual-${job.id}`;
    this.#active = job;
    this.#lastAttemptMs = now;
    this.#requests++;  // Count attempts, including failed HTTP; spending is never silently retried.
    let settled = false;
    try {
      // Acknowledge only an accepted, chargeable request. No transcript is exposed.
      if (onAccepted) onAccepted(Object.freeze({commandId, requestNumber: this.#requests, jobId}));
      const modelStarted = latency ? performance.now() : null;
      let response;
      try {
        response = await this.#generate({
          context: snapshot.text, commandId, command: getCommand(commandId), signal: controller.signal
        });
      } finally {
        if (latency) latency.generation_ms = performance.now() - modelStarted;
      }
      // Usage is optional; when unavailable the full pre-reserved amount remains
      // charged, even if the request was cancelled or its response was stale.
      const providerUsage = response && typeof response === 'object' ? response.usage : null;
      if (latency && providerUsage) {
        latency.input_tokens = Number.isSafeInteger(providerUsage.input_tokens) && providerUsage.input_tokens >= 0 ? providerUsage.input_tokens : null;
        latency.output_tokens = Number.isSafeInteger(providerUsage.output_tokens) && providerUsage.output_tokens >= 0 ? providerUsage.output_tokens : null;
      }
      if (allowance && !this.#budgetGuard.settle({reservationId:allowance.reservationId,usage:providerUsage})) return error('budget_unavailable',jobId);
      settled = true;
      if (job.cancelled || this.#closed) return error('cancelled', jobId);
      const current = this.#session.safeSnapshot({ windowSeconds: this.#windowSeconds, maxChars: this.#maxChars });
      if (!current.ok || current.snapshot.meetingId !== snapshot.meetingId ||
          current.snapshot.epoch !== snapshot.epoch ||
          current.snapshot.changeSequence !== snapshot.changeSequence) return error('stale_context', jobId);
      const value = typeof response === 'string' ? response.trim() : typeof response?.text === 'string' ? response.text.trim() : '';
      if (!value || value.length > 500 || value.includes('\0')) return error('ai_unavailable', jobId);
      return Object.freeze({ ok: true, hint: Object.freeze({
        schemaVersion: 1, type: 'hint.ready', jobId,
        // No raw meeting ID in the cross-process UI protocol or disk diagnostics.
        sessionId: this.#sessionId,
        sourceContextId: createHash('sha256').update(JSON.stringify([snapshot.meetingId,snapshot.epoch,snapshot.changeSequence,snapshot.chunks.map(c=>[c.chunkId,c.revision])])).digest('hex').slice(0,16),
        sourceRevision: snapshot.changeSequence,
        sourceEndSeconds: snapshot.latestEndSeconds,
        receivedAt: new Date(this.#clock()).toISOString(),
        sourceChunkIds: Object.freeze(snapshot.chunks.map(c => c.chunkId)),
        shortAnswer: value, stale: false, origin: this.#origin, commandId
      }) });
    } catch (cause) {
      const code = job.cancelled || this.#closed ? 'cancelled'
        : cause?.message === 'openai_unauthorized' ? 'ai_unauthorized'
        : cause?.message === 'openai_timeout' ? 'ai_timeout' : 'ai_unavailable';
      return error(code, jobId);
    } finally {
      // Network failures (or an unverified response) must not refund reserved cost.
      if (allowance && !settled) this.#budgetGuard.settle({reservationId:allowance.reservationId});
      if (this.#active === job) this.#active = null;
    }
  }
}
export function isKnownHintError(code) { return ERROR_CODES.has(code); }
