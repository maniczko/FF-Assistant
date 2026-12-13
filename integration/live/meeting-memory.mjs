/**
 * In-memory Running Context & deduplicated timeline accumulator for the active meeting.
 * Zero disk persistence and zero automatic network calls; reset on meeting switch or stop().
 */

function normalizeLine(line) {
  return String(line ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitNonEmptyLines(text) {
  return String(text ?? '')
    .split(/\r?\n+/)
    .map(normalizeLine)
    .filter(Boolean);
}

const SIGNAL_PATTERNS = Object.freeze({
  decisions: /\b(ustal(?:ono|my|iliśmy|am)|decyzj\w*|zatwierdz\w*|zgadzam\w*|wybieramy|robimy|agreed|decided|confirmed|approved)\b/i,
  actions: /\b(zadani\w*|todo|action\s*item\w*|przygotuj\w*|wyśl\w*|sprawd\w*|dopyta\w*|zrobi\w*|odpowie\w*|właściciel\w*|termin\w*|deadline|follow[- ]?up|owner|by\s+(?:monday|tuesday|wednesday|thursday|friday|eod|eow))\b/i,
  risks: /\b(ryzyk\w*|bloker\w*|problem\w*|niejasn\w*|opóźnien\w*|uwaga|ostrzeż\w*|blocker|risk|concern|delay|escalat\w*)\b/i
});

const SPEAKER_PREFIX_RE = /^([\p{L}\p{N}][\p{L}\p{N}._' -]{1,36})\s*(?:·|\||:)\s+(?:\d{1,2}:\d{2}\s+)?\S/u;
const NON_SPEAKER_LABEL_RE = /^(?:transcript|copy|search|notes|summary|unassigned|tytuł|klient|projekt|źródło|data|status|uwaga|pytanie|odpowiedź|błąd|cel|zakres|decyzja|zadanie|ryzyko)$/i;

export function extractSpeakerFromLine(line) {
  const m = SPEAKER_PREFIX_RE.exec(normalizeLine(line));
  if (!m) return '';
  const candidate = m[1].trim();
  if (candidate.length < 2 || candidate.length > 36 || NON_SPEAKER_LABEL_RE.test(candidate)) return '';
  return candidate;
}

export function mergeSpeakerLists(lists = [], maxCount = 25) {
  const cap = Number.isInteger(maxCount) && maxCount > 0 ? Math.min(maxCount, 50) : 25;
  const out = [];
  const seen = new Set();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const clean = typeof raw === 'string' ? normalizeLine(raw).slice(0, 48) : '';
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
      if (out.length >= cap) return out;
    }
  }
  return out;
}

export function extractSpeakersFromText(text, maxCount = 25) {
  const cap = Number.isInteger(maxCount) && maxCount > 0 ? Math.min(maxCount, 50) : 25;
  const found = [];
  const seen = new Set();
  for (const line of splitNonEmptyLines(text)) {
    const sp = extractSpeakerFromLine(line);
    if (!sp) continue;
    const key = sp.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    found.push(sp);
    if (found.length >= cap) break;
  }
  return found;
}

export function createMeetingMemory({ maxLines = 2500, maxChars = 180000 } = {}) {
  let enabled = true;
  let activeMeetingId = '';
  let activeEpoch = 0;
  let timelineLines = [];
  let normalizedLines = [];
  let totalChars = 0;
  let captureCount = 0;
  let startedAt = 0;
  let lastCapturedAt = 0;
  let aiDigest = '';
  const speakers = new Set();

  function clearTimeline() {
    timelineLines = [];
    normalizedLines = [];
    totalChars = 0;
    captureCount = 0;
    startedAt = 0;
    lastCapturedAt = 0;
    aiDigest = '';
    speakers.clear();
  }

  function reset() {
    activeMeetingId = '';
    activeEpoch = 0;
    clearTimeline();
  }

  function trimToLimits() {
    while ((timelineLines.length > maxLines || totalChars > maxChars) && timelineLines.length > 0) {
      const removed = timelineLines.shift();
      normalizedLines.shift();
      totalChars -= removed.length + 1;
    }
    if (totalChars < 0) totalChars = 0;
  }

  function recordSpeaker(line) {
    if (speakers.size >= 25) return;
    const candidate = extractSpeakerFromLine(line);
    if (candidate) speakers.add(candidate);
  }

  function appendLine(rawLine, normLine) {
    timelineLines.push(rawLine);
    normalizedLines.push(normLine);
    totalChars += rawLine.length + 1;
    recordSpeaker(rawLine);
  }

  function ingestCapture({ meetingId = '', epoch = 0, text = '', capturedAt = Date.now() } = {}) {
    if (!enabled) return getStats();
    const cleanId = typeof meetingId === 'string' && meetingId.trim() ? meetingId.trim() : 'desktop-session';
    const cleanEpoch = Number.isInteger(epoch) && epoch >= 0 ? epoch : 0;
    if (activeMeetingId && (activeMeetingId !== cleanId || activeEpoch !== cleanEpoch)) {
      clearTimeline();
    }
    activeMeetingId = cleanId;
    activeEpoch = cleanEpoch;

    const incomingRaw = splitNonEmptyLines(text);
    if (!incomingRaw.length) return getStats();
    const incomingNorm = incomingRaw.map(l => l.toLowerCase());

    if (timelineLines.length === 0) {
      for (let i = 0; i < incomingRaw.length; i++) {
        appendLine(incomingRaw[i], incomingNorm[i]);
      }
    } else {
      const maxOverlap = Math.min(normalizedLines.length, incomingNorm.length);
      let overlap = 0;
      for (let k = maxOverlap; k >= 1; k--) {
        let allEqual = true;
        const startExisting = normalizedLines.length - k;
        for (let j = 0; j < k; j++) {
          if (normalizedLines[startExisting + j] !== incomingNorm[j]) {
            allEqual = false;
            break;
          }
        }
        if (allEqual) {
          overlap = k;
          break;
        }
      }

      if (overlap > 0) {
        for (let i = overlap; i < incomingRaw.length; i++) {
          appendLine(incomingRaw[i], incomingNorm[i]);
        }
      } else {
        const recentTail = new Set(normalizedLines.slice(-25));
        for (let i = 0; i < incomingRaw.length; i++) {
          if (!recentTail.has(incomingNorm[i])) {
            appendLine(incomingRaw[i], incomingNorm[i]);
            recentTail.add(incomingNorm[i]);
          }
        }
      }
    }

    trimToLimits();
    captureCount++;
    const ts = Number.isFinite(capturedAt) ? capturedAt : Date.now();
    if (!startedAt) startedAt = ts;
    lastCapturedAt = ts;
    return getStats();
  }

  function extractSignals(lines) {
    const decisions = [];
    const actions = [];
    const risks = [];
    const questions = [];
    for (const line of lines) {
      if (SIGNAL_PATTERNS.decisions.test(line) && decisions.length < 6) decisions.push(line);
      else if (SIGNAL_PATTERNS.actions.test(line) && actions.length < 6) actions.push(line);
      else if (SIGNAL_PATTERNS.risks.test(line) && risks.length < 5) risks.push(line);
      else if (line.includes('?') && questions.length < 5) questions.push(line);
    }
    return { decisions, actions, risks, questions };
  }

  function findEarlierCutoff(recentText) {
    const recentLines = splitNonEmptyLines(recentText).map(l => l.toLowerCase());
    if (!recentLines.length || timelineLines.length === 0) return timelineLines.length;
    const firstRecent = recentLines[0];
    for (let i = normalizedLines.length - 1; i >= 0; i--) {
      if (normalizedLines[i] === firstRecent) {
        return i;
      }
    }
    const approxKeep = Math.min(timelineLines.length, recentLines.length);
    return Math.max(0, timelineLines.length - approxKeep);
  }

  function buildMemoryDigest({ recentText = '', maxEarlierChars = 3200 } = {}) {
    if (!enabled || timelineLines.length === 0) {
      return { hasEarlierMemory: false, digestText: '', earlierLinesCount: 0, stats: getStats() };
    }
    const cutoff = findEarlierCutoff(recentText);
    if (cutoff <= 0) {
      if (!aiDigest) {
        return { hasEarlierMemory: false, digestText: '', earlierLinesCount: 0, stats: getStats() };
      }
    }
    const earlierLines = cutoff > 0 ? timelineLines.slice(0, cutoff) : [];
    const sections = [];
    if (aiDigest) {
      sections.push('### Zapisane podsumowanie wcześniejszej części spotkania\n' + aiDigest);
    }
    if (earlierLines.length > 0) {
      const opening = earlierLines.slice(0, 5);
      const signals = extractSignals(earlierLines.slice(5, Math.max(5, earlierLines.length - 6)));
      const tailBeforeWindow = earlierLines.slice(Math.max(5, earlierLines.length - 6));

      if (opening.length) {
        sections.push('### Początek spotkania\n' + opening.map(l => `- ${l}`).join('\n'));
      }
      const keyHighlights = [
        ...signals.decisions.map(l => `[Ustalenie] ${l}`),
        ...signals.actions.map(l => `[Zadanie] ${l}`),
        ...signals.risks.map(l => `[Ryzyko] ${l}`),
        ...signals.questions.map(l => `[Pytanie] ${l}`)
      ];
      if (keyHighlights.length) {
        sections.push('### Wykryte wcześniejsze sygnały\n' + keyHighlights.slice(0, 12).map(l => `- ${l}`).join('\n'));
      }
      if (tailBeforeWindow.length) {
        sections.push('### Bezpośrednio przed bieżącym oknem\n' + tailBeforeWindow.map(l => `- ${l}`).join('\n'));
      }
    }
    let combined = sections.join('\n\n').trim();
    if (!combined) {
      return { hasEarlierMemory: false, digestText: '', earlierLinesCount: 0, stats: getStats() };
    }
    if (combined.length > maxEarlierChars) {
      combined = combined.slice(0, maxEarlierChars - 1).trimEnd() + '…';
    }
    return {
      hasEarlierMemory: true,
      digestText: combined,
      earlierLinesCount: earlierLines.length,
      stats: getStats()
    };
  }

  function getFullTranscript({ maxChars = 24000 } = {}) {
    if (!timelineLines.length) return '';
    const joined = timelineLines.join('\n');
    if (joined.length <= maxChars) return joined;
    const headBudget = Math.floor(maxChars * 0.25);
    const midBudget = Math.floor(maxChars * 0.25);
    const tailBudget = Math.max(1000, maxChars - headBudget - midBudget - 80);

    const head = joined.slice(0, headBudget).trimEnd();
    const tail = joined.slice(-tailBudget).trimStart();
    const signals = extractSignals(timelineLines.slice(5, Math.max(5, timelineLines.length - 10)));
    const midHighlights = [
      ...signals.decisions.map(l => `[Ustalenie] ${l}`),
      ...signals.actions.map(l => `[Zadanie] ${l}`),
      ...signals.risks.map(l => `[Ryzyko] ${l}`)
    ].join('\n').slice(0, midBudget);

    const parts = [head, '--- [... wcześniejszy środek spotkania ...] ---'];
    if (midHighlights) parts.push(midHighlights, '--- [... ciąg dalszy ...] ---');
    parts.push(tail);
    return parts.join('\n').slice(0, maxChars);
  }

  function setAiDigest(summary = '') {
    aiDigest = normalizeLine(summary).slice(0, 2500);
  }

  function setEnabled(nextVal) {
    enabled = Boolean(nextVal);
    if (!enabled) clearTimeline();
    return getStats();
  }

  function getStats() {
    return Object.freeze({
      enabled,
      active: enabled && timelineLines.length > 0,
      meetingId: activeMeetingId || null,
      epoch: activeEpoch,
      utteranceCount: timelineLines.length,
      totalChars,
      captureCount,
      speakers: Object.freeze([...speakers]),
      hasAiDigest: Boolean(aiDigest),
      startedAt: startedAt || null,
      lastCapturedAt: lastCapturedAt || null
    });
  }

  function rebuildSpeakers() {
    speakers.clear();
    for (const line of timelineLines) recordSpeaker(line);
  }

  function removeLine(index) {
    if (!Number.isInteger(index) || index < 0 || index >= timelineLines.length) {
      return { removed: false, stats: getStats() };
    }
    timelineLines.splice(index, 1);
    normalizedLines.splice(index, 1);
    totalChars = timelineLines.reduce((acc, s) => acc + s.length + 1, 0);
    rebuildSpeakers();
    aiDigest = '';
    return { removed: true, stats: getStats() };
  }

  function getLines({ limit = 400 } = {}) {
    const cap = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 2500) : 400;
    const sliceStart = Math.max(0, timelineLines.length - cap);
    return timelineLines.slice(sliceStart).map((text, offset) => ({
      index: sliceStart + offset,
      text
    }));
  }

  return {
    ingestCapture,
    buildMemoryDigest,
    getFullTranscript,
    getLines,
    removeLine,
    setAiDigest,
    setEnabled,
    getStats,
    reset,
    isEnabled: () => enabled
  };
}
