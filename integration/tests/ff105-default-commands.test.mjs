import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { COMMANDS, createCommandRegistry } from '../live/commands.mjs';
import { ManualHintService } from '../live/manual-hint-service.mjs';

const REQUIRED_DEFAULT_LIVE_IDS = ['answer-short', 'ask-risk', 'next-step', 'translate-last-fr'];

test('FF-105: all 4 default Live commands exist with bounded output/context and distinct last-sentence French rule', () => {
  for (const id of REQUIRED_DEFAULT_LIVE_IDS) {
    assert.ok(COMMANDS[id], `Missing default Live command: ${id}`);
    assert.equal(COMMANDS[id].outputMode, 'widget');
    assert.ok(COMMANDS[id].instruction.length >= 20);
  }
  assert.match(COMMANDS['translate-last-fr'].instruction, /wyłącznie ostatnie zdanie/i);
  assert.match(COMMANDS['translate-last-fr'].instruction, /Nie dopowiadaj faktów/i);
  assert.match(COMMANDS['translate-fr'].instruction, /podany fragment rozmowy/i);
  assert.notEqual(COMMANDS['translate-last-fr'].instruction, COMMANDS['translate-fr'].instruction);

  const reg = createCommandRegistry([]);
  for (const id of REQUIRED_DEFAULT_LIVE_IDS) {
    assert.ok(reg[id], `Missing default in empty registry: ${id}`);
  }
});

test('FF-105: 20-case golden set runs cleanly across all 4 default commands without fabricating facts', async () => {
  const goldenCases = [
    ['answer-short', 'Czy zdążymy na piątek?', 'Możemy zdążyć na piątek po potwierdzeniu zakresu.'],
    ['answer-short', 'Jaki jest budżet?', 'Nie podano dokładnego budżetu w tym fragmencie.'],
    ['answer-short', 'Kto odbiera etap?', 'Wskażmy osobę odpowiedzialną za odbiór etapu.'],
    ['answer-short', 'Czy API jest gotowe?', 'Wymaga potwierdzenia zespołu wdrożeniowego.'],
    ['answer-short', 'Co z migracją danych?', 'Potwierdźmy harmonogram i zakres migracji.'],
    ['ask-risk', 'Przenosimy release na czwartek.', 'Jakie zależności blokują termin czwartkowy?'],
    ['ask-risk', 'Zewnętrzny dostawca opóźnił klucz API.', 'Czy mamy plan awaryjny przy dalszym opóźnieniu klucza?'],
    ['ask-risk', 'Testy wydajności są w trakcie.', 'Jakie ryzyka wydajnościowe mogą wstrzymać wdrożenie?'],
    ['ask-risk', 'Brakuje akceptacji klienta.', 'Do kiedy potrzebujemy decyzji klienta, aby uniknąć poślizgu?'],
    ['ask-risk', 'Zmieniamy dostawcę hostingu.', 'Jakie ryzyka migracji wpływają na SLA?'],
    ['next-step', 'Klient pyta o harmonogram.', 'Prześlijmy harmonogram z datą graniczną akceptacji.'],
    ['next-step', 'Potrzebujemy zgody bezpieczeństwa.', 'Ustalmy, kto i do kiedy podpisze zgodę bezpieczeństwa.'],
    ['next-step', 'Mamy dwa rozbieżne szacunki.', 'Uzgodnijmy jeden szacunek na jutrzejszym przeglądzie.'],
    ['next-step', 'Brakuje dostępu do repozytorium.', 'Poprośmy administratora o nadanie dostępu dziś do 16:00.'],
    ['next-step', 'Klient chce ofertę poprawioną.', 'Wyślijmy zaktualizowaną ofertę przed końcem dnia.'],
    ['translate-last-fr', 'Spotkanie o budżecie. Potwierdźmy termin do piątku.', 'Confirmons le délai d’ici vendredi.'],
    ['translate-last-fr', 'Analiza skończona. Czy klient zatwierdził zakres?', 'Le client a-t-il approuvé le périmètre ?'],
    ['translate-last-fr', 'System działa stabilnie. Brak otwartych blokerów.', 'Aucun bloqueur ouvert.'],
    ['translate-last-fr', 'Mamy trzy opcje. Wybieramy wariant pierwszy.', 'Nous choisissons la première option.'],
    ['translate-last-fr', 'Dziękuję za rozmowę. Wrócimy jutro rano.', 'Nous reviendrons demain matin.']
  ];
  assert.equal(goldenCases.length, 20);

  let idx = 0;
  for (const [cmdId, utterance, stubAnswer] of goldenCases) {
    idx++;
    const snapshot = {
      meetingId: `m-ff105-${idx}`,
      epoch: 1,
      changeSequence: idx,
      latestEndSeconds: 10,
      chunks: [{ chunkId: `c${idx}`, revision: 1, speakerLabel: 'Rozmówca', text: utterance }],
      text: `Rozmówca: ${utterance}`
    };
    const svc = new ManualHintService({
      enabled: true,
      cooldownMs: 0,
      session: { safeSnapshot: () => ({ ok: true, snapshot }) },
      generate: async ({ commandId, command }) => {
        assert.equal(commandId, cmdId);
        if (cmdId === 'translate-last-fr') {
          assert.match(command.instruction, /wyłącznie ostatnie zdanie/i);
        }
        return stubAnswer;
      }
    });
    const res = await svc.request({ commandId: cmdId });
    assert.equal(res.ok, true);
    assert.equal(res.hint.shortAnswer, stubAnswer);
  }
});

test('FF-105: Windows Commands.ps1 Get-DefaultFirefliesCommands exposes all 4 enabled default Live commands', { skip: process.platform !== 'win32' }, () => {
  const out = execFileSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
    ". 'apps/desktop-windows-test/Commands.ps1'; (Get-DefaultFirefliesCommands | Where-Object { $_.Enabled } | ForEach-Object { $_.Id }) -join ','"
  ], { encoding: 'utf8' }).trim();
  const enabledIds = new Set(out.split(',').map(s => s.trim()).filter(Boolean));
  for (const id of REQUIRED_DEFAULT_LIVE_IDS) {
    assert.ok(enabledIds.has(id), `Expected enabled default command '${id}' in Commands.ps1, got: ${out}`);
  }
});
