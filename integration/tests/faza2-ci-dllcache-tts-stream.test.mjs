import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  createAudioTtsService,
  createStreamingTtsCoordinator,
  extractFirstSpeakableSentence,
  extractRemainingSpeechText
} from '../live/audio-tts-service.mjs';
import { LiveBudgetGuard } from '../live/budget-guard.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeBudgetGuard(tmpDir, { maxMeetingUsd = 0.25 } = {}) {
  const today = new Date();
  const validUntil = new Date(today.getTime() + 14 * 86400000).toISOString().slice(0, 10);
  const updatedAt = today.toISOString().slice(0, 10);
  return new LiveBudgetGuard({
    ledgerPath: path.join(tmpDir, 'ledger.json'),
    config: {
      version: 1,
      pricing: {
        modelId: 'gpt-5.4-mini',
        updatedAt,
        validUntil,
        source: 'https://developers.openai.com/api/docs/models/gpt-5.4-mini',
        inputUsdPerMillionTokens: 0.75,
        outputUsdPerMillionTokens: 4.5
      },
      additionalPricing: [
        {
          modelId: 'gpt-4o-mini-tts',
          updatedAt,
          validUntil,
          source: 'https://developers.openai.com/api/docs/models/gpt-4o-mini-tts',
          inputUsdPerMillionTokens: 0.6,
          outputUsdPerMillionTokens: 12.0
        }
      ],
      limits: {
        maxRequestsPerMinute: 20,
        maxRequestsPerSession: 180,
        maxRequestsPerDay: 300,
        maxInputTokens: 8000,
        maxOutputTokens: 1600,
        maxEstimatedCostPerMeetingUsd: maxMeetingUsd,
        maxEstimatedCostPerDayUsd: 1.0,
        maxEstimatedCostPerMonthUsd: 5.0,
        currency: 'USD'
      }
    }
  });
}

test('FF-RA-12: package.json and CI workflow enforce --test-concurrency=4 to prevent Windows CPU-contention timeouts', () => {
  const pkg = JSON.parse(read('package.json'));
  const ci = read('.github/workflows/ci.yml');
  assert.match(pkg.scripts.test, /node --test --test-concurrency=4 integration\/tests\/\*\.test\.mjs/);
  assert.match(ci, /node --test --test-concurrency=4 integration\/tests\/\*\.test\.mjs/);
});

test('FF-RA-03 part 2: DpiAwareness, FfProcessLifecycle, and WpfNotification wire SHA-256 cached DLL loading with reparse guard', () => {
  const dpi = read('scripts/DpiAwareness.ps1');
  const life = read('scripts/FfProcessLifecycle.ps1');
  const wpf = read('apps/desktop-windows-test/WpfNotification.ps1');

  assert.match(dpi, /ff-desktop-host/);
  assert.match(dpi, /ff-dpi-win32/);
  assert.match(dpi, /FfChildJobManager/);
  assert.match(dpi, /ReparsePoint/);
  assert.match(dpi, /Assembly\]::LoadFrom\(\$dllPath\)/);

  assert.match(life, /function global:Initialize-FfChildJobManagerType/);
  assert.match(life, /ff-jobmgr-/);
  assert.match(life, /ReparsePoint/);
  assert.match(life, /Assembly\]::LoadFrom\(\$dllPath\)/);

  // WpfNotification caches any missing subset (e.g. FfWpfMotionXml after DpiAwareness loads Win32 types)
  assert.match(wpf, /\$missingBundle/);
  assert.doesNotMatch(wpf, /\$missing\.Count -eq \$sources\.Count/);
  assert.match(wpf, /ReparsePoint/);
});

test('FF-RA-03 part 2 (Windows): DpiAwareness -DesktopHost batches all 4 native type families into one assembly and caches DLLs with safe fallback', { skip: process.platform !== 'win32' }, () => {
  const tmpLocal = makeTempDir('ff-dllcache-');
  const env = { ...process.env, LOCALAPPDATA: tmpLocal };
  try {
    const dpiPath = path.join(ROOT, 'scripts', 'DpiAwareness.ps1');
    const wpfPath = path.join(ROOT, 'apps', 'desktop-windows-test', 'WpfNotification.ps1');
    const lifePath = path.join(ROOT, 'scripts', 'FfProcessLifecycle.ps1');

    const probeCmd = [
      "$ErrorActionPreference='Stop'",
      `. '${dpiPath}' -DesktopHost`,
      `. '${wpfPath}'`,
      'Initialize-FfNativeInterop',
      '$hAsm = [FfLiveHotkeyFilter].Assembly',
      '$dAsm = [FfDpiAwarenessWin32].Assembly',
      '$jAsm = [FfChildJobManager].Assembly',
      '$mAsm = [FfWpfMotionXml].Assembly',
      'if ($hAsm -ne $dAsm -or $hAsm -ne $jAsm -or $hAsm -ne $mAsm) { throw "Types not batched in one assembly" }',
      'Write-Output ("BATCHED_OK=1")',
      'Write-Output ("HOST=" + $hAsm.Location)'
    ].join('; ');

    const outCold = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', probeCmd], { env, encoding: 'utf8' });
    const outWarm = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', probeCmd], { env, encoding: 'utf8' });

    const cacheDir = path.join(tmpLocal, 'FfAssistant-P0', 'cache');
    const dlls = fs.readdirSync(cacheDir).filter(f => f.endsWith('.dll'));
    assert.ok(dlls.some(f => /^ff-desktop-host-[a-f0-9]{16}\.dll$/.test(f)), `expected ff-desktop-host dll in ${dlls.join(',')}`);
    assert.match(outCold, /BATCHED_OK=1/);
    assert.match(outWarm, /BATCHED_OK=1/);
    // When Windows Smart App Control / WDAC allows LoadFrom on cached user DLLs, warm run loads directly from the cached file.
    const hostLine = outWarm.split(/\r?\n/).find(l => l.startsWith('HOST=')) || '';
    if (hostLine.length > 'HOST='.length) {
      assert.match(hostLine, /ff-desktop-host-[a-f0-9]{16}\.dll$/i);
    }

    // Standalone FfProcessLifecycle cache verification (and graceful fallback under WDAC)
    const standaloneCmd = [
      "$ErrorActionPreference='Stop'",
      `. '${lifePath}'`,
      'if (-not (Initialize-FfChildJobManagerType)) { throw "JobManager init failed" }',
      'Write-Output ("JOB_OK=" + ([bool]([FfChildJobManager] -ne $null)))',
      'Write-Output ("JOB=" + [FfChildJobManager].Assembly.Location)'
    ].join('; ');
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', standaloneCmd], { env, encoding: 'utf8' });
    const outJobWarm = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', standaloneCmd], { env, encoding: 'utf8' });
    const dllsAfter = fs.readdirSync(cacheDir).filter(f => f.endsWith('.dll'));
    assert.ok(dllsAfter.some(f => /^ff-jobmgr-[a-f0-9]{16}\.dll$/.test(f)), `expected ff-jobmgr dll in ${dllsAfter.join(',')}`);
    assert.match(outJobWarm, /JOB_OK=True/);
    const jobLine = outJobWarm.split(/\r?\n/).find(l => l.startsWith('JOB=')) || '';
    if (jobLine.length > 'JOB='.length) {
      assert.match(jobLine, /ff-jobmgr-[a-f0-9]{16}\.dll$/i);
    }
  } finally {
    fs.rmSync(tmpLocal, { recursive: true, force: true });
  }
});

test('L3 TTS streaming helper: extractFirstSpeakableSentence respects punctuation boundaries, decimals, dates, abbreviations, and markdown', () => {
  // Incomplete sentence without trailing space -> null
  assert.equal(extractFirstSpeakableSentence('Potwierdźmy najpierw właściciela wdrożenia.'), null);
  // Complete first sentence with trailing token -> extracted cleanly
  const s1 = extractFirstSpeakableSentence('Potwierdźmy najpierw właściciela wdrożenia. Następnie ustalmy termin.');
  assert.deepEqual(s1, {
    sentence: 'Potwierdźmy najpierw właściciela wdrożenia.',
    length: 'Potwierdźmy najpierw właściciela wdrożenia.'.length
  });
  // Decimal & date & abbreviation are NOT prematurely split
  const s2 = extractFirstSpeakableSentence('Koszt to ok. 3.5 mln PLN do 12.01.2027 (np. faza 1). Potwierdźmy zakres.');
  assert.equal(s2?.sentence, 'Koszt to ok. 3.5 mln PLN do 12.01.2027 (np. faza 1).');
  // Markdown bullet and bold stripped cleanly
  const s3 = extractFirstSpeakableSentence('- **Rekomendacja:** Potwierdźmy zakres do piątku.\n- Kolejny krok: termin.');
  assert.equal(s3?.sentence, 'Rekomendacja: Potwierdźmy zakres do piątku.');
  // Too short first sentence skipped until next sentence if total fits
  const s4 = extractFirstSpeakableSentence('Tak. Potwierdźmy zakres wdrożenia do piątku. Kolejny punkt.');
  assert.equal(s4?.sentence, 'Tak. Potwierdźmy zakres wdrożenia do piątku.');
});

test('L3 TTS streaming helper: extractRemainingSpeechText removes spoken prefix without repeating sentence 1', () => {
  assert.equal(
    extractRemainingSpeechText(
      'Potwierdźmy najpierw właściciela wdrożenia. Następnie ustalmy termin odbioru.',
      'Potwierdźmy najpierw właściciela wdrożenia.'
    ),
    'Następnie ustalmy termin odbioru.'
  );
  assert.equal(
    extractRemainingSpeechText(
      'Potwierdźmy najpierw właściciela wdrożenia.',
      'Potwierdźmy najpierw właściciela wdrożenia.'
    ),
    ''
  );
  assert.equal(
    extractRemainingSpeechText(
      '- **Rekomendacja:** Potwierdźmy zakres do piątku.\n- Kolejny krok: potwierdzić budżet.',
      'Rekomendacja: Potwierdźmy zakres do piątku.'
    ),
    'Kolejny krok: potwierdzić budżet.'
  );
});

test('L3 TTS streaming coordinator: speaks sentence 1 during hint.delta, chains remainder on hint.ready, and aborts cleanly on invalidate/cancel', async () => {
  const spoken = [];
  let stopCount = 0;
  let resolveFirst = null;
  const fakeTts = {
    speak(opts) {
      spoken.push({ text: opts.text, replaceActive: opts.replaceActive, mode: opts.mode });
      if (spoken.length === 1) {
        return new Promise(r => { resolveFirst = () => r({ ok: true }); });
      }
      return Promise.resolve({ ok: true });
    },
    stop() {
      stopCount++;
      if (resolveFirst) {
        const fn = resolveFirst;
        resolveFirst = null;
        fn();
      }
      return true;
    }
  };

  let eligible = true;
  const coord = createStreamingTtsCoordinator({
    audioTtsService: fakeTts,
    sessionId: 'sess-1',
    isEligible: cmdId => eligible && cmdId === 'answer-short'
  });

  // 1. Stream sentence 1 across deltas -> TTS starts BEFORE hint.ready!
  coord.observe({ type: 'hint.started', jobId: 'j1', commandId: 'answer-short' });
  coord.observe({ type: 'hint.delta', jobId: 'j1', commandId: 'answer-short', delta: 'Potwierdźmy najpierw właściciela wdrożenia.' });
  assert.equal(spoken.length, 0, 'waits until trailing boundary confirms sentence completion');

  coord.observe({ type: 'hint.delta', jobId: 'j1', commandId: 'answer-short', delta: ' Następnie ustalmy' });
  assert.equal(spoken.length, 1, 'starts TTS immediately once first sentence completes');
  assert.equal(spoken[0].text, 'Potwierdźmy najpierw właściciela wdrożenia.');
  assert.equal(spoken[0].replaceActive, true);

  // 2. Final hint.ready arrives while sentence 1 is still playing -> tail waits, does NOT cut off sentence 1
  coord.observe({
    type: 'hint.ready',
    jobId: 'j1',
    commandId: 'answer-short',
    shortAnswer: 'Potwierdźmy najpierw właściciela wdrożenia. Następnie ustalmy termin odbioru.'
  });
  assert.equal(spoken.length, 1, 'tail waits for sentence 1 completion instead of interrupting it');

  resolveFirst();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(spoken.length, 2, 'tail plays immediately after sentence 1 finishes');
  assert.equal(spoken[1].text, 'Następnie ustalmy termin odbioru.');
  assert.equal(spoken[1].replaceActive, false);

  // 3. Single short sentence (no second sentence) -> speaks once on hint.ready
  coord.observe({ type: 'hint.started', jobId: 'j2', commandId: 'answer-short' });
  coord.observe({ type: 'hint.delta', jobId: 'j2', commandId: 'answer-short', delta: 'Ustalmy termin do piątku.' });
  assert.equal(spoken.length, 2);
  coord.observe({ type: 'hint.ready', jobId: 'j2', commandId: 'answer-short', shortAnswer: 'Ustalmy termin do piątku.' });
  assert.equal(spoken.length, 3);
  assert.equal(spoken[2].text, 'Ustalmy termin do piątku.');

  // 4. Invalidation mid-stream stops active TTS immediately
  coord.observe({ type: 'hint.started', jobId: 'j3', commandId: 'answer-short' });
  coord.observe({ type: 'hint.delta', jobId: 'j3', commandId: 'answer-short', delta: 'Sprawdźmy najpierw ryzyka projektu. Kolejne zdanie' });
  assert.equal(spoken.length, 4);
  coord.observe({ type: 'hint.invalidate', jobId: 'j3', reasonCode: 'transcript_changed' });
  assert.equal(stopCount, 1, 'hint.invalidate stops early streamed audio');

  // 5. Ineligible command (autoAudio=false) stays completely silent
  coord.observe({ type: 'hint.started', jobId: 'j4', commandId: 'summarize' });
  coord.observe({ type: 'hint.delta', jobId: 'j4', commandId: 'summarize', delta: 'To jest pierwsze zdanie podsumowania. Drugie zdanie.' });
  coord.observe({ type: 'hint.ready', jobId: 'j4', commandId: 'summarize', shortAnswer: 'To jest pierwsze zdanie podsumowania. Drugie zdanie.' });
  assert.equal(spoken.length, 4, 'non-autoAudio command triggers zero TTS');
});

test('L3 TTS streaming coordinator integrated with real createAudioTtsService enforces LiveBudgetGuard across both chunks', async () => {
  const tmpDir = makeTempDir('ff-tts-stream-budget-');
  try {
    const budgetGuard = makeBudgetGuard(tmpDir, { maxMeetingUsd: 0.25 });
    const ttsCalls = [];
    const svc = createAudioTtsService({
      selector: { resolve: async () => ({ ok: true, output: { id: 'hp-1', name: 'Headphones' } }) },
      listDetailedOutputs: async () => [{ id: 'hp-1', name: 'Headphones', isHeadphones: true, formFactor: 3 }],
      listCaptureDevices: async () => [],
      ttsClient: {
        async streamPcmSpeech({ text, onChunk, onTimings }) {
          ttsCalls.push(text);
          const buf = Buffer.alloc(960);
          await onChunk(buf, { tts_first_chunk_ms: 5 });
          onTimings?.({ source: 'offline_mock', tts_first_chunk_ms: 5 });
          return { source: 'offline_mock', bytes: buf.length };
        }
      },
      player: {
        async playStream({ streamChunks }) {
          await streamChunks(() => {});
          return { ok: true, first_audible_ms: 10 };
        }
      },
      budgetGuard
    });
    svc.startSession('sess-budget');
    svc.setAutomatic('sess-budget', true);

    const coord = createStreamingTtsCoordinator({
      audioTtsService: svc,
      sessionId: 'sess-budget',
      isEligible: cmdId => cmdId === 'answer-short'
    });

    coord.observe({ type: 'hint.started', jobId: 'jb1', commandId: 'answer-short' });
    coord.observe({ type: 'hint.delta', jobId: 'jb1', commandId: 'answer-short', delta: 'Potwierdźmy właściciela wdrożenia do jutra. ' });
    coord.observe({ type: 'hint.delta', jobId: 'jb1', commandId: 'answer-short', delta: 'Następnie zamknijmy listę ryzyk.' });
    coord.observe({
      type: 'hint.ready',
      jobId: 'jb1',
      commandId: 'answer-short',
      shortAnswer: 'Potwierdźmy właściciela wdrożenia do jutra. Następnie zamknijmy listę ryzyk.'
    });

    await new Promise(r => setTimeout(r, 80));
    assert.deepEqual(ttsCalls, [
      'Potwierdźmy właściciela wdrożenia do jutra.',
      'Następnie zamknijmy listę ryzyk.'
    ]);
    const ledger = JSON.parse(fs.readFileSync(path.join(tmpDir, 'ledger.json'), 'utf8'));
    assert.equal(ledger.daily.requests, 2, 'both streamed TTS chunks accounted as 2 settled TTS reservations');
    assert.ok(ledger.daily.micros > 0, 'both streamed TTS chunks settled real microdollar cost in budget ledger');
    assert.equal(Object.keys(ledger.pending || {}).length, 0, 'zero leaked pending reservations');

    // Tight budget limit blocks chunk 1 and prevents chunk 2 from running
    const blockedEvents = [];
    const tightDir = makeTempDir('ff-tts-tight-');
    try {
      const tightGuard = makeBudgetGuard(tightDir, { maxMeetingUsd: 0.00001 });
      let tightCalls = 0;
      const tightSvc = createAudioTtsService({
        selector: { resolve: async () => ({ ok: true, output: { id: 'hp-1', name: 'Headphones' } }) },
        listDetailedOutputs: async () => [{ id: 'hp-1', name: 'Headphones', isHeadphones: true, formFactor: 3 }],
        listCaptureDevices: async () => [],
        ttsClient: { async streamPcmSpeech() { tightCalls++; return { source: 'offline_mock', bytes: 0 }; } },
        player: { async playStream({ streamChunks }) { await streamChunks(() => {}); return { ok: true, first_audible_ms: 1 }; } },
        budgetGuard: tightGuard,
        emit: ev => blockedEvents.push(ev)
      });
      tightSvc.startSession('sess-tight');
      tightSvc.setAutomatic('sess-tight', true);
      const tightCoord = createStreamingTtsCoordinator({
        audioTtsService: tightSvc,
        sessionId: 'sess-tight',
        isEligible: cmdId => cmdId === 'answer-short'
      });
      tightCoord.observe({ type: 'hint.started', jobId: 'jt1', commandId: 'answer-short' });
      tightCoord.observe({ type: 'hint.delta', jobId: 'jt1', commandId: 'answer-short', delta: 'Potwierdźmy właściciela wdrożenia do jutra. Kolejne' });
      tightCoord.observe({ type: 'hint.ready', jobId: 'jt1', commandId: 'answer-short', shortAnswer: 'Potwierdźmy właściciela wdrożenia do jutra. Kolejne zdanie.' });
      await new Promise(r => setTimeout(r, 40));
      assert.equal(tightCalls, 0, 'budget block prevents TTS synthesis on both sentence 1 and tail');
      assert.ok(blockedEvents.some(e => e.type === 'audio.blocked' && e.code === 'budget_cost_limit'));
    } finally {
      fs.rmSync(tightDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
