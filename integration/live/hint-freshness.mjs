/** FF-109: no transcripts or plain meeting identifiers; only session-bound IDs. */
export class HintFreshnessTracker {
  #active=null;
  accept(hint){
    if(!hint||hint.type!=='hint.ready'||!hint.jobId||hint.stale!==false)throw TypeError('invalid_hint');
    this.#active=hint.jobId;
  }
  invalidateOnEvent(kind){
    if(kind!=='new'&&kind!=='corrected')return null;
    return this.#invalidate('source_changed');
  }
  invalidateOnStatus(status){
    if(status==='connected')return null;
    return this.#invalidate('session_unavailable');
  }
  stop(){this.#active=null;}
  #invalidate(reasonCode){
    if(!this.#active)return null;
    const jobId=this.#active;this.#active=null;
    return Object.freeze({type:'hint.invalidate',jobId,reasonCode});
  }
}
