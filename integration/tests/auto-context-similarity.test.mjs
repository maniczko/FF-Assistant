import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isNearlyIdenticalAutoContext as same} from '../live/auto-context-similarity.mjs';
import {createDesktopRequests} from '../capture/desktop-requests.mjs';
import {DesktopSession} from '../live/desktop-session.mjs';
import {ManualHintService} from '../live/manual-hint-service.mjs';

test('only small transcription changes are ignored', () => {
  const original = 'Ustalmy kto odpowiada za wdrozenie projektu i kiedy przedstawimy klientowi kolejny harmonogram.';
  assert.equal(same(original, 'USTALMY, kto odpowiada za wdrozenie projektu i kiedy przedstawimy klientowi kolejny harmonogram!'), true);
  assert.equal(same(original, 'Ustalmy kto yyy odpowiada za wdrozenie projektu i kiedy przedstawimy klientowi kolejny harmonogram.'), true);
  assert.equal(same(original, 'Ustalmy kto odpowiada za wdrozenIe projektu i kiedy przedstawimy klientowi kolejny harmonogrm.'), true);
  assert.equal(same(original, original + ' Budzet jest zagrozony.'), false);
  assert.equal(same(original, original.replace('odpowiada', 'nie odpowiada')), false);
  assert.equal(same('Termin to 10 grudnia dla zespolu.', 'Termin to 20 grudnia dla zespolu.'), false);
  assert.equal(same('Czy termin jest potwierdzony.', 'Czy termin jest potwierdzony?'), false);
  assert.equal(same('Termin projektowy zostal potwierdzony.', 'Termin produkcyjny zostal potwierdzony.'), false);
  assert.equal(same('', ''), false);
});

test('automatic checks accumulate ignored edits and send again for meaningful words or a new meeting', async () => {
  let transcript = 'Ustalmy kto odpowiada za wdrozenie projektu i kiedy przedstawimy klientowi kolejny harmonogram.';
  let meetingId = 'meeting-a', calls = 0;
  const events = [], session = new DesktopSession();
  const reader = {capture: async () => ({ok:true, sourceId:'1.2', capturedAt:1000, text:transcript})};
  const service = new ManualHintService({session, enabled:true, cooldownMs:0, generate:async () => { calls++; return 'What is the next step?'; }});
  const desktop = createDesktopRequests({reader,session,service,demo:true,now:() => 1000,emit:e => events.push(e),
    meetingIdentity:{resolve:() => ({meetingId,epoch:1,stability:'stable',changed:false}),reset(){}}});
  const run = async n => desktop.run('suggest-questions',n.toString(16).padStart(32,'0'),{fast:true,automatic:true});
  await run(1);
  transcript = transcript.replace('kto odpowiada', 'kto yyy odpowiada');
  await run(2);
  assert.equal(events.at(-1).type,'desktop.skipped');
  assert.equal(calls,1);
  transcript += ' Budzet jest zagrozony.';
  await run(3);
  assert.equal(events.at(-1).type,'hint.ready');
  assert.equal(calls,2);
  meetingId = 'meeting-b';
  await run(4);
  assert.equal(events.at(-1).type,'hint.ready');
  assert.equal(calls,3);
});
