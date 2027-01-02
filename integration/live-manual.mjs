/**
 * FF-106/107: opt-in live Fireflies → human-triggered OpenAI → short JSON hint.
 * NO automatic hints, speech, local persistence or background service.
 * JSONL stdin commands: hint [commandId], ack-gap, status, cancel, stop.
 * Desktop previews travel only through the local UI pipe.
 */
import { createInterface } from 'node:readline';
import {readerWarning} from './capture/reliability.mjs';
import { createAutoSuggestions, createManualPriority, suggestionCommand } from './live/auto-suggestions.mjs';
import { parseProfileArg } from './live/suggestion-profile.mjs';
import { rateLimitErrorCode } from './live/api-availability.mjs';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DesktopSession } from './live/desktop-session.mjs';
import { getCommand, loadCommandsFromFile } from './live/commands.mjs';
import { createOpenAIHintGenerator } from './live/openai-hint-client.mjs';
import { createDeltaEmitter, ManualHintService } from './live/manual-hint-service.mjs';
import { buildWorkerLatency } from './live/latency-metrics.mjs';
import { createHeartbeatReporter } from './live/heartbeat.mjs';
import {readLiveBudgetConfig,LiveBudgetGuard} from './live/budget-guard.mjs';
import {HintFreshnessTracker} from './live/hint-freshness.mjs';
import {join} from 'node:path';
import {createWindowsTextReader} from './capture/windows-text-reader.mjs';
import {createDesktopReader} from './capture/desktop-reader.mjs';
import {createMeetingIdentityResolver} from './capture/meeting-identity.mjs';
import {createDesktopRequests} from './capture/desktop-requests.mjs';
import {createDiagnosticPanel} from './capture/diagnostic-panel-model.mjs';
import {createSuggestionQualityTracker} from './live/suggestion-quality-summary.mjs';
import {
  createAutoSuggestionsAdapter,
  createStreamDeckSuggestionsController,
  createStreamDeckSuggestionsServer,
  buildStreamDeckButtonManifest
} from './live/stream-deck-suggestions.mjs';
import {createNotionService} from './notion/notion-service.mjs';
import {createDpapiNotionCacheStore} from './notion/dpapi-cache-store.mjs';
import {acceptsTechnicalCommand} from './live/technical-profile.mjs';
import {createMeetingMemory} from './live/meeting-memory.mjs';
import {createProductivitySuite} from './productivity/suite.mjs';
import {createLiveControls, LIVE_CONTROL_ACTIONS} from './live/live-controls.mjs';
import {createFileAudioOutputStorage} from './live/audio-output-store.mjs';
import {createAudioOutputSelector} from './live/audio-output-selection.mjs';
import {createOpenAiTtsClient} from './live/openai-tts-client.mjs';
import {createAudioTtsService, createStreamingTtsCoordinator, createWindowsAudioPlayerBridge} from './live/audio-tts-service.mjs';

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

import {createHealth} from './capture/p0-health.mjs';
import {createReliability} from './capture/reliability.mjs';
const monitor=createReliability({dir:modeDesktop&&!modeDesktopDemo&&process.env.LOCALAPPDATA?join(process.env.LOCALAPPDATA,'FfAssistant-P0','Reliability'):null});
const diagnosticPanel=createDiagnosticPanel({reliability:monitor});
const suggestionQuality=createSuggestionQualityTracker();
let lastReliabilitySaveOk=true;
let livePricingDaysLeft=null;
let streamDeckAdapter=null;
let streamDeckController=null;
let streamDeckServer=null;
let streamDeckInfo=null;
let streamDeckRuntimeFile=null;
const pricingDaysLeftOf=validUntil=>{
  if(typeof validUntil!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(validUntil))return null;
  const endMs=Date.parse(`${validUntil}T23:59:59Z`);
  return Number.isFinite(endMs)?Math.max(0,Math.floor((endMs-Date.now())/86400000)):null;
};
const refreshStorageProbe=()=>{
  const journalPending=Boolean(modeDesktop&&!modeDesktopDemo&&process.env.LOCALAPPDATA&&existsSync(join(process.env.LOCALAPPDATA,'FfAssistant-P0','capture-journal.json')));
  const detail=lastReliabilitySaveOk===false?'read_only':journalPending?'journal_pending':'ok';
  diagnosticPanel.setProbe('storage',detail,{journalPending,writable:lastReliabilitySaveOk!==false});
};
monitor.sample();
const healthTimer=setInterval(()=>{monitor.sample();const saved=monitor.save();if(saved===false)lastReliabilitySaveOk=false;else if(saved===true)lastReliabilitySaveOk=true;refreshStorageProbe();},30000);
healthTimer.unref();
process.once('exit',()=>monitor.save());
const health=createHealth();
function emit(message) {
  monitor.observe(message);
  diagnosticPanel.observe(message);
  suggestionQuality.observeAutoEvent(message);
  streamDeckAdapter?.observeEvent?.(message);
  if (message?.type === 'hint.error' && ['budget_cost_limit','budget_session_limit','budget_day_limit','budget_month_limit'].includes(message.code)) {
    diagnosticPanel.setProbe('budget', 'limit_reached', { pricingDaysLeft: livePricingDaysLeft, limitReached: true });
  } else if (message?.type === 'audio.blocked' && message.code === 'output_disconnected') {
    diagnosticPanel.setProbe('audio', 'disconnected');
  }
  const sent=health.observe(message);
  if(sent!==undefined)message={...message,sentMs:sent};
  process.stdout.write(JSON.stringify(message)+'\n');
  if (ttsStreamCoordinator) {
    try { ttsStreamCoordinator.observe(message); } catch {}
  }
}
let session;
let generate;
let socket;
let budgetGuard=null;
let budgetStartupError=null;
let ledgerPathResolved=null;
let audioTtsService=null;
let ttsStreamCoordinator=null;
let audioPlayerBridge=null;
let openAiTtsClient=null;
const AUDIO_SESSION_ID = 'desktop-live-l3';
const createBlockedBudgetGuard = (reasonCode = 'pricing_unavailable') => ({
  modelId: process.env.FF_OPENAI_MODEL || 'gpt-5.4-mini',
  maxOutputTokens: 1600,
  monthlyEstimate: () => null,
  reserve: () => ({ ok: false, code: reasonCode }),
  settle: () => false,
  reloadConfig(nextConfig) {
    budgetGuard = new LiveBudgetGuard({ config: nextConfig, ledgerPath: ledgerPathResolved });
    budgetStartupError = null;
    return true;
  }
});
let commandRegistry = loadCommandsFromFile(process.env.FF_COMMANDS_FILE);
const resolveEnvReasoningEffort = () => {
  const raw = process.env.FF_OPENAI_REASONING_EFFORT?.trim().toLowerCase();
  if (!raw || raw === 'auto' || raw === 'off') return undefined;
  return raw === 'omit' ? 'off' : raw;
};
const envReasoningEffort = resolveEnvReasoningEffort();
let runtimeOpenAiKey = process.env.OPENAI_API_KEY?.trim() || '';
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
    'translate-last-fr': 'Quelles sont les prochaines étapes ?',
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
  ledgerPathResolved = process.env.FF_LIVE_LEDGER_PATH || join(process.env.LOCALAPPDATA || process.env.HOME || '.', 'FfAssistant-P0', 'ledger.json');
  try {
    const budgetFilePath = process.env.FF_LIVE_BUDGET_FILE.trim();
    const rawBudgetObj = JSON.parse(readFileSync(budgetFilePath, 'utf8'));
    const configuredModel = process.env.FF_OPENAI_MODEL || 'gpt-5.4-mini';
    if (rawBudgetObj?.pricing?.modelId && rawBudgetObj.pricing.modelId !== configuredModel) {
      fail('Budget model differs from configured OpenAI model.');
    }
    const config = readLiveBudgetConfig(budgetFilePath);
    if (config.pricing.modelId !== configuredModel) fail('Budget model differs from configured OpenAI model.');
    livePricingDaysLeft = pricingDaysLeftOf(config.pricing.validUntil);
    budgetGuard = new LiveBudgetGuard({ config, ledgerPath: ledgerPathResolved });
  } catch (err) {
    if (err?.message === 'pricing_expired') {
      budgetStartupError = 'pricing_unavailable';
      livePricingDaysLeft = 0;
      budgetGuard = createBlockedBudgetGuard('pricing_unavailable');
    } else {
      fail('Invalid configured desktop budget.');
    }
  }
  session = new DesktopSession();
  try {
    generate = createOpenAIHintGenerator({
      apiKey:openaiKey, model:process.env.FF_OPENAI_MODEL || 'gpt-5.4-mini', timeoutMs:20000, returnUsage:true, commandRegistry, maxOutputTokensCap: budgetGuard?.maxOutputTokens, dualOutput:true,
      reasoningEffort: envReasoningEffort
    });
  } catch (err) {
    fail(err?.message === 'invalid_reasoning_effort' ? 'Invalid FF_OPENAI_REASONING_EFFORT value.' : 'Invalid OpenAI client configuration.');
  }
} else if (modeDemo || modeDemoOpenAI) {
  const root=dirname(fileURLToPath(import.meta.url));
  const fixture=JSON.parse(readFileSync(resolve(root,'../modules/live-copilot/fixtures/demo-events.json'),'utf8'));
  const { TranscriptBuffer } = await import('../modules/live-copilot/src/transcript-buffer.js');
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
    'translate-last-fr': 'Confirmons d’abord l’impact sur le périmètre et le calendrier.',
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
  const { RealtimeSession } = await import('../modules/live-copilot/src/realtime-session.js');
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
  const notionCacheStore = (!modeDesktopDemo && process.env.LOCALAPPDATA && process.env.FF_NOTION_DPAPI_CACHE !== '0')
    ? createDpapiNotionCacheStore({ filePath: join(process.env.LOCALAPPDATA, 'FfAssistant-P0', 'notion-index-cache.dpapi') })
    : null;
  notionService = createNotionService({
    token: runtimeNotionToken,
    configPath: process.env.FF_NOTION_CONFIG_FILE?.trim() || '',
    demo: modeDesktopDemo,
    fastInitialPages: modeDesktopDemo ? 0 : 20,
    cacheStore: notionCacheStore,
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
let demoTick = 0;
const autoDemoReader = {
  async capture() {
    const text = 'Początek spotkania.' + (demoTick++ ? '\nKto odpowiada za testy wdrożenia?' : '');
    return {
      ok: true,
      sourceId: 'demo-recording',
      meetingHint: 'demo-recording',
      capturedAt: Date.now(),
      text,
      restore: { panel: 'restored' },
      effects: { clipboard: 'untouched' }
    };
  },
  async readPassive() {
    const frame = await this.capture();
    return { ...frame, restore: { panel: 'not_needed' } };
  },
  resetPassive() {},
  async verify() { return { ok: true }; }
};
const meetingIdentity = createMeetingIdentityResolver();
let desktopReader = null;
const service=new ManualHintService({session,generate,enabled:true,maxRequests:modeDemoOpenAI?1:(modeDesktop?180:20),cooldownMs:modeDesktop?1200:8000,rerunCooldownMs:modeDesktop?250:undefined,origin:modeDemo||modeDesktopDemo?'synthetic-fixture-only':'openai-manual',budgetGuard,commandRegistry,notionService});
const desktop = modeDesktop ? createDesktopRequests({incremental:!technical&&!modeDesktopDemo,monitor,session,service,emit,meetingIdentity,demo:modeDesktopDemo,confirmBoundaries:!modeDesktopDemo,commandRegistry,notionService,meetingMemory,
  prewarmAi: !technical && modeDesktop && !modeDesktopDemo ? (() => generate?.prewarm?.()) : null,
  reader:modeDesktopDemo ? {
    capture:async()=>({ok:true,sourceId:'desktop-demo',...(process.env.FF_TEST_DEMO_MEETING === '1' ? {meetingHint:'test-meeting-123'} : {}),text:'Testowe wdrożenie jest gotowe.\nJakie są następne kroki?'}),
    stop() {}
  } : (desktopReader = !technical && process.env.FF_CAPTURE_ENGINE === 'p08-clipboard' ? createWindowsTextReader() : createDesktopReader({
    onRetry:technical?null:monitor.retry,
    onPassiveStatus:technical?null:state=>{if(state==='hung')monitor.incident('fireflies_hung');emit({type:'desktop.passive',state})}
  }))}) : null;
if(desktopReader)desktopReader.monitor=monitor;
let automatic = null;
const manualPriority = createManualPriority({ yieldAutomatic: () => automatic?.yieldToManual?.(), emit, isEnded: () => ended });
const autoSession = new DesktopSession();
const autoCommands = Object.fromEntries(['auto-text', 'auto-notion'].map(id => [id, {
  ...getCommand('ask-risk'),
  id,
  useNotion: id === 'auto-notion',
  dualOutput: false,
  instruction: 'Start with one short standalone sentence the user can say aloud in the selected language. Preserve quantities, dates, currency and negation exactly. Use no heading or preamble. Give one concrete next question or action. For service incidents distinguish confirmed impact from assumptions and avoid promising a resolution time without evidence. Never invent commitments. If sources conflict ask for clarification. For negotiation or language requests give 1-2 short neutral clarifying questions or the requested phrasing without inventing prices/dates. Cite Notion facts with [N1] etc. If no useful suggestion is supported return exactly SKIP.'
}]));
const autoService = modeDesktop ? new ManualHintService({
  session: autoSession,
  generate,
  enabled: true,
  budgetGuard,
  notionService,
  commandRegistry: autoCommands,
  origin: modeDesktopDemo ? 'synthetic-fixture-only' : 'openai-manual'
}) : null;
async function generateSuggestion({ category, context, meetingId, epoch, notion, signal, detail, language }) {
  language=replyLanguage(context,language);
  const commandId = notion ? 'auto-notion' : 'auto-text';
  // FF-119: the category's own detail and language apply to this request only; the shared command is unchanged.
  const commandOverride = suggestionCommand(autoCommands[commandId], category, detail, language);
  let ctx = null;
  if (notion) {
    const pin = notionService.status().pinnedClient;
    if (!pin) return { ok: false, code: 'notion_ambiguous_client' };
    ctx = await notionService.resolveContextForPrompt({ transcriptText: context, sessionId: meetingId, localOnly: true, command: autoCommands[commandId], signal });
    if (!ctx.ok || ctx.resolvedClient !== pin || ctx.status !== 'ready' || !ctx.snippets.every(s => s.client === pin)) {
      return { ok: false, code: 'notion_no_sources' };
    }
  }
  if (signal.aborted) return { ok: false, code: 'cancelled' };
  if(ctx){
    const archived=historyAnswer(context,ctx.snippets);
    if(archived&&faithful(context,archived.text,archived.sources.map(s=>({excerpt:s.excerpt+' '+s.meetingDate})))&&replyLanguage(archived.text)===language&&ctx.snippets.every(s=>s.client===ctx.resolvedClient)){
      return {ok:true,...archived,attempted:false,isCurrent:()=>ctx.indexVersion===notionService.getIndexVersion()&&ctx.resolvedClient===notionService.status().pinnedClient};
    }
  }
  autoSession.update(context, { meetingId, epoch });
  try {
    let attempted = false;
    const res = await autoService.request({ commandId, commandOverride, signal, precomputedNotionContext: ctx, onAccepted: () => { attempted = true; } });
    const estimate = budgetGuard?.monthlyEstimate?.();
    if (!res.ok) return { ...res, attempted, estimate };
    if (!faithful(context,res.hint.shortAnswer,ctx?.snippets||[]))return {ok:true,text:'SKIP',attempted,estimate};
    return {
      ok: true,
      text: res.hint.shortAnswer,
      sources: res.hint.notionSources || [],
      attempted,
      estimate,
      isCurrent: () => !ctx || (ctx.indexVersion === notionService.getIndexVersion() && ctx.resolvedClient === notionService.status().pinnedClient)
    };
  } finally {
    autoSession.clear();
  }
}
automatic = !technical && modeDesktop && (modeDesktopDemo || (process.env.FF_CAPTURE_ENGINE !== 'p08-clipboard' && process.env.FF_CAPTURE_CLIPBOARD_FALLBACK !== '1'))
  ? createAutoSuggestions({
      meetingIdentity,
      reader: modeDesktopDemo ? autoDemoReader : desktopReader,
      emit,
      generate: generateSuggestion,
      canRead: manualPriority.canRead
    })
  : null;
// FF-125 / FF-128: Wire L3 headphone TTS stack with fail-closed CoreAudio routing guard and instant Stop/Pause/Mute.
if (modeDesktop && !technical) {
  try {
    const audioStorage = createFileAudioOutputStorage();
    audioPlayerBridge = process.platform === 'win32'
      ? createWindowsAudioPlayerBridge()
      : { playStream: async () => ({ ok: true, first_audible_ms: 0 }), probeDevices: async () => ({ ok: false, outputs: [], captureDevices: [] }), close() {} };
    let cachedDeviceProbe = { ts: 0, outputs: [], captureDevices: [] };
    const getFreshDeviceProbe = async () => {
      const nowMs = Date.now();
      if (nowMs - cachedDeviceProbe.ts < 2500 && cachedDeviceProbe.outputs.length > 0) {
        return cachedDeviceProbe;
      }
      const res = await audioPlayerBridge.probeDevices();
      if (res?.ok) {
        cachedDeviceProbe = { ts: nowMs, outputs: res.outputs, captureDevices: res.captureDevices };
      }
      return cachedDeviceProbe;
    };
    const audioSelector = createAudioOutputSelector({
      list: async () => (await getFreshDeviceProbe()).outputs.map(o => ({ id: o.id, name: o.name, isDefault: o.isDefault })),
      read: () => audioStorage.read(),
      write: id => audioStorage.write(id)
    });
    openAiTtsClient = modeDesktopDemo
      ? {
          async streamPcmSpeech({ onChunk, onTimings }) {
            const demoBuf = Buffer.alloc(960);
            if (typeof onChunk === 'function') await onChunk(demoBuf, { headers_ms: 1, tts_first_chunk_ms: 1, totalBytes: demoBuf.length });
            const rep = { source: 'offline_mock', tts_first_chunk_ms: 1, tts_total_ms: 2, bytes: demoBuf.length };
            if (typeof onTimings === 'function') onTimings(rep);
            return rep;
          },
          setApiKey() {},
          close() {}
        }
      : createOpenAiTtsClient({
          apiKey: runtimeOpenAiKey || 'missing-key',
          model: audioStorage.readConfig().model || 'gpt-4o-mini-tts',
          voice: audioStorage.readConfig().voice || 'ash'
        });
    const audioControlsAdapter = {
      stop: () => Boolean(audioTtsService?.stop?.()),
      status: () => ({ active: Boolean(audioTtsService?.status?.()?.active) })
    };
    var wiredLiveControls = createLiveControls({ emit, auto: automatic, audio: audioControlsAdapter });
    audioTtsService = createAudioTtsService({
      selector: audioSelector,
      ttsClient: openAiTtsClient,
      player: audioPlayerBridge,
      listDetailedOutputs: async () => (await getFreshDeviceProbe()).outputs,
      listCaptureDevices: async () => (await getFreshDeviceProbe()).captureDevices,
      getConfig: () => audioStorage.readConfig(),
      liveControls: wiredLiveControls,
      budgetGuard: modeDesktopDemo ? null : budgetGuard,
      emit
    });
    audioTtsService.startSession(AUDIO_SESSION_ID);
    ttsStreamCoordinator = createStreamingTtsCoordinator({
      audioTtsService,
      sessionId: AUDIO_SESSION_ID,
      isEligible: cmdId => {
        try {
          const st = audioTtsService?.status?.();
          if (!st?.automatic || typeof liveControls === 'undefined' || !liveControls?.canPlayAudio?.()) return false;
          const cmdObj = getCommand(cmdId, commandRegistry);
          return cmdObj?.autoAudio === true;
        } catch {
          return false;
        }
      }
    });
  } catch {
    audioTtsService = null;
    ttsStreamCoordinator = null;
  }
}
const liveControls = (typeof wiredLiveControls !== 'undefined' && wiredLiveControls) ? wiredLiveControls : createLiveControls({ emit, auto: automatic });
const syncAudioProbe = () => {
  if (!modeDesktop) return;
  const ctrl = liveControls?.status?.();
  if (ctrl?.muted) {
    diagnosticPanel.setProbe('audio', 'muted');
    streamDeckAdapter?.setMuted?.(true);
    return;
  }
  streamDeckAdapter?.setMuted?.(false);
  const st = audioTtsService?.status?.();
  if (audioTtsService && st?.automatic) diagnosticPanel.setProbe('audio', 'ready');
  else diagnosticPanel.setProbe('audio', 'opt_in_off');
};
const syncBudgetProbe = () => {
  if (!modeDesktop) return;
  if (modeDesktopDemo) {
    diagnosticPanel.setProbe('budget', 'ok', { pricingDaysLeft: null, limitReached: false });
    return;
  }
  if (budgetStartupError) {
    diagnosticPanel.setProbe('budget', 'pricing_unavailable', { pricingDaysLeft: 0, limitReached: false });
    return;
  }
  const detail = livePricingDaysLeft !== null && livePricingDaysLeft <= 7 ? 'warning' : 'ok';
  diagnosticPanel.setProbe('budget', detail, { pricingDaysLeft: livePricingDaysLeft, limitReached: false });
};
if (modeDesktop && !technical && automatic) {
  const baseStreamDeckAdapter = createAutoSuggestionsAdapter({ auto: automatic });
  streamDeckAdapter = {
    ...baseStreamDeckAdapter,
    async accept(offerId) {
      if (liveControls.status().paused) return { ok: false, code: 'live_paused' };
      return baseStreamDeckAdapter.accept(offerId);
    },
    resume() {
      if (liveControls.status().paused) return { ok: false, code: 'live_paused' };
      return baseStreamDeckAdapter.resume();
    },
    rate(value) {
      const res = baseStreamDeckAdapter.rate(value);
      if (res?.ok) suggestionQuality.rateLatest(value);
      return res;
    }
  };
  streamDeckController = createStreamDeckSuggestionsController({ adapter: streamDeckAdapter });
  if (process.env.FF_STREAM_DECK_BRIDGE !== '0') {
    try {
      const envPort = Number.parseInt(process.env.FF_STREAM_DECK_PORT || '0', 10);
      const sdPort = Number.isInteger(envPort) && envPort >= 1024 && envPort <= 65535 ? envPort : 0;
      const srv = createStreamDeckSuggestionsServer({
        controller: streamDeckController,
        host: '127.0.0.1',
        port: sdPort
      });
      streamDeckServer = srv;
      void srv.start().then(info => {
        if (ended) {
          void srv.stop().catch(() => {});
          return;
        }
        streamDeckInfo = info;
        srv.server.unref?.();
        const explicitRuntime = process.env.FF_STREAM_DECK_RUNTIME_FILE?.trim();
        const targetFile = explicitRuntime || (!modeDesktopDemo && process.env.LOCALAPPDATA
          ? join(process.env.LOCALAPPDATA, 'FfAssistant-P0', 'stream-deck-suggestions.json')
          : '');
        if (targetFile) {
          try {
            mkdirSync(dirname(targetFile), { recursive: true, mode: 0o700 });
            writeFileSync(targetFile, JSON.stringify({
              schemaVersion: 1,
              origin: info.origin,
              header: info.header,
              session: srv.sessionToken,
              pid: process.pid,
              manifest: buildStreamDeckButtonManifest({ origin: info.origin })
            }, null, 2), { mode: 0o600 });
            streamDeckRuntimeFile = targetFile;
          } catch {}
        }
      }).catch(() => {
        streamDeckServer = null;
        streamDeckInfo = null;
      });
    } catch {
      streamDeckServer = null;
      streamDeckInfo = null;
    }
  }
}
syncAudioProbe();
syncBudgetProbe();
refreshStorageProbe();
import {analyzeHistory,dueBrief,replyLanguage,faithful,historyAnswer} from './productivity/decision-history.mjs';
const shownBriefs=new Set();
function projectHistory(client,project,transcript=''){
  const notes=(notionService?.projectNotes?.(client,project)||[]).filter(n=>!n.startAt||Date.parse(n.startAt)<=Date.now());
  return analyzeHistory({notes,client,project,transcript});
}
if(modeDesktop&&!technical&&notionService)setInterval(()=>{
  if(ended||!liveControls.admits('notion-brief')||process.env.FF_PRIVATE_DISPLAY==='1')return;
  const client=notionService.status().pinnedClient;
  if(!client)return;
  while(shownBriefs.size>=512)shownBriefs.delete(shownBriefs.values().next().value);
  const event=dueBrief(notionService.projectNotes(client,'',{calendar:true}),Date.now(),shownBriefs);
  if(event)emit({type:'project.brief',client,project:event.project,text:projectHistory(client,event.project).brief});
},15000).unref();
const getProductivityTranscript = () => {
  const fb = desktop?.getEmotionFallbackContext?.({ maxChars: 14000 })?.text || '';
  if (fb.trim()) return fb;
  return modeDesktopDemo
    ? 'Marek: Cel spotkania to potwierdzenie zakresu MVP.\nAnna: Wyślemy specyfikację do 2026-12-12.\nPiotr: Trzeba zdecydować czy opcja A czy opcja B.\nKlient: Mamy ryzyko opóźnienia API?'
    : '';
};
const productivitySuite = modeDesktop
  ? createProductivitySuite({
      emit,
      getTranscript: getProductivityTranscript,
      getMeetingMeta: () => ({
        title: desktop?.getWindowTitle?.() || '',
        client: notionService?.status?.()?.pinnedClient || '',
        meetingId: meetingMemory?.getStats?.()?.meetingId || ''
      })
    })
  : null;
if (modeDesktop && !modeDesktopDemo && desktop?.warmUp) {
  setImmediate(() => {
    if (!ended && !desktopReader?.busy) desktop.warmUp();
  });
}
if (!technical && modeDesktop && !modeDesktopDemo && notionService && runtimeNotionToken && process.env.FF_NOTION_AUTO_SYNC !== '0') {
  setTimeout(() => {
    if (ended) return;
    void (async () => {
      try {
        const hyd = await notionService.hydrateFromCache();
        if (ended) return;
        if (hyd?.hydrated) {
          emit({ type: 'notion.status', ...hyd });
          setTimeout(() => {
            if (ended) return;
            void notionService.sync().then(deltaRes => {
              if (!ended && deltaRes) emit({ type: 'notion.status', ...deltaRes });
            }).catch(() => {});
          }, 1200).unref?.();
          return;
        }
        const st0 = notionService.status();
        if (!st0.hasToken || st0.sourcesCount === 0 || st0.noteCount > 0 || st0.syncInProgress) return;
        const quickRes = await notionService.sync({ maxPagesPerSource: 20, maxBlockDepth: 1, maxBlocksPerPage: 80, maxRelationLookups: 20, fastWarmup: true });
        if (ended) return;
        const backgroundSyncPending = Boolean(quickRes?.ok && quickRes.indexComplete === false);
        emit({ type: 'notion.status', ...quickRes, backgroundSyncPending });
        if (backgroundSyncPending) {
          setTimeout(() => {
            if (ended) return;
            void notionService.sync().then(fullRes => {
              if (!ended && fullRes) emit({ type: 'notion.status', ...fullRes, backgroundSyncPending: false });
            }).catch(() => {});
          }, 500).unref?.();
        }
      } catch {}
    })();
  }, 250).unref?.();
}
let prewarmTimer = null;
if (!technical && modeDesktop && !modeDesktopDemo && generate?.prewarm) {
  setImmediate(() => { if (!ended) generate.prewarm(); });
  prewarmTimer = setInterval(() => {
    if (!ended) generate.prewarm();
  }, 40000);
  prewarmTimer.unref?.();
}
const heartbeat=createHeartbeatReporter({emit,intervalMs:1500,getStatus:()=>session.status});
let ended=false;
async function runEmotionAnalysis({ optIn = false, operationId = null, mode = 'analyze' } = {}) {
  const started = performance.now();
  const emotionLatency = { started };
  const emitEmotionError = (code) => {
    emit({
      type: 'hint.error',
      code,
      jobId: null,
      operationId: operationId || null,
      latency: { ...emotionLatency, ...(operationId ? { operationId } : {}), worker_ms: performance.now() - started }
    });
  };
  if (optIn !== true) {
    emitEmotionError('emotion_opt_in_required');
    return;
  }
  const {buildEmotionRequestPayload,extractEmotionModelOutput,validateAndNormalizeEmotionResult} =
    await import('./emotion/emotion-analyzer.mjs');
  if (ended) return;
  const snap = session.safeSnapshot({ windowSeconds: 60, maxChars: 12000 });
  let sourceText = snap.ok && snap.snapshot?.text ? snap.snapshot.text : '';
  let sourceMeetingId = snap.snapshot?.meetingId || 'desktop-emotion';
  if (!sourceText.trim() && modeDesktop && desktop?.getEmotionFallbackContext) {
    const fb = desktop.getEmotionFallbackContext({ maxChars: 12000 });
    if (fb?.text && fb.text.trim()) {
      sourceText = fb.text;
      sourceMeetingId = fb.meetingId || sourceMeetingId;
    }
  }
  if (!sourceText.trim() && modeDesktopDemo) {
    sourceText = 'Testowe wdrożenie jest gotowe.\nJakie są następne kroki?';
  }
  if (!sourceText.trim()) {
    emitEmotionError('empty_context');
    return;
  }
  const built = buildEmotionRequestPayload(sourceText, mode);
  if (!built.ok) {
    emitEmotionError(built.code);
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
    const openaiKey = runtimeOpenAiKey || process.env.OPENAI_API_KEY?.trim();
    if (!openaiKey) {
      emitEmotionError('ai_unauthorized');
      return;
    }
    const allowance = budgetGuard ? budgetGuard.reserve({ meetingId: sourceMeetingId, context: sourceText, maxOutputTokens: 700 }) : null;
    if (allowance && !allowance.ok) {
      emitEmotionError(allowance.code);
      return;
    }
    let settled = false;
    const reqStarted = performance.now();
    const genTimings = {};
    try {
      const reqBody = {
        model: process.env.FF_OPENAI_MODEL || 'gpt-5.4-mini',
        store: false,
        max_output_tokens: 700,
        input: built.messages
      };
      let decoded;
      if (typeof generate?.postJson === 'function') {
        decoded = await generate.postJson({ body: reqBody, timeoutMs: 20000, maxBytes: 131072, timings: genTimings });
      } else {
        const response = await fetch('https://api.openai.com/v1/responses', {
          method: 'POST',
          signal: AbortSignal.timeout(20000),
          headers: { Authorization: `Bearer ${openaiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(reqBody)
        });
        genTimings.headers_ms = performance.now() - reqStarted;
        if (!response.ok) {
          if (response.status === 401 || response.status === 403) throw Error('openai_unauthorized');
          if (response.status === 429) throw Error(await rateLimitErrorCode(response));
          throw Error('openai_request_failed');
        }
        const rawPayload = await response.text();
        if (rawPayload.length > 131072) throw Error('oversized_response');
        decoded = JSON.parse(rawPayload);
        if (decoded?.status && decoded.status !== 'completed') throw Error('incomplete_response');
      }
      emotionLatency.generation_ms = performance.now() - reqStarted;
      if (typeof genTimings.headers_ms === 'number') emotionLatency.headers_ms = genTimings.headers_ms;
      if (typeof genTimings.socket_reused === 'boolean') emotionLatency.socket_reused = genTimings.socket_reused;
      const usage = decoded?.usage ?? null;
      if (allowance && !budgetGuard.settle({ reservationId: allowance.reservationId, usage })) {
        emitEmotionError('budget_unavailable');
        return;
      }
      settled = true;
      const extracted = extractEmotionModelOutput(decoded);
      if (!extracted.ok) throw Error(extracted.code);
      rawModelOutput = extracted.text;
    } catch (cause) {
      emotionLatency.generation_ms = performance.now() - reqStarted;
      if (typeof genTimings.headers_ms === 'number') emotionLatency.headers_ms = genTimings.headers_ms;
      if (typeof genTimings.socket_reused === 'boolean') emotionLatency.socket_reused = genTimings.socket_reused;
      if (allowance && !settled) {
        const preFirstByte = !(typeof genTimings.headers_ms === 'number' && Number.isFinite(genTimings.headers_ms) && genTimings.headers_ms >= 0);
        budgetGuard.settle({ reservationId: allowance.reservationId, ...(preFirstByte ? { refund: true } : {}) });
      }
      const code = cause?.message === 'openai_unauthorized' ? 'ai_unauthorized'
        : cause?.message === 'openai_rate_limited' ? 'ai_rate_limited'
        : cause?.message === 'openai_quota_exhausted' ? 'ai_quota_exhausted'
        : cause?.message === 'emotion_action_rejected' ? 'emotion_action_rejected'
        : cause?.message === 'emotion_invalid_response' ? 'emotion_invalid_response'
        : (cause?.message === 'openai_timeout' || cause?.name === 'TimeoutError') ? 'ai_timeout' : 'ai_unavailable';
      emitEmotionError(code);
      return;
    }
  }
  const validated = validateAndNormalizeEmotionResult(rawModelOutput, sourceText, { optIn: true });
  if (!validated.ok) {
    emitEmotionError(validated.code);
    return;
  }
  emit({
    schemaVersion: 1,
    type: 'emotion.ready',
    operationId: operationId || null,
    origin,
    ephemeralOnly: true,
    disclaimer: validated.disclaimer,
    result: validated.result,
    latency: { ...emotionLatency, ...(operationId ? { operationId } : {}), worker_ms: performance.now() - started }
  });
}
async function stop(){
  if(ended) return;
  ended=true;
  manualPriority.cancel();
  clearInterval(prewarmTimer);
  heartbeat.stop();
  freshness.stop();
  productivitySuite?.stop?.();
  automatic?.stop();
  autoService?.stop();
  let stopTimer = null;
  try {
    await Promise.race([
      Promise.resolve(desktop?.stop?.()),
      new Promise(resolve => {
        stopTimer = setTimeout(resolve, 12000);
        stopTimer.unref?.();
      })
    ]);
  } catch {} finally {
    if (stopTimer) clearTimeout(stopTimer);
  }
  notionService?.clear?.({ preserveDiskCache: true });
  if (streamDeckRuntimeFile) {
    try { unlinkSync(streamDeckRuntimeFile); } catch {}
    streamDeckRuntimeFile = null;
  }
  if (streamDeckServer) {
    try { await streamDeckServer.stop(); } catch {}
    streamDeckServer = null;
    streamDeckInfo = null;
  }
  ttsStreamCoordinator?.abort?.();
  audioTtsService?.endSession?.();
  audioPlayerBridge?.close?.();
  openAiTtsClient?.close?.();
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
emit({type:'session.status',status:modeLive?'connecting':'connected',reasonCode:modeDemoOpenAI?'synthetic_openai':modeDemo?'synthetic_demo':'live_start',gapDetected:false,
  ...(modeDesktop && !modeDesktopDemo && process.env.FF_LATENCY==='1'
    ? {nodeStartupMs:Math.round(process.uptime()*1000)} : {})});
if (budgetStartupError) {
  emit({ type: 'budget.status', ok: false, code: budgetStartupError });
}
heartbeat.start();
const rl=createInterface({input:process.stdin,crlfDelay:Infinity});
let desktopWorkQueue = Promise.resolve();
const enqueueDesktopWork = fn => {
  const next = desktopWorkQueue.then(fn, fn);
  desktopWorkQueue = next.catch(() => {});
  return next;
};
let notionWorkQueue = Promise.resolve();
let notionPending=0;
const enqueueNotionWork = (failure,fn) => {
  const reject=code=>{if(!ended)emit({...failure,ok:false,code})};
  if(notionPending>=16){reject('busy');return}
  notionPending++;
  notionWorkQueue=notionWorkQueue.then(fn).catch(()=>reject('notion_unavailable')).finally(()=>{notionPending--});
};
rl.on('line',async line=>{
  if(ended) return;
  if (modeDesktop) {
    // PowerShell 5.1 can prefix redirected stdin with a UTF-8 BOM. Normalize before all routing and consent checks.
    if (line.charCodeAt(0) === 0xfeff) line = line.slice(1);
    // Keep the acceptance profile allowlisted, including when started without the UI.
    if (technical && !acceptsTechnicalCommand(line)) {
      const operationId = line.trim().split(/\s+/).find(p => /^[a-f0-9]{32}$/.test(p));
      if (operationId) emit({type:'desktop.error',operationId,code:'technical_profile'});
      return;
    }
    const trimmed = line.trim();
    if (!trimmed) return;
    if (LIVE_CONTROL_ACTIONS.includes(trimmed)) {
      if (trimmed === 'live-pause') { ttsStreamCoordinator?.abort?.(); desktopReader?.resetPassive?.(); liveControls.pause(); }
      else if (trimmed === 'live-resume') liveControls.resume();
      else if (trimmed === 'audio-stop') { ttsStreamCoordinator?.abort?.(); liveControls.stopAudio(); }
      else if (trimmed === 'audio-mute') { ttsStreamCoordinator?.abort?.(); liveControls.mute(); syncAudioProbe(); }
      else if (trimmed === 'audio-unmute') { liveControls.unmute(); syncAudioProbe(); }
      else liveControls.report('status');
      return;
    }
    // FF-125: while Live is paused no command may start a new request.
    const verb = trimmed.split(/\s+/, 1)[0];
    if (!liveControls.admits(verb)) {
      const operationId = trimmed.split(/\s+/).find(p => /^[a-f0-9]{32}$/.test(p));
      if (operationId) emit({ type: 'desktop.error', operationId, code: 'live_paused' });
      else liveControls.report('blocked');
      return;
    }
    if (trimmed.length <= 520) {
      const [action, first, second, third, fourth, ...rest] = trimmed.split(/\s+/);
      if (!rest.length) {
        if (action === 'stop' && !first) { await stop(); return; }
        if (action === 'cancel' && !first) { ttsStreamCoordinator?.abort?.(); manualPriority.cancel(); desktop?.cancel?.(); return; }
        if (action === 'auto-stop' && !first) { automatic?.stop(); return; }
        if (action === 'auto-pause' && !first) { automatic?.pause(); return; }
        if (action === 'auto-resume' && !first) { automatic?.resume(); return; }
        if(action==='health-sample'&&!first&&desktop){emit({type:'health.sample',readerWarning:readerWarning(desktopReader,desktop.captureStats().captureTrend),children:desktopReader?.childIds?.()||[]});return}
        if(action==='health-export'&&!first&&desktop){emit({type:'health.export',ok:monitor.exportReport()});return}
        if(action==='health-repair'&&!first&&desktop){
          const ok=!!desktopReader?.resetCircuit&&!desktopReader.busy&&!automatic?.isActive()&&monitor.snapshot().state==='idle';
          if(ok){desktopReader.resetCircuit();desktopReader.resetPassive();desktopReader.warmUp?.();monitor.incident('repair')}
          emit({type:'health.repair',ok});return;
        }
        if (action === 'stats' && !first && desktop) {
          refreshStorageProbe();
          syncAudioProbe();
          const diagSnap = diagnosticPanel.snapshot();
          const qualSummary = suggestionQuality.summarize({ includeEmptyCategories: false });
          const sdStatus = streamDeckController ? streamDeckController.getStatus() : null;
          emit({
            type: 'desktop.stats',
            reliability: monitor.snapshot(),
            ...health.summary(),
            ...desktop.captureStats(),
            ...automatic?.ratings(),
            diagnosticPanel: diagSnap,
            diagnosticSummary: diagnosticPanel.formatSummary(),
            suggestionQuality: qualSummary,
            streamDeck: {
              enabled: Boolean(streamDeckController),
              ready: Boolean(streamDeckInfo?.origin),
              origin: streamDeckInfo?.origin ?? null,
              header: 'X-FF-Suggestions',
              suggestionsState: sdStatus?.suggestionsState ?? 'off',
              hasOffer: Boolean(sdStatus?.hasOffer),
              offerCategory: sdStatus?.offerCategory ?? null,
              kvmReconnectCount: sdStatus?.kvmReconnectCount ?? 0
            }
          });
          return;
        }
        if (['helpful','unhelpful'].includes(action) && !first) {
          const rated = automatic?.rate(action) === true;
          if (rated) suggestionQuality.rateLatest(action);
          emit({type:'desktop.rating',ok:rated});
          return;
        }
        if (action === 'hotkeys-status' && ['ok','reregistered','failed'].includes(first || '') && !second) {
          diagnosticPanel.setProbe('hotkeys', first);
          return;
        }
        if (action === 'streamdeck-reconnect' && !first) {
          streamDeckController?.notifyUsbReconnect?.();
          return;
        }
        if (action === 'auto-mute' && !first) { automatic?.mute(); return; }
        // FF-116: the user clicked (or closed) the discreet offer. Only an offer id is accepted.
        if (action === 'auto-accept' && /^o\d{1,6}$/.test(first || '') && !second) { void automatic?.accept(first); return; }
        if (action === 'auto-dismiss' && /^o\d{1,6}$/.test(first || '') && !second) { automatic?.dismiss(first); return; }
        if (action === 'prewarm' && !first) { generate?.prewarm?.(); return; }
        if (action === 'notion-status' && !first && notionService) { emit({ type: 'notion.status', ...notionService.status() }); return; }
        if (action === 'memory-status' && !first && meetingMemory) { emit({ type: 'memory.status', ...meetingMemory.getStats() }); return; }
        if (action === 'memory-refresh' && !first) { void desktop?.refreshMemorySilently?.().catch(() => {}); return; }
        if (action === 'audio-optin' && (first === 'on' || first === 'off') && !second) {
          const enabled = first === 'on';
          if (!enabled) ttsStreamCoordinator?.abort?.();
          const res = audioTtsService ? audioTtsService.setAutomatic(AUDIO_SESSION_ID, enabled) : { ok: false, code: 'audio_unavailable' };
          syncAudioProbe();
          emit({ type: 'session.action', action: 'audio-optin', accepted: Boolean(res?.ok), automatic: Boolean(res?.automatic) });
          return;
        }
        if (action === 'window-context' && first && !second) {
          if (desktop && typeof desktop.setWindowTitle === 'function') {
            if (first === 'clear') desktop.setWindowTitle('');
            else if (/^[A-Za-z0-9+/=]{1,360}$/.test(first)) {
              try { desktop.setWindowTitle(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(first, 'base64'))); } catch {}
            }
          }
          return;
        }
        if (action === 'boundary' && first && second && !third) { desktop.decideBoundary(first,second); return; }
        if (action === 'compare-preview' && /^[a-f0-9]{32}$/.test(first || '') && /^[a-f0-9-]{36}$/.test(second || '') && !third) {
          void desktop.verifyPreview(first, second);
          return;
        }
        if (action === 'decide' && first && second && (!third || /^\d{1,5}:\d{1,5}$/.test(third)) && !fourth) {
          let slice = null;
          if (third) {
            const [sStr, eStr] = third.split(':');
            slice = { start: Number.parseInt(sStr, 10), end: Number.parseInt(eStr, 10) };
          }
          desktop?.decide?.(first, second, slice);
          return;
        }
      }
    }
    if (line.startsWith('notion-write-inspect ')) {
      const iMatch = /^notion-write-inspect ([a-f0-9]{32}) ([A-Za-z0-9+/=]{4,8000})$/.exec(trimmed);
      if (!iMatch) return;
      let iPayload;
      try { iPayload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(iMatch[2], 'base64'))); } catch { return; }
      enqueueNotionWork({type:'notion.write_schema',operationId:iMatch[1]},async () => {
        if (ended) return;
        const {inspectNotionWriteTarget}=await import('./notion/notion-writer.mjs');
        if (ended) return;
        const insRes = await inspectNotionWriteTarget({
          token: runtimeNotionToken,
          demo: modeDesktopDemo,
          target: iPayload?.target
        });
        emit({ type: 'notion.write_schema', operationId: iMatch[1], ...insRes });
      });
      return;
    }
    if (line.startsWith('notion-write ')) {
      const wMatch = /^notion-write ([a-f0-9]{32}) ([A-Za-z0-9+/=]{4,48000})$/.exec(trimmed);
      if (!wMatch) return;
      let wPayload;
      try { wPayload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(wMatch[2], 'base64'))); } catch { return; }
      enqueueNotionWork({type:'notion.written',operationId:wMatch[1]},async () => {
        if (ended) return;
        const {commitNotionWrite}=await import('./notion/notion-writer.mjs');
        if (ended) return;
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
      });
      return;
    }
    if (line.startsWith('notion-') && !line.startsWith('notion-write') && notionService) {
      if (line.length > 1024) return;
      const [nAct, nArg1, nArg2] = trimmed.split(/\s+/);
      if (nAct === 'notion-reload' && !nArg1) {
        const st = notionService.reloadConfig(process.env.FF_NOTION_CONFIG_FILE?.trim() || '');
        emit({ type: 'notion.status', ...st });
        return;
      }
      if (nAct === 'notion-set-token' && nArg1 && !nArg2) {
        let nextTok = '';
        if (nArg1 !== 'clear') {
          try { nextTok = Buffer.from(nArg1, 'base64').toString('utf8'); } catch { return; }
        }
        runtimeNotionToken = modeDesktopDemo ? '' : nextTok.trim();
        const st = notionService.reloadConfig(process.env.FF_NOTION_CONFIG_FILE?.trim() || '', nextTok);
        emit({ type: 'notion.status', ...st });
        return;
      }
      if (nAct === 'notion-client' && nArg1 && !nArg2) {
        let clientName = '';
        try { clientName = Buffer.from(nArg1, 'base64').toString('utf8'); } catch { return; }
        desktop?.clearProgress?.();
        const st = notionService.setPinnedClient(clientName);
        emit({ type: 'notion.status', ...st });
        return;
      }
      if (nAct === 'notion-search' && /^[a-f0-9]{32}$/.test(nArg1 || '') && nArg2) {
        let params = {};
        try { params = JSON.parse(Buffer.from(nArg2, 'base64').toString('utf8')); } catch { return; }
        const res = notionService.searchManual({
          query: typeof params.query === 'string' ? params.query : '',
          client: typeof params.client === 'string' ? params.client : '',
          project: typeof params.project === 'string' ? params.project : '',
          dateFrom: typeof params.dateFrom === 'string' ? params.dateFrom : '',
          dateTo: typeof params.dateTo === 'string' ? params.dateTo : '',
          limit: Number.isInteger(params.limit) ? params.limit : 15
        });
        emit({ type: 'notion.results', operationId: nArg1, ...res });
        return;
      }
      if (nAct === 'notion-titles' && /^[a-f0-9]{32}$/.test(nArg1 || '')) {
        let query = '';
        if (nArg2) {
          try { query = Buffer.from(nArg2, 'base64').toString('utf8').slice(0, 120); } catch { return; }
        }
        const res = notionService.listTitles({ query, limit: 12 });
        emit({ type: 'notion.titles', operationId: nArg1, query, ...res });
        return;
      }
      if (nAct === 'notion-instant' && /^[a-f0-9]{32}$/.test(nArg1 || '') && nArg2) {
        let params = {};
        try { params = JSON.parse(Buffer.from(nArg2, 'base64').toString('utf8')); } catch { return; }
        const qText = typeof params.query === 'string' ? params.query.slice(0, 600) : '';
        const cl = typeof params.client === 'string' ? params.client.slice(0, 80) : '';
        const res = notionService.instantLookup({ queryText: qText, client: cl });
        emit({ type: 'notion.instant', operationId: nArg1, query: qText, ...res });
        return;
      }
      if (nAct === 'notion-outline' && /^[a-f0-9]{32}$/.test(nArg1 || '') && nArg2) {
        let params = {};
        try { params = JSON.parse(Buffer.from(nArg2, 'base64').toString('utf8')); } catch { return; }
        const res = notionService.getDocumentOutline({
          pageId: typeof params.pageId === 'string' ? params.pageId.slice(0, 64) : '',
          title: typeof params.title === 'string' ? params.title.slice(0, 160) : ''
        });
        emit({ type: 'notion.outline', operationId: nArg1, ...res });
        return;
      }
      if (nAct === 'notion-pin-doc' && nArg1 && !nArg2) {
        let params = {};
        try { params = JSON.parse(Buffer.from(nArg1, 'base64').toString('utf8')); } catch { return; }
        const nextList = Array.isArray(params.pinnedDocs) ? params.pinnedDocs : [];
        const st = notionService.setPinnedDocs(nextList);
        emit({ type: 'notion.status', ...st });
        return;
      }
      enqueueNotionWork({type:({'notion-test':'notion.connection','notion-discover':'notion.discovered','notion-brief':'notion.brief'})[nAct]||'notion.status',operationId:nArg1},async () => {
        if (ended) return;
        if (nAct === 'notion-sync' && (!nArg1 || nArg1 === 'force') && !nArg2) {
          const res = await notionService.sync({ force: nArg1 === 'force' });
          monitor.observe({type:'notion.sync',ok:res.ok});
          emit({ type: 'notion.status', ...res });
        } else if (nAct === 'notion-test' && !nArg1) {
          const res = await notionService.testConnection();
          emit({ type: 'notion.connection', ...res });
          emit({ type: 'notion.status', ...notionService.status() });
        } else if (nAct === 'notion-discover' && !nArg1) {
          const res = await notionService.discoverSources();
          emit({ type: 'notion.discovered', ...res });
          emit({ type: 'notion.status', ...notionService.status() });
        } else if (nAct === 'notion-brief' && /^[a-f0-9]{32}$/.test(nArg1 || '')) {
          let params = {};
          if (nArg2) {
            try { params = JSON.parse(Buffer.from(nArg2, 'base64').toString('utf8')); } catch { return; }
          }
          const res = await notionService.buildBrief({
            client: typeof params.client === 'string' ? params.client : '',
            project: typeof params.project === 'string' ? params.project : '',
            meetingTitle: typeof params.meetingTitle === 'string' ? params.meetingTitle : (desktop?.getWindowTitle?.() || ''),
            attendees: Array.isArray(params.attendees) ? params.attendees : [],
            queryText: typeof params.query === 'string' ? params.query : ''
          });
          const project=String(params.project||params.query||'').trim();
          const extra=res.ok&&project&&res.resolvedClient===notionService.status().pinnedClient&&notionService.projectNotes(res.resolvedClient,project).length
            ? projectHistory(res.resolvedClient,project).brief : '';
          emit({ type: 'notion.brief', operationId: nArg1, ...res,...(extra?{markdown:extra+'\n\n'+res.markdown}:{}) });
        }
      });
      return;
    }
    if (line.startsWith('audio-speak ')) {
      const aMatch = /^audio-speak ([a-f0-9]{32}) ([A-Za-z0-9+/=]{2,12000})$/.exec(trimmed);
      if (!aMatch) return;
      let speakText = '';
      try { speakText = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(aMatch[2], 'base64')).trim(); } catch { return; }
      if (!speakText || !audioTtsService) {
        emit({ type: 'audio.blocked', operationId: aMatch[1], code: 'audio_unavailable' });
        return;
      }
      void audioTtsService.speak({
        sessionId: AUDIO_SESSION_ID,
        mode: 'manual',
        manualApproved: true,
        replaceActive: true,
        text: speakText
      }).then(res => {
        if (!res?.ok && res?.code && res.code !== 'cancelled') {
          emit({ type: 'audio.blocked', operationId: aMatch[1], code: res.code });
        }
      }).catch(() => {});
      return;
    }
    if (desktop && typeof desktop.isBusy === 'function' && desktop.isBusy()) {
      const interactiveMatch = /^(?:hint\s+[a-zA-Z0-9_-]{1,40}\s+([a-f0-9]{32})\b|rerun\s+[a-zA-Z0-9_-]{1,40}\s+([a-f0-9]{32})\b|adhoc\s+([a-f0-9]{32})\b|wrapup\s+([a-f0-9]{32})\b|external\s+([a-f0-9]{32})\b)/.exec(trimmed);
      const pendingOpId = interactiveMatch ? (interactiveMatch[1] || interactiveMatch[2] || interactiveMatch[3] || interactiveMatch[4] || interactiveMatch[5] || '') : '';
      if (pendingOpId) {
        if (desktop.hasSeenOperation?.(pendingOpId)) return;
        emit({
          type: 'desktop.error',
          operationId: pendingOpId,
          code: 'busy',
          ...(desktop.hasReusableContext?.() ? { reusableContext: true } : {})
        });
        return;
      }
    }
    await enqueueDesktopWork(async () => {
      if (ended) return;
    if (trimmed.startsWith('auto-start ')) {
      // paid/notion: FF-116 asks first (a discreet offer, nothing sent before a click); paid-now/notion-now: send at once.
      // FF-119: an optional 6th field is the per-category profile (base64 JSON); an invalid one refuses the start.
      const startMatch = /^auto-start ([a-f0-9]{32}) (2|30|60|180) (local|paid|notion|paid-now|notion-now) ([a-z,]{1,80})(?: ([A-Za-z0-9+/=]{4,4096}))?$/.exec(trimmed);
      const profile = startMatch?.[5] ? parseProfileArg(startMatch[5]) : null;
      if (startMatch && startMatch[5] && !profile) {
        emit({ type: 'auto.status', token: startMatch[1], state: 'off', reason: 'invalid_profile' });
        return;
      }
      if (startMatch) {
        if (modeDesktopDemo) demoTick = 0;
        const ok = automatic?.start({
          token: startMatch[1],
          seconds: Number(startMatch[2]),
          paid: startMatch[3] !== 'local',
          notion: startMatch[3].startsWith('notion'),
          confirm: !startMatch[3].endsWith('-now'),
          // FF-114 / FF-RA-10: user speaker names come solely from explicit FF_SELF_NAMES configuration (no hardcoded personal name).
          selfNames: String(process.env.FF_SELF_NAMES ?? '').split(',').map(s => s.trim()).filter(s => /^[\p{L}][\p{L}' -]{0,39}$/u.test(s)).slice(0, 5),
          enabled: startMatch[4].split(','),
          profile
        });
        if (!ok) emit({ type: 'auto.status', token: startMatch[1], state: 'off', reason: 'unavailable' });
      }
      return;
    }
    if (productivitySuite && line.startsWith('closing-')) {
      const [cAct, cArg1] = line.trim().split(/\s+/);
      if (cAct === 'closing-config') {
        if (cArg1 === 'off') {
          productivitySuite.closingScheduler.configure({ durationMinutes: null });
          emit({ type: 'session.action', action: 'closing-config', accepted: true, minutes: 0 });
        } else if (/^\d{1,3}$/.test(cArg1 || '')) {
          const mins = Number.parseInt(cArg1, 10);
          if (mins >= 1 && mins <= 360) {
            productivitySuite.closingScheduler.configure({ durationMinutes: mins });
            emit({ type: 'session.action', action: 'closing-config', accepted: true, minutes: mins });
          }
        }
      } else if (cAct === 'closing-check') {
        const res = productivitySuite.closingScheduler.evaluateNow({
          trigger: cArg1 === 'post' ? 'post_meeting' : 'manual',
          force: cArg1 === 'post'
        });
        if (res && cArg1 === 'post') emit(res);
      }
      return;
    }
    if (productivitySuite && line.startsWith('productivity-')) {
      const pMatch = /^(productivity-analyze|productivity-weekly)\s+([a-f0-9]{32})(?:\s+([A-Za-z0-9+/=]{4,48000}))?$/.exec(line.trim());
      if (!pMatch) return;
      let pParams = {};
      if (pMatch[3]) {
        try { pParams = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(pMatch[3], 'base64'))); } catch { return; }
      }
      if (pMatch[1] === 'productivity-analyze') {
        const pinClient = (typeof pParams.client === 'string' && pParams.client) || notionService?.status?.()?.pinnedClient || '';
        let matchedSnippets = [];
        if (notionService && pinClient) {
          try {
            const sr = notionService.searchManual({ query: String(pParams.meetingTitle || ''), client: pinClient, limit: 8 });
            if (sr?.ok && Array.isArray(sr.items)) matchedSnippets = sr.items.filter(s => s.client === pinClient);
          } catch {}
        }
        const rep = productivitySuite.analyzePostMeeting({
          transcriptText: typeof pParams.transcriptText === 'string' ? pParams.transcriptText : '',
          meetingId: typeof pParams.meetingId === 'string' ? pParams.meetingId : '',
          meetingTitle: typeof pParams.meetingTitle === 'string' ? pParams.meetingTitle : (desktop?.getWindowTitle?.() || 'Spotkanie'),
          client: pinClient,
          project: typeof pParams.project === 'string' ? pParams.project : '',
          sourceUrl: typeof pParams.sourceUrl === 'string' ? pParams.sourceUrl : '',
          targetNoteBefore: typeof pParams.targetNoteBefore === 'string' ? pParams.targetNoteBefore : '',
          userSpeaker: typeof pParams.userSpeaker === 'string' ? pParams.userSpeaker : '',
          language: pParams.language === 'en' ? 'en' : 'pl',
          notionSnippets: matchedSnippets
        });
        const project=typeof pParams.project==='string'?pParams.project.trim():'';
        const history=projectHistory(pinClient,project,typeof pParams.transcriptText==='string'&&pParams.transcriptText?pParams.transcriptText:getProductivityTranscript());
        emit({ type: 'productivity.ready', operationId: pMatch[2], ...rep, projectReview:{summary:history.summary,checklist:history.checklist,draft:project&&history.all.length?history.draft.slice(0,6000):''} });
      } else {
        const wk = productivitySuite.getWeeklyDigest({ client: typeof pParams.client === 'string' ? pParams.client : '' });
        emit({ type: 'productivity.weekly', operationId: pMatch[2], ...wk });
      }
      return;
    }
    if (productivitySuite && line.startsWith('commitments-')) {
      const cmMatch = /^commitments-(query|confirm)\s+([a-f0-9]{32})\s+([A-Za-z0-9+/=_-]{1,8000})(?:\s+(accept|reject))?$/.exec(line.trim());
      if (!cmMatch) return;
      if (cmMatch[1] === 'query') {
        let qParams = {};
        try { qParams = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(cmMatch[3], 'base64'))); } catch { return; }
        const res = productivitySuite.commitments.query({
          view: typeof qParams.view === 'string' ? qParams.view : 'all',
          client: typeof qParams.client === 'string' ? qParams.client : ''
        });
        emit({ type: 'commitments.list', operationId: cmMatch[2], ...res });
      } else if (cmMatch[1] === 'confirm') {
        const res = productivitySuite.commitments.confirmDeadlineChange(cmMatch[3], cmMatch[4] !== 'reject');
        emit({ type: 'commitments.confirmed', operationId: cmMatch[2], ...res });
      }
      return;
    }
    if (productivitySuite && line.startsWith('followup-update ')) {
      const fMatch = /^followup-update\s+([a-f0-9]{32})\s+([A-Za-z0-9+/=]{4,24000})$/.exec(line.trim());
      if (!fMatch) return;
      let fp = {};
      try { fp = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(fMatch[2], 'base64'))); } catch { return; }
      if (fp.action === 'approve' && fp.meetingId && fp.updateId) {
        const res = productivitySuite.followUpEngine.setNotionUpdateApproval(fp.meetingId, fp.updateId, fp.approved !== false, { language: fp.language || 'pl' });
        emit({ type: 'followup.updated', operationId: fMatch[1], ...res });
      } else if (fp.action === 'email' && fp.meetingId) {
        const res = productivitySuite.followUpEngine.updateEmailDraft(fp.meetingId, { subject: fp.subject, body: fp.body, language: fp.language || 'pl' });
        emit({ type: 'followup.updated', operationId: fMatch[1], ...res });
      }
      return;
    }
    if (line.startsWith('external ')) {
      const eMatch = /^external ([a-f0-9]{32}) ([a-zA-Z0-9_-]{1,40}) (preview|fast)(?: (\+notion))?(?: ([a-zA-Z0-9_-]{2,32}|b64:[A-Za-z0-9+/=]{4,400}))? ([A-Za-z0-9+/=]{4,48000})$/.exec(line.trim());
      if (!eMatch) {
        const opMatch = /^external ([a-f0-9]{32})\b/.exec(line.trim());
        if (opMatch) emit({ type: 'desktop.error', operationId: opMatch[1], code: 'invalid_command' });
        return;
      }
      let extRole = null;
      if (eMatch[5]) {
        if (eMatch[5].startsWith('b64:')) {
          try { extRole = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(eMatch[5].slice(4), 'base64')); } catch { emit({ type: 'desktop.error', operationId: eMatch[1], code: 'invalid_command' }); return; }
        } else {
          extRole = eMatch[5];
        }
      }
      let extPayload;
      try { extPayload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(eMatch[6], 'base64'))); } catch { emit({ type: 'desktop.error', operationId: eMatch[1], code: 'invalid_command' }); return; }
      const textVal = typeof extPayload?.text === 'string' ? extPayload.text : '';
      const adHocInstr = typeof extPayload?.adHocInstruction === 'string' ? extPayload.adHocInstruction : null;
      const sourceKind = typeof extPayload?.sourceKind === 'string' ? extPayload.sourceKind : 'clipboard';
      const windowTitle = typeof extPayload?.windowTitle === 'string' ? extPayload.windowTitle : '';
      await manualPriority.run(eMatch[1], () => desktop.runExternalText(eMatch[2], eMatch[1], {
        text: textVal,
        fast: eMatch[3] === 'fast',
        adHocInstruction: adHocInstr,
        roleOverride: extRole,
        useNotion: eMatch[4] === '+notion',
        sourceKind,
        windowTitle
      }));
      return;
    }
    if (line.startsWith('wrapup ')) {
      const parts = line.trim().split(/\s+/);
      const opId = parts[1] || '';
      if (line.length > 4096) {
        if (/^[a-f0-9]{32}$/.test(opId)) emit({ type: 'desktop.error', operationId: opId, code: 'oversized_command' });
        return;
      }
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
          try { wuRefine = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(arg.slice(10), 'base64')); } catch { emit({ type: 'desktop.error', operationId: opId, code: 'invalid_command' }); return; }
        } else if (arg.startsWith('b64:')) {
          try { wuRole = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(arg.slice(4), 'base64')); } catch { emit({ type: 'desktop.error', operationId: opId, code: 'invalid_command' }); return; }
        } else if (/^[a-zA-Z0-9_-]{2,32}$/.test(arg)) {
          wuRole = arg;
        }
      }
      await manualPriority.run(opId, () => desktop.runWrapUp(opId, { roleOverride: wuRole, useNotion: wuUseNotion, modelOverride: wuModel, refineInstruction: wuRefine }));
      return;
    }
    if (line.startsWith('adhoc ')) {
      const match = /^adhoc ([a-f0-9]{32}) (preview|fast|rerun|notion|followup|refresh|refresh-fast)(?: (\+notion))?(?: (chunks[:=][A-Za-z0-9_,.-]{0,300}))?(?: ([a-zA-Z0-9_-]{2,32}|b64:[A-Za-z0-9+/=]{4,400}))?(?: (chunks[:=][A-Za-z0-9_,.-]{0,300}))? ([A-Za-z0-9+/=]{4,11000})$/.exec(line);
      if (!match) {
        const opMatch = /^adhoc ([a-f0-9]{32})\b/.exec(line.trim());
        if (opMatch) emit({ type: 'desktop.error', operationId: opMatch[1], code: 'invalid_command' });
        return;
      }
      const useNotion = match[3] === '+notion' || match[2] === 'notion';
      let roleOverride = null;
      if (match[5]) {
        if (match[5].startsWith('b64:')) {
          try { roleOverride = new TextDecoder('utf-8', {fatal:true}).decode(Buffer.from(match[5].slice(4), 'base64')); } catch { emit({ type: 'desktop.error', operationId: match[1], code: 'invalid_command' }); return; }
        } else {
          roleOverride = match[5];
        }
      }
      const chunkTok = match[4] || match[6] || null;
      const selectedChunkIds = chunkTok ? chunkTok.slice(7).split(',').map(x => x.trim()) : null;
      let instruction = '';
      try { instruction = new TextDecoder('utf-8', {fatal:true}).decode(Buffer.from(match[7], 'base64')); } catch { emit({ type: 'desktop.error', operationId: match[1], code: 'invalid_command' }); return; }
      if (match[2] === 'notion') await manualPriority.run(match[1], () => desktop.runNotionOnly('adhoc', match[1], { adHocInstruction: instruction, roleOverride }));
      else if (match[2] === 'followup') await manualPriority.run(match[1], () => desktop.followup(match[1], { adHocInstruction: instruction, roleOverride, useNotion }));
      else if (match[2] === 'rerun') await manualPriority.run(match[1], () => desktop.rerun('adhoc', match[1], { adHocInstruction: instruction, roleOverride, useNotion, ...(selectedChunkIds ? { selectedChunkIds } : {}) }));
      else await manualPriority.run(match[1], () => desktop.run('adhoc', match[1], {refresh:match[2].startsWith('refresh'),fast:match[2] === 'fast'||match[2] === 'refresh-fast', adHocInstruction:instruction, roleOverride, useNotion, ...(selectedChunkIds ? { selectedChunkIds } : {}) }));
      return;
    }
    if (line.startsWith('openai-set-key ') && line.length <= 1024) {
      const kArg = line.slice(15).trim();
      if (!/^[A-Za-z0-9+/=]{8,600}$/.test(kArg)) { emit({ type: 'session.action', action: 'openai-set-key', accepted: false }); return; }
      let nextKey = '';
      try { nextKey = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(kArg, 'base64')).trim(); } catch { emit({ type: 'session.action', action: 'openai-set-key', accepted: false }); return; }
      if (!nextKey) { emit({ type: 'session.action', action: 'openai-set-key', accepted: false }); return; }
      runtimeOpenAiKey = nextKey;
      generate?.setApiKey?.(nextKey);
      openAiTtsClient?.setApiKey?.(nextKey);
      emit({ type: 'session.action', action: 'openai-set-key', accepted: true });
      return;
    }
    if (line.length > 520) return;
    const desktopTokens = line.trim().split(/\s+/);
    const forceFull=['hint','rerun'].includes(desktopTokens[0])&&desktopTokens.at(-1)==='full-range';
    if(forceFull)desktopTokens.pop();
    let desktopChunkIds = null;
    if ((desktopTokens[0] === 'hint' || desktopTokens[0] === 'rerun') && desktopTokens.length > 3 && /^chunks[:=][A-Za-z0-9_,.-]{0,300}$/.test(desktopTokens.at(-1))) {
      desktopChunkIds = desktopTokens.pop().slice(7).split(',').map(x => x.trim());
    }
    const [action, first, second, third, fourth, ...rest] = desktopTokens;
    if (rest.length) return;
    if (action === 'memory-reset' && !first) {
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
    } else if (action === 'hint' && (!third || third === 'refresh' || third === 'refresh-fast' || third === 'fast' || (third === 'auto' && first === 'suggest-questions')) &&
        (!fourth || (third === 'auto' && first === 'suggest-questions' && (/^[a-zA-Z0-9_-]{2,32}$/.test(fourth) || /^b64:[A-Za-z0-9+/=]{4,400}$/.test(fourth))))) {
      let roleOverride = null;
      if (fourth) {
        if (fourth.startsWith('b64:')) {
          try { roleOverride = new TextDecoder('utf-8', {fatal:true}).decode(Buffer.from(fourth.slice(4), 'base64')); } catch { return; }
        } else {
          roleOverride = fourth;
        }
      }
      await manualPriority.run(second, () => desktop.run(first, second, {forceFull,refresh:third==='refresh'||third==='refresh-fast',fast:third==='refresh-fast'||third === 'fast' || third === 'auto', automatic:third === 'auto', roleOverride, ...(technical ? {useNotion:false} : {}), ...(desktopChunkIds ? { selectedChunkIds: desktopChunkIds } : {})}));
    }
    else if (action === 'rerun' && !third) await manualPriority.run(second, () => desktop.rerun(first, second, {forceFull,...(desktopChunkIds ? {selectedChunkIds:desktopChunkIds}:{})}));
    else if (action === 'emotion' && !third) await manualPriority.run(second || 'emotion', () => runEmotionAnalysis({ optIn: first === 'optin', operationId: second || null }));
    else if (action === 'reload-commands' && !first) {
      commandRegistry = loadCommandsFromFile(process.env.FF_COMMANDS_FILE);
      service.setCommandRegistry(commandRegistry);
      desktop.setCommandRegistry(commandRegistry);
      emit({ type: 'session.action', action: 'reload-commands', accepted: true, count: Object.keys(commandRegistry).length });
    }
    else if (action === 'budget-reload' && !first) {
      try {
        if (!modeDesktopDemo && budgetGuard && process.env.FF_LIVE_BUDGET_FILE?.trim()) {
          const nextCfg = readLiveBudgetConfig(process.env.FF_LIVE_BUDGET_FILE.trim());
          livePricingDaysLeft = pricingDaysLeftOf(nextCfg.pricing.validUntil);
          budgetGuard.reloadConfig(nextCfg);
          service.setBudgetGuard?.(budgetGuard);
          autoService?.setBudgetGuard?.(budgetGuard);
          audioTtsService?.setBudgetGuard?.(budgetGuard);
          syncBudgetProbe();
        }
        emit({ type: 'session.action', action: 'budget-reload', accepted: true });
      } catch {
        emit({ type: 'session.action', action: 'budget-reload', accepted: false });
      }
    }
    });
    return;
  }
  // Only a command ID and an optional random diagnostic ID (plus optional chunk selection for hint) are accepted.
  if(line.length > 360){emit({type:'command.error',code:'oversized_command'});return;}
  const rawTokens = line.trim().split(/\s+/);
  let selectedChunkIds = null;
  if (rawTokens[0] === 'hint' && rawTokens.length >= 3 && /^chunks[:=][A-Za-z0-9_,.-]{0,240}$/.test(rawTokens.at(-1))) {
    selectedChunkIds = rawTokens.pop().slice(7).split(',').map(x => x.trim());
  }
  const [action,argument,operationId,...rest]=rawTokens;
  if(rest.length || (operationId && ((action!=='hint' && action!=='emotion') || !/^[a-f0-9]{32}$/.test(operationId)))){
    emit({type:'command.error',code:'invalid_command'});return;
  }
  if(LIVE_CONTROL_ACTIONS.includes(action) && !argument){
    if(action==='live-pause')liveControls.pause();else if(action==='live-resume')liveControls.resume();
    else if(action==='audio-stop')liveControls.stopAudio();else if(action==='audio-mute')liveControls.mute();
    else if(action==='audio-unmute')liveControls.unmute();else liveControls.report('status');
    return;
  }
  if(!liveControls.admits(action)){emit({type:'hint.error',code:'live_paused',jobId:null});return;}
  const extendLatency = process.env.FF_LATENCY === '1';
  const latency = operationId ? {started:performance.now()} : undefined;
  function withLatency(message) {
    if (!latency) return message;
    return {
      ...message,
      latency: buildWorkerLatency(latency, { operationId, includeExtended: extendLatency })
    };
  }
  try {
    if(action==='hint') {
      const cmdIdArg = argument || 'answer-short';
      const deltaEmitter = createDeltaEmitter({ emit, operationId: operationId || null, commandId: cmdIdArg });
      let result;
      try {
        result = await service.request({
          commandId: cmdIdArg,
          ...(selectedChunkIds ? { selectedChunkIds } : {}),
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
