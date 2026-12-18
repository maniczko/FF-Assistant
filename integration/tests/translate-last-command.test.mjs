import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getCommand } from '../live/commands.mjs';
import { createOpenAIHintGenerator } from '../live/openai-hint-client.mjs';

test('last-sentence translation uses a distinct French instruction and preserves context', async () => {
  const command = getCommand('translate-last-fr');
  const full = getCommand('translate-fr');
  assert.equal(command.language, 'fr'); assert.equal(command.dualOutput, false);
  assert.match(command.instruction, /wyłącznie ostatnie zdanie/i);
  assert.doesNotMatch(full.instruction, /wyłącznie ostatnie zdanie/i);
  let body;
  const generate = createOpenAIHintGenerator({ apiKey:'synthetic-fixture-key', fetchImpl:async (_url, req) => {
    body = JSON.parse(req.body);
    return { ok:true, text:async () => JSON.stringify({ status:'completed', output:[{type:'message',content:[{type:'output_text',text:'Nous confirmons demain.'}]}] }) };
  }});
  const result = await generate({ context:'Najpierw omówiliśmy plan. Potwierdzimy jutro.', commandId:'translate-last-fr' });
  assert.equal(result,'Nous confirmons demain.');
  assert.match(body.input[0].content,/wyłącznie ostatnie zdanie/i);
  assert.match(body.input[1].content,/Najpierw omówiliśmy plan/);
  assert.equal(body.store,false);
});
