import {extractCommitments} from './commitment-tracker.mjs';
import {isSafeNotionUrl} from '../notion/notion-privacy.mjs';
const clean=x=>String(x??'').replace(/[\x00-\x1f]/g,' ').trim().slice(0,350);
const fields=[
 ['Termin',/termin|deadline|échéance|date limite/i],['Budżet',/budżet|budget/i],
 ['Zakres',/zakres|scope|périmètre/i],['Właściciel',/właściciel|owner|responsable/i],
 ['Kryteria odbioru',/kryteria odbioru|acceptance criteria|critères de réception/i],
 ['Decyzja',/decyzja|decision|décision/i]
];
const checks=[['Problem',/problem|incydent|awaria|błąd/i],['Wpływ',/wpływ|impact|skutek/i],
 ['Właściciel',fields[3][1]],['Termin',fields[0][1]],['Odbiór',fields[4][1]],['Kolejny krok',/kolejny krok|następny krok|next step|prochaine étape/i]];
const dateOf=t=>{
 const m=t.match(/\b(\d{4})-(\d\d)-(\d\d)\b/)||t.replace(/(\d\d)\.(\d\d)\.(\d{4})/,'$3-$2-$1').match(/(\d{4})-(\d\d)-(\d\d)/);
 if(!m)return '';
 const iso=m.slice(1).join('-');
 return Number.isFinite(Date.parse(iso))&&new Date(iso).toISOString().startsWith(iso)?iso:'';
};
const proposed=t=>/nie potwierdz|nie zmieniono|nie uzgodn|not approved|non confirmé|\?|propon|propos|może|suggest|rozważ|nie zatwierdz|nie ustal/i.test(t);
const confirmed=t=>/uzgodn|ustalono|zatwierdzono|potwierdzono|zmieniono|agreed|approved|confirmé|validé/i.test(t)&&!proposed(t);
export function analyzeHistory({notes=[],client,project,transcript='',today=new Date().toISOString().slice(0,10)}={}){
 const lines=transcript.split(/\r?\n/).map(clean).filter(Boolean);
 const checklist=checks.map(([name,re])=>({name,evidence:lines.find(t=>re.test(t)&&!proposed(t)&&!/brak|nieznan|do ustalenia/i.test(t))||''}));
 const events=[],issues=[],current=new Map(),tasks=new Map(),risks=new Set(),seen=new Set();
 const scoped=notes.filter(n=>client&&project&&n.client===client&&n.project===project&&dateOf(n.meetingDate||'')&&n.meetingDate.slice(0,10)<=today&&!n.startAtFuture)
   .sort((a,b)=>a.meetingDate.localeCompare(b.meetingDate));
 function consume(raw,n){
  const text=clean(raw);
  if(!text)return;
  const item={text,date:n?.meetingDate||today,url:n&&isSafeNotionUrl(n.url)?n.url:''};
  const key=JSON.stringify(item);
  if(seen.has(key))return;
  seen.add(key);
  if(/ryzyko|risk|risque/i.test(text)&&!/zamknięt|closed|résolu/i.test(text))risks.add(text);
  // One line per task. The first field is a stable task key within this project.
  const task=text.match(/^(?:zadanie|task|tâche)\s*:\s*([^|;]+)/i);
  if(task&&!proposed(text)){
   const id=task[1].trim().toLowerCase();
   const prior=tasks.get(id);
   const due=dateOf(text);
   const owner=text.match(/(?:właściciel|owner|responsable)\s*:\s*([^|;]+)/i)?.[1]?.trim();
   const history=prior?.history||[];
   if(due&&due!==history.at(-1)?.due)history.push({...item,due});
   const closed=/zamknięte|zrobione|\bdone\b|\bclosed\b|terminée/i.test(text);
   tasks.set(id,{name:task[1].trim(),owner:owner||prior?.owner||'brak danych',history,closed,
    due:due||prior?.due||'',change:prior?(prior.text===text?prior.change:'zmienione'):'nowe',...item});
   return;
  }
  if(!proposed(text)&&/zrobię|przygotuję|dostarczę|zobowiąz|will deliver|je vais/i.test(text)){
   const extracted=extractCommitments({transcriptText:text,client,project,todayIso:item.date});
   for(const action of extracted)if(action.task)consume('Zadanie: '+action.task.replace(/[|;]/g,' ')+' | właściciel: '+(action.owner||'brak danych')+' | termin: '+(action.deadline||''),n);
  }
  const field=fields.filter(([,re])=>re.test(text)).sort((a,b)=>text.search(a[1])-text.search(b[1]))[0];
  if(!field)return;
  const [name,re]=field;
  const value=(name==='Termin'&&dateOf(text))||text.split(re).at(-1).replace(/^[\s:=–-]+/,'').toLowerCase();
  if(!value)return;
  const prev=current.get(name);
  const kind=proposed(text)?'propozycja':confirmed(text)?(prev&&prev.value!==value?'zmiana':'ustalenie'):'niepotwierdzone';
  const event={...item,name,value,kind};
  if(prev&&prev.value!==value&&kind==='niepotwierdzone')issues.push({before:prev,after:event});
  if(confirmed(text))current.set(name,event);
  events.push(event);
 }
 for(const n of scoped)for(const c of n.chunks||[])for(const line of c.text.split(/\r?\n/))consume(line,n);
 for(const line of lines)consume(line,null);
 const all=[...tasks.values()],open=all.filter(t=>!t.closed);
 const overdue=open.filter(t=>t.due&&t.due<today);
 const escalations=open.filter(t=>t.history.filter((x,i,a)=>i&&x.due>a[i-1].due).length>=2);
 const questions=[...escalations.map(t=>'Jaki jest plan naprawczy dla '+t.name+'?'),
 ...overdue.map(t=>'Kiedy domkniemy '+t.name+'?'),...issues.map(i=>'Czy formalnie zmieniono ustalenie „'+i.before.name+'”?'),
 ...checklist.filter(c=>!c.evidence).map(c=>'Co ustalamy w obszarze „'+c.name+'”?')].slice(0,3);
 const ref=e=>e.date+' · '+e.text+' · '+(e.url||'bez linku — do potwierdzenia');
 const brief=[scoped.length?'Notatki projektu: '+scoped.length:'Brak danych historycznych',
 'Zaległe: '+overdue.length+' · Ryzyka do sprawdzenia: '+risks.size+' · Rozbieżności: '+issues.length,
 ...(scoped.length||lines.length?questions:[]),...scoped.slice(-3).map(n=>n.meetingDate+' '+(isSafeNotionUrl(n.url)?n.url:'brak źródła'))].join('\n');
 const cards=issues.slice(-5).map(({before,after})=>[before.url&&after.url?'Możliwa sprzeczność':'Niepełne źródła',ref(before),ref(after),'Czy formalnie zmieniono ustalenie?',
 'A. Utrzymać poprzednie ustalenie do wyjaśnienia.','B. Uzgodnić zmianę po ocenie wpływu.','Kto zatwierdza warunki zmiany?'].join('\n'));
 const draft=['Szkic do weryfikacji','Decyzje',...[...current.values()].map(ref),'Propozycje',
 ...events.filter(e=>e.kind==='propozycja').slice(-10).map(ref),'Zadania',
 ...all.map(t=>[t.closed?'zamknięte':t.change,t.name,t.owner,t.due||'brak danych'].join(' · ')),
 'Do wyjaśnienia',...questions].join('\n');
 const summary=[brief,...cards,...escalations.map(t=>t.name+' — '+t.history.map(h=>h.due).join(' → ')),
 'Historia decyzji',...events.slice(-15).map(e=>e.kind+' · '+ref(e)),draft].join('\n');
 return {checklist,summary:summary.slice(0,12000),brief,events,issues,all,escalations,draft,current};
}

export function dueBrief(events,now,shown){
 for(const e of events){
  if(!/T\d\d:\d\d.*(?:Z|[+-]\d\d:\d\d)$/.test(e.startAt||''))continue;
  const left=Date.parse(e.startAt)-now;
  const key=JSON.stringify([e.client,e.project,e.pageId,Date.parse(e.startAt)]);
  if(left>0&&left<=300000&&!shown.has(key)){shown.add(key);return e}
 }
}

export function replyLanguage(line,explicit){
 if(['pl','en','fr'].includes(explicit))return explicit;
 if(/(?<!\p{L})(?:termin|realizacji|pi[aą]tku|płatności|kwota|faktura|faktury|proszę|ile|możemy)(?!\p{L})/iu.test(line))return 'pl';
 if(/\b(czy|kiedy|jaki|kto|ile|dlaczego|proszę|potwierdzisz|terminu|płatności)\b/iu.test(line))return 'pl';
 if(/\b(quelle?|qui|est|comment|nous|pouvez|quand|pourquoi|prix|sera|vous|pas|merci|confirmer|peux|pourrais|combien|facture|paiement)\b|échéance|délai/i.test(line))return 'fr';
 if(/\b(what|how|who|where|why|when|please|can|will|the|not|is|do (?=we|you|they|i)|could|confirm|should|don't)\b/i.test(line))return 'en';
 return 'pl';
}
// A day number alone cannot distinguish "12 maja" from "12 czerwca".
const months=[
 'stycznia january janvier','lutego february février','marca march mars',
 'kwietnia april avril','maja may mai','czerwca june juin','lipca july juillet',
 'sierpnia august août','września september septembre','października october octobre',
 'listopada november novembre','grudnia december décembre'
];
const monthIds=new Map(months.flatMap((names,i)=>names.split(' ').map(name=>[name,i+1])));
const names=[...monthIds.keys()].join('|');
const day='(0?[1-9]|[12]\\d|3[01])';
const writtenDate=new RegExp('(?<![\\p{L}\\d])(?:'+day+'\\s+('+names+')|('+names+')\\s+'+day+')(?![\\p{L}\\d])','giu');
function dateKeys(text){
 return Array.from(String(text).matchAll(writtenDate),m=>
  Number(m[1]||m[4])+'-'+monthIds.get((m[2]||m[3]).toLowerCase()));
}
// Bind each amount to its adjacent unit and accounting role in a single source.
function moneyKeys(value){
 const t=String(value).toLowerCase().replace(/\[n\d+\]/g,'').replace(/(?<=\d)[ \u00a0](?=\d{3}\b)/g,'');
 const unit='(?:pln|eur|usd|gbp|zł|€|\\$|£|%)';
 const number='[+-]?\\d+(?:[.,]\\d+)*';
 const pair=new RegExp('('+unit+')\\s*('+number+')|('+number+')\\s*('+unit+')','giu');
 const label=/(?:^|\s)(netto|brutto|net|gross|ht|ttc|vat|tva)\s*[:=]?\s*$/iu;
 const keys=[];
 // Also bind labels when the speaker omits the unit or states it only once.
 for(const m of t.matchAll(/\b(netto|brutto|net|gross|ht|ttc|vat|tva)\s*[:=]?\s*([+-]?\d+(?:[.,]\d+)*)/giu)){
   const kind=({netto:'net',ht:'net',brutto:'gross',ttc:'gross',tva:'vat'})[m[1]]??m[1];
   keys.push([kind,m[2],''].join('|'));
 }
 for(const m of t.matchAll(pair)){
   const before=t.slice(0,m.index),after=t.slice(m.index+m[0].length);
   const role=before.match(label)?.[1]??after.match(/^\s+(netto|brutto|net|gross|ht|ttc|vat|tva)\b(?!\s*[:=]?\s*\d)/iu)?.[1]??'';
   const kind=({netto:'net',ht:'net',brutto:'gross',ttc:'gross',tva:'vat'})[role]??role;
   if(kind)keys.push([kind,m[2]??m[3],''].join('|'));
   keys.push([kind,m[2]??m[3],m[1]??m[4]].join('|'));
 }
 return keys;
}
export function faithful(question,answer,sources=[]){
 const facts=t=>String(t).replace(/\[N\d+\]/g,'').match(/[+-]?\d+(?:[.,:/-]\d+)*%?|\b(?:PLN|EUR|USD|GBP)\b|zł|€|\$/gi)||[];
 const context=[question,...sources.map(s=>s.excerpt)];
 const money=moneyKeys(answer);
 if(money.length&&!context.some(t=>{
   const known=new Set(moneyKeys(t));
   return money.every(key=>known.has(key)||key.startsWith('|')&&[...known].some(k=>k.endsWith(key)));
 }))return false;
 const dates=new Set(context.flatMap(dateKeys));
 if(dateKeys(answer).some(d=>!dates.has(d)))return false;
 const allowed=new Set(context.flatMap(facts));
 if(facts(answer).some(f=>!allowed.has(f)))return false;
 const negative=t=>/\b(nie|not|no|never|pas|aucun|sans|nigdy)\b|\bn['’]|n['’]t/i.test(t);
 if(negative(question)!==negative(answer))return false;
 if(negative(question)){
   // Mixed decisions must preserve the negated clause, not just one "not".
   const clauses=t=>String(t).toLowerCase().split(/[;!?\n]|[.,](?!\d)|\s+(?:ale|but|mais|oraz|and|et)\s+/iu)
     .map(c=>c.trim().replace(/\s+/g,' ')).filter(Boolean);
   const original=clauses(question),reply=clauses(answer);
   if(original.length>1||reply.length>1){
     const known=new Set(original.filter(negative));
     if(reply.filter(negative).some(c=>!known.has(c))||reply.some(c=>!negative(c)&&!original.includes(c)))return false;
   }
 }
 return true;
}
export function historyAnswer(question,snippets){
 const field=fields.find(([,re])=>re.test(question));
 if(!field||!question.includes('?')||!snippets.length)return null;
 const {client,project}=snippets[0];
 if(!client||!project||snippets.some(s=>s.project!==project||s.client!==client))return null;
 const notes=snippets.map(s=>({...s,chunks:[{text:s.excerpt}]}));
 const review=analyzeHistory({notes,client,project});
 const item=review.current.get(field[0]);
 if(!item?.url||review.issues.some(x=>x.before.name===field[0]))return null;
 return {text:item.text+' ('+item.date+')',sources:[snippets.find(s=>s.url===item.url)]};
}
