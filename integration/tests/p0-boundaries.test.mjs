import test from 'node:test';
import assert from 'node:assert/strict';
import {createMeetingIdentityResolver} from '../capture/meeting-identity.mjs';
import {createMeetingMemory} from '../live/meeting-memory.mjs';
import {isNearlyIdenticalAutoContext as same} from '../live/auto-context-similarity.mjs';

const intro = 'Dzień dobry wszystkim.';
const a = intro + '\nUstalono kod ALFA731.';
const b = intro + '\nJaki jest termin projektu Beta?';
const capture = (sourceId,text,nowMs=61000) => ({sourceId,text,nowMs});

test('FF-196 X1: no previous customer in transcript, digest or AI summary after source change',()=>{
  const r=createMeetingIdentityResolver(), mem=createMeetingMemory();
  const first=r.resolve(capture('A',a,1000));
  mem.ingestCapture({...first,text:a});
  mem.setAiDigest('ALFA731');
  const next=r.resolve(capture('B',b));
  mem.ingestCapture({...next,text:b});
  assert.doesNotMatch(mem.getFullTranscript(),/ALFA731/);
  for(const recentText of [b,b.split('\n')[1]]) {
    assert.doesNotMatch(mem.buildMemoryDigest({recentText}).digestText,/ALFA731/);
  }
  assert.notEqual(first.meetingId,next.meetingId);
});

test('FF-196 X5: operator can explicitly confirm a sliding window, without duplicating text',()=>{
  const r=createMeetingIdentityResolver(), mem=createMeetingMemory();
  const first=r.resolve(capture('A',a,1000));
  mem.ingestCapture({...first,text:a});
  const update=capture('A','Kiedy rozpocznie się odbiór testowy?');
  const next=r.resolve({...update,confirmedContinuation:true});
  for(let i=0;i<2;i++) mem.ingestCapture({...next,text:update.text});
  assert.equal(mem.getFullTranscript(),a+'\n'+update.text);
  assert.equal(first.meetingId,next.meetingId);
});

for (const [left,right] of [
  ['+5','-5'],['+5','−5'],['włączamy','wyłączamy'],['5','6'],['akceptujemy','nie akceptujemy'],
  ['12 grudnia','13 grudnia'],['10:30','11:30'],['increase','decrease'],['A?','A.']
]) test('FF-199 distinct meaning: '+left+' / '+right,()=>{
  const sentence=x=>'Czy podczas jutrzejszego wdrożenia na produkcji '+x+' kontrolę faktur dla obu oddziałów?';
  assert.equal(same(sentence(left),sentence(right)),false);
});

import {createDesktopRequests} from '../capture/desktop-requests.mjs';
import {DesktopSession} from '../live/desktop-session.mjs';
import {ManualHintService} from '../live/manual-hint-service.mjs';

function exercise() {
  let index=0, frame;
  const mem=createMeetingMemory(), session=new DesktopSession();
  const inputs=[], events=[], pins=[], buckets=[];
  const service=new ManualHintService({session,enabled:true,cooldownMs:0,maxRequests:90,
    budgetGuard:{reserve({meetingId}) { buckets.push(meetingId); return {ok:true,reservationId:'test'}; },settle(){return true;}},
    generate:async input=>{inputs.push(input); return 'synthetic '+input.context;}
  });
  const reader={capture:async({onCaptured})=>{onCaptured?.(frame);return frame;},
    verify:async({sourceId})=>({ok:frame.sourceId===sourceId})};
  const decisions={boundary:'new',preview:'approve'};
  const desktop=createDesktopRequests({reader,session,service,confirmBoundaries:true,meetingMemory:mem,now:()=>61000,
    notionService:{setPinnedClient:pin=>pins.push(pin)},emit:e=>{
      events.push(e);
      if(e.type==='desktop.boundary') desktop.decideBoundary(e.boundaryId,decisions.boundary);
      if(e.type==='desktop.preview') desktop.decide(e.approvalId,decisions.preview);
    }});
  const run=async (sourceId,text,options={})=>{
    frame={ok:true,sourceId,text,capturedAt:61000};
    await desktop.run('summarize',(++index).toString(16).padStart(32,'0'),{useNotion:false,...options});
    return events.at(-1);
  };
  return {mem,events,inputs,pins,buckets,run,desktop,decisions};
}

for(const fast of [true,false])test('FF-196 refresh previews ambiguous text locally, fast='+fast,async()=>{
  const {run,events,inputs,pins,buckets}=exercise();
  await run('source0',a);
  const count=events.length;
  await run('source1',b,{refresh:true,fast});
  const result=events.slice(count);
  assert.equal(result.some(e=>e.type==='desktop.boundary'||e.type==='desktop.preview'),false);
  assert.equal(result.find(e=>e.type==='desktop.localFragment')?.context,b);
  assert.equal(inputs.length,1);assert.equal(pins.length,0);assert.equal(buckets.length,1);
  await run('source1',b,{fast});
  assert.ok(events.some(e=>e.type==='desktop.boundary'));
  assert.equal(inputs.length,2);
});
test('FF-196: 20 synthetic A/B transitions, no foreign RAM, prepared model data, prior card or budget bucket',async()=>{
  const {run,events,inputs,mem,buckets,pins}=exercise();
  await run('source0',a);
  for(let i=1;i<=20;i++) {
    const input=i%2 ? b : a;
    const foreign=i%2 ? /ALFA731/ : /Beta/;
    const end=await run('source'+i,input,{fast:true});
    assert.equal(end.type,'hint.ready');
    assert.equal(inputs.length,i+1);
    assert.doesNotMatch(JSON.stringify(inputs.at(-1)),foreign);
    assert.doesNotMatch(mem.getFullTranscript(),foreign);
    assert.doesNotMatch(mem.buildMemoryDigest({recentText:input.split('\n')[1]}).digestText,foreign);
    assert.doesNotMatch(JSON.stringify(end),foreign);
    assert.notEqual(buckets[i-1],buckets[i]);
    assert.equal(pins.at(-1),'');
  }
  assert.equal(events.filter(e=>e.type==='desktop.newMeeting').length,20);
  assert.equal(events.filter(e=>e.type==='desktop.preview').length,21);
});

test('FF-196: cancellation quarantines memory, background jobs cannot decide, continuation does not consent to transmission',async()=>{
  const {run,mem,inputs,decisions,desktop}=exercise();
  await run('a',a);
  const c='Nowe pytanie o zakres?';
  assert.equal((await run('a',c,{automatic:true,fast:true})).code,'source_unconfirmed');
  assert.equal((await desktop.refreshMemorySilently()).skipped,'source_unconfirmed');
  decisions.boundary='cancel';
  assert.equal((await run('a',c)).code,'cancelled');
  assert.equal(mem.getFullTranscript(),a);
  decisions.boundary='continue';
  decisions.preview='deny';
  assert.equal((await run('a',c,{fast:true})).code,'privacy_denied');
  assert.equal(inputs.length,1);
  decisions.preview='approve';
  assert.equal((await run('a',c)).type,'hint.ready');
  assert.equal(mem.getFullTranscript(),a+'\n'+c);
  assert.doesNotMatch(JSON.stringify(inputs.at(-1)),/ALFA731/);
  desktop.resetMemory();
  assert.equal(mem.getFullTranscript(),'');
  await desktop.followup('f'.repeat(32),{adHocInstruction:'Kontynuuj'});
  assert.equal(inputs.length,2);
});

import {acceptsTechnicalCommand} from '../live/technical-profile.mjs';
test('FF-197: deny extra operations even when UI state is stale',()=>{
  const id='a'.repeat(32);
  for(const cmd of ['notion-sync','notion-write '+id+' AAAA','prewarm','memory-refresh',
    'emotion optin '+id,'external '+id+' abc fast AAAA','wrapup '+id+' AAAA','hint suggest-questions '+id+' auto',
    'hint answer-short '+id+' fast','adhoc '+id+' preview +notion AAAA','adhoc '+id+' followup AAAA',
    'rerun summarize '+id,'compare-preview '+id+' invalid','cancel\nnotion-sync']) assert.equal(acceptsTechnicalCommand(cmd),false,cmd);
  for(const cmd of ['cancel','stop','memory-reset','hint answer-short '+id,'adhoc '+id+' preview AAAA',
    'decide aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa approve 1:3','boundary aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa new',
    'compare-preview '+id+' aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'])
    assert.equal(acceptsTechnicalCommand(cmd),true,cmd);
});

test('FF-196: reusing the same UIA ID and greeting cannot join two independent recordings',()=>{
  const r=createMeetingIdentityResolver();
  const first=r.resolve(capture('same',a,1000));
  const next=r.resolve(capture('same',b));
  assert.notEqual(first.meetingId,next.meetingId);
});

test('FF-197: late conflicting capture invalidates an early approved preview before dispatch',async()=>{
  const events=[];
  const frame={ok:true,sourceId:'A',text:a,capturedAt:1000};
  const desktop=createDesktopRequests({session:new DesktopSession(),service:{request(){assert.fail('dispatch');}},
    reader:{capture:async({onCaptured})=>{onCaptured(frame);return {...frame,sourceId:'B',text:b};}},
    now:()=>1000,emit:e=>{events.push(e);if(e.type==='desktop.preview') desktop.decide(e.approvalId,'approve');}});
  await desktop.run('summarize','9'.repeat(32));
  assert.equal(events.at(-1).code,'stale_context');
});

test('FF-197: block changed knowledge before budget reservation and generation',async()=>{
  const session=new DesktopSession(),events=[];
  let version=1,requests=0;
  const notionService={getIndexVersion:()=>version,resolveContextForPrompt:async()=>({
    ok:true,indexVersion:version,status:'ready',resolvedClient:'A',snippets:[],conflicts:[],promptContextText:'fiction'
  })};
  const service=new ManualHintService({session,notionService,enabled:true,generate:async()=>{requests++;return 'bad';}});
  const desktop=createDesktopRequests({session,service,notionService,
    reader:{capture:async()=>({ok:true,sourceId:'A',text:a,capturedAt:1000}),verify:async()=>({ok:true})},
    now:()=>1000,emit:e=>{events.push(e);if(e.type==='desktop.preview'){version++;desktop.decide(e.approvalId,'approve');}}});
  await desktop.run('summarize','7'.repeat(32),{useNotion:true});
  assert.equal(events.at(-1).code,'stale_notion_index');
  assert.equal(requests,0);
});

import {createNotionService} from '../notion/notion-service.mjs';
test('FF-180: changing the pinned client invalidates approval even if the pin is restored',async()=>{
  const notionService=createNotionService({demo:true});
  notionService.setPinnedClient('Klient Alfa');
  const session=new DesktopSession();
  let requests=0;
  const service=new ManualHintService({session,notionService,enabled:true,generate:async()=>{requests++;return 'bad';}});
  const events=[];
  const desktop=createDesktopRequests({session,service,notionService,demo:true,
    reader:{capture:async()=>({ok:true,sourceId:'A',text:'Klient Alfa. Omówmy SLA.',capturedAt:1000})},
    now:()=>1000,emit:e=>{events.push(e);if(e.type==='desktop.preview'){
      notionService.setPinnedClient('Klient Beta');
      notionService.setPinnedClient('Klient Alfa');
      desktop.decide(e.approvalId,'approve');
    }}});
  await desktop.run('summarize','8'.repeat(32),{useNotion:true});
  assert.equal(events.at(-1).code,'stale_notion_index');
  assert.equal(requests,0);
});
