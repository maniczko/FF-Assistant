import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const f=fileURLToPath(new URL('./diag.ps1',import.meta.url));
const p=spawn('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-STA','-ExecutionPolicy','Bypass','-File',f],{windowsHide:true});
let data=''; p.stdout.on('data',x=>{data+=x; if(data.includes('\n')) { try {const r=JSON.parse(data.split('\n')[0]); console.log(JSON.stringify({ok:r.ok,code:r.code,chars:r.chars,stopCount:r.stopCount,stopSame:r.stopSame,copyCount:r.copyCount,copySame:r.copySame,searchCount:r.searchCount,clipboardSame:r.clipboardSame}));} catch {console.log('{"ok":false,"code":"invalid_output"}')} p.stdin.end();}});
p.on('error',()=>console.log('{"ok":false,"code":"start_failed"}')); const timer=setTimeout(()=>{p.kill();console.log('{"ok":false,"code":"timeout"}')},12000);p.on('close',()=>clearTimeout(timer));p.stdin.write('capture\n');

