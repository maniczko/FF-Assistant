import {fold,weakSignal} from './coach-evidence.mjs';

const tokens=text=>fold(text).split(' ').filter(Boolean);
const recommendation=/^(rekomenduję|proponuję|decyduję|recommend|propose)$/i;
const validWindow=w=>w.localEndMs>w.localStartMs && w.localEndMs-w.localStartMs===w.sourceEndMs-w.sourceStartMs;
const challenge=/za drogo|nie zgadzam|nie akcept|nierealn|nie możemy|zastrzeż|too expensive|disagree|unacceptable|concern/i;
const phoneticRisk=/szcz|strz|trz|ść|ści|dź|rz[dt]|[ąę](?!\p{L})|th|ough|ths|sts/iu;
export function prioritizeTurns(windows,turns,raw,segments=[]){
  for(const w of windows){
    const t=turns.findIndex(x=>x.turnId===w.turnId&&x.mine);
    const prev=turns[t-1];
    const reason=[];
    if(t<0||!validWindow(w))continue;
    if(prev&&!prev.mine&&!prev.ambiguous&&prev.speaker&&prev.startMs!=null&&prev.startMs<w.sourceStartMs&&challenge.test(prev.text))reason.push('objection');
    const hasQuote=(raw?.executiveCoach?.rewrites||[]).some(x=>x.turnId===w.turnId && fold(x.originalUtterance) &&
      (' '+fold(w.text)+' ').includes(' '+fold(x.originalUtterance)+' '));
    if(hasQuote)reason.push('rewrite');
    if(w.metrics?.fadePct>25)reason.push('fade');
    if(w.metrics?.paceDelta>25||w.metrics?.paceWpm>180)reason.push('speed');
    if(tokens(w.text).some(x=>recommendation.test(x))||/\d/.test(w.text))reason.push('decision');
    if(phoneticRisk.test(w.text))reason.push('articulation');
    w.focusReasons=reason;
    w.focusRank=reason.reduce((s,k)=>s+({objection:5,rewrite:6,fade:4,speed:3,decision:2,articulation:1})[k],0);
    // Persist only intervals, never PCM. A voicing interval cannot identify a word.
    w.speech=segments.filter(s=>s.startMs<w.localEndMs&&s.endMs>w.localStartMs)
      .map(s=>[Math.max(w.localStartMs,s.startMs),Math.min(w.localEndMs,s.endMs)]);
  }
}

export function selectReplays(plan,windows){
  if(!plan)return;
  const slots=plan.filter(c=>c.kind==='detail').sort((a,b)=>(b.endMs-b.startMs)-(a.endMs-a.startMs));
  const used=new Set();
  for(const slot of slots){
    const budget=slot.endMs-slot.startMs;
    const candidates=windows.filter(w=>validWindow(w)&&!used.has(w.turnId)&&w.speech?.length&&w.localEndMs-w.localStartMs>=3500);
    const rank=w=>w.focusRank+(w.localEndMs-w.localStartMs<=budget?3:0);
    const w=candidates.sort((a,b)=>rank(b)-rank(a)||a.localStartMs-b.localStartMs)[0];
    if(!w){if(used.size)plan.splice(plan.indexOf(slot),1);continue;}
    used.add(w.turnId);
    // Never exceed the original pre-authorized audio duration or token cap.
    slot.startMs=w.localStartMs;
    slot.endMs=Math.min(w.localEndMs,slot.startMs+budget);
    slot.focusId=w.turnId;
    slot.reasons=w.focusReasons;
  }
}

export function chooseTimingTargets(clip,windows){
  const maxWords=clip.kind==='detail'?30:42;
  let left=maxWords;
  const ids=[];
  const selected=windows.filter(w=>!w.words?.length&&validWindow(w)&&w.localStartMs>=clip.startMs&&w.localEndMs<=clip.endMs&&
    w.speech?.length&&w.text.length<=600).sort((a,b)=>b.focusRank-a.focusRank||a.localStartMs-b.localStartMs);
  for(const w of selected){
    const count=tokens(w.text).length;
    if(count<2||count>left)continue;
    ids.push(w.turnId);left-=count;
    if(ids.length===3)break;
  }
  return ids;
}

export function timingRows(clip,obs,audioTokens){
  if(!(audioTokens>0)||!Array.isArray(obs?.timings)||!clip.targetIds?.length)return [];
  let remaining=clip.kind==='detail'?30:42;
  return obs.timings.slice(0,3).flatMap(row=>{
    if(!clip.targetIds.includes(row?.turnId)||!Array.isArray(row.words)||!row.words.length||
      row.words.length>remaining||row.words.some(x=>typeof x?.text!=='string'||x.text.length>100||
        !Number.isInteger(x.startMs)||!Number.isInteger(x.endMs)||x.startMs<0||x.endMs>clip.endMs-clip.startMs))return [];
    remaining-=row.words.length;
    return [{turnId:row.turnId,pass:clip.kind,words:row.words.map(x=>({text:x.text,startMs:clip.startMs+x.startMs,endMs:clip.startMs+x.endMs}))}];
  });
}

function verifiedBounds(w,words){
  const source=tokens(w.text);
  if(!validWindow(w)||!words?.length||words.length!==source.length||!w.speech?.length)return false;
  return words.every((x,i)=>Number.isInteger(x.startMs)&&Number.isInteger(x.endMs)&&fold(x.text)===source[i]&&
    x.startMs>=w.localStartMs&&x.endMs<=w.localEndMs&&x.endMs-x.startMs>=30&&x.endMs-x.startMs<=3500&&
    (!i||x.startMs>=words[i-1].endMs)&&w.speech.some(([a,b])=>Math.min(x.endMs,b)-Math.max(x.startMs,a)>=20));
}

export function installAlignment(w,words,source){
  if(w.words?.length||!verifiedBounds(w,words))return false;
  const offset=w.sourceStartMs-w.localStartMs;
  w.timingSource=source;
  w.words=words.map(x=>({text:x.text,startMs:x.startMs+offset,endMs:x.endMs+offset}));
  w.alignedWords=w.words.map(x=>({...x,startMs:x.startMs-w.sourceStartMs,endMs:x.endMs-w.sourceStartMs}));
  const index=w.alignedWords.findIndex((x,i)=>recommendation.test(fold(x.text))&&
    !['nie','not','never','cannot'].includes(fold(w.alignedWords[i-1]?.text)));
  if(w.metrics?.status==='measured'&&index>=0){
    const value=w.alignedWords[index].startMs/1000;
    if(source==='astra')w.metrics.estimatedThesisSec=value;
    else w.metrics.blufLatencySec=value;
  }
  return true;
}

export function applyTimings(windows,result,metrics){
  if(!result?.coverage?.confirmed||weakSignal(metrics))return;
  for(const w of windows){
    if(w.words?.length)continue;
    const rows=(result.timings||[]).filter(r=>r.turnId===w.turnId&&verifiedBounds(w,r.words));
    if(!rows.length)continue;
    const best=rows.find(r=>r.pass==='detail')||rows[0];
    if(rows.some(r=>r.words.some((x,i)=>Math.abs(x.startMs-best.words[i].startMs)>350||Math.abs(x.endMs-best.words[i].endMs)>350)))continue;
    installAlignment(w,best.words,'astra');
  }
}

export async function independentReview({consent,pcm,windows,language,metrics,assess,clipWav,checkCancel}){
  if(consent!==true)return null;
  if(!pcm?.samples||pcm.sampleRateHz!==16000||weakSignal(metrics))return {status:'unavailable',samples:[]};
  const eligible=windows.filter(w=>validWindow(w)&&w.speech?.length&&w.metrics?.status==='measured'&&
    w.localEndMs-w.localStartMs<=30000&&w.localEndMs-w.localStartMs>=3500&&w.text.length<=900&&
    w.localEndMs<=pcm.samples.length/16&&w.localStartMs>=0);
  const selected=eligible.sort((a,b)=>b.focusRank-a.focusRank||a.sourceStartMs-b.sourceStartMs).slice(0,2);
  const samples=[];
  let status='no_eligible_turn';
  for(const w of selected){
    checkCancel();
    let result;
    try{
      result=await assess({wavBytes:clipWav(pcm,{startMs:w.localStartMs,endMs:w.localEndMs}),
        referenceText:w.text,language:language==='en'?'en-US':'pl-PL'});
    }catch{status='unavailable';continue;}
    if(!result?.ok){
      if(result?.reason==='azure_speech_not_configured'){status='not_configured';break;}
      status='unavailable';continue;
    }
    const rows=result.words;
    if(!rows?.length||rows.some(x=>!Number.isInteger(x.startMs)||!Number.isInteger(x.endMs)||
      ![null,'None','Mispronunciation'].includes(x.errorType??null))){status='mismatch';continue;}
    const words=rows.map(x=>({text:x.word,startMs:w.localStartMs+x.startMs,endMs:w.localStartMs+x.endMs}));
    if(!verifiedBounds(w,words)||w.words?.length&&(w.words.length!==rows.length||w.words.some((v,i)=>
      fold(v.text)!==fold(rows[i].word)||Math.abs(v.startMs-w.sourceStartMs-rows[i].startMs)>350))){status='mismatch';continue;}
    installAlignment(w,words,'azure');
    const findings=rows.map((x,i)=>({text:w.words[i].text,startMs:w.words[i].startMs,endMs:w.words[i].endMs,
      score:x.accuracyScore,phonemes:(x.phonemes||[]).filter(p=>Number.isFinite(p.score)).sort((a,b)=>a.score-b.score).slice(0,2)}))
      .filter(x=>Number.isFinite(x.score)).sort((a,b)=>a.score-b.score).slice(0,3);
    samples.push({turnId:w.turnId,count:rows.length,startMs:w.sourceStartMs,endMs:w.sourceEndMs,findings});
  }
  return {status:samples.length?'matched':status,samples};
}

export function wordDiagnostics(w){
  if(!w.alignedWords?.length)return null;
  const words=w.alignedWords;
  const index=words.findIndex(x=>/^\d/.test(x.text));
  const gap=index>0?words[index].startMs-words[index-1].endMs:null;
  const silence=gap>0&&!w.speech?.some(([a,b])=>a<w.localStartMs+words[index].startMs&&b>w.localStartMs+words[index-1].endMs);
  return {source:w.timingSource||'import',count:words.length,number:index>=0?words[index].text:null,
    gapBeforeNumberMs:gap,quietGap:!!silence&&!!w.speech?.length};
}
