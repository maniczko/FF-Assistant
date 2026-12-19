// FF-174: two clients named in the same speech must ask the user, however many notes each one has.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createNotionKnowledgeIndex } from '../notion/knowledge-index.mjs';

function indexWith(rows) {
  const index = createNotionKnowledgeIndex({ now: () => Date.parse('2026-12-19T10:00:00Z') });
  index.setAllowedSources([]);
  index.applySync({
    notes: rows.map(([client, project], n) => ({
      pageId: `p${n}`, sourceId: 's', title: `Notatka ${n}`, client, project, attendees: [], updatedAt: '2026-12-01T00:00:00Z',
      meetingDate: '2026-12-01', url: '', firefliesViewUrl: '', chunks: [{ heading: 'Overview', text: `tresc ${n}` }]
    }))
  });
  return index;
}

const many = (client, project, n) => Array.from({ length: n }, () => [client, project]);
const resolve = (index, recentText) => index.resolveMeetingContext({ recentText });

test('FF-174: a client with many notes does not outweigh a second client named in speech', () => {
  const index = indexWith([...many('Alfa', 'Portal', 40), ['Beta', 'Magazyn']]);
  const res = resolve(index, 'Omawiamy Alfa i Beta, portal ma termin.');
  assert.equal(res.status, 'ambiguous');
  assert.deepEqual([...res.candidates].sort(), ['Alfa', 'Beta']);
});

test('FF-174: a short project name does not match inside another word', () => {
  const index = indexWith([...many('Alfa', 'AI', 10), ['Beta', 'Magazyn']]);
  const res = resolve(index, 'Omawiamy detail tematu Beta.');
  assert.equal(res.status, 'resolved');
  assert.equal(res.client, 'Beta');
});

test('FF-174: a project named in speech still identifies its client', () => {
  const index = indexWith([['Alfa', 'Portal klienta'], ['Beta', 'Magazyn']]);
  const res = resolve(index, 'Status: portal klienta jest gotowy.');
  assert.equal(res.client, 'Alfa');
});

test('FF-174: two clients named in speech ask the user even when one also has its projects named', () => {
  const index = indexWith([['Alfa', 'Portal'], ['Alfa', 'Sklep'], ['Alfa', 'Raporty'], ['Beta', 'Magazyn']]);
  const res = resolve(index, 'Portal, sklep i raporty Alfa, potem Beta.');
  assert.equal(res.status, 'ambiguous');
});
