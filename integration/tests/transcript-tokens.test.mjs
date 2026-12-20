// Synthetic tests of the Fireflies 2.x token splitter. The token shapes are assumptions about
// Fireflies Desktop 2.0.9 and are NOT evidence that the real application exposes them this way.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {segmentTranscriptTokens, validateDesktopCapture} from '../capture/windows-text-reader.mjs';

const DOT = '\u00b7';
const FOOTER = "System audio doesn't support speaker labels, audio & video recording.";
const capture = tokens => validateDesktopCapture({ok: true, sourceId: '42.7', tokens});

test('separate avatar, speaker, separator and time pieces form rows; UI labels and footer are dropped', () => {
  const rows = segmentTranscriptTokens(['Notes', 'Transcript', 'S', 'Speaker 1', DOT, '03:14', 'Pierwsza wypowiedz.',
    'S', 'Speaker 2', DOT, '03:22', 'Druga wypowiedz', FOOTER]);
  assert.deepEqual(rows, [['Speaker 1', '03:14', 'Pierwsza wypowiedz.'], ['Speaker 2', '03:22', 'Druga wypowiedz']]);
  const r = capture(['S', 'Speaker 1', DOT, '03:14', 'Pierwsza wypowiedz.', 'S', 'Speaker 2', DOT, '03:22', 'Druga wypowiedz', FOOTER]);
  assert.equal(r.ok, true);
  assert.equal(r.utteranceCount, 2);
  assert.equal(r.text, 'Pierwsza wypowiedz.\nDruga wypowiedz');
});

test('combined "speaker \u00b7 time" header and word-level speech pieces', () => {
  const r = capture(['Anna ' + DOT + ' 1:02:03', 'Dzien', 'dobry', 'wszystkim.', 'Jan ' + DOT + ' 1:02:09', 'Czesc!']);
  assert.equal(r.ok, true);
  assert.equal(r.utteranceCount, 2);
  assert.equal(r.text, 'Dzien dobry wszystkim.\nCzesc!');
  assert.equal(r.lastSeconds, 3729);
});

test('a row cut off by the tail limit is ignored; a header without speech yet is skipped', () => {
  const rows = segmentTranscriptTokens(['03:10', 'koncowka starszej wypowiedzi', 'Speaker 1', '03:14', 'Nowa wypowiedz', 'Speaker 2', '03:30']);
  assert.deepEqual(rows, [['Speaker 1', '03:14', 'Nowa wypowiedz']]);
});

test('short real speech before a header is kept: only the speaker initial counts as an avatar', () => {
  const rows = segmentTranscriptTokens(['Speaker 2', '03:10', 'OK', 'S', 'Speaker 1', '03:14', 'Dalej']);
  assert.deepEqual(rows, [['Speaker 2', '03:10', 'OK'], ['Speaker 1', '03:14', 'Dalej']]);
});

test('fails closed when the piece before a time is not a speaker label', () => {
  assert.equal(segmentTranscriptTokens(['Speaker 1', '03:14', 'Pierwsze zdanie.', '03:22', 'Drugie zdanie.']), null);
  assert.equal(capture(['Speaker 1', '03:14', 'Pierwsze zdanie.', '03:22', 'Drugie zdanie.']).code, 'source_unconfirmed');
});

test('no header, no speech, out-of-order times and malformed input are not accepted', () => {
  assert.equal(segmentTranscriptTokens(['Notes', 'Transcript', 'tekst bez naglowka']), null);
  assert.equal(segmentTranscriptTokens(['Speaker 1', '03:14']), null);
  assert.equal(segmentTranscriptTokens([]), null);
  assert.equal(segmentTranscriptTokens('Speaker 1 03:14 tekst'), null);
  assert.equal(segmentTranscriptTokens(['Speaker 1', '03:14', 'a\0b']), null);
  assert.equal(segmentTranscriptTokens(Array(5001).fill('x')), null);
  assert.equal(capture(['Speaker 1', '03:20', 'pozniej', 'Speaker 2', '03:10', 'wczesniej']).code, 'source_unconfirmed');
  assert.equal(validateDesktopCapture({ok: true, sourceId: 'abc', tokens: ['Speaker 1', '03:14', 'x']}).code, 'source_unconfirmed');
});

test('a long utterance is split into bounded pieces and still validates', () => {
  const long = ('slowo '.repeat(400)).trim();
  const r = capture(['Speaker 1', '00:01', long]);
  assert.equal(r.ok, true);
  assert.ok(r.text.length <= 3000);
  assert.match(r.text, /slowo$/);
});

test('rows rendered differently from the newest one fail closed (speech mistaken for a speaker)', () => {
  // Unpunctuated speech directly before a time stamp, while real headers carry avatar + separator.
  const tokens = ['S', 'Speaker 1', DOT, '03:14', 'zdanie bez kropki', DOT, '03:20', 'dalej', 'S', 'Speaker 2', DOT, '03:22', 'Druga'];
  assert.equal(segmentTranscriptTokens(tokens), null);
  // The first (possibly cut) header may miss only its avatar.
  assert.deepEqual(segmentTranscriptTokens(['Speaker 1', DOT, '03:14', 'Raz', 'S', 'Speaker 2', DOT, '03:22', 'Dwa']),
    [['Speaker 1', '03:14', 'Raz'], ['Speaker 2', '03:22', 'Dwa']]);
});

test('Fireflies 2.1.2 mixed profile photo (no initial text) and fallback initial speaker rows parse cleanly', () => {
  const rows = segmentTranscriptTokens([
    'Anna Kowalska', '00:12', 'Czy mozemy przejsc do harmonogramu?',
    'G', 'Gosc Zewnetrzny', '00:18', 'Tak, jestesmy gotowi na wdrozenie.'
  ]);
  assert.deepEqual(rows, [
    ['Anna Kowalska', '00:12', 'Czy mozemy przejsc do harmonogramu?'],
    ['Gosc Zewnetrzny', '00:18', 'Tak, jestesmy gotowi na wdrozenie.']
  ]);
});
