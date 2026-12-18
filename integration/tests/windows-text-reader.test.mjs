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
    ok:true,sourceId:'5.123.19',text:'Testujemy nową funkcję.\nJaki jest termin?',utteranceCount:2,lastSeconds:10,
    // FF-114: who said what, for automatic suggestions (memory only).
    speakers:[['Speaker 1','Testujemy nową funkcję.'],['Speaker 2','Jaki jest termin?']]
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

test('validateDesktopCapture keeps default 3000 char bound and preserves up to maxChars when requested', () => {
  const tokens = [];
  for (let i = 0; i < 60; i++) {
    const m = String(Math.floor(i / 60)).padStart(2, '0');
    const s = String(i % 60).padStart(2, '0');
    tokens.push('Speaker 1', `${m}:${s}`, 'To jest dluga wypowiedz numer ' + i + ' do zachowania pelnego kontekstu spotkania. '.repeat(2));
  }
  const defRes = validateDesktopCapture({ ok: true, sourceId: '5.1', tokens });
  assert.equal(defRes.ok, true);
  assert.ok(defRes.text.length <= 3000);

  const extRes = validateDesktopCapture({ ok: true, sourceId: '5.1', tokens }, { maxChars: 12000 });
  assert.equal(extRes.ok, true);
  assert.ok(extRes.text.length > 3000 && extRes.text.length <= 12000);
});
