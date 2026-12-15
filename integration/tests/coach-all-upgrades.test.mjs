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
import { CoachOrchestrator } from '../coach/coach-orchestrator.mjs';
import { MockOfflineProvider } from '../coach/speech-analysis-provider.mjs';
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
  assert.equal(benchRes.benchmark.variants.transcript_only.goNoGo, 'GO');
  assert.equal(benchRes.benchmark.variants.specialist_acoustics.goNoGo, 'GO');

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
    driveDownloadFn: async () => {
      throw Error('Command failed: gdrive readonly download unauthorized 401');
    }
  });

  // 1. mode='auto' falls back cleanly to text_only instead of failing
  const autoRes = await api({
    action: 'analyze_fireflies_session',
    profileId: 'prywatne',
    transcriptId: 'ff-fallback-1',
    driveFileId: 'drive-id-123',
    userSpeaker: 'Speaker 1',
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
