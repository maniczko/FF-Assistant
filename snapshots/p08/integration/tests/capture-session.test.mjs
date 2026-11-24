import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCaptureCoordinator} from '../capture/capture-session.mjs';

function makeAdapter(overrides={}) {
 const calls=[];
 const snapshot={targetCount:1,panelState:'expanded',targetId:'synthetic-target',canRestoreCollapsed:true};
 return {calls,snapshot,
  inspect:async()=>{calls.push('inspect');return snapshot},
  expand:async()=>{calls.push('expand')},
  copy:async()=>{calls.push('copy');return {targetId:'synthetic-target',confirmed:true,text:'synthetic text'}},
  restorePanel:async()=>{calls.push('restore');return true},
  restoreFocusIfSafe:async()=>{calls.push('focus')},...overrides};
}
test('expanded target copied without panel mutation',async()=>{
 const a=makeAdapter(), result=await createCaptureCoordinator(a)();
 assert.equal(result.ok,true);assert.equal(result.text,'synthetic text');assert.deepEqual(a.calls,['inspect','copy']);
});
test('collapsed target is restored after synthetic copy',async()=>{
 const a=makeAdapter();a.snapshot.panelState='collapsed';
 const result=await createCaptureCoordinator(a)();
 assert.equal(result.ok,true);assert.deepEqual(a.calls,['inspect','expand','copy','restore','focus']);
});
test('collapsed target is never expanded when restoration is unverified',async()=>{
 const a=makeAdapter();a.snapshot.panelState='collapsed';a.snapshot.canRestoreCollapsed=false;
 assert.equal((await createCaptureCoordinator(a)()).code,'collapsed_restore_unverified');
 assert.ok(!a.calls.includes('expand'));assert.ok(!a.calls.includes('copy'));
});
test('ambiguous targets never trigger copy',async()=>{
 const a=makeAdapter();a.snapshot.targetCount=2;
 assert.equal((await createCaptureCoordinator(a)()).code,'ambiguous_target');assert.ok(!a.calls.includes('copy'));
 assert.ok(!a.calls.includes('focus'));
});
test('target identity cannot be changed by mutating an earlier observation',async()=>{
 const a=makeAdapter();
 a.copy=async()=>{a.snapshot.targetId='other-target';return {targetId:'other-target',confirmed:true,text:'synthetic'}};
 const result=await createCaptureCoordinator(a)();
 assert.deepEqual(result,{ok:false,code:'copy_unconfirmed'});
});
test('blank and non-string target identities cannot trigger cleanup or copy',async()=>{
 for (const targetId of ['   ',42,{}]) {
  const a=makeAdapter();a.snapshot.targetId=targetId;
  assert.deepEqual(await createCaptureCoordinator(a)(),{ok:false,code:'ambiguous_target'});
  assert.deepEqual(a.calls,['inspect']);
 }
});
test('failed copy or expansion attempts panel restoration without returning source text',async()=>{
 for(const stage of ['copy','expand']){
  const a=makeAdapter();a.snapshot.panelState='collapsed';a[stage]=async()=>{throw Error('sensitive test text')};
  const result=await createCaptureCoordinator(a)();assert.equal(result.code,'capture_failed');
  assert.ok(a.calls.includes('restore'));assert.ok(!JSON.stringify(result).includes('sensitive'));
 }
});
test('unconfirmed restoration suppresses otherwise successful text',async()=>{
 const a=makeAdapter({restorePanel:async()=>false});a.snapshot.panelState='collapsed';
 assert.deepEqual(await createCaptureCoordinator(a)(),{ok:false,code:'restore_failed'});
});
test('mismatched target and unconfirmed clipboard are not accepted',async()=>{
 for(const result of [{targetId:'other',confirmed:true,text:'synthetic'},{targetId:'synthetic-target',confirmed:false,text:'synthetic'}]) {
  const a=makeAdapter({copy:async()=>result});assert.equal((await createCaptureCoordinator(a)()).code,'copy_unconfirmed');
 }
});
test('timeout aborts cooperative copy before restoring the panel',async()=>{
 const calls=[];const a=makeAdapter({copy:({},{signal})=>new Promise(resolve=>signal.addEventListener('abort',()=>{calls.push('copy-ended');resolve(null)},{once:true})),restorePanel:async()=>{calls.push('restore');return true}});
 a.snapshot.panelState='collapsed'; const result=await createCaptureCoordinator(a,{timeoutMs:20})();
 assert.equal(result.code,'timeout');assert.deepEqual(calls,['copy-ended','restore']);
});
test('second operation is rejected while one is active',async()=>{
 let release;const pending=new Promise(r=>release=r);const a=makeAdapter({copy:async()=>{await pending;return {targetId:'synthetic-target',confirmed:true,text:'synthetic'}}});
 const capture=createCaptureCoordinator(a);const first=capture();await new Promise(r=>setImmediate(r));
 assert.equal((await capture()).code,'busy');release();assert.equal((await first).ok,true);
});

test('cancellation retains the lock until the panel has actually been restored',async()=>{
 let release; const restoration=new Promise(resolve=>{release=resolve});
 let started; const entered=new Promise(resolve=>{started=resolve});
 const a=makeAdapter({copy:async(_snapshot,{signal})=>new Promise(resolve=>{
  signal.addEventListener('abort',()=>resolve(null),{once:true});started();
 }),restorePanel:async()=>{await restoration;return true}});
 a.snapshot.panelState='collapsed'; const capture=createCaptureCoordinator(a,{timeoutMs:2000});
 const controller=new AbortController(); const first=capture({signal:controller.signal});
 await entered; controller.abort();
 assert.deepEqual(await first,{ok:false,code:'cancelled'});
 assert.deepEqual(await capture(),{ok:false,code:'busy'});
 release(); await new Promise(resolve=>setImmediate(resolve));
 a.copy=async()=>({targetId:'synthetic-target',confirmed:true,text:'synthetic'});
 assert.equal((await capture()).ok,true);
});
test('already cancelled operation performs no adapter actions',async()=>{
 const a=makeAdapter(); const capture=createCaptureCoordinator(a);
 assert.deepEqual(await capture({signal:AbortSignal.abort()}),{ok:false,code:'cancelled'});
 assert.deepEqual(a.calls,[]);
});

test('non-cooperative operation times out, blocks overlap, and restores only after it settles',async()=>{
 let release; const gate=new Promise(resolve=>{release=resolve}); const calls=[];
 const a=makeAdapter({copy:async()=>{calls.push('copy');await gate;calls.push('settled');return {targetId:'synthetic-target',confirmed:true,text:'synthetic'}},restorePanel:async()=>{calls.push('restore');return true}});
 a.snapshot.panelState='collapsed'; const capture=createCaptureCoordinator(a,{timeoutMs:50});
 const result=await capture(); assert.deepEqual(result,{ok:false,code:'timeout'});
 assert.deepEqual(await capture(),{ok:false,code:'busy'});assert.deepEqual(calls,['copy']);
 release(); await new Promise(resolve=>setTimeout(resolve,30));
 assert.deepEqual(calls,['copy','settled','restore']);
});
