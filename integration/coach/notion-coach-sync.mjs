/**
 * FF-221: Strictly Opt-In, Preview-Confirmed, Tenant-Isolated Notion Summary Sync for Coach.
 * Writes sanitized KPI summaries and Top-3 developmental actions only — never raw transcripts or audio.
 */
import { buildNotionWritePreview, commitNotionWrite } from '../notion/notion-writer.mjs';
import { normalizeProfileId } from './profile-vault.mjs';

export function buildSanitizedCoachSummaryMarkdown(report) {
  const lines = [
    `### Executive Communication Coach — Podsumowanie (${report.analysisMode})`,
    `- Profil: ${report.profileId}`,
    `- Ocena Executive (skala 1-5): ${report.executiveCoach?.overallScore ?? 'brak danych'}`,
    `- Ocena Voice (skala 1-5): ${report.voiceCoach?.status === 'evaluated' ? (report.voiceCoach?.subjectiveObservations?.dictionScore ?? 'brak danych') : 'brak toru audio (n/a)'}`,
    '',
    '### Najważniejsze 3 działania rozwojowe'
  ];
  const actions = report.postMeetingSummary?.topActions || [];
  if (actions.length) {
    for (const a of actions.slice(0, 3)) {
      lines.push(`- [ ] ${a}`);
    }
  } else {
    lines.push('- [ ] Przejrzyj rekomendacje BLUF z ostatniego raportu.');
  }
  if (report.postMeetingSummary?.nextDayDrill) {
    lines.push('', '### Ćwiczenie na jutro (5 min)', `> ${report.postMeetingSummary.nextDayDrill}`);
  }
  return lines.join('\n');
}

export class CoachNotionSyncService {
  constructor({ vault, allowedTargetsByProfile = {}, fetchImpl = globalThis.fetch } = {}) {
    if (!vault) throw Error('coach_notion_sync_vault_required');
    this.vault = vault;
    this.allowedTargetsByProfile = allowedTargetsByProfile;
    this.fetchImpl = fetchImpl;
  }

  prepareSyncPreview({ profileId, meetingTitle = 'Coaching Summary', report, target }) {
    const norm = normalizeProfileId(profileId);
    if (!norm) throw Error(`invalid_profile:${profileId}`);
    if (report?.profileId && normalizeProfileId(report.profileId) !== norm) {
      throw Error('cross_profile_notion_sync_blocked');
    }

    const allowedTargetId = this.allowedTargetsByProfile[norm];
    if (allowedTargetId && target?.id && !String(target.id).includes(allowedTargetId) && target.id !== allowedTargetId) {
      return { allowed: false, reason: 'target_outside_profile_allowlist' };
    }

    const md = buildSanitizedCoachSummaryMarkdown(report);
    const preview = buildNotionWritePreview({
      target,
      title: `${meetingTitle} — Coach Summary`,
      contentMarkdown: md,
      clientName: norm,
      dateIso: String(report.generatedAtUtc || '').slice(0, 10)
    });

    return { allowed: true, profileId: norm, preview };
  }

  async commitConfirmedSummary({
    profileId,
    report,
    target,
    token = '',
    demo = false,
    userConfirmedPreview = false,
    recordingConsent = false,
    cloudAiAuthorized = false,
    meetingTitle = 'Coaching Summary'
  } = {}) {
    if (!userConfirmedPreview) {
      return { ok: false, code: 'user_preview_confirmation_required' };
    }
    const perm = this.vault.checkProcessingPermission({
      profileId,
      recordingConsent,
      cloudAiAuthorized,
      targetDestination: 'notion'
    });
    if (!perm.allowed) {
      return { ok: false, code: perm.reason };
    }
    const prep = this.prepareSyncPreview({ profileId, meetingTitle, report, target });
    if (!prep.allowed) {
      return { ok: false, code: prep.reason };
    }

    return commitNotionWrite({
      token,
      demo,
      fetchImpl: this.fetchImpl,
      target,
      title: prep.preview.title,
      contentMarkdown: prep.preview.previewMarkdown,
      clientName: prep.profileId,
      dateIso: prep.preview.dateIso
    });
  }
}
