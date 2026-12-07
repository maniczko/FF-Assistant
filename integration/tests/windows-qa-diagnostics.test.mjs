import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync, mkdtempSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {isolatedQaEnvironment, qaPlan, redactDiagnostic, summarizeStep} from '../../ci/windows-qa-lib.mjs';
const root=resolve(import.meta.dirname,'../..');

test('QA subprocesses do not receive Fireflies or OpenAI credentials',()=>{
 const env={PATH:'safe',OPENAI_API_KEY:'sk-test_xxx_DONOTEXPOSE',FIREFLIES_API_KEY:'private_ff',FIREFLIES_TRANSCRIPT_ID:'private_transcript',KEEP:'yes'};
 const a=isolatedQaEnvironment(env);
 assert.equal(a.KEEP,'yes');
 assert.equal(a.OPENAI_API_KEY,undefined);
 assert.equal(a.FIREFLIES_API_KEY,undefined);
 assert.equal(a.FIREFLIES_TRANSCRIPT_ID,undefined);
 assert.equal(env.OPENAI_API_KEY,'sk-test_xxx_DONOTEXPOSE');
});
test('Windows QA does not inherit an incompatible PowerShell module path',()=>{
 const env={PSModulePath:'incompatible-host-modules'};
 const result=isolatedQaEnvironment(env);
 assert.equal(result.PSModulePath,process.platform==='win32'?undefined:env.PSModulePath);
});
test('diagnostic output removes a username path and secret values',()=>{
 const env={USERPROFILE:'C:\\Users\\Test Name',OPENAI_API_KEY:'sk-test_DONOTEXPOSE-abcdef',FIREFLIES_TRANSCRIPT_ID:'private_transcript'};
 const a=redactDiagnostic('Failure C:\\Users\\Test Name\\Downloads\\test.ps1 sk-test_DONOTEXPOSE-abcdef private_transcript',env);
 assert.doesNotMatch(a,/Test Name|DONOTEXPOSE|private_transcript/);
 assert.match(a,/UKRYTO|FOLDER_UZYTKOWNIKA/);
});
test('successful checks never include command stdout or stderr in the report',()=>{
 const r=summarizeStep({status:'ok',code:0,durationMs:10,stdout:'private',stderr:'private'},{});
 assert.equal(r.failureExcerpt,undefined);
});
test('failed Node test report retains name and sanitized reason even with long stack',()=>{
 const output='✖ failing tests:\n\ntest at integration/example.test.mjs:1:1\n✖ deliberate test (2.0ms)\n  AssertionError [ERR_ASSERTION]: private-value\n'+('stack line\n'.repeat(100));
 const result=summarizeStep({status:'failed',code:1,durationMs:1,stdout:output},{OPENAI_API_KEY:'private-value'});
 assert.equal(result.failedTest,'deliberate test');
 assert.match(result.failureCause,/AssertionError.*\[UKRYTO\]/);
 assert.doesNotMatch(JSON.stringify(result),/private-value/);
});
test('QA plan uses only local Node and PowerShell commands',()=>{
 const plan=qaPlan(root,process.execPath);
 assert.equal(plan.length,8);
 assert.ok(plan.some(x=>x.id==='preflight'));
 assert.ok(plan.some(x=>x.id==='helper'));
 assert.ok(plan.every(x=>x.ms>=10000&&x.ms<=120000));
 for(const p of plan){
  assert.ok(p.command==='powershell.exe'||p.command===process.execPath);
  assert.ok(!p.args.join(' ').match(/https?:|--live|--consent|--send-to-openai/i));
 }
});
test('command launcher always calls offline QA without PowerShell live opt-in',()=>{
 const launcher=readFileSync(join(root,'RUN-DIAGNOSTYKA.cmd'),'utf8');
 assert.match(launcher,/Run-WindowsQA\.ps1/);
 const script=readFileSync(join(root,'scripts/Run-WindowsQA.ps1'),'utf8');
 assert.match(script,/windows-qa\.mjs/);
 const shortcut=readFileSync(join(root,'scripts/Start-FfAssistant-QA.ps1'),'utf8');
 assert.match(shortcut,/Run-WindowsQA\.ps1/);
 assert.match(shortcut,/Read-Host/);
 assert.doesNotMatch(launcher,/--live|--send-to-openai|RUN-WINDOWS-LIVE-OPTIN/i);
});
test('diagnostics script can execute all non-Windows checks and export a user-owned report',()=>{
 const tmp=mkdtempSync(join(tmpdir(),'ff-qa-test-'));
 try{
  const p=spawnSync(process.execPath,['ci/windows-qa.mjs','--smoke',`--output-dir=${tmp}`],{cwd:root,env:isolatedQaEnvironment(process.env),encoding:'utf8',timeout:60000});
  assert.equal(p.status,0,p.stderr+'\n'+p.stdout);
  const names=readdirSync(tmp);
  assert.ok(names.some(n=>n.endsWith('.json')));
  const content=JSON.parse(readFileSync(join(tmp,names.find(n=>n.endsWith('.json'))),'utf8'));
  assert.equal(content.summary.failed,0);
  assert.equal(content.summary.passed,process.platform==='win32'?7:3);
  assert.equal(content.summary.skipped,process.platform==='win32'?1:5);
  assert.equal(content.checks.length,8);
  assert.equal(content.checks.find(check=>check.id==='unit')?.status,'skipped');
  assert.equal(content.version, JSON.parse(readFileSync(join(root,'package.json'),'utf8')).version);
  assert.ok(content.checks.every(c=>!JSON.stringify(c).includes('OPENAI_API_KEY')));
 }finally{rmSync(tmp,{recursive:true,force:true})}
});
