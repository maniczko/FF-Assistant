import test from 'node:test';
import assert from 'node:assert/strict';
import {prioritizeTurns,selectReplays,chooseTimingTargets,timingRows,applyTimings,independentReview,wordDiagnostics} from '../coach/focus-review.mjs';
import {combineAudio,clipWav} from '../coach/audio-review.mjs';
import {assessWithAzureSpeech} from '../coach/pronunciation-engine.mjs';
import {buildFocusPlan} from '../coach/focus-plan.mjs';
import {safeForDelivery} from '../coach/coach-evidence.mjs';
import {TrainingPlanner} from '../coach/training-planner.mjs';

const turn=(i=0)=>({turnId:'t'+i,localStartMs:5000*i,localEndMs:5000*i+4200,
  sourceStartMs:5000*i+8000,sourceEndMs:5000*i+12200,text:'Proponuję 20',metrics:{status:'measured'},
  speech:[[5000*i+100,5000*i+480],[5000*i+1100,5000*i+1550]],focusRank:i});
const words=[{text:'Proponuję',startMs:150,endMs:480},{text:'20',startMs:1100,endMs:1450}];
const coverage={confirmed:true,complete:true};
test('detail listens fit reserved slots and prioritize a response after an objection',()=>{
  const windows=[turn(),turn(1),turn(2)];
  const turns=windows.map(w=>({...w,mine:true,startMs:w.sourceStartMs}));
  turns.splice(1,0,{speaker:'Beta',text:'Nie zgadzam się',startMs:12500});
  prioritizeTurns(windows,turns,null,[{startMs:0,endMs:15500}]);
  const plan=[{kind:'overview',startMs:0,endMs:15500},{kind:'detail',startMs:0,endMs:4000}];
  selectReplays(plan,windows);
  assert.deepEqual(plan[1].reasons,['objection','decision','articulation']);
  assert.equal(plan[1].startMs,5000);assert.equal(plan[1].endMs,9000);
  assert.deepEqual(chooseTimingTargets(plan[1],windows),[]);
  assert.equal(chooseTimingTargets(plan[0],windows)[0],'t1');
  windows[1].sourceEndMs++;
  assert.equal(chooseTimingTargets(plan[0],windows).includes('t1'),false);
});
test('Astra timestamps require speech, exact text, safe quality and matching boundaries, never feed BLUF',()=>{
  const clip={kind:'overview',startMs:5000,endMs:9200,targetIds:['t1']};
  const obs={timings:[{turnId:'t1',words}]};
  const timings=timingRows(clip,obs,23);
  assert.deepEqual(timingRows(clip,obs,0),[]);
  assert.deepEqual(timingRows({...clip,targetIds:[]},obs,23),[]);
  const w=turn(1);
  applyTimings([w],{coverage,timings},{snrDb:10});
  assert.equal(w.words,undefined);
  for(const patch of [{text:'Proszę'},{startMs:5100,endMs:5120},{startMs:5600,endMs:5800},{endMs:9900}]){
    const bad=structuredClone(timings);Object.assign(bad[0].words[0],patch);
    applyTimings([w],{coverage,timings:bad},{});
    assert.equal(w.words,undefined);
  }
  const other=structuredClone(timings[0]);other.pass='detail';other.words[0].endMs+=400;
  applyTimings([w],{coverage,timings:[...timings,other]},{});
  assert.equal(w.words,undefined);
  applyTimings([w],{coverage,timings},{});
  assert.equal(w.timingSource,'astra');assert.equal(w.words[0].startMs,13150);
  assert.equal(w.metrics.estimatedThesisSec,0.15);assert.equal(w.metrics.blufLatencySec,undefined);
  assert.deepEqual(wordDiagnostics(w),{count:2,source:'astra',number:'20',gapBeforeNumberMs:620,quietGap:true});
});
test('only two agreeing, token-confirmed audio passes can surface a sound contrast',()=>{
  const row=(kind,heardSound='s',tokens=50)=>({clip:{startMs:0,endMs:4000,kind},
    usage:{input_tokens_details:{audio_tokens:tokens}},rawReport:{voiceCoach:{status:'evaluated',
      subjectiveObservations:{events:[{turnId:'t1',word:'szum',kind:'sibilant_series_merge',startMs:500,endMs:920,
        targetSound:'ʂ',heardSound,confidence:'high',asrSuspect:false,note:'Odsłuchaj.'}]}}}});
  const pair=r=>combineAudio([row('overview'),r]).rawReport.voiceCoach.subjectiveObservations.events[0].soundPair;
  assert.equal(pair(row('overview')),null);
  assert.equal(pair(row('detail','s',0)),null);
  assert.equal(pair(row('detail','z')),null);
  assert.deepEqual(pair(row('detail')),{target:'ʂ',heard:'s'});
});
const pcm={sampleRateHz:16000,samples:new Int16Array(16*15000)};
test('optional pronunciation adapter handles both REST score layouts and never fills in a missing score',async()=>{
  for(const language of ['pl-PL','en-US']){
    const result=await assessWithAzureSpeech({language,region:'test',speechKey:'test',referenceText:'Test',
      wavBytes:clipWav(pcm,{startMs:0,endMs:4000}),fetchImpl:async(url,init)=>{
        assert.ok(url.includes('language='+language));
        const cfg=JSON.parse(Buffer.from(init.headers['Pronunciation-Assessment'],'base64'));
        assert.equal(cfg.PhonemeAlphabet,language==='en-US'?'IPA':undefined);
        return {ok:true,json:async()=>({NBest:[{Words:[
          {Word:'Test',Offset:1500000,Duration:3000000,AccuracyScore:83,Phonemes:[{Phoneme:'t',PronunciationAssessment:{AccuracyScore:76}}]},
          {Word:'next',PronunciationAssessment:{AccuracyScore:71}},{Word:'unknown'}]}]})};
      }});
    assert.equal(result.words[0].endMs,450);
    assert.deepEqual(result.words.map(x=>x.accuracyScore),[83,71,null]);
    assert.equal(result.words[0].phonemes[0].symbol,language==='en-US'?'t':null);
    assert.equal(result.scores.pronScore,null);
  }
});
test('independent check has a hard two turn cap, requires opt-in, rejects transcript mismatch and noise',async()=>{
  const calls=[];
  const args={language:'pl',pcm,windows:[turn(),turn(1),turn(2)],clipWav,checkCancel:()=>{},metrics:{},
    assess:async req=>{
      calls.push(req);
      return {ok:true,words:words.map(x=>({...x,word:x.text,accuracyScore:80}))};
    }};
  assert.equal(await independentReview(args),null);
  args.consent=true;
  assert.equal((await independentReview({...args,metrics:{qualityGrade:'poor'}})).status,'unavailable');
  assert.equal(calls.length,0);
  const review=await independentReview(args);
  assert.equal(calls.length,2);
  assert.equal(calls[0].language,'pl-PL');
  assert.equal(review.samples[0].turnId,'t2');
  assert.equal(review.samples[0].findings[0].startMs,18150);
  assert.equal(args.windows[2].metrics.blufLatencySec,0.15);
  assert.equal(args.windows[0].words,undefined);
  const result=await independentReview({...args,windows:[{...turn(),text:'Proponuję 30'}]});
  assert.equal(result.status,'mismatch');
});
const report=(day=1)=>({profileId:'a',language:'pl',meetingId:'m'+day,reportId:'r'+day,analysisMode:'audio_plus_transcript',
  generatedAtUtc:new Date(2026,11,day).toISOString(),audioCoverage:coverage,
  voiceCoach:{objectiveMeasurements:{endingFadePct:35},subjectiveObservations:{dictionScore:4}},
  voiceReview:{signals:['logical_stress','ending_fade','nasal_endings','lexical_stress'].map((kind,i)=>({
    turnId:'t'+i,startMs:i*4000,word:'abc',exercise:'Powtórz '+i,criterion:'Odsłuchaj',kind,repeated:i===1}))}});
test('next report only compares a different meeting with the same profile, language and mode',()=>{
  const a=report(),b=report(2);
  a.focusPlan=buildFocusPlan(a);
  assert.equal(a.focusPlan.items.length,3);assert.equal(a.focusPlan.items[0].id,'endings');
  for(const patch of [{profileId:'b'},{language:'en'},{analysisMode:'audio_only'},{isSimulation:true},
    {audioCoverage:{confirmed:false}},{meetingId:b.meetingId},{generatedAtUtc:report(3).generatedAtUtc}]){
    assert.deepEqual(buildFocusPlan(b,[{...a,...patch}]).followUp,[]);
  }
  b.voiceCoach.objectiveMeasurements.endingFadePct=22;
  const follow=buildFocusPlan(b,[a]).followUp;
  assert.equal(follow[0].change,-13);
  delete b.voiceCoach.objectiveMeasurements.endingFadePct;
  assert.equal(buildFocusPlan(b,[a]).followUp[0].change,null);
  b.voiceCoach.objectiveMeasurements.qualityGrade='poor';
  assert.equal(buildFocusPlan(b,[a]),null);
  assert.equal(safeForDelivery({...a,analysisMode:'text_only'}).focusPlan,undefined);
});
test('up to 15 minutes of personalized cards are due next local day, idempotently',()=>{
  let deck,day=1;
  const planner=new TrainingPlanner({vault:{readEncryptedRecord:()=>deck,saveEncryptedRecord:({payload})=>{deck=payload;}},
    nowFn:()=>new Date(2026,11,day,10)});
  const r=report();r.focusPlan=buildFocusPlan(r);
  const args={profileId:'a',report:r};
  assert.equal(planner.ingestReport(args).addedCount,3);
  assert.equal(planner.ingestReport(args).addedCount,0);
  assert.equal(planner.getDueDailyPlan(args).dueTotalCount,0);
  day++;
  assert.equal(planner.getDueDailyPlan(args).selectedMinutes,15);
});
