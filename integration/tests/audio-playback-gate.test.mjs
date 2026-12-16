import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAudioPlaybackGate } from '../live/audio-playback-gate.mjs';

const fixture = () => {
  let calls = 0;
  const gate = createAudioPlaybackGate({ selector:{resolve:async()=>({ok:true,output:{id:'headphones'}})}, play:async()=>{calls++;} });
  return { gate, calls:()=>calls };
};
test('30 text-only or non-consenting requests never invoke playback', async () => {
  const {gate,calls} = fixture(); gate.startSession('meeting-a');
  for (let i=0;i<30;i++) {
    const mode = i%2 ? 'text-only' : 'automatic';
    const response = await gate.request({sessionId:'meeting-a',mode,text:'synthetic'});
    assert.equal(response.ok,false);
  }
  assert.equal(calls(),0);
});
test('manual action and automatic opt-in are independent and scoped to one session', async () => {
  const {gate,calls} = fixture(); gate.startSession('one');
  assert.equal((await gate.request({sessionId:'one',mode:'manual',text:'hello'})).code,'manual_action_required');
  assert.equal((await gate.request({sessionId:'one',mode:'manual',text:'hello',manualApproved:true})).ok,true);
  assert.equal((await gate.request({sessionId:'one',mode:'automatic',text:'hello'})).code,'audio_opt_in_required');
  assert.equal(gate.setAutomatic('one',true).ok,true);
  assert.equal((await gate.request({sessionId:'one',mode:'automatic',text:'hello'})).ok,true);
  gate.startSession('two');
  assert.equal((await gate.request({sessionId:'two',mode:'automatic',text:'hello'})).code,'audio_opt_in_required');
  assert.equal(gate.setAutomatic('one',true).code,'invalid_session'); assert.equal(calls(),2);
});
test('unavailable selection never calls playback; errors do not disclose input', async () => {
  let calls=0;
  const gate=createAudioPlaybackGate({selector:{resolve:async()=>({ok:false,code:'output_disconnected'})},play:async()=>{calls++;}});
  gate.startSession('one'); gate.setAutomatic('one',true);
  assert.deepEqual(await gate.request({sessionId:'one',mode:'automatic',text:'private fixture'}),{ok:false,code:'output_unavailable'});
  assert.equal(calls,0);
});
test('session replacement and stop abort the active request and block overlapping playback', async () => {
  let finish, signal, calls=0;
  const pending=new Promise(resolve=>{finish=resolve;});
  const gate=createAudioPlaybackGate({selector:{resolve:async()=>({ok:true,output:{id:'headphones'}})},play:async x=>{calls++; signal=x.signal; await pending;}});
  gate.startSession('one');
  const first=gate.request({sessionId:'one',mode:'manual',manualApproved:true,text:'old'});
  await new Promise(resolve=>setImmediate(resolve));
  gate.startSession('two'); assert.equal(signal.aborted,true);
  assert.equal((await gate.request({sessionId:'two',mode:'manual',manualApproved:true,text:'new'})).code,'busy');
  finish(); assert.equal((await first).code,'cancelled'); assert.equal(calls,1);
});
test('revoking automatic opt-in while resolving a device prevents playback', async () => {
  let finish, calls=0;
  const pending=new Promise(resolve=>{finish=resolve;});
  const gate=createAudioPlaybackGate({selector:{resolve:()=>pending},play:async()=>{calls++;}});
  gate.startSession('one'); gate.setAutomatic('one',true);
  const req=gate.request({sessionId:'one',mode:'automatic',text:'hello'});
  gate.setAutomatic('one',false); finish({ok:true,output:{id:'headphones'}});
  assert.equal((await req).code,'cancelled'); assert.equal(calls,0);
});
