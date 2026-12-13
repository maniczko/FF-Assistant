/**
 * FF-106/107: opt-in live Fireflies → human-triggered OpenAI → short JSON hint.
 * NO automatic hints, speech, local persistence or background service.
 * JSONL stdin commands: hint [commandId], ack-gap, status, cancel, stop.
 * Desktop previews travel only through the local UI pipe.
 */
import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TranscriptBuffer } from '../modules/live-copilot/src/transcript-buffer.js';
import { RealtimeSession } from '../modules/live-copilot/src/realtime-session.js';
import { DesktopSession } from './live/desktop-session.mjs';
import { loadCommandsFromFile } from './live/commands.mjs';
import { createOpenAIHintGenerator } from './live/openai-hint-client.mjs';
import { createDeltaEmitter, ManualHintService } from './live/manual-hint-service.mjs';
import { createHeartbeatReporter } from './live/heartbeat.mjs';
import {readLiveBudgetConfig,LiveBudgetGuard} from './live/budget-guard.mjs';
import {HintFreshnessTracker} from './live/hint-freshness.mjs';
import {join} from 'node:path';
import {createWindowsTextReader} from './capture/windows-text-reader.mjs';
import {createDesktopReader} from './capture/desktop-reader.mjs';
import {createDesktopRequests} from './capture/desktop-requests.mjs';
import {buildEmotionRequestPayload,validateAndNormalizeEmotionResult} from './emotion/emotion-analyzer.mjs';
import {createNotionService} from './notion/notion-service.mjs';
import {acceptsTechnicalCommand} from './live/technical-profile.mjs';
import {createMeetingMemory} from './live/meeting-memory.mjs';
import {commitNotionWrite, inspectNotionWriteTarget} from './notion/notion-writer.mjs';

const argv = new Set(process.argv.slice(2));
const valid = new Set(['--demo', '--demo-openai', '--live', '--desktop', '--desktop-demo', '--consent', '--send-to-openai']);
const modeDemo = argv.has('--demo');
const modeLive = argv.has('--live');
const modeDemoOpenAI = argv.has('--demo-openai');
const modeDesktopDemo = argv.has('--desktop-demo');
const modeDesktop = argv.has('--desktop') || modeDesktopDemo;
function fail(message) { process.stderr.write(message+'\n'); process.exit(2); }
if ([...argv].some(x => !valid.has(x)) || [modeDemo,modeLive,modeDemoOpenAI,modeDesktop].filter(Boolean).length !== 1 ||
   (argv.has('--desktop') && modeDesktopDemo) ||
   ((modeDemo || modeDesktopDemo) && (argv.has('--consent') || argv.has('--send-to-openai')))) {
  fail('Use --demo OR --live --consent --send-to-openai. No automatic recording.');
}
if ((modeLive || modeDemoOpenAI || (modeDesktop && !modeDesktopDemo)) && (!argv.has('--consent') || !argv.has('--send-to-openai'))) {
  fail('Live requires BOTH --consent and --send-to-openai.');
}

function emit(message) { process.stdout.write(JSON.stringify(message)+'\n'); }
let session;
let generate;
let socket;
let budgetGuard=null;
let commandRegistry = loadCommandsFromFile(process.env.FF_COMMANDS_FILE);
const resolveEnvReasoningEffort = () => {
  const raw = process.env.FF_OPENAI_REASONING_EFFORT?.trim().toLowerCase();
  if (!raw || raw === 'auto' || raw === 'off') return undefined;
  return raw === 'omit' ? 'off' : raw;
};
const envReasoningEffort = resolveEnvReasoningEffort();
const freshness=new HintFreshnessTracker();
if (modeDesktopDemo) {
  session = new DesktopSession();
  const demoMap = {
    'answer-short': 'Potwierdźmy właściciela i harmonogram testowego wdrożenia.',
    'ask-risk': 'Które zależności mogą opóźnić testowe wdrożenie?',
    'next-step': 'Ustalmy, kto potwierdzi termin testowego wdrożenia.',
    'summarize': {
      text: '• Testowe wdrożenie jest przygotowane do kolejnego etapu.\n• Otwarte pytanie dotyczy dokładnych następnych kroków i właścicieli.\n• Kolejny krok: potwierdzić harmonogram i listę ryzyk.',
      fullText: '## Podsumowanie fragmentu rozmowy\n\n- **Status:** Testowe wdrożenie jest przygotowane do kolejnego etapu.\n- **Otwarte pytanie:** Jakie są dokładne następne kroki oraz odpowiedzialni?\n\n| Obszar | Stan | Działanie |\n| --- | --- | --- |\n| Wdrożenie testowe | Gotowe | Potwierdzić harmonogram |\n| Ryzyka | Do przeglądu | Uzgodnić listę i właścicieli |\n\n> Kolejny krok: potwierdzić harmonogram oraz właściciela zadania.'
    },
    'translate-fr': 'Le déploiement de test est prêt.\nQuelles sont les prochaines étapes ?',
    'assess-risk': {
      text: '• Brak wskazanego właściciela kolejnego kroku.\n• Brak potwierdzonego terminu i zależności przed produkcją.\n• Pytanie zabezpieczające: kto i do kiedy zatwierdzi gotowość?',
      fullText: '## Ocena ryzyka\n\n1. **Brak właściciela** kolejnego kroku.\n2. **Brak terminu** i potwierdzonych zależności przed produkcją.\n\n> Pytanie zabezpieczające: kto i do kiedy zatwierdzi gotowość?'
    }
  };
  generate = async ({commandId, command}) => demoMap[commandId] ?? `[Demo: ${command?.title || commandId}] Przetworzono testowy fragment rozmowy.`;
} else if (modeDesktop) {
  const openaiKey = process.env.OPENAI_API_KEY?.trim();
  if (!openaiKey) fail('Missing OPENAI_API_KEY (not printed).');
  // Every paid desktop request needs a fresh official price list and a persisted cost limit.
  if (!process.env.FF_LIVE_BUDGET_FILE?.trim()) fail('Desktop live requires FF_LIVE_BUDGET_FILE with official USD pricing. No API call performed.');
  try {
    const config = readLiveBudgetConfig(process.env.FF_LIVE_BUDGET_FILE.trim());
    if (config.pricing.modelId !== (process.env.FF_OPENAI_MODEL || 'gpt-5.4-mini')) fail('Budget model differs from configured OpenAI model.');
    const ledgerPath = process.env.FF_LIVE_LEDGER_PATH || join(process.env.LOCALAPPDATA || process.env.HOME || '.', 'FfAssistant-P0', 'ledger.json');
    budgetGuard = new LiveBudgetGuard({ config, ledgerPath });
  } catch { fail('Invalid configured desktop budget.'); }
  session = new DesktopSession();
  generate = createOpenAIHintGenerator({
    apiKey:openaiKey, model:process.env.FF_OPENAI_MODEL || 'gpt-5.4-mini', timeoutMs:20000, returnUsage:true, commandRegistry, maxOutputTokensCap: budgetGuard?.maxOutputTokens, dualOutput:true,
    reasoningEffort: envReasoningEffort
  });
} else if (modeDemo || modeDemoOpenAI) {
  const root=dirname(fileURLToPath(import.meta.url));
  const fixture=JSON.parse(readFileSync(resolve(root,'../modules/live-copilot/fixtures/demo-events.json'),'utf8'));
  const buffer=new TranscriptBuffer({meetingId:fixture[0].transcript_id});
  for(const event of fixture) buffer.ingest(event);
  session={
    get status(){return 'connected';},
    get gapDetected(){return false;},
    safeSnapshot:(opts)=>({ok:true,snapshot:buffer.snapshot(opts)}),
    acknowledgeGap:()=>false,
    stop:()=>buffer.reset(),
  };
  const responses = Object.freeze({
    'answer-short': 'Możemy to rozważyć, ale najpierw potwierdźmy wpływ na zakres i termin.',
    'ask-risk': 'Dopytaj o wpływ zmiany terminu na koszty i dostępność zespołu.',
    'next-step': 'Ustal, kto potwierdzi nowy termin i kiedy przekaże odpowiedź.',
    'summarize': '• Rozmowa dotyczy możliwości przesunięcia terminu i jego wpływu na zakres.\n• Do potwierdzenia pozostają dostępność zespołu oraz koszty.',
    'translate-fr': 'Nous pouvons l’envisager, mais confirmons d’abord l’impact sur le périmètre et le calendrier.',
    'assess-risk': '• Ryzyko poślizgu przy niepotwierdzonym zakresie.\n• Brak deklaracji wpływu na koszty i zasoby.\n• Dopytaj: jaki jest twardy termin i kto akceptuje zmianę?'
  });
  if (modeDemo) generate=async ({commandId, command}) => responses[commandId] ?? `[Demo: ${command?.title || commandId}] Przykładowa odpowiedź testowa.`;
  else {
    const openaiKey=process.env.OPENAI_API_KEY?.trim();
    if (!openaiKey) fail('Missing OPENAI_API_KEY (not printed).');
    try {
      const budgetConfig=readLiveBudgetConfig(process.env.FF_LIVE_BUDGET_FILE?.trim());
      if (budgetConfig.pricing.modelId !== (process.env.FF_OPENAI_MODEL || 'gpt-5.4-mini')) fail('Budget model differs from configured OpenAI model.');
      const ledgerPath=process.env.FF_LIVE_LEDGER_PATH || join(process.env.LOCALAPPDATA || process.env.HOME || '.', 'FfAssistant-Preview', 'Budzet', 'live-ledger.json');
      budgetGuard=new LiveBudgetGuard({config:budgetConfig,ledgerPath});
    } catch {fail('Live cost guard requires a fresh local FF_LIVE_BUDGET_FILE with official USD pricing. No API call performed.');}
    generate=createOpenAIHintGenerator({apiKey:openaiKey,model:process.env.FF_OPENAI_MODEL || 'gpt-5.4-mini',timeoutMs:20000,returnUsage:true,commandRegistry,maxOutputTokensCap: budgetGuard?.maxOutputTokens,dualOutput:true,reasoningEffort:envReasoningEffort});
  }
} else {
  const key=process.env.FIREFLIES_API_KEY?.trim();
  const meetingId=process.env.FIREFLIES_TRANSCRIPT_ID?.trim();
  const openaiKey=process.env.OPENAI_API_KEY?.trim();
  if (!key || !meetingId || !openaiKey) fail('Missing FIREFLIES_API_KEY, FIREFLIES_TRANSCRIPT_ID or OPENAI_API_KEY (not printed).');
  // Explicit pricing and persisted budget are required for every paid request.
  // No live connection starts if the guard cannot load a fresh price list.
  try {
    const budgetConfigPath=process.env.FF_LIVE_BUDGET_FILE?.trim();
    const budgetConfig=readLiveBudgetConfig(budgetConfigPath);
    if (budgetConfig.pricing.modelId !== (process.env.FF_OPENAI_MODEL || 'gpt-5.4-mini')) fail('Budget model differs from configured OpenAI model.');
    const ledgerPath=process.env.FF_LIVE_LEDGER_PATH || join(process.env.LOCALAPPDATA || process.env.HOME || '.', 'FfAssistant-Preview', 'Budzet', 'live-ledger.json');
    budgetGuard=new LiveBudgetGuard({config:budgetConfig,ledgerPath});
  } catch {fail('Live cost guard requires a fresh local FF_LIVE_BUDGET_FILE with official USD pricing. No API call performed.');}
  let io;
  try { ({io}=await import('socket.io-client')); }
  catch { fail('Install socket.io-client in modules/live-copilot with npm install.'); }
  socket=io('wss://api.fireflies.ai', {
    path:'/ws/realtime',
    auth:{token:`Bearer ${key}`, transcriptId:meetingId},
    autoConnect:false, reconnection:false, timeout:10000, forceNew:true
  });
  session=new RealtimeSession({
    meetingId, socket,
    onStatus: ({status,reasonCode,gapDetected})=>{
      const invalidation=freshness.invalidateOnStatus(status);
      if(invalidation)emit(invalidation);
      emit({type:'session.status',status,reasonCode,gapDetected});
    },
    onEvent: ({kind,reasonCode,eventNumber,chunks})=>{
      const invalidation=freshness.invalidateOnEvent(kind);
      if(invalidation)emit(invalidation);
      emit({type:'transcript.meta',kind,reasonCode:reasonCode??null,eventNumber,chunks:chunks??null});
    }
  });
  generate=createOpenAIHintGenerator({apiKey:openaiKey,model:process.env.FF_OPENAI_MODEL || 'gpt-5.4-mini',timeoutMs:20000,returnUsage:true,commandRegistry,maxOutputTokensCap: budgetGuard?.maxOutputTokens,dualOutput:true,reasoningEffort:envReasoningEffort});
}
const technical = modeDesktop && !modeDesktopDemo && process.env.FF_P0_TECHNICAL === '1';
let notionService = null;
let runtimeNotionToken = (technical || modeDesktopDemo) ? '' : (process.env.NOTION_API_KEY?.trim() || '');
if (modeDesktop && !technical) {
  notionService = createNotionService({
    token: runtimeNotionToken,
    configPath: process.env.FF_NOTION_CONFIG_FILE?.trim() || '',
    demo: modeDesktopDemo,
    budgetGuard
  });
}
if (modeDesktopDemo && typeof generate === 'function') {
  const baseDemoGenerate = generate;
  generate = async ({ commandId, command, context, notionContext, followUpContext, wrapUpMode }) => {
    if (wrapUpMode) {
      const instr = String(command?.instruction || '');
      const isEn = /\b(angielsk|english|translate\s+to\s+en|\bEN\b)\b/i.test(instr);
      const isShort = /\b(skróć|krócej|short|concise|zwięz)\b/i.test(instr);
      if (isEn) {
        const title = 'Meeting Summary & Next Steps';
        const summaryMarkdown = '## Key Decisions\\n- **Stage readiness:** Test rollout is ready for the next milestone.\\n- **Open items:** Confirm final schedule, dependencies, and owners.\\n- **Decision:** Review blockers and dates prior to production cutover.';
        const actionItemsMarkdown = '| Owner | Task | Due Date |\\n| --- | --- | --- |\\n| PM / Service Mgr | Confirm rollout schedule and owners | TBD |\\n| Tech Team | Verify dependencies and production risks | TBD |';
        const emailDraftMarkdown = `Subject: Meeting Summary — ${title}\\n\\nHi team,\\n\\nHere is a quick recap of today's call:\\n\\n- Test rollout is ready for the next stage.\\n- Final timeline, dependencies, and risk checklist remain to be confirmed.\\n\\nBest regards`;
        const notionBodyMarkdown = `## ${title}\\n\\n${summaryMarkdown}\\n\\n### Action Items\\n${actionItemsMarkdown}`;
        return { title, summaryMarkdown, actionItemsMarkdown, emailDraftMarkdown, notionBodyMarkdown, text: summaryMarkdown.slice(0, 320), fullText: notionBodyMarkdown };
      }
      if (isShort) {
        const title = 'Krótkie podsumowanie spotkania';
        const summaryMarkdown = '- **Gotowość:** Wdrożenie testowe gotowe do kolejnego etapu.\\n- **Do potwierdzenia:** Finalny harmonogram, właściciele zadań i przegląd ryzyk.';
        const actionItemsMarkdown = '| Właściciel | Zadanie | Termin |\\n| --- | --- | --- |\\n| PM / Service Mgr | Potwierdzić harmonogram i właścicieli | do ustalenia |';
        const emailDraftMarkdown = `Temat: Krótkie podsumowanie — ${title}\\n\\nCześć,\\n\\nPodsumowanie w 2 punktach:\\n1. Wdrożenie gotowe — potwierdzamy harmonogram i właścicieli.\\n2. Przed produkcją domykamy przegląd ryzyk.\\n\\nPozdrawiam`;
        const notionBodyMarkdown = `## ${title}\\n\\n${summaryMarkdown}\\n\\n### Action Items\\n${actionItemsMarkdown}`;
        return { title, summaryMarkdown, actionItemsMarkdown, emailDraftMarkdown, notionBodyMarkdown, text: summaryMarkdown.slice(0, 320), fullText: notionBodyMarkdown };
      }
    }
    if (wrapUpMode) {
      const title = 'Status testowego wdrożenia i kolejne kroki';
      const summaryMarkdown = '## Główne ustalenia\n- **Gotowość etapu:** Testowe wdrożenie jest przygotowane do kolejnego kroku.\n- **Otwarte punkty:** Należy potwierdzić ostateczny harmonogram, zależności oraz właścicieli zadań.\n- **Decyzja robocza:** Przegląd ryzyk i terminów przed przejściem na produkcję.';
      const actionItemsMarkdown = '| Właściciel | Zadanie | Termin |\n| --- | --- | --- |\n| PM / Service Mgr | Potwierdzić harmonogram wdrożenia i właścicieli | do ustalenia |\n| Zespół techniczny | Zweryfikować zależności i listę ryzyk przed produkcją | do ustalenia |';
      const emailDraftMarkdown = `Temat: Podsumowanie ustaleń — ${title}\n\nCześć,\n\nPoniżej krótkie podsumowanie z dzisiejszej rozmowy:\n\n- Testowe wdrożenie jest gotowe do przejścia w kolejny etap.\n- Do potwierdzenia pozostają finalny harmonogram, zależności oraz lista ryzyk.\n\n**Kolejne kroki:**\n1. Potwierdzenie terminu i właściciela wdrożenia.\n2. Zamknięcie listy ryzyk przed uruchomieniem produkcyjnym.\n\nPozdrawiam`;
      const notionBodyMarkdown = `## ${title}\n\n${summaryMarkdown}\n\n### Action Items\n${actionItemsMarkdown}`;
      return {
        title,
        summaryMarkdown,
        actionItemsMarkdown,
        emailDraftMarkdown,
        notionBodyMarkdown,
        text: summaryMarkdown.slice(0, 320),
        fullText: notionBodyMarkdown
      };
    }
    if (followUpContext) {
      const instr = String(command?.instruction || 'Doprecyzuj odpowiedź').trim();
      const prev = String(followUpContext.previousAnswer || '').replace(/\s+/g, ' ').trim().slice(0, 140);
      const fullText = `## Kontynuacja (follow-up)\n\n- **Polecenie:** ${instr}\n- **Na bazie poprzedniej odpowiedzi:** ${prev}${prev.length >= 140 ? '…' : ''}\n- **Skorygowana propozycja:** Ustalmy jednoznacznie właściciela, termin potwierdzenia i kryteria odbioru bez dodatkowych zobowiązań poza zakresem.`;
      return {
        text: `Follow-up (${instr.slice(0, 50)}): Ustalmy właściciela, termin i kryteria odbioru zgodnie z poprzednią odpowiedzią.`,
        fullText
      };
    }
    if (command?.useNotion && notionContext) {
      if (notionContext.snippets?.length) {
        const s0 = notionContext.snippets[0];
        const shortTxt = `[N1] ${s0.title} (${s0.meetingDate}): ${s0.excerpt.slice(0, 140)}`;
        const refs = notionContext.snippets.map((s, idx) => `- **[N${idx + 1}] ${s.title}** (${s.meetingDate}, \`${s.evidenceKind}\`): ${s.excerpt}\n  Źródło: [Otwórz w Notion](${s.url})`).join('\n');
        const conflictWarn = notionContext.conflicts?.length
          ? `\n\n> **Uwaga — konflikt między notatkami Notion:** ${notionContext.conflicts.map(c => `${c.newer.title} (${c.newer.meetingDate}) vs ${c.older.title} (${c.older.meetingDate}) [${c.reason}]`).join('; ')}`
          : '';
        return {
          text: shortTxt.slice(0, 320),
          fullText: `## Podpowiedź z kontekstem Notion (${notionContext.resolvedClient || 'dozwolone źródło'})\n\n- **Tryb:** ${notionContext.notionOnly ? 'zapytanie o bazę Notion (poza transkrypcją)' : 'rozmowa + notatki Notion'}.\n\n### Źródła Notion\n${refs}${conflictWarn}`
        };
      }
      return {
        text: 'Brak danych w dozwolonych notatkach Notion dla tego kontekstu.',
        fullText: '## Kontekst Notion\n\nBrak potwierdzenia w dozwolonych notatkach Notion dla bieżącego fragmentu rozmowy.'
      };
    }
    if (typeof context === 'string' && !context.includes('Testowe wdrożenie jest gotowe.') && commandId === 'summarize') {
      const firstLine = context.trim().split(/\r?\n/)[0].slice(0, 140);
      return {
        text: `• Przeanalizowano zaznaczony tekst: ${firstLine}`,
        fullText: `## Analiza tekstu zewnętrznego\n\n- **Źródło:** Schowek / zaznaczenie\n- **Główny punkt:** ${firstLine}\n- **Następny krok:** Potwierdzić odpowiedź i ewentualne zobowiązania.`
      };
    }
    return baseDemoGenerate({ commandId, command });
  };
}
const meetingMemory = modeDesktop ? createMeetingMemory() : null;
const service=new ManualHintService({session,generate,enabled:true,maxRequests:modeDemoOpenAI?1:(modeDesktop?60:20),cooldownMs:modeDesktop?1200:8000,rerunCooldownMs:modeDesktop?250:undefined,origin:modeDemo||modeDesktopDemo?'synthetic-fixture-only':'openai-manual',budgetGuard,commandRegistry,notionService});
const desktop = modeDesktop ? createDesktopRequests({session,service,emit,demo:modeDesktopDemo,confirmBoundaries:!modeDesktopDemo,commandRegistry,notionService,meetingMemory,
  prewarmAi: !technical && modeDesktop && !modeDesktopDemo ? (() => generate?.prewarm?.()) : null,
  reader:modeDesktopDemo ? {
    capture:async()=>({ok:true,sourceId:'desktop-demo',text:'Testowe wdrożenie jest gotowe.\nJakie są następne kroki?'}),
    stop() {}
  } : !technical && process.env.FF_CAPTURE_ENGINE === 'p08-clipboard' ? createWindowsTextReader() : createDesktopReader()}) : null;
if (modeDesktop && !modeDesktopDemo && desktop?.warmUp) desktop.warmUp();
let prewarmTimer = null;
if (!technical && modeDesktop && !modeDesktopDemo && generate?.prewarm) {
  generate.prewarm();
  prewarmTimer = setInterval(() => {
    if (!ended) generate.prewarm();
  }, 40000);
  prewarmTimer.unref?.();
}
const heartbeat=createHeartbeatReporter({emit,getStatus:()=>session.status});
let ended=false;
async function runEmotionAnalysis({ optIn = false, operationId = null, mode = 'analyze' } = {}) {
  if (optIn !== true) {
    emit({ type: 'hint.error', code: 'emotion_opt_in_required', jobId: null });
    return;
  }
  const snap = session.safeSnapshot({ windowSeconds: 60, maxChars: 12000 });
  let sourceText = snap.ok && snap.snapshot?.text ? snap.snapshot.text : '';
  if (!sourceText.trim() && modeDesktopDemo) {
    sourceText = 'Testowe wdrożenie jest gotowe.\nJakie są następne kroki?';
  }
  if (!sourceText.trim()) {
    emit({ type: 'hint.error', code: 'empty_context', jobId: null });
    return;
  }
  const built = buildEmotionRequestPayload(sourceText, mode);
  if (!built.ok) {
    emit({ type: 'hint.error', code: built.code, jobId: null });
    return;
  }
  const origin = (modeDemo || modeDesktopDemo) ? 'synthetic-fixture-only' : 'openai-manual';
  let rawModelOutput;
  if (modeDemo || modeDesktopDemo) {
    const firstQuote = sourceText.split(/\r?\n/).map(s => s.trim()).find(Boolean) || sourceText.trim().slice(0, 80);
    rawModelOutput = {
      tone: ['rzeczowy', 'ostrożny'],
      valence: 'neutralny',
      intensity: 'niska',
      uncertainty: firstQuote.length < 40 ? 'wysoka' : 'średnia',
      evidence: [{ quote: firstQuote, observation: 'Bezpośredni komunikat z analizowanego fragmentu.' }],
      communicationRisks: ['Brak potwierdzonego terminu i właściciela działań'],
      rewrite: 'Ustalmy konkretny zakres, termin i osobę odpowiedzialną za kolejny krok.',
      coaching: ['Dopytaj o konkretne kryterium gotowości']
    };
  } else {
    const openaiKey = process.env.OPENAI_API_KEY?.trim();
    if (!openaiKey) {
      emit({ type: 'hint.error', code: 'ai_unauthorized', jobId: null });
      return;
    }
    const allowance = budgetGuard ? budgetGuard.reserve({ meetingId: snap.snapshot?.meetingId || 'desktop-emotion', context: sourceText }) : null;
    if (allowance && !allowance.ok) {
      emit({ type: 'hint.error', code: allowance.code, jobId: null });
      return;
    }
    let settled = false;
    try {
      const response = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        signal: AbortSignal.timeout(20000),
        headers: { Authorization: `Bearer ${openaiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: process.env.FF_OPENAI_MODEL || 'gpt-5.4-mini',
          store: false,
          max_output_tokens: 700,
          input: built.messages
        })
      });
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) throw Error('openai_unauthorized');
        if (response.status === 429) throw Error('openai_rate_limited');
        throw Error('openai_request_failed');
      }
      const decoded = JSON.parse(await response.text());
      const usage = decoded?.usage ?? null;
      if (allowance && !budgetGuard.settle({ reservationId: allowance.reservationId, usage })) {
        emit({ type: 'hint.error', code: 'budget_unavailable', jobId: null });
        return;
      }
      settled = true;
      rawModelOutput = (Array.isArray(decoded?.output) ? decoded.output : [])
        .flatMap(item => Array.isArray(item.content) ? item.content : [])
        .filter(part => part?.type === 'output_text' && typeof part.text === 'string')
        .map(part => part.text).join('\n').trim();
    } catch (cause) {
      if (allowance && !settled) budgetGuard.settle({ reservationId: allowance.reservationId });
      const code = cause?.message === 'openai_unauthorized' ? 'ai_unauthorized'
        : cause?.message === 'openai_rate_limited' ? 'ai_rate_limited'
        : cause?.name === 'TimeoutError' ? 'ai_timeout' : 'ai_unavailable';
      emit({ type: 'hint.error', code, jobId: null });
      return;
    }
  }
  const validated = validateAndNormalizeEmotionResult(rawModelOutput, sourceText, { optIn: true });
  if (!validated.ok) {
    emit({ type: 'hint.error', code: validated.code, jobId: null });
    return;
  }
  emit({
    schemaVersion: 1,
    type: 'emotion.ready',
    operationId: operationId || null,
    origin,
    ephemeralOnly: true,
    disclaimer: validated.disclaimer,
    result: validated.result
  });
}
function stop(){
  if(ended) return;
  ended=true;
  clearInterval(prewarmTimer);
  heartbeat.stop();
  freshness.stop();
  desktop?.stop();
  notionService?.clear?.();
  generate?.close?.();
  service.stop();
  session.stop();
  emit({type:'session.status',status:'stopped',reasonCode:'manual_stop'});
  if (typeof rl !== 'undefined') rl.close();
  process.stdin.pause();
  process.stdin.destroy();
}
process.once('SIGINT',stop);
process.once('SIGTERM',stop);
if (modeLive) session.start({consent:true});
emit({type:'session.status',status:modeLive?'connecting':'connected',reasonCode:modeDemoOpenAI?'synthetic_openai':modeDemo?'synthetic_demo':'live_start',gapDetected:false});
heartbeat.start();
const rl=createInterface({input:process.stdin,crlfDelay:Infinity});
rl.on('line',async line=>{
  if(ended) return;
  if (modeDesktop) {
    // Keep the acceptance profile allowlisted, including when started without the UI.
    if (technical && !acceptsTechnicalCommand(line)) {
      const operationId = line.trim().split(/\s+/).find(p => /^[a-f0-9]{32}$/.test(p));
      if (operationId) emit({type:'desktop.error',operationId,code:'technical_profile'});
      return;
    }
    if (line.startsWith('notion-') && !line.startsWith('notion-write') && line.length <= 1024 && notionService) {
      const [nAct, nArg1, nArg2] = line.trim().split(/\s+/);
      if (nAct === 'notion-status' && !nArg1) {
        emit({ type: 'notion.status', ...notionService.status() });
      } else if (nAct === 'notion-sync' && (!nArg1 || nArg1 === 'force') && !nArg2) {
        const res = await notionService.sync({ force: nArg1 === 'force' });
        emit({ type: 'notion.status', ...res });
      } else if (nAct === 'notion-test' && !nArg1) {
        const res = await notionService.testConnection();
        emit({ type: 'notion.connection', ...res });
        emit({ type: 'notion.status', ...notionService.status() });
      } else if (nAct === 'notion-discover' && !nArg1) {
        const res = await notionService.discoverSources();
        emit({ type: 'notion.discovered', ...res });
        emit({ type: 'notion.status', ...notionService.status() });
      } else if (nAct === 'notion-reload' && !nArg1) {
        const st = notionService.reloadConfig(process.env.FF_NOTION_CONFIG_FILE?.trim() || '');
        emit({ type: 'notion.status', ...st });
      } else if (nAct === 'notion-set-token' && nArg1 && !nArg2) {
        let nextTok = '';
        if (nArg1 !== 'clear') {
          try { nextTok = Buffer.from(nArg1, 'base64').toString('utf8'); } catch {}
        }
        runtimeNotionToken = modeDesktopDemo ? '' : nextTok.trim();
        const st = notionService.reloadConfig(process.env.FF_NOTION_CONFIG_FILE?.trim() || '', nextTok);
        emit({ type: 'notion.status', ...st });
      } else if (nAct === 'notion-client' && nArg1 && !nArg2) {
        let clientName = '';
        try { clientName = Buffer.from(nArg1, 'base64').toString('utf8'); } catch {}
        const st = notionService.setPinnedClient(clientName);
        emit({ type: 'notion.status', ...st });
      } else if (nAct === 'notion-search' && /^[a-f0-9]{32}$/.test(nArg1 || '') && nArg2) {
        let params = {};
        try { params = JSON.parse(Buffer.from(nArg2, 'base64').toString('utf8')); } catch {}
        const res = notionService.searchManual({
          query: typeof params.query === 'string' ? params.query : '',
          client: typeof params.client === 'string' ? params.client : '',
          project: typeof params.project === 'string' ? params.project : '',
          dateFrom: typeof params.dateFrom === 'string' ? params.dateFrom : '',
          dateTo: typeof params.dateTo === 'string' ? params.dateTo : '',
          limit: Number.isInteger(params.limit) ? params.limit : 15
        });
        emit({ type: 'notion.results', operationId: nArg1, ...res });
      }
      return;
    }
    if (line.startsWith('notion-write-inspect ')) {
      const iMatch = /^notion-write-inspect ([a-f0-9]{32}) ([A-Za-z0-9+/=]{4,8000})$/.exec(line.trim());
      if (!iMatch) return;
      let iPayload;
      try { iPayload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(iMatch[2], 'base64'))); } catch { return; }
      const insRes = await inspectNotionWriteTarget({
        token: runtimeNotionToken,
        demo: modeDesktopDemo,
        target: iPayload?.target
      });
      emit({ type: 'notion.write_schema', operationId: iMatch[1], ...insRes });
      return;
    }
    if (line.startsWith('notion-write ')) {
      const wMatch = /^notion-write ([a-f0-9]{32}) ([A-Za-z0-9+/=]{4,48000})$/.exec(line.trim());
      if (!wMatch) return;
      let wPayload;
      try { wPayload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(wMatch[2], 'base64'))); } catch { return; }
      const writeRes = await commitNotionWrite({
        token: runtimeNotionToken,
        demo: modeDesktopDemo,
        target: wPayload?.target,
        title: wPayload?.title,
        contentMarkdown: wPayload?.contentMarkdown,
        clientName: wPayload?.clientName,
        projectName: wPayload?.projectName,
        statusName: wPayload?.statusName,
        tags: wPayload?.tags,
        dateIso: wPayload?.dateIso
      });
      emit({ type: 'notion.written', operationId: wMatch[1], ...writeRes });
      return;
    }
    if (line.startsWith('external ')) {
      const eMatch = /^external ([a-f0-9]{32}) ([a-zA-Z0-9_-]{1,40}) (preview|fast)(?: (\+notion))?(?: ([a-zA-Z0-9_-]{2,32}|b64:[A-Za-z0-9+/=]{4,400}))? ([A-Za-z0-9+/=]{4,36000})$/.exec(line.trim());
      if (!eMatch) return;
      let extRole = null;
      if (eMatch[5]) {
        if (eMatch[5].startsWith('b64:')) {
          try { extRole = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(eMatch[5].slice(4), 'base64')); } catch { return; }
        } else {
          extRole = eMatch[5];
        }
      }
      let extPayload;
      try { extPayload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(eMatch[6], 'base64'))); } catch { return; }
      const textVal = typeof extPayload?.text === 'string' ? extPayload.text : '';
      const adHocInstr = typeof extPayload?.adHocInstruction === 'string' ? extPayload.adHocInstruction : null;
      const sourceKind = typeof extPayload?.sourceKind === 'string' ? extPayload.sourceKind : 'clipboard';
      const windowTitle = typeof extPayload?.windowTitle === 'string' ? extPayload.windowTitle : '';
      await desktop.runExternalText(eMatch[2], eMatch[1], {
        text: textVal,
        fast: eMatch[3] === 'fast',
        adHocInstruction: adHocInstr,
        roleOverride: extRole,
        useNotion: eMatch[4] === '+notion',
        sourceKind,
        windowTitle
      });
      return;
    }
    if (line.startsWith('wrapup ')) {
      if (line.length > 4096) return;
      const parts = line.trim().split(/\s+/);
      const opId = parts[1] || '';
      if (!/^[a-f0-9]{32}$/.test(opId)) return;
      let wuUseNotion = false;
      let wuRole = null;
      let wuModel = null;
      let wuRefine = null;
      for (const arg of parts.slice(2)) {
        if (!arg) continue;
        if (arg === '+notion') wuUseNotion = true;
        else if (arg.startsWith('model:')) {
          const cand = arg.slice(6).trim();
          if (/^[a-zA-Z0-9._-]{3,60}$/.test(cand)) wuModel = cand;
        } else if (arg.startsWith('b64prompt:')) {
          try { wuRefine = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(arg.slice(10), 'base64')); } catch { return; }
        } else if (arg.startsWith('b64:')) {
          try { wuRole = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(arg.slice(4), 'base64')); } catch { return; }
        } else if (/^[a-zA-Z0-9_-]{2,32}$/.test(arg)) {
          wuRole = arg;
        }
      }
      await desktop.runWrapUp(opId, { roleOverride: wuRole, useNotion: wuUseNotion, modelOverride: wuModel, refineInstruction: wuRefine });
      return;
    }
    if (line.startsWith('adhoc ')) {
      const match = /^adhoc ([a-f0-9]{32}) (preview|fast|rerun|notion|followup)(?: (\+notion))?(?: ([a-zA-Z0-9_-]{2,32}|b64:[A-Za-z0-9+/=]{4,400}))? ([A-Za-z0-9+/=]{4,11000})$/.exec(line);
      if (!match) return;
      const useNotion = match[3] === '+notion' || match[2] === 'notion';
      let roleOverride = null;
      if (match[4]) {
        if (match[4].startsWith('b64:')) {
          try { roleOverride = new TextDecoder('utf-8', {fatal:true}).decode(Buffer.from(match[4].slice(4), 'base64')); } catch { return; }
        } else {
          roleOverride = match[4];
        }
      }
      let instruction = '';
      try { instruction = new TextDecoder('utf-8', {fatal:true}).decode(Buffer.from(match[5], 'base64')); } catch { return; }
      if (match[2] === 'notion') await desktop.runNotionOnly('adhoc', match[1], { adHocInstruction: instruction, roleOverride });
      else if (match[2] === 'followup') await desktop.followup(match[1], { adHocInstruction: instruction, roleOverride, useNotion });
      else if (match[2] === 'rerun') await desktop.rerun('adhoc', match[1], { adHocInstruction: instruction, roleOverride, useNotion });
      else await desktop.run('adhoc', match[1], {fast:match[2] === 'fast', adHocInstruction:instruction, roleOverride, useNotion});
      return;
    }
    if (line.length > 520) return;
    const [action, first, second, third, fourth, ...rest] = line.trim().split(/\s+/);
    if (rest.length) return;
    if (action === 'window-context' && first && !second) {
      if (desktop && typeof desktop.setWindowTitle === 'function') {
        if (first === 'clear') {
          desktop.setWindowTitle('');
        } else if (/^[A-Za-z0-9+/=]{1,360}$/.test(first)) {
          try {
            const winT = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(first, 'base64'));
            desktop.setWindowTitle(winT);
          } catch {}
        }
      }
    } else if (action === 'memory-status' && !first) {
      if (meetingMemory) emit({ type: 'memory.status', ...meetingMemory.getStats() });
    } else if (action === 'memory-reset' && !first) {
      desktop.resetMemory();
    } else if (action === 'memory-dump' && !first) {
      if (desktop) emit({ type: 'memory.lines', lines: desktop.getMemoryLines({ limit: 400 }), stats: desktop.getMemoryStats() });
    } else if (action === 'memory-delete-line' && /^\d{1,5}$/.test(first || '') && !second) {
      if (desktop) {
        const delIdx = Number.parseInt(first, 10);
        const delRes = desktop.deleteMemoryLine(delIdx);
        emit({ type: 'memory.lines', lines: desktop.getMemoryLines({ limit: 400 }), stats: delRes.stats });
      }
    } else if (action === 'memory-refresh' && !first) {
      if (desktop) await desktop.refreshMemorySilently();
    } else if (action === 'memory-toggle' && (first === 'on' || first === 'off') && !second) {
      desktop.setMemoryEnabled(first === 'on');
    } else if (action === 'hint' && (!third || third === 'fast' || (third === 'auto' && first === 'suggest-questions')) &&
        (!fourth || (third === 'auto' && first === 'suggest-questions' && (/^[a-zA-Z0-9_-]{2,32}$/.test(fourth) || /^b64:[A-Za-z0-9+/=]{4,400}$/.test(fourth))))) {
      let roleOverride = null;
      if (fourth) {
        if (fourth.startsWith('b64:')) {
          try { roleOverride = new TextDecoder('utf-8', {fatal:true}).decode(Buffer.from(fourth.slice(4), 'base64')); } catch { return; }
        } else {
          roleOverride = fourth;
        }
      }
      await desktop.run(first, second, {fast:third === 'fast' || third === 'auto', automatic:third === 'auto', roleOverride, ...(technical ? {useNotion:false} : {})});
    }
    else if (action === 'rerun' && !third) await desktop.rerun(first, second);
    else if (action === 'emotion' && !third) await runEmotionAnalysis({ optIn: first === 'optin', operationId: second || null });
    else if (action === 'boundary' && !third) desktop.decideBoundary(first,second);
    else if (action === 'decide' && (!third || /^\d{1,5}:\d{1,5}$/.test(third))) {
      let slice = null;
      if (third) {
        const [sStr, eStr] = third.split(':');
        slice = { start: Number.parseInt(sStr, 10), end: Number.parseInt(eStr, 10) };
      }
      desktop.decide(first, second, slice);
    }
    else if (action === 'reload-commands' && !first) {
      commandRegistry = loadCommandsFromFile(process.env.FF_COMMANDS_FILE);
      service.setCommandRegistry(commandRegistry);
      desktop.setCommandRegistry(commandRegistry);
      emit({ type: 'session.action', action: 'reload-commands', accepted: true, count: Object.keys(commandRegistry).length });
    }
    else if (action === 'cancel' && !first) desktop.cancel();
    else if (action === 'prewarm' && !first) { generate?.prewarm?.(); }
    else if (action === 'stop' && !first) stop();
    return;
  }
  // Only a command ID and an optional random diagnostic ID are accepted.
  if(line.length > 200){emit({type:'command.error',code:'oversized_command'});return;}
  const [action,argument,operationId,...rest]=line.trim().split(/\s+/);
  if(rest.length || (operationId && ((action!=='hint' && action!=='emotion') || !/^[a-f0-9]{32}$/.test(operationId)))){
    emit({type:'command.error',code:'invalid_command'});return;
  }
  const extendLatency = process.env.FF_LATENCY === '1';
  const latency = operationId ? {started:performance.now()} : undefined;
  function withLatency(message) {
    if (!latency) return message;
    const {snapshot_ms,worker_to_snapshot_ms,generation_ms,budget_reserve_ms,budget_settle_ms,ttft_ms,input_tokens,output_tokens,reasoning_tokens}=latency;
    return {...message,latency:{
      operationId,snapshot_ms,worker_to_snapshot_ms,generation_ms,
      ...(extendLatency ? {budget_reserve_ms,budget_settle_ms,ttft_ms,input_tokens,output_tokens,reasoning_tokens} : {}),
      worker_ms:performance.now()-latency.started
    }};
  }
  try {
    if(action==='hint') {
      const cmdIdArg = argument || 'answer-short';
      const deltaEmitter = createDeltaEmitter({ emit, operationId: operationId || null, commandId: cmdIdArg });
      let result;
      try {
        result = await service.request({
          commandId: cmdIdArg,
          latency,
          onAccepted: ({commandId,requestNumber,jobId})=>emit({type:'hint.started',commandId,requestNumber,jobId}),
          onDelta: ev => deltaEmitter.push(ev)
        });
      } finally {
        deltaEmitter.stop();
      }
      if(ended) return;
      if(result.ok) {freshness.accept(result.hint);emit(withLatency(result.hint));}
      else emit(withLatency({type:'hint.error',code:result.code,jobId:result.jobId??null}));
    } else if (action==='emotion') {
      await runEmotionAnalysis({ optIn: argument === 'optin', operationId: operationId || null });
    } else if (action==='status') {
      emit({type:'session.status',status:session.status,gapDetected:session.gapDetected,requests:service.stats.requests});
    } else if(action==='ack-gap') {
      emit({type:'session.action',action:'ack-gap',accepted:session.acknowledgeGap()});
    } else if(action==='cancel') {
      emit({type:'session.action',action:'cancel',accepted:service.cancel()});
    } else if(action==='stop') stop();
    else emit({type:'command.error',code:'unknown_command'});
  } catch {
    // Do not print errors from dependencies: they can contain details of a meeting or provider.
    emit(withLatency({type:'command.error',code:'command_failed'}));
  }
});
rl.once('close',stop);
