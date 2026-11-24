import { randomUUID } from 'node:crypto';

/** In-memory approval exchange. Preview must be presented by the calling UI. */
export function createPrivacyGate({showPreview, requestDecision}) {
  if (typeof showPreview !== 'function' || typeof requestDecision !== 'function') throw TypeError('invalid_gate');
  return async function privacyGate({context, commandId, signal}) {
    if (signal?.aborted || typeof context !== 'string' || !context.trim() || context.includes('\0')) return {approved:false};
    const id = randomUUID();
    // Exactly the prospective payload goes into the preview; it is not logged.
    await showPreview({id, context, commandId, signal});
    if (signal?.aborted) return {approved:false};
    const decision = await requestDecision({id, signal});
    if (signal?.aborted || decision?.id !== id || decision?.action !== 'approve') return {approved:false};
    return {approved:true, context};
  };
}
