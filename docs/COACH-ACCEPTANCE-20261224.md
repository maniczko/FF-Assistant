# FF Assistant · Voice & Executive Coach

## Próba odbiorowa w systemie Windows

Gałąź `feat/coach-evidence-ab` wyprowadzono z `b62a9f8d6de91c73182d27816f9c046b0fb8b5a4`. Zmiany dotyczą nowo generowanych raportów. Nie nadpisano archiwum, bieżącej instalacji, autostartu ani ustawień użytkownika.

### Co sprawdzić w aplikacji

1. W panelu wybierz raport powstały po zmianie. Wypowiedź ma prowadzić do tej samej osoby i do źródłowego czasu spotkania. Porównaj propozycję odpowiedzi z oryginałem, szczególnie daty, kwoty i warunki. Znak `|` oznacza proponowaną pauzę. Pogrubienie wskazuje proponowany akcent.
2. Przy lokalnym pliku przetestuj „Odsłuchaj 15 s”. Skontroluj pozycję początku i zakończenie odtwarzania. Podświetlana jest fraza. Przy braku źródła przycisk jest nieaktywny.
3. Kliknij „Przećwicz teraz”. Po wyrażeniu zgody nagraj 20–40 s tej samej odpowiedzi. Jeśli nie ma wiarygodnego A lub fragment jest zbyt krótki, nagraj nową parę. Porównanie wymaga ręcznego potwierdzenia treści i toru. Bez faktycznej transkrypcji B aplikacja nie powinna podać WPM. Pomiar BLUF wymaga czasu słów. To ograniczenie dotyczy także krótkich nagrań w interfejsie.
4. Sprawdź trening bez udzielenia zgody i przełącz profil. Nie powinno być możliwe rozpoczęcie nagrania bez zgody ani przeniesienie aktywnego scenariusza między profilami.
5. Przy słabym torze oczekuj wskazówki sprzętowej i braku ocen głosowych. Dla PDF i tekstu oczekuj wyłącznie analizy treści. Po kolejnych spotkaniach porównaj medianę w tym samym profilu, języku i trybie. Brak danych nie jest liczony jako zero.
6. Eksport FF-267 znajduje się w „Zużycie API i portfel”. Przed użyciem szablonu 20 wierszy wprowadź prawdziwe etykiety, rodzaj zgody i dostępne oceny. Niepotwierdzone pola pozostaw jako null. W pliku ocen nie umieszczaj transkrypcji, nazw, ścieżek ani kluczy. Losowy spis, kod badania i oceny AI pozostają u organizatora. Pliki kart nie zawierają audio. Próbki wymagają oddzielnej kwalifikacji. Aplikacja nie wysyła ich do trenerów.

### Pokrycie audytu

| Pozycje | Zmiana | Ograniczenia |
|---|---|---|
| L01–02 | Zweryfikowany mówca, przedział oryginału, własna i poprzednia wypowiedź, kolejna wypowiedź, czas w ścieżce mówcy. Przeliczenie przykładów fonacji i powiązanych obserwacji. | Sąsiedztwo w czasie nie dowodzi wpływu. Identyfikacja zależy od rozpoznania mówców i jakości źródła. |
| L03–05 | Wyłączenie słabych prób z bazy, porównanie F0 i tempa, blokada ocen przy słabym sygnale. | Odsłuch i mikrofon wymagają testu człowieka. HNR i onset to szacunki. |
| L06–07 | Oddzielny schemat audio, uwagi o akcencie i ortofonii z identyfikatorem fragmentu, pauzy od 600 ms bez skrajnej ciszy i łączeń. | Brak automatycznej weryfikacji każdej głoski. Brak pomiaru fizjologii. |
| L08–09 | Brak automatycznej straty dwóch minut, BLUF oznaczony jako estymacja, warunki i długość zdań, rozdzielenie podejrzeń ASR. | Warianty 30 s, 3 i 10 min są konspektami. Kontrola liczb i zobowiązań oparta na regułach nie daje gwarancji zgodności semantycznej. |
| L10–12 | Porównanie fragmentu i próby, kryteria DSP, pamięć do trzech wcześniejszych raportów, powtarzające się nawyki w programie i SM-2. | Brak pomiaru bez wiarygodnego materiału. Treść i warunki potwierdza użytkownik. |
| L13–15 | Krok 0,5, kontrola cytatów, pokrycie 95%, ocena FF-245, kontrola zaleceń i rozdzielenie testu technicznego od niezależnych ocen. | NO_GO informuje o niedostatecznych dowodach. Raport pozostaje dostępny po usunięciu zakwestionowanych elementów. Filtry językowe nie zastępują walidacji eksperckiej. |
| L16–17 | Nowe aktywne i oczekujące zadania trafiają do Vault. Oba modele współdzielą limit. Rezerwacja obejmuje pełny przekazany plik. Rozliczenie nie ucina nadwyżki. | Nie wykonano migracji istniejących plików kolejki. Dla ścieżki ponad limit 20 min kontrola budżetu może zablokować analizę. Wycena opiera się na konfiguracji repozytorium. |
| L18 | Panel jednej lekcji, priorytety, partytura, odsłuch, ćwiczenie i wynik A/B. | Starsze raporty bez zweryfikowanej osi czasu korzystają z widoku szczegółów. |


### Wyniki po zmianach, 24.12.2026

- `node --test integration/tests/coach-*.test.mjs` — 112/112, pominięto 0. Zestaw rozszerzono o 12 testów. W pierwotnych testach zmieniono m.in. wymagania dotyczące ocen bez danych, kontroli autora cytatu i domyślnej straty czasu. Wersja bazowa w czterech próbach uzyskała dwa wyniki 99/100 i dwa wyniki 100/100. Błąd FF-234 dotyczył okresowej blokady pliku przy zmianie nazwy w Windows. Dodano ograniczone ponowienia.
- `node ci/verify-ps-encodings.mjs` — 143 skrypty, wynik pozytywny.
- `git diff --check b62a9f8` — bez uwag.
- `node ci/test-coach-web-buttons.mjs` — Edge, trzy kolejne udane przebiegi. W każdym 11 widoków, 6 przycisków Stream Deck, 49 akcji, 10 przycisków kalendarza, 0 nieobsłużonych wyjątków JavaScript. Próba z wypełnioną lekcją w widoku 520 × 266 px objęła odpowiedź rozmówcy, akcent, brak pliku, klawiaturę, otwieranie ćwiczenia A/B i zmianę profilu. Wcześniejsze próby zatrzymywały się na pustej stronie. Test sprawdza teraz odpowiedź lokalnego serwera i otwiera stronę po nawiązaniu połączenia z Edge. To zmiana sposobu testowania. Zachowanie zainstalowanego WebView2 wymaga osobnego sprawdzenia.

#### Porównanie lokalne

Ten sam syntetyczny plik PCM16, 16 kHz, 10 minut, odcinki sygnału 200 Hz przeplatane ciszą. Zmierzono analizę akustyczną, budowę szkicu i kontrolę raportu po odczycie PCM. Oddzielny przypadek negatywny wykorzystał sztuczną rozmowę dwóch osób i celowo błędną odpowiedź modelu. Żadna próba nie wymagała połączenia z płatnym API.

| Wskaźnik | Baza | Po zmianie |
|---|---:|---:|
| Czas ostatniego przebiegu | 2,004 s | 1,081 s |
| Zmierzona częstotliwość | 200 Hz | 200 Hz |
| Raport dla tonu bez dowodów poprawnej analizy wypowiedzi | GO | NO_GO |
| Raport z błędnym przypisaniem wypowiedzi | GO | NO_GO |
| Pozostawione cudze cytaty w poprawkach | 1 | 0 |
| Pozostawione niedopuszczalne rekomendacje | 1 | 0 |
| Ocena dykcji przy SNR 4 dB | 4 | brak oceny |
| Opłaty API | 0 USD | 0 USD |

Wcześniejszy pomiar tej samej próbki podczas prac wynosił odpowiednio 8,828 s i 4,056 s. Obciążenie komputera wpływa na czas. Tych pomiarów nie należy interpretować jako gwarancji wydajności. Wynik NO_GO w obu próbach negatywnych jest prawidłowy. Testy nie potwierdzają jakości ocen naturalnej mowy ani zgodności z ocenami trenerów.

### Zakres odbioru

Wersja lokalna do testów. Nie wykonano publikacji na GitHubie ani wdrożenia. Do odbioru praktycznego pozostają nagranie mikrofonowe, odsłuch, kontrola oznaczeń czasu na rzeczywistej mowie, odpowiedzi dostawców i niezależna ocena według procedury FF-267. Nie przetwarzano prywatnych spotkań.
