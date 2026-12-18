import { readFileSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const MODES = new Set(['offline_demo','openai_fixture','fireflies_live','fireflies_desktop']);
const OUTCOMES = ['shown','error','timeout','cancelled','no_result'];
const METRICS = ['capture_ms','click_to_first_token_ms','click_to_widget_ms','click_to_terminal_ms'];
const DIAGNOSTICS = ['empty_answer','invalid_answer','short_answer_too_long','full_answer_too_long',
  'incomplete_response','oversized_response','openai_request_failed','ECONNRESET','ECONNREFUSED',
  'ENOTFOUND','EAI_AGAIN','ETIMEDOUT','ERR_STREAM_PREMATURE_CLOSE','other_error'];
const WARSAW_DATE = new Intl.DateTimeFormat('en-CA', { timeZone:'Europe/Warsaw', year:'numeric', month:'2-digit', day:'2-digit' });
const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$/;
function validDay(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const parsed = new Date(day+'T00:00:00.000Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0,10) === day;
}
function sampleDay(row) {
  if (typeof row.recorded_at_utc !== 'string' || !UTC_TIMESTAMP.test(row.recorded_at_utc)) return null;
  const date = new Date(row.recorded_at_utc);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,19) !== row.recorded_at_utc.slice(0,19)) return null;
  const parts = Object.fromEntries(WARSAW_DATE.formatToParts(date).map(p=>[p.type,p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function stats(values) {
  const sorted = values.filter(v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 3600000).sort((a,b)=>a-b);
  if (!sorted.length) return { count:0, p50:null, p95:null };
  const middle = Math.floor(sorted.length/2);
  return { count:sorted.length, p50:sorted.length%2 ? sorted[middle] : (sorted[middle-1]+sorted[middle])/2,
    p95:sorted[Math.ceil(sorted.length*0.95)-1] };
}

/** Local ledger figures are estimated and may include reservations, not provider billing. */
export function summarizeBudgetLedger(ledger) {
  const validMicros = n => Number.isSafeInteger(n) && n >= 0 && n <= 100000000000000;
  if (!ledger || ledger.version !== 1 || !validDay(ledger.day) || !ledger.daily ||
      !Number.isSafeInteger(ledger.daily.requests) || ledger.daily.requests < 0 || ledger.daily.requests > 1000000 || !validMicros(ledger.daily.micros) ||
      !ledger.pending || typeof ledger.pending !== 'object' || Array.isArray(ledger.pending)) throw TypeError('invalid_ledger');
  const pending = Object.values(ledger.pending);
  if (pending.length > 10000 || pending.some(item=>!item || !validMicros(item.held))) throw TypeError('invalid_ledger');
  const held = pending.reduce((total,item)=>total+item.held,0);
  if (!Number.isSafeInteger(held)) throw TypeError('invalid_ledger');
  let monthly = null;
  if (ledger.monthly !== undefined) {
    if (!ledger.monthly || !/^\d{4}-\d{2}$/.test(ledger.monthly.month) || !validDay(ledger.monthly.month+'-01') || ledger.monthly.month !== ledger.day.slice(0,7) || !validMicros(ledger.monthly.micros)) throw TypeError('invalid_ledger');
    monthly = { monthUtc:ledger.monthly.month, estimatedAndReservedUsd:ledger.monthly.micros/1000000 };
  }
  return { ledgerDayUtc:ledger.day, daily:{ requests:ledger.daily.requests, estimatedAndReservedUsd:ledger.daily.micros/1000000 },
    monthly, pendingReservations:pending.length, pendingHeldUsd:held/1000000, providerBillAvailable:false };
}

export function summarizeBudgetLimits(budget, config) {
  const validLimit = n => typeof n === 'number' && Number.isFinite(n) && n >= 0.000001 && n < 100000;
  if (!budget || !config || config.version !== 1 || config.limits?.currency !== 'USD' ||
      !validLimit(config.limits.maxEstimatedCostPerDayUsd) ||
      (config.limits.maxEstimatedCostPerMonthUsd !== undefined && !validLimit(config.limits.maxEstimatedCostPerMonthUsd))) throw TypeError('invalid_budget_limits');
  const detail = (spent,limit) => ({ limitUsd:limit, remainingUsd:Math.max(0,limit-spent), utilizationPercent:Math.round((spent/limit)*10000)/100 });
  return { daily:detail(budget.daily.estimatedAndReservedUsd,config.limits.maxEstimatedCostPerDayUsd),
    monthly:budget.monthly && config.limits.maxEstimatedCostPerMonthUsd !== undefined
      ? detail(budget.monthly.estimatedAndReservedUsd,config.limits.maxEstimatedCostPerMonthUsd) : null };
}

/** Aggregate only known fixed categories and numeric metrics; never echo source rows. */
export function summarizeQuality(rows, { from = null, through = null } = {}) {
  if (!Array.isArray(rows) || rows.length > 100000) throw TypeError('invalid_samples');
  if ((from !== null && !validDay(from)) || (through !== null && !validDay(through)) || (from && through && from > through)) throw TypeError('invalid_period');
  const eligible = rows.filter(row => row && typeof row === 'object' && MODES.has(row.mode) && OUTCOMES.includes(row.outcome));
  const undatedSamples = eligible.filter(row=>sampleDay(row) === null).length;
  const selected = eligible.filter(row => {
    if (!from && !through) return true;
    const day = sampleDay(row);
    return day !== null && (!from || day >= from) && (!through || day <= through);
  });
  const outcomes = Object.fromEntries(OUTCOMES.map(key=>[key,0]));
  const diagnostics = Object.fromEntries(DIAGNOSTICS.map(key=>[key,0]));
  let apiAttempts = 0, apiAttemptSamples = 0;
  for (const row of selected) {
    outcomes[row.outcome]++;
    if (DIAGNOSTICS.includes(row.ai_diag)) diagnostics[row.ai_diag]++;
    if (Number.isSafeInteger(row.api_attempts) && row.api_attempts >= 0 && row.api_attempts <= 1000) {
      apiAttempts += row.api_attempts; apiAttemptSamples++;
    }
  }
  const metrics = Object.fromEntries(METRICS.map(key=>[key,stats(selected.map(row=>row[key]))]));
  return Object.freeze({ schemaVersion:1, samples:selected.length, excludedSamples:rows.length-selected.length, undatedSamples,
    outcomes, diagnostics, metricsMs:metrics,
    apiAttempts:apiAttemptSamples ? apiAttempts : null, apiAttemptSamples,
    costUsd:null, periodFilterAvailable:eligible.length > undatedSamples,
    ...(from || through ? { period:{ from, through, timeZone:'Europe/Warsaw' } } : {}) });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length < 3 || statSync(process.argv[2]).size > 16*1024*1024) throw Error('invalid_input');
    const options = {};
    for (let i=3;i<process.argv.length;i+=2) {
      const flag=process.argv[i], value=process.argv[i+1];
      if (!value || !['--from','--through','--ledger','--budget-config'].includes(flag) || Object.hasOwn(options,flag)) throw Error('invalid_input');
      options[flag]=value;
    }
    const data = JSON.parse(readFileSync(process.argv[2],'utf8').replace(/^\uFEFF/,''));
    const report = summarizeQuality(data,{from:options['--from'] ?? null,through:options['--through'] ?? null});
    let budget = null;
    if (options['--ledger']) {
      if (statSync(options['--ledger']).size > 16*1024*1024) throw Error('invalid_input');
      budget = summarizeBudgetLedger(JSON.parse(readFileSync(options['--ledger'],'utf8').replace(/^\uFEFF/,'')));
    }
    let budgetLimits = null;
    if (options['--budget-config']) {
      if (!budget || statSync(options['--budget-config']).size > 16*1024*1024) throw Error('invalid_input');
      budgetLimits = summarizeBudgetLimits(budget,JSON.parse(readFileSync(options['--budget-config'],'utf8').replace(/^\uFEFF/,'')));
    }
    process.stdout.write(JSON.stringify({ ...report, budget, budgetLimits },null,2)+'\n');
  } catch {
    process.stderr.write('Cannot read valid diagnostic samples.\n');
    process.exitCode = 1;
  }
}
