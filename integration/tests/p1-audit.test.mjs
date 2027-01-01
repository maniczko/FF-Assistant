import test from 'node:test';
import assert from 'node:assert/strict';
import {replyLanguage,faithful} from '../productivity/decision-history.mjs';
import {classify} from '../live/auto-suggestions.mjs';
import {summarizeLatency} from '../../scripts/summarize-latency.mjs';
import {run} from '../../scripts/p0-soak.mjs';

for(const [source,wrong] of [
 ['KSeF netto 100 EUR, brutto 123 EUR','KSeF netto 123 EUR, brutto 100 EUR'],
 ['KSeF netto 100, brutto 123','KSeF netto 123, brutto 100'],
 ['D365 100 EUR i 50 PLN','D365 100 PLN i 50 EUR'],
 ['Net 100 EUR, gross 123 EUR','Net 123 EUR, gross 100 EUR'],
 ['Montant HT 100 EUR, TTC 123 EUR','Montant HT 123 EUR, TTC 100 EUR'],
 ['VAT 23%, rabat 8%','VAT 8%, rabat 23%'],
 ['Nie podpisujemy A. Podpisujemy B.','Podpisujemy A. Nie podpisujemy B.'],
 ['Do not approve A. Approve B.','Approve A. Do not approve B.'],
 ['Ne pas signer A. Signer B.','Signer A. Ne pas signer B.']
])test('P1 financial integrity '+source,()=>{
 assert.ok(faithful(source,source));
 assert.equal(faithful(source,wrong),false);
});
for(const [lang,line,question] of [
 ['pl','Termin realizacji do piątku?','Ile wynosi kwota netto'],
 ['en','Do we accept the invoice?','Could you confirm the total'],
 ['fr','Pouvez-vous confirmer le montant ?','Quel est le montant TTC']
])test('P1 '+lang+' question without punctuation',()=>{
 assert.equal(replyLanguage(line),lang);
 assert.equal(classify(question,['question'])?.[0],'question');
});
test('P1 first visible and delivery delays are independent',()=>{
 const [s]=summarizeLatency([{mode:'fireflies_desktop',outcome:'shown',click_to_first_token_ms:400,
  click_to_first_visible_ms:1100,max_ui_delay_ms:600,max_widget_gap_ms:320,max_text_gap_ms:40}]);
 assert.equal(s.metrics.click_to_first_visible_ms.p95,1100);
 assert.deepEqual(s.alerts,{ui_queue:1,widget_gap:1,slow_first_display:1});
});
for(const mode of ['steady','growth','lost'])test('P1 desktop RAM '+mode,async()=>{
 let t=0,i=0;
 const r=await run({trackApp:true,now:()=>t,sleep:ms=>{t+=ms},rss:()=>150,poll:()=>{
   i++;t+=10;
   return {ok:true,key:'test',sourceId:'42.123',rows:[['Jan','0:05','Example sentence '+i]],
     rss:150,appProcesses:3,appBytes:i>900?({steady:1000,growth:1300,lost:0})[mode]:1000,
     focusChanged:false,clipboardChanged:false};
 }});
 assert.equal(r.memoryScope,'desktop-tree');
 assert.equal(r.state,({steady:'completed',growth:'review',lost:'missing_metrics'})[mode]);
 assert.equal(r.probePeakBytes,300);
});
