# FF Assistant · ponowna kontrola Voice & Executive Coach

Stan na 24 grudnia 2026 r. Wersja do odbioru na gałęzi `feat/coach-audio-review`. Punktem odniesienia jest raport „FF Assistant | Audyt Voice & Executive Coach” z 24 grudnia. Zmiany dotyczą nowo generowanych raportów. Wcześniejszych ocen nie przeliczono.

**Nie potwierdzono równoważności z sesją 1:1.** Testy techniczne obejmują przykładowe odpowiedzi modeli, dane sztuczne oraz aplikację lokalną. Nie przeprowadzono odpłatnej analizy nagrania użytkownika ani niezależnego pilotażu z trenerami.

| ID | Co realizuje aplikacja | Co pozostaje do sprawdzenia |
|---|---|---|
| L01 | Łączy zdarzenia przez identyfikator wypowiedzi, mówcę i czas źródłowy. Mapuje też lokalne początki fraz. | Zgodność cięć i przypisania mówców w wieloosobowej rozmowie Fireflies. |
| L02 | Odrzuca wieloznaczne cytaty i jednoczesne starty różnych osób. Pokazuje kolejną wypowiedź bez przypisywania przyczyn. Sprawdza liczby, daty, warunki i deklaracje. | Reguły tekstowe nie wyłapią wszystkich zmian znaczenia. |
| L03 | Porównuje tempo i F0 z własną bazą, wyklucza słabe próbki. | Powtórzyć na tym samym mikrofonie. |
| L04 | Oddziela słyszalny efekt od hipotezy. Pokazuje zgodność lub rozbieżność początku frazy z lokalnym pomiarem. | Ocena odsłuchowa eksperta. Brak pomiaru fizjologii. |
| L05 | Przy słabym torze zachowuje diagnostykę, usuwa wtórne oceny, sugestie audio, pomiary oraz historię głosu. | Sprawdzić przester i szum na urządzeniu docelowym. |
| L06 | Używa wspólnej kontroli słowa dla prozodii, ortofonii i uwag głosowych. | Odsłuchać celowo mylone głoski PL/EN oraz rzeczywiste błędy transkrypcji. |
| L07 | Pomija skrajną ciszę i łączenia, liczy pauzy od 600 ms. | Dokładne znaczniki wymagają importu czasów słów. Brak pełnego automatycznego wyrównania fonemów. |
| L08 | Pokazuje udział słów. Czas do tezy w raporcie wymaga znacznika słowa. Dodatni szacunek skrócenia musi mieścić się w zakresie wskazanych wypowiedzi. | Obecność znacznika rekomendacji i długość wypowiedzi nie dowodzą trafności wniosku ani oszczędności. |
| L09 | Trzy wersje PL, korekty EN z przykładami, wykluczenie niepewnego rozpoznania z kart. | Warianty 30 s, 3 i 10 min są konspektami. Sprawdzić naturalność z lektorem. |
| L10 | A to wybrana wypowiedź albo pierwsza z dwóch nowych prób. B trwa 20–40 s. Dostęp i wycofanie zgody są powiązane z profilem. | Ten sam tor i treść potwierdza ćwiczący. Wycofanie zgody na trening zatrzymuje rejestrację, nie usuwa zapisanych plików i nie cofa wykonanej wysyłki. |
| L11 | Próby i karty otrzymują tekst, czasy słów oraz pomiary lokalne. Brak pomiaru nie zalicza kryterium. | Nagranie z rzeczywistego mikrofonu. |
| L12 | Mediana trzech różnych spotkań. Nawyki porównywane w ramach profilu, języka i trybu. Wybrane trafiają do programu i powtórek. | Obserwacja efektu w tygodniach 4, 8 i 12. |
| L13 | Wspólna kontrola FF-245 po scaleniu w trybach natychmiastowym i Batch. Odrzucone zdarzenia wliczają się do mianownika. W interfejsie osobne wyniki dla uwag i przepisań. | Potwierdzić co najmniej 95% poprawnych kotwic w obu grupach i brak błędnych opublikowanych kotwic na rzeczywistych próbach. |
| L14 | Filtruje zalecenia PL/EN, również przy ponownym odczycie, eksporcie i w skrótach. | Filtry są regułowe. Pozostaje sprawdzenie naturalnych sformułowań. |
| L15 | FF-267 używa dwóch niezależnych talii. Rozróżnia pilotaż głosu i kompletność ośmiu wymiarów. | Dwie osoby oceniają ≥20 dopuszczonych próbek PL/EN, różne sytuacje i jakość sygnału. Każda karta wymaga czasu w ms, mocnej strony, ćwiczenia, pewności low/medium/high i kontroli źródeł. Przed osobną walidacją należy ustalić progi. |
| L16 | Przy uruchomieniu migracja starych aktywnych zadań do sejfu z odczytem kontrolnym. Plik statusu zastępowany atomowo. Awaria zatrzymuje wznowienie. | Migracja w profilu użytkownika nastąpi dopiero po uruchomieniu nowej wersji. Należy sprawdzić ewentualne ostrzeżenie w bibliotece audio. |
| L17 | Rezerwacja obejmuje części, dodatkowe odsłuchy i limity obu modeli. Zachowany rzeczywisty koszt także powyżej rezerwacji. | Porównać rozliczenie z rzeczywistym użyciem API. |
| L18 | Lekcja, odsłuch 15 s, podświetlanie słów przy dopasowaniu i całej frazy bez niego, ćwiczenie i wynik A/B. | Odbiór z plikiem audio w zainstalowanym WebView2. |

## Jak sprawdzić nową wersję

1. W bibliotece nagrań wybierz profil i mówcę. Zaznacz „Wymagaj audio”. Przy pogłębionej analizie dodatkowe odsłuchy są płatne. Sprawdź prognozę przed wysłaniem.
2. W lekcji sprawdź liczniki czasu i mówcy. Odsłuchaj źródło i przeczytaj reakcję. W sekcji „Głos” sprawdź potwierdzenie tokenów audio oraz listę części. Potwierdzenie tokenów nie rozstrzyga jakości uwag.
3. Przy ćwiczeniu wybierz „Przećwicz teraz”. Opcjonalny JSON ma pola text, startMs i endMs. W spotkaniu czas liczy się od początku nagrania, w próbie A/B od początku tej próby. Bez zgodnych czasów słów nie porównuj czasu do tezy.
4. W „Zużycie API i portfel” można utworzyć talie FF-267. Nie dołączaj prywatnych danych ani transkrypcji. Zachowaj osobno spis próbek. Aplikacja nie wysyła kart automatycznie.

## Testy powtarzalne

- `node --test integration/tests/coach-*.test.mjs integration/tests/ff257*.test.mjs`
- `node ci/test-coach-web-buttons.mjs`
- `node ci/verify-ps-encodings.mjs`

Nowe przypadki w `integration/tests/coach-audit-closure.test.mjs` sprawdzają m.in. awarię migracji, kolizję mówców, odrzucone kotwice, pomiary A/B, odwołanie zgody i izolację profili. Wcześniejszy stan oraz historyczne porównanie syntetyczne opisano w `COACH-ACCEPTANCE-20261224.md`.
