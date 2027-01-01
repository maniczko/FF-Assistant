import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { createDesktopReader } from '../capture/desktop-reader.mjs';
import { readTranscript } from '../capture/capture-policy.mjs';
import { createReliability } from '../capture/reliability.mjs';
import { createHealth } from '../capture/p0-health.mjs';
import { DesktopSession } from '../live/desktop-session.mjs';
import { ManualHintService } from '../live/manual-hint-service.mjs';
import { LiveBudgetGuard } from '../live/budget-guard.mjs';
import {
  buildLocalCoachDraft,
  filterVoiceNotesByDuration
} from '../coach/coach-report-engine.mjs';
import { CoachProfileVault } from '../coach/profile-vault.mjs';
import { CoachBudgetGuard } from '../coach/coach-budget-guard.mjs';
import { CoachOrchestrator } from '../coach/coach-orchestrator.mjs';
import { MockOfflineProvider } from '../coach/speech-analysis-provider.mjs';
import { TrainingPlanner } from '../coach/training-planner.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function futureIsoDate(days = 14) {
  return new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
}

function makeLiveBudgetGuard(dir) {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'live-budget-default.json'), 'utf8'));
  const until = futureIsoDate(14);
  if (cfg.pricing) cfg.pricing.validUntil = until;
  if (Array.isArray(cfg.additionalPricing)) {
    for (const p of cfg.additionalPricing) p.validUntil = until;
  }
  return new LiveBudgetGuard({ config: cfg, ledgerPath: path.join(dir, 'live-ledger.json') });
}

function makeCoachBudgetGuard(dir) {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'coach-budget-2026-12-31.json'), 'utf8'));
  cfg.validUntil = futureIsoDate(14);
  return new CoachBudgetGuard({ config: cfg, ledgerPath: path.join(dir, 'coach-ledger.json') });
}

function synthVoiceWav(filePath, segments) {
  const sr = 16000;
  const chunks = [];
  for (const seg of segments) {
    const n = Math.round((seg.sec || 1.5) * sr);
    const buf = new Int16Array(n);
    let phase = 0;
    for (let i = 0; i < n; i += 1) {
      const f0 = seg.f0 || 160;
      phase += (2 * Math.PI * f0) / sr;
      const env = Math.min(1, i / (0.04 * sr)) * Math.min(1, (n - 1 - i) / (0.04 * sr));
      buf[i] = Math.round(9000 * env * (Math.sin(phase) + 0.25 * Math.sin(2 * phase)));
    }
    chunks.push(buf, new Int16Array(Math.round((seg.pauseAfter || 0.65) * sr)));
  }
  const total = chunks.reduce((a, b) => a + b.length, 0);
  const wav = Buffer.alloc(44 + total * 2);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36 + total * 2, 4);
  wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii');
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sr, 24);
  wav.writeUInt32LE(sr * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(total * 2, 40);
  let off = 44;
  for (const c of chunks) {
    for (let i = 0; i < c.length; i += 1) {
      wav.writeInt16LE(c[i], off);
      off += 2;
    }
  }
  fs.writeFileSync(filePath, wav);
  return filePath;
}

test('A-07: after 6 slow empty passive probes (>250 ms), manual reads skip passive for 10 s with faster latency and 100% active quality while passive-only stays passive', async () => {
  let passiveProbes = 0;
  let activeCaptures = 0;
  let passiveHealthy = false;

  const spawnProcess = (_exe, args) => {
    const script = String(args?.[args.length - 1] || '');
    const isPassive = /FirefliesPassive\.ps1$/i.test(script);
    const child = Object.assign(new EventEmitter(), {
      pid: isPassive ? 41000 + passiveProbes : 42000 + activeCaptures,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill() { this.emit('exit', 0, null); }
    });
    child.stdin.on('data', (buf) => {
      const lines = buf.toString('utf8').split(/\r?\n/).filter(Boolean);
      for (const line of lines) {
        if (isPassive) {
          const cmd = line.trim();
          if (cmd === 'poll') {
            setTimeout(() => {
              child.stdout.write(JSON.stringify({
                ok: true,
                state: 'ready',
                key: 'win|panel',
                sourceId: '42.100',
                rows: [['Klient', '0:01', 'Potwierdzamy wdrozenie w poniedzialek.']]
              }) + '\n');
            }, 5);
          } else if (cmd === 'take') {
            passiveProbes += 1;
            const delayMs = passiveHealthy ? 8 : 275;
            setTimeout(() => {
              if (passiveHealthy) {
                child.stdout.write(JSON.stringify({ ok: true, key: 'win|panel', sourceId: '42.100', stable: true }) + '\n');
              } else {
                child.stdout.write(JSON.stringify({ ok: false, state: 'empty', key: 'win|panel' }) + '\n');
              }
            }, delayMs);
          } else if (cmd === 'verify') {
            child.stdout.write(JSON.stringify({ ok: true, key: 'win|panel', sourceId: '42.100', stable: true }) + '\n');
          }
        } else {
          let req = {};
          try { req = JSON.parse(line); } catch {}
          if (req.cmd === 'capture') {
            activeCaptures += 1;
            setTimeout(() => {
              child.stdout.write(JSON.stringify({
                ev: 'observed',
                op: req.op,
                target: { pid: 99, windowId: '42.100', recordingId: '42.100' },
                state: { panel: 'expanded', tab: 'transcript' }
              }) + '\n');
              child.stdout.write(JSON.stringify({
                ev: 'result',
                op: req.op,
                ok: true,
                sourceId: '42.100',
                clipboardText: 'Klient 00:01: Potwierdzamy wdrozenie w poniedzialek.',
                diag: 'v2:ok,root=scroll',
                restore: { panel: 'not_needed' },
                effects: { focus: 'unchanged', clipboard: 'untouched' }
              }) + '\n');
            }, 10);
          } else if (req.cmd === 'verify') {
            child.stdout.write(JSON.stringify({ ev: 'verified', op: req.op, ok: true }) + '\n');
          } else if (req.cmd === 'ping') {
            child.stdout.write(JSON.stringify({ ev: 'pong', op: req.op, ok: true }) + '\n');
          } else if (req.cmd === 'exit') {
            child.emit('exit', 0, null);
          }
        }
      }
    });
    return child;
  };

  const reader = createDesktopReader({
    env: { FF_CAPTURE_PASSIVE: '1' },
    spawnProcess,
    onPassiveStatus: () => {},
    enablePassiveObserver: true
  });

  try {
    // Phase 1: 6 slow empty passive take probes (>250 ms, 6/6 misses) -> each falls back to active capture
    const slowTimes = [];
    for (let i = 0; i < 6; i += 1) {
      reader.warmUp();
      const t0 = performance.now();
      const res = await readTranscript(reader, {}, { mode: 'prefer', commandId: 'ask' });
      slowTimes.push(performance.now() - t0);
      assert.equal(res.ok, true);
      assert.equal(res.passiveMethod, undefined, 'empty passive fell back to standard active read');
    }
    const avgSlowMs = slowTimes.reduce((a, b) => a + b, 0) / slowTimes.length;
    const passiveBeforeSkip = passiveProbes;
    assert.ok(avgSlowMs >= 240, `expected slow phase avg >= 240 ms, got ${avgSlowMs.toFixed(1)} ms`);
    assert.ok(passiveBeforeSkip >= 6, `expected >= 6 slow passive probes, got ${passiveBeforeSkip}`);

    // Phase 2: immediately following 6 manual reads MUST skip passive for 10 s -> fast active path, 100% quality
    const fastTimes = [];
    const activeBeforeFast = activeCaptures;
    for (let i = 0; i < 6; i += 1) {
      reader.warmUp();
      const t0 = performance.now();
      const res = await readTranscript(reader, {}, { mode: 'prefer', commandId: 'ask' });
      fastTimes.push(performance.now() - t0);
      assert.equal(res.ok, true);
      assert.match(res.text, /Potwierdzamy wdrozenie/);
    }
    const avgFastMs = fastTimes.reduce((a, b) => a + b, 0) / fastTimes.length;
    assert.equal(passiveProbes, passiveBeforeSkip, 'passive observer MUST be skipped during 10 s penalty window');
    assert.equal(activeCaptures - activeBeforeFast, 6, 'all 6 manual reads completed via active capture');
    assert.ok(avgFastMs < 80, `expected fast phase avg < 80 ms, got ${avgFastMs.toFixed(1)} ms`);
    assert.ok(avgSlowMs / Math.max(1, avgFastMs) >= 4, `expected >=4x latency speedup (slow=${avgSlowMs.toFixed(1)}ms, fast=${avgFastMs.toFixed(1)}ms)`);

    // Passive-only mode (e.g. auto-suggestions) must NEVER fall back to active capture
    const activeBeforePassiveOnly = activeCaptures;
    await readTranscript(reader, {}, { mode: 'passive', commandId: 'ask' });
    assert.equal(activeCaptures, activeBeforePassiveOnly, 'passive-only mode must never trigger active capture');

    // Resetting passive stats + healthy passive probe restores fast passive delivery
    passiveHealthy = true;
    reader.resetPassive();
    reader.warmUp();
    const recovered = await readTranscript(reader, { commandId: 'ask' }, { mode: 'prefer' });
    assert.equal(recovered.ok, true);
    assert.equal(recovered.passiveMethod, 'panel', 'healthy passive observer resumes after reset');
  } finally {
    await reader.stop();
  }
});

test('A-33: incomplete/aborted SSE stream emits only ai_timeout or ai_unavailable, rejects mismatched jobId, and keeps next request clean', async () => {
  const dir = makeTempDir('a33-incomplete-');
  try {
    const budgetGuard = makeLiveBudgetGuard(dir);
    const session = new DesktopSession();
    session.update('Klient 00:01: Jakie sa warunki wdrozenia i gwarancji SLA?', { meetingId: 'm-a33' });

    let mode = 'timeout';
    const service = new ManualHintService({
      session,
      enabled: true,
      cooldownMs: 0,
      budgetGuard,
      generate: async ({ onDelta }) => {
        if (mode === 'timeout') {
          onDelta?.({ delta: 'Czesciowy poczatek...' });
          const err = new Error('openai_timeout');
          err.code = 'ETIMEDOUT';
          throw err;
        }
        if (mode === 'drop') {
          onDelta?.({ delta: 'Urwany fragment...' });
          const err = new Error('openai_request_failed');
          err.code = 'ERR_STREAM_PREMATURE_CLOSE';
          throw err;
        }
        onDelta?.({ delta: 'Pelna odpowiedz SLA.' });
        return {
          text: 'Gwarantujemy 99.9% SLA i start w 5 dni.',
          fullText: 'Gwarantujemy 99.9% SLA oraz wdrozenie w ciagu 5 dni roboczych.',
          usage: { input_tokens: 80, output_tokens: 24 }
        };
      }
    });

    const reliability = createReliability();
    const health = createHealth();

    // 1. Mid-stream timeout -> ai_timeout (no false ready)
    reliability.begin('op-1');
    reliability.observe({ type: 'hint.started', operationId: 'op-1', jobId: 'job-1' });
    reliability.observe({ type: 'hint.delta', operationId: 'op-1', jobId: 'job-1' });
    // Mismatched jobId/operationId events MUST NOT corrupt active stream
    reliability.observe({ type: 'hint.ready', operationId: 'op-1', jobId: 'job-STALE' });
    reliability.observe({ type: 'hint.delta', operationId: 'op-OLD', jobId: 'job-0' });
    assert.equal(reliability.snapshot().state, 'streaming', 'mismatched jobId ready must not close active stream');

    const resTimeout = await service.request({ commandId: 'answer-short' });
    assert.equal(resTimeout.ok, false);
    assert.equal(resTimeout.code, 'ai_timeout');
    assert.ok(typeof resTimeout.jobId === 'string' && resTimeout.jobId.length > 0);
    reliability.observe({ type: 'hint.error', operationId: 'op-1', jobId: 'job-1', code: resTimeout.code });
    reliability.end('op-1');
    health.observe({ type: 'desktop.error', code: resTimeout.code });
    assert.equal(reliability.snapshot().state, 'idle');
    assert.equal(health.summary().diagnosis, 'api');

    // 2. Mid-stream premature drop -> ai_unavailable
    mode = 'drop';
    const resDrop = await service.request({ commandId: 'answer-short' });
    assert.equal(resDrop.ok, false);
    assert.equal(resDrop.code, 'ai_unavailable');

    // 3. Budget reservation was cleaned up and subsequent request succeeds cleanly
    mode = 'ok';
    const resOk = await service.request({ commandId: 'answer-short' });
    assert.equal(resOk.ok, true);
    assert.match(resOk.hint.shortAnswer, /99\.9% SLA/);
    assert.notEqual(resOk.hint.jobId, resTimeout.jobId);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('A-35: ai_rate_limited and ai_unavailable classify cleanly and degraded local worker operates offline without AI calls', async () => {
  const dir = makeTempDir('a35-degraded-');
  try {
    const session = new DesktopSession();
    session.update('Klient 00:02: Poprosze krotkie podsumowanie ustalen.', { meetingId: 'm-a35' });

    let errToThrow = Object.assign(new Error('openai_rate_limited'), { status: 429, code: 'rate_limit_exceeded' });
    let calls = 0;
    const service = new ManualHintService({
      session,
      enabled: true,
      cooldownMs: 0,
      generate: async () => {
        calls += 1;
        throw errToThrow;
      }
    });

    const health = createHealth();
    const reliability = createReliability();

    // 429 -> ai_rate_limited, zero silent retries
    const r429 = await service.request({ commandId: 'answer-short' });
    assert.equal(r429.ok, false);
    assert.equal(r429.code, 'ai_rate_limited');
    assert.equal(calls, 1, 'must not silently retry after ai_rate_limited');
    health.observe({ type: 'desktop.error', code: r429.code });
    reliability.observe({ type: 'desktop.error', code: r429.code });
    assert.equal(health.summary().diagnosis, 'api');
    assert.equal(reliability.snapshot().components.api, 'error');

    // 503 -> ai_unavailable, zero silent retries
    errToThrow = Object.assign(new Error('service unavailable'), { status: 503 });
    const r503 = await service.request({ commandId: 'answer-short' });
    assert.equal(r503.ok, false);
    assert.equal(r503.code, 'ai_unavailable');
    assert.equal(calls, 2, 'must not silently retry after ai_unavailable');
    health.observe({ type: 'desktop.error', code: r503.code });
    assert.equal(health.summary().diagnosis, 'api');

    // Degraded local mode: real live-manual.mjs --desktop-demo runs without OPENAI_API_KEY and serves local status/stats cleanly
    const worker = spawn(process.execPath, [path.join(ROOT, 'integration', 'live-manual.mjs'), '--desktop-demo'], {
      cwd: ROOT,
      env: { ...process.env, OPENAI_API_KEY: '', FIREFLIES_API_KEY: '', NOTION_API_KEY: '', FF_STREAM_DECK_SUGGESTIONS: '0' },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    const events = [];
    let buf = '';
    const waitEvent = (pred, timeoutMs = 8000) => new Promise((resolve, reject) => {
      const existing = events.find(pred);
      if (existing) return resolve(existing);
      const t = setTimeout(() => reject(new Error('worker event timeout')), timeoutMs);
      const onMsg = (msg) => {
        if (pred(msg)) { clearTimeout(t); worker.stdout.off('ffmsg', onMsg); resolve(msg); }
      };
      worker.stdout.on('ffmsg', onMsg);
    });
    worker.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
          const parsed = JSON.parse(line);
          events.push(parsed);
          worker.stdout.emit('ffmsg', parsed);
        } catch {}
      }
    });
    try {
      await waitEvent((m) => m.type === 'session.status');
      worker.stdin.write('stats\n');
      const statsEvt = await waitEvent((m) => m.type === 'desktop.stats');
      assert.ok(statsEvt.diagnosticPanel?.probes?.length === 10, 'local diagnostics stay operational in degraded local mode');
      worker.stdin.write('stop\n');
      const exitCode = await new Promise((resolve) => worker.once('exit', (code) => resolve(code)));
      assert.equal(exitCode, 0);
    } finally {
      try { worker.kill(); } catch {}
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FF-243: >=95% timestamp anchor accuracy across 25 verified quotes, duration cap on voice notes, and cross-session continuityCheck', () => {
  const speakerLines = [
    ['00:05', 'Rekomenduje uruchomienie pierwszego etapu wdrozenia w poniedzialek za 45 tysiecy zlotych.'],
    ['00:20', 'Musimy domknac zakres integracji API zanim podpiszemy harmonogram z dzialem IT.'],
    ['00:35', 'Najwieksze ryzyko dotyczy opoznien po stronie dostawcy sprzetu sieciowego.'],
    ['00:50', 'Proponuje podzial platnosci na dwie transze: czterdziesci procent na start i szescdziesiat po odbiorze.'],
    ['01:05', 'We need to finalize the SLA metrics before Friday afternoon with the client team.'],
    ['01:20', 'Zespol bezpieczenstwa wymaga pelnej izolacji danych klientow oraz szyfrowania lokalnego.'],
    ['01:35', 'Kazda zmiana zakresu poza umowa bedzie wyceniana osobnym zleceniem CR.'],
    ['01:50', 'Po spotkaniu wysle krotkie podsumowanie decyzji wraz z wlascicielami i terminami.'],
    ['02:05', 'Czas reakcji dla incydentow krytycznych wynosi maksymalnie dwie godziny robocze.'],
    ['02:20', 'Our recommendation is to keep the rollout phased across three pilot offices first.'],
    ['02:35', 'Nie obnizamy standardu testow akceptacyjnych, poniewaz to chroni stabilnosc produkcji.'],
    ['02:50', 'Koszt utrzymania miesiecznego zamknie sie w kwocie dwunastu tysiecy zlotych netto.'],
    ['03:05', 'W pierwszym tygodniu przeprowadzimy szkolenie dla liderow zespolow operacyjnych.'],
    ['03:20', 'Potrzebujemy oficjalnego zatwierdzenia budzetu od dyrektora finansowego do srody.'],
    ['03:35', 'The migration window is scheduled for Saturday night to avoid any customer downtime.'],
    ['03:50', 'Jesli testy wydajnosciowe nie osiagna progu ponizej pieciu sekund, wstrzymamy publikacje.'],
    ['04:05', 'Wszystkie raporty jakosciowe zostana zarchiwizowane w bazie wiedzy projektu.'],
    ['04:20', 'Ustalilismy cotygodniowy przeglad ryzyk w kazdy wtorek o godzinie dziesiatej.'],
    ['04:35', 'Klient potwierdzil gotowosc srodowiska testowego oraz dostep do kont technicznych.'],
    ['04:50', 'Please confirm whether legal review will be completed before the steering committee call.'],
    ['05:05', 'Zapas buforowy w harmonogramie wynosi piec dni roboczych na poprawki po audycie.'],
    ['05:20', 'Kluczowa korzysc biznesowa to skrocenie czasu obslugi zgloszen o trzydziesci procent.'],
    ['05:35', 'Przekazujemy pelna dokumentacje wdrozeniowa wraz z procedura natychmiastowego wycofania wersji.'],
    ['05:50', 'Na koniec spotkania podsumujmy trzy najwazniejsze decyzje i daty kolejnych krokow.'],
    ['06:05', 'Dziekuje za spotkanie, zaczynamy realizacje zgodnie z uzgodnionym planem dzialania.']
  ];

  const transcriptLines = [];
  speakerLines.forEach(([ts, text], idx) => {
    transcriptLines.push(`Marek ${ts}: ${text}`);
    if (idx % 3 === 0) {
      const sec = Number(ts.slice(0, 2)) * 60 + Number(ts.slice(3, 5)) + 7;
      const otherTs = `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
      transcriptLines.push(`Klient ${otherTs}: Rozumiem, prosze kontynuowac.`);
    }
  });
  const transcriptText = transcriptLines.join('\n');

  // 25 verified quotes with realistic variations (fillers yyy/eee/hmm, casing, punctuation, truncated clean word boundaries)
  // improvedExecutiveVersion preserves all factual numbers/dates/conditions so speakable() accepts every rewrite cleanly
  const verifiedRewrites = speakerLines.map(([ts, text], i) => {
    const expectedMs = (Number(ts.slice(0, 2)) * 60 + Number(ts.slice(3, 5))) * 1000;
    const words = text.split(/\s+/);
    let quoted = text;
    let improved = text;
    if (i % 5 === 1) {
      quoted = `yyy ${text.toLowerCase().replace(/[.,:]/g, '')}`;
    } else if (i % 5 === 2) {
      quoted = words.slice(0, Math.min(8, words.length)).join(' ');
      improved = quoted;
    } else if (i % 5 === 3) {
      quoted = `eee, ${text.replace(/:/g, ' — ')} hmm`;
    } else if (i % 5 === 4) {
      quoted = `"${text.replace(/\.$/, '!')}"`;
    }
    return {
      originalUtterance: quoted,
      improvedExecutiveVersion: improved,
      weaknessReason: 'Doprecyzuj kolejnosc argumentow.',
      expectedMs
    };
  });

  const draft = buildLocalCoachDraft({
    meetingId: 'ff243-anchor-bench',
    profileId: 'prywatne',
    mode: 'text_only',
    hasAudio: false,
    userSpeaker: 'Marek',
    transcriptText,
    durationMs: 380000,
    rawAiReport: {
      executiveCoach: {
        rewrites: verifiedRewrites.map(({ originalUtterance, improvedExecutiveVersion, weaknessReason }) => ({
          originalUtterance,
          improvedExecutiveVersion,
          weaknessReason
        }))
      },
      voiceCoach: {
        subjectiveObservations: {
          notes: [
            '[00:20] Dobre tempo na otwarciu.',
            '[06:05] Jasne zamkniecie spotkania.',
            '[09:45] Halucynacja spoza dlugosci nagrania.',
            '[14:10] Kolejna halucynacja spoza nagrania.'
          ]
        }
      }
    }
  });

  let matched = 0;
  for (let i = 0; i < verifiedRewrites.length; i += 1) {
    const rw = draft.executiveCoach.rewrites[i];
    if (rw && rw.timestampMs === verifiedRewrites[i].expectedMs) matched += 1;
  }
  const accuracy = matched / verifiedRewrites.length;
  assert.ok(accuracy >= 0.95, `FF-243 anchor accuracy must be >= 95%, got ${(accuracy * 100).toFixed(1)}% (${matched}/${verifiedRewrites.length})`);
  assert.equal(matched, 25, 'expected 25/25 verified quote anchors matched');

  // Duration cap filters out hallucinated out-of-range timestamps
  const filteredNotes = filterVoiceNotesByDuration([
    '[00:20] Prawidlowa obserwacja.',
    '[06:05] Prawidlowa koncowka.',
    '[07:15] Spoza zakresu 6:20.',
    '[12:00] Daleko poza zakresem.'
  ], 380000);
  assert.equal(filteredNotes.length, 2);
  assert.ok(filteredNotes.every((n) => !n.includes('07:15') && !n.includes('12:00')));

  // Cross-session continuityCheck carries previous session focus into next meeting report
  const prevReport = {
    meetingId: 'ff243-prev',
    postMeetingSummary: {
      topImprovements: ['Stawiaj teze BLUF w pierwszych 5 sekundach bez zmiękczania.'],
      nextDayDrill: 'Powtorz rekomendacje z pauza >= 600 ms przed kwota.'
    }
  };
  const nextDraft = buildLocalCoachDraft({
    meetingId: 'ff243-next',
    profileId: 'prywatne',
    mode: 'text_only',
    hasAudio: false,
    userSpeaker: 'Marek',
    transcriptText,
    durationMs: 380000,
    previousReport: prevReport
  });
  assert.ok(nextDraft.executiveCoach.continuityCheck, 'continuityCheck must populate from previousReport');
  assert.match(nextDraft.executiveCoach.continuityCheck.previousFocus, /BLUF/);
});

test('FF-257 & FF-244: full no-API-key offline Coach report invents zero rubric scores, carries mock_offline provenance, and plans 5-15 min A/B drills', async () => {
  const dir = makeTempDir('ff257-ff244-');
  try {
    const vault = new CoachProfileVault({
      rootDir: path.join(dir, 'vault'),
      masterSecret: 'secret-ff257-ff244-offline-0123456789'
    });
    const budgetGuard = makeCoachBudgetGuard(dir);
    const orchestrator = new CoachOrchestrator({
      budgetGuard,
      vault,
      provider: new MockOfflineProvider(),
      audioProvider: null,
      stateDir: path.join(dir, 'jobs')
    });
    const wavPath = synthVoiceWav(path.join(dir, 'solo-meeting.wav'), [
      { sec: 2.2, f0: 155, pauseAfter: 0.7 },
      { sec: 2.4, f0: 162, pauseAfter: 0.7 }
    ]);

    const res = await orchestrator.runPipeline({
      explicitProfile: 'prywatne',
      meetingId: 'ff257-nokey-e2e',
      title: 'Test bez klucza API',
      mode: 'offline_local',
      audioFilePath: wavPath,
      transcriptText: 'Marek 00:00: Rekomenduje start etapu pierwszego w poniedzialek za 20000 PLN.\nMarek 00:03: Prosze o decyzje do jutra.',
      userSpeaker: 'Marek',
      recordingConsent: true,
      cloudAiAuthorized: false
    });

    assert.equal(res.status, 'completed');
    const rep = res.report;

    // FF-257: honest no-key offline provenance and ZERO invented scores across the entire report
    assert.equal(rep.isSimulation, true);
    assert.equal(rep.analysisProvider, 'mock_offline');
    assert.equal(rep.analysisModelId, 'mock-offline-coach');
    assert.notEqual(rep.audioCoverage?.confirmed, true);
    assert.equal(rep.executiveCoach.overallScore, null);
    for (const [k, v] of Object.entries(rep.executiveCoach.dimensions || {})) {
      const s = typeof v === 'object' && v !== null ? v.score : v;
      assert.equal(s, null, `executiveCoach.dimensions.${k} must be null without API key, got ${s}`);
    }
    assert.equal(rep.voiceCoach.subjectiveObservations.dictionScore, null);
    assert.equal(rep.voiceCoach.subjectiveObservations.intonationScore, null);
    assert.equal(rep.voiceCoach.subjectiveObservations.sentenceEndingsQualityScore, null);
    assert.equal(rep.voiceCoach.subjectiveObservations.timbreScore, null);
    assert.equal(rep.polishCoach.overallScore, null);
    assert.equal(rep.meetingPerformanceCoach.overallScore, null);

    // FF-244: drillSpec passCriteria + TrainingPlanner daily session bounded strictly to 5-15 min
    assert.ok(rep.postMeetingSummary?.drillSpec?.passCriteria?.length > 10);
    assert.ok(rep.postMeetingSummary.drillSpec.targetDurationSec >= 20 && rep.postMeetingSummary.drillSpec.targetDurationSec <= 40);

    const planner = new TrainingPlanner({ vault });
    planner.ingestReport({ profileId: 'prywatne', report: rep });
    planner.addCustomCard({
      profileId: 'prywatne',
      category: 'client_simulation',
      prompt: 'Odpowiedz w 30 s zaczynajac od rekomendacji BLUF.',
      passCriteria: 'Czas <= 35 s · pauza >= 600 ms przed kwota.',
      targetDurationSec: 30,
      estimatedMinutes: 5
    });
    planner.addCustomCard({
      profileId: 'prywatne',
      category: 'diction',
      prompt: 'Domknij koncowki w 3 zdaniach oznajmujacych.',
      passCriteria: 'Zero zanikow koncowek dB.',
      targetDurationSec: 30,
      estimatedMinutes: 5
    });
    planner.addCustomCard({
      profileId: 'prywatne',
      category: 'executive_presence',
      prompt: 'Utrzymaj stabilne tempo pod pytaniem o budzet.',
      passCriteria: 'Tempo 130-155 WPM.',
      targetDurationSec: 35,
      estimatedMinutes: 6
    });
    const plan = planner.getDueDailyPlan({ profileId: 'prywatne', maxMinutes: 15 });
    assert.ok(plan.exercises.length >= 2, 'daily plan should pick due exercises');
    assert.ok(plan.selectedMinutes >= 5 && plan.selectedMinutes <= 15, `FF-244 daily session must fit 5-15 min, got ${plan.selectedMinutes} min`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
