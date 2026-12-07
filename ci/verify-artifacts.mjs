/** Offline source provenance guard. Intentionally no network or credential access. */
import { readFileSync, lstatSync, readdirSync } from 'node:fs';
import { resolve, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
const root = resolve(import.meta.dirname, '..');
const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const liveRoot = resolve(root, 'modules/live-copilot');
const manifest = readFileSync(resolve(liveRoot, 'SHA256SUMS.txt'), 'utf8');
const expected = new Map();
for (const line of manifest.split(/\r?\n/)) {
  if (!line.trim()) continue;
  const match = /^([0-9a-f]{64})  ([A-Za-z0-9._/\-]+)$/.exec(line);
  if (!match) throw Error('Invalid SHA256SUMS entry');
  const rel = match[2];
  if (rel.startsWith('/') || rel.includes('..') || expected.has(rel)) throw Error('Unsafe manifest name');
  expected.set(rel, match[1]);
}
if (expected.size !== 18) throw Error(`Expected 18 v0.2 files, found ${expected.size}`);
function enumerate(path, prefix='') {
  let out=[];
  for(const entry of readdirSync(path,{withFileTypes:true})){
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) throw Error('Symlinks are not supported in imported source');
    if (entry.isDirectory()) out.push(...enumerate(resolve(path,entry.name), rel));
    else if(entry.isFile() && rel !== 'SHA256SUMS.txt') out.push(rel);
    else if(!entry.isFile()) throw Error('Unsupported source entry type');
  }
  return out;
}
const actual = enumerate(liveRoot).sort();
if(JSON.stringify(actual)!==JSON.stringify([...expected.keys()].sort())) throw Error('Live module contents changed from locked source');
for(const [rel,digest] of expected){
  const file=resolve(liveRoot,rel);
  if(relative(liveRoot,file).startsWith('..'+sep) || lstatSync(file).isSymbolicLink()) throw Error('Unsafe source file');
  if(sha(file)!==digest) throw Error(`Live source changed: ${rel}`);
}
const legacyRoot = resolve(root,'legacy/v4-recovered-candidate');
const appRoot = resolve(root,'apps/desktop-windows-test');
const old = readdirSync(legacyRoot).filter(x=>x.endsWith('.ps1')).sort();
const app = readdirSync(appRoot).filter(x=>x.endsWith('.ps1')).sort();
const permittedExtra=['LiveMockUi.ps1','LiveManualUi.ps1','PremiumWidget.ps1','Get-FirefliesTranscript.ps1','WpfNotification.ps1'];
if(JSON.stringify(app)!==JSON.stringify([...old,...permittedExtra].sort())) throw Error('Unexpected PowerShell app files');
for(const file of old){
 if (file === 'FirefliesGPT.ps1') {
   const modified=readFileSync(resolve(appRoot,file),'utf8');
   if (!modified.includes("Register-FfLiveManualUi -Form $form") || !modified.includes(". (Join-Path $PSScriptRoot 'LiveManualUi.ps1')")) throw Error('Missing manual Live UI hook');
 } else if (file === 'Commands.ps1') {
   const modified=readFileSync(resolve(appRoot,file),'utf8');
   if (!modified.includes('Get-DefaultFirefliesCommands') || !modified.includes('Assert-FirefliesCommands')) throw Error('Missing command registry functions');
 } else if (file === 'Edytor-polecen.ps1') {
   const modified=readFileSync(resolve(appRoot,file),'utf8');
   if (!modified.includes('ConfigPath') || !modified.includes('Save-FirefliesCommands')) throw Error('Missing command editor persistence hook');
 } else if (sha(resolve(appRoot,file))!==sha(resolve(legacyRoot,file))) throw Error(`Unexpected modified legacy app source: ${file}`);
}
console.log(`Source provenance PASS: ${expected.size} Live files SHA256 locked; ${old.length-3} inherited PowerShell scripts byte-identical; app entry, commands & editor extended`);
