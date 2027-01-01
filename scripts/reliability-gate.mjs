import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
export function gate(r={},e={}){
 const live=r.origin==='fireflies-desktop'&&r.attempts===1000;
 const checks={
  regression:e.regression===true,syntheticFailures:e.simulatedFailures>=30,
  commands:e.commands>=100&&e.duplicates===0,
  progress:live&&r.checks?.transcriptProgress===true&&r.progressEvents>0,
  actualReads:live&&r.success>=999&&r.success<=r.attempts,
  duration:live&&r.elapsedMs>=43200000&&r.clockGaps===0&&r.state==='completed',
  memory:live&&r.memoryScope==='desktop-tree'&&r.maxAppProcesses>=2&&Number.isFinite(r.ramGrowthPct)&&r.ramGrowthPct<15,
  focus:live&&r.focusChanges===0&&e.focusVerified===true,
  clipboard:live&&r.clipboardChanges===0&&e.clipboardVerified===true,
  stability:live&&e.freezes===0&&e.restarts===0,
  sessionIsolation:e.crossMeeting===0&&e.staleSends===0,
  recovery:e.faults>0&&e.recovered<=e.faults&&e.recovered/e.faults>=.99&&Number.isFinite(e.recoveryP95Ms)&&e.recoveryP95Ms>=0&&e.recoveryP95Ms<3000,
  watchdog:e.hangDetectedMs>0&&e.hangDetectedMs<5000,
  hardware:e.kvm===true&&e.sleep===true&&e.lock===true&&e.usb===true
 };
 return {decision:Object.values(checks).every(Boolean)?'PASS':'FAIL',checks};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const load=path=>path?JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,'')):{};
 const result=gate(load(process.argv[2]),load(process.argv[3]));
 console.log(JSON.stringify(result,null,2));
 if(result.decision!=='PASS')process.exitCode=1;
}
