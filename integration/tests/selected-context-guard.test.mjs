import test from 'node:test';
import assert from 'node:assert/strict';
import { ManualHintService } from '../live/manual-hint-service.mjs';
import { DesktopSession } from '../live/desktop-session.mjs';

test('selected transcript must fit context limit and invalid selection cannot fall back to follow-up', async () => {
  const session = new DesktopSession();
  session.update('current', { chunks: [{ chunkId: 'long', text: 'a'.repeat(20000) }] });
  let calls = 0;
  const service = new ManualHintService({ session, enabled: true, cooldownMs: 0, generate: async () => { calls++; return 'ok'; } });
  const oversized = await service.request({ selectedChunkIds: ['long'] });
  assert.equal(oversized.code, 'budget_input_too_large');
  const invalid = await service.request({ selectedChunkIds: ['missing'], allowEmptyTranscript: true, followUpContext: { previousAnswer: 'previous' } });
  assert.equal(invalid.code, 'empty_context');
  assert.equal(calls, 0);
});

