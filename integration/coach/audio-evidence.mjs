import { mapSlicedMsToOriginalMs } from './session-catalog.mjs';
import { parseRange, weakSignal } from './coach-evidence.mjs';
const obj=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)});
const arr=items=>({type:'array',items});
const str={type:'string'}, stamp={type:['integer','null']};
const score={type:['number','null'],enum:[null,1,1.5,2,2.5,3,3.5,4,4.5,5]};
export const AUDIO_SCHEMA=obj({voiceCoach:obj({
  status:{type:'string',enum:['evaluated','not_evaluated']},
  objectiveMeasurements:obj({fillerWordCount:stamp}),
  subjectiveObservations:obj({dictionScore:score,intonationScore:score,sentenceEndingsQualityScore:score,timbreScore:score,
    timbreSummary:str,strengthToKeep:str,strengthTimeMs:stamp,
    motorFixes:arr(obj({title:str,rootCause:str,drill:str,targetCue:str})),
    phonationOnset:obj({dominant:str,examples:arr(obj({time:str,type:str}))}),
    notes:arr(str),
    events:arr(obj({turnId:{type:['string','null']},startMs:stamp,endMs:stamp,kind:str,word:str,expectedWord:str,note:str,
      correction:str,exercise:str,criterion:str,confidence:{type:'string',enum:['low','high']},asrSuspect:{type:'boolean'}}))
  })
})});
const clock=ms=>String(Math.floor(ms/60000)).padStart(2,'0')+':'+String(Math.floor(ms/1000)%60).padStart(2,'0');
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
      if(!r || !spans.some(p=>r.startMs>=p.slicedStartMs && r.endMs<=p.slicedEndMs)) return '';
      return s.replace(/^\d+:\d\d\s*[–-]\s*\d+:\d\d/,clock(map(r.startMs))+'–'+clock(map(r.endMs,true)));
    });
    o.strengthTimeMs=map(o.strengthTimeMs);
  }
  if(o.phonationOnset) o.phonationOnset.examples=(o.phonationOnset.examples||[]).flatMap(x=>{
    if(!/^\d+:[0-5]\d$/.test(x.time)) return [];
    const [m,s]=x.time.split(':').map(Number), t=map((m*60+s)*1000);
    return t==null?[]:[{...x,time:clock(t)}];
  });
  for(const e of o.events||[]) {
    const w=windows.find(x=>x.turnId===e.turnId);
    if(!w || e.asrSuspect || e.confidence!=='high' || !Number.isInteger(e.startMs) || !Number.isInteger(e.endMs)
      || e.startMs<w.localStartMs || e.endMs>w.localEndMs || e.endMs<=e.startMs || !e.word || !w.text.toLowerCase().includes(e.word.toLowerCase())) continue;
    const timestampMs=map(e.startMs);
    if(timestampMs==null) continue;
    if(e.kind==='logical_stress') result.prosody.observations.push({...e,quote:w.text,stressedWord:e.word,timestampMs});
    else result.polishCoach.audioObservations.push({...e,category:e.kind,timestampMs});
  }
  return result;
}
