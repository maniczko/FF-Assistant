# Odbiór na prawdziwym Windows — FF-009, FF-010, FF-011, FF-049

Wszystkie poniższe testy są **do wykonania**. Do 24.11.2026 żaden nie został wykonany na tej wersji.
Zapisuj wyniki w tabeli na końcu i w Notion. Nie wklejaj treści transkrypcji ani kluczy.

## Przygotowanie (ok. 5 minut)

1. Rozpakuj tę gałąź do **nowego folderu** (nie nadpisuj działającej instalacji ani `FF-Assistant-copy-p07/p08`).
2. Zamknij inne kopie FF Assistant (konflikt Ctrl+Alt+7).
3. Uruchom Fireflies Desktop i rozpocznij **testowe** nagranie bez poufnych danych, np. odtwórz
   lub przeczytaj na głos syntetyczny tekst: „Testowe wdrożenie jest gotowe. Jakie są następne kroki?”.
   Odczekaj, aż w Transcript pojawią się co najmniej 3 wypowiedzi.
4. Zanotuj wersję Fireflies Desktop (np. 2.0.9), rozdzielczość i skalowanie DPI.

## A. FF-009 / FF-010 — 20 prób odczytu (bez OpenAI)

`RUN-CAPTURE-TRIALS.cmd` wykonuje 20 odczytów co 5 s i zapisuje **tylko metadane**
(`%LOCALAPPDATA%\FfAssistant-P0\capture-trials.json`): kod wyniku, status przywrócenia,
fokus, schowek, czasy, długość tekstu. Treść nie jest zapisywana.

| Seria | Stan pastylki przed startem | Oczekiwany wynik |
|---|---|---|
| A1 | **zwinięta** | 20/20 OK, `restore=restored`, po każdej próbie pastylka zwinięta i widoczna |
| A2 | rozwinięta, zakładka Transcript | 20/20 OK, `restore=not_needed`, panel bez zmian |
| A3 | rozwinięta, zakładka Notes | OK + `restored` (powrót do Notes) **albo** `transcript_tab_required` bez żadnej zmiany |
| A4 | zwinięta, fallback schowka: `RUN-CAPTURE-TRIALS.cmd --clipboard-fallback` (tylko gdy A1 kończy się `source_unconfirmed`) | OK; schowek z tekstem testowym przywrócony (`clipboard=restored`) |

W trakcie A1 obserwuj pastylkę: czy nie miga ponad miarę, nie zostaje rozwinięta, nie znika.
Kryterium FF-009: 20/20 poprawne źródło i najnowsza wypowiedź, pastylka w stanie wyjściowym.

## B. FF-011 — 30 interakcji bez zamrożenia

Po serii A1, bez restartu Fireflies, 30 razy: kliknij Notes (rozwiń), poczekaj 1 s, kliknij Notes
(zwiń), sprawdź, że przycisk pauzy/stopu reaguje (najedź, nie zatrzymuj nagrania). Co 10 interakcji
wykonaj jeden odczyt Podpowiedz. Kryterium: 0 zamrożeń, pastylka widoczna i responsywna.

## C. Scenariusze negatywne (każdy raz, oczekiwany komunikat i brak wysyłki)

| Scenariusz | Jak wywołać | Oczekiwanie |
|---|---|---|
| Brak Fireflies | zamknij Fireflies | „Uruchom Fireflies Desktop.” |
| Brak nagrania | Fireflies bez nagrania | „Rozpocznij nagrywanie w Fireflies.” |
| Kilka okien | dwa okna Live Assist (jeśli możliwe) | „Wykryto kilka okien Live Assist.” |
| Pusta transkrypcja | nagranie bez mowy | brak podglądu, brak wysyłki |
| Anulowanie | Anuluj zaraz po Podpowiedz przy zwiniętej pastylce | „anulowana”, pastylka zwinięta |
| Zmiana przez użytkownika | w trakcie odczytu kliknij Notes w Fireflies | „Stan Fireflies zmienił się…”, zmiana zachowana |
| Zabicie procesu | podczas odczytu zakończ `powershell.exe` workera w Menedżerze zadań | pastylka przywrócona przez proces naprawczy lub komunikat „Nie potwierdzono przywrócenia…” |
| Awaria hosta | podczas odczytu zamknij FF Assistant, uruchom ponownie w ciągu 2 min i kliknij Podpowiedz | „Przywrócono stan Fireflies po przerwanej operacji.” |
| Konflikt skrótu | zajmij Ctrl+Alt+7 inną aplikacją (np. AutoHotkey) przed startem sesji | „Skrót Ctrl+Alt+7 jest zajęty — kliknij Podpowiedź.”; przycisk działa |
| Błąd OpenAI | zły model w `FF_OPENAI_MODEL` dla jednej próby | komunikat błędu AI, widget bez odpowiedzi |

## D. FF-049 — pełny przepływ (płatne OpenAI, z limitem)

1. Uruchom `RUN-DESKTOP-ACCEPTANCE.cmd`. Ustawia tylko dla tego procesu:
   `FF_LIVE_BUDGET_FILE=config\acceptance-budget-2026-11-24.json` (gpt-5.4-mini: 0,75 USD / 1M tokenów
   wejściowych, 4,50 USD / 1M wyjściowych wg strony modelu OpenAI z 24.11.2026; ważne do 08.12.2026;
   limit 0,10 USD na spotkanie, 0,25 USD dziennie), osobny licznik `acceptance-ledger.json`.
   Klucz OpenAI pobierany jest z istniejącej zmiennej użytkownika — nie jest wyświetlany ani zmieniany.
2. Pastylka zwinięta → kliknij **Podpowiedz** → sprawdź podgląd (najnowsza wypowiedź, ograniczony
   fragment) → **Zatwierdź** → odpowiedź w istniejącym widgecie → pastylka zwinięta.
3. Powtórz osobno skrótem **Ctrl+Alt+7**.
4. Odrzuć jeden podgląd: brak wysyłki. Pozwól wygasnąć jednemu podglądowi (60 s): brak wysyłki.

## Formularz wyników

| Test | Data | Wersja FF / kod (SHA) | Warunki | Próby | Wynik | Uwagi |
|---|---|---|---|---|---|---|
| A1 |  |  |  | /20 |  |  |
| A2 |  |  |  | /20 |  |  |
| A3 |  |  |  |  |  |  |
| B |  |  |  | /30 |  |  |
| C |  |  |  |  |  |  |
| D przycisk |  |  |  |  |  |  |
| D Ctrl+Alt+7 |  |  |  |  |  |  |
