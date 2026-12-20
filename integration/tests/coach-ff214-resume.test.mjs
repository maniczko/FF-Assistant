// FF-214: analyses cut off by a restart are kept and resumed once; paid ones wait for the user.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CoachOrchestrator } from '../coach/coach-orchestrator.mjs';
import { createCoachApiHandler } from '../coach/explorer-coach-routes.mjs';
import { CoachProfileVault } from '../coach/profile-vault.mjs';
import { readCoachBudgetConfig, CoachBudgetGuard } from '../coach/coach-budget-guard.mjs';
import { MockOfflineProvider } from '../coach/speech-analysis-provider.mjs';

const hang = () => new Promise(() => {});
const transcript = 'Iwo 00:05: Potwierdzam termin wdrozenia na piatek.';
const run = { meetingId: 'mtg-cut', explicitProfile: 'onedynamics', recordingConsent: true, cloudAiAuthorized: true, transcriptText: transcript, mode: 'text_only' };

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-214r-'));
  const config = readCoachBudgetConfig(path.resolve('config/coach-budget-2026-12-13.json'), { today: '2026-12-13' });
  const budgetGuard = new CoachBudgetGuard({ config, ledgerPath: path.join(dir, 'ledger.json'), nowFn: () => new Date('2026-12-13T14:00:00Z') });
  const vault = new CoachProfileVault({ rootDir: path.join(dir, 'vault'), masterSecret: 'test-214r-secret-key-0123456789' });
  const make = provider => new CoachOrchestrator({ budgetGuard, vault, stateDir: path.join(dir, 'jobs'), ...(provider ? { provider } : {}) });
  const count = kind => vault.listProfileRecordIds({ profileId: 'onedynamics', kind }).length;
  return { dir, budgetGuard, vault, make, count };
}

// The "crash": a run whose provider never answers, then a new orchestrator over the same folders.
async function cutOff(make, provider) {
  void make(provider).runPipeline(run);
  await new Promise(resolve => setImmediate(resolve));
}

const stuckOffline = () => Object.assign(new MockOfflineProvider(), { analyze: hang });

test('FF-214: a finished, failed or blocked run leaves nothing to resume', async () => {
  const { make, count } = setup();
  const ok = make();
  assert.equal((await ok.runPipeline(run)).status, 'completed');
  const failing = make(Object.assign(new MockOfflineProvider(), { analyze: async () => { throw Error('boom'); } }));
  await assert.rejects(() => failing.runPipeline({ ...run, meetingId: 'mtg-fail' }), /boom/);
  await ok.runPipeline({ ...run, meetingId: 'mtg-consent', cloudAiAuthorized: false, recordingConsent: false });
  assert.deepEqual(ok.listInterruptedJobs(), []);
  assert.equal(count('jobs'), 0);
});

test('FF-214: the whole offline queue resumes after a restart, one report each', async () => {
  const { dir, make, count } = setup();
  for (const meetingId of ['a', 'b', 'c']) {
    void make(stuckOffline()).runPipeline({ ...run, meetingId });
  }
  await new Promise(resolve => setImmediate(resolve));
  const restarted = make();
  assert.equal(restarted.listInterruptedJobs().length, 3);
  for (const f of fs.readdirSync(path.join(dir, 'jobs'))) {
    assert.ok(!fs.readFileSync(path.join(dir, 'jobs', f), 'utf8').includes('Potwierdzam'), 'no transcript in plain state files');
  }
  const res = await restarted.resumeInterruptedJobs();
  assert.equal(res.resumed.length, 3);
  assert.deepEqual(restarted.listInterruptedJobs(), []);
  assert.equal(count('reports'), 3);
  assert.equal(count('jobs'), 0);
});

test('FF-214: a paid run waits for the user after a restart, then runs once', async () => {
  const { budgetGuard, vault, make, count } = setup();
  await cutOff(make, { providerName: 'fake_paid', analyze: hang });
  let calls = 0;
  const restarted = make({ providerName: 'fake_paid', analyze: async () => { calls += 1; return { rawReport: {}, usage: null }; } });
  assert.deepEqual((await restarted.resumeInterruptedJobs()).resumed, []);
  assert.equal(calls, 0);

  const handle = createCoachApiHandler({ vault, budgetGuard, orchestrator: restarted });
  const [job] = restarted.listInterruptedJobs();
  assert.equal(job.paid, true);
  const res = await handle({ action: 'resume_coach_job', profileId: 'onedynamics', jobId: job.jobId });
  assert.equal(res.result.status, 'completed');
  assert.equal(calls, 1);
  assert.equal(count('reports'), 1);
  assert.deepEqual(restarted.listInterruptedJobs(), []);
});

test('FF-214: a discarded job is gone together with its transcript', async () => {
  const { make, count } = setup();
  await cutOff(make, stuckOffline());
  const restarted = make();
  const [job] = restarted.listInterruptedJobs();
  restarted.discardJob({ jobId: job.jobId });
  assert.deepEqual(restarted.listInterruptedJobs(), []);
  assert.equal(count('jobs'), 0);
});
