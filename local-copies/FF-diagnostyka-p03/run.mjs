import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const f=fileURLToPath(new URL('./diagnose.ps1',import.meta.url));
const p=spawn('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',f],{windowsHide:true});
let out='';p.stdout.on('data',d=>out+=d);p.on('error',()=>console.log('{"ok":false,"code":"start_failed"}'));
const t=setTimeout(()=>{p.kill();console.log('{"ok":false,"code":"timeout"}')},15000);
p.on('close',()=>{clearTimeout(t);if(out.trim()) console.log(out.trim()); else if(!p.killed) console.log('{"ok":false,"code":"no_output"}')});
