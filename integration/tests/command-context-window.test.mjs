import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadCommandsFromFile, createCommandRegistry, filterCommands } from '../live/commands.mjs';
import { ManualHintService } from '../live/manual-hint-service.mjs';
import { LiveBudgetGuard } from '../live/budget-guard.mjs';
import { TranscriptBuffer } from '../../modules/live-copilot/src/transcript-buffer.js';

const cmd = (window, extra = {}) => ({ Id: 'custom-window', Name: 'Test', Prompt: 'Test', Enabled: true, ...(window === undefined ? {} : { WindowSeconds: window }), ...extra });
test('window settings reload from legacy JSON without changing old defaults', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-window-'));
  try {
    const file = join(dir, 'commands.json');
    for (const window of [30, 60, 120]) {
      writeFileSync(file, JSON.stringify([cmd(window, { CooldownSeconds: 15, MaxCostUsd: 0.05, AutoAudio: true, TriggerMode: 'oneClick', Length: 'brief', AutoHideSeconds: 30 })]));
      const loaded = loadCommandsFromFile(file)['custom-window'];
      assert.equal(loaded.windowSeconds, window);
      assert.equal(loaded.cooldownSeconds, 15);
      assert.equal(loaded.maxCostUsd, 0.05);
      assert.equal(loaded.autoAudio, true);
      assert.equal(loaded.triggerMode, 'oneClick');
      assert.equal(loaded.length, 'brief');
      assert.equal(loaded.autoHideSeconds, 30);
    }
    const legacy = createCommandRegistry([cmd()]);
    assert.equal(legacy['custom-window'].windowSeconds, undefined);
    assert.equal(legacy['custom-window'].cooldownSeconds, null);
    assert.equal(legacy['custom-window'].maxCostUsd, null);
    assert.equal(legacy['custom-window'].autoAudio, false);
    assert.equal(createCommandRegistry([cmd('120', { CooldownSeconds: 999, MaxCostUsd: -1, AutoAudio: 'yes' })])['custom-window'].windowSeconds, undefined);
    assert.equal(createCommandRegistry([cmd(null, { CooldownSeconds: 999, MaxCostUsd: -1, AutoAudio: 'yes' })])['custom-window'].cooldownSeconds, null);
    assert.equal(createCommandRegistry([cmd(null, { CooldownSeconds: 999, MaxCostUsd: -1, AutoAudio: 'yes' })])['custom-window'].maxCostUsd, null);
    assert.equal(createCommandRegistry([cmd(null, { CooldownSeconds: 999, MaxCostUsd: -1, AutoAudio: 'yes' })])['custom-window'].autoAudio, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('command selects the requested bounded realtime context', async () => {
  const buffer = new TranscriptBuffer({ meetingId:'m' });
  for (const [id,start,end] of [['old',0,1],['recent',40,41],['new',69,70]]) {
    buffer.ingest({ transcript_id:'m', chunk_id:id, text:id, start_time:start, end_time:end });
  }
  let context;
  const service = new ManualHintService({ session: { safeSnapshot: o => ({ ok:true, snapshot:buffer.snapshot(o) }) },
    enabled:true, commandRegistry:createCommandRegistry([cmd(30)]), generate:async req => { context=req.context; return 'ok'; } });
  assert.equal((await service.request({ commandId:'custom-window' })).ok, true);
  assert.match(context, /recent/); assert.match(context, /new/); assert.doesNotMatch(context, /old/);
});

test('Windows command save and reload preserves valid settings and rejects invalid settings', () => {
  if (process.platform !== 'win32') return;
  const dir = mkdtempSync(join(tmpdir(), 'ff-window-ps-'));
  try {
    const script = join(dir, 'test.ps1');
    const source = resolve('apps/desktop-windows-test/Commands.ps1').replaceAll("'", "''");
    const target = join(dir, 'commands.json').replaceAll("'", "''");
    writeFileSync(script, `\uFEFF$ErrorActionPreference='Stop'\n. '${source}'\n$c = [pscustomobject]@{Id='test'; Name='test'; Prompt='test'; Shortcut=''; Enabled=$true; WindowSeconds=120}\nExport-FirefliesCommands -Path '${target}' -Commands @($c)\n$r = @(Read-FirefliesCommands -Path '${target}')\nif ($r[0].WindowSeconds -ne 120) { throw 'window lost' }\n$c.WindowSeconds = 600\ntry { [void](Assert-FirefliesCommands @($c)); throw 'invalid accepted' } catch { if ($_.Exception.Message -eq 'invalid accepted') { throw } }\n`);
    execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script], { stdio:'pipe' });
  } finally { rmSync(dir, { recursive:true, force:true }); }
});

test('per-command cooldownSeconds and maxCostUsd enforce safe request limits in ManualHintService', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-live-opts-'));
  try {
    const buffer = new TranscriptBuffer({ meetingId:'m' });
    buffer.ingest({ transcript_id:'m', chunk_id:'c1', text:'recent context', start_time:60, end_time:62 });
    let now = Date.parse('2026-12-19T10:00:00.000Z');
    const budget = new LiveBudgetGuard({
      ledgerPath: join(dir, 'ledger.json'),
      clock: () => now,
      config: {
        version: 1,
        limits: { maxRequestsPerMinute: 10, maxRequestsPerSession: 10, maxRequestsPerDay: 20, maxInputTokens: 16384, maxOutputTokens: 240, maxEstimatedCostPerMeetingUsd: 0.50, maxEstimatedCostPerDayUsd: 1.00, currency: 'USD' },
        pricing: { modelId: 'gpt-test-only', inputUsdPerMillionTokens: 1, outputUsdPerMillionTokens: 4, updatedAt: '2026-12-19', validUntil: '2027-01-10', source: 'https://openai.com/api/pricing/' }
      }
    });
    const registry = createCommandRegistry([
      cmd(30, { Id: 'cmd-cool', CooldownSeconds: 15, MaxCostUsd: 0.05 }),
      cmd(30, { Id: 'cmd-tight-cost', MaxCostUsd: 0.001 })
    ]);
    const service = new ManualHintService({
      session: { safeSnapshot: o => ({ ok:true, snapshot:buffer.snapshot(o) }) },
      enabled: true, cooldownMs: 2000, clock: () => now, budgetGuard: budget, commandRegistry: registry,
      generate: async () => ({ text: 'ok', usage: { input_tokens: 100, output_tokens: 20 } })
    });
    assert.equal((await service.request({ commandId: 'cmd-cool' })).ok, true);
    now += 5000;
    assert.equal((await service.request({ commandId: 'cmd-cool' })).code, 'cooldown');
    now += 10500;
    assert.equal((await service.request({ commandId: 'cmd-tight-cost' })).code, 'budget_cost_limit');
    assert.equal((await service.request({ commandId: 'cmd-cool' })).ok, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Windows Commands.ps1 persists and validates CooldownSeconds, MaxCostUsd and AutoAudio', () => {
  if (process.platform !== 'win32') return;
  const dir = mkdtempSync(join(tmpdir(), 'ff-live-ps-'));
  try {
    const script = join(dir, 'test.ps1');
    const source = resolve('apps/desktop-windows-test/Commands.ps1').replaceAll("'", "''");
    const target = join(dir, 'commands.json').replaceAll("'", "''");
    writeFileSync(script, `\uFEFF$ErrorActionPreference='Stop'\n. '${source}'\n$c = [pscustomobject]@{Id='test'; Name='test'; Prompt='test'; Shortcut=''; Enabled=$true; WindowSeconds=60; CooldownSeconds=25; MaxCostUsd=0.05; AutoAudio=$true; TriggerMode='oneClick'; Length='brief'; AutoHideSeconds=30}\nExport-FirefliesCommands -Path '${target}' -Commands @($c)\n$r = @(Read-FirefliesCommands -Path '${target}')\nif ($r[0].CooldownSeconds -ne 25 -or [math]::Abs([double]$r[0].MaxCostUsd - 0.05) -gt 0.0001 -or -not $r[0].AutoAudio -or $r[0].TriggerMode -ne 'oneClick' -or $r[0].Length -ne 'brief' -or $r[0].AutoHideSeconds -ne 30) { throw 'live settings lost' }\nforeach ($bad in @(@{CooldownSeconds=999}, @{MaxCostUsd=-1}, @{AutoAudio='yes'})) {\n  $inv = [pscustomobject]@{Id='bad'; Name='bad'; Prompt='bad'; Shortcut=''; Enabled=$true}\n  foreach ($k in $bad.Keys) { $inv | Add-Member -NotePropertyName $k -NotePropertyValue $bad[$k] -Force }\n  try { [void](Assert-FirefliesCommands @($inv)); throw 'invalid accepted' } catch { if ($_.Exception.Message -eq 'invalid accepted') { throw } }\n}\n`);
    execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script], { stdio:'pipe' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('FF-103: explicit selectedChunkIds selects strictly requested chunks and fails closed on empty/unknown selection', async () => {
  const { boundLiveContext } = await import('../live/bounded-live-context.mjs');
  const buffer = new TranscriptBuffer({ meetingId: 'm-chunks' });
  for (const [id, start, end, text] of [['c1', 0, 5, 'pierwszy'], ['c2', 10, 15, 'drugi'], ['c3', 20, 25, 'trzeci']]) {
    buffer.ingest({ transcript_id: 'm-chunks', chunk_id: id, text, start_time: start, end_time: end });
  }
  const snap = boundLiveContext(buffer.snapshot({ windowSeconds: 60, maxChars: 5000 }), 30, ['c1', 'c3']);
  assert.deepEqual(snap.chunks.map(c => c.chunkId), ['c1', 'c3']);
  assert.match(snap.text, /pierwszy/); assert.match(snap.text, /trzeci/); assert.doesNotMatch(snap.text, /drugi/);

  let seenContext = '';
  const service = new ManualHintService({
    session: { safeSnapshot: opts => ({ ok: true, snapshot: buffer.snapshot(opts) }) },
    enabled: true, cooldownMs: 0,
    generate: async req => { seenContext = req.context; return 'ok'; }
  });
  assert.equal((await service.request({ selectedChunkIds: ['c2'] })).ok, true);
  assert.match(seenContext, /drugi/); assert.doesNotMatch(seenContext, /pierwszy|trzeci/);
  assert.equal((await service.request({ selectedChunkIds: ['does-not-exist'] })).code, 'empty_context');
  assert.equal((await service.request({ selectedChunkIds: [] })).code, 'empty_context');
  assert.equal((await service.request({ selectedChunkIds: ['c1', 'missing'] })).code, 'empty_context');

  // Fail closed when selected chunks lack .text (never retain unselected snapshot.text)
  const textlessSnap = boundLiveContext({
    meetingId: 'm-desktop',
    text: 'UNSELECTED_SECRET',
    chunks: [{ chunkId: 'a', revision: 1 }]
  }, 60, ['a']);
  assert.equal(textlessSnap.invalidChunkSelection, true);
  assert.deepEqual(textlessSnap.chunks, []);
  assert.equal(textlessSnap.text, '');

  const partialSnap = boundLiveContext({
    meetingId: 'm-partial',
    text: 'pierwszy',
    chunks: [{ chunkId: 'c1', text: 'pierwszy' }]
  }, 60, ['c1', 'missing']);
  assert.equal(partialSnap.invalidChunkSelection, true);
  assert.equal(partialSnap.text, '');
});

test('FF-103: desktop-requests enforces selectedChunkIds end-to-end and fails closed without leaking', async () => {
  const { DesktopSession } = await import('../live/desktop-session.mjs');
  const { createDesktopRequests } = await import('../capture/desktop-requests.mjs');
  const sentContexts = [];
  const events = [];
  const session = new DesktopSession();
  const service = new ManualHintService({
    session,
    enabled: true,
    cooldownMs: 0,
    generate: async req => { sentContexts.push(req.context); return 'Odpowiedź OK'; }
  });
  let currentCapture = {
    ok: true,
    sourceId: 'src-1',
    meetingHint: 'm-e2e',
    capturedAt: Date.now(),
    text: 'sekret pierwszy\ndrugi fragment\nsekret trzeci',
    chunks: [
      { chunkId: 'c1', speakerLabel: 'A', text: 'sekret pierwszy' },
      { chunkId: 'c2', speakerLabel: 'B', text: 'drugi fragment' },
      { chunkId: 'c3', speakerLabel: 'C', text: 'sekret trzeci' }
    ]
  };
  const desktop = createDesktopRequests({
    reader: { capture: async () => currentCapture, verify: async () => ({ ok: true }) },
    session,
    service,
    emit: e => events.push(e)
  });

  await desktop.run('answer-short', '11111111111111111111111111111111', { fast: true, selectedChunkIds: ['c2'] });
  assert.equal(sentContexts.length, 1);
  assert.match(sentContexts[0], /drugi fragment/);
  assert.doesNotMatch(sentContexts[0], /sekret pierwszy|sekret trzeci/);

  await desktop.run('answer-short', '22222222222222222222222222222222', { fast: true, selectedChunkIds: ['c1', 'missing'] });
  assert.equal(sentContexts.length, 1);
  assert.equal(events.at(-1).type, 'desktop.error');
  assert.equal(events.at(-1).code, 'empty_context');

  currentCapture = {
    ok: true,
    sourceId: 'src-1',
    meetingHint: 'm-e2e',
    capturedAt: 2000,
    text: 'UNSELECTED_DESKTOP_TEXT',
    chunks: [{ chunkId: 'desktop', revision: 1 }]
  };
  await desktop.run('answer-short', '33333333333333333333333333333333', { fast: true, selectedChunkIds: ['desktop'] });
  assert.equal(sentContexts.length, 1);
  assert.equal(events.at(-1).type, 'desktop.error');
  assert.equal(events.at(-1).code, 'empty_context');
});

test('only successful manually approved requests can confirm the processed preview', async () => {
  const { DesktopSession } = await import('../live/desktop-session.mjs');
  const { createDesktopRequests } = await import('../capture/desktop-requests.mjs');
  const session = new DesktopSession();
  let fail = false;
  const service = new ManualHintService({ session, enabled: true, cooldownMs: 0, generate: async () => { if (fail) throw Error('offline'); return 'ok'; } });
  const events = [];
  let desktop;
  desktop = createDesktopRequests({
    demo: true, session, service,
    reader: { capture: async () => ({ ok: true, sourceId: 'source', meetingHint: 'meeting123', text: 'approved context' }), stop() {} },
    emit: event => { events.push(event); if (event.type === 'desktop.preview') queueMicrotask(() => desktop.decide(event.approvalId, 'approve')); }
  });
  await desktop.run('answer-short', '11111111111111111111111111111111', { fast: false });
  const success = events.find(event => event.type === 'hint.ready');
  assert.equal(success.approvedContextMatches, true);
  assert.equal(success.meeting.stability, 'confirmed_cloud_id');
  assert.doesNotMatch(JSON.stringify(success), /approved context/);
  events.length = 0;
  await desktop.run('answer-short', '22222222222222222222222222222222', { fast: true });
  assert.notEqual(events.find(event => event.type === 'hint.ready')?.approvedContextMatches, true);
  events.length = 0; fail = true;
  await desktop.run('answer-short', '33333333333333333333333333333333', { fast: false });
  assert.equal(events.some(event => event.type === 'hint.ready'), false);
});

test('comparison rechecks recording and transcript before confirming a preview', async () => {
  const { DesktopSession } = await import('../live/desktop-session.mjs');
  const { createDesktopRequests } = await import('../capture/desktop-requests.mjs');
  const session = new DesktopSession();
  const service = new ManualHintService({ session, enabled: true, cooldownMs: 0, generate: async () => 'ok' });
  let frame = { ok: true, sourceId: 'source', meetingHint: 'meeting123', text: 'first fragment' };
  const events = [];
  const desktop = createDesktopRequests({ demo: true, session, service, reader: { capture: async () => frame, stop() {} }, emit: e => events.push(e) });
  const run = desktop.run('answer-short', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', { fast: false });
  while (!events.some(e => e.type === 'desktop.preview')) await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  const preview = events.find(e => e.type === 'desktop.preview');
  try {
    await desktop.verifyPreview('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', preview.approvalId);
    assert.equal(events.at(-1).type, 'desktop.compareVerified');
    frame = { ...frame, meetingHint: 'meeting456' };
    await desktop.verifyPreview('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', preview.approvalId);
    assert.equal(events.at(-1).type, 'desktop.compareUnavailable');
    frame = { ...frame, meetingHint: 'meeting123', text: 'changed fragment' };
    await desktop.verifyPreview('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', preview.approvalId);
    assert.equal(events.at(-1).type, 'desktop.compareUnavailable');
    frame = { ...frame, text: 'first fragment', sourceId: 'other' };
    await desktop.verifyPreview('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', preview.approvalId);
    assert.equal(events.at(-1).type, 'desktop.compareUnavailable');
    frame = { ...frame, sourceId: 'source', meetingHint: null };
    await desktop.verifyPreview('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', preview.approvalId);
    assert.equal(events.at(-1).type, 'desktop.compareUnavailable');
    frame = { ...frame, meetingHint: 'meeting123', restore: { panel: 'failed' } };
    await desktop.verifyPreview('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', preview.approvalId);
    assert.equal(events.at(-1).type, 'desktop.compareUnavailable');
  } finally { desktop.decide(preview.approvalId, 'deny'); await run; }
  await desktop.verifyPreview('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', preview.approvalId);
  assert.equal(events.at(-1).type, 'desktop.compareUnavailable');
});

test('approval waits for an in-flight comparison capture and cannot expose a stale result', async () => {
  const { DesktopSession } = await import('../live/desktop-session.mjs');
  const { createDesktopRequests } = await import('../capture/desktop-requests.mjs');
  const session = new DesktopSession();
  let generateCalls = 0;
  const service = new ManualHintService({ session, enabled: true, cooldownMs: 0, generate: async () => { generateCalls++; return 'ok'; } });
  const frame = { ok: true, sourceId: 'source', meetingHint: 'meeting123', text: 'first fragment' };
  let captureCount = 0, releaseCapture;
  const delayed = new Promise(resolve => { releaseCapture = resolve; });
  const events = [];
  const desktop = createDesktopRequests({ demo: true, session, service, reader: { capture: async () => { captureCount++; if (captureCount > 1) await delayed; return frame; }, stop() {} }, emit: e => events.push(e) });
  const run = desktop.run('answer-short', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', { fast: false });
  while (!events.some(e => e.type === 'desktop.preview')) await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  const approvalId = events.find(e => e.type === 'desktop.preview').approvalId;
  const comparison = desktop.verifyPreview('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', approvalId);
  await new Promise(resolve => setImmediate(resolve));
  desktop.decide(approvalId, 'approve');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(generateCalls, 0);
  releaseCapture();
  await comparison;
  await run;
  assert.equal(generateCalls, 1);
  assert.equal(events.some(e => e.type === 'desktop.compareVerified'), false);
});

test('cancelling while comparison is checking never confirms or sends text', async () => {
  const { DesktopSession } = await import('../live/desktop-session.mjs');
  const { createDesktopRequests } = await import('../capture/desktop-requests.mjs');
  const session = new DesktopSession();
  let generateCalls = 0, count = 0;
  const service = new ManualHintService({ session, enabled: true, cooldownMs: 0, generate: async () => { generateCalls++; return 'ok'; } });
  const frame = { ok: true, sourceId: 'source', meetingHint: 'meeting123', text: 'first fragment' };
  const events = [];
  const reader = { capture: async ({ signal }) => {
    if (++count === 1) return frame;
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    return { ok: false, code: 'cancelled' };
  }, stop() {} };
  const desktop = createDesktopRequests({ demo: true, session, service, reader, emit: e => events.push(e) });
  const run = desktop.run('answer-short', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', { fast: false });
  while (!events.some(e => e.type === 'desktop.preview')) await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  const approvalId = events.find(e => e.type === 'desktop.preview').approvalId;
  const comparison = desktop.verifyPreview('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', approvalId);
  await new Promise(resolve => setImmediate(resolve));
  desktop.cancel();
  await comparison;
  await run;
  assert.equal(generateCalls, 0);
  assert.equal(events.some(e => e.type === 'desktop.compareVerified'), false);
});

test('approval during a comparison is denied if the recording changes', async () => {
  const { DesktopSession } = await import('../live/desktop-session.mjs');
  const { createDesktopRequests } = await import('../capture/desktop-requests.mjs');
  const session = new DesktopSession();
  let generateCalls = 0, count = 0, releaseCapture;
  const service = new ManualHintService({ session, enabled: true, cooldownMs: 0, generate: async () => { generateCalls++; return 'ok'; } });
  const delayed = new Promise(resolve => { releaseCapture = resolve; });
  const events = [];
  const reader = { capture: async () => {
    if (++count === 1) return { ok: true, sourceId: 'source', meetingHint: 'meeting123', text: 'first fragment' };
    await delayed;
    return { ok: true, sourceId: 'source', meetingHint: 'meeting456', text: 'first fragment' };
  }, stop() {} };
  const desktop = createDesktopRequests({ demo: true, session, service, reader, emit: e => events.push(e) });
  const run = desktop.run('answer-short', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', { fast: false });
  while (!events.some(e => e.type === 'desktop.preview')) await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  const approvalId = events.find(e => e.type === 'desktop.preview').approvalId;
  const comparison = desktop.verifyPreview('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', approvalId);
  await new Promise(resolve => setImmediate(resolve));
  desktop.decide(approvalId, 'approve');
  releaseCapture();
  await comparison;
  await run;
  assert.equal(generateCalls, 0);
  assert.equal(events.some(e => e.type === 'desktop.compareVerified'), false);
  assert.equal(events.some(e => e.type === 'desktop.error' && e.code === 'privacy_denied'), true);
});

test('selected transcript chunks cannot override a smaller approved preview slice', async () => {
  const { DesktopSession } = await import('../live/desktop-session.mjs');
  const { createDesktopRequests } = await import('../capture/desktop-requests.mjs');
  const sent = [];
  const events = [];
  const session = new DesktopSession();
  const service = new ManualHintService({ session, enabled: true, cooldownMs: 0, generate: async req => { sent.push(req.context); return 'ok'; } });
  let desktop;
  desktop = createDesktopRequests({
    demo: true, session, service,
    reader: { capture: async () => ({ ok: true, sourceId: 'source', text: 'safe SECRET', chunks: [{ chunkId: 'c1', speakerLabel: 'A', text: 'safe SECRET' }] }), verify: async () => ({ ok: true }), stop() {} },
    emit: event => {
      events.push(event);
      if (event.type === 'desktop.preview') {
        const start = event.context.indexOf('safe');
        queueMicrotask(() => desktop.decide(event.approvalId, 'approve', { start, end: start + 4 }));
      }
    }
  });
  await desktop.run('answer-short', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', { fast: false, selectedChunkIds: ['c1'] });
  assert.deepEqual(sent, ['safe']);
  const ready = events.find(event => event.type === 'hint.ready');
  assert.equal(ready.approvedContextMatches, true);
  assert.equal(JSON.stringify(ready).includes('SECRET'), false);
  await desktop.rerun('answer-short', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
  assert.deepEqual(sent, ['safe', 'safe']);
});

test('FF-067: filterCommands filters by workProfile, category, and favorites while sorting favorites first', () => {
  const reg = createCommandRegistry([
    cmd(60, { Id: 'p-sales', Name: 'Oferta', WorkProfile: 'sales', Category: 'podsumowanie', Favorite: false }),
    cmd(60, { Id: 'p-sales-fav', Name: 'Ryzyko', WorkProfile: 'sales', Category: 'ryzyko', Favorite: true }),
    cmd(60, { Id: 'p-exec', Name: 'Zarząd', WorkProfile: 'executive', Category: 'podsumowanie', Favorite: true })
  ]);
  const sales = filterCommands(reg, { workProfile: 'sales' }).filter(c => c.id.startsWith('p-'));
  assert.deepEqual(sales.map(c => c.id), ['p-sales-fav', 'p-sales']);
  const favExec = filterCommands(reg, { workProfile: 'executive', favoritesOnly: true }).filter(c => c.id.startsWith('p-'));
  assert.deepEqual(favExec.map(c => c.id), ['p-exec']);
  const risk = filterCommands(reg, { category: 'ryzyko' }).filter(c => c.id.startsWith('p-'));
  assert.deepEqual(risk.map(c => c.id), ['p-sales-fav']);
});
