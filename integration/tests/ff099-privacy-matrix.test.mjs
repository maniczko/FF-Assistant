import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { workerEnvironment } from '../capture/desktop-reader.mjs';
import { createCaptureJournal, normaliseEntry } from '../capture/capture-journal.mjs';
import { createDesktopRequests } from '../capture/desktop-requests.mjs';
import { commitNotionWrite } from '../notion/notion-writer.mjs';
import { DesktopSession } from '../live/desktop-session.mjs';
import { LiveBudgetGuard } from '../live/budget-guard.mjs';
import { ManualHintService } from '../live/manual-hint-service.mjs';
import { createOpenAIHintGenerator } from '../live/openai-hint-client.mjs';

test('FF-099: CLI startup refuses --live or --desktop without both --consent and --send-to-openai', () => {
  const workerPath = resolve('integration/live-manual.mjs');
  for (const args of [['--live'], ['--live', '--consent'], ['--desktop'], ['--desktop', '--send-to-openai'], ['--desktop-demo', '--consent']]) {
    let exitedCode = 0;
    try {
      execFileSync(process.execPath, [workerPath, ...args], { stdio: 'pipe', timeout: 5000 });
    } catch (err) {
      exitedCode = err.status;
    }
    assert.equal(exitedCode, 2, `Expected fail-closed exit code 2 for args: ${args.join(' ')}`);
  }
});

test('FF-099: workerEnvironment strips all OpenAI, Fireflies, Notion, FF_LIVE_ and NODE_OPTIONS secrets from capture children', () => {
  const sanitized = workerEnvironment({
    PATH: 'C:\\Windows\\System32',
    OPENAI_API_KEY: 'sk-secret',
    FIREFLIES_API_KEY: 'ff-secret',
    NOTION_TOKEN: 'ntn_secret',
    FF_LIVE_BUDGET_FILE: 'C:\\budget.json',
    NODE_OPTIONS: '--require evil.js'
  });
  assert.equal(sanitized.PATH, 'C:\\Windows\\System32');
  for (const forbidden of ['OPENAI_API_KEY', 'FIREFLIES_API_KEY', 'NOTION_TOKEN', 'FF_LIVE_BUDGET_FILE', 'NODE_OPTIONS']) {
    assert.equal(Object.hasOwn(sanitized, forbidden), false);
  }
});

test('FF-099: PrivacyGate denial in desktop-requests prevents AI generation and Notion write calls', async () => {
  let aiCalls = 0;
  let notionSearchCalls = 0;
  const events = [];
  const session = new DesktopSession();
  const service = new ManualHintService({
    session,
    enabled: true,
    cooldownMs: 0,
    generate: async () => { aiCalls++; return 'unexpected'; }
  });
  const desktop = createDesktopRequests({
    reader: {
      capture: async () => ({
        ok: true,
        sourceId: 'src-priv',
        capturedAt: 1000,
        text: 'Tajna rozmowa klienta XYZ o kontrakcie.'
      }),
      verify: async () => ({ ok: true })
    },
    session,
    service,
    emit: e => {
      events.push(e);
      if (e.type === 'desktop.preview') desktop.decide(e.approvalId, 'deny');
    },
    notionService: {
      setPinnedClient: () => {},
      retrieveContext: () => { notionSearchCalls++; return { status: 'none', snippets: [] }; }
    }
  });

  await desktop.run('answer-short', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', { fast: false, useNotion: false });
  assert.equal(aiCalls, 0);
  assert.equal(notionSearchCalls, 0);
  assert.equal(events.at(-1)?.type, 'desktop.error');
  assert.equal(events.at(-1)?.code, 'privacy_denied');
});

test('FF-099: commitNotionWrite fails closed with 0 HTTP fetches when token, target or content is missing', async () => {
  let fetches = 0;
  const fetchImpl = async () => { fetches++; return { ok: true, json: async () => ({}) }; };

  const noContent = await commitNotionWrite({ token: 'ntn_valid', target: { id: '0123456789abcdef0123456789abcdef', kind: 'page' }, contentMarkdown: '   ', fetchImpl });
  assert.equal(noContent.ok, false);
  assert.equal(noContent.code, 'notion_empty_write_content');

  const noToken = await commitNotionWrite({ token: '', target: { id: '0123456789abcdef0123456789abcdef', kind: 'page' }, contentMarkdown: 'Podsumowanie', fetchImpl });
  assert.equal(noToken.ok, false);
  assert.equal(noToken.code, 'notion_token_required');

  const noTarget = await commitNotionWrite({ token: 'ntn_valid', target: { id: '', kind: 'page' }, contentMarkdown: 'Podsumowanie', fetchImpl });
  assert.equal(noTarget.ok, false);
  assert.equal(noTarget.code, 'notion_target_required');

  assert.equal(fetches, 0);
});

test('FF-099: capture-journal and LiveBudgetGuard never persist transcripts, window titles or secrets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff099-privacy-'));
  try {
    const journalPath = join(dir, 'capture-journal.json');
    const journal = createCaptureJournal({ path: journalPath, now: () => 5000 });
    journal.record({
      op: '0123456789abcdef0123456789abcdef',
      target: { pid: 123, windowId: '1.2', recordingId: '3.4' },
      before: { panel: 'collapsed', tab: 'other', tabName: 'Notes' },
      expect: { panel: 'expanded', tab: 'transcript', tabName: 'Transcript' },
      action: 'expand'
    });
    const rawJournal = readFileSync(journalPath, 'utf8');
    const norm = normaliseEntry(JSON.parse(rawJournal));
    assert.deepEqual(Object.keys(norm).sort(), ['actions', 'before', 'createdAt', 'expect', 'op', 'target', 'updatedAt', 'version']);

    const ledgerPath = join(dir, 'ledger.json');
    const guard = new LiveBudgetGuard({
      ledgerPath,
      clock: () => Date.parse('2026-12-20T10:00:00Z'),
      config: {
        version: 1,
        limits: { maxRequestsPerMinute: 10, maxRequestsPerSession: 10, maxRequestsPerDay: 20, maxInputTokens: 8192, maxOutputTokens: 240, maxEstimatedCostPerMeetingUsd: 0.5, maxEstimatedCostPerDayUsd: 1.0, currency: 'USD' },
        pricing: { modelId: 'gpt-5.4-mini', inputUsdPerMillionTokens: 0.75, outputUsdPerMillionTokens: 4.5, updatedAt: '2026-12-19', validUntil: '2026-12-30', source: 'https://openai.com/api/pricing/' }
      }
    });
    const res = guard.reserve({ meetingId: 'SecretClient-ACME-Meeting', context: 'Poufny tekst rozmowy ACME.', modelId: 'gpt-5.4-mini', maxOutputTokens: 240 });
    assert.equal(res.ok, true);
    const rawLedger = readFileSync(ledgerPath, 'utf8');
    assert.doesNotMatch(rawLedger, /SecretClient-ACME-Meeting/);
    assert.doesNotMatch(rawLedger, /Poufny tekst/);
    assert.doesNotMatch(rawLedger, /sk-/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('FF-099: OpenAI hint generator enforces store=false on outgoing Responses API payload', async () => {
  let sentBody = null;
  const gen = createOpenAIHintGenerator({
    apiKey: 'sk-test-only-0123456789',
    fetchImpl: async (_url, opts) => {
      sentBody = JSON.parse(opts.body);
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }] })
      };
    }
  });
  await gen({ context: 'Klient pyta o termin dostawy.', commandId: 'answer-short' });
  assert.equal(sentBody.store, false);
});
