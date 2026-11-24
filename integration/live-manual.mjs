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
import { createOpenAIHintGenerator } from './live/openai-hint-client.mjs';
import { ManualHintService } from './live/manual-hint-service.mjs';
import { createHeartbeatReporter } from './live/heartbeat.mjs';
import {readLiveBudgetConfig,LiveBudgetGuard} from './live/budget-guard.mjs';
import {HintFreshnessTracker} from './live/hint-freshness.mjs';
import {join} from 'node:path';
import {createWindowsTextReader} from './capture/windows-text-reader.mjs';
import {createDesktopReader} from './capture/desktop-reader.mjs';
import {createDesktopRequests} from './capture/desktop-requests.mjs';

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
const freshness=new HintFreshnessTracker();
if (modeDesktopDemo) {
  session = new DesktopSession();
  generate = async ({commandId}) => ({
    'answer-short':'Potwierdźmy właściciela i harmonogram testowego wdrożenia.',
    'ask-risk':'Które zależności mogą opóźnić testowe wdrożenie?',
    'next-step':'Ustalmy, kto potwierdzi termin testowego wdrożenia.'
  })[commandId];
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
  generate = createOpenAIHintGenerator({apiKey:openaiKey, model:process.env.FF_OPENAI_MODEL || 'gpt-5.4-mini', returnUsage:true});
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
    'next-step': 'Ustal, kto potwierdzi nowy termin i kiedy przekaże odpowiedź.'
  });
  if (modeDemo) generate=async ({commandId}) => responses[commandId];
  else {
    const openaiKey=process.env.OPENAI_API_KEY?.trim();
    if (!openaiKey) fail('Missing OPENAI_API_KEY (not printed).');
    try {
      const budgetConfig=readLiveBudgetConfig(process.env.FF_LIVE_BUDGET_FILE?.trim());
      if (budgetConfig.pricing.modelId !== (process.env.FF_OPENAI_MODEL || 'gpt-5.4-mini')) fail('Budget model differs from configured OpenAI model.');
      const ledgerPath=process.env.FF_LIVE_LEDGER_PATH || join(process.env.LOCALAPPDATA || process.env.HOME || '.', 'FfAssistant-Preview', 'Budzet', 'live-ledger.json');
      budgetGuard=new LiveBudgetGuard({config:budgetConfig,ledgerPath});
    } catch {fail('Live cost guard requires a fresh local FF_LIVE_BUDGET_FILE with official USD pricing. No API call performed.');}
    generate=createOpenAIHintGenerator({apiKey:openaiKey,model:process.env.FF_OPENAI_MODEL || 'gpt-5.4-mini',returnUsage:true});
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
  generate=createOpenAIHintGenerator({apiKey:openaiKey,model:process.env.FF_OPENAI_MODEL || 'gpt-5.4-mini',returnUsage:true});
}
const service=new ManualHintService({session,generate,enabled:true,maxRequests:modeDemoOpenAI?1:20,cooldownMs:8000,origin:modeDemo||modeDesktopDemo?'synthetic-fixture-only':'openai-manual',budgetGuard});
const desktop = modeDesktop ? createDesktopRequests({session,service,emit,demo:modeDesktopDemo,
  reader:modeDesktopDemo ? {
    capture:async()=>({ok:true,text:'Testowe wdrożenie jest gotowe.\nJakie są następne kroki?'}),
    stop() {}
  } : process.env.FF_CAPTURE_ENGINE === 'p08-clipboard' ? createWindowsTextReader() : createDesktopReader()}) : null;
const heartbeat=createHeartbeatReporter({emit,getStatus:()=>session.status});
let ended=false;
function stop(){
  if(ended) return;
  ended=true;
  heartbeat.stop();
  freshness.stop();
  desktop?.stop();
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
    if (line.length > 100) return;
    const [action, first, second, ...rest] = line.trim().split(/\s+/);
    if (rest.length) return;
    if (action === 'hint') await desktop.run(first,second);
    else if (action === 'decide') desktop.decide(first,second);
    else if (action === 'cancel' && !first) desktop.cancel();
    else if (action === 'stop' && !first) stop();
    return;
  }
  // Only a command ID and an optional random diagnostic ID are accepted.
  if(line.length > 200){emit({type:'command.error',code:'oversized_command'});return;}
  const [action,argument,operationId,...rest]=line.trim().split(/\s+/);
  if(rest.length || (operationId && (action!=='hint' || !/^[a-f0-9]{32}$/.test(operationId)))){
    emit({type:'command.error',code:'invalid_command'});return;
  }
  const latency = operationId ? {started:performance.now()} : undefined;
  function withLatency(message) {
    if (!latency) return message;
    const {snapshot_ms,worker_to_snapshot_ms,generation_ms}=latency;
    return {...message,latency:{operationId,snapshot_ms,worker_to_snapshot_ms,generation_ms,worker_ms:performance.now()-latency.started}};
  }
  try {
    if(action==='hint') {
      const result=await service.request({
        commandId:argument||'answer-short',latency,
        onAccepted: ({commandId,requestNumber,jobId})=>emit({type:'hint.started',commandId,requestNumber,jobId})
      });
      if(ended) return;
      if(result.ok) {freshness.accept(result.hint);emit(withLatency(result.hint));}
      else emit(withLatency({type:'hint.error',code:result.code,jobId:result.jobId??null}));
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
