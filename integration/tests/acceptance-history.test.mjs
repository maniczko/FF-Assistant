import {test} from 'node:test';
import assert from 'node:assert/strict';
import {analyzeHistory,faithful,replyLanguage} from '../productivity/decision-history.mjs';

for(const [lang,prefix,month,changed] of [
 ['pl','Nie przekraczamy','maja','czerwca'],
 ['en','Do not exceed','May','June'],
 ['fr','Ne pas dépasser','mai','juin']
]){
 for(let i=1;i<=5;i++)test('FF-300 '+lang+' date and amount '+i,()=>{
  const text=prefix+' '+(200+i)+' EUR, '+i+' '+month+' 2027, 2027-05-10';
  assert.equal(replyLanguage(text),lang);
  assert.equal(replyLanguage(text,lang==='fr'?'en':'fr'),lang==='fr'?'en':'fr');
  assert.ok(faithful(text,text));
  for(const other of [text.replace(month,changed),text.replace('05-10','06-10'),
   text.replace('EUR','USD'),text.replace(String(200+i),'999'),text.replace(prefix,'')]){
   assert.equal(faithful(text,other),false,other);
  }
 });
}
test('FF-293 FF-302: incomplete sources, neutral question and withdrawal',()=>{
 const r=analyzeHistory({transcript:'Ustalono termin: 2027-05-10\nTermin: 2027-06-10'});
 assert.match(r.summary,/Niepełne źródła/);
 assert.match(r.summary,/Czy formalnie zmieniono ustalenie/);
 assert.match(r.summary,/Kto zatwierdza warunki zmiany/);
 assert.equal(analyzeHistory({transcript:'Ustalono termin: 2027-05-10\nTermin: 2027-05-10'}).issues.length,0);
});
test('FF-296 FF-301: missing values, repetitions and recovery question',()=>{
 const task='Zadanie: poprawka';
 assert.match(analyzeHistory({transcript:task}).draft,/brak danych.*brak danych/);
 const transcript=[1,2,2,3].map(d=>task+' | termin: 2027-05-0'+d).join('\n');
 const r=analyzeHistory({transcript});
 assert.match(r.summary,/Jaki jest plan naprawczy dla poprawka/);
 assert.match(r.summary,/2027-05-01 → 2027-05-02 → 2027-05-03/);
});
test('FF-300: month first, natural English and French dates, cited context',()=>{
 assert.ok(faithful('May 12, 2027','12 mai 2027'));
 assert.ok(!faithful('May 12, 2027','June 12, 2027'));
 assert.ok(faithful('Termin?', '12 września', [{excerpt:'Ustalono 12 septembre'}]));
 assert.ok(!faithful('Termin?', '12 października', [{excerpt:'Ustalono 12 septembre'}]));
 assert.ok(faithful('How may I help?', 'You may help.'));
});
import {createCommitmentRegistry,extractCommitments} from '../productivity/commitment-tracker.mjs';

test('FF-189: pending changes, rejection and export are scoped to one client',()=>{
 const reg=createCommitmentRegistry();
 const items=(client,d)=>extractCommitments({client,project:'Pilot',userSpeaker:'Iwo',
  sourceUrl:'https://www.notion.so/'+(client==='Alpha'?'a':'b').repeat(32),
  transcriptText:'Anna: Przygotuję raport do 2027-12-'+d+'.'});
 for(const client of ['Alpha','Beta']){
  assert.equal(reg.ingest(items(client,10)).added,1);
  assert.equal(reg.ingest(items(client,10)).added,0);
  assert.equal(reg.ingest(items(client,15)).deadlineProposals,1);
 }
 assert.equal(reg.query({client:'Gamma'}).pendingDeadlineChanges.length,0);
 const a=reg.query({client:'Alpha',view:'to_confirm'});
 assert.equal(a.pendingDeadlineChanges.length,1);
 assert.equal(a.pendingDeadlineChanges[0].commitmentId,a.items[0].id);
 const refusal=reg.confirmDeadlineChange(a.items[0].id,false);
 assert.equal(refusal.accepted,false);
 assert.equal(refusal.item.deadline,'2027-12-10');
 assert.equal(reg.query({client:'Alpha'}).pendingDeadlineChanges.length,0);
 assert.equal(reg.query({client:'Beta'}).pendingDeadlineChanges.length,1);
 const draft=reg.buildNotionExportMarkdown({client:'Alpha'});
 assert.ok(draft.requiresUserApproval);
 assert.ok(draft.contentMarkdown.includes('a'.repeat(32)));
 assert.ok(!draft.contentMarkdown.includes('b'.repeat(32)));
});
test('FF-297: switching projects clears prior brief and links, max three questions',()=>{
 const notes=[{client:'Alpha',project:'Pilot',meetingDate:'2026-03-01',
 url:'https://www.notion.so/'+'a'.repeat(32),chunks:[{text:'Zadanie: alfa | termin: 2026-03-03\nRyzyko: brak finansowania'}]}];
 const brief=client=>analyzeHistory({notes,client,project:'Pilot',today:'2026-03-10'}).brief;
 assert.match(brief('Alpha'),/Zaległe: 1.*Ryzyka do sprawdzenia: 1/);
 assert.equal(brief('Alpha').match(/\?/g).length,3);
 assert.ok(brief('Alpha').includes(notes[0].url));
 assert.match(brief('Beta'),/Brak danych/);
 assert.ok(!brief('Beta').includes(notes[0].url));
});
test('FF-303: reproducible draft with separate proposal and decisions, changed and new tasks',()=>{
 const transcript=['Ustalono budżet: 100 EUR','Proponuję budżet: 300 EUR',
 'Zadanie: faktura | termin: 2027-01-05','Zadanie: faktura | termin: 2027-01-06','Zadanie: akceptacja'].join('\n');
 const {draft}=analyzeHistory({transcript});
 assert.match(draft,/Decyzje\n[^\n]*100 EUR[^\n]*\nPropozycje\n[^\n]*300 EUR/);
 assert.match(draft,/zmienione.*faktura.*2027-01-06/);
 assert.match(draft,/nowe.*akceptacja/);
 assert.equal(draft,analyzeHistory({transcript}).draft);
 assert.equal(draft.match(/faktura/g).length,1);
});
