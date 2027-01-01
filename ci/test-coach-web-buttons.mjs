import {CoachProfileVault} from '../integration/coach/profile-vault.mjs';
import {buildLocalCoachDraft} from '../integration/coach/coach-report-engine.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const repoRoot = path.resolve(import.meta.dirname, '..');
const edgePath = [
  path.join(process.env['ProgramFiles(x86)'] || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  path.join(process.env.ProgramFiles || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
].find((p) => p && fs.existsSync(p));

if (!edgePath) {
  throw new Error('Microsoft Edge executable not found.');
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-web-smoke-'));
const userDataDir = path.join(tmpDir, 'edge-profile');
fs.mkdirSync(userDataDir, { recursive: true });
const preCreatedRecDir = path.join(tmpDir, 'localappdata', 'FfAssistant-P0', 'Coach', 'Recordings');
fs.mkdirSync(preCreatedRecDir, { recursive: true });

let serverProc = null;
let edgeProc = null;

try {
  serverProc = spawn(process.execPath, [path.join(repoRoot, 'integration', 'calendar', 'server.mjs')], {
    cwd: repoRoot,
    env: {
      ...process.env,
      LOCALAPPDATA: path.join(tmpDir, 'localappdata'),
      FF_COACH_VAULT_KEY_OVERRIDE: '',
      NOTION_API_KEY: '',
      OPENAI_API_KEY: '',
      FIREFLIES_API_KEY: '',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const baseUrl = await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server.mjs startup timeout')), 10000);
    let buf = '';
    serverProc.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const m = buf.match(/^(http:\/\/127\.0\.0\.1:\d+\/#[a-f0-9]{64})/m);
      if (m) {
        clearTimeout(t);
        resolve(m[1]);
      }
    });
    serverProc.stderr.on('data', (chunk) => {
      const txt = chunk.toString('utf8');
      if (txt.trim()) process.stderr.write('[server] ' + txt);
    });
  });

  const coachUrl = baseUrl.replace('/#', '/coach-ui#');
  const response = await fetch(coachUrl, {signal:AbortSignal.timeout(6000)});
  assert.equal(response.status, 200, 'Coach server did not serve the page');
  await response.text();
  console.log('Local Coach server ready.');
  edgeProc = spawn(edgePath, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--window-size=1280,720',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: 'ignore' });

  let targets = [];
  let cdpPort = null;
  const cdpDeadline = Date.now() + 10000;
  while (Date.now() < cdpDeadline) {
    try {
      if (!cdpPort) {
        const activePortPath = path.join(userDataDir, 'DevToolsActivePort');
        if (fs.existsSync(activePortPath)) {
          const port = Number(fs.readFileSync(activePortPath, 'utf8').split(/\r?\n/, 1)[0]);
          if (Number.isInteger(port) && port > 0 && port <= 65535) cdpPort = port;
        }
      }
      if (!cdpPort) {
        await new Promise((r) => setTimeout(r, 200));
        continue;
      }
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
      if (res.ok) {
        const list = await res.json();
        const expected = new URL('about:blank');
        const hit = list.find((item) => {
          try {
            const actual = new URL(item.url);
            return item.type === 'page' && actual.origin === expected.origin && actual.pathname === expected.pathname;
          } catch { return false; }
        });
        if (hit?.webSocketDebuggerUrl) {
          targets = [hit];
          break;
        }
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.ok(targets.length > 0, 'Headless Edge CDP page target did not appear');

  console.log('Edge target ready.');
  const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let seq = 0;
  const pending = new Map();
  const exceptions = [];
  const consoleErrors = [];
  ws.addEventListener('message', (evt) => {
    const msg = JSON.parse(String(evt.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || 'CDP error'));
      else resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      exceptions.push(JSON.stringify(msg.params?.exceptionDetails || msg.params));
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      consoleErrors.push(JSON.stringify(msg.params.args));
    }
  });

  const cdp = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('Edge timeout at ' + method + ' (request ' + id + ')'));
    }, 30000);
    pending.set(id, {
      resolve(value) { clearTimeout(timer); resolve(value); },
      reject(err) { clearTimeout(timer); reject(err); }
    });
    ws.send(JSON.stringify({ id, method, params }));
  });

  await cdp('Runtime.enable');
  await cdp('Page.enable');
  // Start with a blank tab and dispatch exactly one navigation after attaching.
  await cdp('Network.enable');
  ws.addEventListener('message', evt => {
    const m=JSON.parse(String(evt.data));
    if(m.method==='Network.loadingFailed') console.log('Edge resource failed',m.params.type,m.params.errorText);
  });
  const nav = await cdp('Page.navigate', {url:coachUrl});
  assert.ok(!nav.errorText, 'Edge could not open Coach: '+nav.errorText);
  const loadingUntil = Date.now() + 15000;
  while (await cdp('Runtime.evaluate', {expression:'location.href==="about:blank"',returnByValue:true}).then(x=>x.result.value)) {
    assert.ok(Date.now() < loadingUntil, 'Edge has not committed the initial Coach page');
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  // CI runners often have Windows animations off, which Edge reports as prefers-reduced-motion.
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });

  const evalJs = async (expression) => {
    const res = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error(`Eval exception: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  };

  // Wait until coachNav buttons are rendered
  const navDeadline = Date.now() + 8000;
  while (Date.now() < navDeadline) {
    const cnt = await evalJs(`document.querySelectorAll('#coachNav [data-view]').length`);
    if (cnt >= 11) break;
    await new Promise((r) => setTimeout(r, 120));
  }
  const navState = await evalJs(`({ count: document.querySelectorAll('#coachNav [data-view]').length, path: location.pathname, readyState: document.readyState, title: document.title })`);
  assert.ok(navState.count >= 11, `Coach navigation did not become ready: ${JSON.stringify(navState)}; exceptions=${exceptions.length}, consoleErrors=${consoleErrors.length}`);
  // The target can be attached while Edge's first load is still committing, and the emulation set
  // above is then sometimes lost; make sure the page sees motion allowed before checking fades.
  const motionDeadline = Date.now() + 3000;
  while (await evalJs(`matchMedia('(prefers-reduced-motion: reduce)').matches`)) {
    assert.ok(Date.now() < motionDeadline, 'Could not emulate prefers-reduced-motion: no-preference');
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await new Promise((r) => setTimeout(r, 100));
  }

  console.log('Coach navigation ready.');
  const report = await evalJs(`(async () => {
    const clicked = [];
    const domViolations = [];
    const reportBarWrongViews = [];
    const glyphLabels = [];
    const viewsWithoutFade = [];
    const navBtns = Array.from(document.querySelectorAll('#coachNav [data-view]'));
    for (const btn of navBtns) {
      const viewName = btn.getAttribute('data-view');
      btn.click();
      clicked.push('nav:' + viewName);
      await new Promise((r) => setTimeout(r, 90));
      const bodyText = document.body.innerText || '';
      if (bodyText.includes('[object HTML') || bodyText.includes('[object HTMLElement')) {
        domViolations.push(viewName);
      }
      if (['audio_library', 'settings', 'api_usage', 'progress'].includes(viewName) && document.querySelector('.report-bar')) {
        reportBarWrongViews.push(viewName);
      }
      // R2-2: no button or label starts with an emoji or Unicode glyph icon.
      for (const node of document.querySelectorAll('#viewBody button, #viewBody .wallet-title, #viewBody .quote-box')) {
        const txt = (node.textContent || '').trim();
        if (/^(❚❚|[▶⏸■●✕✓⚠☀\u{1F319}])/u.test(txt)) glyphLabels.push(viewName + ':' + txt.slice(0, 30));
      }
      // R2-1: a newly opened view fades in over 200 ms.
      const vb = document.getElementById('viewBody');
      for (let w = 0; w < 20 && !vb.classList.contains('view-appear'); w++) await new Promise((r) => setTimeout(r, 50));
      if (!vb.classList.contains('view-appear') || getComputedStyle(vb).animationDuration !== '0.2s') viewsWithoutFade.push(viewName);
      // Click safe non-external buttons inside the rendered view (avoid OAuth loopback / destructive delete / recording mic)
      const viewButtons = Array.from(document.querySelectorAll('#viewBody button')).filter((b) => {
        if (b.disabled) return false;
        const txt = (b.textContent || '').trim();
        if (/Google|OAuth|Usu|Roz|Wyczy|Zamknij|Nagrywaj|Start|Stop/i.test(txt)) return false;
        return true;
      });
      for (const vb of viewButtons.slice(0, 6)) {
        vb.click();
        clicked.push('viewBtn:' + (vb.textContent || vb.id || 'btn').trim().slice(0, 40));
        await new Promise((r) => setTimeout(r, 60));
      }
    }
    const sdBtns = Array.from(document.querySelectorAll('#streamDeckGrid [data-sd]'));
    for (const sb of sdBtns) {
      sb.click();
      clicked.push('streamDeck:' + sb.getAttribute('data-sd'));
      await new Promise((r) => setTimeout(r, 60));
    }
    const profileSel = document.getElementById('profileSelect');
    if (profileSel && profileSel.options.length > 1) {
      for (let i = 0; i < profileSel.options.length; i++) {
        profileSel.selectedIndex = i;
        profileSel.dispatchEvent(new Event('change'));
        clicked.push('profile:' + profileSel.value);
        await new Promise((r) => setTimeout(r, 40));
      }
      profileSel.selectedIndex = 0;
      profileSel.dispatchEvent(new Event('change'));
    }
    const themeBtn = document.getElementById('themeToggle');
    let themeAfterToggle = null;
    let themeRestored = null;
    if (themeBtn) {
      themeBtn.click();
      clicked.push('themeToggle:1');
      await new Promise((r) => setTimeout(r, 40));
      themeAfterToggle = document.documentElement.getAttribute('data-theme');
      themeBtn.click();
      clicked.push('themeToggle:2');
      await new Promise((r) => setTimeout(r, 40));
      themeRestored = document.documentElement.getAttribute('data-theme');
    }
    const navIcons = Array.from(document.querySelectorAll('#coachNav .nav-ico'));
    const nativeAudioControlsCount = document.querySelectorAll('audio[controls]').length;
    const sidebar = document.getElementById('coachSidebar') || document.querySelector('.coach-sidebar');
    const sidebarRect = sidebar ? sidebar.getBoundingClientRect() : null;
    const sidebarScrollable = sidebar ? sidebar.scrollHeight > sidebar.clientHeight + 2 : false;
    return {
      navCount: navBtns.length,
      sdCount: sdBtns.length,
      clickedCount: clicked.length,
      clicked,
      domViolations,
      reportBarWrongViews,
      themeAfterToggle,
      themeRestored,
      glyphLabels,
      viewsWithoutFade,
      navSvgIcons: navIcons.filter((s) => s.querySelector('svg.ff-icon')).length,
      navTextIcons: navIcons.filter((s) => !s.querySelector('svg')).map((s) => s.textContent.trim()),
      themeToggleIcon: themeBtn ? (themeBtn.querySelector('svg.ff-icon')?.dataset.icon || '') + '|' + themeBtn.textContent.trim() : '',
      backLinkIcon: document.querySelector('header a.nav-link svg.ff-icon')?.dataset.icon || '',
      nativeAudioControlsCount,
      sidebarScrollHeight: sidebar ? sidebar.scrollHeight : 0,
      sidebarBottom: sidebarRect ? Math.round(sidebarRect.bottom) : 0,
      viewportHeight: window.innerHeight,
      sidebarScrollable,
      horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 2
    };
  })()`);

  assert.equal(report.navCount, 11, `Expected 11 Coach nav views, got ${report.navCount}`);
  assert.equal(report.sdCount, 6, `Expected 6 Stream Deck buttons, got ${report.sdCount}`);
  assert.deepEqual(report.domViolations, [], `Raw DOM object string found on views: ${report.domViolations.join(', ')}`);
  assert.deepEqual(report.reportBarWrongViews, [], `Report bar shown unexpectedly on: ${report.reportBarWrongViews.join(', ')}`);
  assert.equal(report.sidebarScrollable, false, `Sidebar clipped vertically at ${report.viewportHeight}px (scrollHeight=${report.sidebarScrollHeight})`);
  assert.ok(report.sidebarBottom <= report.viewportHeight, `Sidebar bottom (${report.sidebarBottom}) exceeds viewportHeight (${report.viewportHeight})`);
  assert.equal(report.horizontalOverflow, false, 'Horizontal overflow detected at 1280x720');
  assert.equal(report.themeAfterToggle, 'light', 'Expected themeToggle to switch to light');
  assert.equal(report.themeRestored, 'dark', 'Expected second themeToggle click to restore dark');
  assert.equal(report.nativeAudioControlsCount, 0, 'Native <audio controls> element must not be visible');
  // R2-1 / R2-2: the app's SVG icons instead of emoji and glyphs; views fade in.
  assert.equal(report.navSvgIcons, 11, `Expected 11 SVG navigation icons, got ${report.navSvgIcons}`);
  assert.deepEqual(report.navTextIcons, [], 'All navigation items use SVG icons');
  assert.equal(report.themeToggleIcon, 'sun|Jasny', 'Theme toggle shows the sun icon, not an emoji');
  assert.equal(report.backLinkIcon, 'prev', 'Back link shows the arrow icon');
  assert.deepEqual(report.glyphLabels, [], `Labels still start with a glyph: ${report.glyphLabels.join('; ')}`);
  assert.deepEqual(report.viewsWithoutFade, [], `Views without the 200 ms fade-in: ${report.viewsWithoutFade.join(', ')}`);
  // With reduced motion (as on a machine with Windows animations off) views and buttons do not move.
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  const stillMotion = await evalJs(`(() => {
    const vb = document.getElementById('viewBody');
    const b = document.querySelector('.coach-nav button');
    return getComputedStyle(vb).animationName + '|' + getComputedStyle(b).transitionDuration;
  })()`);
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  assert.match(stillMotion, /^none\|0s(, 0s)*$/, `Reduced motion still animates: ${stillMotion}`);

  // Verify embedded desktop WebView2 mode defaults to light theme & hides duplicate brand header
  console.log('Standalone Coach checks complete.');
  const embeddedUrl = coachUrl.replace('/coach-ui#', '/coach-ui?embedded=1#');
  // A dark theme remembered by an older build must not leak into the app's single light theme.
  await evalJs("localStorage.setItem('ff-coach-embedded-theme', 'dark')");
  await cdp('Page.navigate', { url: embeddedUrl });
  await new Promise((r) => setTimeout(r, 900));
  const embReport = await evalJs(`(() => ({
    embeddedAttr: document.documentElement.getAttribute('data-embedded'),
    themeAttr: document.documentElement.getAttribute('data-theme'),
    brandVisible: !!document.querySelector('header .brand') && getComputedStyle(document.querySelector('header .brand')).display !== 'none',
    backLinkVisible: !!document.querySelector('header a.nav-link') && getComputedStyle(document.querySelector('header a.nav-link')).display !== 'none',
    themeToggleVisible: !!document.getElementById('themeToggle') && getComputedStyle(document.getElementById('themeToggle')).display !== 'none'
  }))()`);
  assert.equal(embReport.embeddedAttr, '1', 'Embedded mode must set data-embedded=1');
  assert.equal(embReport.themeAttr, 'light', 'Embedded mode must default to light theme matching FF Assistant WPF');
  assert.equal(embReport.brandVisible, false, 'Embedded mode must hide duplicate brand header');
  assert.equal(embReport.backLinkVisible, false, 'Embedded mode must hide duplicate back link');
  assert.equal(embReport.themeToggleVisible, false, 'Embedded Coach follows the app theme: no own theme toggle');

  // FF Assistant at 150% scaling gives the embedded pages about 505-560 CSS px and, in a 780x680 px
  // window, 266 px of height (measured). The WebView is fitted to that visible area, so each page
  // must scroll as one and never be wider than the view.
  await cdp('Emulation.setDeviceMetricsOverride', { width: 520, height: 266, deviceScaleFactor: 1, mobile: false });
  await new Promise((r) => setTimeout(r, 400));
  const narrowCoach = await evalJs(`(() => {
    const sidebar = document.getElementById('coachSidebar');
    return {
      sidebarScrolls: sidebar.scrollHeight > sidebar.clientHeight + 2,
      navDirection: getComputedStyle(document.getElementById('coachNav')).flexDirection,
      horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1
    };
  })()`);
  assert.equal(narrowCoach.sidebarScrolls, false, 'Embedded Coach at 520 px: view list has its own scrollbar');
  assert.equal(narrowCoach.navDirection, 'row', 'Embedded Coach at 520 px: view list must wrap as a strip');
  assert.equal(narrowCoach.horizontalOverflow, false, 'Embedded Coach at 520 px overflows horizontally');

  // A real, isolated vault fixture exercises the same dashboard and profile transition as desktop.
  console.log('Embedded Coach ready.');
  const rootDir=path.join(tmpDir,'localappdata','FfAssistant-P0','Coach');
  const vault=new CoachProfileVault({rootDir,masterSecret:fs.readFileSync(path.join(rootDir,'vault-key.hex'),'utf8').trim()});
  const profileId='prywatne';
  const sample=buildLocalCoachDraft({profileId,meetingId:'ui-synthetic',userSpeaker:'Alpha',durationMs:35000,
    transcriptText:'Beta 00:01: Czy cena jest ostateczna?\nAlpha 00:04: Proponuję 20 PLN za test.\nBeta 00:28: Co obejmuje test?',
    rawAiReport:{executiveCoach:{rewrites:[{originalUtterance:'Proponuję 20 PLN za test.',improvedExecutiveVersion:'Za test proponuję 20 PLN.',weaknessReason:'Podaj zakres przed kwotą.'}]}}});
  sample.lesson.moments[0].wordTimes=['Proponuję','20','PLN','za','test.'].map((text,i)=>({text,startMs:4000+i*500,endMs:4400+i*500}));
  sample.focusPlan={items:[{title:'Utrzymaj głośność',exercise:'Powtórz odpowiedź',criterion:'Ostatnie słowo jest czytelne.'}],followUp:[]};
  sample.lesson.moments[0].wordDiagnostics={source:'astra',count:5};
  sample.audioCoverage={complete:true,confirmed:true,minutes:0.5,parts:[{kind:'overview',startMs:0,endMs:30000,state:'tokens',modelId:'fixture',audioTokens:200}]};
  sample.voiceReview={keep:[],practice:[{kind:'ending_fade',startMs:5000,endMs:5600,word:'test',source:'turn_checked',
    note:'Sprawdź energię frazy.',criterion:'Zachowaj słyszalność ostatniej sylaby.'}]};
  vault.saveEncryptedRecord({profileId,recordId:'smoke',payload:{report:sample,title:'Próba syntetyczna'}});
  const lesson=await evalJs(`(async()=>{
    const select=document.querySelector('#profileSelect');
    select.value='prywatne';
    select.dispatchEvent(new Event('change'));
    document.querySelector('[data-view="dashboard"]').click();
    const until=async fn=>{for(let i=0;i<80;i++){if(fn())return true;await new Promise(r=>setTimeout(r,75));}return false;};
    if(!await until(()=>document.querySelector('.lesson-panel'))) return {missing:true};
    const panel=document.querySelector('.lesson-panel');
    const result={overflow:document.documentElement.scrollWidth>window.innerWidth+1,focus:!!panel.querySelector('.spoken-line strong'),
      noFile:!!panel.querySelector('button[disabled]'),reaction:panel.innerText.includes('Co obejmuje test?')};
    const button=panel.querySelector('.btn-primary');
    button.focus();
    result.keyboard=document.activeElement===button;
    result.aligned=panel.querySelectorAll('[data-word-start]').length===5&&panel.innerText.includes('Czas oszacowany przez Astrę');
    const focusTitle=[...document.querySelectorAll('#viewBody .section-title')].find(h=>h.textContent==='Plan na jutro · 5 min');
    result.plan=!!focusTitle?.getClientRects().length&&focusTitle.parentElement.innerText.includes('Powtórz odpowiedź')&&
      !!focusTitle.parentElement.querySelector('button:not([disabled])');
    result.anchors=panel.innerText.includes('Potwierdzony czas i mówca');
    button.click();
    result.training=await until(()=>document.querySelector('#viewBody').innerText.includes('Nagraj próbę A'));
    const trainingLow = (document.querySelector('#viewBody').innerText || '').toLowerCase();
    result.abCriteria = !!document.querySelector('.practice-scenario') && trainingLow.includes('kryteria zaliczenia a/b:') && trainingLow.includes('cel czasu:');
    document.querySelector('[data-view="voice_coach"]').click();
    result.coverage=await until(()=>document.querySelector('#viewBody').innerText.includes('API potwierdziło użycie audio'));
    result.cue=document.querySelector('#viewBody').innerText.includes('Zachowaj słyszalność ostatniej sylaby.');
    document.querySelector('[data-view="dashboard"]').click();
    await until(()=>document.querySelector('.lesson-panel'));
    select.value='alfavox';
    select.dispatchEvent(new Event('change'));
    result.cleared=await until(()=>!document.querySelector('#viewBody').innerText.includes('Proponuję 20 PLN') && document.querySelector('#viewBody').childElementCount>0);
    return result;
  })()`);
  assert.deepEqual(lesson,{overflow:false,focus:true,noFile:true,reaction:true,keyboard:true,aligned:true,plan:true,anchors:true,training:true,abCriteria:true,coverage:true,cue:true,cleared:true});
  console.log('PASS: lesson, source reaction, spoken version, no-file fallback, keyboard, A/B, coverage, cue and profile isolation at 520 px.');

  // FF-257 UI gate: full report generated with NO API key (mock_offline) shows honest offline source label and zero invented scores
  const noKeyReport = buildLocalCoachDraft({
    profileId: 'alfavox',
    meetingId: 'ff257-ui-nokey',
    mode: 'audio_plus_transcript',
    hasAudio: true,
    userSpeaker: 'Alpha',
    durationMs: 30000,
    transcriptText: 'Alpha 00:02: Rekomenduję wdrożenie w poniedziałek.',
    acousticMetrics: { qualityGrade: 'good', snrDb: 22, clippingRatioPct: 0, paceWpm: null, pitchMeanHz: null },
    rawAiReport: null,
    aiProvider: 'mock_offline'
  });
  noKeyReport.analysisProvider = 'mock_offline';
  noKeyReport.analysisModelId = null;
  vault.saveEncryptedRecord({ profileId: 'alfavox', recordId: 'ff257_nokey', payload: { report: noKeyReport, title: 'Próba bez klucza API' } });
  const ff257Ui = await evalJs(`(async()=>{
    const until=async fn=>{for(let i=0;i<80;i++){if(fn())return true;await new Promise(r=>setTimeout(r,75));}return false;};
    const select=document.querySelector('#profileSelect');
    select.value='alfavox';
    select.dispatchEvent(new Event('change'));
    document.querySelector('[data-view="dashboard"]').click();
    await until(()=>document.querySelector('#viewBody').innerText.includes('Tryb podglądu offline'));
    const dashTxt = document.querySelector('#viewBody').innerText;
    document.querySelector('[data-view="voice_coach"]').click();
    await until(()=>((document.querySelector('#viewBody').textContent||'').toLowerCase()).includes('tryb podglądu lokalnego'));
    const voiceTxt = document.querySelector('#viewBody').textContent || '';
    return {
      simBanner: dashTxt.includes('Tryb podglądu offline (bez płatnego AI OpenAI)'),
      noFakeExecScore: dashTxt.includes('n/a') && !dashTxt.includes('3 / 5'),
      localVoiceTitle: voiceTxt.includes('Ocena emisji głosu - tryb podglądu lokalnego (bez oceny AI audio)'),
      noFakeVoiceScores: voiceTxt.includes('Dykcja: brak pomiaru · Intonacja: brak pomiaru · Energia końcówek: brak pomiaru'),
      noOpenAiSourceClaim: !voiceTxt.includes('OpenAI audio')
    };
  })()`);
  assert.deepEqual(ff257Ui, { simBanner: true, noFakeExecScore: true, localVoiceTitle: true, noFakeVoiceScores: true, noOpenAiSourceClaim: true });
  console.log('PASS FF-257 UI: no-key offline report displays honest local source label and zero invented scores.');

  // FF-247 UI gate: custom dark audio player (.ff-audio-player, zero native <audio controls>, dark palette #131420/#212336/#c6a9ff)
  // + real click on [00:08] timestamp badge seeks real WAV playback within +/- 1.0 s tolerance.
  const recDir = path.join(rootDir, 'Recordings');
  fs.mkdirSync(recDir, { recursive: true });
  const wavSr = 8000;
  const wavSec = 16;
  const wavSamples = wavSr * wavSec;
  const wavBuf = Buffer.alloc(44 + wavSamples * 2);
  wavBuf.write('RIFF', 0, 'ascii');
  wavBuf.writeUInt32LE(36 + wavSamples * 2, 4);
  wavBuf.write('WAVE', 8, 'ascii');
  wavBuf.write('fmt ', 12, 'ascii');
  wavBuf.writeUInt32LE(16, 16);
  wavBuf.writeUInt16LE(1, 20);
  wavBuf.writeUInt16LE(1, 22);
  wavBuf.writeUInt32LE(wavSr, 24);
  wavBuf.writeUInt32LE(wavSr * 2, 28);
  wavBuf.writeUInt16LE(2, 32);
  wavBuf.writeUInt16LE(16, 34);
  wavBuf.write('data', 36, 'ascii');
  wavBuf.writeUInt32LE(wavSamples * 2, 40);
  for (let i = 0; i < wavSamples; i += 1) {
    wavBuf.writeInt16LE(Math.round(6000 * Math.sin((2 * Math.PI * 220 * i) / wavSr)), 44 + i * 2);
  }
  fs.writeFileSync(path.join(recDir, 'ff247-player-audio.wav'), wavBuf);

  const ff247Report = buildLocalCoachDraft({
    profileId: 'onedynamics',
    meetingId: 'ff247-player-audio',
    mode: 'audio_plus_transcript',
    hasAudio: true,
    userSpeaker: 'Alpha',
    durationMs: wavSec * 1000,
    transcriptText: 'Alpha 00:02: Zaczynamy spotkanie od podsumowania.\nAlpha 00:08: Rekomenduję wdrożenie w poniedziałek za 20000 PLN.',
    acousticMetrics: { qualityGrade: 'good', snrDb: 28, clippingRatioPct: 0, paceWpm: 144, pitchMeanHz: 145 },
    rawAiReport: {
      voiceCoach: {
        subjectiveObservations: {
          dictionScore: 4,
          intonationScore: 4,
          sentenceEndingsQualityScore: 4,
          timbreSummary: 'Stabilny głos.',
          notes: ['00:08-00:11 Wyraźne tempo przy rekomendacji kwoty.']
        }
      }
    }
  });
  ff247Report.audioCoverage = {
    complete: true,
    confirmed: true,
    minutes: 0.27,
    parts: [{ kind: 'overview', startMs: 0, endMs: wavSec * 1000, state: 'tokens', modelId: 'fixture', audioTokens: 120 }]
  };
  ff247Report.voiceCoach.status = 'evaluated';
  ff247Report.voiceCoach.subjectiveObservations.notes = ['00:08-00:11 Wyraźne tempo przy rekomendacji kwoty.'];
  vault.saveEncryptedRecord({ profileId: 'onedynamics', recordId: 'ff247_audio_seek', payload: { report: ff247Report, title: 'ff247-player-audio' } });

  const ff247Ui = await evalJs(`(async()=>{
    const until=async fn=>{for(let i=0;i<80;i++){if(fn())return true;await new Promise(r=>setTimeout(r,75));}return false;};
    if (document.documentElement.dataset.theme === 'light') {
      document.querySelector('#themeToggle')?.click();
      await new Promise(r=>setTimeout(r,100));
    }
    const select=document.querySelector('#profileSelect');
    select.value='onedynamics';
    select.dispatchEvent(new Event('change'));
    const hasPlayer = await until(()=>!!document.querySelector('.ff-audio-player') && [...document.querySelectorAll('#viewBody button')].some(b=>b.textContent.includes('00:08')));
    const recSel = document.querySelector('#viewBody select');
    if (recSel) {
      const opt = [...recSel.options].find(o => o.value === 'ff247_audio_seek' || o.textContent.includes('ff247-player-audio'));
      if (opt && recSel.value !== opt.value) {
        recSel.value = opt.value;
        recSel.dispatchEvent(new Event('change'));
        await until(()=>!!document.querySelector('.ff-audio-player') && [...document.querySelectorAll('#viewBody button')].some(b=>b.textContent.includes('00:08')));
      }
    }
    const player = document.querySelector('.ff-audio-player');
    const audio = player?.querySelector('audio');
    const seekBtn = [...document.querySelectorAll('#viewBody button')].find(b => b.textContent.includes('00:08'));
    if (!player || !audio || !seekBtn) {
      return {
        hasPlayer,
        hasAudio: !!audio,
        hasSeekBtn: !!seekBtn,
        profileVal: select?.value,
        activeView: document.querySelector('#nav .nav-item.active')?.dataset?.view || null,
        btns: [...document.querySelectorAll('#viewBody button')].map(b => b.textContent.trim()).slice(0, 12),
        bodyHead: (document.querySelector('#viewBody')?.innerText || '').slice(0, 300)
      };
    }
    const rootStyle = getComputedStyle(document.documentElement);
    const surfaceInset = rootStyle.getPropertyValue('--surface-inset').trim().toLowerCase();
    const surface2 = rootStyle.getPropertyValue('--surface-2').trim().toLowerCase();
    const accent = rootStyle.getPropertyValue('--accent').trim().toLowerCase();
    seekBtn.click();
    const seeked = await until(() => audio.readyState >= 1 && Math.abs(audio.currentTime - 8) <= 1.0);
    const currentTime = Number(audio.currentTime.toFixed(3));
    const duration = Number((audio.duration || 0).toFixed(2));
    try { audio.pause(); } catch {}
    return {
      hasPlayer: true,
      noNativeControls: document.querySelectorAll('audio[controls]').length === 0 && audio.controls === false,
      paletteMatch: surfaceInset === '#131420' && surface2 === '#212336' && (accent.includes('c6a9ff') || rootStyle.getPropertyValue('--line-strong').includes('198, 169, 255')),
      seeked,
      withinOneSecond: Math.abs(currentTime - 8) <= 1.0,
      durationValid: duration >= 15.5,
      currentTime
    };
  })()`);
  assert.equal(ff247Ui.hasPlayer, true, `FF-247 player missing: ${JSON.stringify(ff247Ui)}`);
  assert.equal(ff247Ui.noNativeControls, true, 'FF-247 must not render native <audio controls>');
  assert.equal(ff247Ui.paletteMatch, true, `FF-247 dark palette mismatch: ${JSON.stringify(ff247Ui)}`);
  assert.equal(ff247Ui.seeked, true, `FF-247 click on [00:08] did not seek audio: ${JSON.stringify(ff247Ui)}`);
  assert.equal(ff247Ui.withinOneSecond, true, `FF-247 seek outside +/-1s tolerance: ${JSON.stringify(ff247Ui)}`);
  assert.equal(ff247Ui.durationValid, true, `FF-247 WAV duration invalid: ${JSON.stringify(ff247Ui)}`);
  console.log(`PASS FF-247 UI: dark .ff-audio-player (0 native <audio controls>) seeked [00:08] to ${ff247Ui.currentTime}s (<=1.0s tol).`);

  await cdp('Page.navigate', { url: baseUrl.replace('/#', '/?embedded=1#') });
  const calDeadline = Date.now() + 8000;
  while (Date.now() < calDeadline && !(await evalJs(`!!document.querySelector('#views button.active')`))) await new Promise((r) => setTimeout(r, 120));
  const narrowCalendar = await evalJs(`(async () => {
    const out = {
      headerShown: getComputedStyle(document.querySelector('header')).display !== 'none',
      defaultMode: document.querySelector('#views button.active')?.dataset.mode
    };
    document.querySelector('#views [data-mode=month]').click();
    await new Promise((r) => setTimeout(r, 150));
    const canvas = document.getElementById('canvas');
    const days = canvas.querySelectorAll('.weekday');
    out.weekdays = days.length;
    out.lastDayInside = days.length === 7 && days[6].getBoundingClientRect().right <= canvas.getBoundingClientRect().right + 1;
    out.canvasScrolls = canvas.scrollWidth > canvas.clientWidth + 1;
    out.horizontalOverflow = document.documentElement.scrollWidth > window.innerWidth + 1;
    return out;
  })()`);
  assert.equal(narrowCalendar.headerShown, false, 'Embedded Calendar must not show its own header with a second Settings');
  assert.equal(narrowCalendar.defaultMode, 'list', 'Embedded Calendar at 520 px must open in the List view');
  assert.equal(narrowCalendar.weekdays, 7, 'Month view must render 7 weekdays');
  assert.equal(narrowCalendar.lastDayInside, true, 'Month view at 520 px cuts Sunday');
  assert.equal(narrowCalendar.canvasScrolls, false, 'Month view at 520 px scrolls sideways');
  assert.equal(narrowCalendar.horizontalOverflow, false, 'Embedded Calendar at 520 px overflows horizontally');
  await cdp('Emulation.clearDeviceMetricsOverride');

  // Also test Calendar UI (/#)
  await cdp('Page.navigate', { url: baseUrl });
  await new Promise((r) => setTimeout(r, 1200));
  const calReport = await evalJs(`(async () => {
    const clicked = [];
    const btns = Array.from(document.querySelectorAll('button')).filter((b) => !b.disabled && !/Coach|Zamknij/i.test(b.textContent || ''));
    for (const b of btns.slice(0, 10)) {
      b.click();
      clicked.push((b.textContent || b.id || 'btn').trim().slice(0, 40));
      await new Promise((r) => setTimeout(r, 50));
    }
    return { totalBtns: btns.length, clicked };
  })()`);

  assert.equal(exceptions.length, 0, `Uncaught browser exceptions: ${exceptions.join('; ')}`);
  console.log(`PASS: Coach Web UI (${report.navCount} views, ${report.sdCount} Stream Deck buttons, ${report.clickedCount} actions) + Calendar UI (${calReport.clicked.length} buttons) clicked with 0 JS exceptions.`);
  ws.close();
} finally {
  if (edgeProc) { try { edgeProc.kill(); } catch {} }
  if (serverProc) { try { serverProc.stdin.end(); serverProc.kill(); } catch {} }
  await new Promise((r) => setTimeout(r, 350));
  try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); } catch {}
}
