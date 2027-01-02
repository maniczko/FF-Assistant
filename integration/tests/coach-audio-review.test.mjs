import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {audioPlan,clipWav,combineAudio,alignWordTimes,enrichReview,contextForClip} from '../coach/audio-review.mjs';
import {lessonMemory} from '../coach/lesson-practice.mjs';
import {AstraAudioProvider} from '../coach/speech-analysis-provider.mjs';
import {readCoachBudgetConfig,CoachBudgetGuard} from '../coach/coach-budget-guard.mjs';
import {reviewPractice} from '../coach/practice-review.mjs';
import {CoachProfileVault} from '../coach/profile-vault.mjs';
import {CoachOrchestrator} from '../coach/coach-orchestrator.mjs';
import {AUDIO_SCHEMA} from '../coach/audio-evidence.mjs';
const minute=60000;
const row=(clip,n=4,tokens=1200)=>({clip,usage:{input_tokens:1400,output_tokens:210,input_tokens_details:{audio_tokens:tokens}},
  rawReport:{voiceCoach:{status:'evaluated',objectiveMeasurements:{fillerWordCount:2},subjectiveObservations:{
    dictionScore:n,notes:['00:01–00:03 – zaznacz pauzę'],events:[{kind:'ending_fade',startMs:1500,endMs:1900,
      turnId:'t1',word:'test',note:'Słabnie końcówka.',asrSuspect:false,confidence:'high'}]}}}});
const component=(a,b)=>({kind:'overview',startMs:a,endMs:b});
const fixture=()=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'coach-plan-'));
  const config=readCoachBudgetConfig('config/coach-budget-2026-12-13.json',{today:'2026-12-24'});
  const guard=new CoachBudgetGuard({config,ledgerPath:path.join(dir,'ledger.json'),nowFn:()=>new Date('2026-12-24')});
  const vault=new CoachProfileVault({rootDir:dir,masterSecret:'test-only-audio-review-long-secret'});
  return {dir,guard,vault};};
test('real PCM slices cover 41 min exactly once with no silent boundaries added',()=>{
  const length=41*minute+740, samples=new Int16Array(length*16);
  const plan=audioPlan(length,[{startMs:715000,endMs:717000}]);
  assert.equal(plan[0].endMs,716000);
  let cursor=0;
  for(const p of plan){
    assert.equal(p.startMs,cursor);assert.ok(p.endMs-p.startMs<=15*minute);
    samples[p.startMs*16]=73+p.index;
    const b=clipWav({samples,sampleRateHz:16000},p);
    assert.equal(b.readUInt32LE(40),(p.endMs-p.startMs)*32);
    assert.equal(b.readInt16LE(44),73+p.index);cursor=p.endMs;
  }
  assert.equal(cursor,length);
});
test('second listen and partial observations cannot inflate global score or duration',()=>{
  const first=row(component(0,60000),4),second=row(component(60000,120000),2);
  const detail=row({...component(0,5000),kind:'detail'},5);
  const complete=combineAudio([first,second,detail]);
  assert.equal(complete.coverage.minutes,2);
  assert.equal(complete.rawReport.voiceCoach.subjectiveObservations.dictionScore,3);
  assert.equal(complete.rawReport.voiceCoach.objectiveMeasurements.fillerWordCount,4);
  assert.equal(complete.usage.input_tokens,4200);
  assert.match(complete.rawReport.voiceCoach.subjectiveObservations.notes[1],/^01:01/);
  assert.equal(complete.rawReport.voiceCoach.subjectiveObservations.events[1].startMs,61500);
  second.usage.input_tokens_details.audio_tokens=0;
  const partial=combineAudio([first,second]);
  assert.equal(partial.coverage.complete,false);
  assert.equal(partial.rawReport.voiceCoach.subjectiveObservations.dictionScore,null);
  delete first.usage.input_tokens_details;
  assert.equal(combineAudio([first]).coverage.confirmed,false);
});
test('timings match the selected speaker and source, reject reversed words and foreign tokens',()=>{
  const windows=[{turnId:'t1',text:'to test',localStartMs:1000,localEndMs:2900,sourceStartMs:17000,sourceEndMs:18900}];
  const times=[{text:'to',startMs:17000,endMs:17300},{text:'test',startMs:17410,endMs:17700}];
  assert.throws(()=>alignWordTimes(windows,[...times].reverse()));
  assert.throws(()=>alignWordTimes(windows,[{...times[0],text:'other'}]));
  alignWordTimes(windows,times);
  const report={voiceCoach:{status:'evaluated'}},data=combineAudio([row(component(0,5000))]);
  const voice=data.rawReport.voiceCoach;
  voice.subjectiveObservations.events.push({...voice.subjectiveObservations.events[0],word:'te'});
  enrichReview(report,data.coverage,voice,windows,[],[]);
  assert.equal(report.voiceReview.signals.length,1);
  assert.equal(report.voiceReview.practice[0].startMs,17410);
  assert.equal(report.voiceReview.practice[0].source,'word_checked');
  assert.doesNotMatch(contextForClip(component(3000,5000),windows,'private','pl').transcriptText,/private/);
});
test('multi-row batch matches custom ids out of order, purges all file IDs and rejects missing rows',async()=>{
  const plan=audioPlan(24*minute),deleted=[],lines=[];
  const provider=new AstraAudioProvider({apiKey:'fixture',fetchImpl:async(url,init)=>{
    if(init.method==='DELETE'){deleted.push(url.split('/').pop());return {ok:true};}
    if(url.endsWith('/files')){
      const f=init.body.get('file');
      if(init.body.get('purpose')==='batch'){lines.push(...(await f.text()).trim().split('\n').map(l=>JSON.parse(l)));return {ok:true,json:async()=>({id:'in'})};}
      return {ok:true,json:async()=>({id:'clip-'+f.size})};
    }
    if(url.endsWith('/batches'))return {ok:true,json:async()=>({id:'batch'})};
    if(url.endsWith('/batch'))return {ok:true,json:async()=>({status:'completed',output_file_id:'out'})};
    if(url.endsWith('/content'))return {ok:true,text:async()=>lines.slice().reverse().map(x=>{
      const r=row(plan.find(p=>p.id===x.custom_id));
      r.rawReport.voiceCoach.subjectiveObservations.timings=[{turnId:'t1',words:[{text:'test',startMs:1500,endMs:1900}]}];
      return JSON.stringify({custom_id:x.custom_id,response:{body:{usage:r.usage,output_text:JSON.stringify(r.rawReport)}}});
    }).join('\n')};
    throw Error('unexpected_request');
  }});
  const q=await provider.analyzeAudioPlan({mode:'batch',plan,checkCancel:()=>{},inputFor:c=>{c.targetIds=['t1'];return {bytes:Buffer.alloc(13*1024*1024+c.index),responseSchema:AUDIO_SCHEMA};}});
  assert.equal(lines.length,2);
  assert.equal(lines[1].body.input[1].content[0].type,'input_audio');
  const res=await provider.fetchBatchResult(q);
  assert.equal(res.coverage.minutes,24);
  assert.equal(res.timings[1].words[0].startMs,721500);
  assert.equal(res.rawReport.voiceCoach.subjectiveObservations.events[1].startMs,721500);
  assert.equal(new Set(deleted).size,4);
  lines.pop();
  assert.equal((await provider.fetchBatchResult(q)).status,'incomplete_audio_batch');
});
test('budget applies to every actual call, a duplicate plan in flight is blocked',()=>{
  const {guard}=fixture();
  const args={meetingId:'X',audioPlan:audioPlan(30*minute),mode:'batch',contentHash:'test'};
  const hold=guard.reserve(args);assert.equal(hold.allowed,true);
  assert.equal(hold.estimate.audioTokens,36000);
  assert.equal(guard.reserve(args).reason,'analysis_in_progress');
  assert.equal(guard.reserve({...args,meetingId:'Y',audioPlan:[component(0,25*minute)]}).allowed,false);
  assert.equal(guard.reserve({...args,meetingId:'Z',audioPlan:audioPlan(120*minute),mode:'sync'}).allowed,false);
});
test('90 days: exclude repeats, other profiles, future and partial runs',()=>{
  const report=(d,n,id=d)=>({profileId:'a',language:'pl',analysisMode:'audio_plus_transcript',meetingId:id,evidence:{},
    generatedAtUtc:new Date(Date.UTC(2026,11,24-d)).toISOString(),voiceCoach:{objectiveMeasurements:{paceWpm:n}}});
  const m=lessonMemory(report(0,130),[report(1,145),report(2,320,1),report(89,155),report(91,10),report(-1,11),
    {...report(12,101),profileId:'b'},{...report(3,240),audioCoverage:{complete:false}}]);
  assert.equal(m.history90.meetings,2);assert.equal(m.history90.history[0].median,150);
});
function recording(dir,n){
  const samples=new Int16Array(16000*21);
  for(let i=0;i<samples.length;i++)if(i%16000>4800)samples[i]=Math.round(9000*Math.sin(2*Math.PI*n*i/16000));
  const file=path.join(dir,n+'.wav');
  fs.writeFileSync(file,clipWav({samples,sampleRateHz:16000},component(0,21000)));
  return {path:file,hash:createHash('sha256').update(Buffer.from(samples.buffer)).digest('hex')};
}
test('A/B requires new consent and original profile, compares two recordings once',async()=>{
  const {dir,vault,guard}=fixture();
  let calls=0;
  const provider=new AstraAudioProvider({apiKey:'fixture',fetchImpl:async(url,init)=>{
    calls++;
    const inputs=JSON.parse(init.body).input[1].content;
    assert.equal(inputs.filter(x=>x.type==='input_audio').length,2);
    return {ok:true,json:async()=>({output_text:JSON.stringify({comparable:true,aMs:1100,bMs:1000,strength:'ok',change:'pauza',clientReply:'Co dalej?'})})};
  }});
  const args={profileId:'prywatne',provider,guard,vault,recordingConsent:true,pair:{profileId:'prywatne',expires:Date.now()+30000,a:recording(dir,185),b:recording(dir,196)}};
  assert.equal((await reviewPractice(args)).ok,false);
  args.cloudAiAuthorized=true;
  assert.equal((await reviewPractice({...args,profileId:'alfavox'})).ok,false);
  assert.equal(calls,0);
  assert.equal((await reviewPractice(args)).ok,true);
  assert.equal((await reviewPractice(args)).ok,false);
  assert.equal(calls,1);
});
test('hybrid live-format path runs overview + focused pass and saves receipt without raw audio',async()=>{
  const {dir,vault,guard}=fixture();
  const requests=[];
  const audioProvider=new AstraAudioProvider({apiKey:'fixture',fetchImpl:async(url,opts)=>{
    const payload=JSON.parse(opts.body);
    requests.push(payload.input[1].content[0].type);
    const r=row(component(0,21000));
    const off=requests.length===1?1400:400;
    const obs=r.rawReport.voiceCoach.subjectiveObservations;
    obs.timings=[{turnId:'t0',words:'Proponuję dziś ustalić datę i koszt'.split(' ').map((text,i)=>({
      text,startMs:off+i*1000,endMs:off+i*1000+340}))}];
    Object.assign(obs.events[0],{turnId:'t0',word:'Proponuję',startMs:off,endMs:off+340,
      exercise:'Powtórz frazę',criterion:'Końcówka jest słyszalna.'});
    return {ok:true,json:async()=>({output_text:JSON.stringify(r.rawReport),usage:r.usage})};
  }});
  const orchestrator=new CoachOrchestrator({vault,budgetGuard:guard,audioProvider,provider:{providerName:'terra',analyze:async()=>({rawReport:{}})}});
  const result=await orchestrator.runPipeline({meetingId:'sample',explicitProfile:'prywatne',audioFilePath:recording(dir,182).path,
    userSpeaker:'Alpha',transcriptText:'Alpha 00:01: Proponuję dziś ustalić datę i koszt.',recordingConsent:true,cloudAiAuthorized:true,executionMode:'sync',deepReview:true});
  assert.equal(result.status,'completed');
  assert.deepEqual(requests,['input_audio','input_audio']);
  assert.equal(result.report.audioCoverage.confirmed,true);
  assert.equal(result.report.voiceReview.wordTimes[0]?.source,'astra');
  assert.equal(result.report.voiceReview.signals[0]?.repeated,true);
  assert.equal(result.report.focusPlan?.items[0]?.id,'endings');
  assert.equal(result.report.meetingPerformanceCoach.blufLatencyAvgSec,null);
  assert.doesNotMatch(JSON.stringify(result.report),/data:audio/);
});

test('after an objection, compare measured replies to two other turns without inferring emotion',()=>{
  const report={voiceCoach:{status:'evaluated'}};
  const turns=[{turnId:'t0',startMs:0,speaker:'B',text:'To za drogo.'},
    ...[1,2,3].map(i=>({turnId:'t'+i,mine:true,startMs:i*5000,speaker:'A'}))];
  const windows=turns.slice(1).map((t,i)=>({turnId:t.turnId,sourceStartMs:t.startMs,metrics:{status:'measured',paceWpm:[175,135,145][i]}}));
  enrichReview(report,{minutes:1,complete:true,confirmed:true},null,windows,turns,[]);
  assert.equal(report.voiceReview.pressure.challenge,175);
  assert.equal(report.voiceReview.pressure.regular,140);
  enrichReview(report,{minutes:1,complete:true,confirmed:true},null,windows.slice(0,2),turns,[]);
  assert.equal(report.voiceReview.pressure,null);
});
test('blind comparison needs two complete human decks and explicit checks before calibration',async()=>{
  const {blindCards,scoreBlind}=await import('../coach/blind-assessment.mjs');
  const samples=Array.from({length:20},(_,i)=>({permission:'synthetic',scenario:i%3?'decision':'question',language:i%2?'pl':'en',scores:{voice:4}}));
  const {key,cards}=blindCards(samples),ai=samples.map(v=>v.scores);
  cards.flat().forEach(x=>{x.scores.voice=3.5;});
  assert.equal(scoreBlind(key,cards,ai).calibration.ready,false);
  cards.flat().forEach(x=>{x.unsupportedAudio=false;x.wrongSpeaker=false;});
  assert.equal(scoreBlind(key,cards,ai).calibration.ready,false,'flags alone do not count as evidence');
  cards.flat().forEach(x=>Object.assign(x,{timestampMs:1200,strength:'Clear ending',exercise:'Repeat with pause',confidence:'high'}));
  assert.equal(scoreBlind(key,cards,ai).calibration.ready,true);
  assert.equal(scoreBlind(key,cards,ai).fullPilotReady,false);
  assert.equal(scoreBlind(key,cards,ai).calibration.bias,0.5);
  cards[0][0].wrongSpeaker=true;
  assert.equal(scoreBlind(key,cards,ai).calibration.ready,false);
});
test('wrong explicit speaker blocks all model calls',async()=>{
  const {dir,vault,guard}=fixture();
  const fail=()=>assert.fail('provider should not run');
  const orch=new CoachOrchestrator({vault,budgetGuard:guard,provider:{providerName:'terra',analyze:fail},audioProvider:{providerName:'openai_astra',analyzeAudioClip:fail}});
  const r=await orch.runPipeline({meetingId:'bad-speaker',explicitProfile:'prywatne',userSpeaker:'Alpha',audioFilePath:recording(dir,185).path,
    transcriptText:'Beta 00:01: Mam inne pytanie.',recordingConsent:true,cloudAiAuthorized:true});
  assert.equal(r.reason,'speaker_selection_invalid');
});

test('combineAudio confirms live gpt-6.3-astra usage when input_tokens_details omits audio_tokens but bills excess audio tokens',()=>{
  const astraLike={
    clip:component(0,60000),
    audioInputConfirmed:true,
    estimatedTextInputTokens:500,
    usage:{input_tokens:1800,output_tokens:210,input_tokens_details:{cached_tokens:0,cache_write_tokens:0}},
    rawReport:row(component(0,60000),4).rawReport
  };
  const confirmed=combineAudio([astraLike]);
  assert.equal(confirmed.coverage.confirmed,true);
  assert.equal(confirmed.coverage.parts[0].state,'tokens');
  assert.equal(confirmed.coverage.parts[0].audioTokens,1300);

  // If input_tokens does NOT exceed text tokens by enough audio floor, confirmation stays false
  const tooSmall={...astraLike,usage:{input_tokens:520,output_tokens:210,input_tokens_details:{cached_tokens:0}}};
  assert.equal(combineAudio([tooSmall]).coverage.confirmed,false);

  // Explicit audio_tokens: 0 still strictly fails even with audioInputConfirmed: true
  const explicitZero={...astraLike,usage:{input_tokens:1800,output_tokens:210,input_tokens_details:{audio_tokens:0}}};
  assert.equal(combineAudio([explicitZero]).coverage.complete,false);
  assert.equal(combineAudio([explicitZero]).coverage.confirmed,false);
});
