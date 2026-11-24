import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const cli = fileURLToPath(new URL('../src/live.js', import.meta.url));

test('live client refuses to start without explicit consent', () => {
  const r = spawnSync(process.execPath, [cli], {encoding:'utf8', timeout:3000,
    env:{...process.env,FIREFLIES_API_KEY:'SECRET_TEST_TOKEN',FIREFLIES_TRANSCRIPT_ID:'m'}});
  assert.equal(r.status,2);
  assert.match(r.stderr,/--consent/);
  assert(!r.stderr.includes('SECRET_TEST_TOKEN'));
});
test('live client refuses missing credentials and never displays token', () => {
  const r = spawnSync(process.execPath, [cli,'--consent'], {encoding:'utf8', timeout:3000,
    env:{...process.env, FIREFLIES_API_KEY:'', FIREFLIES_TRANSCRIPT_ID:''}});
  assert.equal(r.status,2);
  assert.match(r.stderr,/Brakuje/);
});
