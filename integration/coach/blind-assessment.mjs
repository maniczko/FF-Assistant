import {randomInt,randomUUID} from 'node:crypto';

export const dimensions=['voice','prosody','rhetoric','meeting','language','correlation','practice','reliability'];
const mean=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null;
function ranks(list) {
  return list.map(x=>1+list.filter(y=>y<x).length+(list.filter(y=>y===x).length-1)/2);
}
export function agreement(pairs) {
  const values=pairs.filter(pair=>pair.every(x=>Number.isFinite(x)&&x>=1&&x<=5));
  const diff=values.map(([a,b])=>a-b);
  const x=ranks(values.map(v=>v[0])),y=ranks(values.map(v=>v[1]));
  const mx=mean(x),my=mean(y);
  const cov=(a,b,u,v)=>a.reduce((s,k,i)=>s+(k-u)*(b[i]-v),0);
  const denominator=Math.sqrt(cov(x,x,mx,mx)*cov(y,y,my,my));
  return {n:diff.length,mae:mean(diff.map(Math.abs)),bias:mean(diff),
    withinHalf:mean(diff.map(v=>Number(Math.abs(v)<=0.5))),spearman:denominator?cov(x,y,mx,my)/denominator:null};
}
export function blindCards(samples) {
  if(!Array.isArray(samples)||!samples.length||samples.length>200) throw Error('blind_samples_required');
  const key={};
  const cards=['a','b'].map(rater=>{
    const deck=samples.map((sample,index)=>{
      if(!['synthetic','approved'].includes(sample.permission) || !['pl','en'].includes(sample.language) ||
         !['objection','update','decision','escalation','question'].includes(sample.scenario)) throw Error('blind_sample_invalid');
      const code=randomUUID();
      key[code]={index,rater};
      return {code,language:sample.language,scenario:sample.scenario,scores:Object.fromEntries(dimensions.map(k=>[k,null])),
        timestampMs:null,strength:'',exercise:'',confidence:null,wrongSpeaker:null,unsupportedAudio:null};
    });
    for(let i=deck.length-1;i>0;i--) {
      const j=randomInt(i+1); [deck[i],deck[j]]=[deck[j],deck[i]];
    }
    return deck;
  });
  return {cards,key};
}

export function scoreBlind(key,decks,ai) {
  if(!Array.isArray(decks)||decks.length!==2||decks.some(d=>!Array.isArray(d)||d.length!==ai.length))throw Error('blind_decks_incomplete');
  const rows=ai.map(model=>({model}));
  let reviewed=true;
  const flags={wrongSpeaker:0,unsupportedAudio:0};
  for(const [i,deck] of decks.entries()) for(const card of deck) {
    const ref=key[card.code];
    if(!ref || ref.rater!==['a','b'][i] || !rows[ref.index] || rows[ref.index][ref.rater]) throw Error('blind_card_invalid');
    for(const k of Object.keys(flags)) if(card[k]===true) flags[k]++;
    if(card.wrongSpeaker!==false||card.unsupportedAudio!==false)reviewed=false;
    if(!card.scores||typeof card.scores!=='object')throw Error('blind_scores_missing');
    rows[ref.index][ref.rater]=card.scores;
  }
  const score=x=>Number.isFinite(x)&&Number.isInteger(2*x)&&x>=1&&x<=5?x:null;
  const comparison={flags,dimensions:Object.fromEntries(dimensions.map(k=>{
    const v=rows.map(({model,a,b})=>[score(model?.[k]),score(a?.[k]),score(b?.[k])]);
    return [k,{human:agreement(v.map(([,a,b])=>[a,b])),aiA:agreement(v.map(([x,a])=>[x,a])),
      aiB:agreement(v.map(([x,,b])=>[x,b])),aiMean:agreement(v.filter(t=>t.every(Number.isFinite)).map(([x,a,b])=>[x,(a+b)/2]))}];
  }))};
  const voice=comparison.dimensions.voice.aiMean;
  comparison.calibration={...voice,ready:reviewed&&voice.n>=20&&voice.n===rows.length&&!flags.wrongSpeaker&&!flags.unsupportedAudio};
  return comparison;
}
