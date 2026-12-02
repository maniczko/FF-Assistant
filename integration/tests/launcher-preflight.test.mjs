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

test('Preflight-Windows -Fast uses composite SHA256 cache and re-parses when script hashes change', {skip:process.platform!=='win32'},()=>{
 const dir=mkdtempSync(join(tmpdir(),'ff-fast-preflight-'));
 try {
  for(const sub of ['scripts','apps/desktop-windows-test','integration/live','modules/live-copilot']){
   mkdirSync(join(dir,sub),{recursive:true});
  }
  const preflight=join(dir,'scripts','Preflight-Windows.ps1');
  const cachePath=join(dir,'preflight-cache-v1.json');
  writeFileSync(preflight,readFileSync('scripts/Preflight-Windows.ps1'));
  writeFileSync(join(dir,'apps/desktop-windows-test/FirefliesGPT.ps1'),'# valid\nWrite-Output "ok"\n');
  writeFileSync(join(dir,'apps/desktop-windows-test/LiveManualUi.ps1'),'# valid\nfunction Test-UiOk { "ok" }\n');
  writeFileSync(join(dir,'integration/live-manual.mjs'),'export {};\n');
  writeFileSync(join(dir,'integration/live/manual-hint-service.mjs'),'export {};\n');
  writeFileSync(join(dir,'modules/live-copilot/SHA256SUMS.txt'),'');

  const run=(extraArgs=[])=>{
   const r=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',preflight,...extraArgs],{encoding:'utf8',timeout:20000});
   return {status:r.status,stderr:r.stderr,report:JSON.parse(r.stdout)};
  };

  const r1=run(['-Fast','-CachePath',cachePath]);
  assert.equal(r1.status,0,r1.stderr);
  assert.equal(r1.report.ready,true);
  assert.equal(r1.report.mode,'fast-cache-refresh');
  assert.equal(r1.report.checkedFiles,3);
  assert.equal(r1.report.parsedFiles,3);
  assert.equal(existsSync(cachePath),true);

  const r2=run(['-Fast','-CachePath',cachePath]);
  assert.equal(r2.status,0,r2.stderr);
  assert.equal(r2.report.mode,'fast-cache-hit');
  assert.equal(r2.report.parsedFiles,0);
  assert.equal(r2.report.scriptsHash,r1.report.scriptsHash);

  // Modify a tracked .ps1 script cleanly -> hash mismatch triggers re-parse
  writeFileSync(join(dir,'apps/desktop-windows-test/LiveManualUi.ps1'),'# updated\nfunction Test-UiOk { "ok2" }\n');
  const r3=run(['-Fast','-CachePath',cachePath]);
  assert.equal(r3.status,0,r3.stderr);
  assert.equal(r3.report.mode,'fast-cache-refresh');
  assert.equal(r3.report.parsedFiles,3);
  assert.notEqual(r3.report.scriptsHash,r1.report.scriptsHash);

  // Corrupt syntax -> hash mismatch triggers re-parse and fails closed
  writeFileSync(join(dir,'apps/desktop-windows-test/LiveManualUi.ps1'),'function BrokenSyntax (\n');
  const r4=run(['-Fast','-CachePath',cachePath]);
  assert.notEqual(r4.status,0);
  assert.equal(r4.report.ready,false);
  assert.ok(r4.report.parseErrors>0);

  // Full mode without -Fast always parses all scripts
  writeFileSync(join(dir,'apps/desktop-windows-test/LiveManualUi.ps1'),'# valid\nfunction Test-UiOk { "ok3" }\n');
  const r5=run([]);
  assert.equal(r5.status,0,r5.stderr);
  assert.equal(r5.report.mode,'full');
  assert.equal(r5.report.parsedFiles,3);
 } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('Launch-DesktopHidden.vbs starts desktop host hidden via wscript with acceptance env defaults', {skip:process.platform!=='win32'},()=>{
 const cmdP0=readFileSync('RUN-DESKTOP-P0.cmd','utf8');
 const cmdAcc=readFileSync('RUN-DESKTOP-ACCEPTANCE.cmd','utf8');
 assert.match(cmdP0,/RUN-DESKTOP-ACCEPTANCE\.cmd"?\s+%\*/);
 assert.match(cmdAcc,/wscript\.exe[\s\S]*Launch-DesktopHidden\.vbs/);
 assert.match(cmdAcc,/--console/);

 const dir=mkdtempSync(join(tmpdir(),'ff-vbs-launch-'));
 try {
  const scripts=join(dir,'scripts');
  mkdirSync(scripts,{recursive:true});
  const vbs=join(scripts,'Launch-DesktopHidden.vbs');
  const marker=join(dir,'vbs-launch-marker.txt');
  writeFileSync(vbs,readFileSync('scripts/Launch-DesktopHidden.vbs'));
  writeFileSync(join(scripts,'Start-Windows-LiveManual.ps1'),`param([string]$DesktopMode)\nSet-Location $env:TEMP\n[IO.File]::WriteAllText($env:FF_VBS_TEST_MARKER, (@($DesktopMode, [string][Threading.Thread]::CurrentThread.ApartmentState, $env:FF_HIDDEN_HOST, $env:FF_FAST_MODE_CONSENT, $env:FF_DESKTOP_AX_TRIAL, $env:FF_OPENAI_MODEL, $env:FF_LIVE_BUDGET_FILE) -join '|'))\n`);

  const child=spawnSync('wscript.exe',['//B','//NoLogo',vbs],{
   env:{...process.env,FF_VBS_TEST_MARKER:marker,FF_FAST_MODE_CONSENT:'',FF_DESKTOP_AX_TRIAL:'',FF_LIVE_BUDGET_FILE:'',FF_OPENAI_MODEL:'',FF_HIDDEN_HOST:''},
   encoding:'utf8',
   timeout:10000
  });
  assert.equal(child.status,0,child.stderr);
  const deadline=Date.now()+8000;
  while(!existsSync(marker)&&Date.now()<deadline){
   Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,50);
  }
  assert.equal(existsSync(marker),true,'VBS hidden launcher did not start Start-Windows-LiveManual.ps1');
  const parts=readFileSync(marker,'utf8').trim().split('|');
  assert.equal(parts[0],'Live');
  assert.equal(parts[1],'STA');
  assert.equal(parts[2],'1');
  assert.equal(parts[3],'1');
  assert.equal(parts[4],'1');
  assert.equal(parts[5],'gpt-5.4-mini');
  assert.match(parts[6],/acceptance-budget-2026-11-24\.json$/);
 } finally {
  for(let i=0;i<30;i++){
   try{ rmSync(dir,{recursive:true,force:true}); break; }
   catch(err){ if(i===29) throw err; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,50); }
  }
 }
});
