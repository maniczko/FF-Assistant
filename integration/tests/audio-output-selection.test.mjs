import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolveAudioOutput, createAudioOutputSelector, normalizeWindowsAudioOutputs } from '../live/audio-output-selection.mjs';

const output = (id, name = id) => ({ id, name });
test('requires explicit selection and never falls back to default after disconnection', () => {
  const devices = [output('speaker'), output('headphones')];
  assert.equal(resolveAudioOutput(devices, null).code, 'output_not_selected');
  assert.equal(resolveAudioOutput(devices, 'headphones').output.id, 'headphones');
  assert.equal(resolveAudioOutput([output('speaker')], 'headphones').code, 'output_disconnected');
  assert.equal(resolveAudioOutput([output('speaker'), output('speaker')], 'speaker').code, 'output_ambiguous');
});

test('a new selector reads injected stored selection and fails closed on unplug', async () => {
  let saved = null, devices = [output('headphones'), output('speakers')], writes = 0;
  const deps = { list:async()=>devices, read:async()=>saved, write:async id=>{ writes++; saved=id; } };
  const first = createAudioOutputSelector(deps);
  assert.equal((await first.resolve()).code,'output_not_selected');
  assert.equal((await first.select('missing')).code,'output_disconnected'); assert.equal(writes,0);
  assert.equal((await first.select('headphones')).ok,true); assert.equal(writes,1);
  const restarted = createAudioOutputSelector(deps);
  assert.equal((await restarted.resolve()).output.id,'headphones');
  devices = [output('speakers')];
  assert.equal((await restarted.resolve()).code,'output_disconnected'); assert.equal(saved,'headphones');
});

test('broken storage or discovery returns a sanitized error', async () => {
  const selector = createAudioOutputSelector({list:async()=>{throw Error('sensitive device name');}, read:async()=>null, write:async()=>{}});
  assert.deepEqual(await selector.resolve(),{ok:false,code:'outputs_unavailable'});
});

test('Windows probe output maps to selectable devices and rejects malformed entries', () => {
  const devices = normalizeWindowsAudioOutputs([{ Id:'device-1', Name:'Headphones', IsDefault:true }]);
  assert.equal(resolveAudioOutput(devices, 'device-1').ok,true);
  assert.throws(()=>normalizeWindowsAudioOutputs([{ Id:'x', Name:'Headphones', IsDefault:true }, { Id:'x', Name:'Other', IsDefault:false }]),/invalid_audio_outputs/);
  assert.throws(()=>normalizeWindowsAudioOutputs([{ Id:'x', Name:'bad\0name', IsDefault:false }]),/invalid_audio_outputs/);
});

test('Windows probe emits a JSON array with unique output identifiers without playing audio', { skip:process.platform !== 'win32' }, () => {
  const result = spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File','scripts/Get-FfAudioOutputs.ps1','-Json'],{encoding:'utf8',timeout:20000});
  assert.equal(result.status,0, result.stderr);
  const devices = JSON.parse(result.stdout.replace(/^\uFEFF/,''));
  assert.ok(Array.isArray(devices));
  assert.equal(new Set(devices.map(x=>x.Id)).size,devices.length);
  for (const device of devices) {
    assert.equal(typeof device.Id,'string'); assert.ok(device.Id.length > 0);
    assert.equal(typeof device.Name,'string'); assert.equal(typeof device.IsDefault,'boolean');
  }
  assert.ok(devices.filter(d=>d.IsDefault).length <= 1);
  const normalized = normalizeWindowsAudioOutputs(devices);
  if (normalized.length && normalized[0].name) assert.equal(resolveAudioOutput(normalized, normalized[0].id).ok,true);
});
