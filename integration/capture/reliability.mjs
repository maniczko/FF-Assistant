import {mkdirSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {percentile} from './p0-health.mjs';

const codes=new Set(('capture_timeout capture_unavailable source_changed source_unconfirmed no_active_recording fireflies_hung fireflies_not_running restore_unconfirmed fireflies_layout_changed clipboard_not_restored focus_not_restored ai_timeout ai_unavailable ai_rate_limited network_error timeout api_timeout openai_timeout provider_error rate_limited connection_error stream_interrupted notion_unauthorized worker_restart repair other').split(' '));
const fields=['completed','failed','retried','recovered','cancelled','peakMB','longestGapMs'];
const blank=()=>Object.fromEntries(fields.map(k=>[k,0]));
const bounded=n=>Number.isSafeInteger(n)&&n>=0?n:0;
export function createReliability({dir,now=Date.now,rss=()=>process.memoryUsage().rss}={}){
 const days={},incidents=[],first=[],ram=[],session=blank();
 const path=dir&&join(dir,'reliability.json');
 const day=()=>new Date(now()).toISOString().slice(0,10);
 let state='idle',job,started,last,dirty=false;
 function prune(){
  const cutoff=new Date(now()-6*86400000).toISOString().slice(0,10);
  for(const key of Object.keys(days))if(key<cutoff||key>day())delete days[key];
  while(incidents.length&&(incidents.length>200||incidents[0].at<now()-604800000))incidents.shift();
 }
 if(path)try{
  const saved=JSON.parse(readFileSync(path,'utf8'));
  for(const [k,row] of Object.entries(saved.days||{}))if(/^\d{4}-\d\d-\d\d$/.test(k))
   days[k]=Object.fromEntries(fields.map(f=>[f,bounded(row[f])]));
  for(const r of saved.incidents.slice(-200))if(codes.has(r.code)&&bounded(r.at)&&r.at<=now())incidents.push({at:r.at,code:r.code});
  prune();
 }catch{}
 function count(k,value){
  dirty=true;
  const row=days[day()]??=blank();
  for(const x of [row,session])x[k]=value===undefined?x[k]+1:Math.max(x[k],bounded(value));
 }
 function incident(code){
  incidents.push({at:now(),code:codes.has(code)?code:'other'});dirty=true;prune();
 }
 let operation;
 const signals=new Map();
 function mark(key,value){signals.set(key,{value,at:now()})}
 function components(){
  return Object.fromEntries(['process','reader','ui','api','notion'].map(key=>{
   const signal=signals.get(key);
   const age=signal?Math.max(0,now()-signal.at):null;
   return [key,!signal?'unknown':age>(key==='ui'||key==='process'?75000:300000)?'stale':signal.value];
  }));
 }
 function begin(id){operation=id;state='preparing';job=last=null}
 function end(id){
  if(id!==operation)return;
  operation=job=last=null;state='idle';
 }
 function sample(){
  mark('process','ok');
  const mb=Math.round(rss()/1048576);
  count('peakMB',mb);
  ram.push(mb);if(ram.length>1440)ram.shift();
 }
 function snapshot(){
  prune();
  const baseline=ram.length>=20?percentile(ram.slice(5,15),.5):null;
  const recent=percentile(ram.slice(-5),.5);
  return {state,components:components(),session:{...session},days:structuredClone(days),incidents:structuredClone(incidents),
   firstTextP50:percentile(first,.5),firstTextP95:percentile(first,.95),
   ramMB:recent,growthPct:baseline?Math.round((recent/baseline-1)*1000)/10:null};
 }
 function save(){
  if(!path||!dirty)return;
  try{
   prune();mkdirSync(dir,{recursive:true});
   const tmp=path+'.'+process.pid+'.tmp';
   writeFileSync(tmp,JSON.stringify({days,incidents}),{mode:0o600});renameSync(tmp,path);dirty=false;
  }catch{return false}
  return true;
 }
 function observe(e){
  const t=now();
  if(e.type==='health.sample')mark('ui','ok');
  if(['notion.connection','notion.discovered','notion.written','notion.write_schema','notion.sync'].includes(e.type)&&typeof e.ok==='boolean')mark('notion',e.ok?'ok':'error');
  if(e.type==='desktop.passive')mark('reader',e.state==='ready'?'ok':e.state==='hung'?'hung':'unknown');
  if(e.operationId&&e.operationId!==operation)return;
  if(operation&&!e.operationId)return;
  if(job&&e.jobId&&job!==e.jobId)return;
  if(e.type==='desktop.skipped'){end(operation);return}
  if(!job&&['desktop.preview','desktop.boundary'].includes(e.type))state='approval';
  if(!job&&e.type==='desktop.stage')state='reading';
  if(e.type==='hint.started'&&job)return;
  if(e.type==='hint.started')mark('api','pending');
  if(e.type==='hint.started'){job=e.jobId;started=t;last=null;state='generating'}
  if(e.type==='hint.delta'&&job&&job===e.jobId){
   if(last==null){first.push(Math.max(0,t-started));if(first.length>200)first.shift()}
   else count('longestGapMs',t-last);
   mark('api','ok');last=t;state='streaming';
  }
  if(!job&&e.type==='desktop.captured')state='captured';
  if(['desktop.error','hint.error','hint.ready'].includes(e.type)){
   if(!job&&e.jobId&&e.type!=='desktop.error')return;
   if(e.type==='hint.ready')mark('api','ok');
   else if(e.code==='cancelled'&&job)mark('api','unknown');
   else if(/^(ai_|api_|network_|provider_|stream_)/.test(e.code))mark('api','error');
   if(e.type==='hint.ready')count('completed');
   else if(e.code==='cancelled')count('cancelled');
   else{count('failed');incident(e.code)}
   end(operation);
  }
 }
 function retry(ok){count('retried');if(ok)count('recovered');incident(ok?'worker_restart':'capture_unavailable')}
 function exportReport(){
  if(!dir)return false;
  try{
   mkdirSync(dir,{recursive:true});
   const snap=snapshot();
   const data=JSON.stringify(snap,null,2);
   const html='<label>Filtr incydentów <input type="search" id="filter"></label><ul>'+snap.incidents.slice().reverse().map(e=>'<li>'+new Date(e.at).toISOString()+' · '+e.code+'</li>').join('')+'</ul><script>document.getElementById("filter").oninput=function(){for(const row of document.querySelectorAll("li"))row.hidden=!row.textContent.toLowerCase().includes(this.value.toLowerCase())}</script>';
   writeFileSync(join(dir,'report.json'),data);
   writeFileSync(join(dir,'report.html'),'<!doctype html><meta charset="utf-8"><title>FF Assistant</title><style>body{font:16px system-ui;margin:3rem;color:#282347}pre{background:#f5f4fc;padding:2rem}</style><h1>FF Assistant · diagnostyka</h1><p>Czasy w ms od startu generowania. Pamięć procesu Node w MB. Daty UTC.</p>'+html+'<pre>'+JSON.stringify({...snap,incidents:undefined},null,2).replaceAll('<','&lt;')+'</pre>');
   return true;
  }catch{return false}
 }
 return {begin,end,reading(){if(operation&&!job)state='reading'},readResult(ok,code){mark('reader',ok?'ok':code==='fireflies_hung'?'hung':'error')},observe,incident,sample,save,snapshot,retry,exportReport};
}

export function circuit({now=Date.now,threshold=3,cooldown=15000}={}){
 let failures=0,until=0;
 return {
  ready:()=>now()>=until,
  finish(result){
   if(result?.ok){failures=until=0;return}
   if(['capture_unavailable','capture_timeout'].includes(result?.code)&&++failures>=threshold){
    until=now()+cooldown;failures=0;
   }
  },
  reset(){failures=until=0}
 };
}

/** Local signals only. No warning does not prove a recording is active. */
export function readerWarning(reader, trend) {
  if (reader?.isHung?.()) return 'hung';
  if (reader?.coolingDown?.()) return 'cooldown';
  if (trend?.reason === 'failures') return 'errors';
  return trend?.reason === 'slower' ? 'slower' : '';
}
