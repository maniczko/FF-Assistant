import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeLatency } from '../../scripts/summarize-latency.mjs';
import { ManualHintService } from '../live/manual-hint-service.mjs';

test('median and nearest-rank p95 exclude missing values and separate scenarios', () => {
  const rows = Array.from({length:20}, (_,i) => ({mode:'offline_demo',outcome:'shown',snapshot_ms:i+1}));
  rows.push({mode:'offline_demo',outcome:'shown',snapshot_ms:null});
  rows.push({mode:'openai_fixture',outcome:'shown',snapshot_ms:100});
  rows.push({mode:'offline_demo',outcome:'cancelled',snapshot_ms:200});
  const [demo,cancelled,api] = summarizeLatency(rows);
  assert.equal(demo.n,21);
  assert.deepEqual(demo.metrics.snapshot_ms,{n:20,p50:10.5,p95:19});
  assert.deepEqual(demo.metrics.capture_ms,{n:0,p50:null,p95:null});
  assert.equal(cancelled.metrics.snapshot_ms.p50,200);
  assert.equal(api.metrics.snapshot_ms.p50,100);
});

test('failed or cancelled generation is measured once, and missing context never invokes the model', async () => {
  const snapshot = {meetingId:'private meeting',chunks:[{chunkId:'secret chunk'}],text:'private transcript'};
  for (const expected of ['ai_timeout','cancelled','empty_context']) {
    let calls = 0;
    let service;
    service = new ManualHintService({
      enabled:true,
      session:{safeSnapshot:()=>({ok:true,snapshot:expected==='empty_context'?{chunks:[]}:snapshot})},
      generate:async ()=>{
        calls++;
        if (expected==='cancelled') service.cancel();
        throw new Error('openai_timeout');
      }
    });
    const latency = {started:performance.now()};
    const result = await service.request({latency});
    assert.equal(result.code,expected);
    assert.equal(calls,expected==='empty_context'?0:1);
    assert.ok(latency.snapshot_ms>=0);
    if(expected==='empty_context') assert.equal(latency.generation_ms,undefined);
    else assert.ok(latency.generation_ms>=0);
    assert.doesNotMatch(JSON.stringify(latency),/private|secret/);
  }
});
