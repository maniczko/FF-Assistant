import test from 'node:test';
import assert from 'node:assert/strict';
import {categories,classify,createAutoSuggestions,createManualPriority} from '../live/auto-suggestions.mjs';

const cases={
  conflict:['Wcześniej ustalono inny termin.','That contradicts the contract.','Contrairement à notre accord.'],
  reply:['Iwo, czy możesz potwierdzić?','Iwo, can you confirm?','Iwo, peux-tu confirmer ?'],
  risk:['Ryzyko opóźnienia.','Proces jest zablokowany.','Integracja utknęła.','The payment is blocked.','A risk remains.','Le projet est bloqué.','Un risque subsiste.'],
  action:['Wdrożenie 12 maja.','Kto odpowiada za odbiór?','Termin minął.','Deployment in July.','The deadline is Friday.','Le responsable est connu.','Déploiement en mars.'],
  question:['Czy to gotowe?','Kto zatwierdzi?','What changed?','Who approved?','Qui confirme ?','Comment valider ?'],
  language:['Jak powiedzieć to prościej?','Poproszę po francusku.','How do I say that?','How would you say hello?','Comment dire cela ?'],
  none:['Dzięki.','Słychać mnie.','Thanks.','Lunch is ready.','Merci beaucoup.','Comment ça va ?']
};
for(const [expected,items] of Object.entries(cases))for(const line of items)test('synthetic: '+line,()=>{
  assert.equal(classify(line,categories)?.[0]??'none',expected);
});
function fixture(options={}){
  let queued, clock=10000, charged=0, verified=0;
  const events=[];
  const frame={ok:true,sourceId:'source1',meetingHint:'meeting012',text:'Początek spotkania.',restore:{panel:'not_needed'},effects:{clipboard:'untouched'}};
  const auto=createAutoSuggestions({now:()=>clock,emit:e=>events.push(e),canRead:()=>true,
    setTimer:fn=>{queued=fn;return 1;},clearTimer:()=>{queued=null;},
    reader:{capture:async()=>({...frame,capturedAt:clock}),verify:async()=>{verified++;return {ok:true};}},
    generate:async()=>{charged++;return {ok:true,text:'Dopytaj o termin.'};},...options});
  const start=(paid=false)=>auto.start({token:'a'.repeat(32),seconds:60,paid});
  const tick=async(line)=>{if(line)frame.text+='\n'+line;clock+=60000;const fn=queued;queued=null;await fn?.();};
  return {auto,events,frame,start,tick,get charged(){return charged;},get verified(){return verified;},cards:()=>events.filter(x=>x.type==='auto.suggestion')};
}
test('quiet baseline and unchanged captures cost zero, 10 paraphrases suppressed during cooldown',async()=>{
  const f=fixture();f.start(true);await f.tick();for(let i=0;i<5;i++)await f.tick();
  assert.equal(f.charged,0);await f.tick('Termin 12 maja.');await f.tick('Deadline 12 May.');
  for(let i=0;i<10;i++)await f.tick(i%2?'Le déploiement est le 12 mai.':'Termin wdrożenia to 12 maja.');
  assert.equal(f.charged,1);assert.equal(f.cards().length,1);await f.tick('Nowy termin 15 maja.');assert.equal(f.charged,2);
});
test('local mode, mute and meeting change',async()=>{
  const f=fixture();f.start();await f.tick();await f.tick('Ryzyko opóźnienia.');f.auto.mute();
  await f.tick('Risk 99');assert.equal(f.cards().length,1);assert.equal(f.charged,0);
  f.frame.meetingHint='different123';await f.tick('Termin 12 maja.');assert.equal(f.events.at(-1).reason,'meeting_changed');
});
test('manual request waits for cancelled automatic capture to drain',async()=>{
  let began,finish,signal;const started=new Promise(r=>began=r);
  const f=fixture({reader:{capture:({signal:s})=>{signal=s;began();return new Promise(r=>finish=r);}}});
  f.start(true);const capture=f.tick();await started;
  let manual=false;const waiting=f.auto.yieldToManual().then(()=>manual=true);
  assert.equal(signal.aborted,true);assert.equal(manual,false);
  finish({ok:false});await Promise.all([waiting,capture]);assert.equal(manual,true);
  assert.equal(f.cards().length,0);assert.equal(f.charged,0);
});
test('cancelled manual request cannot start after automatic capture drains',async()=>{
  let finish,starts=0;
  const wait=new Promise(resolve=>finish=resolve),events=[];
  const priority=createManualPriority({yieldAutomatic:()=>wait,emit:e=>events.push(e),isEnded:()=>false});
  const job=priority.run('a'.repeat(32),()=>{starts++;});
  assert.equal(priority.canRead(),false);
  priority.cancel();finish();await job;
  assert.equal(starts,0);assert.equal(priority.canRead(),true);
  assert.deepEqual(events,[{type:'desktop.error',operationId:'a'.repeat(32),code:'cancelled'}]);
});
test('resume waits for cancelled capture and establishes a fresh baseline',async()=>{
  let finish,began;
  const started=new Promise(resolve=>began=resolve);
  let first=true;
  const f=fixture({reader:{capture:({signal})=>{
    if(first){first=false;return Promise.resolve({...f.frame,capturedAt:100000});}
    began();return new Promise(resolve=>finish=()=>resolve({...f.frame,capturedAt:100000}));
  }},now:()=>100000});
  f.start();await f.tick();
  const pending=f.tick('Deadline 12 May.');await started;
  f.auto.pause();assert.equal(f.auto.resume(),true);finish();await pending;
  assert.equal(f.events.at(-1).reason,'resumed');
  assert.equal(f.cards().length,0);
});
test('stop cancels a queued resume while capture drains',async()=>{
  let finish,began;const started=new Promise(resolve=>began=resolve);
  const f=fixture({reader:{capture:()=>{began();return new Promise(resolve=>finish=()=>resolve({ok:false}));}}});
  f.start();const pending=f.tick();await started;f.auto.pause();f.auto.resume();f.auto.stop();finish();await pending;
  assert.equal(f.events.at(-1).state,'off');assert.equal(f.auto.resume(),false);
});
test('source change while awaiting paid result discards the card',async()=>{
  let checks=0;
  const r={capture:async()=>({...f.frame,capturedAt:100000}),verify:async()=>({ok:++checks===1})};
  const f=fixture({reader:r,now:()=>100000});f.start(true);await f.tick();await f.tick('Deadline Friday.');
  assert.equal(f.charged,1);assert.equal(f.cards().length,0);assert.equal(f.events.at(-1).reason,'source_changed');
});
test('uncertain restoration stops before AI',async()=>{
  const f=fixture();f.start(true);await f.tick();f.frame.notices=['focus_not_restored'];await f.tick('Termin?');
  assert.equal(f.charged,0);assert.equal(f.events.at(-1).state,'off');
});
test('Stop drops in-flight answer and does not restart schedule',async()=>{
  let accepted,finish;const began=new Promise(r=>accepted=r);
  const f=fixture({generate:()=>new Promise(r=>{finish=r;accepted();})});f.start(true);await f.tick();
  const pending=f.tick('Deadline is near.');await began;f.auto.stop();finish({ok:true,text:'OLD'});
  await pending;await f.tick('Nowy termin?');assert.equal(f.cards().length,0);
});
test('resume ignores speech from the pause and processes subsequent speech',async()=>{
  const f=fixture();f.start(true);await f.tick();f.auto.pause();await f.tick('Deadline 12 May.');
  assert.equal(f.auto.resume(),true);await f.tick();assert.equal(f.charged,0);
  await f.tick('Deadline 19 May.');assert.equal(f.charged,1);
});
test('different topics without numbers in the same category are not suppressed',async()=>{
  const f=fixture();f.start();await f.tick();
  await f.tick('Ryzyko: integracja płatności jest zablokowana.');
  await f.tick('Ryzyko: migracja danych jest zablokowana.');
  assert.equal(f.cards().length,2);
});
test('an earlier new topic is considered when the latest line is a repeat',async()=>{
  const f=fixture();f.start();await f.tick();await f.tick('Ryzyko: integracja płatności jest zablokowana.');
  await f.tick('Ryzyko: migracja danych jest zablokowana.\nRyzyko: integracja płatności jest zablokowana.');
  assert.equal(f.cards().length,2);
});
test('new utterances after resume are checked independently of the paused interval',async()=>{
  const f=fixture();f.start();await f.tick();f.auto.pause();
  await f.tick('Ryzyko: migracja danych jest zablokowana.');
  assert.equal(f.auto.resume(),true);await f.tick();
  await f.tick('Ryzyko: integracja płatności jest zablokowana.');
  assert.equal(f.cards().length,1);
});
test('changed facts trigger a new card but repeat text remains suppressed',async()=>{
  const f=fixture();f.start();await f.tick();
  await f.tick('Deadline 12 May.');await f.tick('Deadline 12 May.');
  await f.tick('Deadline 15 May.');assert.equal(f.cards().length,2);
});
for(const line of ['Opóźnienie integracji.', 'The release is delayed.', 'Le projet a du retard.']) {
  test('recognises risk: '+line,()=>assert.equal(classify(line,categories)?.[0],'risk'));
}
for(const line of ['Jak to przetłumaczyć?', 'Can we say this in French?', 'Comment formuler cette réponse en français ?']) {
  test('recognises language request: '+line,()=>assert.equal(classify(line,categories)?.[0],'language'));
}
test('auto stop preserves desktop meeting identity for manual budget accounting',async()=>{
  let resets=0;
  const meetingIdentity={resolve:()=>({meetingId:'same-budget',epoch:1}),reset:()=>resets++};
  let chargedMeeting;
  const f=fixture({meetingIdentity,generate:async({meetingId})=>{chargedMeeting=meetingId;return {ok:true,text:'OK'};}});
  f.start(true);await f.tick();await f.tick('Deadline Friday.');f.auto.stop();
  assert.equal(chargedMeeting,'same-budget');assert.equal(resets,0);
});
test('budget refusal pauses, subsequent cycles cannot start new requests',async()=>{
  let calls=0;const f=fixture({generate:async()=>{calls++;return {ok:false,code:'budget_cost_limit'};}});
  f.start(true);await f.tick();await f.tick('Termin?');await f.tick('Risk 1');
  assert.equal(calls,1);assert.equal(f.events.at(-1).reason,'budget_cost_limit');
});
test('connection failure pauses suggestions and emits no stale card',async()=>{
  let calls=0;
  const f=fixture({generate:async()=>{calls++;throw new Error('connection lost');}});
  f.start(true);await f.tick();await f.tick('Deadline Friday.');await f.tick('Risk 1');
  assert.equal(calls,1);assert.equal(f.cards().length,0);assert.equal(f.events.at(-1).state,'paused');
});
test('changed source or lost overlap stops before generating',async()=>{
  for(const change of ['source','continuity']){
    const f=fixture();f.start(true);await f.tick();
    if(change==='source')f.frame.sourceId='source2';
    else f.frame.text='Totally different synthetic conversation.';
    await f.tick('Deadline Friday.');
    assert.equal(f.charged,0);assert.equal(f.cards().length,0);assert.equal(f.events.at(-1).state,'off');
  }
});

for(const [before,after] of [
  ['+5%','-5%'],['+5%','−5%'],['akceptujemy','nie akceptujemy'],['włączamy','wyłączamy'],
  ['12 maja','12 czerwca'],['09:30','30:09'],['w piątek','w sobotę'],['zwiększamy','zmniejszamy'],
  ['potwierdzony.','potwierdzony?'],['approved','not approved'],['go','no go'],['z 5 do 10','z 10 do 5'],
  ['12 maja','13 maja'],['10.30','11.30'],['increase','decrease']
]) test('FF-199: '+before+' → '+after,async()=>{
  const f=fixture();f.start();await f.tick();
  const line=value=>'Termin aktualizacji systemu klienta '+value;
  await f.tick(line(before));
  await f.tick(line(after));
  assert.equal(f.cards().length,2);
  await f.tick(line(after));
  assert.equal(f.cards().length,2);
  assert.equal(f.charged,0);
});

import {createMeetingIdentityResolver} from '../capture/meeting-identity.mjs';
for(const boundary of ['external','ambiguous']) test('FF-196: background cannot consume manual boundary '+boundary,async()=>{
  const meetingIdentity=createMeetingIdentityResolver();
  const f=fixture({meetingIdentity});
  if(boundary==='ambiguous') f.frame.meetingHint='';
  f.start(true);await f.tick();
  const before=meetingIdentity.current();
  assert.ok(before);
  if(boundary==='external') f.frame.meetingHint='meetingABC';
  else f.frame.text='Rozpoczynamy nową rozmowę.';
  await f.tick('Deadline Friday.');
  assert.equal(f.events.at(-1).state,'off');
  assert.equal(f.charged,0);
  assert.deepEqual(meetingIdentity.current(),before);
});
