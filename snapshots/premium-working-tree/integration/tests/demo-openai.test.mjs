import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const worker=resolve('integration/live-manual.mjs');
const mock=resolve('integration/test-fixtures/mock-openai-test.mjs');
const base={...process.env,OPENAI_API_KEY:'synthetic-test-key',FIREFLIES_API_KEY:'',FIREFLIES_TRANSCRIPT_ID:'',NODE_OPTIONS:''};

test('synthetic OpenAI mode requires consent and a configured budget before network',()=>{
  for (const args of [['--demo-openai'],['--demo-openai','--consent','--send-to-openai']]) {
    const result=spawnSync(process.execPath,[worker,...args],{env:{...base,FF_LIVE_BUDGET_FILE:''},encoding:'utf8',timeout:5000});
    assert.equal(result.status,2);
    assert.doesNotMatch(result.stderr,/synthetic-test-key/);
  }
});

test('synthetic OpenAI mode sends only after hint and uses cost guard',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'ff-demo-openai-'));
  const today=new Date().toISOString().slice(0,10), config=JSON.parse(readFileSync('config/openai-test-budget-2026-11-23.json','utf8'));
  Object.assign(config.pricing,{inputUsdPerMillionTokens:1,outputUsdPerMillionTokens:1,updatedAt:today,validUntil:today});
  const cfg=join(dir,'budget.json'), ledger=join(dir,'ledger.json');writeFileSync(cfg,JSON.stringify(config));
  const child=spawn(process.execPath,['--import',pathToFileURL(mock).href,worker,'--demo-openai','--consent','--send-to-openai'],{env:{...base,FF_OPENAI_MODEL:config.pricing.modelId,FF_LIVE_BUDGET_FILE:cfg,FF_LIVE_LEDGER_PATH:ledger},stdio:['pipe','pipe','pipe']});
  let buffer='',result; const timer=setTimeout(()=>child.kill(),10000);
  const operationId='a'.repeat(32);
  try {
    result=await new Promise((resolvePromise,reject)=>{
      child.on('error',reject);child.stderr.on('data',()=>{});
      child.stdout.on('data',chunk=>{
        buffer+=chunk.toString();let i;
        while((i=buffer.indexOf('\n'))>=0){const row=buffer.slice(0,i);buffer=buffer.slice(i+1);const msg=JSON.parse(row);
          if(msg.type==='session.status' && msg.status==='connected')child.stdin.write('hint ask-risk '+operationId+'\n');
          if(msg.type==='hint.ready'){child.stdin.write('stop\n');resolvePromise(msg);}
          if(msg.type==='hint.error')reject(Error('hint error: '+msg.code));
        }
      });
      child.on('exit',code=>{if(!result && code!==0)reject(Error('worker exited '+code));});
    });
    assert.equal(result.origin,'openai-manual');assert.equal(result.shortAnswer,'Testowa odpowiedź API.');
    assert.deepEqual(Object.keys(result.latency).sort(),['generation_ms','operationId','snapshot_ms','worker_ms','worker_to_snapshot_ms'].sort());
    assert.equal(result.latency.operationId,operationId);
    for(const [key,value] of Object.entries(result.latency)) {
      if(key!=='operationId') assert.ok(Number.isFinite(value) && value>=0);
    }
    assert.equal(JSON.parse(readFileSync(ledger,'utf8')).daily.requests,1);
  } finally {clearTimeout(timer);child.kill();rmSync(dir,{recursive:true,force:true});}
});
