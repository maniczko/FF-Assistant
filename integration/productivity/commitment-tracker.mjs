/**
 * FF-189: Commitment Tracker — extracts own vs others commitments from PL/EN/FR transcripts,
 * never invents missing owners/deadlines, deduplicates repeat imports, guards deadline edits,
 * and formats confirmation-gated Notion write payloads reusing notion-writer.mjs.
 */
import { extractExplicitDeadline, extractExplicitOwner, foldDiacritics, parseTranscriptTurns, safeSourceUrl, sanitizePlain, stableFingerprint } from './common.mjs';

const COMMITMENT_CUE_RE = /(?<![\p{L}\p{N}_])(zobowiązuj\w*|wyślę|wyślemy|przygotuję|przygotujemy|prześlę|sprawdzę|dostarczę|dostarczymy|zaktualizuję|zrobię|zrobimy|odpowiem|założę\s+ticket|przygotuje|wyśle|sprawdzi|dostarczy|umówi|proszę o przygotowanie|trzeb[ae]\s+(?:wysłać|przygotować|sprawdzić|zrobić|zaktualizować)|action item|todo|i(?:'ll| will)\s+(?:send|prepare|check|share|create|update|deliver|follow\s*up)|we(?:'ll| will)\s+(?:send|prepare|share|deliver|update)|(?:can|could)\s+you\s+(?:send|prepare|check|share)|needs?\s+to\s+(?:send|prepare|check|deliver|share)|owner\s*[:=]|je vais\s+(?:envoyer|préparer|vérifier)|nous allons)(?![\p{L}\p{N}_])/iu;

const FIRST_PERSON_COMMITMENT_RE = /(?<![\p{L}\p{N}_])(ja\s+(?:wyślę|przygotuję|sprawdzę|dostarczę|zrobię|prześlę|zaktualizuję)|(?:wyślę|przygotuję|prześlę|sprawdzę|dostarczę|zrobię|zaktualizuję|odpowiem|założę)(?![\p{L}\p{N}_])|i(?:'ll| will)\s+|je vais\s+)/iu;

function inferDirection({ text, speaker, userSpeaker }) {
  const cleanUser = sanitizePlain(userSpeaker, 60).toLowerCase();
  const cleanSpeaker = sanitizePlain(speaker, 60).toLowerCase();
  if (cleanUser && cleanSpeaker) {
    if (cleanSpeaker === cleanUser) return 'mine';
    return 'others';
  }
  if (FIRST_PERSON_COMMITMENT_RE.test(text) && !cleanSpeaker) return 'mine';
  if (FIRST_PERSON_COMMITMENT_RE.test(text) && cleanUser && cleanSpeaker === cleanUser) return 'mine';
  if (cleanSpeaker) return 'others';
  return 'unassigned';
}

function taskSignatureSeed(task) {
  return sanitizePlain(task, 240)
    .replace(/(?<![\p{L}\p{N}_])(?:do|by|before|przed|due|na|jusqu'(?:au|à))\s+(?:20\d{2}-\d{2}-\d{2}|\d{1,2}\.\d{2}(?:\.20\d{2})?|\d{1,2}\s+[a-złąćęńóśźż]+|poniedziałku|wtorku|środy|czwartku|piątku|końca tygodnia|końca dnia|jutra|monday|tuesday|wednesday|thursday|friday|tomorrow|eod|eow)(?:\s+\d{1,2}:\d{2})?(?![\p{L}\p{N}_])/giu, '')
    .replace(/\b20\d{2}-\d{2}-\d{2}\b/g, '')
    .replace(/[.\s]+$/g, '')
    .trim();
}
function normalizeTaskText(line) {
  return sanitizePlain(
    line
      .replace(/^[-*•]\s*(?:\[\s?[xX ]?\s?\]\s*)?/, '')
      .replace(/\b(?:action item|todo)\s*[:\-]\s*/i, ''),
    240
  );
}

export function extractCommitments({
  transcriptText = '',
  meetingId = '',
  meetingTitle = '',
  client = '',
  project = '',
  sourceUrl = '',
  userSpeaker = '',
  todayIso = new Date().toISOString().slice(0, 10)
} = {}) {
  const { turns } = parseTranscriptTurns(transcriptText);
  const cleanClient = sanitizePlain(client, 80);
  const cleanProject = sanitizePlain(project, 80);
  const safeUrl = safeSourceUrl(sourceUrl);
  const commitments = [];
  const seen = new Set();

  for (const t of turns) {
    const line = t.text;
    if (!COMMITMENT_CUE_RE.test(line)) continue;
    const task = normalizeTaskText(line);
    if (task.length < 6) continue;

    const speakerKnown = !t.ambiguousSpeaker ? t.speaker : '';
    const ownerInfo = extractExplicitOwner(line, speakerKnown);
    const deadlineInfo = extractExplicitDeadline(line);

    const direction = inferDirection({
      text: line,
      speaker: ownerInfo.owner || speakerKnown,
      userSpeaker
    });

    const effectiveDirection = ownerInfo.owner && userSpeaker && ownerInfo.owner.toLowerCase() === userSpeaker.toLowerCase()
      ? 'mine'
      : (ownerInfo.owner ? direction : (direction === 'mine' && !userSpeaker ? 'unassigned' : direction));

    const isOverdue = Boolean(
      deadlineInfo.deadline &&
      /^\d{4}-\d{2}-\d{2}$/.test(deadlineInfo.deadline) &&
      deadlineInfo.deadline < todayIso
    );

    const status = isOverdue
      ? 'overdue'
      : (ownerInfo.missing || deadlineInfo.missing ? 'to_confirm' : 'open');

    const fp = stableFingerprint(cleanClient, cleanProject, taskSignatureSeed(task));
    if (seen.has(fp)) continue;
    seen.add(fp);

    commitments.push({
      id: fp,
      fingerprint: fp,
      meetingId: sanitizePlain(meetingId, 80),
      meetingTitle: sanitizePlain(meetingTitle, 100),
      client: cleanClient,
      project: cleanProject,
      task,
      direction: effectiveDirection,
      owner: ownerInfo.owner,
      ownerMissing: ownerInfo.missing,
      ownerStatus: ownerInfo.missing ? 'do_potwierdzenia' : 'confirmed',
      deadline: deadlineInfo.deadline,
      deadlineMissing: deadlineInfo.missing,
      deadlineStatus: deadlineInfo.missing ? 'do_potwierdzenia' : 'confirmed',
      status,
      quote: sanitizePlain(t.raw, 360),
      sourceUrl: safeUrl,
      pendingDeadlineChange: null
    });
  }

  return commitments;
}

export function createCommitmentRegistry({ initialItems = [] } = {}) {
  const byFingerprint = new Map();
  const pendingDeadlineChanges = [];

  function ingest(items = []) {
    let added = 0;
    let deduplicated = 0;
    let deadlineProposals = 0;

    for (const raw of Array.isArray(items) ? items : []) {
      if (!raw || typeof raw !== 'object') continue;
      const fp = raw.fingerprint || stableFingerprint(raw.client, raw.project, taskSignatureSeed(raw.task));
      const existing = byFingerprint.get(fp);
      if (!existing) {
        byFingerprint.set(fp, { ...raw, fingerprint: fp, id: fp, pendingDeadlineChange: null });
        added++;
        continue;
      }
      deduplicated++;
      // Protect an already-confirmed deadline: queue change instead of overwriting silently.
      if (
        existing.deadline &&
        raw.deadline &&
        existing.deadline !== raw.deadline
      ) {
        const proposal = {
          commitmentId: fp,
          task: existing.task,
          previousDeadline: existing.deadline,
          proposedDeadline: raw.deadline,
          meetingId: raw.meetingId || '',
          quote: raw.quote || ''
        };
        const dupProp = pendingDeadlineChanges.some(
          p => p.commitmentId === fp && p.proposedDeadline === raw.deadline
        );
        if (!dupProp) {
          pendingDeadlineChanges.push(proposal);
          existing.pendingDeadlineChange = proposal;
          existing.status = 'to_confirm';
          deadlineProposals++;
        }
      } else if (!existing.deadline && raw.deadline) {
        existing.deadline = raw.deadline;
        existing.deadlineMissing = false;
        existing.deadlineStatus = 'confirmed';
      }
      if (!existing.owner && raw.owner) {
        existing.owner = raw.owner;
        existing.ownerMissing = false;
        existing.ownerStatus = 'confirmed';
      }
      if (!existing.sourceUrl && raw.sourceUrl) existing.sourceUrl = safeSourceUrl(raw.sourceUrl);
    }

    return { added, deduplicated, deadlineProposals, total: byFingerprint.size };
  }

  ingest(initialItems);

  function confirmDeadlineChange(commitmentId, accept = true) {
    const idx = pendingDeadlineChanges.findIndex(p => p.commitmentId === commitmentId);
    if (idx === -1) return { ok: false, code: 'deadline_change_not_found' };
    const proposal = pendingDeadlineChanges.splice(idx, 1)[0];
    const item = byFingerprint.get(commitmentId);
    if (item) {
      if (accept) {
        item.deadline = proposal.proposedDeadline;
        item.deadlineMissing = false;
        item.deadlineStatus = 'confirmed';
      }
      item.pendingDeadlineChange = null;
      item.status = item.ownerMissing || item.deadlineMissing ? 'to_confirm' : 'open';
    }
    return { ok: true, accepted: Boolean(accept), item };
  }

  function query({ view = 'all', client = '', todayIso = new Date().toISOString().slice(0, 10) } = {}) {
    const cFilter = sanitizePlain(client, 80).toLowerCase();
    const list = Array.from(byFingerprint.values()).filter(item => {
      if (cFilter && item.client.toLowerCase() !== cFilter) return false;
      const overdue = item.status === 'overdue' || (item.deadline && /^\d{4}-\d{2}-\d{2}$/.test(item.deadline) && item.deadline < todayIso);
      switch (view) {
        case 'mine': return item.direction === 'mine';
        case 'waiting': return item.direction === 'others';
        case 'overdue': return overdue;
        case 'to_confirm': return item.ownerMissing || item.deadlineMissing || Boolean(item.pendingDeadlineChange) || item.status === 'to_confirm';
        default: return true;
      }
    });
    // Proposals carry meeting IDs and quotes. Scope them exactly like the visible tasks.
    const visibleIds = new Set(list.map(item => item.id));
    return {
      view,
      items: list,
      pendingDeadlineChanges: pendingDeadlineChanges.filter(change => visibleIds.has(change.commitmentId))
    };
  }

  function buildNotionExportMarkdown({ ids = [], client = '' } = {}) {
    const idSet = Array.isArray(ids) && ids.length > 0 ? new Set(ids) : null;
    const rows = query({ view: 'all', client }).items.filter(it => !idSet || idSet.has(it.id));
    const lines = ['## Zatwierdzone zobowiązania (FF-189)', ''];
    for (const it of rows) {
      const ownerLbl = it.owner || 'do potwierdzenia';
      const dlLbl = it.deadline || 'do potwierdzenia';
      const src = it.sourceUrl ? ` ([Źródło](${it.sourceUrl}))` : '';
      lines.push(`- [ ] **${it.task}** — właściciel: ${ownerLbl}; termin: ${dlLbl}${src}`);
    }
    return {
      requiresUserApproval: true,
      count: rows.length,
      client: sanitizePlain(client, 80),
      contentMarkdown: lines.join('\n')
    };
  }

  return {
    ingest,
    confirmDeadlineChange,
    query,
    buildNotionExportMarkdown,
    size: () => byFingerprint.size
  };
}
