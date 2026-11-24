import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { makeMockHint } from '../mock-hint.mjs';
const here = dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(readFileSync(resolve(here, '../../modules/live-copilot/fixtures/demo-events.json'), 'utf8'));
test('bridge uses Live v0.2 buffer and emits schema v1 with provenance', () => {
 const result = makeMockHint(fixture);
 assert.equal(result.type, 'hint.ready');
 assert.equal(result.schemaVersion, 1);
 assert.equal(result.meetingId, 'meeting-demo');
 assert.deepEqual(result.sourceChunkIds, ['a', 'b', 'c']);
 assert.equal(result.stale, false);
 assert.equal(result.origin, 'synthetic-fixture-only');
 assert.match(result.shortAnswer, /koszty/);
});
test('CLI prints exactly one JSON line and never echoes fixture transcript', () => {
 const c = spawnSync(process.execPath,[resolve(here, '../mock-hint.mjs')],{encoding:'utf8'});
 assert.equal(c.status,0);
 assert.equal(c.stderr,'');
 const lines = c.stdout.trimEnd().split('\n');
 assert.equal(lines.length,1);
 const obj = JSON.parse(lines[0]);
 assert.equal(obj.type,'hint.ready');
 assert.equal(c.stdout.includes('Czy możemy przesunąć'), false);
});
test('rejects invalid fixture events and does not output user text',()=>{
 assert.throws(()=>makeMockHint([{transcript_id:'meeting-demo',chunk_id:'a',text:'secret',start_time:-1,end_time:1}]), /Invalid Fireflies event/);
});
test('rejects mixed meeting source chunks',()=>{
 const f=[...fixture,{...fixture[0],transcript_id:'different-meeting',chunk_id:'z'}];
 assert.throws(()=>makeMockHint(f),/Invalid Fireflies event/);
});
test('unsupported CLI option is safely rejected',()=>{
 const c=spawnSync(process.execPath,[resolve(here,'../mock-hint.mjs'),'--danger'],{encoding:'utf8'});
 assert.equal(c.status,1);
 assert.equal(c.stdout,'');
 assert.equal(c.stderr.includes('secret'),false);
});
