import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {LiveBudgetGuard,validateLiveBudgetConfig,readLiveBudgetConfig,estimateInputTokens} from '../live/budget-guard.mjs';
import {HintFreshnessTracker} from '../live/hint-freshness.mjs';
import {ManualHintService} from '../live/manual-hint-service.mjs';
import {createCommandRegistry} from '../live/commands.mjs';
import {TranscriptBuffer} from '../../modules/live-copilot/src/transcript-buffer.js';
const NOW=Date.parse('2026-11-23T10:00:00.000Z');
const conf=()=>({version:1,limits:{maxRequestsPerMinute:2,maxRequestsPerSession:3,maxRequestsPerDay:4,maxInputTokens:16384,maxOutputTokens:240,maxEstimatedCostPerMeetingUsd:0.20,maxEstimatedCostPerDayUsd:0.5,currency:'USD'},pricing:{modelId:'gpt-test-only',inputUsdPerMillionTokens:1,outputUsdPerMillionTokens:4,updatedAt:'2026-11-23',validUntil:'2026-12-01',source:'https://openai.com/api/pricing/'}});
function workspace(fn){const dir=mkdtempSync(join(tmpdir(),'ff-budget-test-'));try{const r=fn(join(dir,'ledger.json'),join(dir,'prices.json'));if(r&&typeof r.then==='function')return r.finally(()=>rmSync(dir,{recursive:true,force:true}));rmSync(dir,{recursive:true,force:true});return r;}catch(e){rmSync(dir,{recursive:true,force:true});throw e;}}
function guard(path,config=conf(),clock=()=>NOW){return new LiveBudgetGuard({config,ledgerPath:path,clock});}
const req={meetingId:'PRIVATE-MEETING-NAME-not-for-logs',context:'To jest syntetyczny fragment rozmowy.'};
const read=(path)=>JSON.parse(readFileSync(path,'utf8'));

test('required explicit price list, date, model, USD and budget amount; no prices embedded',()=>{
 assert.throws(()=>validateLiveBudgetConfig({...conf(),pricing:{...conf().pricing,inputUsdPerMillionTokens:null}},{today:'2026-11-23'}),/pricing_unavailable/);
 assert.throws(()=>validateLiveBudgetConfig({...conf(),pricing:{...conf().pricing,validUntil:'2026-11-22'}},{today:'2026-11-23'}),/pricing_expired/);
 assert.throws(()=>validateLiveBudgetConfig({...conf(),limits:{...conf().limits,currency:'PLN'}},{today:'2026-11-23'}),/invalid_budget_currency/);
 assert.throws(()=>validateLiveBudgetConfig({...conf(),limits:{...conf().limits,maxOutputTokens:2001}},{today:'2026-11-23'}),/invalid_output_token_budget/);
 assert.throws(()=>validateLiveBudgetConfig({...conf(),limits:{...conf().limits,maxOutputTokens:100}},{today:'2026-11-23'}),/invalid_output_token_budget/);
 assert.equal(validateLiveBudgetConfig({...conf(),limits:{...conf().limits,maxOutputTokens:1000}},{today:'2026-11-23'}).limits.maxOutputTokens,1000);
});
test('missing or invalid pricing file fails closed',()=>workspace((_ledger,file)=>{
 assert.throws(()=>readLiveBudgetConfig(file,NOW),/pricing_unavailable/);
 writeFileSync(file,JSON.stringify(conf()));
 assert.equal(readLiveBudgetConfig(file,NOW).pricing.modelId,'gpt-test-only');
}));
test('reserve before provider; #21 equivalent blocked without any network call',()=>workspace(path=>{
 const g=guard(path);for(let i=0;i<2;i++)assert.equal(g.reserve(req).ok,true);
 assert.equal(g.reserve(req).code,'budget_rate_limit');
 const data=read(path);
 assert.equal(data.daily.requests,2);
 assert.equal(JSON.stringify(data).includes(req.meetingId),false);
 assert.equal(JSON.stringify(data).includes(req.context),false);
}));
test('day request count persists between independent guard instances',()=>workspace(path=>{
 let time=NOW;
 const cfg=conf(); cfg.limits.maxRequestsPerMinute=3;cfg.limits.maxRequestsPerDay=3;
 let g=guard(path,cfg,()=>time);
 assert.equal(g.reserve(req).ok,true);
 assert.equal(guard(path,cfg,()=>time).reserve(req).ok,true);
 assert.equal(g.reserve({...req,meetingId:'another'}).ok,true);
 assert.equal(guard(path,cfg,()=>time).reserve({...req,meetingId:'third'}).code,'budget_rate_limit');
}));
test('meeting budget across restarts and different days cannot reset meeting charges',()=>workspace(path=>{
 const cfg=conf();cfg.limits.maxRequestsPerMinute=10;cfg.limits.maxRequestsPerDay=10;cfg.limits.maxRequestsPerSession=2;
 let time=NOW;
 assert.equal(guard(path,cfg,()=>time).reserve(req).ok,true);
 time+=86400000;
 assert.equal(guard(path,cfg,()=>time).reserve(req).ok,true);
 assert.equal(guard(path,cfg,()=>time).reserve(req).code,'budget_rate_limit');
}));
test('cost limit conservatively pre-reserved before request',()=>workspace(path=>{
 const cfg=conf();cfg.limits.maxEstimatedCostPerMeetingUsd=0.002;
 const g=guard(path,cfg);assert.equal(g.reserve(req).code,'budget_cost_limit');
 assert.equal(read(path).daily.requests,0);
}));
test('source usage settles reserved hold; no usage keeps whole conservative charge',()=>workspace(path=>{
 const cfg=conf();cfg.limits.maxRequestsPerMinute=4;
 const g=guard(path,cfg);
 const first=g.reserve(req);assert.equal(first.ok,true);
 const originally=read(path).daily.micros;assert(originally>=2000);
 assert.equal(g.settle({reservationId:first.reservationId,usage:{input_tokens:60,output_tokens:20}}),true);
 assert.equal(read(path).daily.micros,140);
 assert.equal(g.settle({reservationId:first.reservationId,usage:{input_tokens:60,output_tokens:20}}),false);
 const second=g.reserve(req); assert.equal(second.ok,true);
 assert.equal(g.settle({reservationId:second.reservationId}),true);
 assert.equal(read(path).daily.micros,140+second.reservedMicros);
}));
test('crash before settlement leaves reservation held, no unjustified refund',()=>workspace(path=>{
 const g=guard(path);const r=g.reserve(req);assert.equal(r.ok,true);
 const after=read(path);
 assert.equal(after.pending[r.reservationId].held,r.reservedMicros);
 assert.equal(guard(path).reserve(req).ok,true);
 assert.equal(after.meetings[Object.keys(after.meetings)[0]].micros,r.reservedMicros);
}));
test('lock already held or damaged ledger fails closed',()=>workspace(path=>{
 const g=guard(path);mkdirSync(path+'.lock');assert.equal(g.reserve(req).code,'budget_unavailable');
 rmSync(path+'.lock',{recursive:true});writeFileSync(path,'not-json');
 assert.equal(g.reserve(req).code,'budget_unavailable');
}));
test('overlong UTF8 context blocked before accounting',()=>workspace(path=>{
 const g=guard(path);assert.equal(g.reserve({...req,context:'ą'.repeat(10000)}).code,'budget_input_too_large');
}));
test('expired live pricing prevents another reservation',()=>workspace(path=>{
 let time=NOW;const g=guard(path,conf(),()=>time);
 assert.equal(g.reserve(req).ok,true); time=Date.parse('2026-12-02T10:00:00Z');
 assert.equal(g.reserve(req).code,'pricing_unavailable');
}));
test('manual service budget block never calls OpenAI generator',async()=>workspace(async path=>{
 const b=new TranscriptBuffer({meetingId:'demo'});
 b.ingest({transcript_id:'demo',chunk_id:'1',text:'synthetic transcript',start_time:0,end_time:1});
 const cfg=conf();cfg.limits.maxEstimatedCostPerMeetingUsd=0.001;
 let calls=0;
 const service=new ManualHintService({session:{safeSnapshot:o=>({ok:true,snapshot:b.snapshot(o)})},enabled:true,budgetGuard:guard(path,cfg),generate:()=>{calls++;return 'hint';}});
 assert.equal((await service.request()).code,'budget_cost_limit');assert.equal(calls,0);
}));
test('live generator usage object passes into budget settlement without exporting raw meeting ID',async()=>workspace(async path=>{
 const b=new TranscriptBuffer({meetingId:'PRIVATE-MEETING-ID'});
 b.ingest({transcript_id:'PRIVATE-MEETING-ID',chunk_id:'one',text:'test text',start_time:0,end_time:1});
 const service=new ManualHintService({session:{safeSnapshot:o=>({ok:true,snapshot:b.snapshot(o)})},enabled:true,budgetGuard:guard(path),clock:()=>NOW,generate:async()=>({text:'Krótka odpowiedź.',usage:{input_tokens:5,output_tokens:10}})});
 const x=await service.request();assert.equal(x.ok,true);
 assert.equal(x.hint.schemaVersion,1);
 assert.match(x.hint.sessionId,/^[0-9a-f-]{36}$/);
 assert.equal(x.hint.sourceRevision,1);
 assert.equal(x.hint.sourceEndSeconds,1);
 assert.equal(x.hint.meetingId,undefined);
 assert.equal(JSON.stringify(x.hint).includes('PRIVATE-MEETING-ID'),false);
 assert.equal(read(path).daily.micros,45);
}));
test('source change invalidates last result, duplicates not, reconnect invalidates it',()=>{
 const f=new HintFreshnessTracker();const h={type:'hint.ready',jobId:'manual-1',stale:false};
 f.accept(h);assert.equal(f.invalidateOnEvent('duplicate'),null);
 assert.deepEqual(f.invalidateOnEvent('corrected'),{type:'hint.invalidate',jobId:'manual-1',reasonCode:'source_changed'});
 assert.equal(f.invalidateOnEvent('new'),null);
 f.accept(h);assert.equal(f.invalidateOnStatus('connected'),null);
 assert.equal(f.invalidateOnStatus('reconnecting')?.reasonCode,'session_unavailable');
});
test('UI implements provenance, stale invalidation and budget failures with blocked clipboard',()=>{
 const s=readFileSync(new URL('../../apps/desktop-windows-test/LiveManualUi.ps1',import.meta.url),'utf8');
 assert.match(s,/\$msg\.type -eq 'hint\.invalidate'/);
 assert.match(s,/\$msg\.sourceRevision/);assert.match(s,/\$msg\.sessionId/);
 assert.match(s,/\$state\.LastAnswer = ''/);assert.match(s,/budget_cost_limit/);
});
test('FF-169 streaming mid-stream cancel keeps conservative hold, completed stream settles exact usage, ledger stays secret-free',async()=>workspace(async path=>{
 const b=new TranscriptBuffer({meetingId:'PRIVATE-STREAM-MEETING'});
 b.ingest({transcript_id:'PRIVATE-STREAM-MEETING',chunk_id:'1',text:'TAJNY-TOKEN-W-TRANSKRYPCIE',start_time:0,end_time:1});
 const session={safeSnapshot:o=>({ok:true,snapshot:b.snapshot(o)})};
 const cfg=conf();cfg.limits.maxRequestsPerDay=10;cfg.limits.maxRequestsPerMinute=5;cfg.limits.maxRequestsPerSession=5;
 const g=guard(path,cfg,()=>NOW);
 let svcCancel=null;
 svcCancel=new ManualHintService({
  session,
  enabled:true,
  cooldownMs:0,
  clock:()=>NOW,
  budgetGuard:g,
  generate:async({signal,onDelta})=>{
   onDelta?.({delta:'TAJNY-TOKEN-STREAM-DELTA',text:'TAJNY-TOKEN-STREAM-DELTA'});
   svcCancel.cancel();
   if (signal?.aborted) throw new Error('aborted');
   return {text:'Odpowiedz po anulowaniu',usage:{input_tokens:60,output_tokens:20}};
  }
 });
 const cancelled=await svcCancel.request({commandId:'answer-short',onDelta:()=>{}});
 assert.equal(cancelled.ok,false);
 assert.equal(cancelled.code,'cancelled');
 const afterCancel=read(path);
 assert(afterCancel.daily.micros>1000 && afterCancel.daily.micros<2500);
 const heldMicros=afterCancel.daily.micros;

 const svcOk=new ManualHintService({
  session,
  enabled:true,
  cooldownMs:0,
  clock:()=>NOW,
  budgetGuard:g,
  generate:async({onDelta})=>{
   onDelta?.({delta:'TAJNY-TOKEN-OK ',text:'TAJNY-TOKEN-OK '});
   return {text:'Finalny wynik',usage:{input_tokens:60,output_tokens:20}};
  }
 });
 const okRes=await svcOk.request({commandId:'answer-short',onDelta:()=>{}});
 assert.equal(okRes.ok,true);
 assert.equal(okRes.hint.type,'hint.ready');
 const afterOk=read(path);
 assert.equal(afterOk.daily.micros,heldMicros+140);
 const ledgerText=JSON.stringify(afterOk);
 assert.equal(ledgerText.includes('PRIVATE-STREAM-MEETING'),false);
 assert.equal(ledgerText.includes('TAJNY-TOKEN'),false);
}));

test('per-command model uses its own reservation and settlement prices, and unpriced models fail closed', async () => workspace(async path => {
 const cfg = conf();
 cfg.additionalPricing = [{ ...cfg.pricing, modelId: 'model-strong', inputUsdPerMillionTokens: 2.5, outputUsdPerMillionTokens: 15.0 }];
 const g = guard(path, cfg);
 assert.equal(g.reserve({ ...req, modelId: 'unpriced-model' }).code, 'pricing_unavailable');
 const res = g.reserve({ ...req, modelId: 'model-strong' });
 assert.equal(res.ok, true);
 assert.equal(res.reservedMicros, Math.ceil(estimateInputTokens(req.context, 16384) * 2.5 + 240 * 15.0));
 const updated = conf();
 updated.additionalPricing = [{ ...cfg.additionalPricing[0], inputUsdPerMillionTokens: 20, outputUsdPerMillionTokens: 80 }];
 assert.equal(guard(path, updated).settle({ reservationId: res.reservationId, usage: { input_tokens: 100, output_tokens: 50 } }), true);
 assert.equal(read(path).daily.micros, 1000);

 const buffer = new TranscriptBuffer({ meetingId: 'synthetic-meeting' });
 buffer.ingest({ transcript_id: 'synthetic-meeting', chunk_id: 'one', text: 'Synthetic context', start_time: 0, end_time: 1 });
 const commands = createCommandRegistry([{ Id: 'custom', Name: 'Test', Prompt: 'Summarize', Model: 'unknown-model', Enabled: true }]);
 let calls = 0;
 const service = new ManualHintService({
  session: { safeSnapshot: o => ({ ok: true, snapshot: buffer.snapshot(o) }) },
  enabled: true,
  budgetGuard: guard(path),
  commandRegistry: commands,
  clock: () => NOW,
  generate: async () => { calls++; return 'OK'; }
 });
 const blocked = await service.request({ commandId: 'custom' });
 assert.equal(blocked.code, 'pricing_unavailable');
 assert.equal(calls, 0);

 const acceptCfg = readLiveBudgetConfig(resolve('config/acceptance-budget-2026-11-24.json'), Date.parse('2026-12-02T10:00:00.000Z'));
 const acceptLedger = join(tmpdir(), 'ff-accept-pricing-' + Date.now() + '.json');
 const acceptGuard = new LiveBudgetGuard({ config: acceptCfg, ledgerPath: acceptLedger, clock: () => Date.parse('2026-12-02T10:00:00.000Z') });
 try {
  for (const modelId of ['gpt-5.4-nano', 'gpt-5.4-mini', 'gpt-5.4', 'gpt-4.1-mini', 'gpt-4.1']) {
   const r = acceptGuard.reserve({ ...req, modelId });
   assert.equal(r.ok, true, `expected ${modelId} to reserve cleanly, got ${r.code}`);
   acceptGuard.settle({ reservationId: r.reservationId, usage: { input_tokens: 50, output_tokens: 20 } });
  }
 } finally {
  rmSync(acceptLedger, { force: true });
 }
}));

test('Pakiet 1A: stale lock (>15s) recovers automatically while active lock fails closed', async () => workspace(async path => {
 const { utimesSync, mkdirSync: mkd } = await import('node:fs');
 const g = guard(path);
 const lockDir = path + '.lock';
 mkd(lockDir);
 const staleSec = (Date.now() - 30000) / 1000;
 utimesSync(lockDir, staleSec, staleSec);
 const recovered = g.reserve(req);
 assert.equal(recovered.ok, true);
 assert.equal(g.settle({ reservationId: recovered.reservationId, usage: { input_tokens: 10, output_tokens: 5 } }), true);
}));

test('Pakiet 1A: day rollover prunes settled meetings older than 7 days and pending older than 2 days while retaining active pending', () => workspace(path => {
 let nowMs = Date.parse('2026-12-01T10:00:00.000Z');
 const cfg = conf();
 cfg.pricing.validUntil = '2026-12-20';
 cfg.limits.maxRequestsPerDay = 20;
 cfg.limits.maxRequestsPerSession = 20;
 const g = guard(path, cfg, () => nowMs);

 const oldRes = g.reserve({ ...req, meetingId: 'meeting-old-settled' });
 assert.equal(oldRes.ok, true);
 assert.equal(g.settle({ reservationId: oldRes.reservationId, usage: { input_tokens: 10, output_tokens: 5 } }), true);

 nowMs = Date.parse('2026-12-08T10:00:00.000Z');
 const pendingRecent = g.reserve({ ...req, meetingId: 'meeting-pending-recent' });
 assert.equal(pendingRecent.ok, true);

 nowMs = Date.parse('2026-12-09T10:00:00.000Z');
 const todayRes = g.reserve({ ...req, meetingId: 'meeting-today' });
 assert.equal(todayRes.ok, true);
 const afterRollover = read(path);
 assert.equal(Object.keys(afterRollover.meetings).length, 2, 'settled meeting >7d old should be pruned while active pending and today remain');
 assert.ok(afterRollover.pending[pendingRecent.reservationId]);

 nowMs = Date.parse('2026-12-12T10:00:00.000Z');
 const laterRes = g.reserve({ ...req, meetingId: 'meeting-later' });
 assert.equal(laterRes.ok, true);
 const afterPendingPrune = read(path);
 assert.equal(afterPendingPrune.pending[pendingRecent.reservationId], undefined, 'abandoned pending >2d old should be pruned');
}));

test('FF-178: optional monthly USD cap shares reservations across restarts and late settlement across UTC month', () => workspace(path => {
 const cfg = conf();
 cfg.limits.maxEstimatedCostPerMonthUsd = 0.003;
 let t = Date.parse('2026-11-30T10:00:00.000Z');
 const g = () => guard(path, cfg, () => t);
 const first = g().reserve(req);
 assert.equal(first.ok, true);
 t += 3600000;
 assert.equal(g().reserve({ ...req, meetingId: 'other' }).code, 'budget_cost_limit');
 t = Date.parse('2026-12-01T00:00:01Z');
 assert.equal(g().reserve(req).ok, true);
 const held = read(path).monthly.micros;
 assert.ok(held > 0);
 assert.equal(g().settle({ reservationId: first.reservationId, usage: { input_tokens: 10, output_tokens: 10 } }), true);
 assert.equal(read(path).monthly.micros, held);
}));

test('recovers prior-month monthly counter when day already rolled into new month while failing closed on future/corrupt monthly state', () => workspace(path => {
 const cfg = conf();
 cfg.pricing.updatedAt = '2026-12-01';
 cfg.pricing.validUntil = '2026-12-24';
 writeFileSync(path, JSON.stringify({
  version: 1,
  day: '2026-12-05',
  daily: { requests: 8, micros: 5353 },
  meetings: {},
  pending: {},
  lastMinute: [],
  monthly: { month: '2026-11', micros: 34844 }
 }));
 const clockDec9 = () => Date.parse('2026-12-09T19:30:00.000Z');
 const g = guard(path, cfg, clockDec9);
 const res = g.reserve(req);
 assert.equal(res.ok, true);
 const after = read(path);
 assert.equal(after.day, '2026-12-09');
 assert.equal(after.monthly.month, '2026-12');
 assert.equal(after.monthly.micros, res.reservedMicros);

 writeFileSync(path, JSON.stringify({
  version: 1,
  day: '2026-12-09',
  daily: { requests: 0, micros: 0 },
  meetings: {},
  pending: {},
  lastMinute: [],
  monthly: { month: '2027-01', micros: 10 }
 }));
 assert.equal(guard(path, cfg, clockDec9).reserve(req).code, 'budget_unavailable');
}));
