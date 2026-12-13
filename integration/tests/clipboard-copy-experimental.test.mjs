import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateDesktopCapture,createWindowsTextReader} from '../capture/windows-text-reader.mjs';
test('clipboard context includes newest text and is bounded',()=>{
 const input='Starszy tekst. '.repeat(400)+'Najswiezsze pytanie?';
 const x=validateDesktopCapture({ok:true,sourceId:'1.2',clipboardText:input});
 assert.equal(x.ok,true);assert.ok(x.text.length<=3000);assert.ok(x.text.endsWith('Najswiezsze pytanie?'));
});
test('empty malformed and unconfirmed clipboard results rejected',()=>{
 for(const input of ['', '   ', 'abc\0def']) assert.deepEqual(validateDesktopCapture({ok:true,sourceId:'1.2',clipboardText:input}),{ok:false,code:'source_unconfirmed'});
 assert.deepEqual(validateDesktopCapture({ok:false,code:'source_unconfirmed',clipboardText:'old'}),{ok:false,code:'source_unconfirmed'});
});

