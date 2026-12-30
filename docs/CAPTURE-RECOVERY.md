# FF-009 / FF-010 / FF-011 — odporny odczyt Fireflies Desktop i przywracanie pastylki

## Pasywny odczyt ST-22, ST-23 i ST-25

Funkcja działa w zwykłej sesji desktopowej Windows z domyślnym czytnikiem. Aby ją wyłączyć, ustaw `FF_CAPTURE_PASSIVE=0` przed startem aplikacji. Tryb techniczny i demonstracyjny nie uruchamiają obserwatora.

- Po uruchomieniu programu osobny proces czeka na polecenie. Pierwsze ręczne „Podpowiedz” rozpoczyna obserwację. Pierwsza próba pobrania próbki z przygotowanego procesu ma budżet 250 ms, a ponowne potwierdzenie źródła ma osobny limit.
- Obserwator odczytuje widoczny obszar Live transcript lub rozpoznany panel Transcript. Nie klika, nie budzi pastylki i nie korzysta ze schowka. W zwiniętym widoku obejmuje najwyżej ostatnie 120 sekund według znaczników wypowiedzi.
- Jedna próbka w RAM jest ważna maksymalnie 3 sekundy. Kolejna próba odczytu następuje po około 1,5 sekundy. Przed użyciem sprawdzane są identyfikatory źródła i zmiany w interfejsie. Wykryta zmiana źródła przy pobieraniu blokuje tę operację. Przy braku dostępnego podglądu działa standardowa ścieżka, która może otworzyć panel.
- Po minucie ciągłych odczytów bez zmian aplikacja przestaje korzystać z próbki i ostrzega o możliwej przerwie w transkrypcji. Podczas ciszy takie ostrzeżenie jest spodziewane. Obserwator nie analizuje mikrofonu.
- Pauza Live, reset pamięci i wyjście zatrzymują obserwację. Wznowienie wymaga kolejnej ręcznej podpowiedzi. Sam obserwator nie wysyła tekstu do API ani nie zapisuje go do pliku. Zwykłe zasady zatwierdzania podpowiedzi pozostają w mocy.
- Podsumowania, wybrane fragmenty i automatyczne sugestie wykorzystują dotychczasowe ścieżki. Testy wykonuje `node --test integration/tests/passive-observer.test.mjs`.

## Stabilizacja ST-01–ST-10

Stan z 30 grudnia 2026. Zmiany dotyczą domyślnego czytnika Windows. Starszy tryb p08-clipboard i historyczne katalogi dystrybucyjne pozostają oddzielne. Odbiór z aktywnym Fireflies jest otwarty.

| Zadanie | Zachowanie i kryterium sprawdzenia |
| --- | --- |
| ST-01 | Wspólny czytnik obsługuje również krótki widok Transcript z Panel18. Brak jednoznacznego obszaru lub czasu w tym widoku zatrzymuje odczyt. |
| ST-02 | Przy przejściowym braku tekstu maksymalnie dwie dodatkowe próby po 120 i 300 ms, każda dla tego samego nagrania. |
| ST-03 | Limit czasu i utrata kanału odpowiedzi kończą operację. Sprawdź również opóźnioną odpowiedź starego procesu. |
| ST-04 | Przy następnym żądaniu powstaje nowy proces pomocniczy. Nie zamykaj Fireflies ani nie powtarzaj zapytania do modelu. |
| ST-05 | Po automatycznym otwarciu ukrywaj tylko potwierdzony panel. Poczekaj na powrót widocznej pastylki i odpowiedź okna na WM_NULL. Odpowiedź okna nie potwierdza jeszcze działania wszystkich przycisków. |
| ST-06 | Przed generowaniem sprawdź czas pobrania i źródło. To nie jest pomiar opóźnienia rozpoznawania mowy. |
| ST-07 | Blokada operacji w aplikacji i nazwany mutex na czas polecenia w procesach Windows. Druga operacja zgłasza busy. |
| ST-08 | Przy błędzie dziennika zwróć restore_unconfirmed i zwolnij blokadę. Przy kolejnej próbie sprawdź dziennik ponownie. |
| ST-09 | Opcjonalny odczyt tekstu ze schowka ponawia odczyty tej samej wersji danych. Nie ponawia kliknięcia. Zmiana właściciela lub wersji przerywa przywracanie. |
| ST-10 | Po trzech kolejnych błędach struktury kontrolek zgłoś podejrzenie zmiany układu. Sama cisza nie uruchamia ostrzeżenia. |

### Weryfikacja

Z katalogu repozytorium uruchom `node --test integration/tests/recoverable-reader.test.mjs`. Test obejmuje tysiąc syntetycznych cykli ze zduplikowanym żądaniem i na Windows wykonuje izolowane próby PowerShell. Pełny przebieg zapewnia `npm test`.

Przy odbiorze na żywo użyj kontrolnego nagrania. Sprawdź dwa kolejne wywołania przy zwiniętej pastylce, otwartym panelu i krótkiej transkrypcji. Między wywołaniami wypowiedz różne frazy. Sprawdź najnowszą frazę, fokus, stan schowka i responsywność pastylki. Zmień nagranie podczas podglądu i potwierdź brak wysyłki. Wyniki syntetyczne nie wyznaczają skuteczności na spotkaniach.

## Historyczny opis FF-009–FF-011

Status: **wersja eksperymentalna 0.8.3-p0.2, NIEZWERYFIKOWANA na rzeczywistym Fireflies.**
Testy w repozytorium są syntetyczne (symulowany interfejs Fireflies, fałszywe procesy).
Nie stanowią odbioru FF-009, FF-010, FF-011 ani FF-049.

## Problem

Poprzedni worker (`integration/capture/windows-text-reader.mjs`) był zabijany przy timeout
lub anulowaniu. Jeżeli wcześniej otworzył panel Fireflies, kod porządkowy w tym samym procesie
(`finally`) mógł się już nie wykonać, więc pastylka mogła zostać rozwinięta. P08 w ogóle nie
otwierała zwiniętej pastylki (`transcript_closed`).

## Rozwiązanie

1. **Dziennik zapisu z wyprzedzeniem (write-ahead journal).** Worker przed każdą zmianą UI
   (`expand`, `select_transcript`) wysyła `intent` i czeka. Host zapisuje dziennik
   `%LOCALAPPDATA%\FfAssistant-P0\capture-journal.json` (atomowo) i dopiero wtedy odpowiada
   `proceed`. Bez zapisanego dziennika worker niczego nie zmienia (`journal_unavailable`).
   Dziennik zawiera tylko identyfikatory UIA, PID i stany panelu — bez transkrypcji, schowka,
   tytułów okien i nazw użytkownika.
2. **Kooperacyjne punkty kontrolne.** Każdy krok kończy się `intent`/`checkpoint`; anulowanie
   lub przekroczenie budżetu jest obsługiwane w następnym punkcie, a worker sam przywraca stan.
3. **Twardy limit i osobny proces przywracający.** Gdy worker nie odpowie (np. zablokowane
   wywołanie UIA), host po okresie łaski zabija go i uruchamia `scripts/Restore-FirefliesState.ps1`
   z dziennikiem. To rozwiązuje przypadek, w którym `finally` się nie wykona.
4. **Awaria samego hosta.** Dziennik zostaje na dysku. Przed kolejnym odczytem host najpierw
   wykonuje przywracanie. Dziennik starszy niż 2 minuty jest odrzucany bez działania, bo
   mógłby cofnąć późniejszą, świadomą zmianę użytkownika.
5. **Brak nakładania operacji.** Blokada `busy` obejmuje odczyt i całe przywracanie.
6. **Nie nadpisujemy zmian użytkownika.** Przywracanie działa tylko, gdy Fireflies jest dokładnie
   w stanie, w którym zostawił go FF Assistant. Jeśli użytkownik coś zmienił, wynik to
   `user_changed`: zmiana zostaje, nic nie jest wysyłane.
7. **Sukces tylko z potwierdzeniem.** Wynik `ok` wymaga: unikalnego okna Live Assist, unikalnego
   aktywnego nagrania (ten sam identyfikator UIA przed i po), poprawnej struktury transkrypcji
   oraz potwierdzonego przywrócenia stanu (`not_needed`, `restored`, `restored_by_recovery`).
   W przeciwnym razie: `restore_unconfirmed`, `source_changed`, `user_changed` itd. — bez podglądu
   i bez wysyłki do OpenAI.
8. **Bez drugiego otwierania pastylki.** Po zatwierdzeniu podglądu host wykonuje tylko obserwację
   (`verify`): to samo nagranie nadal aktywne i podgląd nie starszy niż 90 s. Wysyłany jest
   dokładnie zatwierdzony tekst. Poprzednio drugi pełny odczyt otwierał pastylkę ponownie
   i w trwającym spotkaniu prawie zawsze kończył się `stale_context`.

## Sterowanie Fireflies

- Rozpoznanie stanu wyłącznie przez UI Automation (bez współrzędnych ekranu):
  `Transcript` widoczny (`IsOffscreen = false`) → panel rozwinięty; brak widocznych `Transcript`,
  `Search` i `Copy` oraz jeden przełącznik `Notes` (TogglePattern) → pastylka zwinięta.
  Inne kombinacje → `panel_state_unknown` (bez zmian).
- Otwarcie i zamknięcie wyłącznie przełącznikiem **Notes**. Przycisk **Minimize nie jest używany**
  (był powiązany z obserwowanym zamrożeniem; przyczyna niepotwierdzona).
- Zakładka Transcript wybierana przez Invoke/SelectionItem. Gdy panel był rozwinięty na innej
  zakładce, której nie da się jednoznacznie rozpoznać, worker **nie przełącza**
  (`transcript_tab_required`), bo nie umiałby jej przywrócić.
- Odczyt: najpierw bez schowka (v1: TextPattern, ostatnie ~100 elementów listy). Gdy v1
  zwraca `no_active_recording`, v2 może czytać tylko potwierdzoną powierzchnię Transcript w tym
  samym oknie z tą samą `recordingId`. W tej ścieżce nie używa Copy. Po innych odmowach v1
  jawny fallback Copy wymaga potwierdzonej powierzchni bez tekstu UIA (`v2:empty`).

## Schowek — rzeczywiste ograniczenia

- Domyślnie schowek **nie jest używany** (`FF_CAPTURE_CLIPBOARD_FALLBACK` nieustawione).
- Po włączeniu (`FF_CAPTURE_CLIPBOARD_FALLBACK=1`): jeśli schowek zawiera cokolwiek poza zwykłym
  tekstem (obraz, pliki, RTF/HTML z aplikacji), ścieżka jest pomijana (`clipboard_rich_content`),
  aby niczego nie zniszczyć. Zwykły tekst jest zapamiętany w pamięci i odtworzony, ale tylko jeśli
  w międzyczasie nikt inny nie zmienił schowka (numer sekwencji). W przeciwnym razie zawartość
  użytkownika zostaje, a w podglądzie pojawia się ostrzeżenie.
- Nie da się zachować wszystkich formatów (opóźnione renderowanie, obiekty OLE, formaty prywatne).
- **Historia schowka Windows (Win+V) i synchronizacja w chmurze mogą zapisać transkrypcję**
  skopiowaną przez Fireflies. FF Assistant nie ma na to wpływu — dlatego fallback jest domyślnie
  wyłączony.
- Gdy worker zostanie zabity po Copy, poprzedni tekst schowka nie zostanie odtworzony (celowo nie
  jest przekazywany ani zapisywany poza procesem).

## Fokus

Worker zapisuje okno pierwszoplanowe przed operacją. Jeśli po niej pierwszy plan ma Fireflies,
próbuje przywrócić poprzednie okno (`SetForegroundWindow`). Windows może tego zabronić
(blokada pierwszego planu) — wtedy podgląd pokazuje ostrzeżenie `focus_not_restored`.
Jeśli użytkownik w międzyczasie przełączył się do innej aplikacji, fokus nie jest ruszany.

## Konfiguracja

| Zmienna | Domyślnie | Znaczenie |
|---|---|---|
| `FF_CAPTURE_ENGINE` | (puste) | `p08-clipboard` przywraca poprzedni czytnik p08 do porównań |
| `FF_CAPTURE_CLIPBOARD_FALLBACK` | (puste) | `1` włącza awaryjny odczyt przez schowek (tylko tekst) |
| `FF_CAPTURE_JOURNAL_DIR` | `%LOCALAPPDATA%\FfAssistant-P0` | katalog dziennika |

Limity: odczyt 15 s (worker ma 12 s budżetu + 3 s łaski), proces przywracający 8 s,
weryfikacja 5 s, dziennik ważny 2 min, podgląd ważny 90 s.

## Co trzeba sprawdzić na prawdziwym Windows (nie zrobione)

Szczegóły i formularz wyników: `docs/WINDOWS-ACCEPTANCE.md`. W skrócie:
`RUN-CAPTURE-TRIALS.cmd` (20 prób, bez OpenAI, tylko metadane), potem 30 ręcznych interakcji
z pastylką, a na końcu pełny przepływ FF-049 przyciskiem i osobno Ctrl+Alt+7.
Niezweryfikowane założenia: nazwy i wzorce kontrolek (`Notes` z TogglePattern, `Transcript`,
`Search`, `Copy`, `Stop recording`), oznaczanie `IsOffscreen` w zwiniętej pastylce, czas
animacji, zachowanie pastylki po wielokrotnym Notes, działanie odczytu TextPattern w 2.0.9.
