/**
 * FF-191: Auto Follow-up — synthesizes transcript decisions, unconfirmed items, FF-189 commitments,
 * FF-190 risks, editable PL/EN email draft, and diff-previewed Notion updates.
 * Zero auto-send/auto-write, idempotent re-analysis by transcript hash + audit log.
 */
import { extractCommitments } from './commitment-tracker.mjs';
import { detectRisks } from './risk-radar.mjs';
import { foldDiacritics, parseTranscriptTurns, safeSourceUrl, sanitizePlain, stableFingerprint } from './common.mjs';

const BOILERPLATE_SECTION_RE = /^(?:overview|summary|fireflies overview|podsumowanie fireflies)\s*$/i;
const CONFIRMED_DECISION_RE = /(?<![\p{L}\p{N}_])(ustalono|ustaliliśmy|uzgodniono|zatwierdzono|decyzja:|wybieramy|robimy opcję|decided|agreed|approved|confirmed|we will go with|c'est décidé)(?![\p{L}\p{N}_])/iu;
const OPEN_DECISION_RE = /(?<![\p{L}\p{N}_])(trzeba zdecydować|nie zdecydowaliśmy|opcja\s+[ab12]|do decyzji|do potwierdzenia|not decided|pending approval|need to decide)(?![\p{L}\p{N}_])/iu;

function stripBoilerplateSections(text) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  const kept = [];
  let skippingOverview = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^#{1,3}\s+/.test(trimmed)) {
      const heading = trimmed.replace(/^#{1,3}\s+/, '').trim();
      skippingOverview = BOILERPLATE_SECTION_RE.test(heading);
      if (!skippingOverview) kept.push(line);
      continue;
    }
    if (!skippingOverview) kept.push(line);
  }
  return kept.join('\n').trim();
}

export function createAutoFollowUpEngine({ now = () => Date.now() } = {}) {
  const cacheByKey = new Map();
  const auditHistory = [];

  function generate({
    transcriptText = '',
    meetingId = '',
    meetingTitle = 'Spotkanie robocze',
    client = '',
    project = '',
    sourceUrl = '',
    targetNoteBefore = '',
    userSpeaker = '',
    language = 'pl',
    notionSnippets = []
  } = {}) {
    const rawPrimary = stripBoilerplateSections(transcriptText) || String(transcriptText ?? '');
    const cleanMeetingId = sanitizePlain(meetingId || meetingTitle || 'meeting', 80);
    const contentHash = stableFingerprint(cleanMeetingId, language, rawPrimary);
    const cacheKey = `${cleanMeetingId}:${language}`;
    const existing = cacheByKey.get(cacheKey);
    const analyzedAt = new Date(now()).toISOString();

    if (existing && existing.contentHash === contentHash) {
      const entry = {
        ...existing,
        idempotentReused: true,
        audit: {
          ...existing.audit,
          reusedCount: existing.audit.reusedCount + 1,
          lastCheckedAt: analyzedAt
        }
      };
      cacheByKey.set(cacheKey, entry);
      auditHistory.push({ event: 'followup.reused', meetingId: cleanMeetingId, contentHash, at: analyzedAt });
      return entry;
    }

    const { turns } = parseTranscriptTurns(rawPrimary);
    const confirmedDecisions = [];
    const openDecisions = [];
    const openQuestions = [];
    const seen = new Set();

    for (const t of turns) {
      const line = t.text;
      if (CONFIRMED_DECISION_RE.test(line)) {
        const k = 'd:' + stableFingerprint(line);
        if (!seen.has(k)) {
          seen.add(k);
          confirmedDecisions.push({
            text: line,
            confirmed: true,
            citation: sanitizePlain(t.raw, 300),
            speaker: t.ambiguousSpeaker ? '' : t.speaker
          });
        }
      } else if (OPEN_DECISION_RE.test(line)) {
        const k = 'od:' + stableFingerprint(line);
        if (!seen.has(k)) {
          seen.add(k);
          openDecisions.push({
            text: line,
            confirmed: false,
            status: 'niepotwierdzone',
            citation: sanitizePlain(t.raw, 300)
          });
        }
      }
      if (line.endsWith('?')) {
        const k = 'q:' + stableFingerprint(line);
        if (!seen.has(k)) {
          seen.add(k);
          openQuestions.push({ question: line, citation: sanitizePlain(t.raw, 300) });
        }
      }
    }

    const actionItems = extractCommitments({
      transcriptText: rawPrimary,
      meetingId: cleanMeetingId,
      meetingTitle,
      client,
      project,
      sourceUrl,
      userSpeaker
    });

    const riskReport = detectRisks({
      transcriptText: rawPrimary,
      client,
      notionSnippets
    });

    const isEn = String(language).toLowerCase() === 'en';
    const cleanTitle = sanitizePlain(meetingTitle, 100) || (isEn ? 'Project meeting' : 'Spotkanie projektowe');
    const cleanClient = sanitizePlain(client, 80);

    const emailLines = isEn
      ? [
          `Hi team,`,
          '',
          `Thanks for today's meeting (${cleanTitle}${cleanClient ? ` - ${cleanClient}` : ''}). Below is a summary strictly based on our discussion:`,
          '',
          '**Confirmed decisions:**',
          ...(confirmedDecisions.length
            ? confirmedDecisions.map(d => `- ${d.text}`)
            : ['- No final decisions confirmed during this fragment.']),
          ...(openDecisions.length
            ? ['', '**Open / unconfirmed items:**', ...openDecisions.map(d => `- ${d.text} (to confirm)`)]
            : []),
          '',
          '**Action items:**',
          ...(actionItems.length
            ? actionItems.map(a => `- ${a.task} (owner: ${a.owner || 'to confirm'}; deadline: ${a.deadline || 'to confirm'})`)
            : ['- No confirmed action items recorded.']),
          ...(riskReport.items.length
            ? ['', '**Risks / blockers to monitor:**', ...riskReport.items.map(r => `- [${r.category}] ${r.evidence}`)]
            : []),
          ...(openQuestions.length
            ? ['', '**Open questions:**', ...openQuestions.slice(0, 5).map(q => `- ${q.question}`)]
            : []),
          '',
          'Please let me know if any item needs adjustment before we proceed.',
          'Best regards,'
        ]
      : [
          'Cześć,',
          '',
          `Dziękuję za spotkanie (${cleanTitle}${cleanClient ? ` — ${cleanClient}` : ''}). Poniżej podsumowanie ustaleń z naszej rozmowy:`,
          '',
          '**Potwierdzone decyzje:**',
          ...(confirmedDecisions.length
            ? confirmedDecisions.map(d => `- ${d.text}`)
            : ['- Brak jednoznacznie potwierdzonych decyzji w tym fragmencie.']),
          ...(openDecisions.length
            ? ['', '**Kwestie otwarte / niepotwierdzone:**', ...openDecisions.map(d => `- ${d.text} *(do potwierdzenia)*`)]
            : []),
          '',
          '**Zadania i zobowiązania:**',
          ...(actionItems.length
            ? actionItems.map(a => `- [ ] ${a.task} — właściciel: ${a.owner || 'do potwierdzenia'}; termin: ${a.deadline || 'do potwierdzenia'}`)
            : ['- Brak zapisanych zadań w tym fragmencie.']),
          ...(riskReport.items.length
            ? ['', '**Ryzyka i blokery:**', ...riskReport.items.map(r => `- [${r.category}] ${r.evidence} -> ${r.question}`)]
            : []),
          ...(openQuestions.length
            ? ['', '**Otwarte pytania:**', ...openQuestions.slice(0, 5).map(q => `- ${q.question}`)]
            : []),
          '',
          'Dajcie proszę znać, jeśli któryś punkt wymaga doprecyzowania.',
          'Pozdrawiam,'
        ];

    const summaryAfter = [
      `## Follow-up: ${cleanTitle}`,
      ...confirmedDecisions.map(d => `- [Decyzja] ${d.text}`),
      ...openDecisions.map(d => `- [Otwarte] ${d.text}`)
    ].join('\n');
    const tasksAfter = actionItems
      .map(a => `- [ ] ${a.task} (właściciel: ${a.owner || 'do potwierdzenia'}; termin: ${a.deadline || 'do potwierdzenia'})`)
      .join('\n') || '- Brak nowych zadań.';
    const risksAfter = riskReport.items
      .map(r => `- [${r.category}/${r.kind}] ${r.evidence}`)
      .join('\n') || '- Brak nowych ryzyk.';

    const buildDiff = (id, section, afterText) => {
      const before = sanitizePlain(targetNoteBefore, 400);
      const diffLines = [];
      if (before) diffLines.push(`- ${before.split('\n')[0]}`);
      for (const l of afterText.split('\n')) diffLines.push(`+ ${l}`);
      return {
        id,
        section,
        targetUrl: safeSourceUrl(sourceUrl),
        action: before ? 'append_diff' : 'append',
        before,
        after: afterText,
        diffMarkdown: diffLines.join('\n'),
        approved: false
      };
    };

    const notionUpdates = [
      buildDiff(`${cleanMeetingId}-decisions`, 'Decyzje i ustalenia', summaryAfter),
      buildDiff(`${cleanMeetingId}-actions`, 'Zobowiązania (FF-189)', tasksAfter),
      buildDiff(`${cleanMeetingId}-risks`, 'Ryzyka (FF-190)', risksAfter)
    ];

    const result = {
      meetingId: cleanMeetingId,
      meetingTitle: cleanTitle,
      client: cleanClient,
      contentHash,
      idempotentReused: false,
      autoSendEmail: false,
      autoWriteNotion: false,
      decisions: confirmedDecisions,
      openDecisions,
      actionItems,
      openQuestions,
      risks: riskReport.items,
      emailDraft: {
        subject: isEn ? `Follow-up: ${cleanTitle}` : `Podsumowanie spotkania: ${cleanTitle}`,
        body: emailLines.join('\n'),
        language: isEn ? 'en' : 'pl',
        edited: false
      },
      notionUpdates,
      audit: {
        runId: stableFingerprint(cleanMeetingId, contentHash, analyzedAt),
        analyzedAt,
        contentHash,
        reusedCount: 0,
        userApprovedUpdateIds: []
      }
    };

    cacheByKey.set(cacheKey, result);
    auditHistory.push({ event: 'followup.generated', meetingId: cleanMeetingId, contentHash, at: analyzedAt });
    return result;
  }

  function updateEmailDraft(meetingId, { subject, body, language = 'pl' } = {}) {
    const key = `${sanitizePlain(meetingId, 80)}:${language}`;
    const existing = cacheByKey.get(key);
    if (!existing) return { ok: false, code: 'followup_not_found' };
    if (typeof subject === 'string') existing.emailDraft.subject = sanitizePlain(subject, 160);
    if (typeof body === 'string') existing.emailDraft.body = String(body).replace(/\0/g, '').slice(0, 12000);
    existing.emailDraft.edited = true;
    auditHistory.push({ event: 'followup.email_edited', meetingId: existing.meetingId, at: new Date(now()).toISOString() });
    return { ok: true, emailDraft: existing.emailDraft };
  }

  function setNotionUpdateApproval(meetingId, updateId, approved = true, { language = 'pl' } = {}) {
    const key = `${sanitizePlain(meetingId, 80)}:${language}`;
    const existing = cacheByKey.get(key);
    if (!existing) return { ok: false, code: 'followup_not_found' };
    const upd = existing.notionUpdates.find(u => u.id === updateId);
    if (!upd) return { ok: false, code: 'update_not_found' };
    upd.approved = Boolean(approved);
    existing.audit.userApprovedUpdateIds = existing.notionUpdates.filter(u => u.approved).map(u => u.id);
    auditHistory.push({ event: 'followup.diff_approval', meetingId: existing.meetingId, updateId, approved: upd.approved, at: new Date(now()).toISOString() });
    return { ok: true, approvedMarkdown: buildApprovedMarkdown(existing) };
  }

  function buildApprovedMarkdown(entry) {
    const chosen = entry.notionUpdates.filter(u => u.approved);
    if (!chosen.length) return '';
    return chosen.map(u => u.after).join('\n\n');
  }

  return {
    generate,
    updateEmailDraft,
    setNotionUpdateApproval,
    getAuditLog: () => auditHistory.slice(),
    buildApprovedMarkdown: (meetingId, language = 'pl') => {
      const e = cacheByKey.get(`${sanitizePlain(meetingId, 80)}:${language}`);
      return e ? buildApprovedMarkdown(e) : '';
    }
  };
}
