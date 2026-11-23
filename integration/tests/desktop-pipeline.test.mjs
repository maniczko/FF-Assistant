import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDesktopPipeline} from '../capture/desktop-pipeline.mjs';

test('capture, privacy approval, one generation and presentation happen in order', async () => {
  const steps=[];
  const p=createDesktopPipeline({capture:async()=>{steps.push('capture');return {ok:true,text:'Synthetic question?'}},
    privacyGate:async({context})=>{steps.push('privacy');assert.equal(context,'Synthetic question?');return true},
    generate:async()=>{steps.push('generate');return 'Synthetic answer'},present:async({answer})=>{steps.push('present');assert.equal(answer,'Synthetic answer')}});
  assert.equal((await p.run('answer-short')).ok,true);
  assert.deepEqual(steps,['capture','privacy','generate','present']);
});

test('failed capture and denied privacy never call the generator', async () => {
  for (const [capture,gate] of [[{ok:false},true],[{ok:true,text:'Synthetic'},false]]) {
    let calls=0; const p=createDesktopPipeline({capture:async()=>capture,privacyGate:async()=>gate,generate:async()=>{calls++},present:async()=>{}});
    assert.equal((await p.run('x')).ok,false); assert.equal(calls,0);
  }
});

test('concurrent requests and late cancelled output cannot be presented', async () => {
  let finish; let shown=0; let started;
  const ready=new Promise(r=>started=r);
  const p=createDesktopPipeline({capture:async()=>({ok:true,text:'Synthetic'}),privacyGate:async()=>true,
    generate:()=>{started();return new Promise(r=>finish=r)},present:async()=>{shown++}});
  const first=p.run('x'); await ready;
  assert.equal((await p.run('x')).code,'busy'); assert.equal(p.cancel(),true);
  finish('late answer'); assert.equal((await first).code,'cancelled'); assert.equal(shown,0);
});
