import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runCaptureTrials, captureTrialOptions} from '../../scripts/capture-trials.mjs';
import {finishProfile, openProfileHost, profileEnvironment, profileStorage, runProfile, runProfileTrial, saveProfile} from '../../scripts/ff011-profile.mjs';
import {createDesktopReader} from '../capture/desktop-reader.mjs';
import {defaultJournalPath} from '../capture/capture-journal.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
function mkFf011TempDir() {
  let base;
  try { base = realpathSync.native(tmpdir()); } catch { base = tmpdir(); }
  return mkdtempSync(join(base, 'ff011-test-'));
}
const id = {status:'identified', running:false, publisher:'Test Fixture', version:'2.0.10.0'};
const target = {pid:123, windowId:'1.234', recordingId:'3.456'};
const preflight = {ok:true, panel:'expanded', tab:'transcript', active:true, detail:'v2:surface', target};
const sensitive = 'never publish this fixture';
const capture = {ok:true, sourceId:target.recordingId, text:sensitive, utteranceCount:1, restore:{panel:'restored'},
  effects:{clipboard:'untouched', focus:'unchanged'}, diag:sensitive};

async function simulate({mode='candidate', identified=id, launch={status:'verified',mode}, answers=['t','','','','t'],
  input=preflight, result=capture, verify=true, checks=[true,true,true], pending=false}={}) {
  const events=[], prompts=[], starts=[];
  const ask = async msg => { prompts.push(msg); events.push('ask'); return answers.shift(); };
  const report = await runProfile({mode, ask, log:()=>{}, exchange: async command => {
    events.push(command ?? 'identify');
    if (command === undefined) return identified;
    if (['candidate','control'].includes(command)) return launch;
    assert.equal(command,'check 123'); return {status:checks.shift() ? 'same_instance' : 'instance_changed'};
  }, trial: profileGuard => runCaptureTrials({profileGuard, ask, reader:{
    capture: async ({expectedStart}) => { events.push('capture'); starts.push(expectedStart); return result; },
    verify: async ({sourceId}) => { events.push('verify'); assert.equal(sourceId,target.recordingId); return {ok:verify}; },
    stop: async () => events.push('stop')},
    probe: async () => { events.push('probe'); return input; }, hasPendingJournal:()=>pending,
    save:()=>{}, log:()=>{}})});
  assert.ok(!JSON.stringify(report).includes(sensitive));
  assert.ok(!JSON.stringify(report).includes(target.recordingId));
  return {report,events,prompts,starts};
}

for (const mode of ['candidate','control']) test(`${mode}: same one-shot production trial, restored appearance rated before verify`, async () => {
  const {report,events,prompts,starts} = await simulate({mode});
  assert.equal(report.outcome,'single_trial_passed'); assert.equal(report.pill,'normal'); assert.equal(report.attempted,1);
  assert.equal(report.launch,mode==='candidate'?'argument_confirmed':'no_argument_confirmed');
  assert.deepEqual(events,['identify','ask',mode,'ask','ask','probe','check 123','ask','check 123','capture','ask','verify','check 123','stop']);
  assert.deepEqual(starts,[{target,panel:'collapsed',tab:'none'}]); assert.match(prompts.at(-1), /BEZ paska/);
});

test('no trial, launch or handoff on unknown identity, missing consent, still running, replacement or wrong profile', async () => {
  for (const [options,outcome,launched] of [
    [{identified:{status:'untrusted_image'}},'untrusted_image',false],
    ...['escaped\nprompt','','   ','...'].map(publisher=>[{identified:{...id,publisher}},'publisher_unavailable',false]),
    [{identified:{...id,version:'personal info'}},'profile_unavailable',false],
    [{answers:['?']},'publisher_not_confirmed',false],
    [{answers:['']},'publisher_not_confirmed',false],
    [{answers:[undefined]},'operator_cancelled',false],
    [{identified:{...id,running:true},answers:['t','k']},'operator_cancelled',false],
    [{identified:{...id,running:true},answers:['t',''],launch:{status:'already_running'}},'already_running',true],
    [{launch:{status:'image_changed'}},'image_changed',true],
    [{launch:{status:'launch_unconfirmed'}},'launch_unconfirmed',true],
    [{launch:{status:'verified',mode:'control'}},'launch_unconfirmed',true]
  ]) {
    const {report,events} = await simulate(options); assert.equal(report.outcome,outcome);
    assert.equal(events.includes('candidate'),launched); assert.ok(!events.includes('capture'));
    assert.equal(report.launch,'not_confirmed'); assert.equal(report.attempted,0);
  }
  const use = await simulate({identified:{...id,running:true}, answers:['t','','u']});
  assert.equal(use.report.outcome,'launch_only'); assert.ok(!use.events.includes('probe'));
});

test('production gates: wrong instance, pending recovery or closed Transcript never read; instance rollover never passes', async () => {
  for (const [options,outcome] of [[{pending:true},'pending_recovery'], [{checks:[false]},'instance_unconfirmed'],
    [{input:{...preflight,tab:'none'}},'preflight_failed']]) {
    const {events,report} = await simulate(options); assert.ok(!events.includes('capture')); assert.equal(report.outcome,outcome);
    assert.equal(events.at(-1),'stop');
  }
  const swapped = await simulate({checks:[true,false]}); assert.ok(!swapped.events.includes('capture'));
  const lost = await simulate({checks:[true,true,false]}); assert.equal(lost.report.attempted,1); assert.equal(lost.report.verifiedRead,false);
  assert.notEqual(lost.report.outcome,'single_trial_passed');
});

test('a green UIA check cannot pass grey, hover or unknown; a normal rating cannot redeem a failed read', async () => {
  for (const [answer,outcome,pill] of [['n','pill_grey','grey'],['p','pill_hover','hover'],['?','operator_check_failed','uncertain']]) {
    const {report} = await simulate({answers:['t','','','',answer]}); assert.equal(report.verifiedRead,true);
    assert.equal(report.outcome,outcome); assert.equal(report.pill,pill);
  }
  for (const patch of [{text:''},{utteranceCount:0},{sourceId:'99.1'},{effects:{clipboard:'restored'}},
    {restore:{panel:'not_needed'}},{notices:['previous_state_recovered']}]) {
    const {report,events} = await simulate({result:{...capture,...patch}}); assert.equal(report.outcome,'trial_failed');
    assert.equal(report.verifiedRead,false); assert.equal(events.filter(x=>x==='capture').length,1);
    if (patch.sourceId) assert.ok(!events.includes('verify'));
  }
  assert.equal((await simulate({verify:false})).report.outcome,'trial_failed');
  for (const patch of [{effects:{clipboard:'untouched',focus:'not_restored'}},{restore:{panel:'restored_by_recovery'}}]) {
    const {report} = await simulate({result:{...capture,...patch}}); assert.equal(report.verifiedRead,true);
    assert.equal(report.outcome,'trial_failed');
  }
});

test('reject any nonempty inherited journal override before filesystem access, keep policy but not app credentials', () => {
  for (const value of ['journal','C:\\custom','\\\\server\\share',' ']) {
    assert.throws(()=>profileEnvironment({fF_Capture_Journal_Dir:value}), /journal_override/);
  }
  const base = {FF_CAPTURE_JOURNAL_DIR:'', LocalAppData:'local', fF_cApTuRe_RePaInT:'hover', ff_capture_visual:'1',
    ff_capture_min_open_ms:'0', FF_CAPTURE_CLIPBOARD_FALLBACK:'1', OpenAI_API_KEY:'blocked',
    Fireflies_API_KEY:'blocked', OTHER_TOKEN:'blocked', ELECTRON_RUN_AS_NODE:'1', NODE_OPTIONS:'blocked',
    PSExecutionPolicyPreference:'AllSigned', SystemRoot:'Windows'};
  const options = captureTrialOptions(['--no-visual'],profileEnvironment(base));
  assert.deepEqual(options.env,{LOCALAPPDATA:'local',PSExecutionPolicyPreference:'AllSigned',SystemRoot:'Windows'});
  assert.equal(options.count,1); assert.equal(options.start,'collapsed'); assert.equal(options.showTail,false);
  assert.equal(options.settings.clipboardFallback,false);
});

test('separate exclusive results: neither historical nor colliding files can become current evidence', async () => {
  const dir = mkFf011TempDir();
  try {
    writeFileSync(join(dir,'capture-trials.json'),sensitive);
    for (const mode of ['candidate','control']) {
      const {report} = await simulate({mode,verify:false});
      const name = saveProfile(dir,report,'test'); assert.equal(JSON.parse(readFileSync(join(dir,name))).outcome,'trial_failed');
      assert.throws(()=>saveProfile(dir,{...report,outcome:'single_trial_passed'},'test'), /EEXIST/);
      assert.equal(JSON.parse(readFileSync(join(dir,name))).outcome,'trial_failed');
    }
    assert.equal(readdirSync(dir).length,3); assert.equal(readFileSync(join(dir,'capture-trials.json'),'utf8'),sensitive);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

for (const mode of ['candidate','control']) test(`${mode}: actual child handshake, closed stdio, exact launch args; app outlives guide`, async () => {
  const image = 'C:\\Program Files\\Fireflies\\Fireflies.exe';
  const native = `const rl=require('node:readline').createInterface({input:process.stdin});
    console.log(JSON.stringify(${JSON.stringify(id)})); let phase=0;
    rl.on('line',s=>{if (phase++===0 && s===${JSON.stringify(mode)}) console.log(JSON.stringify({status:'approved_image',image:${JSON.stringify(image)}}));
    else if (phase===2 && /^started [1-9][0-9]*$/.test(s)) console.log(JSON.stringify({status:'verified',mode:${JSON.stringify(mode)}}));
    else console.log(JSON.stringify({status:s==='check 123'?'same_instance':'instance_changed'}));});`;
  let app, exited;
  const host = openProfileHost({},(_exe,args,opts)=>{
    assert.ok(args.includes('-NoProfile') && args.includes('-NonInteractive') && args.includes('-File'));
    assert.ok(!args.some(arg=>/ExecutionPolicy|Bypass|RunAs/i.test(arg)));
    return spawn(process.execPath,['-e',native],{stdio:opts.stdio});
  },(path,args,opts)=>{
    assert.equal(path,image); assert.deepEqual(args,mode==='candidate'?['--disable-features=CalculateNativeWinOcclusion']:[]);
    assert.equal(opts.stdio,'ignore'); assert.equal(opts.shell,false); assert.equal(opts.detached,true); assert.equal(opts.cwd,'C:\\Program Files\\Fireflies');
    app=spawn(process.execPath,['-e','process.stdin.resume()'],{stdio:['pipe','ignore','ignore']});
    exited=new Promise(resolve=>app.once('exit',resolve)); return app;
  });
  try {
    assert.deepEqual(await host.exchange(),id); assert.equal(app,undefined); assert.equal((await host.exchange(mode)).status,'verified');
    assert.equal((await host.exchange('check 123')).status,'same_instance'); assert.equal((await host.exchange('check 9')).status,'instance_changed');
  } finally {
    host.close();
    if (app) {
      assert.equal(app.exitCode,null);
      app.ref?.();
      const keepAlive=setTimeout(()=>{ try{app.kill();}catch{} },5000);
      try { app.stdin.end(); await exited; } finally { clearTimeout(keepAlive); }
    }
  }
});

test('native bridge refuses a naked verified reply, invalid grant, or withdrawn consent without spawning', async () => {
  for (const [reply,abort] of [[{status:'verified',mode:'candidate'},false],
    ...['Fireflies.exe','C:\\X\\Different.exe','C:\\X\\..\\Fireflies.exe','\\\\server\\Fireflies.exe'].map(image=>[{status:'approved_image',image},false]),
    [{status:'approved_image',image:'C:\\Program Files\\Fireflies\\Fireflies.exe'},true]]) {
    const cancel=new AbortController(); if (abort) cancel.abort(); let spawns=0;
    const native=`process.stdin.once('data',()=>console.log(JSON.stringify(${JSON.stringify(reply)})))`;
    const host=openProfileHost({},()=>spawn(process.execPath,['-e',native],{stdio:['pipe','pipe','ignore']}),()=>{spawns++;},cancel.signal);
    try { assert.equal((await host.exchange('candidate')).status,abort?'operator_cancelled':'launch_unconfirmed'); assert.equal(spawns,0); }
    finally { host.close(); }
  }
});

test('a denied interactive start explains missing publisher, blank consent, or Windows spawn failure without private details', async () => {
  const host=openProfileHost({},()=>spawn(process.execPath,['-e',
    `process.stdin.once('data',()=>console.log(JSON.stringify({status:'approved_image',image:'C:\\\\Fixture\\\\Fireflies.exe'})))`],
    {stdio:['pipe','pipe','ignore']}),()=>{throw Error(sensitive);});
  try { assert.equal((await host.exchange('candidate')).status,'launch_failed'); } finally { host.close(); }
  for (const [options,reason] of [[{identified:{...id,publisher:'   '}},/brak czytelnej nazwy wydawcy/i],
    [{answers:['']},/nie podano t/i],[{launch:{status:'launch_failed'}},/Windows nie uruchomil/i]]) {
    const {report,prompts}=await simulate(options); const lines=[];
    assert.notEqual(finishProfile({finish:()=>'not_started',check:()=>{}},report,{save:()=>'fixture.json',log:s=>lines.push(s)}),0);
    assert.match(lines.join(' '),reason); assert.ok(!lines.join(' ').includes(sensitive));
    if (report.outcome==='publisher_unavailable') assert.deepEqual(prompts,[]);
  }
});

test('CLI runs through a directory alias; importing either module does not run it', () => {
  const dir=mkFf011TempDir();
  try {
    // /proc/self/cwd is a real directory symlink even on workspace mounts without symlink creation.
    const alias=process.platform==='linux'?'/proc/self/cwd/scripts':join(dir,'scripts');
    if (process.platform!=='linux') symlinkSync(join(root,'scripts'),alias,process.platform==='win32'?'junction':'dir');
    for (const [file,args] of [['ff011-profile.mjs',['--invalid']],['capture-trials.mjs',['--start','invalid']]]) {
      const cli=spawnSync(process.execPath,[join(alias,file),...args],{cwd:root,encoding:'utf8'});
      assert.equal(cli.status,2); assert.match(cli.stderr,/Windows|parametrow|--start/);
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

function fixtureStore(local, validate = () => {}, id) {
  return profileStorage({LOCALAPPDATA:local}, validate, id);
}

test('unsafe storage, an existing production journal and a colliding run all fail closed', async () => {
  const local=mkFf011TempDir();
  try {
    const denied=fixtureStore(local,()=>{throw Error('storage_unsafe');});
    assert.throws(denied.prepare,/storage_unsafe/); assert.throws(denied.begin,/storage_unsafe/);
    assert.deepEqual(readdirSync(local),[]);
    const store=fixtureStore(local); mkdirSync(store.dir);
    const prod=defaultJournalPath({LOCALAPPDATA:local}); writeFileSync(prod,sensitive);
    const seen=[];
    const report=await runProfile({mode:'candidate',pending:store.pending,exchange:()=>seen.push('launch')});
    assert.equal(report.outcome,'pending_recovery'); assert.deepEqual(seen,[]);
    assert.throws(store.begin,/pending_recovery/); assert.equal(readFileSync(prod,'utf8'),sensitive);
    rmSync(prod);
    const other=fixtureStore(local); const where=join(other.dir,other.run); mkdirSync(where);
    writeFileSync(join(where,'untouched'),sensitive);
    assert.throws(other.begin,/storage_unsafe/); assert.equal(other.finish(),'not_started');
    assert.equal(readFileSync(join(where,'untouched'),'utf8'),sensitive);
    const once=fixtureStore(local); once.begin(); assert.equal(once.finish(),'clear'); assert.throws(once.begin,/storage_unsafe/);
  } finally { rmSync(local,{recursive:true,force:true}); }
});

for (const [panel,recovery,journal] of [['restored',null,'clear'],['unconfirmed','restored','clear'],
  ['target_gone',null,'retained'],['user_changed',null,'retained'],['unconfirmed','unconfirmed','retained']]) {
  test(`real reader, foreign journal appears after gate: ${panel}/${recovery} leaves own journal ${journal}`, async () => {
    const local=mkFf011TempDir();
    try {
      const store=fixtureStore(local); mkdirSync(store.dir);
      const prod=defaultJournalPath({LOCALAPPDATA:local}), own=join(store.dir,store.run,'capture-journal.json');
      const race={...store,pending:()=>{const before=store.pending(); writeFileSync(prod,sensitive,{flag:'wx'}); return before;}};
      const answers=['t','','','','t']; const logs=[], recoveryOps=[];
      const ask=()=>answers.shift(), log=s=>logs.push(s);
      const report=await runProfile({mode:'candidate',ask,log,exchange:cmd=>cmd===undefined?id:
        cmd==='candidate'?{status:'verified',mode:cmd}:{status:'same_instance'},
        trial:profileGuard=>runProfileTrial({storage:race,profileGuard,ask,log,preflight:()=>preflight,makeReader:opts=>{
          assert.equal(defaultJournalPath(opts.env),own);
          return createDesktopReader({...opts,spawnProcess:(_ps,args)=>{
            const isRestore=args.at(-1).endsWith('Restore-FirefliesState.ps1');
            if (isRestore) recoveryOps.push(JSON.parse(readFileSync(own)).op);
            const native=`const target=${JSON.stringify(target)}, before={panel:'collapsed',tab:'none'}, expect={panel:'expanded',tab:'other'};
              const send=x=>console.log(JSON.stringify(x)); require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
                const {cmd,op}=JSON.parse(line);
                if(cmd==='capture'){send({ev:'observed',op,target,state:before});send({ev:'intent',op,action:'expand',target,before,expect});}
                if(cmd==='proceed')send({ev:'result',op,ok:true,sourceId:target.recordingId,rows:[['','Test','0:05','Test words.']],restore:{panel:${JSON.stringify(panel)}}});
                if(cmd==='verify')send({ev:'verified',op,ok:true});
                if(cmd==='restore' && op===${JSON.stringify(recoveryOps.at(-1) ?? '')})send({ev:'restore',op,panel:${JSON.stringify(recovery)}});
              });`;
            return spawn(process.execPath,['-e',native],{stdio:['pipe','pipe','ignore']});
          }});
        }})});
      assert.equal(readFileSync(prod,'utf8'),sensitive);
      assert.equal(recoveryOps.length,recovery?1:0);
      assert.equal(report.restore,recovery==='restored'?'restored_by_recovery':panel);
      assert.equal(finishProfile(store,report,{log,fail:log}),1);
      assert.equal(report.journal,journal); assert.equal(existsSync(own),journal==='retained');
      assert.equal(report.outcome,journal==='retained'?'own_recovery_pending':'pending_recovery');
      assert.ok(!logs.join('').includes(local) && !logs.join('').includes(sensitive));
      if (journal==='retained') assert.match(JSON.parse(readFileSync(own)).op,/^[0-9a-f]{32}$/);
      assert.equal(readFileSync(prod,'utf8'),sensitive);
    } finally { rmSync(local,{recursive:true,force:true}); }
  });
}

test('only a successful exclusive report write permits a success line; no raw write error or success on failure', async () => {
  const local=mkFf011TempDir();
  try {
    for (const failure of [false,true]) {
      const store=fixtureStore(local); mkdirSync(store.dir,{recursive:true}); store.begin();
      const {report}=await simulate(); const lines=[];
      const save=(...args)=>{ if (failure) throw Error(sensitive); return saveProfile(...args); };
      const log=s=>{lines.push(s); if (s.includes('single_trial_passed')) assert.equal(JSON.parse(readFileSync(join(store.dir,`ff011-profile-candidate-${store.id}.json`))).outcome,'single_trial_passed');};
      assert.equal(finishProfile(store,report,{log,fail:log,save}),failure?1:0);
      assert.equal(lines.some(x=>x.includes('single_trial_passed')),!failure);
      assert.equal(lines.some(x=>x.includes('report_write_failed')),failure); assert.ok(!lines.join('').includes(sensitive));
    }
  } finally { rmSync(local,{recursive:true,force:true}); }
});

test('Windows PowerShell process/argument/storage contract (fixtures only)',  {skip:process.platform!=='win32'}, () => {
  const exe = join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const fixture=mkFf011TempDir();
  try {
    const result = execFileSync(exe,['-NoProfile','-NonInteractive','-File',join(root,'ci','test-fireflies-launch-profile.ps1'),'-Fixture',fixture],{timeout:20000});
    assert.match(result.toString(), /Profile contract PASS/);
  } finally { rmSync(fixture,{recursive:true,force:true}); }
});

test('entry point is ASCII CRLF and does not forward command-line arguments', () => {
  const cmd=readFileSync(join(root,'PROFIL-FIREFLIES.cmd'),'latin1'); assert.doesNotMatch(cmd,/[^\x00-\x7f]|(?<!\r)\n|%\*/);
  assert.match(cmd,/ff011-profile\.mjs/); assert.doesNotMatch(cmd,/fireflies\.exe|start-process|taskkill|OpenAI|ExecutionPolicy/i);
});
