/**
 * FF-214 / FF-215 / FF-216: 17-Stage Executive Communication Coach Orchestrator & Resilient Pipeline.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { normalizeProfileId } from './profile-vault.mjs';
import { ingestManualMediaFile } from './manual-audio-source.mjs';
import { computeVadAndAcoustics } from './vad-segmenter.mjs';
import { splitAudioIntoClips, MockOfflineProvider } from './speech-analysis-provider.mjs';
import { preEstimateCoachCost } from './coach-budget-guard.mjs';
import { buildLocalCoachDraft } from './coach-report-engine.mjs';

export function inferProfileFromMetadata({
  explicitProfile = null,
  title = '',
  fileName = '',
  attendees = [],
  rules = {
    onedynamics: ['onedynamics', 'one dynamics', '1d'],
    alfavox: ['alfavox', 'alfavox.pl'],
    prywatne: ['prywatne', 'private', 'trening', 'diary']
  }
} = {}) {
  if (explicitProfile) {
    const norm = normalizeProfileId(explicitProfile);
    if (norm) return { profileId: norm, ambiguous: false, confidence: 1.0 };
  }
  const haystack = [title, fileName, ...(Array.isArray(attendees) ? attendees : [])]
    .join(' ')
    .toLowerCase();

  const matches = [];
  for (const [prof, keywords] of Object.entries(rules)) {
    if (keywords.some(k => haystack.includes(k.toLowerCase()))) {
      matches.push(prof);
    }
  }
  if (matches.length === 1) {
    return { profileId: matches[0], ambiguous: false, confidence: 0.9 };
  }
  return { profileId: null, ambiguous: true, confidence: 0, matchedCandidates: matches };
}

function readWavPcm16IfAvailable(audioMeta) {
  if (!audioMeta || audioMeta.format !== 'wav' || !fs.existsSync(audioMeta.filePath)) return null;
  const buf = fs.readFileSync(audioMeta.filePath);
  if (buf.length < 44) return null;
  const pcmStart = 44;
  const sampleCount = Math.floor((buf.length - pcmStart) / 2);
  const samples = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    samples[i] = buf.readInt16LE(pcmStart + i * 2);
  }
  return samples;
}

export class CoachOrchestrator {
  constructor({
    budgetGuard,
    vault,
    provider = new MockOfflineProvider(),
    audioProvider = null,
    stateDir,
    notionSyncFn = null,
    onProgressUpdated = null
  } = {}) {
    if (!budgetGuard) throw Error('coach_orchestrator_budget_guard_required');
    if (!vault) throw Error('coach_orchestrator_vault_required');
    this.budgetGuard = budgetGuard;
    this.vault = vault;
    this.provider = provider;
    this.audioProvider = audioProvider;
    this.stateDir = stateDir ? path.resolve(stateDir) : null;
    this.notionSyncFn = notionSyncFn;
    this.onProgressUpdated = onProgressUpdated;
  }

  _saveJobState(jobId, state) {
    if (!this.stateDir) return;
    fs.mkdirSync(this.stateDir, { recursive: true });
    const filePath = path.join(this.stateDir, `${jobId}.state.json`);
    fs.writeFileSync(filePath, JSON.stringify({
      ...state,
      updatedAtUtc: new Date().toISOString()
    }, null, 2), { encoding: 'utf8', mode: 0o600 });
  }

  async runPipeline({
    jobId = crypto.randomUUID(),
    meetingId,
    title = '',
    attendees = [],
    explicitProfile = null,
    recordingConsent = false,
    cloudAiAuthorized = false,
    allowNotionSync = false,
    audioFilePath = null,
    transcriptText = '',
    userSpeaker = 'Iwo',
    language = 'pl',
    mode = 'audio_plus_transcript',
    executionMode = 'batch',
    isPoc = false,
    retentionDays = 7,
    signal = null
  } = {}) {
    const checkCancel = () => {
      if (signal?.aborted) {
        this._saveJobState(jobId, { status: 'cancelled', stage: 'aborted' });
        const err = Error('coach_job_cancelled');
        err.code = 'cancelled';
        throw err;
      }
    };

    checkCancel();

    // Stage 1-2: Client / Profile Attribution
    const profRes = inferProfileFromMetadata({
      explicitProfile,
      title,
      fileName: audioFilePath ? path.basename(audioFilePath) : '',
      attendees
    });
    if (profRes.ambiguous || !profRes.profileId) {
      this._saveJobState(jobId, { status: 'blocked_ambiguous_billing', stage: 2 });
      return {
        status: 'blocked_ambiguous_billing',
        jobId,
        meetingId,
        reason: 'ambiguous_client_profile_selection_required'
      };
    }
    const profileId = profRes.profileId;

    // Stage 3: Recording & Cloud AI Consent Gate
    const dest = mode === 'offline_local' ? 'local' : 'cloud_ai';
    const perm = this.vault.checkProcessingPermission({
      profileId,
      recordingConsent,
      cloudAiAuthorized,
      targetDestination: dest
    });
    if (!perm.allowed) {
      this._saveJobState(jobId, { status: 'blocked_consent', reason: perm.reason, profileId });
      return { status: 'blocked_consent', jobId, meetingId, profileId, reason: perm.reason };
    }

    checkCancel();

    // Stage 4-9: Audio Acquisition + Transcript + VAD + Clips + Quality Check
    let audioMeta = null;
    let vad = null;
    if (audioFilePath && mode !== 'text_only' && mode !== 'pdf_only') {
      audioMeta = ingestManualMediaFile({ filePath: audioFilePath });
      const pcm = readWavPcm16IfAvailable(audioMeta);
      if (pcm) {
        vad = computeVadAndAcoustics({ pcm16Samples: pcm, sampleRateHz: audioMeta.sampleRateHz });
      }
    }

    const effectiveMode = !audioMeta ? (mode === 'pdf_only' ? 'pdf_only' : 'text_only') : mode;
    const durationMs = audioMeta?.durationMs || 0;
    const clips = audioMeta && durationMs > 0
      ? splitAudioIntoClips({ durationMs, pauseRangesMs: vad?.pauseRangesMs || [] })
      : [{ clipIndex: 0, startMs: 0, endMs: durationMs, toOriginalMs: x => x }];

    const contentHash = crypto
      .createHash('sha256')
      .update(`${audioMeta?.contentSha256 || 'no-audio'}:${crypto.createHash('sha256').update(transcriptText).digest('hex')}`)
      .digest('hex');

    // Stage 10-11: Pre-Estimate & Budget Reservation
    const isHybridAudioAndText = (
      effectiveMode !== 'text_only'
      && effectiveMode !== 'pdf_only'
      && Boolean(this.audioProvider)
      && Boolean(this.provider)
      && this.provider.providerName !== 'mock_offline'
      && this.audioProvider.providerName !== 'mock_offline'
    );
    const activeProvider = (effectiveMode !== 'text_only' && effectiveMode !== 'pdf_only' && this.audioProvider)
      ? this.audioProvider
      : this.provider;

    const textModelId = this.budgetGuard.config.defaults.defaultTextModelId;
    const audioModelId = this.budgetGuard.config.defaults.defaultAudioModelId;
    const modelId = effectiveMode === 'text_only' || effectiveMode === 'pdf_only' || activeProvider.providerName === 'mock_offline'
      ? textModelId
      : audioModelId;

    const audioMinutesTotal = audioMeta ? Math.max(0.1, durationMs / 60_000) : 0;
    const est = preEstimateCoachCost({
      config: this.budgetGuard.config,
      modelId: effectiveMode === 'text_only' || effectiveMode === 'pdf_only' ? textModelId : audioModelId,
      audioMinutes: effectiveMode === 'text_only' || effectiveMode === 'pdf_only' ? 0 : audioMinutesTotal,
      vadSpeechRatio: vad?.speechRatio ?? undefined,
      textInputTokens: Math.max(300, Math.round(transcriptText.length / 4)),
      expectedOutputTokens: 2000,
      mode: executionMode
    });

    const isPaidCloud = activeProvider.providerName !== 'mock_offline';
    let reservationId = null;
    let terraReservationId = null;
    if (isPaidCloud && isHybridAudioAndText) {
      const terraResv = this.budgetGuard.reserve({
        meetingId: `${meetingId}-terra`,
        contentHash: `${contentHash}:terra`,
        modelId: textModelId,
        audioMinutes: 0,
        textInputTokens: Math.max(400, Math.round(transcriptText.length / 4)),
        maxOutputTokens: 4500,
        mode: executionMode,
        isPoc
      });
      if (!terraResv.allowed) {
        this._saveJobState(jobId, { status: 'paused', reason: terraResv.reason, profileId });
        return {
          status: terraResv.reason === 'paused_live_reserve' ? 'paused_live_reserve' : 'blocked_budget',
          jobId,
          meetingId,
          profileId,
          reason: terraResv.reason,
          estimate: est
        };
      }
      terraReservationId = terraResv.reservationId;

      const astraResv = this.budgetGuard.reserve({
        meetingId: `${meetingId}-astra`,
        contentHash: `${contentHash}:astra`,
        modelId: audioModelId,
        audioMinutes: Math.min(20, est.audioMinutesAfterVad),
        textInputTokens: Math.max(300, Math.round(Math.min(12000, transcriptText.length) / 4)),
        maxOutputTokens: 3500,
        mode: executionMode,
        isPoc
      });
      if (!astraResv.allowed) {
        this.budgetGuard.settle({ reservationId: terraReservationId, failed: true, errorCode: astraResv.reason });
        this._saveJobState(jobId, { status: 'paused', reason: astraResv.reason, profileId });
        return {
          status: astraResv.reason === 'paused_live_reserve' ? 'paused_live_reserve' : 'blocked_budget',
          jobId,
          meetingId,
          profileId,
          reason: astraResv.reason,
          estimate: est
        };
      }
      reservationId = astraResv.reservationId;
    } else if (isPaidCloud) {
      const resv = this.budgetGuard.reserve({
        meetingId,
        contentHash,
        modelId,
        audioMinutes: effectiveMode === 'text_only' || effectiveMode === 'pdf_only' ? 0 : Math.min(20, est.audioMinutesAfterVad),
        textInputTokens: Math.max(300, Math.round(transcriptText.length / 4)),
        maxOutputTokens: 4000,
        mode: executionMode,
        isPoc
      });
      if (!resv.allowed) {
        this._saveJobState(jobId, { status: 'paused', reason: resv.reason, profileId });
        return {
          status: resv.reason === 'paused_live_reserve' ? 'paused_live_reserve' : 'blocked_budget',
          jobId,
          meetingId,
          profileId,
          reason: resv.reason,
          estimate: est
        };
      }
      reservationId = resv.reservationId;
    }

    checkCancel();

    // Stage 12-13: Analysis + Anti-Hallucination Validation
    let aiResult;
    let terraUsage = null;
    try {
      if (isPaidCloud && isHybridAudioAndText) {
        const terraOut = await this.provider.analyze({
          transcriptText,
          instruction: `Analyze the communication of "${userSpeaker}" in this business meeting (language: ${language === 'en' ? 'English' : 'match transcript PL/EN'}).
Return STRICT JSON with keys:
- executiveCoach: { overallScore (1-5), summary (Polish executive assessment without exposing private names), recommendedFrameworks (array from BLUF/PREP/Pyramid/SCQA/STAR), dimensions: { clarity, conciseness, executivePresence, decisionCommunication }, rewrites: [{ timestampMs, originalUtterance (EXACT verbatim substring from ${userSpeaker}), improvedExecutiveVersion, framework, category, weaknessReason (1 short Polish sentence why original weakens C-level authority), rationale }] }
- polishCoach: { status: "evaluated", overallScore (1-5), dictionScore (1-5), clarityScore (1-5), corpSpeakCount, observations (array in Polish) }
- meetingPerformanceCoach: { overallScore (1-5), goalAchieved (bool), ownersAssigned (bool), deadlinesSpecified (bool), openDecisions (array of 0-4 unclosed decisions in Polish), estimatedWasteMinutes (number) }
- postMeetingSummary: { topImprovements (array of 3 in Polish), topActions (array of 3 actionable steps in Polish), nextDayDrill (1 concrete 5-min exercise in Polish) }
Rules: NEVER invent quotes not present verbatim in SOURCE_TEXT; preserve all numbers/dates; NEVER output medical diagnoses.`
        });
        terraUsage = terraOut?.usage || null;
        this.budgetGuard.settle({ reservationId: terraReservationId, usage: terraUsage, failed: false, reportId: `${meetingId}-terra` });
        terraReservationId = null;

        checkCancel();
        const astraOut = await this.audioProvider.analyzeAudioClip({
          filePath: audioMeta.filePath,
          transcriptText: transcriptText.slice(0, 12000),
          mode: executionMode,
          instruction: `Listen carefully to the audio clip of "${userSpeaker}". Focus ONLY on vocal delivery, articulation, pace, pauses, intonation, monotony vs modulation, filler words, and energy at sentence endings.
Return STRICT JSON with key:
- voiceCoach: { status: "evaluated", subjectiveObservations: { dictionScore (1-5), intonationScore (1-5), sentenceEndingsQualityScore (1-5), notes (array of 3-5 concrete Polish observations with approximate timestamps or patterns, zero medical diagnosis) } }`
        });
        aiResult = {
          rawReport: {
            ...(terraOut?.rawReport || {}),
            voiceCoach: astraOut?.rawReport?.voiceCoach || { status: 'evaluated', subjectiveObservations: { dictionScore: 3.5, intonationScore: 3.5, sentenceEndingsQualityScore: 3.5, notes: [] } }
          },
          usage: astraOut?.usage || null
        };
      } else if (activeProvider.providerName === 'mock_offline') {
        aiResult = await activeProvider.analyze({
          mode: effectiveMode,
          transcriptText,
          speakerLabel: userSpeaker,
          language,
          clip: clips[0],
          acousticMetrics: vad?.objectiveMetrics || null
        });
      } else if (effectiveMode === 'text_only' || effectiveMode === 'pdf_only') {
        aiResult = await activeProvider.analyze({
          transcriptText
        });
      } else {
        aiResult = await activeProvider.analyzeAudioClip({
          filePath: audioMeta.filePath,
          transcriptText,
          mode: executionMode
        });
      }
      checkCancel();
    } catch (err) {
      if (terraReservationId) {
        this.budgetGuard.settle({
          reservationId: terraReservationId,
          failed: true,
          httpStatus: err?.httpStatus ?? null,
          errorCode: err?.errorCode ?? err?.message
        });
      }
      if (reservationId) {
        this.budgetGuard.settle({
          reservationId,
          failed: true,
          httpStatus: err?.httpStatus ?? null,
          errorCode: err?.errorCode ?? err?.message
        });
      }
      this._saveJobState(jobId, { status: 'failed', errorCode: err?.message, profileId });
      throw err;
    }

    const computedPaceWpm = audioMeta && audioMeta.durationMinutes > 0 && transcriptText
      ? Math.round(String(transcriptText).trim().split(/\s+/).length / Math.max(0.5, audioMeta.durationMinutes))
      : null;
    const acousticWithPace = vad?.objectiveMetrics
      ? { ...vad.objectiveMetrics, ...(computedPaceWpm ? { paceWpm: computedPaceWpm } : {}) }
      : null;

    const validatedReport = buildLocalCoachDraft({
      meetingId,
      profileId,
      mode: effectiveMode,
      transcriptText,
      userSpeaker,
      durationMs,
      acousticMetrics: acousticWithPace,
      rawAiReport: aiResult?.rawReport || null,
      hasAudio: Boolean(audioMeta)
    });

    if (reservationId) {
      this.budgetGuard.settle({
        reservationId,
        usage: aiResult?.usage || null,
        failed: false,
        reportId: validatedReport.reportId
      });
    }

    // Stage 14: Encrypted Storage
    const vaultPath = this.vault.saveEncryptedRecord({
      profileId,
      kind: 'reports',
      recordId: `${meetingId}_${validatedReport.reportId}`,
      payload: {
        title: title || meetingId,
        estimate: est,
        speakerMinutesAnalyzed: audioMeta ? audioMeta.durationMinutes : null,
        clipsCount: clips.length,
        report: validatedReport
      }
    });

    // Stage 15: Explicit Opt-in Notion Sync
    let notionSynced = false;
    if (allowNotionSync && typeof this.notionSyncFn === 'function') {
      await this.notionSyncFn({ profileId, meetingId, report: validatedReport });
      notionSynced = true;
    }

    // Stage 16: Update Progress / Training Hook
    if (typeof this.onProgressUpdated === 'function') {
      await this.onProgressUpdated({ profileId, meetingId, report: validatedReport });
    }

    // Stage 17: Retention Purge Check (if zero-day retention requested and no video dir failure)
    if (retentionDays === 0 && audioMeta && path.dirname(audioMeta.filePath).includes('temp')) {
      this.vault.purgeExpiredFiles({ mediaDir: path.dirname(audioMeta.filePath), retentionDays: 0 });
    }

    this._saveJobState(jobId, {
      status: 'completed',
      profileId,
      reportId: validatedReport.reportId,
      estimate: est,
      notionSynced
    });

    return {
      status: 'completed',
      jobId,
      meetingId,
      profileId,
      effectiveMode,
      estimate: est,
      clipsCount: clips.length,
      vadSummary: vad ? { speechRatio: vad.speechRatio, avgPauseMs: vad.objectiveMetrics.avgPauseMs } : null,
      report: validatedReport,
      vaultPath,
      notionSynced
    };
  }
}
