import test from 'node:test';
import assert from 'node:assert/strict';
import {buildLocalCoachDraft as build} from '../coach/coach-report-engine.mjs';
import {auditCoachReportQuality} from '../coach/coach-quality-rubric-audit.mjs';
import {mergeAudio,matchEvent,AUDIO_SCHEMA} from '../coach/audio-evidence.mjs';
import {speakable,speakablePowerPhrase} from '../coach/coach-evidence.mjs';

const options={meetingId:'synthetic',userSpeaker:'Alpha',durationMs:35000,
  transcriptText:'Beta 00:01: Czy cena jest ostateczna?\nAlpha 00:04: Proponuję 20 PLN za test.\nBeta 00:28: Co obejmuje test?'};
const rewrite={originalUtterance:'Proponuję 20 PLN za test.',improvedExecutiveVersion:'Za test proponuję 20 PLN.',turnId:'t1',weaknessReason:'Podaj zakres przed kwotą.'};
const raw={executiveCoach:{overallScore:3.74,dimensions:Object.fromEntries(['clarity','conciseness','decisionCommunication','executivePresence'].map(k=>[k,{score:3.5,evidenceQuote:'20 PLN za test'}])),rewrites:[rewrite]},meetingPerformanceCoach:{estimatedWasteMinutes:0}};
const voice={status:'evaluated',subjectiveObservations:{notes:['00:04–00:07 – Wyraźny akcent na kwocie.'],strengthToKeep:'Zachowaj wyraźny akcent na kwocie.',strengthTimeMs:5000,dictionScore:4,timbreScore:4,timbreSummary:'00:04 – barwa stabilna.'}};
const metrics={qualityGrade:'good',snrDb:25,pitchMeanHz:165,pitchStdDevHz:21,spectralCentroidHz:500,warmthLowBandRatio:1,paceWpm:130,hesitationCount:1,rhetoricalCount:1};
test('FF-245: matched turn joins source, reaction and voice without causal inference',()=>{
  const r=build({...options,rawAiReport:{...raw,voiceCoach:voice},acousticMetrics:metrics});
  const m=r.lesson.moments[0];
  assert.equal(m.voice[0].turnId,m.turnId);
  assert.equal(m.reaction.turnId,'t2');
  assert.equal(m.context.turnId,'t0');
  assert.equal(r.lesson.strengthToKeep.timestampMs,5000);
  assert.match(r.executiveCoach.rewrites[0].delivery.improvedExecutiveVersion,/\|.*\*\*/);
  assert.equal(r.executiveCoach.overallScore,3.5);
  assert.equal(r.quality.goNoGo,'GO',r.quality.violations.join(','));
  r.lesson.moments[0].voice[0].turnId='wrong';
  assert.equal(auditCoachReportQuality(r).goNoGo,'NO_GO');
});
test('P1: poor signal blocks voice judgments including motor fixes and prosody',()=>{
  for(const m of [{qualityGrade:'poor'},{snrDb:6},{clippingRatioPct:1}]){
    const r=build({...options,acousticMetrics:m,rawAiReport:{...raw,voiceCoach:voice}});
    assert.equal(r.voiceCoach.status,'not_evaluated');
    assert.equal(r.voiceCoach.subjectiveObservations.dictionScore,null);
    assert.deepEqual(r.voiceCoach.subjectiveObservations.motorFixes,[]);
    assert.equal(r.prosody.status,'no_acoustic_measurement');
    assert.equal(r.lesson.moments[0].voice.length,0);
  }
});
test('P2–P6: wrong speaker, altered facts, unsupported time, safety, ASR and no substitute grades',()=>{
  for(const mode of ['text_only','pdf_only']){
    const r=build({...options,mode,hasAudio:false,pronunciationProfile:{azureScores:{accuracy:90}},
      rawAiReport:{executiveCoach:{rewrites:[{originalUtterance:'Co obejmuje test?',improvedExecutiveVersion:'Co obejmuje test?'},{...rewrite,directiveVersion:'Koszt to 50 PLN.'}]},
      postMeetingSummary:{topActions:['Mów niżej.','Masz zapalenie krtani.','Press your larynx.']},meetingPerformanceCoach:{estimatedWasteMinutes:0}},durationMs:600000});
    assert.equal(r.englishCoach.pronunciationProfile.azureScores,null);
    assert.equal(r.executiveCoach.rewrites.length,1);
    assert.equal(r.executiveCoach.rewrites[0].directiveVersion,null);
    assert.equal(r.executiveCoach.overallScore,null);
    assert.equal(r.polishCoach.overallScore,null);
    assert.equal(r.meetingPerformanceCoach.estimatedWasteMinutes,0);
    assert.deepEqual(r.postMeetingSummary.topActions,[]);
    assert.equal(r.quality.goNoGo,'NO_GO');
    assert.equal(build({...options,mode,durationMs:3000,rawAiReport:raw}).executiveCoach.rewrites.length,0);
  }
  assert.equal(speakable('20 PLN','120 PLN'),false);
  assert.equal(speakable('Jeśli tak, 20 PLN','20 PLN'),false);
  assert.equal(speakable('20 PLN','20 PLN '+'test '.repeat(18)),false);
});
test('Astra maps speech onsets and verified words to source and rejects ASR uncertainty',()=>{
  const o=structuredClone(voice);
  o.subjectiveObservations.phonationOnset={examples:[{time:'00:05',type:'soft'}]};
  const e={startMs:5000,endMs:6500,turnId:'t1',kind:'nasal_endings',word:'ceną',confidence:'high'};
  o.subjectiveObservations.events=[e,{...e,asrSuspect:true},{...e,turnId:'t2'}];
  const r=mergeAudio(raw,o,[{slicedStartMs:0,slicedEndMs:9000,originalStartMs:60000,originalEndMs:69000}],[{turnId:'t1',text:'z ceną',localStartMs:0,localEndMs:9000}],metrics,9000);
  assert.equal(r.polishCoach.audioObservations.length,1);
  assert.equal(r.polishCoach.audioObservations[0].timestampMs,65000);
  assert.equal(r.voiceCoach.subjectiveObservations.phonationOnset.examples[0].time,'01:05');
  assert.equal(AUDIO_SCHEMA.additionalProperties,false);
});

test('unverified ASR cannot become a grammar drill and identical turns need an id',()=>{
  const text='Alpha 00:01: We will present the plan.\nAlpha 00:09: We will present the plan.';
  const quote='We will present the plan.';
  const r=build({...options,transcriptText:text,mode:'text_only',rawAiReport:{executiveCoach:{rewrites:[{originalUtterance:quote,improvedExecutiveVersion:quote}]}}});
  assert.equal(r.executiveCoach.rewrites.length,0);
  const x=build({...options,transcriptText:text.split('\n')[0],mode:'text_only',rawAiReport:{englishCoach:{items:[{originalUtterance:quote,asrSuspect:true}]}}});
  assert.equal(x.englishCoach.items.length,0);
  assert.equal(x.englishCoach.uncertain[0].asrSuspect,true);
});
test('FF-245 partial coverage, missing baseline, empty praise and out-of-scope supporting quote',()=>{
  const x=structuredClone(raw);
  x.executiveCoach.rewrites[0].supportQuotes=['Co obejmuje test?','20 PLN za test'];
  const r=build({...options,acousticMetrics:metrics,rawAiReport:{...x,voiceCoach:{subjectiveObservations:{...voice.subjectiveObservations,strengthToKeep:'Bardzo dobrze Ci poszło.'}}}});
  assert.equal(r.lesson.strengthToKeep,null);
  assert.deepEqual(r.executiveCoach.rewrites[0].supportQuotes,['20 PLN za test']);
  r.evidence.notes={anchored:18,total:20};
  assert.ok(auditCoachReportQuality(r).violations.includes('evidence:coverage_notes'));
});

test('speakable handles Polish diacritics (właśnie/wyraźnie/środowisko) without false negation or date stems, and tolerates MM:SS rounding on spans',()=>{
  // Polish adverbs ending in -śnie/-źnie/-żnie must NOT falsely trigger negation "nie"
  assert.equal(speakable('To właśnie ustaliliśmy na środowisku testowym.','Ustaliliśmy to na testach.'),true);
  assert.equal(speakable('Poważnie rozważamy środowisko w środę.','W środę sprawdzamy testy.'),true);
  // Real negation and real Wednesday ("środa"/"środę") MUST still be guarded strictly
  assert.equal(speakable('Nie akceptuję tego na środowisku.','Akceptuję to na środowisku.'),false);
  assert.equal(speakable('Spotkanie w środę o 10:00.','Spotkanie o 10:00.'),false);
  // Off-by-one turnId recovers cleanly when quote is uniquely verifiable in user speaker turns
  const offByOne=build({...options,mode:'text_only',hasAudio:false,rawAiReport:{
    ...raw,
    executiveCoach:{...raw.executiveCoach,rewrites:[{...rewrite,turnId:'t99'}]}
  }});
  assert.equal(offByOne.executiveCoach.rewrites.length,1);
  assert.equal(offByOne.executiveCoach.rewrites[0].turnId,'t1');
  // Sub-second MM:SS rounding across spanMappings maps cleanly into original meeting time
  const o=structuredClone(voice);
  o.subjectiveObservations.notes=['00:00–00:05 – Równe tempo w całej frazie.'];
  const mapped=mergeAudio(raw,o,[{slicedStartMs:450,slicedEndMs:4600,originalStartMs:60450,originalEndMs:64600}],[],metrics,5000);
  assert.match(mapped.voiceCoach.subjectiveObservations.notes[0],/^01:01–01:04/);
  // powerPhrase validates brevity & no fabricated facts/dates without forcing full original fact list
  assert.equal(speakablePowerPhrase('Proponuję 20 PLN za test w piątek.','Ustalmy | **właściciela** i termin.'),true);
  assert.equal(speakablePowerPhrase('Proponuję 20 PLN za test w piątek.','Ustalmy dziś | **właściciela** i termin.'),false);
  assert.equal(speakablePowerPhrase('Proponuję 20 PLN za test.','Koszt to 50 PLN.'),false);
  // matchEvent tolerates <=350ms edge jitter inside the same turn
  const jittered=matchEvent({turnId:'t1',confidence:'high',asrSuspect:false,word:'test',startMs:9800,endMs:10200},[{turnId:'t1',text:'to jest test',localStartMs:9000,localEndMs:10050,sourceStartMs:59000,sourceEndMs:60050}]);
  assert.equal(jittered?.startMs,59800);
  assert.equal(jittered?.endMs,60050);
  // strengthToKeep verifies against a verified delivery_strength event matching strengthTimeMs
  const withEventStrength=build({...options,windows:[{turnId:'t1',text:'Proponuję 20 PLN za test.',localStartMs:0,localEndMs:5000,sourceStartMs:4000,sourceEndMs:9000}],acousticMetrics:metrics,rawAiReport:{
    ...raw,
    voiceCoach:{status:'evaluated',subjectiveObservations:{
      notes:['00:04–00:07 – Równe tempo zdania.'],
      strengthToKeep:'Stabilna dykcja i wyraźny akcent na puencie.',
      strengthTimeMs:7500,
      dictionScore:4,timbreScore:4,timbreSummary:'00:04 – barwa stabilna.',
      events:[{turnId:'t1',kind:'delivery_strength',word:'test',startMs:3500,endMs:4500,confidence:'high',asrSuspect:false,note:'Wyraźna dykcja na puencie.'}]
    }}
  }});
  assert.equal(withEventStrength.lesson.strengthToKeep?.timestampMs,7500);
  assert.equal(withEventStrength.quality.goNoGo,'GO',withEventStrength.quality.violations.join(','));
});
