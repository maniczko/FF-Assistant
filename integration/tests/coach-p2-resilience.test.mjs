import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  GoogleDriveArchiveSource,
  EXPECTED_DRIVE_ACCOUNT,
  pairAndDeduplicateDriveArtifacts
} from '../coach/google-drive-source.mjs';
import {
  buildTestPdfBuffer,
  extractTextFromPdfBuffer,
  parseFirefliesPdfTranscript,
  matchAndEnrichWithFirefliesSentences
} from '../coach/pdf-transcript-parser.mjs';
import { computeVadAndAcoustics } from '../coach/vad-segmenter.mjs';
import { CoachOrchestrator } from '../coach/coach-orchestrator.mjs';
import { CoachProfileVault } from '../coach/profile-vault.mjs';
import { readCoachBudgetConfig, CoachBudgetGuard } from '../coach/coach-budget-guard.mjs';

const CONFIG_PATH = path.resolve('config/coach-budget-2026-12-13.json');

function makeSpeechWav(filePath, durationSec = 2, sampleRate = 16000) {
  const numSamples = Math.round(durationSec * sampleRate);
  const pcm = Buffer.alloc(numSamples * 2);
  // First 0.8s speech (~6000 amplitude sine wave), middle 0.5s silence, tail 0.7s speech
  for (let i = 0; i < numSamples; i += 1) {
    const t = i / sampleRate;
    const isSpeech = t < 0.8 || t > 1.3;
    const val = isSpeech ? Math.round(6000 * Math.sin(2 * Math.PI * 220 * t)) : 0;
    pcm.writeInt16LE(val, i * 2);
  }
  const hdr = Buffer.alloc(44);
  hdr.write('RIFF', 0, 'ascii');
  hdr.writeUInt32LE(36 + pcm.length, 4);
  hdr.write('WAVE', 8, 'ascii');
  hdr.write('fmt ', 12, 'ascii');
  hdr.writeUInt32LE(16, 16);
  hdr.writeUInt16LE(1, 20);
  hdr.writeUInt16LE(1, 22);
  hdr.writeUInt32LE(sampleRate, 24);
  hdr.writeUInt32LE(sampleRate * 2, 28);
  hdr.writeUInt16LE(2, 32);
  hdr.writeUInt16LE(16, 34);
  hdr.write('data', 36, 'ascii');
  hdr.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(filePath, Buffer.concat([hdr, pcm]));
}

test('FF-236 / REQ-VC24: pairs Drive Recordings/Transcripts/Summaries, deduplicates exports, blocks wrong account & 151-MP3 historical backfill', async () => {
  // Reject personal iwozynda account
  assert.throws(
    () => new GoogleDriveArchiveSource({ accountEmail: 'iwozynda@gmail.com' }),
    /invalid_drive_account/
  );

  // Pair + dedup identical exports
  const driveFiles = [
    { id: 'r1', name: 'OneDynamics Daily Sync.mp3', mimeType: 'audio/mpeg', size: '45545429', createdTime: '2026-12-13T10:00:00Z' },
    { id: 'r1_dup', name: 'OneDynamics Daily Sync (1).mp3', mimeType: 'audio/mpeg', size: '45545429', createdTime: '2026-12-13T10:00:51Z' },
    { id: 't1', name: 'OneDynamics Daily Sync-transcript-abc.pdf', mimeType: 'application/pdf', size: '51000', createdTime: '2026-12-13T10:01:00Z' },
    { id: 's1', name: 'OneDynamics Daily Sync-summary-abc.pdf', mimeType: 'application/pdf', size: '42000', createdTime: '2026-12-13T10:01:05Z' },
    // Big 386.7 MiB MP3 -> chunk flag
    { id: 'r_big', name: 'Alfavox Townhall.mp3', mimeType: 'audio/mpeg', size: String(405435035), createdTime: '2026-12-13T11:00:00Z' },
    // PDF-only Take Notes session (no mp3)
    { id: 't_only', name: 'Private Take Notes 2026-12-08-transcript-xyz.pdf', mimeType: 'application/pdf', size: '28000', createdTime: '2026-12-08T09:00:00Z' }
  ];

  const { sessions, duplicateExports } = pairAndDeduplicateDriveArtifacts(driveFiles);
  assert.equal(duplicateExports.length, 1);
  assert.equal(sessions.length, 3);
  const daily = sessions.find(s => s.stem.includes('onedynamics'));
  assert.equal(daily.mediaAvailability, 'audio_plus_pdf');
  const townhall = sessions.find(s => s.stem.includes('alfavox'));
  assert.equal(townhall.recording.requiresChunkingBeforeUpload, true);
  const takeNotes = sessions.find(s => s.stem.includes('take notes'));
  assert.equal(takeNotes.mediaAvailability, 'pdf_only');

  // Test delta-sync watermark & 403 rateLimitExceeded backoff retry
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-drive-'));
  const src = new GoogleDriveArchiveSource({
    accountEmail: EXPECTED_DRIVE_ACCOUNT,
    statePath: path.join(dir, 'drive-state.json'),
    ingestAfterUtc: '2026-12-13T09:00:00Z'
  });

  let attempts = 0;
  const mockFetch = async url => {
    const u = String(url);
    if (u.includes('1UQEygnMOh27PSs4rA5QDffzALI_Ccaub')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            files: [
              { id: 'fld-rec', name: 'Recordings', mimeType: 'application/vnd.google-apps.folder' },
              { id: 'fld-trn', name: 'Transcripts', mimeType: 'application/vnd.google-apps.folder' }
            ]
          };
        }
      };
    }
    if (u.includes('fld-rec')) {
      attempts += 1;
      if (attempts === 1) {
        return {
          ok: false,
          status: 403,
          async text() { return JSON.stringify({ error: { errors: [{ reason: 'userRateLimitExceeded' }] } }); }
        };
      }
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            files: [
              { id: 'new-1', name: 'OneDynamics Sprint.mp3', mimeType: 'audio/mpeg', size: '2048000', createdTime: '2026-12-13T12:00:00Z' },
              { id: 'old-1', name: 'Historical 2025.mp3', mimeType: 'audio/mpeg', size: '3000000', createdTime: '2025-11-10T12:00:00Z' }
            ]
          };
        }
      };
    }
    return { ok: true, status: 200, async json() { return { files: [] }; } };
  };

  const syncRes = await src.syncCatalog({ accessToken: 'mock-oauth-token', fetchImpl: mockFetch });
  assert.equal(attempts, 2, '403 userRateLimitExceeded retried with backoff');
  assert.equal(syncRes.queueableSessions.length, 1);
  assert.equal(syncRes.catalogOnlyHistorical.length, 1);
  assert.equal(syncRes.catalogOnlyHistorical[0].backfillBlockedByWatermark, true);
});

test('FF-237: extracts UTF-8 Polish/English text from FlateDecode PDF & merges with Fireflies Pro GraphQL sentences', () => {
  const pdfBuf = buildTestPdfBuffer([
    'Iwo 00:12: Wdrożenie modułu wymaga potwierdzenia budżetu 140 PLN/h.',
    'Klient 00:30: Akceptujemy termin do piątku.'
  ]);
  const text = extractTextFromPdfBuffer(pdfBuf);
  assert.ok(text.includes('Wdrożenie modułu'));
  assert.ok(text.includes('140 PLN/h'));

  const parsed = parseFirefliesPdfTranscript(text);
  assert.equal(parsed.turns.length, 2);

  const enriched = matchAndEnrichWithFirefliesSentences({
    pdfParsed: parsed,
    graphqlSentences: [
      { index: 0, speaker_name: 'Iwo', start_time: 12.2, end_time: 18.0, text: 'Wdrożenie modułu wymaga potwierdzenia.' }
    ]
  });
  assert.equal(enriched.source, 'fireflies_graphql_enriched');
  assert.equal(enriched.turns[0].startMs, 12200);
});

test('FF-214 / FF-215 / FF-216: VAD segmenter & 17-stage orchestrator enforce ambiguous billing block, cancellation & full pipeline', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-coach-p2-'));
  const wavPath = path.join(dir, 'OneDynamics Sync.wav');
  makeSpeechWav(wavPath, 2.0);

  // Verify pure-Node VAD acoustics directly
  const buf = fs.readFileSync(wavPath);
  const samples = new Int16Array((buf.length - 44) / 2);
  for (let i = 0; i < samples.length; i += 1) samples[i] = buf.readInt16LE(44 + i * 2);
  const vad = computeVadAndAcoustics({ pcm16Samples: samples, sampleRateHz: 16000 });
  assert.equal(vad.segments.length, 2);
  assert.equal(vad.pauseRangesMs.length, 1);
  assert.ok(vad.speechRatio > 0.5 && vad.speechRatio < 0.9);
  assert.ok(vad.mapCompactToOriginalMs(1050) >= 1300, 'VAD compact offset maps past middle silence');

  const config = readCoachBudgetConfig(CONFIG_PATH, { today: '2026-12-13' });
  const guard = new CoachBudgetGuard({
    config,
    ledgerPath: path.join(dir, 'ledger.json'),
    nowFn: () => new Date('2026-12-13T14:00:00Z')
  });
  const vault = new CoachProfileVault({
    rootDir: path.join(dir, 'vault'),
    masterSecret: 'test-p2-secret-key-0123456789'
  });

  let notionWriteCalled = false;
  const orchestrator = new CoachOrchestrator({
    budgetGuard: guard,
    vault,
    stateDir: path.join(dir, 'jobs'),
    notionSyncFn: async () => { notionWriteCalled = true; }
  });

  // 1. Ambiguous filename/attendees -> blocked_ambiguous_billing
  const ambiguous = await orchestrator.runPipeline({
    meetingId: 'mtg-ambig',
    title: 'Weekly catchup',
    recordingConsent: true,
    cloudAiAuthorized: true,
    transcriptText: 'Iwo 00:05: Let us confirm deliverables.'
  });
  assert.equal(ambiguous.status, 'blocked_ambiguous_billing');

  // 2. Cancelled AbortSignal -> clean cancellation before spend
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(
    () => orchestrator.runPipeline({
      meetingId: 'mtg-cancel',
      explicitProfile: 'onedynamics',
      recordingConsent: true,
      cloudAiAuthorized: true,
      signal: abort.signal
    }),
    /coach_job_cancelled/
  );

  // 3. Full 17-stage run on OneDynamics WAV + Transcript + Notion opt-in false
  const completed = await orchestrator.runPipeline({
    meetingId: 'mtg-1d-ok',
    title: 'OneDynamics Steering Committee',
    recordingConsent: true,
    cloudAiAuthorized: true,
    allowNotionSync: false,
    audioFilePath: wavPath,
    transcriptText: 'Iwo 00:01: Rekomenduje wdrozenie do piatku za 140 PLN/h.',
    language: 'pl'
  });

  assert.equal(completed.status, 'completed');
  assert.equal(completed.profileId, 'onedynamics');
  assert.equal(completed.effectiveMode, 'audio_plus_transcript');
  assert.ok(completed.vadSummary.speechRatio > 0.5);
  assert.equal(notionWriteCalled, false);
  assert.equal(vault.listProfileRecordIds({ profileId: 'onedynamics' }).length, 1);
  assert.equal(vault.listProfileRecordIds({ profileId: 'alfavox' }).length, 0);
});
