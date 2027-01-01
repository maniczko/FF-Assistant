import {spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const root=fileURLToPath(new URL('../',import.meta.url));
const suites=[
  ['Odczyt i stabilność',['p0-acceptance','p0-report','p0-cde','recoverable-reader','passive-observer','manual-hint','a46-fault-simulator','reliability-a']],
  ['Izolacja spotkań',['p0-boundaries','desktop-meeting-identity','notion-client-ambiguity']],
  ['Opóźnienia',['latency','ff129-audio-latency']],
  ['Sugestie i spójność odpowiedzi',['ff201-pl-en-mix-eval-pack','ff199-t14-t15','auto-suggestions','ff-195-e2e-qa']],
  ['Coach i pomiary referencyjne',['ff265-ff270-coach-validation-comparator','ff261-speaker-isolation','coach-repeatability']]
];
const report={origin:'offline-only',started:new Date().toISOString(),node:process.version,platform:process.platform,groups:[]};
try{
  const {commit}=JSON.parse(readFileSync(join(root,'BUILD.json'),'utf8').replace(/^\uFEFF/,''));
  if(/^[a-f0-9]{40}$/.test(commit))report.packageCommit=commit;
}catch{}
console.log('Testy offline na danych syntetycznych. Nie potwierdzają działania na spotkaniu.');
for(const [name,files] of suites){
  const paths=files.map(f=>'integration/tests/'+f+'.test.mjs');
  const result=spawnSync(process.execPath,['--test','--test-reporter=tap',...paths],
    {cwd:root,encoding:'utf8',timeout:240000,maxBuffer:16000000,windowsHide:true});
  const metric=key=>Number(result.stdout?.match(new RegExp('^# '+key+' ([0-9]+)','m'))?.[1]??-1);
  const passed=metric('pass'),failed=metric('fail'),skipped=metric('skipped'),tests=metric('tests');
  const state=result.status!==0||failed!==0||passed<=0?'FAIL':passed===tests?'PASS':'REVIEW';
  report.groups.push({name,files,tests,passed,failed,skipped,state});
  console.log(name,state,passed+'/'+tests,'pominięte',skipped);
  if(state!=='PASS'){
    process.exitCode=1;
    console.log('Powtórz szczegółowo: node --test '+paths.join(' '));
  }
}
report.state=report.groups.every(g=>g.state==='PASS')?'PASS':'REVIEW';
const path=join(root,'P0-offline-'+Date.now()+'.json');
writeFileSync(path,JSON.stringify(report,null,2),{flag:'wx'});
console.log('Raport offline:',path);
