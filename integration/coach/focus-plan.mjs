import {unsafeAdvice,weakSignal} from './coach-evidence.mjs';

const measures={
  endings:{label:'Cichnące końcówki fraz',unit:'%',read:r=>r.voiceCoach?.objectiveMeasurements?.endingFadePct},
  hedging:{label:'Zmiękczenia na 100 słów',unit:'',read:r=>r.executiveCoach?.rhetoricMetrics?.hedgingPer100Words},
  bluf:{label:'Czas do rekomendacji',unit:'s',read:r=>r.meetingPerformanceCoach?.blufSource==='aligned_words'?
    r.meetingPerformanceCoach.blufLatencyAvgSec:null},
  diction:{label:'Dykcja w ocenie AI',unit:'/5',read:r=>r.voiceCoach?.subjectiveObservations?.dictionScore},
  intonation:{label:'Intonacja w ocenie AI',unit:'/5',read:r=>r.voiceCoach?.subjectiveObservations?.intonationScore}
};
const usable=r=>r?.audioCoverage?.confirmed===true&&!r.isSimulation&&!r.voiceCoach?.audioQualityBlocked&&
  !weakSignal(r.voiceCoach?.objectiveMeasurements)&&!['text_only','pdf_only'].includes(r.analysisMode);
const value=(r,id)=>{
  const n=measures[id]?.read(r);
  return Number.isFinite(n)?n:null;
};
const signalMetric={ending_fade:'endings',logical_stress:'intonation',pace_rush:null,audible_breath:null};
const signalTitle={ending_fade:'Utrzymaj głośność do końca',logical_stress:'Wyróżnij kluczowe słowo',
  pace_rush:'Zwolnij na ważnym fragmencie',audible_breath:'Zaplanuj pauzę między frazami'};
const habitExercise={
  endings:['Utrzymaj głośność do końca','W obu próbach słychać ostatnią sylabę po jednokrotnym odsłuchu.'],
  bluf:['Zacznij od decyzji','Rekomendacja pada w pierwszych 5 sekundach.'],
  hedging:['Powiedz wprost, co proponujesz','W pierwszym zdaniu usuń zbędne „chyba” lub „maybe”. Zachowaj rzeczywistą niepewność.']
};

export function buildFocusPlan(current,reports=[]){
  if(!usable(current))return null;
  const previous=reports.filter(r=>usable(r)&&r.meetingId&&current.meetingId&&r.meetingId!==current.meetingId&&
    r.profileId===current.profileId&&r.language===current.language&&r.analysisMode===current.analysisMode&&
    Date.parse(r.generatedAtUtc)<Date.parse(current.generatedAtUtc))
    .sort((a,b)=>Date.parse(b.generatedAtUtc)-Date.parse(a.generatedAtUtc))[0];
  const followUp=[];
  for(const item of previous?.focusPlan?.items||[]){
    const id=item.metric;
    if(!Object.hasOwn(measures,id)||followUp.some(f=>f.id===id))continue;
    const before=value(previous,id);
    if(before===null)continue;
    const comparable=id!=='bluf'||(current.meetingPerformanceCoach?.timingMethod&&
      current.meetingPerformanceCoach.timingMethod===previous.meetingPerformanceCoach?.timingMethod);
    const now=comparable?value(current,id):null;
    followUp.push({id,label:measures[id].label,unit:measures[id].unit,before,now,
      change:now===null?null:Number((now-before).toFixed(2)),previousDate:previous.generatedAtUtc});
  }
  const items=[];
  function add(row){
    if(items.length>=3||items.some(x=>x.id===row.id||x.exercise===row.exercise)||unsafeAdvice(JSON.stringify(row)))return;
    items.push({...row,minutes:5,value:value(current,row.metric),label:measures[row.metric]?.label,unit:measures[row.metric]?.unit});
  }
  const recurring=new Set(current.memory?.history90?.recurringKinds?.map(x=>x.kind));
  const signals=(current.voiceReview?.signals||[]).filter(s=>s.turnId&&s.kind!=='delivery_strength'&&s.exercise&&s.criterion);
  const rank=s=>4*Number(recurring.has(s.kind))+2*Number(s.repeated===true)+Number(['azure_checked','word_checked'].includes(s.source));
  const sorted=signals.sort((a,b)=>rank(b)-rank(a));
  const addSignal=s=>add({id:s.kind==='ending_fade'?'endings':s.kind,title:signalTitle[s.kind]||'Sprawdź wymowę „'+s.word+'”',
    observation:s.note,original:s.word,exercise:s.exercise,criterion:s.criterion,startMs:s.startMs,turnId:s.turnId,
    metric:Object.hasOwn(signalMetric,s.kind)?signalMetric[s.kind]:'diction',repeated:s.repeated,recurring:recurring.has(s.kind)});
  if(sorted.length)addSignal(sorted[0]);
  for(const h of current.memory?.open||[]){
    if(!Object.hasOwn(habitExercise,h.id))continue;
    const [title,criterion]=habitExercise[h.id];
    add({id:h.id,title,observation:'Wzorzec powtórzył się w poprzednich analizach.',exercise:h.text,criterion,metric:h.id,recurring:true});
  }
  for(const moment of current.lesson?.moments||[]){
    const rw=current.executiveCoach?.rewrites?.find(x=>x.turnId===moment.turnId);
    if(!rw?.originalUtterance||!rw.improvedExecutiveVersion)continue;
    add({id:'bluf',title:'Zacznij od decyzji',observation:rw.weaknessReason||rw.rationale,turnId:moment.turnId,
      startMs:moment.startMs,original:rw.originalUtterance,reference:rw.delivery?.improvedExecutiveVersion||rw.improvedExecutiveVersion,
      exercise:'Nagraj dwie wersje tej odpowiedzi. W drugiej podaj decyzję, powód i następny krok.',
      criterion:'Zacznij od rekomendacji w ciągu 5 sekund. Zachowaj liczby i terminy.',metric:'bluf'});
    break;
  }
  for(const s of sorted.slice(1))addSignal(s);
  return items.length||followUp.length?{items,followUp}:null;
}
