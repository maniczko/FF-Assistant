# FF Assistant — odbiór odczytu i sugestii

## Zakres zmian

| Zakres | Dostępne w kodzie | Pozostaje do potwierdzenia lub rozbudowy |
|---|---|---|
| ST-31–35 | Wspólny obserwator, walidacja źródła, dobór metody dla krótkiej odpowiedzi i tłumaczenia, pomiar czasu | Wspólna funkcja readTranscript dla odczytów ręcznych i sugestii. Pozostaje porównanie metod na stanowisku |
| ST-36–40 | Okno w RAM do 900 sekund, 1200 wpisów i 60 tys. znaków, korekta końcówki, adaptacyjne próbkowanie | Historia służy walidacji. Do modelu trafia tylko zatwierdzony zakres. Sprawdzić przewijanie źródła na długiej sesji |
| ST-41–45 | Tryb 2 s ograniczony do pasywnego odczytu. Brak automatycznego otwierania panelu w tym trybie | Fokus, schowek, miganie, dwa monitory i KVM na sprzęcie |
| ST-46–50 | Limit czasu procesu, rosnący odstęp po awarii, pauza po pięciu niedostępnych próbkach, kontrola źródła | Sprawdzić na sprzęcie wersję procesu w kluczu źródła, cichy start po uśpieniu i odzyskanie po awarii czytnika z potwierdzonym ID spotkania |
| ST-51–55 | Statystyki ostatnich 100 prób ręcznych, testy regresji, 1000 syntetycznych aktualizacji historii i 1000 cykli sugestii | Próba 1000 rzeczywistych odczytów i 12 h pracy na Windows |
| AS-01–05 | Cicha pierwsza próbka, klasyfikacja wypowiedzi i mówcy, korekta po dwóch zgodnych wierszach | Ocenić urwane zdania i błędne etykiety osób |
| AS-06–10 | Dotychczasowe reguły PL, EN, FR oraz kategorie profilu | Pomiar trafności na oznaczonym zbiorze rozmów |
| AS-11–15 | Priorytet bezpośredniego pytania, ryzyk i sprzeczności w trybie 2 s, limity, filtrowanie własnych wypowiedzi | Własna wypowiedź po pytaniu jest heurystyką. Krótkie potwierdzenie może wygasić przydatną sugestię |
| AS-16–20 | Zachowane wiązanie spotkania, klienta i lokalnego indeksu Notion, instrukcja doprecyzowania sprzeczności | Odbiór z dwoma klientami, pomiar jakości wyszukiwania i ocena priorytetów na podstawie skrótów tematów z ostatnich 10 minut |
| AS-21–25 | Krótka pierwsza wypowiedź w instrukcji, wycofanie karty, ocena ostatniej sugestii raz w sesji na kartę | Ocena przydatności na spotkaniach, pomiar czasu do pierwszego zdania |

## Próba na Windows

1. Uruchom testową wersję z tej gałęzi w profilu Desktop. Użyj fikcyjnego spotkania i wybierz w menu sugestii interwał 2 s (pasywny) oraz Rozpocznij lokalnie. Odczyt wymaga dostępnego obserwatora. Profil techniczny P0 wyłącza sugestie.
2. Zanotuj wersję Fireflies, stan panelu, aktywne okno i zawartość testowego schowka. Poczekaj na pierwszą próbkę. Nie powinna wygenerować karty.
3. Poproś drugą osobę o pytanie, potem o powtórzenie i korektę. Sprawdź brak duplikatu. Oceń nową kartę, ponów ocenę, sprawdź pojedynczy głos w statystykach.
4. Odpowiedz na pytanie. Zweryfikuj wycofanie sugestii i zachowanie wyniku ręcznego. Po minucie ciszy wznów rozmowę. Sprawdź zmianę spotkania i zatrzymanie odczytu bez wysyłki.
5. Powtórz z panelem i pastylką, podczas pisania, po zmianie monitora, KVM, uśpieniu i restarcie. Zanotuj liczbę ingerencji w fokus, schowek i okna. Każde pomieszanie sesji lub niezamierzona wysyłka blokuje wydanie.
6. Zmierz osobno odczyt ręczny i sugestie. Statystyki podają medianę i P95 udanych odczytów ręcznych. Interwał 2 s nie jest gwarancją czasu odpowiedzi. Do raportu wpisuj wyłącznie wyniki zbiorcze.
7. Wycofanie próby wymaga zatrzymania sugestii i przywrócenia poprzedniego interwału. Płatne tryby wymagają osobnej zgody.
