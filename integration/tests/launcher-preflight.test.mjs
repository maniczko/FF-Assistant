import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('launcher runs host only for a successful, valid preflight', {skip:process.platform!=='win32'},()=>{
 const dir=mkdtempSync(join(tmpdir(),'ff-launcher-test-'));
 try {
  const scripts=join(dir,'scripts'),app=join(dir,'apps','desktop-windows-test');
  mkdirSync(scripts,{recursive:true});mkdirSync(app,{recursive:true});
  const launcher=join(scripts,'Start-Windows-LiveManual.ps1'),preflight=join(scripts,'Preflight-Windows.ps1'),entry=join(app,'FirefliesGPT.ps1'),marker=join(dir,'started.txt');
  writeFileSync(launcher,readFileSync('scripts/Start-Windows-LiveManual.ps1'));
  writeFileSync(entry,"[IO.File]::WriteAllText($env:FF_LAUNCH_TEST_MARKER,'started')");
  const cases=[
   {script:"'{\"check\":\"ff_windows_offline_preflight\",\"ready\":false}'",ok:false},
   {script:"'{\"check\":\"wrong\",\"ready\":true}'",ok:false},
   {script:"'not json'",ok:false},
   {script:"'{\"check\":\"ff_windows_offline_preflight\",\"ready\":true}'; exit 1",ok:false},
   {script:"'{\"check\":\"ff_windows_offline_preflight\",\"ready\":true}'",ok:true}
  ];
  for(const c of cases){
   writeFileSync(preflight,c.script);
   const child=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',launcher],{env:{...process.env,FF_LAUNCH_TEST_MARKER:marker},encoding:'utf8',timeout:15000});
   assert.equal(child.status===0,c.ok,child.stderr);
   assert.equal(existsSync(marker),c.ok,'host launch did not match preflight decision');
  }
  writeFileSync(preflight,`
    $env:FF_LAUNCH_TEST_PREFLIGHT_PID = [string]$PID
    '{"check":"ff_windows_offline_preflight","ready":true}'
  `);
  writeFileSync(entry,`
    param($DesktopMode)
    if ($DesktopMode -ne 'Live') { throw 'DesktopMode was not passed' }
    if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'Host must run in STA' }
    if ([string]$PID -eq $env:FF_LAUNCH_TEST_PREFLIGHT_PID) { 'same-process' }
    else { 'child-process' }
  `);
  for (const [apartment, expected] of [['-STA', 'same-process'], ['-MTA', 'child-process']]) {
   const child = spawnSync('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', apartment, '-File', launcher, '-DesktopMode', 'Live'],
    {encoding:'utf8', timeout:15000});
   assert.equal(child.status, 0, child.stderr);
   assert.equal(child.stdout.trim(), expected);
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
