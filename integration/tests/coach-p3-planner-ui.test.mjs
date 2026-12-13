import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { CoachProfileVault } from '../coach/profile-vault.mjs';
import {
  applySm2Step,
  summarizeProfileProgress,
  TrainingPlanner
} from '../coach/training-planner.mjs';
import { CoachNotionSyncService } from '../coach/notion-coach-sync.mjs';
import {
  createCoachApiHandler,
  COACH_UI_VIEWS,
  STREAM_DECK_ACTIONS
} from '../coach/explorer-coach-routes.mjs';
import { readCoachBudgetConfig, CoachBudgetGuard } from '../coach/coach-budget-guard.mjs';
import { buildLocalCoachDraft } from '../coach/coach-report-engine.mjs';
import { serveCalendar } from '../calendar/server.mjs';

const CONFIG_PATH = path.resolve('config/coach-budget-2026-12-13.json');

test('FF-218 / FF-219: SM-2 algorithm scales intervals cleanly, Progress Tracker isolates profiles, & drill timebox respects 15m', () => {
  const now = new Date('2026-12-13T09:00:00Z');
  let card = { cardId: 'c1', repetitions: 0, intervalDays: 0, easeFactor: 2.5 };
  card = applySm2Step(card, 5, now);
  assert.equal(card.intervalDays, 1);
  card = applySm2Step(card, 4, new Date('2026-12-14T09:00:00Z'));
  assert.equal(card.intervalDays, 6);
  card = applySm2Step(card, 5, new Date('2026-12-20T09:00:00Z'));
  assert.equal(card.intervalDays, 16); // round(6 * 2.6) = 16
  // Lapsed card resets to 1 day interval
  card = applySm2Step(card, 2, new Date('2027-01-05T09:00:00Z'));
  assert.equal(card.intervalDays, 1);
  assert.equal(card.repetitions, 0);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-p3-'));
  const vault = new CoachProfileVault({ rootDir: dir, masterSecret: 'secret-p3-key-0123456789' });
  const planner = new TrainingPlanner({ vault, nowFn: () => now });

  const rep1 = buildLocalCoachDraft({
    meetingId: 'mtg-1',
    profileId: 'onedynamics',
    mode: 'audio_plus_transcript',
    transcriptText: 'Iwo 00:05: Actually I am working on this since 3 weeks and recommend BLUF.',
    hasAudio: true,
    rawAiReport: {
      executiveCoach: { overallScore: 3.5, rewrites: [{ originalUtterance: 'Actually I am working on this since 3 weeks and recommend BLUF.', improvedExecutiveVersion: 'BLUF: Delivery in week 3.', framework: 'BLUF' }] },
      meetingPerformanceCoach: { overallScore: 3.6, estimatedWasteMinutes: 15 },
      postMeetingSummary: { topImprovements: ['BLUF'], topActions: ['Start with decision'], nextDayDrill: 'BLUF drill' }
    }
  });
  const rep2 = buildLocalCoachDraft({
    meetingId: 'mtg-2',
    profileId: 'onedynamics',
    mode: 'audio_plus_transcript',
    transcriptText: 'Iwo 00:05: Recommendation: confirm budget today.',
    hasAudio: true,
    rawAiReport: {
      executiveCoach: { overallScore: 4.3 },
      meetingPerformanceCoach: { overallScore: 4.4, estimatedWasteMinutes: 0 },
      postMeetingSummary: { topImprovements: ['BLUF'], topActions: ['Track deadlines'], nextDayDrill: '30s crisp ask' }
    }
  });

  vault.saveEncryptedRecord({ profileId: 'onedynamics', recordId: rep1.reportId, payload: { report: rep1 } });
  vault.saveEncryptedRecord({ profileId: 'onedynamics', recordId: rep2.reportId, payload: { report: rep2 } });

  const ing1 = planner.ingestReport({ profileId: 'onedynamics', report: rep1 });
  assert.ok(ing1.addedCount >= 2);
  const due = planner.getDueDailyPlan({ profileId: 'onedynamics', maxMinutes: 15 });
  assert.ok(due.selectedMinutes <= 15);
  assert.ok(due.exercises.length >= 1);

  const reviewed = planner.recordReview({ profileId: 'onedynamics', cardId: due.exercises[0].cardId, quality: 5 });
  assert.equal(reviewed.intervalDays, 1);

  const progressOd = summarizeProfileProgress({ vault, profileId: 'onedynamics', now });
  const progressPriv = summarizeProfileProgress({ vault, profileId: 'prywatne', now });
  assert.equal(progressOd.reportsAnalyzed, 2);
  assert.equal(progressOd.executiveTrendDelta, 0.8);
  assert.equal(progressOd.estimatedTotalWasteCostPln, 35); // 15 min @ 140 PLN/h = 35 PLN
  assert.equal(progressPriv.reportsAnalyzed, 0);
});

test('FF-221: Notion sync requires explicit preview confirmation, strips raw transcript, and isolates client targets', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-notion-'));
  const vault = new CoachProfileVault({ rootDir: dir, masterSecret: 'secret-notion-key-0123456789' });
  const syncSvc = new CoachNotionSyncService({
    vault,
    allowedTargetsByProfile: { onedynamics: '11111111111111111111111111111111' }
  });

  const rep = buildLocalCoachDraft({
    meetingId: 'mtg-n1',
    profileId: 'onedynamics',
    transcriptText: 'Iwo 00:05: SECRET_RAW_TRANSCRIPT_DO_NOT_SYNC_12345',
    rawAiReport: {
      executiveCoach: { overallScore: 4.1 },
      postMeetingSummary: { topActions: ['Confirm scope'], nextDayDrill: 'Daily BLUF' }
    }
  });

  // Unconfirmed write rejected
  const unconfirmed = await syncSvc.commitConfirmedSummary({
    profileId: 'onedynamics',
    report: rep,
    target: { id: '11111111111111111111111111111111', kind: 'page' },
    demo: true,
    userConfirmedPreview: false,
    recordingConsent: true,
    cloudAiAuthorized: true
  });
  assert.equal(unconfirmed.ok, false);
  assert.equal(unconfirmed.code, 'user_preview_confirmation_required');

  // Foreign target rejected
  const wrongTarget = await syncSvc.commitConfirmedSummary({
    profileId: 'onedynamics',
    report: rep,
    target: { id: '22222222222222222222222222222222', kind: 'page' },
    demo: true,
    userConfirmedPreview: true,
    recordingConsent: true,
    cloudAiAuthorized: true
  });
  assert.equal(wrongTarget.ok, false);
  assert.equal(wrongTarget.code, 'target_outside_profile_allowlist');

  // Approved sanitized summary preview commits cleanly in demo mode without raw transcript
  const prep = syncSvc.prepareSyncPreview({
    profileId: 'onedynamics',
    report: rep,
    target: { id: '11111111111111111111111111111111', kind: 'page' }
  });
  assert.ok(!prep.preview.previewMarkdown.includes('SECRET_RAW_TRANSCRIPT_DO_NOT_SYNC_12345'));

  const committed = await syncSvc.commitConfirmedSummary({
    profileId: 'onedynamics',
    report: rep,
    target: { id: '11111111111111111111111111111111', kind: 'page' },
    demo: true,
    userConfirmedPreview: true,
    recordingConsent: true,
    cloudAiAuthorized: true
  });
  assert.equal(committed.ok, true);
  assert.equal(committed.demo, true);
});

test('FF-220 / FF-224: Coach UI 11 views, 6 Stream Deck commands, and /coach Explorer endpoint work over HTTP loopback', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-srv-'));
  const vault = new CoachProfileVault({ rootDir: dir, masterSecret: 'secret-srv-key-0123456789' });
  const config = readCoachBudgetConfig(CONFIG_PATH, { today: '2026-12-13' });
  const guard = new CoachBudgetGuard({ config, ledgerPath: path.join(dir, 'ledger.json') });
  const planner = new TrainingPlanner({ vault });
  const coachHandler = createCoachApiHandler({ vault, budgetGuard: guard, trainingPlanner: planner });

  assert.equal(COACH_UI_VIEWS.length, 11);
  assert.equal(STREAM_DECK_ACTIONS.length, 6);

  const mockArchive = {
    status: () => ({ ready: true }),
    entries: () => [],
    getPrefs: async () => ({})
  };
  const { server, url } = await serveCalendar(mockArchive, {}, { coachHandler });
  const parsedUrl = new URL(url);
  const sessionToken = parsedUrl.hash.slice(1);
  const origin = `${parsedUrl.protocol}//${parsedUrl.host}`;

  const postCoach = payload => new Promise((resolve, reject) => {
    const req = http.request(`${origin}/coach`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: origin,
        'x-ff-calendar': sessionToken
      }
    }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(body) }));
    });
    req.on('error', reject);
    req.write(JSON.stringify(payload));
    req.end();
  });

  try {
    const viewsRes = await postCoach({ action: 'list_views' });
    assert.equal(viewsRes.status, 200);
    assert.equal(viewsRes.json.views.length, 11);
    assert.equal(viewsRes.json.streamDeckActions.length, 6);

    const sdRes = await postCoach({ action: 'stream_deck', streamDeckAction: 'start_daily_drill', profileId: 'prywatne' });
    assert.equal(sdRes.status, 200);
    assert.equal(sdRes.json.routedView, 'training_center');

    const walletRes = await postCoach({ action: 'get_wallet' });
    assert.equal(walletRes.status, 200);
    assert.equal(walletRes.json.wallet.hardFloorReserveUsd, 2.5);

    const estRes = await postCoach({
      action: 'estimate_cost',
      profileId: 'prywatne',
      audioMinutes: 10,
      speechRatio: 0.35,
      textInputTokens: 1500
    });
    assert.equal(estRes.status, 200);
    assert.ok(estRes.json.estimate.batchWithVadUsd < estRes.json.estimate.fullSyncUsd);

    const viewRes = await postCoach({ action: 'get_view_data', view: 'api_usage', profileId: 'prywatne' });
    assert.equal(viewRes.status, 200);
    assert.ok(viewRes.json.pricingCatalog['gpt-6.3-astra']);
    assert.ok(Array.isArray(viewRes.json.reportsIndex));
  } finally {
    await new Promise(ok => server.close(ok));
  }
});
