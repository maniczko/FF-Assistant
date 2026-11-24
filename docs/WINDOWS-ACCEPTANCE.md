# Odbiór na prawdziwym Windows — FF-009, FF-010, FF-011, FF-049

Pierwszy rzeczywisty przebieg A1 (24.11.2026) jest opisany w sekcji „Wyniki rzeczywiste”. Pozostałe testy są **do wykonania**.
Zapisuj wyniki w tabeli na końcu i w Notion. Nie wklejaj treści transkrypcji ani kluczy.

## Przygotowanie (ok. 5 minut)

1. Rozpakuj tę gałąź do **nowego folderu** (nie nadpisuj działającej instalacji ani `FF-Assistant-copy-p07/p08`).
2. Zamknij inne kopie FF Assistant (konflikt Ctrl+Alt+7).
3. Uruchom Fireflies Desktop i rozpocznij **testowe** nagranie bez poufnych danych, np. odtwórz
   lub przeczytaj na głos syntetyczny tekst: „Testowe wdrożenie jest gotowe. Jakie są następne kroki?”.
   Odczekaj, aż w Transcript pojawią się co najmniej 3 wypowiedzi.
4. Zanotuj wersję Fireflies Desktop (np. 2.0.9), rozdzielczość i skalowanie DPI.

## Najprościej: jeden skrypt (od 0.8.3-p0.6)

`ZBIERZ-WYNIKI-WINDOWS.cmd` wykonuje po kolei: kontrolę składni PowerShell, diagnostykę układu
(stan zwinięty i Transcript), test odmrażania pastylki i 5 prób odczytu przy zwiniętej pastylce,
a na końcu zadaje dwa pytania (czy końcówka tekstu była najnowszą wypowiedzią, czy pastylka była
szara). Wszystko trafia do jednego pliku `%LOCALAPPDATA%\FfAssistant-P0\wyniki-windows.txt`
(tylko struktura, kody i liczby; końcówka tekstu jest pokazywana wyłącznie w oknie konsoli).
Przy błędzie składni skrypt kończy pracę po kroku 1. Pełne serie (20 prób, 30 interakcji, OpenAI)
nadal wykonuje się osobno według sekcji poniżej.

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

Przydatne opcje (od 0.8.3-p0.3):

- `RUN-CAPTURE-TRIALS.cmd --count 5` — krótka seria kontrolna przed pełnymi 20 próbami.
- `--show-tail` — **tylko przy testowym nagraniu**: po każdej udanej próbie konsola pokazuje
  ostatnie 70 znaków odczytu, aby potwierdzić, że to najnowsza wypowiedź. Nie trafia do raportu.
- W każdym wierszu w nawiasie `[...]` widać kody etapów odczytu (bez treści), np.
  `v1:source_unconfirmed;v2:ok,root=scroll,tokens=42`.

### Diagnostyka układu Fireflies (tylko odczyt)

`DIAGNOSTYKA-UKLAD-FIREFLIES.cmd` zapisuje do `%LOCALAPPDATA%\FfAssistant-P0\fireflies-layout.txt`
strukturę kontrolek UI Automation w dwóch stanach (pastylka zwinięta, panel na Transcript):
typy kontrolek, flagi offscreen/enabled/fokus, dostępne wzorce i nazwy przycisków interfejsu.
Węzły tekstowe są zastępowane rodzajem i długością (bez treści wypowiedzi i nazw mówców).
Skrypt niczego nie klika, nie zmienia fokusu i nie używa schowka.

## Wyniki rzeczywiste (Windows, Fireflies Desktop)

| Data | Kod | Seria | Wynik | Uwagi |
|---|---|---|---|---|
| 24.11.2026 | 3f3a619 (0.8.3-p0.2) | A1, pastylka zwinięta, 20 prób co 5 s, testowe nagranie | **0/20 OK** — każda próba `source_unconfirmed`, `chars=0`; przywrócenie potwierdzone **20/20** (`restore=restored`); fokus: 19 × `unchanged`, 1 × `not_restored` (próba 1); schowek nietknięty 20/20; czas próby ok. 1,4–1,6 s | Rozwijanie i zwijanie przez Notes działało w każdej próbie. Odczyt tekstu z układu p08 nie rozpoznał układu Fireflies (wersja wg użytkownika 2.0.9). Użytkownik zaobserwował interakcję przy ikonie lupy (Search), a nie Copy; kod w trybie domyślnym nie wywołuje ani Search, ani Copy — do wyjaśnienia diagnostyką układu (pole „keyboard focus”). Wcześniejszy przebieg przerwany ręcznie (widoczne próby 11–12: `no_active_recording`, `source_unconfirmed`). |

| 24.11.2026 | 3f3a619 / 42c417e | Obserwacja użytkownika po operacji FF Assistant | **Zamrożenie pastylki**: po operacji zwinięta pastylka zostaje szarym, pustym prostokątem i nie odświeża się sama; wraca do normy dopiero po najechaniu kursorem myszy | To objaw FF-011. Kontrola `restore=restored` (UI Automation) go **nie wykrywa** — stan w drzewie UIA jest poprawny, obraz nie. Hipoteza (niepotwierdzona): przezroczyste okno Fireflies nie jest odmalowywane, gdy stan zmienia się bez prawdziwego najechania kursorem; to tłumaczyłoby też wcześniejsze zamrożenia po Minimize. |

| 24.11.2026, 15:22 | 4129e4f (0.8.3-p0.4) | B0, `TEST-ODMRAZANIE-PASTYLKI.cmd`, 6 wariantów | **Brak danych** — każdy wariant pominięty z kodem `no_active_recording`; panel nie został ani razu otwarty, żaden wariant odświeżania nie został sprawdzony | Fireflies 2.0.9 był uruchomiony (wersja odczytana z procesu), ale skrypt nie znalazł widocznego okna Live Assist albo przycisku Stop recording. Wersja 0.8.3-p0.4 nie rozróżniała tych przypadków. Od 0.8.3-p0.5 wynik zawiera przyczynę (`detail=no_window`, `window_offscreen`, `no_assist_window,windows=N`, `no_stop_button`), a test pozwala poprawić stan i spróbować ponownie. Do powtórzenia przy trwającym nagraniu testowym. |

Reakcja w 0.8.3-p0.3: dodany drugi, odporny na układ odczyt tekstu bez schowka (`v2`),
kody etapów w wynikach prób i diagnostyka układu. Wymaga ponownego przebiegu A1.

## B0. FF-011 — test odmrażania pastylki (eksperyment, od 0.8.3-p0.4)

`TEST-ODMRAZANIE-PASTYLKI.cmd` sześć razy otwiera i zamyka panel (Notes → Transcript → Notes)
i po każdym cyklu pyta, jak wygląda pastylka **bez najeżdżania myszą**. Każdy cykl stosuje inny
sposób wymuszenia odświeżenia okna: `none` (punkt odniesienia), `redraw`, `framechanged`, `resize`,
`hover` (komunikaty ruchu i opuszczenia myszy wysłane wyłącznie do okna Fireflies, bez ruchu
prawdziwego kursora), `hover-around`. Wynik: `%LOCALAPPDATA%\FfAssistant-P0\pill-repaint-test.txt`.
Wariant, który działa, sprawdza się potem w seriach prób: `RUN-CAPTURE-TRIALS.cmd --repaint <wariant>`.
Domyślnie (bez `--repaint` / `FF_CAPTURE_REPAINT`) żaden z tych mechanizmów nie jest używany.

Od 0.8.3-p0.5: jeśli cykl nie może się zacząć (brak nagrania, panel rozwinięty, kilka okien),
test pokazuje przyczynę i podpowiedź, pozwala poprawić stan i spróbować ponownie (do 3 razy na
wariant) albo zakończyć test (`k`). Próby odczytu raportują przyczynę braku nagrania w polu
diagnostycznym (`obs:no_stop_button` itp.), a diagnostyka układu wypisuje okna procesu Fireflies
(tytuły inne niż nazwy aplikacji są zastąpione długością).

Od 0.8.3-p0.6: pomiar obrazu zwiniętej pastylki (`FirefliesVisual.ps1`). UI Automation nie widzi
zamrożenia, więc test porównuje obraz pastylki przed operacją i po niej: piksele z prostokąta okna
Fireflies są od razu zmniejszane w pamięci do miniatury 32 × 8 w odcieniach szarości; żaden obraz
nie jest zapisywany ani wysyłany, a na zewnątrz trafiają tylko liczby, np.
`vis:d=41,c=78,s0=35,s1=3,sz=0,w=190,h=52,cur=00`:
`d` — średnia różnica jasności (0–255), `c` — procent komórek miniatury zmienionych o więcej niż 32,
`s0`/`s1` — zróżnicowanie jasności przed/po (jednolity szary prostokąt ma bardzo niskie),
`sz` — zmiana rozmiaru okna, `w`/`h` — rozmiar okna, `cur` — kursor nad pastylką przed/po.
Pomiar działa tylko przy zwiniętym panelu (bez transkrypcji na ekranie). W teście odmrażania jest
zapisywany obok odpowiedzi operatora (`before_nudge=…`, `after_nudge=…`), a w próbach odczytu jest
domyślnie włączony (`--no-visual` wyłącza). Progi **nie są jeszcze skalibrowane** — liczby służą
do kalibracji na podstawie odpowiedzi operatora i niczego nie rozstrzygają automatycznie.
Poza próbami (zwykłe użycie FF Assistant) pomiar jest wyłączony, chyba że ustawiono `FF_CAPTURE_VISUAL=1`.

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
