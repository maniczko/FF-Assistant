import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mkdtempSync,writeFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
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
 await assert.rejects(()=>fn({context:'Kontekst',commandId:'next-step'}),e=>e.message==='openai_unauthorized');
});
test('provider timeout is sanitized',async()=>{
 const fn=createOpenAIHintGenerator({apiKey:'x',timeoutMs:500,fetchImpl:async (_url,opts)=>new Promise((_,reject)=>opts.signal.addEventListener('abort',()=>reject(Error('private provider details'))))});
 const keepAlive=setTimeout(()=>{},1000);
 try {await assert.rejects(()=>fn({context:'Kontekst',commandId:'answer-short'}),e=>e.message==='openai_timeout');}
 finally {clearTimeout(keepAlive);}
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
 const result=spawnSync(process.execPath,[fileURLToPath(worker),'--live','--consent','--send-to-openai'],{encoding:'utf8',timeout:3000,env});
 assert.equal(result.status,2);
 assert.equal(result.stdout,'');
 assert.match(result.stderr,/cost guard requires/i);
 assert.doesNotMatch(result.stderr,/fake-only|synthetic-only/);
});

test('live preflight rejects missing or invalid prices, missing consent and missing key without network',()=>{
 const dir=mkdtempSync(join(tmpdir(),'ff-guard-'));
 try {
  const worker=fileURLToPath(new URL('../live-manual.mjs',import.meta.url));
  const hook=new URL('../test-fixtures/block-network.mjs',import.meta.url).href;
  const invalid=join(dir,'invalid.json'); writeFileSync(invalid,'{"invalid":true}');
  const marker=join(dir,'network-attempt');
  const env={PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,FIREFLIES_API_KEY:'fake-only',FIREFLIES_TRANSCRIPT_ID:'synthetic-only',OPENAI_API_KEY:'fake-only',FF_OPENAI_MODEL:'gpt-test-only',FF_TEST_NETWORK_MARKER:marker};
  const flags=['--live','--consent','--send-to-openai'];
  const cases=[
   {args:flags,env:{...env,FF_LIVE_BUDGET_FILE:join(dir,'missing.json')},reason:/cost guard requires/i},
   {args:flags,env:{...env,FF_LIVE_BUDGET_FILE:invalid},reason:/cost guard requires/i},
   {args:['--live'],env,reason:/requires BOTH/i},
   {args:flags,env:{...env,OPENAI_API_KEY:''},reason:/Missing FIREFLIES_API_KEY/i},
  ];
  for(const c of cases){
   const result=spawnSync(process.execPath,['--import',hook,worker,...c.args],{encoding:'utf8',timeout:5000,env:c.env});
   assert.equal(result.status,2,result.stderr); assert.equal(result.stdout,'');
   assert.match(result.stderr,c.reason); assert.equal(existsSync(marker),false,'network operation attempted');
  }
 } finally {rmSync(dir,{recursive:true,force:true});}
});
