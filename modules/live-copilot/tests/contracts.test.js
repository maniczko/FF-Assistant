import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBroadcast, ValidationError, newSessionState } from '../src/contracts.js';
const good = () => ({ transcript_id: 'm', chunk_id: 'a', text: 'Żółw', speaker_name: ' A ', start_time: 1, end_time: 2 });

test('normalizes documented Fireflies event fields', () => {
  const x = normalizeBroadcast(good(), 'm');
  assert.deepEqual(x, {meetingId:'m',chunkId:'a',text:'Żółw',speakerLabel:'A',startSeconds:1,endSeconds:2});
  assert(Object.isFrozen(x));
});
test('missing speaker is permitted', () => {
  const e = good(); delete e.speaker_name;
  assert.equal(normalizeBroadcast(e, 'm').speakerLabel, null);
});
test('rejects other meeting, no mixing transcripts', () => {
  assert.throws(() => normalizeBroadcast(good(), 'different'), e => e.code === 'other_meeting');
});
test('rejects invalid timestamp and backwards range', () => {
  assert.throws(() => normalizeBroadcast({...good(), end_time: -1}, 'm'), ValidationError);
  assert.throws(() => normalizeBroadcast({...good(), start_time: 3}, 'm'), ValidationError);
  assert.throws(() => normalizeBroadcast({...good(), start_time: '1'}, 'm'), ValidationError);
  assert.throws(() => normalizeBroadcast({...good(), end_time: Infinity}, 'm'), ValidationError);
});
test('rejects too long text and empty chunk id', () => {
  assert.throws(() => normalizeBroadcast({...good(), text: 'x'.repeat(20_001)}, 'm'), ValidationError);
  assert.throws(() => normalizeBroadcast({...good(), chunk_id: ' '}, 'm'), ValidationError);
});
test('event validation errors never include user text or API tokens', () => {
  let error; try { normalizeBroadcast({...good(), end_time:'secret transcript'}, 'm'); } catch(e) { error=e; }
  assert(!error.message.includes('secret transcript'));
});
test('session starts idle', () => assert.deepEqual(newSessionState('m'), {meetingId:'m',status:'idle'}));
