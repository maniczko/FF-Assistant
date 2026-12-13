// A conservative local comparison: only formatting, hesitation sounds and a
// small number of long-word transcription typos are ignored. New words, numbers,
// negations and question marks must always be analysed as new context.
const HESITATIONS = new Set(['yyy', 'yyyy', 'eee', 'eeee', 'umm', 'uhh', 'hmm']);
const NEGATIONS = new Set(['nie', 'not', 'no', 'never', 'ne', 'pas', 'sans', 'jamais']);

function tokens(text) {
  return (text.normalize('NFKC').toLocaleLowerCase('und').replaceAll('−', '-').match(/[\p{L}\p{N}]+|[?+%\-]/gu) || [])
    .filter(token => !HESITATIONS.has(token));
}

function oneCharacterTypo(a, b) {
  if (a.length < 6 || b.length < 6 || Math.abs(a.length - b.length) > 1 ||
      NEGATIONS.has(a) || NEGATIONS.has(b) || /\d/u.test(a + b)) return false;
  // Opposite Polish decisions can differ by one letter (włączamy / wyłączamy).
  const decision = /^(?:wy?[lł][aą]cz|zał[aą]cz|odł[aą]cz|zatwierdz|odrzu|akcept|wstrzym|uruch|anulu|zwiększ|zmniejsz|enable|disable|approve|reject|increase|decrease)/u;
  if (decision.test(a) || decision.test(b)) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length >= b.length) i++;
    if (b.length >= a.length) j++;
  }
  return edits + (i < a.length || j < b.length ? 1 : 0) <= 1;
}

export function isNearlyIdenticalAutoContext(previous, current) {
  if (typeof previous !== 'string' || typeof current !== 'string') return false;
  const a = tokens(previous), b = tokens(current);
  if (!a.length || a.length !== b.length) return false;
  let changes = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    if (!oneCharacterTypo(a[i], b[i]) || ++changes > 2 || changes / a.length > 0.1) return false;
  }
  return true;
}
