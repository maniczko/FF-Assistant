import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {spawn} from 'node:child_process';
const root=resolve(import.meta.dirname,'../..');
const ui=readFileSync(resolve(root,'apps/desktop-windows-test/LiveManualUi.ps1'),'utf8');
const host=readFileSync(resolve(root,'apps/desktop-windows-test/FirefliesGPT.ps1'),'utf8');
test('PowerShell 5.1 subprocess reads Node stdout explicitly as UTF-8',()=>{
 assert.match(ui,/\$psi\.RedirectStandardOutput = \$true/);
 assert.match(ui,/\$psi\.StandardOutputEncoding = \[System\.Text\.UTF8Encoding\]::new\(\$false\)/);
 assert.match(ui,/ConvertFrom-Json -InputObject \$line/);
});
test('derived UI uses clear Polish actions and does not show disabled legacy controls',()=>{
 for(const t of ['Uruchom demo','Podpowiedź','Zatrzymaj','Anuluj','TRYB DEMONSTRACYJNY']){
  assert.ok((ui+host).includes(t),t);
 }
 for(const x of ['submit','copyAgain','settings'])assert.ok(host.includes(`$${x}.Visible=$false`));
 assert.match(host,/Nie wysyłamy danych do Fireflies ani OpenAI/);
});
test('controls are below header badge, not on top of each other',()=>{
 assert.match(ui,/\$btnStart\.SetBounds\(24,66,120,34\)/);
 assert.match(ui,/\$btnHint\.SetBounds\(152,66,124,34\)/);
 assert.match(ui,/\$btnStop\.SetBounds\(284,66,90,34\)/);
 assert.match(ui,/\$btnCancel\.SetBounds\(382,66,90,34\)/);
 assert.match(ui,/\$selector\.SetBounds\(480,66,190,34\)/);
});
test('user-visible error codes are translated; clipboard copy confirms success',()=>{
 assert.match(ui,/quota_exceeded = 'Wykorzystano limit podpowiedzi/);
 assert.match(ui,/cooldown = 'Odczekaj chwilę/);
 assert.match(ui,/\$Status\.Text = 'LIVE: ' \+ \$errorText/);
 assert.doesNotMatch(ui,/\$Status\.Text = 'LIVE: brak podpowiedzi \('/);
 assert.match(ui,/skopiowano podpowiedź/);
});
test('Node mock output preserves Polish Unicode text on utf8 decoder',async()=>{
 const proc=spawn(process.execPath,[resolve(root,'integration/live-manual.mjs'),'--demo'],{stdio:['pipe','pipe','pipe'],env:{PATH:process.env.PATH}});
 proc.stdout.setEncoding('utf8');
 const messages=[];let buffer='';
 const exit=new Promise((ok,fail)=>{proc.on('error',fail);proc.on('close',ok)});
 proc.stdout.on('data',chunk=>{
  buffer+=chunk;
  while(buffer.includes('\n')){
   const cut=buffer.indexOf('\n');const line=buffer.slice(0,cut);buffer=buffer.slice(cut+1);
   if(!line)continue;
   const m=JSON.parse(line);messages.push(m);
   if(m.type==='session.status'&&m.status==='connected')proc.stdin.write('hint answer-short\n');
   if(m.type==='hint.ready')proc.stdin.write('stop\n');
  }
 });
 const timeout=setTimeout(()=>proc.kill(),5000);
 try{assert.equal(await exit,0);assert.match(messages.find(m=>m.type==='hint.ready').shortAnswer,/Możemy to rozważyć.*potwierdźmy wpływ/);}
 finally{clearTimeout(timeout);if(!proc.killed&&proc.exitCode===null)proc.kill();}
});
