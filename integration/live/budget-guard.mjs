/**
 * FF-110: locally persisted, cross-process fail-closed budget reservation.
 * Does NOT represent a provider-enforced spending cap: prices are user-supplied
 * and estimates may differ from provider billing. Neither keys nor transcripts
 * nor plain meeting identifiers are written to the ledger.
 */
import {readFileSync,writeFileSync,renameSync,mkdirSync,rmdirSync,unlinkSync,statSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';

const integer=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
const positive=(n)=>typeof n==='number'&&Number.isFinite(n)&&n>0&&n<100000;
const date=(value)=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&!Number.isNaN(Date.parse(value+'T00:00:00Z'));
const money=(usd)=>Math.floor(usd*1_000_000+1e-7);
const keyFor=(meetingId)=>createHash('sha256').update(meetingId,'utf8').digest('hex');
const safeDay=(clock)=>new Date(clock()).toISOString().slice(0,10);

export function estimateInputTokens(context, maxInputTokens = 24576) {
  const bytes = typeof context === 'string' ? Buffer.byteLength(context, 'utf8') : 0;
  const est = Math.ceil(bytes / 3) + 1200;
  const cap = integer(maxInputTokens, 512, 1000000) ? maxInputTokens : 24576;
  return Math.min(cap, Math.max(512, est));
}

function validatePricing(pricing,today){
  if(!pricing||typeof pricing!=='object'||Array.isArray(pricing))throw Error('pricing_unavailable');
  if(!/^[A-Za-z0-9._-]{3,60}$/.test(pricing.modelId??''))throw Error('invalid_budget_model');
  if(!positive(pricing.inputUsdPerMillionTokens)||!positive(pricing.outputUsdPerMillionTokens))throw Error('pricing_unavailable');
  if(!date(pricing.updatedAt)||!date(pricing.validUntil)||pricing.updatedAt>today||pricing.validUntil<today||
     (Date.parse(pricing.validUntil+'T00:00:00Z')-Date.parse(pricing.updatedAt+'T00:00:00Z'))>30*86400000)throw Error('pricing_expired');
  if(typeof pricing.source!=='string'||!/^https:\/\//i.test(pricing.source)||pricing.source.length>300)throw Error('invalid_pricing_source');
  return pricing;
}

export function validateLiveBudgetConfig(input,{today=new Date().toISOString().slice(0,10)}={}) {
  if(!input||typeof input!=='object'||Array.isArray(input)||input.version!==1)throw Error('invalid_budget_config');
  const {limits,pricing}=input;
  if(!limits||!pricing||typeof limits!=='object'||typeof pricing!=='object')throw Error('invalid_budget_config');
  for(const [key,max] of [['maxRequestsPerMinute',600],['maxRequestsPerSession',1000],['maxRequestsPerDay',10000],['maxInputTokens',100000],['maxOutputTokens',10000]]){
    if(!integer(limits[key],1,max))throw Error('invalid_budget_limit_'+key);
  }
  if(limits.maxRequestsPerMinute>limits.maxRequestsPerDay || limits.maxRequestsPerSession>limits.maxRequestsPerDay) throw Error('invalid_budget_limits');
  if(limits.maxOutputTokens<240||limits.maxOutputTokens>2000) throw Error('invalid_output_token_budget');
  if(limits.maxInputTokens<4096)throw Error('invalid_input_token_budget');
  if(!positive(limits.maxEstimatedCostPerMeetingUsd)||!positive(limits.maxEstimatedCostPerDayUsd))throw Error('invalid_budget_amount');
  if(limits.maxEstimatedCostPerMonthUsd!==undefined && (!positive(limits.maxEstimatedCostPerMonthUsd)||money(limits.maxEstimatedCostPerMonthUsd)<1))throw Error('invalid_monthly_budget');
  if(!['USD'].includes(limits.currency))throw Error('invalid_budget_currency');
  validatePricing(pricing,today);
  if(input.additionalPricing!==undefined && !Array.isArray(input.additionalPricing))throw Error('invalid_budget_config');
  const additionalPricing=(input.additionalPricing||[]).map(item=>{
    if(!item||typeof item!=='object'||Array.isArray(item))throw Error('invalid_budget_config');
    return Object.freeze({...item});
  });
  if(additionalPricing.length>50)throw Error('invalid_budget_config');
  if(money(limits.maxEstimatedCostPerMeetingUsd)<1||money(limits.maxEstimatedCostPerDayUsd)<1)throw Error('invalid_budget_amount');
  return Object.freeze({version:1,limits:Object.freeze({...limits}),pricing:Object.freeze({...pricing}),additionalPricing:Object.freeze(additionalPricing)});
}
export function readLiveBudgetConfig(configPath,now=Date.now()){
  if(!configPath||typeof configPath!=='string')throw Error('pricing_unavailable');
  let config;
  try{config=JSON.parse(readFileSync(configPath,'utf8'));}catch{throw Error('pricing_unavailable');}
  return validateLiveBudgetConfig(config,{today:safeDay(()=>now)});
}
function ensureLedger(raw){
  if(!raw||raw.version!==1||!raw.day||!raw.daily||!raw.meetings||!raw.pending||!Array.isArray(raw.lastMinute)) throw Error('budget_ledger_invalid');
  if(!integer(raw.daily.requests,0,1000000)||!integer(raw.daily.micros,0,1e14))throw Error('budget_ledger_invalid');
  for(const m of Object.values(raw.meetings))if(!integer(m.requests,0,1000000)||!integer(m.micros,0,1e14))throw Error('budget_ledger_invalid');
  return raw;
}
export class LiveBudgetGuard{
  #cfg;#path;#clock;
  constructor({config,ledgerPath,clock=()=>Date.now()}={}){
    if(typeof ledgerPath!=='string'||!ledgerPath.trim())throw Error('budget_ledger_path_required');
    this.#cfg=validateLiveBudgetConfig(config,{today:safeDay(clock)});
    this.#path=resolve(ledgerPath);this.#clock=clock;
  }
  get modelId(){return this.#cfg.pricing.modelId;}
  get maxOutputTokens(){return this.#cfg.limits.maxOutputTokens;}
  reloadConfig(nextConfig){
    this.#cfg=validateLiveBudgetConfig(nextConfig,{today:safeDay(this.#clock)});
    return true;
  }
  #locked(action){
    const lock=this.#path+'.lock';
    try{
      mkdirSync(dirname(this.#path),{recursive:true,mode:0o700});
      try{
        mkdirSync(lock);
      }catch(err){
        if(err?.code!=='EEXIST')throw err;
        // Reclaim only genuinely abandoned crash locks using host wall clock age (>15s).
        let reclaimed=false;
        try{
          const st=statSync(lock);
          if(Number.isFinite(st?.mtimeMs)&&(Date.now()-st.mtimeMs)>15000){
            rmdirSync(lock);
            mkdirSync(lock);
            reclaimed=true;
          }
        }catch{}
        if(!reclaimed)throw err;
      }
    }catch{throw Error('budget_unavailable');}
    try{
      let state;
      try{state=JSON.parse(readFileSync(this.#path,'utf8'));}catch(e){
        if(e.code!=='ENOENT')throw Error('budget_ledger_invalid');
        state={version:1,day:safeDay(this.#clock),daily:{requests:0,micros:0},meetings:{},pending:{},lastMinute:[]};
      }
      ensureLedger(state);
      const now=this.#clock(),today=safeDay(this.#clock);
      if(state.day>today)throw Error('budget_clock_rollback');
      const month=today.slice(0,7);
      if(!Object.hasOwn(state,'monthly')){
        const legacyTotal=Object.values(state.meetings).reduce((n,m)=>n+m.micros,0);
        state.monthly={month:state.day.slice(0,7),micros:legacyTotal};
      }
      if(!state.monthly||typeof state.monthly!=='object'||Array.isArray(state.monthly)||!/^\d{4}-\d{2}$/.test(state.monthly.month??'')||!integer(state.monthly.micros,0,1e14))throw Error('budget_ledger_invalid');
      const stateMonth=state.day.slice(0,7);
      if(state.monthly.month>month||state.monthly.month>stateMonth)throw Error('budget_ledger_invalid');
      if(state.monthly.month!==month)state.monthly={month,micros:0};
      if(state.day!==today){
        state.day=today;state.daily={requests:0,micros:0};
        const cutoffMs=Date.parse(today+'T00:00:00Z')-7*86400000;
        const pendingCutMs=Date.parse(today+'T00:00:00Z')-2*86400000;
        const activePendingMeetings=new Set();
        for(const [pid,prec] of Object.entries(state.pending)){
          const pDayMs=prec?.day?Date.parse(prec.day+'T00:00:00Z'):NaN;
          if(Number.isFinite(pDayMs)&&pDayMs<pendingCutMs)delete state.pending[pid];
          else if(prec?.meetingHash)activePendingMeetings.add(prec.meetingHash);
        }
        for(const [mid,m] of Object.entries(state.meetings)){
          if(activePendingMeetings.has(mid))continue;
          const mDayMs=m?.lastDay?Date.parse(m.lastDay+'T00:00:00Z'):NaN;
          if(Number.isFinite(mDayMs)&&mDayMs<cutoffMs)delete state.meetings[mid];
        }
      }
      state.lastMinute=state.lastMinute.filter(t=>integer(t,0,Number.MAX_SAFE_INTEGER)&&t>now-60000&&t<=now);
      const result=action(state,now,today);
      const tmp=this.#path+'.'+randomUUID()+'.tmp';
      try{writeFileSync(tmp,JSON.stringify(state),{encoding:'utf8',flag:'wx',mode:0o600});renameSync(tmp,this.#path);}finally{try{unlinkSync(tmp);}catch{}}
      return result;
    }finally{try{rmdirSync(lock);}catch{}}
  }
  monthlyEstimate(){
    try{return this.#locked(state=>({month:state.monthly.month,usd:state.monthly.micros/1e6,
      limitUsd:this.#cfg.limits.maxEstimatedCostPerMonthUsd??null}));}catch{return null;}
  }
  reserve({meetingId,context,modelId,maxOutputTokens,maxCostUsd,estimatedOutputTokens}={}){
    if(typeof meetingId!=='string'||!meetingId.trim()||meetingId.length>300||typeof context!=='string')return {ok:false,code:'budget_unavailable'};
    try{
      const today=safeDay(this.#clock);
      let pricing;
      try{
        validateLiveBudgetConfig(this.#cfg,{today});
        const wanted=modelId||this.#cfg.pricing.modelId;
        const matches=[this.#cfg.pricing,...this.#cfg.additionalPricing].filter(item=>item.modelId===wanted);
        if(matches.length!==1)throw Error('pricing_unavailable');
        pricing=validatePricing(matches[0],today);
      }catch{return {ok:false,code:'pricing_unavailable'};}
      // Bound the entire input by a conservative byte upper bound, then reserve based on
      // realistic input size + fixed prompt overhead rather than the full 24k ceiling.
      if(Buffer.byteLength(context,'utf8')+4096>this.#cfg.limits.maxInputTokens) return {ok:false,code:'budget_input_too_large'};
      const estInput=estimateInputTokens(context,this.#cfg.limits.maxInputTokens);
      const cappedOut=integer(maxOutputTokens,1,this.#cfg.limits.maxOutputTokens)?maxOutputTokens:this.#cfg.limits.maxOutputTokens;
      const estOut=integer(estimatedOutputTokens,1,cappedOut)?estimatedOutputTokens:cappedOut;
      const held=Math.ceil(estInput*pricing.inputUsdPerMillionTokens +
        estOut*pricing.outputUsdPerMillionTokens);
      if(maxCostUsd!==undefined&&maxCostUsd!==null){
        if(typeof maxCostUsd!=='number'||!Number.isFinite(maxCostUsd)||maxCostUsd<=0||maxCostUsd>5||held>money(maxCostUsd)){
          return {ok:false,code:'budget_cost_limit'};
        }
      }
      const limit=this.#cfg.limits;
      return this.#locked((state,now,day)=>{
        const id=keyFor(meetingId),prev=state.meetings[id],m={requests:prev?.requests??0,micros:prev?.micros??0,lastDay:day};
        if(state.lastMinute.length>=limit.maxRequestsPerMinute||m.requests>=limit.maxRequestsPerSession||state.daily.requests>=limit.maxRequestsPerDay)return {ok:false,code:'budget_rate_limit'};
        if(m.micros+held>money(limit.maxEstimatedCostPerMeetingUsd)||state.daily.micros+held>money(limit.maxEstimatedCostPerDayUsd))return {ok:false,code:'budget_cost_limit'};
        if(limit.maxEstimatedCostPerMonthUsd && state.monthly.micros+held>money(limit.maxEstimatedCostPerMonthUsd))return {ok:false,code:'budget_cost_limit'};
        state.monthly.micros+=held;
        const reservationId=randomUUID();
        m.requests++;m.micros+=held;state.meetings[id]=m;
        state.daily.requests++;state.daily.micros+=held;state.lastMinute.push(now);
        state.pending[reservationId]={day,meetingHash:id,held,estimatedInputTokens:estInput,inputPrice:pricing.inputUsdPerMillionTokens,outputPrice:pricing.outputUsdPerMillionTokens};
        return {ok:true,reservationId,reservedMicros:held,estimatedInputTokens:estInput};
      });
    }catch{return {ok:false,code:'budget_unavailable'};}
  }
  settle({reservationId,usage,refund=false,estimatedOutputTokens=null}={}){
    if(typeof reservationId!=='string')return false;
    try{return this.#locked(state=>{
      const record=state.pending[reservationId];if(!record)return false;
      const applyDelta=delta=>{
        const m=state.meetings[record.meetingHash];
        if(m)m.micros=Math.max(0,m.micros+delta);
        if(state.day===record.day)state.daily.micros=Math.max(0,state.daily.micros+delta);
        if(state.monthly.month===record.day.slice(0,7))state.monthly.micros=Math.max(0,state.monthly.micros+delta);
      };
      if(refund===true){
        applyDelta(-record.held);
      } else if(usage&&integer(usage.input_tokens,0,10000000)&&integer(usage.output_tokens,0,1000000)){
        const inputPrice=record.inputPrice??this.#cfg.pricing.inputUsdPerMillionTokens;
        const outputPrice=record.outputPrice??this.#cfg.pricing.outputUsdPerMillionTokens;
        if(!positive(inputPrice)||!positive(outputPrice))throw Error('budget_ledger_invalid');
        const measured=Math.ceil(usage.input_tokens*inputPrice+usage.output_tokens*outputPrice);
        applyDelta(measured-record.held);
      } else if(integer(estimatedOutputTokens,0,1000000)){
        const inputPrice=record.inputPrice??this.#cfg.pricing.inputUsdPerMillionTokens;
        const outputPrice=record.outputPrice??this.#cfg.pricing.outputUsdPerMillionTokens;
        if(!positive(inputPrice)||!positive(outputPrice))throw Error('budget_ledger_invalid');
        const estIn=integer(record.estimatedInputTokens,0,10000000)?record.estimatedInputTokens:this.#cfg.limits.maxInputTokens;
        const measured=Math.min(record.held,Math.ceil(estIn*inputPrice+estimatedOutputTokens*outputPrice));
        applyDelta(measured-record.held);
      }
      // Unverified crash or unknown settle without refund/usage keeps full conservative hold.
      delete state.pending[reservationId];return true;
    });}catch{return false;}
  }
}
