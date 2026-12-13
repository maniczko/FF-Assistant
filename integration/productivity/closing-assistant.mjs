/**
 * FF-188: Meeting Closing Assistant — detects unclosed decisions, missing owners/deadlines,
 * unanswered questions, and unresolved risks at T-5 / T-2 minutes or manually/post-meeting.
 * Works completely independently of OpenAI Realtime API and suppresses all alerts after Stop.
 */
import { extractExplicitDeadline, extractExplicitOwner, foldDiacritics, parseTranscriptTurns, sanitizePlain, stableFingerprint } from './common.mjs';

const DECISION_OPEN_RE = /(?<![\p{L}\p{N}_])(trzeba zdecydować|nie zdecydowaliśmy|czy wybieramy|opcja\s+[ab12]|do decyzji|kwestia do rozstrzygnięcia|need to decide|haven't decided|which option|pending decision|à décider|on choisit)(?![\p{L}\p{N}_])/iu;
const DECISION_CONFIRMED_RE = /(?<![\p{L}\p{N}_])(ustalono|ustaliliśmy|decyzja:|zatwierdzono|uzgodniono|wybieramy|robimy opcję|decided|agreed|approved|confirmed|we go with|c'est décidé)(?![\p{L}\p{N}_])/iu;
const ACTION_RE = /(?<![\p{L}\p{N}_])(wyślę|wyślemy|przygotuję|przygotujemy|sprawdzę|sprawdzimy|zrobię|zrobimy|wdrożymy|dostarczę|dostarczymy|prześlę|zaktualizuję|umówię|trzeb[ae]\s+(?:wysłać|przygotować|sprawdzić|zrobić|zaktualizować)|action item|todo|need to\s+(?:send|prepare|check|update|share)|i(?:'ll| will)\s+(?:send|prepare|check|share|update)|we(?:'ll| will)\s+(?:send|prepare|share)|il faut)(?![\p{L}\p{N}_])/iu;
const RISK_RE = /(?<![\p{L}\p{N}_])(ryzyko|ryzyka|bloker|zablokowane|opóźnien\w*|sla|problem z|zagrożone|blocker|risk|delayed|at risk|escalat\w*|risque|bloqué)(?![\p{L}\p{N}_])/iu;
const ACKNOWLEDGED_NEXT_STEP_RE = /(?<![\p{L}\p{N}_])(eskalujemy|zaplanowano|zabezpieczymy|mitigac\w*|obejście|naprawimy|owner|termin|by\s+(?:monday|tuesday|wednesday|thursday|friday|eod)|do\s+\d)(?![\p{L}\p{N}_])/iu;

export function analyzeMeetingClosing({
  transcriptText = '',
  meetingTitle = '',
  client = '',
  language = 'pl'
} = {}) {
  const { turns } = parseTranscriptTurns(transcriptText);
  const missingDecisions = [];
  const actionsMissingOwner = [];
  const actionsMissingDeadline = [];
  const unansweredQuestions = [];
  const unresolvedRisks = [];
  const confirmedDecisions = [];
  const seen = new Set();

  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    const line = t.text;
    const f = foldDiacritics(line);
    const lookahead = turns.slice(i + 1, i + 4).map(x => foldDiacritics(x.text)).join(' ');

    if (DECISION_CONFIRMED_RE.test(line)) {
      const k = 'dec-ok:' + stableFingerprint(line);
      if (!seen.has(k)) {
        seen.add(k);
        confirmedDecisions.push({ text: line, speaker: t.ambiguousSpeaker ? '' : t.speaker });
      }
    } else if (DECISION_OPEN_RE.test(line) && !DECISION_CONFIRMED_RE.test(lookahead)) {
      const k = 'dec-miss:' + stableFingerprint(line);
      if (!seen.has(k)) {
        seen.add(k);
        missingDecisions.push({
          topic: line,
          speaker: t.ambiguousSpeaker ? '' : t.speaker,
          suggestedPrompt: language === 'en'
            ? `Can we confirm the decision on: "${line.slice(0, 80)}"?`
            : `Czy możemy potwierdzić decyzję w sprawie: „${line.slice(0, 80)}”?`
        });
      }
    }

    if (ACTION_RE.test(line)) {
      const ownerInfo = extractExplicitOwner(line, t.ambiguousSpeaker ? '' : t.speaker);
      const dlInfo = extractExplicitDeadline(line);
      if (ownerInfo.missing && !extractExplicitOwner(lookahead).owner) {
        const k = 'own:' + stableFingerprint(line);
        if (!seen.has(k)) {
          seen.add(k);
          actionsMissingOwner.push({ task: line, owner: '', deadline: dlInfo.deadline });
        }
      }
      if (dlInfo.missing && !extractExplicitDeadline(lookahead).deadline) {
        const k = 'dl:' + stableFingerprint(line);
        if (!seen.has(k)) {
          seen.add(k);
          actionsMissingDeadline.push({ task: line, owner: ownerInfo.owner, deadline: '' });
        }
      }
    }

    if (line.endsWith('?')) {
      const nextTurn = turns[i + 1];
      const hasLikelyAnswer = Boolean(nextTurn && nextTurn.text.length > 6 && !nextTurn.text.endsWith('?') && !/\b(nie wiem|sprawdzimy później|wrócimy do tego|to be confirmed|tbd|not sure|i don't know)\b/iu.test(nextTurn.text));
      const deferred = Boolean(nextTurn && /\b(nie wiem|sprawdzimy|wrócimy|to be confirmed|tbd|later|not sure)\b/iu.test(nextTurn.text));
      if (!hasLikelyAnswer || deferred) {
        const k = 'q:' + stableFingerprint(line);
        if (!seen.has(k)) {
          seen.add(k);
          unansweredQuestions.push({ question: line, speaker: t.ambiguousSpeaker ? '' : t.speaker });
        }
      }
    }

    if (RISK_RE.test(line) && !ACKNOWLEDGED_NEXT_STEP_RE.test(line) && !ACKNOWLEDGED_NEXT_STEP_RE.test(lookahead)) {
      const k = 'risk:' + stableFingerprint(line);
      if (!seen.has(k)) {
        seen.add(k);
        unresolvedRisks.push({ risk: line, speaker: t.ambiguousSpeaker ? '' : t.speaker });
      }
    }
  }

  const criticalGapCount =
    missingDecisions.length +
    actionsMissingOwner.length +
    actionsMissingDeadline.length +
    unansweredQuestions.length +
    unresolvedRisks.length;

  const isEn = String(language).toLowerCase() === 'en';
  const recapParts = [];
  if (confirmedDecisions.length > 0) {
    recapParts.push(isEn
      ? `Confirmed ${confirmedDecisions.length} decision(s) so far.`
      : `Potwierdziliśmy dotychczas ${confirmedDecisions.length} ustaleń.`);
  }
  if (missingDecisions.length > 0) {
    recapParts.push(isEn
      ? `Before closing, we still need a decision on ${missingDecisions.length} open item(s) (${missingDecisions[0].topic.slice(0, 70)}).`
      : `Przed zakończeniem potrzebujemy jeszcze decyzji w ${missingDecisions.length} kwestiach (m.in. „${missingDecisions[0].topic.slice(0, 70)}”).`);
  }
  if (actionsMissingOwner.length > 0 || actionsMissingDeadline.length > 0) {
    recapParts.push(isEn
      ? `Please confirm owner (${actionsMissingOwner.length} missing) and deadline (${actionsMissingDeadline.length} missing) for open actions.`
      : `Doprecyzujmy proszę właściciela (brak: ${actionsMissingOwner.length}) i termin (brak: ${actionsMissingDeadline.length}) dla otwartych zadań.`);
  }
  if (unansweredQuestions.length > 0) {
    recapParts.push(isEn
      ? `Open question remaining: "${unansweredQuestions[0].question.slice(0, 80)}".`
      : `Otwarte pytanie do domknięcia: „${unansweredQuestions[0].question.slice(0, 80)}”.`);
  }
  if (recapParts.length === 0) {
    recapParts.push(isEn
      ? 'No critical closing gaps detected in the captured fragment.'
      : 'Brak krytycznych luk przed zamknięciem w odczytanym fragmencie.');
  }

  const lines = [
    meetingTitle ? `### Domknięcie spotkania: ${sanitizePlain(meetingTitle, 90)}` : '### Domknięcie spotkania (FF-188)',
    ...(client ? [`Klient: ${sanitizePlain(client, 80)}`] : []),
    '',
    `**Podsumowanie do powiedzenia na głos:** ${recapParts.join(' ')}`,
    ''
  ];
  if (missingDecisions.length) {
    lines.push('**Brakujące decyzje:**');
    missingDecisions.slice(0, 4).forEach(d => lines.push(`- ${d.topic} *(do potwierdzenia)*`));
  }
  if (actionsMissingOwner.length) {
    lines.push('**Zadania bez właściciela:**');
    actionsMissingOwner.slice(0, 4).forEach(a => lines.push(`- ${a.task} *(właściciel: do potwierdzenia)*`));
  }
  if (actionsMissingDeadline.length) {
    lines.push('**Zadania bez terminu:**');
    actionsMissingDeadline.slice(0, 4).forEach(a => lines.push(`- ${a.task} *(termin: do potwierdzenia)*`));
  }
  if (unansweredQuestions.length) {
    lines.push('**Pytania bez odpowiedzi:**');
    unansweredQuestions.slice(0, 4).forEach(q => lines.push(`- ${q.question}`));
  }
  if (unresolvedRisks.length) {
    lines.push('**Ryzyka bez ustalonego kroku:**');
    unresolvedRisks.slice(0, 4).forEach(r => lines.push(`- ${r.risk}`));
  }

  return {
    cardKey: 'closing-assistant',
    focusSteal: false,
    criticalGapCount,
    confirmedDecisions,
    missingDecisions,
    actionsMissingOwner,
    actionsMissingDeadline,
    unansweredQuestions,
    unresolvedRisks,
    spokenRecap: recapParts.join(' '),
    markdown: lines.join('\n')
  };
}

/**
 * Coordinates automatic T-5m and T-2m closing checks against a single updatable card key,
 * honoring Stop immediately and never emitting after Stop.
 */
export function createClosingScheduler({
  now = () => Date.now(),
  onAlert = () => {},
  getTranscript = () => '',
  getMeetingMeta = () => ({})
} = {}) {
  let meetingEndMs = null;
  let stopped = false;
  let firedFiveMin = false;
  let firedTwoMin = false;
  let intervalId = null;

  function evaluateNow({ force = false, trigger = 'manual' } = {}) {
    if (stopped && trigger !== 'post_meeting') return null;
    if (!force && stopped) return null;
    const text = String(getTranscript() || '');
    const meta = getMeetingMeta() || {};
    if (!text.trim()) {
      if (trigger === 't_minus_5m' || trigger === 't_minus_2m') return null;
      const emptyPayload = {
        type: 'closing.alert',
        cardKey: 'closing-assistant',
        focusSteal: false,
        emptyTranscript: true,
        trigger,
        minutesRemaining: Number.isFinite(meetingEndMs) ? Math.max(0, Math.ceil((meetingEndMs - now()) / 60000)) : null,
        criticalGapCount: 0,
        spokenRecap: 'Brak uchwyconego fragmentu spotkania — wykonaj najpierw odczyt transkryptu.',
        markdown: '### Domknięcie spotkania (FF-188)\nBrak uchwyconego fragmentu spotkania — wykonaj najpierw odczyt transkryptu.'
      };
      onAlert(emptyPayload);
      return emptyPayload;
    }
    const report = analyzeMeetingClosing({
      transcriptText: text,
      meetingTitle: meta.title || '',
      client: meta.client || '',
      language: meta.language || 'pl'
    });
    const payload = {
      type: 'closing.alert',
      cardKey: 'closing-assistant',
      focusSteal: false,
      trigger,
      minutesRemaining: Number.isFinite(meetingEndMs) ? Math.max(0, Math.ceil((meetingEndMs - now()) / 60000)) : null,
      ...report
    };
    onAlert(payload);
    return payload;
  }

  function poll() {
    if (stopped || !Number.isFinite(meetingEndMs)) return null;
    const remainingMs = meetingEndMs - now();
    if (remainingMs <= 0) return null;
    if (remainingMs <= 120000 && !firedTwoMin) {
      firedTwoMin = true;
      firedFiveMin = true;
      return evaluateNow({ trigger: 't_minus_2m' });
    }
    if (remainingMs <= 300000 && !firedFiveMin) {
      firedFiveMin = true;
      return evaluateNow({ trigger: 't_minus_5m' });
    }
    return null;
  }

  function configure({ endAtMs = null, durationMinutes = null, pollIntervalMs = 15000 } = {}) {
    stopped = false;
    firedFiveMin = false;
    firedTwoMin = false;
    if (Number.isFinite(endAtMs) && endAtMs > 0) {
      meetingEndMs = endAtMs;
    } else if (Number.isFinite(durationMinutes) && durationMinutes > 0) {
      meetingEndMs = now() + Math.round(durationMinutes * 60000);
    } else {
      meetingEndMs = null;
    }
    if (intervalId) { clearInterval(intervalId); intervalId = null; }
    if (Number.isFinite(meetingEndMs) && pollIntervalMs > 0) {
      intervalId = setInterval(() => { poll(); }, pollIntervalMs);
      intervalId.unref?.();
    }
    return getState();
  }

  function stop() {
    stopped = true;
    if (intervalId) { clearInterval(intervalId); intervalId = null; }
    return getState();
  }

  function getState() {
    return {
      stopped,
      meetingEndMs,
      firedFiveMin,
      firedTwoMin,
      minutesRemaining: Number.isFinite(meetingEndMs) ? Math.max(0, Math.ceil((meetingEndMs - now()) / 60000)) : null
    };
  }

  return {
    configure,
    poll,
    evaluateNow,
    stop,
    getState
  };
}
