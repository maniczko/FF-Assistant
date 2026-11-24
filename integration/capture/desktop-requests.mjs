import {createPrivacyGate} from './privacy-gate.mjs';
import {getCommand} from '../live/commands.mjs';
import {selectTranscriptContext} from '../live/transcript-context.mjs';

const NOTICES = new Set(['clipboard_not_restored', 'focus_not_restored', 'previous_state_recovered']);

export function createDesktopRequests({reader, session, service, emit, demo=false, approvalMs=60000, maxContextAgeMs=90000, now=() => Date.now()}) {
  let active = null;
  const usedIds = new Set();

  function cancel() {
    if (!active || active.controller.signal.aborted) return false;
    active.controller.abort();
    service.cancel();
    return true;
  }

  async function run(commandId, operationId) {
    if (active || usedIds.has(operationId) || !/^[a-f0-9]{32}$/.test(operationId ?? '')) return;
    // IDs are retained for the lifetime of the desktop session to reject replays.
    if (usedIds.size >= 4096) {
      emit({type:'desktop.error',operationId,code:'quota_exceeded'});
      return;
    }
    usedIds.add(operationId);
    const job = {controller:new AbortController(),decision:null};
    const {signal} = job.controller;
    active = job;
    const started = performance.now();
    const latency = {started,api_attempts:0};
    const error = (code, jobId) => {
      emit({type:'desktop.error',operationId,code,jobId,latency:{...latency,operationId,worker_ms:performance.now()-started}});
    };
    try {
      getCommand(commandId);
      const captured = await reader.capture({signal});
      latency.capture_ms = performance.now() - started;
      if (signal.aborted) return error('cancelled');
      if (!captured.ok) return error(captured.code);
      const contextStart = performance.now();
      const context = selectTranscriptContext(captured.text);
      latency.context_ms = performance.now() - contextStart;
      let pendingDecision;
      const waitDecision = id => new Promise(resolve => {
          const finish = decision => {
            clearTimeout(timer);
            signal.removeEventListener('abort',abort);
            job.decision = null;
            resolve(decision);
          };
          const abort = () => finish(null);
          const timer = setTimeout(abort,approvalMs);
          job.decision = {id,finish};
          if (signal.aborted) abort();
          else signal.addEventListener('abort',abort,{once:true});
      });
      const gate = createPrivacyGate({
        // Create the decision slot before sending the preview to the local UI.
        showPreview:async ({id,context}) => {
          pendingDecision = waitDecision(id);
          const notice = (captured.notices ?? []).find(code => NOTICES.has(code));
          emit({type:'desktop.preview',operationId,approvalId:id,context,...(notice ? {notice} : {})});
        },
        requestDecision:() => pendingDecision
      });
      const approval = await gate({context,commandId,signal});
      if (signal.aborted) return error('cancelled');
      if (!approval.approved) return error('privacy_denied');
      if (!demo) {
        if (typeof reader.verify === 'function') {
          // Recoverable reader: send exactly the approved preview, but only while the same
          // recording is still active and the preview is recent. Observation only: the
          // Fireflies panel is not opened a second time.
          if (!Number.isFinite(captured.capturedAt) || now() - captured.capturedAt > maxContextAgeMs) return error('stale_context');
          const current = await reader.verify({signal,sourceId:captured.sourceId});
          if (signal.aborted) return error('cancelled');
          if (!current.ok) return error(current.code === 'source_changed' ? 'stale_context' : current.code);
        } else {
          const current = await reader.capture({signal});
          if (signal.aborted) return error('cancelled');
          if (!current.ok || current.sourceId !== captured.sourceId || current.lastSeconds !== captured.lastSeconds ||
              selectTranscriptContext(current.text) !== approval.context) return error('stale_context');
        }
      }
      if (!session.update(approval.context)) return error('empty_context');
      const result = await service.request({commandId,latency,onAccepted: data => {
        if (!demo) latency.api_attempts = 1;
        emit({type:'hint.started',...data,operationId});
      }});
      if (signal.aborted) return error('cancelled',result.jobId ?? result.hint?.jobId);
      if (!result.ok) return error(result.code,result.jobId);
      emit({...result.hint,operationId,latency:{...latency,operationId,worker_ms:performance.now()-started}});
    } catch {
      error(signal.aborted ? 'cancelled' : 'command_failed');
    } finally {
      session.clear();
      active = null;
    }
  }

  return {
    run,
    decide(id,action) {
      const decision = active?.decision;
      if (decision?.id === id && ['approve','deny'].includes(action)) decision.finish({id,action});
    },
    cancel,
    stop() {
      cancel();
      return reader.stop();
    }
  };
}
