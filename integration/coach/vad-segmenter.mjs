/**
 * FF-215: Pure-Node PCM16 Voice Activity Detector (VAD), Objective Acoustic Metrics & Offset Mapper.
 */

export function computeVadAndAcoustics({
  pcm16Samples,
  sampleRateHz = 16000,
  frameMs = 20,
  speechThresholdDb = -38,
  minSilencePauseMs = 300,
  hangoverMs = 120
} = {}) {
  if (!pcm16Samples || !pcm16Samples.length) {
    return {
      durationMs: 0,
      speechMs: 0,
      silenceMs: 0,
      speechRatio: 0,
      segments: [],
      pauseRangesMs: [],
      objectiveMetrics: { avgPauseMs: 0, dynamicRangeDb: 0, voicedFrames: 0 }
    };
  }

  const samplesPerFrame = Math.max(80, Math.round((sampleRateHz * frameMs) / 1000));
  const totalFrames = Math.floor(pcm16Samples.length / samplesPerFrame);
  const frameDb = [];
  const rawActive = [];

  for (let f = 0; f < totalFrames; f += 1) {
    const start = f * samplesPerFrame;
    let sumSq = 0;
    for (let i = start; i < start + samplesPerFrame; i += 1) {
      const s = pcm16Samples[i] / 32768;
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / samplesPerFrame);
    const db = rms > 1e-6 ? 20 * Math.log10(rms) : -120;
    frameDb.push(db);
    rawActive.push(db >= speechThresholdDb);
  }

  // Hangover smoothing
  const hangoverFrames = Math.max(0, Math.round(hangoverMs / frameMs));
  const active = [...rawActive];
  let hang = 0;
  for (let i = 0; i < totalFrames; i += 1) {
    if (rawActive[i]) hang = hangoverFrames;
    else if (hang > 0) {
      active[i] = true;
      hang -= 1;
    }
  }

  // Group into speech & silence ranges
  const segments = [];
  const pauseRangesMs = [];
  let inSpeech = false;
  let segStart = 0;
  let silStart = 0;

  for (let f = 0; f < totalFrames; f += 1) {
    const tMs = f * frameMs;
    if (active[f] && !inSpeech) {
      if (f > 0 && (tMs - silStart) >= minSilencePauseMs) {
        pauseRangesMs.push({ startMs: silStart, endMs: tMs, durationMs: tMs - silStart });
      }
      segStart = tMs;
      inSpeech = true;
    } else if (!active[f] && inSpeech) {
      segments.push({ startMs: segStart, endMs: tMs, durationMs: tMs - segStart });
      silStart = tMs;
      inSpeech = false;
    }
  }
  const totalMs = Math.round((pcm16Samples.length / sampleRateHz) * 1000);
  if (inSpeech) {
    segments.push({ startMs: segStart, endMs: totalMs, durationMs: totalMs - segStart });
  } else if ((totalMs - silStart) >= minSilencePauseMs && segments.length > 0) {
    pauseRangesMs.push({ startMs: silStart, endMs: totalMs, durationMs: totalMs - silStart });
  }

  const speechMs = segments.reduce((acc, s) => acc + s.durationMs, 0);
  const silenceMs = Math.max(0, totalMs - speechMs);
  const speechRatio = totalMs > 0 ? Number((speechMs / totalMs).toFixed(4)) : 0;

  const speechDbs = frameDb.filter((_, idx) => active[idx]);
  const maxDb = speechDbs.length ? Math.max(...speechDbs) : -90;
  const minSpeechDb = speechDbs.length ? Math.min(...speechDbs) : -90;
  const avgPauseMs = pauseRangesMs.length
    ? Math.round(pauseRangesMs.reduce((a, p) => a + p.durationMs, 0) / pauseRangesMs.length)
    : 0;

  // Build compacted VAD timeline offset map: compactMs -> originalMs
  let compactCursor = 0;
  const offsetMap = segments.map(s => {
    const entry = {
      compactStartMs: compactCursor,
      compactEndMs: compactCursor + s.durationMs,
      originalStartMs: s.startMs,
      originalEndMs: s.endMs
    };
    compactCursor += s.durationMs;
    return entry;
  });

  const mapCompactToOriginalMs = (compactMs) => {
    const target = Math.max(0, Math.round(compactMs));
    for (const m of offsetMap) {
      if (target >= m.compactStartMs && target <= m.compactEndMs) {
        return m.originalStartMs + (target - m.compactStartMs);
      }
    }
    return offsetMap.length ? offsetMap[offsetMap.length - 1].originalEndMs : target;
  };

  return {
    durationMs: totalMs,
    speechMs,
    silenceMs,
    speechRatio,
    segments,
    pauseRangesMs,
    offsetMap,
    mapCompactToOriginalMs,
    objectiveMetrics: {
      avgPauseMs,
      dynamicRangeDb: Number(Math.max(0, maxDb - minSpeechDb).toFixed(2)),
      voicedFrames: speechDbs.length
    }
  };
}
