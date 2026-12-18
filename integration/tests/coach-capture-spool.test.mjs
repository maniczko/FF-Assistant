import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { CoachProfileVault } from '../coach/profile-vault.mjs';
import {
  createCoachApiHandler,
  findInterruptedSpools,
  readCaptureSpoolStatus
} from '../coach/explorer-coach-routes.mjs';

function writeManifest(dir, manifest) {
  fs.mkdirSync(dir, { recursive: true });
  // PowerShell writes single-element arrays as scalars in some paths; the reader must cope with both.
  fs.writeFileSync(path.join(dir, 'spool.json'), JSON.stringify(manifest), 'utf8');
}

test('FF-212: readCaptureSpoolStatus exposes segments, silence and device loss for the UI indicator', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-spool-status-'));
  writeManifest(dir, {
    status: 'recording', pid: process.pid, segments: 'seg-0001.bin', silent: true, deviceLost: false,
    events: { t: '2026-12-15T10:00:00Z', type: 'silence_started', detail: 'possible_mute' }
  });
  const st = readCaptureSpoolStatus(dir);
  assert.equal(st.segments, 1);
  assert.equal(st.silent, true);
  assert.equal(st.deviceLost, false);
  assert.equal(st.lastEvent.type, 'silence_started');
  assert.equal(readCaptureSpoolStatus(path.join(dir, 'missing')), null);
  assert.equal(readCaptureSpoolStatus(null), null);
});

test('FF-212: only spools of dead capture processes are treated as interrupted', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-spool-root-'));
  writeManifest(path.join(root, 'dead'), { status: 'recording', pid: 111 });
  writeManifest(path.join(root, 'alive'), { status: 'recording', pid: 222 });
  writeManifest(path.join(root, 'done'), { status: 'completed', pid: 111 });
  fs.mkdirSync(path.join(root, 'garbage'));
  fs.writeFileSync(path.join(root, 'garbage', 'spool.json'), '{not json', 'utf8');
  const found = findInterruptedSpools(root, { isAlive: pid => pid === 222 });
  assert.deepEqual(found.map(f => path.basename(f.spoolDir)), ['dead']);
  assert.deepEqual(findInterruptedSpools(path.join(root, 'nope')), []);
});

test('FF-212: coach handler recovers interrupted spools on start and passes the spool to capture', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-spool-handler-'));
  const spoolRoot = path.join(dir, 'spool');
  writeManifest(path.join(spoolRoot, 'training-prywatne-old'), { status: 'recording', pid: 2147483000, profileId: 'prywatne' });
  const recovered = [];
  const vault = new CoachProfileVault({ rootDir: path.join(dir, 'vault'), masterSecret: 'secret-ff212-spool-0123456789' });
  let captureArgs = null;
  const handler = createCoachApiHandler({
    vault,
    recordingsDir: path.join(dir, 'rec'),
    spoolRoot,
    autoRecoverSpools: true,
    recoverSpoolFn: async ({ spoolDir }) => {
      recovered.push(spoolDir);
      writeManifest(spoolDir, { status: 'recovered', pid: 2147483000 }); // as the PowerShell recovery does
      return { ok: true, outputPath: path.join(dir, 'rec', 'recovered.wav'), profileId: 'prywatne', startedAtUtc: '2026-12-15T09:00:00Z' };
    },
    captureStartFn: (args) => {
      captureArgs = args;
      writeManifest(args.spoolDir, { status: 'recording', pid: process.pid, segments: ['seg-0001.bin', 'seg-0002.bin'], deviceLost: true, silent: false });
      return { pid: 4242, wavPath: args.wavPath, stop: async () => ({ wavPath: args.wavPath, exists: false }) };
    }
  });

  const idle = await handler({ action: 'get_recording_status' });
  assert.equal(recovered.length, 1);
  assert.equal(idle.recording, false);
  assert.equal(idle.recoveredRecordings[0].outputPath, path.join(dir, 'rec', 'recovered.wav'));
  assert.equal(idle.lastTrainingWavPath, path.join(dir, 'rec', 'recovered.wav'), 'recovered take is usable for A/B');

  const started = await handler({ action: 'stream_deck', streamDeckAction: 'start_training', profileId: 'prywatne', recordingConsent: true });
  assert.equal(started.ok, true);
  assert.ok(captureArgs.spoolDir.startsWith(spoolRoot), 'spool lives under the configured spool root');

  const live = await handler({ action: 'get_recording_status' });
  assert.equal(live.recording, true);
  assert.equal(live.spool.segments, 2);
  assert.equal(live.spool.deviceLost, true);

  const again = await handler({ action: 'recover_interrupted_recordings' });
  assert.equal(again.ok, true);
  assert.equal(recovered.length, 1, 'the live spool of the running capture is not recovered');
});

test('FF-212: recovery is off unless the host opts in (tests never touch the real user spool)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-spool-off-'));
  const spoolRoot = path.join(dir, 'spool');
  writeManifest(path.join(spoolRoot, 'x'), { status: 'recording', pid: 2147483000 });
  let calls = 0;
  const handler = createCoachApiHandler({
    vault: new CoachProfileVault({ rootDir: path.join(dir, 'vault'), masterSecret: 'secret-ff212-spool-0123456789' }),
    spoolRoot,
    recoverSpoolFn: async () => { calls++; return { ok: false }; }
  });
  const st = await handler({ action: 'get_recording_status' });
  assert.equal(calls, 0);
  assert.deepEqual(st.recoveredRecordings, []);
});

test('FF-212: PowerShell spool self-test (DPAPI segments + crash recovery) passes', { skip: process.platform !== 'win32' }, () => {
  const script = path.resolve('scripts/Start-WasapiCoachCapture.ps1');
  const res = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-SelfTestSpool', '-Json'], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout.trim());
  assert.equal(out.ok, true);
  assert.equal(out.segments, 3);
});
