import test from 'node:test';
import assert from 'node:assert/strict';
import { CoachOrchestrator } from '../coach/coach-orchestrator.mjs';

test('FF-261: multi-speaker meeting without an isolated track is blocked before audio access', async () => {
  const orchestrator = new CoachOrchestrator({
    budgetGuard: {},
    vault: { checkProcessingPermission: () => ({ allowed: true }) }
  });
  const result = await orchestrator.runPipeline({
    meetingId: 'ff261', explicitProfile: 'prywatne', mode: 'offline_local',
    recordingConsent: true, audioFilePath: 'no-such-file.wav',
    transcriptText: 'Iwo 00:01: Pierwsza wypowiedź.\nAnna 00:05: Druga wypowiedź.', userSpeaker: 'Iwo'
  });
  assert.equal(result.status, 'blocked_speaker_isolation');
  assert.equal(result.reason, 'speaker_specific_audio_required');
});
