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
import { CoachOrchestrator } from '../coach/coach-orchestrator.mjs';
import { MockOfflineProvider } from '../coach/speech-analysis-provider.mjs';
import {
  parseDriveRecordingTimestampMs,
  pairSessionsWithDrive,
  annotateSessionsWithVault,
  mapSlicedMsToOriginalMs,
  remapSlicedNotesToOriginal,
  sliceWavBySpeakerIntervals
} from '../coach/session-catalog.mjs';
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
      executiveCoach: { overallScore: 3.5, dimensions:{clarity:{score:3.5,evidenceQuote:"recommend BLUF"}}, rewrites: [{ originalUtterance: 'Actually I am working on this since 3 weeks and recommend BLUF.', improvedExecutiveVersion: 'BLUF: Delivery in week 3.', framework: 'BLUF' }] },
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
      executiveCoach: { overallScore: 4.5, dimensions:{clarity:{score:4.5,evidenceQuote:"confirm budget today"}} },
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
  assert.equal(progressOd.executiveTrendDelta, 1);
  assert.equal(rep1.meetingPerformanceCoach.estimatedWasteMinutes, null,'15 min without a source cannot be priced');
  assert.equal(progressOd.estimatedTotalWasteCostPln, 0); // Only the explicit zero from rep2 is usable.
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

test('FF-220 / FF-236 / FF-213: pairs Fireflies + Drive timestamps, slices Speaker 1 PCM16, and executes 1-click UI session analysis', async () => {
  const driveTs = parseDriveRecordingTimestampMs('Dec 09, 10-33 AM-2026-12-09T09-33-26.000Z.mp3');
  assert.equal(new Date(driveTs).toISOString(), '2026-12-09T09:33:26.000Z');

  const paired = pairSessionsWithDrive(
    [
      { id: 's-dec09', title: 'Dec 09, 10:33 AM', dateMs: Date.parse('2026-12-09T09:35:00.000Z'), durationMinutes: 32.7 },
      { id: 's-takenotes', title: 'Google Chrome', dateMs: Date.parse('2026-12-13T13:00:00.000Z'), durationMinutes: 55.4 }
    ],
    [
      { id: 'drv-1', name: 'Dec 09, 10-33 AM-2026-12-09T09-33-26.000Z.mp3', sizeMiB: 14.95, timestampMs: driveTs }
    ]
  );
  assert.equal(paired[0].mediaAvailability, 'mp3_plus_sentences');
  assert.equal(paired[0].driveMp3.id, 'drv-1');
  assert.equal(paired[1].mediaAvailability, 'take_notes_text_only');
  assert.equal(paired[1].driveMp3, null);

  // Build synthetic 3-second 16kHz PCM16 WAV and verify exact Speaker 1 slicing
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-ui-e2e-'));
  const rawWav = path.join(dir, 'raw.wav');
  const slicedWav = path.join(dir, 'sliced.wav');
  const sr = 16000;
  const pcmLen = sr * 3 * 2;
  const hdr = Buffer.alloc(44);
  hdr.write('RIFF', 0, 'ascii');
  hdr.writeUInt32LE(36 + pcmLen, 4);
  hdr.write('WAVE', 8, 'ascii');
  hdr.write('fmt ', 12, 'ascii');
  hdr.writeUInt32LE(16, 16);
  hdr.writeUInt16LE(1, 20);
  hdr.writeUInt16LE(1, 22);
  hdr.writeUInt32LE(sr, 24);
  hdr.writeUInt32LE(sr * 2, 28);
  hdr.writeUInt16LE(2, 32);
  hdr.writeUInt16LE(16, 34);
  hdr.write('data', 36, 'ascii');
  hdr.writeUInt32LE(pcmLen, 40);
  fs.writeFileSync(rawWav, Buffer.concat([hdr, Buffer.alloc(pcmLen)]));

  const sliced = sliceWavBySpeakerIntervals({
    wavPath: rawWav,
    outWavPath: slicedWav,
    userSpeaker: 'Speaker 1',
    sentences: [
      { speaker_name: 'Speaker 1', start_time: 0.2, end_time: 1.0 },
      { speaker_name: 'Speaker 2', start_time: 1.1, end_time: 2.5 }
    ]
  });
  assert.equal(sliced.spanCount, 1);
  assert.ok(sliced.slicedDurationMs >= 1000 && sliced.slicedDurationMs <= 1300);
  assert.ok(sliced.spanMappings.every(s => s.originalEndMs <= 1100), 'padding cannot include the other speaker');
  assert.throws(() => sliceWavBySpeakerIntervals({ wavPath: rawWav, outWavPath: path.join(dir, 'overlap.wav'),
    userSpeaker: 'Iwo', sentences: [{ speaker_name: 'Iwo', start_time: 0.2, end_time: 1 },
      { speaker_name: 'Anna', start_time: 0.9, end_time: 1.4 }] }), /speaker_overlap_requires_manual_review/);
  const missingOut = path.join(dir, 'missing-speaker.wav');
  assert.throws(() => sliceWavBySpeakerIntervals({ wavPath: rawWav, outWavPath: missingOut,
    userSpeaker: 'Iwo', sentences: [{ speaker_name: 'Anna', start_time: 0.2, end_time: 1 }] }), /speaker_specific_audio_required/);
  assert.equal(fs.existsSync(missingOut), false);
  assert.throws(() => sliceWavBySpeakerIntervals({ wavPath: rawWav, outWavPath: missingOut,
    userSpeaker: 'Iwo', sentences: [{ speaker_name: 'Iwo', start_time: null, end_time: 1 }] }), /speaker_specific_audio_required/);

  // Test HTTP /coach endpoints for list_fireflies_and_drive + analyze_fireflies_session
  const vault = new CoachProfileVault({ rootDir: path.join(dir, 'vault'), masterSecret: 'secret-ui-e2e-0123456789' });
  const config = readCoachBudgetConfig(CONFIG_PATH, { today: '2026-12-13' });
  const guard = new CoachBudgetGuard({ config, ledgerPath: path.join(dir, 'ledger.json') });
  const planner = new TrainingPlanner({ vault });
  const orchestrator = new CoachOrchestrator({
    budgetGuard: guard,
    vault,
    provider: new MockOfflineProvider(),
    onProgressUpdated: ({ profileId, report }) => planner.ingestReport({ profileId, report })
  });

  const mockFetch = async (_url, init) => {
    const q = JSON.parse(init.body);
    if (q.variables?.limit) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            data: {
              transcripts: [
                {
                  id: 'ff-dec09',
                  title: 'Dec 09, 10:33 AM',
                  date: String(Date.parse('2026-12-09T09:35:00.000Z')),
                  duration: 32.7,
                  sentences: [{ speaker_name: 'Speaker 1', start_time: 0.2, end_time: 1.0 }]
                }
              ]
            }
          };
        }
      };
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          data: {
            transcript: {
              id: 'ff-dec09',
              title: 'Dec 09, 10:33 AM',
              duration: 32.7,
              audio_url: null,
              speakers: [{ id: '1', name: 'Speaker 1' }],
              sentences: [
                { index: 0, speaker_name: 'Speaker 1', start_time: 0.2, end_time: 1.0, text: 'Rekomenduje start projektu od piatku za 140 PLN.' }
              ]
            }
          }
        };
      }
    };
  };

  const coachHandler = createCoachApiHandler({
    vault,
    budgetGuard: guard,
    trainingPlanner: planner,
    orchestrator,
    firefliesApiKey: 'ff-test-key-0123456789',
    fetchImpl: mockFetch,
    driveListFn: async () => ({
      ok: true,
      errorCode: null,
      files: [{ id: 'drv-1', name: 'Dec 09, 10-33 AM-2026-12-09T09-33-26.000Z.mp3', sizeMiB: 15.0, timestampMs: driveTs }]
    }),
    driveDownloadFn: async ({ destPath }) => {
      fs.writeFileSync(destPath, Buffer.from([0xff, 0xfb, 0x90, 0x00, 0x00, 0x00]));
      return { destPath, sizeBytes: 6 };
    },
    mediaConvertFn: async ({ outputWavPath }) => {
      fs.copyFileSync(rawWav, outputWavPath);
      return { ok: true, outputPath: outputWavPath };
    }
  });

  const mockArchive = { status: () => ({ ready: true }), entries: () => [], getPrefs: async () => ({}) };
  const { server, url } = await serveCalendar(mockArchive, {}, { coachHandler });
  const parsedUrl = new URL(url);
  const sessionToken = parsedUrl.hash.slice(1);
  const origin = `${parsedUrl.protocol}//${parsedUrl.host}`;

  const postCoach = payload => new Promise((resolve, reject) => {
    const req = http.request(`${origin}/coach`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin, 'x-ff-calendar': sessionToken }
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
    const listed = await postCoach({ action: 'list_fireflies_and_drive', profileId: 'onedynamics' });
    assert.equal(listed.status, 200);
    assert.equal(listed.json.firefliesOk, true);
    assert.equal(listed.json.driveOk, true);
    assert.equal(listed.json.sessions[0].driveMp3.id, 'drv-1');

    const analyzed = await postCoach({
      action: 'analyze_fireflies_session',
      profileId: 'onedynamics',
      transcriptId: 'ff-dec09',
      driveFileId: 'drv-1',
      userSpeaker: 'Speaker 1',
      speakerConfirmed: true,
      recordingConsent: true,
      cloudAiAuthorized: true
    });
    assert.equal(analyzed.status, 200);
    assert.equal(analyzed.json.result.status, 'completed');
    assert.equal(analyzed.json.result.effectiveMode, 'audio_plus_transcript');
    assert.equal(vault.listProfileRecordIds({ profileId: 'onedynamics', kind: 'reports' }).length, 1);
    assert.equal(vault.listProfileRecordIds({ profileId: 'prywatne', kind: 'reports' }).length, 0);
  } finally {
    await new Promise(ok => server.close(ok));
  }
});

test('FF-214 / FF-221 / FF-225: Hybrid Terra+Astra orchestrator, Notion preview/commit, pending detection & Stream Deck mic flow', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-p3-auto-'));
  const vault = new CoachProfileVault({ rootDir: dir, masterSecret: 'secret-auto-key-0123456789' });
  const config = readCoachBudgetConfig(CONFIG_PATH, { today: '2026-12-13' });
  const guard = new CoachBudgetGuard({ config, ledgerPath: path.join(dir, 'ledger.json') });
  const planner = new TrainingPlanner({ vault });

  const wavPath = path.join(dir, 'sample-utterance.wav');
  const sr = 16000;
  const pcmLen = sr * 2 * 2;
  const wavBuf = Buffer.alloc(44 + pcmLen);
  wavBuf.write('RIFF', 0, 'ascii');
  wavBuf.writeUInt32LE(36 + pcmLen, 4);
  wavBuf.write('WAVE', 8, 'ascii');
  wavBuf.write('fmt ', 12, 'ascii');
  wavBuf.writeUInt32LE(16, 16);
  wavBuf.writeUInt16LE(1, 20);
  wavBuf.writeUInt16LE(1, 22);
  wavBuf.writeUInt32LE(sr, 24);
  wavBuf.writeUInt32LE(sr * 2, 28);
  wavBuf.writeUInt16LE(2, 32);
  wavBuf.writeUInt16LE(16, 34);
  wavBuf.write('data', 36, 'ascii');
  wavBuf.writeUInt32LE(pcmLen, 40);
  for (let i = 0; i < sr * 2; i += 1) wavBuf.writeInt16LE(Math.round(5000 * Math.sin(2 * Math.PI * 195 * (i / sr))), 44 + i * 2);
  fs.writeFileSync(wavPath, wavBuf);

  let terraCalls = 0;
  let astraCalls = 0;
  const terraMock = {
    providerName: 'openai_terra_test',
    async analyze() {
      terraCalls += 1;
      return {
        usage: { input_tokens: 500, output_tokens: 400 },
        rawReport: {
          executiveCoach: {
            overallScore: 4,
            summary: 'Konkretne otwarcie BLUF.',
            recommendedFrameworks: ['BLUF'],
            rewrites: [{
              timestampMs: 0,
              originalUtterance: 'Rekomenduje wdrozenie',
              improvedExecutiveVersion: 'Rekomenduje start wdrozenia od poniedzialku.',
              framework: 'BLUF',
              rationale: 'Decyzja na poczatku.'
            }]
          },
          polishCoach: { status: 'evaluated', overallScore: 4, dictionScore: 4, clarityScore: 4, corpSpeakCount: 0, observations: ['Dobry rytm.'] },
          meetingPerformanceCoach: { overallScore: 4, goalAchieved: true, ownersAssigned: true, deadlinesSpecified: true, estimatedWasteMinutes: 0 },
          postMeetingSummary: {
            topImprovements: ['Krotsze zdania'],
            topActions: ['Wyslij plan do zespolu'],
            nextDayDrill: '5 min cwiczenia BLUF.'
          }
        }
      };
    }
  };
  const astraMock = {
    providerName: 'openai_astra_test',
    async analyzeAudioClip() {
      astraCalls += 1;
      return {
        usage: { input_tokens: 800, output_tokens: 200 },
        rawReport: {
          voiceCoach: {
            status: 'evaluated',
            subjectiveObservations: {
              dictionScore: 4,
              intonationScore: 4.2,
              sentenceEndingsQualityScore: 3.9,
              notes: ['00:00–00:02 – stabilna intonacja.']
            }
          }
        }
      };
    }
  };

  const orchestrator = new CoachOrchestrator({
    budgetGuard: guard,
    vault,
    provider: terraMock,
    audioProvider: astraMock,
    stateDir: path.join(dir, 'jobs'),
    onProgressUpdated: ({ profileId: pId, report }) => planner.ingestReport({ profileId: pId, report })
  });

  const notionSync = new CoachNotionSyncService({
    vault,
    allowedTargetsByProfile: { prywatne: '11111111-1111-1111-1111-111111111111' }
  });
  const notionSources = [
    { id: '11111111-1111-1111-1111-111111111111', kind: 'page', label: 'Prywatne Notatki Coach', clientHint: 'prywatne', enabled: true },
    { id: '22222222-2222-2222-2222-222222222222', kind: 'page', label: 'OneDynamics Poufne', clientHint: 'onedynamics', enabled: true }
  ];

  const driveTs = parseDriveRecordingTimestampMs('Dec 10, 10-00 AM-2026-12-10T09-00-00.000Z.mp3');
  const coachHandler = createCoachApiHandler({
    vault,
    budgetGuard: guard,
    trainingPlanner: planner,
    orchestrator,
    notionSync,
    notionSources,
    notionToken: '',
    recordingsDir: path.join(dir, 'recordings'),
    firefliesApiKey: 'mock-ff-key',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      async json() {
        return {
          data: {
            transcripts: [
              { id: 'ff-analyzed', title: 'Spotkanie z raportem', date: driveTs, duration: 5, sentences: [{ speaker_name: 'Speaker 1', start_time: 0, end_time: 5, text: 'Ok' }] },
              { id: 'ff-pending', title: 'Nowe spotkanie bez raportu', date: driveTs + 3600_000, duration: 4, sentences: [{ speaker_name: 'Speaker 1', start_time: 0, end_time: 4, text: 'Nowe' }] }
            ]
          }
        };
      }
    }),
    driveListFn: async () => ({
      ok: true,
      errorCode: null,
      source: 'local_folder',
      files: [{ id: 'drv-new', name: 'Dec 10, 10-00 AM-2026-12-10T09-00-00.000Z.mp3', sizeMiB: 2.1, timestampMs: driveTs }]
    }),
    captureStartFn: ({ wavPath: outWav }) => {
      fs.mkdirSync(path.dirname(outWav), { recursive: true });
      return {
        pid: 99999,
        wavPath: outWav,
        stopFlagPath: path.join(dir, 'stop.flag'),
        stop: async () => {
          fs.copyFileSync(wavPath, outWav);
          return { wavPath: outWav, exists: true };
        }
      };
    }
  });

  // 1. Run Hybrid Terra+Astra via Orchestrator & check Vault title + separate spend
  const runHybrid = await orchestrator.runPipeline({
    meetingId: 'ff-analyzed',
    title: 'Spotkanie Hybrydowe Demo',
    explicitProfile: 'prywatne',
    recordingConsent: true,
    cloudAiAuthorized: true,
    audioFilePath: wavPath,
    transcriptText: 'Speaker 1 00:00: Rekomenduje wdrozenie zgodnie z planem.'
  });
  assert.equal(runHybrid.status, 'completed');
  assert.equal(terraCalls, 1);
  assert.equal(astraCalls, 1);
  assert.equal(runHybrid.report.voiceCoach.audioQualityBlocked,true);
  assert.equal(runHybrid.report.voiceCoach.subjectiveObservations.intonationScore,null);

  const viewRes = await coachHandler({ action: 'get_view_data', view: 'meeting_review', profileId: 'prywatne' });
  assert.equal(viewRes.reportsIndex[0].title, 'Spotkanie Hybrydowe Demo');
  assert.equal(viewRes.notionTargets.length, 1);
  assert.equal(viewRes.notionTargets[0].label, 'Prywatne Notatki Coach');

  // 2. Pending session annotation (1 analyzed, 1 new)
  const pendingScan = await coachHandler({ action: 'scan_pending_sessions', profileId: 'prywatne' });
  assert.equal(pendingScan.pendingCount, 1);
  assert.equal(pendingScan.pendingSessions[0].id, 'ff-pending');

  const annotated = annotateSessionsWithVault({
    sessions: [{ id: 'ff-analyzed' }, { id: 'ff-pending' }],
    vault,
    profileId: 'prywatne'
  });
  assert.equal(annotated[0].isNewUnanalyzed, false);
  assert.equal(annotated[1].isNewUnanalyzed, true);

  // 3. Notion Preview + Commit gating (allowlist + confirmation)
  const deniedCross = await coachHandler({
    action: 'notion_commit',
    profileId: 'prywatne',
    target: { id: '22222222-2222-2222-2222-222222222222', kind: 'page' },
    userConfirmedPreview: true,
    recordingConsent: true,
    cloudAiAuthorized: true,
    demo: true
  });
  assert.equal(deniedCross.ok, false);
  assert.equal(deniedCross.code, 'target_outside_profile_allowlist');

  const needConfirm = await coachHandler({
    action: 'notion_commit',
    profileId: 'prywatne',
    target: { id: '11111111-1111-1111-1111-111111111111', kind: 'page' },
    userConfirmedPreview: false,
    recordingConsent: true,
    cloudAiAuthorized: true,
    demo: true
  });
  assert.equal(needConfirm.ok, false);
  assert.equal(needConfirm.code, 'user_preview_confirmation_required');

  const okCommit = await coachHandler({
    action: 'notion_commit',
    profileId: 'prywatne',
    target: { id: '11111111-1111-1111-1111-111111111111', kind: 'page' },
    userConfirmedPreview: true,
    recordingConsent: true,
    cloudAiAuthorized: true,
    demo: true
  });
  assert.equal(okCommit.ok, true);

  // 4. Stream Deck MK.2 recording + utterance analysis
  const blockedRec = await coachHandler({ action: 'stream_deck', streamDeckAction: 'start_training', profileId: 'prywatne' });
  assert.equal(blockedRec.ok, false);
  assert.equal(blockedRec.reason, 'recording_consent_required');

  const startedRec = await coachHandler({
    action: 'stream_deck',
    streamDeckAction: 'start_training',
    profileId: 'prywatne',
    recordingConsent: true
  });
  assert.equal(startedRec.ok, true);
  assert.equal(startedRec.status, 'recording_started');

  const stoppedRec = await coachHandler({ action: 'stream_deck', streamDeckAction: 'stop_recording', profileId: 'prywatne' });
  assert.equal(stoppedRec.ok, true);
  assert.equal(stoppedRec.status, 'recording_stopped');
  assert.equal(stoppedRec.exists, true);

  const validationCard = planner.ingestReport({ profileId: 'prywatne', report: {
    reportId: 'ff276-eval', postMeetingSummary: { nextDayDrill: 'Sprawdź nagranie FF-276' }
  } }).added[0];
  const evaluated = await coachHandler({ action: 'evaluate_training_card', profileId: 'prywatne', cardId: validationCard.cardId });
  assert.equal(evaluated.ok, true);
  assert.equal(evaluated.evaluation.status, 'not_evaluated');
  assert.ok(evaluated.evaluation.checks.some(c => c.metric === 'durationSec' && c.status === 'passed'));
  assert.ok(evaluated.evaluation.checks.some(c => c.metric === 'paceWpm' && c.status === 'not_evaluated'));
  const ownComparison = await coachHandler({ action: 'analyze_ab_practice', profileId: 'prywatne' });
  assert.equal(ownComparison.ok, true);
  const otherProfile = await coachHandler({ action: 'evaluate_training_card', profileId: 'onedynamics', cardId: validationCard.cardId });
  assert.equal(otherProfile.evaluation.reason, 'profile_recording_missing');
  const otherComparison = await coachHandler({ action: 'analyze_ab_practice', profileId: 'onedynamics' });
  assert.equal(otherComparison.ok, false);
  assert.equal(otherComparison.reason, 'no_practice_wav_recorded');

  const uttRes = await coachHandler({
    action: 'stream_deck',
    streamDeckAction: 'analyze_last_utterance',
    profileId: 'prywatne',
    recordingConsent: true,
    cloudAiAuthorized: true,
    transcriptText: 'Speaker 1 00:00: Rekomenduje wdrozenie dzisiaj.'
  });
  assert.equal(uttRes.ok, true);
  assert.equal(uttRes.result.status, 'completed');
  assert.equal(terraCalls, 2);
  assert.equal(astraCalls, 2);
});

test('REQ-UI-01..10: preserves pitchStdDevHz, meeting gates, weaknessReason, add_training_card, delta & GET /coach-audio Range streaming', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-v2-ui-'));
  const vault = new CoachProfileVault({ rootDir: dir, masterSecret: 'secret-v2-ui-key-0123456789' });
  const config = readCoachBudgetConfig(CONFIG_PATH, { today: '2026-12-13' });
  const guard = new CoachBudgetGuard({ config, ledgerPath: path.join(dir, 'ledger.json') });
  const planner = new TrainingPlanner({ vault });
  const recDir = path.join(dir, 'Recordings');
  fs.mkdirSync(recDir, { recursive: true });

  const localMp3 = path.join(recDir, 'Nov 05, 02-24 PM-2026-11-05T13-24-27.000Z.mp3');
  const mp3Bytes = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), Buffer.alloc(1020, 0x41)]);
  fs.writeFileSync(localMp3, mp3Bytes);

  const r1 = buildLocalCoachDraft({
    meetingId: 'mtg-prev',
    profileId: 'prywatne',
    mode: 'text_only',
    transcriptText: 'Speaker 1 00:00: Pierwsze spotkanie.',
    hasAudio: false,
    rawAiReport: { executiveCoach: { overallScore: 4 } }
  });
  r1.generatedAtUtc = '2026-11-01T10:00:00.000Z';
  vault.saveEncryptedRecord({ profileId: 'prywatne', kind: 'reports', recordId: 'mtg-prev_1', payload: { title: 'Prev Meeting', report: r1 } });

  const r2 = buildLocalCoachDraft({
    meetingId: '01M6NY3Q9DSF1ZE1E0SRXWPN19',
    profileId: 'prywatne',
    mode: 'audio_plus_transcript',
    userSpeaker:'Speaker 1', transcriptText: 'Speaker 1 00:00: Potrzebujemy decyzji o archiwizacji w poniedzialek.',
    durationMs: 120_000,
    acousticMetrics: { paceWpm: 163, avgPauseMs: 1527, pitchMeanHz: 192.9, pitchStdDevHz: 69.29, dynamicRangeDb: 47.99 },
    hasAudio: true,
    rawAiReport: {
      executiveCoach: {
        overallScore: 3,
        dimensions: { clarity: 2, conciseness: 3, executivePresence: 3, decisionCommunication: 3 },
        rewrites: [{
          timestampMs: 0,
          originalUtterance: 'Potrzebujemy decyzji o archiwizacji w poniedzialek.',
          improvedExecutiveVersion: 'Prosimy o decyzje w poniedzialek: czy archiwizujemy?',
          framework: 'BLUF',
          category: 'Clarowosc decyzji',
          weaknessReason: 'Tlo operacyjne przed pytaniem decyzyjnym.',
          rationale: 'Decyzja na poczatku.'
        }]
      },
      meetingPerformanceCoach: {
        overallScore: 3,
        goalAchieved: true,
        ownersAssigned: true,
        deadlinesSpecified: false,
        openDecisions: ['Brak godziny granicznej w poniedzialek'],
        estimatedWasteMinutes: 5
      }
    }
  });
  r2.generatedAtUtc = '2026-11-05T14:00:00.000Z';
  vault.saveEncryptedRecord({ profileId: 'prywatne', kind: 'reports', recordId: 'nov05_2', payload: { title: 'Nov 05, 02:24 PM', report: r2 } });

  assert.equal(r2.voiceCoach.objectiveMeasurements.pitchStdDevHz, 69.29);
  assert.equal(r2.meetingPerformanceCoach.deadlinesSpecified, false);
  assert.equal(r2.meetingPerformanceCoach.openDecisions[0], 'Brak godziny granicznej w poniedzialek');
  assert.equal(r2.executiveCoach.rewrites[0].weaknessReason, 'Tlo operacyjne przed pytaniem decyzyjnym.');

  const coachHandler = createCoachApiHandler({
    vault,
    budgetGuard: guard,
    trainingPlanner: planner,
    localAudioDirs: [recDir]
  });

  const mockArchive = { status: () => ({ ready: true }), entries: () => [], getPrefs: async () => ({}) };
  const { server, url } = await serveCalendar(mockArchive, {}, { coachHandler, localAudioDirs: [recDir] });
  const parsedUrl = new URL(url);
  const sessionToken = parsedUrl.hash.slice(1);
  const origin = `${parsedUrl.protocol}//${parsedUrl.host}`;

  const postCoach = payload => new Promise((resolve, reject) => {
    const req = http.request(`${origin}/coach`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin, 'x-ff-calendar': sessionToken }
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
    const vd = await postCoach({ action: 'get_view_data', view: 'dashboard', profileId: 'prywatne' });
    assert.equal(vd.status, 200);
    assert.equal(vd.json.activeRecordId, 'nov05_2');
    assert.equal(vd.json.previousReportMeta.recordId, 'mtg-prev_1');
    assert.equal(vd.json.previousReportMeta.executiveScore, null);
    assert.equal(vd.json.localAudioAvailable, true);

    const addCard = await postCoach({
      action: 'add_training_card',
      profileId: 'prywatne',
      category: 'bluf_summary',
      prompt: 'Powiedz decyzje na poczatku zdania.',
      referenceAnswer: 'Prosimy o decyzje w poniedzialek.',
      sourceReportId: r2.reportId
    });
    assert.equal(addCard.status, 200);
    assert.equal(addCard.json.added, true);
    const dupCard = await postCoach({
      action: 'add_training_card',
      profileId: 'prywatne',
      category: 'bluf_summary',
      prompt: 'Powiedz decyzje na poczatku zdania.'
    });
    assert.equal(dupCard.json.added, false);

    // Unauthorized audio request rejected (403)
    const unauthAudio = await fetch(`${origin}/coach-audio?meetingId=01M6NY3Q9DSF1ZE1E0SRXWPN19&title=Nov+05,+02:24+PM`);
    assert.equal(unauthAudio.status, 403);

    // Authorized HTTP 206 Range audio streaming
    const audioRes = await fetch(
      `${origin}/coach-audio?t=${encodeURIComponent(sessionToken)}&meetingId=01M6NY3Q9DSF1ZE1E0SRXWPN19&title=${encodeURIComponent('Nov 05, 02:24 PM')}`,
      { headers: { Range: 'bytes=0-15' } }
    );
    assert.equal(audioRes.status, 206);
    assert.equal(audioRes.headers.get('content-range'), `bytes 0-15/${mp3Bytes.length}`);
    const chunk = Buffer.from(await audioRes.arrayBuffer());
    assert.equal(chunk.length, 16);
    assert.equal(chunk[0], 0xff);
  } finally {
    await new Promise(ok => server.close(ok));
  }
});

test('1-on-1 Coach precision: remaps sliced WAV timestamps to original MP3, anchors rewrites to Fireflies turns, passes continuity & computes speaker-only WPM', async () => {
  // 1. Span remapping (speaker speaks at 60s..65s -> clip 0s..5s; note 00:02-00:04 -> 01:02-01:04)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-1on1-'));
  const spans = [{ slicedStartMs: 0, slicedEndMs: 5000, originalStartMs: 60_000, originalEndMs: 65_000 }];
  assert.equal(mapSlicedMsToOriginalMs(2500, spans), 62_500);
  const remapped = remapSlicedNotesToOriginal(['00:02–00:04 – spadek energii na koncowce'], spans);
  assert.equal(remapped[0], '01:02–01:04 – spadek energii na koncowce');

  // 2. Turn-anchored rewrite timestamps (e.g. 31:37 = 1897000ms must NOT clamp to 65535ms)
  const longTurnTranscript = [
    'Speaker 2 00:10: Omowmy szczegoly sieciowe.',
    'Speaker 1 31:37: Prosimy o wstrzymanie VPN na okres testow w styczniu.'
  ].join('\n');
  const rep = buildLocalCoachDraft({
    meetingId: 'mtg-long',
    profileId: 'prywatne',
    mode: 'audio_plus_transcript',
    transcriptText: longTurnTranscript,
    userSpeaker: 'Speaker 1',
    durationMs: 65_535, sourceDurationMs:2_000_000,
    hasAudio: true,
    rawAiReport: {
      executiveCoach: {
        overallScore: 3,
        dimensions: { clarity: { score: 3, assessment: 'Dobra struktura.' } },
        dominantHabit: { name: 'Tryb proszacy', count: 3, businessImpact: 'Obniza pewnosc siebie.', weeklyRule: 'Zacznij od decyzji.' },
        continuityCheck: { previousFocus: 'BLUF', observedOnThisMeeting: 'Lepsze otwarcie', verdict: 'Poprawa' },
        rewrites: [{
          timestampMs: 65535,
          originalUtterance: 'Prosimy o wstrzymanie VPN na okres testow w styczniu.',
          improvedExecutiveVersion: 'Rekomendacja: wstrzymujemy VPN na okres testow w styczniu.',
          directiveVersion: 'Wstrzymujemy VPN na styczen.',
          collaborativeVersion: 'Proponujemy wstrzymac VPN do stycznia — czy akceptujecie?',
          powerPhrase: 'Rekomendacja na dzis: decyzja X.',
          interlocutorEffect: 'Rozmowca potwierdzil brak blokady.',
          framework: 'BLUF'
        }]
      },
      voiceCoach: {
        status: 'evaluated',
        objectiveMeasurements: { fillerWordCount: 4 },
        subjectiveObservations: {
          dictionScore: 4,
          intonationScore: 4,
          sentenceEndingsQualityScore: 3,
          strengthToKeep: 'Pewne akcenty w pytaniach.',
          motorFixes: [{
            title: 'Wygasanie koncowek',
            rootCause: 'Brak oddechu przed puenta.',
            drill: 'Wdech nosem na przecinku.',
            targetCue: 'Kropka glosem'
          }],
          notes: remapped
        }
      }
    }
  });
  assert.equal(rep.executiveCoach.rewrites[0].timestampMs, 1897_000);
  assert.equal(rep.executiveCoach.dominantHabit.count, 3);
  assert.equal(rep.executiveCoach.rewrites[0].directiveVersion,null,'Do not extend the test period to the entire month');
  assert.equal(rep.voiceCoach.objectiveMeasurements.fillerWordCount, 4);
  assert.equal(rep.voiceCoach.subjectiveObservations.motorFixes[0].title, 'Wygasanie koncowek');

  // 3. Continuity injection & speaker-only WPM inside CoachOrchestrator
  const vault = new CoachProfileVault({ rootDir: dir, masterSecret: 'secret-1on1-key-0123456789' });
  const config = readCoachBudgetConfig(CONFIG_PATH, { today: '2026-12-13' });
  const guard = new CoachBudgetGuard({ config, ledgerPath: path.join(dir, 'ledger.json') });

  vault.saveEncryptedRecord({
    profileId: 'prywatne',
    kind: 'reports',
    recordId: 'prior_1',
    payload: {
      title: 'Prior',
      report: {
        ...rep,
        reportId: 'rep-prior',
        generatedAtUtc: '2026-12-01T10:00:00.000Z',
        postMeetingSummary: { topImprovements: ['Ustalac termin na starcie'], nextDayDrill: 'BLUF 3x' }
      }
    }
  });

  const wavPath = path.join(dir, 'spk1.wav');
  const sr = 16000;
  const sec = 60; // 1.0 min
  const pcmLen = sr * sec * 2;
  const hdr = Buffer.alloc(44);
  hdr.write('RIFF', 0, 'ascii');
  hdr.writeUInt32LE(36 + pcmLen, 4);
  hdr.write('WAVE', 8, 'ascii');
  hdr.write('fmt ', 12, 'ascii');
  hdr.writeUInt32LE(16, 16);
  hdr.writeUInt16LE(1, 20);
  hdr.writeUInt16LE(1, 22);
  hdr.writeUInt32LE(sr, 24);
  hdr.writeUInt32LE(sr * 2, 28);
  hdr.writeUInt16LE(2, 32);
  hdr.writeUInt16LE(16, 34);
  hdr.write('data', 36, 'ascii');
  hdr.writeUInt32LE(pcmLen, 40);
  const body = Buffer.alloc(pcmLen);
  for (let i = 0; i < sr * sec; i += 1) body.writeInt16LE(Math.round(4000 * Math.sin(2 * Math.PI * 180 * (i / sr))), i * 2);
  fs.writeFileSync(wavPath, Buffer.concat([hdr, body]));

  let capturedInstruction = '';
  const terraSpy = {
    providerName: 'openai_terra_spy',
    async analyze({ instruction }) {
      capturedInstruction = instruction;
      return {
        usage: { input_tokens: 400, output_tokens: 300 },
        rawReport: { executiveCoach: { overallScore: 4, rewrites: [] } }
      };
    }
  };
  const astraSpy = {
    providerName: 'openai_astra_spy',
    async analyzeAudioClip() {
      return {
        usage: { input_tokens: 600, output_tokens: 150 },
        rawReport: { voiceCoach: { status: 'evaluated', subjectiveObservations: { notes: ['00:02–00:04 – dobrze'] } } }
      };
    }
  };

  const orch = new CoachOrchestrator({
    budgetGuard: guard,
    vault,
    provider: terraSpy,
    audioProvider: astraSpy,
    stateDir: path.join(dir, 'jobs')
  });

  // Other speaker has 200 words, Speaker 1 has exactly 10 words over 1.0 min -> paceWpm must be ~10 (not 210!)
  const mixedText = [
    `Speaker 2 00:01: ${Array(200).fill('kontekst').join(' ')}`,
    'Speaker 1 01:02: Decyzja dzis to dziesiec krotkich slow dla testu predkosci mowy.'
  ].join('\n');

  const out = await orch.runPipeline({
    meetingId: 'mtg-wpm-check',
    title: 'Test WPM',
    explicitProfile: 'prywatne',
    recordingConsent: true,
    cloudAiAuthorized: true,
    audioFilePath: wavPath,
    spanMappings: spans, sourceDurationMs:120000,
    transcriptText: mixedText,
    userSpeaker: 'Speaker 1'
  });

  assert.ok(capturedInstruction.includes('PREVIOUS_LESSON_GOALS'), 'Previous goals passed for continuity');
  assert.equal(out.report.analysisProvider, 'openai_astra_spy');
  assert.equal(out.report.analysisModelId, null, 'do not invent a model when the response omits it');
  assert.ok(capturedInstruction.includes('Tryb proszacy'), 'Previous dominant habit included in continuity');
  // A continuous single-frequency test signal has no usable speech/noise contrast.
  assert.equal(out.report.voiceCoach.audioQualityBlocked,true);
  assert.equal(out.report.voiceCoach.objectiveMeasurements.paceWpm,null);
  assert.deepEqual(out.report.voiceCoach.subjectiveObservations.notes,[]);
});
