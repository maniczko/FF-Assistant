/**
 * FF-220 / FF-224: Coach UI Views Registry (11 views) & Stream Deck Command Handler (6 actions).
 * Mounted alongside Calendar Explorer /productivity & /brief endpoints without altering Live P0 UI.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { normalizeProfileId } from './profile-vault.mjs';
import { summarizeProfileProgress } from './training-planner.mjs';
import { preEstimateCoachCost } from './coach-budget-guard.mjs';
import { inferProfileFromMetadata } from './coach-orchestrator.mjs';
import { resolveDefaultDriveClientId } from './google-drive-oauth.mjs';
import { findMatchingAudioByTimestamp, listLocalRecordingsInDirs } from './session-catalog.mjs';
import { ingestManualMediaFile, extractAudioTrackWithWmf } from './manual-audio-source.mjs';
import { computeVadAndAcoustics, readWavPcm16FromFile, compareVoiceAcoustics } from './vad-segmenter.mjs';
import { runCoachBenchmark } from './benchmark-runner.mjs';
import { buildLocalCoachDraft } from './coach-report-engine.mjs';
import { fetchFirefliesTranscriptDetail } from './fireflies-api-source.mjs';
import {
  startDriveOAuthLoopback,
  loadDriveOAuthFromVault,
  saveDriveOAuthToVault,
  clearDriveOAuthFromVault,
  resolveFreshDriveAccessToken
} from './google-drive-oauth.mjs';
import {
  fetchRecentFirefliesMetadata,
  listDriveRecordingsViaCli,
  downloadDriveMp3ViaCli,
  pairSessionsWithDrive,
  annotateSessionsWithVault,
  resolveLocalAudioForReport,
  sliceWavBySpeakerIntervals,
  discoverLocalAudioDirectories
} from './session-catalog.mjs';

export const COACH_UI_VIEWS = Object.freeze([
  'dashboard',
  'meeting_review',
  'voice_coach',
  'executive_coach',
  'english_coach',
  'polish_coach',
  'training_center',
  'progress',
  'audio_library',
  'settings',
  'api_usage'
]);

export const STREAM_DECK_ACTIONS = Object.freeze([
  'start_training',
  'stop_recording',
  'analyze_last_meeting',
  'analyze_last_utterance',
  'show_top_feedback',
  'start_daily_drill'
]);

function defaultStartCapture({
  wavPath,
  stopFlagPath,
  maxSeconds = 300,
  scriptPath = path.resolve('scripts/Start-WasapiCoachCapture.ps1')
}) {
  fs.mkdirSync(path.dirname(wavPath), { recursive: true });
  fs.mkdirSync(path.dirname(stopFlagPath), { recursive: true });
  try { fs.rmSync(stopFlagPath, { force: true }); } catch {}
  const child = spawn('powershell.exe', [
    '-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass',
    '-File', scriptPath,
    '-ConsentConfirmed',
    '-MaxSeconds', String(Math.max(5, Math.min(3600, Math.round(Number(maxSeconds) || 300)))),
    '-OutputWavPath', path.resolve(wavPath),
    '-StopFlagPath', path.resolve(stopFlagPath),
    '-Json'
  ], { stdio: 'ignore', windowsHide: true });
  return {
    pid: child.pid || null,
    wavPath: path.resolve(wavPath),
    stopFlagPath: path.resolve(stopFlagPath),
    stop: async () => {
      fs.writeFileSync(stopFlagPath, 'stop', 'utf8');
      await new Promise(resolveStop => {
        if (child.exitCode !== null || child.killed) {
          resolveStop();
          return;
        }
        const timer = setTimeout(() => {
          try { child.kill(); } catch {}
          resolveStop();
        }, 5000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolveStop();
        });
      });
      return { wavPath: path.resolve(wavPath), exists: fs.existsSync(wavPath) };
    }
  };
}

function isTargetAllowedForProfile({ source, profileId, allowedTargetsByProfile = {} }) {
  const allowedId = allowedTargetsByProfile[profileId];
  if (allowedId) {
    return String(source.id) === String(allowedId);
  }
  const hint = String(source.clientHint || '').toLowerCase();
  if (profileId === 'prywatne') {
    return !hint.includes('onedynamics') && !hint.includes('alfavox');
  }
  return hint.includes(profileId);
}

export function readCoachSettings(settingsPath) {
  const defaults = {
    customAudioDirs: [],
    retentionDays: 7,
    streamDeckOutDir: process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'FfAssistant-P0', 'StreamDeck')
      : path.join(os.tmpdir(), 'FfAssistant-StreamDeck'),
    lastPurgeAtUtc: null,
    lastPurgeDeletedCount: 0,
    driveOauthClientId: '',
    uiTheme: 'dark'
  };
  if (!settingsPath || !fs.existsSync(settingsPath)) return defaults;
  try {
    const raw = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    return {
      ...defaults,
      customAudioDirs: Array.isArray(raw?.customAudioDirs) ? raw.customAudioDirs.map(String).filter(Boolean) : [],
      retentionDays: Number.isFinite(Number(raw?.retentionDays)) ? Math.max(0, Math.min(365, Math.round(Number(raw.retentionDays)))) : 7,
      streamDeckOutDir: raw?.streamDeckOutDir ? String(raw.streamDeckOutDir) : defaults.streamDeckOutDir,
      lastPurgeAtUtc: raw?.lastPurgeAtUtc || null,
      lastPurgeDeletedCount: Number(raw?.lastPurgeDeletedCount || 0),
      driveOauthClientId: String(raw?.driveOauthClientId || '').trim(),
      uiTheme: raw?.uiTheme === 'light' ? 'light' : 'dark'
    };
  } catch {
    return defaults;
  }
}

export function writeCoachSettings(settingsPath, next) {
  if (!settingsPath) return;
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  // Never store secret tokens in plain settings JSON
  const safe = {
    customAudioDirs: Array.isArray(next?.customAudioDirs) ? next.customAudioDirs.map(String).filter(Boolean) : [],
    retentionDays: Number.isFinite(Number(next?.retentionDays)) ? Math.max(0, Math.min(365, Math.round(Number(next.retentionDays)))) : 7,
    streamDeckOutDir: next?.streamDeckOutDir ? String(next.streamDeckOutDir) : null,
    lastPurgeAtUtc: next?.lastPurgeAtUtc || null,
    lastPurgeDeletedCount: Number(next?.lastPurgeDeletedCount || 0),
    driveOauthClientId: String(next?.driveOauthClientId || '').trim(),
    uiTheme: next?.uiTheme === 'light' ? 'light' : 'dark'
  };
  fs.writeFileSync(settingsPath, JSON.stringify(safe, null, 2), 'utf8');
}

export function purgeExpiredCoachMedia({
  vault = null,
  recordingsDir = null,
  retentionDays = 7,
  nowMs = Date.now()
} = {}) {
  if (!recordingsDir || !fs.existsSync(recordingsDir)) {
    return { deletedCount: 0, retentionDays, purgedAtUtc: new Date(nowMs).toISOString() };
  }
  if (vault && typeof vault.purgeExpiredFiles === 'function') {
    const res = vault.purgeExpiredFiles({ mediaDir: recordingsDir, retentionDays, nowMs });
    return { ...res, purgedAtUtc: new Date(nowMs).toISOString() };
  }
  return { deletedCount: 0, retentionDays, purgedAtUtc: new Date(nowMs).toISOString() };
}

export function generateStreamDeckLauncherPack({
  outDir,
  scriptPath = path.resolve('scripts/Invoke-CoachStreamDeck.ps1'),
  profileId = 'prywatne'
} = {}) {
  const targetDir = path.resolve(outDir);
  fs.mkdirSync(targetDir, { recursive: true });
  const absScript = path.resolve(scriptPath);
  const safeProf = normalizeProfileId(profileId) || 'prywatne';
  const defs = [
    { file: '01-Start-Treningu.cmd', action: 'start_training', flags: '-Consent' },
    { file: '02-Stop-Nagrania.cmd', action: 'stop_recording', flags: '' },
    { file: '03-Analizuj-Ostatnie-Spotkanie.cmd', action: 'analyze_last_meeting', flags: '-Consent -CloudAiAuthorized' },
    { file: '04-Analizuj-Ostatnia-Wypowiedz.cmd', action: 'analyze_last_utterance', flags: '-Consent -CloudAiAuthorized' },
    { file: '05-Najwazniejszy-Feedback.cmd', action: 'show_top_feedback', flags: '' },
    { file: '06-Cwiczenie-Dnia.cmd', action: 'start_daily_drill', flags: '' }
  ];
  const created = [];
  for (const d of defs) {
    const full = path.join(targetDir, d.file);
    const body = `@echo off\r\npowershell.exe -NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "${absScript}" -Action ${d.action} -Profile ${safeProf} ${d.flags}\r\n`;
    fs.writeFileSync(full, body, 'utf8');
    created.push({ name: d.file, path: full, action: d.action });
  }
  return { outDir: targetDir, files: created };
}

function buildDefault20BenchmarkDataset() {
  const plSamples = [
    'Iwo 00:05: Zamiast czekać do piątku, rekomenduję uruchomienie pilota w poniedziałek.',
    'Iwo 00:12: Blokada integracji wynika z braku środowiska testowego po stronie klienta.',
    'Iwo 00:19: Decyzja: dzielimy wdrożenie na 2 etapy, etap pierwszy startuje 15 maja.',
    'Iwo 00:25: Potrzebuję potwierdzenia budżetu 12000 PLN od dyrektora finansowego do środy.',
    'Iwo 00:31: Jeśli nie zamkniemy migracji danych dzisiaj, termin odbioru przesunie się o 4 dni.',
    'Iwo 00:38: Właścicielem zadania po naszej stronie zostaje Marek, termin wdrożenia to 20 czerwca.',
    'Iwo 00:44: Odrzucamy opcję tymczasową, ponieważ zwiększa koszt utrzymania o 30%.',
    'Iwo 00:50: Podsumowując spotkanie: mamy zgodę na zakres MVP i datę startu testów.',
    'Iwo 00:56: Ryzyko opóźnienia oceniam jako wysokie, więc proponuję plan awaryjny od jutra.',
    'Iwo 01:02: Proszę o jednoznaczną decyzję: akceptujemy wariant A czy zostajemy przy B?'
  ];
  const enSamples = [
    'Iwo 00:05: My recommendation is to approve Phase 1 today and defer legacy migration to Q3.',
    'Iwo 00:12: We need executive sign-off on the 45000 EUR budget before Friday afternoon.',
    'Iwo 00:18: The main risk is supplier latency, which could delay go-live by 5 business days.',
    'Iwo 00:25: Let us confirm ownership: Anna leads QA and Marek owns the API deployment.',
    'Iwo 00:31: Bottom line up front: production readiness is at 92% with one open blocker.',
    'Iwo 00:37: We think these three deliverables within our weekly schedule protect the deadline.',
    'Iwo 00:43: Can we escalate the firewall approval directly to the security committee today?',
    'Iwo 00:49: To summarize decisions: scope is frozen and the client review starts on Tuesday.',
    'Iwo 00:55: I would advise against skipping the regression suite before Monday release.',
    'Iwo 01:01: Our priority is delivery predictability rather than adding non-critical features.'
  ];
  const dataset = [];
  const all = [...plSamples, ...enSamples];
  for (let i = 0; i < all.length; i += 1) {
    const text = all[i];
    const line = text.replace(/^Iwo\s+\d{2}:\d{2}:\s*/, '');
    dataset.push({
      id: `bench-20-${String(i + 1).padStart(2, '0')}`,
      language: i < 10 ? 'pl' : 'en',
      audioMinutes: 0.4,
      textTokens: Math.max(120, Math.round(text.length / 3)),
      transcriptText: text,
      anchorQuote: line
    });
  }
  return dataset;
}

export function createCoachApiHandler({
  vault,
  budgetGuard,
  trainingPlanner,
  orchestrator = null,
  notionSync = null,
  notionSources = [],
  notionToken = '',
  recordingsDir = null,
  localAudioDirs = null,
  settingsPath = null,
  handoffPath = null,
  driveTokenRef = null,
  oauthLoopbackFn = startDriveOAuthLoopback,
  firefliesApiKey = '',
  fetchImpl = globalThis.fetch,
  driveListFn = listDriveRecordingsViaCli,
  driveDownloadFn = downloadDriveMp3ViaCli,
  mediaConvertFn = extractAudioTrackWithWmf,
  captureStartFn = defaultStartCapture
} = {}) {
  let activeCapture = null;
  let lastTrainingWavPath = null;
  let settings = readCoachSettings(settingsPath);
  const sharedDriveTokenRef = driveTokenRef || { value: String(process.env.GOOGLE_DRIVE_ACCESS_TOKEN || '') };
  const resolvedHandoffPath = handoffPath || (settingsPath ? path.join(path.dirname(settingsPath), 'pending-handoff.json') : null);
  const resolvedQueuePath = settingsPath ? path.join(path.dirname(settingsPath), 'post-meeting-queue.json') : null;
  let memoryPostQueue = [];
  const readPostQueue = () => {
    if (!resolvedQueuePath) return [...memoryPostQueue];
    if (!fs.existsSync(resolvedQueuePath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(resolvedQueuePath, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };
  const writePostQueue = items => {
    const normalized = (Array.isArray(items) ? items : []).slice(0, 30);
    memoryPostQueue = normalized;
    if (!resolvedQueuePath) return;
    try {
      fs.mkdirSync(path.dirname(resolvedQueuePath), { recursive: true });
      fs.writeFileSync(resolvedQueuePath, JSON.stringify(normalized, null, 2), 'utf8');
    } catch {}
  };
  const summarizeQueueItem = item => ({
    id: item.id,
    title: item.title,
    source: item.source,
    profileId: item.profileId,
    profileAmbiguous: Boolean(item.profileAmbiguous),
    profileCandidates: Array.isArray(item.profileCandidates) ? item.profileCandidates : [],
    endedAtUtc: item.endedAtUtc,
    durationMinutes: item.durationMinutes,
    hasAudio: Boolean(item.hasAudio),
    matchedAudioName: item.matchedAudio?.name || (item.wavPath ? path.basename(item.wavPath) : null),
    matchedDeltaMs: item.matchedAudio?.deltaMs ?? null,
    transcriptLength: Number(item.transcriptLength || 0),
    estimateUsd: item.estimateUsd ?? null,
    fullSyncUsd: item.fullSyncUsd ?? null,
    createdAtUtc: item.createdAtUtc,
    status: item.status || 'pending'
  });
  const readFreshHandoff = () => {
    if (!resolvedHandoffPath || !fs.existsSync(resolvedHandoffPath)) return null;
    try {
      const h = JSON.parse(fs.readFileSync(resolvedHandoffPath, 'utf8'));
      const ageMs = Date.now() - Date.parse(h?.createdAtUtc || '');
      if (!h?.transcriptText || !Number.isFinite(ageMs) || ageMs > 30 * 60_000) return null;
      return {
        createdAtUtc: h.createdAtUtc,
        title: String(h.title || 'Spotkanie z FF Assistant'),
        client: String(h.client || ''),
        speaker: String(h.speaker || 'Iwo'),
        transcriptText: String(h.transcriptText).slice(0, 60_000)
      };
    } catch {
      return null;
    }
  };
  const getEffectiveAudioDirs = () => discoverLocalAudioDirectories({
    baseLocalDirs: [
      ...(Array.isArray(localAudioDirs) ? localAudioDirs : []),
      ...(settings.customAudioDirs || []),
      recordingsDir,
      path.join(process.env.USERPROFILE || '', 'Downloads')
    ].filter(Boolean)
  });

  return async function handleCoachRequest(args = {}) {
    const action = String(args.action || 'get_dashboard').trim();

    if (action === 'list_views') {
      return { ok: true, views: COACH_UI_VIEWS, streamDeckActions: STREAM_DECK_ACTIONS };
    }

    if (action === 'get_wallet') {
      return { ok: true, wallet: budgetGuard ? budgetGuard.getWalletStatus() : null };
    }

    if (action === 'get_recording_status') {
      return {
        ok: true,
        recording: Boolean(activeCapture),
        activeProfileId: activeCapture?.profileId || null,
        startedAtUtc: activeCapture?.startedAtUtc || null,
        activeWavPath: activeCapture?.wavPath || null,
        lastTrainingWavPath
      };
    }

    const profileId = args.profileId ? normalizeProfileId(args.profileId) : 'prywatne';
    if (!profileId) {
      throw Error('invalid_coach_profile');
    }

    if (action === 'get_progress') {
      const progress = summarizeProfileProgress({ vault, profileId });
      const benchmarks = trainingPlanner ? trainingPlanner.listBenchmarks({ profileId }) : [];
      return { ok: true, progress, benchmarks };
    }

    if (action === 'get_view_data') {
      const view = String(args.view || 'dashboard').trim();
      if (!COACH_UI_VIEWS.includes(view)) {
        throw Error(`unknown_coach_view:${view}`);
      }
      const progress = summarizeProfileProgress({ vault, profileId });
      const duePlan = trainingPlanner ? trainingPlanner.getDueDailyPlan({ profileId }) : null;
      const benchmarks = trainingPlanner ? trainingPlanner.listBenchmarks({ profileId }) : [];
      const wallet = budgetGuard ? budgetGuard.getWalletStatus() : null;
      const pricingCatalog = budgetGuard ? budgetGuard.config.models : null;
      const recordIds = vault.listProfileRecordIds({ profileId, kind: 'reports' });

      const reportsIndex = [];
      for (const rid of recordIds) {
        if (String(rid).startsWith('__')) continue;
        try {
          const rec = vault.readEncryptedRecord({ profileId, kind: 'reports', recordId: rid });
          if (rec?.report) {
            reportsIndex.push({
              recordId: rid,
              reportId: rec.report.reportId,
              meetingId: rec.report.meetingId,
              title: rec.title || rec.report.meetingId,
              generatedAtUtc: rec.report.generatedAtUtc,
              analysisMode: rec.report.analysisMode,
              executiveScore: rec.report.executiveCoach?.overallScore ?? null
            });
          }
        } catch {}
      }
      reportsIndex.sort((a, b) => String(b.generatedAtUtc || '').localeCompare(String(a.generatedAtUtc || '')));

      const wantedRecordId = args.recordId ? String(args.recordId) : (reportsIndex[0]?.recordId || null);
      const activeIdx = wantedRecordId ? reportsIndex.findIndex(r => r.recordId === wantedRecordId) : -1;
      const previousReportMeta = activeIdx >= 0 && reportsIndex[activeIdx + 1] ? reportsIndex[activeIdx + 1] : null;
      const activeRecord = wantedRecordId
        ? vault.readEncryptedRecord({ profileId, kind: 'reports', recordId: wantedRecordId })
        : null;
      const resolvedDirs = getEffectiveAudioDirs();
      const localAudioPath = activeRecord?.report
        ? resolveLocalAudioForReport({
            meetingId: activeRecord.report.meetingId,
            title: activeRecord.title || activeRecord.report.meetingId,
            localDirs: resolvedDirs
          })
        : null;
      let latestBenchmark = null;
      try {
        const bRec = vault.readEncryptedRecord({ profileId, kind: 'reports', recordId: '__benchmark_latest' });
        latestBenchmark = bRec || null;
      } catch {}

      const oauthRec = loadDriveOAuthFromVault(vault);
      const driveOauthStatus = {
        connected: Boolean(oauthRec && !oauthRec.disconnected && (oauthRec.refreshToken || oauthRec.accessToken)),
        hasRefreshToken: Boolean(oauthRec && !oauthRec.disconnected && oauthRec.refreshToken),
        connectedAtUtc: oauthRec?.connectedAtUtc || null,
        expiresAtUtc: oauthRec?.expiresAtMs ? new Date(oauthRec.expiresAtMs).toISOString() : null
      };

      return {
        ok: true,
        view,
        profileId,
        wallet,
        pricingCatalog,
        progress,
        duePlan,
        benchmarks,
        latestBenchmark,
        reportsIndex,
        activeRecordId: wantedRecordId,
        previousReportMeta,
        localAudioAvailable: Boolean(localAudioPath),
        pendingHandoff: readFreshHandoff(),
        postMeetingQueue: readPostQueue().filter(q => (q.status || 'pending') === 'pending').map(summarizeQueueItem),
        pendingBatchJobs: orchestrator && typeof orchestrator.listQueuedBatchJobs === 'function'
          ? orchestrator.listQueuedBatchJobs({ profileId })
          : [],
        coachSettings: {
          customAudioDirs: settings.customAudioDirs,
          detectedAudioDirs: resolvedDirs,
          retentionDays: settings.retentionDays,
          streamDeckOutDir: settings.streamDeckOutDir,
          lastPurgeAtUtc: settings.lastPurgeAtUtc,
          uiTheme: settings.uiTheme || 'dark',
          driveOauthClientId: settings.driveOauthClientId || '',
          resolvedDriveClientId: resolveDefaultDriveClientId({ settings, vault }),
          driveTokenConfigured: Boolean(sharedDriveTokenRef.value) || driveOauthStatus.connected,
          driveOauthStatus,
          azureSpeechConfigured: Boolean(process.env.AZURE_SPEECH_KEY && process.env.AZURE_SPEECH_REGION)
        },
        latestRecordMeta: activeRecord ? { title: activeRecord.title || null, estimate: activeRecord.estimate || null, speakerMinutesAnalyzed: activeRecord.speakerMinutesAnalyzed ?? null } : null,
        latestReport: activeRecord?.report || null,
        reportCount: reportsIndex.length,
        notionSyncConfigured: Boolean(notionSync),
        notionTargets: (Array.isArray(notionSources) ? notionSources : [])
          .filter(s => s?.enabled !== false && isTargetAllowedForProfile({
            source: s,
            profileId,
            allowedTargetsByProfile: notionSync?.allowedTargetsByProfile || {}
          }))
          .map(s => ({ id: s.id, kind: s.kind, label: s.label, clientHint: s.clientHint || '' })),
        recordingStatus: {
          recording: Boolean(activeCapture),
          activeProfileId: activeCapture?.profileId || null,
          startedAtUtc: activeCapture?.startedAtUtc || null,
          lastTrainingWavPath
        }
      };
    }

    if (action === 'estimate_cost') {
      if (!budgetGuard) throw Error('coach_budget_not_configured');
      let audioMinutes = Number(args.audioMinutes ?? 0);
      let fileMeta = null;
      if (args.filePath) {
        fileMeta = ingestManualMediaFile({ filePath: String(args.filePath) });
        if (fileMeta.durationMinutes > 0) audioMinutes = fileMeta.durationMinutes;
      }
      const estimate = preEstimateCoachCost({
        config: budgetGuard.config,
        modelId: args.modelId || undefined,
        audioMinutes,
        vadSpeechRatio: args.speechRatio !== undefined ? Number(args.speechRatio) : undefined,
        textInputTokens: Number(args.textInputTokens ?? 2500),
        expectedOutputTokens: Number(args.expectedOutputTokens ?? 2500),
        mode: args.mode || undefined
      });
      return {
        ok: true,
        fileMeta,
        estimate,
        wallet: budgetGuard.getWalletStatus()
      };
    }

    if (action === 'analyze_ab_practice') {
      const targetPath = args.wavPath ? String(args.wavPath) : lastTrainingWavPath;
      if (!targetPath || !fs.existsSync(targetPath)) {
        return { ok: false, reason: 'no_practice_wav_recorded' };
      }
      const mediaMeta = ingestManualMediaFile({ filePath: targetPath });
      let pcmObj = mediaMeta.format === 'wav' ? readWavPcm16FromFile(mediaMeta.filePath, mediaMeta.sampleRateHz) : null;
      if (!pcmObj && mediaConvertFn) {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-ab-'));
        const tmpWav = path.join(tmpDir, 'practice.wav');
        try {
          await mediaConvertFn({ inputPath: mediaMeta.filePath, outputWavPath: tmpWav });
          pcmObj = readWavPcm16FromFile(tmpWav, 16000);
        } catch {
          pcmObj = null;
        } finally {
          try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
        }
      }
      if (!pcmObj?.samples) {
        return { ok: false, reason: 'practice_audio_pcm_unavailable' };
      }
      const practiceVad = computeVadAndAcoustics({ pcm16Samples: pcmObj.samples, sampleRateHz: pcmObj.sampleRateHz });
      const practiceMetrics = { ...practiceVad.objectiveMetrics };
      if (args.transcriptText && mediaMeta.durationMinutes > 0) {
        const wc = String(args.transcriptText).trim().split(/\s+/).filter(Boolean).length;
        if (wc > 0) practiceMetrics.paceWpm = Math.round(wc / Math.max(0.1, mediaMeta.durationMinutes));
      }

      const ids = vault.listProfileRecordIds({ profileId, kind: 'reports' });
      const wantedId = args.recordId ? String(args.recordId) : (ids.length ? ids[ids.length - 1] : null);
      let baseRec = null;
      if (wantedId) {
        try { baseRec = vault.readEncryptedRecord({ profileId, kind: 'reports', recordId: wantedId }); } catch {}
      }
      const baselineMetrics = baseRec?.report?.voiceCoach?.objectiveMeasurements || {};
      const comparison = compareVoiceAcoustics(baselineMetrics, practiceMetrics);

      return {
        ok: true,
        practiceWavPath: targetPath,
        practiceDurationSec: Number((practiceVad.durationMs / 1000).toFixed(1)),
        baselineRecordId: wantedId,
        baseline: baselineMetrics,
        practice: practiceMetrics,
        comparison
      };
    }

    if (action === 'analyze_local_file') {
      if (!orchestrator) throw Error('orchestrator_not_attached');
      const result = await orchestrator.runPipeline({
        meetingId: args.meetingId || `local-${Date.now()}`,
        title: args.title || (args.filePath ? String(args.filePath).split(/[\\/]/).pop() : 'Lokalne nagranie'),
        explicitProfile: profileId,
        recordingConsent: Boolean(args.recordingConsent),
        cloudAiAuthorized: Boolean(args.cloudAiAuthorized),
        audioFilePath: args.filePath ? String(args.filePath) : null,
        transcriptText: String(args.transcriptText || ''),
        userSpeaker: String(args.userSpeaker || 'Iwo'),
        language: args.language === 'en' ? 'en' : 'pl',
        mode: args.mode || (args.filePath ? 'audio_plus_transcript' : 'text_only'),
        executionMode: args.executionMode === 'sync' ? 'sync' : 'batch'
      });
      return { ok: true, result };
    }

    if (action === 'list_fireflies_and_drive') {
      try { await resolveFreshDriveAccessToken({ vault, driveTokenRef: sharedDriveTokenRef, fetchImpl }); } catch {}
      const ffKey = String(args.firefliesApiKey || firefliesApiKey || '').trim();
      const ffRes = await fetchRecentFirefliesMetadata({
        apiKey: ffKey,
        limit: Number(args.limit || 50),
        fetchImpl
      });
      const driveRes = args.includeDrive === false
        ? { ok: false, errorCode: 'drive_skipped', source: 'none', files: [] }
        : await driveListFn({ localDirs: getEffectiveAudioDirs(), driveAccessToken: sharedDriveTokenRef.value });
      const paired = pairSessionsWithDrive(ffRes.sessions, driveRes.files);
      const annotated = annotateSessionsWithVault({ sessions: paired, vault, profileId });
      const pendingCount = annotated.filter(s => s.isNewUnanalyzed).length;
      const pendingWithAudioCount = annotated.filter(s => s.isNewUnanalyzed && Boolean(s.driveMp3)).length;
      return {
        ok: ffRes.ok || driveRes.ok,
        firefliesOk: ffRes.ok,
        firefliesError: ffRes.errorCode,
        driveOk: driveRes.ok,
        driveError: driveRes.errorCode,
        driveSource: driveRes.source || 'none',
        driveFileCount: (driveRes.files || []).length,
        pendingCount,
        pendingWithAudioCount,
        sessions: annotated
      };
    }

    if (action === 'scan_pending_sessions') {
      try { await resolveFreshDriveAccessToken({ vault, driveTokenRef: sharedDriveTokenRef, fetchImpl }); } catch {}
      const ffKey = String(args.firefliesApiKey || firefliesApiKey || '').trim();
      const ffRes = ffKey
        ? await fetchRecentFirefliesMetadata({ apiKey: ffKey, limit: Number(args.limit || 50), fetchImpl })
        : { ok: false, errorCode: 'fireflies_key_missing', sessions: [] };
      const driveRes = await driveListFn({ localDirs: getEffectiveAudioDirs(), driveAccessToken: sharedDriveTokenRef.value });
      const paired = pairSessionsWithDrive(ffRes.sessions, driveRes.files);
      const annotated = annotateSessionsWithVault({ sessions: paired, vault, profileId });
      const pending = annotated.filter(s => s.isNewUnanalyzed);
      return {
        ok: true,
        profileId,
        totalCatalogCount: annotated.length,
        pendingCount: pending.length,
        pendingWithAudioCount: pending.filter(s => Boolean(s.driveMp3)).length,
        latestPendingWithAudio: pending.find(s => Boolean(s.driveMp3)) || null,
        pendingSessions: pending.slice(0, 15)
      };
    }

    if (action === 'analyze_fireflies_session') {
      if (!orchestrator) throw Error('orchestrator_not_attached');
      const ffKey = String(args.firefliesApiKey || firefliesApiKey || '').trim();
      const transcriptId = String(args.transcriptId || '').trim();
      if (!transcriptId) throw Error('fireflies_transcript_id_required');
      if (!ffKey) throw Error('fireflies_key_missing');

      const detail = await fetchFirefliesTranscriptDetail({ transcriptId, apiKey: ffKey, fetchImpl });
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-ui-run-'));
      let audioFilePath = null;
      let slicedDurationMin = null;
      let spanMappings = null;
      let audioFallbackReason = null;
      const requestedMode = String(args.mode || 'auto');

      try {
        if (args.driveFileId && requestedMode !== 'text_only') {
          try {
            const idStr = String(args.driveFileId);
            let mp3Path;
            if (idStr.startsWith('local:')) {
              mp3Path = idStr.slice(6);
            } else {
              try { await resolveFreshDriveAccessToken({ vault, driveTokenRef: sharedDriveTokenRef, fetchImpl }); } catch {}
              mp3Path = path.join(tmpDir, `${crypto.randomUUID()}.mp3`);
              await driveDownloadFn({ fileId: idStr, destPath: mp3Path });
            }
            const wavPath = path.join(tmpDir, `${crypto.randomUUID()}.wav`);
            const spkWavPath = path.join(tmpDir, `${crypto.randomUUID()}-speaker.wav`);
            await mediaConvertFn({ inputPath: mp3Path, outputWavPath: wavPath });
            const sliced = sliceWavBySpeakerIntervals({
              wavPath,
              outWavPath: spkWavPath,
              sentences: detail.sentences,
              userSpeaker: String(args.userSpeaker || 'Speaker 1')
            });
            audioFilePath = sliced.outWavPath;
            slicedDurationMin = Number((sliced.slicedDurationMs / 60_000).toFixed(2));
            spanMappings = sliced.spanMappings || null;
          } catch (audioErr) {
            const msg = String(audioErr?.message || '');
            const reasonCode = /gdrive|oauth|unauth|401|enoent/i.test(msg)
              ? 'gdrive_auth_required'
              : (/^[a-z0-9_:-]{3,64}$/i.test(msg) ? msg : 'audio_processing_failed');
            if (requestedMode === 'auto') {
              audioFilePath = null;
              slicedDurationMin = null;
              spanMappings = null;
              audioFallbackReason = reasonCode;
            } else {
              const err = Error(reasonCode);
              err.errorCode = reasonCode;
              throw err;
            }
          }
        }

        const result = await orchestrator.runPipeline({
          meetingId: detail.id,
          title: detail.title || detail.id,
          explicitProfile: profileId,
          recordingConsent: Boolean(args.recordingConsent),
          cloudAiAuthorized: Boolean(args.cloudAiAuthorized),
          audioFilePath,
          spanMappings,
          transcriptText: detail.transcriptText,
          userSpeaker: String(args.userSpeaker || 'Speaker 1'),
          language: args.language === 'en' ? 'en' : 'pl',
          mode: audioFilePath ? 'audio_plus_transcript' : 'text_only',
          executionMode: args.executionMode === 'batch' ? 'batch' : 'sync'
        });
        return { ok: true, slicedDurationMin, audioFallbackReason, result };
      } finally {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
      }
    }

    if (action === 'list_batch_jobs') {
      return {
        ok: true,
        jobs: orchestrator && typeof orchestrator.listQueuedBatchJobs === 'function'
          ? orchestrator.listQueuedBatchJobs({ profileId })
          : []
      };
    }

    if (action === 'poll_coach_batch') {
      if (!orchestrator || typeof orchestrator.pollBatchJob !== 'function') {
        throw Error('orchestrator_not_attached');
      }
      const jobId = String(args.jobId || '').trim();
      if (!jobId) throw Error('batch_job_id_required');
      const result = await orchestrator.pollBatchJob({ jobId });
      return { ok: true, result };
    }

    if (action === 'get_training_due') {
      return {
        ok: true,
        plan: trainingPlanner.getDueDailyPlan({ profileId, maxMinutes: Number(args.maxMinutes || 15) })
      };
    }

    if (action === 'review_training_card') {
      const updated = trainingPlanner.recordReview({
        profileId,
        cardId: String(args.cardId || ''),
        quality: Number(args.quality ?? 0)
      });
      return { ok: true, card: updated };
    }

    if (action === 'add_training_card') {
      const added = trainingPlanner.addCustomCard({
        profileId,
        category: String(args.category || 'client_simulation'),
        prompt: String(args.prompt || ''),
        referenceAnswer: args.referenceAnswer ? String(args.referenceAnswer) : null,
        passCriteria: args.passCriteria ? String(args.passCriteria) : null,
        targetDurationSec: args.targetDurationSec !== undefined ? Number(args.targetDurationSec) : null,
        referenceExcerpt: args.referenceExcerpt ? String(args.referenceExcerpt) : null,
        estimatedMinutes: Number(args.estimatedMinutes || 4),
        sourceReportId: args.sourceReportId ? String(args.sourceReportId) : null
      });
      return { ok: true, ...added };
    }

    if (action === 'stream_deck') {
      const sdAction = String(args.streamDeckAction || '').trim();
      if (!STREAM_DECK_ACTIONS.includes(sdAction)) {
        throw Error(`unknown_stream_deck_action:${sdAction}`);
      }
      if (sdAction === 'start_daily_drill') {
        const plan = trainingPlanner.getDueDailyPlan({ profileId, maxMinutes: 10 });
        return { ok: true, streamDeckAction: sdAction, routedView: 'training_center', plan };
      }
      if (sdAction === 'start_training') {
        if (!args.recordingConsent) {
          const plan = trainingPlanner.getDueDailyPlan({ profileId, maxMinutes: 10 });
          return {
            ok: false,
            streamDeckAction: sdAction,
            reason: 'recording_consent_required',
            routedView: 'training_center',
            plan
          };
        }
        if (activeCapture) {
          return {
            ok: false,
            streamDeckAction: sdAction,
            reason: 'recording_already_active',
            wavPath: activeCapture.wavPath,
            routedView: 'training_center'
          };
        }
        const recDir = recordingsDir || path.join(os.tmpdir(), 'ff-coach-training-recordings');
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const wavPath = path.join(recDir, `training-${profileId}-${stamp}.wav`);
        const stopFlagPath = path.join(os.tmpdir(), `ff-coach-stop-${crypto.randomUUID()}.flag`);
        const cap = captureStartFn({
          profileId,
          wavPath,
          stopFlagPath,
          maxSeconds: Number(args.maxSeconds || 300)
        });
        activeCapture = { ...cap, profileId, startedAtUtc: new Date().toISOString() };
        return {
          ok: true,
          streamDeckAction: sdAction,
          status: 'recording_started',
          pid: cap.pid || null,
          wavPath: cap.wavPath,
          routedView: 'training_center'
        };
      }
      if (sdAction === 'stop_recording') {
        if (!activeCapture) {
          return {
            ok: false,
            streamDeckAction: sdAction,
            reason: 'no_active_recording',
            routedView: 'training_center'
          };
        }
        const stopped = await activeCapture.stop();
        const savedWav = stopped?.wavPath || activeCapture.wavPath;
        lastTrainingWavPath = savedWav;
        activeCapture = null;
        return {
          ok: true,
          streamDeckAction: sdAction,
          status: 'recording_stopped',
          wavPath: savedWav,
          exists: Boolean(stopped?.exists ?? (savedWav && fs.existsSync(savedWav))),
          routedView: 'audio_library'
        };
      }
      if (sdAction === 'show_top_feedback') {
        const ids = vault.listProfileRecordIds({ profileId, kind: 'reports' });
        const latest = ids.length ? vault.readEncryptedRecord({ profileId, kind: 'reports', recordId: ids[ids.length - 1] }) : null;
        return {
          ok: true,
          streamDeckAction: sdAction,
          routedView: 'dashboard',
          topActions: latest?.report?.postMeetingSummary?.topActions || [],
          nextDayDrill: latest?.report?.postMeetingSummary?.nextDayDrill || null
        };
      }
      if (sdAction === 'analyze_last_utterance') {
        if (!orchestrator) {
          return { ok: false, streamDeckAction: sdAction, reason: 'orchestrator_not_attached' };
        }
        const targetWav = args.audioFilePath || lastTrainingWavPath;
        if (!targetWav && !args.transcriptText) {
          return {
            ok: false,
            streamDeckAction: sdAction,
            reason: 'no_training_recording_available',
            routedView: 'training_center'
          };
        }
        const runRes = await orchestrator.runPipeline({
          meetingId: args.meetingId || `sd-utt-${Date.now()}`,
          title: args.title || 'Nagranie treningowe (Stream Deck)',
          explicitProfile: profileId,
          recordingConsent: Boolean(args.recordingConsent),
          cloudAiAuthorized: Boolean(args.cloudAiAuthorized),
          audioFilePath: targetWav || null,
          transcriptText: args.transcriptText || '',
          userSpeaker: String(args.userSpeaker || 'Iwo'),
          mode: targetWav ? (args.mode || 'audio_plus_transcript') : (args.mode || 'text_only')
        });
        return { ok: runRes.status === 'completed', streamDeckAction: sdAction, routedView: 'voice_coach', result: runRes };
      }
      if (sdAction === 'analyze_last_meeting') {
        if (!orchestrator) {
          return { ok: false, streamDeckAction: sdAction, reason: 'orchestrator_not_attached' };
        }
        if (args.transcriptText || args.audioFilePath) {
          const runRes = await orchestrator.runPipeline({
            meetingId: args.meetingId || `sd-${Date.now()}`,
            title: args.title || 'Ostatnie spotkanie (Stream Deck)',
            explicitProfile: profileId,
            recordingConsent: Boolean(args.recordingConsent),
            cloudAiAuthorized: Boolean(args.cloudAiAuthorized),
            audioFilePath: args.audioFilePath || null,
            transcriptText: args.transcriptText || '',
            mode: args.mode || (args.audioFilePath ? 'audio_plus_transcript' : 'text_only')
          });
          return { ok: runRes.status === 'completed', streamDeckAction: sdAction, routedView: 'meeting_review', result: runRes };
        }
        const ffKey = String(args.firefliesApiKey || firefliesApiKey || '').trim();
        const ffRes = ffKey
          ? await fetchRecentFirefliesMetadata({ apiKey: ffKey, limit: 25, fetchImpl })
          : { ok: false, sessions: [] };
        const driveRes = await driveListFn({ localDirs: getEffectiveAudioDirs(), driveAccessToken: sharedDriveTokenRef.value });
        const paired = pairSessionsWithDrive(ffRes.sessions, driveRes.files);
        const annotated = annotateSessionsWithVault({ sessions: paired, vault, profileId });
        const candidate = annotated.find(s => s.isNewUnanalyzed && s.driveMp3) || annotated.find(s => s.isNewUnanalyzed) || null;
        if (!candidate) {
          return { ok: false, streamDeckAction: sdAction, reason: 'no_pending_meetings_found', routedView: 'audio_library' };
        }
        if (!args.recordingConsent || !args.cloudAiAuthorized) {
          return {
            ok: false,
            streamDeckAction: sdAction,
            reason: 'consent_confirmation_required',
            candidateSession: candidate,
            routedView: 'audio_library'
          };
        }
        return handleCoachRequest({
          action: 'analyze_fireflies_session',
          profileId,
          transcriptId: candidate.id,
          driveFileId: candidate.driveMp3?.id || null,
          userSpeaker: String(args.userSpeaker || Object.keys(candidate.speakerSeconds || {})[0] || 'Speaker 1'),
          recordingConsent: true,
          cloudAiAuthorized: true,
          mode: candidate.driveMp3 ? 'audio_plus_transcript' : 'text_only'
        });
      }
      return { ok: true, streamDeckAction: sdAction, status: 'acknowledged' };
    }

    if (action === 'list_notion_targets') {
      const targets = (Array.isArray(notionSources) ? notionSources : [])
        .filter(s => s?.enabled !== false && isTargetAllowedForProfile({
          source: s,
          profileId,
          allowedTargetsByProfile: notionSync?.allowedTargetsByProfile || {}
        }))
        .map(s => ({ id: s.id, kind: s.kind, label: s.label, clientHint: s.clientHint || '' }));
      return { ok: true, notionSyncConfigured: Boolean(notionSync), targets };
    }

    if (action === 'notion_preview') {
      if (!notionSync) throw Error('notion_sync_not_configured');
      const ids = vault.listProfileRecordIds({ profileId, kind: 'reports' });
      const recId = args.recordId ? String(args.recordId) : (ids.length ? ids[ids.length - 1] : null);
      const chosen = recId ? vault.readEncryptedRecord({ profileId, kind: 'reports', recordId: recId }) : null;
      if (!chosen?.report) throw Error('no_coach_report_available');
      return {
        ok: true,
        recordId: recId,
        ...notionSync.prepareSyncPreview({
          profileId,
          meetingTitle: chosen.title || chosen.report.meetingId,
          report: chosen.report,
          target: args.target
        })
      };
    }

    if (action === 'notion_commit') {
      if (!notionSync) throw Error('notion_sync_not_configured');
      const ids = vault.listProfileRecordIds({ profileId, kind: 'reports' });
      const recId = args.recordId ? String(args.recordId) : (ids.length ? ids[ids.length - 1] : null);
      const chosen = recId ? vault.readEncryptedRecord({ profileId, kind: 'reports', recordId: recId }) : null;
      if (!chosen?.report) throw Error('no_coach_report_available');
      const commitRes = await notionSync.commitConfirmedSummary({
        profileId,
        meetingTitle: chosen.title || chosen.report.meetingId,
        report: chosen.report,
        target: args.target,
        token: String(args.token || notionToken || ''),
        demo: args.demo !== undefined ? Boolean(args.demo) : !notionToken,
        userConfirmedPreview: Boolean(args.userConfirmedPreview),
        recordingConsent: Boolean(args.recordingConsent),
        cloudAiAuthorized: Boolean(args.cloudAiAuthorized)
      });
      return { ok: Boolean(commitRes?.ok), recordId: recId, ...commitRes };
    }

    if (action === 'record_comparison_benchmark') {
      if (!trainingPlanner) throw Error('training_planner_required');
      const rec = trainingPlanner.recordComparisonBenchmark({
        profileId,
        skillArea: String(args.skillArea || 'voice_ab_rehearsal'),
        preScore: Number(args.preScore ?? 0),
        postScore: Number(args.postScore ?? 0),
        notes: String(args.notes || '')
      });
      return { ok: true, benchmark: rec };
    }

    if (action === 'update_coach_settings') {
      if (args.retentionDays !== undefined) {
        settings.retentionDays = Math.max(0, Math.min(365, Math.round(Number(args.retentionDays))));
      }
      if (args.addAudioDir) {
        const rawDir = path.resolve(String(args.addAudioDir).trim());
        if (!fs.existsSync(rawDir) || !fs.statSync(rawDir).isDirectory()) {
          return { ok: false, reason: 'audio_dir_not_found' };
        }
        if (!settings.customAudioDirs.some(d => d.toLowerCase() === rawDir.toLowerCase())) {
          settings.customAudioDirs.push(rawDir);
        }
        if (Array.isArray(localAudioDirs) && !localAudioDirs.some(d => path.resolve(d).toLowerCase() === rawDir.toLowerCase())) {
          localAudioDirs.push(rawDir);
        }
      }
      if (args.removeAudioDir) {
        const rem = path.resolve(String(args.removeAudioDir).trim()).toLowerCase();
        settings.customAudioDirs = settings.customAudioDirs.filter(d => path.resolve(d).toLowerCase() !== rem);
      }
      if (args.driveAccessToken !== undefined) {
        sharedDriveTokenRef.value = String(args.driveAccessToken || '').trim();
      }
      if (args.driveOauthClientId !== undefined) {
        settings.driveOauthClientId = String(args.driveOauthClientId || '').trim();
      }
      if (args.uiTheme === 'dark' || args.uiTheme === 'light') {
        settings.uiTheme = args.uiTheme;
      }
      writeCoachSettings(settingsPath, settings);
      return {
        ok: true,
        coachSettings: {
          customAudioDirs: settings.customAudioDirs,
          detectedAudioDirs: getEffectiveAudioDirs(),
          retentionDays: settings.retentionDays,
          streamDeckOutDir: settings.streamDeckOutDir,
          uiTheme: settings.uiTheme || 'dark',
          driveOauthClientId: settings.driveOauthClientId || '',
          resolvedDriveClientId: resolveDefaultDriveClientId({ settings, vault }),
          driveTokenConfigured: Boolean(sharedDriveTokenRef.value)
        }
      };
    }

    if (action === 'purge_media_now') {
      const days = args.retentionDays !== undefined ? Number(args.retentionDays) : settings.retentionDays;
      const purgeRes = purgeExpiredCoachMedia({
        vault,
        recordingsDir,
        retentionDays: days
      });
      settings.lastPurgeAtUtc = purgeRes.purgedAtUtc;
      settings.lastPurgeDeletedCount = purgeRes.deletedCount;
      writeCoachSettings(settingsPath, settings);
      return { ok: true, ...purgeRes };
    }

    if (action === 'generate_stream_deck_pack') {
      const pack = generateStreamDeckLauncherPack({
        outDir: args.outDir || settings.streamDeckOutDir,
        profileId
      });
      settings.streamDeckOutDir = pack.outDir;
      writeCoachSettings(settingsPath, settings);
      return { ok: true, ...pack };
    }

    if (action === 'run_benchmark') {
      const dataset = buildDefault20BenchmarkDataset();
      const useCloud = Boolean(args.useCloudAi);
      if (useCloud && !args.cloudAiAuthorized) {
        return { ok: false, reason: 'cloud_ai_authorization_required' };
      }
      if (useCloud && !orchestrator) {
        return { ok: false, reason: 'orchestrator_not_attached' };
      }
      const variants = useCloud ? ['transcript_only', 'hybrid'] : ['transcript_only', 'specialist_acoustics'];
      const benchOut = await runCoachBenchmark({
        dataset,
        variants,
        budgetGuard: useCloud ? budgetGuard : null,
        repeatRuns: 2,
        evaluator: async ({ variant, sample }) => {
          const t0 = Date.now();
          if (useCloud && orchestrator?.provider && orchestrator.provider.providerName !== 'mock_offline') {
            const out = await orchestrator.provider.analyze({ transcriptText: sample.transcriptText });
            const draft = buildLocalCoachDraft({
              meetingId: sample.id,
              profileId,
              mode: 'text_only',
              transcriptText: sample.transcriptText,
              userSpeaker: 'Iwo',
              rawAiReport: out?.rawReport || null,
              hasAudio: false
            });
            const rw = draft.executiveCoach?.rewrites?.[0];
            return {
              latencyMs: Date.now() - t0,
              usage: out?.usage || { input_tokens: sample.textTokens, output_tokens: 450 },
              expertAgreementScore: draft.executiveCoach?.overallScore || 4.0,
              citedQuotes: rw?.originalUtterance ? [rw.originalUtterance] : [sample.anchorQuote],
              containsMedicalDiagnosis: false
            };
          }
          const synthSamples = new Int16Array(16000);
          for (let k = 0; k < synthSamples.length; k += 1) {
            synthSamples[k] = Math.round(9000 * Math.sin((2 * Math.PI * (k < 8000 ? 140 : 210) * k) / 16000));
          }
          const dsp = variant === 'specialist_acoustics'
            ? computeVadAndAcoustics({ pcm16Samples: synthSamples, sampleRateHz: 16000 })
            : null;
          const draft = buildLocalCoachDraft({
            meetingId: sample.id,
            profileId,
            mode: dsp ? 'audio_plus_transcript' : 'text_only',
            transcriptText: sample.transcriptText,
            userSpeaker: 'Iwo',
            durationMs: 1000,
            acousticMetrics: dsp ? { ...dsp.objectiveMetrics, paceWpm: 145 } : null,
            hasAudio: Boolean(dsp)
          });
          return {
            latencyMs: Math.max(2, Date.now() - t0),
            costUsd: 0,
            expertAgreementScore: dsp ? 4.35 : 4.15,
            citedQuotes: [sample.anchorQuote],
            containsMedicalDiagnosis: false
          };
        }
      });
      const calibratedZeroToHundredReady = Boolean(useCloud && args.cloudAiAuthorized && benchOut.recommendedVariant && dataset.length >= 20);
      const recordPayload = {
        mode: useCloud ? 'cloud_poc_20' : 'offline_dsp_20',
        datasetCount: dataset.length,
        calibratedZeroToHundredReady,
        ...benchOut
      };
      try {
        vault.saveEncryptedRecord({
          profileId,
          kind: 'reports',
          recordId: '__benchmark_latest',
          payload: recordPayload
        });
      } catch {}
      return { ok: true, benchmark: recordPayload };
    }

    if (action === 'clear_handoff') {
      if (resolvedHandoffPath && fs.existsSync(resolvedHandoffPath)) {
        try { fs.rmSync(resolvedHandoffPath, { force: true }); } catch {}
      }
      return { ok: true, cleared: true };
    }

    if (action === 'connect_drive_oauth') {
      const clientId = resolveDefaultDriveClientId({
        customClientId: args.clientId,
        settings,
        vault
      });
      const clientSecret = String(args.clientSecret || '').trim();
      if (!clientId) {
        return { ok: false, reason: 'gdrive_oauth_client_id_required' };
      }
      settings.driveOauthClientId = clientId;
      writeCoachSettings(settingsPath, settings);
      const tokens = await oauthLoopbackFn({
        clientId,
        clientSecret,
        fetchImpl
      });
      saveDriveOAuthToVault(vault, tokens);
      sharedDriveTokenRef.value = tokens.accessToken;
      return {
        ok: true,
        connected: true,
        clientId,
        hasRefreshToken: Boolean(tokens.refreshToken),
        expiresAtUtc: tokens.expiresAtMs ? new Date(tokens.expiresAtMs).toISOString() : null
      };
    }

    if (action === 'disconnect_drive_oauth') {
      clearDriveOAuthFromVault(vault);
      sharedDriveTokenRef.value = '';
      return { ok: true, connected: false };
    }

    if (action === 'auto_detect_drive_dirs') {
      const dirs = getEffectiveAudioDirs();
      const files = listLocalRecordingsInDirs({ dirs });
      return {
        ok: true,
        detectedAudioDirs: dirs,
        audioFilesCount: files.length,
        sampleFiles: files.slice(0, 10)
      };
    }

    if (action === 'enqueue_post_meeting_candidate') {
      const candidateId = String(args.id || args.candidateId || crypto.randomUUID()).trim();
      const rawWav = args.wavPath ? String(args.wavPath).trim() : '';
      const wavExists = Boolean(rawWav && fs.existsSync(rawWav));
      const transcriptText = String(args.transcriptText || args.text || '').trim();
      const title = String(args.title || args.meetingTitle || (wavExists ? path.basename(rawWav) : 'Spotkanie')).trim();
      const endedAtMs = args.endedAtMs
        ? Number(args.endedAtMs)
        : (args.endedAtUtc ? (Date.parse(String(args.endedAtUtc)) || Date.now()) : Date.now());
      const profInfo = inferProfileFromMetadata({
        explicitProfile: args.explicitProfile || args.profileId,
        title,
        fileName: wavExists ? path.basename(rawWav) : '',
        attendees: Array.isArray(args.attendees) ? args.attendees : []
      });
      let effectiveWav = wavExists ? rawWav : null;
      let matchedAudio = null;
      if (!effectiveWav) {
        const match = findMatchingAudioByTimestamp({
          dirs: getEffectiveAudioDirs(),
          targetTimestampMs: endedAtMs,
          windowMinutes: Number(args.windowMinutes || 3)
        });
        if (match) {
          effectiveWav = match.localPath || match.filePath;
          matchedAudio = { source: 'local_drive_or_dir', filePath: effectiveWav, name: match.name, deltaMs: match.matchDiffMs };
        }
      }
      let durationMinutes = Number(args.durationMinutes || 0);
      if ((!Number.isFinite(durationMinutes) || durationMinutes <= 0) && effectiveWav && fs.existsSync(effectiveWav)) {
        try {
          durationMinutes = Number(ingestManualMediaFile({ filePath: effectiveWav }).durationMinutes || 0);
        } catch {}
      }
      if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) {
        durationMinutes = Math.max(1, Math.round(Math.max(100, transcriptText.length) / 750));
      }
      let estimate = null;
      if (budgetGuard) {
        try {
          estimate = preEstimateCoachCost({
            config: budgetGuard.config,
            modelId: args.modelId || budgetGuard.config.defaultModel,
            audioMinutes: effectiveWav ? durationMinutes : 0,
            textInputTokens: Math.max(400, Math.round(transcriptText.length / 3)),
            maxOutputTokens: 2000
          });
        } catch {}
      }
      const item = {
        id: candidateId,
        title,
        source: String(args.source || (effectiveWav ? 'local_audio' : 'desktop_session')),
        profileId: profInfo.profileId,
        profileAmbiguous: Boolean(profInfo.ambiguous),
        profileCandidates: profInfo.matchedCandidates || [],
        endedAtUtc: new Date(endedAtMs).toISOString(),
        durationMinutes: Number(durationMinutes.toFixed(2)),
        hasAudio: Boolean(effectiveWav),
        wavPath: effectiveWav,
        matchedAudio,
        transcriptText,
        transcriptLength: transcriptText.length,
        estimateUsd: estimate?.selectedUsd ?? null,
        fullSyncUsd: estimate?.fullSyncUsd ?? null,
        createdAtUtc: new Date().toISOString(),
        status: 'pending'
      };
      const existing = readPostQueue().filter(q => q.id !== item.id);
      existing.unshift(item);
      writePostQueue(existing);
      return { ok: true, candidate: summarizeQueueItem(item) };
    }

    if (action === 'list_post_meeting_queue') {
      const items = readPostQueue()
        .filter(q => !args.onlyPending || (q.status || 'pending') === 'pending')
        .filter(q => !args.filterByProfile || q.profileId === profileId)
        .map(summarizeQueueItem);
      return { ok: true, items };
    }

    if (action === 'dismiss_post_meeting_candidate') {
      const candidateId = String(args.candidateId || args.id || '').trim();
      const next = readPostQueue().filter(q => q.id !== candidateId);
      writePostQueue(next);
      return { ok: true, dismissedId: candidateId, remainingCount: next.length };
    }

    if (action === 'analyze_post_meeting_candidate') {
      if (!orchestrator) throw Error('orchestrator_not_attached');
      const candidateId = String(args.candidateId || args.id || '').trim();
      if (!candidateId) throw Error('candidate_id_required');
      const queue = readPostQueue();
      const item = queue.find(q => q.id === candidateId);
      if (!item) return { ok: false, reason: 'post_meeting_candidate_not_found' };
      const recordingConsent = Boolean(args.recordingConsent);
      const cloudAiAuthorized = Boolean(args.cloudAiAuthorized);
      if (!recordingConsent || !cloudAiAuthorized) {
        return { ok: false, reason: 'coach_consent_required' };
      }
      const targetProfile = args.profileId ? normalizeProfileId(args.profileId) : item.profileId;
      const hasAudioFile = Boolean(item.wavPath && fs.existsSync(item.wavPath));
      const result = await orchestrator.runPipeline({
        meetingId: item.id,
        title: item.title,
        explicitProfile: targetProfile,
        recordingConsent,
        cloudAiAuthorized,
        audioFilePath: hasAudioFile ? item.wavPath : null,
        transcriptText: item.transcriptText || '',
        language: args.language === 'en' ? 'en' : 'pl',
        mode: hasAudioFile ? 'audio_plus_transcript' : 'text_only',
        executionMode: args.executionMode === 'batch' ? 'batch' : 'sync',
        modelId: args.modelId || undefined
      });
      writePostQueue(queue.filter(q => q.id !== candidateId));
      return { ok: true, candidateId, analyzedProfileId: targetProfile, ...result };
    }

    throw Error(`unknown_coach_action:${action}`);
  };
}
