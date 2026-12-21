/** FF-124: streaming PCM TTS client for concise spoken hints (zero mic access, no disk audio cache). */
import { createPersistentHttpsTransport } from './openai-hint-client.mjs';

const SPEECH_ENDPOINT = 'https://api.openai.com/v1/audio/speech';
const DEFAULT_TTS_MODEL = 'gpt-4o-mini-tts';
const ALLOWED_VOICES = new Set(['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'onyx', 'nova', 'sage', 'shimmer', 'verse']);
const DEFAULT_INSTRUCTIONS = 'Mów spokojnym, rzeczowym i naturalnym głosem executive do ucha odbiorcy; bez patosu, wyraźne tempo.';

export function prepareConciseSpeechText(text, maxChars = 400) {
  if (typeof text !== 'string') return '';
  const cleaned = text
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\[N\d+\]/g, '')
    .trim();
  if (!cleaned || cleaned.includes('\0')) return '';
  if (cleaned.length <= maxChars) return cleaned;
  const slice = cleaned.slice(0, maxChars);
  const lastStop = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('? '), slice.lastIndexOf('! '));
  if (lastStop >= Math.floor(maxChars * 0.45)) return slice.slice(0, lastStop + 1).trim();
  return slice.trim();
}

export function createOpenAiTtsClient({
  apiKey,
  model = DEFAULT_TTS_MODEL,
  voice = 'ash',
  speed = 1.05,
  timeoutMs = 12000,
  fetchImpl = undefined,
  keepAliveMsecs = 65000,
  idleSocketMs = 55000
} = {}) {
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw Error('openai_key_required');
  let trimmedKey = apiKey.trim();
  if (typeof model !== 'string' || !/^[a-zA-Z0-9._-]{3,60}$/.test(model)) throw Error('invalid_tts_model');
  const normVoice = ALLOWED_VOICES.has(String(voice || '').toLowerCase()) ? String(voice).toLowerCase() : 'ash';

  let persistent = null;
  let effectiveFetch = fetchImpl;
  if (effectiveFetch === undefined) {
    persistent = createPersistentHttpsTransport({ keepAliveMsecs, idleSocketMs });
    effectiveFetch = persistent.fetchFn;
  }
  if (typeof effectiveFetch !== 'function') throw TypeError('fetch_required');

  async function streamPcmSpeech({ text, signal, voiceOverride = null, speedOverride = null, onChunk, onTimings } = {}) {
    const cleanText = prepareConciseSpeechText(text);
    if (!cleanText) throw Error('invalid_tts_text');
    const chosenVoice = voiceOverride && ALLOWED_VOICES.has(String(voiceOverride).toLowerCase())
      ? String(voiceOverride).toLowerCase()
      : normVoice;
    const chosenSpeed = Number.isFinite(Number(speedOverride))
      ? Math.max(0.75, Math.min(1.5, Number(speedOverride)))
      : speed;

    const startedAt = performance.now();
    const timeoutSig = AbortSignal.timeout(timeoutMs);
    const combinedSig = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
    const payload = {
      model,
      voice: chosenVoice,
      input: cleanText,
      instructions: DEFAULT_INSTRUCTIONS,
      response_format: 'pcm',
      speed: chosenSpeed
    };

    const res = await effectiveFetch(SPEECH_ENDPOINT, {
      method: 'POST',
      signal: combinedSig,
      headers: {
        'Authorization': `Bearer ${trimmedKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });

    if (!res?.ok) {
      const status = Number(res?.status || 0);
      if (status === 401 || status === 403) throw Error('openai_unauthorized');
      if (status === 429) throw Error('openai_rate_limited');
      throw Error('tts_unavailable');
    }

    const headersMs = performance.now() - startedAt;
    let firstChunkMs = null;
    let totalBytes = 0;
    let remainder = Buffer.alloc(0);

    if (!res.body) throw Error('tts_unavailable');
    for await (const rawChunk of res.body) {
      if (combinedSig.aborted) {
        const abortErr = Error('The operation was aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      const rawBuf = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      if (rawBuf.length === 0) continue;
      const merged = remainder.length > 0 ? Buffer.concat([remainder, rawBuf]) : rawBuf;
      // 16-bit PCM requires even byte boundaries per sample.
      const evenLen = merged.length - (merged.length % 2);
      remainder = merged.length > evenLen ? merged.subarray(evenLen) : Buffer.alloc(0);
      if (evenLen <= 0) continue;
      const aligned = merged.subarray(0, evenLen);
      totalBytes += aligned.length;
      if (firstChunkMs === null) firstChunkMs = performance.now() - startedAt;
      if (typeof onChunk === 'function') {
        await onChunk(aligned, { headers_ms: headersMs, tts_first_chunk_ms: firstChunkMs, totalBytes });
      }
    }

    if (totalBytes === 0) throw Error('empty_tts_audio');
    const totalMs = performance.now() - startedAt;
    const timingReport = Object.freeze({
      source: 'openai_live',
      model,
      voice: chosenVoice,
      chars: cleanText.length,
      bytes: totalBytes,
      headers_ms: Math.round(headersMs * 100) / 100,
      tts_first_chunk_ms: firstChunkMs !== null ? Math.round(firstChunkMs * 100) / 100 : null,
      tts_total_ms: Math.round(totalMs * 100) / 100
    });
    if (typeof onTimings === 'function') onTimings(timingReport);
    return timingReport;
  }

  return Object.freeze({
    streamPcmSpeech,
    setApiKey: nextKey => {
      if (typeof nextKey === 'string' && nextKey.trim()) trimmedKey = nextKey.trim();
    },
    prewarm: () => persistent?.prewarm?.(),
    close: () => persistent?.close?.()
  });
}
