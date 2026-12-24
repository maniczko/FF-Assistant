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
  const thesis=aligned?alignedWords.find(w=>/^(rekomenduję|proponuję|decyduję|recommend|propose)$/i.test(w.text)):null;
  return {status:'measured',durationSec,paceWpm:pace>0 && pace<=320?pace:null,
    blufLatencySec:thesis ? thesis.startMs/1000 : null,syllableRateHz:m.syllableRateHz,
    pauseCount600ms:m.pauseCount600ms,pitchMeanHz:m.pitchMeanHz,endingFadeCount:m.endingFadeCount,
    fadePct:m.evaluatedEndings ? m.endingCadenceDropPct:null, onset:m.phonation?.dominantOnset??null,
    hnrDb:m.phonation?.hnrDbMedian??null,integratedLufs:m.integratedLufs,rhetoricalPauseRatioPct:m.rhetoricalPauseRatioPct};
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
    const m=takeMetrics(a,w.text);
    if(m.status!=='measured') continue;
    w.metrics={...m,paceDelta:delta(baseline?.map?.wpm,m.paceWpm),pitchDeltaHz:delta(baseline?.map?.pitchMeanHz,m.pitchMeanHz)};
  }
}

export function compareTakes(a,b,{sameContent=false,sameSetup=false}={}) {
  const compatible=a?.status==='measured' && b?.status==='measured' && b.durationSec>=20 && b.durationSec<=40 &&
    a.durationSec>=0.5*b.durationSec && a.durationSec<=2*b.durationSec && sameContent===true && sameSetup===true;
  const rows=['paceWpm','syllableRateHz','pauseCount600ms','fadePct','onset','hnrDb','blufLatencySec'].map(key=>({
    key,a:a?.[key]??null,b:b?.[key]??null,delta:compatible?delta(a[key],b[key]):null
  }));
  return {status:compatible?'comparable':'not_evaluated',rows,
    reason:!a?'Brak pomiaru wybranej wypowiedzi. Nagraj nową parę A i B.':!compatible?
      'Porównanie wymaga zgodnej treści, podobnej długości, tego samego toru i dobrej jakości. Próba B musi trwać 20–40 s.':
      'Zmiana B względem A. Brak danych nie oznacza poprawy.'};
}

const habits=[
  ['hedging',r=>r.executiveCoach?.rhetoricMetrics?.hedgingPer100Words,2,'Podaj decyzję przed uzasadnieniem. Usuń zbędne zmiękczenia.'],
  ['endings',r=>r.voiceCoach?.objectiveMeasurements?.endingFadePct,25,'Powtórz główną frazę z pauzą przed akcentem i sprawdź czytelność końcówki.'],
  ['bluf',r=>r.meetingPerformanceCoach?.blufLatencyAvgSec,8,'Przenieś rekomendację do pierwszego zdania i powtórz ją w 30 sekund.']
];
export function lessonMemory(current,reports,baseline) {
  const previous=reports.filter(r=>r.profileId===current.profileId && r.meetingId!==current.meetingId &&
    r.analysisMode===current.analysisMode && r.isSimulation===current.isSimulation && r.generatedAtUtc<current.generatedAtUtc &&
    r.language===current.language && r.evidence && !r.voiceCoach?.audioQualityBlocked)
    .sort((a,b)=>b.generatedAtUtc.localeCompare(a.generatedAtUtc)).slice(0,3);
  const trends=habits.map(([id,get,threshold,text])=>{
    const values=previous.map(get).filter(Number.isFinite), before=median(values), now=get(current);
    return {id,before,now:now??null,n:values.length,delta:delta(before,now),text,
      recurring:Number.isFinite(now) && now>=threshold && values.slice(0,2).some(x=>x>=threshold)};
  }).filter(x=>Number.isFinite(x.now));
  const m=current.voiceCoach?.objectiveMeasurements;
  return {trends,open:trends.filter(t=>t.recurring).slice(0,2),
    baseline:m && !current.voiceCoach?.audioQualityBlocked && baseline?{date:baseline.createdAtUtc,paceDelta:delta(baseline.map.wpm,m.paceWpm),
    pitchDeltaHz:delta(baseline.map.pitchMeanHz,m.pitchMeanHz)}:null};
}
