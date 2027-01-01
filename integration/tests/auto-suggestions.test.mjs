import test from 'node:test';
import assert from 'node:assert/strict';
import {categories,classify,classifyWithSpeaker,isOwnLabel,createAutoSuggestions,createManualPriority} from '../live/auto-suggestions.mjs';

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
    reader:{capture:async()=>({...frame,capturedAt:options.now?.()??clock}),verify:async()=>{verified++;return {ok:true};}},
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
  const meetingIdentity={current:()=>({meetingId:"ff-meeting012",sourceId:"source1",epoch:1}),resolve:()=>({meetingId:"ff-meeting012",epoch:1}),reset:()=>resets++};
  let chargedMeeting;
  const f=fixture({meetingIdentity,generate:async({meetingId})=>{chargedMeeting=meetingId;return {ok:true,text:'OK'};}});
  f.start(true);await f.tick();await f.tick('Deadline Friday.');f.auto.stop();
  assert.equal(chargedMeeting,'ff-meeting012');assert.equal(resets,0);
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

// FF-116: discreet offer - paid suggestions ask first, nothing is sent before a click.
function offerFixture(opts={}){
  const f=fixture(opts.fixture);
  f.auto.start({token:'b'.repeat(32),seconds:60,paid:true,confirm:true,offerTtlMs:30000,...opts.start});
  const of=type=>f.events.filter(x=>x.type===type);
  return Object.assign(f,{offers:()=>of('auto.offer'),withdrawals:()=>of('auto.offer.withdraw'),rejected:()=>of('auto.offer.rejected')});
}
test('FF-116 offer: a question produces only an offer (no text, no paid request) until it is accepted',async()=>{
  const f=offerFixture();await f.tick();
  await f.tick('Kto zatwierdzi budżet na wdrożenie?');
  assert.equal(f.charged,0);assert.equal(f.verified,0);assert.equal(f.cards().length,0);
  const [o]=f.offers();
  assert.deepEqual(Object.keys(o).sort(),['category','expiresAtMs','offerId','token','type']);
  assert.ok(!JSON.stringify(f.events).includes('budżet'),'utterance text must not leave the worker before acceptance');
  assert.equal(await f.auto.accept(o.offerId),true);
  assert.equal(f.charged,1);assert.equal(f.verified,1);
  assert.equal(f.cards().length,1);assert.equal(f.cards()[0].offerId,o.offerId);
  // The accepted offer is gone: a second click sends nothing.
  assert.equal(await f.auto.accept(o.offerId),false);
  assert.equal(f.rejected().at(-1).reason,'withdrawn');assert.equal(f.charged,1);
});
test('FF-116 offer: ignored, dismissed, superseded and paused offers never cost anything',async()=>{
  const f=offerFixture({start:{offerTtlMs:120000}});  // each tick is 60 s apart
  await f.tick();
  await f.tick('Kto zatwierdzi budżet na wdrożenie?');
  const o1=f.offers()[0];
  await f.tick('Ryzyko opóźnienia dostawy serwerów.');          // newer topic replaces the open offer
  assert.deepEqual(f.withdrawals().map(w=>[w.offerId,w.reason]),[[o1.offerId,'superseded']]);
  const o2=f.offers()[1];
  // Clicking the replaced offer sends nothing, even though another offer is open.
  assert.equal(await f.auto.accept(o1.offerId),false);assert.equal(f.rejected().at(-1).reason,'withdrawn');
  assert.equal(f.auto.dismiss(o2.offerId),true);assert.equal(f.auto.dismiss(o2.offerId),false);
  assert.equal(f.withdrawals().at(-1).reason,'dismissed');
  // The dismissed topic is not offered again in the next minutes.
  await f.tick('Ryzyko opóźnienia dostawy serwerów.');assert.equal(f.offers().length,2);
  await f.tick('Kiedy dostaniemy raport z testów bezpieczeństwa?');
  const o3=f.offers()[2];
  f.auto.pause();assert.equal(f.withdrawals().at(-1).reason,'paused');
  assert.equal(await f.auto.accept(o3.offerId),false);assert.equal(f.rejected().at(-1).reason,'paused');
  assert.equal(f.charged,0);assert.equal(f.cards().length,0);
});
test('FF-116 offer: an offer expires; a late click is rejected and sends nothing',async()=>{
  let clock=10000;
  const f=offerFixture({fixture:{now:()=>clock}});
  await f.tick();clock+=60000;await f.tick('Kto zatwierdzi budżet na wdrożenie?');
  const o=f.offers()[0];
  assert.equal(o.expiresAtMs,clock+30000);
  clock=o.expiresAtMs;
  assert.equal(await f.auto.accept(o.offerId),false);
  assert.deepEqual(f.withdrawals().map(w=>w.reason),['expired']);
  assert.equal(f.rejected().at(-1).reason,'expired');assert.equal(f.charged,0);
});
test('FF-116 offer: failed or empty generation after a click shows nothing; offers have their own budget',async()=>{
  const f=offerFixture({fixture:{generate:async()=>({ok:false,code:'ai_timeout',attempted:true})},start:{maxOffers:2}});
  await f.tick();await f.tick('Kto zatwierdzi budżet na wdrożenie?');
  await f.auto.accept(f.offers()[0].offerId);
  assert.equal(f.rejected().at(-1).reason,'ai_timeout');assert.equal(f.cards().length,0);
  // Still running (a failed suggestion does not pause observation), and at most 2 offers per 10 minutes.
  await f.tick('Ryzyko opóźnienia dostawy serwerów.');await f.tick('Kiedy dostaniemy raport z testów?');
  assert.equal(f.offers().length,2);
  // Local and immediate (paid-now) modes are unchanged.
  const now=fixture();now.auto.start({token:'c'.repeat(32),seconds:60,paid:true});await now.tick();await now.tick('Kto zatwierdzi budżet?');
  assert.equal(now.charged,1);assert.equal(now.events.filter(x=>x.type==='auto.offer').length,0);
});
test('FF-116 offer: the observation loop keeps running after an accepted offer',async()=>{
  let release;
  const f=offerFixture({fixture:{generate:()=>new Promise(r=>release=()=>r({ok:true,text:'Dopytaj o budżet.'}))}});
  await f.tick();await f.tick('Kto zatwierdzi budżet na wdrożenie?');
  const accepting=f.auto.accept(f.offers()[0].offerId);
  await new Promise(r=>setImmediate(r));
  await f.tick();                                   // the timer fires while the accepted request runs
  release();await accepting;
  assert.equal(f.cards().length,1);
  await f.tick('Ryzyko opóźnienia dostawy serwerów.');
  assert.equal(f.offers().length,2,'a new offer after the accepted one: the loop was rescheduled');
});test('FF-116 offer: the desktop UI shows the offer pill and sends only the offer id back', async()=>{
  const {readFileSync}=await import('node:fs');
  const ui=readFileSync(new URL('../../apps/desktop-windows-test/LiveManualUi.ps1',import.meta.url),'utf8');
  for(const needle of ["'auto.offer'","'auto.offer.withdraw'","'auto.offer.rejected'","New-FfWpfOfferPill","'auto-accept ' + $offerId","'auto-dismiss ' + $offerId","& $state.OfferPill.Close"])
    assert.ok(ui.includes(needle),'missing in LiveManualUi.ps1: '+needle);
  // The consent dialog now says nothing is sent without a click.
  assert.ok(ui.includes('Bez kliknięcia nic nie jest wysyłane.'));
  const worker=readFileSync(new URL('../live-manual.mjs',import.meta.url),'utf8');
  assert.ok(/auto-accept' && \/\^o\\d\{1,6\}\$\//.test(worker),'worker accepts only offer ids');
});
// FF-113/114 in the app's suggestion mode.
test('FF-114 app: the classifier gates question-like suggestions; own speech never triggers', () => {
  const ctx={selfNames:['Iwo'],participants:['Iwo Żynda','Anna Kowalska']};
  const c=(line,speaker='Anna Kowalska',extra={})=>classifyWithSpeaker(line,categories,{...ctx,speaker,...extra})?.[0]??'none';
  assert.equal(c('Kiedy dostaniemy raport z testów?'),'question');
  assert.equal(c('Kiedy dostaniemy raport z testów?','Iwo Żynda'),'none','own question');
  assert.equal(c('Mamy ryzyko opóźnienia dostawy.','Iwo Żynda'),'none','own statement in a topic category');
  assert.equal(c('Mamy ryzyko opóźnienia dostawy.'),'risk','topic categories still work for others');
  assert.equal(c('Dlaczego to ważne? Bo klient płaci za czas reakcji.'),'none','self-answered question');
  assert.equal(c('Who doesn\'t love a good deadline?'),'none','rhetorical question does not fire the deadline rule');
  assert.equal(c('Dzień dobry, możemy zaczynać?'),'none','logistics');
  assert.equal(c('Proszę o przesłanie cennika jeszcze dzisiaj.'),'question','a request without a question mark is now caught');
  assert.equal(c('Marku, sprawdzisz logi z wczoraj?','Anna Kowalska',{participants:[...ctx.participants,'Marek Nowak']}),'none','asked to someone else');
  assert.equal(c('Iwo, czy możesz potwierdzić termin?'),'reply');
  // 'Iwo (telefon)' only resembles the user: FF-114 keeps quiet rather than guess.
  assert.equal(isOwnLabel('Iwo (telefon)',{selfNames:['Iwo']}),false);
  assert.equal(c('Czy możesz to wysłać?','Iwo (telefon)',{participants:[...ctx.participants,'Iwo (telefon)']}),'none');
  // Unknown speaker (no labels on screen): question rules still apply, through the classifier.
  assert.equal(c('Kiedy dostaniemy raport z testów?',null),'question');
});
test('FF-114 app: speaker labels from the screen reach the suggestion loop', async () => {
  const f=fixture();
  f.auto.start({token:'e'.repeat(32),seconds:60,paid:true,confirm:true,selfNames:['Iwo'],offerTtlMs:120000});
  const say=async(speaker,text)=>{f.frame.speakers=[...(f.frame.speakers||[]),[speaker,text]];await f.tick(text);};
  await f.tick();
  await say('Iwo Żynda','Kiedy dostaniemy raport z testów bezpieczeństwa?');
  assert.equal(f.events.filter(x=>x.type==='auto.offer').length,0,'the user\'s own question gets no offer');
  await say('Anna Kowalska','Kiedy dostaniemy raport z testów bezpieczeństwa?');
  assert.equal(f.events.filter(x=>x.type==='auto.offer').length,1,'the same question from the other person does');
  await say('Anna Kowalska','Jak minął weekend?');
  assert.equal(f.events.filter(x=>x.type==='auto.offer').length,1,'small talk gets none');
  assert.ok(!JSON.stringify(f.events).includes('Anna'),'speaker names never leave the worker');
});test('FF-114 app: measured on the question suites - fewer false offers and more questions reached than the plain rules', async () => {
  const {evaluateAppSuggestions,SUITES}=await import('../live/eval-app-suggestions.mjs');
  for(const file of SUITES){
    const before=evaluateAppSuggestions(file,{gate:'rules'}),after=evaluateAppSuggestions(file,{gate:'classifier'});
    assert.ok(after.noiseRate<before.noiseRate,`${file}: noise ${after.noiseRate} vs ${before.noiseRate}`);
    assert.ok(after.recall>=before.recall,`${file}: recall ${after.recall} vs ${before.recall}`);
  }
  // Regression floors at the measured values (see docs/qa/FF-116-FF-114-semi-auto.md).
  const main=evaluateAppSuggestions('question-suite.json');
  assert.deepEqual([main.noise,main.recall],[0,1]);
  const blind=evaluateAppSuggestions('question-suite-holdout2.json');
  assert.ok(blind.noiseRate<=0.56&&blind.recall>=0.95,JSON.stringify(blind));
});
// FF-119: per-category profile (level, threshold, detail, language).
import {normalizeSuggestionProfile,defaultSuggestionProfile,encodeProfileArg,parseProfileArg,enabledCategories,PROFILE_CATEGORIES} from '../live/suggestion-profile.mjs';
test('FF-119 profile: defaults, normalisation of a damaged file, and the auto-start argument round trip',()=>{
  const d=defaultSuggestionProfile();
  assert.deepEqual([...PROFILE_CATEGORIES].sort(),[...categories,'negotiation','english'].sort(),'every suggestion category has a profile');
  assert.equal(d.seconds,60);
  assert.deepEqual(d.categories.question,{level:'offer',threshold:'balanced',detail:'standard',language:'auto'});
  assert.equal(d.categories.english.level,'off','live English coaching stays opt-in');
  assert.deepEqual(enabledCategories(d),PROFILE_CATEGORIES.filter(c=>c!=='english'));
  // Invalid values fall back per field; unknown categories and fields are dropped.
  const n=normalizeSuggestionProfile({seconds:45,categories:{risk:{level:'auto',threshold:'paranoid',detail:'detailed',language:'de',extra:1},bogus:{level:'auto'},__proto__:{level:'auto'}}});
  assert.equal(n.seconds,60);
  assert.deepEqual(n.categories.risk,{level:'auto',threshold:'balanced',detail:'detailed',language:'auto'});
  assert.equal('bogus' in n.categories,false);
  assert.ok(Object.isFrozen(n)&&Object.isFrozen(n.categories.risk));
  for(const bad of [null,'x',[],{categories:[]},{categories:'risk'}])assert.deepEqual(normalizeSuggestionProfile(bad),d);
  const custom=normalizeSuggestionProfile({seconds:30,categories:{question:{level:'auto',threshold:'strict',detail:'brief',language:'en'}}});
  assert.deepEqual(parseProfileArg(encodeProfileArg(custom)),custom);
  for(const bad of ['',"a b",'!!!!','x'.repeat(5000),Buffer.from('{"version":2}').toString('base64'),Buffer.from('not json').toString('base64')])
    assert.equal(parseProfileArg(bad),null,'refused: '+bad.slice(0,20));
});
test('FF-119 profile: each category uses its own level - off, discreet offer or sent at once - without changing the others',async()=>{
  const f=fixture();
  const calls=[];f.auto.start({token:'f'.repeat(32),seconds:60,paid:true,selfNames:['Iwo'],offerTtlMs:600000,profile:{categories:{
    question:{level:'offer'},risk:{level:'auto',detail:'brief',language:'en'},action:{level:'off'},reply:{level:'off'}}}});
  await f.tick();
  await f.tick('Kiedy dostaniemy raport z testów bezpieczeństwa?');
  assert.equal(f.events.filter(x=>x.type==='auto.offer').length,1,'question: offer');assert.equal(f.charged,0);
  // FF-117: 'auto' sends at once only for a confident turn (a known speaker asking the user); a statement is an offer.
  const riskAsk='Iwo, czy to ryzyko opóźnienia jest dla was akceptowalne?';
  await f.tick('Mamy ryzyko opóźnienia dostawy serwerów.');
  assert.equal(f.charged,0,'risk statement: not sent');assert.equal(f.events.at(-1).reason,'low_confidence');
  // A different risk topic: the statement above already used up 'ryzyko opóźnienia' (topic dedupe).
  const riskAsk2='Iwo, czy widzisz zagrożenie dla budżetu projektu?';
  f.frame.speakers=[['Anna Kowalska',riskAsk2]];
  await f.tick(riskAsk2);
  assert.equal(f.charged,1,'risk: sent at once');assert.equal(f.cards().at(-1).category,'risk');
  await f.tick('Wdrożenie produkcyjne planujemy w lutym.');
  assert.equal(f.charged,1,'action: off');assert.equal(f.cards().length,1);
  assert.equal(f.events.filter(x=>x.type==='auto.offer').length,2,'action: off means no offer either');
  // The threshold reaches the loop: a strict risk waits until someone asks about it.
  const s=fixture();
  s.auto.start({token:'f'.repeat(32),seconds:60,paid:true,selfNames:['Iwo'],profile:{categories:{risk:{level:'auto',threshold:'strict'},action:{level:'off'},reply:{level:'off'}}}});
  await s.tick();await s.tick('Mamy ryzyko opóźnienia dostawy serwerów.');
  assert.equal(s.charged,0,'strict: a statement is not enough');
  assert.equal(s.events.filter(x=>x.type==='auto.offer').length,0,'strict: not even an offer');
  s.frame.speakers=[['Anna Kowalska',riskAsk]];
  await s.tick(riskAsk);
  assert.equal(s.charged,1,'strict: a question about the risk is');
  // Detail and language reach generate only for the category that set them.
  const g=fixture({generate:async args=>{calls.push(args);return {ok:true,text:'OK'};}});
  g.auto.start({token:'f'.repeat(32),seconds:60,paid:true,selfNames:['Iwo'],offerTtlMs:600000,profile:{categories:{risk:{level:'auto',detail:'brief',language:'en'},reply:{level:'off'}}}});
  g.frame.speakers=[['Anna Kowalska',riskAsk]];
  await g.tick();await g.tick(riskAsk);
  await g.tick('Kiedy dostaniemy raport z testów bezpieczeństwa?');
  await g.auto.accept(g.events.find(x=>x.type==='auto.offer').offerId);
  assert.deepEqual(calls.map(c=>[c.category,c.detail,c.language]),[['risk','brief','en'],['question','standard','auto']]);
  // Without a profile nothing changes: no per-category style is sent, confirm applies to all.
  const legacy=[];const h=fixture({generate:async args=>{legacy.push(args);return {ok:true,text:'OK'};}});
  h.auto.start({token:'f'.repeat(32),seconds:60,paid:true});await h.tick();await h.tick('Mamy ryzyko opóźnienia dostawy serwerów.');
  assert.equal(legacy.length,1);assert.equal('detail' in legacy[0]||'language' in legacy[0],false);
});
test('FF-119 profile: the threshold is per category - strict, balanced, sensitive',()=>{
  const ctx={selfNames:['Iwo'],participants:['Iwo Żynda','Anna Kowalska','Marek Nowak'],speaker:'Anna Kowalska'};
  const c=(line,th)=>classifyWithSpeaker(line,categories,{...ctx,thresholdOf:typeof th==='function'?th:()=>th})?.[0]??'none';
  // Rhetorical: the plain rules fire, balanced and strict do not.
  assert.equal(c("Who doesn't love a good deadline?",'sensitive'),'action');
  assert.equal(c("Who doesn't love a good deadline?",'balanced'),'none');
  // A statement about a risk: balanced and sensitive react, strict waits until someone asks.
  assert.equal(c('Mamy ryzyko opóźnienia dostawy.','balanced'),'risk');
  assert.equal(c('Mamy ryzyko opóźnienia dostawy.','strict'),'none');
  assert.equal(c('Czy to ryzyko opóźnienia jest dla was akceptowalne?','strict'),'risk');
  // Strict also needs the question to be for the user or the group, not an unknown addressee.
  assert.equal(c('Kiedy dostaniemy raport z testów?','balanced'),'question');
  assert.equal(c('Kiedy dostaniemy raport z testów?','strict'),'none');
  assert.equal(c('Iwo, kiedy dostaniemy raport z testów?','strict'),'question');
  // Own speech never triggers, even when sensitive.
  assert.equal(classifyWithSpeaker('Mamy ryzyko opóźnienia dostawy.',categories,{...ctx,speaker:'Iwo Żynda',thresholdOf:()=>'sensitive'}),null);
  // Per category: a sensitive risk does not loosen questions.
  const mixed=cat=>cat==='risk'?'sensitive':'balanced';
  assert.equal(c('Jak minął weekend?',mixed),'none');
});
test('FF-119 profile: measured thresholds on the question suites', async () => {
  const {evaluateAppSuggestions,SUITES}=await import('../live/eval-app-suggestions.mjs');
  for(const file of SUITES){
    const [s,b,t]=['sensitive','balanced','strict'].map(threshold=>evaluateAppSuggestions(file,{threshold}));
    assert.ok(s.noiseRate>=b.noiseRate&&b.noiseRate>=t.noiseRate,`${file}: noise must fall from sensitive to strict`);
  }
  const holdout=evaluateAppSuggestions('question-suite-holdout.json',{threshold:'strict'});
  assert.ok(holdout.noise<=1&&holdout.reached>=17,JSON.stringify(holdout));
});

test('desktop-demo worker supports 2s passive auto-suggestions baseline and card without pausing on read_error', {timeout:10000}, async () => {
  const {spawn}=await import('node:child_process');
  const {createInterface}=await import('node:readline');
  const {fileURLToPath}=await import('node:url');
  const workerPath=fileURLToPath(new URL('../live-manual.mjs',import.meta.url));
  const child=spawn(process.execPath,[workerPath,'--desktop-demo'],{
    env:{PATH:process.env.PATH,NODE_OPTIONS:'',OPENAI_API_KEY:''},
    stdio:['pipe','pipe','pipe']
  });
  const lines=createInterface({input:child.stdout});
  const token='a'.repeat(32);
  let sawBaseline=false;
  let sawCard=false;
  try{
    for await(const line of lines){
      const ev=JSON.parse(line);
      if(ev.type==='session.status'&&ev.status==='connected'){
        child.stdin.write(`auto-start ${token} 2 local action,question\n`);
      }
      if(ev.type==='auto.status'&&ev.token===token&&ev.reason==='read_error'){
        assert.fail('desktop-demo passive suggestions must not pause with read_error');
      }
      if(ev.type==='auto.status'&&ev.token===token&&ev.state==='active'&&ev.reason==='baseline'){
        sawBaseline=true;
      }
      if(ev.type==='auto.suggestion'&&ev.token===token){
        sawCard=true;
        child.stdin.write('auto-stop\nstop\n');
        break;
      }
    }
    assert.equal(sawBaseline,true);
    assert.equal(sawCard,true);
  }finally{child.kill();lines.close();}
});
for(const next of ['Kto podpisze umowe?', 'Who will approve the budget?', 'Quel est le prix ?']){
  test('A later question suppresses the delayed answer: '+next,async()=>{
    const f=fixture({generate:async()=>{
      f.frame.text+='\n'+next;
      return {ok:true,text:'OLD'};
    }});
    f.start(true);await f.tick();await f.tick('Iwo, can you confirm?');
    assert.equal(f.verified,2);
    assert.deepEqual(f.cards(),[]);
  });
}
test('An unrelated statement does not discard an answer being generated',async()=>{
  const f=fixture({generate:async()=>{
    f.frame.text+='\nOne moment.';
    return {ok:true,text:'current'};
  }});
  f.start(true);await f.tick();await f.tick('Iwo, can you confirm?');
  assert.equal(f.cards().at(-1)?.text,'current');
});

for(const age of [-1000,120001]){
  test('Reject an observation outside the time window: '+age,async()=>{
    const f=fixture({now:()=>200000,reader:{capture:async()=>({...f.frame,capturedAt:200000-age})}});
    f.start(true);await f.tick();
    assert.equal(f.events.at(-1).reason,'read_error');
    assert.equal(f.charged,0);
  });
}

test('Offer acceptance with a newer verified question never starts a paid generation',async()=>{
  const f=offerFixture({fixture:{reader:{
    capture:async()=>({...f.frame,capturedAt:100000}),
    verify:async()=>({ok:true,text:f.frame.text+'\nWho owns the new issue?'})
  },now:()=>100000}});
  await f.tick();
  await f.tick('Iwo, can you confirm?');
  const [offer]=f.offers();
  assert.ok(offer);
  await f.auto.accept(offer.offerId);
  assert.equal(f.charged,0);
  assert.equal(f.rejected().at(-1).reason,'source_corrected');
});

for(const change of ["changed","lost","old","question"]){
  test("P0: discard in-flight reply on "+change,async()=>{
    let calls=0;
    const f=fixture({generate:async()=>{
      calls++;
      if(change==="changed")f.frame.meetingHint="meeting345";
      if(change==="lost")delete f.frame.meetingHint;
      if(change==="question")f.frame.text+="\nWho owns the new issue";
      if(change==="old")clock-=121000;
      return {ok:true,text:"previous client"};
    },now:()=>clock});
    let clock=70000;f.start(true);await f.tick();clock+=60000;await f.tick("Iwo, can you confirm?");
    assert.equal(calls,1);assert.equal(f.cards().length,0);
  });
}

for(const seconds of [30,60,180])for(const change of ["question","meeting"]){
  test("P0: source-only verification "+seconds+" must not charge after "+change,async()=>{
    const f=offerFixture({start:{seconds}});await f.tick();await f.tick("Iwo, can you confirm?");
    const [offer]=f.offers();assert.ok(offer);
    if(change==="question")f.frame.text+="\nWho owns the new issue";
    else f.frame.meetingHint="meeting345";
    await f.auto.accept(offer.offerId);
    assert.equal(f.charged,0);assert.equal(f.cards().length,0);
  });
}
