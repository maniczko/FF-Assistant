// FF-214 acceptance: profile attribution, retry without a second report, batch queue after restart.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CoachOrchestrator, inferProfileFromMetadata } from '../coach/coach-orchestrator.mjs';
import { createCoachApiHandler } from '../coach/explorer-coach-routes.mjs';
import { CoachProfileVault } from '../coach/profile-vault.mjs';
import { readCoachBudgetConfig, CoachBudgetGuard } from '../coach/coach-budget-guard.mjs';

// [title, file name, attendees, expected profile; null = the user has to choose]
const SCENARIOS = [
  ['OneDynamics steering committee', '', [], 'onedynamics'],
  ['One Dynamics weekly', '', [], 'onedynamics'],
  ['1D: review', '', [], 'onedynamics'],
  ['', 'onedynamics_sync.wav', [], 'onedynamics'],
  ['Planning', '', ['anna@onedynamics.pl'], 'onedynamics'],
  ['Alfavox status', '', [], 'alfavox'],
  ['catchup', '', ['jan@alfavox.pl'], 'alfavox'],
  ['', 'ALFAVOX-2026-12-01.mp3', [], 'alfavox'],
  ['Prywatne notatki', '', [], 'prywatne'],
  ['Private coaching', '', [], 'prywatne'],
  ['', 'trening-wymowy.wav', [], 'prywatne'],
  ['Voice diary', '', [], 'prywatne'],
  ['Weekly catchup', '', [], null],
  ['Alfavox and OneDynamics joint call', '', [], null],
  ['Private coaching', 'a1d3f9.mp3', [], 'prywatne'],
  ['', 'recording-7f1de2.wav', [], null],
  ['Sprint 31dni', '', [], null],
  ['Nieprywatne notatki', '', [], null],
  ['Alfavox sync, prywatne', '', [], null],
  ['', 'Nagranie (3).m4a', ['ktos@example.com'], null]
];

test('FF-214: 20 attribution scenarios give no wrong profile', () => {
  assert.equal(SCENARIOS.length, 20);
  for (const [title, fileName, attendees, expected] of SCENARIOS) {
    const res = inferProfileFromMetadata({ title, fileName, attendees });
    assert.equal(res.profileId, expected, `${title} | ${fileName} | ${attendees}`);
    assert.equal(res.ambiguous, expected === null);
  }
});

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-214-'));
  const config = readCoachBudgetConfig(path.resolve('config/coach-budget-2026-12-13.json'), { today: '2026-12-13' });
  const budgetGuard = new CoachBudgetGuard({ config, ledgerPath: path.join(dir, 'ledger.json'), nowFn: () => new Date('2026-12-13T14:00:00Z') });
  const vault = new CoachProfileVault({ rootDir: path.join(dir, 'vault'), masterSecret: 'test-214-secret-key-0123456789' });
  const make = (extra = {}) => new CoachOrchestrator({ budgetGuard, vault, stateDir: path.join(dir, 'jobs'), ...extra });
  const reports = () => vault.listProfileRecordIds({ profileId: 'onedynamics' }).length;
  return { dir, budgetGuard, vault, make, reports };
}

function writeWav(file) {
  const pcm = Buffer.alloc(32000);
  for (let i = 0; i < 16000; i += 1) pcm.writeInt16LE(Math.round(5000 * Math.sin(2 * Math.PI * 200 * (i / 16000))), i * 2);
  const hdr = Buffer.alloc(44);
  hdr.write('RIFF', 0); hdr.writeUInt32LE(36 + pcm.length, 4); hdr.write('WAVEfmt ', 8); hdr.writeUInt32LE(16, 16);
  hdr.writeUInt16LE(1, 20); hdr.writeUInt16LE(1, 22); hdr.writeUInt32LE(16000, 24); hdr.writeUInt32LE(32000, 28);
  hdr.writeUInt16LE(2, 32); hdr.writeUInt16LE(16, 34); hdr.write('data', 36); hdr.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(file, Buffer.concat([hdr, pcm]));
}

const consent = { recordingConsent: true, cloudAiAuthorized: true };
const transcript = 'Iwo 00:05: Potwierdzam termin wdrozenia na piatek.';

test('FF-214: retrying the same local analysis keeps one report', async () => {
  const { budgetGuard, vault, make, reports } = setup();
  const handle = createCoachApiHandler({ vault, budgetGuard, orchestrator: make() });
  const args = { action: 'analyze_local_file', profileId: 'onedynamics', transcriptText: transcript, mode: 'text_only', ...consent };
  assert.equal((await handle(args)).result.status, 'completed');
  assert.equal((await handle(args)).result.status, 'completed');
  assert.equal(reports(), 1);
  await handle({ ...args, transcriptText: 'Iwo 00:09: Inne spotkanie.' });
  assert.equal(reports(), 2);
});

test('FF-214: a queued batch job is finished once by a new orchestrator after restart', async () => {
  const { make, reports, dir } = setup();
  const audioFilePath = path.join(dir, 'meeting.wav');
  writeWav(audioFilePath);
  const provider = {
    providerName: 'fake_batch',
    analyzeAudioClip: async () => ({ queued: true, batchId: 'batch-214', batchStatus: 'validating' }),
    fetchBatchResult: async () => ({ completed: true, rawReport: {}, usage: null })
  };
  const run = { meetingId: 'mtg-batch', explicitProfile: 'onedynamics', transcriptText: transcript, audioFilePath, ...consent };
  const queued = await make({ audioProvider: provider }).runPipeline(run);
  assert.equal(queued.status, 'queued_batch');
  assert.equal(reports(), 0);

  const restarted = make({ audioProvider: provider });
  assert.deepEqual(restarted.listQueuedBatchJobs().map(j => j.jobId), [queued.jobId]);
  assert.equal((await restarted.pollBatchJob({ jobId: queued.jobId })).status, 'completed');
  assert.equal((await restarted.pollBatchJob({ jobId: queued.jobId })).status, 'completed');
  assert.deepEqual(restarted.listQueuedBatchJobs(), []);
  assert.equal(reports(), 1);
});
