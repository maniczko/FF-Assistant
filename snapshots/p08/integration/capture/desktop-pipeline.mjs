import { selectTranscriptContext } from '../live/transcript-context.mjs';

/** Dependency-injected coordinator. It does not access UI, storage or a network itself. */
export function createDesktopPipeline({capture, privacyGate, generate, present, maxChars=3000}) {
  if (![capture, privacyGate, generate, present].every(x => typeof x === 'function')) throw Error('invalid_pipeline');
  if (!Number.isInteger(maxChars) || maxChars < 1 || maxChars > 12000) throw Error('invalid_context_limit');
  let active = null;
  let serial = 0;
  return {
    cancel() {
      if (!active) return false;
      active.cancelled = true;
      active.controller.abort();
      return true;
    },
    async run(commandId) {
      if (active) return {ok:false, code:'busy'};
      const job = {id:++serial, cancelled:false, controller:new AbortController()};
      active = job;
      const valid = () => active === job && !job.cancelled;
      try {
        const result = await capture({signal:job.controller.signal});
        if (!valid()) return {ok:false,code:'cancelled'};
        if (!result?.ok || typeof result.text !== 'string' || result.text.includes('\0')) return {ok:false,code:'capture_failed'};
        const context = selectTranscriptContext(result.text,maxChars);
        if (!context) return {ok:false,code:'empty_context'};
        const approved = await privacyGate({context, commandId, signal:job.controller.signal});
        if (!valid()) return {ok:false,code:'cancelled'};
        // The gate must return the exact text approved for transmission. This
        // supports redaction while preventing implicit approval of other text.
        if (approved?.approved !== true || typeof approved.context !== 'string' ||
            !approved.context.trim() || approved.context.length > maxChars || approved.context.includes('\0')) {
          return {ok:false,code:'privacy_denied'};
        }
        const response = await generate({context:approved.context,commandId,signal:job.controller.signal});
        if (!valid()) return {ok:false,code:'cancelled'};
        if (typeof response !== 'string' || !response.trim()) return {ok:false,code:'empty_response'};
        await present({jobId:job.id,answer:response.trim()});
        return valid() ? {ok:true,jobId:job.id} : {ok:false,code:'cancelled'};
      } catch {
        return {ok:false,code:job.cancelled ? 'cancelled' : 'pipeline_failed'};
      } finally {
        if (active === job) active = null;
      }
    }
  };
}
