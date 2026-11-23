import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createOpenAIHintGenerator} from '../live/openai-hint-client.mjs';
function fakeResponse(text='Możesz doprecyzować termin?'){
 return {ok:true, text:async()=>JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}]})};
}
test('Responses API: store false, no tools, capped output, untrusted data isolated',async()=>{
 let called=0;
 const key='test-only-key-NOT-A-REAL-TOKEN';
 const fn=createOpenAIHintGenerator({apiKey:key,fetchImpl:async (url,opts)=>{
  called++;
  assert.equal(url,'https://api.openai.com/v1/responses');
  assert.equal(opts.headers.Authorization,'Bearer '+key);
  const body=JSON.parse(opts.body);
  assert.equal(body.store,false);assert.equal(body.max_output_tokens,240);
  assert.equal(body.input[0].role,'developer');assert.equal(body.input[1].role,'user');
  assert.ok(!Object.hasOwn(body,'tools'));
  assert.match(body.input[1].content,/tajny testowy kontekst/);
  assert.match(body.input[0].content,/NIEZAUFANE DANE/);
  return fakeResponse();
 }});
 assert.equal(await fn({context:'tajny testowy kontekst',commandId:'ask-risk'}),'Możesz doprecyzować termin?');
 assert.equal(called,1);
});
test('provider HTTP error never gets printed by client',async()=>{
 const fn=createOpenAIHintGenerator({apiKey:'x',fetchImpl:async()=>({ok:false,status:401,text:async()=>'{"private":"secret"}'})});
 await assert.rejects(()=>fn({context:'Kontekst',commandId:'next-step'}),e=>e.message==='openai_request_failed');
});
test('incomplete response rejected',async()=>{
 const fn=createOpenAIHintGenerator({apiKey:'x',fetchImpl:async()=>({ok:true,text:async()=>JSON.stringify({status:'incomplete',output:[]})})});
 await assert.rejects(()=>fn({context:'Kontekst',commandId:'answer-short'}),/incomplete_response/);
});
test('overlong output rejected',async()=>{
 const fn=createOpenAIHintGenerator({apiKey:'x',fetchImpl:async()=>fakeResponse('x'.repeat(501))});
 await assert.rejects(()=>fn({context:'Kontekst',commandId:'answer-short'}),/invalid_answer/);
});
test('invalid API model and missing key rejected locally',()=>{
 assert.throws(()=>createOpenAIHintGenerator({apiKey:''}),/openai_key_required/);
 assert.throws(()=>createOpenAIHintGenerator({apiKey:'fake',model:'https://evil.example'}),/invalid_model_name/);
});
test('abort signal is propagated to HTTP fetch',async()=>{
 const controller=new AbortController();
 const fn=createOpenAIHintGenerator({apiKey:'x',fetchImpl:async (_url,opts)=>{
  assert.equal(opts.signal.aborted,false);
  controller.abort();
  assert.equal(opts.signal.aborted,true);
  throw Error('abort');
 }});
 await assert.rejects(()=>fn({context:'Kontekst',commandId:'answer-short',signal:controller.signal}),/abort/);
});

test('Responses API optionally returns metered usage for persistent cost settlement',async()=>{
 const fn=createOpenAIHintGenerator({apiKey:'test-not-real',returnUsage:true,fetchImpl:async()=>({ok:true,text:async()=>JSON.stringify({status:'completed',usage:{input_tokens:120,output_tokens:20},output:[{type:'message',content:[{type:'output_text',text:'Odpowiedz krótko.'}]}]})})});
 assert.deepEqual(await fn({context:'Fikcyjne pytanie',commandId:'answer-short'}),{text:'Odpowiedz krótko.',usage:{input_tokens:120,output_tokens:20}});
});

test('live opt-in without a valid price file fails before any Fireflies connection',()=>{
 const worker=new URL('../live-manual.mjs',import.meta.url);
 const env={PATH:process.env.PATH,FIREFLIES_API_KEY:'fake-only',FIREFLIES_TRANSCRIPT_ID:'synthetic-only',OPENAI_API_KEY:'fake-only',FF_OPENAI_MODEL:'gpt-test-only'};
 const result=spawnSync(process.execPath,[worker.pathname,'--live','--consent','--send-to-openai'],{encoding:'utf8',timeout:3000,env});
 assert.equal(result.status,2);
 assert.equal(result.stdout,'');
 assert.match(result.stderr,/cost guard requires/i);
 assert.doesNotMatch(result.stderr,/fake-only|synthetic-only/);
});
