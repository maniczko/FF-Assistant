import { computeVadAndAcoustics } from './vad-segmenter.mjs';
import { weakSignal, fold } from './coach-evidence.mjs';

export const delta=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)?Number((b-a).toFixed(2)):null;
const median=values=>{
  const a=values.filter(Number.isFinite).sort((a,b)=>a-b);
  return a.length ? (a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2 : null;
};
export function takeMetrics(analysis,transcript='',alignedWords=[]) {
  const m=analysis.objectiveMetrics, durationSec=analysis.durationMs/1000;
  if(weakSignal(m)||durationSec<1 || !analysis.speechMs) return {status:'not_evaluated',durationSec};
  const words=fold(transcript).split(' ').filter(Boolean);
  const pace=words.length && durationSec ? Math.round(words.length*60/durationSec) : null;
  const aligned=words.length>0 && alignedWords.length===words.length &&
    alignedWords.every((w,i)=>fold(w.text)===words[i] && Number.isFinite(w.startMs) && w.startMs>=0 &&
      w.startMs<analysis.durationMs && (!i||w.startMs>alignedWords[i-1].startMs));
  const thesis=aligned?alignedWords.find((w,i)=>/^(rekomenduję|proponuję|decyduję|recommend|propose)$/i.test(fold(w.text)) &&
    !['nie','not','never','cannot'].includes(words[i-1])):null;
  const hedges=words.filter(w=>['chyba','może','jakby','maybe','perhaps','probably'].includes(w)).length;
  return {status:'measured',durationSec,hedgingPer100Words:words.length?Number((100*hedges/words.length).toFixed(2)):null,paceWpm:pace>0 && pace<=320?pace:null,
    blufLatencySec:thesis ? thesis.startMs/1000 : null,syllableRateHz:m.syllableRateHz,
    pauseCount600ms:m.pauseCount600ms,pitchMeanHz:m.pitchMeanHz,endingFadeCount:m.endingFadeCount,
    fadePct:m.evaluatedEndings ? m.endingCadenceDropPct:null, onset:m.phonation?.dominantOnset??null,
    hnrDb:m.phonation?.hnrDbMedian??null,integratedLufs:m.integratedLufs,rhetoricalPauseRatioPct:m.rhetoricalPauseRatioPct};
}

export function practiceMetricsFor(analysis,args={}){
  const words=args.wordTimes;
  const text=String(args.transcriptText||'').trim();
  if(!Array.isArray(words)||!words.length)return takeMetrics(analysis,text);
  if(words.length>1000||words.some((w,i)=>!w||typeof w.text!=='string'||!fold(w.text)||
      !Number.isInteger(w.startMs)||w.startMs<0||!Number.isInteger(w.endMs)||w.endMs<=w.startMs||
      w.endMs>analysis.durationMs||(i>0&&w.startMs<words[i-1].endMs)))throw Error('invalid_word_timing');
  const fromWords=words.map(w=>w.text).join(' ');
  if(text && fold(fromWords)!==fold(text))throw Error('no_matching_word_timing');
  return takeMetrics(analysis,text||fromWords,words);
}

export function measureCandidates(windows,pcm,report,baseline) {
  if(!pcm?.samples) return;
  const sr=pcm.sampleRateHz;
  const selected=new Set();
  for(const rw of (report?.executiveCoach?.rewrites||[]).slice(0,8)) {
    const key=fold(rw.originalUtterance);
    const matches=windows.filter(w=>key && (!rw.turnId||w.turnId===rw.turnId) && fold(w.text).includes(key));
    if(matches.length===1) selected.add(matches[0]);
  }
  for(const w of selected) {
    if(w.localEndMs-w.localStartMs>60000 || w.localEndMs-w.localStartMs<1000) continue;
    const samples=pcm.samples.subarray(Math.round(sr*w.localStartMs/1000),Math.round(sr*w.localEndMs/1000));
    const a=computeVadAndAcoustics({pcm16Samples:samples,sampleRateHz:sr});
    const m=takeMetrics(a,w.text,w.alignedWords);
    if(m.status!=='measured') continue;
    w.metrics={...m,paceDelta:delta(baseline?.map?.wpm,m.paceWpm),pitchDeltaHz:delta(baseline?.map?.pitchMeanHz,m.pitchMeanHz)};
  }
}

export function compareTakes(a,b,{sameContent=false,sameSetup=false,mode='strict'}={}) {
  const isMeetingVsDrill = mode === 'meeting_vs_drill';
  const strictOk = a?.status==='measured' && b?.status==='measured' && b.durationSec>=20 && b.durationSec<=40 &&
    a.durationSec>=0.5*b.durationSec && a.durationSec<=2*b.durationSec && sameContent===true && sameSetup===true;
  const meetingDrillOk = isMeetingVsDrill && a?.status==='measured' && b?.status==='measured' &&
    a.durationSec>=4 && b.durationSec>=8 && b.durationSec<=45 && sameContent===true;
  const compatible = isMeetingVsDrill ? meetingDrillOk : strictOk;
  const rows=['paceWpm','syllableRateHz','pauseCount600ms','fadePct','onset','hnrDb','blufLatencySec','hedgingPer100Words'].map(key=>({
    key,a:a?.[key]??null,b:b?.[key]??null,delta:compatible?delta(a[key],b[key]):null
  }));
  const setupDifferenceNote = (isMeetingVsDrill && compatible && !sameSetup)
    ? 'Porównanie orientacyjne: fragment ze spotkania (A) vs nagranie treningowe (B) — różne warunki mikrofonowe mogą wpływać na barwę i HNR.'
    : null;
  return {
    status: compatible ? (isMeetingVsDrill && !sameSetup ? 'comparable_approximate' : 'comparable') : 'not_evaluated',
    mode: isMeetingVsDrill ? 'meeting_vs_drill' : 'strict',
    setupDifferenceNote,
    rows,
    reason: !a
      ? 'Brak pomiaru wybranej wypowiedzi. Nagraj nową parę A i B.'
      : !compatible
        ? (isMeetingVsDrill
            ? 'Porównanie ze spotkaniem wymaga potwierdzenia tej samej treści oraz nagrania próby B o długości 8–45 s (fragment A >= 4 s).'
            : 'Porównanie wymaga zgodnej treści, podobnej długości, tego samego toru i dobrej jakości. Próba B musi trwać 20–40 s.')
        : (setupDifferenceNote || 'Zmiana B względem A. Brak danych nie oznacza poprawy.')
  };
}

const habits=[
  ['hedging',r=>r.executiveCoach?.rhetoricMetrics?.hedgingPer100Words,2,'Podaj decyzję przed uzasadnieniem. Usuń zbędne zmiękczenia.'],
  ['endings',r=>r.voiceCoach?.objectiveMeasurements?.endingFadePct,25,'Powtórz główną frazę z pauzą przed akcentem i sprawdź czytelność końcówki.'],
  ['bluf',r=>r.meetingPerformanceCoach?.blufLatencyAvgSec,8,'Przenieś rekomendację do pierwszego zdania i powtórz ją w 30 sekund.']
];
export function meetingGroup(title){
  const words=' '+String(title??'').toLowerCase().normalize('NFC').replace(/[^\p{L}\d:]+/gu,' ')+' ';
  const matches=[
    ['individual',/ (?:1:1|1 on 1|one on one|rozmowa indywidualna) /],
    ['status',/ (?:daily|stand up|standup|status|statusowe|statusowy|weekly update) /],
    ['negotiation',/ (?:negocjacje|negocjacji|negotiations?) /],
    ['steering',/ (?:komitet sterujący|steering committee|steerco) /],
    ['workshop',/ (?:warsztat|warsztaty|workshops?) /],
    ['escalation',/ (?:eskalacja|eskalacyjne|escalation) /]
  ].filter(([,pattern])=>pattern.test(words));
  return matches.length===1?matches[0][0]:null;
}

function skillProfile(rows){
  const scores=['dictionScore','intonationScore','sentenceEndingsQualityScore','timbreScore'].flatMap(key=>{
    const values=rows.map(r=>r.voiceCoach?.subjectiveObservations?.[key])
      .filter(x=>Number.isFinite(x)&&x>=1&&x<=5);
    return values.length>=3?[{key,n:values.length,value:median(values)}]:[];
  });
  return {n:rows.length,scores};
}

function voiceHistory(current,past90,series){
  const valid=r=>r.meetingId && r.audioCoverage?.confirmed===true && r.audioCoverage.complete===true &&
    !r.voiceCoach?.audioQualityBlocked && r.evidence;
  if(!valid(current)||!current.profileId||!current.language)return {sounds:[],checkpoints:[]};
  const prior=past90.filter(valid);
  function pairs(r){
    const map=new Map();
    for(const x of r.voiceReview?.signals||[]){
      const {target,heard}=x.soundPair||{};
      if(!x.repeated||!x.turnId||x.kind==='delivery_strength'||!target||!heard||target===heard)continue;
      map.set(JSON.stringify([target,heard]),{target,heard,word:x.word});
    }
    return map;
  }
  const earlier=prior.map(pairs);
  const sounds=[...pairs(current)].map(([key,pair])=>({...pair,meetings:1+earlier.filter(m=>m.has(key)).length}))
    .filter(x=>x.meetings>=2).sort((a,b)=>b.meetings-a.meetings).slice(0,3);
  const checkpoints=[];
  const age=r=>(Date.parse(current.generatedAtUtc)-Date.parse(r.generatedAtUtc))/86400000;
  for(const [days,tolerance] of [[7,2],[14,3],[30,5]]){
    const options=prior.filter(r=>Math.abs(age(r)-days)<=tolerance)
      .sort((a,b)=>Math.abs(age(a)-days)-Math.abs(age(b)-days));
    for(const r of options){
      const metrics=series.flatMap(([key,get])=>{
        const before=get(r),now=get(current),change=delta(before,now);
        return change===null?[]:[{key,before,now,change}];
      });
      if(metrics.length){checkpoints.push({days,date:r.generatedAtUtc.slice(0,10),metrics});break;}
    }
  }
  const rows=[current,...prior].filter(r=>r.voiceCoach?.status==='evaluated');
  const profile=skillProfile(rows);
  const groups=[];
  for(const key of new Set(rows.map(r=>r.meetingGroup).filter(Boolean))){
    const group=skillProfile(rows.filter(r=>r.meetingGroup===key));
    if(group.scores.length)groups.push({key,...group});
  }
  return {sounds,checkpoints,profile,groups};
}

export function lessonMemory(current,reports,baseline) {
  const previous=reports.filter(r=>r.profileId===current.profileId && r.meetingId!==current.meetingId &&
    r.analysisMode===current.analysisMode && r.isSimulation===current.isSimulation && r.generatedAtUtc<current.generatedAtUtc &&
    r.language===current.language && r.evidence && !r.voiceCoach?.audioQualityBlocked)
    .sort((a,b)=>b.generatedAtUtc.localeCompare(a.generatedAtUtc));
  const ids=new Set();
  const recent=previous.filter(r=>{
    if(!r.meetingId||ids.has(r.meetingId)||r.audioCoverage?.complete===false)return false;
    ids.add(r.meetingId); return true;
  }).slice(0,3);
  const meetings=new Set();
  const past90=previous.filter(r=>{
    const days=(Date.parse(current.generatedAtUtc)-Date.parse(r.generatedAtUtc))/86400000;
    if(!Number.isFinite(days)||days<0||days>90||meetings.has(r.meetingId)||r.audioCoverage?.complete===false)return false;
    meetings.add(r.meetingId);
    return true;
  });
  const series=[
    ['paceWpm',r=>r.voiceCoach?.objectiveMeasurements?.paceWpm],
    ['fadePct',r=>r.voiceCoach?.objectiveMeasurements?.endingFadePct],
    ['pressureWpm',r=>r.voiceReview?.pressure?.challenge],
    ['diction',r=>r.audioCoverage?.confirmed?r.voiceCoach?.subjectiveObservations?.dictionScore:null],
    ['intonation',r=>r.audioCoverage?.confirmed?r.voiceCoach?.subjectiveObservations?.intonationScore:null]
  ];
  const history=series.map(([key,get])=>{
    const values=past90.map(get).filter(Number.isFinite),now=get(current);
    return {key,n:values.length,median:median(values),now,change:delta(median(values),now)};
  }).filter(x=>x.n>=2 && Number.isFinite(x.now));
  const recurrent=new Map();
  for(const r of past90){
    const unique=new Set((r.voiceReview?.signals||[]).filter(s=>s.kind!=='delivery_strength').map(s=>s.kind));
    for(const k of unique)recurrent.set(k,(recurrent.get(k)||0)+1);
  }
  const recurringKinds=[...new Set((current.voiceReview?.signals||[]).map(s=>s.kind))]
    .filter(k=>recurrent.has(k)).map(kind=>({kind,previousCount:recurrent.get(kind)}));
  const trends=habits.map(([id,get,threshold,text])=>{
    const compatible=recent.map(r=>id==='bluf' && r.meetingPerformanceCoach?.blufSource!==current.meetingPerformanceCoach?.blufSource?null:get(r));
    const values=compatible.filter(Number.isFinite), before=median(values), now=get(current);
    return {id,before,now:now??null,n:values.length,delta:delta(before,now),text,
      recurring:Number.isFinite(now) && now>=threshold && compatible.slice(0,2).some(x=>Number.isFinite(x)&&x>=threshold)};
  }).filter(x=>Number.isFinite(x.now));
  const m=current.voiceCoach?.objectiveMeasurements;
  return {history90:{...voiceHistory(current,past90,series),meetings:past90.length,history,recurringKinds},trends,open:trends.filter(t=>t.recurring).slice(0,2),
    baseline:m && !current.voiceCoach?.audioQualityBlocked && baseline?.map?{
      date:baseline.createdAtUtc,
      paceDelta:delta(baseline.map.wpm,m.paceWpm),
      pitchDeltaHz:delta(baseline.map.pitchMeanHz,m.pitchMeanHz),
      endingFadeDeltaPct:delta(baseline.map.endingCadenceDropPct,m.endingCadenceDropPct),
      pauseDeltaMs:delta(baseline.map.avgPauseMs,m.avgPauseMs)
    }:null};
}
