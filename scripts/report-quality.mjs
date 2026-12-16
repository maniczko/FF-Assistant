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
      if (!value || !['--from','--through'].includes(flag) || Object.hasOwn(options,flag)) throw Error('invalid_input');
      options[flag]=value;
    }
    const data = JSON.parse(readFileSync(process.argv[2],'utf8').replace(/^\uFEFF/,''));
    process.stdout.write(JSON.stringify(summarizeQuality(data,{from:options['--from'] ?? null,through:options['--through'] ?? null}),null,2)+'\n');
  } catch {
    process.stderr.write('Cannot read valid diagnostic samples.\n');
    process.exitCode = 1;
  }
}
