import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createWindowsTextReader,validateDesktopCapture} from '../capture/windows-text-reader.mjs';

const response={ok:true,sourceId:'5.123.19',rows:[
  ['Speaker 1','·','00:08','Testujemy nową funkcję.'],
  ['Speaker 2','00:10','Jaki jest termin?']
]};

test('read only utterances from ordered rows, including an older row', () => {
  assert.deepEqual(validateDesktopCapture(response),{
    ok:true,sourceId:'5.123.19',text:'Testujemy nową funkcję.\nJaki jest termin?',utteranceCount:2,lastSeconds:10
  });
  for (const rows of [
    [['Speaker 1','00:08','Pierwsza wypowiedź'],['Speaker 2','00:04','Niepoprawna kolejność']],
    [['Speaker 1','00:08','Transcript']],
    [['Speaker 1','Bez czasu','Nieprawidłowa struktura']]
  ]) assert.deepEqual(validateDesktopCapture({...response,rows}),{ok:false,code:'source_unconfirmed'});
});

test('clipboard reader verifies a cached recording without requesting a copy', async () => {
  const reader = createWindowsTextReader({spawnReader:() => spawn(process.execPath, ['-e',
    'process.stdin.on("data",cmd=>console.log(JSON.stringify({ok:true,verifiedSourceId:String(cmd).trim()==="verify"?"5.123.19":null})))'
  ], {stdio:['pipe','pipe','ignore']})});
  try {
    assert.deepEqual(await reader.verifyForReuse({sourceId:'5.123.19'}), {ok:true});
    assert.deepEqual(await reader.verifyForReuse({sourceId:'5.123.20'}), {ok:false,code:'source_changed'});
    assert.deepEqual(await reader.verifyForReuse({}), {ok:false,code:'source_unconfirmed'});
  } finally { reader.stop(); }
});

test('a blocked reader is terminated and a later operation can start again', {timeout:10000}, async () => {
  let starts=0;
  let blocked;
  const reader=createWindowsTextReader({timeoutMs:2000,spawnReader:()=>{
    const program=++starts===1
      ? 'process.stdin.resume()'
      : 'process.stdin.on("data",()=>console.log(process.argv[1]))';
    const child=spawn(process.execPath,['-e',program,JSON.stringify(response)],{stdio:['pipe','pipe','ignore']});
    if(starts===1) blocked=child;
    return child;
  }});
  try {
    assert.equal((await reader.capture()).code,'capture_timeout');
    assert.equal(blocked.killed,true);
    assert.equal((await reader.capture()).ok,true);
    assert.equal((await reader.capture()).ok,true);
    assert.equal(starts,2);
  } finally {reader.stop();}
});
