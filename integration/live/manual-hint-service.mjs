/**
 * FF-106: one manually triggered request per active job; no automatic trigger.
 * A genuine connected session is required. It is deliberately separate from
 * Windows GUI and any local transcript storage.
 */
import { getCommand } from './commands.mjs';
import { boundLiveContext } from './bounded-live-context.mjs';
import { toAiErrorCode } from './api-availability.mjs';
import { extractSpeakersFromText, mergeSpeakerLists } from './meeting-memory.mjs';
import {createHash,randomUUID} from 'node:crypto';
import { buildNotionMeta } from '../notion/notion-telemetry.mjs';

const ERROR_CODES = new Set([
  'ai_disabled', 'not_ready', 'busy', 'cooldown', 'quota_exceeded',
  'empty_context', 'stale_context', 'cancelled', 'ai_unavailable', 'ai_unauthorized', 'ai_quota_exhausted', 'ai_rate_limited', 'ai_timeout',
  'budget_unavailable','budget_rate_limit','budget_cost_limit','budget_input_too_large','pricing_unavailable',
  'notion_unauthorized','notion_unavailable','notion_token_required','notion_no_sources','notion_ambiguous_client',
  'stale_notion_index','configuration_changed','notion_rate_limited','notion_timeout','notion_not_found',
  'notion_sync_incomplete','notion_oversized_response','notion_request_failed','notion_invalid_pagination'
]);
const error = (code, jobId = null, extra = null) => Object.freeze({
  ok: false,
  code,
  ...(jobId ? { jobId } : {}),
  ...(extra && typeof extra === 'object' ? extra : {})
});

const AI_DIAGNOSTICS = new Set([
  'incomplete_response', 'oversized_response', 'invalid_answer', 'openai_request_failed',
  'empty_answer', 'short_answer_too_long', 'full_answer_too_long',
  'http_400', 'http_404', 'http_500', 'http_502', 'http_503', 'http_504',
  'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'EPIPE', 'UND_ERR_SOCKET', 'ERR_STREAM_PREMATURE_CLOSE'
]);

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
  #commandRegistry;
  #rerunCooldown;
  #notionService;
  #sessionId = randomUUID();

  constructor({ session, generate, enabled = false, clock = () => Date.now(),
    maxRequests = 20, cooldownMs = 8000, rerunCooldownMs = null, windowSeconds = 60, maxChars = 3000, origin = 'openai-manual', budgetGuard = null, commandRegistry = null, notionService = null } = {}) {
    if (!session || typeof session.safeSnapshot !== 'function') throw TypeError('session_required');
    if (typeof generate !== 'function') throw TypeError('generator_required');
    if (!Number.isInteger(maxRequests) || maxRequests < 1 || maxRequests > 1000) throw RangeError('invalid_request_limit');
    if (!Number.isInteger(cooldownMs) || cooldownMs < 0 || cooldownMs > 3600000) throw RangeError('invalid_cooldown');
    if (rerunCooldownMs !== null && (!Number.isInteger(rerunCooldownMs) || rerunCooldownMs < 0 || rerunCooldownMs > 3600000)) throw RangeError('invalid_cooldown');
    if (!Number.isInteger(windowSeconds) || windowSeconds < 1 || windowSeconds > 600) throw RangeError('invalid_window');
    if (!Number.isInteger(maxChars) || maxChars < 200 || maxChars > 12000) throw RangeError('invalid_context_budget');
    if (!['openai-manual','synthetic-fixture-only'].includes(origin)) throw RangeError('invalid_origin');
    if (budgetGuard && (typeof budgetGuard.reserve !== 'function' || typeof budgetGuard.settle !== 'function')) throw TypeError('invalid_budget_guard');
    this.#budgetGuard = budgetGuard;
    this.#commandRegistry = commandRegistry;
    this.#notionService = notionService;
    this.#origin = origin;
    this.#session = session;
    this.#generate = generate;
    this.#enabled = enabled === true;
    this.#clock = clock;
    this.#limit = maxRequests;
    this.#cooldown = cooldownMs;
    this.#rerunCooldown = rerunCooldownMs ?? cooldownMs;
    this.#windowSeconds = windowSeconds;
    this.#maxChars = maxChars;
  }
  get stats() {
    return Object.freeze({ requests: this.#requests, maxRequests: this.#limit,
      active: this.#active !== null, enabled: this.#enabled && !this.#closed });
  }
  setCommandRegistry(commandRegistry = null) {
    this.#commandRegistry = commandRegistry;
  }
  setNotionService(notionService = null) {
    this.#notionService = notionService;
  }
  setBudgetGuard(budgetGuard = null) {
    this.#budgetGuard = budgetGuard;
  }
  cancel() {
    if (!this.#active) return false;
    this.#active.cancelled = true;
    this.#active.controller.abort();
    // A chargeable generation stays locked until it settles; preparation releases on abort.
    return true;
  }
  stop() {
    this.#closed = true;
    this.cancel();
  }
  async request({ commandId = 'answer-short', commandOverride = null, onAccepted, onDelta, onProcessedContext, latency, signal, isRerun = false, precomputedNotionContext = null, allowEmptyTranscript = false, memoryContext = null, followUpContext = null, wrapUpMode = false, meetingTitle = '', attendees = null, selectedChunkIds = null } = {}) {
    const command = commandOverride ?? getCommand(commandId, this.#commandRegistry);
    const effectiveWindowSeconds = [30, 60, 120].includes(command.windowSeconds) ? command.windowSeconds : this.#windowSeconds;
    if (onAccepted !== undefined && typeof onAccepted !== 'function') throw TypeError('invalid_acceptance_callback');
    if (onDelta !== undefined && typeof onDelta !== 'function') throw TypeError('invalid_delta_callback');
    if (onProcessedContext !== undefined && typeof onProcessedContext !== 'function') throw TypeError('invalid_processed_context_callback');
    if (signal?.aborted) return error('cancelled');
    if (!this.#enabled || this.#closed) return error('ai_disabled');
    if (this.#active) return error('busy');
    const now = this.#clock();
    const effectiveCooldown = isRerun ? this.#rerunCooldown : this.#cooldown;
    const cmdCooldownMs = Number.isInteger(command.cooldownSeconds) && command.cooldownSeconds >= 0 && command.cooldownSeconds <= 300
      ? command.cooldownSeconds * 1000
      : null;
    const appliedCooldown = cmdCooldownMs === null ? effectiveCooldown : Math.max(effectiveCooldown, cmdCooldownMs);
    if (now - this.#lastAttemptMs < appliedCooldown) return error('cooldown');
    if (this.#requests >= this.#limit) return error('quota_exceeded');
    const effectiveMaxChars = Math.min(12000, Math.max(this.#maxChars, command.maxContextChars ?? this.#maxChars));
    const maxAnswerChars = command.maxAnswerChars ?? (command.profile === 'extended' ? 4000 : 500);
    const snapshotStarted = latency ? performance.now() : null;
    const hasSelectedChunks = selectedChunkIds !== null && selectedChunkIds !== undefined;
    const snapOpts = {
      windowSeconds: hasSelectedChunks ? 24 * 3600 : effectiveWindowSeconds,
      maxChars: hasSelectedChunks ? Math.max(effectiveMaxChars, 100_000) : effectiveMaxChars
    };
    const rawSource = this.#session.safeSnapshot(snapOpts);
    const source = rawSource.ok ? { ...rawSource, snapshot: boundLiveContext(rawSource.snapshot, effectiveWindowSeconds, hasSelectedChunks ? selectedChunkIds : null) } : rawSource;
    if (latency) {
      latency.worker_to_snapshot_ms = snapshotStarted - latency.started;
      latency.snapshot_ms = performance.now() - snapshotStarted;
    }
    const hasTranscript = Boolean(source.ok && source.snapshot?.chunks?.length && source.snapshot?.text?.trim());
    // An explicit selection must never silently become a Notion-only or follow-up request.
    if (hasSelectedChunks && !hasTranscript) return error(!source.ok ? 'not_ready' : 'empty_context');
    // Selected chunks are reconstructed from their full text; enforce the same
    // command limit before resolving context, reserving budget, or calling AI.
    if (hasSelectedChunks && source.snapshot.text.length > effectiveMaxChars) return error('budget_input_too_large');
    const reliableEndUnixMs = hasTranscript && typeof source.snapshot?.latestEndUnixMs === 'number' &&
      Number.isFinite(source.snapshot.latestEndUnixMs) && source.snapshot.latestEndUnixMs > 0
      ? source.snapshot.latestEndUnixMs
      : null;
    if (latency) {
      latency.transcript_age_known = reliableEndUnixMs !== null;
      latency.transcript_age_ms = reliableEndUnixMs !== null ? Math.max(0, this.#clock() - reliableEndUnixMs) : null;
    }
    const isNotionOnly = Boolean(allowEmptyTranscript && command.useNotion && this.#notionService && !hasTranscript);
    const isFollowUpEmpty = Boolean(allowEmptyTranscript && followUpContext && !hasTranscript && !isNotionOnly);
    if (!hasTranscript && !isNotionOnly && !isFollowUpEmpty) {
      return error(!source.ok ? 'not_ready' : 'empty_context');
    }
    const snapshot = hasTranscript
      ? source.snapshot
      : isNotionOnly
        ? Object.freeze({
            text: 'Brak aktywnego fragmentu rozmowy. Odpowiedz wyłącznie na podstawie dozwolonych fragmentów Notion.',
            meetingId: 'notion-only',
            epoch: 0,
            changeSequence: 0,
            latestEndSeconds: 0,
            chunks: []
          })
        : Object.freeze({
            text: 'Pytanie uzupełniające do poprzedniej odpowiedzi.',
            meetingId: String(followUpContext?.meetingId || 'followup').slice(0, 80),
            epoch: 0,
            changeSequence: 0,
            latestEndSeconds: 0,
            chunks: [{ chunkId: 'followup', revision: 0 }]
          });

    // Preparation can be asynchronous. Recheck the source immediately before
    // sending and while streaming, not just after the provider has completed.
    const sourceStillCurrent = () => {
      if (isNotionOnly || isFollowUpEmpty) return true;
      try {
        const rawCurrent = this.#session.safeSnapshot(snapOpts);
        const current = rawCurrent.ok
          ? { ...rawCurrent, snapshot: boundLiveContext(rawCurrent.snapshot, effectiveWindowSeconds, hasSelectedChunks ? selectedChunkIds : null) }
          : rawCurrent;
        return Boolean(current.ok && current.snapshot?.chunks?.length &&
          current.snapshot.meetingId === snapshot.meetingId && current.snapshot.epoch === snapshot.epoch &&
          current.snapshot.changeSequence === snapshot.changeSequence);
      } catch {
        return false;
      }
    };

    let notionCtx = null;
    if (command.useNotion && this.#notionService) {
      const queryText = command.id === 'adhoc' ? command.instruction : '';
      const cleanMeetingTitle = typeof meetingTitle === 'string'
        ? meetingTitle.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
        : '';
      const transcriptSpeakers = hasTranscript ? extractSpeakersFromText(snapshot.text, 25) : [];
      const effectiveAttendees = mergeSpeakerLists([attendees, transcriptSpeakers], 25);
      notionCtx = precomputedNotionContext;
      let lookupSignal = signal;
      if (!notionCtx) {
        const controller = new AbortController();
        lookupSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
        // Preparation is not chargeable. Cancelling it must not wait for a cooperative resolver.
        const preparation = { cancelled: false, controller };
        this.#active = preparation;
        let onLookupAbort;
        try {
          if (lookupSignal.aborted) return error('cancelled');
          const aborted = new Promise(resolve => {
            onLookupAbort = () => {
              if (this.#active === preparation) this.#active = null;
              resolve(null);
            };
            lookupSignal.addEventListener('abort', onLookupAbort, { once: true });
          });
          const lookup = this.#notionService.resolveContextForPrompt({
            transcriptText: hasTranscript ? snapshot.text : '',
            queryText,
            sessionId: hasTranscript ? (snapshot.meetingId || '') : '',
            meetingTitle: cleanMeetingTitle,
            attendees: effectiveAttendees,
            notionOnly: isNotionOnly,
            command,
            signal: lookupSignal
          });
          notionCtx = await Promise.race([lookup, aborted]);
        } catch (cause) {
          if (lookupSignal.aborted) return error('cancelled');
          throw cause;
        } finally {
          if (onLookupAbort) lookupSignal.removeEventListener('abort', onLookupAbort);
          if (this.#active === preparation) this.#active = null;
        }
      }
      if (lookupSignal?.aborted) return error('cancelled');
      if (latency && typeof notionCtx?.retrievalMs === 'number') {
        latency.retrieval_ms = notionCtx.retrievalMs;
      }
      if (!notionCtx || notionCtx.ok === false) {
        return error(notionCtx?.code || 'notion_unavailable');
      }
      if (typeof this.#notionService.getPinRevision === 'function' &&
          this.#notionService.getPinRevision() !== notionCtx.pinRevision) return error('stale_notion_index');
      if (typeof this.#notionService.getIndexVersion === 'function' &&
          this.#notionService.getIndexVersion() !== notionCtx.indexVersion) return error('stale_notion_index');
      const needsPick = notionCtx.status === 'ambiguous' ||
        (notionCtx.status === 'unmatched' && notionCtx.needsClientPick === true && Array.isArray(notionCtx.candidates) && notionCtx.candidates.length > 0 && !(notionCtx.snippets?.length));
      if (needsPick) {
        return error('notion_ambiguous_client', null, { candidates: notionCtx.candidates || [] });
      }
    }

    if (!sourceStillCurrent()) return error('stale_context');

    // Fail closed before the HTTP call; reserve accounting is persisted across restarts.
    const reserveStarted = latency ? performance.now() : null;
    const budgetParts = [
      snapshot.text,
      memoryContext?.digestText ? String(memoryContext.digestText).slice(0, 3200) : '',
      followUpContext?.previousAnswer ? String(followUpContext.previousAnswer).slice(0, 3500) : '',
      notionCtx?.promptContextText || ''
    ].filter(Boolean);
    const budgetContextText = budgetParts.join('\n').slice(0, 16384);
    const allowance = this.#budgetGuard ? this.#budgetGuard.reserve({
      meetingId: snapshot.meetingId,
      context: budgetContextText,
      modelId: command.model || undefined,
      maxOutputTokens: Number.isInteger(command.maxOutputTokens) ? command.maxOutputTokens : undefined,
      maxCostUsd: typeof command.maxCostUsd === 'number' ? command.maxCostUsd : undefined
    }) : null;
    if (latency && this.#budgetGuard) latency.budget_reserve_ms = performance.now() - reserveStarted;
    if (allowance && !allowance.ok) return error(allowance.code);
    const controller = new AbortController();
    const job = { id: ++this.#serial, cancelled: false, stale: false, controller };
    const onExternalAbort = () => { job.cancelled = true; controller.abort(); };
    signal?.addEventListener('abort', onExternalAbort, { once: true });
    const jobId = `manual-${job.id}`;
    this.#active = job;
    this.#lastAttemptMs = now;
    this.#requests++;  // Count attempts, including failed HTTP; spending is never silently retried.
    let settled = false;
    let lastDeltaAt = null;
    let firstDeltaSeen = false;
    let streamedChars = 0;
    let headersReceived = false;
    let genTimings = null;
    try {
      if (signal?.aborted) { job.cancelled = true; return error('cancelled', jobId); }
      // Acknowledge only an accepted, chargeable request. No transcript is exposed.
      if (onAccepted) onAccepted(Object.freeze({commandId, requestNumber: this.#requests, jobId}));
      if (!sourceStillCurrent()) return error('stale_context', jobId);
      const modelStarted = latency ? performance.now() : null;
      genTimings = {};
      const syncGenTimings = () => {
        if (typeof genTimings?.headers_ms === 'number' && Number.isFinite(genTimings.headers_ms) && genTimings.headers_ms >= 0) {
          headersReceived = true;
        }
        if (!latency || !genTimings) return;
        if (Number.isFinite(genTimings.max_chunk_gap_ms)) latency.max_chunk_gap_ms = genTimings.max_chunk_gap_ms;
        if (typeof genTimings.headers_ms === 'number' && Number.isFinite(genTimings.headers_ms)) latency.headers_ms = genTimings.headers_ms;
        if (typeof genTimings.socket_reused === 'boolean') latency.socket_reused = genTimings.socket_reused;
      };
      const forwardDelta = typeof onDelta === 'function'
        ? ev => {
            if (job.cancelled || this.#closed || signal?.aborted) return;
            if (job.stale || !sourceStillCurrent()) {
              job.stale = true;
              controller.abort();
              return;
            }
            const deltaAt = performance.now();
            if (latency && lastDeltaAt !== null) latency.max_text_gap_ms = Math.max(latency.max_text_gap_ms || 0,deltaAt-lastDeltaAt);
            lastDeltaAt = deltaAt;
            if (!firstDeltaSeen) {
              firstDeltaSeen = true;
              headersReceived = true;
              if (latency) latency.ttft_ms = genTimings?.ttft_ms ?? (performance.now() - modelStarted);
            }
            if (typeof ev?.delta === 'string') streamedChars += ev.delta.length;
            else if (typeof ev?.text === 'string' && ev.text.length > streamedChars) streamedChars = ev.text.length;
            onDelta({ jobId, commandId, delta: ev?.delta ?? '', text: ev?.text ?? '' });
          }
        : undefined;
      // Measure event-loop stalls separately from inter-chunk and text gaps.
      let tick = performance.now();
      const probe = latency && forwardDelta ? setInterval(()=>{
        const at = performance.now();
        latency.max_loop_lag_ms = Math.max(latency.max_loop_lag_ms || 0,at-tick-100);
        tick=at;
      },100).unref() : null;
      let response;
      try {
        response = await this.#generate({
          context: snapshot.text, commandId, command, signal: controller.signal,
          ...(notionCtx ? { notionContext: notionCtx } : {}),
          ...(memoryContext ? { memoryContext } : {}),
          ...(followUpContext ? { followUpContext } : {}),
          ...(wrapUpMode ? { wrapUpMode: true } : {}),
          ...(genTimings ? { timings: genTimings } : {}),
          ...(forwardDelta ? { onDelta: forwardDelta } : {})
        });
      } finally {
        if (probe) clearInterval(probe);
        if (latency) latency.generation_ms = performance.now() - modelStarted;
        syncGenTimings();
      }
      // Usage is optional; when unavailable the full pre-reserved amount remains
      // charged, even if the request was cancelled or its response was stale.
      const providerUsage = response && typeof response === 'object' ? response.usage : null;
      const providerTimings = genTimings && (typeof genTimings.ttft_ms === 'number' || typeof genTimings.headers_ms === 'number')
        ? genTimings
        : (response && typeof response === 'object' ? response.timings : null);
      if (latency && providerUsage) {
        latency.input_tokens = Number.isSafeInteger(providerUsage.input_tokens) && providerUsage.input_tokens >= 0 ? providerUsage.input_tokens : null;
        latency.output_tokens = Number.isSafeInteger(providerUsage.output_tokens) && providerUsage.output_tokens >= 0 ? providerUsage.output_tokens : null;
        const rTokens = providerUsage.output_tokens_details?.reasoning_tokens;
        latency.reasoning_tokens = Number.isSafeInteger(rTokens) && rTokens >= 0 ? rTokens : 0;
      }
      if (latency && providerTimings) {
        if (typeof providerTimings.headers_ms === 'number' && Number.isFinite(providerTimings.headers_ms)) latency.headers_ms = providerTimings.headers_ms;
        if (typeof providerTimings.socket_reused === 'boolean') latency.socket_reused = providerTimings.socket_reused;
        const ttft = typeof providerTimings.ttft_ms === 'number' && Number.isFinite(providerTimings.ttft_ms)
          ? providerTimings.ttft_ms
          : (typeof providerTimings.headers_ms === 'number' && Number.isFinite(providerTimings.headers_ms) ? providerTimings.headers_ms : null);
        if (ttft !== null) latency.ttft_ms = ttft;
      }
      const settleStarted = latency ? performance.now() : null;
      const settledOk = !allowance || this.#budgetGuard.settle({reservationId:allowance.reservationId,usage:providerUsage});
      if (latency && this.#budgetGuard) latency.budget_settle_ms = performance.now() - settleStarted;
      if (!settledOk) return error('budget_unavailable',jobId);
      settled = true;
      if (job.cancelled || this.#closed) return error('cancelled', jobId);
      if (job.stale || !sourceStillCurrent()) return error('stale_context', jobId);
      if (notionCtx && this.#notionService) {
        const curVersion = this.#notionService.getIndexVersion();
        if (curVersion !== notionCtx.indexVersion ||
            (typeof this.#notionService.getPinRevision === 'function' && this.#notionService.getPinRevision() !== notionCtx.pinRevision)) {
          const stNow = this.#notionService.status?.();
          return error(stNow?.errorCode === 'notion_unauthorized' ? 'notion_unauthorized' : 'stale_notion_index', jobId);
        }
      }
      const value = typeof response === 'string' ? response.trim() : typeof response?.text === 'string' ? response.text.trim() : '';
      const fullValue = typeof response === 'object' && typeof response?.fullText === 'string' ? response.fullText.trim() : '';
      const shortComplete = typeof response === 'object' && response?.shortComplete === false ? false : true;
      const needsFull = typeof response === 'object' && response?.needsFull === true;
      const maxFullChars = Math.max(maxAnswerChars, 6000);
      if (!value || value.length > maxAnswerChars || value.includes('\0')) {
        if (latency) latency.ai_diag = !value ? 'empty_answer' : value.includes('\0') ? 'invalid_answer' : 'short_answer_too_long';
        return error('ai_unavailable', jobId);
      }
      if (fullValue && (fullValue.length > maxFullChars || fullValue.includes('\0'))) {
        if (latency) latency.ai_diag = fullValue.includes('\0') ? 'invalid_answer' : 'full_answer_too_long';
        return error('ai_unavailable', jobId);
      }
      // Internal callback stays in-process; raw transcript is never added to hint.ready.
      if (onProcessedContext) { try { onProcessedContext(snapshot.text); } catch {} }
      return Object.freeze({ ok: true, hint: Object.freeze({
        schemaVersion: 1, type: 'hint.ready', jobId,
        // No raw meeting ID in the cross-process UI protocol or disk diagnostics.
        sessionId: this.#sessionId,
        sourceContextId: createHash('sha256').update(JSON.stringify([snapshot.meetingId,snapshot.epoch,snapshot.changeSequence,snapshot.chunks.map(c=>[c.chunkId,c.revision])])).digest('hex').slice(0,16),
        sourceRevision: snapshot.changeSequence,
        sourceEndSeconds: snapshot.latestEndSeconds,
        receivedAt: new Date(this.#clock()).toISOString(),
        sourceChunkIds: Object.freeze(snapshot.chunks.map(c => c.chunkId)),
        shortAnswer: value,
        shortAnswerIsComplete: shortComplete,
        ...(needsFull ? { needsFullView: true } : {}),
        ...(fullValue && fullValue !== value ? { fullResultMarkdown: fullValue } : {}),
        ...(notionCtx ? (() => {
          const meta = notionCtx.notionMeta || buildNotionMeta(notionCtx, { sourceOrigin: 'current_retrieval' });
          return {
            notionUsed: meta.used,
            notionStatus: meta.status,
            notionClient: meta.resolvedClient,
            notionIndexVersion: meta.indexVersion,
            notionSources: meta.sources,
            notionConflicts: meta.conflicts,
            notionMeta: meta
          };
        })() : {}),
        outputMode: command.outputMode ?? 'both',
        stale: false, origin: this.#origin, commandId
      }),
      ...(wrapUpMode && typeof response === 'object' ? {
        wrapUp: Object.freeze({
          title: String(response.title || 'Podsumowanie spotkania'),
          summaryMarkdown: String(response.summaryMarkdown || value),
          actionItemsMarkdown: String(response.actionItemsMarkdown || ''),
          emailDraftMarkdown: String(response.emailDraftMarkdown || ''),
          notionBodyMarkdown: String(response.notionBodyMarkdown || fullValue || value)
        })
      } : {}) });
    } catch (cause) {
      if (Number.isInteger(cause?.streamedChars) && cause.streamedChars > streamedChars) {
        streamedChars = cause.streamedChars;
      }
      if (Number.isInteger(cause?.status) && cause.status >= 200 && cause.status < 300) {
        headersReceived = true;
      }
      const code = job.cancelled || this.#closed ? 'cancelled'
        : job.stale ? 'stale_context'
        : toAiErrorCode(cause?.message);
      if (code === 'ai_unavailable' && latency) {
        const httpDetail = cause?.message === 'openai_request_failed' && Number.isInteger(cause?.status) && cause.status > 0
          ? `http_${cause.status}`
          : '';
        const detail = AI_DIAGNOSTICS.has(httpDetail)
          ? httpDetail
          : (AI_DIAGNOSTICS.has(cause?.message) ? cause.message : cause?.code);
        latency.ai_diag = AI_DIAGNOSTICS.has(detail) ? detail : 'other_error';
        if (Number.isInteger(cause?.streamedChars) && cause.streamedChars > 0) {
          latency.streamed_chars = cause.streamedChars;
        }
      }
      return error(code, jobId);
    } finally {
      signal?.removeEventListener('abort', onExternalAbort);
      if (allowance && !settled) {
        const receivedOutput = firstDeltaSeen || streamedChars > 0;
        const receivedHeaders = headersReceived || (typeof genTimings?.headers_ms === 'number' && Number.isFinite(genTimings.headers_ms) && genTimings.headers_ms >= 0);
        if (!receivedOutput && !receivedHeaders) {
          // Pre-first-byte cancel or connection/pre-flight failure: refund 100% of reservation.
          this.#budgetGuard.settle({ reservationId: allowance.reservationId, refund: true });
        } else if (receivedOutput) {
          // Interrupted SSE stream after deltas: settle realistic estimated tokens instead of burning full ceiling.
          this.#budgetGuard.settle({
            reservationId: allowance.reservationId,
            estimatedOutputTokens: Math.max(1, Math.ceil(streamedChars / 3))
          });
        } else {
          this.#budgetGuard.settle({ reservationId: allowance.reservationId });
        }
      }
      if (this.#active === job) this.#active = null;
    }
  }
}
export function isKnownHintError(code) { return ERROR_CODES.has(code); }

export function createDeltaEmitter({ emit, operationId = null, commandId, maxStreamChars = 12000, intervalMs = 32 } = {}) {
  let seq = 0;
  let totalChars = 0;
  let truncatedNotified = false;
  let pending = '';
  let jobIdRef = null;
  let timer = null;
  let closed = false;
  let lastSentAt = 0;

  function flush() {
    if (timer) { clearTimeout(timer); timer = null; }
    if (closed || !jobIdRef) { pending = ''; return; }
    if (!pending && truncatedNotified) return;
    const isTrunc = totalChars > maxStreamChars;
    if (!pending && !isTrunc) return;
    // The Windows receiver accepts at most 2000 UTF-16 units per message.
    // Split large SSE bursts without breaking a surrogate pair.
    let rest = pending;
    pending = '';
    if (isTrunc) truncatedNotified = true;
    lastSentAt = Date.now();
    do {
      let end = Math.min(2000, rest.length);
      if (end < rest.length && /[\uD800-\uDBFF]/.test(rest[end - 1])) end--;
      const delta = rest.slice(0, end);
      rest = rest.slice(end);
      emit({
        schemaVersion: 1, type: 'hint.delta', operationId, jobId: jobIdRef,
        commandId, seq: ++seq, delta,
        ...(isTrunc && !rest ? { truncated: true } : {})
      });
    } while (rest && !closed);
  }

  return {
    push({ jobId, delta }) {
      if (closed || typeof delta !== 'string' || !delta) return;
      const safe = delta.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
      if (!safe) return;
      if (jobIdRef && jobId !== jobIdRef) return;
      jobIdRef = jobId;
      if (totalChars >= maxStreamChars) {
        totalChars += safe.length;
        if (!truncatedNotified) flush();
        return;
      }
      const room = maxStreamChars - totalChars;
      let slice = safe.length > room ? safe.slice(0, room) : safe;
      if(safe.length>room&&/[\uD800-\uDBFF]$/.test(slice))slice=slice.slice(0,-1);
      totalChars += safe.length;
      pending += slice;
      // Keep short replies responsive, then batch sustained streams to limit UI work.
      const cadence = totalChars <= 240 && intervalMs === 32 ? 16 : intervalMs;
      if (seq === 0 || Date.now() - lastSentAt >= cadence) {
        flush();
      } else if (!timer) {
        timer = setTimeout(flush, Math.max(10, cadence - (Date.now() - lastSentAt)));
        timer.unref?.();
      }
    },
    stop() {
      closed = true;
      pending = '';
      if (timer) { clearTimeout(timer); timer = null; }
    }
  };
}
