import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeVadAndAcoustics } from '../coach/vad-segmenter.mjs';
import { listDriveRecordingsViaCli, downloadDriveMp3ViaCli } from '../coach/session-catalog.mjs';
import { CoachProfileVault } from '../coach/profile-vault.mjs';
import { readCoachBudgetConfig, CoachBudgetGuard } from '../coach/coach-budget-guard.mjs';
import { TrainingPlanner } from '../coach/training-planner.mjs';
import { createCoachApiHandler, readCoachSettings } from '../coach/explorer-coach-routes.mjs';
import { startDriveOAuthLoopback, loadDriveOAuthFromVault, resolveFreshDriveAccessToken } from '../coach/google-drive-oauth.mjs';
import { analyzeEnglishPronunciationLocal, assessWithAzureSpeech } from '../coach/pronunciation-engine.mjs';
import { CoachOrchestrator, TERRA_REPORT_JSON_SCHEMA } from '../coach/coach-orchestrator.mjs';
import { MockOfflineProvider, AstraAudioProvider } from '../coach/speech-analysis-provider.mjs';
import { MAX_INLINE_AUDIO_BYTES } from '../coach/manual-audio-source.mjs';
import { normalizeExecutiveDimensions, buildLocalCoachDraft, computeRhetoricMetrics } from '../coach/coach-report-engine.mjs';
import { auditCoachReportQuality, auditCoachReportSuite } from '../coach/coach-quality-rubric-audit.mjs';
import { serveCalendar } from '../calendar/server.mjs';

test('Audio Quality Gate detects clean SNR + contour vs clipping distortion and low SNR', () => {
  const sr = 16000;
  // 1. Clean clip: 0.6s quiet silence (-60 dB) + 1.4s 180 Hz speech (~-10 dB)
  const clean = new Int16Array(sr * 2);
  for (let i = Math.round(0.6 * sr); i < sr * 2; i += 1) {
    clean[i] = Math.round(10000 * Math.sin((2 * Math.PI * 180 * i) / sr));
  }
  const cleanRes = computeVadAndAcoustics({ pcm16Samples: clean, sampleRateHz: sr });
  assert.equal(cleanRes.objectiveMetrics.qualityGrade, 'good');
  assert.ok(cleanRes.objectiveMetrics.snrDb > 20, `Expected SNR > 20 dB, got ${cleanRes.objectiveMetrics.snrDb}`);
  assert.equal(cleanRes.objectiveMetrics.clippingRatioPct, 0);
  assert.ok(cleanRes.objectiveMetrics.contour && cleanRes.objectiveMetrics.contour.points.length >= 12);

  // 2. Clipped clip: saturating amplitude +/- 32767
  const clipped = new Int16Array(sr * 1);
  for (let i = 0; i < clipped.length; i += 1) {
    clipped[i] = i % 2 === 0 ? 32767 : -32767;
  }
  const clipRes = computeVadAndAcoustics({ pcm16Samples: clipped, sampleRateHz: sr });
  assert.ok(clipRes.objectiveMetrics.qualityWarnings.includes('clipping_detected'));
  assert.equal(clipRes.objectiveMetrics.qualityGrade, 'poor');

  // 3. Low SNR clip: 0.6s loud noise floor (-14 dB) + 1.4s quiet speech (-10 dB)
  const noisy = new Int16Array(sr * 2);
  for (let i = 0; i < Math.round(0.6 * sr); i += 1) {
    noisy[i] = Math.round(4500 * Math.sin((2 * Math.PI * 60 * i) / sr));
  }
  for (let i = Math.round(0.6 * sr); i < sr * 2; i += 1) {
    noisy[i] = Math.round(8000 * Math.sin((2 * Math.PI * 180 * i) / sr));
  }
  const noisyRes = computeVadAndAcoustics({ pcm16Samples: noisy, sampleRateHz: sr });
  assert.ok(noisyRes.objectiveMetrics.qualityWarnings.includes('low_snr'), `Expected low_snr, got ${noisyRes.objectiveMetrics.qualityWarnings}`);
});

test('Native Google Drive API adapter lists & downloads MP3 without external gdrive CLI', async () => {
  const mp3Payload = Buffer.from([0xff, 0xfb, 0x90, 0x00, 1, 2, 3, 4]);
  const mockFetch = async url => {
    const u = String(url);
    if (u.includes('alt=media')) {
      return {
        ok: true,
        status: 200,
        async arrayBuffer() { return mp3Payload.buffer.slice(mp3Payload.byteOffset, mp3Payload.byteOffset + mp3Payload.byteLength); }
      };
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          files: [
            { id: 'drv-1', name: 'Dec 10, 12-06 PM-2026-12-10T11-06-02.000Z.mp3', mimeType: 'audio/mpeg', size: '1048576' }
          ]
        };
      }
    };
  };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-drvapi-'));
  const lsRes = await listDriveRecordingsViaCli({
    driveAccessToken: 'tok-test',
    fetchImpl: mockFetch,
    indexCachePath: path.join(dir, 'cache.json')
  });
  assert.equal(lsRes.ok, true);
  assert.equal(lsRes.source, 'gdrive_api');
  assert.equal(lsRes.files.length, 1);

  const outMp3 = path.join(dir, 'dl.mp3');
  const dlRes = await downloadDriveMp3ViaCli({
    fileId: 'drv-1',
    destPath: outMp3,
    driveAccessToken: 'tok-test',
    fetchImpl: mockFetch
  });
  assert.equal(dlRes.sizeBytes, mp3Payload.length);
  assert.ok(fs.existsSync(outMp3));
});

test('Settings, retention purge, Stream Deck .cmd generator & 20-sample Go/No-Go benchmark work offline without secret leaks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-upg-'));
  const customSyncDir = path.join(dir, 'MyDriveSync');
  const recDir = path.join(dir, 'Recordings');
  const sdDir = path.join(dir, 'StreamDeck');
  const settingsPath = path.join(dir, 'coach-settings.json');
  fs.mkdirSync(customSyncDir, { recursive: true });
  fs.mkdirSync(recDir, { recursive: true });

  // Expired WAV (>10 days old) + fresh WAV
  const oldWav = path.join(recDir, 'old.wav');
  const newWav = path.join(recDir, 'new.wav');
  fs.writeFileSync(oldWav, Buffer.alloc(64));
  fs.writeFileSync(newWav, Buffer.alloc(64));
  const oldTime = new Date(Date.now() - 12 * 86_400_000);
  fs.utimesSync(oldWav, oldTime, oldTime);

  const vault = new CoachProfileVault({
    rootDir: path.join(dir, 'vault'),
    masterSecret: 'test-upgrades-secret-0123456789'
  });
  const guard = new CoachBudgetGuard({
    config: readCoachBudgetConfig(path.resolve('config/coach-budget-2026-12-13.json'), { today: '2026-12-14' }),
    ledgerPath: path.join(dir, 'ledger.json')
  });
  const trainingPlanner = new TrainingPlanner({ vault });
  const api = createCoachApiHandler({
    vault,
    budgetGuard: guard,
    trainingPlanner,
    recordingsDir: recDir,
    settingsPath
  });

  // 1. Custom directory + secret-free settings + session Drive token
  const missingRes = await api({ action: 'update_coach_settings', profileId: 'prywatne', addAudioDir: path.join(dir, 'DoesNotExist') });
  assert.equal(missingRes.ok, false);

  const updRes = await api({
    action: 'update_coach_settings',
    profileId: 'prywatne',
    addAudioDir: customSyncDir,
    retentionDays: 7,
    driveAccessToken: 'ya29.super-secret-oauth-token'
  });
  assert.equal(updRes.ok, true);
  assert.equal(updRes.coachSettings.driveTokenConfigured, true);
  assert.ok(updRes.coachSettings.detectedAudioDirs.some(d => d.toLowerCase() === customSyncDir.toLowerCase()));
  const rawSettingsText = fs.readFileSync(settingsPath, 'utf8');
  assert.ok(!rawSettingsText.includes('ya29.super-secret-oauth-token'), 'Bearer token must NEVER be persisted in plain JSON');

  // 2. Purge expired media
  const purgeRes = await api({ action: 'purge_media_now', profileId: 'prywatne', retentionDays: 7 });
  assert.equal(purgeRes.ok, true);
  assert.equal(purgeRes.deletedCount, 1);
  assert.equal(fs.existsSync(oldWav), false);
  assert.equal(fs.existsSync(newWav), true);

  // 3. Stream Deck 6-button .cmd pack
  const sdRes = await api({ action: 'generate_stream_deck_pack', profileId: 'prywatne', outDir: sdDir });
  assert.equal(sdRes.ok, true);
  assert.equal(sdRes.files.length, 6);
  for (const f of sdRes.files) {
    assert.ok(fs.existsSync(f.path), `Missing .cmd launcher: ${f.path}`);
  }
  assert.equal(readCoachSettings(settingsPath).streamDeckOutDir, sdDir);

  // 4. FF-234 20-sample Benchmark (offline $0.00 + cloud gate check)
  const blockedCloud = await api({ action: 'run_benchmark', profileId: 'prywatne', useCloudAi: true, cloudAiAuthorized: false });
  assert.equal(blockedCloud.ok, false);
  assert.equal(blockedCloud.reason, 'cloud_ai_authorization_required');

  const benchRes = await api({ action: 'run_benchmark', profileId: 'prywatne', useCloudAi: false });
  assert.equal(benchRes.ok, true);
  assert.equal(benchRes.benchmark.datasetCount, 20);
  assert.equal(benchRes.benchmark.calibratedZeroToHundredReady, false, 'Offline benchmark must never unlock 0-100 scale');
  assert.equal(benchRes.benchmark.variants.transcript_only.goNoGo, 'NOT_EVALUATED');
  assert.equal(benchRes.benchmark.variants.specialist_acoustics.goNoGo, 'NOT_EVALUATED');

  const viewData = await api({ action: 'get_view_data', view: 'api_usage', profileId: 'prywatne' });
  assert.ok(viewData.latestBenchmark && viewData.latestBenchmark.variants);
  assert.equal(guard.getWalletStatus().spentUsd, 0, 'Offline benchmark costs $0.00');
});

test('English Pronunciation & Stress Engine detects Polish-L1 phoneme targets and keeps Azure opt-in fail-closed', async () => {
  const enText = 'Iwo 00:04: We think this priority strategy and weekly workflow schedule need executive monitoring today.';
  const plOnly = 'Iwo 00:04: Zamykamy dzisiejsze spotkanie i potwierdzamy termin wdrożenia.';

  assert.equal(analyzeEnglishPronunciationLocal({ transcriptText: plOnly, userSpeaker: 'Iwo' }).status, 'not_applicable');

  const pron = analyzeEnglishPronunciationLocal({
    transcriptText: enText,
    userSpeaker: 'Iwo',
    acousticMetrics: { syllableRateHz: 5.8 }
  });
  assert.equal(pron.status, 'evaluated');
  assert.ok(pron.focusTargets.some(t => t.id === 'th_dental'));
  assert.ok(pron.focusTargets.some(t => t.id === 'velar_ng'));
  assert.ok(pron.stressWords.some(w => w.word === 'strategy'));
  assert.ok(pron.paceHint && pron.paceHint.includes('syl/s'));

  const noCfg = await assessWithAzureSpeech({ wavPath: 'none.wav', speechKey: '', region: '' });
  assert.equal(noCfg.ok, false);
  assert.equal(noCfg.reason, 'azure_speech_not_configured');
});

test('Progress Tracker returns chronological trend series, EN error delta & saves A/B comparison benchmarks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-prog-'));
  const vault = new CoachProfileVault({
    rootDir: path.join(dir, 'vault'),
    masterSecret: 'test-progress-series-0123456789'
  });
  const guard = new CoachBudgetGuard({
    config: readCoachBudgetConfig(path.resolve('config/coach-budget-2026-12-13.json'), { today: '2026-12-14' }),
    ledgerPath: path.join(dir, 'ledger.json')
  });
  const trainingPlanner = new TrainingPlanner({ vault });
  vault.saveEncryptedRecord({
    profileId: 'prywatne',
    kind: 'reports',
    recordId: 'r1',
    payload: {
      report: {
        reportId: 'r1',
        meetingId: 'm1',
        generatedAtUtc: '2026-12-10T10:00:00.000Z',
        executiveCoach: { overallScore: 3.4 },
        voiceCoach: { status: 'evaluated', objectiveMeasurements: { paceWpm: 168, rhetoricalPauseRatioPct: 25 } },
        englishCoach: { items: [{ grammarRule: 'Articles' }, { grammarRule: 'Prepositions' }] },
        meetingPerformanceCoach: { estimatedWasteMinutes: 10 },
        postMeetingSummary: { topImprovements: ['Skróć wstęp BLUF'] }
      }
    }
  });
  vault.saveEncryptedRecord({
    profileId: 'prywatne',
    kind: 'reports',
    recordId: 'r2',
    payload: {
      report: {
        reportId: 'r2',
        meetingId: 'm2',
        generatedAtUtc: '2026-12-14T10:00:00.000Z',
        executiveCoach: { overallScore: 4.3 },
        voiceCoach: { status: 'evaluated', objectiveMeasurements: { paceWpm: 146, rhetoricalPauseRatioPct: 55 } },
        englishCoach: { items: [{ grammarRule: 'Articles' }] },
        meetingPerformanceCoach: { estimatedWasteMinutes: 4 },
        postMeetingSummary: { topImprovements: ['Skróć wstęp BLUF'] }
      }
    }
  });

  const api = createCoachApiHandler({ vault, budgetGuard: guard, trainingPlanner });
  const bmRes = await api({
    action: 'record_comparison_benchmark',
    profileId: 'prywatne',
    skillArea: 'Emisja głosu A/B',
    preScore: 3.1,
    postScore: 4.2,
    notes: 'Większy udział pauz retorycznych'
  });
  assert.equal(bmRes.ok, true);
  assert.equal(bmRes.benchmark.delta, 1.1);

  const progData = await api({ action: 'get_view_data', view: 'progress', profileId: 'prywatne' });
  assert.equal(progData.progress.series.length, 2);
  assert.equal(progData.progress.series[0].reportId, 'r1');
  assert.equal(progData.progress.series[1].paceWpm, 146);
  assert.equal(progData.progress.executiveTrendDelta, 0.9);
  assert.equal(progData.progress.englishErrorTrendDelta, -1);
  assert.equal(progData.benchmarks.length, 1);
  assert.equal(progData.benchmarks[0].skillArea, 'Emisja głosu A/B');
});

test('Google Drive OAuth PKCE loopback, encrypted Vault auto-refresh & WrapUp pending-handoff work end-to-end', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-oauth-'));
  const vault = new CoachProfileVault({
    rootDir: path.join(dir, 'vault'),
    masterSecret: 'test-oauth-pkce-secret-0123456789'
  });
  const guard = new CoachBudgetGuard({
    config: readCoachBudgetConfig(path.resolve('config/coach-budget-2026-12-13.json'), { today: '2026-12-14' }),
    ledgerPath: path.join(dir, 'ledger.json')
  });
  const trainingPlanner = new TrainingPlanner({ vault });
  const handoffPath = path.join(dir, 'pending-handoff.json');
  fs.writeFileSync(handoffPath, JSON.stringify({
    createdAtUtc: new Date().toISOString(),
    title: 'Weekly Client Sync',
    client: 'Alfavox',
    speaker: 'Iwo',
    transcriptText: 'Iwo 00:10: Recommendation is to deploy Phase 1 on Monday.'
  }), 'utf8');

  let refreshedCalls = 0;
  const mockFetch = async (url, init) => {
    const bodyStr = String(init?.body || '');
    if (bodyStr.includes('grant_type=authorization_code')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            access_token: 'access-initial-tok',
            refresh_token: 'refresh-persist-tok',
            expires_in: 10 // forced near-expiry (< 120s) to trigger auto-refresh below!
          };
        }
      };
    }
    if (bodyStr.includes('grant_type=refresh_token')) {
      refreshedCalls += 1;
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            access_token: 'access-refreshed-tok',
            expires_in: 3600
          };
        }
      };
    }
    throw Error(`unexpected_fetch:${url}`);
  };

  const tokenRef = { value: '' };
  const api = createCoachApiHandler({
    vault,
    budgetGuard: guard,
    trainingPlanner,
    handoffPath,
    driveTokenRef: tokenRef,
    fetchImpl: mockFetch,
    oauthLoopbackFn: async ({ clientId, clientSecret, fetchImpl }) => startDriveOAuthLoopback({
      clientId,
      clientSecret,
      fetchImpl,
      openBrowserFn: async authUrl => {
        const parsed = new URL(authUrl);
        const redir = parsed.searchParams.get('redirect_uri');
        const st = parsed.searchParams.get('state');
        assert.ok(parsed.searchParams.get('code_challenge'), 'PKCE S256 challenge required');
        // Hit local loopback callback directly just like browser redirect
        await fetch(`${redir}?code=auth-code-123&state=${encodeURIComponent(st)}`);
      }
    })
  });

  // 1. Handoff read + clear
  const v1 = await api({ action: 'get_view_data', view: 'audio_library', profileId: 'prywatne' });
  assert.ok(v1.pendingHandoff && v1.pendingHandoff.title === 'Weekly Client Sync');
  await api({ action: 'clear_handoff', profileId: 'prywatne' });
  const v2 = await api({ action: 'get_view_data', view: 'audio_library', profileId: 'prywatne' });
  assert.equal(v2.pendingHandoff, null);

  // 2. OAuth loopback + encrypted storage + transparent refresh on expiry
  const conn = await api({
    action: 'connect_drive_oauth',
    profileId: 'prywatne',
    clientId: 'test-client-id.apps.googleusercontent.com',
    clientSecret: 'test-client-secret'
  });
  assert.equal(conn.ok, true);
  assert.equal(conn.hasRefreshToken, true);
  assert.equal(tokenRef.value, 'access-initial-tok');

  const stored = loadDriveOAuthFromVault(vault);
  assert.equal(stored.refreshToken, 'refresh-persist-tok');

  // Resolve fresh token (expires_in=10 <= 120s threshold -> triggers refresh!)
  const fresh = await resolveFreshDriveAccessToken({ vault, driveTokenRef: tokenRef, fetchImpl: mockFetch });
  assert.equal(fresh.token, 'access-refreshed-tok');
  assert.equal(fresh.source, 'oauth_refreshed');
  assert.equal(refreshedCalls, 1);

  const disc = await api({ action: 'disconnect_drive_oauth', profileId: 'prywatne' });
  assert.equal(disc.ok, true);
  assert.equal(disc.connected, false);
});

test('Audio Library auto fallback cleanly downgrades missing Drive OAuth to text_only & server exposes timeout/auth codes instead of calendar_failed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-fallback-'));
  const vault = new CoachProfileVault({
    rootDir: path.join(dir, 'vault'),
    masterSecret: 'test-fallback-secret-0123456789'
  });
  const guard = new CoachBudgetGuard({
    config: readCoachBudgetConfig(path.resolve('config/coach-budget-2026-12-13.json'), { today: '2026-12-14' }),
    ledgerPath: path.join(dir, 'ledger.json')
  });
  const trainingPlanner = new TrainingPlanner({ vault });
  const orchestrator = new CoachOrchestrator({
    budgetGuard: guard,
    vault,
    provider: new MockOfflineProvider(),
    stateDir: path.join(dir, 'jobs')
  });

  const ffDetailFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      data: {
        transcripts: [{
          id: 'ff-fallback-1', title: 'Komitet KSeF', date: '1760000000000', duration: 10,
          sentences: [{ speaker_name: 'Speaker 1', start_time: 1, end_time: 5 }]
        }],
        transcript: {
          id: 'ff-fallback-1',
          title: 'Komitet KSeF',
          duration: 600,
          sentences: [
            { speaker_name: 'Speaker 1', text: 'Rekomendacja jest gotowa na poniedzialek.', start_time: 1, end_time: 5 }
          ]
        }
      }
    })
  });

  const api = createCoachApiHandler({
    vault,
    budgetGuard: guard,
    trainingPlanner,
    orchestrator,
    firefliesApiKey: 'test-ff-key',
    fetchImpl: ffDetailFetch,
    driveListFn: async () => ({ ok: true, files: [] }),
    driveDownloadFn: async () => {
      throw Error('Command failed: gdrive readonly download unauthorized 401');
    }
  });

  const shortcut = await api({ action: 'stream_deck', streamDeckAction: 'analyze_last_meeting',
    profileId: 'prywatne', recordingConsent: true, cloudAiAuthorized: true });
  assert.equal(shortcut.reason, 'speaker_selection_required');
  assert.equal(shortcut.routedView, 'audio_library');
  assert.equal(shortcut.candidateSession.id, 'ff-fallback-1');
  const missingSpeaker = await api({ action: 'analyze_fireflies_session', profileId: 'prywatne',
    transcriptId: 'ff-fallback-1', driveFileId: 'drive-id-123', mode: 'auto' });
  assert.equal(missingSpeaker.reason, 'speaker_selection_required');
  const unconfirmed = await api({ action: 'analyze_fireflies_session', profileId: 'prywatne',
    transcriptId: 'ff-fallback-1', driveFileId: 'drive-id-123', userSpeaker: 'Speaker 1', mode: 'auto' });
  assert.equal(unconfirmed.reason, 'speaker_selection_required');
  const invalidSpeaker = await api({ action: 'analyze_fireflies_session', profileId: 'prywatne',
    transcriptId: 'ff-fallback-1', driveFileId: 'drive-id-123', userSpeaker: 'Someone else', speakerConfirmed: true, mode: 'auto' });
  assert.equal(invalidSpeaker.reason, 'speaker_selection_invalid');
  const unknownSpeaker = await api({ action: 'analyze_fireflies_session', profileId: 'prywatne',
    transcriptId: 'ff-fallback-1', userSpeaker: 'Unknown', speakerConfirmed: true, mode: 'text_only' });
  assert.equal(unknownSpeaker.reason, 'speaker_selection_required');

  // 1. mode='auto' falls back cleanly to text_only instead of failing
  const autoRes = await api({
    action: 'analyze_fireflies_session',
    profileId: 'prywatne',
    transcriptId: 'ff-fallback-1',
    driveFileId: 'drive-id-123',
    userSpeaker: 'Speaker 1',
    speakerConfirmed: true,
    mode: 'auto',
    executionMode: 'sync',
    recordingConsent: true,
    cloudAiAuthorized: true
  });
  assert.equal(autoRes.ok, true);
  assert.equal(autoRes.audioFallbackReason, 'gdrive_auth_required');
  assert.equal(autoRes.result.status, 'completed');

  // 2. strict audio_plus_transcript throws explicit gdrive_auth_required (never masked)
  await assert.rejects(
    () => api({
      action: 'analyze_fireflies_session',
      profileId: 'prywatne',
      transcriptId: 'ff-fallback-1',
      driveFileId: 'drive-id-123',
      userSpeaker: 'Speaker 1',
      speakerConfirmed: true,
      mode: 'audio_plus_transcript',
      executionMode: 'sync',
      recordingConsent: true,
      cloudAiAuthorized: true
    }),
    /gdrive_auth_required/
  );

  // 3. server.mjs /coach preserves AbortError -> ai_request_timeout and gdrive_auth_required instead of calendar_failed
  const fakeArchive = { list: () => ({ entries: [], state: {} }) };
  const srv = await serveCalendar(fakeArchive, {}, {
    coachHandler: async (payload) => {
      if (payload.kind === 'abort') {
        const err = Error('This operation was aborted');
        err.name = 'AbortError';
        throw err;
      }
      throw Error('gdrive readonly 401 unauthorized');
    }
  });
  try {
    const [origin, session] = srv.url.split('/#');
    const rAbort = await fetch(`${origin}/coach`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-FF-Calendar': session },
      body: JSON.stringify({ kind: 'abort' })
    });
    assert.equal(rAbort.status, 400);
    assert.equal((await rAbort.json()).error, 'ai_request_timeout');

    const rDrive = await fetch(`${origin}/coach`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-FF-Calendar': session },
      body: JSON.stringify({ kind: 'drive' })
    });
    assert.equal(rDrive.status, 400);
    assert.equal((await rDrive.json()).error, 'gdrive_auth_required');
  } finally {
    srv.server.closeAllConnections();
    srv.server.close();
  }
});

test('FF-239: text_only receives buildHybridTerraInstruction + TERRA_REPORT_JSON_SCHEMA and normalizes dimensions uniformly', async () => {
  assert.deepEqual(normalizeExecutiveDimensions({ clarity: 4.5, conciseness: { score: 2, evidenceQuote: 'No w sumie...', assessment: 'Za dlugi wstep' } }), {
    clarity: { score: 4.5, evidenceQuote: '', assessment: '' },
    conciseness: { score: 2, evidenceQuote: 'No w sumie...', assessment: 'Za dlugi wstep' }
  });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-239-'));
  const vault = new CoachProfileVault({ rootDir: dir, masterSecret: 'secret-ff239-test-0123456789' });
  const cfg = readCoachBudgetConfig(path.resolve(import.meta.dirname, '..', '..', 'config', 'coach-budget-2026-12-13.json'), { today: '2026-12-15' });
  const guard = new CoachBudgetGuard({ config: cfg, ledgerPath: path.join(dir, 'ledger.json') });

  vault.saveEncryptedRecord({
    profileId: 'prywatne',
    kind: 'reports',
    recordId: 'prior_ff239',
    payload: {
      title: 'Poprzednie spotkanie',
      report: {
        reportId: 'rep-prior',
        generatedAtUtc: '2026-12-14T10:00:00.000Z',
        executiveCoach: { dominantHabit: { name: 'Hedging przed rekomendacja' } },
        postMeetingSummary: { topImprovements: ['BLUF w 1 zdaniu'], nextDayDrill: 'BLUF 30s' }
      }
    }
  });

  let capturedCall = null;
  const fakeTerraProvider = {
    providerName: 'openai_terra',
    modelId: 'gpt-6.1-terra',
    async analyze(opts) {
      capturedCall = opts;
      return {
        provider: 'openai_terra',
        modelId: 'gpt-6.1-terra',
        mode: 'text_only',
        usage: { input_tokens: 400, output_tokens: 200 },
        rawReport: {
          executiveCoach: {
            overallScore: 4.0,
            summary: 'Dobra teza na starcie, ale za duzo trybu przypuszczajacego.',
            recommendedFrameworks: ['BLUF'],
            dimensions: {
              clarity: { score: 4.5, evidenceQuote: 'Rekomenduje start od stycznia za 140 PLN.', assessment: 'Konkretny start.' },
              conciseness: { score: 2.5, evidenceQuote: 'No w sumie moze ewentualnie sprobujmy.', assessment: 'Nadmiar zmiekczaczy.' },
              executivePresence: { score: 4.0, evidenceQuote: 'Rekomenduje start od stycznia za 140 PLN.', assessment: 'Pewny ton.' },
              decisionCommunication: { score: 4.5, evidenceQuote: 'Rekomenduje start od stycznia za 140 PLN.', assessment: 'Jasny termin.' }
            },
            dominantHabit: { name: 'Zmiekczacze przed decyzja', count: 2, businessImpact: 'Opoznia zgode.', weeklyRule: 'Zaczynaj od czasownika decyzyjnego.' },
            continuityCheck: { previousFocus: 'Hedging przed rekomendacja', observedOnThisMeeting: 'Lepsze otwarcie BLUF.', verdict: 'Poprawa' },
            rewrites: [{
              timestampMs: 5000,
              originalUtterance: 'No w sumie moze ewentualnie sprobujmy od stycznia za 140 PLN.',
              improvedExecutiveVersion: 'Rekomenduje start od stycznia za 140 PLN.',
              directiveVersion: 'Startujemy w styczniu za 140 PLN.',
              collaborativeVersion: 'Czy akceptujecie start w styczniu przy stawce 140 PLN?',
              powerPhrase: 'Rekomenduje start w styczniu.',
              interlocutorEffect: 'Klient przeszedl od razu do harmonogramu.',
              framework: 'BLUF',
              category: 'Assertywnosc',
              weaknessReason: 'Potrojne zmiekczenie podkopuje pewnosc rekomendacji.',
              rationale: 'Usuniecie waty skraca dyskusje.'
            }]
          },
          polishCoach: { status: 'evaluated', overallScore: 4.0, dictionScore: null, clarityScore: 4.0, corpSpeakCount: 0, observations: ['Ogranicz partykuly moze/chyba.'] },
          meetingPerformanceCoach: { overallScore: 4.0, goalAchieved: true, ownersAssigned: true, deadlinesSpecified: true, openDecisions: [], estimatedWasteMinutes: 4 },
          postMeetingSummary: { topImprovements: ['Mniej zmiekczaczy'], topActions: ['Zacznij od decyzji'], nextDayDrill: 'Nagraj 30s bez slowa moze.' }
        }
      };
    }
  };

  const orch = new CoachOrchestrator({
    budgetGuard: guard,
    vault,
    provider: fakeTerraProvider,
    stateDir: path.join(dir, 'state')
  });

  const res = await orch.runPipeline({
    meetingId: 'mtg-239',
    title: 'Test FF-239',
    explicitProfile: 'prywatne',
    recordingConsent: true,
    cloudAiAuthorized: true,
    transcriptText: 'Speaker 1 00:05: No w sumie moze ewentualnie sprobujmy od stycznia za 140 PLN. Rekomenduje start od stycznia za 140 PLN.',
    userSpeaker: 'Speaker 1',
    language: 'pl',
    mode: 'text_only',
    executionMode: 'sync'
  });

  assert.equal(res.status, 'completed');
  assert.ok(capturedCall.instruction.includes('PREVIOUS_LESSON_GOALS'));
  assert.ok(capturedCall.instruction.includes('never force a spread, null without evidence'));
  assert.equal(capturedCall.responseSchema, TERRA_REPORT_JSON_SCHEMA);
  assert.equal(res.report.executiveCoach.dimensions.conciseness.score, 2.5);
  assert.equal(res.report.executiveCoach.dimensions.conciseness.evidenceQuote, 'No w sumie moze ewentualnie sprobujmy.');
  assert.equal(res.report.voiceCoach.status, 'not_evaluated');
});

test('FF-249: 13 MiB WAV uploads via /v1/files and OpenAI Batch API uses .jsonl + input_file_id + polls output_file_id', async () => {
  assert.equal(MAX_INLINE_AUDIO_BYTES, 12 * 1024 * 1024);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-249-'));
  const bigWav = path.join(dir, 'clip-13mb.wav');
  const wavHdr = Buffer.alloc(44);
  wavHdr.write('RIFF', 0, 'ascii');
  wavHdr.writeUInt32LE(13 * 1024 * 1024 - 8, 4);
  wavHdr.write('WAVE', 8, 'ascii');
  wavHdr.write('fmt ', 12, 'ascii');
  wavHdr.writeUInt32LE(16, 16);
  wavHdr.writeUInt16LE(1, 20);
  wavHdr.writeUInt16LE(1, 22);
  wavHdr.writeUInt32LE(16000, 24);
  wavHdr.writeUInt32LE(32000, 28);
  wavHdr.writeUInt16LE(2, 32);
  wavHdr.writeUInt16LE(16, 34);
  wavHdr.write('data', 36, 'ascii');
  wavHdr.writeUInt32LE(13 * 1024 * 1024 - 44, 40);
  const fd = fs.openSync(bigWav, 'w');
  fs.writeSync(fd, wavHdr);
  fs.ftruncateSync(fd, 13 * 1024 * 1024);
  fs.closeSync(fd);

  const uploadedPurposes = [];
  let uploadedJsonlBody = '';
  let batchCreatePayload = null;
  let pollStep = 0;
  const deletedFileIds = [];

  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    const m = String(init.method || 'GET').toUpperCase();
    if (u === 'https://api.openai.com/v1/files' && m === 'POST') {
      const purpose = init.body.get('purpose');
      uploadedPurposes.push(purpose);
      if (purpose === 'batch') {
        uploadedJsonlBody = await init.body.get('file').text();
        return { ok: true, status: 200, async json() { return { id: 'file-batch-jsonl-1' }; } };
      }
      return { ok: true, status: 200, async json() { return { id: 'file-audio-13mb' }; } };
    }
    if (u === 'https://api.openai.com/v1/batches' && m === 'POST') {
      batchCreatePayload = JSON.parse(init.body);
      return { ok: true, status: 200, async json() { return { id: 'batch_ff249_1', status: 'validating' }; } };
    }
    if (u === 'https://api.openai.com/v1/batches/batch_ff249_1' && m === 'GET') {
      pollStep += 1;
      if (pollStep === 1) {
        return { ok: true, status: 200, async json() { return { id: 'batch_ff249_1', status: 'in_progress' }; } };
      }
      return { ok: true, status: 200, async json() { return { id: 'batch_ff249_1', status: 'completed', output_file_id: 'file-out-249' }; } };
    }
    if (u === 'https://api.openai.com/v1/files/file-out-249/content' && m === 'GET') {
      const line = JSON.stringify({
        custom_id: JSON.parse(uploadedJsonlBody.trim()).custom_id,
        response: {
          status_code: 200,
          body: {
            output_text: JSON.stringify({
              voiceCoach: {
                status: 'evaluated',
                objectiveMeasurements: { fillerWordCount: 1 },
                subjectiveObservations: { dictionScore: 4.5, intonationScore: 4.0, sentenceEndingsQualityScore: 4.0, notes: ['00:05–00:12 – pewne zakonczenie frazy.'] }
              }
            }),
            usage: { input_tokens: 900, output_tokens: 180 }
          }
        }
      });
      return { ok: true, status: 200, async text() { return `${line}\n`; } };
    }
    if (u.startsWith('https://api.openai.com/v1/files/') && m === 'DELETE') {
      deletedFileIds.push(u.split('/').pop());
      return { ok: true, status: 200, async json() { return { deleted: true }; } };
    }
    throw Error(`unexpected_fetch:${m}:${u}`);
  };

  const vault = new CoachProfileVault({ rootDir: dir, masterSecret: 'secret-ff249-test-0123456789' });
  const cfg = readCoachBudgetConfig(path.resolve(import.meta.dirname, '..', '..', 'config', 'coach-budget-2026-12-13.json'), { today: '2026-12-15' });
  const guard = new CoachBudgetGuard({ config: cfg, ledgerPath: path.join(dir, 'ledger.json') });
  const astra = new AstraAudioProvider({ apiKey: 'sk-proj-test-ff249', fetchImpl: mockFetch });
  assert.equal(astra.providerName, 'openai_astra');
  const orch = new CoachOrchestrator({
    budgetGuard: guard,
    vault,
    provider: {
      providerName: 'openai_terra',
      modelId: 'gpt-6.1-terra',
      async analyze() {
        return { provider: 'openai_terra', modelId: 'gpt-6.1-terra', usage: { input_tokens: 100, output_tokens: 80 }, rawReport: { executiveCoach: { overallScore: 4.0, summary: 'OK', dimensions: { clarity: 4.0 }, rewrites: [] } } };
      }
    },
    audioProvider: astra,
    stateDir: path.join(dir, 'state')
  });

  const queued = await orch.runPipeline({
    meetingId: 'mtg-249',
    title: 'Test Batch FF-249',
    explicitProfile: 'prywatne',
    recordingConsent: true,
    cloudAiAuthorized: true,
    audioFilePath: bigWav,
    transcriptText: 'Speaker 1 00:05: Testujemy batch API.',
    userSpeaker: 'Speaker 1',
    executionMode: 'batch'
  });

  assert.equal(queued.status, 'queued_batch');
  assert.equal(queued.batchId, 'batch_ff249_1');
  const publicState=fs.readFileSync(path.join(dir,'state',queued.jobId+'.state.json'),'utf8');
  assert.equal(JSON.parse(publicState).sealed,true);
  assert.doesNotMatch(publicState,/Testujemy|terraRawReport|transcriptText|batch_ff249_1/);
  assert.equal(orch.listQueuedBatchJobs().length,1);
  assert.deepEqual(uploadedPurposes, ['user_data', 'batch']);
  assert.deepEqual(batchCreatePayload, { input_file_id: 'file-batch-jsonl-1', endpoint: '/v1/responses', completion_window: '24h' });
  const jsonlObj = JSON.parse(uploadedJsonlBody.trim());
  assert.equal(jsonlObj.url, '/v1/responses');
  assert.equal(jsonlObj.body.input[1].content[0].type, 'input_audio');
  assert.equal(jsonlObj.body.input[1].content[0].file_id, 'file-audio-13mb');
  assert.equal(deletedFileIds.length, 0, 'Queued batch must keep remote files until completion');

  const firstPoll = await orch.pollBatchJob({ jobId: queued.jobId });
  assert.equal(firstPoll.status, 'queued_batch');
  assert.equal(firstPoll.batchStatus, 'in_progress');

  const donePoll = await orch.pollBatchJob({ jobId: queued.jobId });
  assert.equal(donePoll.status, 'completed');
  assert.equal(donePoll.report.analysisProvider, 'openai_astra_batch');
  assert.equal(donePoll.report.analysisModelId, 'gpt-6.3-astra');
  assert.equal(donePoll.report.voiceCoach.audioQualityBlocked,true);
  assert.equal(donePoll.report.voiceCoach.subjectiveObservations.dictionScore, null);
  assert.ok(deletedFileIds.includes('file-batch-jsonl-1'));
  assert.ok(deletedFileIds.includes('file-out-249'));
  assert.ok(deletedFileIds.includes('file-audio-13mb'));
});

test('FF-240: spectral warmth/centroid differentiates warm vs bright voice and poor quality blocks timbre scores', () => {
  const sr = 16000;
  const makeTone = (freqHz, amp = 9000) => {
    const buf = new Int16Array(sr * 2);
    for (let i = Math.round(0.4 * sr); i < sr * 2; i += 1) {
      buf[i] = Math.round(amp * Math.sin((2 * Math.PI * freqHz * i) / sr));
    }
    return buf;
  };
  const warmRes = computeVadAndAcoustics({ pcm16Samples: makeTone(220), sampleRateHz: sr });
  const sharpRes = computeVadAndAcoustics({ pcm16Samples: makeTone(1950), sampleRateHz: sr });

  assert.ok(warmRes.objectiveMetrics.spectralCentroidHz > 0);
  assert.ok(warmRes.objectiveMetrics.spectralCentroidHz < sharpRes.objectiveMetrics.spectralCentroidHz);
  assert.ok(warmRes.objectiveMetrics.warmthLowBandRatio > sharpRes.objectiveMetrics.warmthLowBandRatio);
  assert.ok(warmRes.objectiveMetrics.pitchStabilityPct >= 90);

  const poorDraft = buildLocalCoachDraft({
    meetingId: 'mtg-poor-240',
    profileId: 'prywatne',
    mode: 'audio_plus_transcript',
    transcriptText: 'Speaker 1 00:02: Testujemy barwe glosu przy zlym mikrofonie.',
    userSpeaker: 'Speaker 1',
    durationMs: 10_000,
    acousticMetrics: { ...warmRes.objectiveMetrics, qualityGrade: 'poor', paceWpm: 140 },
    hasAudio: true,
    rawAiReport: {
      voiceCoach: {
        status: 'evaluated',
        subjectiveObservations: { dictionScore: 4.5, timbreScore: 4.5, timbreSummary: 'Nie powinno przejsc przy poor.' }
      }
    }
  });
  assert.equal(poorDraft.voiceCoach.audioQualityBlocked, true);
  assert.equal(poorDraft.voiceCoach.subjectiveObservations.timbreScore, null);
  assert.match(poorDraft.voiceCoach.subjectiveObservations.timbreSummary, /niewystarczaj/i);
});

test('FF-241/242/243: rhetoric metrics, waste fallback, bilingual PL/EN AI rewrites, fuzzy [MM:SS] & continuity work end-to-end', () => {
  const transcript = [
    'Speaker 1 00:10: No w sumie chyba mozemy ewentualnie zrobic wdrozenie w piątek dla klienta?',
    'Speaker 1 00:25: Actually we are implementing this module since 3 weeks and the timeline is fixed on 15 May for 140 PLN.',
    'Speaker 1 00:40: Jak mozemy przyspieszyc odbior bez ryzyka regresji?',
    'Speaker 2 01:15: OK, zaakceptowane.'
  ].join('\n');

  const rm = computeRhetoricMetrics({ transcriptText: transcript, userSpeaker: 'Speaker 1', durationMs: 90_000 });
  assert.ok(rm.talkSharePct > 80);
  assert.ok(rm.hedgingCount >= 4);
  assert.ok(rm.hedgingPer100Words > 5);
  assert.equal(rm.openQuestionCount, 1);
  assert.ok(rm.longestMonologueSec >= 20);
  assert.equal(rm.blufLatencyAvgSec,null);

  const prevReport = {
    reportId: 'rep-prev',
    executiveCoach: { overallScore: 3.5, dominantHabit: { name: 'Hedging przed teza' } },
    postMeetingSummary: { topImprovements: ['Skracac wstepy BLUF'] }
  };

  const draft = buildLocalCoachDraft({
    meetingId: 'mtg-rhetoric-241',
    profileId: 'onedynamics',
    mode: 'audio_plus_transcript',
    transcriptText: transcript,
    userSpeaker: 'Speaker 1',
    durationMs: 60_000,
    acousticMetrics: {
      paceWpm: 146, avgPauseMs: 520, pitchMeanHz: 132, pitchStdDevHz: 34, pitchStabilityPct: 92,
      spectralCentroidHz: 620, warmthLowBandRatio: 1.45, paceSpikeCount: 0, dynamicRangeDb: 18,
      hesitationCount: 1, rhetoricalCount: 3, snrDb: 24, qualityGrade: 'good'
    },
    hasAudio: true,
    previousReport: prevReport,
    rawAiReport: {
      executiveCoach: {
        overallScore: 4.0,
        summary: 'Wyrazny progres BLUF, warto wyciac asekuracje na starcie.',
        dimensions: {
          clarity: { score: 4.5, evidenceQuote: 'Jak mozemy przyspieszyc odbior bez ryzyka regresji?', assessment: 'Dobre pytanie.' },
          conciseness: { score: 2.5, evidenceQuote: 'No w sumie chyba mozemy ewentualnie zrobic wdrozenie', assessment: 'Zbyt duzo waty.' },
          executivePresence: { score: 4.0, evidenceQuote: 'OK', assessment: 'Dobry ton.' },
          decisionCommunication: { score: 4.0, evidenceQuote: 'w piątek', assessment: 'Konkret.' }
        },
        rewrites: [{
          timestampMs: null,
          originalUtterance: 'No w sumie yyy chyba mozemy ewentualnie zrobic wdrozenie w piątek',
          improvedExecutiveVersion: 'W piątek chyba mozemy zrobic wdrozenie.',
          framework: 'BLUF',
          weaknessReason: 'Hedging obniza sile decyzji.',
          rationale: 'Prowadzenie od rekomendacji.'
        }]
      },
      voiceCoach: {
        status: 'evaluated',
        objectiveMeasurements: { fillerWordCount: 1 },
        subjectiveObservations: {
          dictionScore: 4.2,
          intonationScore: 4.0,
          sentenceEndingsQualityScore: 4.1,
          timbreScore: 4.2,
          timbreSummary: '00:10–00:40 – stabilny glos piersiowy z lekko przyspieszonym wstępem.',
          notes: [
            '00:10–00:25 – dobre podparcie oddechowe.',
            '09:59–10:15 – halucynowana notatka spoza nagrania.'
          ]
        }
      },
      englishCoach: {
        items: [{
          originalUtterance: 'we are implementing this module since 3 weeks',
          correctedVersion: 'we have been implementing this module for 3 weeks',
          professionalVersion: 'We have been implementing this module over the past three weeks.',
          executiveVersion: 'Implementation is entering week 3 with on-track milestones for 15 May.',
          errorExplanation: 'Polish present-tense calque ("od 3 tygodni"); requires Present Perfect Continuous + for.',
          grammarRule: 'Present Perfect Continuous + for/since',
          additionalExamples: ['We have been running this rollout for three weeks.'],
          drillExercise: 'Say the executive update 3 times in under 12 seconds.',
          asrSuspect: false
        }]
      },
      polishCoach: {
        status: 'evaluated',
        overallScore: 3.5,
        clarityScore: 3.5,
        corpSpeakCount: 1,
        observations: ['Usun zbitke „no w sumie chyba ewentualnie”.'],
        rewrites: [{
          timestampMs: null,
          originalUtterance: 'No w sumie chyba mozemy ewentualnie zrobic wdrozenie w piątek dla klienta?',
          conciseVersion: 'Chyba mozemy wdrozyc rozwiazanie w piątek.',
          executiveVersion: 'Rekomenduje wdrozenie produkcyjne w piątek.',
          category: 'precyzja',
          rationale: 'Jasny tryb decyzyjny.'
        }]
      },
      meetingPerformanceCoach: {
        overallScore: 3.5,
        goalAchieved: true,
        ownersAssigned: false,
        deadlinesSpecified: true,
        openDecisions: ['Brak właściciela odbioru na piątek'],
        estimatedWasteMinutes: 0
      },
      postMeetingSummary: {
        topImprovements: ['Wycinanie hedgingu'],
        topActions: ['Rozpoczynaj status od tezy'],
        nextDayDrill: 'Powiedz aktualizacje statusu bez slowa chyba/moze.'
      }
    }
  });

  // Fuzzy timestamp matched despite "yyy" filler and punctuation variance
  assert.equal(draft.executiveCoach.rewrites.length, 1);
  assert.equal(draft.executiveCoach.rewrites[0].timestampMs, 10_000);
  // Out-of-bounds voice note (09:59 > 60s duration) stripped cleanly
  assert.equal(draft.voiceCoach.subjectiveObservations.notes.length, 1);
  // Continuity auto-filled from previousReport
  assert.equal(draft.executiveCoach.continuityCheck.previousFocus, 'Hedging przed teza');
  assert.equal(draft.executiveCoach.continuityCheck.verdict, 'Poprawa');
  assert.equal(draft.meetingPerformanceCoach.estimatedWasteMinutes,0);
  assert.equal(draft.meetingPerformanceCoach.estimatedWasteCostPln,0);
  // Polish & English coaching fields
  assert.equal(draft.polishCoach.dictionScore, 4);
  assert.equal(draft.polishCoach.rewrites.length, 1);
  assert.equal(draft.polishCoach.rewrites[0].timestampMs, 10_000);
  assert.equal(draft.polishCoach.rewrites[0].executiveVersion,null,'an uncertain possibility cannot become a recommendation');
  assert.ok(draft.englishCoach.items.some(i => /Present Perfect Continuous/i.test(i.grammarRule)));
  // FF-244 measurable drillSpec
  assert.ok(draft.postMeetingSummary.drillSpec.passCriteria.length > 10);
  assert.ok(draft.postMeetingSummary.drillSpec.targetDurationSec >= 15);

  // FF-245 must reject a foreign quote and a fabricated time.
  const passAudit = auditCoachReportQuality(draft, {
    transcriptText: transcript,
    durationMs: 60_000,
    requireContinuity: true
  });
  assert.equal(passAudit.goNoGo,'NO_GO');
  assert.ok(passAudit.violations.includes('evidence:dimension_without_evidence'));
  assert.ok(passAudit.violations.includes('evidence:coverage_notes'));
});

test('FF-244 / FF-245: TrainingPlanner persists passCriteria and rubric auditor rejects flat 3/5 or leaked text_only metrics', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-244-245-'));
  const vault = new CoachProfileVault({ rootDir: dir, masterSecret: 'secret-ff244-test-0123456789' });
  const planner = new TrainingPlanner({ vault });
  const cardRes = planner.addCustomCard({
    profileId: 'prywatne',
    category: 'bluf_summary',
    prompt: 'Powiedz decyzje w pierwszych 5 sekundach.',
    passCriteria: 'Czas <= 25 s · tempo 135–155 WPM · zero wypełniaczy',
    targetDurationSec: 25,
    referenceExcerpt: 'Rekomenduje uruchomienie wdrozenia we wtorek.'
  });
  assert.equal(cardRes.added, true);
  assert.equal(cardRes.card.passCriteria, 'Czas <= 25 s · tempo 135–155 WPM · zero wypełniaczy');
  assert.equal(cardRes.card.targetDurationSec, 25);

  const flatBadReport = {
    analysisMode: 'text_only',
    executiveCoach: {
      overallScore: 3,
      dimensions: { clarity: 3, conciseness: 3, executivePresence: 3, decisionCommunication: 3 },
      rewrites: []
    },
    voiceCoach: { status: 'evaluated', objectiveMeasurements: { paceWpm: 150 }, subjectiveObservations: {} },
    englishCoach: { status: 'not_applicable', items: [] },
    polishCoach: { status: 'evaluated', observations: [] },
    meetingPerformanceCoach: {},
    postMeetingSummary: {}
  };
  const failAudit = auditCoachReportQuality(flatBadReport);
  assert.equal(failAudit.goNoGo, 'NO_GO');
  assert.ok(failAudit.violations.includes('text_only_voice_metrics_not_blocked'));
  assert.ok(failAudit.violations.includes('flat_3_of_5_scores_without_evidence'));

  const suite = auditCoachReportSuite([{ id: 'bad-1', report: flatBadReport }]);
  assert.equal(suite.goNoGo, 'NO_GO');
  assert.equal(suite.goCount, 0);
});

test('FF-250 / FF-247: 0-config local Drive scan, post-meeting queue with +/-3m audio match, consent gate, OAuth clientId & theme persistence', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-250-247-'));
  const driveLocalDir = path.join(dir, 'MyDrive', 'Fireflies');
  fs.mkdirSync(driveLocalDir, { recursive: true });
  const matchedMp3 = path.join(driveLocalDir, 'alfavox-sync-recent.mp3');
  fs.writeFileSync(matchedMp3, Buffer.from([0xff, 0xfb, 0x90, 0x00, 1, 2, 3, 4]));
  const endedMs = Date.now();
  fs.utimesSync(matchedMp3, new Date(endedMs - 45_000), new Date(endedMs - 45_000));

  const vault = new CoachProfileVault({
    rootDir: path.join(dir, 'vault'),
    masterSecret: 'secret-ff250-247-0123456789'
  });
  const guard = new CoachBudgetGuard({
    config: readCoachBudgetConfig(path.resolve('config/coach-budget-2026-12-13.json'), { today: '2026-12-14' }),
    ledgerPath: path.join(dir, 'ledger.json')
  });
  const trainingPlanner = new TrainingPlanner({ vault });
  const settingsPath = path.join(dir, 'coach-settings.json');
  let pipelineCalls = 0;
  let pipelineStatus = 'blocked_speaker_isolation';
  const mockOrchestrator = {
    async runPipeline(params) {
      pipelineCalls += 1;
      return {
        status: pipelineStatus,
        recordId: 'rec-queue-1',
        profileId: params.explicitProfile,
        mode: params.mode
      };
    }
  };
  const api = createCoachApiHandler({
    vault,
    budgetGuard: guard,
    trainingPlanner,
    orchestrator: mockOrchestrator,
    localAudioDirs: [driveLocalDir],
    settingsPath,
    oauthLoopbackFn: async ({ clientId }) => ({
      clientId,
      accessToken: 'acc-tok',
      refreshToken: 'ref-tok',
      expiresAtMs: Date.now() + 3600_000
    })
  });

  // 1. 0-config local Drive auto-detect without OAuth
  const scanRes = await api({ action: 'auto_detect_drive_dirs', profileId: 'alfavox' });
  assert.equal(scanRes.ok, true);
  assert.ok(scanRes.audioFilesCount >= 1);
  assert.ok(scanRes.sampleFiles.some(f => f.name === 'alfavox-sync-recent.mp3'));

  // 2. Ambiguous profile vs clear client match + +/- 3 min audio pairing + cost pre-estimate
  const ambigRes = await api({
    action: 'enqueue_post_meeting_candidate',
    id: 'cand-ambig',
    title: 'OneDynamics i Alfavox alignment',
    endedAtMs: endedMs,
    transcriptText: 'Iwo 00:10: Prosze o decyzje w sprawie architektury integracji.'
  });
  assert.equal(ambigRes.ok, true);
  assert.equal(ambigRes.candidate.profileAmbiguous, true);
  assert.equal(ambigRes.candidate.hasAudio, true);
  assert.equal(ambigRes.candidate.matchedAudioName, 'alfavox-sync-recent.mp3');
  assert.ok(ambigRes.candidate.estimateUsd !== null);

  // 3. Explicit consent gate blocks analysis before user approval
  const blockedRes = await api({
    action: 'analyze_post_meeting_candidate',
    candidateId: 'cand-ambig',
    profileId: 'alfavox',
    recordingConsent: false,
    cloudAiAuthorized: true
  });
  assert.equal(blockedRes.ok, false);
  assert.equal(blockedRes.reason, 'coach_consent_required');
  assert.equal(pipelineCalls, 0);

  // A blocked run must stay in the queue so it can be fixed and retried.
  const isolationBlocked = await api({
    action: 'analyze_post_meeting_candidate', candidateId: 'cand-ambig', profileId: 'alfavox',
    recordingConsent: true, cloudAiAuthorized: true
  });
  assert.equal(isolationBlocked.ok, false);
  assert.equal(isolationBlocked.status, 'blocked_speaker_isolation');
  assert.equal((await api({ action: 'list_post_meeting_queue', profileId: 'alfavox' })).items.length, 1);

  // 4. Successfully completed analysis removes item from queue
  pipelineStatus = 'completed';
  const runRes = await api({
    action: 'analyze_post_meeting_candidate',
    candidateId: 'cand-ambig',
    profileId: 'alfavox',
    recordingConsent: true,
    cloudAiAuthorized: true
  });
  assert.equal(runRes.ok, true);
  assert.equal(runRes.analyzedProfileId, 'alfavox');
  assert.equal(pipelineCalls, 2);
  const qAfter = await api({ action: 'list_post_meeting_queue', profileId: 'alfavox' });
  assert.equal(qAfter.items.length, 0);
  await api({ action: 'enqueue_post_meeting_candidate', id: 'cand-queued', title: 'Alfavox', endedAtMs: endedMs });
  pipelineStatus = 'queued_batch';
  const queued = await api({ action: 'analyze_post_meeting_candidate', candidateId: 'cand-queued', profileId: 'alfavox', recordingConsent: true, cloudAiAuthorized: true });
  assert.equal(queued.ok, true);
  assert.equal((await api({ action: 'list_post_meeting_queue', profileId: 'alfavox' })).items.length, 0);

  // 5. OAuth clientId + uiTheme persisted in settings (FF-250 & FF-247)
  const oaRes = await api({ action: 'connect_drive_oauth', clientId: 'custom-cid.apps.googleusercontent.com' });
  assert.equal(oaRes.ok, true);
  const themeRes = await api({ action: 'update_coach_settings', uiTheme: 'light' });
  assert.equal(themeRes.coachSettings.uiTheme, 'light');
  const saved = readCoachSettings(settingsPath);
  assert.equal(saved.driveOauthClientId, 'custom-cid.apps.googleusercontent.com');
  assert.equal(saved.uiTheme, 'light');

  // 6. Web player must use custom .ff-audio-player rather than native grey <audio controls>
  const coachSrc = fs.readFileSync(path.resolve('integration/calendar/web/coach.mjs'), 'utf8');
  assert.ok(coachSrc.includes('ff-audio-player'));
  assert.equal(coachSrc.includes('audio.controls = true'), false);
});

