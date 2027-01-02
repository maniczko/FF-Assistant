import { mapSlicedMsToOriginalMs } from './session-catalog.mjs';
import { fold, parseRange, unsafeAdvice, weakSignal } from './coach-evidence.mjs';
const obj=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)});
const arr=(items,maxItems)=>maxItems?{type:'array',items,maxItems}:{type:'array',items};
const str={type:'string'}, stamp={type:['integer','null']};
const score={type:['number','null'],enum:[null,1,1.5,2,2.5,3,3.5,4,4.5,5]};
export const AUDIO_SCHEMA=obj({voiceCoach:obj({
  status:{type:'string',enum:['evaluated','not_evaluated']},
  objectiveMeasurements:obj({fillerWordCount:stamp}),
  subjectiveObservations:obj({dictionScore:score,intonationScore:score,sentenceEndingsQualityScore:score,timbreScore:score,
    timbreSummary:str,strengthToKeep:str,strengthTimeMs:stamp,
    motorFixes:arr(obj({title:str,rootCause:str,drill:str,targetCue:str}),2),
    phonationOnset:obj({dominant:str,examples:arr(obj({time:str,type:str}),5)}),
    notes:arr(str,5),
    timings:arr(obj({turnId:str,words:arr(obj({text:str,startMs:stamp,endMs:stamp}),40)}),12),
    events:arr(obj({targetSound:str,heardSound:str,turnId:{type:['string','null']},startMs:stamp,endMs:stamp,kind:str,word:str,expectedWord:str,note:str,
      correction:str,exercise:str,criterion:str,confidence:{type:'string',enum:['low','high']},asrSuspect:{type:'boolean'}}),12)
  })
})});
const clock=ms=>String(Math.floor(ms/60000)).padStart(2,'0')+':'+String(Math.floor(ms/1000)%60).padStart(2,'0');
// One rule for the report, orthophony, detected stress and the listening panel.
export function matchEvent(e,windows){
  if(!e || e.confidence!=='high' || e.asrSuspect===true || !fold(e.word) ||
    !Number.isInteger(e.startMs) || !Number.isInteger(e.endMs) || e.startMs<0 || e.endMs<=e.startMs ||
    unsafeAdvice(JSON.stringify(e)) || /sk-(?:proj|live|svcacct)-|SYSTEM PROMPT|SOURCE_TEXT/i.test(JSON.stringify(e)))return null;
  const exactHits=windows.filter(w=>w.turnId===e.turnId && e.startMs>=w.localStartMs && e.endMs<=w.localEndMs &&
    (' '+fold(w.text)+' ').includes(' '+fold(e.word)+' '));
  const jitterHits=exactHits.length?exactHits:windows.filter(w=>w.turnId===e.turnId &&
    e.startMs>=w.localStartMs-350 && e.endMs<=w.localEndMs+350 &&
    Math.min(e.endMs,w.localEndMs)-Math.max(e.startMs,w.localStartMs)>=Math.min(150,Math.max(1,(e.endMs-e.startMs)*0.5)) &&
    (' '+fold(w.text)+' ').includes(' '+fold(e.word)+' '));
  if(jitterHits.length!==1)return null;
  const w=jitterHits[0];
  const clampedStart=Math.max(e.startMs,w.localStartMs), clampedEnd=Math.min(e.endMs,w.localEndMs);
  const startMs=w.sourceStartMs+clampedStart-w.localStartMs;
  const words=(w.words||[]).filter(t=>fold(t.text)===fold(e.word)&&Math.abs(t.startMs-startMs)<=650);
  if(w.words?.length && words.length!==1)return null;
  return {w,word:words[0],startMs:words[0]?.startMs??startMs,endMs:words[0]?.endMs??(startMs+clampedEnd-clampedStart)};
}

export function alignOnsets(report,spans=[],windows=[]){
  const ph=report.voiceCoach?.objectiveMeasurements?.phonation;
  if(!ph?.onsets)return;
  ph.onsets=ph.onsets.flatMap(o=>{
    if(!Number.isFinite(o.tMs)||o.tMs<0)return [];
    const sp=spans?.find(s=>s.slicedStartMs<=o.tMs&&s.slicedEndMs>o.tMs);
    if(!sp && spans?.length)return [];
    const tMs=sp?mapSlicedMsToOriginalMs(o.tMs,[sp]):o.tMs;
    if(tMs>=report.sourceDurationMs && report.sourceDurationMs>0)return [];
    return [{...o,tMs}];
  });
  const ai=report.voiceCoach?.subjectiveObservations?.phonationOnsetAi||[];
  for(const x of ai){
    const [min,sec]=x.time.split(':').map(Number), t=(60*min+sec)*1000;
    const matches=ph.onsets.filter(o=>o.tMs>=t&&o.tMs<t+1000&&o.type!=='consonant'&&
      (!windows.length||windows.some(w=>w.sourceStartMs<=o.tMs&&o.tMs<w.sourceEndMs)));
    x.agreement=matches.length!==1?'unknown':matches[0].type===x.type?'consistent':'disputed';
    if(matches.length===1)x.timestampMs=matches[0].tMs;
  }
}

export function mergeAudio(terra,voice,spans,windows,metrics,duration) {
  const vc=structuredClone(voice||{status:'not_evaluated'});
  const o=vc.subjectiveObservations;
  const result={...terra,voiceCoach:vc,prosody:{observations:[]},polishCoach:{...terra?.polishCoach,audioObservations:[]}};
  if(!o || weakSignal(metrics) || vc.status==='not_evaluated') {vc.subjectiveObservations=null;return result;}
  const map=(t,end=false)=>{
    if(!Number.isFinite(t)||t<0||t>duration) return null;
    if(!spans?.length) return t;
    const sp=spans.find(s=>end?t>s.slicedStartMs && t<=s.slicedEndMs:t>=s.slicedStartMs && t<s.slicedEndMs);
    return sp ? mapSlicedMsToOriginalMs(t,[sp]) : null;
  };
  if(spans?.length) {
    o.notes=(o.notes||[]).map(s=>{
      const r=parseRange(s);
      if(!r) return '';
      const sp=spans.find(p=>r.startMs>=p.slicedStartMs-1000 && r.endMs<=p.slicedEndMs+1000
        && Math.min(r.endMs,p.slicedEndMs)-Math.max(r.startMs,p.slicedStartMs)>=Math.min(500,Math.max(1,(r.endMs-r.startMs)*0.5)));
      if(!sp) return '';
      const cStart=Math.max(r.startMs,sp.slicedStartMs), cEnd=Math.min(r.endMs,sp.slicedEndMs);
      if(cEnd<=cStart) return '';
      const origStart=map(cStart), origEnd=map(cEnd,true);
      if(origStart==null || origEnd==null || origEnd<=origStart) return '';
      const innerStart=Math.ceil(origStart/1000)*1000, innerEnd=Math.floor(origEnd/1000)*1000;
      const dispStart=innerStart<innerEnd ? innerStart : origStart;
      const dispEnd=innerStart<innerEnd ? innerEnd : Math.max(origStart+1000,origEnd);
      return s.replace(/^\d+:\d\d\s*[–-]\s*\d+:\d\d/,clock(dispStart)+'–'+clock(dispEnd));
    });
    o.strengthTimeMs=map(o.strengthTimeMs);
  }
  if(o.phonationOnset) o.phonationOnset.examples=(o.phonationOnset.examples||[]).flatMap(x=>{
    if(!/^\d+:[0-5]\d$/.test(x.time)) return [];
    const [m,s]=x.time.split(':').map(Number), t=map((m*60+s)*1000);
    return t==null?[]:[{...x,time:clock(t)}];
  });
  for(const e of o.events||[]) {
    const match=matchEvent(e,windows);
    if(!match || e.endMs>duration)continue;
    const {w}=match;
    const timestampMs=match.word?.startMs??map(e.startMs);
    if(timestampMs==null || (Number.isFinite(w.sourceStartMs) && timestampMs!==match.startMs))continue;
    if(e.kind==='logical_stress') result.prosody.observations.push({...e,quote:w.text,stressedWord:e.word,timestampMs});
    else if(['ending_swallowing','nasal_endings','sibilant_series_merge','consonant_cluster_reduction','vowel_reduction','lexical_stress'].includes(e.kind)) result.polishCoach.audioObservations.push({...e,category:e.kind,timestampMs});
  }
  return result;
}
