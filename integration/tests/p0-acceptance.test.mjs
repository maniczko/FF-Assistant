import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {run} from '../../scripts/p0-soak.mjs';
import {createHealth} from '../capture/p0-health.mjs';

for(const [code,expected] of [['no_active_recording','source'],['capture_timeout','reader'],['api_timeout','api']]){
  test('FF-305 '+expected,()=>{
    const h=createHealth();
    h.observe({type:'desktop.error',code,diag:'private'});
    assert.equal(h.summary().diagnosis,expected);
    assert.ok(h.summary().advice);
    assert.ok(!JSON.stringify(h.summary()).includes('private'));
  });
}
test('FF-305 gap resets between jobs',()=>{
  let t=200;const h=createHealth(()=>t);
  const event={type:'hint.delta',jobId:'a',seq:1,delta:'private'};
  h.observe(event);t+=1200;h.observe({...event,seq:2});
  assert.equal(h.summary().gapMs,1200);assert.equal(h.summary().diagnosis,'api');
  h.observe({...event,jobId:'b'});assert.equal(h.summary().gapMs,0);
  assert.ok(!JSON.stringify(h.summary()).includes('private'));
});
const frame={ok:true,key:'private-id',sourceId:'42.123',rows:[['Jan','0:05','private words']],rss:100,focusChanged:false,clipboardChanged:false};
const simulate=(change={})=>{
  let time=0,count=0;
  return run({rss:()=>50000000,now:()=>time,sleep:ms=>{time+=ms},poll:()=>{time+=50;return ++count===2?{...frame,...change}:frame}});
};
test('FF-304 fake clock only: twelve hours, 1000 samples and metadata only',async()=>{
  const r=await simulate();
  assert.equal(r.state,'review');assert.equal(r.success,1000);assert.equal(r.checks.transcriptProgress,false);
  assert.equal(r.readP95Ms,50);assert.equal(r.readP50Ms,50);
  assert.ok(!JSON.stringify(r).includes('private'));
});
for(const [change,state] of [[{focusChanged:true},'environment_changed'],[{clipboardChanged:true},'environment_changed'],[{meetingHint:'other'},'source_changed'],[{ok:false},'source_lost']]){
  test('FF-304 stop on '+JSON.stringify(change),async()=>assert.equal((await simulate(change)).state,state));
}
test('FF-306 card checks before display, private offers disabled',()=>{
  const ui=readFileSync(new URL('../../apps/desktop-windows-test/WpfNotification.ps1',import.meta.url),'utf8');
  assert.ok(ui.includes('if (!(& $canPresentPrivateCard)) { return }'));
  assert.ok(ui.includes("FF_PRIVATE_DISPLAY -eq '1') { & $hide; return }"));
  assert.ok(ui.includes('actual == 0x11'));
});

import {execFileSync} from 'node:child_process';
test('FF-305 real PS handler distinguishes UI lag at threshold',{skip:process.platform!=='win32'},()=>{
  execFileSync('powershell.exe',['-NoProfile','-Command',`
    $ast=[System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path apps/desktop-windows-test/LiveManualUi.ps1),[ref]$null,[ref]$null)
    $f=$ast.Find({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -like '*Get-FfUiDelayAdvice'},$true)
    if (!$f) {exit 2}
    . ([scriptblock]::Create($f.Extent.Text))
    if ((Get-FfUiDelayAdvice 499) -or !(Get-FfUiDelayAdvice 500)) {exit 3}
  `],{windowsHide:true});
});
