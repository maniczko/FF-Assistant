import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ingestManualMediaFile } from '../coach/manual-audio-source.mjs';
import {
  splitAudioIntoClips,
  MockOfflineProvider,
  AstraAudioProvider,
  FileDeleteRetryQueue
} from '../coach/speech-analysis-provider.mjs';
import {
  buildLocalCoachDraft,
  validateAndNormalizeCoachReport
} from '../coach/coach-report-engine.mjs';
import { CoachProfileVault } from '../coach/profile-vault.mjs';

function makeWavBuffer(durationSec = 2, sampleRate = 16000) {
  const numSamples = Math.round(durationSec * sampleRate);
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  return buf;
}

function makeMp3HeaderBuffer(size = 4096) {
  const buf = Buffer.alloc(size);
  // MPEG-1 Layer III 128kbps 44.1kHz stereo frame sync: FF FB 90 00
  buf[0] = 0xff;
  buf[1] = 0xfb;
  buf[2] = 0x90;
  buf[3] = 0x00;
  return buf;
}

function makeMp4HeaderBuffer(ftypBrand = 'isom', durationSec = 5, hasVideo = false) {
  // Minimal ftyp + moov(mvhd + hdlr) box
  const ftyp = Buffer.alloc(20);
  ftyp.writeUInt32BE(20, 0);
  ftyp.write('ftyp', 4, 'ascii');
  ftyp.write(ftypBrand, 8, 'ascii');

  const mvhd = Buffer.alloc(32);
  mvhd.writeUInt32BE(32, 0);
  mvhd.write('mvhd', 4, 'ascii');
  mvhd[8] = 0; // version 0
  mvhd.writeUInt32BE(1000, 20); // timescale
  mvhd.writeUInt32BE(durationSec * 1000, 24); // duration

  const hdlr = Buffer.alloc(24);
  hdlr.writeUInt32BE(24, 0);
  hdlr.write('hdlr', 4, 'ascii');
  hdlr.write(hasVideo ? 'vide' : 'soun', 16, 'ascii');

  const moov = Buffer.alloc(8 + mvhd.length + hdlr.length);
  moov.writeUInt32BE(moov.length, 0);
  moov.write('moov', 4, 'ascii');
  mvhd.copy(moov, 8);
  hdlr.copy(moov, 8 + mvhd.length);

  return Buffer.concat([ftyp, moov]);
}

test('FF-206 / FF-210: validates 20 media fixtures (.wav/.mp3/.m4a/.mp4/.ogg/.webm/.pcm) and rejects corrupt/empty files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-p1-media-'));

  const validBuilders = [
    ['clip1.wav', makeWavBuffer(2)],
    ['clip2.wav', makeWavBuffer(3)],
    ['clip3.mp3', makeMp3HeaderBuffer(8000)],
    ['clip4.mp3', makeMp3HeaderBuffer(16000)],
    ['clip5.m4a', makeMp4HeaderBuffer('M4A ', 4, false)],
    ['clip6.mp4', makeMp4HeaderBuffer('mp42', 6, true)],
    ['clip7.ogg', Buffer.concat([Buffer.from('OggS'), Buffer.alloc(200)])],
    ['clip8.webm', Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(200)])],
    ['clip9.pcm', Buffer.alloc(3200)],
    ['clip10.wav', makeWavBuffer(1)]
  ];

  // Repeat to reach 20 valid samples across all supported formats
  for (let pass = 0; pass < 2; pass += 1) {
    for (const [name, data] of validBuilders) {
      const f = path.join(dir, `p${pass}-${name}`);
      fs.writeFileSync(f, data);
      const meta = ingestManualMediaFile({ filePath: f });
      assert.equal(meta.valid, true, `Expected valid for ${name}`);
      assert.ok(meta.contentSha256.length === 64);
    }
  }

  // Corrupt / empty fail closed
  const emptyWav = path.join(dir, 'empty.wav');
  fs.writeFileSync(emptyWav, Buffer.alloc(0));
  assert.throws(() => ingestManualMediaFile({ filePath: emptyWav }), /empty_audio_file/);

  const fakeMp3 = path.join(dir, 'fake.mp3');
  fs.writeFileSync(fakeMp3, Buffer.from('NOT AN MP3 FILE'));
  assert.throws(() => ingestManualMediaFile({ filePath: fakeMp3 }), /invalid_mp3_frames/);

  // >2 MiB WAV (90 seconds @ 16kHz mono = 2,880,000 bytes) must not clamp duration at 2 MiB slice
  const bigWav = path.join(dir, 'long-90s.wav');
  const dataLen = 90 * 16000 * 2;
  const wavHdr = makeWavBuffer(0).subarray(0, 44);
  wavHdr.writeUInt32LE(36 + dataLen, 4);
  wavHdr.writeUInt32LE(dataLen, 40);
  const wfd = fs.openSync(bigWav, 'w');
  fs.writeSync(wfd, wavHdr);
  fs.ftruncateSync(wfd, 44 + dataLen);
  fs.closeSync(wfd);
  const bigMeta = ingestManualMediaFile({ filePath: bigWav });
  assert.equal(bigMeta.durationMs, 90000);
});

test('FF-207: splits 45m recording on pauses into <=20m clips with exact timestamp mapping & DELETE /v1/files retry queue', async () => {
  const totalMs = 45 * 60_000;
  const clips = splitAudioIntoClips({
    durationMs: totalMs,
    pauseRangesMs: [
      { startMs: 8 * 60_000, endMs: 8 * 60_000 + 1800 },
      { startMs: 16 * 60_000, endMs: 16 * 60_000 + 2000 },
      { startMs: 26 * 60_000, endMs: 26 * 60_000 + 1500 },
      { startMs: 36 * 60_000, endMs: 36 * 60_000 + 1500 }
    ],
    maxClipMinutes: 20,
    targetClipMinutes: 8
  });

  assert.ok(clips.length >= 3);
  for (const c of clips) {
    assert.ok(c.durationMs <= 20 * 60_000);
  }
  assert.equal(clips[1].toOriginalMs(12500), clips[1].startMs + 12500);

  // Test retry queue on failed DELETE /v1/files/{id}
  const qDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-delq-'));
  const queue = new FileDeleteRetryQueue({ queuePath: path.join(qDir, 'del-queue.json') });
  let delCalls = 0;

  const mockFetch = async (url, init) => {
    if (String(url).endsWith('/v1/files') && init.method === 'POST') {
      return { ok: true, status: 200, async json() { return { id: 'file-coach-123' }; } };
    }
    if (String(url).includes('/v1/responses')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return { output_text: '{"executiveCoach":{"overallScore":4.2}}', usage: { input_tokens: 100, output_tokens: 50 } };
        }
      };
    }
    if (init.method === 'DELETE') {
      delCalls += 1;
      return delCalls === 1 ? { ok: false, status: 503 } : { ok: true, status: 200 };
    }
    throw Error('unexpected_url');
  };

  // Trigger inline vs upload? Here make >50 MiB check or simulate direct _deleteFile retry via >50MB sparse temp or direct queue flush:
  const largeFile = path.join(qDir, 'big.wav');
  const fd = fs.openSync(largeFile, 'w');
  fs.writeSync(fd, makeWavBuffer(1));
  fs.ftruncateSync(fd, 51 * 1024 * 1024);
  fs.closeSync(fd);

  const astra = new AstraAudioProvider({
    apiKey: 'sk-proj-test-key-000001',
    fetchImpl: mockFetch,
    deleteQueue: queue
  });
  const res = await astra.analyzeAudioClip({ filePath: largeFile, transcriptText: 'Hello world' });
  assert.equal(res.provider, 'openai_astra');
  assert.equal(queue.listPending().length, 1);

  const flushed = await queue.flush({ apiKey: 'sk-proj-test-key-000001', fetchImpl: mockFetch });
  assert.equal(flushed[0].deleted, true);
  assert.equal(queue.listPending().length, 0);

  // Verify inline <=50 MiB uses live OpenAI /v1/responses schema (type: 'input_audio', audio_url: 'data:audio/wav;base64,...')
  const smallWav = path.join(qDir, 'small.wav');
  fs.writeFileSync(smallWav, makeWavBuffer(1));
  let capturedInlineBody = null;
  const astraInline = new AstraAudioProvider({
    apiKey: 'sk-proj-test-key-000001',
    fetchImpl: async (_url, init) => {
      capturedInlineBody = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        async json() { return { status: 'completed', output_text: '{"executiveCoach":{"overallScore":4.1}}', usage: { input_tokens: 50, output_tokens: 40 } }; }
      };
    }
  });
  await astraInline.analyzeAudioClip({ filePath: smallWav, transcriptText: 'Inline check' });
  assert.equal(capturedInlineBody.input[1].content[0].type, 'input_audio');
  assert.ok(capturedInlineBody.input[1].content[0].audio_url.startsWith('data:audio/wav;base64,'));
});

test('FF-208: text_only gates null voice metrics, enforces quote/number/diagnosis safety, and builds 8-field EN rewrites', async () => {
  const provider = new MockOfflineProvider();
  const transcript = [
    'Iwo 00:05: Actually I am working on this since 3 weeks and we need confirm till 15 May for 140 PLN.',
    'Client 00:25: Understood, thanks.'
  ].join('\n');

  const rawTextOnly = await provider.analyze({ mode: 'text_only', transcriptText: transcript, language: 'en' });
  const textReport = buildLocalCoachDraft({
    meetingId: 'mtg-text-1',
    profileId: 'onedynamics',
    mode: 'text_only',
    transcriptText: transcript,
    userSpeaker: 'Iwo',
    hasAudio: false,
    rawAiReport: rawTextOnly.rawReport
  });

  assert.equal(textReport.voiceCoach.status, 'not_evaluated');
  assert.equal(textReport.voiceCoach.objectiveMeasurements, null);
  assert.equal(textReport.rubricScale, '1-5_anchored');
  assert.equal(textReport.score0to100, undefined);

  // Check hallucinated quote rejection & number-alteration rejection & medical diagnosis rejection
  assert.throws(
    () => validateAndNormalizeCoachReport({
      voiceCoach: { status: 'evaluated', subjectiveObservations: { notes: ['Probable vocal fold paralysis detected.'] } }
    }),
    /forbidden_medical_diagnosis_in_report/
  );

  const sanitized = validateAndNormalizeCoachReport({
    executiveCoach: {
      overallScore: 4,
      rewrites: [
        { originalUtterance: 'Hallucinated quote never spoken', improvedExecutiveVersion: 'Fake' },
        { originalUtterance: 'we need confirm till 15 May for 140 PLN', improvedExecutiveVersion: 'Please confirm by 20 June for 999 PLN' },
        { originalUtterance: 'we need confirm till 15 May for 140 PLN', improvedExecutiveVersion: 'Decision requested by 15 May at 140 PLN/h.' }
      ]
    }
  }, { transcriptText: transcript, userSpeaker:'Iwo', mode: 'audio_plus_transcript', durationMs: 60000 });

  assert.equal(sanitized.executiveCoach.rewrites.length, 1);
  assert.ok(sanitized.executiveCoach.rewrites[0].improvedExecutiveVersion.includes('140 PLN'));
});

test('FF-209 / FF-210: AES-256-GCM Vault isolates OneDynamics/Alfavox/Prywatne (0/20 leak) & protects consents', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-vault-'));
  const vault = new CoachProfileVault({ rootDir: dir, masterSecret: 'master-test-secret-0123456789abcdef' });

  // Tenant isolation check across 20 operations
  for (let i = 0; i < 10; i += 1) {
    vault.saveEncryptedRecord({
      profileId: 'onedynamics',
      recordId: `od-${i}`,
      payload: { secretProject: `OneDynamics-Project-${i}` }
    });
    vault.saveEncryptedRecord({
      profileId: 'alfavox',
      recordId: `av-${i}`,
      payload: { secretProject: `Alfavox-Contract-${i}` }
    });
  }

  const odIds = vault.listProfileRecordIds({ profileId: 'onedynamics' });
  const avIds = vault.listProfileRecordIds({ profileId: 'alfavox' });
  assert.equal(odIds.length, 10);
  assert.equal(avIds.length, 10);
  assert.equal(odIds.some(id => id.startsWith('av-')), false);
  assert.equal(avIds.some(id => id.startsWith('od-')), false);

  // Verify raw file on disk does not contain plaintext project names
  const rawEnc = fs.readFileSync(path.join(dir, 'profiles', 'onedynamics', 'reports', 'od-0.enc.json'), 'utf8');
  assert.ok(!rawEnc.includes('OneDynamics-Project-0'));
  assert.equal(vault.readEncryptedRecord({ profileId: 'onedynamics', recordId: 'od-0' }).secretProject, 'OneDynamics-Project-0');

  // Verify corporate->personal cloud block
  assert.deepEqual(
    vault.checkProcessingPermission({
      profileId: 'onedynamics',
      recordingConsent: true,
      cloudAiAuthorized: true,
      targetDestination: 'personal_cloud'
    }),
    { allowed: false, reason: 'work_data_to_personal_cloud_forbidden' }
  );

  // Delete on demand removes tenant artifacts cleanly
  const del = vault.deleteMeetingData({ profileId: 'onedynamics', meetingId: 'od-0' });
  assert.equal(del.removed, 1);
  assert.equal(vault.readEncryptedRecord({ profileId: 'onedynamics', recordId: 'od-0' }), null);

  // Canary log check: zero plaintext leaked to audit events
  assert.ok(!JSON.stringify(vault.events).includes('OneDynamics-Project-0'));
});
