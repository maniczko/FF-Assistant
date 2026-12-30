import test from 'node:test';
import assert from 'node:assert/strict';
import {lessonMemory} from '../coach/lesson-practice.mjs';
function report(days,overrides={}){
  const signal={kind:'english_sound',turnId:'one',word:'think',repeated:true,soundPair:{target:'θ',heard:'s'}};
  return {profileId:'a',language:'en',meetingId:String(days),analysisMode:'audio',isSimulation:false,
    generatedAtUtc:new Date(Date.UTC(2026,11,30-days)).toISOString(),evidence:{},
    audioCoverage:{confirmed:true,complete:true},voiceReview:{signals:[signal,signal]},
    voiceCoach:{objectiveMeasurements:{paceWpm:130-days}},...overrides};
}
const history=(rows,current=report(0))=>lessonMemory(current,rows,null).history90;
test('deduplicate meetings and choose closest eligible checkpoint',()=>{
  const h=history([8,7,7,16,31,40,92].map(d=>report(d)));
  assert.equal(h.sounds[0].meetings,6);
  assert.deepEqual(h.checkpoints.map(x=>[x.days,x.metrics[0].change]),[[7,7],[14,16],[30,31]]);
});
test('reject other profiles and unverified or blocked recordings',()=>{
  const rows=[{language:'pl'},{profileId:'b'},{audioCoverage:{confirmed:false,complete:true}},
    {voiceCoach:{audioQualityBlocked:true}},{meetingId:'0'},{isSimulation:true}].map(o=>report(7,o));
  for(const h of [history(rows),history([report(7)],report(0,{audioCoverage:{}}))]){
    assert.deepEqual(h.sounds,[]);
    assert.deepEqual(h.checkpoints,[]);
  }
});
test('no inference from single pass or missing metrics',()=>{
  const r=report(7,{voiceCoach:{}});
  r.voiceReview.signals[0].repeated=false;
  const h=history([r]);
  assert.deepEqual(h.sounds,[]);
  assert.deepEqual(h.checkpoints,[]);
});
import {meetingGroup} from '../coach/lesson-practice.mjs';
test('title categories require unambiguous markers',()=>{
  for(const [title,group] of [['1:1 - PM','individual'],['Daily / team','status'],['Negotiations','negotiation'],['Komitet Sterujący','steering'],['Warsztaty','workshop'],['Escalation','escalation'],['Daily 1:1',null],['11:15',null],['Project X',null],[undefined,null]])assert.equal(meetingGroup(title),group);
});
function rated(day,meetingGroup,dictionScore){
  return report(day,{meetingGroup,voiceCoach:{status:'evaluated',subjectiveObservations:{dictionScore,timbreScore:null}}});
}
test('profile includes unclassified meetings but groups require three distinct ratings',()=>{
  const rows=[rated(1,'status',3),rated(2,'status',5),rated(3,'individual',2),rated(4,'individual',3),rated(5,'individual',1),rated(6,null,4)];
  const h=history([...rows,rows[0],rated(95,'status',1)],rated(0,'status',4));
  assert.deepEqual(h.profile,{n:7,scores:[{key:'dictionScore',n:7,value:3}]});
  assert.deepEqual(h.groups.map(g=>[g.key,g.scores[0].value]),[['status',4],['individual',2]]);
  assert.equal(history(rows,rated(0,'status',null)).groups.length,1);
});
