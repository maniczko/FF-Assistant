# Voice Coach · od nagrania do kolejnej próby

Nowe funkcje dotyczą kolejnych analiz. Zapisane wcześniej raporty zachowują poprzednie wyniki.

## Odbiór w aplikacji

1. W bibliotece nagrań wybierz profil, spotkanie z nagraniem z Fireflies i własnego mówcę. Wybierz polski lub angielski oraz „Wymagaj audio”. Przy pliku lokalnym dodaj transkrypcję z mówcami i czasami.
2. Rozwiń „Dodatkowy odsłuch i czasy słów”. Włącz pogłębioną analizę, jeśli chcesz powtórzyć do dwóch fragmentów. Sprawdź prognozę kosztu. Analiza preferuje m.in. odpowiedzi na obiekcje, wypowiedzi wybrane do przeformułowania i zmiany w sposobie mówienia.
3. Po analizie sprawdź zakres odsłuchu w module głosu. Potwierdzenie tokenów oznacza rozliczenie audio przez API. Trafność konkretnej uwagi sprawdź przez odsłuch fragmentu. Dwie zgodne odpowiedzi tego samego modelu nadal mogą być błędne.
4. Na pulpicie sprawdź „Plan na jutro”. Dla materiału z potwierdzonym użyciem audio i konkretnymi uwagami pojawi się do trzech ćwiczeń po pięć minut. Przećwicz jedno od razu albo wróć następnego dnia do kart treningowych. Identyczne karty zachowują swój harmonogram powtórek.
5. Przy kolejnym raporcie dla innego spotkania aplikacja sprawdza poprzednią analizę tego samego profilu, języka i trybu według daty utworzenia raportu. Przy braku porównywalnego pomiaru nie przypisuje poprawy. Skale AI opisują próbkę jako całość. Zmiana mikrofonu, tematu albo długości wypowiedzi może wpływać na wynik.

## Skąd pochodzi czas słowa

- Można zaimportować plik JSON z czasami w milisekundach od początku oryginalnego nagrania. Plik ma pierwszeństwo.
- Opcjonalny pomiar Azure Speech wymaga osobnego zaznaczenia zgody. Działa w analizie łączącej dźwięk i tekst dla kwalifikujących się fragmentów pojedynczego mówcy. Wymaga zmiennych środowiskowych AZURE_SPEECH_KEY oraz AZURE_SPEECH_REGION i ponownego uruchomienia aplikacji. Koszt Azure jest poza budżetem OpenAI. Maksymalnie dwa fragmenty po 30 sekund wraz z tekstem mogą trafić do tej usługi na analizę. W polskim raporcie głoski są oznaczane pozycją, w angielskim mogą zawierać symbol IPA. Niski wynik oznacza materiał do sprawdzenia.
- Astra może oszacować granice słów dla maksymalnie trzech wybranych wypowiedzi w części nagrania, łącznie do 42 słów w analizie podstawowej lub 30 w powtórce. Aplikacja sprawdza kolejność, kompletność tekstu, granice i obecność sygnału mowy. Odrzuca rozbieżności większe niż 350 ms między poprawnymi próbami dopasowania. Przybliżenia Astry nie zasilają wskaźnika czasu do rekomendacji. Bez dopasowania pozostaje odsłuch frazy.
- Samo wystąpienie trudnej grupy głosek może skierować uwagę na fragment. Hipoteza o konkretnej zamianie dźwięków wymaga zgodności dwóch odsłuchów. To nie jest diagnoza.

## Co pozostaje do sprawdzenia

Testy automatyczne korzystają z lokalnych próbek technicznych i symulowanych odpowiedzi API. Ocena skuteczności wymaga niezależnego porównania z trenerami na dopuszczonych nagraniach polskich i angielskich. Kryteria i ograniczenia opisuje [status audytu](COACH-AUDIT-STATUS.md).
