/**
 * FF-060 (Stable Fireflies Meeting ID) & FF-070 (Fireflies UI Version & Selector Resilience)
 * comprehensive offline & protocol tests (no secrets, no live Fireflies/OpenAI calls).
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createMeetingIdentityResolver, extractExternalMeetingId } from '../capture/meeting-identity.mjs';
import { createDesktopRequests } from '../capture/desktop-requests.mjs';
import { workerEnvironment } from '../capture/desktop-reader.mjs';
import { DesktopSession } from '../live/desktop-session.mjs';
import { ManualHintService } from '../live/manual-hint-service.mjs';
import { segmentTranscriptTokens, validateDesktopCapture } from '../capture/windows-text-reader.mjs';

test('FF-060: preserves same meeting across progress & UIA RuntimeId churn, isolates across >=3 recordings, and detects external Fireflies IDs', () => {
  assert.equal(extractExternalMeetingId('https://app.fireflies.ai/view/01KB0X2G37H613M589M877N015'), '01KB0X2G37H613M589M877N015');
  assert.equal(extractExternalMeetingId('invalid / value'), '');

  const resolver = createMeetingIdentityResolver();
  let t = 1_700_000_000_000;

  // Recording #1: initial capture
  const m1a = resolver.resolve({
    sourceId: '42.100.1',
    text: 'Jan: Omówmy harmonogram wdrożenia CPA na piątek.\nAnia: Potwierdzam przygotowanie paczki testowej.',
    nowMs: t
  });
  assert.equal(m1a.changed, true);
  assert.equal(m1a.epoch, 1);
  assert.equal(m1a.stability, 'session_scoped');

  // Same recording #1 later, EVEN IF Chromium re-rendered Stop button RuntimeId (42.100.1 -> 42.100.9)
  // Overlap alone cannot prove continuity across UIA source changes.
  assert.equal(resolver.needsConfirmation({sourceId:'42.100.9', text:'Ania: Potwierdzam przygotowanie paczki testowej.', nowMs:t+20000}),true);
  const m1b = resolver.resolve({
    confirmedContinuation: true,
    sourceId: '42.100.9',
    text: 'Ania: Potwierdzam przygotowanie paczki testowej.\nKrzysiek: Testy Playwright startują w Azure DevOps.',
    nowMs: t + 20_000
  });
  assert.equal(m1b.changed, false);
  assert.equal(m1b.meetingId, m1a.meetingId);
  assert.equal(m1b.epoch, 1);

  // Recording #2: brand new meeting started -> must allocate distinct isolated meetingId & increment epoch
  const m2 = resolver.resolve({
    sourceId: '42.200.1',
    text: 'Marcin: Zaczynamy przegląd architektury portalu francuskiego.\nClaire: SLA pozostaje na poziomie 99.9%.',
    nowMs: t + 120_000
  });
  assert.equal(m2.changed, true);
  assert.equal(m2.epoch, 2);
  assert.notEqual(m2.meetingId, m1a.meetingId);

  // Recording #3: even with same Stop RuntimeId reused after meeting swap, zero content overlap forces safe switch
  const m3 = resolver.resolve({
    sourceId: '42.200.1',
    text: 'Karol: Rozmawiamy o nowym kontrakcie logistycznym na styczeń.\nZofia: Budżet roczny wymaga akceptacji zarządu.',
    nowMs: t + 300_000
  });
  assert.equal(m3.changed, true);
  assert.equal(m3.epoch, 3);
  assert.notEqual(m3.meetingId, m2.meetingId);
  assert.notEqual(m3.meetingId, m1a.meetingId);

  // Confirmed external Fireflies view ID (when/if exposed) promotes stability to confirmed_cloud_id
  const m4 = resolver.resolve({
    sourceId: '42.300.1',
    externalMeetingId: 'https://app.fireflies.ai/view/01TESTCLOUDMEETINGID999999',
    text: 'Dowolny tekst spotkania z potwierdzonym URL.',
    nowMs: t + 400_000
  });
  assert.equal(m4.changed, true);
  assert.equal(m4.stability, 'confirmed_cloud_id');
  assert.equal(m4.meetingId, 'ff-01TESTCLOUDMEETINGID999999');

  resolver.reset();
  assert.equal(resolver.current(), null);
});

test('FF-060 / DesktopRequests + DesktopSession + BudgetGuard isolate distinct recordings & strip NOTION_API_KEY from worker env', async () => {
  const sanitized = workerEnvironment({
    PATH: 'C:\\Windows',
    OPENAI_API_KEY: 'sk-test-1234',
    FIREFLIES_API_KEY: 'ff-secret',
    NOTION_API_KEY: 'ntn_secret_should_not_leak',
    FF_LIVE_BUDGET_FILE: 'C:\\budget.json'
  });
  assert.equal(sanitized.NOTION_API_KEY, undefined);
  assert.equal(sanitized.OPENAI_API_KEY, undefined);
  assert.equal(sanitized.FIREFLIES_API_KEY, undefined);
  assert.equal(sanitized.PATH, 'C:\\Windows');

  const session = new DesktopSession();
  const seenMeetings = [];
  const events = [];
  let capTurn = 0;

  const reader = {
    async capture() {
      capTurn++;
      if (capTurn === 1) {
        return { ok: true, sourceId: '50.1.1', capturedAt: 1000, text: 'Piotr: Temat pierwszego spotkania budżetowego.' };
      }
      return { ok: true, sourceId: '50.2.1', capturedAt: 2000, text: 'Ewa: Zupełnie inne drugie spotkanie o umowie.' };
    },
    stop() {}
  };

  const service = new ManualHintService({
    session,
    enabled: true,
    cooldownMs: 0,
    generate: async ({ meetingId }) => {
      seenMeetings.push(meetingId);
      return `Podpowiedź dla ${meetingId}`;
    }
  });
  // Capture resolved meetingId from session snapshots via budgetGuard hook cleanly
  const reservedMeetingIds = [];
  const guardedService = new ManualHintService({
    session,
    enabled: true,
    cooldownMs: 0,
    budgetGuard: {
      reserve({ meetingId }) { reservedMeetingIds.push(meetingId); return { ok: true, reservationId: 'r1' }; },
      settle() { return true; }
    },
    generate: async () => 'Podpowiedź OK.'
  });

  const desktop = createDesktopRequests({
    reader,
    session,
    service: guardedService,
    emit: ev => events.push(ev),
    now: () => 5000
  });

  await desktop.run('answer-short', '1'.repeat(32), { fast: true });
  await desktop.run('answer-short', '2'.repeat(32), { fast: true });
  void service;
  void seenMeetings;

  assert.equal(reservedMeetingIds.length, 2);
  assert.notEqual(reservedMeetingIds[0], reservedMeetingIds[1], 'Distinct Fireflies recordings must use distinct budget buckets');
  const readyEvs = events.filter(e => e.type === 'hint.ready');
  assert.equal(readyEvs.length, 2);
  assert.equal(readyEvs[0].meeting.epoch, 1);
  assert.equal(readyEvs[1].meeting.epoch, 2);
  assert.equal(readyEvs[1].meeting.changed, true);
});

test('FF-070: JS transcript token & row validator supports Fireflies 2.0.9 / 2.0.10 / 2.0.11 layouts and fails closed on UI drift', () => {
  // 2.0.9 V1 Image + Text rows
  const v209 = validateDesktopCapture({
    ok: true,
    sourceId: '9.1.1',
    rows: [['Krzysiek', '0:12', 'Uruchamiamy serię testową na preprodukcji CPA.']]
  });
  assert.equal(v209.ok, true);
  assert.match(v209.text, /preprodukcji CPA/);

  // 2.0.10 V2 split avatar + speaker + middle dot + timestamp
  const v2010 = validateDesktopCapture({
    ok: true,
    sourceId: '10.1.1',
    tokens: ['A', 'Ania', '·', '0:24', 'Sprawdzimy integrację oraz schowek po zwinięciu.']
  });
  assert.equal(v2010.ok, true);
  assert.match(v2010.text, /schowek po zwinięciu/);

  // 2.0.11 V2 combined header "Speaker · 1:05"
  const v2011 = validateDesktopCapture({
    ok: true,
    sourceId: '11.1.1',
    tokens: ['I', 'Iwo · 1:05', 'Potwierdzamy odporność selektorów UIA w 2.0.11.']
  });
  assert.equal(v2011.ok, true);
  assert.match(v2011.text, /selektorów UIA/);

  // Simulated Fireflies UI breaking change (missing timestamps / altered DOM labels) -> must fail closed!
  assert.equal(segmentTranscriptTokens(['Nieznany przycisk', 'Nowy element UI bez znacznika czasu']), null);
  const broken = validateDesktopCapture({
    ok: true,
    sourceId: '12.0.0',
    tokens: ['Copy', 'Transcript', 'Zupełnie zmieniony layout 2.1.0']
  });
  assert.equal(broken.ok, false);
  assert.equal(broken.code, 'source_unconfirmed');
});

test('FF-060 / FF-196: bridges Fireflies 2.1.2 same-WebContentsView AX node churn on short meetings while blocking cross-client greetings', () => {
  const t0 = 1_700_000_000_000;

  // Case 1: 2-line short meeting where Fireflies 2.1.2 reparented live_window on blur (only trailing AX node ID changed)
  const r2 = createMeetingIdentityResolver();
  const m1 = r2.resolve({
    sourceId: '42.461720.4.14.1.4476',
    text: 'Dzień dobry wszystkim.\nUstalono kod projektu ALFA731 na czwartek.',
    nowMs: t0
  });
  // Exact same 2 lines on Click #2 (7s later, new AX node ID .4899) -> auto-continues without boundary modal
  assert.equal(r2.needsConfirmation({
    sourceId: '42.461720.4.14.1.4899',
    text: 'Dzień dobry wszystkim.\nUstalono kod projektu ALFA731 na czwartek.\nSprawdzamy status wdrożenia.',
    nowMs: t0 + 7000
  }), false);
  // Different meeting sharing only the 1-line greeting (ALFA731 gone) -> MUST ask boundary modal (FF-196!)
  assert.equal(r2.needsConfirmation({
    sourceId: '42.461720.4.14.1.5100',
    text: 'Dzień dobry wszystkim.\nJaki jest termin projektu Beta?',
    nowMs: t0 + 7000
  }), true);
  // Different Chromium WebContentsView (different HWND 999999) with only 2 lines -> MUST still require >=3 lines
  assert.equal(r2.needsConfirmation({
    sourceId: '42.999999.4.14.1.4899',
    text: 'Dzień dobry wszystkim.\nUstalono kod projektu ALFA731 na czwartek.',
    nowMs: t0 + 7000
  }), true);
  const m1Cont = r2.resolve({
    sourceId: '42.461720.4.14.1.4899',
    text: 'Dzień dobry wszystkim.\nUstalono kod projektu ALFA731 na czwartek.',
    nowMs: t0 + 7000
  });
  assert.equal(m1Cont.changed, false);
  assert.equal(m1Cont.meetingId, m1.meetingId);

  // Case 2: 1-line short meeting repeated on Click #2 (e.g. Podsumuj -> Odpowiedz krótko 7s later)
  const r1 = createMeetingIdentityResolver();
  r1.resolve({
    sourceId: '42.461720.4.14.1.4476',
    text: 'Dzień dobry wszystkim.',
    nowMs: t0
  });
  // Exact same 1-line transcript within 3 min -> auto-continues
  assert.equal(r1.needsConfirmation({
    sourceId: '42.461720.4.14.1.4899',
    text: 'Dzień dobry wszystkim.',
    nowMs: t0 + 7000
  }), false);
  // Short generic greeting (<30 chars) followed by a brand new 2nd line -> MUST still ask boundary modal (FF-196!)
  assert.equal(r1.needsConfirmation({
    sourceId: '42.461720.4.14.1.4899',
    text: 'Dzień dobry wszystkim.\nUstalono kod projektu BETA999.',
    nowMs: t0 + 7000
  }), true);
  // Gap > 3 min on 1-line transcript -> MUST ask boundary modal
  assert.equal(r1.needsConfirmation({
    sourceId: '42.461720.4.14.1.4899',
    text: 'Dzień dobry wszystkim.',
    nowMs: t0 + 200_000
  }), true);

  // Case 3: 1 substantive utterance (>=30 chars) growing to 2 utterances within 3 min
  const r1Long = createMeetingIdentityResolver();
  r1Long.resolve({
    sourceId: '42.461720.4.14.1.4476',
    text: 'Omówmy szczegółowy harmonogram migracji serwerów bazodanowych.',
    nowMs: t0
  });
  assert.equal(r1Long.needsConfirmation({
    sourceId: '42.461720.4.14.1.4899',
    text: 'Omówmy szczegółowy harmonogram migracji serwerów bazodanowych.\nTermin testów to piątek.',
    nowMs: t0 + 10_000
  }), false);
});

test('Panel remount: exact long utterances survive joining and splitting, with bounded trust', () => {
  const a='Project Delta has a delivery milestone on Friday';
  const b='The acceptance owner will verify invoice number 78201';
  const sourceId='42.52.4.13.1.201';
  const next={sourceId:'42.52.4.13.1.202',nowMs:32000};
  const r=createMeetingIdentityResolver();
  const id=r.resolve({sourceId,text:a+'\n'+b,nowMs:1000}).meetingId;
  assert.equal(r.needsConfirmation({...next,text:a+' '+b}),false);
  assert.equal(r.needsConfirmation({...next,text:a+' '+b+' changed'}),true);
  assert.equal(r.needsConfirmation({...next,text:a+' '+b,nowMs:210000}),true);
  assert.equal(r.needsConfirmation({...next,text:a+' '+b,sourceId:'other'}),true);
  assert.equal(r.resolve({...next,text:a+' '+b}).meetingId,id);
  assert.equal(r.resolve({sourceId,text:a+'\n'+b,nowMs:35000}).meetingId,id);
  assert.equal(r.boundaryReason({...next,nowMs:36000,text:'Different client project'}),'insufficient_overlap');
  r.resolve({...next,nowMs:37000,text:a+'\n'+b,externalMeetingId:'client_123'});
  assert.equal(r.boundaryReason({...next,nowMs:38000,text:a+' '+b}),'lost_external_id');
  r.reset();
  assert.equal(r.current(),null);
});

test("P0: common introduction cannot bridge 100 client changes",()=>{
  const r=createMeetingIdentityResolver();
  const intro=["Good morning everyone welcome to our weekly review","Today we will review the outstanding support tickets"];
  let id;
  for(let i=0;i<=100;i++){
    const input={sourceId:"42.123",text:intro.join(i%3?" ":"\n")+"\nClient "+i+" invoice data",nowMs:i*60000};
    if(i)assert.equal(r.needsConfirmation(input),true);
    const next=r.resolve(input);assert.notEqual(next.meetingId,id);id=next.meetingId;
  }
});
