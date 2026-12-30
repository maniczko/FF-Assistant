import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import {workerEnvironment} from '../integration/capture/desktop-reader.mjs';
import {validateDesktopCapture} from '../integration/capture/windows-text-reader.mjs';
import {percentile} from '../integration/capture/p0-health.mjs';

export async function run({poll,rss=()=>process.memoryUsage().rss,now=Date.now,sleep=wait,save=()=>{}}){
  const start=now(),samples=[],memory=[];
  let key,lastSuccess=start,previous=start;
  const report={state:'running',attempts:0,success:0,focusChanges:0,clipboardChanges:0,peakBytes:0,maxReadGapMs:0,clockGaps:0};
  try{
    for(let i=0;i<1000;i++){
      await sleep(Math.max(0,start+i*43200000/999-now()));
      const at=now();
      if(at<previous||at-previous>60000)report.clockGaps++;
      previous=at;
      report.attempts++;
      const frame=await poll();
      report.peakBytes=Math.max(report.peakBytes,rss()+frame.rss);
      const bytes=rss()+frame.rss;
      if(!Number.isFinite(bytes)||typeof frame.focusChanged!=='boolean'||typeof frame.clipboardChanged!=='boolean'){
        report.state='missing_metrics';break;
      }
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
        const end=now();
        report.maxReadGapMs=Math.max(report.maxReadGapMs,end-lastSuccess);
        lastSuccess=end;
        samples.push(end-at);report.success++;
      }
      report.elapsedMs=now()-start;
      report.readP50Ms=percentile(samples,.5);report.readP95Ms=percentile(samples,.95);
      save(report);
    }
    if(report.state==='running')report.state=report.success>=999&&report.elapsedMs>=43200000&&!report.clockGaps&&report.ramGrowthPct<15?'completed':'review';
  }catch{report.state='worker_or_timeout'}
  report.elapsedMs=now()-start;
  save(report);return report;
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  if(!process.argv.includes('--test-recording'))throw Error('test_recording_required');
  const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-STA','-File',fileURLToPath(new URL('./FirefliesPassive.ps1',import.meta.url))],
    {windowsHide:true,env:{...workerEnvironment(),FF_SOAK_METRICS:'1'},stdio:['pipe','pipe','ignore']});
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  child.on('error',()=>child.kill());child.stdin.on('error',()=>child.kill());
  const file='P0-soak-'+Date.now()+'.json';
  try{
    const report=await run({save:r=>writeFileSync(file,JSON.stringify({...r,origin:'fireflies-desktop'})),poll:async()=>{
      child.stdin.write('poll\n');
      let timer;
      try{
        const line=await Promise.race([lines.next(),new Promise((_,fail)=>{timer=setTimeout(fail,15000)})]);
        return JSON.parse(line.value);
      }finally{clearTimeout(timer)}
    }});
    console.log(file,report);if(report.state!=='completed')process.exitCode=1;
  }finally{child.kill()}
}
