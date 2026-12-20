/** FF-127: controlled volume and opt-in ducking policies without permanently muting Teams. */

const NEVER_MUTE_PROCESS_RX = /^(?:ms-teams|teams|zoom|webex|slack|discord|chrome|msedge|firefox|fireflies)$/i;

export function clampPlaybackVolume(value, fallback = 0.8) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, Math.round(n * 100) / 100));
}

export function normalizeDuckingPolicy({ duckingOptIn = false, duckFactor = 0.55 } = {}) {
  const raw = Number(duckFactor);
  const clamped = Number.isFinite(raw) ? Math.max(0.25, Math.min(0.9, Math.round(raw * 100) / 100)) : 0.55;
  return Object.freeze({
    duckingOptIn: duckingOptIn === true,
    duckFactor: clamped
  });
}

export function computeDuckedTargetVolume(currentVolume, duckFactor = 0.55) {
  const cur = clampPlaybackVolume(currentVolume, 1.0);
  const factor = normalizeDuckingPolicy({ duckingOptIn: true, duckFactor }).duckFactor;
  if (cur <= 0.05) return cur;
  return Math.max(0.05, Math.round(cur * factor * 1000) / 1000);
}

export function shouldDuckAudioSession({ processName = '', isSystemSounds = false, active = true } = {}) {
  if (!active || isSystemSounds) return false;
  const clean = String(processName || '').trim().replace(/\.exe$/i, '');
  // Gentle ducking adjusts volume slightly during speech but never drops Teams/meeting apps to 0.
  return clean.length > 0 || !NEVER_MUTE_PROCESS_RX.test(clean);
}

export function buildDuckRestorePlan(snapshots = []) {
  if (!Array.isArray(snapshots)) return [];
  const plan = [];
  for (const s of snapshots) {
    if (!s || typeof s.instanceId !== 'string' || !s.instanceId.trim()) continue;
    const vol = clampPlaybackVolume(s.originalVolume, 1.0);
    plan.push(Object.freeze({ instanceId: s.instanceId, originalVolume: vol }));
  }
  return Object.freeze(plan);
}
