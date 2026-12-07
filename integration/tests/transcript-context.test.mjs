import test from 'node:test';
import assert from 'node:assert/strict';
import { selectTranscriptContext } from '../live/transcript-context.mjs';

test('bounded context keeps the most recent question and complete sentence', () => {
  const text = 'Starsze zdanie. To jest ważny kontekst. Jakie są kolejne kroki?';
  const selected = selectTranscriptContext(text, 49);
  assert.equal(selected, 'To jest ważny kontekst. Jakie są kolejne kroki?');
  assert.ok(selected.length <= 49);
});

test('a long uninterrupted utterance is bounded and does not split a surrogate', () => {
  assert.equal(selectTranscriptContext('😀' + 'a'.repeat(9), 10), 'a'.repeat(9));
  assert.equal(selectTranscriptContext('a'.repeat(50), 10), 'a'.repeat(10));
});

test('empty or invalid inputs do not produce context', () => {
  assert.equal(selectTranscriptContext('   ', 10), '');
  assert.equal(selectTranscriptContext(null, 10), '');
  assert.equal(selectTranscriptContext('a', 0), '');
});
