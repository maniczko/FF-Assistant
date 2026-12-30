# FF Assistant · analiza głosu i powtórki A/B

Wersja do odbioru z 24.12.2026. Punktem wyjścia jest zawartość gałęzi `feat/coach-evidence-ab` z commitu `31461579`. Instalator zachowuje numer 0.8.3-p0.12 i identyfikuje wydanie skrótem commitu.

## Pierwsze użycie

1. W bibliotece nagrań wybierz spotkanie z audio, właściwy profil i własną etykietę mówcy. Tryb „Wymagaj audio” zatrzyma analizę, gdy zabraknie nagrania lub dostępu do modelu. Tryb automatyczny może przejść na tekst.
2. Rozwiń „Dodatkowy odsłuch i czasy słów”. Wybierz pogłębioną analizę, jeśli chcesz powtórnego odsłuchu maksymalnie dwóch wypowiedzi po maksymalnie 30 sekund. Aplikacja wybiera po jednej dłuższej wypowiedzi z każdej połowy ścieżki. Przy braku oznaczonych wypowiedzi może wrócić do pierwszych 30 sekund.
3. Sprawdź szacunek kosztu przed analizą. Dłuższy materiał może wymagać trybu Batch lub skrócenia nagrania ze względu na dostępny budżet. Drugi odsłuch jest dodatkowym płatnym żądaniem. Na etapie szacowania podział jest orientacyjny. Przed wysyłką rezerwacja obejmuje faktyczny plan. Poprzednie limity portfela nadal obowiązują.
4. Po uzyskaniu wyniku otwórz „Głos”. Zobacz liczbę części, minuty z oceną, statusy i czas na ścieżce mówcy. Licznik tokenów audio potwierdza użycie wejścia audio przez API. Trafność interpretacji trzeba sprawdzić w nagraniu. Bez licznika ocena ma status wstępny. Brak lub błąd wiersza w Batch zatrzymuje publikację raportu. Przy braku oceny części materiału nie jest wyliczana zbiorcza nota głosu.
5. Odsłuchaj kontekst uwagi, gdy dostępne jest lokalne nagranie. Widok pokazuje do pięciu mocnych przykładów i pięciu do ćwiczeń. Pierwszeństwo mają obserwacje z kryterium poprawy i drugim odsłuchem. To dobór przykładów do nauki. Nie wyznacza obiektywnego rankingu wszystkich wypowiedzi.

## Czasy słów i obiekcje

Fireflies dostarcza w tej integracji granice wypowiedzi. Możesz dołączyć plik JSON z chronologiczną listą słów z oryginalnego nagrania. Czas w milisekundach liczymy od początku całego spotkania.

```json
[
  {"text":"Proponuję","startMs":1000,"endMs":1540},
  {"text":"test","startMs":1600,"endMs":1990}
]
```

Dopasowanie wymaga zgodności tekstu całej wypowiedzi po normalizacji. Brak dopasowania wszystkich wypowiedzi zatrzymuje import. Pojedyncze słowo musi mieć jedno dopasowanie w odległości do 650 ms od obserwacji. Znaczniki samego modelu są przybliżone. Aplikacja samodzielnie nie wyznacza granic wszystkich głosek.

Tempo po obiekcji jest porównywane z innymi wypowiedziami w tym samym nagraniu. Wymaga przynajmniej jednej mierzalnej odpowiedzi na zastrzeżenie i dwóch innych wypowiedzi. Wykrywanie zastrzeżeń opiera się na zwrotach PL i EN. Wynik nie dowodzi związku przyczynowego i nie określa stanu emocjonalnego. Historia 90 dni korzysta z dat wygenerowania raportów, usuwa powtórzenia spotkań i oddziela profile, języki oraz tryby.

## Warsztat i ocena przez trenerów

W treningu wybierz negocjacje, eskalację, zarząd lub ćwiczenie angielskie. Nagraj A i B po 20–40 s, powtarzając tę samą odpowiedź w podobnych warunkach. Porównanie lokalne działa bez opłaty. Do porównania w Astrze użyj dwóch nowych prób z mikrofonu. Wymaga to osobnej zgody przy wysyłce. W ciągu 15 minut możesz przesłać parę, otrzymać wskazówki i przejść do następnego pytania. To trening turowy z tekstową odpowiedzią. Przełączenie na kolejne pytanie rozpoczyna nową parę.

W sekcji „Zużycie API i portfel” użyj procedury FF-267. Do podsumowania kalibracji potrzeba co najmniej 20 pełnych ocen głosu AI i dwóch trenerów oraz sprawdzenia mówcy i dowodów audio przez obu oceniających. Wynik pokazuje błąd i kierunek różnicy. Nie koryguje automatycznie kolejnych ocen.

## Kontrola techniczna

- 123/123 testy Coach w Node.js. Nowe przypadki obejmują m.in. podział 41 minut PCM, połączenie odwróconych wierszy Batch, brakujący wynik, budżet, zgodę na A/B, powtarzające się spotkania i blokadę obcego głosu.
- Edge z lokalnym serwerem przeszedł test 11 widoków, 6 przycisków Stream Deck, 49 akcji oraz 10 przycisków kalendarza. Wcześniej wystąpiły okresowe przekroczenia czasu przy otwieraniu strony.
- Sprawdzenia kodowania PowerShell, pochodzenia źródeł, artefaktów i sekretów zakończyły się powodzeniem.
- Użyto sztucznych danych i symulacji odpowiedzi API. Bez zewnętrznych płatnych wywołań, prywatnych nagrań i ocen człowieka. Odbiór rzeczywistej mowy, poprawności oznaczeń słów i oceny zgodności z trenerami pozostaje otwarty.

Dokumentacja wejścia audio — [OpenAI Audio understanding](https://developers.openai.com/api/docs/guides/audio-understanding).
