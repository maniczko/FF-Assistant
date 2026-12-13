import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { RealtimeSession } from '../src/realtime-session.js';

class FakeSocket extends EventEmitter {
  connectCount = 0;
  disconnectCount = 0;
  active = false;
  connect() { this.connectCount++; this.active = true; return this; }
  disconnect() {
    this.disconnectCount++;
    if (this.active) {
      this.active = false;
      this.emit('disconnect', 'io client disconnect');
    }
    return this;
  }
  drop() { this.active = false; this.emit('disconnect', 'transport close'); }
  ready() { this.emit('auth.success', {}); this.emit('connection.established', {}); }
}
class FakeScheduler {
  now = 0;
  #nextId = 1;
  timers = new Map();
  setTimeout = (fn, ms) => {
    const id = this.#nextId++;
    this.timers.set(id, { at: this.now + ms, fn });
    return id;
  };
  clearTimeout = id => this.timers.delete(id);
  advance(ms) {
    const end = this.now + ms;
    for (;;) {
      const entries = [...this.timers.entries()]
        .filter(([, t]) => t.at <= end)
        .sort((a, b) => a[1].at - b[1].at || a[0] - b[0]);
      if (!entries.length) break;
      const [id, entry] = entries[0];
      this.timers.delete(id);
      this.now = entry.at;
      entry.fn();
    }
    this.now = end;
  }
}
const ev=(id='a',text='Pytanie?',transcript_id='m')=>
  ({transcript_id,chunk_id:id,text,start_time:0,end_time:2,speaker_name:'Rozmówca'});
function create(options={}) {
  const socket = new FakeSocket();
  const scheduler = new FakeScheduler();
  const statuses = [];
  const events = [];
  const session = new RealtimeSession({
    meetingId:'m',socket,scheduler,random:()=>0.5,
    onStatus:x=>statuses.push(x),onEvent:x=>events.push(x),...options
  });
  return {socket,scheduler,statuses,events,session};
}

test('requires explicit consent and never starts a socket otherwise',()=>{
  const {session,socket}=create();
  assert.throws(()=>session.start(),/explicit_consent_required/);
  assert.equal(socket.connectCount,0);
});

test('requires both auth.success and connection.established before ingest',()=>{
  const {session,socket,events}=create();session.start({consent:true});
  socket.emit('transcription.broadcast',ev());
  assert.equal(events.length,0);
  socket.emit('auth.success');
  assert.equal(session.status,'connecting');
  socket.emit('transcription.broadcast',ev());
  assert.equal(events.length,0);
  socket.emit('connection.established');
  socket.emit('transcription.broadcast',ev());
  assert.equal(session.status,'connected');
  assert.equal(session.contextReady,true);
  assert.equal(events.length,1);
  assert.equal(session.safeSnapshot().snapshot.text,'Rozmówca: Pytanie?');
});

test('handles event ordering: established before auth',()=>{
  const {session,socket}=create();session.start({consent:true});
  socket.emit('connection.established');assert.equal(session.status,'connecting');
  socket.emit('auth.success'); assert.equal(session.status,'connected');
});

test('disconnect clears prior context and requires explicit gap acknowledgement',()=>{
  const {session,socket,scheduler}=create();session.start({consent:true});socket.ready();
  socket.emit('transcription.broadcast',ev('old','Bardzo ważne stare dane'));
  const old=session.safeSnapshot().snapshot;
  socket.drop();
  assert.equal(session.status,'reconnecting');
  assert.equal(session.contextReady,false);
  assert.equal(session.stats.chunks,0);
  assert.equal(session.gapDetected,true);
  scheduler.advance(499);assert.equal(socket.connectCount,1);
  scheduler.advance(1);assert.equal(socket.connectCount,2);
  socket.ready();assert.equal(session.status,'degraded');
  socket.emit('transcription.broadcast',ev('new','Nowe pytanie'));
  assert.equal(session.safeSnapshot().ok,false);
  assert.equal(session.acknowledgeGap(),true);
  assert.equal(session.safeSnapshot().snapshot.text,'Rozmówca: Nowe pytanie');
  assert(!session.safeSnapshot().snapshot.text.includes('stare dane'));
  assert.equal(session.stats.retryCount,0);
  assert.notDeepEqual(session.safeSnapshot().snapshot,old);
});

test('duplicate and corrected chunks still work in the new controller',()=>{
  const {session,socket,events}=create();session.start({consent:true});socket.ready();
  socket.emit('transcription.broadcast',ev('a','Czy...'));
  socket.emit('transcription.broadcast',ev('a','Czy...'));
  socket.emit('transcription.broadcast',ev('a','Czy mamy zasoby?'));
  assert.deepEqual(events.map(x=>x.kind),['new','duplicate','corrected']);
  assert.equal(session.safeSnapshot().snapshot.text,'Rozmówca: Czy mamy zasoby?');
});

test('maxRetries=2 gives initial plus two retries then fails closed',()=>{
  const {session,socket,scheduler}=create({maxRetries:2,baseDelayMs:100,maxDelayMs:1000});
  session.start({consent:true});assert.equal(socket.connectCount,1);
  socket.emit('connect_error',new Error('token-DO-NOT-LOG'));
  assert.equal(session.status,'reconnecting');
  scheduler.advance(100);assert.equal(socket.connectCount,2);
  socket.emit('connect_error');scheduler.advance(200);assert.equal(socket.connectCount,3);
  socket.emit('connect_error');
  assert.equal(session.status,'error');
  assert.equal(session.reasonCode,'retries_exhausted');
  scheduler.advance(50000); assert.equal(socket.connectCount,3);
});

test('handshake timeout triggers reconnect; no false connected state',()=>{
  const {session,socket,scheduler}=create({handshakeTimeoutMs:1000,baseDelayMs:200});
  session.start({consent:true});
  scheduler.advance(999);assert.equal(session.status,'connecting');
  scheduler.advance(1);assert.equal(session.status,'reconnecting');
  scheduler.advance(200);assert.equal(socket.connectCount,2);
  socket.ready();assert.equal(session.status,'connected');
});

test('handshake timeout cleared when both auth and established arrive',()=>{
  const {session,socket,scheduler}=create({handshakeTimeoutMs:1000});
  session.start({consent:true});socket.ready();
  scheduler.advance(4000);assert.equal(socket.connectCount,1);
  assert.equal(session.status,'connected');
});

test('auth.failed is terminal and never retried',()=>{
  const {session,socket,scheduler}=create();session.start({consent:true});
  socket.emit('auth.failed',{token:'SECRET'});
  assert.equal(session.reasonCode,'auth_failed');
  scheduler.advance(60000);assert.equal(socket.connectCount,1);
  assert.throws(()=>session.start({consent:true}),/session_cannot_restart/);
});

test('server connection.error triggers a single retry despite duplicate disconnect events',()=>{
  const {session,socket,scheduler}=create({baseDelayMs:50});session.start({consent:true});
  socket.emit('connection.error',{message:'SECRET'});
  assert.equal(session.status,'reconnecting');
  assert.equal(scheduler.timers.size,1);
  scheduler.advance(50);
  assert.equal(socket.connectCount,2);
});

test('stop cancels reconnect timers and purges in-memory transcript',()=>{
  const {session,socket,scheduler}=create();session.start({consent:true});socket.ready();
  socket.emit('transcription.broadcast',ev());
  socket.drop();session.stop();
  assert.equal(session.status,'stopped');assert.equal(session.stats.chunks,0);
  scheduler.advance(20000);assert.equal(socket.connectCount,1);
  socket.ready();socket.emit('transcription.broadcast',ev());
  assert.equal(session.stats.chunks,0);
});

test('connection.error while disconnected does not send any data to listeners',()=>{
  const {session,socket,statuses,events}=create();session.start({consent:true});
  socket.emit('connect_error',{message:'private meeting transcript content'});
  socket.emit('transcription.broadcast',ev('a','SECRET_USER_TEXT'));
  assert.equal(events.length,0);
  const output=JSON.stringify(statuses);
  assert(!output.includes('private meeting transcript content'));
  assert(!output.includes('SECRET_USER_TEXT'));
});

test('invalid payload is rejected without raw transcript in observers',()=>{
  const {session,socket,events}=create();session.start({consent:true});socket.ready();
  socket.emit('transcription.broadcast',ev('a','Valid','other'));
  assert.deepEqual(events.map(x=>x.kind),['rejected']);
  assert.equal(events[0].reasonCode,'other_meeting');
  assert.equal(session.stats.chunks,0);
});

test('zero retry budget fails on first transient error',()=>{
  const {session,socket}=create({maxRetries:0});session.start({consent:true});
  socket.emit('connect_error');assert.equal(session.status,'error');
  assert.equal(session.reasonCode,'retries_exhausted');
});

test('cannot start session twice even with consent',()=>{
  const {session}=create();session.start({consent:true});
  assert.throws(()=>session.start({consent:true}),/session_already_started/);
});

test('invalid configuration values rejected without any network call',()=>{
  const socket=new FakeSocket();
  assert.throws(()=>new RealtimeSession({socket,meetingId:'m',maxRetries:-1}),RangeError);
  assert.throws(()=>new RealtimeSession({socket,meetingId:'m',baseDelayMs:100,maxDelayMs:50}),RangeError);
  assert.equal(socket.connectCount,0);
});


test('jitter avoids synchronized retries and respects cap',()=>{
  const slow=create({maxRetries:3,baseDelayMs:100,maxDelayMs:150,random:()=>0});
  slow.session.start({consent:true});slow.socket.emit('connect_error');
  slow.scheduler.advance(79);assert.equal(slow.socket.connectCount,1);
  slow.scheduler.advance(1);assert.equal(slow.socket.connectCount,2);
  slow.socket.emit('connect_error');
  slow.scheduler.advance(119);assert.equal(slow.socket.connectCount,2);
  slow.scheduler.advance(1);assert.equal(slow.socket.connectCount,3);
});

test('20 simulated disconnects: bounded state, no stale transcript and controlled resume',()=>{
  const {session,socket,scheduler}=create({maxRetries:5,baseDelayMs:20,maxDelayMs:200});
  session.start({consent:true});socket.ready();
  for(let i=0;i<20;i++) {
    socket.emit('transcription.broadcast',ev(`before-${i}`,`Sensitive old ${i}`));
    assert.equal(session.contextReady,true);
    socket.drop();
    assert.equal(session.contextReady,false);
    assert.equal(session.stats.chunks,0);
    scheduler.advance(20);
    socket.ready();
    assert.equal(session.status,'degraded');
    socket.emit('transcription.broadcast',ev(`fresh-${i}`,`Fresh ${i}`));
    assert.equal(session.safeSnapshot().ok,false);
    assert.equal(session.acknowledgeGap(),true);
    const live=session.safeSnapshot();
    assert.equal(live.ok,true);
    assert.equal(live.snapshot.chunks.length,1);
    assert(!live.snapshot.text.includes('Sensitive old'));
  }
  assert.equal(socket.connectCount,21);
  assert.equal(session.status,'connected');
  session.stop();
  assert.equal(scheduler.timers.size,0);
});
