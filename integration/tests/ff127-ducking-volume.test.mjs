import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampPlaybackVolume, normalizeDuckingPolicy, computeDuckedTargetVolume, shouldDuckAudioSession, buildDuckRestorePlan } from '../live/audio-ducking.mjs';

test('FF-127: volume clamp, opt-in ducking factor bounds, Teams non-mute protection, and restore plan', () => {
  assert.equal(clampPlaybackVolume(1.8), 1);
  assert.equal(clampPlaybackVolume(-0.2), 0);
  assert.equal(clampPlaybackVolume('bad', 0.8), 0.8);

  const policy = normalizeDuckingPolicy({ duckingOptIn: false, duckFactor: 0.05 });
  assert.equal(policy.duckingOptIn, false);
  assert.equal(policy.duckFactor, 0.25);

  // Compute ducked target volume safely above audible floor (>= 0.05) and never zero-mutes Teams
  assert.equal(computeDuckedTargetVolume(0.8, 0.55), 0.44);
  assert.equal(computeDuckedTargetVolume(0.05, 0.25), 0.05);
  assert.equal(shouldDuckAudioSession({ processName: 'System', isSystemSounds: true, active: true }), false);
  assert.equal(shouldDuckAudioSession({ processName: 'ms-teams.exe', isSystemSounds: false, active: true }), true);

  const restore = buildDuckRestorePlan([
    { instanceId: 'sess-a', originalVolume: 0.9 },
    { instanceId: '', originalVolume: 0.5 },
    { instanceId: 'sess-b', originalVolume: 2.0 }
  ]);
  assert.equal(restore.length, 2);
  assert.deepEqual(restore, [
    { instanceId: 'sess-a', originalVolume: 0.9 },
    { instanceId: 'sess-b', originalVolume: 1 }
  ]);
});
