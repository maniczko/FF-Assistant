import { EventEmitter } from 'node:events';
import { RealtimeSession } from './realtime-session.js';

class OfflineSocket extends EventEmitter {
  active = false;
  connect() {
    this.active = true;
    console.log('socket: próba połączenia (SYMULACJA, bez sieci)');
    setTimeout(() => {
      if (this.active) { this.emit('auth.success'); this.emit('connection.established'); }
    }, 20);
  }
  disconnect() {
    if (!this.active) return;
    this.active = false;
    this.emit('disconnect', 'io client disconnect');
  }
  breakConnection() { this.active = false; this.emit('disconnect', 'transport close'); }
}
const socket = new OfflineSocket();
const session = new RealtimeSession({
  meetingId: 'demo-only', socket, baseDelayMs: 70, maxDelayMs: 500,
  handshakeTimeoutMs: 300,
  onStatus: x => console.log(`status: ${x.status} / ${x.reasonCode}`),
  onEvent: x => console.log(`transcript event: ${x.kind}, fragments: ${x.chunks}`)
});
session.start({ consent: true });
setTimeout(() => {
  socket.emit('transcription.broadcast', {
    transcript_id: 'demo-only', chunk_id: 'one', text: 'Symulowane pytanie',
    speaker_name: 'Fikcyjny rozmówca', start_time: 1, end_time: 2
  });
  console.log('kontekst gotowy:', session.contextReady);
  socket.breakConnection();
}, 70);
setTimeout(() => {
  socket.emit('transcription.broadcast', {
    transcript_id: 'demo-only', chunk_id: 'two', text: 'Nowe dane po przerwie',
    speaker_name: 'Fikcyjny rozmówca', start_time: 4, end_time: 5
  });
  console.log('po rekonneksji, gotowe do AI:', session.contextReady);
  console.log('potwierdzenie luki:', session.acknowledgeGap());
  console.log('po zatwierdzeniu:', session.contextReady);
  session.stop();
}, 300);
