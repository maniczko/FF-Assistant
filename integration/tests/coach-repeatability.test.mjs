import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CoachBudgetGuard } from '../coach/coach-budget-guard.mjs';

const src=fs.readFileSync(new URL('../calendar/web/coach.mjs',import.meta.url),'utf8');
const compare=Function(src.slice(src.indexOf('function compareCoachRuns('),src.indexOf('function blindReviewPanel('))+';return compareCoachRuns')();
const row=(sampleId,voice)=>({sampleId,language:'pl',scenario:'decision',scores:{voice}});
test('match by id across three runs, exclude incomplete scores',()=>{
  const {result}=compare([[row('a',2),row('b',4),row('c',1)],[row('c',null),row('b',3.5),row('a',3)],[row('b',4),row('a',2),row('c',2)]]);
  assert.deepEqual(result[0],{key:'voice',count:2,stable:1,max:1,worst:'a'});
  assert.equal(result[1].max,null);
});
test('reject incompatible runs',()=>{
  const a=row('a',2);
  for(const rows of [[a,a],[row('b',2)],[row('a',2.1)],[{...a,language:'en'}],[]])assert.throws(()=>compare([[a],rows]));
  assert.throws(()=>compare([[a]]));
});
test('wallet reports UTC pricing days through expiry',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'coach-price-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const config=JSON.parse(fs.readFileSync(new URL('../../config/coach-budget-2026-12-13.json',import.meta.url)));
  let now=new Date('2026-12-30T23:59:59Z');
  const guard=new CoachBudgetGuard({config,ledgerPath:path.join(dir,'budget.json'),nowFn:()=>now});
  assert.equal(guard.getWalletStatus().pricingDaysLeft,13);
  now=new Date('2027-01-12');
  assert.equal(guard.getWalletStatus().pricingDaysLeft,0);
});
