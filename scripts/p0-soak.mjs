import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {readFileSync,writeFileSync,renameSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import {workerEnvironment} from '../integration/capture/desktop-reader.mjs';
import {validateDesktopCapture} from '../integration/capture/windows-text-reader.mjs';
import {percentile} from '../integration/capture/p0-health.mjs';


const duration=12*3600000;
const target=1000;

function summarize(report, hours, samples, memory) {
  report.readP50Ms=percentile(samples,.5);
  report.readP95Ms=percentile(samples,.95);
  report.successPct=report.attempts ? Math.round(report.success*1000/report.attempts)/10 : null;
  report.hourly=hours.map(({hour,attempts,reads,ram})=>({
    hour,attempts,success:reads.length,errors:attempts-reads.length,
    p50Ms:percentile(reads,.5),p95Ms:percentile(reads,.95),medianBytes:percentile(ram,.5)
  }));
  const full=report.attempts===target && memory.length===target && report.elapsedMs>=duration &&
    ['completed','review'].includes(report.state);
  report.checks={
    readTarget:full ? report.success>=999 : null,
    readerContinuity:full ? report.clockGaps===0 && report.slowPolls===0 : null,
    ramBelowLimit:full ? report.ramGrowthPct<15 : null
  };
}

export async function run({poll,rss=()=>process.memoryUsage().rss,now=Date.now,sleep=wait,save=()=>{}}){
  const start=now(),samples=[],memory=[],hours=[];
  let key,lastSuccess=start,previous=start;
  const report={state:'running',slowPolls:0,attempts:0,success:0,focusChanges:0,clipboardChanges:0,peakBytes:0,maxReadGapMs:0,clockGaps:0};
  try{
    for(let i=0;i<target;i++){
      await sleep(Math.max(0,start+i*duration/(target-1)-now()));
      const at=now();
      if(at<previous||at-previous>60000)report.clockGaps++;
      // Do not catch up by rapidly polling after sleep or a clock adjustment.
      if(report.clockGaps){report.state='clock_gap';break}
      previous=at;
      const hour=Math.min(12,1+Math.floor((at-start)/3600000));
      if(hours.at(-1)?.hour!==hour)hours.push({hour,attempts:0,reads:[],ram:[]});
      const bucket=hours.at(-1);
      bucket.attempts++;
      report.attempts++;
      const frame=await poll();
      const end=now();
      if(end<at){report.clockGaps++;report.state='clock_gap';break}
      if(end-at>=15000)report.slowPolls++;
      const host=rss(),bytes=host+frame.rss;
      if(!Number.isSafeInteger(host)||host<=0||!Number.isSafeInteger(frame.rss)||frame.rss<=0||typeof frame.focusChanged!=='boolean'||typeof frame.clipboardChanged!=='boolean'){
        report.state='missing_metrics';break;
      }
      report.peakBytes=Math.max(report.peakBytes,bytes);
      bucket.ram.push(bytes);
      memory.push(bytes);
      if(memory.length>=30){
        report.ramGrowthPct=Math.round(1000*(percentile(memory.slice(-10),.5)/percentile(memory.slice(10,20),.5)-1))/10;
      }
      if(frame.focusChanged)report.focusChanges++;
      if(frame.clipboardChanged)report.clipboardChanges++;
      if(frame.focusChanged||frame.clipboardChanged){report.state='environment_changed';break}
      if(!frame.ok||!frame.key||!validateDesktopCapture(frame,{maxChars:12000}).ok){
        if(!key){report.state='no_source';break}
        if(frame.state!=='updating'){report.state='source_lost';break}
      }else{
        const id=JSON.stringify([frame.key,frame.sourceId,frame.meetingHint??null]);
        if(key&&id!==key){report.state='source_changed';break}
        key=id;
        bucket.reads.push(end-at);
        report.maxReadGapMs=Math.max(report.maxReadGapMs,end-lastSuccess);
        lastSuccess=end;
        samples.push(end-at);report.success++;
      }
      report.elapsedMs=now()-start;
      summarize(report,hours,samples,memory);
      save(report);
    }
    if(report.state==='running')report.state=report.success>=999&&report.elapsedMs>=duration&&!report.clockGaps&&!report.slowPolls&&report.ramGrowthPct<15?'completed':'review';
  }catch{report.state='worker_or_timeout'}
  report.elapsedMs=now()-start;
  summarize(report,hours,samples,memory);
  save(report);return report;
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  if(!process.argv.includes('--test-recording'))throw Error('test_recording_required');
  const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-STA','-File',fileURLToPath(new URL('./FirefliesPassive.ps1',import.meta.url))],
    {windowsHide:true,env:{...workerEnvironment(),FF_SOAK_METRICS:'1'},stdio:['pipe','pipe','ignore']});
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  child.on('error',()=>child.kill());child.stdin.on('error',()=>child.kill());
  let packageCommit;
  try {
    const {commit}=JSON.parse(readFileSync(new URL('../BUILD.json',import.meta.url),'utf8').replace(/^\uFEFF/,''));
    if(/^[a-f0-9]{40}$/.test(commit))packageCommit=commit;
  }catch{}
  const file='P0-soak-'+Date.now()+'.json';
  try{
    const report=await run({save:r=>{
      writeFileSync(file+'.tmp',JSON.stringify({...r,packageCommit,origin:'fireflies-desktop'}));
      renameSync(file+'.tmp',file);
      if(r.attempts===1||r.attempts%25===0||r.state!=='running')
        console.log(r.state,r.attempts+'/1000','OK',r.success,'P95 ms',r.readP95Ms);
    },poll:async()=>{
      child.stdin.write('poll\n');
      let timer;
      try{
        const line=await Promise.race([lines.next(),new Promise((_,fail)=>{timer=setTimeout(fail,15000)})]);
        return JSON.parse(line.value);
      }finally{clearTimeout(timer)}
    }});
    console.log(file,report.state,report.checks);
    const reason={
      no_source:'Brak aktywnej transkrypcji. Sprawdz nagranie testowe i panel Fireflies.',
      clock_gap:'Przerwa w pomiarze. Sprawdz uspienie i zegar Windows.',
      source_changed:'Zmienilo sie zrodlo nagrania. Test zatrzymano.',
      source_lost:'Utracono zrodlo nagrania.',
      environment_changed:'Okno lub schowek zmienily sie w trakcie odczytu.',
      missing_metrics:'Brak wymaganych pomiarow procesu.',
      worker_or_timeout:'Blad procesu czytnika lub przekroczony czas oczekiwania.',
      review:'Sprawdz skutecznosc, ciaglosc i wzrost RAM w raporcie.',
      completed:'Test czytnika zakonczony. Osobno sprawdz prace aplikacji i czas odpowiedzi AI.'
    };
    console.log(reason[report.state]);
    if(report.state!=='completed')process.exitCode=1;
  }finally{child.kill()}
}
