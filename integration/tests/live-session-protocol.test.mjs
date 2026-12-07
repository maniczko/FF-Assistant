import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {resolve} from 'node:path';
const entry=resolve(import.meta.dirname,'../live-manual.mjs');
function openDemo(){
  const p=spawn(process.execPath,[entry,'--demo'],{
    stdio:['pipe','pipe','pipe'],env:{PATH:process.env.PATH}
  });
  p.stdout.setEncoding('utf8');
  const msgs=[];
  const waits=[];
  let buffered='';
  p.stdout.on('data',chunk=>{
    buffered+=chunk;
    while(buffered.includes('\n')){
      const n=buffered.indexOf('\n');const line=buffered.slice(0,n);buffered=buffered.slice(n+1);
      if (!line.trim())continue;
      const msg=JSON.parse(line);msgs.push(msg);
      for (const wait of [...waits]) if(wait.predicate(msg)){
        waits.splice(waits.indexOf(wait),1);clearTimeout(wait.timer);wait.resolve(msg);
      }
    }
  });
  const next=(predicate=()=>true,timeoutMs=2000)=>{
    const existing=msgs.find(predicate);
    if(existing)return Promise.resolve(existing);
    return new Promise((resolve,reject)=>{
      const wait={predicate,resolve};
      wait.timer=setTimeout(()=>{waits.splice(waits.indexOf(wait),1);reject(Error('Timeout waiting for JSONL'));},timeoutMs);
      waits.push(wait);
    });
  };
  const send=s=>{p.stdin.write(s+'\n');};
  const close=()=>{p.kill();};
  return {p,msgs,next,send,close};
}

test('one demo session responds to each supported command with its own text',async()=>{
 const d=openDemo();
 try{
   await d.next(m=>m.type==='session.status'&&m.status==='connected');
   for(const [id,phrase] of [
    ['answer-short','zakres'],['ask-risk','koszty'],['next-step','kto potwierdzi']]){
     d.send('hint '+id);
     const msg=await d.next(m=>(m.type==='hint.ready'||m.type==='hint.error')&&
       (m.type==='hint.error'||m.commandId===id));
     if(id==='answer-short'){
       assert.equal(msg.type,'hint.ready');assert.match(msg.shortAnswer,new RegExp(phrase));
     } else {
       // Within 8 seconds a repeat must fail closed without regenerating.
       assert.equal(msg.type,'hint.error');assert.equal(msg.code,'cooldown');
     }
   }
   assert.equal(d.msgs.filter(m=>m.type==='hint.ready').length,1);
   d.send('stop');await d.next(m=>m.type==='session.status'&&m.status==='stopped');
 } finally {d.close();}
});

test('synthetic session can be stopped without an API call or leaked transcript',async()=>{
 const d=openDemo();
 try{
   await d.next(m=>m.type==='session.status'&&m.status==='connected');
   d.send('status');
   const m=await d.next(m=>m.type==='session.status'&&m.requests===0);
   assert.equal(m.status,'connected');
   d.send('stop');
   await d.next(m=>m.type==='session.status'&&m.status==='stopped');
   assert.doesNotMatch(JSON.stringify(d.msgs),/Czy możemy przesunąć/);
 } finally {d.close();}
});
