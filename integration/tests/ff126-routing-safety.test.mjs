import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { assessAudioRoutingSafety } from '../live/audio-routing-guard.mjs';
import { createAudioTtsService } from '../live/audio-tts-service.mjs';

test('FF-126: blocks virtual loopback outputs/captures and restricts speakers in automatic mode', async () => {
  const cableOut = { id: 'cable-1', name: 'CABLE Input (VB-Audio Virtual Cable)', isDefault: false };
  const speakersOut = { id: 'spk-1', name: 'Głośniki (Realtek(R) Audio)', isDefault: true, formFactor: 1 };
  const headphonesOut = { id: 'hp-1', name: 'Sony WH-1000XM5 Headphones', isDefault: false, formFactor: 3 };

  const resVirtual = assessAudioRoutingSafety({ selectedOutput: cableOut, outputs: [cableOut], mode: 'manual', allowSpeakerManualTest: true });
  assert.equal(resVirtual.safe, false);
  assert.equal(resVirtual.code, 'virtual_loopback_risk');

  const resAutoSpeakers = assessAudioRoutingSafety({ selectedOutput: speakersOut, outputs: [speakersOut], mode: 'automatic' });
  assert.equal(resAutoSpeakers.safe, false);
  assert.equal(resAutoSpeakers.code, 'unsafe_audio_route');

  const resManualSpeakers = assessAudioRoutingSafety({ selectedOutput: speakersOut, outputs: [speakersOut], mode: 'manual', allowSpeakerManualTest: true });
  assert.equal(resManualSpeakers.safe, true);
  assert.equal(resManualSpeakers.warning, 'caution_speakers');

  const resVirtualCapture = assessAudioRoutingSafety({
    selectedOutput: headphonesOut,
    outputs: [headphonesOut],
    captureDevices: [{ id: 'cap-1', name: 'Stereo Mix (Realtek)', isDefault: true }],
    mode: 'automatic'
  });
  assert.equal(resVirtualCapture.safe, false);
  assert.equal(resVirtualCapture.code, 'virtual_loopback_risk');

  const resSafe = assessAudioRoutingSafety({
    selectedOutput: headphonesOut,
    outputs: [headphonesOut],
    captureDevices: [{ id: 'mic-1', name: 'Zestaw mikrofonów', isDefault: true }],
    mode: 'automatic'
  });
  assert.equal(resSafe.safe, true);
  assert.equal(resSafe.riskClass, 'safe_headphones');
});

test('FF-126: AudioTtsService fails closed on unsafe speaker route without calling TTS or player', async () => {
  let ttsCalls = 0;
  let playCalls = 0;
  const service = createAudioTtsService({
    selector: { resolve: async () => ({ ok: true, output: { id: 'spk-1', name: 'Głośniki' } }) },
    ttsClient: { streamPcmSpeech: async () => { ttsCalls++; return {}; } },
    player: { playStream: async () => { playCalls++; return {}; } },
    listDetailedOutputs: async () => [{ id: 'spk-1', name: 'Głośniki', isDefault: true, formFactor: 1 }]
  });
  service.startSession('s-1');
  service.setAutomatic('s-1', true);
  const res = await service.speak({ sessionId: 's-1', mode: 'automatic', text: 'Test na głosnikach' });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'unsafe_audio_route');
  assert.equal(ttsCalls, 0);
  assert.equal(playCalls, 0);
});

test('FF-126 static check: WASAPI render engine never references capture/microphone activation', () => {
  const playerSrc = fs.readFileSync('scripts/Invoke-FfAudioPlayer.ps1', 'utf8');
  assert.equal(/eCapture|Flow\.Capture|IAudioCaptureClient|waveInOpen/i.test(playerSrc), false);
});
