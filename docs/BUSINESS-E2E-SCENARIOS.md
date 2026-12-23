# Scenariusze testowe E2E — najważniejsze funkcje biznesowe FF Assistant

Ostatnia aktualizacja: `2026-12-23` (gałąź `local/desktop-test-20261220`, build `0.8.3-p0.12-1f8e8882`, **Fireflies Desktop `2.1.2`**).

Ten dokument spina **najważniejsze scenariusze biznesowe** w jednym miejscu — łącznie z przypadkami, które nie wychodzą w samych testach na mockach.

Legenda kolumny **Typ**:
- **CI (auto)** — uruchamiane automatycznie w `npm test` / GitHub Actions (`Node 22` + `Windows PowerShell 5.1`).
- **E2E (auto live)** — uruchamiane skryptem UIA na prawdziwym `FF Assistant` + aktywne nagranie testowe w `Fireflies Desktop` + klucz OpenAI DPAPI.
- **Live (manual)** — wymaga krótkiej akcji człowieka (np. głos/audio w spotkaniu lub zmiana nagrania w Fireflies).

Legenda kolumny **Status (`2026-12-23`)**:
- `PASS` — zweryfikowane pomiarem / uruchomieniem w tej sesji.
- `OCZEKUJE` — gotowy scenariusz do odpalenia przy najbliższej sesji testowej na żywo.

---

## 1. Start aplikacji, wersja i cykl życia

| ID | Funkcja biznesowa | Kroki / wejście | Kryterium PASS | Typ | Status |
|---|---|---|---|---|---|
| **BIZ-01** | Start i identyfikacja wersji | Uruchom FF Assistant z `Launch-Current.cmd` / skrótu | Tytuł okna zawiera dokładnie aktualny hash buildu (`FF Assistant \| v0.8.3-p0.12 (<sha>)`), brak błędu preflight | E2E (auto live) | `PASS` (`1f8e8882`) |
| **BIZ-02** | Automatyczne połączenie sesji live | Poczekaj na inicjalizację po starcie (lub kliknij `Rozpocznij sesję`) | Statusy: `Zatrzymaj sesję` aktywne, `workers=1`, `OpenAI: OK`, `Budżet/Notion: OK` | E2E (auto live) | `PASS` |
| **BIZ-03** | Czyste zamknięcie aplikacji | Kliknij `Zatrzymaj sesję`, zamknij okno główne | `0` wiszących procesów `node.exe` (`live-manual.mjs`) oraz `FirefliesCaptureWorker.ps1` | E2E (auto live) | `PASS` |
| **BIZ-04** | Aktualizacja bez utraty konfiguracji | `Install-DesktopP0.ps1 -Update -Verify` | Nowy katalog wersji, `INSTALL-CHECKSUMS.sha256` OK (`467` plików), zachowane `commands.json` i klucze DPAPI | CI + lokalnie | `PASS` |

---

## 2. Przechwytywanie transkrypcji z Fireflies Desktop (`2.1.2`)

| ID | Funkcja biznesowa | Kroki / wejście | Kryterium PASS | Typ | Status |
|---|---|---|---|---|---|
| **BIZ-05** | Odczyt ze zwiniętej pastylki Live | Fireflies zwinięty do paska `Open Fireflies` → kliknij `Podpowiedź` | `open_live ok=True`, przełączenie na `Transcript`, `capture ok=True`, zwinięcie panelu `col=tgl:ok` | E2E (auto live) | `PASS` (`566 ms` + `read=576 ms`) |
| **BIZ-06** | Start spotkania (`tokens=1`) | Odczyt w pierwszych sekundach nagrania / zaraz po przełączeniu z `AskFred` | `FirefliesTranscriptTokens.ps1` odrzuca `tokens < 2` (`v2:insufficient_tokens`), worker ponawia 1× po `350 ms` (`39a7c84`) | CI (auto) + Live | `PASS` (CI 70/70) |
| **BIZ-07** | Dwa kolejne kliknięcia pod rząd | Kliknij `Podpowiedź`, odczekaj 8–10 s, kliknij drugi raz | Oba przechwytują poprawnie (`ok=True`); automatyczny retry `250 ms` obsługuje przejściowe `user_changed` i `transcript_tab_required` (`becdcc5`, `1f8e888`) | E2E (auto live) | `PASS` (`tokens=1224` → `1225`) |
| **BIZ-08** | Długie polskie spotkanie (`>1000` tokenów) | Kliknij `Podsumuj` / `Oszacuj ryzyko` na długim polskim nagraniu | Brak błędu `budget_input_too_large`; limit `maxInputTokens: 24576` (`20 480` B UTF-8) mieści transkrypcję + kontekst (`659bf08`, `a06efd9`) | E2E (auto live) | `PASS` (`tokens=1225`) |
| **BIZ-09** | Ciągłość rozmowy na żywo (brak fałszywej „granicy spotkania”) | Dwa kliknięcia w trakcie mówienia, gdy Fireflies dopisuje/poprawia ostatnie zdanie | `meeting-identity.mjs` porównuje okno ostatnich 12 hashy SHA-256 (`82d7393`) — brak fałszywego okna `granica spotkania` | CI (auto) + E2E | `PASS` |
| **BIZ-10** | Odporność selektorów UIA na aktualizację Fireflies | `scripts/Test-FirefliesSelectorHealth.ps1` | `matrixOk: true` (`8/8` kontraktów, w tym `2.1.2` i detekcja breaking drift) | CI (auto) | `PASS` |

---

## 3. Klucz API OpenAI, budżet i prywatność

| ID | Funkcja biznesowa | Kroki / wejście | Kryterium PASS | Typ | Status |
|---|---|---|---|---|---|
| **BIZ-11** | Priorytet klucza DPAPI nad starą zmienną `env` | Zapisz aktywny klucz przez **Zmień klucz API**, przy ustawionej starej zmiennej `OPENAI_API_KEY` | Worker używa klucza z DPAPI (brak `-PreferEnv`, `d2aebd3`), nie pojawia się `ai_unauthorized` | CI + Live | `PASS` (`HTTP 200`) |
| **BIZ-12** | Ważność cennika budżetu | `readLiveBudgetConfig('config/acceptance-budget-2026-12-23.json', '2026-12-25')` | `validUntil: "2027-01-22"`, brak `pricing_unavailable` po `2026-12-24` (`a06efd9`) | CI (auto) | `PASS` |
| **BIZ-13** | Koszt pod kontrolą (fail-closed) | Wymuszone wygaśnięcie / uszkodzenie budżetu lub przekroczenie limitu | Worker nie wysyła żądania do OpenAI (`budget_cost_limit` / `pricing_unavailable`) | CI (auto) | `PASS` |
| **BIZ-14** | Zero wycieku transkrypcji i sekretów | Przejrzyj `fireflies-capture-diag.jsonl` oraz `verify-secrets.mjs` | Brak tekstu rozmowy, brak kluczy `sk-...`, brak nazw użytkowników w logach diagnostycznych | CI (auto) | `PASS` |

---

## 4. Ergonomia na żywo, anulowanie i dialogi

| ID | Funkcja biznesowa | Kroki / wejście | Kryterium PASS | Typ | Status |
|---|---|---|---|---|---|
| **BIZ-15** | Zamknięcie karty (`X` / `Esc`) w trakcie pobierania | Uruchom `Podpowiedź`, zamknij kartę `X` w trakcie pracy, kliknij `Podpowiedź` ponownie | `-OnClose` anuluje aktywne żądanie (`becdcc5`), brak `busy` i nie wyskakuje stara odpowiedź | CI + Live | `OCZEKUJE` (kod w `becdcc5`) |
| **BIZ-16** | Prawdziwa zmiana nagrania („granica spotkania” > 20 s) | Przełącz nagranie w Fireflies, zostaw dialog `granica spotkania` otwarty > 20 s, kliknij `Tak` | Okno wychodzi na wierzch (`82d7393`), watchdog `InModalDialog` (`2f2cf97`, `3ae76eb`) nie zabija workera | Live (manual) | `OCZEKUJE` (kod w `2f2cf97`) |
| **BIZ-17** | Przełączanie poleceń pigułkami na karcie | `Podsumuj` → `Oszacuj ryzyko` → `Odpowiedz krótko` → `Zapytaj` | Spójny wynik dla wybranego polecenia, brak rozjazdu tytułu/kontekstu | E2E (auto live) | `OCZEKUJE` |
| **BIZ-18** | `Pełny wynik` + `Kopiuj` (`Ctrl+Alt+K`) + historia `< / >` | Otwórz pełny wynik, skopiuj do schowka, cofnij i przejdź do przodu | Poprawny tekst w schowku i nawigacja po historii odpowiedzi | CI + Live | `OCZEKUJE` |

---

## 5. Rozszerzenia biznesowe (Notion, Kalendarz, Coach, Wiedza)

| ID | Funkcja biznesowa | Kroki / wejście | Kryterium PASS | Typ | Status |
|---|---|---|---|---|---|
| **BIZ-19** | `+ Notion` na karcie + `Dopytaj` (follow-up) | Wybierz klienta Notion, uruchom `+ Notion`, następnie `Dopytaj` | Dołącza kontekst Notion równolegle podczas `restore`, `stale_notion_index` fail-closed | CI (auto) + Live | `OCZEKUJE` (live) |
| **BIZ-20** | `Podsumuj spotkanie` (Wrap-up) + e-mail | Zakończ rozmowę → uruchom `Podsumuj spotkanie` | Generuje notatkę i szkic e-maila (`emailDraftMarkdown`) w limicie czasu i budżetu | CI (auto) + Live | `OCZEKUJE` (live) |
| **BIZ-21** | Kalendarz, Coach, Wiedza, Edytor poleceń | Przejście po zakładkach nawigacji i zapis polecenia | Brak zawieszeń WebView2, guard `InModalDialog` przy niezapisanych zmianach (`3ae76eb`) | CI (auto) | `PASS` (CI) |
| **BIZ-22** | Zgoda na `Sugestie z AI` (`LC-Q34`) | Odrzucenie zgody (`No`) w dialogu | Nic nie jest wysyłane do OpenAI; domyślny przycisk = `No`, guard `InModalDialog` | CI (auto) | `PASS` (`bc83a0e`) |

---

## Jak uruchomić pełny zestaw automatyczny

```powershell
# 1. Testy offline, higieny sekretów, kodowań PS 5.1 i integracji (to samo co CI)
npm test

# 2. Zdrowie kontraktów selektorów Fireflies
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/Test-FirefliesSelectorHealth.ps1 -StatePath "$env:TEMP\ff-health.json"

# 3. Kontrola statusu CI na PR #71
gh pr checks 71
```
