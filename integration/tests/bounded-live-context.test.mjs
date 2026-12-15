import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TranscriptBuffer } from '../../modules/live-copilot/src/transcript-buffer.js';
import { ManualHintService } from '../live/manual-hint-service.mjs';
import { boundLiveContext } from '../live/bounded-live-context.mjs';

const add = (buffer, id, start, end) => buffer.ingest({ transcript_id: 'm', chunk_id: id,
  text: id, start_time: start, end_time: end, speaker_name: 'User' });
const sessionFor = buffer => ({ safeSnapshot: opts => ({ ok: true, snapshot: buffer.snapshot(opts) }) });

test('30, 60 and 120 second windows exclude old and boundary-crossing chunks', () => {
  const b = new TranscriptBuffer({ meetingId: 'm' });
  add(b, 'hour', 0, 3600); add(b, 'old', 3470, 3479); add(b, 'two-min', 3480, 3482);
  add(b, 'one-min', 3540, 3542); add(b, 'half-min', 3570, 3572); add(b, 'latest', 3598, 3600);
  for (const [seconds, expected] of [[30,['half-min','latest']], [60,['one-min','half-min','latest']],
    [120,['two-min','one-min','half-min','latest']]]) {
    const result = boundLiveContext(b.snapshot({ windowSeconds: seconds }), seconds);
    assert.deepEqual(result.chunks.map(c => c.chunkId), expected);
    assert.ok(!result.text.includes('hour'));
  }
});

test('manual generation never receives the hour-long crossing chunk', async () => {
  const b = new TranscriptBuffer({ meetingId: 'm' });
  add(b, 'whole-hour-private', 0, 3600); add(b, 'recent-question', 3595, 3600);
  let context;
  const service = new ManualHintService({ session: sessionFor(b), enabled: true,
    generate: async request => { context = request; return 'OK'; } });
  assert.equal((await service.request()).ok, true);
  assert.ok(JSON.stringify(context).includes('recent-question'));
  assert.ok(!JSON.stringify(context).includes('whole-hour-private'));
});

test('a single hour-long chunk fails closed without invoking the generator', async () => {
  const b = new TranscriptBuffer({ meetingId: 'm' }); add(b, 'private', 0, 3600);
  let called = false;
  const service = new ManualHintService({ session: sessionFor(b), enabled: true,
    generate: async () => { called = true; return 'OK'; } });
  assert.equal((await service.request()).code, 'empty_context');
  assert.equal(called, false);
});

test('invalid partial timestamps fail closed; untimed desktop snapshot is unchanged', () => {
  const bad = { latestEndSeconds: 100, text: 'secret', chunks: [{ startSeconds: 1 }] };
  assert.equal(boundLiveContext(bad, 30).text, '');
  const desktop = { text: 'captured', chunks: [{ chunkId: 'desktop', revision: 1 }] };
  assert.equal(boundLiveContext(desktop, 30), desktop);
});
