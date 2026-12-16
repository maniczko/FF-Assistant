import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { runCoachDiscovery } from '../coach/discovery-client.mjs';
import { runCoachBenchmark, BENCHMARK_VARIANTS } from '../coach/benchmark-runner.mjs';
import { readCoachBudgetConfig, CoachBudgetGuard } from '../coach/coach-budget-guard.mjs';

const CONFIG_PATH = path.resolve('config/coach-budget-2026-12-13.json');

test('FF-231: runCoachDiscovery checks OpenAI models & Fireflies Pro without leaking secrets or URLs', async () => {
  const secretKey = 'sk-proj-test-secret-do-not-leak-987654';
  const ffToken = 'ff-live-token-secret-123456';

  const mockFetch = async (url, init) => {
    assert.ok(init?.headers?.Authorization?.startsWith('Bearer '));
    if (String(url).includes('api.openai.com/v1/models')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            data: [
              { id: 'gpt-6.3-astra' },
              { id: 'gpt-6.1-terra' },
              { id: 'gpt-5.4-mini' }
            ]
          };
        }
      };
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          data: {
            user: { user_id: 'u1', is_admin: true, num_transcripts: 214 },
            transcripts: [
              { id: 't1', duration: 25, audio_url: 'https://cdn.fireflies.ai/secret-signed-url', sentences: [{ index: 0 }] }
            ]
          }
        };
      }
    };
  };

  const report = await runCoachDiscovery({
    openAiKey: secretKey,
    firefliesKey: ffToken,
    fetchImpl: mockFetch
  });

  const serialized = JSON.stringify(report);
  assert.ok(!serialized.includes(secretKey), 'OpenAI key must never appear in discovery report');
  assert.ok(!serialized.includes(ffToken), 'Fireflies token must never appear in discovery report');
  assert.ok(!serialized.includes('secret-signed-url'), 'Signed audio URL must never appear in discovery report');
  assert.equal(report.readiness.astraAudioAvailable, true);
  assert.equal(report.readiness.terraTextAvailable, true);
  assert.equal(report.readiness.firefliesTranscriptsReady, true);
  assert.equal(report.readiness.recommendedPrimaryMode, 'hybrid_astra_plus_dsp');

  // Verify graceful failure redaction
  const failing = await runCoachDiscovery({
    openAiKey: secretKey,
    firefliesKey: ffToken,
    fetchImpl: async () => {
      throw Error(`failed with ${secretKey} at https://internal.example.com/secret`);
    }
  });
  const failStr = JSON.stringify(failing);
  assert.ok(!failStr.includes(secretKey));
  assert.ok(!failStr.includes('internal.example.com'));
  assert.equal(failing.openai.ok, false);
});

test('FF-234: 20-sample PL/EN benchmark compares 5 variants under $2.00 PoC budget and validates Go/No-Go gates', async () => {
  const dataset = Array.from({ length: 20 }, (_, i) => ({
    id: `clip-${i + 1}`,
    language: i % 2 === 0 ? 'pl' : 'en',
    audioMinutes: 0.35,
    textTokens: 400,
    transcriptText: i % 2 === 0
      ? 'Rekommenduje wdrozenie modulu do piatku przy koszcie 140 PLN za godzine.'
      : 'I recommend postponing the deployment until Tuesday to avoid regression.'
  }));

  const config = readCoachBudgetConfig(CONFIG_PATH, { today: '2026-12-13' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-bench-'));
  const guard = new CoachBudgetGuard({
    config,
    ledgerPath: path.join(dir, 'bench-ledger.json'),
    nowFn: () => new Date('2026-12-13T12:00:00.000Z')
  });

  const variantProfile = {
    transcript_only: { acc: 3.6, quoteBad: false, lat: 420 },
    astra_audio: { acc: 4.3, quoteBad: false, lat: 1100 },
    astra_audio_plus_transcript: { acc: 4.6, quoteBad: false, lat: 1200 },
    specialist_acoustics: { acc: 3.4, quoteBad: false, lat: 95 },
    hybrid: { acc: 4.75, quoteBad: false, lat: 1250 }
  };

  const report = await runCoachBenchmark({
    dataset,
    variants: BENCHMARK_VARIANTS,
    budgetGuard: guard,
    executionMode: 'batch',
    repeatRuns: 2,
    maxOutputTokens: 700,
    evaluator: async ({ variant, sample }) => {
      const p = variantProfile[variant];
      const exactQuote = sample.language === 'pl'
        ? 'Rekommenduje wdrozenie modulu do piatku'
        : 'postponing the deployment until Tuesday';
      return {
        expertAgreementScore: p.acc,
        citedQuotes: [exactQuote],
        containsMedicalDiagnosis: false,
        latencyMs: p.lat,
        usage: { input_tokens: 400, output_tokens: 250 }
      };
    }
  });

  assert.equal(report.stoppedForBudget, false);
  assert.equal(report.variants.transcript_only.goNoGo, 'NO_GO');
  assert.equal(report.variants.specialist_acoustics.goNoGo, 'NO_GO');
  assert.equal(report.variants.hybrid.goNoGo, 'GO');
  assert.equal(report.recommendedVariant, 'hybrid');
  assert.ok(guard.getWalletStatus().pocSpentUsd <= config.wallet.pocMaxUsd);
});

test('FF-231 / FF-232 PowerShell scripts run offline self-test & WASAPI probe cleanly on Windows', { skip: process.platform !== 'win32' && 'Windows PowerShell only' }, () => {
  const discPath = path.resolve('scripts/Test-CoachDiscovery.ps1').replace(/'/g, "''");
  const wasapiPath = path.resolve('scripts/Test-WasapiCoachProbe.ps1').replace(/'/g, "''");
  const combined = spawnSync('powershell.exe', [
    '-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass',
    '-Command',
    `$d = & '${discPath}' -OfflineSelfTest -Json; $w = & '${wasapiPath}' -Json; Write-Output ($d.Trim()); Write-Output ($w.Trim())`
  ], { encoding: 'utf8', timeout: 20000 });
  assert.equal(combined.status, 0, combined.stderr);
  const lines = combined.stdout.trim().split(/\r?\n/).filter(Boolean);
  assert.equal(lines.length, 2, `Unexpected PowerShell output lines: ${combined.stdout}`);
  const discJson = JSON.parse(lines[0]);
  assert.equal(discJson.mode, 'offline_self_test');
  assert.equal(discJson.pricingConfigExists, true);

  const wasapiJson = JSON.parse(lines[1]);
  assert.equal(typeof wasapiJson.captureDeviceCount, 'number');
  assert.equal(typeof wasapiJson.renderDeviceCount, 'number');
  assert.equal(wasapiJson.errorMessage, '');
});
