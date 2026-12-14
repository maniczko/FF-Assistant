/**
 * FF-220 / FF-224: Coach UI Views Registry (11 views) & Stream Deck Command Handler (6 actions).
 * Mounted alongside Calendar Explorer /productivity & /brief endpoints without altering Live P0 UI.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { normalizeProfileId } from './profile-vault.mjs';
import { summarizeProfileProgress } from './training-planner.mjs';
import { preEstimateCoachCost } from './coach-budget-guard.mjs';
import { ingestManualMediaFile, extractAudioTrackWithWmf } from './manual-audio-source.mjs';
import { fetchFirefliesTranscriptDetail } from './fireflies-api-source.mjs';
import {
  fetchRecentFirefliesMetadata,
  listDriveRecordingsViaCli,
  downloadDriveMp3ViaCli,
  pairSessionsWithDrive,
  sliceWavBySpeakerIntervals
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

export function createCoachApiHandler({
  vault,
  budgetGuard,
  trainingPlanner,
  orchestrator = null,
  notionSync = null,
  firefliesApiKey = '',
  fetchImpl = globalThis.fetch,
  driveListFn = listDriveRecordingsViaCli,
  driveDownloadFn = downloadDriveMp3ViaCli,
  mediaConvertFn = extractAudioTrackWithWmf
} = {}) {
  return async function handleCoachRequest(args = {}) {
    const action = String(args.action || 'get_dashboard').trim();

    if (action === 'list_views') {
      return { ok: true, views: COACH_UI_VIEWS, streamDeckActions: STREAM_DECK_ACTIONS };
    }

    if (action === 'get_wallet') {
      return { ok: true, wallet: budgetGuard ? budgetGuard.getWalletStatus() : null };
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
      const activeRecord = wantedRecordId
        ? vault.readEncryptedRecord({ profileId, kind: 'reports', recordId: wantedRecordId })
        : null;

      return {
        ok: true,
        view,
        profileId,
        wallet,
        pricingCatalog,
        progress,
        duePlan,
        benchmarks,
        reportsIndex,
        activeRecordId: wantedRecordId,
        latestRecordMeta: activeRecord ? { title: activeRecord.title || null, estimate: activeRecord.estimate || null, speakerMinutesAnalyzed: activeRecord.speakerMinutesAnalyzed ?? null } : null,
        latestReport: activeRecord?.report || null,
        reportCount: reportsIndex.length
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
      const ffKey = String(args.firefliesApiKey || firefliesApiKey || '').trim();
      const ffRes = await fetchRecentFirefliesMetadata({
        apiKey: ffKey,
        limit: Number(args.limit || 50),
        fetchImpl
      });
      const driveRes = args.includeDrive === false
        ? { ok: false, errorCode: 'drive_skipped', source: 'none', files: [] }
        : await driveListFn();
      const paired = pairSessionsWithDrive(ffRes.sessions, driveRes.files);
      return {
        ok: ffRes.ok || driveRes.ok,
        firefliesOk: ffRes.ok,
        firefliesError: ffRes.errorCode,
        driveOk: driveRes.ok,
        driveError: driveRes.errorCode,
        driveSource: driveRes.source || 'none',
        driveFileCount: (driveRes.files || []).length,
        sessions: paired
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

      try {
        if (args.driveFileId && args.mode !== 'text_only') {
          const idStr = String(args.driveFileId);
          let mp3Path;
          if (idStr.startsWith('local:')) {
            mp3Path = idStr.slice(6);
          } else {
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
        }

        const result = await orchestrator.runPipeline({
          meetingId: detail.id,
          title: detail.title || detail.id,
          explicitProfile: profileId,
          recordingConsent: Boolean(args.recordingConsent),
          cloudAiAuthorized: Boolean(args.cloudAiAuthorized),
          audioFilePath,
          transcriptText: detail.transcriptText,
          userSpeaker: String(args.userSpeaker || 'Speaker 1'),
          language: args.language === 'en' ? 'en' : 'pl',
          mode: audioFilePath ? 'audio_plus_transcript' : 'text_only',
          executionMode: args.executionMode === 'sync' ? 'sync' : 'batch'
        });
        return { ok: true, slicedDurationMin, result };
      } finally {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
      }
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

    if (action === 'stream_deck') {
      const sdAction = String(args.streamDeckAction || '').trim();
      if (!STREAM_DECK_ACTIONS.includes(sdAction)) {
        throw Error(`unknown_stream_deck_action:${sdAction}`);
      }
      if (sdAction === 'start_daily_drill' || sdAction === 'start_training') {
        const plan = trainingPlanner.getDueDailyPlan({ profileId, maxMinutes: 10 });
        return { ok: true, streamDeckAction: sdAction, routedView: 'training_center', plan };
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
      if (sdAction === 'analyze_last_meeting' || sdAction === 'analyze_last_utterance') {
        if (!orchestrator) {
          return { ok: false, streamDeckAction: sdAction, reason: 'orchestrator_not_attached' };
        }
        const runRes = await orchestrator.runPipeline({
          meetingId: args.meetingId || `sd-${Date.now()}`,
          explicitProfile: profileId,
          recordingConsent: Boolean(args.recordingConsent),
          cloudAiAuthorized: Boolean(args.cloudAiAuthorized),
          audioFilePath: args.audioFilePath || null,
          transcriptText: args.transcriptText || '',
          mode: args.mode || 'text_only'
        });
        return { ok: true, streamDeckAction: sdAction, result: runRes };
      }
      return { ok: true, streamDeckAction: sdAction, status: 'acknowledged' };
    }

    if (action === 'notion_preview' && notionSync) {
      const ids = vault.listProfileRecordIds({ profileId, kind: 'reports' });
      const latest = ids.length ? vault.readEncryptedRecord({ profileId, kind: 'reports', recordId: ids[ids.length - 1] }) : null;
      if (!latest?.report) throw Error('no_coach_report_available');
      return {
        ok: true,
        ...notionSync.prepareSyncPreview({ profileId, report: latest.report, target: args.target })
      };
    }

    throw Error(`unknown_coach_action:${action}`);
  };
}
