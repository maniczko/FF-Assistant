/** Guard Windows PowerShell 5.1: it decodes BOM-less .ps1 as a local ANSI codepage. */
import {readdirSync, readFileSync} from 'node:fs';
import {resolve, relative} from 'node:path';
const root = resolve(import.meta.dirname, '..');
function* files(path){
  for(const item of readdirSync(path, {withFileTypes:true})){
    const p=resolve(path,item.name);
    if(item.isDirectory()) yield* files(p);
    else if(item.isFile()&&p.toLowerCase().endsWith('.ps1')) yield p;
  }
}
const all = [...files(root)];
const unsafe = [];
for(const path of all){
  const data = readFileSync(path);
  const hasBom=data.subarray(0,3).equals(Buffer.from([0xEF,0xBB,0xBF]));
  const contents=data.toString('utf8');
  if(contents.includes('\uFFFD') || (!hasBom && /[^\x00-\x7F]/.test(contents))){
    unsafe.push(relative(root,path));
  }
}
if(unsafe.length)throw Error(`Windows PowerShell 5.1 encoding risk in ${unsafe.length} files: ${unsafe.join(', ')}`);
console.log(`Windows PowerShell 5.1 source encodings PASS: ${all.length} scripts`);
