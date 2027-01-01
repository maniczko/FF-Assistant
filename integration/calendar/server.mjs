import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, resolve, extname } from 'node:path';
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, statSync, createReadStream } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import { createNotionClient } from '../notion/notion-client.mjs';
import { loadNotionSourcesConfigFromFile } from '../notion/notion-config.mjs';
import { createArchive, privateStore } from './archive.mjs';
import { analyze } from './analysis.mjs';
import { buildPreMeetingBrief } from '../notion/meeting-brief.mjs';
import { createProductivitySuite } from '../productivity/suite.mjs';
import { readCoachBudgetConfig, CoachBudgetGuard } from '../coach/coach-budget-guard.mjs';
import { CoachProfileVault } from '../coach/profile-vault.mjs';
import { TrainingPlanner } from '../coach/training-planner.mjs';
import { CoachOrchestrator } from '../coach/coach-orchestrator.mjs';
import { MockOfflineProvider, TerraTextProvider, AstraAudioProvider } from '../coach/speech-analysis-provider.mjs';
import {
  createCoachApiHandler,
  readCoachSettings,
  purgeExpiredCoachMedia
} from '../coach/explorer-coach-routes.mjs';
import { CoachNotionSyncService } from '../coach/notion-coach-sync.mjs';
import {
  listDriveRecordingsViaCli,
  downloadDriveMp3ViaCli,
  resolveLocalAudioForReport,
  discoverLocalAudioDirectories
} from '../coach/session-catalog.mjs';

async function loadCalendarDetails(archive, rows, { full = false, limit = 15 } = {}) {
  const out = [];
  for (const row of rows.slice(0, limit)) {
    try {
      const detail = await archive.getDetail(row.id, { full });
      out.push({ ...row, ...detail, id: row.id });
    } catch {
      out.push({ ...row });
    }
  }
  return out;
}

function combineMeetingTranscript(detail) {
  return [
    detail.decisions ? `## Decyzje\n${detail.decisions}` : '',
    detail.tasks ? `## Zadania\n${detail.tasks}` : '',
    detail.notes ? `## Notatki\n${detail.notes}` : '',
    detail.transcript ? `## Transkrypcja\n${detail.transcript}` : (detail.summary ? `## Podsumowanie\n${detail.summary}` : '')
  ].filter(Boolean).join('\n\n');
}

const assets = new Map([['/',['index.html','text/html']],['/calendar.css',['calendar.css','text/css']],['/ui.mjs',['ui.mjs','text/javascript']],['/dates.mjs',['dates.mjs','text/javascript']],['/coach-ui',['coach.html','text/html']],['/coach.css',['coach.css','text/css']],['/coach.mjs',['coach.mjs','text/javascript']],['/icons.mjs',['icons.mjs','text/javascript']]]);
async function readFavicon() {
  try {
    const text=(await readFile(new URL('./web/favicon.ico.b64',import.meta.url),'ascii')).replace(/\s/g,'');
    if (text.length !== 7984) return null;
    const bytes=Buffer.from(text,'base64');
    return createHash('sha256').update(bytes).digest('hex')==='7e4ac0683af5a478660351c4eda6e363735c4be9f96735d18270179bfeb52f69' ? bytes : null;
  } catch { return null; }
}

export async function serveCalendar(archive, ai, {socketPath, coachHandler = null, localAudioDirs = []}={}){
  const session = randomBytes(32).toString('hex');
  let aiPending = false;
  const server = http.createServer(async (req,res)=>{
    const origin = socketPath ? 'http://127.0.0.1' : 'http://127.0.0.1:'+server.address().port;
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'");
    if (req.headers.host !== new URL(origin).host || (req.headers.origin && req.headers.origin !== origin)) { res.writeHead(403).end(); return; }
    try {
      const reqUrl = new URL(req.url || '/', origin);
      // FF-255: playback of reading-score takes; the path comes from server-held state, never the request.
      if (req.method === 'GET' && reqUrl.pathname === '/coach-score-audio') {
        if (reqUrl.searchParams.get('t') !== session) { res.writeHead(403).end(); return; }
        if (typeof coachHandler !== 'function') { res.writeHead(404).end(); return; }
        const r = await coachHandler({ action: 'resolve_score_take', take: reqUrl.searchParams.get('take') || '', profileId: reqUrl.searchParams.get('profileId') || 'prywatne' });
        if (!r?.ok || !existsSync(r.path)) { res.writeHead(404).end(); return; }
        const size = statSync(r.path).size;
        const ext = extname(r.path).toLowerCase();
        const mime = ext === '.mp3' ? 'audio/mpeg' : (ext === '.m4a' ? 'audio/mp4' : 'audio/wav');
        res.writeHead(200, { 'Content-Type': mime, 'Content-Length': String(size), 'Accept-Ranges': 'none' });
        createReadStream(r.path).pipe(res);
        return;
      }
      if (req.method === 'GET' && reqUrl.pathname === '/favicon.ico') {
        const icon=await readFavicon();
        if (!icon) { res.writeHead(404).end(); return; }
        res.writeHead(200,{'Content-Type':'image/vnd.microsoft.icon'}).end(icon); return;
      }
      if (req.method === 'GET' && reqUrl.pathname === '/coach-audio') {
        if (reqUrl.searchParams.get('t') !== session) { res.writeHead(403).end(); return; }
        // FF-254: drill A/B takes are resolved from server-held state only (the request never carries a path).
        const drillTake = reqUrl.searchParams.get('drillTake');
        let audioPath = null;
        if (drillTake) {
          if (typeof coachHandler !== 'function') { res.writeHead(404).end(); return; }
          const r = await coachHandler({ action: 'resolve_drill_take', take: drillTake, profileId: reqUrl.searchParams.get('profileId') || 'prywatne' });
          audioPath = r?.ok ? r.path : null;
        } else {
          audioPath = resolveLocalAudioForReport({
            meetingId: reqUrl.searchParams.get('meetingId') || '',
            title: reqUrl.searchParams.get('title') || '',
            localDirs: localAudioDirs
          });
        }
        if (!audioPath || !existsSync(audioPath)) { res.writeHead(404).end(); return; }
        const st = statSync(audioPath);
        const total = st.size;
        const ext = extname(audioPath).toLowerCase();
        const mime = ext === '.wav' ? 'audio/wav' : (ext === '.m4a' ? 'audio/mp4' : 'audio/mpeg');
        const rangeHdr = String(req.headers.range || '');
        const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHdr);
        if (m) {
          const start = m[1] ? Math.min(total - 1, Number(m[1])) : 0;
          const end = m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
          res.writeHead(206, {
            'Content-Type': mime,
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Content-Length': String(Math.max(0, end - start + 1))
          });
          createReadStream(audioPath, { start, end }).pipe(res);
        } else {
          res.writeHead(200, {
            'Content-Type': mime,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(total)
          });
          createReadStream(audioPath).pipe(res);
        }
        return;
      }
      if (req.method === 'GET' && assets.has(reqUrl.pathname)) {
        const [file,type] = assets.get(reqUrl.pathname);
        const bytes = await readFile(new URL('./web/'+file,import.meta.url));
        res.writeHead(200,{'Content-Type':type+'; charset=utf-8'}).end(bytes); return;
      }
      if (req.method !== 'POST' || req.headers['x-ff-calendar'] !== session) { res.writeHead(403).end(); return; }
      let body='';
      req.setEncoding('utf8');
      for await (const chunk of req) {body+=chunk; if(body.length>100000) throw Error('request_too_large');}
      const args=JSON.parse(body||'{}');
      let result;
      switch (req.url) {
        case '/state': result={...archive.status(),rows:archive.entries(),prefs:await archive.getPrefs()}; break;
        case '/status': result=archive.status(); break;
        case '/refresh': void archive.refresh(); result=archive.status(); break;
        case '/prefs': await archive.savePrefs(args); result={ok:true}; break;
        case '/search': result=await archive.search(String(args.q||'')); break;
        case '/detail': {
          const d=await archive.getDetail(args.id,{full:args.full===true});
          result={...d, transcript:args.full ? d.transcript : d.transcript.slice(0,480),hasTranscript:Boolean(d.transcript || d.transcriptPage)};
          break;
        }
        case '/analyze':
          if (aiPending) throw Error('ai_busy');
          aiPending=true;
          try {result=await analyze({...ai,archive,ids:args.ids,question:args.question,includeTranscript:args.transcript===true});}
          finally {aiPending=false;}
          break;
        case '/brief': {
          const allRows = archive.entries();
          const wantedClient = typeof args.client === 'string' ? args.client.trim() : '';
          const wantedProject = typeof args.project === 'string' ? args.project.trim() : '';
          const idSet = Array.isArray(args.ids) && args.ids.length ? new Set(args.ids.map(String)) : null;
          const matching = allRows.filter(r => {
            if (idSet && !idSet.has(String(r.id))) return false;
            if (wantedClient && String(r.client || '').toLowerCase() !== wantedClient.toLowerCase()) return false;
            if (wantedProject && String(r.project || '').toLowerCase() !== wantedProject.toLowerCase()) return false;
            return true;
          });
          const details = await loadCalendarDetails(archive, matching, { full: false, limit: 12 });
          const knownClients = Array.from(new Set(allRows.map(r => r.client).filter(c => c && !/nie ustalono|do sprawdzenia/i.test(c))));
          result = buildPreMeetingBrief({
            client: wantedClient,
            project: wantedProject,
            meetingTitle: typeof args.meetingTitle === 'string' ? args.meetingTitle : '',
            knownClients,
            calendarDetails: details
          });
          break;
        }
        case '/productivity': {
          const allRows = archive.entries();
          const prodSuite = createProductivitySuite();
          const reqMode = args.mode === 'weekly' ? 'weekly' : 'meeting';
          if (reqMode === 'weekly') {
            const wantedClient = typeof args.client === 'string' ? args.client.trim() : '';
            const idSet = Array.isArray(args.ids) && args.ids.length ? new Set(args.ids.map(String)) : null;
            const matching = allRows.filter(r => {
              if (idSet && !idSet.has(String(r.id))) return false;
              if (wantedClient && String(r.client || '').toLowerCase() !== wantedClient.toLowerCase()) return false;
              return true;
            });
            const details = await loadCalendarDetails(archive, matching, { full: false, limit: 15 });
            const items = [];
            for (const d of details) {
              const rep = prodSuite.analyzePostMeeting({
                transcriptText: combineMeetingTranscript(d),
                meetingId: d.meetingId || d.id,
                meetingTitle: d.title,
                client: d.client || wantedClient,
                project: d.project || '',
                sourceUrl: d.notionUrl || '',
                userSpeaker: typeof args.userSpeaker === 'string' ? args.userSpeaker : '',
                language: args.language === 'en' ? 'en' : 'pl',
                dateIso: String(d.start || d.updated || '').slice(0, 10) || undefined
              });
              items.push({ id: d.id, title: d.title, client: d.client, dateIso: String(d.start || '').slice(0, 10), averageScore: rep.performance.averageScore });
            }
            const view = typeof args.view === 'string' ? args.view : 'all';
            result = {
              ok: true,
              mode: 'weekly',
              client: wantedClient || null,
              meetings: items,
              commitments: prodSuite.commitments.query({ view, client: wantedClient }),
              ...prodSuite.getWeeklyDigest({ client: wantedClient })
            };
          } else {
            const targetId = String(args.id || '');
            if (!targetId) throw Error('unknown_meeting');
            const detail = await archive.getDetail(targetId, { full: true });
            const row = allRows.find(r => r.id === targetId) || {};
            const combined = combineMeetingTranscript({ ...row, ...detail });
            result = prodSuite.analyzePostMeeting({
              transcriptText: combined,
              meetingId: detail.meetingId || targetId,
              meetingTitle: detail.title || row.title || 'Spotkanie',
              client: detail.client || row.client || '',
              project: detail.project || row.project || '',
              sourceUrl: row.notionUrl || '',
              targetNoteBefore: detail.summary || row.summary || '',
              userSpeaker: typeof args.userSpeaker === 'string' ? args.userSpeaker : '',
              language: args.language === 'en' ? 'en' : 'pl',
              dateIso: String(detail.start || row.start || '').slice(0, 10) || undefined
            });
          }
          break;
        }
        case '/coach':
          if (typeof coachHandler !== 'function') throw Error('coach_module_not_configured');
          result = await coachHandler(args);
          break;
        default: res.writeHead(404).end(); return;
      }
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(result));
    } catch (e) {
      const rawMsg = String(e?.message || '');
      const rawErrCode = typeof e?.errorCode === 'string' ? e.errorCode : '';
      let code = 'calendar_failed';
      if (e?.name === 'AbortError' || /operation was aborted|timed?\s*out/i.test(rawMsg)) {
        code = 'ai_request_timeout';
      } else if (/^[a-z0-9_:-]{3,64}$/i.test(rawErrCode)) {
        code = rawErrCode;
      } else if (/^[a-z0-9_:-]{3,64}$/i.test(rawMsg)) {
        code = rawMsg;
      } else if (/gdrive|oauth|unauth|401|invalid_grant/i.test(rawMsg)) {
        code = 'gdrive_auth_required';
      } else if (/enoent|wmf|audio|wav|mp3/i.test(rawMsg)) {
        code = 'audio_processing_failed';
      }
      res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:code}));
    }
  });
  await new Promise((ok,fail)=>{server.once('error',fail);if (socketPath) server.listen(socketPath,ok); else server.listen(0,'127.0.0.1',ok);});
  return {server,url:(socketPath ? 'http://127.0.0.1' : 'http://127.0.0.1:'+server.address().port)+'/#'+session};
}
export function resolveCoachBudgetFile(profileFolder, { bundledPath = resolve('config/coach-budget-2026-12-31.json'), envPath = process.env.FF_COACH_BUDGET_FILE, today } = {}) {
  if (envPath) return envPath;
  const fallbackBundled = existsSync(bundledPath) ? bundledPath : resolve('config/coach-budget-2026-12-13.json');
  if (!profileFolder || !existsSync(fallbackBundled)) return fallbackBundled;
  const userCopy = join(profileFolder, 'coach-budget.json');
  const validateOpts = today ? { today } : undefined;
  let needsSeed = !existsSync(userCopy);
  if (!needsSeed) {
    try {
      readCoachBudgetConfig(userCopy, validateOpts);
    } catch {
      needsSeed = true;
    }
  }
  if (needsSeed) {
    try {
      readCoachBudgetConfig(fallbackBundled, validateOpts);
      mkdirSync(profileFolder, { recursive: true });
      copyFileSync(fallbackBundled, userCopy);
    } catch {}
  }
  return existsSync(userCopy) ? userCopy : fallbackBundled;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const folder=join(process.env.LOCALAPPDATA,'FfAssistant-P0');
  const config=loadNotionSourcesConfigFromFile(process.env.FF_NOTION_CONFIG_FILE || join(folder,'notion-sources.json'));
  const token=process.env.NOTION_API_KEY||'';
  const client=token ? createNotionClient({token,minRequestIntervalMs:550}) : null;
  const archive=await createArchive({client,config,store:privateStore(join(folder,'Calendar'),token,config)});

  let coachHandler = null;
  try {
    const coachRoot = join(folder, 'Coach');
    mkdirSync(coachRoot, { recursive: true });
    const vaultKeyPath = join(coachRoot, 'vault-key.hex');
    const masterSecret = existsSync(vaultKeyPath)
      ? readFileSync(vaultKeyPath, 'utf8').trim()
      : (() => {
          const gen = randomBytes(32).toString('hex');
          writeFileSync(vaultKeyPath, gen, { encoding: 'utf8', mode: 0o600 });
          return gen;
        })();
    const vault = new CoachProfileVault({ rootDir: coachRoot, masterSecret });
    const coachCfgPath = resolveCoachBudgetFile(folder);
    const coachCfg = existsSync(coachCfgPath) ? readCoachBudgetConfig(coachCfgPath) : null;
    const budgetGuard = coachCfg ? new CoachBudgetGuard({ config: coachCfg, ledgerPath: join(coachRoot, 'coach-ledger.json') }) : null;
    const trainingPlanner = new TrainingPlanner({ vault });
    const provider = process.env.OPENAI_API_KEY
      ? new TerraTextProvider({ apiKey: process.env.OPENAI_API_KEY })
      : new MockOfflineProvider();
    const audioProvider = process.env.OPENAI_API_KEY
      ? new AstraAudioProvider({ apiKey: process.env.OPENAI_API_KEY })
      : null;
    const orchestrator = budgetGuard
      ? new CoachOrchestrator({
          budgetGuard,
          vault,
          provider,
          audioProvider,
          stateDir: join(coachRoot, 'jobs'),
          onProgressUpdated: ({ profileId: pId, report }) => {
            trainingPlanner.ingestReport({ profileId: pId, report });
          }
        })
      : null;
    void orchestrator?.resumeInterruptedJobs().catch(() => {});
    const settingsPath = join(coachRoot, 'coach-settings.json');
    const initialSettings = readCoachSettings(settingsPath);
    const indexCachePath = join(coachRoot, 'drive-recordings-index.json');
    const localRecDir = join(coachRoot, 'Recordings');
    const downloadsDir = join(process.env.USERPROFILE || '', 'Downloads');
    const localAudioDirs = discoverLocalAudioDirectories({
      baseLocalDirs: [localRecDir, downloadsDir, ...(initialSettings.customAudioDirs || [])]
    });
    const driveTokenRef = { value: String(process.env.GOOGLE_DRIVE_ACCESS_TOKEN || '') };
    const notionSources = Array.isArray(config?.sources) ? config.sources : [];
    const allowedTargetsByProfile = {};
    for (const src of notionSources) {
      if (src?.enabled === false) continue;
      const hint = String(src.clientHint || '').toLowerCase();
      if (hint.includes('onedynamics') && !allowedTargetsByProfile.onedynamics) allowedTargetsByProfile.onedynamics = src.id;
      if (hint.includes('alfavox') && !allowedTargetsByProfile.alfavox) allowedTargetsByProfile.alfavox = src.id;
      if (hint.includes('prywatne') && !allowedTargetsByProfile.prywatne) allowedTargetsByProfile.prywatne = src.id;
    }
    const notionSync = new CoachNotionSyncService({ vault, allowedTargetsByProfile });
    coachHandler = createCoachApiHandler({
      vault,
      budgetGuard,
      trainingPlanner,
      orchestrator,
      notionSync,
      notionSources,
      notionToken: token,
      recordingsDir: localRecDir,
      localAudioDirs,
      settingsPath,
      autoRecoverSpools: true,
      driveTokenRef,
      firefliesApiKey: process.env.FIREFLIES_API_KEY || '',
      driveListFn: () => listDriveRecordingsViaCli({
        indexCachePath,
        localDirs: [...localAudioDirs, ...(readCoachSettings(settingsPath).customAudioDirs || [])],
        driveAccessToken: driveTokenRef.value
      }),
      driveDownloadFn: (opts) => downloadDriveMp3ViaCli({
        ...opts,
        driveAccessToken: driveTokenRef.value
      })
    });
    try {
      purgeExpiredCoachMedia({ vault, recordingsDir: localRecDir, retentionDays: initialSettings.retentionDays });
      const purgeTimer = setInterval(() => {
        try {
          const st = readCoachSettings(settingsPath);
          purgeExpiredCoachMedia({ vault, recordingsDir: localRecDir, retentionDays: st.retentionDays });
        } catch {}
      }, 6 * 3600_000);
      if (typeof purgeTimer.unref === 'function') purgeTimer.unref();
    } catch {}
  } catch {}

  const coachSettingsForServer = readCoachSettings(join(folder, 'Coach', 'coach-settings.json'));
  const mainLocalAudioDirs = discoverLocalAudioDirectories({
    baseLocalDirs: [
      join(folder, 'Coach', 'Recordings'),
      join(process.env.USERPROFILE || '', 'Downloads'),
      ...(coachSettingsForServer.customAudioDirs || [])
    ]
  });
  const {url,server}=await serveCalendar(archive,{key:process.env.OPENAI_API_KEY,budgetPath:process.env.FF_LIVE_BUDGET_FILE,
    ledgerPath:process.env.FF_LIVE_LEDGER_PATH || join(folder,'acceptance-ledger.json'), model:process.env.FF_OPENAI_MODEL},{coachHandler, localAudioDirs: mainLocalAudioDirs});
  process.stdout.write(url+'\n');
  void archive.refresh();
  process.stdin.resume();
  process.stdin.on('end',()=>{server.closeAllConnections();process.exit(0);});
}
