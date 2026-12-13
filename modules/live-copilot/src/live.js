import { performance } from 'node:perf_hooks';
import { RealtimeSession } from './realtime-session.js';

// Metadata-only. No content is sent to OpenAI, printed, or persisted.
const args = new Set(process.argv.slice(2));
if (!args.has('--consent')) {
  console.error('Odmowa: przed użyciem potwierdź wymagane zgody. Uruchom z --consent.');
  process.exit(2);
}
const token = process.env.FIREFLIES_API_KEY?.trim();
const transcriptId = process.env.FIREFLIES_TRANSCRIPT_ID?.trim();
if (!token || !transcriptId) {
  console.error('Brakuje FIREFLIES_API_KEY lub FIREFLIES_TRANSCRIPT_ID. Klucza nie wyświetlamy.');
  process.exit(2);
}
let io;
try { ({ io } = await import('socket.io-client')); }
catch { console.error('Brak pakietu socket.io-client. Uruchom npm install.'); process.exit(2); }

const started = performance.now();
const status = message => console.log(`[+${Math.round(performance.now() - started)}ms] ${message}`);
const socket = io('wss://api.fireflies.ai', {
  path: '/ws/realtime',
  auth: { token: `Bearer ${token}`, transcriptId },
  autoConnect: false,      // The session controller, not Socket.IO, owns all retries.
  reconnection: false,     // Avoid independent retry loops and duplicate subscriptions.
  timeout: 10000,
  forceNew: true,
});
const session = new RealtimeSession({
  meetingId: transcriptId, socket,
  onStatus: ({ status: state, reasonCode, attempt, retryCount, gapDetected }) => {
    status(`state=${state} reason=${reasonCode} attempt=${attempt} retry=${retryCount} gap=${gapDetected}`);
    if (state === 'error') process.exitCode = reasonCode === 'auth_failed' ? 3 : 4;
  },
  onEvent: ({ kind, reasonCode, eventNumber, chunks }) => {
    status(kind === 'rejected'
      ? `odrzucono zdarzenie: ${reasonCode}`
      : `event=${eventNumber} kind=${kind} chunks=${chunks}`);
  }
});
process.once('SIGINT', () => session.stop());
process.once('SIGTERM', () => session.stop());
session.start({ consent: true });
status('nasłuch danych testowych: bez wysyłki do OpenAI; po utracie sieci kontekst wymaga ponownej akceptacji');
