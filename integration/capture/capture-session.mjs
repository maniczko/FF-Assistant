/** Capture coordinator. Adapter calls must honor AbortSignal and settle promptly.
 * No UIA adapter is enabled in production until the real controls are verified.
 * Transcript text is returned in memory only and is never logged here.
 */
function createCooperativeCoordinator(adapter, {timeoutMs=15000}={}) {
  if (!adapter || !Number.isInteger(timeoutMs) || timeoutMs < 1) throw Error('invalid_capture_configuration');
  let active=false;
  return async function capture({signal}={}) {
    if (signal?.aborted) return {ok:false,code:'cancelled'};
    if (active) return {ok:false,code:'busy'};
    active=true;
    const controller=new AbortController();
    const abort=()=>controller.abort();
    signal?.addEventListener('abort',abort,{once:true});
    const timer=setTimeout(()=>controller.abort(),timeoutMs);
    let snapshot, verifiedTarget=false, mutated=false, copied, primaryError=null, restoreError=null;
    try {
      const observed=await adapter.inspect({signal:controller.signal});
      if(controller.signal.aborted) throw Error('timeout');
      if(!observed || observed.targetCount!==1 || !['expanded','collapsed'].includes(observed.panelState) || typeof observed.targetId!=='string' || !observed.targetId.trim()) throw Error('ambiguous_target');
      // Copy the verified identity and state: an adapter must not be able to
      // redirect cleanup or acceptance by changing the observation later.
      snapshot=Object.freeze({targetCount:observed.targetCount,panelState:observed.panelState,
        targetId:observed.targetId,canRestoreCollapsed:observed.canRestoreCollapsed===true});
      verifiedTarget=true;
      if(snapshot.panelState==='collapsed') {
        // Fail closed: never expand unless restoration has been proven by the adapter.
        if(snapshot.canRestoreCollapsed!==true) throw Error('collapsed_restore_unverified');
        mutated=true;
        await adapter.expand(snapshot,{signal:controller.signal});
      }
      if(controller.signal.aborted) throw Error('timeout');
      copied=await adapter.copy(snapshot,{signal:controller.signal});
      if(controller.signal.aborted) throw Error('timeout');
      if(!copied || copied.targetId!==snapshot.targetId || copied.confirmed!==true || typeof copied.text!=='string' || !copied.text.trim()) throw Error('copy_unconfirmed');
    } catch(e) {
      const allowed=new Set(['timeout','ambiguous_target','collapsed_restore_unverified','copy_unconfirmed']);
      primaryError=controller.signal.aborted?(signal?.aborted?'cancelled':'timeout'):allowed.has(e?.message)?e.message:'capture_failed';
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort',abort);
      try {
        if(snapshot && mutated) {
          const restored=await adapter.restorePanel(snapshot);
          if(restored!==true) throw Error('restore_unconfirmed');
        }
      } catch {restoreError='restore_failed';}
      try {
        if(verifiedTarget && mutated && typeof adapter.restoreFocusIfSafe==='function') await adapter.restoreFocusIfSafe(snapshot);
      } catch {restoreError='restore_failed';}
      active=false;
    }
    if(restoreError) return {ok:false,code:restoreError};
    if(primaryError) return {ok:false,code:primaryError};
    return {ok:true,text:copied.text,source:'fireflies',targetId:snapshot.targetId};
  };
}

/** Bound caller latency when an adapter ignores cancellation.
 * Keep the operation locked until it settles and cleanup finishes.
 * Never return a late result; do not start overlapping operations.
 * A real UI adapter must handle delayed actions independently.
 */
export function createCaptureCoordinator(adapter, {timeoutMs=15000}={}) {
  const coordinated=createCooperativeCoordinator(adapter,{timeoutMs});
  let inFlight=false;
  return async function capture({signal}={}) {
    if (signal?.aborted) return {ok:false,code:'cancelled'};
    if (inFlight) return {ok:false,code:'busy'};
    inFlight=true;
    let timer, abort;
    const operation=coordinated({signal}).finally(()=>{inFlight=false;});
    const deadline=new Promise(resolve=>{timer=setTimeout(()=>resolve({ok:false,code:'timeout'}),timeoutMs);});
    const cancelled=new Promise(resolve=>{
      abort=()=>resolve({ok:false,code:'cancelled'});
      signal?.addEventListener('abort',abort,{once:true});
      if(signal?.aborted) abort();
    });
    try {return await Promise.race([operation,deadline,cancelled]);}
    finally {clearTimeout(timer);signal?.removeEventListener('abort',abort);}
  };
}
