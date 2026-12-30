import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {applyRelease} from '../../scripts/p1-release.mjs';
import {autoConfident} from '../live/auto-suggestions.mjs';
import {analyzeHistory,dueBrief,faithful,historyAnswer,replyLanguage} from '../productivity/decision-history.mjs';
const scope={client:'A',project:'KSeF',today:'2026-12-30'};
const note=(text,d=1,client='A')=>({client,project:'KSeF',meetingDate:'2026-01-0'+d,
 url:'https://www.notion.so/'+String(d).repeat(32),chunks:[{text}],excerpt:text});
const report=(...notes)=>analyzeHistory({...scope,notes});
test('291 / 298: 10 histories with two changes, two clients, explicit citations',()=>{
 for(let i=1;i<=10;i++){
  const list=[3,1,2].map(d=>note('Ustalono budżet: '+d*i+' EUR',d));
  const result=report(...list,note('Ustalono budżet: 999 EUR',4,'B'));
  assert.equal(result.events.length,3);assert.equal(result.events[2].url,list[0].url);
  assert.equal(result.current.get('Budżet').value,3*i+' eur');
  assert.equal(historyAnswer('Iwo, jaki budżet?',list).sources[0].url,list[0].url);
  assert.equal(historyAnswer('Iwo, jaki budżet?',[...list,note('secret',1,'B')]),null);
 }
});
for(const f of ['termin','budżet','zakres','właściciel','kryteria odbioru','decyzja']){
 test('292 / 293 / 302: '+f,()=>{
  for(const v of ['A','B']){
   const base=note('Ustalono '+f+': 5');
   const p=note('Proponuję '+f+': '+v,2);
   assert.equal(report(base,p).current.get(f[0].toUpperCase()+f.slice(1)).value,'5');
   assert.equal(report(base,note('Zmieniono '+f+': '+v,2)).events.at(-1).kind,'zmiana');
   const r=report(base,note(f+': '+v,2));
   assert.equal(r.issues.length,1);assert.ok(r.summary.includes('B. Uzgodnić'));
   assert.ok(r.summary.includes(base.url)&&r.summary.includes(note('',2).url));
   assert.equal(report(base,note(f+': 5',2)).issues.length,0);
  }
 });
}
test('295: TZ, resume, removal, date-only, different start and duplicate checks',()=>{
 const shown=new Set(),now=Date.parse('2026-12-31T12:56:00Z');
 const e={...scope,pageId:'meeting',startAt:'2026-12-31T14:00:00+01:00'};
 assert.equal(dueBrief([e],now-120000,shown),undefined);
 assert.ok(dueBrief([e],now,shown));assert.ok(!dueBrief([e],now,shown));
 assert.ok(!dueBrief([],now,shown));assert.ok(!dueBrief([{...e,startAt:'2026-12-31'}],now,shown));
 assert.ok(dueBrief([{...e,startAt:'2026-12-31T13:01:00Z'}],now,shown));
 assert.ok(!dueBrief([e],now+400000,new Set()));
});
test('296 / 297 / 301 / 303: one task, repeated dates, two delays, closing and draft replay',()=>{
 const list=[1,2,2,3].map((d,i)=>note('Zadanie: poprawka | termin: 2026-03-0'+d,i+1));
 const r=report(...list);
 assert.equal(r.all.length,1);assert.equal(r.all[0].history.length,3);
 assert.equal(r.all[0].owner,'brak danych');assert.equal(r.escalations.length,1);
 assert.equal(report(...list.slice(0,3)).escalations.length,0);
 assert.equal(r.draft,report(...list).draft);assert.match(r.brief,/Zaległe: 1/);
 const closed=report(...list,note('Zadanie: poprawka | zamknięte',5));
 assert.match(closed.brief,/Zaległe: 0/);assert.match(report().brief,/Brak danych/);
});
test('299: six sourced checks and missing data',()=>{
 const transcript='Problem z płatnością\nWpływ na firmę\nWłaściciel Anna\nTermin jutro\nKryteria odbioru: test\nKolejny krok: poprawka';
 const r=analyzeHistory({transcript});assert.equal(r.checklist.filter(x=>x.evidence).length,6);
 assert.ok(report().checklist.every(x=>!x.evidence));
});
test('298: ten direct, ten group, ten addressed elsewhere',()=>{
 for(let i=1;i<=10;i++){
  const options={speaker:'Anna',selfNames:['Iwo'],participants:['Anna','Marek','Iwo']};
  const q='kiedy możesz wysłać ofertę numer '+i+'?';
  assert.ok(autoConfident('Iwo, '+q,options));
  assert.ok(!autoConfident('Marek, '+q,options));
  assert.ok(!autoConfident('Czy ktoś może wysłać ofertę numer '+i+'?',options));
 }
});
test('300: 15 statements and explicit override',()=>{
 for(const [lang,prefix] of [['pl','Nie przekraczamy'],['en','Do not exceed'],['fr','Ne pas dépasser']]){
  for(let i=1;i<=5;i++){
   const line=prefix+' '+i+' EUR';
   assert.equal(replyLanguage(line),lang);assert.equal(replyLanguage(line,'fr'),'fr');
   assert.ok(faithful(line,line));assert.ok(!faithful(line,line.replace('EUR','USD')));
   assert.ok(!faithful(line,'Limit '+i+' EUR'));assert.ok(!faithful(line,prefix+' 999 EUR'));
  }
 }
});
test('308 signed update: session, consent, corruption, failed startup and restored settings',async()=>{
 const {privateKey,key}=(()=>{const k=generateKeyPairSync('ed25519');return {...k,key:k.publicKey}})();
 const payload=Buffer.from(JSON.stringify({sequence:2,files:{'scripts/Install-DesktopP0.ps1':'Iw=='}}));
 let settings='previous',version=1;
 const opts={payload,key,signature:sign(null,payload,privateKey),current:1,active:()=>false,saveSettings:()=>settings,
 install:()=>{version=2;settings='changed'},probe:()=>false,rollback:()=>{version=1},restoreSettings:x=>{settings=x}};
 assert.equal((await applyRelease({...opts,active:()=>true})).status,'session_active');
 assert.equal((await applyRelease(opts)).status,'available');
 await assert.rejects(applyRelease({...opts,payload:Buffer.from('bad')}),/signature/);
 assert.equal((await applyRelease({...opts,approved:2})).status,'rolled_back');
 assert.equal(version,1);assert.equal(settings,'previous');
 assert.equal((await applyRelease({...opts,approved:2,probe:()=>true})).status,'updated');
});

test('291 / 295 / 296: mapped Notion date and multiline notes reach the project index',async()=>{
 const {normalizeNotionPageToNote}=await import('../notion/fireflies-note-parser.mjs');
 const {createNotionKnowledgeIndex}=await import('../notion/knowledge-index.mjs');
 const n=normalizeNotionPageToNote({page:{id:'44444444-4444-4444-8444-444444440011',
 last_edited_time:'2026-10-10T09:00:00Z',properties:{
 Name:{type:'title',title:[{plain_text:'Test'}]},
 Date:{type:'date',date:{start:'2026-10-10T10:00:00Z'}},
 Client:{type:'select',select:{name:'A'}},Project:{type:'rich_text',rich_text:[{plain_text:'KSeF'}]}
 }},blocksOrMarkdown:'Ustalono termin: 2026-10-11\nZadanie: test | termin: 2026-10-11',sourceConfig:{id:'abc'}});
 const index=createNotionKnowledgeIndex();index.applySync({notes:[n]});
 const notes=index.projectNotes('A','KSeF');
 assert.equal(notes.length,1);assert.equal(notes[0].startAt,'2026-10-10T10:00:00Z');
 assert.equal(report(...notes).all.length,1);assert.equal(report(...notes).events.length,1);
 assert.deepEqual(index.projectNotes('B','KSeF'),[]);
});
