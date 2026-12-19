import test from 'node:test';
import assert from 'node:assert/strict';
import { computeVadAndAcoustics } from '../coach/vad-segmenter.mjs';

function sample(fade = false) {
  const rate = 16000;
  const samples = new Int16Array(rate * 2);
  for (let i = 0; i < rate * 1.4; i++) {
    const amplitude = fade && i >= rate * 1.04 ? 1800 : 12000;
    samples[i] = Math.round(amplitude * Math.sin(2 * Math.PI * 180 * i / rate));
  }
  return samples;
}

test('FF-259: VAD hangover silence cannot fabricate ending fade', () => {
  const stable = computeVadAndAcoustics({ pcm16Samples: sample(), hangoverMs: 120 });
  const noHangover = computeVadAndAcoustics({ pcm16Samples: sample(), hangoverMs: 0 });
  assert.equal(stable.objectiveMetrics.endingFadeCount, 0);
  assert.equal(stable.objectiveMetrics.endingFadeCount, noHangover.objectiveMetrics.endingFadeCount);
  const faded = computeVadAndAcoustics({ pcm16Samples: sample(true), hangoverMs: 120 });
  assert.ok(faded.objectiveMetrics.endingFadeCount > 0);
});
