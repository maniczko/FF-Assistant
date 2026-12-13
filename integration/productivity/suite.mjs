/**
 * Unified orchestrator for FF-179 & FF-188..194 over existing MeetingMemory, NotionService, and Budget/Stop lifecycle.
 * Post-meeting deterministic tools continue working after Stop, while any live/AI calls remain strictly blocked.
 */
import { createClosingScheduler, analyzeMeetingClosing } from './closing-assistant.mjs';
import { extractCommitments, createCommitmentRegistry } from './commitment-tracker.mjs';
import { detectRisks } from './risk-radar.mjs';
import { createAutoFollowUpEngine } from './auto-followup.mjs';
import { analyzeEnglishCommunication, summarizeWeeklyEnglish } from './english-coach.mjs';
import { analyzeMeetingPerformance, summarizeWeeklyPerformance } from './performance-coach.mjs';
import { createNegotiationAssistant } from './negotiation-assistant.mjs';
import { PRODUCTIVITY_STOPPED_MESSAGE, sanitizePlain } from './common.mjs';

export function createProductivitySuite({
  emit = () => {},
  getTranscript = () => '',
  getMeetingMeta = () => ({}),
  now = () => Date.now()
} = {}) {
  const commitments = createCommitmentRegistry();
  const followUpEngine = createAutoFollowUpEngine({ now });
  const negotiationAssistant = createNegotiationAssistant({ now });
  const sessionReports = [];
  const englishReports = [];
  let stopped = false;

  const closingScheduler = createClosingScheduler({
    now,
    onAlert: payload => emit(payload),
    getTranscript,
    getMeetingMeta
  });

  function guardLiveCall() {
    if (stopped) {
      return { ok: false, code: 'session_stopped', message: PRODUCTIVITY_STOPPED_MESSAGE };
    }
    return { ok: true };
  }

  function analyzePostMeeting({
    transcriptText = '',
    meetingId = '',
    meetingTitle = 'Spotkanie',
    client = '',
    project = '',
    sourceUrl = '',
    targetNoteBefore = '',
    userSpeaker = '',
    language = 'pl',
    dateIso = new Date(now()).toISOString().slice(0, 10),
    plannedDurationMinutes = null,
    notionSnippets = []
  } = {}) {
    const cleanText = String(transcriptText || getTranscript() || '');
    const cleanMeta = { ...getMeetingMeta() };
    const effectiveTitle = sanitizePlain(meetingTitle || cleanMeta.title || 'Spotkanie', 100);
    const effectiveClient = sanitizePlain(client || cleanMeta.client || '', 80);
    const effectiveId = sanitizePlain(meetingId || cleanMeta.meetingId || effectiveTitle, 80);

    const closing = analyzeMeetingClosing({
      transcriptText: cleanText,
      meetingTitle: effectiveTitle,
      client: effectiveClient,
      language
    });

    const extractedCommitments = extractCommitments({
      transcriptText: cleanText,
      meetingId: effectiveId,
      meetingTitle: effectiveTitle,
      client: effectiveClient,
      project,
      sourceUrl,
      userSpeaker,
      todayIso: dateIso
    });
    const ingestStats = commitments.ingest(extractedCommitments);

    const risks = detectRisks({
      transcriptText: cleanText,
      client: effectiveClient,
      notionSnippets
    });

    const followUp = followUpEngine.generate({
      transcriptText: cleanText,
      meetingId: effectiveId,
      meetingTitle: effectiveTitle,
      client: effectiveClient,
      project,
      sourceUrl,
      targetNoteBefore,
      userSpeaker,
      language,
      notionSnippets
    });

    const english = analyzeEnglishCommunication({
      transcriptText: cleanText,
      userSpeaker,
      meetingId: effectiveId,
      dateIso
    });
    if (english.analyzedTurns > 0) englishReports.push(english);

    const performance = analyzeMeetingPerformance({
      transcriptText: cleanText,
      meetingId: effectiveId,
      meetingTitle: effectiveTitle,
      client: effectiveClient,
      dateIso,
      plannedDurationMinutes
    });
    sessionReports.push(performance);

    return {
      ok: true,
      stopped,
      offlinePostMeeting: true,
      meetingId: effectiveId,
      meetingTitle: effectiveTitle,
      client: effectiveClient,
      closing,
      commitmentsIngest: ingestStats,
      commitmentsView: commitments.query({ view: 'all', client: effectiveClient, todayIso: dateIso }),
      risks,
      followUp,
      english,
      performance
    };
  }

  function getWeeklyDigest({ client = '' } = {}) {
    return {
      ok: true,
      performanceWeekly: summarizeWeeklyPerformance(sessionReports, { client }),
      englishWeekly: summarizeWeeklyEnglish(englishReports)
    };
  }

  function stop() {
    stopped = true;
    closingScheduler.stop();
    negotiationAssistant.pause();
  }

  return {
    closingScheduler,
    commitments,
    followUpEngine,
    negotiationAssistant,
    guardLiveCall,
    analyzePostMeeting,
    getWeeklyDigest,
    isStopped: () => stopped,
    stop
  };
}
