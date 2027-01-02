import {reviewPractice} from './practice-review.mjs';
import {audioPlan} from './audio-review.mjs';
import {practiceMetricsFor,compareTakes} from './lesson-practice.mjs';
import {blindCards,scoreBlind} from './blind-assessment.mjs';
import {randomUUID} from 'node:crypto';
import { safeForDelivery, timeline } from './coach-evidence.mjs';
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
import { runCoachBenchmark, runVoiceRegressionBenchmark } from './benchmark-runner.mjs';
import {
  VOICE_BASELINE_KIND,
  VOICE_DIAGNOSIS_TRIALS,
  TRIAL_IDS,
  READING_WORD_COUNT,
  summarizeVoiceTrial,
  buildVoiceBaselineProfile,
  compareVoiceBaselines,
  isRecalibrationDue
} from './voice-baseline.mjs';
import {
  VOICE_WARMUP_KIND,
  VOICE_WARMUP_RECORD_ID,
  HUM_SYLLABLES,
  VOICE_HYGIENE_CHECKLIST,
  PHONIATRIC_ALERT,
  planWarmup,
  computeWarmthLowBandRatio,
  emptyWarmupState,
  recordSss,
  recordHum,
  recordHygiene,
  recordWarmupSession,
  summarizeWarmupState
} from './voice-warmup.mjs';
import { buildLocalCoachDraft, extractSpeakerTurnSpans } from './coach-report-engine.mjs';
import {
  VOICE_PROGRAM_KIND,
  PROGRAM_STAGES,
  EIGHT_STEP_LESSON,
  STATION_CHECKLIST,
  createProgramState,
  computeProgramPosition,
  adjustProgram,
  buildDailySession,
  getExerciseCriteria,
  recordProgramSession,
  recordStationChecklist,
  buildProgramCheckpoints
} from './voice-program.mjs';
import { ARTICULATION_EXERCISES, selectArticulationDrills } from './polish-orthophony.mjs';
import { fetchFirefliesTranscriptDetail } from './fireflies-api-source.mjs';
import {
  SCORE_GENRES,
  SCORE_INTENTS,
  WPM_REFERENCE,
  proposeScore,
  parseScore,
  findStressExceptions,
  evaluateScoreReading,
  synthesizeScoreGuideWav
} from './prosody-score.mjs';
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

const CAPTURE_SCRIPT = path.resolve('scripts/Start-WasapiCoachCapture.ps1');

export function defaultCoachSpoolRoot() {
  return process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'FfAssistant-P0', 'coach-spool')
    : path.join(os.tmpdir(), 'FfAssistant-coach-spool');
}

// FF-212: live state of the encrypted capture spool (segments, silence/mute, device loss) for the UI indicator.
export function readCaptureSpoolStatus(spoolDir) {
  if (!spoolDir) return null;
  try {
    const m = JSON.parse(fs.readFileSync(path.join(spoolDir, 'spool.json'), 'utf8').replace(/^﻿/, ''));
    const events = Array.isArray(m.events) ? m.events : (m.events ? [m.events] : []);
    const segments = Array.isArray(m.segments) ? m.segments : (m.segments ? [m.segments] : []);
    return {
      status: String(m.status || ''),
      segments: segments.length,
      silent: Boolean(m.silent),
      deviceLost: Boolean(m.deviceLost),
      levelSupported: m.levelSupported !== false,
      updatedAtUtc: m.updatedAtUtc || null,
      lastEvent: events.length ? events[events.length - 1] : null
    };
  } catch {
    return null;
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return err?.code === 'EPERM'; }
}

// FF-212: find spools left by a capture process that died (crash, reboot, killed) and assemble them.
export function findInterruptedSpools(spoolRoot, { isAlive = isPidAlive } = {}) {
  if (!spoolRoot || !fs.existsSync(spoolRoot)) return [];
  const found = [];
  for (const entry of fs.readdirSync(spoolRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(spoolRoot, entry.name);
    try {
      const m = JSON.parse(fs.readFileSync(path.join(dir, 'spool.json'), 'utf8').replace(/^﻿/, ''));
      if (m.status === 'recording' && !isAlive(Number(m.pid))) found.push({ spoolDir: dir, manifest: m });
    } catch {}
  }
  return found;
}

export function defaultRecoverSpool({ spoolDir, scriptPath = CAPTURE_SCRIPT }) {
  return new Promise(resolveRec => {
    const child = spawn('powershell.exe', [
      '-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass',
      '-File', scriptPath, '-RecoverSpoolDir', path.resolve(spoolDir), '-Json'
    ], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.on('error', () => resolveRec({ ok: false, reason: 'recover_spawn_failed', spoolDir }));
    child.on('exit', () => {
      try { resolveRec(JSON.parse(out.trim())); } catch { resolveRec({ ok: false, reason: 'recover_output_invalid', spoolDir }); }
    });
  });
}

function defaultStartCapture({
  profileId = '',
  wavPath,
  stopFlagPath,
  spoolDir = '',
  maxSeconds = 300,
  scriptPath = CAPTURE_SCRIPT
}) {
  fs.mkdirSync(path.dirname(wavPath), { recursive: true });
  fs.mkdirSync(path.dirname(stopFlagPath), { recursive: true });
  try { fs.rmSync(stopFlagPath, { force: true }); } catch {}
  const resolvedSpool = path.resolve(spoolDir || `${wavPath}.spool`);
  const child = spawn('powershell.exe', [
    '-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass',
    '-File', scriptPath,
    '-ConsentConfirmed',
    '-MaxSeconds', String(Math.max(5, Math.min(3600, Math.round(Number(maxSeconds) || 300)))),
    '-OutputWavPath', path.resolve(wavPath),
    '-StopFlagPath', path.resolve(stopFlagPath),
    '-SpoolDir', resolvedSpool,
    '-Json'
  ], { stdio: 'ignore', windowsHide: true, env: { ...process.env, FF_COACH_PROFILE_ID: String(profileId || '') } });
  return {
    pid: child.pid || null,
    wavPath: path.resolve(wavPath),
    spoolDir: resolvedSpool,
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
        }, 20000); // merging + decrypting long spools can take a few seconds; a kill leaves the spool for recovery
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

function localContentMeetingId(filePath, transcriptText) {
  const hash = crypto.createHash('sha256');
  if (filePath) {
    try { hash.update(fs.readFileSync(String(filePath))); } catch { hash.update(String(filePath)); }
  }
  hash.update('\0').update(String(transcriptText || ''));
  return `local-${hash.digest('hex').slice(0, 16)}`;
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
  captureStartFn = defaultStartCapture,
  spoolRoot = null,
  recoverSpoolFn = defaultRecoverSpool,
  autoRecoverSpools = false
} = {}) {
  let activeCapture = null;
  const trainingRecordingByProfile = new Map();
  const practicePairs = new Map();
  const reviewPairs = new Map();
  const pendingVoiceTrials = new Map();
  const readVoiceBaselineState = (profileId) => {
    const ids = vault.listProfileRecordIds({ profileId, kind: VOICE_BASELINE_KIND }).sort();
    const read = id => {
      try { return vault.readEncryptedRecord({ profileId, kind: VOICE_BASELINE_KIND, recordId: id }); } catch { return null; }
    };
    const latest = ids.length ? read(ids[ids.length - 1]) : null;
    const previous = ids.length > 1 ? read(ids[ids.length - 2]) : null;
    return {
      trials: VOICE_DIAGNOSIS_TRIALS,
      pendingTrialIds: [...(pendingVoiceTrials.get(profileId)?.keys() || [])],
      latest,
      previous,
      comparison: compareVoiceBaselines(previous, latest),
      recalibrationDue: latest ? isRecalibrationDue(latest) : true,
      historyCount: ids.length
    };
  };
  // FF-256: 12-week programme state (encrypted, one record per profile) and its derived view.
  const readProgramState = (profileId) => {
    try { return vault.readEncryptedRecord({ profileId, kind: VOICE_PROGRAM_KIND, recordId: 'state' }); } catch { return null; }
  };
  const writeProgramState = (profileId, state) => vault.saveEncryptedRecord({ profileId, kind: VOICE_PROGRAM_KIND, recordId: 'state', payload: state });
  const listBaselinesWithIds = (profileId) => vault.listProfileRecordIds({ profileId, kind: VOICE_BASELINE_KIND }).sort().map((id) => {
    try { return { ...vault.readEncryptedRecord({ profileId, kind: VOICE_BASELINE_KIND, recordId: id }), recordId: id }; } catch { return null; }
  }).filter(Boolean);
  const readVoiceProgramView = (profileId) => {
    const state = readProgramState(profileId);
    const baselines = listBaselinesWithIds(profileId);
    const latest = baselines[baselines.length - 1] || null;
    const latestRep = orchestrator?._getLatestVaultReport?.(profileId) || null;
    const reportPriorities = [
      ...(latestRep?.prosody?.priorities || []).map(p => p.id),
      ...(latestRep?.lesson?.priorities || []).map(p => p.area)
    ].filter(Boolean);
    return {
      stages: PROGRAM_STAGES.map(s => ({ stage: s.stage, title: s.title, weeks: s.weeks, focus: s.focus })),
      lesson: EIGHT_STEP_LESSON,
      checklistItems: STATION_CHECKLIST,
      checklist: state?.checklist || null,
      started: Boolean(state?.startedAtUtc),
      startedAtUtc: state?.startedAtUtc || null,
      position: state ? computeProgramPosition(state) : null,
      today: state?.startedAtUtc ? buildDailySession({ state, baseline: latest, habit: latestRep?.memory?.open?.[0] || null, reportPriorities }) : null,
      sessionsDone: state?.sessions?.length || 0,
      lastSessionAtUtc: state?.sessions?.length ? state.sessions[state.sessions.length - 1].atUtc : null,
      checkpoints: state?.startedAtUtc ? buildProgramCheckpoints({ state, baselines }) : null,
      hasVoiceMap: Boolean(latest)
    };
  };
  const readWarmupState = (profileId) => {
    try {
      const rec = vault.readEncryptedRecord({ profileId, kind: VOICE_WARMUP_KIND, recordId: VOICE_WARMUP_RECORD_ID });
      if (rec?.kind === 'VoiceWarmupState') return { ...emptyWarmupState(profileId), ...rec };
    } catch {}
    return emptyWarmupState(profileId);
  };
  const writeWarmupState = (profileId, state) => vault.saveEncryptedRecord({
    profileId,
    kind: VOICE_WARMUP_KIND,
    recordId: VOICE_WARMUP_RECORD_ID,
    payload: state
  });
  const voiceWarmupPayload = (profileId, mode) => ({
    plan: planWarmup(mode === 'quick' ? 'quick' : 'full'),
    quickPlan: planWarmup('quick'),
    humSyllables: HUM_SYLLABLES,
    hygieneChecklist: VOICE_HYGIENE_CHECKLIST,
    phoniatricAlert: PHONIATRIC_ALERT,
    summary: summarizeWarmupState(readWarmupState(profileId)),
    costUsd: 0
  });
  const effectiveSpoolRoot = spoolRoot || defaultCoachSpoolRoot();
  const recoveredRecordings = [];
  const recoverInterrupted = async () => {
    const results = [];
    for (const { spoolDir } of findInterruptedSpools(effectiveSpoolRoot)) {
      let res;
      try { res = await recoverSpoolFn({ spoolDir }); } catch { res = { ok: false, reason: 'recover_failed', spoolDir }; }
      results.push(res);
      if (res?.ok && res.outputPath) {
        recoveredRecordings.push({ outputPath: res.outputPath, profileId: res.profileId || null, startedAtUtc: res.startedAtUtc || null });
        const recoveredProfile=normalizeProfileId(res.profileId);
        if(recoveredProfile&&!trainingRecordingByProfile.has(recoveredProfile))trainingRecordingByProfile.set(recoveredProfile,res.outputPath);
      }
    }
    return results;
  };
  const recoveryReady = autoRecoverSpools ? recoverInterrupted().catch(() => []) : Promise.resolve([]);
  let settings = readCoachSettings(settingsPath);
  // FF-254: per-profile A/B takes of articulation drills (server-held paths only, never from the request).
  const drillTakes = new Map();
  const articulationPayload = (profileId, latestReport) => {
    const orth = latestReport?.polishCoach?.orthophony || null;
    const recommended = orth?.recommendedDrillIds?.length
      ? orth.recommendedDrillIds
      : selectArticulationDrills(['sibilant_series', 'clusters', 'numerals']).map(d => d.id);
    const takes = drillTakes.get(profileId) || null;
    return {
      exercises: ARTICULATION_EXERCISES,
      recommendedDrillIds: recommended,
      recommendedFromReport: Boolean(orth?.recommendedDrillIds?.length),
      habits: orth?.habits || [],
      takes: takes ? { drillId: takes.drillId, hasA: Boolean(takes.A), hasB: Boolean(takes.B) } : null,
      costUsd: 0
    };
  };
  const sharedDriveTokenRef = driveTokenRef || { value: String(process.env.GOOGLE_DRIVE_ACCESS_TOKEN || '') };
  const resolvedHandoffPath = handoffPath || (settingsPath ? path.join(path.dirname(settingsPath), 'pending-handoff.json') : null);
  // FF-255: reading-score "before/after" takes per profile (server-held recording paths only).
  const scoreTakes = new Map();
  const SCORE_KIND = 'prosody_scores';
  const listScores = (profileId) => {
    const out = [];
    for (const id of vault.listProfileRecordIds({ profileId, kind: SCORE_KIND })) {
      try {
        const rec = vault.readEncryptedRecord({ profileId, kind: SCORE_KIND, recordId: id });
        if (rec?.markup) out.push({ recordId: id, title: rec.title, genre: rec.genre, savedAtUtc: rec.savedAtUtc, stats: rec.stats, lastReading: rec.lastReading || null });
      } catch {}
    }
    return out.sort((a, b) => String(b.savedAtUtc).localeCompare(String(a.savedAtUtc))).slice(0, 20);
  };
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
  let memoryPendingHandoff = null;
  const normalizeHandoffObject = h => {
    if (!h || typeof h !== 'object') return null;
    const createdAtUtc = String(h.createdAtUtc || new Date().toISOString());
    const ageMs = Date.now() - Date.parse(createdAtUtc);
    if (!h.transcriptText || !Number.isFinite(ageMs) || ageMs > 30 * 60_000) return null;
    return {
      createdAtUtc,
      title: String(h.title || 'Spotkanie z FF Assistant').slice(0, 200),
      client: String(h.client || '').slice(0, 120),
      speaker: String(h.speaker || 'Iwo').slice(0, 80),
      transcriptText: String(h.transcriptText).slice(0, 60_000)
    };
  };
  const readFreshHandoff = () => {
    if (memoryPendingHandoff) {
      const mem = normalizeHandoffObject(memoryPendingHandoff);
      if (mem) return mem;
      memoryPendingHandoff = null;
    }
    if (!resolvedHandoffPath || !fs.existsSync(resolvedHandoffPath)) return null;
    try {
      const h = JSON.parse(fs.readFileSync(resolvedHandoffPath, 'utf8'));
      return normalizeHandoffObject(h);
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

    const profileId = args.profileId ? normalizeProfileId(args.profileId) : 'prywatne';
    if (!profileId) throw Error('invalid_coach_profile');
    if (action === 'get_recording_status') {
      await recoveryReady;
      return {
        ok: true,
        recording: Boolean(activeCapture),
        activeProfileId: activeCapture?.profileId || null,
        startedAtUtc: activeCapture?.startedAtUtc || null,
        activeWavPath: activeCapture?.profileId===profileId?activeCapture.wavPath:null,
        spool: activeCapture ? readCaptureSpoolStatus(activeCapture.spoolDir) : null,
        recoveredRecordings: recoveredRecordings.filter(r=>normalizeProfileId(r.profileId)===profileId).slice(-5),
        lastTrainingWavPath:trainingRecordingByProfile.get(profileId)||null
      };
    }

    if (action === 'recover_interrupted_recordings') {
      await recoveryReady;
      const results = await recoverInterrupted();
      return { ok: true, results:results.filter(r=>normalizeProfileId(r.profileId)===profileId), recoveredRecordings: recoveredRecordings.filter(r=>normalizeProfileId(r.profileId)===profileId).slice(-5) };
    }

    const lastTrainingWavPath=trainingRecordingByProfile.get(profileId) || null;
    if(action==='withdraw_training_consent'){
      if(activeCapture?.profileId===profileId){
        const capture=activeCapture;
        capture.revoked=true;
        capture.stopping??=capture.stop();
        try { await capture.stopping; } catch(err){capture.stopping=null;throw err;}
        if(activeCapture===capture)activeCapture=null;
      }
      trainingRecordingByProfile.delete(profileId);
      for(const key of practicePairs.keys())if(JSON.parse(key)[0]===profileId)practicePairs.delete(key);
      for(const [id,p] of reviewPairs)if(p.profileId===profileId)reviewPairs.delete(id);
      return {ok:true};
    }

    // FF-254: articulation drill base + A/B takes with local playback ($0.00).
    if (action === 'get_articulation_drills') {
      let latest = null;
      const ids = vault.listProfileRecordIds({ profileId, kind: 'reports' }).filter(id => !String(id).startsWith('__'));
      for (const id of ids) {
        try {
          const rec = vault.readEncryptedRecord({ profileId, kind: 'reports', recordId: id });
          if (rec?.report && String(rec.report.generatedAtUtc || '') > String(latest?.generatedAtUtc || '')) latest = rec.report;
        } catch {}
      }
      return { ok: true, ...articulationPayload(profileId, latest) };
    }

    if (action === 'save_drill_take') {
      const take = String(args.take || '').toUpperCase();
      if (take !== 'A' && take !== 'B') return { ok: false, reason: 'invalid_drill_take' };
      const drillId = String(args.drillId || '');
      if (!ARTICULATION_EXERCISES.some(ex => ex.id === drillId)) return { ok: false, reason: 'unknown_drill' };
      if (!lastTrainingWavPath || !fs.existsSync(lastTrainingWavPath)) return { ok: false, reason: 'no_training_recording' };
      const prev = drillTakes.get(profileId);
      const entry = prev && prev.drillId === drillId ? { ...prev } : { drillId, A: null, B: null };
      entry[take] = lastTrainingWavPath;
      drillTakes.set(profileId, entry);
      return { ok: true, drillId, hasA: Boolean(entry.A), hasB: Boolean(entry.B) };
    }

    if (action === 'resolve_drill_take') {
      const take = String(args.take || '').toUpperCase();
      const entry = drillTakes.get(profileId);
      const p = entry && (take === 'A' || take === 'B') ? entry[take] : null;
      return p && fs.existsSync(p) ? { ok: true, path: p } : { ok: false, reason: 'no_drill_take' };
    }

    if (action === 'compare_drill_takes') {
      const entry = drillTakes.get(profileId);
      if (!entry?.A || !entry?.B) return { ok: false, reason: 'drill_takes_incomplete' };
      const a = readWavPcm16FromFile(entry.A);
      const b = readWavPcm16FromFile(entry.B);
      if (!a || !b) return { ok: false, reason: 'drill_take_unreadable' };
      const before = computeVadAndAcoustics({ pcm16Samples: a.samples, sampleRateHz: a.sampleRateHz }).objectiveMetrics;
      const after = computeVadAndAcoustics({ pcm16Samples: b.samples, sampleRateHz: b.sampleRateHz }).objectiveMetrics;
      const pick = m => ({
        syllableRateHz: m.syllableRateHz ?? null,
        hesitationCount: m.hesitationCount ?? 0,
        endingFadeCount: m.endingFadeCount ?? 0,
        endingCadenceDropPct: m.endingCadenceDropPct ?? 0,
        snrDb: m.snrDb ?? null,
        qualityGrade: m.qualityGrade || null
      });
      return { ok: true, drillId: entry.drillId, before: pick(before), after: pick(after), costUsd: 0 };
    }

    // FF-255 / FF-277 / REQ-VC30: reading score editor ("Edytor Partytury") + reference audio & A/B, local and $0.00.
    if (action === 'get_score_editor') {
      const takes = scoreTakes.get(profileId) || {};
      return {
        ok: true,
        genres: SCORE_GENRES,
        intents: SCORE_INTENTS,
        wpmReference: WPM_REFERENCE,
        history: listScores(profileId),
        takes: {
          before: Boolean(takes.before),
          after: Boolean(takes.after),
          reference: Boolean(takes.reference),
          referenceKind: takes.referenceKind || null
        },
        costUsd: 0
      };
    }

    if (action === 'propose_score') {
      const text = String(args.text || '').slice(0, 6000);
      if (!text.trim()) return { ok: false, reason: 'score_text_required' };
      const markup = proposeScore(text, { intent: args.intent || null });
      return { ok: true, markup, parsed: parseScore(markup), stressHints: findStressExceptions(text), source: 'local_rules', costUsd: 0 };
    }

    if (action === 'parse_score') {
      const markup = String(args.markup || '').slice(0, 8000);
      const parsed = parseScore(markup);
      const plain = parsed.sentences.flatMap(s => s.phrases.flatMap(p => p.words.map(w => w.text))).join(' ');
      return { ok: true, parsed, stressHints: findStressExceptions(plain) };
    }

    if (action === 'save_score') {
      const markup = String(args.markup || '').slice(0, 8000);
      const parsed = parseScore(markup);
      if (!parsed.stats.wordCount) return { ok: false, reason: 'score_empty' };
      const recordId = args.recordId && /^sc-\d{15}$/.test(String(args.recordId)) ? String(args.recordId) : `sc-${String(Date.now()).padStart(15, '0')}`;
      let lastReading = null;
      try { lastReading = vault.readEncryptedRecord({ profileId, kind: SCORE_KIND, recordId })?.lastReading || null; } catch {}
      vault.saveEncryptedRecord({
        profileId,
        kind: SCORE_KIND,
        recordId,
        payload: {
          kind: 'ProsodyScore',
          title: String(args.title || 'Partytura').slice(0, 120),
          genre: String(args.genre || 'custom').slice(0, 40),
          markup,
          stats: parsed.stats,
          savedAtUtc: new Date().toISOString(),
          lastReading
        }
      });
      return { ok: true, recordId, stats: parsed.stats, history: listScores(profileId) };
    }

    if (action === 'load_score') {
      try {
        const rec = vault.readEncryptedRecord({ profileId, kind: SCORE_KIND, recordId: String(args.recordId || '') });
        if (rec?.markup) return { ok: true, recordId: String(args.recordId), ...rec };
      } catch {}
      return { ok: false, reason: 'score_not_found' };
    }

    if (action === 'save_score_take') {
      const take = String(args.take || '');
      if (take !== 'before' && take !== 'after' && take !== 'reference') return { ok: false, reason: 'invalid_score_take' };
      if (!lastTrainingWavPath || !fs.existsSync(lastTrainingWavPath)) return { ok: false, reason: 'no_training_recording' };
      const entry = { ...(scoreTakes.get(profileId) || {}) };
      entry[take] = lastTrainingWavPath;
      if (take === 'reference') entry.referenceKind = 'recorded_take';
      scoreTakes.set(profileId, entry);
      return { ok: true, take, before: Boolean(entry.before), after: Boolean(entry.after), reference: Boolean(entry.reference), referenceKind: entry.referenceKind || null };
    }

    if (action === 'save_score_reference') {
      const b64 = String(args.wavBase64 || '').trim();
      if (!b64 || b64.length > 14_000_000) return { ok: false, reason: 'invalid_reference_audio' };
      let buf;
      try { buf = Buffer.from(b64, 'base64'); } catch { return { ok: false, reason: 'invalid_reference_audio' }; }
      if (!buf || buf.length < 44 || buf.length > 10 * 1024 * 1024 ||
          buf.subarray(0, 4).toString('ascii') !== 'RIFF' ||
          buf.subarray(8, 12).toString('ascii') !== 'WAVE') {
        return { ok: false, reason: 'invalid_reference_audio' };
      }
      const targetDir = recordingsDir || path.join(os.tmpdir(), 'ff-coach-score-refs');
      fs.mkdirSync(targetDir, { recursive: true });
      const refPath = path.join(targetDir, `score-reference-${profileId}.wav`);
      fs.writeFileSync(refPath, buf);
      const entry = { ...(scoreTakes.get(profileId) || {}), reference: refPath, referenceKind: 'uploaded_wav' };
      scoreTakes.set(profileId, entry);
      return { ok: true, take: 'reference', before: Boolean(entry.before), after: Boolean(entry.after), reference: true, referenceKind: 'uploaded_wav', sizeBytes: buf.length, costUsd: 0 };
    }

    if (action === 'generate_score_guide') {
      const markup = String(args.markup || '').slice(0, 8000);
      let synth;
      try { synth = synthesizeScoreGuideWav(markup); } catch { return { ok: false, reason: 'score_empty' }; }
      const targetDir = recordingsDir || path.join(os.tmpdir(), 'ff-coach-score-refs');
      fs.mkdirSync(targetDir, { recursive: true });
      const refPath = path.join(targetDir, `score-guide-${profileId}.wav`);
      fs.writeFileSync(refPath, synth.wavBuffer);
      const entry = { ...(scoreTakes.get(profileId) || {}), reference: refPath, referenceKind: 'cadence_guide' };
      scoreTakes.set(profileId, entry);
      return {
        ok: true,
        take: 'reference',
        before: Boolean(entry.before),
        after: Boolean(entry.after),
        reference: true,
        referenceKind: 'cadence_guide',
        durationSec: synth.durationSec,
        phraseCount: synth.phraseCount,
        costUsd: 0
      };
    }

    if (action === 'compare_score_takes') {
      const takes = scoreTakes.get(profileId) || {};
      const takeA = ['reference', 'before', 'after'].includes(String(args.takeA || '')) ? String(args.takeA) : (takes.reference ? 'reference' : 'before');
      const takeB = ['reference', 'before', 'after'].includes(String(args.takeB || '')) ? String(args.takeB) : (takes.after ? 'after' : 'before');
      if (takeA === takeB || !takes[takeA] || !takes[takeB] || !fs.existsSync(takes[takeA]) || !fs.existsSync(takes[takeB])) {
        return { ok: false, reason: 'score_takes_incomplete' };
      }
      const pcmA = readWavPcm16FromFile(takes[takeA]);
      const pcmB = readWavPcm16FromFile(takes[takeB]);
      if (!pcmA || !pcmB) return { ok: false, reason: 'score_take_unreadable' };
      const anA = computeVadAndAcoustics({ pcm16Samples: pcmA.samples, sampleRateHz: pcmA.sampleRateHz });
      const anB = computeVadAndAcoustics({ pcm16Samples: pcmB.samples, sampleRateHz: pcmB.sampleRateHz });
      const markup = String(args.markup || '').slice(0, 8000);
      const readA = markup.trim() ? evaluateScoreReading({ markup, analysis: anA }) : null;
      const readB = markup.trim() ? evaluateScoreReading({ markup, analysis: anB }) : null;
      const pick = (an, rd) => ({
        durationSec: Number(((an.durationMs || 0) / 1000).toFixed(1)),
        overallWpm: rd?.overallWpm ?? null,
        contourMatchPct: rd?.contourMatchPct ?? null,
        longPauseOkPct: rd?.longPauseOkPct ?? null,
        avgPauseMs: an.objectiveMetrics?.avgPauseMs ?? null,
        endingFadeCount: an.objectiveMetrics?.endingFadeCount ?? 0,
        rhetoricalCount: an.objectiveMetrics?.rhetoricalCount ?? 0,
        qualityGrade: an.objectiveMetrics?.qualityGrade || null
      });
      const aSummary = pick(anA, readA);
      const bSummary = pick(anB, readB);
      return {
        ok: true,
        takeA,
        takeB,
        a: aSummary,
        b: bSummary,
        deltas: {
          wpmDelta: aSummary.overallWpm != null && bSummary.overallWpm != null ? bSummary.overallWpm - aSummary.overallWpm : null,
          contourMatchDelta: aSummary.contourMatchPct != null && bSummary.contourMatchPct != null ? bSummary.contourMatchPct - aSummary.contourMatchPct : null,
          endingFadeDelta: bSummary.endingFadeCount - aSummary.endingFadeCount,
          avgPauseMsDelta: aSummary.avgPauseMs != null && bSummary.avgPauseMs != null ? Math.round(bSummary.avgPauseMs - aSummary.avgPauseMs) : null
        },
        costUsd: 0
      };
    }

    if (action === 'resolve_score_take') {
      const take = String(args.take || '');
      if (!['before', 'after', 'reference'].includes(take)) return { ok: false, reason: 'invalid_score_take' };
      const p = (scoreTakes.get(profileId) || {})[take];
      return p && fs.existsSync(p) ? { ok: true, path: p } : { ok: false, reason: 'no_score_take' };
    }

    if (action === 'evaluate_score_reading') {
      const take = String(args.take || 'after');
      const p = (scoreTakes.get(profileId) || {})[take];
      if (!p) return { ok: false, reason: 'no_score_take' };
      const pcm = readWavPcm16FromFile(p);
      if (!pcm) return { ok: false, reason: 'score_take_unreadable' };
      const analysis = computeVadAndAcoustics({ pcm16Samples: pcm.samples, sampleRateHz: pcm.sampleRateHz });
      const reading = evaluateScoreReading({ markup: String(args.markup || ''), analysis });
      if (args.recordId && /^sc-\d{15}$/.test(String(args.recordId))) {
        try {
          const rec = vault.readEncryptedRecord({ profileId, kind: SCORE_KIND, recordId: String(args.recordId) });
          if (rec?.markup) {
            vault.saveEncryptedRecord({
              profileId,
              kind: SCORE_KIND,
              recordId: String(args.recordId),
              payload: { ...rec, lastReading: { take, atUtc: new Date().toISOString(), overallWpm: reading.overallWpm, numericWpm: reading.numericWpm, contourMatchPct: reading.contourMatchPct, alignment: reading.alignment } }
            });
          }
        } catch {}
      }
      return { ok: true, take, reading };
    }

    if (action === 'get_progress') {
      const progress = summarizeProfileProgress({ vault, profileId });
      const benchmarks = trainingPlanner ? trainingPlanner.listBenchmarks({ profileId }) : [];
      return { ok: true, progress, benchmarks, voiceBaseline: readVoiceBaselineState(profileId) };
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
        articulation: (view === 'training_center' || view === 'polish_coach')
          ? articulationPayload(profileId, activeRecord?.report)
          : null,
        localAudioAvailable: Boolean(localAudioPath),
        pendingHandoff: readFreshHandoff(),
        postMeetingQueue: readPostQueue().filter(q => (q.status || 'pending') === 'pending').map(summarizeQueueItem),
        queueUnavailable:orchestrator?.queueMigration?.unavailable||0,
        azureConfigured:Boolean(process.env.AZURE_SPEECH_KEY&&process.env.AZURE_SPEECH_REGION),
        pendingBatchJobs: orchestrator && typeof orchestrator.listQueuedBatchJobs === 'function'
          ? orchestrator.listQueuedBatchJobs({ profileId })
          : [],
        interruptedJobs: orchestrator && typeof orchestrator.listInterruptedJobs === 'function'
          ? orchestrator.listInterruptedJobs({ profileId })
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
        latestReport: safeForDelivery(activeRecord?.report || null),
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
          spool: activeCapture ? readCaptureSpoolStatus(activeCapture.spoolDir) : null,
          activeProfileId: activeCapture?.profileId || null,
          startedAtUtc: activeCapture?.startedAtUtc || null,
          lastTrainingWavPath
        },
        voiceBaseline: (view === 'training_center' || view === 'progress') ? readVoiceBaselineState(profileId) : null,
        voiceProgram: (view === 'training_center' || view === 'progress' || view === 'voice_coach') ? readVoiceProgramView(profileId) : null,
        voiceWarmup: view === 'training_center' ? voiceWarmupPayload(profileId, args.warmupMode) : null
      };
    }

    // FF-252: guided voice warm-up + voice hygiene. Local DSP only, no OpenAI budget ($0.00).
    if (action === 'get_voice_warmup') {
      return { ok: true, ...voiceWarmupPayload(profileId, args.warmupMode) };
    }

    if (action === 'save_sss_record') {
      let result;
      try {
        result = recordSss(readWarmupState(profileId), args.seconds);
      } catch (e) {
        return { ok: false, reason: e.message };
      }
      writeWarmupState(profileId, result.state);
      return { ok: true, isRecord: result.isRecord, sssBestSec: result.state.sssBestSec, costUsd: 0 };
    }

    if (action === 'analyze_hum') {
      if (!args.recordingConsent) return { ok: false, reason: 'recording_consent_required', saved: false };
      const syllable = String(args.syllable || '');
      if (!HUM_SYLLABLES.includes(syllable)) return { ok: false, reason: 'invalid_hum_syllable' };
      const wavPath = args.audioFilePath ? String(args.audioFilePath) : lastTrainingWavPath;
      const pcm = wavPath ? readWavPcm16FromFile(wavPath) : null;
      if (!pcm) return { ok: false, reason: 'no_hum_recording' };
      const measurement = computeWarmthLowBandRatio({ pcm16Samples: pcm.samples, sampleRateHz: pcm.sampleRateHz });
      if (measurement.warmthLowBandRatio === null) return { ok: false, reason: 'hum_too_quiet', measurement };
      const result = recordHum(readWarmupState(profileId), { syllable, measurement });
      writeWarmupState(profileId, result.state);
      return { ok: true, measurement: result.entry, previous: result.previous, costUsd: 0 };
    }

    if (action === 'save_voice_hygiene') {
      const state = recordHygiene(readWarmupState(profileId), { checks: args.checks || {}, date: args.date });
      writeWarmupState(profileId, state);
      return { ok: true, summary: summarizeWarmupState(state) };
    }

    if (action === 'complete_voice_warmup') {
      const state = recordWarmupSession(readWarmupState(profileId), {
        mode: args.warmupMode,
        completedSteps: Array.isArray(args.completedSteps) ? args.completedSteps.map(String) : []
      });
      writeWarmupState(profileId, state);
      return { ok: true, summary: summarizeWarmupState(state) };
    }

    // FF-251: 3-take voice diagnosis ("Mapa głosu"). Takes stay in memory until all 3 are analysed;
    // only the finished, encrypted VoiceBaselineProfile is written to the profile vault.
    // FF-256 / REQ-VC31: 12-week voice programme, daily 3-element session, checkpoints, station checklist.
    if (action === 'get_voice_program') {
      return { ok: true, voiceProgram: readVoiceProgramView(profileId) };
    }

    if (action === 'start_voice_program') {
      const existing = readProgramState(profileId);
      if (existing?.startedAtUtc && args.restart !== true) return { ok: false, reason: 'voice_program_already_started' };
      const baselines = listBaselinesWithIds(profileId);
      const state = createProgramState({ week0BaselineId: baselines.length ? baselines[baselines.length - 1].recordId : null });
      if (existing?.checklist) state.checklist = existing.checklist;
      writeProgramState(profileId, state);
      return { ok: true, voiceProgram: readVoiceProgramView(profileId) };
    }

    if (action === 'adjust_voice_program') {
      const state = readProgramState(profileId);
      if (!state?.startedAtUtc) return { ok: false, reason: 'voice_program_not_started' };
      writeProgramState(profileId, adjustProgram(state, Number(args.delta)));
      return { ok: true, voiceProgram: readVoiceProgramView(profileId) };
    }

    if (action === 'complete_program_session') {
      const state = readProgramState(profileId);
      if (!state?.startedAtUtc) return { ok: false, reason: 'voice_program_not_started' };
      try {
        const exId = String(args.exerciseId || '');
        const hasMeasurements = args.measurements && typeof args.measurements === 'object';
        const effectiveCriteria = Array.isArray(args.criteria) && args.criteria.length
          ? args.criteria
          : (hasMeasurements ? getExerciseCriteria(exId) : null);
        writeProgramState(profileId, recordProgramSession(state, {
          exerciseId: exId,
          criteria: effectiveCriteria,
          measurements: hasMeasurements ? args.measurements : null
        }));
      } catch (e) {
        return { ok: false, reason: e.message };
      }
      return { ok: true, voiceProgram: readVoiceProgramView(profileId) };
    }

    if (action === 'save_station_checklist') {
      const state = recordStationChecklist(readProgramState(profileId) || { kind: 'VoiceProgramState', version: 1, sessions: [] }, { checkedIds: args.checkedIds });
      writeProgramState(profileId, state);
      return { ok: true, checklist: state.checklist };
    }

    if (action === 'get_voice_diagnosis') {
      return { ok: true, ...readVoiceBaselineState(profileId) };
    }

    if (action === 'reset_voice_diagnosis') {
      pendingVoiceTrials.delete(profileId);
      return { ok: true, pendingTrialIds: [] };
    }

    if (action === 'analyze_voice_trial') {
      if (!args.recordingConsent) {
        pendingVoiceTrials.delete(profileId);
        return { ok: false, reason: 'recording_consent_required', saved: false };
      }
      const trialId = String(args.trialId || '');
      if (!TRIAL_IDS.includes(trialId)) return { ok: false, reason: 'unknown_voice_trial' };
      const wavPath = args.audioFilePath ? String(args.audioFilePath) : lastTrainingWavPath;
      const pcm = wavPath ? readWavPcm16FromFile(wavPath) : null;
      if (!pcm) return { ok: false, reason: 'no_trial_recording' };
      const analysis = computeVadAndAcoustics({ pcm16Samples: pcm.samples, sampleRateHz: pcm.sampleRateHz });
      const trial = summarizeVoiceTrial({
        trialId,
        analysis,
        wordCount: trialId === 'reading' ? READING_WORD_COUNT : null
      });
      const pending = pendingVoiceTrials.get(profileId) || new Map();
      pending.set(trialId, trial);
      pendingVoiceTrials.set(profileId, pending);
      return {
        ok: true,
        trial,
        pendingTrialIds: [...pending.keys()],
        complete: TRIAL_IDS.every(id => pending.has(id))
      };
    }

    if (action === 'save_voice_baseline') {
      if (!args.recordingConsent) {
        pendingVoiceTrials.delete(profileId);
        return { ok: false, reason: 'recording_consent_required', saved: false };
      }
      const pending = pendingVoiceTrials.get(profileId);
      const missing = TRIAL_IDS.filter(id => !pending?.has(id));
      if (missing.length) return { ok: false, reason: 'voice_diagnosis_incomplete', missingTrialIds: missing };
      const previous = readVoiceBaselineState(profileId).latest;
      const baseline = buildVoiceBaselineProfile({ profileId, trials: [...pending.values()] });
      vault.saveEncryptedRecord({
        profileId,
        kind: VOICE_BASELINE_KIND,
        recordId: `vb-${String(Date.now()).padStart(15, '0')}`,
        payload: baseline
      });
      pendingVoiceTrials.delete(profileId);
      return { ok: true, saved: true, baseline, comparison: compareVoiceBaselines(previous, baseline) };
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
      if(args.planEstimate===true){
        const cfg=budgetGuard.config;
        const minutes=audioMinutes*Math.min(1,Math.max(0,Number(args.speechRatio??1)));
        const plan=minutes>0?audioPlan(Math.round(minutes*60000)):[];
        const extra=minutes&&args.deepReview===true?2:0;
        const text=preEstimateCoachCost({config:cfg,modelId:cfg.defaults.defaultTextModelId,audioMinutes:0,
          textInputTokens:Math.max(400,Number(args.textInputTokens)||0),expectedOutputTokens:4500,mode:'sync'});
        const audio=plan.length?preEstimateCoachCost({config:cfg,modelId:cfg.defaults.defaultAudioModelId,
          audioMinutes:minutes+extra/2,vadSpeechRatio:1,textInputTokens:6200*(plan.length+extra),
          expectedOutputTokens:(plan.length+extra>1?3200:6000)*plan.length+1800*extra,mode:args.mode}):null;
        estimate.planUsd=text.selectedUsd+(audio?.selectedUsd||0);
        estimate.clipCount=plan.length;
        estimate.maxReplays=extra;
      }
      return {
        ok: true,
        fileMeta,
        estimate,
        wallet: budgetGuard.getWalletStatus()
      };
    }

    if(action==='export_blind_cards'){
      const {key,cards}=blindCards(args.samples);
      const recordId=randomUUID();
      vault.saveEncryptedRecord({profileId,kind:'blind_key',recordId,payload:{key,ai:args.samples.map(x=>x.scores??{})}});
      return {ok:true,recordId,cards,index:{recordId,order:Object.fromEntries(Object.entries(key).map(([code,x])=>[code,{sample:x.index+1,deck:x.rater==='a'?1:2}]))}};
    }
    if (action === 'export_vault_blind_pack') {
      // FF-267: Export anonymized blind assessment decks directly from Vault reports (zero PII, zero raw transcripts).
      const permission = args.permission === 'approved' ? 'approved' : 'synthetic';
      const ids = vault.listProfileRecordIds({ profileId, kind: 'reports' }).filter(id => !String(id).startsWith('__'));
      const samples = [];
      for (const id of ids) {
        try {
          const rec = vault.readEncryptedRecord({ profileId, kind: 'reports', recordId: id });
          const r = rec?.report;
          if (!r || r.isSimulation) continue;
          const lang = r.language === 'en' ? 'en' : 'pl';
          const scenarioMap = { negotiation: 'objection', escalation: 'escalation', steering: 'decision', status: 'update' };
          const scenario = scenarioMap[r.meetingGroup] || 'update';
          const vc = r.voiceCoach?.subjectiveObservations || {};
          samples.push({
            permission,
            language: lang,
            scenario,
            scores: {
              voice: vc.dictionScore ?? vc.intonationScore ?? null,
              prosody: vc.intonationScore ?? null,
              rhetoric: r.executiveCoach?.overallScore ?? null,
              meeting: r.meetingPerformanceCoach?.overallScore ?? null,
              language: r.polishCoach?.overallScore ?? null,
              correlation: r.crossCorrelation?.status === 'evaluated' ? 4 : null,
              practice: r.postMeetingSummary?.drillSpec?.passCriteria ? 4 : null,
              reliability: r.quality?.overallScore ? Math.round(r.quality.overallScore * 2) / 2 : null
            }
          });
        } catch {}
      }
      if (!samples.length) return { ok: false, reason: 'no_vault_reports_for_blind_pack' };
      const { key, cards } = blindCards(samples);
      const recordId = randomUUID();
      vault.saveEncryptedRecord({ profileId, kind: 'blind_key', recordId, payload: { key, ai: samples.map(x => x.scores ?? {}) } });
      return {
        ok: true,
        recordId,
        sampleCount: samples.length,
        cards,
        index: { recordId, order: Object.fromEntries(Object.entries(key).map(([code, x]) => [code, { sample: x.index + 1, deck: x.rater === 'a' ? 1 : 2 }])) }
      };
    }
    if(action==='evaluate_blind_cards'){
      const entry=vault.readEncryptedRecord({profileId,kind:'blind_key',recordId:args.recordId});
      if(!entry) throw Error('blind_key_missing');
      return {ok:true,comparison:scoreBlind(entry.key,args.decks,entry.ai)};
    }
    if(action==='review_training_pair'){
      const id=String(args.pairId||'');
      const pair=reviewPairs.get(id);
      if(!pair||pair.profileId!==profileId||pair.busy)return {ok:false,reason:'pair_expired'};
      if(args.cloudAiAuthorized!==true||args.recordingConsent!==true)return {ok:false,reason:'missing_cloud_consent'};
      pair.busy=true;
      try{
        const result=await reviewPractice({vault,profileId,guard:budgetGuard,provider:orchestrator?.audioProvider,
          recordingConsent:true,cloudAiAuthorized:true,pair,scenario:args.scenario});
        if(result.ok||result.chargedUsd!=null)reviewPairs.delete(id);
        return result;
      }finally{pair.busy=false;}
    }
    if (action === 'analyze_ab_practice') {
      const targetPath = args.wavPath ? String(args.wavPath) : trainingRecordingByProfile.get(profileId);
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
      const selected=baseRec?.report?.lesson?.moments?.find(m=>m.turnId===args.turnId);
      const practice=practiceMetricsFor(practiceVad,args);
      const pairKey=JSON.stringify([profileId,wantedId,args.turnId||null]);
      const capture=!args.wavPath&&trainingRecordingByProfile.get(profileId)===targetPath
        ? {path:targetPath,hash:crypto.createHash('sha256').update(Buffer.from(pcmObj.samples.buffer)).digest('hex')}:null;
      if(args.newPair===true)practicePairs.delete(pairKey);
      if(args.newPair===true && practice.status==='measured' && practice.durationSec>=20 && practice.durationSec<=40)
        practicePairs.set(pairKey,{take:practice,path:targetPath,capture});
      const saved=args.usePracticeA===true || args.newPair===true ? practicePairs.get(pairKey) : null;
      const baselineMetrics=saved?.take ?? (args.usePracticeA||args.newPair?null:selected?.metrics) ?? null;
      const compareMode = args.mode === 'meeting_vs_drill' ? 'meeting_vs_drill' : 'strict';
      const matched=compareTakes(baselineMetrics,practice,{sameContent:args.sameContent===true && saved?.path!==targetPath,sameSetup:args.sameSetup,mode:compareMode});
      let pairId=null;
      for(const [id,p] of reviewPairs)if(p.expires<Date.now()||p.profileId===profileId)reviewPairs.delete(id);
      if(matched.status==='comparable'&&saved?.capture&&capture&&capture.hash!==saved.capture.hash){
        pairId=randomUUID();
        reviewPairs.set(pairId,{a:saved.capture,b:capture,profileId,expires:Date.now()+15*60000});
      }
      const comparison={deltas:{},improvements:[],watchouts:[]};
      if(matched.status==='comparable' || matched.status==='comparable_approximate') comparison.deltas=Object.fromEntries(matched.rows.map(x=>[x.key+'Delta',x.delta]));

      return {
        ok: true,
        practiceWavPath: targetPath,pairId,
        practiceDurationSec: Number((practiceVad.durationMs / 1000).toFixed(1)),
        baselineRecordId: wantedId,
        comparisonWarning: 'Warunki i źródła nagrania bazowego oraz próby nie są potwierdzone. Różnice mogą wynikać ze sprzętu lub otoczenia, a nie zmiany głosu.',
        baseline: baselineMetrics, matched, savedA:args.newPair===true && saved?.path===targetPath,
        practice: practice.status==='measured'?{...practice,pitchMeanHz:practiceMetrics.pitchMeanHz,contour:practiceMetrics.contour}:practice,
        comparison
      };
    }

    // FF-261: shared speaker-isolation helper for local file, post-meeting queue & Stream Deck audio paths.
    async function prepareIsolatedAudioForPipeline({ audioFilePath, transcriptText, userSpeaker, speakerConfirmed, mode }) {
      const rawSpeaker = typeof userSpeaker === 'string' ? userSpeaker.trim() : '';
      const effectiveMode = mode || (audioFilePath ? 'audio_plus_transcript' : 'text_only');
      if (!audioFilePath || effectiveMode === 'text_only' || effectiveMode === 'pdf_only') {
        return { ok: true, audioFilePath: audioFilePath || null, userSpeaker: rawSpeaker || null, spanMappings: null, sourceDurationMs: null, sourceIntervals: [], cleanupDir: null };
      }
      const turns = extractSpeakerTurnSpans(transcriptText || '');
      const speakers = new Set(turns.map(t => String(t.speaker || '').trim().toLowerCase()).filter(Boolean));
      if (speakers.size <= 1) {
        const single = speakers.size === 1 ? (turns.find(t => t.speaker)?.speaker || rawSpeaker || null) : (rawSpeaker || null);
        return { ok: true, audioFilePath, userSpeaker: single, spanMappings: null, sourceDurationMs: null, sourceIntervals: [], cleanupDir: null };
      }
      if (speakerConfirmed !== true || !rawSpeaker || rawSpeaker.toLowerCase() === 'unknown') {
        return { ok: false, status: 'blocked_speaker_isolation', reason: 'speaker_selection_required' };
      }
      if (!speakers.has(rawSpeaker.toLowerCase())) {
        return { ok: false, status: 'blocked_speaker_isolation', reason: 'speaker_selection_invalid' };
      }
      if (!fs.existsSync(audioFilePath)) {
        return { ok: false, status: 'blocked_speaker_isolation', reason: 'speaker_specific_audio_required' };
      }
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-iso-'));
      try {
        let wavPath = audioFilePath;
        const ext = path.extname(audioFilePath).toLowerCase();
        if (ext !== '.wav') {
          if (typeof mediaConvertFn !== 'function') {
            return { ok: false, status: 'blocked_speaker_isolation', reason: 'speaker_specific_audio_required' };
          }
          wavPath = path.join(tmpDir, 'converted.wav');
          await mediaConvertFn({ inputPath: audioFilePath, outputWavPath: wavPath });
        }
        const pcm = readWavPcm16FromFile(wavPath);
        const totalDurationMs = pcm?.samples?.length ? Math.round((pcm.samples.length * 1000) / pcm.sampleRateHz) : null;
        const aligned = timeline(turns, rawSpeaker, totalDurationMs);
        const sentences = aligned
          .filter(t => t.speaker && Number.isFinite(t.startMs) && Number.isFinite(t.endMs) && t.endMs > t.startMs)
          .map(t => ({ speaker: t.speaker, start_time: t.startMs / 1000, end_time: t.endMs / 1000 }));
        if (!sentences.length || !sentences.some(s => s.speaker.toLowerCase() === rawSpeaker.toLowerCase())) {
          fs.rmSync(tmpDir, { recursive: true, force: true });
          return { ok: false, status: 'blocked_speaker_isolation', reason: 'speaker_specific_audio_required' };
        }
        const spkWavPath = path.join(tmpDir, 'speaker-isolated.wav');
        const sliced = sliceWavBySpeakerIntervals({
          wavPath,
          outWavPath: spkWavPath,
          sentences,
          userSpeaker: rawSpeaker
        });
        return {
          ok: true,
          audioFilePath: sliced.outWavPath,
          userSpeaker: rawSpeaker,
          spanMappings: sliced.spanMappings || null,
          sourceDurationMs: sliced.sourceDurationMs || totalDurationMs,
          sourceIntervals: sentences.map(s => ({ startMs: Math.round(s.start_time * 1000), endMs: Math.round(s.end_time * 1000), speaker: s.speaker })),
          cleanupDir: tmpDir
        };
      } catch (err) {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
        const msg = String(err?.message || '');
        const reason = ['speaker_overlap_requires_manual_review', 'speaker_specific_audio_required', 'speaker_selection_invalid'].includes(msg)
          ? msg
          : 'speaker_specific_audio_required';
        return { ok: false, status: 'blocked_speaker_isolation', reason };
      }
    }

    if (action === 'analyze_local_file') {
      if (!orchestrator) throw Error('orchestrator_not_attached');
      const requestedMode = args.mode || (args.filePath ? 'audio_plus_transcript' : 'text_only');
      const iso = await prepareIsolatedAudioForPipeline({
        audioFilePath: args.filePath ? String(args.filePath) : null,
        transcriptText: String(args.transcriptText || ''),
        userSpeaker: args.userSpeaker ? String(args.userSpeaker) : '',
        speakerConfirmed: args.speakerConfirmed === true,
        mode: requestedMode
      });
      if (!iso.ok) {
        return { ok: false, status: iso.status, reason: iso.reason, result: { status: iso.status, reason: iso.reason } };
      }
      try {
        const result = await orchestrator.runPipeline({
          // Derived from the content, so a retry of the same recording is the same meeting: it does not
          // add a second report or pay for the analysis again.
          meetingId: args.meetingId || localContentMeetingId(args.filePath, args.transcriptText),
          title: args.title || (args.filePath ? String(args.filePath).split(/[\\/]/).pop() : 'Lokalne nagranie'),
          explicitProfile: profileId,
          recordingConsent: Boolean(args.recordingConsent),
          cloudAiAuthorized: Boolean(args.cloudAiAuthorized),
          audioFilePath: iso.audioFilePath,
          spanMappings: iso.spanMappings,
          sourceDurationMs: iso.sourceDurationMs,
          sourceIntervals: iso.sourceIntervals,
          deepReview:args.deepReview===true,wordTimes:args.wordTimes,azureConsent:args.azureConsent===true,
          transcriptText: String(args.transcriptText || ''),
          userSpeaker: iso.userSpeaker || (args.userSpeaker ? String(args.userSpeaker) : null),
          language: args.language === 'en' ? 'en' : 'pl',
          mode: requestedMode,
          executionMode: args.executionMode === 'sync' ? 'sync' : 'batch'
        });
        return { ok: true, result };
      } finally {
        if (iso.cleanupDir) { try { fs.rmSync(iso.cleanupDir, { recursive: true, force: true }); } catch {} }
      }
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
      const selectedSpeaker = String(args.userSpeaker || '').trim();
      if (args.speakerConfirmed !== true || !selectedSpeaker || selectedSpeaker.toLowerCase() === 'unknown') {
        return { ok: false, reason: 'speaker_selection_required' };
      }

      const detail = await fetchFirefliesTranscriptDetail({ transcriptId, apiKey: ffKey, fetchImpl });
      const speakerExists = detail.sentences.some(s =>
        String(s?.speaker_name || '').trim().toLowerCase() === selectedSpeaker.toLowerCase());
      if (!speakerExists) return { ok: false, reason: 'speaker_selection_invalid' };
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-ui-run-'));
      let audioFilePath = null;
      let slicedDurationMin = null, sourceDurationMs = detail.durationSeconds * 1000 || null;
      let spanMappings = null;
      let audioFallbackReason = null;
      const requestedMode = String(args.mode || 'auto');
      if(requestedMode==='audio_required'&&!orchestrator.audioProvider)throw Error('openai_api_key_required');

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
              userSpeaker: selectedSpeaker
            });
            audioFilePath = sliced.outWavPath;
            slicedDurationMin = Number((sliced.slicedDurationMs / 60_000).toFixed(2));
            sourceDurationMs = sliced.sourceDurationMs || sourceDurationMs;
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

        if(requestedMode==='audio_required'&&!audioFilePath)throw Error('audio_required');
        const result = await orchestrator.runPipeline({
          meetingId: detail.id,
          title: detail.title || detail.id,
          explicitProfile: profileId,
          recordingConsent: Boolean(args.recordingConsent),
          cloudAiAuthorized: Boolean(args.cloudAiAuthorized),
          audioFilePath,
          spanMappings,
          sourceDurationMs, transcriptText: detail.transcriptText,
          deepReview:args.deepReview===true,wordTimes:args.wordTimes,azureConsent:args.azureConsent===true,
          sourceIntervals:detail.sentences.map(s=>({startMs:Math.round(s.start_time*1000),endMs:Math.round(s.end_time*1000),speaker:s.speaker_name})),
          userSpeaker: selectedSpeaker,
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

    if (action === 'resume_coach_job' || action === 'discard_coach_job') {
      if (!orchestrator) throw Error('orchestrator_not_attached');
      const jobId = String(args.jobId || '').trim();
      if (!orchestrator.listInterruptedJobs({ profileId }).some(j => j.jobId === jobId)) throw Error('interrupted_job_not_found');
      if (action === 'discard_coach_job') {
        orchestrator.discardJob({ jobId });
        return { ok: true };
      }
      return { ok: true, result: await orchestrator.resumeJob({ jobId }) };
    }

    if (action === 'poll_coach_batch') {
      if (!orchestrator || typeof orchestrator.pollBatchJob !== 'function') {
        throw Error('orchestrator_not_attached');
      }
      const jobId = String(args.jobId || '').trim();
      if (!jobId) throw Error('batch_job_id_required');
      const result = await orchestrator.pollBatchJob({ jobId, profileId });
      return { ok: true, result };
    }

    if (action === 'get_training_due') {
      return {
        ok: true,
        plan: trainingPlanner.getDueDailyPlan({ profileId, maxMinutes: Number(args.maxMinutes || 15) })
      };
    }

    if (action === 'evaluate_training_card') {
      const cardId = String(args.cardId || '').trim();
      if (!cardId) return { ok: false, reason: 'training_card_required' };
      const recordingPath = trainingRecordingByProfile.get(profileId);
      if (!recordingPath || !fs.existsSync(recordingPath)) {
        return { ok: true, evaluation: { status: 'not_evaluated', checks: [], reason: 'profile_recording_missing' } };
      }
      const media = ingestManualMediaFile({ filePath: recordingPath });
      if (media.format !== 'wav') {
        return { ok: true, evaluation: { status: 'not_evaluated', checks: [], reason: 'recording_format_unsupported' } };
      }
      const pcm = readWavPcm16FromFile(media.filePath, media.sampleRateHz);
      if (!pcm?.samples?.length || !pcm.sampleRateHz) {
        return { ok: true, evaluation: { status: 'not_evaluated', checks: [], reason: 'recording_data_missing' } };
      }
      const analysis=computeVadAndAcoustics({pcm16Samples:pcm.samples,sampleRateHz:pcm.sampleRateHz});
      const measurements=practiceMetricsFor(analysis,args);
      const evaluation = trainingPlanner.evaluateCard({ profileId, cardId, measurements });
      return { ok: true, evaluation };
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
            wavPath: activeCapture.profileId===profileId?activeCapture.wavPath:null,
            routedView: 'training_center'
          };
        }
        const recDir = recordingsDir || path.join(os.tmpdir(), 'ff-coach-training-recordings');
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const wavPath = path.join(recDir, `training-${profileId}-${stamp}.wav`);
        const stopFlagPath = path.join(os.tmpdir(), `ff-coach-stop-${crypto.randomUUID()}.flag`);
        const spoolDir = path.join(effectiveSpoolRoot, path.basename(wavPath, '.wav'));
        trainingRecordingByProfile.delete(profileId);
        const cap = captureStartFn({
          profileId,
          wavPath,
          stopFlagPath,
          spoolDir,
          maxSeconds: Number(args.maxSeconds || 300)
        });
        activeCapture = { spoolDir, ...cap, profileId, startedAtUtc: new Date().toISOString() };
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
        const capture=activeCapture;
        if(capture.profileId!==profileId)return {ok:false,reason:'other_profile_recording'};
        capture.stopping??=capture.stop();
        let stopped;
        try {stopped=await capture.stopping;}catch(err){capture.stopping=null;throw err;}
        if(capture!==activeCapture || capture.revoked)return {ok:false,reason:'recording_not_available'};
        const savedWav = stopped?.wavPath || capture.wavPath;
        const recordingProfile = capture.profileId;
        reviewPairs.forEach((value,k)=>{if(value.profileId===recordingProfile)reviewPairs.delete(k);});
        if (savedWav && fs.existsSync(savedWav)) trainingRecordingByProfile.set(recordingProfile, savedWav);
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
          topActions: safeForDelivery(latest?.report)?.postMeetingSummary?.topActions || [],
          nextDayDrill: safeForDelivery(latest?.report)?.postMeetingSummary?.nextDayDrill || null
        };
      }
      if (sdAction === 'analyze_last_utterance') {
        if (!orchestrator) {
          return { ok: false, streamDeckAction: sdAction, reason: 'orchestrator_not_attached' };
        }
        const targetWav = args.audioFilePath || trainingRecordingByProfile.get(profileId);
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
          userSpeaker: args.userSpeaker ? String(args.userSpeaker) : null,
          executionMode:args.executionMode==='batch'?'batch':'sync',
          mode: targetWav ? (args.mode || 'audio_plus_transcript') : (args.mode || 'text_only')
        });
        return { ok: runRes.status === 'completed', streamDeckAction: sdAction, routedView: 'voice_coach', result: runRes };
      }
      if (sdAction === 'analyze_last_meeting') {
        if (!orchestrator) {
          return { ok: false, streamDeckAction: sdAction, reason: 'orchestrator_not_attached' };
        }
        if (args.transcriptText || args.audioFilePath) {
          const requestedMode = args.mode || (args.audioFilePath ? 'audio_plus_transcript' : 'text_only');
          const iso = await prepareIsolatedAudioForPipeline({
            audioFilePath: args.audioFilePath || null,
            transcriptText: args.transcriptText || '',
            userSpeaker: args.userSpeaker ? String(args.userSpeaker) : '',
            speakerConfirmed: args.speakerConfirmed === true,
            mode: requestedMode
          });
          if (!iso.ok) {
            return { ok: false, streamDeckAction: sdAction, reason: iso.reason, routedView: 'audio_library', result: { status: iso.status, reason: iso.reason } };
          }
          try {
            const runRes = await orchestrator.runPipeline({
              meetingId: args.meetingId || `sd-${Date.now()}`,
              title: args.title || 'Ostatnie spotkanie (Stream Deck)',
              explicitProfile: profileId,
              recordingConsent: Boolean(args.recordingConsent),
              cloudAiAuthorized: Boolean(args.cloudAiAuthorized),
              audioFilePath: iso.audioFilePath,
              spanMappings: iso.spanMappings,
              sourceDurationMs: iso.sourceDurationMs,
              sourceIntervals: iso.sourceIntervals,
              transcriptText: args.transcriptText || '',
              userSpeaker: iso.userSpeaker,
              mode: requestedMode
            });
            return { ok: runRes.status === 'completed', streamDeckAction: sdAction, routedView: 'meeting_review', result: runRes };
          } finally {
            if (iso.cleanupDir) { try { fs.rmSync(iso.cleanupDir, { recursive: true, force: true }); } catch {} }
          }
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
        if (args.speakerConfirmed !== true || !String(args.userSpeaker || '').trim()) {
          return { ok: false, streamDeckAction: sdAction, reason: 'speaker_selection_required',
            candidateSession: candidate, routedView: 'audio_library' };
        }
        return handleCoachRequest({
          action: 'analyze_fireflies_session',
          profileId,
          transcriptId: candidate.id,
          driveFileId: candidate.driveMp3?.id || null,
          userSpeaker: String(args.userSpeaker),
          speakerConfirmed: true,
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
          report: safeForDelivery(chosen.report),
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
        report: safeForDelivery(chosen.report),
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
      if (Array.isArray(args.voiceCorpus) && args.voiceCorpus.length > 0 && typeof args.voiceEvaluator === 'function') {
        const voiceBench = await runVoiceRegressionBenchmark({
          corpus: args.voiceCorpus,
          evaluator: args.voiceEvaluator,
          independentReference: args.independentReference || null
        });
        return { ok: true, voiceBenchmark: voiceBench };
      }
      const dataset = buildDefault20BenchmarkDataset();
      const useCloud = Boolean(args.useCloudAi);
      if (useCloud && !args.cloudAiAuthorized) {
        return { ok: false, reason: 'cloud_ai_authorization_required' };
      }
      if (useCloud && !orchestrator) {
        return { ok: false, reason: 'orchestrator_not_attached' };
      }
      const variants = useCloud ? ['transcript_only'] : ['transcript_only', 'specialist_acoustics'];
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
              expertAgreementScore: null,
              citedQuotes: rw?.originalUtterance ? [rw.originalUtterance] : [],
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
            expertAgreementScore: null,
            citedQuotes: [sample.anchorQuote],
            containsMedicalDiagnosis: false
          };
        }
      });
      const calibratedZeroToHundredReady = false;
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

    if (action === 'set_handoff') {
      const normalized = normalizeHandoffObject(args.handoff);
      if (!normalized) {
        return { ok: false, reason: 'invalid_handoff' };
      }
      memoryPendingHandoff = normalized;
      return { ok: true };
    }

    if (action === 'clear_handoff') {
      memoryPendingHandoff = null;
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
      const requestedMode = hasAudioFile ? 'audio_plus_transcript' : 'text_only';
      const iso = await prepareIsolatedAudioForPipeline({
        audioFilePath: hasAudioFile ? item.wavPath : null,
        transcriptText: item.transcriptText || '',
        userSpeaker: args.userSpeaker ? String(args.userSpeaker) : '',
        speakerConfirmed: args.speakerConfirmed === true,
        mode: requestedMode
      });
      if (!iso.ok) {
        return { ok: false, status: iso.status, reason: iso.reason, candidateId, analyzedProfileId: targetProfile };
      }
      try {
        const result = await orchestrator.runPipeline({
          meetingId: item.id,
          title: item.title,
          explicitProfile: targetProfile,
          recordingConsent,
          cloudAiAuthorized,
          audioFilePath: iso.audioFilePath,
          spanMappings: iso.spanMappings,
          sourceDurationMs: iso.sourceDurationMs,
          sourceIntervals: iso.sourceIntervals,
          transcriptText: item.transcriptText || '',
          userSpeaker: iso.userSpeaker,
          language: args.language === 'en' ? 'en' : 'pl',
          mode: requestedMode,
          executionMode: args.executionMode === 'batch' ? 'batch' : 'sync',
          modelId: args.modelId || undefined
        });
        const accepted = result?.status === 'completed' || result?.status === 'queued_batch';
        if (accepted) writePostQueue(readPostQueue().filter(q => q.id !== candidateId));
        return { ...result, ok: accepted, candidateId, analyzedProfileId: targetProfile };
      } finally {
        if (iso.cleanupDir) { try { fs.rmSync(iso.cleanupDir, { recursive: true, force: true }); } catch {} }
      }
    }

    throw Error(`unknown_coach_action:${action}`);
  };
}

