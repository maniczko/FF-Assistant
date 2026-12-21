import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createOpenAiTtsClient, prepareConciseSpeechText } from '../live/openai-tts-client.mjs';
import { createAudioTtsService } from '../live/audio-tts-service.mjs';
import { createLiveControls } from '../live/live-controls.mjs';

test('FF-124: TTS client streams odd-split PCM chunks on 2-byte boundary without buffering whole response', async () => {
  const received = [];
  const client = createOpenAiTtsClient({
    apiKey: 'test-key',
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      assert.equal(body.model, 'gpt-4o-mini-tts');
      assert.equal(body.response_format, 'pcm');
      return {
        ok: true,
        status: 200,
        body: Readable.from([
          Buffer.from([1, 2, 3]), // odd byte splits across chunks
          Buffer.from([4, 5, 6, 7]),
          Buffer.from([8])
        ])
      };
    }
  });
  const res = await client.streamPcmSpeech({
    text: 'Powiedz: sprawdzamy kontrakt [N1] i termin do piątku.',
    onChunk: chunk => {
      assert.equal(chunk.length % 2, 0);
      received.push(chunk);
    }
  });
  assert.equal(received.length, 3);
  assert.deepEqual(Buffer.concat(received), Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]));
  assert.equal(res.bytes, 8);
  assert.equal(prepareConciseSpeechText('A'.repeat(450)).length <= 400, true);
});

test('FF-124/FF-125/FF-128: 20 consecutive manual speak + instant interrupt calls obey queue=1, stopAudio and mute', async () => {
  const outputs = [{ id: 'hp-1', name: 'Jabra Headphones', isDefault: false, formFactor: 3, isHeadphones: true, isVirtual: false, riskClass: 'safe_headphones' }];
  let playStarted = 0;
  let abortedCount = 0;
  const ttsClient = createOpenAiTtsClient({
    apiKey: 'test-key',
    fetchImpl: async (_url, init) => ({
      ok: true,
      status: 200,
      body: (async function* () {
        yield Buffer.from([10, 20, 30, 40]);
        await new Promise(resolve => {
          const timer = setTimeout(resolve, 150);
          init.signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
        });
      })()
    })
  });
  const player = {
    async playStream({ signal, streamChunks }) {
      playStarted++;
      signal.addEventListener('abort', () => { abortedCount++; }, { once: true });
      await streamChunks(() => {});
      if (signal.aborted) throw Error('cancelled');
      return { ok: true, first_audible_ms: 8 };
    }
  };
  let service;
  const controls = createLiveControls({ audio: { stop: () => service.stop(), status: () => service.status() } });
  service = createAudioTtsService({
    selector: { resolve: async () => ({ ok: true, output: { id: 'hp-1', name: 'Jabra Headphones' } }) },
    ttsClient,
    player,
    listDetailedOutputs: async () => outputs,
    liveControls: controls,
    getConfig: () => ({ volume: 0.75, duckingOptIn: false })
  });
  service.startSession('sess-20');

  // 20 speak + immediate interrupt cycles (< 100 ms stop)
  for (let i = 0; i < 20; i++) {
    const req = service.speak({ sessionId: 'sess-20', mode: 'manual', manualApproved: true, text: `Podpowiedź numer ${i}` });
    await new Promise(r => setImmediate(r));
    assert.equal(controls.stopAudio(), true);
    const outcome = await req;
    assert.equal(outcome.ok, false);
    assert.equal(outcome.code, 'cancelled');
  }
  assert.equal(playStarted, 20);
  assert.equal(abortedCount, 20);

  // Overlapping playback rejected with busy unless replaceActive=true
  const slowReq = service.speak({ sessionId: 'sess-20', mode: 'manual', manualApproved: true, text: 'Pierwsza' });
  await new Promise(r => setImmediate(r));
  const secondOverlap = await service.speak({ sessionId: 'sess-20', mode: 'manual', manualApproved: true, text: 'Druga' });
  assert.equal(secondOverlap.code, 'busy');
  controls.stopAudio();
  await slowReq;

  // Mute blocks audio while preserving session
  controls.mute();
  assert.equal((await service.speak({ sessionId: 'sess-20', mode: 'manual', manualApproved: true, text: 'Po wyciszeniu' })).code, 'audio_muted');
});
