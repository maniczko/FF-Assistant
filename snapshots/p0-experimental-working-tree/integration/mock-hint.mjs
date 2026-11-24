/** FF-141 seam, MOCK ONLY: uses genuine Live Copilot v0.2 event normalization and
 * buffer but emits a deterministic synthetic suggestion, never an OpenAI output.
 * This is deliberately not a production assistant or a microphone capture tool.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { TranscriptBuffer } from '../modules/live-copilot/src/transcript-buffer.js';
const here = dirname(fileURLToPath(import.meta.url));
export function makeMockHint(rawEvents) {
  if (!Array.isArray(rawEvents) || rawEvents.length === 0) throw new Error('No fixture events');
  const meetingId = rawEvents[0]?.transcript_id;
  const buffer = new TranscriptBuffer({meetingId});
  for (const raw of rawEvents) buffer.ingest(raw);
  const snapshot = buffer.snapshot({windowSeconds:60});
  if (!snapshot.chunks.length) throw new Error('No usable text');
  // Fixed, test-only suggestion. Deliberately does not echo transcript into stdout.
  return Object.freeze({
    schemaVersion: 1, type: 'hint.ready',
    jobId: 'synthetic-job-001', meetingId: snapshot.meetingId,
    sourceChunkIds: snapshot.chunks.map(x => x.chunkId),
    shortAnswer: 'Dopytaj o wpływ zmiany terminu na koszty i dostępność zespołu.',
    stale: !buffer.isSnapshotCurrent(snapshot),
    origin: 'synthetic-fixture-only'
  });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.some(a => a !== '--mock' && a.startsWith('--'))) throw Error('Unsupported option');
    const file = resolve(here, '../modules/live-copilot/fixtures/demo-events.json');
    const result = makeMockHint(JSON.parse(readFileSync(file, 'utf8')));
    process.stdout.write(JSON.stringify(result)+'\n');
  } catch (error) {
    process.stderr.write('Mock bridge failed (no transcript data logged).\n');
    process.exitCode=1;
  }
}
