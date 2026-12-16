import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { summarizeQuality, summarizeBudgetLedger, summarizeBudgetLimits } from '../../scripts/report-quality.mjs';

test('aggregates success, failures, p50 and p95 without raw conversation or identifiers', () => {
  const data = Array.from({length:20},(_,i)=>({mode:'fireflies_desktop',outcome:'shown',capture_ms:i+1,
    operation_id:'PRIVATE_ID', transcript:'PRIVATE_TRANSCRIPT', api_attempts:1}));
  data.push({mode:'fireflies_desktop',outcome:'error',ai_diag:'ETIMEDOUT',capture_ms:-1, api_attempts:2});
  data.push({mode:'unknown_PRIVATE',outcome:'shown',transcript:'PRIVATE_OTHER'});
  const report = summarizeQuality(data);
  assert.equal(report.samples,21); assert.equal(report.excludedSamples,1);
  assert.equal(report.outcomes.shown,20); assert.equal(report.outcomes.error,1);
  assert.deepEqual(report.metricsMs.capture_ms,{count:20,p50:10.5,p95:19});
  assert.equal(report.diagnostics.ETIMEDOUT,1); assert.equal(report.apiAttempts,22);
  assert.equal(report.costUsd,null); assert.equal(report.periodFilterAvailable,false);
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE/);
});
test('missing numbers are unknown and unexpected diagnostic strings cannot leak', () => {
  const report = summarizeQuality([{mode:'offline_demo',outcome:'error',ai_diag:'private-content',capture_ms:Infinity}]);
  assert.equal(report.apiAttempts,null); assert.equal(report.metricsMs.capture_ms.p95,null);
  assert.doesNotMatch(JSON.stringify(report),/private-content/);
  assert.throws(()=>summarizeQuality({}),/invalid_samples/);
});
test('period filtering uses Warsaw calendar days, and legacy samples are explicitly counted', () => {
  const rows = [
    {mode:'fireflies_desktop',outcome:'shown',recorded_at_utc:'2026-12-15T23:30:00.1234567Z',capture_ms:5},
    {mode:'fireflies_desktop',outcome:'error',recorded_at_utc:'2026-12-15T22:30:00Z',capture_ms:10},
    {mode:'fireflies_desktop',outcome:'shown',capture_ms:30},
    {mode:'fireflies_desktop',outcome:'shown',recorded_at_utc:'2026-02-31T12:00:00Z',capture_ms:30}
  ];
  const report = summarizeQuality(rows,{from:'2026-12-16',through:'2026-12-16'});
  assert.equal(report.samples,1); assert.equal(report.undatedSamples,2);
  assert.equal(report.period.timeZone,'Europe/Warsaw'); assert.equal(report.metricsMs.capture_ms.p50,5);
  assert.equal(summarizeQuality(rows).samples,4);
  assert.throws(()=>summarizeQuality(rows,{from:'2026-02-30'}),/invalid_period/);
  assert.throws(()=>summarizeQuality(rows,{from:'2026-12-17',through:'2026-12-16'}),/invalid_period/);
});
test('budget is labeled estimated with reservations; meeting identities and content never leave the ledger', () => {
  const ledger={version:1,day:'2026-12-16',daily:{requests:3,micros:350000},monthly:{month:'2026-12',micros:800000},
    meetings:{PRIVATE_MEETING:{micros:350000}},pending:{PRIVATE_ID:{held:50000,meetingHash:'PRIVATE_HASH'}}};
  const result=summarizeBudgetLedger(ledger);
  assert.equal(result.daily.estimatedAndReservedUsd,0.35); assert.equal(result.pendingHeldUsd,0.05);
  assert.equal(result.pendingReservations,1); assert.equal(result.monthly.estimatedAndReservedUsd,0.8);
  assert.equal(result.providerBillAvailable,false); assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
  assert.throws(()=>summarizeBudgetLedger({...ledger,day:'2026-02-31'}),/invalid_ledger/);
  assert.throws(()=>summarizeBudgetLedger({...ledger,pending:{x:{held:-1}}}),/invalid_ledger/);
  const limits=summarizeBudgetLimits(result,{version:1,limits:{currency:'USD',maxEstimatedCostPerDayUsd:1,maxEstimatedCostPerMonthUsd:2}});
  assert.equal(limits.daily.limitUsd,1); assert.equal(limits.daily.utilizationPercent,35);
  assert.equal(limits.monthly.utilizationPercent,40); assert.ok(Math.abs(limits.daily.remainingUsd-0.65)<1e-9);
  assert.throws(()=>summarizeBudgetLimits(result,{version:1,limits:{currency:'EUR',maxEstimatedCostPerDayUsd:1}}),/invalid_budget_limits/);
  assert.throws(()=>summarizeBudgetLimits(result,{version:1,limits:{currency:'USD',maxEstimatedCostPerDayUsd:1e-320}}),/invalid_budget_limits/);
});
test('CLI emits only the sanitized report and handles invalid JSON without echoing content', () => {
  const dir=mkdtempSync(join(tmpdir(),'ff-quality-'));
  try {
    const file=join(dir,'samples.json');
    writeFileSync(file,JSON.stringify([{mode:'offline_demo',outcome:'shown',transcript:'SECRET_SAMPLE',capture_ms:15}]));
    const good=spawnSync(process.execPath,['scripts/report-quality.mjs',file],{encoding:'utf8'});
    assert.equal(good.status,0); assert.equal(JSON.parse(good.stdout).samples,1); assert.doesNotMatch(good.stdout,/SECRET_SAMPLE/);
    const filtered=spawnSync(process.execPath,['scripts/report-quality.mjs',file,'--from','2026-12-16'],{encoding:'utf8'});
    assert.equal(filtered.status,0); assert.equal(JSON.parse(filtered.stdout).samples,0); assert.equal(JSON.parse(filtered.stdout).undatedSamples,1);
    const ledgerFile=join(dir,'ledger.json');
    writeFileSync(ledgerFile,JSON.stringify({version:1,day:'2026-12-16',daily:{requests:1,micros:100000},pending:{SECRET_ID:{held:50000}}}));
    const budget=spawnSync(process.execPath,['scripts/report-quality.mjs',file,'--ledger',ledgerFile],{encoding:'utf8'});
    assert.equal(budget.status,0); assert.equal(JSON.parse(budget.stdout).budget.daily.estimatedAndReservedUsd,0.1);
    assert.doesNotMatch(budget.stdout,/SECRET_ID|SECRET_SAMPLE/);
    const configFile=join(dir,'config.json');
    writeFileSync(configFile,JSON.stringify({version:1,limits:{currency:'USD',maxEstimatedCostPerDayUsd:1},PRIVATE_SECRET:'do-not-show'}));
    const withLimits=spawnSync(process.execPath,['scripts/report-quality.mjs',file,'--ledger',ledgerFile,'--budget-config',configFile],{encoding:'utf8'});
    assert.equal(withLimits.status,0); assert.equal(JSON.parse(withLimits.stdout).budgetLimits.daily.utilizationPercent,10);
    assert.doesNotMatch(withLimits.stdout,/PRIVATE_SECRET|do-not-show/);
    writeFileSync(file,'SECRET_SAMPLE INVALID');
    const bad=spawnSync(process.execPath,['scripts/report-quality.mjs',file],{encoding:'utf8'});
    assert.equal(bad.status,1); assert.doesNotMatch(bad.stderr,/SECRET_SAMPLE/);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
