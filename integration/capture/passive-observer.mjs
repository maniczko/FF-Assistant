import {createTimeline,nextDelay} from './capture-policy.mjs';
import {readFrames} from './capture-policy.mjs';
import {createHash} from 'node:crypto';
import {validateDesktopCapture} from './windows-text-reader.mjs';

// A single volatile sample, scoped to a continuous observation of one live surface.
export function createPassiveObserver({launch,status=()=>{},idle=()=>true,now=Date.now,
  interval=1500,ttl=3000,stallMs=60000,timeout=5000}){
  let processRef, pending, timer, expiry, snapshot, identity, digest, changedAt, lastPoll;
  const timeline=createTimeline();
  let repairTimer, lastPanel=null;
  let retryFence=null, recovery=null, manualWaiters=0, sourceRevision=0;
  let surfaceKey, delay=interval, retryAfter=0, faults=0;
  let generation=0, serial=0, enabled=false, misses=0, state='idle', polling;
  const report=next=>{
    if(state===next)return;
    state=next;
    try{status(next)}catch{}
  };
  function drop(){
    clearTimeout(expiry);
    snapshot=null;
  }
  function invalidate(){
    drop();
    lastPanel=null;
    timeline.reset();
    surfaceKey=digest=identity=lastPoll=null;
  }
  function stop(){
    clearTimeout(repairTimer);
    recovery=retryFence=null;
    enabled=false;
    generation++;
    clearTimeout(timer);
    invalidate();
    polling=null;
    const child=processRef;
    processRef=null;
    pending?.(null);
    try{child?.kill()}catch{}
    report('idle');
  }
  // Never reuse a sample while the panel is unavailable. Keep only the identity
  // fence so a different recording cannot satisfy a waiting manual request.
  function transientMiss(){
    drop();
    lastPanel=null;
    timeline.reset();
    digest=null;
    report('unavailable');
    if(++misses>=4){
      if(faults>=3){stop();return}
      fault(true);
    }
  }
  function fault(afterMiss=false){
    const fence=retryFence || (afterMiss===true ? identity : null);
    const resume=enabled;
    const warmOnly=!enabled && Boolean(processRef);
    const prior=identity&&snapshot?.meetingHint?{key:identity,until:now()+30000}:null;
    stop();
    recovery=prior;
    retryFence=fence;
    retryAfter=now()+Math.min(60000,1000*2**Math.min(6,faults++));
    report('recovering');
    // Only resume a previously active observer. Never start a capture from warm-up.
    if(resume || (warmOnly && faults<=3)){
      const epoch=generation;
      const retry=()=>{
        if(epoch!==generation||enabled||processRef)return;
        const remaining=retryAfter-now();
        if(remaining>0){
          repairTimer=setTimeout(retry,Math.min(60000,remaining)).unref();
          return;
        }
        if(warmOnly){void request('warm');return;}
        enabled=true;misses=0;
        void poll();
      };
      repairTimer=setTimeout(retry,Math.max(1,retryAfter-now())).unref();
    }
  }
  function request(cmd){
    if((!enabled&&cmd!=='warm')||pending)return Promise.resolve(null);
    if(!processRef){
      if(cmd!=='poll'&&cmd!=='warm')return Promise.resolve(null);
      try{
        const child=processRef=launch();
        const lost=()=>{if(child===processRef)fault()};
        for(const stream of [child,child.stdin,child.stdout,child.stderr])stream.on('error',lost);
        child.once('close',lost);
        child.stderr.resume();
        readFrames(child.stdout,line=>{
          if(child!==processRef)return;
          if(!pending||line.length>500000)return lost();
          try{pending(JSON.parse(line))}catch{lost()}
        },lost,500000);
      }catch{fault();return Promise.resolve(null)}
    }
    // Starting the interpreter does not read Fireflies. It blocks on stdin until a manual hint or explicit suggestion session.
    if(cmd==='warm')return Promise.resolve(null);
    return new Promise(resolve=>{
      const watchdog=setTimeout(fault,cmd==='poll'?timeout:850);
      pending=value=>{clearTimeout(watchdog);pending=null;resolve(value)};
      try{processRef.stdin.write(cmd+'\n')}catch{fault()}
    });
  }
  function schedule(delay){
    clearTimeout(timer);
    if(enabled)timer=setTimeout(()=>void poll(),delay).unref();
  }
  async function sample(){
    const epoch=generation,start=now();
    if(identity&&(start<lastPoll||start-lastPoll>30000)){
      drop();timeline.reset();digest=null;
    }
    const raw=await request('poll');
    if(epoch!==generation||!enabled)return;
    const age=now()-start;
    const base=lastPanel;
    lastPanel=null;
    if(raw?.prefix!==undefined){
      if(!base||!raw.ok||raw.key!==base.key||raw.sourceId!==base.sourceId||
        raw.meetingHint!==base.meetingHint||raw.baseSeq!==base.seq||
        !Number.isInteger(raw.prefix)||raw.prefix<1||raw.prefix>base.tokens.length||
        !Array.isArray(raw.tokens)||raw.prefix+raw.tokens.length>1500||raw.rows||
        start<base.at||start-base.at>6000){
        sourceRevision++;stop();return;
      }
      raw.tokens=base.tokens.slice(0,raw.prefix).concat(raw.tokens);
    }
    const frame=raw?.ok&&typeof raw.key==='string'&&raw.key.length<256&&
      (Array.isArray(raw.rows)||Array.isArray(raw.tokens))&&age>=0&&age<ttl
      ?validateDesktopCapture({ok:true,sourceId:raw.sourceId,...(raw.rows?{rows:raw.rows}:{tokens:raw.tokens})},{maxChars:12000,timed:true}):null;
    if(raw?.state==='hung'){fault();report('hung');return}
    if(!frame?.ok){
      if(raw?.state==='changed'){sourceRevision++;stop();return}
      if(raw?.ok===false && ['unavailable','updating','error'].includes(raw.state)){
        transientMiss();return;
      }
      if(identity && raw?.state!=='updating'){stop();return}
      if(raw?.state==='updating')drop();else invalidate();
      report('unavailable');
      if(++misses>=4)stop();
      return;
    }
    const key=raw.key+'|'+frame.sourceId+'|'+(raw.meetingHint||'');
    if((identity && identity!==key)||(retryFence && retryFence!==key)){sourceRevision++;stop();return}
    retryFence=null;
    if(!identity){
      const same=recovery&&start<=recovery.until&&recovery.key===key;
      recovery=null;identity=key;surfaceKey=raw.key;
      if(!same)serial++;
    }
    if(Number.isSafeInteger(raw.panelSeq)&&Array.isArray(raw.tokens)&&raw.tokens.length<=1500){
      lastPanel={at:start,key:raw.key,sourceId:raw.sourceId,meetingHint:raw.meetingHint,seq:raw.panelSeq,tokens:raw.tokens};
    }
    faults=0;misses=0;
    const rows=timeline.update(key,frame.timedRows,start);
    delete frame.timedRows;
    if(!rows.length){stop();return}
    const next=createHash('sha256').update(JSON.stringify([frame.lastSeconds,frame.text])).digest('hex');
    if(digest!==next||start<lastPoll||start-lastPoll>Math.max(8000,interval*4))changedAt=start;
    digest=next;
    lastPoll=start;
    delay=nextDelay(start-changedAt);
    drop();
    if(start-changedAt>=stallMs){report('unchanged');return}
    snapshot={...frame,passiveMethod:surfaceKey.endsWith('|panel')?'panel':'dock',sourceId:'passive:'+serial+':'+frame.sourceId,capturedAt:start,
      ...(typeof raw.meetingHint==='string'&&/^[A-Za-z0-9_-]{8,64}$/.test(raw.meetingHint)?{meetingHint:raw.meetingHint}:{}),
      diag:'v2:ok,root=passive',notices:[],restore:{panel:'not_needed'},effects:{clipboard:'untouched',focus:'unchanged'}};
    expiry=setTimeout(drop,ttl-age).unref();
    report('ready');
  }
  function poll(){
    if(!enabled)return;
    if(now()<retryAfter){schedule(Math.min(60000,retryAfter-now()));return}
    if(polling)return polling;
    if(!idle()||pending){schedule(interval);return}
    const epoch=generation;
    const task=sample().catch(()=>{if(epoch===generation)stop()}).finally(()=>{
      if(polling===task)polling=null;
      if(epoch===generation)schedule(misses?Math.min(3000,500*2**(misses-1)):delay);
    });
    if(epoch===generation)polling=task;
    return task;
  }
  // Join one in-flight poll instead of racing it with a visible panel read.
  async function manualSample(signal,panelOnly){
    if(signal?.aborted||now()<retryAfter)return null;
    const epoch=generation;
    const revision=sourceRevision;
    const first=!enabled;
    if(first){
      enabled=true;misses=0;
      if(!processRef){schedule(750);return null}
    }
    const task=first?poll():polling;
    if(task){
      manualWaiters++;
      let timerId,abort;
      try{
        await Promise.race([task,new Promise(resolve=>{
          abort=()=>resolve();
          signal?.addEventListener('abort',abort,{once:true});
          timerId=setTimeout(abort,first&&!panelOnly?250:60);
        })]);
      }finally{
        manualWaiters--;
        clearTimeout(timerId);
        signal?.removeEventListener('abort',abort);
      }
    }
    if(signal?.aborted)return null;
    if(revision!==sourceRevision)return {ok:false,code:'source_changed'};
    if(epoch!==generation||polling)return null;
    // Translation must never use a truncated dock preview.
    if(panelOnly&&!surfaceKey?.endsWith('|panel'))return null;
    return check(signal,true);
  }
  async function check(signal,take,sourceId){
    const epoch=generation;
    if(!enabled||signal?.aborted)return null;
    if(polling){
      if(take)return null;
      await polling;
    }
    const item=snapshot;
    if(epoch!==generation||!identity||signal?.aborted||pending)return null;
    if(take&&!item)return null;
    if(!take&&(!item||item.sourceId!==sourceId))return null;
    const result=await request(take?'take':'verify');
    if(epoch!==generation||signal?.aborted)return null;
    if(!result?.ok||result.key!==surfaceKey){
      const changed=result?.state==='changed'||(result?.ok&&result.key!==surfaceKey);
      if(!changed&&result?.ok===false&&['unavailable','updating','error'].includes(result.state)){
        transientMiss();
        if(enabled)schedule(500);
        return null;
      }
      stop();
      return take&&changed?{ok:false,code:'source_changed'}:null;
    }
    const age=now()-item.capturedAt;
    if(age<0||age>=ttl||item!==snapshot||(take&&!result.stable)){drop();return null}
    return item;
  }
  return {
    isHung:()=>state==='hung'&&now()<retryAfter,
    warmUp(){if(!enabled&&!processRef)void request('warm')},
    start(){if(!enabled){enabled=true;misses=0;schedule(750)}},
    async fresh(signal){
      if(signal?.aborted||now()<retryAfter)return null;
      if(!enabled){enabled=true;misses=0}
      await poll();
      // A manual command owns the verification slot when both await this poll.
      if(signal?.aborted||manualWaiters)return null;
      if(enabled&&state==='unchanged'&&!snapshot)return {quiet:true};
      return check(signal,true);
    },
    takePanel:signal=>manualSample(signal,true),
    firstOrCached:signal=>manualSample(signal,false),
    stop,poll,
    take:signal=>check(signal,true),
    async verify({sourceId,signal}){
      const valid=await check(signal,false,sourceId);
      return valid?{ok:true}:{ok:false,code:signal?.aborted?'cancelled':'source_changed'};
    }
  };
}
