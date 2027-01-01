// Only accepted rows enter this RAM-only history. Corrections replace the visible suffix.
export function createTimeline({seconds=900,maxChars=60000,maxRows=1200}={}){
  let key=null,rows=[],lastAt=0;
  function reset(){rows=[];key=null;lastAt=0}
  function update(source,items,at){
    if(!source||!Number.isFinite(at)||!Array.isArray(items)||!items.length||
      items.some((x,i)=>!Number.isFinite(x.sec)||x.sec<0||(i&&x.sec<items[i-1].sec)||
        typeof x.text!=='string'||!x.text.trim()||typeof x.speaker!=='string')){
      reset();return [];
    }
    const last=items.at(-1).sec;
    if(source!==key||at<lastAt||at-lastAt>seconds*1000||last<rows.at(-1)?.sec)reset();
    key=source;lastAt=at;
    const keep=rows.filter(x=>x.sec<items[0].sec&&last-x.sec<=seconds&&at-x.at<=seconds*1000);
    const seen=new Set();
    for(const {sec,speaker,text} of items){
      if(last-sec>seconds)continue;
      const id=JSON.stringify([sec,speaker,text]);
      if(seen.has(id))continue;
      seen.add(id);keep.push({sec,speaker,text,at});
    }
    let size=0,i=keep.length;
    while(i&&keep.length-i<maxRows){
      const x=keep[i-1];size+=x.text.length+x.speaker.length;
      if(size>maxChars)break;
      i--;
    }
    rows=keep.slice(i);
    return rows;
  }
  return {update,reset};
}

export function createCaptureStats(){
  const samples=[];
  return {
    add(method,ok,elapsed){
      if(!['panel','dock','standard'].includes(method)||!Number.isFinite(elapsed)||elapsed<0)return;
      samples.push({method,ok:ok===true,ms:Math.round(elapsed)});
      if(samples.length>100)samples.shift();
    },
    reset(){samples.length=0},
    trend(){
      // Compare equal windows, separately for each capture path.
      for(const method of ['standard','panel','dock']){
        const rows=samples.filter(x=>x.method===method).slice(-20);
        if(rows.length<20)continue;
        const before=rows.slice(0,10),after=rows.slice(10);
        const good=a=>a.filter(x=>x.ok).map(x=>x.ms).sort((a,b)=>a-b);
        const a=good(before),b=good(after);
        if(b.length<=7 && a.length-b.length>=2)return {method,reason:'failures'};
        if(a.length>=8&&b.length>=8){
          const old=a[Math.floor(a.length/2)],recent=b[Math.floor(b.length/2)];
          if(recent>=old*1.6 && recent-old>=150)return {method,reason:'slower',old,recent};
        }
      }
      return null;
    },
    summary(){
      const good=samples.filter(x=>x.ok).map(x=>x.ms).sort((a,b)=>a-b);
      const pct=q=>good[Math.ceil(good.length*q)-1]??null;
      return {attempts:samples.length,success:good.length,p50:pct(.5),p95:pct(.95),
        passive:samples.filter(x=>x.ok&&x.method!=='standard').length};
    }
  };
}
export function nextDelay(unchangedMs){
  if(unchangedMs>=60000)return 5000;
  if(unchangedMs>=15000)return 3000;
  return unchangedMs<5000?850:1500;
}

// A passive-only request may never fall back to an operation that opens a window.
export async function readTranscript(reader,options,policy){
  const monitor=reader.monitor;
  monitor?.reading();
  try{
    const result=await readByPolicy(reader,options,policy);
    if(options.signal?.aborted)return {ok:false,code:'cancelled'};
    if(result&&!result.quiet&&result.code!=='cancelled')monitor?.readResult(result.ok===true,result.code);
    return result;
  }catch(error){
    if(options.signal?.aborted)return {ok:false,code:'cancelled'};
    monitor?.readResult(false);
    throw error;
  }
}
async function readByPolicy(reader,options,{mode='standard',commandId,standard}={}){
  const {signal}=options;
  if(signal?.aborted)return {ok:false,code:'cancelled'};
  if(reader.isHung?.())return {ok:false,code:'fireflies_hung'};
  if(mode==='passive')return reader.readPassive?.(signal)??null;
  if(mode==='prefer'){
    const sample=await reader.takePassive?.(signal,commandId);
    if(signal?.aborted)return {ok:false,code:'cancelled'};
    if(reader.isHung?.())return {ok:false,code:'fireflies_hung'};
    if(sample!=null)return sample;
  }else if(mode!=='standard')throw new Error('unknown_capture_policy');
  return standard?standard(options):reader.capture(options);
}

// Bound the frame before a missing newline can exhaust the desktop process.
export function readFrames(input,onLine,onFault,limit=650000){
  let partial='',closed=false;
  function fail(){
    if(closed)return;
    closed=true;partial='';onFault();
  }
  input.on('error',fail);
  input.once('end',fail);
  input.setEncoding('utf8');
  input.on('data',chunk=>{
    for(let start=0;!closed&&start<chunk.length;){
      const pos=chunk.indexOf('\n',start);
      const end=pos<0?chunk.length:pos;
      if(partial.length+end-start>limit+1)return fail();
      partial+=chunk.slice(start,end);
      if(pos<0)return;
      const line=partial.endsWith('\r')?partial.slice(0,-1):partial;
      partial='';
      if(line.length>limit)return fail();
      onLine(line);
      start=pos+1;
    }
  });
}
