const fs=require('fs'),path=require('path');
const {TextDecoder}=require('util');
const root=__dirname,out=path.join(root,'..','FF_GitHub_import_batches');
if(fs.existsSync(out)) throw Error('batch folder already exists');
fs.mkdirSync(out);
const entries=[];
function walk(dir,prefix){
 for(const ent of fs.readdirSync(dir,{withFileTypes:true})){
  if(ent.isSymbolicLink()) throw Error('symlink '+ent.name);
  if(ent.name==='prepare-import.cjs'||ent.name.startsWith('MANIFEST_')) continue;
  const full=path.join(dir,ent.name), rel=prefix?prefix+'/'+ent.name:ent.name;
  if(ent.isDirectory())walk(full,rel);
  else if(ent.isFile()){
   const bytes=fs.readFileSync(full);
   const value=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
   if(!Buffer.from(value,'utf8').equals(bytes))throw Error('encoding mismatch '+rel);
   entries.push({path:'snapshots/'+rel,mode:'100644',type:'blob',content:value});
  }
 }
}
walk(root,'');
entries.push({path:'README.md',mode:'100644',type:'blob',content:'# FF Assistant — migawki robocze\n\nPrywatne repozytorium utworzone w celu zabezpieczenia lokalnych zmian. Katalog snapshots zawiera oddzielne migawki: p08, p0-experimental-working-tree, premium-working-tree oraz odzyskany legacy-copy. Nie są scalone w kanoniczną aplikację. P08 nie obsługuje jeszcze zwiniętej pastylki i nie została zweryfikowana w pełnym przepływie Fireflies → OpenAI → widget. Przed użyciem porównaj źródła i wykonaj testy. Nie importowano kluczy, transkrypcji, osobistego budżetu, zrzutów ekranu i logów QA.\n\nNotion: https://app.notion.com/p/422e1de1f67a816295edc079179024ef\n'});
let batch=[],bytes=0,index=0;
function flush(){if(!batch.length)return;fs.writeFileSync(path.join(out,String(index++).padStart(3,'0')+'.json'),JSON.stringify(batch),'utf8');batch=[];bytes=0}
for(const item of entries){let n=Buffer.byteLength(item.content);if(batch.length&&(bytes+n>35000||batch.length>=20))flush();batch.push(item);bytes+=n}flush();
process.stdout.write(JSON.stringify({files:entries.length,batches:index}));
