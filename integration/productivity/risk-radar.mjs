/**
 * FF-190: Risk Radar — detects IT/TSL/service delivery risks across 7 domain categories,
 * separates potential risk vs confirmed issue vs decision needed, matches ONLY verified
 * same-client Notion references, never invents costs or assigns personal blame, and filters noise.
 */
import { filterClientIsolatedRefs, foldDiacritics, parseTranscriptTurns, sanitizePlain, stableFingerprint } from './common.mjs';

export const RISK_CATEGORIES = Object.freeze([
  'delay',
  'missing_decision',
  'sla',
  'dependency',
  'scope_creep',
  'cost',
  'resources'
]);

const NEUTRAL_SAFE_RE = /^(?:dzięk|thanks|merci|wszystko działa|wszystko ok|everything works|on track|zgodnie z planem|no blockers|brak blokerów|pozdrowienia|do zobaczenia|testy przeszły pomyślnie|wdrożenie zakończone sukcesem|spotkanie organizacyjne)/iu;

const CATEGORY_SPECS = [
  {
    category: 'sla',
    re: /\b(sla|czas reakcji|priorytet\s*p[12]|awari[ae]|incydent|kar[ay]\s+umown|response time|uptime|downtime|incident|breach)\b/iu,
    question: 'Jakie parametry SLA i okno reakcji obowiązują w tej sytuacji i co wymaga zabezpieczenia?',
    mitigation: 'Zweryfikować uzgodniony próg SLA w dokumentacji klienta i potwierdzić plan obejścia.'
  },
  {
    category: 'delay',
    re: /\b(opóźnien\w*|poślizg|nie zdąż\w*|przesun\w*\s+termin|delay\w*|behind schedule|slip\w*|miss(?:ed|ing)?\s+deadline|retard)\b/iu,
    question: 'Jaki jest realny wpływ tego poślizgu na krytyczną ścieżkę i co odblokuje termin?',
    mitigation: 'Ustalić zrewidowaną datę bazową i poinformować interesariuszy przed eskalacją.'
  },
  {
    category: 'scope_creep',
    re: /\b(poza zakresem|dodatkow[ey]\s+(?:funkcjonal|zakres|wymag|zmian)|nie było w wycenie|zmiana zakresu|scope\s*creep|out of scope|additional feature|unplanned scope|change request|hors périmètre)\b/iu,
    question: 'Czy ten element wykracza poza obecny zakres i powinien trafić jako Change Request?',
    mitigation: 'Oddzielić nowy wymóg od zakresu bazowego i otworzyć kandydat na Change Request do akceptacji.'
  },
  {
    category: 'dependency',
    re: /\b(zależn\w*\s+od|czekamy na\s+(?:dostaw|api|dostęp|zespół|klienta|akcept)|zablokowan\w*\s+przez|utkn\w*|blocked\s+by|waiting\s+(?:on|for)|external\s+dependency|bloqué par)\b/iu,
    question: 'Od jakiego dokładnie dostawcy lub dostępu zależy ten krok i do kiedy potrzebne jest odblokowanie?',
    mitigation: 'Przypisać kontakt po stronie zależności zewnętrznej i termin graniczny na dostarczenie.'
  },
  {
    category: 'missing_decision',
    re: /\b(brak decyzji|nie podjęto decyzji|czekamy na decyzj|kto ma zdecydować|niejednoznaczn\w*|missing decision|no decision|undecided|unclear requirement|indécis)\b/iu,
    question: 'Kto może podjąć wiążącą decyzję w tej sprawie i do kiedy jest ona potrzebna?',
    mitigation: 'Spisać 2 konkretne warianty decyzji wraz ze skutkami i wskazać decydenta.'
  },
  {
    category: 'cost',
    re: /\b(przekrocz\w*\s+budżet|brak budżetu|wzrost koszt|dodatkowy koszt|nieoszacowan|budget\s+(?:overrun|exceeded|cap|risk)|cost\s+increase|over budget|coût)\b/iu,
    question: 'Czy mamy potwierdzony budżet lub tryb rozliczenia dla tego wariantu przed rozpoczęciem prac?',
    mitigation: 'Wstrzymać niezatwierdzone nakłady do czasu wyceny przez upoważnioną rolę (bez zgadywania kwot).'
  },
  {
    category: 'resources',
    re: /\b(brak\s+(?:osób|zasobów|dev|testera|specjalisty)|urlop|l4|niedostępnoś|przeciążon|understaffed|shortage|capacity\s+risk|bandwidth|unavailable|ressources insuffisantes)\b/iu,
    question: 'Jakie zastępstwo lub zmiana priorytetów pozwoli utrzymać ciągłość prac przy braku zasobu?',
    mitigation: 'Przejrzeć obciążenie zespołu i zaplanować backup na krytycznych zadaniach.'
  }
];

const CONFIRMED_ISSUE_RE = /\b(już\s+(?:jest|mamy|nastąpił)|zablokowane|nie działa|padł|przekroczono|zerwano|nie dostarczono|currently blocked|already delayed|missed|broken|down|failed|en panne)\b/iu;
const POTENTIAL_RISK_RE = /\b(jeśli|może|ryzyko|grozi|obawiam|prawdopodobnie|zagrożon|ewentualn|if|might|could|may|risk|threat|potential|risque|si\s)\b/iu;

export function detectRisks({
  transcriptText = '',
  client = '',
  notionSnippets = [],
  minConfidence = 0.55,
  paused = false
} = {}) {
  if (paused) {
    return { paused: true, client: sanitizePlain(client, 80) || null, items: [] };
  }

  const { turns } = parseTranscriptTurns(transcriptText);
  const isolatedRefs = filterClientIsolatedRefs(notionSnippets, client);
  const items = [];
  const seen = new Set();

  for (const t of turns) {
    const line = t.text;
    const f = foldDiacritics(line);
    if (!line || line.length < 8 || NEUTRAL_SAFE_RE.test(f)) continue;
    // Resolved status messages should not trigger false alarms.
    if (/\b(ryzyko usunięte|bloker rozwiązany|odblokowane|issue resolved|no longer blocked|on track now)\b/iu.test(line)) continue;

    for (const spec of CATEGORY_SPECS) {
      if (!spec.re.test(line)) continue;

      let confidence = 0.65;
      if (CONFIRMED_ISSUE_RE.test(line)) confidence += 0.2;
      if (POTENTIAL_RISK_RE.test(line)) confidence += 0.1;
      if (spec.category === 'scope_creep') confidence += 0.15;
      if (confidence < minConfidence) continue;

      const kind = CONFIRMED_ISSUE_RE.test(line)
        ? 'confirmed_issue'
        : (spec.category === 'missing_decision' ? 'decision_needed' : 'potential_risk');

      const fp = stableFingerprint(spec.category, line);
      if (seen.has(fp)) continue;
      seen.add(fp);

      // Attach only same-client Notion history matches that share key terms with this line.
      const lineWords = new Set(f.split(/\s+/).filter(w => w.length >= 4));
      const matchingHistory = isolatedRefs
        .filter(ref => {
          const rf = foldDiacritics(`${ref.title || ''} ${ref.excerpt || ''}`);
          for (const w of lineWords) {
            if (rf.includes(w)) return true;
          }
          return false;
        })
        .slice(0, 2)
        .map(ref => ({ title: sanitizePlain(ref.title, 90), url: ref.url || '' }));

      items.push({
        id: fp,
        category: spec.category,
        kind,
        confidence: Number(Math.min(0.99, confidence).toFixed(2)),
        crCandidate: spec.category === 'scope_creep',
        evidence: sanitizePlain(t.raw, 360),
        speaker: t.ambiguousSpeaker ? '' : t.speaker,
        rationale: kind === 'confirmed_issue'
          ? `Wskazano aktywną blokadę lub problem w kategorii ${spec.category}.`
          : (kind === 'decision_needed'
            ? 'Brak podjętej decyzji wstrzymuje dalsze ustalenia.'
            : `Sygnał potencjalnego ryzyka (${spec.category}) wymagający weryfikacji.`),
        question: spec.question,
        mitigation: spec.mitigation,
        notionHistory: matchingHistory
      });
      break; // Highest-priority category per utterance avoids double counting.
    }
  }

  return {
    paused: false,
    client: sanitizePlain(client, 80) || null,
    items
  };
}
