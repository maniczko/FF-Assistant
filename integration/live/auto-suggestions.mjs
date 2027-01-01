import {readTranscript} from '../capture/capture-policy.mjs';
import {createHash} from 'node:crypto';
import {createMeetingIdentityResolver,extractExternalMeetingId} from '../capture/meeting-identity.mjs';
import {evaluateNegotiationUtterance} from '../productivity/negotiation-assistant.mjs';
import {suggestLiveEnglishPhrasing} from '../productivity/english-coach.mjs';
import {classifyTurn} from './intent-classifier.mjs';
import {classifyEnding} from './turn-detector.mjs';
import {normalizeSuggestionProfile,enabledCategories} from './suggestion-profile.mjs';
import {isPermanentAiFailure} from './api-availability.mjs';

const questionStart=/^(?:(?:who|what|when|where|why|how|which|whose|czy|kto|kiedy|dlaczego|jak|co|ile|gdzie|który|jaki|jaka|jakie|qui|quand|comment|pourquoi|combien|quel|quelle|où|est-ce que|qu'est-ce que)\s|(?:can|could|will|would|do|does|should|are|is)\s+(?:you|we|they|he|she|it|this|the)\s|(?:pouvez|peux|avez|est)-(?:vous|tu|il|elle)\s)/iu;
const rules = [
  ['conflict', /sprzeczn|poprzedni termin|wcze[sś]niej ustal|previously agreed|contradict|contrairement|accord pr[ée]c[ée]dent/iu, 'Sprawdź datę i źródło poprzedniego ustalenia przed potwierdzeniem zmiany.'],
  ['reply', /(?:iwo|project manager)[, :]+(?:czy|jak|co|can|could|what|peux|pourrais|est-ce)/iu, 'Odpowiedz na pytanie skierowane do Ciebie i wskaż ustalenie wymagające potwierdzenia.'],
  ['language', /po francusku|po angielsku|en fran[cç]ais|in (?:english|french)|how (?:do|would|can) (?:i|you|we) say|comment (?:dit|dire|formuler)|jak (?:to )?(?:powiedzie[cć]|przetłumaczy[cć])/iu, 'Zaproponuj krótką wersję wypowiedzi w języku wskazanym przez rozmówcę.'],
  ['risk', /ryzyk|zablok|zagro[zż]|utkn|op[oó]źni|blocked|risk|blocker|delayed|delay|risque|bloqu[ée]|retard/iu, 'Dopytaj, co odblokuje ten temat i kto może podjąć decyzję.'],
  ['action', /wdro[zż]|termin|właściciel|odpowiada|decyzj[aeę]|deadline|rollout|deploy|go.live|responsable|[ée]ch[ée]ance|d[ée]ploiement|d[ée]cision/iu, 'Potwierdź właściciela działania i termin jego odbioru.'],
  ['question', new RegExp(questionStart.source+'|[?？]\\s*$','iu'), 'Doprecyzuj, jakiej informacji lub decyzji potrzebuje rozmówca.']
];
// An older question may remain in the transcript after a new one is asked.
function newerQuestion(lines, target) {
  const pos=lines.lastIndexOf(target);
  return pos>=0 && lines.slice(pos+1).some(text=>questionStart.test(text)||/[?？][”"']?$/u.test(text));
}
export function classify(line, enabled, {selfNames=[]}={}) {
  if (/^(thanks|merci|dzięki|how are you|jak się masz|comment ça va)/iu.test(line)) return null;
  if (enabled.includes('negotiation')) {
    const neg = evaluateNegotiationUtterance({ utterance: line });
    if (neg) {
      const hint = [neg.questions[0], neg.responseOptions[0]].filter(Boolean).join(' ');
      return ['negotiation', null, hint || neg.uncertaintyNote];
    }
  }
  if(enabled.includes('conflict') && /(?:zamiast|instead of|au lieu de)\s+.{1,55}?(?:\d|pi\u0105tku|friday|vendredi)/iu.test(line) &&
     /(?:termin|deadline|date|bud\u017cet|budget|kwot|amount|montant|ustal|agreed|convenu)/iu.test(line)){
    return ['conflict',null,'Porównaj poprzednie ustalenie z propozycją. Kto potwierdzi zmianę i od kiedy obowiązuje?'];
  }
  if(enabled.includes('risk') && /(?:eskalacj|eskaluj|escalat|escalade|comité de pilotage|steering committee|naruszenie sla|sla breach|dépassement du sla)/iu.test(line) &&
      !/(?:bez eskalacji|nie eskaluj|no escalation|sans escalade)/iu.test(line)){
    return ['risk',null,'Ustal wpływ na klienta, osobę odpowiedzialną i godzinę kolejnej aktualizacji.'];
  }
  if(enabled.includes('action') && /^(?:zobowiązuję się|prześlę|dostarczę|i will (?:send|deliver|prepare)|je (?:vais envoyer|livrerai|préparerai))/iu.test(line)){
    return ['action',null,'Potwierdź, kto dostarczy wynik, w jakim terminie i kto go odbierze.'];
  }
  const baseHit = rules.find(([category,pattern])=>enabled.includes(category) && (category!=='reply'||!selfNames.length) && pattern.test(line));
  if (baseHit) return baseHit;
  if (enabled.includes('english')) {
    const engTip = suggestLiveEnglishPhrasing(line, { enabled: true });
    if (engTip) return ['english', null, engTip];
  }
  return null;
}
export const categories=rules.map(rule=>rule[0]);

// FF-113/114 in the app's suggestion mode. The plain rules above treat any '?' as a question; the
// intent classifier knows rhetorical, self-answered and small-talk questions, requests without a
// question mark, the addressee and own speech. The speaker label from the screen is only a hint.
const QUESTION_LIKE=new Set(['question','reply']);
const NOT_A_REAL_QUESTION=new Set(['rhetorical_phrase','tag_question','self_answered','smalltalk_or_logistics','backchannel']);
const questionRule=rules.find(rule=>rule[0]==='question');
const foldName=s=>String(s||'').normalize('NFD').replace(/\p{M}/gu,'').replace(/\u0142/g,'l').replace(/\u0141/g,'L').toLowerCase().trim();
const firstNameOf=label=>foldName(label).replace(/[^\p{L}\s-]/gu,' ').trim().split(/\s+/)[0]||'';
export function isOwnLabel(label,{selfNames=[],selfLabels=[]}={}){
  if(!label)return false;
  if(selfLabels.some(x=>x===label))return true;
  const first=firstNameOf(label);
  // 'Iwo Kowalski' is the user; 'Iwo (telefon)' is left to FF-114 as a label that only resembles the user.
  return Boolean(first)&&selfNames.some(n=>foldName(n)===first)&&!/[()]/.test(label);
}
// FF-119 threshold per category: 'sensitive' keeps the plain rules, 'balanced' is the classifier gate
// below, 'strict' also needs the line to ask something (a question or a request the classifier accepts).
export function classifyWithSpeaker(line,enabled,{speaker=null,selfNames=[],selfLabels=[],participants=[],previousSpeakerIsSelf=false,thresholdOf=()=>'balanced'}={}){
  const isSelf=isOwnLabel(speaker,{selfNames,selfLabels});
  if(isSelf)return null;                       // own speech never triggers (FF-115), whatever the threshold
  const raw=classify(line,enabled,{selfNames});
  const cls=classifyTurn({text:line,speakerLabel:speaker,speakerKnown:Boolean(speaker),isSelf:false,endsAs:'complete',closedBy:'silence'},
    {selfNames,participants,previousSpeakerIsSelf,rosterDeclared:false});
  if(cls.addressee==='other' && cls.reasons.includes('named_other'))return null;
  if(selfNames.length && enabled.includes('reply') && cls.addressee==='user' && cls.reasons.includes('named_user') &&
     cls.trigger!=='none' && /(?:^|[, :]+)(?:czy|jak|co|can|could|what|peux|pourrais|est-ce)\b/iu.test(line) &&
     !['risk','conflict','language','negotiation'].includes(raw?.[0]))return rules.find(r=>r[0]==='reply');
  if(raw&&thresholdOf(raw[0])==='sensitive')return raw;
  // A question the classifier recognised as rhetorical, self-answered or small talk is no topic event either
  // ('Who doesn't love a good deadline?' must not fire the deadline rule).
  if(cls.trigger==='none'&&/\?/.test(line)&&cls.reasons.some(x=>NOT_A_REAL_QUESTION.has(x)))return null;
  let rule=raw;
  if(rule&&QUESTION_LIKE.has(rule[0]))rule=cls.trigger==='none'?null:rule;
  else if(!rule&&enabled.includes('question')&&cls.trigger!=='none')rule=questionRule;   // e.g. a request without '?'
  if(rule&&thresholdOf(rule[0])==='strict'&&(cls.trigger==='none'||!['user','group'].includes(cls.addressee)))return null;
  return rule;
}
/**
 * FF-117: may a suggestion be generated without a click? Only when the turn classifier is sure: a complete
 * question or request from a known other speaker, addressed to the user (classifyTurn 'auto'). Unknown
 * speaker, overlap, an unfinished turn, a question to someone else or a long monologue give 'offer'.
 */
// Turn order is not used: in classifyTurn it only infers the addressee with 'turn_order_only' uncertainty, which is never 'auto'.
export function autoConfident(line,{speaker=null,selfNames=[],selfLabels=[],participants=[]}={}){
  if(!speaker||isOwnLabel(speaker,{selfNames,selfLabels}))return false;
  // The desktop reader sees the latest visible line, with no proof that the speaker has finished. Only a line
  // that ends as a complete sentence counts as a closed turn; an unfinished or ambiguous one ("Iwo, możesz")
  // stays an offer the user clicks.
  if(classifyEnding(line)!=='complete')return false;
  const cls=classifyTurn({text:line,speakerLabel:speaker,speakerKnown:true,isSelf:false,endsAs:'complete',closedBy:'silence'},
    {selfNames,participants,rosterDeclared:false});
  return cls.trigger==='auto';
}
export const optInCategories = Object.freeze(['negotiation', 'english']);
export const allCategories = Object.freeze([...categories, ...optInCategories]);
const hash=line=>createHash('sha256').update(line.trim().toLowerCase()).digest('hex');

// Keep only hashed tokens in memory. Numbers and named subjects distinguish changes
// within the same category; common trigger words do not identify a topic.
const topicStopWords = new Set(`termin terminie terminem deadline wdrozenie wdrozenia wdrozen deployment deploy rollout deploiement echeance ryzyko ryzyka risk risque blocked zablokowany zablokowana bloquee bloque opoznienie delay delayed retard projekt project projet owner wlasciciel responsable decyzja decision jest bedzie jestesmy mamy nowy the is a an of for in on le la les un une de du des est pour avec dans czy kto jak what who when how qui comment quand`.split(' '));
const months = new Map([
  ['stycznia','jan'],['january','jan'],['janvier','jan'],['lutego','feb'],['february','feb'],['fevrier','feb'],
  ['marca','mar'],['march','mar'],['mars','mar'],['kwietnia','apr'],['april','apr'],['avril','apr'],
  ['maja','may'],['mai','may'],['may','may'],['czerwca','jun'],['june','jun'],['juin','jun'],
  ['lipca','jul'],['july','jul'],['juillet','jul'],['sierpnia','aug'],['august','aug'],['aout','aug'],
  ['wrzesnia','sep'],['september','sep'],['septembre','sep'],['pazdziernika','oct'],['october','oct'],['octobre','oct'],
  ['listopada','nov'],['november','nov'],['novembre','nov'],['grudnia','dec'],['december','dec'],['decembre','dec']
]);
function describeTopic(line, category) {
  const words=line.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  // Compare ordered facts before fuzzy topic matching. Retain only their digest.
  const markers = line.normalize('NFKC').replaceAll('−','-').normalize('NFD')
    .replace(/\p{M}/gu,'').toLowerCase().match(/[+-]?\d+(?:[.,:]\d+)*%?|[\p{L}]+|\?/gu) || [];
  const facts=markers.filter(w=>months.has(w)||/^(?:[+-]?\d|\?|nie$|no$|not$|never$|ne$|pas$|sans$|jamais$|nigdy$|bez$|wy?[lł]acz|zatwierdz|odrzuc|akcept|zwieksz|zmniejsz|uruch|wstrzym|anuluj|go$|increase|decrease|approv|reject|enable|disable|stop$|start$|dzis|jutro|poniedzia|wtor|srod|czwart|piat|sobot|niedziel|monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)/u.test(w))
    .map(w=>months.get(w)||w);
  const subjects=words.filter(word=>word.length>2 && !/^\d/.test(word) && !topicStopWords.has(word)).map(word=>months.get(word)||word);
  return {category, facts:hash(JSON.stringify(facts)), hasNumbers:words.some(w=>/^\d/.test(w)), subjects:new Set(subjects.map(hash)), exact:hash(line)};
}
function sameTopic(a,b) {
  if(a.category!==b.category)return false;
  if(a.exact===b.exact)return true;
  if(a.facts!==b.facts)return false;
  if(a.hasNumbers && (!a.subjects.size || !b.subjects.size))return true;
  if(!a.subjects.size || !b.subjects.size)return false;
  const common=[...a.subjects].filter(word=>b.subjects.has(word)).length;
  return common/Math.min(a.subjects.size,b.subjects.size)>=0.6;
}

export function createManualPriority({yieldAutomatic,emit,isEnded}) {
  let pending=0;
  let generation=0;
  return {
    canRead:()=>pending===0,
    cancel:()=>{generation++;},
    async run(operationId,work){
      const startedGeneration=generation;
      pending++;
      try {
        await yieldAutomatic();
        if(isEnded())return;
        if(startedGeneration!==generation){
          emit({type:'desktop.error',operationId,code:'cancelled'});
          return;
        }
        await work();
      } finally { pending--; }
    }
  };
}

export function createAutoSuggestions({reader,generate,emit,canRead,meetingIdentity,now=Date.now,setTimer=setTimeout,clearTimer=clearTimeout}) {
  const identity=meetingIdentity ?? createMeetingIdentityResolver();
  let run, timer, pending;
  const status=(r,state,reason,extra={})=>emit({type:'auto.status',token:r.token,state,reason,...extra});
  // FF-116 (confirm mode): a paid suggestion is first only a discreet offer. The utterance stays in
  // memory, nothing leaves the computer until the user accepts. At most one offer is open at a time.
  function withdrawOffer(r,reason){
    if(!r?.offer)return;
    emit({type:'auto.offer.withdraw',token:r.token,offerId:r.offer.offerId,reason});
    r.offer=null;
  }
  const ratings={helpful:0,unhelpful:0};
  function stop(reason='stopped',extra) {
    clearTimer(timer);
    withdrawOffer(run,reason);
    if(run?.interval===2000)reader.resetPassive?.();
    if(run){run.controller.abort();status(run,'off',reason,extra);}
    run=null;
    if(!meetingIdentity)identity.reset();
  }
  function pause(reason='paused') {
    if(!run)return;
    run.resumeRequested=false;
    if(run.paused)return;
    withdrawOffer(run,'paused');
    if(run.interval===2000&&reason!=='manual_priority')reader.resetPassive?.();
    run.paused=true;clearTimer(timer);run.controller.abort();status(run,'paused',reason);
  }
  function schedule(r,delay){
    if(run===r&&!r.paused)timer=setTimer(()=>tick(r),delay);
  }
  function tick(r){
    if(run!==r||r.paused)return;
    // An accepted offer is being generated: pick the tick up again when it is done.
    if(pending){if(r.accepting)r.skippedTick=true;return;}
    if(!canRead()){schedule(r,r.interval);return;}
    pending=cycle(r,r.controller.signal).catch(()=>{if(run===r)pause('read_error');})
      .finally(()=>{
        pending=null;
        if(run===r && r.paused && r.resumeRequested){
          r.resumeRequested=false;
          r.controller=new AbortController();
          r.paused=false;
          r.needsBaseline=true;
          status(r,'active','resumed');
          schedule(r,0);
        }else schedule(r,r.interval);
      });
    return pending;
  }
  function readFrame(r,signal){
    return readTranscript(reader,{signal,maxChars:12000,maxTokens:600},{mode:r.interval===2000?'passive':'standard'});
  }
  async function cycle(r,signal){
    if(r.interval===2000&&r.lastRead!=null&&(now()<r.lastRead||now()-r.lastRead>30000)){
      withdrawOffer(r,'expired');r.needsBaseline=true;r.ratable=false;r.visible=null;
    }
    r.lastRead=now();
    const frame=await readFrame(r,signal);
    if(signal.aborted)return;
    if(frame?.quiet&&r.interval===2000){r.misses=0;if(r.offer)withdrawOffer(r,'expired');return;}
    if(!frame&&r.interval===2000){
      if(++r.misses>=5)pause('read_error');
      return;
    }
    r.misses=0;
    if(!frame.ok||!frame.sourceId||!Number.isFinite(frame.capturedAt)||!['restored','not_needed'].includes(frame.restore?.panel)||
       frame.effects?.clipboard!=='untouched'||frame.notices?.length){stop('source_or_restore');return;}
    const age=now()-frame.capturedAt;
    if(age<0||age>120000){pause('read_error');return;}
    const input={sourceId:frame.sourceId,text:frame.text,externalMeetingId:frame.meetingHint,nowMs:frame.capturedAt};
    // Only the foreground path can clear history, invalidate pins and switch budgets.
    // Do not advance its shared resolver before it can observe a boundary.
    const manual=meetingIdentity?.current?.();
    const external=extractExternalMeetingId(frame.meetingHint);
    if(manual && (manual.sourceId!==frame.sourceId || (external
        ? manual.meetingId!=='ff-'+external : identity.needsConfirmation(input)))){
      stop('meeting_changed');return;
    }
    const meta=identity.resolve(input);
    if(r.meeting&&(r.meeting!==meta.meetingId||r.source!==frame.sourceId)){stop('meeting_changed');return;}
    r.external=external;r.epoch=meta.epoch;r.lastCapture=frame.capturedAt;
    const current=frame.text.trim().split(/\r?\n/).map(x=>x.trim()).filter(Boolean).slice(-120);
    if(!current.length)return;
    const signatures=current.map(hash);
    if(!r.meeting || r.needsBaseline){
      r.needsBaseline=false;
      r.meeting=meta.meetingId;r.source=frame.sourceId;r.previous=signatures;status(r,'active','baseline');return;
    }
    let overlap=Math.min(r.previous.length,signatures.length);
    while(overlap&&!r.previous.slice(-overlap).every((x,i)=>x===signatures[i]))overlap--;
    // Only tolerate edits after two unchanged anchors within the same verified meeting.
    if(!overlap){
      for(let changed=1;changed<=2;changed++){
        const prefix=r.previous.slice(0,-changed);
        if(prefix.length>=2&&prefix.every((v,i)=>v===signatures[i])){overlap=prefix.length;break;}
      }
    }
    r.previous=signatures;
    if(!overlap){stop('continuity_lost');return;}
    if(r.offer&&!current.includes(r.offer.line))withdrawOffer(r,'source_corrected');
    const fresh=current.slice(overlap);
    if(r.interval===2000&&fresh.length&&classifyEnding(fresh.at(-1))==='incomplete'){
      // Reconsider the last line after Fireflies finishes it, even with only one earlier anchor.
      r.previous=signatures.slice(0,-1);
      fresh.pop();
    }
    const at=now();
    if(r.offer&&at>=r.offer.expiresAt)withdrawOffer(r,'expired');
    r.recent=r.recent.filter(x=>at-x.at<600000);
    r.seen=r.seen.filter(x=>at-x.at<600000);
    r.offered=r.offered.filter(x=>at-x<600000);

    // Who said each line, from the speaker labels on screen (memory only).
    const speakerOf=new Map();
    for(const pair of Array.isArray(frame.speakers)?frame.speakers:[]){
      if(Array.isArray(pair)&&typeof pair[0]==='string'&&typeof pair[1]==='string')speakerOf.set(pair[1].trim(),pair[0]);
    }
    const participants=[...new Set(speakerOf.values())];
    const self={selfNames:r.selfNames,selfLabels:r.selfLabels};
    const answered=line=>current.slice(current.lastIndexOf(line)+1).some(x=>isOwnLabel(speakerOf.get(x),self));
    if(r.offer&&(answered(r.offer.line)||newerQuestion(current,r.offer.line)))withdrawOffer(r,'source_corrected');
    if(r.visible&&(!current.includes(r.visible)||answered(r.visible)||newerQuestion(current,r.visible))){
      r.visible=null;r.ratable=false;
      emit({type:'auto.suggestion.withdrawn',token:r.token,reason:'superseded'});
    }
    if(r.recent.length>=3)return;
    let selected,priority=-1;
    for(let i=fresh.length-1;i>=0;i--){
      const line=fresh[i];
      if(isOwnLabel(speakerOf.get(line),self))break;
      if(i<fresh.length-1 && newerQuestion(fresh,line))break;
      const rule=classifyWithSpeaker(line,r.enabled,{speaker:speakerOf.get(line)??null,...self,participants,thresholdOf:r.thresholdOf});
      if(!rule || r.muted.has(rule[0]))continue;
      const topic=describeTopic(line,rule[0]);
      const duplicate=r.seen.find(item=>sameTopic(item.topic,topic));
      if(duplicate){duplicate.at=at;continue;}
      const related=r.recent.some(entry=>[...topic.subjects].some(word=>entry.topic.subjects.has(word)));
      const score=(r.interval===2000?1:0)*(
        (autoConfident(line,{speaker:speakerOf.get(line)??null,...self,participants})?4:0)+
        (['risk','conflict'].includes(rule[0])?2:0)+(line.includes('?')?1:0)+(related?0.5:0));
      if(score>priority){priority=score;selected={line,rule,topic,speaker:speakerOf.get(line)??null};}
      if(r.interval!==2000)break;
    }
    if(!selected)return;
    const {line,rule:[category,,localText],topic}=selected;
    // FF-117: a category set to 'auto' generates without a click only with every safeguard met; otherwise it is an offer.
    let automaticNow=r.paid&&!r.confirmOf(category), downgrade=null;
    // The profile's 'Automatycznie' level is the only full-auto path the app offers; the old '-now' start flag is not.
    if(automaticNow&&r.profile){
      if(!autoConfident(line,{speaker:selected.speaker,...self,participants}))downgrade='low_confidence';
      else if(r.lastAutoAt!=null&&at-r.lastAutoAt<r.autoCooldownMs)downgrade='cooldown';
      else if(r.autoCount>=r.maxAuto)downgrade='auto_limit';
      if(downgrade)automaticNow=false;
    }
    const valid=()=>!signal.aborted&&run===r&&!r.paused&&now()>=frame.capturedAt&&now()-frame.capturedAt<=120000;
    if(!valid())return;
    let result={text:localText,sources:[]};
    if(r.paid&&!automaticNow){
      if(r.offered.length>=r.maxOffers)return;
      // A newer question replaces the open offer.
      withdrawOffer(r,'superseded');
      const offerId='o'+(++r.offerSeq);
      r.offer={offerId,line,category,topic,epoch:meta.epoch,capturedAt:frame.capturedAt,expiresAt:at+r.offerTtlMs};
      r.seen.push({topic,at});r.offered.push(at);
      emit({type:'auto.offer',token:r.token,offerId,category,expiresAtMs:r.offer.expiresAt,...(downgrade?{reason:downgrade}:{})});
      return;
    }
    if(r.paid){
      const checked=await reader.verify({signal,sourceId:r.source});
      if(!valid())return;
      if(!checked.ok){stop('source_changed');return;}
      const before=await verifyInFlightTranscript(r,signal,line,null,{preferCaptureOnly:true});
      if(!valid()||!before.ok)return;
      r.lastAutoAt=at;r.autoCount++;   // counted before the request: the limit bounds cost even when it fails
      result=await generate({context:line.slice(-3000),meetingId:r.meeting,epoch:meta.epoch,category,notion:r.notion,signal,...r.styleOf(category)});
      if(!valid())return;
      if(result.attempted)r.requests++;
      if(result.estimate)emit({type:'auto.usage',token:r.token,requests:r.requests,estimate:result.estimate});
      // FF-134: a key or account that cannot work stops AI suggestions (no background retries) and offers the local mode.
      if(!result.ok){if(isPermanentAiFailure(result.code))stop(result.code,{fallback:'local'});else pause(result.code);return;}
      if(!result.text||result.text.trim()==='SKIP')return;
      const fresh=await verifyInFlightTranscript(r,signal,line);
      if(!fresh.ok||!valid())return;
      if(result.isCurrent&&!result.isCurrent()){pause('stale_notion_index');return;}
    }
    r.recent.push({topic,at});r.seen.push({topic,at});r.lastCategory=category;
    r.visible=line;r.ratable=true;
    emit({type:'auto.suggestion',token:r.token,category,text:result.text,sources:result.sources||[]});
  }
  async function verifyInFlightTranscript(r,signal,targetLine,offerId=null,{preferCaptureOnly=false}={}){
    const activeNow=()=>!signal.aborted&&run===r&&!r.paused;
    const extractLines=txt=>String(txt||'').trim().split(/\r?\n/).map(x=>x.trim()).filter(Boolean).slice(-120);
    const rejectStale=reason=>{
      if(offerId)emit({type:'auto.offer.rejected',token:r.token,offerId,reason});
      else emit({type:'auto.suggestion.withdrawn',token:r.token,reason});
      return {ok:false,reason};
    };
    const needVerify=!preferCaptureOnly||!canRead()||typeof (r.interval===2000?reader.readPassive:reader.capture)!=='function';
    const final=(needVerify&&typeof reader.verify==='function')?await reader.verify({signal,sourceId:r.source}):null;
    if(!activeNow())return {ok:false,reason:'aborted'};
    if(final&&!final.ok){stop('source_changed');return {ok:false,reason:'source_changed'};}
    if(final&&typeof final.text==='string'){
      const lines=extractLines(final.text);
      if(!lines.includes(targetLine)||newerQuestion(lines,targetLine))return rejectStale('source_corrected');
    }
    if(!canRead()||typeof (r.interval===2000?reader.readPassive:reader.capture)!=='function'){
      return rejectStale('source_unconfirmed');
    }
    const freshFrame=await readFrame(r,signal);
    if(!activeNow())return {ok:false,reason:'aborted'};
    if(!freshFrame?.ok||(freshFrame.sourceId&&freshFrame.sourceId!==r.source)){stop('source_changed');return {ok:false,reason:'source_changed'};}
    if((freshFrame.restore&&!['restored','not_needed'].includes(freshFrame.restore?.panel))||
       (freshFrame.effects?.clipboard&&freshFrame.effects.clipboard!=='untouched')||freshFrame.notices?.length){
      stop('source_or_restore');return {ok:false,reason:'source_or_restore'};
    }
    const freshLines=extractLines(freshFrame.text);
    const session=identity.current();
    const at=freshFrame.capturedAt;
    if(!Number.isFinite(at)||at<r.lastCapture||at>now()||now()-at>120000)return rejectStale("source_unconfirmed");
    if(!session||session.sourceId!==r.source||session.epoch!==r.epoch||session.meetingId!==r.meeting||freshFrame.sourceId!==r.source||
       extractExternalMeetingId(freshFrame.meetingHint)!==r.external){
      stop("meeting_changed");return {ok:false,reason:"meeting_changed"};
    }
    if(!r.external&&identity.needsConfirmation({sourceId:r.source,text:freshFrame.text,nowMs:at})){
      const rejected=rejectStale("source_corrected");
      stop("meeting_changed");return rejected;
    }
    const ownLines=new Set((Array.isArray(freshFrame.speakers)?freshFrame.speakers:[])
      .filter(pair=>Array.isArray(pair)&&isOwnLabel(pair[0],r)).map(pair=>String(pair[1]).trim()));
    if(newerQuestion(freshLines,targetLine))return rejectStale('source_corrected');
    if(!freshLines.includes(targetLine)||freshLines.slice(freshLines.lastIndexOf(targetLine)+1).some(line=>ownLines.has(line))){
      r.previous=freshLines.map(hash);
      return rejectStale('source_corrected');
    }
    return {ok:true};
  }
  // The user clicked the offer: only now is the utterance sent for a paid suggestion.
  async function acceptOffer(r,offer,signal){
    const valid=()=>!signal.aborted&&run===r&&!r.paused;
    const checked=await reader.verify({signal,sourceId:r.source});
    if(!valid())return;
    if(!checked.ok){stop('source_changed');return;}
    if(typeof checked.text==='string'){
      const lines=checked.text.split(/\r?\n/).map(x=>x.trim()).filter(Boolean).slice(-120);
      if(!lines.includes(offer.line)||newerQuestion(lines,offer.line)){
        emit({type:'auto.offer.rejected',token:r.token,offerId:offer.offerId,reason:'source_corrected'});
        return;
      }
    }
    const current=await verifyInFlightTranscript(r,signal,offer.line,offer.offerId,{preferCaptureOnly:true});
    if(!valid()||!current.ok)return;
    if(now()>=offer.expiresAt||offer.epoch!==r.epoch){emit({type:"auto.offer.rejected",token:r.token,offerId:offer.offerId,reason:"expired"});return;}
    const result=await generate({context:offer.line.slice(-3000),meetingId:r.meeting,epoch:offer.epoch,category:offer.category,notion:r.notion,signal,...r.styleOf(offer.category)});
    if(!valid())return;
    if(result.attempted)r.requests++;
    if(result.estimate)emit({type:'auto.usage',token:r.token,requests:r.requests,estimate:result.estimate});
    if(!result.ok){
      emit({type:'auto.offer.rejected',token:r.token,offerId:offer.offerId,reason:result.code||'failed'});
      if(isPermanentAiFailure(result.code))stop(result.code,{fallback:'local'});
      return;
    }
    if(!result.text||result.text.trim()==='SKIP'){emit({type:'auto.offer.rejected',token:r.token,offerId:offer.offerId,reason:'nothing_to_suggest'});return;}
    const fresh=await verifyInFlightTranscript(r,signal,offer.line,offer.offerId,{preferCaptureOnly:true});
    if(!fresh.ok||!valid())return;
    if(result.isCurrent&&!result.isCurrent()){pause('stale_notion_index');return;}
    r.recent.push({topic:offer.topic,at:now()});r.lastCategory=offer.category;
    r.visible=offer.line;r.ratable=true;
    emit({type:'auto.suggestion',token:r.token,category:offer.category,text:result.text,sources:result.sources||[],offerId:offer.offerId});
  }
  return {
    // FF-119: with a profile each category has its own level, threshold, detail and language; without one the
    // old global switches apply (enabled list, confirm for all, balanced threshold, the command's own style).
    start({token,seconds,paid=false,notion=false,enabled=categories,confirm=false,offerTtlMs=30000,maxOffers=10,selfNames=[],selfLabels=[],profile=null,autoCooldownMs=90000,maxAuto=20}){
      const prof=profile?normalizeSuggestionProfile(profile):null;
      if(prof)enabled=enabledCategories(prof);
      if(run||pending||!/^[a-f0-9]{32}$/.test(token)||![2,30,60,180].includes(seconds)||!enabled.length||enabled.some(x=>!allCategories.includes(x)))return false;
      run={token,misses:0,interval:seconds*1000,paid,notion:paid&&notion,enabled,confirm:paid&&confirm,profile:prof,
        thresholdOf:c=>prof?.categories[c]?.threshold??'balanced',
        confirmOf:c=>paid&&(prof?prof.categories[c]?.level!=='auto':(seconds===2||confirm)),
        styleOf:c=>prof?{detail:prof.categories[c].detail,language:prof.categories[c].language}:{},
        offerTtlMs,maxOffers,selfNames,selfLabels,autoCooldownMs,maxAuto,autoCount:0,lastAutoAt:null,offer:null,offerSeq:0,offered:[],controller:new AbortController(),paused:false,recent:[],seen:[],muted:new Set(),requests:0};
      status(run,'active','starting');schedule(run,0);return true;
    },
    pause,stop,
    ratings:()=>({...ratings}),
    rate(value){
      if(!run?.ratable||!['helpful','unhelpful'].includes(value))return false;
      run.ratable=false;ratings[value]++;return true;
    },
    /** FF-125: running and not paused (by the user, a failure or Pause Live). */
    isActive:()=>Boolean(run&&!run.paused),
    resume(){
      if(!run?.paused)return false;
      if(pending){run.resumeRequested=true;return true;}
      run.controller=new AbortController();run.paused=false;run.needsBaseline=true;status(run,'active','resumed');schedule(run,0);return true;
    },
    mute(){if(run?.lastCategory)run.muted.add(run.lastCategory);},
    /** FF-116: the user accepted offer offerId. Late, withdrawn or paused offers send nothing. */
    async accept(offerId){
      const r=run;
      const reject=reason=>{emit({type:'auto.offer.rejected',token:r?.token??null,offerId,reason});return false;};
      if(!r)return reject('stopped');
      if(r.paused)return reject('paused');
      const offer=r.offer;
      if(!offer||offer.offerId!==offerId)return reject('withdrawn');
      if(now()<offer.capturedAt||now()>=offer.expiresAt){withdrawOffer(r,'expired');return reject('expired');}
      r.offer=null;
      while(pending)await pending;                 // never two reads or requests at once
      if(run!==r||r.paused)return reject(run!==r?'stopped':'paused');
      const signal=r.controller.signal;
      r.accepting=true;
      pending=acceptOffer(r,offer,signal).catch(()=>{if(run===r)emit({type:'auto.offer.rejected',token:r.token,offerId,reason:'failed'});})
        .finally(()=>{
          pending=null;r.accepting=false;
          if(run===r&&!r.paused&&r.skippedTick){r.skippedTick=false;schedule(r,0);}
        });
      await pending;
      return true;
    },
    dismiss(offerId){
      if(!run?.offer||run.offer.offerId!==offerId)return false;
      withdrawOffer(run,'dismissed');return true;
    },
    async yieldToManual(){if(pending){pause('manual_priority');await pending;}}
  };
}

const guidance = new Map([
  ['risk', 'State the concrete blocker and ask for the next update. Mention SLA impact only when supported.'],
  ['action', 'Identify the deliverable. Ask for the missing owner or deadline. Do not promise work on behalf of the user.'],
  ['conflict', 'Distinguish a proposal from an agreed change. Compare dates or amounts only if both are evidenced. Ask which version applies.'],
  ['reply', 'Answer the question addressed to the user directly. If a necessary fact is absent, ask for it instead of guessing.']
]);

export function suggestionCommand(base, category, detail, language) {
  const hint = guidance.get(category);
  return {
    ...base,
    ...(detail ? {length:detail} : {}),
    ...(language ? {language} : {}),
    ...(hint ? {instruction:base.instruction + ' ' + hint} : {})
  };
}
