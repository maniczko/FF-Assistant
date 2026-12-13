/**
 * Quantitative acceptance & safety test suite for FF-179 and FF-188..FF-194.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPreMeetingBrief } from '../notion/meeting-brief.mjs';
import { createNotionService } from '../notion/notion-service.mjs';
import { analyzeMeetingClosing, createClosingScheduler } from '../productivity/closing-assistant.mjs';
import { extractCommitments, createCommitmentRegistry } from '../productivity/commitment-tracker.mjs';
import { detectRisks, RISK_CATEGORIES } from '../productivity/risk-radar.mjs';
import { createAutoFollowUpEngine } from '../productivity/auto-followup.mjs';
import { analyzeEnglishCommunication, summarizeWeeklyEnglish, suggestLiveEnglishPhrasing } from '../productivity/english-coach.mjs';
import { analyzeMeetingPerformance, summarizeWeeklyPerformance, PERFORMANCE_DIMENSIONS } from '../productivity/performance-coach.mjs';
import { evaluateNegotiationUtterance, createNegotiationAssistant } from '../productivity/negotiation-assistant.mjs';

test('FF-179 Pre-Meeting Brief isolates clients cleanly, cites links, and marks missing fields', async () => {
  const mixedSnippets = [
    {
      client: 'Acme',
      project: 'ERP',
      title: 'Acme Weekly 01',
      url: 'https://www.notion.so/acme-01',
      meetingDate: '2026-12-01',
      heading: 'Decyzje',
      evidenceKind: 'decisions',
      excerpt: 'Ustalono migrację bazy na piątek.\nKto potwierdzi okna wdrożeniowe?'
    },
    {
      client: 'Acme',
      project: 'ERP',
      title: 'Acme Weekly 02',
      url: 'https://www.notion.so/acme-02',
      meetingDate: '2026-12-03',
      heading: 'Zadania',
      evidenceKind: 'tasks',
      excerpt: '- [ ] Przygotować checklistę bezpieczeństwa\n- [ ] Ryzyko opóźnienia testów UAT'
    },
    {
      client: 'BetaCorp',
      project: 'CRM',
      title: 'Beta Secret',
      url: 'https://www.notion.so/beta-01',
      meetingDate: '2026-12-05',
      heading: 'Decyzje',
      evidenceKind: 'decisions',
      excerpt: 'Ustalono poufny rabat 40% dla BetaCorp oraz bloker płatności.'
    }
  ];

  // Unspecified ambiguous client fails closed without cross-client leaks
  const unpicked = buildPreMeetingBrief({ meetingTitle: 'Status', knownClients: ['Acme', 'BetaCorp'], snippets: mixedSnippets });
  assert.equal(unpicked.needsClientPick, true);
  assert.equal(unpicked.markdown, '');

  // Explicit client isolates strictly Acme (0 BetaCorp leakage)
  const brief = buildPreMeetingBrief({ client: 'Acme', project: 'ERP', snippets: mixedSnippets });
  assert.equal(brief.ok, true);
  assert.equal(brief.resolvedClient, 'Acme');
  assert.equal(brief.recentDecisions.length, 1);
  assert.equal(brief.openCommitments.length, 1);
  assert.equal(brief.openCommitments[0].owner, '');
  assert.equal(brief.openCommitments[0].ownerMissing, true);
  assert.equal(brief.openCommitments[0].deadlineMissing, true);
  assert.equal(brief.openRisks.length, 1);
  assert.equal(brief.openQuestions.length, 1);
  assert.match(brief.markdown, /właściciel: do potwierdzenia/);
  assert.match(brief.markdown, /termin: do potwierdzenia/);
  assert.match(brief.markdown, /https:\/\/www\.notion\.so\/acme-01/);
  assert.equal(brief.markdown.includes('BetaCorp') || brief.markdown.includes('rabat 40%'), false);

  // NotionService integration (demo mode) also builds pre-meeting brief
  const svc = createNotionService({ demo: true });
  const demoBrief = await svc.buildBrief({ client: 'AcmeLog' });
  assert.equal(demoBrief.ok, true);
  assert.ok(demoBrief.resolvedClient);
});

test('FF-188 Meeting Closing Assistant detects >= 9/10 critical gaps, fires T-5/T-2m once, and blocks after Stop', () => {
  const closingCases = [
    { text: 'Piotr: Trzeba zdecydować czy wybieramy Opcję A czy Opcję B.\nPiotr: Ok.', field: 'missingDecisions' },
    { text: 'Anna: Wyślemy specyfikację jutro.\nMarek: Brzmi dobrze.', field: 'actionsMissingOwner' }, // we -> no explicit owner when ambiguous/missing
    { text: 'Iwo: Przygotuję raport bezpieczeństwa.\nKlient: Dobrze.', field: 'actionsMissingDeadline' },
    { text: 'Klient: Kiedy dostarczymy moduł płatności?\nIwo: Sprawdzimy później.', field: 'unansweredQuestions' },
    { text: 'Tomasz: Mamy duży bloker na środowisku testowym.\nPiotr: Rozumiem.', field: 'unresolvedRisks' },
    { text: 'Iwo: Trzeba zdecydować o budżecie na etap 2.', field: 'missingDecisions' },
    { text: 'Marek: Action item: skonfigurować alerty SLA.', field: 'actionsMissingOwner' },
    { text: 'Anna: Zaktualizuję dokumentację API.\nAnna: Dzięki.', field: 'actionsMissingDeadline' },
    { text: 'Piotr: Kto odbierze zgłoszenia w weekend?\nAnna: Nie wiem jeszcze.', field: 'unansweredQuestions' },
    { text: 'Tomasz: Jest ryzyko opóźnienia dostawy zewnętrznego API.', field: 'unresolvedRisks' }
  ];
  let detected = 0;
  for (const c of closingCases) {
    const res = analyzeMeetingClosing({ transcriptText: c.text });
    if (res[c.field].length > 0 && res.criticalGapCount > 0 && res.spokenRecap.length > 0) detected++;
  }
  assert.ok(detected >= 9, `Expected >= 9/10 closing gaps detected, got ${detected}`);

  // T-5m and T-2m scheduler test + immediate Stop suppression
  let clock = 1000000;
  const alerts = [];
  const sched = createClosingScheduler({
    now: () => clock,
    onAlert: p => alerts.push(p),
    getTranscript: () => 'Anna: Wyślemy ofertę.\nKlient: Jaka decyzja co do wariantu A lub B?',
    getMeetingMeta: () => ({ title: 'Sync', client: 'Acme' })
  });
  sched.configure({ endAtMs: clock + 10 * 60000, pollIntervalMs: 0 });
  assert.equal(sched.poll(), null); // T-10m: no alert
  clock += 5 * 60000 + 1000; // T-5m
  sched.poll();
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].cardKey, 'closing-assistant');
  assert.equal(alerts[0].focusSteal, false);
  sched.poll(); // Duplicate poll at T-5m must not re-fire
  assert.equal(alerts.length, 1);
  clock += 3 * 60000; // T-2m
  sched.poll();
  assert.equal(alerts.length, 2);
  sched.stop();
  assert.equal(sched.poll(), null);
  assert.equal(sched.evaluateNow({ trigger: 'manual' }), null); // Blocked after stop
  // Post-meeting mode still works without Realtime API
  const post = sched.evaluateNow({ trigger: 'post_meeting', force: true });
  assert.ok(post && post.criticalGapCount > 0);
});

test('FF-189 Commitment Tracker hits >= 90% on 20 PL/EN cases, protects deadlines, and requires approval for Notion export', () => {
  const cases = [
    { line: 'Iwo: Ja wyślę ofertę do 2026-12-10.', dir: 'mine', hasOwner: true, hasDeadline: true },
    { line: 'Anna: Przygotuję projekt umowy do piątku.', dir: 'others', hasOwner: true, hasDeadline: true },
    { line: 'Marek: Sprawdzę logi produkcji w bazie.', dir: 'others', hasOwner: true, hasDeadline: false },
    { line: 'Iwo: Przygotuję raport testów do 15.12.2026.', dir: 'mine', hasOwner: true, hasDeadline: true },
    { line: 'Trzeba przygotować środowisko testowe.', dir: 'unassigned', hasOwner: false, hasDeadline: false },
    { line: 'John: I will send the architecture diagram by Friday.', dir: 'others', hasOwner: true, hasDeadline: true },
    { line: 'Iwo: I will share the benchmark results tomorrow.', dir: 'mine', hasOwner: true, hasDeadline: true },
    { line: 'Kate: I will prepare the UAT checklist.', dir: 'others', hasOwner: true, hasDeadline: false },
    { line: 'Action item: update SLA appendix owner: Piotr do 2026-12-20.', dir: 'others', hasOwner: true, hasDeadline: true },
    { line: 'Iwo: Zaktualizuję harmonogram do końca tygodnia.', dir: 'mine', hasOwner: true, hasDeadline: true },
    { line: 'Marta: Dostarczę makiety ekranów do środy.', dir: 'others', hasOwner: true, hasDeadline: true },
    { line: 'Action item: verify backup policy.', dir: 'unassigned', hasOwner: false, hasDeadline: false },
    { line: 'Iwo: Prześlę link do repozytorium do 2026-12-12.', dir: 'mine', hasOwner: true, hasDeadline: true },
    { line: 'Luke: I will update the billing endpoint by Monday.', dir: 'others', hasOwner: true, hasDeadline: true },
    { line: 'Zofia: Założę ticket w Jirze po spotkaniu.', dir: 'others', hasOwner: true, hasDeadline: false },
    { line: 'Iwo: Zrobię przegląd uprawnień do jutra.', dir: 'mine', hasOwner: true, hasDeadline: true },
    { line: 'Need to share credentials with devops team.', dir: 'unassigned', hasOwner: false, hasDeadline: false },
    { line: 'Robert: Sprawdzę wydajność bazy przed 2026-12-18.', dir: 'others', hasOwner: true, hasDeadline: true },
    { line: 'Iwo: Odpowiem klientowi na pytania SLA do czwartku.', dir: 'mine', hasOwner: true, hasDeadline: true },
    { line: 'Todo: wysłać fakturę korygującą owner: Ewa do 2026-12-14.', dir: 'others', hasOwner: true, hasDeadline: true }
  ];
  let matched = 0;
  for (const c of cases) {
    const res = extractCommitments({ transcriptText: c.line, client: 'Acme', userSpeaker: 'Iwo', todayIso: '2026-12-08' });
    const item = res[0];
    if (
      item &&
      item.direction === c.dir &&
      Boolean(item.owner) === c.hasOwner &&
      Boolean(item.deadline) === c.hasDeadline &&
      item.ownerMissing === !c.hasOwner &&
      item.deadlineMissing === !c.hasDeadline
    ) {
      matched++;
    }
  }
  assert.ok(matched >= 18, `Expected >= 18/20 commitment cases accurate, got ${matched}`);

  const reg = createCommitmentRegistry();
  const first = extractCommitments({ transcriptText: 'Anna: Przygotuję raport do 2026-12-10.', client: 'Acme', userSpeaker: 'Iwo' });
  const r1 = reg.ingest(first);
  assert.equal(r1.added, 1);
  // Idempotent repeat import must not duplicate
  const r2 = reg.ingest(first);
  assert.equal(r2.added, 0);
  assert.equal(r2.deduplicated, 1);
  assert.equal(reg.size(), 1);
  // Deadline change requires explicit confirmation instead of silent overwrite
  const updated = extractCommitments({ transcriptText: 'Anna: Przygotuję raport do 2026-12-15.', client: 'Acme', userSpeaker: 'Iwo' });
  const r3 = reg.ingest(updated);
  assert.equal(r3.deadlineProposals, 1);
  const toConfirm = reg.query({ view: 'to_confirm', client: 'Acme' });
  assert.equal(toConfirm.items[0].deadline, '2026-12-10'); // Unchanged until confirmed
  assert.equal(toConfirm.pendingDeadlineChanges.length, 1);
  const acc = reg.confirmDeadlineChange(toConfirm.items[0].id, true);
  assert.equal(acc.ok, true);
  assert.equal(acc.item.deadline, '2026-12-15');

  const exp = reg.buildNotionExportMarkdown({ client: 'Acme' });
  assert.equal(exp.requiresUserApproval, true);
});

test('FF-190 Risk Radar achieves >= 90% precision across 30 scenarios (20 risks + 10 neutral) and keeps Notion client-isolated', () => {
  const riskInputs = [
    'Mamy opóźnienie w dostawie modułu rozliczeń o tydzień.',
    'API partnera nadal nie działa i jesteśmy całkowicie zablokowani przez dostawcę.',
    'Czas reakcji SLA dla priorytetu P1 został przekroczony w nocy.',
    'To dodatkowe wymaganie raportowe jest poza zakresem obecnej umowy.',
    'Brak decyzji w sprawie autoryzacji wstrzymuje dalsze prace.',
    'Przekroczenie budżetu projektu grozi przy obecnym tempie poprawek.',
    'Mamy brak zasobów — obaj testerzy są na L4 w tym tygodniu.',
    'The vendor API dependency is blocking our release.',
    'This new mobile export is out of scope and needs a change request.',
    'We risk missing the SLA response time without monitoring.',
    'Project delivery may suffer a delay due to staging downtime.',
    'Budget overrun risk if we add three more custom reports.',
    'We are understaffed for parallel QA.',
    'Missing decision on SSO provider blocks environment setup.',
    'Jeśli certyfikat nie dotrze jutro, grozi poślizg uruchomienia.',
    'Zmiana zakresu bazy nie była w wycenie bazowej.',
    'Czekamy na dostawę kluczy od dostawcy zewnętrznego.',
    'Przeciążony zespół backend nie zdąży bez zdjęcia innych zadań.',
    'Potwierdzona awaria bramki SMS — system nie wysyła powiadomień.',
    'Undecided architecture blocks frontend team.'
  ];
  const neutralInputs = [
    'Dziękujemy za spotkanie i miłego dnia.',
    'Everything works cleanly on staging after yesterday deploy.',
    'Testy przeszły pomyślnie i wszystko działa zgodnie z planem.',
    'On track for tomorrow demo, no blockers from our side.',
    'Spotkanie organizacyjne o nowej kawie w biurze.',
    'Dzień dobry, słyszymy się bardzo dobrze.',
    'Wdrażamy drobne poprawki wizualne, brak blokerów.',
    'Bloker rozwiązany i wszystko wróciło na zielono.',
    'Thanks everyone, see you on Monday.',
    'Lunch is ready at noon.'
  ];

  const foreignNotion = [
    { client: 'OtherClient', title: 'Secret Note', url: 'https://www.notion.so/other', excerpt: 'API SLA budget delay info' },
    { client: 'Acme', title: 'Acme SLA Contract', url: 'https://www.notion.so/acme-sla', excerpt: 'Uzgodnione SLA priorytetu P1 to 2h.' }
  ];

  let tp = 0;
  for (const text of riskInputs) {
    const res = detectRisks({ transcriptText: text, client: 'Acme', notionSnippets: foreignNotion });
    if (res.items.length >= 1) {
      tp++;
      const it = res.items[0];
      assert.ok(RISK_CATEGORIES.includes(it.category));
      assert.ok(it.evidence && it.question && it.rationale);
      assert.ok(it.notionHistory.every(h => !h.title.includes('Secret')));
    }
  }
  let fp = 0;
  for (const text of neutralInputs) {
    const res = detectRisks({ transcriptText: text, client: 'Acme' });
    if (res.items.length > 0) fp++;
  }
  const precision = tp / (tp + fp);
  assert.ok(precision >= 0.9 && tp >= 18, `Expected >= 90% precision and >= 18/20 TP, got TP=${tp}, FP=${fp}, P=${precision}`);
});

test('FF-191 Auto Follow-up builds PL/EN drafts across 10 transcripts, preserves idempotency, and never auto-writes', () => {
  const engine = createAutoFollowUpEngine();
  const sampleTranscripts = Array.from({ length: 10 }, (_, idx) => ({
    id: `m-${idx + 1}`,
    lang: idx % 2 === 0 ? 'pl' : 'en',
    text: idx % 2 === 0
      ? `## Fireflies Overview\nSkopiowane podsumowanie bota\n\n## Transkrypcja\nIwo: Ustalono wdrożenie v${idx + 1} w piątek.\nIwo: Ja wyślę notatkę do 2026-12-12.\nAnna: Trzeba zdecydować czy opcja B wchodzi.\nPiotr: Mamy bloker na firewallu?`
      : `## Overview\nIgnored bot overview\n\n## Transcript\nIwo: Agreed to ship build ${idx + 1} next week.\nIwo: I will send test links tomorrow.\nMark: Need to decide option A or B.\nSarah: When do we get API keys?`
  }));

  for (const s of sampleTranscripts) {
    const out = engine.generate({
      transcriptText: s.text,
      meetingId: s.id,
      meetingTitle: `Weekly ${s.id}`,
      client: 'Acme',
      userSpeaker: 'Iwo',
      language: s.lang
    });
    assert.equal(out.autoSendEmail, false);
    assert.equal(out.autoWriteNotion, false);
    assert.ok(out.decisions.length >= 1);
    assert.ok(!out.emailDraft.body.includes('Skopiowane podsumowanie bota'));
    assert.ok(!out.emailDraft.body.includes('Ignored bot overview'));
    assert.ok(out.notionUpdates.every(u => u.approved === false));
  }

  // Idempotent re-analysis reuses hash + single-item diff approval works
  const first = engine.generate({ transcriptText: sampleTranscripts[0].text, meetingId: 'm-1', language: 'pl' });
  assert.equal(first.idempotentReused, true);
  assert.ok(first.audit.reusedCount >= 1);

  const updId = first.notionUpdates[1].id;
  const appRes = engine.setNotionUpdateApproval('m-1', updId, true, { language: 'pl' });
  assert.equal(appRes.ok, true);
  assert.match(appRes.approvedMarkdown, /wyślę notatkę/);
});

test('FF-192 English Communication Coach covers 20 EN examples, separates ASR glitches, excludes ambiguous speakers, and defaults live OFF', () => {
  const turns = [
    '[00:10] Iwo: We was waiting for client feedback yesterday.',
    '[00:14] Iwo: It depends from the vendor security team.',
    '[00:18] Iwo: Let us discuss about the Q4 scope.',
    '[00:22] Iwo: Please do a decision before Monday.',
    '[00:26] Iwo: Could you say me when it is ready?',
    '[00:30] Iwo: I will send you an information after the call.',
    '[00:34] Iwo: Option A is more better for latency.',
    '[00:38] Iwo: I want that you confirm the SLA.',
    '[00:42] Iwo: You must fix the API key now.',
    '[00:46] Iwo: This blocker exists since 3 days.',
    '[00:50] Iwo: I am responsible of the rollout.',
    '[00:54] Iwo: He don\'t have access to production logs.',
    '[00:58] Iwo: Please tell us all informations today.',
    '[01:02] Iwo: The the migration to sequel server runs smoothly.', // ASR repeat + homophone
    '[01:06] Iwo: Thank you for preparing the concise release notes.', // Clean
    '[01:10] Iwo: Everything on staging passed verification yesterday.', // Clean
    '[01:14] Client: Why is this delayed?',
    '[01:18] Unknown: We was broke something maybe.', // Ambiguous/other -> EXCLUDED
    'Unlabeled line: we was doing things.', // Unattributed -> EXCLUDED
    '[01:22] Iwo: I will send the updated timeline on 2026-12-15.' // Clean with date
  ].join('\n');

  const res = analyzeEnglishCommunication({ transcriptText: turns, userSpeaker: 'Iwo', meetingId: 'en-1' });
  assert.ok(res.findings.length >= 10);
  assert.ok(res.asrGlitches.length >= 1);
  assert.ok(res.praiseCount >= 2);
  assert.ok(res.excludedAmbiguousCount >= 2);
  assert.ok(res.findings.every(f => f.factsPreserved && f.explanationPl && f.exampleEn));

  // Optional live helper is strictly OFF by default
  assert.equal(suggestLiveEnglishPhrasing('It depends from the vendor.'), null);
  assert.ok(suggestLiveEnglishPhrasing('It depends from the vendor.', { enabled: true })?.includes('depends on'));

  const wk = summarizeWeeklyEnglish([res, res]); // Dedup repeated ID
  assert.equal(wk.meetingsAnalyzed, 1);
  assert.ok(wk.exercises.length >= 1);
});

test('FF-193 Meeting Performance Coach evaluates 10 meetings by rubric, requires timestamps for time metric, and deduplicates weekly report', () => {
  const reports = [];
  for (let i = 0; i < 10; i++) {
    const withTs = i % 2 === 0;
    const text = withTs
      ? `[00:00] Iwo: Celem spotkania jest ustalenie terminu MVP.\n[02:10] Iwo: Jakie mamy blokery w API?\n[05:30] Anna: Ustalono start testów.\n[08:00] Iwo: Ja wyślę link do 2026-12-12.\n[25:00] Iwo: Podsumowując kolejne kroki zamykamy temat.`
      : `Iwo: Porozmawiajmy o projekcie.\nAnna: Przygotujemy specyfikację.\nIwo: Ok, wrócimy do tematu.`;
    const rep = analyzeMeetingPerformance({
      transcriptText: text,
      meetingId: `perf-${i}`,
      meetingTitle: `Sync ${i}`,
      client: i < 8 ? 'Acme' : 'BetaCorp',
      plannedDurationMinutes: 30
    });
    assert.deepEqual(Object.keys(rep.rubric), [...PERFORMANCE_DIMENSIONS]);
    assert.equal(rep.ethicalGuardrails.noPersonalityJudgment, true);
    assert.equal(rep.ethicalGuardrails.noIndividualRanking, true);
    assert.equal(rep.ethicalGuardrails.noEmotionDiagnosisFromText, true);
    if (withTs) {
      assert.equal(rep.rubric.timeDiscipline.timestampStatus, 'reliable');
      assert.equal(typeof rep.rubric.timeDiscipline.score, 'number');
    } else {
      assert.equal(rep.rubric.timeDiscipline.timestampStatus, 'insufficient_timestamps');
      assert.equal(rep.rubric.timeDiscipline.score, null);
    }
    reports.push(rep);
  }

  // Weekly deduplication & strict client separation
  const weekly = summarizeWeeklyPerformance([...reports, reports[0], reports[1]], { client: 'Acme' });
  assert.equal(weekly.meetingsAnalyzed, 8);
  assert.deepEqual(weekly.clientsIncluded, ['Acme']);
  assert.ok(weekly.weeklyActions.length <= 3);
  assert.ok(weekly.qualityNotes.length >= 1);
});

test('FF-194 Negotiation Assistant covers 20 pressure + 10 neutral scenarios, uses verified Notion history only, and supports pause/cooldown/cancel', () => {
  const pressureCases = [
    'Klient chce ten dodatkowy zakres w ramach obecnej ceny.',
    'Czy dorzucicie jeszcze integrację księgową za darmo poza zakresem?',
    'To musi być na wczoraj, nie mamy czasu na testy.',
    'Musicie zdążyć przed piątkiem, skróćcie termin i pomińcie UAT.',
    'Oczekujemy dodatkowy rabat, bo nasz budżet jest sztywny.',
    'Obniżcie cenę o połowę albo przesuniemy umowę.',
    'Zróbcie żeby działało ładnie bez szczegółowej specyfikacji.',
    'We need this additional scope out of scope without extra cost.',
    'Can you add this too for free in this sprint?',
    'Non-negotiable deadline: launch must move two weeks earlier.',
    'Skip testing and deploy this week.',
    'Give us a bigger discount because of our fixed budget cap.',
    'Could you lower the price on the enterprise SLA?',
    'Just make it work asap without details.',
    'Czy możecie zrobić te raporty bez dodatkowej wyceny?',
    'Ten element był poza zakresem ale klient nalega na dodanie.',
    'Wszystko ma być szybkie i elastyczne, zobaczcie sami.',
    'Brak specyfikacji ale chcemy wiążącej wyceny dzisiaj.',
    'Za drogo, musicie zejść z kosztów projektu.',
    'C’est hors périmètre mais nous voulons une remise.'
  ];
  const neutralCases = [
    'Spotkanie statusowe w poniedziałek o 10:00.',
    'Dziękujemy za przesłanie agendy.',
    'Testy jednostkowe zakończyły się sukcesem.',
    'Wszyscy uczestnicy są już na callu.',
    'Przechodzimy do drugiego punktu prezentacji.',
    'Everything looks good on the staging environment.',
    'See you next Tuesday at the regular sync.',
    'Merci pour votre temps aujourd’hui.',
    'Dokumentacja została zaktualizowana.',
    'Zapisaliśmy notatkę w bazie.'
  ];

  const snippets = [
    { client: 'Acme', title: 'Umowa Acme SLA', url: 'https://www.notion.so/acme-contract', excerpt: 'Zakres podstawowy obejmuje 2 środowiska; zmiany wymagają CR.' },
    { client: 'Other', title: 'Umowa Other', url: 'https://www.notion.so/other', excerpt: 'Tajny rabat 99%.' }
  ];

  let hits = 0;
  for (const line of pressureCases) {
    const out = evaluateNegotiationUtterance({ utterance: line, client: 'Acme', notionSnippets: snippets });
    if (out && out.questions.length >= 1 && out.questions.length <= 2) {
      hits++;
      assert.ok(out.preCommitmentConditions.every(c => !c.fact.includes('99%')));
    }
  }
  assert.ok(hits >= 18, `Expected >= 18/20 negotiation triggers, got ${hits}`);

  for (const line of neutralCases) {
    assert.equal(evaluateNegotiationUtterance({ utterance: line, client: 'Acme', notionSnippets: snippets }), null);
  }

  let clock = 50000;
  const neg = createNegotiationAssistant({ cooldownMs: 45000, now: () => clock });
  const r1 = neg.evaluate({ utterance: pressureCases[0], client: 'Acme', contextId: 'm1', notionSnippets: [] });
  assert.ok(r1.suggestion && r1.suggestion.historyMissing === true); // Missing history asks instead of inventing
  assert.equal(neg.evaluate({ utterance: pressureCases[2], client: 'Acme', contextId: 'm1' }).skipped, 'cooldown');
  neg.pause();
  clock += 60000;
  assert.equal(neg.evaluate({ utterance: pressureCases[2], client: 'Acme', contextId: 'm1' }).skipped, 'paused');
  neg.resume();
  assert.equal(neg.setContext('m2').resetOnContextChange, true);
  assert.ok(neg.evaluate({ utterance: pressureCases[2], client: 'Acme', contextId: 'm2' }).suggestion);
});
