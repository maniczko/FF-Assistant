import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {CoachProfileVault} from '../coach/profile-vault.mjs';
import {CoachOrchestrator} from '../coach/coach-orchestrator.mjs';
import {createCoachApiHandler} from '../coach/explorer-coach-routes.mjs';
import {buildLocalCoachDraft} from '../coach/coach-report-engine.mjs';
import {speakable,safeForDelivery,timeline} from '../coach/coach-evidence.mjs';
import {alignOnsets,matchEvent} from '../coach/audio-evidence.mjs';
import {combineAudio} from '../coach/audio-review.mjs';
import {practiceMetricsFor,lessonMemory} from '../coach/lesson-practice.mjs';
const profileId='prywatne';
function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ff-audit-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const vault=new CoachProfileVault({rootDir:path.join(dir,'vault'),masterSecret:'test-only-audit-fixture-20261224'});
  const opts={vault,stateDir:dir,budgetGuard:{}};
  return {dir,vault,opts};
}
const queued={status:'queued_batch',profileId,batchId:'batch-test',meetingId:'meeting',transcriptText:'Synthetic test transcript',terraRawReport:{title:'Private fixture'}};

test('L16: verify legacy queue round trip, no clear text pointer, idempotent and profile bound',async t=>{
  const {opts,dir}=fixture(t);
  const p=path.join(dir,'old.state.json');
  fs.writeFileSync(p,JSON.stringify(queued));
  const engine=new CoachOrchestrator(opts);
  assert.deepEqual(engine.queueMigration,{migrated:1,unavailable:0});
  assert.doesNotMatch(fs.readFileSync(p,'utf8'),/Synthetic|Private|terraRawReport|batch-test/);
  const resumed=new CoachOrchestrator(opts);
  assert.deepEqual(resumed.queueMigration,{migrated:0,unavailable:0});
  assert.deepEqual(resumed._readJobState('old'),queued);
  await assert.rejects(resumed.pollBatchJob({jobId:'old',profileId:'alfavox'}),/batch_state_unavailable/);
  assert.equal(resumed.listQueuedBatchJobs({profileId}).length,1);
});
test('L16: do not lose an old job if the vault fails verification',t=>{
  const {opts,dir}=fixture(t);
  const p=path.join(dir,'old.state.json');
  fs.writeFileSync(p,JSON.stringify(queued));
  const engine=new CoachOrchestrator({...opts,vault:{readEncryptedRecord:()=>null,saveEncryptedRecord:()=>null}});
  assert.equal(engine.queueMigration.unavailable,1);
  assert.equal(engine.listQueuedBatchJobs().length,0);
  assert.deepEqual(JSON.parse(fs.readFileSync(p,'utf8')),queued);
});
test('L01/L02: reject simultaneous speakers, substrings and conflicting word alignment',()=>{
  const turns=timeline([{speaker:'A',startMs:0},{speaker:'B',startMs:0}],'A',10000);
  assert.ok(turns.every(x=>!x.mine));
  const w={turnId:'t1',sourceStartMs:5000,localStartMs:0,localEndMs:4000,text:'planowanie test',
    words:[{text:'test',startMs:7000,endMs:7200}]};
  const e={turnId:'t1',confidence:'high',word:'plan',startMs:5,endMs:500};
  assert.equal(matchEvent(e,[w]),null);
  assert.equal(matchEvent({...e,word:'test'},[w]),null);
  assert.equal(matchEvent({...e,word:'test',startMs:1900,endMs:2100},[w]).startMs,7000);
});
test('L13: rejected clip notes and invalid acoustic events remain in the denominator',t=>{
  const {opts}=fixture(t),engine=new CoachOrchestrator(opts);
  const data=combineAudio([{clip:{kind:'overview',startMs:0,endMs:6000},usage:{input_tokens_details:{audio_tokens:100}},
    rawReport:{voiceCoach:{status:'evaluated',subjectiveObservations:{notes:['00:01–00:03 – Pauza.','00:05–00:10 – Invalid.'],
      events:[{kind:'ending_fade',startMs:8000,endMs:10000}]}}}}]);
  const transcript='A 00:00: Rekomenduję dalsze testy.';
  const report=buildLocalCoachDraft({userSpeaker:'A',meetingId:'audit',transcriptText:transcript,durationMs:6000,rawAiReport:data.rawReport});
  const result=engine._finalize(report,data,[],[],[],'pl',transcript);
  assert.deepEqual(result.evidence.notes,{anchored:1,total:3});
  assert.ok(result.quality.violations.includes('evidence:coverage_notes'));
  assert.equal(result.quality.goNoGo,'NO_GO');
});
test('L04: compare AI onset and DSP in the same original second, ignoring cuts',()=>{
  const report={sourceDurationMs:50000,voiceCoach:{objectiveMeasurements:{phonation:{onsets:[{tMs:1200,type:'hard'},{tMs:9000,type:'soft'}]}},
    subjectiveObservations:{phonationOnsetAi:[{time:'00:31',type:'soft'},{time:'00:32',type:'hard'}]}}};
  alignOnsets(report,[{slicedStartMs:0,slicedEndMs:5000,originalStartMs:30000,originalEndMs:35000}]);
  assert.deepEqual(report.voiceCoach.objectiveMeasurements.phonation.onsets.map(x=>x.tMs),[31200]);
  assert.deepEqual(report.voiceCoach.subjectiveObservations.phonationOnsetAi.map(x=>x.agreement),['disputed','unknown']);
});
test('L05/L14: text reports do not retain embedded audio, playback or baseline recommendations',()=>{
  const r=safeForDelivery({analysisMode:'pdf_only',audioCoverage:{confirmed:true},voiceReview:{signals:['private']},
    memory:{baseline:{pitchDeltaHz:3},history90:{},open:[{id:'endings'}]},lesson:{moments:[{wordTimes:[{text:'private'}]}]},
    postMeetingSummary:{topActions:['Krtań jest napięta','Raise your pitch','Zostaw pauzę.']}});
  assert.equal(r.voiceReview,undefined);
  assert.equal(r.audioCoverage,undefined);
  assert.deepEqual(r.memory.open,[]);
  assert.deepEqual(r.postMeetingSummary.topActions,['Zostaw pauzę.']);
  assert.doesNotMatch(JSON.stringify(r),/private/);
});
test('L08/L09: reject stronger commitments and ungrounded savings, cap supported estimates',()=>{
  assert.equal(speakable('Możemy wdrożyć w piątek.','Wdrożymy w piątek.'),false);
  assert.equal(speakable('Po akceptacji zapłacę 20 PLN.','Zapłacę 20 PLN.'),false);
  assert.equal(speakable('We might pay 20 USD.','We will pay 20 USD.'),false);
  const w={turnId:'t0',text:'Proponuję test.',sourceStartMs:0,sourceEndMs:60000,localStartMs:0,localEndMs:60000,
    alignedWords:[{text:'Proponuję',startMs:500},{text:'test.',startMs:1200}],metrics:{status:'measured',blufLatencySec:0.5}};
  const run=(n,ids,windows=[w])=>buildLocalCoachDraft({meetingId:'test',userSpeaker:'A',durationMs:60000,
    transcriptText:'A 00:00: Proponuję test.',windows,rawAiReport:{meetingPerformanceCoach:{estimatedWasteMinutes:n,wasteTurnIds:ids}}}).meetingPerformanceCoach;
  assert.equal(run(1,[]).estimatedWasteMinutes,null);
  assert.equal(run(2,['t0']).estimatedWasteMinutes,null);
  assert.equal(run(0.5,['t0']).estimatedWasteCostPln,1.17);
  assert.equal(run(0,[]).blufLatencyAvgSec,0.5);
  assert.equal(run(0,[],[]).blufLatencyAvgSec,null);
});
test('L10/L11: matched practice words provide BLUF without borrowing the report transcript',()=>{
  const a={speechMs:20000,durationMs:25000,objectiveMetrics:{qualityGrade:'good'}};
  const args={wordTimes:[{text:'Proponuję',startMs:950,endMs:1500},{text:'test',startMs:1600,endMs:2000}]};
  assert.equal(practiceMetricsFor(a,args).blufLatencySec,0.95);
  assert.throws(()=>practiceMetricsFor(a,{...args,transcriptText:'Inny tekst'}),/no_matching/);
  assert.equal(practiceMetricsFor(a,{}).paceWpm,null);
});
test('L12: median and recurrence use distinct meetings without skipping a missing value',()=>{
  const r=(id,d,n)=>({profileId,meetingId:id,evidence:{},generatedAtUtc:'2026-12-'+d,executiveCoach:{rhetoricMetrics:{hedgingPer100Words:n}}});
  const x=lessonMemory(r('today',24,4),[r('a',23,null),r('a',22,9),r('b',21,1),r('c',20,5)]);
  assert.equal(x.trends[0].before,3);
  assert.equal(x.trends[0].n,2);
  assert.equal(x.open.length,0);
});
test('L10/L18: stop on consent withdrawal and do not reuse another profile recording',async t=>{
  const {dir,vault}=fixture(t);
  let stopped=0;
  const handler=createCoachApiHandler({vault,recordingsDir:dir,spoolRoot:dir,captureStartFn:({wavPath})=>{
    fs.writeFileSync(wavPath,'fixture only');return {wavPath,stop:async()=>{stopped++;return {wavPath,exists:true};}};
  }});
  const invoke=(streamDeckAction,p=profileId)=>handler({action:'stream_deck',streamDeckAction,profileId:p,recordingConsent:true});
  await invoke('start_training');
  assert.equal((await invoke('stop_recording','alfavox')).ok,false);
  assert.equal((await handler({action:'get_recording_status',profileId:'alfavox'})).activeWavPath,null);
  await handler({action:'withdraw_training_consent',profileId});
  assert.equal(stopped,1);
  assert.equal((await handler({action:'get_recording_status',profileId})).lastTrainingWavPath,null);
  await invoke('start_training');await invoke('stop_recording');
  assert.ok((await handler({action:'get_recording_status',profileId})).lastTrainingWavPath);
  assert.equal((await handler({action:'save_score_take',profileId:'alfavox',take:'before'})).ok,false);
});
