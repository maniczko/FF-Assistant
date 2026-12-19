// FF-173: the index lives in RAM only; after a restart it is empty until the next sync rebuilds it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createNotionService } from '../notion/notion-service.mjs';

const source = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const page = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const json = body => ({ ok: true, status: 200, headers: { get: () => null }, async text() { return JSON.stringify(body); } });
const fetchImpl = async url => url.includes('/query')
  ? json({ has_more: false, results: [{ id: page, last_edited_time: '2026-11-26T10:00:00.000Z',
      properties: { Name: { type: 'title', title: [{ plain_text: 'Spotkanie testowe' }] } } }] })
  : json({ has_more: false, results: [] });
const config = { schemaVersion: 1, readOnly: true, strictIsolation: true, accessScope: 'allowlist',
  sources: [{ id: source, kind: 'database', label: 'Test', enabled: true }] };

test('FF-173: a restarted service holds no notes until it syncs again', async () => {
  const start = () => createNotionService({ token: 'ntn_synthetic_token_0123456789', config, fetchImpl });
  const first = start();
  assert.equal((await first.sync()).noteCount, 1);

  const restarted = start();
  assert.equal(restarted.status().noteCount, 0);
  assert.equal((await restarted.sync()).noteCount, 1);
});
