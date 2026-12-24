import test from 'node:test';
import assert from 'node:assert/strict';
import { takeMetrics, compareTakes, lessonMemory } from '../coach/lesson-practice.mjs';
import { blindCards, scoreBlind, agreement } from '../coach/blind-assessment.mjs';
import { computeVadAndAcoustics } from '../coach/vad-segmenter.mjs';
import { CoachBudgetGuard,readCoachBudgetConfig } from '../coach/coach-budget-guard.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('FF-267 two randomized blind decks, no personal data, no scores, agreement on paired data',()=>{
  const {cards,key}=blindCards(Array.from({length:20},(_,i)=>({permission:'synthetic',scenario:'decision',language:i%2?'pl':'en',title:'HIDDEN',scores:{voice:5}})));
  assert.equal(new Set(cards.flat().map(x=>x.code)).size,40);
  assert.ok(!JSON.stringify(cards).includes('HIDDEN'));
  assert.ok(cards.flat().every(x=>x.scores.voice===null));
  for(const card of cards.flat()) card.scores.voice=1+(key[card.code].index%5);
  const x=scoreBlind(key,cards,Array.from({length:20},(_,i)=>({voice:1+(i%5)})));
  assert.equal(x.dimensions.voice.aiMean.n,20);
  assert.equal(x.dimensions.voice.human.spearman,1);
  assert.equal(x.dimensions.voice.aiMean.mae,0);
  assert.equal(x.dimensions.language.aiMean.spearman,null);
  assert.equal(agreement([[1,1],[1,2]]).spearman,null);
  assert.throws(()=>blindCards([{permission:'unverified'}]));
  assert.throws(()=>scoreBlind(key,[cards[1],cards[0]],[]));
});
test('A/B needs the same content and setup, cannot infer text or BLUF from PCM alone',()=>{
  const a={durationMs:25000,speechMs:21000,objectiveMetrics:{qualityGrade:'good',pauseCount600ms:2,endingCadenceDropPct:40,evaluatedEndings:5}};
  const m=takeMetrics(a);
  assert.equal(m.blufLatencySec,null);
  assert.equal(m.paceWpm,null);
  const b=takeMetrics(a,'I recommend',[{text:'I',startMs:150},{text:'recommend',startMs:600}]);
  assert.equal(b.blufLatencySec,0.6);
  assert.equal(compareTakes(m,b).status,'not_evaluated');
  const result=compareTakes(m,b,{sameContent:true,sameSetup:true});
  assert.equal(result.status,'comparable');
  assert.equal(result.rows.find(x=>x.key==='paceWpm').delta,null);
  assert.equal(result.rows.find(x=>x.key==='fadePct').delta,0);
});
test('personal baseline and median exclude other profiles and repeated meetings',()=>{
  const row=(i,n)=>({profileId:'a',meetingId:i,generatedAtUtc:String(i),analysisMode:'audio_plus_transcript',evidence:{},
    executiveCoach:{rhetoricMetrics:{hedgingPer100Words:n}},voiceCoach:{objectiveMeasurements:{pitchMeanHz:140}}});
  const m=lessonMemory(row(5,3),[row(1,98),row(2,2),row(3,4),row(4,5),row(5,88),{...row(4,90),profileId:'b'}],{map:{pitchMeanHz:134}});
  assert.equal(m.open[0].before,4);
  assert.equal(m.open[0].delta,-1);
  assert.equal(m.baseline.pitchDeltaHz,6);
  assert.equal(m.baseline.paceDelta,null);
});
test('local VAD counts 600 ms exactly, ignoring recording boundaries and splice points',()=>{
  const pcm=new Int16Array(16000*4);
  pcm.fill(8000,16000,24000);pcm.fill(8000,33600,48000);
  const cfg={pcm16Samples:pcm,hangoverMs:0};
  const v=computeVadAndAcoustics(cfg);
  assert.equal(v.objectiveMetrics.pauseCount600ms,1);
  assert.equal(computeVadAndAcoustics({...cfg,cutPointsMs:[1800]}).objectiveMetrics.pauseCount600ms,0);
});
test('wallet charges observed overage and combines outstanding holds within a meeting',()=>{
  const config=readCoachBudgetConfig('config/coach-budget-2026-12-13.json',{today:'2026-12-24'});
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'coach-holds-'));
  const guard=new CoachBudgetGuard({config,ledgerPath:path.join(dir,'budget.json'),nowFn:()=>new Date('2026-12-24')});
  const request={meetingId:'same',audioMinutes:20,maxOutputTokens:6000,mode:'sync'};
  const a=guard.reserve(request);
  assert.equal(a.allowed,true);
  assert.equal(guard.reserve(request).allowed,true);
  assert.equal(guard.reserve(request).reason,'meeting_budget_exceeded');
  const paid=guard.settle({reservationId:a.reservationId,usage:{input_tokens:100000,output_tokens:6000}});
  assert.ok(paid.chargedUsd>1);
});

test('a reservation rejected before submission is refunded without reporting usage',()=>{
  const config=readCoachBudgetConfig('config/coach-budget-2026-12-13.json',{today:'2026-12-24'});
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'coach-before-'));
  const guard=new CoachBudgetGuard({config,ledgerPath:path.join(dir,'budget.json'),nowFn:()=>new Date('2026-12-24')});
  const hold=guard.reserve({meetingId:'unsent',mode:'sync'});
  assert.equal(guard.settle({reservationId:hold.reservationId,failed:true,errorCode:'cancelled_before_send'}).chargedUsd,0);
});
