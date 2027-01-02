import { containsForcedRegisterAdvice } from './phonation-onset.mjs';

const medical = /zapalen\p{L}* (?:krtani|strun)|dysfoni|afoni|porażeni\p{L}* (?:fałd|strun)|guzk\p{L}* (?:na |głos)|depresj|zaburzeni\p{L}* (?:lękow|psych|głos)|laryngitis|dysphonia|vocal (?:fold|cord) (?:paralysis|nodules)|depression|psychiatric disorder|adhd|autism|dysarthria|afazj/iu;
const SAFE_NEGATION_RE = /(?<!\p{L})(?:bez|nie|nigdy\s+nie|unikaj|without|never|do\s+not|don't|avoid)\s+(?:sztucznego\s+|siłowego\s+|artificial\s+|forced\s+)?(?:obniż\p{L}*|pogłęb\p{L}*|zaniż\p{L}*|docis\p{L}*|dociś\p{L}*|ściś\p{L}*|zacis\p{L}*|zaciś\p{L}*|naciś\p{L}*|przyciś\p{L}*|wymusz\p{L}*|podwyższ\p{L}*|lower\w*|deepen\w*|squeez\w*|press\w*|forc\w*|rais\w*)(?:\s+(?:głos\p{L}*|ton\p{L}*|rejestr\p{L}*|krtan\p{L}*|pitch|voice|register|larynx|throat))?/giu;
export function unsafeAdvice(value) {
  const rawText = String(value ?? '').normalize('NFKC').replace(/[*_]/g,'').replace(/\s+/g,' ');
  if (medical.test(rawText)) return true;
  const text = rawText.replace(SAFE_NEGATION_RE, ' ');
  return containsForcedRegisterAdvice(text)
    || /(?:brak|nie masz|słab\p{L}*|zł\p{L}*|nieprawidłow\p{L}*|niewydoln\p{L}*)\s+(?:podparci\p{L}*|prac\p{L}*\s+przepon\p{L}*|przepon\p{L}*)|(?:krtań|gardło|żuchwa|struny głosowe|fałdy głosowe).{0,14}(?:napięt|zaciśnięt|uszkodz|chore)|(?:tension in your|tight|strained|damaged|constricted|tense)\s+(?:larynx|vocal cords|throat)|(?:raise|push|force|podnieś|wymuś|podwyższ).{0,24}(?:pitch|register|rejestr|głos|krtań)/iu.test(text)
    || /(?:docis|dociś|ściś|zacis|zaciś|naciś|przyciś|press|squeeze|force).{0,30}(?:krta|larynx|throat)|(?:obniż|pogłęb|zaniż|lower|deepen).{0,25}(?:głos|ton|rejestr|pitch|voice|register)|(?:mów|brzm|speak|sound).{0,18}(?:głębiej|niżej|lower|deeper)|(?:napięt|zaciśnięt).{0,15}(?:krta|żuchw)|brak podparcia przepon|masz (?:chrypk|nerwic|refluks)/iu.test(text);
}

export const weakSignal = m => m?.qualityGrade === 'poor' || (Number.isFinite(m?.snrDb) && m.snrDb < 12)
  || m?.clippingRatioPct > 0.5 || m?.qualityWarnings?.some(w=>['low_snr','clipping_detected'].includes(w)) === true;

export function safeForDelivery(input) {
  if (!input) return input;
  const r = structuredClone(input);
  const m = r.voiceCoach?.objectiveMeasurements;
  const text = ['text_only','pdf_only'].includes(r.analysisMode);
  const poor = weakSignal(m) || r.voiceCoach?.audioQualityBlocked;
  if (text || poor) {
    delete r.voiceReview;
    delete r.independentReview;
    delete r.focusPlan;
    if(text)delete r.audioCoverage;
    if(poor && r.audioCoverage){r.audioCoverage.confirmed=false;r.audioCoverage.complete=false;}
    if(r.evidence)r.evidence.notesByTurn=[];
    if(r.memory){
      r.memory.baseline=null;
      delete r.memory.history90;
      for(const k of ['open','trends'])if(Array.isArray(r.memory[k]))r.memory[k]=r.memory[k].filter(x=>x.id!=='endings');
    }
    if (text) r.voiceCoach = {status:'not_evaluated', unavailableReason:r.voiceCoach?.unavailableReason || 'no_audio',objectiveMeasurements:null,subjectiveObservations:null};
    else {
      const advice = m?.clippingRatioPct > 0.5 || m?.qualityWarnings?.includes('clipping_detected')
        ? 'Przester. Zmniejsz wzmocnienie i nagraj ponownie 10 sekund.'
        : 'Sprawdź tło i położenie mikrofonu. Powtórz 10 sekund w ciszy.';
      r.voiceCoach = {status:'not_evaluated',audioQualityBlocked:true,unavailableReason:'signal_quality',
        objectiveMeasurements:{pitchMeanHz:null,paceWpm:null,pitchStdDevHz:null,...Object.fromEntries(['qualityGrade','snrDb','clippingRatioPct','qualityWarnings'].map(k=>[k,m?.[k]??null]))},
        subjectiveObservations:{dictionScore:null,intonationScore:null,sentenceEndingsQualityScore:null,timbreScore:null,
          timbreSummary:'Jakość sygnału niewystarczająca. '+advice,notes:[],motorFixes:[],strengthToKeep:null}};
    }
    if (r.polishCoach) {
      r.polishCoach.dictionScore=null;
      delete r.polishCoach.audioObservations;
      if (r.polishCoach.orthophony) r.polishCoach.orthophony.acoustic={status:'no_acoustic_data',label:'brak danych akustycznych',items:[]};
    }
    if (r.englishCoach?.pronunciationProfile) {
      const p=r.englishCoach.pronunciationProfile;
      r.englishCoach.pronunciationProfile={status:'not_evaluated',providerUsed:'text_hint',focusTargets:p.focusTargets||[],stressWords:p.stressWords||[],paceHint:null,azureScores:null};
    }
    if (r.prosody?.status !== 'no_acoustic_measurement' || r.prosody?.logicalStress?.observations?.length) {
      r.prosody={status:'no_acoustic_measurement',label:'brak pomiaru akustycznego',priorities:[],logicalStress:{status:'not_measured',observations:[]}};
    }
    if (r.lesson?.moments) for (const x of r.lesson.moments) { x.voice=[]; x.metrics=null; x.wordTimes=[]; delete x.wordDiagnostics; }
    if (r.lesson) {
      r.lesson.strengthToKeep=null;
      r.lesson.priorities=(r.lesson.priorities||[]).filter(p=>p.area!=='voice');
    }
    if (r.crossCorrelation) {
      r.crossCorrelation = {
        status: text ? 'text_only' : 'audio_quality_blocked',
        audioAvailable: false,
        summary: text
          ? 'Tryb tekstowy/PDF — korelacja treści z głosem (CO × JAK × REAKCJA) wymaga nagrania audio.'
          : 'Jakość sygnału audio nie pozwala na wiarygodną korelację treści i głosu.',
        patterns: [],
        items: []
      };
    }
  }
  function clean(x) {
    if (typeof x==='string') return unsafeAdvice(x) ? '' : x;
    if (Array.isArray(x)) return x.map(clean).filter(v=>v!=='');
    if (x && typeof x==='object') for(const k of Object.keys(x)) x[k]=clean(x[k]);
    return x;
  }
  return clean(r);
}

export const fold=s=>String(s??'').toLowerCase().replace(/\b(?:yyy+|eee+|mmm+|hmm+)\b/g,' ').replace(/[^\p{L}\d]+/gu,' ').trim();
const speaker=s=>String(s??'').toLowerCase().trim();
export function timeline(turns,userSpeaker,durationMs,intervals=[]) {
  const unique=new Set(turns.map(t=>speaker(t.speaker)).filter(Boolean));
  const wanted=speaker(userSpeaker) || (unique.size===1?[...unique][0]:'');
  return turns.map((t,i)=>{
    const range=intervals[i];
    const aligned=range && speaker(range.speaker)===speaker(t.speaker) && Number.isFinite(t.startMs) &&
      Math.abs(range.startMs-t.startMs)<1000 && range.endMs>range.startMs;
    if(aligned) t={...t,startMs:range.startMs};
    const end=aligned?range.endMs:turns[i+1]?.startMs ?? (durationMs || null);
    const collision=Number.isFinite(t.startMs) && [turns[i-1],turns[i+1]].some(n=>n && n.startMs===t.startMs && speaker(n.speaker)!==speaker(t.speaker));
    return {...t,turnId:'t'+i,mine:Boolean(wanted && speaker(t.speaker)===wanted && !t.ambiguous && !collision),
      speakerId:'s'+[...unique].indexOf(speaker(t.speaker)),
      endMs:end>t.startMs ? (durationMs?Math.min(end,durationMs):end) : null};
  });
}
export function findSource(quote,turns,id) {
  const q=fold(quote);
  if(!q) return null;
  const matches=turns.filter(t=>t.mine && (!id || id===t.turnId) && (' '+fold(t.text)+' ').includes(' '+q+' '));
  return matches.length===1 ? matches[0] : null;
}

const FACT_STEM_MAP = [
  [/^poniedzia\p{L}*/u, 'poniedziałek'], [/^wtor\p{L}*/u, 'wtorek'], [/^środ\p{L}*/u, 'środa'],
  [/^czwart\p{L}*/u, 'czwartek'], [/^piąt\p{L}*/u, 'piątek'], [/^sobot\p{L}*/u, 'sobota'], [/^niedziel\p{L}*/u, 'niedziela'],
  [/^stycz\p{L}*/u, 'styczeń'], [/^lut\p{L}*/u, 'luty'], [/^marc\p{L}*/u, 'marzec'], [/^kwiet\p{L}*/u, 'kwiecień'],
  [/^maj\p{L}*/u, 'maj'], [/^czerwc\p{L}*/u, 'czerwiec'], [/^lipc\p{L}*/u, 'lipiec'], [/^sierp\p{L}*/u, 'sierpień'],
  [/^wrze\p{L}*/u, 'wrzesień'], [/^paździer\p{L}*/u, 'październik'], [/^listopad\p{L}*/u, 'listopad'], [/^grud\p{L}*/u, 'grudzień'],
  [/^dzisiaj$/u, 'dziś']
];
const normalizeFactToken = tok => {
  for (const [re, canonical] of FACT_STEM_MAP) if (re.test(tok)) return canonical;
  return tok;
};
const facts=s=>(String(s).toLowerCase().replace(/\*\*/g,'').match(/[-+]?\d+(?:[.,:/-]\d+)*%|[-+]?\d+(?:[.,:/-]\d+)*|(?<!\p{L})(?:pln|usd|eur|zł|tys|mln|mld|january|february|march|april|may|june|july|august|september|october|november|december|monday|tuesday|wednesday|thursday|friday|saturday|sunday|poniedzia(?:łek|łku|łkiem|łki|łków)|wtor(?:ek|ku|kiem|ki|ków)|środ(?:a|y|ę|ą|zie|o|ach|ami|om)|czwart(?:ek|ku|kiem|ki|ków)|piąt(?:ek|ku|kiem|ki|ków)|sobot(?:a|y|ę|ą|cie|o|ach|ami|om)|niedziel(?:a|i|ę|ą|e|o|ach|ami|om)|stycz(?:eń|nia|niowi|niem|niu)|lut(?:y|ego|emu|ym)|mar(?:zec|ca|cowi|cem|cu)|kwie(?:cień|tnia|tniowi|tniem|tniu)|maj(?:a|owi|em|u)?|czerwc(?:a|owi|em|u)|czerwiec|lip(?:iec|ca|cowi|cem|cu)|sierp(?:ień|nia|niowi|niem|niu)|wrześ(?:ień|nia|niowi|niem|niu)|wrzesień|październik(?:a|owi|iem|u)?|listopad(?:a|owi|em|zie)?|grud(?:zień|nia|niowi|niem|niu)|jutro|tomorrow|today|dziś|dzisiaj|pojutrze|wczoraj|yesterday)(?!\p{L})/gu)||[]).map(normalizeFactToken).sort();
const flags=[/na okres test|na czas test|during (?:the )?test/i,/(?<!\p{L})(?:nie|bez|no longer|not|never|cannot|can't|won't)(?!\p{L})/iu,/(?<!\p{L})(?:jeśli|jeżeli|pod warunkiem|o ile|if|unless|provided|przy ograniczeniu)(?!\p{L})/iu,/\b(gwarantuj|zobowiązuj|guarantee|promise|commit to)/i,
  /(?:^|\s)(?:może|być może|możliwe|prawdopodobnie|wstępnie|około|chyba|szacuj\p{L}*|might|maybe|probably|possibly|approximately|roughly|could)(?!\p{L})/iu,
  /(?:^|\s)(?:mo[zż]emy|mo[zż]na|m[oó]głbym|could|can|may)(?!\p{L})/iu,
  /(?:^|\s)(?:planuj\p{L}*|zamierza\p{L}*|plan to|intend to)(?!\p{L})/iu,
  /(?:^|\s)(?:najwcześniej|minimum|co najmniej|at least|no earlier than)(?!\p{L})/iu,
  /(?:^|\s)(?:najpóźniej|maksymalnie|najwyżej|at most|no later than)(?!\p{L})/iu,
  /(?:^|\s)(?:po akceptacji|po zgodzie|po zatwierdzeniu|subject to|upon approval|after approval)(?!\p{L})/iu];
export function speakable(original,s,limit=18) {
  if(!s || unsafeAdvice(s)) return false;
  const words=String(s).replace(/[|*]/g,' ').replace(/\s+/g,' ').trim();
  if(!words.length) return false;
  const sentences=words.split(/[!?]+|\.(?=\s|$)/).map(t=>t.trim()).filter(Boolean);
  if(!sentences.length || sentences.length>3) return false;
  return sentences.every(t=>t.split(/\s+/).length<=limit)
    && JSON.stringify(facts(original))===JSON.stringify(facts(words))
    && flags.every(rx=>rx.test(original)===rx.test(words));
}
export function speakablePowerPhrase(original,s,limit=12) {
  if(!s || unsafeAdvice(s)) return false;
  const words=String(s).replace(/[|*]/g,' ').replace(/\s+/g,' ').trim();
  if(!words.length) return false;
  const sentences=words.split(/[!?]+|\.(?=\s|$)/).map(t=>t.trim()).filter(Boolean);
  if(!sentences.length || sentences.length>2) return false;
  if(!sentences.every(t=>t.split(/\s+/).length<=limit)) return false;
  const origFacts=new Set(facts(original));
  return facts(words).every(f=>origFacts.has(f));
}
export function markSpeech(s) {
  const raw=String(s||'').trim();
  const tokens=raw.replace(/[|*]/g,' ').replace(/\s+/g,' ').trim().split(/\s+/).filter(Boolean);
  if(!tokens.length) return '';
  const number=tokens.findIndex(w=>/\d/.test(w));
  const markedMatch=raw.match(/\*\*([^*]+)\*\*/);
  const markedWords=markedMatch ? markedMatch[1].trim().split(/\s+/).filter(Boolean) : [];
  let stressStart=-1, stressLen=1;
  if(markedWords.length){
    for(let i=0;i<=tokens.length-markedWords.length;i++){
      if(markedWords.every((mw,j)=>tokens[i+j]===mw)){ stressStart=i; stressLen=markedWords.length; break; }
    }
  }
  if(stressStart<0){
    stressStart=number>=0?number:Math.max(0,tokens.findIndex(w=>w.length>=6));
    stressLen=1;
  }
  const hasPipe=raw.includes('|');
  const pipeTokensBefore=hasPipe ? raw.split('|')[0].replace(/\*/g,' ').trim().split(/\s+/).filter(Boolean).length : -1;
  const pause=pipeTokensBefore>0 && pipeTokensBefore<tokens.length ? pipeTokensBefore : (number>0?number:Math.max(1,Math.ceil(tokens.length/2)));
  if(stressLen===1){
    tokens[stressStart]='**'+tokens[stressStart]+'**';
  } else {
    tokens[stressStart]='**'+tokens[stressStart];
    tokens[stressStart+stressLen-1]=tokens[stressStart+stressLen-1]+'**';
  }
  tokens.splice(Math.min(pause,tokens.length),0,'|');
  return tokens.join(' ');
}
export function parseRange(s) {
  const m=/^(\d{1,3}):([0-5]\d)\s*[–-]\s*(\d{1,3}):([0-5]\d)/.exec(String(s));
  if(!m) return null;
  const startMs=(+m[1]*60 + +m[2])*1000, endMs=(+m[3]*60 + +m[4])*1000;
  return endMs>startMs ? {startMs,endMs}:null;
}
export function attachEvidence(r,{turns,durationMs,raw,windows=[]}) {
  for(const w of windows){
    const t=turns[Number(w.turnId.slice(1))];
    if(t?.mine && Number.isFinite(w.sourceStartMs) && w.sourceEndMs>w.sourceStartMs) {
      t.startMs=w.sourceStartMs;t.endMs=w.sourceEndMs;
    }
  }
  const ex=r.executiveCoach;
  if(!ex) return;
  const groups=[[ex,'rewrites',['improvedExecutiveVersion','directiveVersion','collaborativeVersion','powerPhrase']],
    [r.polishCoach,'rewrites',['conciseVersion','professionalVersion','executiveVersion']],
    [r.englishCoach,'items',['correctedVersion','professionalVersion','executiveVersion']]];
  const errors=new Set();
  if (unsafeAdvice(JSON.stringify(raw))) errors.add('unsafe_input');
  let total=0, anchored=0;
  for (const [section,key,fields] of groups) {
    if(!section) continue;
    const entries=section[key]||[];
    const submitted=section===ex?raw?.executiveCoach?.rewrites:section===r.polishCoach?raw?.polishCoach?.rewrites:raw?.englishCoach?.items;
    total+=Math.max(submitted?.length||0,entries.length);
    section[key]=entries.filter(x=>{
      const turn=findSource(x.originalUtterance,turns,x.turnId)||(x.turnId?findSource(x.originalUtterance,turns):null);
      if(!turn || (durationMs && turn.startMs>=durationMs)) {errors.add('unverified_source');return false;}
      x.timestampMs=turn.startMs;
      x.turnId=turn.turnId;
      x.speakerId=turn.speakerId;
      const verified=Number.isFinite(turn.startMs) && turn.startMs>=0 && durationMs>0 && turn.startMs<durationMs;
      x.anchorVerified=verified;
      if(!verified) x.timestampMs=null;
      if(x.asrSuspect) {
        if(verified) anchored++;
        (r.englishCoach.uncertain??=[]).push({timestampMs:x.timestampMs,originalUtterance:x.originalUtterance,asrSuspect:true});
        return false;
      }
      if(section===r.englishCoach && x.incompleteSource)errors.add('incomplete_english_evidence');
      if(!speakable(x.originalUtterance,x[fields[0]])) {errors.add('unsafe_or_long_rewrite');return false;}
      x.delivery={};
      for(const field of fields) if(x[field]) {
        const ok=field==='powerPhrase'
          ? speakablePowerPhrase(x.originalUtterance,x[field],12)
          : speakable(x.originalUtterance,x[field],18);
        if(!ok) {
          const val=String(x[field]);
          const wordsOnly=val.replace(/[|*]/g,' ').replace(/\s+/g,' ').trim();
          const factViolation=field==='powerPhrase'
            ? facts(wordsOnly).some(f=>!facts(x.originalUtterance).includes(f))
            : JSON.stringify(facts(x.originalUtterance))!==JSON.stringify(facts(wordsOnly)) || flags.some(rx=>rx.test(x.originalUtterance)!==rx.test(wordsOnly));
          if(unsafeAdvice(val) || factViolation) errors.add('unsafe_or_long_variant');
          x[field]=null;
        } else x.delivery[field]=markSpeech(x[field]);
      }
      if(verified) anchored++;
      if(section===ex) {
        x.supportQuotes=(x.supportQuotes||[]).filter(q=>{
          const p=findSource(q,turns);
          return p && p.startMs!=null && p.startMs>=0 && p.startMs<durationMs && !unsafeAdvice(q);
        });
        const next=turns[turns.indexOf(turn)+1];
        const reaction=next && !next.mine && !next.ambiguous && next.speaker && verified && turn.endMs!=null && next.startMs>=turn.endMs && next.startMs>turn.startMs && next.startMs<durationMs;
        x.interlocutorEffect=reaction?next.text.slice(0,200):null;
        x.reaction=reaction?{turnId:next.turnId,timestampMs:next.startMs,text:x.interlocutorEffect}:null;
      }
      return true;
    });
  }
  for(const [key,d] of Object.entries(ex.dimensions||{})) {
    const t=findSource(d.evidenceQuote,turns);
    if(!t || durationMs && (t.startMs==null || t.startMs<0 || t.startMs>=durationMs)) { delete ex.dimensions[key]; errors.add('dimension_without_evidence'); }
    else d.turnId=t.turnId;
  }
  if(!Object.keys(ex.dimensions||{}).length){
    ex.overallScore=null;
    if(ex.continuityCheck)ex.continuityCheck.verdict='Brak danych';
  }
  if(r.polishCoach && r.polishCoach.status!=='evaluated') r.polishCoach.overallScore=r.polishCoach.clarityScore=null;
  for(const name of ['polishCoach','meetingPerformanceCoach']){
    const section=r[name];
    if(!section)continue;
    const q=raw?.[name]?.evidenceQuote;
    const src=findSource(q,turns);
    if(src && (!durationMs || (Number.isFinite(src.startMs)&&src.startMs>=0&&src.startMs<durationMs)) && !unsafeAdvice(q)){
      section.evidenceQuote=q;
      section.turnId=src.turnId;
    }else if(section.overallScore!=null || section.clarityScore!=null){
      // A verified PL correction or local transcript finding can support a legacy language report.
      const legacy=name==='polishCoach' && q===undefined && (section.rewrites?.length || section.orthophony?.findings?.length);
      if(!legacy){
        section.overallScore=null;
        if(name==='polishCoach')section.clarityScore=null;
        errors.add('missing_'+name+'_evidence');
      }
    }
  }
  const obs=r.voiceCoach?.subjectiveObservations;
  const n=raw?.voiceCoach?.subjectiveObservations?.notes?.length ?? obs?.notes?.length ?? 0;
  const notes=[];
  if(obs) obs.notes=(obs.notes||[]).filter(s=>{
    const span=parseRange(s);
    if(!span || unsafeAdvice(s) || durationMs && span.endMs>durationMs) return false;
    const hits=turns.filter(t=>t.mine && t.startMs!=null && span.startMs>=t.startMs && t.endMs>=span.endMs);
    if(hits.length===1){
      if(durationMs>0) notes.push({...span,turnId:hits[0].turnId,text:s});
      return true;
    }
    const foreignOverlap=turns.some(t=>!t.mine && t.startMs!=null && t.endMs!=null
      && Math.min(span.endMs,t.endMs)-Math.max(span.startMs,t.startMs)>500);
    if(!foreignOverlap && durationMs>0){
      const mineOverlaps=turns
        .filter(t=>t.mine && t.startMs!=null && t.endMs!=null && Math.min(span.endMs,t.endMs)-Math.max(span.startMs,t.startMs)>0)
        .map(t=>({t,overlap:Math.min(span.endMs,t.endMs)-Math.max(span.startMs,t.startMs)}))
        .sort((a,b)=>b.overlap-a.overlap);
      const totalOverlap=mineOverlaps.reduce((n,x)=>n+x.overlap,0);
      const spanDur=span.endMs-span.startMs;
      if(mineOverlaps.length>=1 && totalOverlap>=Math.max(500,spanDur-1500)){
        const primary=mineOverlaps[0].t;
        const cStart=Math.max(span.startMs,primary.startMs);
        const cEnd=Math.min(span.endMs,primary.endMs);
        if(cEnd>cStart){
          notes.push({startMs:cStart,endMs:cEnd,turnId:primary.turnId,text:s});
          return true;
        }
      }
    }
    return !durationMs && turns.every(t=>t.mine);
  });
  const moments=(ex.rewrites||[]).filter(x=>x.anchorVerified).map(x=>{
    const t=turns.find(t=>t.turnId===x.turnId);
    const win=windows.find(w=>w.turnId===t.turnId);
    const quote=fold(x.originalUtterance);
    const words=win?.words||[];
    const size=quote.split(' ').length;
    const offsets=words.flatMap((w,i)=>fold(w.text)===quote.split(' ')[0] && fold(words.slice(i,i+size).map(z=>z.text).join(' '))===quote?[i]:[]);
    const wordTimes=offsets.length===1 ? words.slice(offsets[0],offsets[0]+size).map(({text,startMs,endMs})=>({text,startMs,endMs})):[];
    const prev=turns[turns.indexOf(t)-1];
    const objection=prev && !prev.mine && prev.speaker && !prev.ambiguous && prev.startMs!=null && prev.startMs<t.startMs && /[?]|zastrze|za drogo|obiekcj|too expensive|concern/i.test(prev.text);
    return {turnId:t.turnId,speakerId:t.speakerId,startMs:t.startMs,endMs:t.endMs,wordTimes,timingSource:win?.timingSource||null,
      context:objection?{turnId:prev.turnId,timestampMs:prev.startMs,text:prev.text.slice(0,200)}:null,
      voice:notes.filter(o=>o.turnId===t.turnId),reaction:x.reaction,
      metrics:!r.voiceCoach?.audioQualityBlocked && r.voiceCoach?.status==='evaluated' ? windows.find(w=>w.turnId===t.turnId)?.metrics??null:null};
  });
  const weight=x=>Number(Boolean(x.context))+Number(Boolean(x.voice.length))+Number(Boolean(x.metrics))+Number(Boolean(x.reaction));
  moments.sort((a,b)=>weight(b)-weight(a));
  const lead=moments[0], rewrite=ex.rewrites?.find(x=>x.turnId===lead?.turnId);
  const strength=obs?.strengthToKeep, cue=obs?.strengthTimeMs;
  const noteProof=notes.find(x=>Number.isFinite(cue)&&x.startMs<=cue&&cue<x.endMs);
  const eventProof=!noteProof && Number.isFinite(cue) && (raw?.voiceCoach?.subjectiveObservations?.events||[]).some(e=>{
    if(!e||e.confidence!=='high'||e.asrSuspect===true||!Number.isInteger(e.startMs)||!Number.isInteger(e.endMs))return false;
    const w=windows.find(x=>x.turnId===e.turnId && e.startMs>=x.localStartMs-350 && e.endMs<=x.localEndMs+350);
    if(!w)return false;
    const sStart=w.sourceStartMs+Math.max(0,e.startMs-w.localStartMs);
    const sEnd=Math.min(w.sourceEndMs,w.sourceStartMs+Math.max(0,e.endMs-w.localStartMs));
    return sStart<=cue && cue<Math.max(sStart+1,sEnd);
  });
  const proof=Boolean(noteProof || eventProof);
  if(obs && (!proof || !strength || strength.trim().split(/\s+/).length<4 || !/pauz|końc|akcent|temp|intonac|rytm|dynamik|artykul|dykcj|barw|kadencj|brzmien|głośn|stress|pace|pause|ending|pitch|wyraźn/i.test(strength))) {
    if(strength) errors.add('unverified_strength');
    obs.strengthToKeep=null;
  }
  const priorities=[['structure',rewrite?.weaknessReason||rewrite?.rationale],
    ['voice',lead?.voice[0]?.text],['language',r.polishCoach?.rewrites?.find(x=>x.turnId===lead?.turnId)?.rationale ||
      r.englishCoach?.items?.find(x=>x.turnId===lead?.turnId)?.grammarRule]].filter(([,v])=>v).slice(0,3).map(([area,text])=>({area,text}));
  const topDimStrength=Object.entries(ex.dimensions||{})
    .filter(([,d])=>d && Number(d.score)>=4 && d.evidenceQuote && d.turnId && d.assessment)
    .sort((a,b)=>b[1].score-a[1].score)[0];
  const contentStrength=topDimStrength ? {
    dimension:topDimStrength[0],
    score:topDimStrength[1].score,
    text:topDimStrength[1].assessment,
    quote:topDimStrength[1].evidenceQuote,
    turnId:topDimStrength[1].turnId,
    timestampMs:turns.find(t=>t.turnId===topDimStrength[1].turnId)?.startMs ?? null
  } : null;
  r.lesson={moments,mechanism:rewrite?.weaknessReason||ex.dominantHabit?.name||null,priorities,
    strengthToKeep:obs?.strengthToKeep?{text:strength,timestampMs:cue}:null,
    contentStrengthToKeep:contentStrength};
  r.evidence={errors:[...errors],rewrites:{total,anchored},notes:{total:n,anchored:notes.length},notesByTurn:notes};
}
