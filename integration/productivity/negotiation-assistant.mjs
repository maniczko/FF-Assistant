/**
 * FF-194: Negotiation Assistant — detects unclear requirements, timeline/cost/scope pressure,
 * generates max 1-2 short neutral clarifying questions + options grounded ONLY in verified same-client
 * Notion history (never inventing prices/SLA/dates), with cooldown, pause, and context-change cancellation.
 */
import { filterClientIsolatedRefs, foldDiacritics, safeSourceUrl, sanitizePlain, stableFingerprint } from './common.mjs';

const TRIGGERS = [
  {
    kind: 'scope_expansion',
    re: /\b(dodatkowy zakres|poza zakresem|w ramach obecnej ceny|dorzućcie jeszcze|bez dodatkowej wyceny|out of scope|add this too|for free|without extra cost|hors périmètre)\b/iu,
    questions: [
      'Czy ten element ma zastąpić któryś z obecnych punktów zakresu, czy otwieramy osobny Change Request?',
      'Która z funkcji w obecnym sprincie ma wyższy priorytet, jeśli zasoby pozostają bez zmian?'
    ],
    options: [
      'Wariant A: dopisać jako osobny CR po ustaleniu kryteriów akceptacji.',
      'Wariant B: podmienić równoważny element obecnego zakresu za zgodą Product Ownera.'
    ]
  },
  {
    kind: 'timeline_pressure',
    re: /\b(musi być na wczoraj|skróćcie termin|nie mamy czasu na testy|musicie zdążyć|non-negotiable deadline|move the launch earlier|skip testing|plus vite)\b/iu,
    questions: [
      'Która część wymagań jest niezbędna na ten termin, a co może wejść w kolejnym etapie?',
      'Jaką akceptację jakości i kryteria wejścia uznajemy za warunek bezpiecznego wdrożenia?'
    ],
    options: [
      'Wariant A: etapowanie dostawy (MVP w tym terminie, reszta w kolejnej fali).',
      'Wariant B: utrzymanie pełnego zakresu przy wspólnie potwierdzonej realnej dacie.'
    ]
  },
  {
    kind: 'cost_pressure',
    re: /\b(rabat|obniżcie cenę|za drogo|budżet jest sztywny|discount|lower the price|reduce cost|fixed budget cap|remise)\b/iu,
    questions: [
      'Które kryteria lub elementy zakresu mają największą wartość biznesową w ramach założonego budżetu?',
      'Czy wolą Państwo zawęzić zakres pierwszej fazy, aby zmieścić się w docelowym budżecie?'
    ],
    options: [
      'Wariant A: dopasowanie zakresu lub częstotliwości wsparcia do dostępnego budżetu.',
      'Wariant B: powrót po spotkaniu z oficjalną kalkulacją wariantową (bez deklaracji kwot na żywo).'
    ]
  },
  {
    kind: 'unclear_requirements',
    re: /\b(zróbcie żeby działało ładnie|wszystko ma być szybkie|zobaczcie sami|brak specyfikacji|asap without details|just make it work|not specified yet)\b/iu,
    questions: [
      'Jakie 2 mierzalne kryteria akceptacji potwierdzą po wdrożeniu, że zadanie jest gotowe?',
      'Czy w dokumentacji klienta jest przykład docelowego przypadku użycia, na którym możemy się oprzeć?'
    ],
    options: [
      'Wariant A: spisać krótką definicję Done przed wyceną i realizacją.'
    ]
  }
];

export function evaluateNegotiationUtterance({
  utterance = '',
  client = '',
  notionSnippets = []
} = {}) {
  const clean = sanitizePlain(utterance, 500);
  if (!clean || clean.length < 10) return null;

  const spec = TRIGGERS.find(t => t.re.test(clean));
  if (!spec) return null;

  const isolatedRefs = filterClientIsolatedRefs(notionSnippets, client);
  const f = foldDiacritics(clean);
  const queryTerms = new Set(f.split(/\s+/).filter(w => w.length >= 4));

  const groundedConditions = [];
  for (const ref of isolatedRefs) {
    const rf = foldDiacritics(`${ref.title || ''} ${ref.excerpt || ''}`);
    let overlap = false;
    for (const w of queryTerms) {
      if (rf.includes(w)) { overlap = true; break; }
    }
    if (!overlap && isolatedRefs.length > 1) continue;
    const url = safeSourceUrl(ref.url);
    groundedConditions.push({
      fact: sanitizePlain(ref.excerpt, 180),
      sourceTitle: sanitizePlain(ref.title, 80),
      sourceUrl: url
    });
    if (groundedConditions.length >= 2) break;
  }

  const historyMissing = groundedConditions.length === 0;
  const questions = spec.questions.slice(0, 2);

  return {
    trigger: spec.kind,
    evidence: clean,
    client: sanitizePlain(client, 80) || null,
    historyMissing,
    // Keep strictly neutral questions & options, max 1-2 per card, never inventing pricing/SLA/dates.
    questions,
    responseOptions: historyMissing ? spec.options.slice(0, 1) : spec.options.slice(0, 2),
    preCommitmentConditions: groundedConditions,
    uncertaintyNote: historyMissing
      ? 'Brak zweryfikowanej historii w Notion dla tego warunku — dopytaj neutralnie zamiast deklarować termin lub koszt.'
      : 'Warunki oparte na zweryfikowanych ustaleniach klienta z Notion.'
  };
}

export function createNegotiationAssistant({
  cooldownMs = 45000,
  now = () => Date.now()
} = {}) {
  let paused = false;
  let lastEmittedAt = 0;
  let lastTriggerKey = '';
  let activeContextId = '';

  function setContext(contextId = '') {
    const next = sanitizePlain(contextId, 80);
    if (activeContextId && next !== activeContextId) {
      lastTriggerKey = '';
      lastEmittedAt = 0;
      activeContextId = next;
      return { resetOnContextChange: true };
    }
    activeContextId = next;
    return { resetOnContextChange: false };
  }

  function evaluate({ utterance = '', client = '', contextId = '', notionSnippets = [] } = {}) {
    if (paused) return { ok: true, skipped: 'paused', suggestion: null };
    if (contextId) {
      const ch = setContext(contextId);
      if (ch.resetOnContextChange && !utterance.trim()) {
        return { ok: true, skipped: 'context_changed', suggestion: null };
      }
    }
    const suggestion = evaluateNegotiationUtterance({ utterance, client, notionSnippets });
    if (!suggestion) return { ok: true, skipped: 'neutral', suggestion: null };

    const tKey = `${suggestion.trigger}:${stableFingerprint(utterance)}`;
    const t = now();
    if (lastEmittedAt > 0 && (t - lastEmittedAt) < cooldownMs) {
      return { ok: true, skipped: 'cooldown', suggestion: null };
    }
    if (tKey === lastTriggerKey && (t - lastEmittedAt) < cooldownMs * 4) {
      return { ok: true, skipped: 'duplicate', suggestion: null };
    }

    lastEmittedAt = t;
    lastTriggerKey = tKey;
    return {
      ok: true,
      skipped: null,
      suggestion
    };
  }

  return {
    evaluate,
    setContext,
    pause() { paused = true; },
    resume() { paused = false; },
    isPaused() { return paused; },
    reset() {
      paused = false;
      lastEmittedAt = 0;
      lastTriggerKey = '';
      activeContextId = '';
    }
  };
}
