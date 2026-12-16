import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
test('Windows delta review is local, read-only and refuses ambiguous sources', { skip:process.platform !== 'win32' }, () => {
  const result=spawnSync('powershell.exe',['-STA','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File','ci/test-delta-review.ps1'],{encoding:'utf8',timeout:20000});
  assert.equal(result.status,0,result.stderr); assert.match(result.stdout,/PASS: delta review/);
});
