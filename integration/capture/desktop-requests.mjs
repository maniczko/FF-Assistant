import {createHash} from 'node:crypto';
import {createPrivacyGate} from './privacy-gate.mjs';
import {getCommand, createAdHocCommand, normalizeCommandRole} from '../live/commands.mjs';
import {createDeltaEmitter} from '../live/manual-hint-service.mjs';
import {selectTranscriptContext} from '../live/transcript-context.mjs';
import {isNearlyIdenticalAutoContext} from '../live/auto-context-similarity.mjs';
import {createMeetingIdentityResolver} from './meeting-identity.mjs';

const NOTICES = new Set(['clipboard_not_restored', 'focus_not_restored', 'previous_state_recovered']);
const safeDiag = value => (typeof value === 'string' && /^[A-Za-z0-9_:=;,.-]{1,300}$/.test(value) ? value : null);

const TIMING_FIELDS = ['worker_spawn_ms','observe_ms','expand_ms','tab_switch_ms','read_ms','settle_ms','restore_ms','obs_count','reader','retrieval_ms'];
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

export function createDesktopRequests({reader, session, service, emit, demo=false, approvalMs=60000, maxContextAgeMs=90000, now=() => Date.now(), commandRegistry=null, prewarmAi=null, notionService=null, meetingMemory=null, meetingIdentity=createMeetingIdentityResolver()}) {
  let active = null;
  let lastCaptured = null;
  let lastAutoContext = null;
  let lastExchange = null;
  const usedIds = new Set();

  function emitMemoryStatus() {
    if (meetingMemory && typeof meetingMemory.getStats === 'function') {
      emit({ type: 'memory.status', ...meetingMemory.getStats() });
    }
  }

  function recordExchange({ commandId, instruction = '', hint, sourceKind = 'fireflies', meetingId = 'desktop' }) {
    if (!hint) return;
    const answerText = String(hint.fullResultMarkdown || hint.shortAnswer || '').trim();
    if (!answerText) return;
    lastExchange = {
      commandId,
      shortAnswer: String(hint.shortAnswer || '').trim(),
      fullText: answerText,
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

  async function run(commandId, operationId, { fast = false, adHocInstruction = null, automatic = false, roleOverride = null, useNotion = null } = {}) {
    if (active || usedIds.has(operationId) || !/^[a-f0-9]{32}$/.test(operationId ?? '')) return;
    // IDs are retained for the lifetime of the desktop session to reject replays.
    if (usedIds.size >= 4096) {
      emit({type:'desktop.error',operationId,code:'quota_exceeded'});
      return;
    }
    usedIds.add(operationId);
    const previousCapture = automatic ? lastCaptured : null;
    lastCaptured = null; // A fresh capture supersedes the previous widget result, including on denial.
    const job = {controller:new AbortController(),decision:null};
    const {signal} = job.controller;
    active = job;
    const started = performance.now();
    const latency = {started,api_attempts:0};
    const error = (code, jobId, diag) => {
      const cleanDiag = safeDiag(diag);
      emit({type:'desktop.error',operationId,code,jobId,...(cleanDiag ? {diag:cleanDiag} : {}),latency:{...latency,operationId,worker_ms:performance.now()-started}});
    };
    const openPreviewGate = (previewText, notices, notionMeta = null) =>
      requestPrivacyApproval({ job, signal, operationId, commandId, previewText, notices, notionMeta });

    try {
      const cmd = resolveDesktopCommand(commandId, commandRegistry, { adHocInstruction, roleOverride, useNotion });
      const maxContext = cmd.maxContextChars ?? 3000;
      const fullContextCap = Math.max(12000, maxContext);
      const rawChars = Math.min(400000, Math.max(36000, fullContextCap * 3));
      const rawTokens = Math.min(1500, Math.max(600, Math.ceil(rawChars / 24)));
      if (!demo && typeof prewarmAi === 'function') prewarmAi();

      let early = null;
      let previewPromise = null;

      const onCaptured = frame => {
        if (!frame?.ok || early || signal.aborted) return;
        latency.capture_ms = performance.now() - started;
        mergeTiming(latency, frame.timing);
        const contextStart = performance.now();
        const fullContext = selectTranscriptContext(frame.text, fullContextCap);
        const context = selectTranscriptContext(fullContext, maxContext);
        latency.context_ms = performance.now() - contextStart;
        const capAt = Number.isFinite(frame.capturedAt) ? frame.capturedAt : now();
        const idInfo = meetingIdentity.resolve({
          sourceId: frame.sourceId ?? '',
          text: fullContext,
          externalMeetingId: frame.meetingHint ?? '',
          nowMs: capAt
        });
        early = {
          context,
          fullContext,
          sourceId: frame.sourceId ?? null,
          meetingHint: frame.meetingHint ?? '',
          meetingMeta: idInfo,
          capturedAt: capAt
        };
        if (!fast && (!cmd.useNotion || !notionService)) {
          previewPromise = openPreviewGate(context, frame.notices);
        }
      };

      const captured = await reader.capture({signal, onCaptured, maxTokens: rawTokens, maxChars: rawChars});
      if (!early) latency.capture_ms = performance.now() - started;
      mergeTiming(latency, captured?.timing);

      if (signal.aborted || !captured.ok) {
        if (previewPromise) {
          const dec = job.decision;
          if (dec) dec.finish(null);
          await previewPromise.catch(() => {});
        }
        if (signal.aborted) return error('cancelled');
        return error(captured.code, undefined, captured.diag);
      }

      let fullContext = early?.fullContext;
      let context = early?.context;
      const capTimestamp = Number.isFinite(captured.capturedAt) ? captured.capturedAt : (early?.capturedAt ?? now());
      if (!early) {
        const contextStart = performance.now();
        fullContext = selectTranscriptContext(captured.text, fullContextCap);
        context = selectTranscriptContext(fullContext, maxContext);
        latency.context_ms = performance.now() - contextStart;
      }
      const idInfo = early?.meetingMeta ?? meetingIdentity.resolve({
        sourceId: captured.sourceId ?? early?.sourceId ?? '',
        text: fullContext,
        externalMeetingId: captured.meetingHint ?? early?.meetingHint ?? '',
        nowMs: capTimestamp
      });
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

      let contextToSend = context;
      let precomputedNotionContext = null;
      let notionPreviewMeta = null;
      if (!fast && cmd.useNotion && notionService) {
        precomputedNotionContext = await notionService.resolveContextForPrompt({
          transcriptText: context,
          queryText: cmd.id === 'adhoc' ? cmd.instruction : '',
          allowExternalEmbedding: false,
          sessionId: idInfo.meetingId || captured.sourceId || early?.sourceId || '',
          command: cmd
        });
        if (!precomputedNotionContext?.ok) {
          return error(precomputedNotionContext?.code || 'notion_unavailable');
        }
        if (precomputedNotionContext.status === 'ambiguous') {
          emit({ type: 'notion.ambiguous', operationId, candidates: precomputedNotionContext.candidates || [] });
          return error('notion_ambiguous_client');
        }
        notionPreviewMeta = {
          status: precomputedNotionContext.status,
          client: precomputedNotionContext.resolvedClient || null,
          indexVersion: precomputedNotionContext.indexVersion ?? 0,
          conflictsCount: (precomputedNotionContext.conflicts || []).length,
          sources: (precomputedNotionContext.snippets || []).map(s => ({
            title: s.title, url: s.url, meetingDate: s.meetingDate, evidenceKind: s.evidenceKind, excerpt: s.excerpt
          }))
        };
      }
      if (!fast) {
        const approval = await (previewPromise ?? openPreviewGate(context, captured.notices, notionPreviewMeta));
        if (signal.aborted) return error('cancelled');
        if (!approval.approved) return error('privacy_denied');
        contextToSend = approval.context;
        if (approval.sliced && cmd.useNotion && notionService) {
          precomputedNotionContext = await notionService.resolveContextForPrompt({
            transcriptText: contextToSend,
            queryText: cmd.id === 'adhoc' ? cmd.instruction : '',
            allowExternalEmbedding: false,
            sessionId: idInfo.meetingId || captured.sourceId || early?.sourceId || '',
            command: cmd
          });
          if (!precomputedNotionContext?.ok) {
            return error(precomputedNotionContext?.code || 'notion_unavailable');
          }
          if (precomputedNotionContext.status === 'ambiguous') {
            emit({ type: 'notion.ambiguous', operationId, candidates: precomputedNotionContext.candidates || [] });
            return error('notion_ambiguous_client');
          }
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
            const current = await reader.capture({signal});
            if (signal.aborted) return error('cancelled');
            if (!current.ok || current.sourceId !== captured.sourceId || current.lastSeconds !== captured.lastSeconds ||
                selectTranscriptContext(current.text, maxContext) !== context) return error('stale_context');
          }
        }
      }
      if (!session.update(contextToSend, { meetingId: idInfo.meetingId, epoch: idInfo.epoch })) return error('empty_context');
      const memStats = meetingMemory
        ? meetingMemory.ingestCapture({
            meetingId: idInfo.meetingId,
            epoch: idInfo.epoch,
            text: fast ? fullContext : contextToSend,
            capturedAt: capTimestamp
          })
        : null;
      const memoryContext = buildMemoryForPrompt(contextToSend, cmd);
      const deltaEmitter = createDeltaEmitter({ emit, operationId, commandId });
      let result;
      try {
        result = await service.request({
          commandId,
          ...(commandId === 'adhoc' || roleOverride || useNotion !== null ? {commandOverride: cmd} : {}),
          precomputedNotionContext,
          ...(memoryContext ? { memoryContext } : {}),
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
      if (signal.aborted) return error('cancelled',result.jobId ?? result.hint?.jobId);
      if (!result.ok) {
        if (result.code === 'notion_ambiguous_client' && result.candidates) {
          emit({ type: 'notion.ambiguous', operationId, candidates: result.candidates });
        }
        return error(result.code,result.jobId);
      }
      if (automatic) lastAutoContext = {meetingId:idInfo.meetingId, text:context};
      lastCaptured = { text: fast ? fullContext : contextToSend, sourceKind: 'fireflies', sourceId: captured.sourceId ?? early?.sourceId ?? null, meetingMeta: idInfo, capturedAt: capTimestamp };
      if (!automatic) {
        recordExchange({ commandId, instruction: adHocInstruction || cmd.title, hint: result.hint, sourceKind: 'fireflies', meetingId: idInfo.meetingId });
      }
      const notice = (captured.notices ?? []).find(code => NOTICES.has(code));
      emit({...result.hint,operationId,capturedAt:capTimestamp,meeting:meetingSummary,...(memStats ? { memoryStats: memStats } : {}),...(memoryContext ? { usedMeetingMemory: true } : {}),...(notice ? {notice} : {}),latency:{...latency,operationId,worker_ms:performance.now()-started,...(safeDiag(captured.diag) ? {diag:safeDiag(captured.diag)} : {})}});
    } catch {
      error(signal.aborted ? 'cancelled' : 'command_failed');
    } finally {
      session.clear();
      active = null;
    }
  }

  async function rerun(commandId, operationId, { adHocInstruction = null, roleOverride = null, useNotion = null } = {}) {
    if (active || usedIds.has(operationId) || !/^[a-f0-9]{32}$/.test(operationId ?? '')) return;
    if (usedIds.size >= 4096) {
      emit({type:'desktop.error',operationId,code:'quota_exceeded'});
      return;
    }
    usedIds.add(operationId);
    const job = {controller:new AbortController(),decision:null};
    const {signal} = job.controller;
    active = job;
    const started = performance.now();
    const latency = {started,api_attempts:0,capture_ms:0};
    const error = (code, jobId, diag) => {
      const cleanDiag = safeDiag(diag);
      emit({type:'desktop.error',operationId,code,jobId,reusableContext:Boolean(lastCaptured),...(cleanDiag ? {diag:cleanDiag} : {}),latency:{...latency,operationId,worker_ms:performance.now()-started}});
    };
    try {
      const cmd = resolveDesktopCommand(commandId, commandRegistry, { adHocInstruction, roleOverride, useNotion });
      if (!lastCaptured || !lastCaptured.text) return error('empty_context');
      const isClipboardSource = lastCaptured.sourceKind === 'clipboard';
      const reuseWindowMs = isClipboardSource ? Math.max(maxContextAgeMs * 2, 15 * 60 * 1000) : maxContextAgeMs * 2;
      if (now() - lastCaptured.capturedAt > reuseWindowMs) {
        lastCaptured = null;
        return error('stale_context');
      }
      if (!demo && typeof prewarmAi === 'function') prewarmAi();
      if (!demo && !isClipboardSource) {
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
      const context = selectTranscriptContext(lastCaptured.text, cmd.maxContextChars ?? 3000);
      const rerunMeta = lastCaptured.meetingMeta;
      if (!session.update(context, rerunMeta ? { meetingId: rerunMeta.meetingId, epoch: rerunMeta.epoch } : {})) return error('empty_context');
      const memoryContext = isClipboardSource ? null : buildMemoryForPrompt(context, cmd);
      const deltaEmitter = createDeltaEmitter({ emit, operationId, commandId });
      let result;
      try {
        result = await service.request({
          commandId,
          commandOverride: cmd,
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
      recordExchange({ commandId, instruction: adHocInstruction || cmd.title, hint: result.hint, sourceKind: isClipboardSource ? 'clipboard' : 'fireflies', meetingId: rerunMeta?.meetingId || 'desktop' });
      emit({...result.hint,operationId,capturedAt:lastCaptured.capturedAt,reusedContext:true,...(isClipboardSource ? { externalSource: true, sourceKind: 'clipboard' } : {}),...(memoryContext ? { usedMeetingMemory: true } : {}),latency:{...latency,operationId,worker_ms:performance.now()-started}});
    } catch {
      error(signal.aborted ? 'cancelled' : 'command_failed');
    } finally {
      session.clear();
      active = null;
    }
  }

  async function runNotionOnly(commandId, operationId, { adHocInstruction = null, roleOverride = null } = {}) {
    if (active || usedIds.has(operationId) || !/^[a-f0-9]{32}$/.test(operationId ?? '')) return;
    if (usedIds.size >= 4096) {
      emit({type:'desktop.error',operationId,code:'quota_exceeded'});
      return;
    }
    usedIds.add(operationId);
    const job = {controller:new AbortController(),decision:null};
    const {signal} = job.controller;
    active = job;
    const started = performance.now();
    const latency = {started,api_attempts:0,capture_ms:0};
    const error = (code, jobId, diag) => {
      const cleanDiag = safeDiag(diag);
      emit({type:'desktop.error',operationId,code,jobId,reusableContext:Boolean(lastCaptured),...(cleanDiag ? {diag:cleanDiag} : {}),latency:{...latency,operationId,worker_ms:performance.now()-started}});
    };
    try {
      const cmd = resolveDesktopCommand(commandId, commandRegistry, { adHocInstruction, roleOverride, useNotion: true });
      if (!notionService) return error('notion_unavailable');
      if (!demo && typeof prewarmAi === 'function') prewarmAi();
      const precomputedNotionContext = await notionService.resolveContextForPrompt({
        transcriptText: '',
        queryText: cmd.id === 'adhoc' ? cmd.instruction : '',
        sessionId: '',
        allowExternalEmbedding: false,
        notionOnly: true,
        command: cmd
      });
      if (signal.aborted) return error('cancelled');
      if (!precomputedNotionContext?.ok) {
        return error(precomputedNotionContext?.code || 'notion_unavailable');
      }
      if (precomputedNotionContext.status === 'ambiguous') {
        emit({ type: 'notion.ambiguous', operationId, candidates: precomputedNotionContext.candidates || [] });
        return error('notion_ambiguous_client');
      }
      const deltaEmitter = createDeltaEmitter({ emit, operationId, commandId });
      let result;
      try {
        result = await service.request({
          commandId,
          commandOverride: cmd,
          precomputedNotionContext,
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
      emit({...result.hint,operationId,notionOnly:true,reusableContext:Boolean(lastCaptured),latency:{...latency,operationId,worker_ms:performance.now()-started}});
    } catch {
      error(signal.aborted ? 'cancelled' : 'command_failed');
    } finally {
      session.clear();
      active = null;
    }
  }

  async function followup(operationId, { adHocInstruction = null, roleOverride = null, useNotion = false } = {}) {
    if (active || usedIds.has(operationId) || !/^[a-f0-9]{32}$/.test(operationId ?? '')) return;
    if (usedIds.size >= 4096) {
      emit({type:'desktop.error',operationId,code:'quota_exceeded'});
      return;
    }
    usedIds.add(operationId);
    const job = {controller:new AbortController(),decision:null};
    const {signal} = job.controller;
    active = job;
    const started = performance.now();
    const latency = {started,api_attempts:0,capture_ms:0};
    const error = (code, jobId, diag) => {
      const cleanDiag = safeDiag(diag);
      emit({type:'desktop.error',operationId,code,jobId,reusableContext:Boolean(lastCaptured),...(cleanDiag ? {diag:cleanDiag} : {}),latency:{...latency,operationId,worker_ms:performance.now()-started}});
    };
    try {
      if (!lastExchange || !lastExchange.fullText) return error('empty_context');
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
      const deltaEmitter = createDeltaEmitter({ emit, operationId, commandId: 'adhoc' });
      let result;
      try {
        result = await service.request({
          commandId: 'adhoc',
          commandOverride: cmd,
          followUpContext,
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
        latency:{...latency,operationId,worker_ms:performance.now()-started}
      });
    } catch {
      error(signal.aborted ? 'cancelled' : 'command_failed');
    } finally {
      session.clear();
      active = null;
    }
  }

  async function runExternalText(commandId, operationId, { text = '', fast = false, adHocInstruction = null, roleOverride = null, useNotion = null, sourceKind = 'clipboard', windowTitle = '' } = {}) {
    if (active || usedIds.has(operationId) || !/^[a-f0-9]{32}$/.test(operationId ?? '')) return;
    if (usedIds.size >= 4096) {
      emit({type:'desktop.error',operationId,code:'quota_exceeded'});
      return;
    }
    usedIds.add(operationId);
    const job = {controller:new AbortController(),decision:null};
    const {signal} = job.controller;
    active = job;
    const started = performance.now();
    const latency = {started,api_attempts:0,capture_ms:0};
    const error = (code, jobId, diag) => {
      const cleanDiag = safeDiag(diag);
      emit({type:'desktop.error',operationId,code,jobId,reusableContext:Boolean(lastCaptured),...(cleanDiag ? {diag:cleanDiag} : {}),latency:{...latency,operationId,worker_ms:performance.now()-started}});
    };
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

      if (!fast && cmd.useNotion && notionService) {
        precomputedNotionContext = await notionService.resolveContextForPrompt({
          transcriptText: context,
          queryText: cmd.id === 'adhoc' ? cmd.instruction : '',
          allowExternalEmbedding: false,
          sessionId: extMeetingMeta.id,
          command: cmd
        });
        if (!precomputedNotionContext?.ok) return error(precomputedNotionContext?.code || 'notion_unavailable');
        if (precomputedNotionContext.status === 'ambiguous') {
          emit({ type: 'notion.ambiguous', operationId, candidates: precomputedNotionContext.candidates || [] });
          return error('notion_ambiguous_client');
        }
        notionPreviewMeta = {
          status: precomputedNotionContext.status,
          client: precomputedNotionContext.resolvedClient || null,
          indexVersion: precomputedNotionContext.indexVersion ?? 0,
          conflictsCount: (precomputedNotionContext.conflicts || []).length,
          sources: (precomputedNotionContext.snippets || []).map(s => ({
            title: s.title, url: s.url, meetingDate: s.meetingDate, evidenceKind: s.evidenceKind, excerpt: s.excerpt
          }))
        };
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
      emit({...result.hint,operationId,capturedAt:capAt,externalSource:true,sourceKind,...(cleanWindowTitle ? { windowTitle: cleanWindowTitle } : {}),reusableContext:true,latency:{...latency,operationId,worker_ms:performance.now()-started}});
    } catch {
      error(signal.aborted ? 'cancelled' : 'command_failed');
    } finally {
      session.clear();
      active = null;
    }
  }

  async function runWrapUp(operationId, { roleOverride = null, useNotion = false, modelOverride = null, refineInstruction = null } = {}) {
    if (active || usedIds.has(operationId) || !/^[a-f0-9]{32}$/.test(operationId ?? '')) return;
    if (usedIds.size >= 4096) {
      emit({type:'desktop.error',operationId,code:'quota_exceeded'});
      return;
    }
    usedIds.add(operationId);
    const job = {controller:new AbortController(),decision:null};
    const {signal} = job.controller;
    active = job;
    const started = performance.now();
    const latency = {started,api_attempts:0,capture_ms:0};
    const error = (code, jobId, diag) => {
      const cleanDiag = safeDiag(diag);
      emit({type:'desktop.error',operationId,code,jobId,reusableContext:Boolean(lastCaptured),...(cleanDiag ? {diag:cleanDiag} : {}),latency:{...latency,operationId,worker_ms:performance.now()-started}});
    };
    try {
      const cleanModel = typeof modelOverride === 'string' && /^[a-zA-Z0-9._-]{3,60}$/.test(modelOverride.trim())
        ? modelOverride.trim()
        : '';
      const cleanRefine = typeof refineInstruction === 'string'
        ? refineInstruction.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1400)
        : '';
      if (!demo && typeof prewarmAi === 'function') prewarmAi();
      let sourceText = meetingMemory ? meetingMemory.getFullTranscript({ maxChars: 10000 }) : '';
      let metaId = meetingMemory?.getStats?.().meetingId || lastCaptured?.meetingMeta?.meetingId || 'wrapup';
      let metaEpoch = meetingMemory?.getStats?.().epoch ?? lastCaptured?.meetingMeta?.epoch ?? 0;

      if (!sourceText && lastCaptured?.text) {
        sourceText = selectTranscriptContext(lastCaptured.text, 10000);
      }
      const prevWrapUp = lastExchange?.fullText ? String(lastExchange.fullText) : '';
      if (!sourceText && !(cleanRefine && prevWrapUp)) {
        const cap = await reader.capture({ signal, maxTokens: 1200, maxChars: 24000 });
        if (signal.aborted) return error('cancelled');
        if (!cap?.ok || !cap.text?.trim()) return error(cap?.code || 'empty_context', undefined, cap?.diag);
        sourceText = selectTranscriptContext(cap.text, 10000);
        const capMeta = meetingIdentity.resolve({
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
      const result = await service.request({
        commandId: 'wrapup',
        commandOverride: wrapCmdFull,
        wrapUpMode: true,
        followUpContext: followUpCtx,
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
      recordExchange({ commandId: 'wrapup', instruction: baseInstr, hint: result.hint, sourceKind: lastCaptured?.sourceKind || 'fireflies', meetingId: metaId });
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
        latency:{...latency,operationId,worker_ms:performance.now()-started}
      });
    } catch {
      error(signal.aborted ? 'cancelled' : 'command_failed');
    } finally {
      session.clear();
      active = null;
    }
  }

  let silentCaptureInFlight = false;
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
    try {
      const cap = await reader.capture({ signal: jobController.signal, maxTokens: 900, maxChars: 14000 });
      if (!cap?.ok || !cap.text?.trim()) {
        return { ok: false, skipped: cap?.code || 'capture_unavailable' };
      }
      const idInfo = meetingIdentity.resolve({
        sourceId: cap.sourceId ?? '',
        text: cap.text,
        externalMeetingId: cap.meetingHint ?? '',
        nowMs: Number.isFinite(cap.capturedAt) ? cap.capturedAt : now()
      });
      const nextStats = meetingMemory.ingestCapture({
        meetingId: idInfo.meetingId,
        epoch: idInfo.epoch,
        text: cap.text,
        capturedAt: Number.isFinite(cap.capturedAt) ? cap.capturedAt : now()
      });
      emit({ type: 'memory.status', ...nextStats, silentCapture: true });
      return { ok: true, stats: nextStats };
    } catch {
      return { ok: false, skipped: 'capture_failed' };
    } finally {
      silentCaptureInFlight = false;
    }
  }

  return {
    run,
    rerun,
    runNotionOnly,
    followup,
    runExternalText,
    runWrapUp,
    refreshMemorySilently,
    resetMemory() {
      meetingMemory?.reset?.();
      lastExchange = null;
      emitMemoryStatus();
    },
    setMemoryEnabled(val) {
      meetingMemory?.setEnabled?.(Boolean(val));
      emitMemoryStatus();
    },
    getMemoryStats() {
      return meetingMemory?.getStats?.() || null;
    },
    getMemoryLines(opts) {
      return meetingMemory?.getLines?.(opts) || [];
    },
    deleteMemoryLine(index) {
      const res = meetingMemory?.removeLine?.(index) || { removed: false, stats: null };
      emitMemoryStatus();
      return res;
    },
    warmUp() {
      return typeof reader.warmUp === 'function' ? reader.warmUp() : false;
    },
    setCommandRegistry(nextRegistry = null) {
      commandRegistry = nextRegistry;
    },
    decide(id, action, slice = null) {
      const decision = active?.decision;
      if (decision?.id === id && ['approve','deny'].includes(action)) {
        decision.finish({id, action, ...(slice ? {slice} : {})});
      }
    },
    cancel,
    stop() {
      lastCaptured = null;
      lastAutoContext = null;
      lastExchange = null;
      meetingMemory?.reset?.();
      meetingIdentity?.reset?.();
      cancel();
      return reader.stop();
    }
  };
}
