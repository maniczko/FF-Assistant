/**
 * FF-125: three separate controls, each doing one thing.
 * - Stop audio: interrupts what is being read out now; nothing else changes.
 * - Pause Live: no new request leaves the worker (hints, suggestions, Notion, wrap-up...) until Resume.
 *   A request already running may finish; suggestions paused here are resumed here only.
 * - Mute: audio stays off (the current playback is stopped too); text answers keep working.
 * The audio side takes any player with stop() -> boolean, e.g. the FF-128 playback gate.
 */

// First word of a worker command that can start a request to OpenAI, Notion or Fireflies.
// 'decide' approves a captured preview and sends it.
const REQUEST_ACTIONS = new Set(['hint', 'decide', 'rerun', 'adhoc', 'wrapup', 'external', 'emotion', 'auto-start', 'auto-accept', 'auto-resume', 'memory-refresh', 'prewarm', 'followup-update', 'compare-preview', 'audio-speak']);
const REQUEST_PREFIXES = ['notion-', 'productivity-', 'closing-', 'commitments-'];
const ALWAYS_ALLOWED = new Set(['notion-status']);

export const LIVE_CONTROL_ACTIONS = Object.freeze(['live-pause', 'live-resume', 'audio-stop', 'audio-mute', 'audio-unmute', 'live-controls-status']);

export function isRequestAction(verb) {
  const v = String(verb || '');
  if (ALWAYS_ALLOWED.has(v)) return false;
  return REQUEST_ACTIONS.has(v) || REQUEST_PREFIXES.some(p => v.startsWith(p));
}

export function createLiveControls({ emit = () => {}, audio = null, auto = null, now = () => Date.now() } = {}) {
  let paused = false, muted = false, pausedAuto = false, blocked = 0;
  const audioActive = () => Boolean(audio?.status?.().active);
  const status = () => Object.freeze({ paused, muted, audio: audio ? (audioActive() ? 'playing' : 'idle') : 'none', blocked });
  const report = action => emit({ type: 'live.controls', action, ...status() });
  const stopPlayback = () => { try { return audio?.stop?.() === true; } catch { return false; } };

  return Object.freeze({
    /** Stop audio: only the current playback. Pause and mute stay as they are. */
    stopAudio() {
      const started = now();
      const stopped = stopPlayback();
      emit({ type: 'live.audio', action: 'stop', stopped, ms: Math.max(0, now() - started) });
      return stopped;
    },
    pause() {
      if (paused) { report('pause'); return false; }
      paused = true;
      // Suggestions the user paused before stay paused after Resume.
      if (auto?.isActive?.()) { auto.pause('live_paused'); pausedAuto = true; }
      report('pause');
      return true;
    },
    resume() {
      if (!paused) { report('resume'); return false; }
      paused = false;
      if (pausedAuto) { pausedAuto = false; auto?.resume?.(); }
      report('resume');
      return true;
    },
    mute() {
      const was = muted;
      muted = true;
      stopPlayback();
      report('mute');
      return !was;
    },
    unmute() {
      const was = muted;
      muted = false;
      report('unmute');
      return was;
    },
    /** Called for every worker command before it runs. */
    admits(verb) {
      if (!paused || !isRequestAction(verb)) return true;
      blocked++;
      return false;
    },
    /** Called by a player before it starts reading out an answer. */
    canPlayAudio: () => !muted && !paused,
    status,
    report
  });
}
