/**
 * FF-192: English Communication Coach — reviews ONLY user-attributed English turns post-meeting,
 * separates ASR/transcription artifacts from genuine grammar/vocab/collocation/business style,
 * preserves factual commitments untouched, and offers optional OFF-by-default live phrasing hints.
 */
import { parseTranscriptTurns, sanitizePlain, stableFingerprint } from './common.mjs';

const ASR_GLITCH_PATTERNS = [
  {
    name: 'stutter_repeat',
    re: /\b(the|a|an|i|we|you|to|for|in|is|and)\s+\1\b/i,
    notePl: 'Powtórzone słowo wynikające najpewniej z cięcia mowy w ASR, a nie błędu językowego.'
  },
  {
    name: 'tech_homophone',
    re: /\b(sequel\s+server|deploy\s+mint|jay\s+son|cube\s+r\s+net|pie\s+thon|no\s+shun|fire\s+fly\s+is)\b/i,
    notePl: 'Prawdopodobna literówka rozpoznawania mowy (ASR) nazwy technicznej / własnej.'
  }
];

const LANGUAGE_RULES = [
  {
    category: 'grammar',
    re: /\bwe was\b/i,
    replace: m => m.replace(/we was/i, 'we were'),
    explanationPl: 'Z podmiotem „we” w czasie przeszłym używamy formy liczby mnogiej „were”, a nie „was”.',
    exampleEn: 'We were waiting for client sign-off.'
  },
  {
    category: 'grammar',
    re: /\bhe\s+(?:don't|do not|have)\b/i,
    replace: m => m.replace(/he\s+don't/i, "he doesn't").replace(/he\s+do not/i, 'he does not').replace(/he\s+have/i, 'he has'),
    explanationPl: 'W 3. osobie liczby pojedynczej (he/she/it) stosujemy operator „doesn’t / has”.',
    exampleEn: "He doesn't have access to staging yet."
  },
  {
    category: 'grammar',
    re: /\bdepends?\s+from\b/i,
    replace: m => m.replace(/depends?\s+from/i, 'depends on'),
    explanationPl: 'Czasownik „depend” łączy się zawsze z przyimkiem „on” (nigdy „from”).',
    exampleEn: 'The rollout date depends on the security review.'
  },
  {
    category: 'grammar',
    re: /\bdiscuss(?:ing|ed)?\s+about\b/i,
    replace: m => m.replace(/discuss(ing|ed)?\s+about/i, (_, suf) => `discuss${suf || ''}`),
    explanationPl: 'Czasownik „discuss” jest przechodni i w języku angielskim nie przyjmuje przyimka „about”.',
    exampleEn: 'Let us discuss the SLA targets tomorrow.'
  },
  {
    category: 'collocation',
    re: /\bmake\s+(?:a\s+)?decision\b/i,
    matchOnlyIfWeak: false,
    check: s => /\bdo\s+(?:a\s+)?decision\b/i.test(s),
    reOverride: /\bdo\s+(?:a\s+)?decision\b/i,
    replace: m => m.replace(/do(\s+a)?\s+decision/i, 'make$1 decision'),
    explanationPl: 'Naturalna kolokacja biznesowa to „make a decision” zamiast „do a decision”.',
    exampleEn: 'We need to make a decision on scope before Friday.'
  },
  {
    category: 'collocation',
    re: /\bsay\s+(?:me|us)\b/i,
    replace: m => m.replace(/say\s+(me|us)/i, 'tell $1'),
    explanationPl: 'Gdy podajemy odbiorcę („tell someone”), używamy „tell” zamiast „say”.',
    exampleEn: 'Could you tell us when the API key is ready?'
  },
  {
    category: 'vocabulary',
    re: /\binform(?:ed|s)?\s+(?:me|us|you)\s+about\b/i,
    check: s => /\bsend\s+you\s+an\s+information\b|\binformations\b/i.test(s),
    reOverride: /\b(?:an\s+information|informations)\b/i,
    replace: m => m.replace(/an\s+information/i, 'information').replace(/informations/i, 'pieces of information'),
    explanationPl: 'Rzeczownik „information” jest niepoliczalny w języku angielskim (bez „-s” ani przedimka „an”).',
    exampleEn: 'I will share the updated information after the call.'
  },
  {
    category: 'precision',
    re: /\bmore\s+better\b/i,
    replace: m => m.replace(/more\s+better/i, 'much better'),
    explanationPl: '„Better” jest już stopniem wyższym; wzmacniamy je przez „much better” zamiast „more better”.',
    exampleEn: 'Option B is much better for latency.'
  },
  {
    category: 'business_style',
    re: /\bi\s+want\s+that\s+you\b|\byou\s+must\s+(?:send|give|fix)\b/i,
    replace: m => m.replace(/i\s+want\s+that\s+you/i, 'I would appreciate it if you could').replace(/you\s+must\s+(send|give|fix)/i, 'could you please $1'),
    explanationPl: 'W komunikacji z klientem uprzejma prośba modalna brzmi bardziej partnersko niż „must / want that you”.',
    exampleEn: 'Could you please send the revised timeline by Thursday?'
  },
  {
    category: 'grammar',
    re: /\bsince\s+\d+\s+(?:days|weeks|months|years)\b/i,
    replace: m => m.replace(/\bsince\s+(\d+\s+(?:days|weeks|months|years))/i, 'for $1'),
    explanationPl: 'Dla czasu trwania używamy „for” („for 3 days”), a „since” wyłącznie z punktem początkowym w czasie.',
    exampleEn: 'This ticket has been pending for three days.'
  },
  {
    category: 'precision',
    re: /\bresponsible\s+of\b/i,
    replace: m => m.replace(/responsible\s+of/i, 'responsible for'),
    explanationPl: 'Przymiotnik „responsible” łączy się z przyimkiem „for”, nie „of”.',
    exampleEn: 'I am responsible for the Notion integration.'
  }
];

function extractNumericTokens(text) {
  return (String(text).match(/\b\d+(?:[:./-]\d+)*\b/g) || []).join(',');
}

const EN_SIGNAL_RE = /\b(?:the|and|with|this|that|have|will|would|could|should|from|about|please|need|want|make|take|going|there|their|they|what|when|where|which|because|budget|timeline|meeting|proposal|project|client|decision|update|issue|agree|responsible)\b/i;
const PL_DIACRITIC_RE = /[ąćęłńóśźż]/i;

function isLikelyEnglishTurn(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  const hits = s.match(new RegExp(EN_SIGNAL_RE.source, 'gi')) || [];
  if (hits.length >= 2) return true;
  if (hits.length === 1 && !PL_DIACRITIC_RE.test(s) && s.split(/\s+/).length >= 3) return true;
  return false;
}

export function analyzeEnglishCommunication({
  transcriptText = '',
  userSpeaker = '',
  meetingId = '',
  dateIso = ''
} = {}) {
  const cleanUser = sanitizePlain(userSpeaker, 60);
  if (!cleanUser) {
    return {
      ok: true,
      analyzedTurns: 0,
      excludedAmbiguousCount: 0,
      findings: [],
      asrGlitches: [],
      praiseCount: 0,
      summaryPl: 'Brak wskazanego mówcy użytkownika — pominięto ocenę językową, aby nie przypisać cudzych wypowiedzi.'
    };
  }

  const { turns } = parseTranscriptTurns(transcriptText);
  const userTurns = [];
  let excludedAmbiguousCount = 0;

  for (const t of turns) {
    if (t.ambiguousSpeaker || !t.speaker) {
      excludedAmbiguousCount++;
      continue;
    }
    if (t.speaker.toLowerCase() === cleanUser.toLowerCase()) {
      // Only include utterances with genuine English phrasing (avoid matching Polish ASCII words).
      if (isLikelyEnglishTurn(t.text)) userTurns.push(t);
    }
  }

  const findings = [];
  const asrGlitches = [];
  let praiseCount = 0;
  const seen = new Set();

  for (const t of userTurns) {
    let matchedAsr = false;
    for (const glitch of ASR_GLITCH_PATTERNS) {
      const m = glitch.re.exec(t.text);
      if (m) {
        matchedAsr = true;
        asrGlitches.push({
          transcriptQuote: t.text,
          fragment: m[0],
          kind: glitch.name,
          explanationPl: glitch.notePl
        });
      }
    }

    let hadLanguageFinding = false;
    for (const rule of LANGUAGE_RULES) {
      const pattern = rule.reOverride || rule.re;
      if (!pattern.test(t.text)) continue;
      const improved = t.text.replace(pattern, rule.replace);
      if (!improved || improved === t.text) continue;
      if (extractNumericTokens(t.text) !== extractNumericTokens(improved)) continue; // Preserve dates & numbers!
      const k = stableFingerprint(rule.category, t.text);
      if (seen.has(k)) continue;
      seen.add(k);
      hadLanguageFinding = true;
      findings.push({
        id: k,
        original: t.text,
        improved,
        category: rule.category,
        explanationPl: rule.explanationPl,
        exampleEn: rule.exampleEn,
        transcriptQuote: t.raw,
        factsPreserved: true
      });
    }

    if (!hadLanguageFinding && !matchedAsr && t.text.split(/\s+/).length >= 4) {
      praiseCount++;
    }
  }

  return {
    ok: true,
    meetingId: sanitizePlain(meetingId, 80),
    dateIso: sanitizePlain(dateIso, 32),
    userSpeaker: cleanUser,
    analyzedTurns: userTurns.length,
    excludedAmbiguousCount,
    findings,
    asrGlitches,
    praiseCount,
    summaryPl: userTurns.length === 0
      ? `Brak przypisanych wypowiedzi EN dla "${cleanUser}" (wykluczono niejednoznacznych kwestii: ${excludedAmbiguousCount}).`
      : `Przeanalizowano ${userTurns.length} wypowiedzi EN (${findings.length} sugestii językowych, ${asrGlitches.length} artefaktów ASR, ${praiseCount} poprawnych wypowiedzi).`
  };
}

export function summarizeWeeklyEnglish(reports = []) {
  const deduped = new Map();
  for (const r of Array.isArray(reports) ? reports : []) {
    if (!r || typeof r !== 'object') continue;
    const key = r.meetingId || stableFingerprint(r.dateIso || '', r.summaryPl || '');
    if (!deduped.has(key)) deduped.set(key, r);
  }
  const counts = new Map();
  const examples = [];
  for (const r of deduped.values()) {
    for (const f of r.findings || []) {
      counts.set(f.category, (counts.get(f.category) || 0) + 1);
      if (examples.length < 3) examples.push(f);
    }
  }
  const recurring = Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([category, occurrences]) => ({
      category,
      occurrences,
      exercisePl: category === 'grammar'
        ? 'Przećwicz 5 zdań biznesowych ze zgodnością czasownika i przyimkami („depends on”, „discuss”, „responsible for”).'
        : category === 'collocation'
          ? 'Zapisz i użyj 3 stałych kolokacji przed kolejnym spotkaniem („make a decision”, „tell us”).'
          : 'Zamień formy bezpośrednie („must / want”) na pytania modalne („Could you please…”, „Would it be possible…”).'
    }));
  return {
    meetingsAnalyzed: deduped.size,
    recurringPatterns: recurring,
    exercises: recurring.slice(0, 3),
    sampleImprovements: examples
  };
}

/** Optional live EN phrasing helper (OFF by default unless explicitly opted in). */
export function suggestLiveEnglishPhrasing(text, { enabled = false } = {}) {
  if (enabled !== true) return null;
  const clean = sanitizePlain(text, 300);
  if (!clean) return null;
  for (const rule of LANGUAGE_RULES) {
    const pattern = rule.reOverride || rule.re;
    if (!pattern.test(clean)) continue;
    const improved = clean.replace(pattern, rule.replace);
    if (improved && improved !== clean && extractNumericTokens(clean) === extractNumericTokens(improved)) {
      return `Naturalniejsze brzmienie EN: "${improved}"`;
    }
  }
  return null;
}
