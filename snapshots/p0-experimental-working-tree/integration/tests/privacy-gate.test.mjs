import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPrivacyGate} from '../capture/privacy-gate.mjs';

test('approval applies only to the exact preview and matching request', async () => {
  let preview;
  const gate=createPrivacyGate({showPreview:async p=>{preview=p},requestDecision:async({id})=>({id,action:'approve'})});
  assert.deepEqual(await gate({context:'Synthetic question?',commandId:'answer-short'}),{approved:true,context:'Synthetic question?'});
  assert.equal(preview.context,'Synthetic question?');
  const wrong=createPrivacyGate({showPreview:async()=>{},requestDecision:async()=>({id:'other',action:'approve'})});
  assert.deepEqual(await wrong({context:'Synthetic'}),{approved:false});
});

test('denial or cancellation never approves preview', async () => {
  const controller=new AbortController();
  const gate=createPrivacyGate({showPreview:async()=>controller.abort(),requestDecision:async()=>{throw Error('must not run')}});
  assert.deepEqual(await gate({context:'Synthetic',signal:controller.signal}),{approved:false});
  const denied=createPrivacyGate({showPreview:async()=>{},requestDecision:async({id})=>({id,action:'deny'})});
  assert.deepEqual(await denied({context:'Synthetic'}),{approved:false});
});
