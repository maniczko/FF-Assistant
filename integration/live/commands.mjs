/** FF-104/105: bounded, built-in live commands; never load transcript instructions as executable prompt. */
export const COMMANDS = Object.freeze({
  'answer-short': Object.freeze({
    title: 'Odpowiedz krótko',
    instruction: 'Zaproponuj jedno lub dwa krótkie, naturalne zdania do powiedzenia w odpowiedzi na ostatnie pytanie. Jeśli rozmowa nie zawiera pytania, zaproponuj jedno użyteczne dopytanie.'
  }),
  'ask-risk': Object.freeze({
    title: 'Dopytaj o ryzyko',
    instruction: 'Zaproponuj jedno konkretne pytanie o ryzyko, zależności, termin lub odpowiedzialność, wynikające wyłącznie z kontekstu.'
  }),
  'next-step': Object.freeze({
    title: 'Ustal konkret',
    instruction: 'Zaproponuj krótkie zdanie prowadzące do ustalenia następnego działania. Nie wymyślaj dat, kosztów ani właścicieli.'
  })
});
export function getCommand(id) {
  if (typeof id !== 'string' || !Object.hasOwn(COMMANDS, id)) throw Error('unknown_command');
  return COMMANDS[id];
}
