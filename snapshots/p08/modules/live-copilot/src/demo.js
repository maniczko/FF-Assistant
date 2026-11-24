import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TranscriptBuffer } from './transcript-buffer.js';
const events = JSON.parse(readFileSync(new URL('../fixtures/demo-events.json', import.meta.url), 'utf8'));
const buffer = new TranscriptBuffer({ meetingId: 'meeting-demo', maxChunks: 100 });
console.log('DEMO: offline, fikcyjna rozmowa — bez Fireflies, OpenAI i kosztów.');
for (const event of events) {
  const r = buffer.ingest(event);
  console.log(`${r.kind.padEnd(9)} chunk=${r.chunkId} rev=${r.revision} size=${r.size}`);
}
const snap = buffer.snapshot({ windowSeconds: 60 });
console.log('\nKontekst (dane syntetyczne):\n' + snap.text);
console.log('\nStatystyki:', buffer.stats);
console.log('Snapshot aktualny:', buffer.isSnapshotCurrent(snap));
