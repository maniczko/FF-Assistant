import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import { createNotionClient } from '../notion/notion-client.mjs';
import { loadNotionSourcesConfigFromFile } from '../notion/notion-config.mjs';
import { createArchive, privateStore } from './archive.mjs';
import { analyze } from './analysis.mjs';

const assets = new Map([['/',['index.html','text/html']],['/calendar.css',['calendar.css','text/css']],['/ui.mjs',['ui.mjs','text/javascript']],['/dates.mjs',['dates.mjs','text/javascript']]]);
async function readFavicon() {
  try {
    const text=(await readFile(new URL('./web/favicon.ico.b64',import.meta.url),'ascii')).replace(/\s/g,'');
    if (text.length !== 7984) return null;
    const bytes=Buffer.from(text,'base64');
    return createHash('sha256').update(bytes).digest('hex')==='7e4ac0683af5a478660351c4eda6e363735c4be9f96735d18270179bfeb52f69' ? bytes : null;
  } catch { return null; }
}

export async function serveCalendar(archive, ai, {socketPath}={}) {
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
      if (req.method === 'GET' && req.url === '/favicon.ico') {
        const icon=await readFavicon();
        if (!icon) { res.writeHead(404).end(); return; }
        res.writeHead(200,{'Content-Type':'image/vnd.microsoft.icon'}).end(icon); return;
      }
      if (req.method === 'GET' && assets.has(req.url)) {
        const [file,type] = assets.get(req.url);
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
        default: res.writeHead(404).end(); return;
      }
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(result));
    } catch (e) {
      const code=/^[a-z_]{3,48}$/.test(e.message) ? e.message : 'calendar_failed';
      res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:code}));
    }
  });
  await new Promise((ok,fail)=>{server.once('error',fail);if (socketPath) server.listen(socketPath,ok); else server.listen(0,'127.0.0.1',ok);});
  return {server,url:(socketPath ? 'http://127.0.0.1' : 'http://127.0.0.1:'+server.address().port)+'/#'+session};
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const folder=join(process.env.LOCALAPPDATA,'FfAssistant-P0');
  const config=loadNotionSourcesConfigFromFile(process.env.FF_NOTION_CONFIG_FILE || join(folder,'notion-sources.json'));
  const token=process.env.NOTION_API_KEY||'';
  const client=token ? createNotionClient({token,minRequestIntervalMs:550}) : null;
  const archive=await createArchive({client,config,store:privateStore(join(folder,'Calendar'),token,config)});
  const {url,server}=await serveCalendar(archive,{key:process.env.OPENAI_API_KEY,budgetPath:process.env.FF_LIVE_BUDGET_FILE,
    ledgerPath:process.env.FF_LIVE_LEDGER_PATH || join(folder,'acceptance-ledger.json'), model:process.env.FF_OPENAI_MODEL});
  process.stdout.write(url+'\n');
  void archive.refresh();
  process.stdin.resume();
  process.stdin.on('end',()=>{server.closeAllConnections();process.exit(0);});
}
