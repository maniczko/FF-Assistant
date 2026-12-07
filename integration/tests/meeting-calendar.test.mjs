import test from 'node:test';
import http from 'node:http';
import {createHash,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { catalogRow, parseContent, resolveCatalog, catalogTitle } from '../calendar/meetings.mjs';
import { createArchive, privateStore } from '../calendar/archive.mjs';
import { serveCalendar } from '../calendar/server.mjs';
import { analyze } from '../calendar/analysis.mjs';
import { createNotionClient } from '../notion/notion-client.mjs';
import { dayOf,timeOf,monthGrid,range,filterRows,meetingAssignment } from '../calendar/web/dates.mjs';

const uid=n=>('00000000-0000-4000-8000-'+String(n).padStart(12,'0'));
const rt=s=>[{plain_text:s}];
const block=(type,text,extras={})=>({type,[type]:{rich_text:rt(text),...extras}});
const cfg={accessScope:'workspace',sources:[],mapping:{}};
const page=(n,original=99)=>({id:uid(n),last_edited_time:'2026-10-25T18:00:00Z',properties:{
  Notatka:{type:'title',title:rt('Omówienie projektu')},'Data w tytule':{type:'date',date:{start:'2026-10-25'}},
  'Oryginał':{type:'url',url:'https://app.notion.com/p/'+uid(original).replaceAll('-','')},
  Klient:{type:'select',select:{name:'Klient X'}},Projekt:{type:'select',select:{name:'Projekt A'}},
  Tematy:{type:'multi_select',multi_select:[{name:'Finanse'}]},Obszar:{type:'select',select:{name:'Praca'}}}});
const originalBlocks=[block('heading_3','Overview'),block('paragraph','Plan rozliczeń'),block('heading_3','Action Items'),block('to_do','Zamknąć okres',{checked:false}),block('heading_2','Transkrypcja Fireflies'),block('code','[00:02] Mówca A: Harmonogram płatności\n[00:04] Mówca B: Tak')];
const memory=()=>{const files=new Map();return {async read(k){return structuredClone(files.get(k));},async write(k,v){files.set(k,structuredClone(v));}};};
function setup() {
  const calls={blocks:[],queries:[]};
  const client={async queryDatabasePages(id,args){calls.queries.push(args);return {pages:[page(1),page(2)],complete:true};},
    async listBlockChildren(id){calls.blocks.push(id);return id===uid(99)?originalBlocks:[block('paragraph','Data według Fireflies (UTC): 2026-10-24T22:30:00Z'),block('paragraph','Identyfikator spotkania Fireflies: ABC123')];},
    async requestJson(){return {last_edited_time:'2026-11-02T10:00:00Z'};}};
  const store=memory();const create=()=>createArchive({client,config:cfg,store,discover:async()=>uid(1000),clock:()=>new Date('2026-11-03')});
  return {calls,client,create,store};
}
test('real catalog field names resolve original Notion permalink and safe date fallback',()=>{
  const r=catalogRow(page(1));assert.equal(r.id,uid(99));assert.match(r.notionUrl,/app.notion.com/);assert.equal(r.start,'2026-10-25');
  const missing=catalogRow({id:uid(4),last_edited_time:'2026-12-01'});assert.equal(missing.start,'');assert.equal(missing.id,uid(4));
  const x=page(5);x.properties['Oryginał'].url='https://invalid.example/'+uid(99);assert.equal(catalogRow(x).id,uid(5));
});
test('Warsaw midnight, both DST transitions, Monday grid and cross-year week',()=>{
  assert.equal(dayOf('2026-07-01T22:30:00Z'),'2026-07-02');assert.equal(timeOf('2026-03-29T01:30:00Z'),'03:30');assert.equal(timeOf('2026-10-25T01:30:00Z'),'02:30');assert.equal(timeOf('2026-10-25'),'');
  assert.deepEqual(range('2027-01-01','week'),['2026-12-28','2027-01-03']);assert.equal(monthGrid('2026-11-01')[0],'2026-10-26');assert.equal(monthGrid('2026-11-01').length,42);
});
test('calendar assignment label covers blank, unassigned and confirmed fields',()=>{
  const cases=[
    [{},'Do przypisania'],
    [{client:'',project:''},'Do przypisania'],
    [{client:'  ',project:null},'Do przypisania'],
    [{client:' Nie ustalono ',project:'NIE USTALONO'},'Do przypisania'],
    [{client:'Nie ustalono',project:''},'Do przypisania'],
    [{client:'Klient X',project:'Nie ustalono'},'Klient X'],
    [{client:' ',project:'Projekt A'},'Projekt A'],
    [{client:'Wspólna nazwa',project:' Wspólna nazwa '},'Wspólna nazwa'],
    [{client:'Klient X',project:'Projekt A'},'Klient X · Projekt A'],
  ];
  for(const [fields,label] of cases) assert.equal(meetingAssignment(fields),label,JSON.stringify(fields));
});
test('archive preserves speaker lines, separates tasks, ignores unchecked-source guesses',()=>{
  const d=parseContent(originalBlocks);assert.match(d.summary,/rozliczeń/);assert.match(d.tasks,/^\[ \]/);assert.equal(d.transcript,originalBlocks.at(-1).code.rich_text[0].plain_text);
  assert.equal(parseContent([block('paragraph','🕒 Date: November 30, 2026 2:56 PM CET')]).start,'2026-11-30T13:56:00.000Z');
  assert.equal(parseContent([block('heading_2','Podsumowanie i notatki Fireflies'),block('code','Action Items: Do X\nOverview: Plan Y')]).tasks,'Do X');
});
test('incremental metadata only, deduplication, lazy transcript, offline reopen and full-text filters',async()=>{
  const {create,client,calls}=setup(),a=await create();await Promise.all([a.refresh(),a.refresh()]);
  assert.equal(calls.queries.length,1);assert.equal(a.entries().length,1);assert.equal(calls.blocks.includes(uid(99)),false);
  assert.equal(timeOf(a.entries()[0].start),'00:30');
  await a.refresh();assert.equal(calls.queries[1].editedSince,page(1).last_edited_time);assert.equal(calls.blocks.length,2);
  assert.equal((await a.search('płatności')).length,0);
  await a.getDetail(uid(99));await a.getDetail(uid(99));assert.equal(calls.blocks.filter(x=>x===uid(99)).length,1);
  assert.equal((await a.search('harmonogram płatności')).length,1);
  const reopened=await create();client.requestJson=async()=>{throw Error('notion_unavailable');};client.queryDatabasePages=client.requestJson;
  await reopened.refresh();assert.equal(reopened.entries().length,1);assert.equal(reopened.status().lastSync,a.status().lastSync);
  assert.equal((await reopened.getDetail(uid(99))).offline,true);
  assert.equal(filterRows(reopened.entries(),{client:'Klient X',project:'Projekt A',tag:'Finanse',transcript:'yes',tasks:'open',privacy:'work'}).length,1);
  assert.equal(filterRows(reopened.entries(),{from:'2026-10-26'}).length,0);
});
test('failed pagination leaves prior index/cursor intact, revoked source disables cache',async()=>{
  const {client,create}=setup(),a=await create();await a.refresh();client.queryDatabasePages=async()=>({pages:[page(3)],complete:false});
  await a.refresh();assert.equal(a.status().error,'incomplete_sync');assert.equal(a.entries().length,1);
  client.queryDatabasePages=async()=>{throw Error('notion_unauthorized');};await a.refresh();assert.equal(a.entries().length,0);assert.equal((await create()).entries().length,0);
});
test('database API uses timestamp filter, handles 429, walks more than two pages and detects repeated cursor',async()=>{
  let count=0;const bodies=[];const client=createNotionClient({token:'synthetic-credential',sleep:async()=>{},fetchImpl:async(_url,init)=>{
    bodies.push(JSON.parse(init.body));if(++count===1)return new Response('',{status:429,headers:{'retry-after':'0.01'}});
    return Response.json({results:Array.from({length:100},(_,i)=>page(i)),has_more:count<4,next_cursor:'after'+count});}});
  const r=await client.queryDatabasePages(uid(1),{maxPages:1000,editedSince:'2026-01-01'});assert.equal(r.pages.length,300);
  assert.equal(bodies.at(-1).filter.last_edited_time.on_or_after,'2026-01-01');assert.equal(bodies.at(-1).start_cursor,'after3');
  const stalled=createNotionClient({token:'synthetic-credential',fetchImpl:async()=>Response.json({results:[],has_more:true,next_cursor:'again'})});
  await assert.rejects(stalled.queryDatabasePages(uid(1)),/invalid_pagination/);
});
test('configured scope is enforced on catalog discovery',async()=>{
  const db={id:uid(1),title:rt(catalogTitle),properties:page(1).properties,parent:{type:'page_id',page_id:uid(5)}};
  const client={async requestJson(path){return path==='/search'?{results:[db]}:{parent:{type:'workspace'}};}};
  assert.equal(await resolveCatalog(client,cfg),uid(1));
  assert.equal(await resolveCatalog(client,{accessScope:'allowlist',sources:[{id:uid(5),kind:'page',enabled:true}]}),uid(1));
  await assert.rejects(resolveCatalog(client,{accessScope:'allowlist',sources:[{id:uid(9),enabled:true}]}),/catalog_not_found/);
});
test('cache is encrypted and scoped by token and permitted sources',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'ff-cal-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const store=privateStore(dir,'local-test-profile',cfg);await store.write('index',{text:'Poufna notatka'});
  const [scope]=await readdir(dir);assert.equal((await readFile(join(dir,scope,'index'))).includes('Poufna'),false);
  assert.equal((await store.read('index')).text,'Poufna notatka');assert.equal(await privateStore(dir,'other-profile',cfg).read('index'),null);
});
test('actual module entry point serves UI, scoped API, meeting details and search independently of Fireflies',async t=>{
  const {create}=setup();const a=await create();await a.refresh();
  const socketPath=process.platform==='win32'?'//./pipe/ff-calendar-'+randomUUID():undefined;
  const {server,url}=await serveCalendar(a,{},{socketPath});t.after(()=>{server.closeAllConnections();server.close();});const u=new URL(url);
  const headers={'X-FF-Calendar':u.hash.slice(1)};
  function request(url,options={}) {
    if(!socketPath) return fetch(url,options);
    return new Promise((ok,fail)=>{
      const req=http.request({socketPath,path:new URL(url).pathname,method:options.method,headers:{host:'127.0.0.1',...options.headers}},res=>{
        const chunks=[];res.on('data',x=>chunks.push(x));
        res.on('end',()=>ok(new Response(Buffer.concat(chunks),{status:res.statusCode,headers:res.headers})));
      });
      req.on('error',fail);req.end(options.body);
    });
  }
  const api=(path,body={})=>request(u.origin+'/'+path,{method:'POST',headers,body:JSON.stringify(body)});
  const html=await (await request(url)).text();
  assert.match(html,/Kalendarz spotkań/);
  assert.match(html,/<link rel="icon" href="\/favicon.ico"/);
  const icon=await request(u.origin+'/favicon.ico');
  assert.equal(icon.status,200);
  assert.equal(icon.headers.get('content-type'),'image/vnd.microsoft.icon');
  assert.equal(icon.headers.get('x-content-type-options'),'nosniff');
  assert.equal(createHash('sha256').update(Buffer.from(await icon.arrayBuffer())).digest('hex'),'7e4ac0683af5a478660351c4eda6e363735c4be9f96735d18270179bfeb52f69');
  assert.equal((await request(u.origin+'/favicon.ico',{headers:{origin:'https://other.invalid'}})).status,403);
  assert.equal((await request(u.origin+'/favicon.ico',{method:'POST'})).status,403);
  assert.equal((await (await api('state')).json()).rows.length,1);
  assert.match((await (await api('detail',{id:uid(99),full:true})).json()).transcript,/Mówca B/);
  assert.deepEqual(await (await api('search',{q:'płatności'})).json(),[uid(99)]);
  assert.equal((await request(u.origin+'/state',{method:'POST'})).status,403);
  assert.equal((await request(u.origin+'/state',{method:'POST',headers:{...headers,origin:'https://other.invalid'}})).status,403);
});

test('AI sends only the selected evidence, includes transcripts on request and settles the existing cost ledger',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'ff-cal-analysis-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const budgetPath=join(dir,'budget.json'),ledgerPath=join(dir,'ledger.json');
  const config=JSON.parse(await readFile(new URL('../../config/acceptance-budget-2026-11-24.json',import.meta.url)));
  config.pricing.updatedAt=new Date().toISOString().slice(0,10);
  config.pricing.validUntil=new Date(Date.now()+86400000).toISOString().slice(0,10);
  delete config.additionalPricing;
  await writeFile(budgetPath,JSON.stringify(config));
  const {create}=setup(),archive=await create();
  await archive.refresh();
  const requests=[];
  const fetchImpl=async(url,init)=>{
    requests.push(JSON.parse(init.body));
    return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'Plan [1]'}]}],usage:{input_tokens:100,output_tokens:10}});
  };
  const options={archive,ids:[uid(99)],question:'Jakie są ustalenia?',key:'test-profile-only',budgetPath,ledgerPath,fetchImpl};
  const normal=await analyze(options);
  assert.equal(normal.answer,'Plan [1]');
  assert.equal(normal.sources[0].url,archive.entries()[0].notionUrl);
  assert.doesNotMatch(requests[0].input[1].content,/Mówca B/);
  await analyze({...options,includeTranscript:true});
  assert.match(requests[1].input[1].content,/Mówca B/);
  assert.equal(requests[1].store,false);
  await assert.rejects(analyze({...options,ids:[uid(8)]}),/unknown_meeting/);
  assert.equal(requests.length,2);
});
