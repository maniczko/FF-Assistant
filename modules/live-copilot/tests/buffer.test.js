import test from 'node:test';
import assert from 'node:assert/strict';
import { TranscriptBuffer } from '../src/transcript-buffer.js';
function event(chunk_id,text,start_time,end_time,extra={}) {
  return {transcript_id:'meeting',chunk_id,text,start_time,end_time,speaker_name:'User',...extra};
}
const buf=()=>new TranscriptBuffer({meetingId:'meeting'});

test('inserts one chunk and snapshots text',()=>{
  const b=buf(); assert.equal(b.ingest(event('a','Cześć',0,1)).kind,'new');
  assert.equal(b.snapshot().text,'User: Cześć'); assert.equal(b.stats.inserted,1);
});
test('deduplicates exact retransmission',()=>{
  const b=buf(); b.ingest(event('a','Hello',0,1)); const x=b.ingest(event('a','Hello',0,1));
  assert.equal(x.kind,'duplicate'); assert.equal(b.size,1); assert.equal(b.stats.duplicates,1);
});
test('updates existing chunk; never concatenates earlier version',()=>{
  const b=buf(); b.ingest(event('a','Czy?',0,2));const before=b.snapshot();
  assert.equal(b.ingest(event('a','Czy możemy to zrobić?',0,3)).revision,2);
  assert.equal(b.snapshot().text,'User: Czy możemy to zrobić?');
  assert.equal(b.isSnapshotCurrent(before),false); assert.equal(b.stats.changed,1);
});
test('identical text from distinct chunk id is retained',()=>{
  const b=buf();b.ingest(event('a','ok',0,1));b.ingest(event('b','ok',2,3));
  assert.equal(b.size,2);assert.equal(b.snapshot().chunks.length,2);
});
test('out-of-order received chunks sorted by event timestamps',()=>{
  const b=buf();b.ingest(event('z','później',20,22));b.ingest(event('a','wcześniej',10,15));
  assert.deepEqual(b.snapshot().chunks.map(x=>x.chunkId),['a','z']);
});
test('windowSeconds limits older context by relative speech time',()=>{
  const b=buf();b.ingest(event('a','dawno',0,1));b.ingest(event('b','teraz',59,61));
  assert.deepEqual(b.snapshot({windowSeconds:30}).chunks.map(x=>x.chunkId),['b']);
});
test('explicit maxChars drops oversized sections instead of cutting words',()=>{
  const b=buf();b.ingest(event('a','zbyt długo',0,1));b.ingest(event('b','OK',10,11));
  const s=b.snapshot({maxChars:10});
  assert.equal(s.text,'User: OK');assert.equal(s.truncatedByBudget,true);
});
test('bounded memory evicts oldest updated chunk',()=>{
  const b=new TranscriptBuffer({meetingId:'meeting',maxChunks:2});
  b.ingest(event('a','A',0,1));b.ingest(event('b','B',1,2));b.ingest(event('a','A corrected',0,1));
  b.ingest(event('c','C',2,3)); assert.deepEqual(b.snapshot().chunks.map(c=>c.chunkId),['a','c']);
  assert.equal(b.stats.evicted,1);
});
test('reset clears sensitive context and invalidates prior snapshots',()=>{
  const b=buf();b.ingest(event('a','sensitive',0,1));const old=b.snapshot();b.reset('meeting2');
  assert.equal(b.size,0);assert.equal(b.snapshot().text,'');assert.equal(b.isSnapshotCurrent(old),false);
});
test('foreign meeting event is rejected but buffer stays intact',()=>{
  const b=buf();b.ingest(event('a','good',0,1));
  assert.throws(()=>b.ingest(event('b','bad',2,3,{transcript_id:'other'})),e=>e.code==='other_meeting');
  assert.equal(b.size,1);assert.equal(b.stats.rejected,1);
});
test('immutable snapshots are not changed by newer chunks',()=>{
  const b=buf();b.ingest(event('a','previous',0,1));const s=b.snapshot();
  b.ingest(event('a','latest',0,1));
  assert.equal(s.text,'User: previous');assert.equal(b.snapshot().text,'User: latest');
});
test('same chunk id with changed speaker/time is a correction',()=>{
  const b=buf();b.ingest(event('a','hi',0,1));b.ingest(event('a','hi',0,2,{speaker_name:'New'}));
  assert.equal(b.stats.changed,1);assert.equal(b.snapshot().chunks[0].speakerLabel,'New');
});
test('maxChunks and snapshot limits are validated',()=>{
  assert.throws(()=>new TranscriptBuffer({meetingId:'meeting',maxChunks:0}),RangeError);
  assert.throws(()=>buf().snapshot({windowSeconds:-1}),RangeError);
  assert.throws(()=>buf().snapshot({maxChars:0}),RangeError);
});

test('new speech chunk invalidates older hint context',()=>{
  const b=buf();b.ingest(event('a','pytanie?',0,1));const old=b.snapshot();
  b.ingest(event('b','pytanie odwołane',1.1,2));
  assert.equal(b.isSnapshotCurrent(old),false);
});
