// Run from a clean test release only. Uses a throwaway signing key and isolated app/profile.
import {generateKeyPairSync,sign} from 'node:crypto';
import {readFileSync,writeFileSync,mkdtempSync,readdirSync,statSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {applyRelease} from './p1-release.mjs';
// Use Windows PowerShell's native module paths when launched from pwsh through Node.
delete process.env.PSModulePath;
const root=mkdtempSync(join(tmpdir(),'ff308-'));
const profile=join(root,'profile');
const installer=(src,mode=[])=>execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-File',resolve(src,'scripts/Install-DesktopP0.ps1'),'-InstallRoot',join(root,'app'),'-ProfileRoot',profile,...mode],{windowsHide:true,timeout:120000});
const manifest=()=>JSON.parse(readFileSync(join(profile,'INSTALL-MANIFEST.json'),'utf8').replace(/^\uFEFF/,''));
installer('.');
const previous=manifest().currentTarget;
const settings=join(profile,'commands.json');
writeFileSync(settings,'{"fixture":true}');
const files={};
for(const name of readdirSync(previous,{recursive:true})){
 const path=join(previous,name);
 if(statSync(path).isFile())files[name.replaceAll('\\','/')]=readFileSync(path).toString('base64');
}
const build=JSON.parse(Buffer.from(files['BUILD.json'],'base64').toString());
build.version='0.8.4-test';
files['BUILD.json']=Buffer.from(JSON.stringify(build)).toString('base64');
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const payload=Buffer.from(JSON.stringify({sequence:2,files}));
let probed=false;
const opts={payload,key:publicKey,signature:sign(null,payload,privateKey),current:1,active:()=>false,
 saveSettings:()=>readFileSync(settings),restoreSettings:data=>writeFileSync(settings,data),
 install:dir=>installer(dir,['-Update']),probe:()=>{
   assert.notEqual(manifest().currentTarget,previous);
   installer('.',['-Verify']);
   writeFileSync(settings,'{}');
   probed=true;
   console.log('verified candidate, simulating failed startup');
   return false;
 },rollback:()=>installer('.',['-Rollback'])};
assert.equal((await applyRelease(opts)).status,'available');
await assert.rejects(applyRelease({...opts,approved:2,payload:Buffer.from('corrupt')}),/signature/);
assert.equal((await applyRelease({...opts,approved:2})).status,'rolled_back');
assert.ok(probed);
assert.equal(manifest().currentTarget,previous);
assert.equal(readFileSync(settings,'utf8'),'{"fixture":true}');
installer('.',['-Verify']);
console.log('FF-308 rollback verified');
