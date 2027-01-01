import {createProgress,canIncrement} from './incremental-context.mjs';
import {createCaptureStats,readTranscript} from './capture-policy.mjs';
import {createHash,randomUUID} from 'node:crypto';
import {createPrivacyGate} from './privacy-gate.mjs';
import {getCommand, createAdHocCommand, normalizeCommandRole} from '../live/commands.mjs';
import { createDeltaEmitter } from '../live/manual-hint-service.mjs';
import { boundLiveContext } from '../live/bounded-live-context.mjs';
import { buildWorkerLatency } from '../live/latency-metrics.mjs';
import {selectTranscriptContext} from '../live/transcript-context.mjs';
import {isNearlyIdenticalAutoContext} from '../live/auto-context-similarity.mjs';
import {extractSpeakersFromText, mergeSpeakerLists} from '../live/meeting-memory.mjs';
import {createMeetingIdentityResolver, extractExternalMeetingId} from './meeting-identity.mjs';

const NOTICES = new Set(['clipboard_not_restored', 'focus_not_restored', 'previous_state_recovered']);
function selectRequestedChunks(frame, windowSeconds, selectedChunkIds, maxChars) {
  if (selectedChunkIds === null || selectedChunkIds === undefined) {
    return { active: false, ok: true, chunks: null, text: null };
  }
  if (!Array.isArray(selectedChunkIds) || selectedChunkIds.length === 0) {
    return { active: true, ok: false, chunks: [], text: '' };
  }
  const snap = {
    text: typeof frame?.text === 'string' ? frame.text : '',
    chunks: Array.isArray(frame?.chunks) ? frame.chunks : []
  };
  const bounded = boundLiveContext(snap, windowSeconds, selectedChunkIds);
  if (bounded.invalidChunkSelection || !Array.isArray(bounded.chunks) || bounded.chunks.length === 0 || typeof bounded.text !== 'string' || !bounded.text.trim()) {
    return { active: true, ok: false, chunks: [], text: '' };
  }
  return {
    active: true,
    ok: true,
    chunks: bounded.chunks,
    text: selectTranscriptContext(bounded.text, maxChars)
  };
}
const safeDiag = value => (typeof value === 'string' && /^[A-Za-z0-9_:=;,.-]{1,300}$/.test(value) ? value : null);
const sanitizeTitle = (value, maxLen = 120) => (
  typeof value === 'string'
    ? value.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen)
    : ''
);
const needsClientPicker = ctx => Boolean(
  ctx && (
    ctx.status === 'ambiguous' ||
    (ctx.status === 'unmatched' && ctx.needsClientPick === true && Array.isArray(ctx.candidates) && ctx.candidates.length > 0 && !(ctx.snippets?.length))
  )
);

const TIMING_FIELDS = ['worker_spawn_ms','observe_ms','expand_ms','tab_switch_ms','read_ms','settle_ms','restore_ms','obs_count','reader','retrieval_ms','open_live_ms'];
function mergeTiming(latency, timing) {
  if (!timing || typeof timing !== 'object') return;
  for (const key of TIMING_FIELDS) {
    if (timing[key] !== undefined && timing[key] !== null) latency[key] = timing[key];
  }
}

function resolveDesktopCommand(commandId, commandRegistry, { adHocInstruction = null, roleOverride = null, useNotion = null } = {}) {
  const baseCmd = commandId === 'adhoc'
    ? createAdHocCommand(adHocInstruction, { role: roleOverride ?? 'auto', useNotion: useNotion === true })
    : getCommand(commandId, commandRegistry);
  if (commandId !== 'adhoc' && (roleOverride || useNotion !== null)) {
    return Object.freeze({
      ...baseCmd,
      ...(roleOverride ? { role: normalizeCommandRole(roleOverride) } : {}),
      ...(useNotion !== null ? { useNotion: useNotion === true } : {})
    });
  }
  return baseCmd;
}

export function createDesktopRequests({incremental=false,monitor,reader, session, service, emit, demo=false, confirmBoundaries=false, approvalMs=60000, maxContextAgeMs=90000, now=() => Date.now(), commandRegistry=null, prewarmAi=null, notionService=null, meetingMemory=null, meetingIdentity=createMeetingIdentityResolver()}) {
  let active = null;
  const progress=createProgress();
  const enabled=()=>incremental&&meetingMemory?.isEnabled?.()!==false;
  function unchanged(operationId,cmd,plan){
    const hint={shortAnswer:plan.answer};
    recordExchange({commandId:cmd.id,instruction:cmd.title,hint,meetingId:lastCaptured.meetingMeta.meetingId});
    emit({type:'desktop.skipped',operationId,code:'no_new_context',manual:true,reusableContext:true,
      commandId:cmd.id,previousAnswer:plan.answer});
  }
  let lastCaptured = null;
  let lastAutoContext = null;
  let lastExchange = null;
  let activeWindowTitle = '';
  let silentCaptureInFlight = false;
  let silentCaptureJob = null;
  const usedIds = new Set();

  function invalidateConversation() {
    progress.clear();
    lastCaptured = lastAutoContext = lastExchange = null;
    activeWindowTitle = '';
    meetingMemory?.reset?.();
    notionService?.setPinnedClient?.('');
    session.clear();
  }

  function identify(frame) {
    const previous = meetingIdentity.current?.();
    const meta = meetingIdentity.resolve(frame);
    if (previous && meta.changed) {
      invalidateConversation();
      if (confirmBoundaries) emit({type:'desktop.newMeeting', epoch:meta.epoch});
    }
    return meta;
  }

  // This is a local identity decision, never permission to send a prompt.
  function askBoundary(job, operationId) {
    return new Promise(resolve => {
      const id = randomUUID();
      const signal = job.controller.signal;
      const finish = answer => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        job.boundary = null;
        resolve(answer);
      };
      const abort = () => finish('cancel');
      const timer = setTimeout(abort, approvalMs);
      job.boundary = {id,finish};
      signal.addEventListener('abort',abort,{once:true});
      emit({type:'desktop.boundary',operationId,boundaryId:id});
    });
  }

  async function abortSilentRefresh(callerSignal = null) {
    const current = silentCaptureJob;
    if (!current) return;
    try { current.controller.abort(); } catch {}
    if (!callerSignal) {
      await current.promise.catch(() => {});
      return;
    }
    if (callerSignal.aborted) return;
    let cancelled;
    try {
      await Promise.race([
        current.promise.catch(() => {}),
        new Promise(resolve => {
          cancelled = resolve;
          callerSignal.addEventListener('abort', cancelled, { once: true });
        })
      ]);
    } finally {
      callerSignal.removeEventListener('abort', cancelled);
    }
  }

  async function captureWithAutoOpen({
    operationId,
    maxTokens,
    maxChars,
    onCaptured,
    signal,
    latency,
    automatic = false
  } = {}) {
    let cap = await readTranscript(reader,{ signal, onCaptured, maxTokens, maxChars });
    if (signal.aborted || cap?.ok) return cap;
    const diag = String(cap?.diag || '');
    const canAutoOpen = !automatic &&
      cap?.code === 'no_active_recording' &&
      /^obs:live_panel_closed(?:[,;]|$)/.test(diag) &&
      typeof reader.openLiveSurface === 'function';
    if (!canAutoOpen) return cap;

    emit({ type: 'desktop.stage', operationId, stage: 'opening_live_panel' });
    const openStarted = performance.now();
    const opened = await reader.openLiveSurface({ signal }).catch(() => ({ ok: false, code: 'open_failed' }));
    if (latency) latency.open_live_ms = Math.round((performance.now() - openStarted) * 100) / 100;
    if (signal.aborted) return { ok: false, code: 'cancelled' };
    if (!opened?.ok) return cap;

    try {
      cap = await readTranscript(reader,{ signal, onCaptured, maxTokens, maxChars });
      // Only the worker retries reads, while pinned to the observed recording.
      // Reopening here after user_changed could silently switch to another meeting.
      if (cap && typeof cap === 'object') {
        const suffix = 'auto_open_live=1';
        const nextDiag = safeDiag(cap.diag ? `${cap.diag},${suffix}` : suffix);
        if (nextDiag) cap = { ...cap, diag: nextDiag };
      }
    } finally {
      if (typeof reader.minimizeLiveSurface === 'function') {
        // Keep the operation lock through hide. A verify on the same STA would otherwise race it.
        const hidden = await Promise.resolve().then(()=>reader.minimizeLiveSurface()).catch(()=>null);
        if (cap?.ok && !hidden?.ok) {
          cap={ok:false,code:'restore_unconfirmed',diag:'hide:' +
            (/^[a-z_]{1,40}$/.test(hidden?.code) ? hidden.code : 'failed')};
        }
      }
    }
    return cap;
  }

  function tryAcquireOperation(operationId) {
    if (!/^[a-f0-9]{32}$/.test(operationId ?? '') || usedIds.has(operationId)) {
      return null;
    }
    if (usedIds.size >= 4096) {
      emit({ type: 'desktop.error', operationId, code: 'quota_exceeded' });
      return null;
    }
    if (active) {
      usedIds.add(operationId);
      emit({
        type: 'desktop.error',
        operationId,
        code: 'busy',
        ...(lastCaptured ? { reusableContext: true } : {})
      });
      return null;
    }
    usedIds.add(operationId);
    const job = { operationId, controller: new AbortController(), decision: null };
    active = job;
    monitor?.begin(operationId);
    return job;
  }

  function buildNotionHints({ text = '', windowTitle = '', frameMeetingTitle = '' } = {}) {
    const memSpeakers = meetingMemory?.getStats?.().speakers || [];
    const textSpeakers = text ? extractSpeakersFromText(text, 25) : [];
    const attendees = mergeSpeakerLists([memSpeakers, textSpeakers], 25);
    const meetingTitle = sanitizeTitle(
      frameMeetingTitle || windowTitle || activeWindowTitle || lastCaptured?.meetingTitle || lastCaptured?.windowTitle || '',
      120
    );
    return { meetingTitle, attendees };
  }

  function recordAiErrorDiag(code, latencyObj, cleanDiag, startedAt) {
    if (!code || !/^ai_|^command_failed$/.test(code)) return;
    try {
      reader?.writeDiag?.({
        kind: 'ai_error',
        ok: false,
        code,
        diag: typeof latencyObj?.ai_diag === 'string' && latencyObj.ai_diag ? latencyObj.ai_diag : (cleanDiag || undefined),
        timing: {
          api_attempts: Number.isInteger(latencyObj?.api_attempts) ? latencyObj.api_attempts : 0,
          capture_ms: Math.round((latencyObj?.capture_ms || 0) * 100) / 100,
          generation_ms: typeof latencyObj?.generation_ms === 'number' ? Math.round(latencyObj.generation_ms * 100) / 100 : 0,
          headers_ms: typeof latencyObj?.headers_ms === 'number' ? Math.round(latencyObj.headers_ms * 100) / 100 : 0,
          ttft_ms: typeof latencyObj?.ttft_ms === 'number' ? Math.round(latencyObj.ttft_ms * 100) / 100 : 0,
          worker_ms: Math.round((performance.now() - startedAt) * 100) / 100,
          ...(Number.isInteger(latencyObj?.streamed_chars) ? { streamed_chars: latencyObj.streamed_chars } : {})
        }
      });
    } catch {}
  }

  function createErrorEmitter(operationId, latencyObj, startedAt, includeReusable = false) {
    return (code, jobId, diag) => {
      const cleanDiag = safeDiag(diag);
      recordAiErrorDiag(code, latencyObj, cleanDiag, startedAt);
      emit({
        type: 'desktop.error',
        operationId,
        code,
        jobId,
        ...(includeReusable ? { reusableContext: Boolean(lastCaptured) } : {}),
        ...(cleanDiag ? { diag: cleanDiag } : {}),
        latency: buildWorkerLatency(latencyObj, { operationId, started: startedAt })
      });
    };
  }

  async function resolvePrecomputedNotion({
    operationId,
    transcriptText = '',
    queryText = '',
    sessionId = '',
    meetingTitle = '',
    attendees = [],
    notionOnly = false,
    command,
    errorFn,
    silent = false,
    signal = undefined
  }) {
    const ctx = await notionService.resolveContextForPrompt({
      transcriptText,
      queryText,
      sessionId,
      meetingTitle,
      attendees,
      allowExternalEmbedding: false,
      notionOnly,
      command,
      signal
    });
    if (!ctx?.ok) {
      const code = ctx?.code || 'notion_unavailable';
      if (!silent) errorFn(code);
      return { ok: false, code };
    }
    if (needsClientPicker(ctx)) {
      const candidates = ctx.candidates || [];
      if (!silent) {
        emit({ type: 'notion.ambiguous', operationId, candidates });
        errorFn('notion_ambiguous_client');
      }
      return { ok: false, code: 'notion_ambiguous_client', ambiguous: true, candidates };
    }
    const meta = {
      status: ctx.status,
      client: ctx.resolvedClient || null,
      indexVersion: ctx.indexVersion ?? 0,
      conflictsCount: (ctx.conflicts || []).length,
      sources: (ctx.snippets || []).map(s => ({
        title: s.title, url: s.url, meetingDate: s.meetingDate, evidenceKind: s.evidenceKind, excerpt: s.excerpt
      }))
    };
    return {
      ok: true,
      retrievalMs: typeof ctx.retrievalMs === 'number' ? ctx.retrievalMs : null,
      precomputedNotionContext: ctx,
      notionPreviewMeta: meta
    };
  }

  function emitMemoryStatus() {
    if (meetingMemory && typeof meetingMemory.getStats === 'function') {
      emit({ type: 'memory.status', ...meetingMemory.getStats() });
    }
  }

  function recordExchange({ commandId, instruction = '', hint, wrapUp = null, sourceKind = 'fireflies', meetingId = 'desktop' }) {
    if (!hint) return;
    const answerText = String(hint.fullResultMarkdown || hint.shortAnswer || '').trim();
    if (!answerText) return;
    const emailDraft = wrapUp && typeof wrapUp.emailDraftMarkdown === 'string'
      ? wrapUp.emailDraftMarkdown.trim().slice(0, 4500)
      : '';
    const fullWrapText = emailDraft
      ? `${answerText}\n\n### Szkic wiadomości\n${emailDraft}`.slice(0, 8000)
      : answerText;
    lastExchange = {
      commandId,
      shortAnswer: String(hint.shortAnswer || '').trim(),
      fullText: fullWrapText,
      question: String(instruction || commandId || '').trim(),
      sourceKind,
      meetingId,
      turns: [{ role: 'assistant', text: answerText.slice(0, 1800) }],
      createdAt: now()
    };
  }

  function buildMemoryForPrompt(recentText, command) {
    if (!meetingMemory || !meetingMemory.isEnabled?.()) return null;
    if (command?.id === 'answer-short' || command?.profile === 'short') {
      // Short live nudges keep ultra-low latency with recent utterance context only unless explicitly extended.
      return null;
    }
    const digest = meetingMemory.buildMemoryDigest({ recentText, maxEarlierChars: 2400 });
    return digest?.hasEarlierMemory ? digest : null;
  }

  function cancel() {
    if (!active || active.controller.signal.aborted) return false;
    lastCaptured = null;
    active.controller.abort();
    service.cancel();
    return true;
  }

  function requestPrivacyApproval({ job, signal, operationId, commandId, previewText, notices = [], notionMeta = null }) {
    let pendingDecision;
    const waitDecision = id => new Promise(resolve => {
      const finish = decision => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        job.decision = null;
        resolve(decision);
      };
      const abort = () => finish(null);
      const timer = setTimeout(abort, approvalMs);
      job.decision = { id, finish };
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    });
    const gate = createPrivacyGate({
      // Create the decision slot before sending the preview to the local UI.
      showPreview: async ({ id, context: shown }) => {
        pendingDecision = waitDecision(id);
        const notice = (notices ?? []).find(code => NOTICES.has(code));
        emit({
          type: 'desktop.preview',
          operationId,
          approvalId: id,
          context: shown,
          ...(notice ? { notice } : {}),
          ...(notionMeta ? { notion: notionMeta } : {})
        });
      },
      requestDecision: () => pendingDecision
    });
    return gate({ context: String(previewText ?? '').replaceAll('\r\n', '\n'), commandId, signal });
  }

  async function run(commandId, operationId, { forceFull=false, refresh = false, fast = false, adHocInstruction = null, automatic = false, roleOverride = null, useNotion = null, windowTitle = '', selectedChunkIds = null } = {}) {
    const job = tryAcquireOperation(operationId);
    if (!job) return;
    const previousCapture = automatic ? lastCaptured : null;
    lastCaptured = null; // A fresh capture supersedes the previous widget result, including on denial.
    const {signal} = job.controller;
    const started = performance.now();
    const latency = {started,api_attempts:0};
    const error = createErrorEmitter(operationId, latency, started, false);
    const hasSelectedChunks = selectedChunkIds !== null && selectedChunkIds !== undefined;
    if (hasSelectedChunks && (!Array.isArray(selectedChunkIds) || selectedChunkIds.length === 0 ||
        selectedChunkIds.some(id => typeof id !== 'string' || !id.trim()))) {
      monitor?.end(active?.operationId);
      active = null;
      return error('empty_context');
    }
    const openPreviewGate = (previewText, notices, notionMeta = null) =>
      requestPrivacyApproval({ job, signal, operationId, commandId, previewText, notices, notionMeta });

    try {
      const cmd = resolveDesktopCommand(commandId, commandRegistry, { adHocInstruction, roleOverride, useNotion });
      const track=enabled()&&!automatic&&!hasSelectedChunks&&canIncrement(cmd);
      const maxContext = cmd.maxContextChars ?? 3000;
      const fullContextCap = Math.max(12000, maxContext);
      const rawChars = Math.min(400000, Math.max(36000, fullContextCap * 3));
      const rawTokens = Math.min(1500, Math.max(600, Math.ceil(rawChars / 24)));
      if (!demo && typeof prewarmAi === 'function') prewarmAi();
      await abortSilentRefresh(signal);
      if (signal.aborted) return error('cancelled');

      let early = null;
      let previewPromise = null;
      let earlyNotionPromise = null;

      const onCaptured = frame => {
        if (!frame?.ok || early || signal.aborted) return;
        const earlyChunks = selectRequestedChunks(frame, cmd.windowSeconds ?? 120, selectedChunkIds, maxContext);
        if (earlyChunks.active && !earlyChunks.ok) return;
        latency.capture_ms = performance.now() - started;
        mergeTiming(latency, frame.timing);
        const contextStart = performance.now();
        const fullContext = earlyChunks.active ? earlyChunks.text : selectTranscriptContext(frame.text, fullContextCap);
        const context = earlyChunks.active ? earlyChunks.text : selectTranscriptContext(fullContext, maxContext);
        latency.context_ms = performance.now() - contextStart;
        const capAt = Number.isFinite(frame.capturedAt) ? frame.capturedAt : now();
        // A provisional frame must never invalidate a previous client's memory.
        const previous=meetingIdentity.current?.();
        const external=extractExternalMeetingId(frame.meetingHint);
        if(previous && external && previous.meetingId!=='ff-'+external)return;
        if ((previous||confirmBoundaries) && meetingIdentity.needsConfirmation?.({
          sourceId: frame.sourceId ?? '',
          text: earlyChunks.active && frame.text ? selectTranscriptContext(frame.text, fullContextCap) : fullContext,
          externalMeetingId: frame.meetingHint ?? '',
          nowMs: capAt
        })) return;
        const idInfo = identify({
          sourceId: frame.sourceId ?? '',
          text: earlyChunks.active && frame.text ? selectTranscriptContext(frame.text, fullContextCap) : fullContext,
          externalMeetingId: frame.meetingHint ?? '',
          nowMs: capAt
        });
        early = {
          context,
          fullContext,
          chunks: earlyChunks.active ? earlyChunks.chunks : (Array.isArray(frame.chunks) ? frame.chunks : null),
          sourceId: frame.sourceId ?? null,
          meetingHint: frame.meetingHint ?? '',
          meetingTitle: sanitizeTitle(frame.meetingTitle || '', 120),
          meetingMeta: idInfo,
          capturedAt: capAt
        };
        if (!fast && !(track&&progress.has(commandId)) && (!cmd.useNotion || !notionService)) {
          previewPromise = openPreviewGate(context, frame.notices);
        } else if (cmd.useNotion && notionService && !demo) {
          const earlyHints = buildNotionHints({
            text: fullContext || context,
            windowTitle,
            frameMeetingTitle: early.meetingTitle
          });
          // Local lookup only. Do not expose results until restore and identity checks pass.
          early.notionHints = earlyHints;
          earlyNotionPromise = resolvePrecomputedNotion({
            operationId,
            transcriptText: context,
            queryText: cmd.id === 'adhoc' ? cmd.instruction : '',
            sessionId: idInfo.meetingId || early.sourceId || '',
            meetingTitle: earlyHints.meetingTitle,
            attendees: earlyHints.attendees,
            command: cmd,
            errorFn: error,
            silent: true,
            signal
          }).catch(err => ({ ok: false, code: err?.message || 'notion_unavailable' }));
        }
      };

      // A translation may use a full panel sample only, never the two-minute dock preview.
      const captureStart=performance.now();
      const prefer = !automatic && !demo && !hasSelectedChunks &&
        (commandId==='answer-short'||(commandId==='translate-fr' && maxContext<=12000));
      const captured = await readTranscript(reader,{
        operationId,
        maxTokens: rawTokens,
        maxChars: rawChars,
        onCaptured,
        signal,
        latency,
        automatic
      },{mode:prefer?'prefer':'standard',commandId,standard:captureWithAutoOpen});
      if(signal.aborted)return error('cancelled');
      const elapsed=performance.now()-captureStart;
      stats.add(captured?.passiveMethod??'standard',captured?.ok,elapsed);
      if(!captured?.ok){
        const code=String(captured?.code??'');
        const reason=/^(fireflies_not_running|no_active_recording|source_changed|source_unconfirmed|transcript_closed|transcript_tab_required|multiple_windows|empty_context)$/.test(code)
          ? 'source' : /timeout|hung/.test(code) ? 'timeout' : /restore/.test(code) ? 'restore' : 'reader';
        try{reader.writeDiag?.({kind:'capture_failure',ok:false,code:reason,timing:{elapsed_ms:Math.round(elapsed)}})}catch{}
      }
      if (!early) latency.capture_ms = performance.now() - started;
      mergeTiming(latency, captured?.timing);

      const finalChunkSelection = selectRequestedChunks(captured, cmd.windowSeconds ?? 120, selectedChunkIds, maxContext);
      if (finalChunkSelection.active && !finalChunkSelection.ok) {
        if (previewPromise) {
          const dec = job.decision;
          if (dec) dec.finish(null);
          await previewPromise.catch(() => {});
        }
        return error('empty_context');
      }
      const sourceMismatch = early && captured.ok && (
        (captured.sourceId && early.sourceId !== captured.sourceId) ||
        (captured.meetingHint && early.meetingHint && captured.meetingHint !== early.meetingHint) ||
        (finalChunkSelection.active
          ? finalChunkSelection.text !== early.context
          : (captured.text && selectTranscriptContext(captured.text, fullContextCap) !== early.fullContext))
      );
      if (signal.aborted || !captured.ok || sourceMismatch) {
        if (previewPromise) {
          const dec = job.decision;
          if (dec) dec.finish(null);
          await previewPromise.catch(() => {});
        }
        if (signal.aborted) return error('cancelled');
        return error(sourceMismatch ? 'stale_context' : captured.code, undefined, captured.diag);
      }

      let fullContext = finalChunkSelection.active ? finalChunkSelection.text : early?.fullContext;
      let context = finalChunkSelection.active ? finalChunkSelection.text : early?.context;
      const capTimestamp = Number.isFinite(captured.capturedAt) ? captured.capturedAt : (early?.capturedAt ?? now());
      if (!early) {
        const contextStart = performance.now();
        fullContext = finalChunkSelection.active ? finalChunkSelection.text : selectTranscriptContext(captured.text, fullContextCap);
        context = finalChunkSelection.active ? finalChunkSelection.text : selectTranscriptContext(fullContext, maxContext);
        latency.context_ms = performance.now() - contextStart;
      }
      const identityInput = {
        sourceId: captured.sourceId ?? early?.sourceId ?? '',
        text: finalChunkSelection.active && captured.text ? selectTranscriptContext(captured.text, fullContextCap) : fullContext,
        externalMeetingId: captured.meetingHint ?? early?.meetingHint ?? '',
        nowMs: capTimestamp
      };
      if (confirmBoundaries && !early && meetingIdentity.needsConfirmation(identityInput)) {
        // Keep RAM intact on cancel. Never resolve a background capture on behalf of the user.
        if (automatic) return error('source_unconfirmed');
        reader.writeDiag?.({kind:'meeting_boundary',ok:false,code:meetingIdentity.boundaryReason?.(identityInput) || 'unconfirmed'});
        // A refresh may display the restored, bounded sample without joining sessions.
        if (refresh) {
          if (signal.aborted) return error('cancelled');
          if (!Number.isFinite(captured.capturedAt) || now()<capTimestamp || now()-capTimestamp>maxContextAgeMs) return error('stale_context');
          lastExchange=null;
          emit({type:'desktop.localFragment',operationId,context:context.slice(-12000)});
          return;
        }
        const answer = await askBoundary(job,operationId);
        if (signal.aborted || answer === 'cancel') return error('cancelled');
        identityInput.confirmedContinuation = answer === 'continue';
        fast = false;
      }
      const previousIdentity = meetingIdentity.current?.();
      const idInfo = early?.meetingMeta ?? identify(identityInput);
      if (confirmBoundaries && !early && previousIdentity && idInfo.changed) {
        if (automatic) return error('source_unconfirmed');
        fast = false;
      }
      const meetingSummary = Object.freeze({
        id: idInfo.meetingId,
        epoch: idInfo.epoch,
        stability: idInfo.stability,
        changed: idInfo.changed
      });

      if (automatic && lastAutoContext && lastAutoContext.meetingId === idInfo.meetingId && isNearlyIdenticalAutoContext(lastAutoContext.text, context)) {
        if (previousCapture && previousCapture.meetingMeta?.meetingId === idInfo.meetingId &&
            previousCapture.sourceId === (captured.sourceId ?? early?.sourceId ?? null) &&
            now() - previousCapture.capturedAt <= maxContextAgeMs * 2) lastCaptured = previousCapture;
        emit({type:'desktop.skipped', operationId, code:'no_new_context', reusableContext:Boolean(lastCaptured)});
        return;
      }

      const frameTitle = sanitizeTitle(captured.meetingTitle || early?.meetingTitle || '', 120);
      const notionHints = buildNotionHints({
        text: fullContext || context,
        windowTitle,
        frameMeetingTitle: frameTitle
      });
      let plan=track?progress.plan(cmd,idInfo,context,forceFull):null;
      if(plan?.unchanged){
        if(signal.aborted)return error('cancelled');
        if(!demo&&(now()<capTimestamp||now()-capTimestamp>maxContextAgeMs))return error('stale_context');
        // Renew the confirmed sample even if the previous reuse window elapsed in the tray.
        lastCaptured={text:context,sourceKind:'fireflies',sourceId:identityInput.sourceId,
          meetingMeta:idInfo,capturedAt:capTimestamp};
        return unchanged(operationId,cmd,plan);
      }
      let contextToSend = plan?.payload??context;
      let approvalSliced = false;
      let precomputedNotionContext = null;
      let notionPreviewMeta = null;
      const reusableLookup = earlyNotionPromise && early.context === context &&
        early.meetingMeta.meetingId === idInfo.meetingId &&
        early.notionHints.meetingTitle === notionHints.meetingTitle &&
        JSON.stringify(early.notionHints.attendees) === JSON.stringify(notionHints.attendees);
      if (reusableLookup) {
        const preRes = await earlyNotionPromise;
        if (typeof preRes?.retrievalMs === 'number') latency.retrieval_ms = preRes.retrievalMs;
        if (signal.aborted) return error('cancelled');
        if (!preRes?.ok) {
          if (preRes?.ambiguous) {
            emit({ type: 'notion.ambiguous', operationId, candidates: preRes.candidates || [] });
            return error('notion_ambiguous_client');
          }
          return error(preRes?.code || 'notion_unavailable');
        }
        precomputedNotionContext = preRes.precomputedNotionContext;
        if ((typeof notionService.getPinRevision === 'function' &&
             notionService.getPinRevision() !== precomputedNotionContext.pinRevision) ||
            (typeof notionService.getIndexVersion === 'function' &&
             notionService.getIndexVersion() !== precomputedNotionContext.indexVersion)) {
          return error('stale_notion_index');
        }
        if (!fast) notionPreviewMeta = preRes.notionPreviewMeta;
      } else if (!fast && cmd.useNotion && notionService) {
        const preRes = await resolvePrecomputedNotion({
          operationId,
          transcriptText: context,
          queryText: cmd.id === 'adhoc' ? cmd.instruction : '',
          sessionId: idInfo.meetingId || captured.sourceId || early?.sourceId || '',
          meetingTitle: notionHints.meetingTitle,
          attendees: notionHints.attendees,
          command: cmd,
          errorFn: error,
          signal
        });
        if (typeof preRes?.retrievalMs === 'number') latency.retrieval_ms = preRes.retrievalMs;
        if (signal.aborted && !preRes.ok) return error('cancelled');
        if (!preRes.ok) return;
        precomputedNotionContext = preRes.precomputedNotionContext;
        notionPreviewMeta = preRes.notionPreviewMeta;
      }
      if (!fast) {
        // A compare is an explicit user action. Re-read the active source and
        // fail closed unless recording ID, source and preview still match.
        job.verifyPreview = async () => {
          if (idInfo.stability !== 'confirmed_cloud_id' || !captured.sourceId) return false;
          const current = await readTranscript(reader,{ signal, maxTokens: rawTokens, maxChars: rawChars });
          if (!current?.ok || current.sourceId !== captured.sourceId ||
              `ff-${extractExternalMeetingId(current.meetingHint)}` !== idInfo.meetingId ||
              (current.restore && !['restored', 'not_needed'].includes(current.restore.panel)) ||
              (current.effects?.clipboard && current.effects.clipboard !== 'untouched') || current.notices?.length) return false;
          const selection = selectRequestedChunks(current, cmd.windowSeconds ?? 120, selectedChunkIds, maxContext);
          if (!selection.ok) return false;
          const currentFull = selection.active ? selection.text : selectTranscriptContext(current.text, fullContextCap);
          const currentText = selection.active ? selection.text : selectTranscriptContext(currentFull, maxContext);
          return currentText.replaceAll('\r\n', '\n') === context.replaceAll('\r\n', '\n');
        };
        job.previewMeetingId = idInfo.meetingId;
        const approval = await (previewPromise ?? openPreviewGate(contextToSend, captured.notices, notionPreviewMeta));
        if (signal.aborted) return error('cancelled');
        if (!approval.approved) return error('privacy_denied');
        contextToSend = approval.context;
        approvalSliced = Boolean(approval.sliced);
        if(approvalSliced||plan&&approval.context!==plan.payload)plan=null;
        if (approval.sliced && cmd.useNotion && notionService) {
          const sliceRes = await resolvePrecomputedNotion({
            operationId,
            transcriptText: contextToSend,
            queryText: cmd.id === 'adhoc' ? cmd.instruction : '',
            sessionId: idInfo.meetingId || captured.sourceId || early?.sourceId || '',
            meetingTitle: notionHints.meetingTitle,
            attendees: notionHints.attendees,
            command: cmd,
            errorFn: error,
            signal
          });
          if (typeof sliceRes?.retrievalMs === 'number') latency.retrieval_ms = sliceRes.retrievalMs;
          if (signal.aborted && !sliceRes.ok) return error('cancelled');
          if (!sliceRes.ok) return;
          if (JSON.stringify(notionPreviewMeta) !== JSON.stringify(sliceRes.notionPreviewMeta) ||
              precomputedNotionContext.promptContextText !== sliceRes.precomputedNotionContext.promptContextText) {
            return error('stale_notion_index');
          }
          precomputedNotionContext = sliceRes.precomputedNotionContext;
        }
        if (!demo) {
          if (typeof reader.verify === 'function') {
            // Recoverable reader: send exactly the approved preview, but only while the same
            // recording is still active and the preview is recent. Observation only: the
            // Fireflies panel is not opened a second time.
            const capTime = Number.isFinite(captured.capturedAt) ? captured.capturedAt : early?.capturedAt;
            if (!Number.isFinite(capTime) || now() - capTime > maxContextAgeMs) return error('stale_context');
            const current = await reader.verify({signal, sourceId: captured.sourceId ?? early?.sourceId});
            if (signal.aborted) return error('cancelled');
            if (!current.ok) return error(current.code === 'source_changed' ? 'stale_context' : current.code, undefined, current.diag);
          } else {
            const current = await readTranscript(reader,{signal});
            if (signal.aborted) return error('cancelled');
            if (!current.ok || current.sourceId !== captured.sourceId || current.lastSeconds !== captured.lastSeconds ||
                selectTranscriptContext(current.text, maxContext) !== context) return error('stale_context');
          }
        }
      }
      if (!demo && fast && typeof reader.verify === 'function') {
        const age=now()-capTimestamp;
        if (!Number.isFinite(age) || age<0 || age>maxContextAgeMs) return error('stale_context');
        const verified=await reader.verify({signal,sourceId:captured.sourceId ?? early?.sourceId});
        if (!verified?.ok) return error(verified?.code==='source_changed'?'stale_context':verified?.code||'source_unconfirmed');
      }
      if (signal.aborted) return error('cancelled');
      if (!demo && (now()<capTimestamp || now()-capTimestamp>maxContextAgeMs)) return error('stale_context');
      const activeChunks = approvalSliced||plan?.delta ? null : (finalChunkSelection.active ? finalChunkSelection.chunks : (Array.isArray(captured.chunks) ? captured.chunks : early?.chunks ?? null));
      if (!session.update(contextToSend, { meetingId: idInfo.meetingId, epoch: idInfo.epoch, ...(activeChunks ? { chunks: activeChunks } : {}) })) return error('empty_context');
      const memStats = meetingMemory
        ? meetingMemory.ingestCapture({
            meetingId: idInfo.meetingId,
            epoch: idInfo.epoch,
            text: (fast && !finalChunkSelection.active) ? fullContext : (plan?.fresh??contextToSend),
            capturedAt: capTimestamp
          })
        : null;
      // Never append unseen meeting history to an approved preview or a selected slice.
      const memoryContext = !plan && fast && !automatic && !finalChunkSelection.active ? buildMemoryForPrompt(contextToSend, cmd) : null;
      const deltaEmitter = createDeltaEmitter({ emit, operationId, commandId });
      let result;
      let approvedContextMatches = false;
      try {
        result = await service.request({
          commandId,
          ...(plan?{commandOverride:plan.command}:commandId === 'adhoc' || roleOverride || useNotion !== null ? {commandOverride: cmd} : {}),
          ...(hasSelectedChunks && !approvalSliced ? { selectedChunkIds } : {}),
          precomputedNotionContext,
          meetingTitle: notionHints.meetingTitle,
          attendees: notionHints.attendees,
          ...(memoryContext ? { memoryContext } : {}),
          latency,
          signal,
          ...(!fast && !automatic ? { onProcessedContext: processed => { approvedContextMatches = processed === contextToSend; } } : {}),
          onAccepted: data => {
            if (!demo) latency.api_attempts = 1;
            emit({type:'hint.started',...data,operationId});
          },
          onDelta: ev => deltaEmitter.push(ev)
        });
      } finally {
        deltaEmitter.stop();
      }
      if (signal.aborted) return error('cancelled',result.jobId ?? result.hint?.jobId);
      if (!result.ok) {
        if (result.code === 'notion_ambiguous_client' && result.candidates) {
          emit({ type: 'notion.ambiguous', operationId, candidates: result.candidates });
        }
        return error(result.code,result.jobId);
      }
      if(fast||approvedContextMatches)plan?.commit(result.hint);
      if (automatic) lastAutoContext = {meetingId:idInfo.meetingId, text:context};
      lastCaptured = { text: (fast && !finalChunkSelection.active) ? fullContext : (plan?context:contextToSend), chunks: activeChunks, sourceKind: 'fireflies', sourceId: captured.sourceId ?? early?.sourceId ?? null, ...(notionHints.meetingTitle ? { meetingTitle: notionHints.meetingTitle } : {}), meetingMeta: idInfo, capturedAt: capTimestamp };
      if (!automatic) {
        recordExchange({ commandId, instruction: adHocInstruction || cmd.title, hint: result.hint, sourceKind: 'fireflies', meetingId: idInfo.meetingId });
      }
      const notice = (captured.notices ?? []).find(code => NOTICES.has(code));
      emit({...result.hint,...(plan?{range:plan.metrics}:{}),operationId,capturedAt:capTimestamp,meeting:meetingSummary,...(approvedContextMatches ? {approvedContextMatches:true} : {}),...(memStats ? { memoryStats: memStats } : {}),...(memoryContext ? { usedMeetingMemory: true } : {}),...(notice ? {notice} : {}),latency:buildWorkerLatency(latency,{operationId,started,extra:safeDiag(captured.diag)?{diag:safeDiag(captured.diag)}:null})});
    } catch {
      error(signal.aborted ? 'cancelled' : 'command_failed');
    } finally {
      session.clear();
      monitor?.end(active?.operationId);
      active = null;
    }
  }

  async function rerun(commandId, operationId, { forceFull=false, adHocInstruction = null, roleOverride = null, useNotion = null, windowTitle = '', selectedChunkIds = null } = {}) {
    const job = tryAcquireOperation(operationId);
    if (!job) return;
    const {signal} = job.controller;
    const started = performance.now();
    const latency = {started,api_attempts:0,capture_ms:0};
    const error = createErrorEmitter(operationId, latency, started, true);
    try {
      const cmd = resolveDesktopCommand(commandId, commandRegistry, { adHocInstruction, roleOverride, useNotion });
      if (!lastCaptured || !lastCaptured.text) return error('empty_context');
      const hasSelectedChunks = selectedChunkIds !== null && selectedChunkIds !== undefined;
      const rerunChunks = selectRequestedChunks(lastCaptured, cmd.windowSeconds ?? 120, selectedChunkIds, cmd.maxContextChars ?? 3000);
      if (rerunChunks.active && !rerunChunks.ok) return error('empty_context');
      const isClipboardSource = lastCaptured.sourceKind === 'clipboard';
      const reuseWindowMs = isClipboardSource ? Math.max(maxContextAgeMs * 2, 15 * 60 * 1000) : maxContextAgeMs * 2;
      if (now() - lastCaptured.capturedAt > reuseWindowMs) {
        lastCaptured = null;
        return error('stale_context');
      }
      if (!demo && typeof prewarmAi === 'function') prewarmAi();
      if (!demo && !isClipboardSource) {
        await abortSilentRefresh(signal);
        if (signal.aborted) return error('cancelled');
        const verify = reader.verify ?? reader.verifyForReuse;
        if (typeof verify !== 'function' || !lastCaptured.sourceId) {
          lastCaptured = null;
          return error('source_unconfirmed');
        }
        const current = await verify.call(reader,{signal,sourceId:lastCaptured.sourceId});
        if (signal.aborted) return error('cancelled');
        if (!current.ok || now() - lastCaptured.capturedAt > reuseWindowMs) {
          lastCaptured = null;
          return error(current.ok || current.code === 'source_changed' ? 'stale_context' : current.code, undefined, current.diag);
        }
      }
      const context = rerunChunks.active ? rerunChunks.text : selectTranscriptContext(lastCaptured.text, cmd.maxContextChars ?? 3000);
      const rerunMeta = lastCaptured.meetingMeta;
      const plan=enabled()&&!isClipboardSource&&!rerunChunks.active?progress.plan(cmd,rerunMeta,context,forceFull):null;
      if(plan?.unchanged)return unchanged(operationId,cmd,plan);
      if (!session.update(plan?.payload??context, { ...(rerunMeta ? { meetingId: rerunMeta.meetingId, epoch: rerunMeta.epoch } : {}), ...(rerunChunks.active ? { chunks: rerunChunks.chunks } : {}) })) return error('empty_context');
      const memoryContext = (plan || isClipboardSource || rerunChunks.active) ? null : buildMemoryForPrompt(context, cmd);
      const notionHints = buildNotionHints({ text: context, windowTitle });
      const deltaEmitter = createDeltaEmitter({ emit, operationId, commandId });
      let result;
      try {
        result = await service.request({
          commandId,
          commandOverride: plan?.command??cmd,
          ...(hasSelectedChunks ? { selectedChunkIds } : {}),
          meetingTitle: notionHints.meetingTitle,
          attendees: notionHints.attendees,
          ...(memoryContext ? { memoryContext } : {}),
          latency,
          isRerun: true,
          signal,
          onAccepted: data => {
            if (!demo) latency.api_attempts = 1;
            emit({type:'hint.started',...data,operationId});
          },
          onDelta: ev => deltaEmitter.push(ev)
        });
      } finally {
        deltaEmitter.stop();
      }
      if (signal.aborted) return error('cancelled',result.jobId ?? result.hint?.jobId);
      if (!result.ok) {
        if (result.code === 'notion_ambiguous_client' && result.candidates) {
          emit({ type: 'notion.ambiguous', operationId, candidates: result.candidates });
        }
        return error(result.code,result.jobId);
      }
      plan?.commit(result.hint);
      recordExchange({ commandId, instruction: adHocInstruction || cmd.title, hint: result.hint, sourceKind: isClipboardSource ? 'clipboard' : 'fireflies', meetingId: rerunMeta?.meetingId || 'desktop' });
      emit({...result.hint,...(plan?{range:plan.metrics}:{}),operationId,capturedAt:lastCaptured.capturedAt,reusedContext:true,...(isClipboardSource ? { externalSource: true, sourceKind: 'clipboard' } : {}),...(memoryContext ? { usedMeetingMemory: true } : {}),latency:buildWorkerLatency(latency,{operationId,started})});
    } catch {
      error(signal.aborted ? 'cancelled' : 'command_failed');
    } finally {
      session.clear();
      monitor?.end(active?.operationId);
      active = null;
    }
  }

  async function runNotionOnly(commandId, operationId, { adHocInstruction = null, roleOverride = null, windowTitle = '' } = {}) {
    const job = tryAcquireOperation(operationId);
    if (!job) return;
    const {signal} = job.controller;
    const started = performance.now();
    const latency = {started,api_attempts:0,capture_ms:0};
    const error = createErrorEmitter(operationId, latency, started, true);
    try {
      const cmd = resolveDesktopCommand(commandId, commandRegistry, { adHocInstruction, roleOverride, useNotion: true });
      if (!notionService) return error('notion_unavailable');
      if (!demo && typeof prewarmAi === 'function') prewarmAi();
      const notionHints = buildNotionHints({ windowTitle });
      const preRes = await resolvePrecomputedNotion({
        operationId,
        transcriptText: '',
        queryText: cmd.id === 'adhoc' ? cmd.instruction : '',
        sessionId: '',
        meetingTitle: notionHints.meetingTitle,
        attendees: notionHints.attendees,
        notionOnly: true,
        command: cmd,
        errorFn: error,
        signal
      });
      if (typeof preRes?.retrievalMs === 'number') latency.retrieval_ms = preRes.retrievalMs;
      if (signal.aborted) return error('cancelled');
      if (!preRes.ok) return;
      const precomputedNotionContext = preRes.precomputedNotionContext;
      const deltaEmitter = createDeltaEmitter({ emit, operationId, commandId });
      let result;
      try {
        result = await service.request({
          commandId,
          commandOverride: cmd,
          precomputedNotionContext,
          meetingTitle: notionHints.meetingTitle,
          attendees: notionHints.attendees,
          allowEmptyTranscript: true,
          latency,
          signal,
          onAccepted: data => {
            if (!demo) latency.api_attempts = 1;
            emit({type:'hint.started',...data,operationId});
          },
          onDelta: ev => deltaEmitter.push(ev)
        });
      } finally {
        deltaEmitter.stop();
      }
      if (signal.aborted) return error('cancelled',result?.jobId ?? result?.hint?.jobId);
      if (!result.ok) {
        if (result.code === 'notion_ambiguous_client' && result.candidates) {
          emit({ type: 'notion.ambiguous', operationId, candidates: result.candidates });
        }
        return error(result.code,result.jobId);
      }
      recordExchange({ commandId, instruction: adHocInstruction || cmd.title, hint: result.hint, sourceKind: 'notion', meetingId: 'notion-only' });
      emit({...result.hint,operationId,notionOnly:true,reusableContext:Boolean(lastCaptured),latency:buildWorkerLatency(latency,{operationId,started})});
    } catch {
      error(signal.aborted ? 'cancelled' : 'command_failed');
    } finally {
      session.clear();
      monitor?.end(active?.operationId);
      active = null;
    }
  }

  async function followup(operationId, { adHocInstruction = null, roleOverride = null, useNotion = false, windowTitle = '' } = {}) {
    const job = tryAcquireOperation(operationId);
    if (!job) return;
    const {signal} = job.controller;
    const started = performance.now();
    const latency = {started,api_attempts:0,capture_ms:0};
    const error = createErrorEmitter(operationId, latency, started, true);
    try {
      if (!lastExchange || !lastExchange.fullText) return error('empty_context');
      if (lastExchange.sourceKind === 'fireflies' && !demo) {
        await abortSilentRefresh(signal);
        const followUpVerifyWindowMs = Math.max(maxContextAgeMs * 4, 0);
        if (!lastCaptured?.sourceId || lastCaptured.meetingMeta?.meetingId !== lastExchange.meetingId ||
            now() - lastCaptured.capturedAt > followUpVerifyWindowMs || typeof reader.verify !== 'function') return error('stale_context');
        const check = await reader.verify({signal,sourceId:lastCaptured.sourceId});
        if (!check?.ok || signal.aborted) return error('stale_context');
      }
      const cmd = resolveDesktopCommand('adhoc', commandRegistry, { adHocInstruction, roleOverride, useNotion: Boolean(useNotion) });
      if (!demo && typeof prewarmAi === 'function') prewarmAi();
      const hasSnippet = Boolean(lastCaptured?.text && (now() - lastCaptured.capturedAt) <= Math.max(maxContextAgeMs * 4, 15 * 60 * 1000));
      const contextText = hasSnippet ? selectTranscriptContext(lastCaptured.text, Math.min(4500, cmd.maxContextChars ?? 4500)) : '';
      if (contextText) {
        const meta = lastCaptured.meetingMeta;
        session.update(contextText, meta ? { meetingId: meta.meetingId, epoch: meta.epoch } : {});
      }
      const followUpContext = {
        previousAnswer: lastExchange.fullText.slice(0, 5000),
        turns: lastExchange.turns.slice(-4),
        hasTranscript: Boolean(contextText),
        meetingId: lastExchange.meetingId || 'followup'
      };
      const notionHints = buildNotionHints({ text: contextText || lastCaptured?.text || '', windowTitle });
      const deltaEmitter = createDeltaEmitter({ emit, operationId, commandId: 'adhoc' });
      let result;
      try {
        result = await service.request({
          commandId: 'adhoc',
          commandOverride: cmd,
          followUpContext,
          meetingTitle: notionHints.meetingTitle,
          attendees: notionHints.attendees,
          allowEmptyTranscript: true,
          latency,
          isRerun: true,
          signal,
          onAccepted: data => {
            if (!demo) latency.api_attempts = 1;
            emit({type:'hint.started',...data,operationId});
          },
          onDelta: ev => deltaEmitter.push(ev)
        });
      } finally {
        deltaEmitter.stop();
      }
      if (signal.aborted) return error('cancelled',result?.jobId ?? result?.hint?.jobId);
      if (!result.ok) {
        if (result.code === 'notion_ambiguous_client' && result.candidates) {
          emit({ type: 'notion.ambiguous', operationId, candidates: result.candidates });
        }
        return error(result.code,result.jobId);
      }
      const newAnswer = String(result.hint.fullResultMarkdown || result.hint.shortAnswer || '').trim();
      lastExchange.turns = [...lastExchange.turns.slice(-4), { role: 'user', text: String(adHocInstruction || '').slice(0, 900) }, { role: 'assistant', text: newAnswer.slice(0, 1800) }];
      lastExchange.shortAnswer = String(result.hint.shortAnswer || '').trim();
      lastExchange.fullText = newAnswer;
      emit({
        ...result.hint,
        operationId,
        followUp: true,
        reusedContext: true,
        ...(hasSnippet ? { capturedAt: lastCaptured.capturedAt } : {}),
        ...(lastCaptured?.sourceKind === 'clipboard' ? { externalSource: true, sourceKind: 'clipboard' } : {}),
        latency:buildWorkerLatency(latency,{operationId,started})
      });
    } catch {
      error(signal.aborted ? 'cancelled' : 'command_failed');
    } finally {
      session.clear();
      monitor?.end(active?.operationId);
      active = null;
    }
  }

  async function runExternalText(commandId, operationId, { text = '', fast = false, adHocInstruction = null, roleOverride = null, useNotion = null, sourceKind = 'clipboard', windowTitle = '' } = {}) {
    const job = tryAcquireOperation(operationId);
    if (!job) return;
    const {signal} = job.controller;
    const started = performance.now();
    const latency = {started,api_attempts:0,capture_ms:0};
    const error = createErrorEmitter(operationId, latency, started, true);
    try {
      const rawText = typeof text === 'string' ? text.replace(/\0/g, '').trim() : '';
      if (!rawText) return error('empty_context');
      const cleanWindowTitle = typeof windowTitle === 'string'
        ? windowTitle.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)
        : '';
      const cmd = resolveDesktopCommand(commandId, commandRegistry, { adHocInstruction, roleOverride, useNotion });
      if (!demo && typeof prewarmAi === 'function') prewarmAi();
      const boundedFull = selectTranscriptContext(rawText, 12000);
      const context = selectTranscriptContext(boundedFull, cmd.maxContextChars ?? 3000);
      let contextToSend = context;
      let precomputedNotionContext = null;
      let notionPreviewMeta = null;
      const hashId = createHash('sha256').update(boundedFull).digest('hex').slice(0, 12);
      const extMeetingMeta = Object.freeze({ id: `clipboard-${hashId}`, epoch: 0, stability: 'clipboard', changed: false });
      const notionHints = buildNotionHints({ text: context, windowTitle: cleanWindowTitle });

      if (!fast && cmd.useNotion && notionService) {
        const preRes = await resolvePrecomputedNotion({
          operationId,
          transcriptText: context,
          queryText: cmd.id === 'adhoc' ? cmd.instruction : '',
          sessionId: extMeetingMeta.id,
          meetingTitle: notionHints.meetingTitle,
          attendees: notionHints.attendees,
          command: cmd,
          errorFn: error,
          signal
        });
        if (typeof preRes?.retrievalMs === 'number') latency.retrieval_ms = preRes.retrievalMs;
        if (signal.aborted && !preRes.ok) return error('cancelled');
        if (!preRes.ok) return;
        precomputedNotionContext = preRes.precomputedNotionContext;
        notionPreviewMeta = preRes.notionPreviewMeta;
      }
      if (!fast) {
        const approval = await requestPrivacyApproval({ job, signal, operationId, commandId, previewText: context, notices: [], notionMeta: notionPreviewMeta });
        if (signal.aborted) return error('cancelled');
        if (!approval.approved) return error('privacy_denied');
        contextToSend = approval.context;
      }
      if (!session.update(contextToSend, { meetingId: extMeetingMeta.id, epoch: 0 })) return error('empty_context');
      const deltaEmitter = createDeltaEmitter({ emit, operationId, commandId });
      let result;
      try {
        result = await service.request({
          commandId,
          ...(commandId === 'adhoc' || roleOverride || useNotion !== null ? {commandOverride: cmd} : {}),
          precomputedNotionContext,
          meetingTitle: notionHints.meetingTitle,
          attendees: notionHints.attendees,
          latency,
          signal,
          onAccepted: data => {
            if (!demo) latency.api_attempts = 1;
            emit({type:'hint.started',...data,operationId});
          },
          onDelta: ev => deltaEmitter.push(ev)
        });
      } finally {
        deltaEmitter.stop();
      }
      if (signal.aborted) return error('cancelled',result?.jobId ?? result?.hint?.jobId);
      if (!result.ok) {
        if (result.code === 'notion_ambiguous_client' && result.candidates) {
          emit({ type: 'notion.ambiguous', operationId, candidates: result.candidates });
        }
        return error(result.code,result.jobId);
      }
      const capAt = now();
      lastCaptured = { text: fast ? boundedFull : contextToSend, sourceKind: 'clipboard', sourceId: `clipboard:${hashId}`, ...(cleanWindowTitle ? { windowTitle: cleanWindowTitle } : {}), meetingMeta: { meetingId: extMeetingMeta.id, epoch: 0, stability: 'clipboard', changed: false }, capturedAt: capAt };
      recordExchange({ commandId, instruction: adHocInstruction || cmd.title, hint: result.hint, sourceKind: 'clipboard', meetingId: extMeetingMeta.id });
      emit({...result.hint,operationId,capturedAt:capAt,externalSource:true,sourceKind,...(cleanWindowTitle ? { windowTitle: cleanWindowTitle } : {}),reusableContext:true,latency:buildWorkerLatency(latency,{operationId,started})});
    } catch {
      error(signal.aborted ? 'cancelled' : 'command_failed');
    } finally {
      session.clear();
      monitor?.end(active?.operationId);
      active = null;
    }
  }

  async function runWrapUp(operationId, { roleOverride = null, useNotion = false, modelOverride = null, refineInstruction = null, windowTitle = '' } = {}) {
    const job = tryAcquireOperation(operationId);
    if (!job) return;
    const {signal} = job.controller;
    const started = performance.now();
    const latency = {started,api_attempts:0,capture_ms:0};
    const error = createErrorEmitter(operationId, latency, started, true);
    try {
      const cleanModel = typeof modelOverride === 'string' && /^[a-zA-Z0-9._-]{3,60}$/.test(modelOverride.trim())
        ? modelOverride.trim()
        : '';
      const cleanRefine = typeof refineInstruction === 'string'
        ? refineInstruction.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1400)
        : '';
      if (!demo && typeof prewarmAi === 'function') prewarmAi();
      await abortSilentRefresh(signal);
      if (signal.aborted) return error('cancelled');
      let sourceText = meetingMemory ? meetingMemory.getFullTranscript({ maxChars: 10000 }) : '';
      let metaId = meetingMemory?.getStats?.().meetingId || lastCaptured?.meetingMeta?.meetingId || 'wrapup';
      let metaEpoch = meetingMemory?.getStats?.().epoch ?? lastCaptured?.meetingMeta?.epoch ?? 0;

      if (!sourceText && lastCaptured?.sourceKind !== 'clipboard' && lastCaptured?.text &&
          Number.isFinite(lastCaptured.capturedAt) && (now() - lastCaptured.capturedAt) <= (maxContextAgeMs * 2)) {
        sourceText = selectTranscriptContext(lastCaptured.text, 10000);
      }
      const prevWrapUp = lastExchange?.fullText ? String(lastExchange.fullText) : '';
      if (!sourceText && !(cleanRefine && prevWrapUp)) {
        const capStarted = performance.now();
        const cap = await captureWithAutoOpen({
          operationId,
          maxTokens: 1200,
          maxChars: 24000,
          onCaptured: () => { if (!demo && typeof prewarmAi === 'function') prewarmAi(); },
          signal,
          latency,
          automatic: false
        });
        latency.capture_ms = performance.now() - capStarted;
        mergeTiming(latency, cap?.timing);
        if (signal.aborted) return error('cancelled');
        if (!cap?.ok || !cap.text?.trim()) return error(cap?.code || 'empty_context', undefined, cap?.diag);
        sourceText = selectTranscriptContext(cap.text, 10000);
        const capMeta = identify({
          sourceId: cap.sourceId ?? '',
          text: sourceText,
          externalMeetingId: cap.meetingHint ?? '',
          nowMs: Number.isFinite(cap.capturedAt) ? cap.capturedAt : now()
        });
        metaId = capMeta.meetingId;
        metaEpoch = capMeta.epoch;
        if (meetingMemory) {
          meetingMemory.ingestCapture({ meetingId: metaId, epoch: metaEpoch, text: cap.text, capturedAt: now() });
        }
        lastCaptured = { text: sourceText, sourceKind: 'fireflies', sourceId: cap.sourceId ?? null, meetingMeta: capMeta, capturedAt: now() };
      }

      const baseInstr = cleanRefine
        ? `Przygotuj zaktualizowane podsumowanie całego spotkania (MoM, Action Items i szkic maila follow-up) zgodnie ze wskazówką użytkownika: ${cleanRefine}`.slice(0, 1950)
        : 'Przygotuj zwięzłe podsumowanie całego spotkania: główne ustalenia i decyzje (MoM), listę Action Items (kto / co / termin) oraz gotowy szkic maila follow-up po spotkaniu.';

      const wrapUpCmd = createAdHocCommand(
        baseInstr,
        {
          role: roleOverride ?? 'auto',
          style: 'structured',
          model: cleanModel,
          useNotion: Boolean(useNotion)
        }
      );
      const wrapCmdFull = Object.freeze({
        ...wrapUpCmd,
        id: 'wrapup',
        title: 'Podsumowanie spotkania',
        maxContextChars: 10500,
        maxOutputTokens: 1600,
        maxAnswerChars: 6000
      });
      if (sourceText && !session.update(sourceText, { meetingId: metaId, epoch: metaEpoch })) return error('empty_context');
      const followUpCtx = cleanRefine && prevWrapUp
        ? {
            previousAnswer: prevWrapUp.slice(0, 5000),
            turns: (lastExchange.turns || []).slice(-2),
            hasTranscript: Boolean(sourceText),
            meetingId: metaId
          }
        : null;
      const wuNotionHints = buildNotionHints({ text: sourceText, windowTitle });
      const result = await service.request({
        commandId: 'wrapup',
        commandOverride: wrapCmdFull,
        wrapUpMode: true,
        followUpContext: followUpCtx,
        meetingTitle: wuNotionHints.meetingTitle,
        attendees: wuNotionHints.attendees,
        allowEmptyTranscript: Boolean(cleanRefine && prevWrapUp),
        latency,
        isRerun: true,
        signal,
        onAccepted: data => {
          if (!demo) latency.api_attempts = 1;
          emit({type:'hint.started',...data,operationId});
        }
      });
      if (signal.aborted) return error('cancelled',result?.jobId ?? result?.hint?.jobId);
      if (!result.ok) {
        if (result.code === 'notion_ambiguous_client' && result.candidates) {
          emit({ type: 'notion.ambiguous', operationId, candidates: result.candidates });
        }
        return error(result.code,result.jobId);
      }
      const wu = result.wrapUp || {};
      if (meetingMemory && wu.summaryMarkdown) meetingMemory.setAiDigest(wu.summaryMarkdown);
      recordExchange({ commandId: 'wrapup', instruction: baseInstr, hint: result.hint, wrapUp: wu, sourceKind: lastCaptured?.sourceKind || 'fireflies', meetingId: metaId });
      emit({
        schemaVersion: 1,
        type: 'wrapup.ready',
        operationId,
        origin: result.hint.origin,
        title: wu.title || 'Podsumowanie spotkania',
        summaryMarkdown: wu.summaryMarkdown || result.hint.fullResultMarkdown || result.hint.shortAnswer,
        actionItemsMarkdown: wu.actionItemsMarkdown || '',
        emailDraftMarkdown: wu.emailDraftMarkdown || '',
        notionBodyMarkdown: wu.notionBodyMarkdown || wu.summaryMarkdown || result.hint.shortAnswer,
        notionClient: result.hint.notionClient || null,
        notionSources: result.hint.notionSources || [],
        modelId: cleanModel || null,
        refined: Boolean(cleanRefine),
        stats: meetingMemory ? meetingMemory.getStats() : null,
        latency:buildWorkerLatency(latency,{operationId,started})
      });
    } catch {
      error(signal.aborted ? 'cancelled' : 'command_failed');
    } finally {
      session.clear();
      monitor?.end(active?.operationId);
      active = null;
    }
  }

  async function refreshMemorySilently() {
    if (!meetingMemory || !meetingMemory.isEnabled?.()) {
      emitMemoryStatus();
      return { ok: false, skipped: 'memory_disabled' };
    }
    if (active || silentCaptureInFlight) {
      return { ok: false, skipped: 'busy' };
    }
    silentCaptureInFlight = true;
    const jobController = new AbortController();
    const task = (async () => {
      try {
        const cap = await readTranscript(reader,{ signal: jobController.signal, maxTokens: 900, maxChars: 14000 });
        if (jobController.signal.aborted) {
          return { ok: false, skipped: 'cancelled' };
        }
        if (!cap?.ok || !cap.text?.trim()) {
          return { ok: false, skipped: cap?.code || 'capture_unavailable' };
        }
        const identityInput = {
          sourceId: cap.sourceId ?? '',
          text: cap.text,
          externalMeetingId: cap.meetingHint ?? '',
          nowMs: Number.isFinite(cap.capturedAt) ? cap.capturedAt : now()
        };
        if (confirmBoundaries && meetingIdentity.needsConfirmation(identityInput)) {
          return {ok:false, skipped:'source_unconfirmed'};
        }
        const idInfo = identify(identityInput);

        if (jobController.signal.aborted) {
          return { ok: false, skipped: 'cancelled' };
        }
        const nextStats = meetingMemory.ingestCapture({
          meetingId: idInfo.meetingId,
          epoch: idInfo.epoch,
          text: cap.text,
          capturedAt: Number.isFinite(cap.capturedAt) ? cap.capturedAt : now()
        });
        emit({ type: 'memory.status', ...nextStats, silentCapture: true });
        return { ok: true, stats: nextStats };
      } catch {
        return { ok: false, skipped: jobController.signal.aborted ? 'cancelled' : 'capture_failed' };
      } finally {
        silentCaptureInFlight = false;
        if (silentCaptureJob?.controller === jobController) silentCaptureJob = null;
      }
    })();
    silentCaptureJob = { controller: jobController, promise: task };
    return await task;
  }

  const stats=createCaptureStats();
  return {
    captureStats:()=>({...stats.summary(),captureTrend:stats.trend()}),
    run,
    async verifyPreview(operationId, approvalId) {
      const job = active;
      const unavailable = () => emit({ type: 'desktop.compareUnavailable', operationId, approvalId });
      if (!job || job.operationId !== operationId || job.decision?.id !== approvalId ||
          job.controller.signal.aborted || typeof job.verifyPreview !== 'function' || job.comparePending) return unavailable();
      job.comparePending = true;
      let verified = false;
      try {
        verified = await job.verifyPreview();
        if (!verified || active !== job || job.controller.signal.aborted || job.decision?.id !== approvalId || job.pendingDecision) return unavailable();
        emit({ type: 'desktop.compareVerified', operationId, approvalId, meetingId: job.previewMeetingId, verifiedAt: now() });
      } catch { unavailable(); }
      finally {
        job.comparePending = false;
        const deferred = job.pendingDecision;
        job.pendingDecision = null;
        if (deferred && active === job && !job.controller.signal.aborted && job.decision?.id === deferred.id) {
          job.decision.finish(verified ? deferred : { id: deferred.id, action: 'deny' });
        }
      }
    },
    rerun,
    runNotionOnly,
    followup,
    runExternalText,
    runWrapUp,
    refreshMemorySilently,
    clearProgress(){progress.clear();},
    resetMemory() {
      stats.reset();
      reader.resetPassive?.();
      silentCaptureJob?.controller.abort();
      cancel();
      invalidateConversation();
      meetingIdentity.reset?.();
      emitMemoryStatus();
    },
    setMemoryEnabled(val) {
      progress.clear();
      meetingMemory?.setEnabled?.(Boolean(val));
      emitMemoryStatus();
    },
    getMemoryStats() {
      return meetingMemory?.getStats?.() || null;
    },
    getEmotionFallbackContext({ maxChars = 12000 } = {}) {
      const memText = meetingMemory ? meetingMemory.getFullTranscript({ maxChars }) : '';
      if (memText && memText.trim()) {
        return {
          text: memText.trim(),
          meetingId: meetingMemory?.getStats?.().meetingId || 'desktop-emotion'
        };
      }
      if (lastCaptured?.text && lastCaptured.sourceKind !== 'clipboard' && String(lastCaptured.text).trim()) {
        return {
          text: selectTranscriptContext(lastCaptured.text, maxChars),
          meetingId: lastCaptured?.meetingMeta?.meetingId || 'desktop-emotion'
        };
      }
      return { text: '', meetingId: 'desktop-emotion' };
    },
    getMemoryLines(opts) {
      return meetingMemory?.getLines?.(opts) || [];
    },
    deleteMemoryLine(index) {
      progress.clear();
      const res = meetingMemory?.removeLine?.(index) || { removed: false, stats: null };
      emitMemoryStatus();
      return res;
    },
    isBusy() {
      return Boolean(active);
    },
    hasSeenOperation(operationId) {
      return typeof operationId === 'string' && usedIds.has(operationId);
    },
    hasReusableContext() {
      return Boolean(lastCaptured);
    },
    warmUp() {
      return typeof reader.warmUp === 'function' ? reader.warmUp() : false;
    },
    setCommandRegistry(nextRegistry = null) {
      commandRegistry = nextRegistry;
    },
    setWindowTitle(title = '') {
      activeWindowTitle = sanitizeTitle(title, 120);
      return activeWindowTitle;
    },
    getWindowTitle() {
      return activeWindowTitle;
    },
    decideBoundary(id, action) {
      const slot = active?.boundary;
      if (slot?.id === id && ['new','continue','cancel'].includes(action)) slot.finish(action);
    },
    decide(id, action, slice = null) {
      const decision = active?.decision;
      if (decision?.id === id && ['approve','deny'].includes(action)) {
        const answer = {id, action, ...(slice ? {slice} : {})};
        if (active.comparePending) { if (!active.pendingDecision) active.pendingDecision = answer; }
        else decision.finish(answer);
      }
    },
    cancel,
    stop() {
      progress.clear();
      lastCaptured = null;
      lastAutoContext = null;
      lastExchange = null;
      activeWindowTitle = '';
      meetingMemory?.reset?.();
      meetingIdentity?.reset?.();
      try { silentCaptureJob?.controller?.abort(); } catch {}
      cancel();
      return reader.stop();
    }
  };
}
