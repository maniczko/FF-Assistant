# Ff Assistant — Live Copilot Spike 0.2

**Pierwszy implementacyjny etap L0.** Zawiera aktualny moduł odbioru i korekt transkrypcji z wersji 0.1 oraz nowy kontroler połączenia w wersji 0.2: retry, timeout, wymagane potwierdzenie autoryzacji, jawna degradacja po utracie strumienia i ochrona kontekstu.

**Stan wdrożenia:** testy **offline na zdarzeniach symulowanych**; wciąż brak potwierdzenia dostępu do Fireflies Realtime API na koncie, pełnego testu internetowego, klienta OpenAI, widgetu i głosu w słuchawkach. Nie uruchamia ukrytej transkrypcji.

## Co nowego w v0.2

- `src/realtime-session.js`: jedna sesja Fireflies, potwierdzenie `auth.success` + `connection.established`, jawne stany i jednolity kontroler połączenia.
- Retry dla utraty transportu i timeoutu handshake: wykładniczy backoff 0,5/1/2/4/5 s (maks. 5 ponowień; jitter ±20%). Błędny token kończy próby.
- Wyłączenie automatycznego mechanizmu retry Socket.IO, żeby nie powodować podwójnych połączeń.
- Bezpieczne wznowienie po awarii: usunięcie starego bufora, stan `degraded`, konieczność jawnego potwierdzenia luki przed ponownym wykorzystaniem danych do AI.
- `src/recovery-demo.js`: symulowana utrata sieci i odzyskanie połączenia, bez klucza i bez sieci.
- Testy regresji starego akumulatora oraz nowe testy stanów, błędów autoryzacji i wznowienia.

## Szybki start — Windows, bez klucza

Wymagany Node.js >=20 i npm. Nie trzeba instalować pakietów (`node_modules`) do testów offline.

1. Rozpakuj całe ZIP do folderu lokalnego.
2. Kliknij `RUN-OFFLINE-TESTS.cmd`, ewentualnie wykonaj:

```powershell
npm test
npm run demo
npm run recovery-demo
```

Testy wykorzystują fikcyjne dane; nie wysyłają transkrypcji ani do Fireflies, ani do OpenAI.

## Test prawdziwego API — dopiero po zgodzie i potwierdzeniu dostępu

1. Upewnij się, że konto ma dostęp do Fireflies Realtime API beta oraz aktywnego `transcriptId` z oficjalnego API Active Meetings.
2. W testowym spotkaniu bez danych firmowych zapewnij odpowiednie zgody i uprawnienia.
3. Otwórz PowerShell w folderze i wykonaj:

```powershell
npm install
$env:FIREFLIES_API_KEY = Read-Host 'Fireflies API key' -MaskInput
$env:FIREFLIES_TRANSCRIPT_ID = Read-Host 'Active transcript ID'
npm run live -- --consent
```

`Read-Host -MaskInput` działa w PowerShell 7. Dla Windows PowerShell 5.1 należy użyć innego bezpiecznego wejścia sekretu; **nie zapisuj klucza w skrypcie, historii poleceń, repozytorium ani nie wklejaj go do czatu**. Po testach wyczyść zmienne z bieżącego procesu:

```powershell
Remove-Item Env:FIREFLIES_API_KEY -ErrorAction SilentlyContinue
Remove-Item Env:FIREFLIES_TRANSCRIPT_ID -ErrorAction SilentlyContinue
```

W rzeczywistym CLI zapisywane na stdout są wyłącznie liczniki i stan połączenia, nie tekst transkrypcji. Po odłączeniu sesja nie podejmuje ukrytych prób bez końca.

## Dokumentacja

- [`docs/contracts.md`](docs/contracts.md) — kontrakt eventów i akumulatora.
- [`docs/reconnect-contract.md`](docs/reconnect-contract.md) — polityka retry, bezpieczeństwo, bramki L0.
- [Fireflies Getting Started](https://docs.fireflies.ai/realtime-api/getting-started)
- [Fireflies Event Schema](https://docs.fireflies.ai/realtime-api/event-schema)

## Ograniczenia

- API beta nie zostało sprawdzone na rzeczywistym koncie użytkownika.
- `chunk_id` i `transcript_id` są walidowane; korekty stosują zasadę last-arrival-wins, ponieważ brak udokumentowanego źródłowego numeru rewizji.
- Reconnect po utracie połączenia **nie rekonstruuje z automatu brakujących fragmentów**. Połączenie wraca do stanu zdegradowanego; widget w przyszłości wymaga potwierdzenia luki.
- Brak backfill i rezydentnego UI (zadania następne). Testy syntetyczne nie są dowodem osiągnięcia real-time latency.
