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

const NON_TERMINAL_ABBREV_RE = /(?:^|[\s(])(?:np|tzn|itd|itp|ok|dr|mgr|prof|ul|godz|al|pl|os|tel|art|ust|pkt|nr|str|vs|mr|ms|mrs|sr|jr|st|m\.in|e\.g|i\.e)\.$/i;

function cleanSpeechMarkdown(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/^\s*(?:#{1,6}\s+|[-*•–—]\s+|\d+[.)]\s+)/gm, '')
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts the first complete speakable sentence from a live hint stream buffer so L3 TTS
 * can start synthesis concurrently with remaining LLM tokens (lower TTFA).
 * Requires trailing whitespace after terminal punctuation so incomplete numbers/ellipses are never split.
 */
export function extractFirstSpeakableSentence(rawText, { minChars = 24, maxChars = 220 } = {}) {
  const cleaned = cleanSpeechMarkdown(rawText);
  if (!cleaned || cleaned.length < minChars) return null;
  // Require at least one trailing space/newline after punctuation in raw text so we know the token boundary completed.
  const hasTrailingSpaceAfterPunct = /[.!?…](?:["'”»)\]]*)\s+\S/.test(String(rawText || '').replace(/\r\n/g, '\n'));
  const hasLineBreakAfterPunct = /[.!?…](?:["'”»)\]]*)\s*\n/.test(String(rawText || '').replace(/\r\n/g, '\n'));
  if (!hasTrailingSpaceAfterPunct && !hasLineBreakAfterPunct) return null;

  const re = /([.!?…])(["'”»)\]]*)(\s+|$)/g;
  let match;
  while ((match = re.exec(cleaned)) !== null) {
    const punct = match[1];
    const endIdx = match.index + punct.length + match[2].length;
    const afterStart = endIdx + match[3].length;
    const nextChar = cleaned[afterStart] || '';
    if (punct === '.' && match.index > 0 && /\d/.test(cleaned[match.index - 1]) && /\d/.test(nextChar)) {
      continue; // Decimal or date like 3.5 or 12.01.2027
    }
    const candidate = cleaned.slice(0, endIdx).trim();
    if (punct === '.' && NON_TERMINAL_ABBREV_RE.test(candidate)) {
      continue;
    }
    if (candidate.length < minChars) continue;
    if (candidate.length > maxChars) return null;
    // Ensure we actually saw whitespace after this boundary (or a newline in raw text)
    if (!match[3] && !hasLineBreakAfterPunct) continue;
    return Object.freeze({ sentence: candidate, length: candidate.length });
  }
  return null;
}

/**
 * Strips an already-spoken first sentence from the final shortAnswer so hint.ready
 * only synthesizes the remaining tail (zero duplicate reading).
 */
export function extractRemainingSpeechText(finalText, spokenFirstSentence) {
  const fullClean = cleanSpeechMarkdown(finalText);
  const firstClean = cleanSpeechMarkdown(spokenFirstSentence);
  if (!fullClean) return '';
  if (!firstClean) return fullClean;
  const fullLow = fullClean.toLowerCase();
  const firstLow = firstClean.toLowerCase();
  if (fullLow === firstLow) return '';
  if (fullLow.startsWith(firstLow)) {
    const tail = fullClean.slice(firstClean.length).replace(/^[\s\-–—:,;]+/, '').trim();
    return tail.length >= 6 ? tail : '';
  }
  // Fallback when final answer slightly rephrased punctuation: avoid double-reading if first 24 chars match.
  const probe = firstLow.slice(0, Math.min(28, firstLow.length));
  if (probe.length >= 16 && fullLow.startsWith(probe)) {
    const cutIdx = fullClean.indexOf(firstClean.slice(-12));
    if (cutIdx >= 0) {
      const tail = fullClean.slice(cutIdx + Math.min(12, firstClean.length)).replace(/^[\s\-–—:,;]+/, '').trim();
      return tail.length >= 6 ? tail : '';
    }
  }
  return fullClean;
}

/**
 * Coordinates first-sentence L3 TTS streaming across hint.started -> hint.delta -> hint.ready / hint.error / cancel.
 * Preserves budgetGuard, routing safety, liveControls, and zero duplicate playback.
 */
export function createStreamingTtsCoordinator({
  audioTtsService,
  sessionId = 'desktop-live-l3',
  isEligible = () => false,
  minSentenceChars = 24,
  maxSentenceChars = 220
} = {}) {
  let active = null;
  let seqId = 0;

  function jobKeyOf(msg) {
    return String(msg?.jobId || msg?.operationId || '');
  }

  function abort() {
    if (active) {
      active.cancelled = true;
      active = null;
    }
    try { audioTtsService?.stop?.(); } catch {}
  }

  function observe(message) {
    if (!message || !audioTtsService) return;
    const type = message.type;

    if (type === 'hint.started') {
      const key = jobKeyOf(message);
      active = {
        id: ++seqId,
        key,
        commandId: message.commandId || '',
        buffer: '',
        firstSpoken: false,
        firstSentence: '',
        firstPromise: null,
        cancelled: false
      };
      return;
    }

    if (type === 'hint.delta') {
      const cmdId = message.commandId || active?.commandId || '';
      if (!isEligible(cmdId)) return;
      const key = jobKeyOf(message);
      if (!active || (key && active.key && active.key !== key)) {
        active = {
          id: ++seqId,
          key,
          commandId: cmdId,
          buffer: '',
          firstSpoken: false,
          firstSentence: '',
          firstPromise: null,
          cancelled: false
        };
      }
      if (active.cancelled || active.firstSpoken) return;
      if (typeof message.delta === 'string' && message.delta) {
        active.buffer += message.delta;
      }
      const extracted = extractFirstSpeakableSentence(active.buffer, {
        minChars: minSentenceChars,
        maxChars: maxSentenceChars
      });
      if (!extracted) return;
      active.firstSpoken = true;
      active.firstSentence = extracted.sentence;
      const jobRef = active;
      jobRef.firstPromise = Promise.resolve(audioTtsService.speak({
        sessionId,
        mode: 'automatic',
        replaceActive: true,
        text: extracted.sentence,
        preStages: { streaming_first_sentence: true }
      })).catch(() => ({ ok: false, code: 'audio_unavailable' }));
      return;
    }

    if (type === 'hint.error' || type === 'hint.invalidate' || type === 'desktop.error') {
      const key = jobKeyOf(message);
      if (active && (!key || !active.key || active.key === key)) {
        const hadAudio = active.firstSpoken;
        active.cancelled = true;
        active = null;
        if (hadAudio) {
          try { audioTtsService.stop?.(); } catch {}
        }
      }
      return;
    }

    if (type === 'hint.ready') {
      const shortAnswer = typeof message.shortAnswer === 'string' ? message.shortAnswer.trim() : '';
      const cmdId = message.commandId || active?.commandId || '';
      const key = jobKeyOf(message);
      const matchedJob = active && (!key || !active.key || active.key === key) ? active : null;
      if (matchedJob) active = null;
      if (!shortAnswer || !isEligible(cmdId)) return;

      const preStages = {
        source_capture_ms: message.latency?.capture_ms,
        ai_first_token_ms: message.latency?.ttft_ms
      };

      if (matchedJob && !matchedJob.cancelled && matchedJob.firstSpoken) {
        const tail = extractRemainingSpeechText(shortAnswer, matchedJob.firstSentence);
        if (!tail) return;
        const myId = matchedJob.id;
        void Promise.resolve(matchedJob.firstPromise).then(firstRes => {
          if (matchedJob.cancelled || !firstRes?.ok || !isEligible(cmdId)) return;
          if (active && active.id !== myId) return;
          return audioTtsService.speak({
            sessionId,
            mode: 'automatic',
            replaceActive: false,
            text: tail,
            preStages
          });
        }).catch(() => {});
        return;
      }

      void Promise.resolve(audioTtsService.speak({
        sessionId,
        mode: 'automatic',
        replaceActive: true,
        text: shortAnswer,
        preStages
      })).catch(() => {});
    }
  }

  return Object.freeze({
    observe,
    abort,
    state: () => active ? Object.freeze({ key: active.key, firstSpoken: active.firstSpoken, firstSentence: active.firstSentence }) : null
  });
}
