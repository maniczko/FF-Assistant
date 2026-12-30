// Trusted caller supplies the pinned public key, current release sequence and lifecycle adapters.
// Signed envelope includes every byte to stage. Never load code from an unverified directory.
import {verify} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';

export function checkRelease({payload,signature,key,current,active}){
 if(active())return {status:'session_active'};
 if(!Buffer.isBuffer(payload)||payload.length>128*1024*1024||!key||key.asymmetricKeyType!=='ed25519'||
    !verify(null,payload,key,signature))throw Error('signature_rejected');
 const data=JSON.parse(payload.toString());
 if(!Number.isSafeInteger(current)||!Number.isSafeInteger(data.sequence))throw Error('bad_sequence');
 if(data.sequence<=current)return {status:'current'};
 const paths=new Set();
 for(const path of Object.keys(data.files)){
   const parts=path.split('/');
   if(parts.some(p=>!/^[a-z0-9._ -]+$/i.test(p)||/[. ]$/.test(p)||/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p))||
     paths.has(path.toLowerCase()))throw Error('bad_path');
   paths.add(path.toLowerCase());
 }
 if(!paths.has('scripts/install-desktopp0.ps1'))throw Error('missing_installer');
 return {status:'available',sequence:data.sequence,files:data.files};
}

export async function applyRelease(options){
 const {active,approved,saveSettings,restoreSettings,install,probe,rollback}=options;
 const release=checkRelease(options);
 if(release.status!=='available'||approved!==release.sequence)return {status:release.status,sequence:release.sequence};
 const dir=mkdtempSync(join(tmpdir(),'ff-signed-'));
 for(const [path,b64] of Object.entries(release.files)){
   const dest=join(dir,path);
   mkdirSync(dirname(dest),{recursive:true});
   writeFileSync(dest,Buffer.from(b64,'base64'),{flag:'wx'});
 }
 const previous=await saveSettings();
 if(active())return {status:'session_active'};
 try{
   await install(dir);
   if(!await probe())throw Error('startup_failed');
   return {status:'updated',sequence:release.sequence};
 }catch{
   try{await rollback()}finally{await restoreSettings(previous)}
   return {status:'rolled_back'};
 }
}
