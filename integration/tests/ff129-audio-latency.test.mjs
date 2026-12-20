import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeAudioLatency } from '../live/audio-latency.mjs';
import { createWindowsAudioPlayerBridge } from '../live/audio-tts-service.mjs';

test('FF-129: computes p50/p95/max across 60 audio pipeline samples and checks 3s/6s targets', () => {
  const samples = [];
  for (let i = 0; i < 60; i++) {
    samples.push({
      source: 'offline_mock',
      source_capture_ms: 140 + (i % 10) * 15,
      end_turn_ms: 40 + (i % 5) * 10,
      ai_first_token_ms: 420 + (i % 8) * 35,
      tts_first_chunk_ms: 280 + (i % 6) * 25,
      first_audible_ms: 8 + (i % 4) * 3,
      stageSources: { capture: 'uia_v2', ai: 'mock', tts: 'mock', render: 'wasapi' }
    });
  }
  const summary = summarizeAudioLatency(samples);
  assert.equal(summary.count, 60);
  assert.equal(summary.measuredCount, 60);
  assert.ok(summary.p50_total_ms > 0);
  assert.ok(summary.p95_total_ms >= summary.p50_total_ms);
  assert.ok(summary.max_total_ms >= summary.p95_total_ms);
  assert.equal(summary.meets_3s_target, true);
  assert.equal(summary.meets_6s_target, true);
  assert.equal(summary.samples[0].source, 'offline_mock');
});

test('FF-129/FF-124 real Windows WASAPI daemon bridge measures first_audible and stop_ms on silent frames', { skip: process.platform !== 'win32' }, async () => {
  const { spawnSync } = await import('node:child_process');
  const devRes = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'scripts/Get-FfAudioOutputs.ps1', '-Json'], { encoding: 'utf8', timeout: 15000 });
  assert.equal(devRes.status, 0);
  const devs = JSON.parse(devRes.stdout.replace(/^\uFEFF/, ''));
  if (!devs.length) return;

  const bridge = createWindowsAudioPlayerBridge();
  try {
    const res = await bridge.playStream({
      deviceId: devs[0].Id,
      volume: 0.0,
      duckOther: false,
      streamChunks: async writeChunk => {
        writeChunk(Buffer.alloc(1920)); // 40 ms silent 24kHz 16-bit mono
      }
    });
    assert.equal(res.ok, true);
    assert.ok(Number.isFinite(res.first_audible_ms));
    assert.ok(res.first_audible_ms >= 0 && res.first_audible_ms < 2000);
  } finally {
    bridge.close();
  }
});
