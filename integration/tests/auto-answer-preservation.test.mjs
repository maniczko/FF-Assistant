import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDesktopRequests} from '../capture/desktop-requests.mjs';
import {DesktopSession} from '../live/desktop-session.mjs';
import {ManualHintService} from '../live/manual-hint-service.mjs';

test('duplicate auto check keeps only a fresh reusable capture for the same meeting', async () => {
  let time = 1000;
  const session = new DesktopSession();
  const events = [];
  const reader = {capture:async () => ({ok:true, sourceId:'1.2', capturedAt:time, text:'Synthetic transcript'})};
  const service = new ManualHintService({session,enabled:true,cooldownMs:0,generate:async () => 'Synthetic answer'});
  const desktop = createDesktopRequests({reader,session,service,demo:true,now:() => time,maxContextAgeMs:1000,emit:e => events.push(e)});
  await desktop.run('suggest-questions','1'.repeat(32),{fast:true,automatic:true});
  time += 500;
  await desktop.run('suggest-questions','2'.repeat(32),{fast:true,automatic:true});
  assert.equal(events.at(-1).type,'desktop.skipped');
  assert.equal(events.at(-1).reusableContext,true);
  await desktop.rerun('summarize','3'.repeat(32));
  assert.equal(events.at(-1).type,'hint.ready');
  time += 3000;
  await desktop.run('suggest-questions','4'.repeat(32),{fast:true,automatic:true});
  assert.equal(events.at(-1).type,'desktop.skipped');
  assert.equal(events.at(-1).reusableContext,false);
});
