import {test} from 'node:test';
import assert from 'node:assert/strict';
import {run} from '../../scripts/p0-soak.mjs';
import {faithful,replyLanguage} from '../productivity/decision-history.mjs';

const frame={ok:true,key:'private-id',sourceId:'42.123',rows:[['Jan','0:05','secret text']],
  rss:100,focusChanged:false,clipboardChanged:false};
function simulate(change,delay=0){
  let time=0,count=0;
  return run({rss:()=>900,now:()=>time,sleep:ms=>{time+=ms+(count===2?delay:0)},
    poll:()=>{time+=50;return {...frame,rows:[["Jan","0:05","secret text "+count]],...change(++count)}}});
}

test('A-30/A-47: 999 successful reads, 12 hourly buckets, no identifiers or words',async()=>{
  const r=await simulate(i=>i===5?{ok:false,state:'updating'}:{});
  assert.equal(r.state,'completed');
  assert.equal(r.successPct,99.9);
  assert.equal(r.hourly.length,12);
  assert.equal(r.hourly.reduce((n,h)=>n+h.attempts,0),1000);
  assert.equal(r.hourly[0].errors,1);
  assert.ok(r.hourly.every(h=>h.medianBytes===1000&&h.p95Ms===50));
  assert.deepEqual(r.checks,{transcriptProgress:true,readTarget:true,readerContinuity:true,ramBelowLimit:true});
  assert.doesNotMatch(JSON.stringify(r),/private-id|42\.123|secret text|Jan/);
});

test('A-47: two misses fail the read target even if the worker remains responsive',async()=>{
  const r=await simulate(i=>[50,60].includes(i)?{ok:false,state:'updating'}:{});
  assert.equal(r.state,'review');
  assert.equal(r.checks.readTarget,false);
  assert.equal(r.checks.readerContinuity,true);
});

test('A-30: growth at the 15 percent limit requires review',async()=>{
  const r=await simulate(i=>i>900?{rss:250}:{});
  assert.equal(r.state,'review');
  assert.equal(r.checks.ramBelowLimit,false);
});

test('A-49: sleep interrupts the run without catch-up polling',async()=>{
  const r=await simulate(()=>({}),3600000);
  assert.equal(r.attempts,2);
  assert.equal(r.state,'clock_gap');
  assert.equal(r.checks.readerContinuity,null);
});

test('FF-304: failure on last read cannot pass at 999/1000 when the source changed',async()=>{
  const r=await simulate(i=>i===1000?{sourceId:'43.123'}:{});
  assert.equal(r.success,999);
  assert.equal(r.state,'source_changed');
  assert.equal(r.checks.readTarget,null);
});

test('FF-304: hung or invalid worker gives partial evidence only',async()=>{
  for(const [change,state] of [[()=>{throw Error('secret text')},'worker_or_timeout'],[()=>({rss:-1}),'missing_metrics']]){
    const r=await simulate(change);
    assert.equal(r.state,state);
    assert.equal(r.hourly[0].errors,1);
    assert.equal(r.checks.readTarget,null);
    assert.ok(!JSON.stringify(r).includes('secret text'));
  }
});

for(const [lang,line,answer,month,other,negation] of [
  ['pl','Czy termin płatności 500 EUR to 12 maja?', 'Termin to 12 maja, kwota 500 EUR.', 'maja','czerwca','Nie'],
  ['en','Can we pay 500 EUR on May 12?', 'Payment of 500 EUR on May 12.', 'May','June','Not'],
  ['fr','Pouvez-vous confirmer 500 EUR le 12 mai ?', 'Paiement de 500 EUR le 12 mai.', 'mai','juin','Pas']
]){
  test('Meeting answer checks for amounts, dates and negation: '+lang,()=>{
    assert.equal(replyLanguage(line),lang);
    assert.ok(faithful(line,answer));
    for(const bad of [answer.replace('500','550'),answer.replace('EUR','USD'),answer.replace(month,other),negation+' '+answer]){
      assert.equal(faithful(line,bad),false,bad);
    }
  });
}

test('Distinguish Polish do from English do, and handle French dates',()=>{
  assert.equal(replyLanguage('Czy zdazymy do piatku?'),'pl');
  assert.equal(replyLanguage('Do we have a deadline?'),'en');
  assert.equal(replyLanguage('Peux-tu valider la facture ?'),'fr');
  assert.equal(faithful('Le 12 août ?', 'Le 12 juin.'),false);
  assert.equal(faithful("John's offer is 500 EUR.",'The offer is 500 EUR.'),true);
});

test("P0: frozen or alternating text cannot pass on changing timestamps",async()=>{
  const r=await simulate(i=>({rows:[["Jan","0:"+String(i%60).padStart(2,"0"),"secret text "+(i%2)]]}));
  assert.equal(r.success,1000);assert.equal(r.state,"review");assert.equal(r.checks.transcriptProgress,false);
});

test("P0: long silence requires review even after recovery",async()=>{
  const r=await simulate(i=>i>100&&i<111?{rows:[["Jan","0:05","silent interval"]]}:{});
  assert.equal(r.state,"review");assert.ok(r.maxStaticMs>=300000);
  assert.equal(r.checks.transcriptProgress,false);
});
