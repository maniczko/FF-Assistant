const advice={
  source:'Brak pewnego źródła. Sprawdź nagrywanie i widoczność transkrypcji Fireflies.',
  reader:'Błąd odczytu. Ponów pobranie fragmentu i sprawdź diagnostykę Fireflies.',
  api:'Przerwa w strumieniu API. Sprawdź połączenie i czas odpowiedzi usługi.',
  other:'Inny błąd. Sprawdź komunikat operacji.'
};
export function createHealth(now=Date.now){
  let last=0,job=null,gap=0,reason=null;
  return {
    observe(event){
      if(event.type==='desktop.error'){
        const code=event.code||'';
        reason=/^(fireflies_not_running|no_active_recording|source_changed|source_unconfirmed|transcript_closed|transcript_tab_required|multiple_windows|empty_context)$/.test(code)?'source':
          /^(capture|clipboard|copy|reader|worker|restore|multiple_controls)/.test(code)?'reader':
          /^(ai_|api|openai|network|timeout|stream|provider)/.test(code)?'api':'other';
        gap=0;job=null;
      }
      if(event.type==='hint.delta'){
        const at=now();
        if(job!==event.jobId||event.seq===1){gap=0;reason=null;job=event.jobId}
        else gap=Math.max(gap,at-last);
        last=at;
        if(gap>=1000)reason='api';
        return at;
      }
    },
    summary(){return {gapMs:gap,diagnosis:reason,advice:advice[reason]??''}}
  };
}
export function percentile(values,q){
  const sorted=values.filter(Number.isFinite).sort((a,b)=>a-b);
  return sorted[Math.ceil(sorted.length*q)-1]??null;
}
