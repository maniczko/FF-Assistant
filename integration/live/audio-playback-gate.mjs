/** Session-scoped guard. It does not choose devices, create audio or call a provider. */
const validSession = id => typeof id === 'string' && id.length > 0 && id.length <= 160 && !/[\x00-\x1f\x7f]/.test(id);
const result = code => Object.freeze({ ok:false, code });

export function createAudioPlaybackGate({ selector, play } = {}) {
  if (!selector || typeof selector.resolve !== 'function' || typeof play !== 'function') throw TypeError('audio_dependencies_required');
  let session = null, automatic = false, active = null;

  function startSession(id) {
    if (!validSession(id)) return result('invalid_session');
    if (active) active.controller.abort();
    session = id; automatic = false;
    return Object.freeze({ ok:true });
  }
  function setAutomatic(id, enabled) {
    if (!session || id !== session) return result('invalid_session');
    if (typeof enabled !== 'boolean') return result('invalid_opt_in');
    automatic = enabled;
    if (!enabled && active?.mode === 'automatic') active.controller.abort();
    return Object.freeze({ ok:true, automatic });
  }
  function stop() {
    if (!active) return false;
    active.controller.abort();
    return true;
  }
  function endSession() {
    stop(); session = null; automatic = false;
  }
  async function request({ sessionId, mode, text, manualApproved = false } = {}) {
    if (!session || session !== sessionId) return result('invalid_session');
    if (mode === 'text-only') return result('audio_disabled');
    if (mode !== 'manual' && mode !== 'automatic') return result('invalid_mode');
    if (mode === 'automatic' && !automatic) return result('audio_opt_in_required');
    if (mode === 'manual' && manualApproved !== true) return result('manual_action_required');
    if (typeof text !== 'string' || !text.trim() || text.length > 5000 || text.includes('\0')) return result('invalid_text');
    if (active) return result('busy');
    const job = { controller:new AbortController(), sessionId, mode };
    active = job;
    try {
      const selected = await selector.resolve();
      if (job.controller.signal.aborted || session !== job.sessionId) return result('cancelled');
      if (!selected?.ok || !selected.output?.id) return result('output_unavailable');
      if (mode === 'automatic' && !automatic) return result('audio_opt_in_required');
      await play({ text, outputId:selected.output.id, signal:job.controller.signal });
      if (job.controller.signal.aborted || session !== job.sessionId) return result('cancelled');
      return Object.freeze({ ok:true });
    } catch {
      return result(job.controller.signal.aborted ? 'cancelled' : 'audio_unavailable');
    } finally {
      if (active === job) active = null;
    }
  }
  return Object.freeze({ startSession, setAutomatic, stop, endSession, request,
    status:() => Object.freeze({ active:Boolean(active), automatic, sessionActive:Boolean(session) }) });
}
