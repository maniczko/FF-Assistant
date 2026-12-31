import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

function waitForEvent(events, predicate, timeoutMs = 8000, label = 'event') {
  const existing = events.find(predicate);
  if (existing) return Promise.resolve(existing);
  return new Promise((resolvePromise, rejectPromise) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const hit = events.find(predicate);
      if (hit) {
        clearInterval(timer);
        resolvePromise(hit);
        return;
      }
      if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        rejectPromise(new Error(`Timeout waiting for ${label} (seen ${events.length} events)`));
      }
    }, 25);
  });
}

async function waitForFile(filePath, timeoutMs = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (existsSync(filePath)) {
      try {
        const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
        if (parsed?.origin && parsed?.session) return parsed;
      } catch {}
    }
    await new Promise(r => setTimeout(r, 30));
  }
  throw new Error(`Timeout waiting for runtime file: ${filePath}`);
}

test('A-41 + FF-309 + FF-307 live-manual.mjs integration: desktop.stats emits 10 probes, category quality table and 127.0.0.1 Stream Deck bridge', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-live-wiring-'));
  const runtimeFile = join(dir, 'stream-deck-suggestions.json');
  t.after(() => {
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  });

  const workerPath = resolve('integration/live-manual.mjs');
  const child = spawn(process.execPath, [workerPath, '--desktop-demo'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      FF_STREAM_DECK_BRIDGE: '1',
      FF_STREAM_DECK_PORT: '0',
      FF_STREAM_DECK_RUNTIME_FILE: runtimeFile
    }
  });
  t.after(() => {
    try { child.kill(); } catch {}
  });

  const events = [];
  const rl = createInterface({ input: child.stdout });
  rl.on('line', line => {
    try { events.push(JSON.parse(line)); } catch {}
  });

  const send = cmd => child.stdin.write(`${cmd}\n`);

  // 1. First event must remain session.status (no unsolicited startup noise)
  const ready = await waitForEvent(events, e => e.type === 'session.status', 8000, 'session.status');
  assert.equal(events[0].type, 'session.status');
  assert.equal(ready.status, 'connected');

  // 2. Wait for FF-307 local loopback bridge runtime file
  const runtime = await waitForFile(runtimeFile, 6000);
  assert.match(runtime.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(runtime.header, 'X-FF-Suggestions');
  assert.ok(typeof runtime.session === 'string' && runtime.session.length >= 32);

  // 3. Verify Stream Deck HTTP bridge auth (401 without token) and status (200 with token)
  const unauth = await fetch(`${runtime.origin}/suggestions/status`);
  assert.equal(unauth.status, 401);

  const authHeaders = {
    'X-FF-Suggestions': runtime.session,
    'Content-Type': 'application/json'
  };

  // 4. Start auto suggestions (passive 2 s local demo) -> wait for a suggestion -> rate helpful once + reject duplicate
  const autoToken = 'a'.repeat(32);
  send(`auto-start ${autoToken} 2 local action,question`);
  const suggestion = await waitForEvent(events, e => e.type === 'auto.suggestion', 8000, 'auto.suggestion');
  assert.ok(['action', 'question'].includes(suggestion.category));

  // Rate helpful via Stream Deck HTTP bridge (proves FF-307 -> FF-178 -> FF-309 shared state + single-vote lock)
  const sdRate1 = await fetch(`${runtime.origin}/suggestions`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ action: 'suggest_rate_helpful', pressId: 'sd-live-vote-1' })
  });
  assert.equal(sdRate1.status, 200);
  const sdRate1Json = await sdRate1.json();
  assert.equal(sdRate1Json.ok, true);
  assert.equal(sdRate1Json.executed, true);
  assert.equal(sdRate1Json.status.ratings.helpful, 1);

  // Duplicate pressId replay is deduplicated cleanly
  const sdReplay = await fetch(`${runtime.origin}/suggestions`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ action: 'suggest_rate_helpful', pressId: 'sd-live-vote-1' })
  });
  const sdReplayJson = await sdReplay.json();
  assert.equal(sdReplayJson.executed, false);
  assert.equal(sdReplayJson.deduplicated, true);
  assert.equal(sdReplayJson.dedupReason, 'press_id_replay');

  // Second vote via UI stdin (`unhelpful`) must be rejected by single-vote lock
  send('unhelpful');
  const dupRating = await waitForEvent(events, e => e.type === 'desktop.rating', 5000, 'desktop.rating');
  assert.equal(dupRating.ok, false);

  // 5. Simulate Pause Live blocking Stream Deck resume, then resume Live
  send('live-pause');
  await waitForEvent(events, e => e.type === 'live.controls' && e.paused === true, 5000, 'live-pause');
  const blockedResume = await fetch(`${runtime.origin}/suggestions`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ action: 'suggest_resume', pressId: 'sd-blocked-resume' })
  });
  const blockedJson = await blockedResume.json();
  assert.equal(blockedJson.ok, false);
  assert.equal(blockedJson.code, 'live_paused');

  send('live-resume');
  await waitForEvent(events, e => e.type === 'live.controls' && e.action === 'resume', 5000, 'live-resume');

  // 6. Send USB/KVM events from UI (`hotkeys-status reregistered` + `streamdeck-reconnect`)
  send('hotkeys-status reregistered');
  send('streamdeck-reconnect');

  // 7. Request `stats` and verify unified A-41 + FF-309 + FF-307 payload with zero leakage
  send('stats');
  const stats = await waitForEvent(events, e => e.type === 'desktop.stats', 5000, 'desktop.stats');

  // A-41: 10 probes
  assert.equal(stats.diagnosticPanel.probes.length, 10);
  assert.equal(stats.diagnosticPanel.byId.hotkeys.detailCode, 'reregistered');
  assert.equal(stats.diagnosticPanel.byId.hotkeys.status, 'warn');
  assert.equal(stats.diagnosticPanel.byId.storage.detailCode, 'ok');
  assert.equal(stats.diagnosticPanel.byId.budget.detailCode, 'ok');
  assert.equal(stats.diagnosticPanel.byId.audio.detailCode, 'opt_in_off');
  assert.match(stats.diagnosticSummary, /Panel diagnostyczny \(A-41\)/);

  // FF-309: per-category quality summary
  assert.equal(stats.suggestionQuality.containsConversationText, false);
  assert.ok(stats.suggestionQuality.overall.shown >= 1);
  assert.equal(stats.suggestionQuality.overall.helpful, 1);
  assert.equal(stats.suggestionQuality.overall.unhelpful, 0);
  const catRow = stats.suggestionQuality.byCategory[suggestion.category];
  assert.ok(catRow);
  assert.equal(catRow.helpful, 1);
  assert.equal(catRow.helpfulPctOfRated, 100);

  // FF-307: Stream Deck metadata (NEVER contains session token or transcript text)
  assert.equal(stats.streamDeck.enabled, true);
  assert.equal(stats.streamDeck.ready, true);
  assert.equal(stats.streamDeck.origin, runtime.origin);
  assert.equal(stats.streamDeck.header, 'X-FF-Suggestions');
  assert.equal(stats.streamDeck.kvmReconnectCount, 1);

  const statsJson = JSON.stringify(stats);
  assert.ok(!statsJson.includes(runtime.session), 'desktop.stats must never leak Stream Deck session token');
  assert.ok(!statsJson.includes('Kto odpowiada za testy wdrożenia'), 'desktop.stats must never leak transcript text');

  // 8. Stop cleanly and confirm runtime file is deleted
  send('stop');
  const exitCode = await new Promise(resolveExit => child.once('exit', code => resolveExit(code)));
  assert.equal(exitCode, 0);
  assert.equal(existsSync(runtimeFile), false, 'stream-deck-suggestions.json must be cleaned up on stop');
});
