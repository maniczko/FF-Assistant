/** FF-123..FF-129 unified audio TTS service: queue=1, routing safety, opt-in gate, stop/mute/pause, and WASAPI bridge. */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createAudioPlaybackGate } from './audio-playback-gate.mjs';
import { assessAudioRoutingSafety } from './audio-routing-guard.mjs';
import { clampPlaybackVolume, normalizeDuckingPolicy } from './audio-ducking.mjs';
import { normalizeAudioLatencySample } from './audio-latency.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PLAYER_SCRIPT = path.resolve(HERE, '..', '..', 'scripts', 'Invoke-FfAudioPlayer.ps1');

export function createWindowsAudioPlayerBridge({
  scriptPath = DEFAULT_PLAYER_SCRIPT,
  spawnImpl = spawn
} = {}) {
  let proc = null;
  let readyPromise = null;
  let waiters = new Map();
  let nextSeq = 0;

  function ensureDaemon() {
    if (proc && !proc.killed && readyPromise) return readyPromise;
    readyPromise = new Promise((resolve, reject) => {
      const child = spawnImpl('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', scriptPath, '-Daemon'
      ], { stdio: ['pipe', 'pipe', 'pipe'] });
      proc = child;
      let resolved = false;
      const rl = createInterface({ input: child.stdout });
      rl.on('line', line => {
        let msg;
        try { msg = JSON.parse(line); } catch { return; }
        if (!resolved && msg.type === 'ready') {
          resolved = true;
          resolve(child);
          return;
        }
        const reqId = msg.requestId;
        if (reqId && waiters.has(reqId)) {
          waiters.get(reqId)(msg);
        }
      });
      child.once('exit', () => {
        const prev = waiters;
        waiters = new Map();
        proc = null;
        readyPromise = null;
        for (const fn of prev.values()) {
          try { fn({ type: 'error', code: 'audio_unavailable' }); } catch {}
        }
        if (!resolved) reject(Error('audio_unavailable'));
      });
      child.once('error', () => {
        if (!resolved) reject(Error('audio_unavailable'));
      });
    });
    return readyPromise;
  }

  function sendJson(obj) {
    if (!proc || !proc.stdin || proc.killed) return false;
    proc.stdin.write(JSON.stringify(obj) + '\n', 'utf8');
    return true;
  }

  async function playStream({
    deviceId,
    volume = 0.8,
    duckOther = false,
    duckFactor = 0.55,
    signal,
    streamChunks
  } = {}) {
    await ensureDaemon();
    const requestId = `tts_${++nextSeq}`;
    let firstAudibleMs = null;
    const stopStartedAt = { ts: null };

    return new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        waiters.delete(requestId);
        signal?.removeEventListener('abort', onAbort);
      };
      const finishOk = (extra = {}) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({ ok: true, first_audible_ms: firstAudibleMs, ...extra });
      };
      const finishErr = code => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(Error(code || 'audio_unavailable'));
      };
      const onAbort = () => {
        stopStartedAt.ts = performance.now();
        sendJson({ cmd: 'stop', requestId });
      };
      if (signal?.aborted) { finishErr('cancelled'); return; }
      signal?.addEventListener('abort', onAbort, { once: true });

      waiters.set(requestId, msg => {
        if (msg.type === 'first_audible') {
          firstAudibleMs = Number(msg.first_audible_ms ?? 0);
        } else if (msg.type === 'completed') {
          finishOk({ total_ms: Number(msg.total_ms ?? 0) });
        } else if (msg.type === 'stopped') {
          finishErr('cancelled');
        } else if (msg.type === 'error') {
          finishErr(msg.code || 'audio_unavailable');
        }
      });

      if (!sendJson({
        cmd: 'start',
        requestId,
        deviceId,
        volume: clampPlaybackVolume(volume, 0.8),
        duckOther: duckOther === true,
        duckFactor: normalizeDuckingPolicy({ duckingOptIn: duckOther === true, duckFactor }).duckFactor
      })) {
        finishErr('audio_unavailable');
        return;
      }

      Promise.resolve().then(async () => {
        await streamChunks(pcmBuf => {
          if (settled || signal?.aborted) return;
          sendJson({ cmd: 'chunk', requestId, pcmBase64: Buffer.from(pcmBuf).toString('base64') });
        });
        if (!settled && !signal?.aborted) sendJson({ cmd: 'end', requestId });
      }).catch(err => {
        if (!settled) {
          sendJson({ cmd: 'stop', requestId });
          finishErr(signal?.aborted || err?.name === 'AbortError' ? 'cancelled' : err?.message);
        }
      });
    });
  }

  function normalizeProbeDevice(item) {
    if (!item || typeof item !== 'object') return null;
    const id = typeof (item.id ?? item.Id) === 'string' ? String(item.id ?? item.Id) : '';
    const name = typeof (item.name ?? item.Name) === 'string' ? String(item.name ?? item.Name) : '';
    if (!id || !name) return null;
    return Object.freeze({
      id,
      name,
      isDefault: Boolean(item.isDefault ?? item.IsDefault),
      formFactor: Number.isInteger(item.formFactor ?? item.FormFactor) ? Number(item.formFactor ?? item.FormFactor) : -1,
      isHeadphones: Boolean(item.isHeadphones ?? item.IsHeadphones),
      isVirtual: Boolean(item.isVirtual ?? item.IsVirtual),
      riskClass: typeof (item.riskClass ?? item.RiskClass) === 'string' ? String(item.riskClass ?? item.RiskClass) : ''
    });
  }

  async function probeDevices({ timeoutMs = 4000 } = {}) {
    await ensureDaemon();
    const requestId = `probe_${++nextSeq}`;
    return new Promise(resolve => {
      let settled = false;
      const done = payload => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        waiters.delete(requestId);
        resolve(payload);
      };
      const timer = setTimeout(() => done({ ok: false, outputs: [], captureDevices: [] }), timeoutMs);
      timer.unref?.();
      waiters.set(requestId, msg => {
        if (msg.type === 'probe_result') {
          const outputs = Array.isArray(msg.outputs) ? msg.outputs.map(normalizeProbeDevice).filter(Boolean) : [];
          const captureDevices = Array.isArray(msg.captureDevices) ? msg.captureDevices.map(normalizeProbeDevice).filter(Boolean) : [];
          done({ ok: Boolean(msg.ok), outputs, captureDevices });
        } else if (msg.type === 'error') {
          done({ ok: false, outputs: [], captureDevices: [] });
        }
      });
      if (!sendJson({ cmd: 'probe', requestId })) {
        done({ ok: false, outputs: [], captureDevices: [] });
      }
    });
  }

  function close() {
    if (proc && !proc.killed) {
      try { sendJson({ cmd: 'quit' }); } catch {}
      try { proc.kill(); } catch {}
    }
    proc = null;
    readyPromise = null;
  }

  return Object.freeze({ playStream, probeDevices, close });
}

export function createAudioTtsService({
  selector,
  ttsClient,
  player,
  listDetailedOutputs = async () => [],
  listCaptureDevices = async () => [],
  getConfig = () => ({ volume: 0.8, duckingOptIn: false, duckFactor: 0.55 }),
  liveControls = null,
  budgetGuard = null,
  emit = () => {}
} = {}) {
  if (!selector || typeof selector.resolve !== 'function') throw TypeError('selector_required');
  if (!ttsClient || typeof ttsClient.streamPcmSpeech !== 'function') throw TypeError('tts_client_required');
  if (!player || typeof player.playStream !== 'function') throw TypeError('player_required');

  let activeBudgetGuard = budgetGuard;
  let lastLatency = null;
  let lastErrorCode = null;
  let activeRunPromise = null;
  let pendingMeta = { mode: 'manual', preStages: {}, sessionId: 'desktop-tts' };

  const gate = createAudioPlaybackGate({
    selector,
    async play({ text, outputId, signal }) {
      const meta = pendingMeta || { mode: 'manual', preStages: {} };
      const mode = meta.mode || 'manual';
      const preStages = meta.preStages || {};
      const cfg = getConfig() || {};
      const [outputs, captureDevices] = await Promise.all([
        Promise.resolve(listDetailedOutputs()).catch(() => []),
        Promise.resolve(listCaptureDevices()).catch(() => [])
      ]);
      const safety = assessAudioRoutingSafety({
        selectedOutput: { id: outputId },
        outputs,
        captureDevices,
        mode,
        allowSpeakerManualTest: cfg.allowSpeakerManualTest === true
      });
      if (!safety.safe) {
        lastErrorCode = safety.code;
        emit({ type: 'audio.blocked', code: safety.code });
        throw Error(safety.code || 'unsafe_audio_route');
      }

      let allowance = null;
      const ttsModelId = typeof cfg.model === 'string' && cfg.model.trim() ? cfg.model.trim() : 'gpt-4o-mini-tts';
      if (activeBudgetGuard && typeof activeBudgetGuard.reserve === 'function') {
        const textChars = String(text || '').length;
        // 25 audio tokens/sec at ~14 chars/sec with 1.5x conservative safety margin.
        const estAudioOutTokens = Math.min(1600, Math.max(32, Math.ceil((textChars / 14) * 25 * 1.5)));
        allowance = activeBudgetGuard.reserve({
          meetingId: meta.sessionId || 'desktop-tts',
          context: String(text || ''),
          modelId: ttsModelId,
          maxOutputTokens: estAudioOutTokens
        });
        if (!allowance?.ok) {
          const code = allowance?.code || 'budget_unavailable';
          lastErrorCode = code;
          emit({ type: 'audio.blocked', code });
          throw Error(code);
        }
      }

      let ttsFirstChunkMs = null;
      let ttsSource = 'offline_mock';
      let ttsBytesReceived = 0;
      const playStarted = performance.now();
      let playerRes;
      try {
        playerRes = await player.playStream({
          deviceId: outputId,
          volume: clampPlaybackVolume(cfg.volume, 0.8),
          duckOther: cfg.duckingOptIn === true,
          duckFactor: cfg.duckFactor ?? 0.55,
          signal,
          streamChunks: async writeChunk => {
            const ttsRes = await ttsClient.streamPcmSpeech({
              text,
              signal,
              voiceOverride: cfg.voice,
              onChunk: async (chunk, metaChunk) => {
                if (chunk && typeof chunk.byteLength === 'number') ttsBytesReceived += chunk.byteLength;
                if (ttsFirstChunkMs === null && metaChunk?.tts_first_chunk_ms != null) {
                  ttsFirstChunkMs = metaChunk.tts_first_chunk_ms;
                }
                writeChunk(chunk);
              },
              onTimings: t => {
                if (t?.source) ttsSource = t.source;
                if (t?.tts_first_chunk_ms != null) ttsFirstChunkMs = t.tts_first_chunk_ms;
              }
            });
            if (ttsRes?.source) ttsSource = ttsRes.source;
            if (ttsBytesReceived === 0 && Number.isFinite(ttsRes?.bytes) && ttsRes.bytes > 0) {
              ttsBytesReceived = ttsRes.bytes;
            }
          }
        });
      } catch (err) {
        if (allowance && activeBudgetGuard && typeof activeBudgetGuard.settle === 'function') {
          if (ttsBytesReceived === 0) {
            activeBudgetGuard.settle({ reservationId: allowance.reservationId, refund: true });
          } else {
            const inputTokens = Math.max(1, Math.ceil(Buffer.byteLength(String(text || ''), 'utf8') / 3));
            const outputTokens = Math.max(1, Math.ceil((ttsBytesReceived / 48000) * 25));
            activeBudgetGuard.settle({
              reservationId: allowance.reservationId,
              usage: { input_tokens: inputTokens, output_tokens: outputTokens }
            });
          }
        }
        lastErrorCode = err?.message || 'audio_unavailable';
        throw err;
      }

      if (allowance && activeBudgetGuard && typeof activeBudgetGuard.settle === 'function') {
        const inputTokens = Math.max(1, Math.ceil(Buffer.byteLength(String(text || ''), 'utf8') / 3));
        const outputTokens = ttsBytesReceived > 0
          ? Math.max(1, Math.ceil((ttsBytesReceived / 48000) * 25))
          : Math.max(1, Math.ceil((String(text || '').length / 14) * 25));
        activeBudgetGuard.settle({
          reservationId: allowance.reservationId,
          usage: { input_tokens: inputTokens, output_tokens: outputTokens }
        });
      }

      const sample = normalizeAudioLatencySample({
        source: ttsSource,
        source_capture_ms: preStages.source_capture_ms,
        end_turn_ms: preStages.end_turn_ms,
        ai_first_token_ms: preStages.ai_first_token_ms,
        tts_first_chunk_ms: ttsFirstChunkMs,
        first_audible_ms: playerRes?.first_audible_ms ?? (performance.now() - playStarted)
      });
      lastLatency = sample;
      lastErrorCode = null;
      emit({ type: 'audio.telemetry', latency: sample });
    }
  });

  // Allow forwarding live controls status / pause / mute checks cleanly.
  async function speak({ sessionId, mode = 'manual', text, manualApproved = false, replaceActive = false, preStages = {} } = {}) {
    if (liveControls && typeof liveControls.canPlayAudio === 'function' && !liveControls.canPlayAudio()) {
      const st = liveControls.status?.();
      const code = st?.paused ? 'live_paused' : 'audio_muted';
      lastErrorCode = code;
      return Object.freeze({ ok: false, code });
    }
    if (replaceActive && gate.status().active) {
      gate.stop();
      if (activeRunPromise) {
        try { await activeRunPromise; } catch {}
      }
    }
    if (!gate.status().active) {
      lastErrorCode = null;
      pendingMeta = { mode, preStages, sessionId: sessionId || 'desktop-tts' };
    }
    const run = gate.request({ sessionId, mode, text, manualApproved });
    activeRunPromise = run;
    const res = await run;
    if (activeRunPromise === run) activeRunPromise = null;
    if (!res.ok) {
      const propagated = res.code === 'audio_unavailable' && lastErrorCode ? lastErrorCode : res.code;
      lastErrorCode = propagated;
      return Object.freeze({ ok: false, code: propagated });
    }
    return res;
  }

  return Object.freeze({
    startSession: id => gate.startSession(id),
    setAutomatic: (id, enabled) => gate.setAutomatic(id, enabled),
    setBudgetGuard: nextGuard => { activeBudgetGuard = nextGuard || null; },
    endSession: () => gate.endSession(),
    stop: () => gate.stop(),
    speak,
    status: () => Object.freeze({
      ...gate.status(),
      lastErrorCode,
      lastLatency
    })
  });
}
