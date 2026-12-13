import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
const root = resolve(import.meta.dirname, '..');
const wanted = JSON.parse(readFileSync(resolve(root,'docs/selected-baseline-sha256.json'),'utf8'));
const folder = resolve(root,'legacy/v4-recovered-candidate');
const files = readdirSync(folder).filter(n => !n.startsWith('.')).sort();
const expected = Object.keys(wanted).sort();
if (JSON.stringify(files)!==JSON.stringify(expected)) throw new Error('Selected baseline file list changed');
for(const name of expected){
 const data=readFileSync(resolve(folder,name));
 const digest=createHash('sha256').update(data).digest('hex');
 if(digest!==wanted[name]) throw new Error(`Recovered baseline modified: ${name}`);
}
const filesToScan = [resolve(root,'README.md'),resolve(root,'integration/mock-hint.mjs'),resolve(root,'integration/Invoke-LiveMockHint.ps1')];
for (const name of filesToScan) {
 const content=readFileSync(name,'utf8');
 if(/\bsk-[A-Za-z0-9_-]{24,}/.test(content)) throw new Error('Potential embedded OpenAI API token found');
}
console.log(`Source integrity PASS: ${files.length} recovered legacy files; no modification detected`);
