import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {
  inspectSignedAudioUrlExpiry,
  acquireFirefliesSessionAudio
} from '../coach/fireflies-api-source.mjs';
import { computeVadAndAcoustics } from '../coach/vad-segmenter.mjs';
import { serveCalendar } from '../calendar/server.mjs';

test('FF-213: Fireflies API adapter detects expiring 24h audio_url, refreshes it, handles 429 & Take Notes null fallback', async () => {
  const nowSec = Math.floor(Date.parse('2026-12-13T20:00:00Z') / 1000);
  const expSoon = `https://cdn.fireflies.ai/audio.mp3?Expires=${nowSec + 600}`;
  const expFresh = `https://cdn.fireflies.ai/audio.mp3?Expires=${nowSec + 20 * 3600}`;
  assert.equal(inspectSignedAudioUrlExpiry(expSoon, nowSec * 1000).needsRefresh, true);
  assert.equal(inspectSignedAudioUrlExpiry(expFresh, nowSec * 1000).needsRefresh, false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-ffapi-'));
  const mp3Buf = Buffer.alloc(4096);
  mp3Buf[0] = 0xff; mp3Buf[1] = 0xfb; mp3Buf[2] = 0x90; mp3Buf[3] = 0x00;

  let gqlCalls = 0;
  let dlCalls = 0;
  const mockFetch = async (url, init) => {
    const u = String(url);
    if (u.includes('graphql')) {
      gqlCalls += 1;
      const payload = JSON.parse(init.body);
      if (payload.variables.id === 'take-notes-id') {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              data: {
                transcript: {
                  id: 'take-notes-id',
                  title: 'Take Notes Meeting',
                  duration: 300,
                  audio_url: null,
                  sentences: [{ index: 0, speaker_name: 'Iwo', start_time: 5, end_time: 9, text: 'Potwierdzam zakres.' }]
                }
              }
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
              transcript: {
                id: 'audio-id',
                title: 'Audio Meeting',
                duration: 240,
                audio_url: gqlCalls === 1 ? expSoon : expFresh,
                sentences: [{ index: 0, speaker_name: 'Iwo', start_time: 1, end_time: 4, text: 'Dzien dobry.' }]
              }
            }
          };
        }
      };
    }

    dlCalls += 1;
    if (dlCalls === 1) {
      return { ok: false, status: 429, headers: { get: () => '0' } };
    }
    return {
      ok: true,
      status: 200,
      async arrayBuffer() { return mp3Buf.buffer.slice(mp3Buf.byteOffset, mp3Buf.byteOffset + mp3Buf.byteLength); }
    };
  };

  // Take Notes fallback (no audio_url)
  const takeNotes = await acquireFirefliesSessionAudio({
    transcriptId: 'take-notes-id',
    apiKey: 'ff-test-api-token-001',
    destPath: path.join(dir, 'tn.mp3'),
    fetchImpl: mockFetch
  });
  assert.equal(takeNotes.mediaAvailability, 'text_only_take_notes');
  assert.equal(takeNotes.hasAudio, false);

  // Near-expiry URL triggers refresh before download + 429 retry recovers
  gqlCalls = 0;
  const audioRes = await acquireFirefliesSessionAudio({
    transcriptId: 'audio-id',
    apiKey: 'ff-test-api-token-001',
    destPath: path.join(dir, 'ok.mp3'),
    cachedAudioUrl: expSoon,
    fetchImpl: mockFetch,
    nowFn: () => nowSec * 1000
  });
  assert.equal(audioRes.hasAudio, true);
  assert.equal(audioRes.refreshedUrl, true);
  assert.equal(dlCalls, 2);
  assert.equal(audioRes.audioMeta.valid, true);
});

test('FF-224 DSP: autocorrelation F0 pitch detects 220 Hz sine wave and separates flat vs modulated intonation', () => {
  const sr = 16000;
  const len = sr * 1; // 1 second
  const flatPcm = new Int16Array(len);
  const modPcm = new Int16Array(len);

  for (let i = 0; i < len; i += 1) {
    const t = i / sr;
    flatPcm[i] = Math.round(12000 * Math.sin(2 * Math.PI * 220 * t));
    const f = i < len / 2 ? 140 : 250;
    modPcm[i] = Math.round(12000 * Math.sin(2 * Math.PI * f * t));
  }

  const flatRes = computeVadAndAcoustics({ pcm16Samples: flatPcm, sampleRateHz: sr });
  const modRes = computeVadAndAcoustics({ pcm16Samples: modPcm, sampleRateHz: sr });

  assert.ok(flatRes.objectiveMetrics.pitchMeanHz >= 205 && flatRes.objectiveMetrics.pitchMeanHz <= 235,
    `Expected ~220 Hz, got ${flatRes.objectiveMetrics.pitchMeanHz}`);
  assert.ok(flatRes.objectiveMetrics.pitchStdDevHz < 5, 'Monotone sine wave has near-zero pitch stdDev');
  assert.ok(modRes.objectiveMetrics.pitchStdDevHz > 30, 'Two-pitch signal shows high modulation stdDev');
});

test('FF-220 / FF-222: serveCalendar exposes Dark Premium 11-view /coach-ui, /coach.mjs & /coach.css under strict CSP', async () => {
  const mockArchive = { status: () => ({ ready: true }), entries: () => [], getPrefs: async () => ({}) };
  const { server, url } = await serveCalendar(mockArchive, {});
  const origin = new URL(url).origin;

  const getPath = route => new Promise((resolve, reject) => {
    http.get(`${origin}${route}`, res => {
      let body = '';
      res.on('data', c => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });

  try {
    const htmlRes = await getPath('/coach-ui');
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers['content-security-policy'], /default-src 'self'/);
    assert.ok(!/<script[^>]*>[\s\S]+<\/script>/i.test(htmlRes.body), 'No inline scripts allowed');
    for (const viewId of ['dashboard', 'meeting_review', 'voice_coach', 'executive_coach', 'english_coach', 'polish_coach', 'training_center', 'progress', 'audio_library', 'settings', 'api_usage']) {
      assert.ok(htmlRes.body.includes(`data-view="${viewId}"`), `Missing view ${viewId}`);
    }
    const jsRes = await getPath('/coach.mjs');
    const cssRes = await getPath('/coach.css');
    assert.equal(jsRes.status, 200);
    assert.equal(cssRes.status, 200);
  } finally {
    await new Promise(ok => server.close(ok));
  }
});
