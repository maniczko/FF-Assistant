// FF-125: Stop audio, Pause Live and Mute are three separate controls.
// AC: 20/20 interruptions stop the audio; while paused no new request leaves the worker.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {createLiveControls, isRequestAction, LIVE_CONTROL_ACTIONS} from '../live/live-controls.mjs';
import {createAutoSuggestions} from '../live/auto-suggestions.mjs';

// A player with the FF-128 playback gate's shape: stop() aborts the current playback, status().active.
function fakePlayer() {
  let active = null;
  return {
    play(ms = 5000) {
      const controller = new AbortController();
      const started = performance.now();
      const done = new Promise(resolve => {
        const t = setTimeout(() => resolve({finished: true}), ms);
        controller.signal.addEventListener('abort', () => { clearTimeout(t); resolve({finished: false, ms: performance.now() - started}); });
      }).finally(() => { if (active?.controller === controller) active = null; });
      active = {controller};
      return done;
    },
    stop() { if (!active) return false; active.controller.abort(); return true; },
    status: () => ({active: Boolean(active)})
  };
}

test('FF-125 AC: 20/20 interruptions stop the audio, and Stop audio changes nothing else', async () => {
  const audio = fakePlayer(), events = [];
  const c = createLiveControls({emit: e => events.push(e), audio});
  for (let i = 0; i < 20; i++) {
    const playing = audio.play();
    assert.equal(c.status().audio, 'playing');
    assert.equal(c.stopAudio(), true, 'interruption ' + (i + 1));
    const r = await playing;
    assert.equal(r.finished, false, 'playback ' + (i + 1) + ' ran to the end');
    assert.ok(r.ms < 100, 'stopped in ' + r.ms + ' ms');
    assert.equal(c.status().audio, 'idle');
  }
  assert.equal(events.filter(e => e.type === 'live.audio' && e.stopped).length, 20);
  assert.deepEqual([c.status().paused, c.status().muted], [false, false], 'Stop audio is not a pause or a mute');
  assert.equal(c.stopAudio(), false, 'nothing playing: reported as such');
});

test('FF-125: Mute stops the current playback and keeps audio off; text requests still go out', async () => {
  const audio = fakePlayer();
  const c = createLiveControls({audio});
  const playing = audio.play();
  assert.equal(c.mute(), true);
  assert.equal((await playing).finished, false);
  assert.equal(c.canPlayAudio(), false);
  assert.equal(c.admits('hint'), true, 'muted is not paused');
  assert.equal(c.unmute(), true);
  assert.equal(c.canPlayAudio(), true);
  // No player wired in: reported as none, commands are safe.
  const bare = createLiveControls();
  assert.equal(bare.status().audio, 'none');
  assert.equal(bare.stopAudio(), false);
  assert.equal(bare.mute(), true);
});

test('FF-125: Pause blocks every command that can start a request, and only those', () => {
  const requests = ['hint', 'decide', 'rerun', 'adhoc', 'wrapup', 'external', 'emotion', 'auto-start', 'auto-accept', 'auto-resume', 'memory-refresh', 'prewarm',
    'followup-update', 'compare-preview', 'notion-search', 'notion-write', 'notion-write-inspect', 'productivity-run', 'closing-check', 'commitments-list'];
  const local = ['stop', 'cancel', 'auto-stop', 'auto-pause', 'auto-dismiss', 'auto-mute', 'notion-status', 'memory-status', 'memory-dump', 'memory-toggle',
    'memory-reset', 'window-context', 'boundary', 'reload-commands', 'budget-reload', 'openai-set-key', ...LIVE_CONTROL_ACTIONS];
  const c = createLiveControls();
  for (const v of [...requests, ...local]) assert.equal(c.admits(v), true, v + ' before pause');
  c.pause();
  for (const v of requests) assert.equal(c.admits(v), false, v + ' must be blocked');
  for (const v of local) assert.equal(c.admits(v), true, v + ' must stay available');
  assert.equal(c.status().blocked, requests.length);
  assert.equal(c.canPlayAudio(), false, 'nothing is read out while paused');
  c.resume();
  for (const v of requests) assert.equal(c.admits(v), true, v + ' after resume');
  assert.equal(isRequestAction(''), false);
});

test('FF-125: Pause holds running suggestions and Resume restores only what Pause stopped', async () => {
  let queued, clock = 1000, generated = 0;
  const events = [];
  const frame = {ok: true, sourceId: 's', meetingHint: 'meeting125', text: 'Start.', restore: {panel: 'not_needed'}, effects: {clipboard: 'untouched'}};
  const auto = createAutoSuggestions({now: () => clock, emit: e => events.push(e), canRead: () => true,
    setTimer: fn => { queued = fn; return 1; }, clearTimer: () => { queued = null; },
    reader: {capture: async () => ({...frame, capturedAt: clock}), verify: async () => ({ok: true})},
    generate: async () => { generated++; return {ok: true, text: 'x'}; }});
  const c = createLiveControls({auto});
  auto.start({token: 'b'.repeat(32), seconds: 60, paid: false, offerTtlMs: 60000});
  await queued?.();
  assert.equal(auto.isActive(), true);
  c.pause();
  assert.equal(auto.isActive(), false);
  assert.ok(events.some(e => e.type === 'auto.status' && e.state === 'paused' && e.reason === 'live_paused'));
  assert.equal(queued, null, 'no timer left while paused');
  c.resume();
  assert.equal(auto.isActive(), true, 'suggestions resume with Live');
  // Paused by the user before: Live resume leaves them paused.
  auto.pause();
  c.pause(); c.resume();
  assert.equal(auto.isActive(), false, 'a user pause is not overridden');
  assert.equal(generated, 0);
  auto.stop();
});

const worker = fileURLToPath(new URL('../live-manual.mjs', import.meta.url));
test('FF-125: in the worker, Pause blocks hints, suggestions and Notion; Resume lets them through', {timeout: 30000}, async () => {
  const child = spawn(process.execPath, [worker, '--desktop-demo'], {env: {...process.env, NODE_OPTIONS: '', OPENAI_API_KEY: '', NOTION_API_KEY: ''}, stdio: ['pipe', 'pipe', 'pipe']});
  const guard = setTimeout(() => child.kill(), 25000);
  const seen = [];
  const waiters = [];
  createInterface({input: child.stdout}).on('line', l => {
    let m; try { m = JSON.parse(l); } catch { return; }
    seen.push(m);
    for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
  });
  const waitFor = (pred, ms = 8000) => new Promise((resolve, reject) => {
    const hit = seen.find(pred); if (hit) return resolve(hit);
    const t = setTimeout(() => reject(Error('timeout')), ms);
    waiters.push({pred, resolve: m => { clearTimeout(t); resolve(m); }});
  });
  const send = s => child.stdin.write(s + '\n');
  try {
    const token = 'd'.repeat(32);
    send('auto-start ' + token + ' 30 local question,risk,action');
    await waitFor(m => m.type === 'auto.status' && m.reason === 'baseline');
    send('live-pause');
    const paused = await waitFor(m => m.type === 'live.controls' && m.action === 'pause');
    assert.equal(paused.paused, true);
    await waitFor(m => m.type === 'auto.status' && m.state === 'paused' && m.reason === 'live_paused');
    const ids = Array.from({length: 20}, (_, i) => (i + 1).toString(16).padStart(32, 'a'));
    for (const id of ids) send('hint answer-short ' + id);
    for (const id of ids) await waitFor(m => m.type === 'desktop.error' && m.operationId === id && m.code === 'live_paused');
    const before = seen.length;
    send('notion-search abc');
    send('auto-start ' + 'e'.repeat(32) + ' 30 local question');
    send('live-controls-status');
    const st = await waitFor(m => m.type === 'live.controls' && m.action === 'status');
    assert.equal(st.blocked, 22);
    const between = seen.slice(before);
    assert.ok(!between.some(m => m.type === 'auto.status' && m.token === 'e'.repeat(32)), 'auto-start ran while paused');
    assert.ok(!seen.some(m => /^(hint\.started|desktop\.result|desktop\.preview)$/.test(m.type) && ids.includes(m.operationId)), 'a request started while paused');
    send('audio-mute');
    assert.equal((await waitFor(m => m.type === 'live.controls' && m.action === 'mute')).muted, true);
    send('audio-stop');
    assert.equal((await waitFor(m => m.type === 'live.audio')).stopped, false);
    send('live-resume');
    const resumed = await waitFor(m => m.type === 'live.controls' && m.action === 'resume');
    assert.deepEqual([resumed.paused, resumed.muted], [false, true], 'resume does not unmute');
    await waitFor(m => m.type === 'auto.status' && m.token === token && m.state === 'active' && m.reason === 'resumed');
    const okId = 'f'.repeat(32);
    send('hint answer-short ' + okId);
    const after = await waitFor(m => m.operationId === okId);
    assert.notEqual(after.code, 'live_paused', 'after resume the hint goes through');
    send('stop');
    await new Promise(r => child.once('exit', r));
  } finally { clearTimeout(guard); child.kill(); }
});
