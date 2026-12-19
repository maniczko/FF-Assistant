/** Capture coordinator. Adapter calls must honor AbortSignal and settle promptly.
 * No UIA adapter is enabled in production until the real controls are verified.
 * Transcript text is returned in memory only and is never logged here.
 */
function createCooperativeCoordinator(adapter, {timeoutMs=15000}={}) {
  if (!adapter || !Number.isInteger(timeoutMs) || timeoutMs < 1) throw Error('invalid_capture_configuration');
  let active=false;
  return async function capture() {
    if (active) return {ok:false,code:'busy'};
    active=true;
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),timeoutMs);
    let snapshot, mutated=false, copied, primaryError=null, restoreError=null;
    try {
      snapshot=await adapter.inspect({signal:controller.signal});
      if(controller.signal.aborted) throw Error('timeout');
      if(!snapshot || snapshot.targetCount!==1 || !['expanded','collapsed'].includes(snapshot.panelState) || !snapshot.targetId) throw Error('ambiguous_target');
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
      primaryError=controller.signal.aborted?'timeout':allowed.has(e?.message)?e.message:'capture_failed';
    } finally {
      clearTimeout(timer);
      try {
        if(snapshot && mutated) {
          const restored=await adapter.restorePanel(snapshot);
          if(restored!==true) throw Error('restore_unconfirmed');
        }
      } catch {restoreError='restore_failed';}
      try {
        if(snapshot && typeof adapter.restoreFocusIfSafe==='function') await adapter.restoreFocusIfSafe(snapshot);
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
  return async function capture() {
    if (inFlight) return {ok:false,code:'busy'};
    inFlight=true;
    let timer;
    const operation=coordinated().finally(()=>{inFlight=false;});
    const deadline=new Promise(resolve=>{timer=setTimeout(()=>resolve({ok:false,code:'timeout'}),timeoutMs);});
    try {return await Promise.race([operation,deadline]);}
    finally {clearTimeout(timer);}
  };
}
