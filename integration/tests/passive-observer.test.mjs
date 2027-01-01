import test from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {EventEmitter} from 'node:events';
import {readFileSync} from 'node:fs';
import {createPassiveObserver} from '../capture/passive-observer.mjs';
import {createDesktopRequests} from '../capture/desktop-requests.mjs';

function setup(t,warmOnly=false){
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill(){this.killed=true}});
  const fixture={time:100,key:'1|2|3|dock',text:'Synthetic private words.',stable:true,events:[],commands:[]};
  child.stdin.on('data',data=>{
    const cmd=data.toString().trim();
    fixture.commands.push(cmd);
    if(fixture.hang)return;
    const frame={ok:true,key:fixture.key,stable:fixture.stable};
    if(cmd==='poll')Object.assign(frame,{sourceId:'42.123',rows:[['Jan','0:05',fixture.text]]});
    child.stdout.write(JSON.stringify(fixture.invalid?{ok:false,state:fixture.reason}:frame)+'\n');
  });
  const reader=createPassiveObserver({launch:()=>child,now:()=>fixture.time,status:s=>fixture.events.push(s)});
  if(warmOnly)reader.warmUp();else reader.start();
  t.after(()=>reader.stop());
  return {reader,fixture,child};
}
test('ST-22/23: only fresh visible samples, no speech in status, expiry and reset',async t=>{
  const {reader,fixture}=setup(t);
  await reader.poll();
  const cap=await reader.take();
  assert.equal(cap.text,fixture.text);
  assert.deepEqual(fixture.events,['ready']);
  assert.equal((await reader.verify(cap)).ok,true);
  fixture.time+=3000;
  assert.equal(await reader.take(),null);
  reader.stop();
  assert.equal((await reader.verify(cap)).ok,false);
});
test('ST-23: surface mutation, source change, cancellation and lost worker fail closed',async t=>{
  const {reader,fixture,child}=setup(t);
  await reader.poll();
  fixture.stable=false;
  assert.equal(await reader.take(),null);
  fixture.stable=true;
  await reader.poll();
  assert.equal(await reader.take(AbortSignal.abort()),null);
  const old=await reader.take();
  fixture.key='another';
  assert.equal((await reader.verify(old)).ok,false);
  assert.ok(child.killed);
  assert.equal(await reader.take(),null);
});
test('ST-25: 60 seconds unchanged disables reuse, new words clear advisory, gaps reset timer',async t=>{
  const {reader,fixture:f}=setup(t);
  for(let i=0;i<=40;i++){f.time=100+i*1500;await reader.poll()}
  assert.deepEqual(f.events,['ready','unchanged']);
  assert.equal(await reader.take(),null);
  f.text='Fresh sentence.'; f.time+=1500;
  await reader.poll();
  assert.equal((await reader.take()).text,f.text);
  f.time+=90000;await reader.poll();
  assert.deepEqual(f.events,['ready','unchanged','ready']);
});
test('ST-22: pending operation cleared by pause and child exit',async t=>{
  const {reader,fixture,child}=setup(t);
  await reader.poll();
  fixture.hang=true;
  const taking=reader.take();
  child.emit('close');
  assert.equal(await taking,null);
  assert.equal(await reader.take(),null);
});
test('passive source contains no UI mutations or clipboard fallback',()=>{
  const text=readFileSync(new URL('../../scripts/FirefliesPassive.ps1',import.meta.url),'utf8');
  assert.doesNotMatch(text,/Invoke-Ff|SetWindowPos|ShowWindowAsync|\.Toggle\(|Clipboard\]|SendKeys/i);
});
test('passive short hint bypasses ordinary capture, unavailable preview and summaries use regular reader',async t=>{
  const {reader,fixture}=setup(t);
  let count=0,sends=0;
  await reader.poll();
  const api={
    takePassive:signal=>reader.take(signal),
    async capture(){count++;return {ok:true,sourceId:'1.2',text:'Regular synthetic words.',capturedAt:fixture.time}},
    verify:o=>o.sourceId.startsWith('passive:')?reader.verify(o):{ok:true},
    stop:()=>reader.stop()
  };
  const host=createDesktopRequests({reader:api,now:()=>fixture.time,session:{update:()=>true,clear(){}},emit(){},
    service:{cancel(){},async request(){sends++;return {ok:true,hint:{type:'hint.ready'}}}}});
  await host.run('answer-short','a'.repeat(32),{fast:true});
  assert.equal(count,0);
  assert.equal(sends,1);
  await host.run('summarize','b'.repeat(32),{fast:true});
  assert.equal(count,1);
  fixture.stable=false;
  await host.run('answer-short','c'.repeat(32),{fast:true});
  assert.equal(count,2);
  assert.equal(sends,3);
  await host.stop();
});

test('changed surface during take explicitly blocks a second capture of another meeting',async t=>{
  const {reader,fixture}=setup(t);
  await reader.poll();
  fixture.key='another';
  assert.deepEqual(await reader.take(),{ok:false,code:'source_changed'});
});
test('unavailable display invalidates a prior preview immediately',async t=>{
  const {reader,fixture}=setup(t);
  await reader.poll();
  const item=await reader.take();
  fixture.invalid=true;
  await reader.poll();
  assert.equal(await reader.take(),null);
  assert.equal((await reader.verify(item)).ok,false);
});
test('Windows: parse visible dock rows, reject bad timestamps, limit to last two minutes', {skip:process.platform!=='win32'}, async()=>{
  const {execFileSync}=await import('node:child_process');
  const {fileURLToPath}=await import('node:url');
  const script=fileURLToPath(new URL('../../scripts/FirefliesPassive.ps1',import.meta.url));
  const command=String.raw`
    $ErrorActionPreference='Stop'
    $file=$env:FF_PASSIVE_FIXTURE
    $ast=[Management.Automation.Language.Parser]::ParseFile($file,[ref]$null,[ref]$null)
    $f=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Convert-FfDockRows'},$true)
    . ([scriptblock]::Create($f.Extent.Text))
    Add-Type -AssemblyName UIAutomationTypes
    $script:FfTokCT=[System.Windows.Automation.ControlType]
    function New-FixtureNode($name,$type){@{Cached=@{Name=$name;ControlType=$type}}}
    $list=@(foreach($stamp in @('0:01','2:10','2:30')){
      New-FixtureNode 'Rename Jan' $script:FfTokCT::Button
      New-FixtureNode $stamp $script:FfTokCT::Text
      New-FixtureNode 'fixture' $script:FfTokCT::Text
    })
    $rows=Convert-FfDockRows $list 120
    if($rows.Count -ne 2 -or $rows[0][1] -ne '2:10'){throw 'range'}
    $list[7].Cached.Name='1:00'
    if(Convert-FfDockRows $list 120){throw 'order'}
    $list[7].Cached.Name='invalid'
    if(Convert-FfDockRows $list 120){throw 'stamp'}
    'fixture-ok'
  `;
  const result=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{env:{...process.env,FF_PASSIVE_FIXTURE:script},timeout:20000});
  assert.match(result.toString(),/fixture-ok/);
});

test('warmup does not read anything until first explicit short hint',async t=>{
  const {reader,fixture}=setup(t,true);
  assert.deepEqual(fixture.commands,[]);
  assert.equal(await reader.firstOrCached(AbortSignal.abort()),null);
  assert.deepEqual(fixture.commands,[]);
  const item=await reader.firstOrCached();
  assert.equal(item.text,fixture.text);
  assert.deepEqual(fixture.commands,['poll','take']);
});

test('French translation accepts a complete panel sample only, never a dock preview',async t=>{
  const {reader,fixture}=setup(t);
  await reader.poll();
  assert.equal(await reader.takePanel(),null);
  const panel=setup(t);
  panel.fixture.key='1|2|3|panel';
  await panel.reader.poll();
  assert.equal((await panel.reader.takePanel()).text,panel.fixture.text);
  panel.fixture.stable=false;
  assert.equal(await panel.reader.takePanel(),null);
});

test('passive-only reads verify stability, suppress stalled text and recover on edits',async t=>{
  const {reader,fixture}=setup(t);
  const frame=await reader.fresh();
  assert.equal(frame.passiveMethod,'dock');
  assert.equal(frame.timedRows,undefined);
  assert.deepEqual(fixture.commands,['poll','take']);
  fixture.stable=false;
  assert.equal(await reader.fresh(),null);
  fixture.stable=true;
  for(let i=0;i<12;i++){fixture.time+=5000;await reader.poll()}
  assert.deepEqual(await reader.fresh(),{quiet:true});
  fixture.text='Updated words.';
  assert.equal((await reader.fresh()).text,fixture.text);
});

test('worker recovery reuses identity only with the same explicit meeting and surface',async t=>{
  let time=1000,child,hint='meeting012';
  const reader=createPassiveObserver({now:()=>time,launch:()=>{
    const proc=child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill(){}});
    proc.stdin.on('data',()=>proc.stdout.write(JSON.stringify({ok:true,key:'1|2|3|dock',stable:true,
      sourceId:'42.123',meetingHint:hint,rows:[['Jan','0:05','Synthetic text.']]})+'\n'));
    return proc;
  }});
  t.after(()=>reader.stop());
  const first=await reader.fresh();
  child.emit('close');assert.equal(await reader.fresh(),null);
  time+=2000;assert.equal((await reader.fresh()).sourceId,first.sourceId);
  child.emit('close');hint='meeting345';time+=2000;
  assert.notEqual((await reader.fresh()).sourceId,first.sourceId);
});

test('synchronous launch throw does not wedge polling and recovers cleanly after backoff',async t=>{
  let time=1000,attempts=0;
  const reader=createPassiveObserver({now:()=>time,launch:()=>{
    attempts++;
    if(attempts===1)throw new Error('sync_spawn_failed');
    const proc=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill(){}});
    proc.stdin.on('data',()=>proc.stdout.write(JSON.stringify({ok:true,key:'1|2|3|dock',stable:true,
      sourceId:'42.123',rows:[['Jan','0:05','Recovered after sync spawn error.']]})+'\n'));
    return proc;
  }});
  t.after(()=>reader.stop());
  assert.equal(await reader.fresh(),null);
  assert.equal(attempts,1);
  // Still within 1000ms backoff -> blocked
  time+=500;
  assert.equal(await reader.fresh(),null);
  assert.equal(attempts,1);
  // Backoff elapsed -> polling must NOT be wedged, second attempt succeeds
  time+=600;
  const recovered=await reader.fresh();
  assert.equal(attempts,2);
  assert.equal(recovered?.text,'Recovered after sync spawn error.');
});

test('Manual request joins a pending poll, checking stability before reuse',async t=>{
  const {reader,fixture}=setup(t);
  const poll=reader.poll();
  const result=await reader.firstOrCached();
  await poll;
  assert.equal(result.text,fixture.text);
  assert.deepEqual(fixture.commands,['poll','take']);
});
test('Warm translation samples a panel only, including the first click',async t=>{
  for(const panel of [false,true]){
    const {reader,fixture}=setup(t,true);
    if(panel)fixture.key='1|2|3|panel';
    const result=await reader.takePanel();
    assert.equal(result?.text,panel?fixture.text:undefined);
    assert.deepEqual(fixture.commands,panel?['poll','take']:['poll']);
  }
});
test('Joining a stalled read is bounded and abort never takes a sample',async t=>{
  const {reader,fixture}=setup(t);
  fixture.hang=true;
  const poll=reader.poll();
  const ctl=new AbortController();
  const waiting=reader.firstOrCached(ctl.signal);
  ctl.abort();
  assert.equal(await waiting,null);
  assert.equal(await reader.takePanel(),null);
  assert.deepEqual(fixture.commands,['poll']);
  reader.stop();
  await poll;
});
test('Stopping a poll invalidates the waiting manual operation',async t=>{
  const {reader,fixture}=setup(t);
  const poll=reader.poll();
  const waiting=reader.firstOrCached();
  reader.stop();
  await poll;
  assert.equal(await waiting,null);
  assert.deepEqual(fixture.commands,['poll']);
});

test('Manual short hint has priority over background refresh sharing the same poll',async t=>{
  const {reader,fixture}=setup(t);
  const background=reader.fresh();
  const manual=reader.firstOrCached();
  assert.equal(await background,null);
  assert.equal((await manual).text,fixture.text);
  assert.deepEqual(fixture.commands,['poll','take']);
});
test('A source change during the joined poll blocks a visible fallback',async t=>{
  const {reader,fixture}=setup(t);
  await reader.poll();
  fixture.key='another|panel';
  const poll=reader.poll();
  const manual=reader.firstOrCached();
  await poll;
  assert.deepEqual(await manual,{ok:false,code:'source_changed'});
  assert.deepEqual(fixture.commands,['poll','poll']);
});

test('Panel delta preserves unchanged rows and replaces corrected text, rejects cross-source suffix',async t=>{
  const {reader,fixture,child}=setup(t);
  child.stdin.removeAllListeners('data');
  const chunks=[
    {panelSeq:1,tokens:['A','Ania','-','0:24','Initial project decision.']},
    {panelSeq:2,baseSeq:1,prefix:4,tokens:['Corrected project decision.']},
    {panelSeq:3,baseSeq:2,prefix:5,tokens:[]},
    {panelSeq:4,baseSeq:3,prefix:4,key:'other|panel',tokens:['Other client.']}
  ];
  child.stdin.on('data',data=>{
    const f={ok:true,stable:true,sourceId:'42.123',key:'test|panel'};
    if(data.toString().trim()==='poll')Object.assign(f,chunks.shift());
    child.stdout.write(JSON.stringify(f)+'\n');
  });
  assert.match((await reader.fresh()).text,/Initial/);
  const updated=await reader.fresh();
  assert.match(updated.text,/Corrected/);
  assert.doesNotMatch(updated.text,/Initial/);
  assert.equal((await reader.fresh()).text,updated.text);
  assert.equal(await reader.fresh(),null);
  assert.equal(await reader.take(),null);
});

test('Observer recovers after worker exit without another click and respects explicit stop',async t=>{
  let child,starts=0;
  const reader=createPassiveObserver({launch:()=>{
    starts++;
    child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill(){}});
    child.stdin.on('data',()=>child.stdout.write(JSON.stringify({ok:true,key:'test|dock',sourceId:'42.1',stable:true,rows:[['Jan','0:05','Synthetic recovery.']]})+'\n'));
    return child;
  }});
  t.after(()=>reader.stop());
  await reader.fresh();
  child.emit('close');
  await new Promise(resolve=>setTimeout(resolve,1300));
  assert.equal(starts,2);
  assert.equal((await reader.take()).text,'Synthetic recovery.');
  child.emit('close');
  reader.stop();
  await new Promise(resolve=>setTimeout(resolve,1150));
  assert.equal(starts,2);
});

test('An idle crash rewarms the passive worker without touching the transcript',async t=>{
  const children=[], commands=[];
  let time=0;
  const reader=createPassiveObserver({now:()=>time,launch:()=>{
    const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill(){}});
    child.stdin.on('data',v=>commands.push(String(v)));
    children.push(child);
    return child;
  }});
  t.after(()=>reader.stop());
  reader.warmUp();
  children[0].emit('close');
  time=1100;
  await new Promise(resolve=>setTimeout(resolve,1150));
  assert.equal(children.length,2);
  assert.deepEqual(commands,[]);
});

for(const reason of ['updating','unavailable','error']){
  test('Transient '+reason+' drops the stale text and resumes only with fresh data',async t=>{
    const {reader,fixture,child}=setup(t);
    await reader.poll();
    const old=await reader.take();
    fixture.invalid=true;fixture.reason=reason;
    await reader.poll();
    assert.equal(await reader.take(),null);
    assert.equal((await reader.verify(old)).ok,false);
    assert.equal(child.killed,undefined);
    fixture.invalid=false;fixture.text='Recovered words.';
    await reader.poll();
    assert.equal((await reader.take()).text,'Recovered words.');
    assert.deepEqual(fixture.events,['ready','unavailable','ready']);
  });
}
test('Temporary surface loss never joins two recordings',async t=>{
  const {reader,fixture,child}=setup(t);
  await reader.poll();
  fixture.invalid=true;fixture.reason='unavailable';
  await reader.poll();
  fixture.invalid=false;fixture.key='other';
  await reader.poll();
  assert.equal(child.killed,true);
  assert.equal(await reader.take(),null);
});
test('Repeated temporary failure recycles the observer and respects cancellation',async t=>{
  const {reader,fixture,child}=setup(t);
  await reader.poll();
  fixture.invalid=true;fixture.reason='error';
  for(let i=0;i<4;i++)await reader.poll();
  assert.equal(child.killed,true);
  assert.equal(fixture.events.at(-1),'recovering');
  reader.stop();
  assert.equal(await reader.take(),null);
});

test('The replacement worker cannot bridge different recordings after four misses',async t=>{
  let time=100, launches=0, unavailable=false;
  const reader=createPassiveObserver({now:()=>time,launch:()=>{
    const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill(){}});
    const key=(++launches)+'|2|3|dock';
    child.stdin.on('data',()=>child.stdout.write(JSON.stringify(unavailable?{ok:false,state:'unavailable'}:{
      ok:true,key,stable:true,sourceId:'42.123',rows:[['Jan','0:05','Synthetic sample.']]
    })+'\n'));
    return child;
  }});
  t.after(()=>reader.stop());
  assert.ok(await reader.fresh());
  unavailable=true;
  for(let i=0;i<4;i++)await reader.poll();
  unavailable=false;time+=1500;
  assert.equal(await reader.fresh(),null);
  assert.equal(launches,2);
});
