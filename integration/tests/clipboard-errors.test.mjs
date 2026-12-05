import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateDesktopCapture} from '../capture/windows-text-reader.mjs';
test('copy and source failures preserve actionable codes and never expose text',()=>{
 for (const code of ['multiple_windows','multiple_controls','copy_unavailable','clipboard_unchanged','clipboard_changed','clipboard_owner_missing','clipboard_owner_mismatch','clipboard_empty','source_changed']) {
  assert.deepEqual(validateDesktopCapture({ok:false,code,clipboardText:'private'}),{ok:false,code});
 }
});
