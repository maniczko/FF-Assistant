import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const worker = resolve('integration/live-manual.mjs');
const mock = resolve('integration/test-fixtures/mock-openai-test.mjs');
const env = { ...process.env, OPENAI_API_KEY: 'synthetic-key', NODE_OPTIONS: '' };

test('desktop worker refuses missing consent and missing budget', () => {
  for (const args of [['--desktop'], ['--desktop', '--consent', '--send-to-openai']]) {
    const result = spawnSync(process.execPath, [worker, ...args], {
      env: { ...env, FF_LIVE_BUDGET_FILE: '' }, encoding: 'utf8', timeout: 5000
    });
    assert.equal(result.status, 2);
    assert.doesNotMatch(result.stderr, /synthetic-key/);
  }
});

test('desktop worker sends one synthetic request and never echoes context', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-desktop-worker-'));
  const config = JSON.parse(readFileSync('config/openai-test-budget-2026-11-23.json', 'utf8'));
  const today = new Date().toISOString().slice(0, 10);
  Object.assign(config.pricing, { inputUsdPerMillionTokens: 1, outputUsdPerMillionTokens: 1,
    updatedAt: today, validUntil: today });
  const budget = join(dir, 'budget.json');
  const ledger = join(dir, 'ledger.json');
  writeFileSync(budget, JSON.stringify(config));
  const child = spawn(process.execPath, ['--import', pathToFileURL(mock).href, worker,
    '--desktop', '--consent', '--send-to-openai'], {
    env: { ...env, FF_OPENAI_MODEL: config.pricing.modelId, FF_LIVE_BUDGET_FILE: budget,
      FF_LIVE_LEDGER_PATH: ledger }, stdio: ['pipe', 'pipe', 'pipe']
  });
  let output = '';
  let buffer = '';
  let rejectedUnapproved = false;
  const timeout = setTimeout(() => child.kill(), 10000);
  try {
    const result = await new Promise((resolveResult, reject) => {
      child.on('error', reject);
      child.stderr.on('data', chunk => { output += chunk.toString(); });
      child.stdout.on('data', chunk => {
        output += chunk.toString();
        buffer += chunk.toString();
        let index;
        while ((index = buffer.indexOf('\n')) >= 0) {
          const message = JSON.parse(buffer.slice(0, index));
          buffer = buffer.slice(index + 1);
          if (message.type === 'session.status' && message.status === 'connected') {
            child.stdin.write(JSON.stringify({type:'desktop.hint', commandId:'answer-short', text:'Zażółć gęślą'}) + '\n');
          }
          if (message.type === 'hint.error' && message.code === 'empty_context' && !rejectedUnapproved) {
            rejectedUnapproved = true;
            child.stdin.write(JSON.stringify({type:'desktop.hint', privacyApproved:true, commandId:'answer-short', text:'Zażółć gęślą'}) + '\n');
            continue;
          }
          if (message.type === 'hint.ready') resolveResult(message);
          if (message.type === 'hint.error' || message.type === 'command.error') reject(new Error(message.code));
        }
      });
      child.on('exit', code => { if (code !== 0) reject(new Error('worker exited')); });
    });
    assert.equal(result.origin, 'openai-manual');
    assert.equal(rejectedUnapproved, true);
    assert.equal(JSON.parse(readFileSync(ledger, 'utf8')).daily.requests, 1);
    assert.doesNotMatch(output, /Zażółć gęślą|synthetic-key/);
  } finally {
    clearTimeout(timeout);
    child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
