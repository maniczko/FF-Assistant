# FF-178 — sugestie podczas spotkania

Wersja eksperymentalna, V1.2. Tryb uruchamia się osobno dla każdego spotkania w głównym oknie WPF Desktop. Przed startem zamknij inne kopie FF Assistant, które korzystają z tego samego panelu Fireflies lub skrótów.

## Próba bez nagrania

Uruchom `RUN-DESKTOP-P0-OFFLINE.cmd`, rozpocznij sesję Desktop Demo, wybierz **Sugestie**, zaznacz kategorie i odstęp (30, 60 lub 180 s), następnie **Rozpocznij lokalnie**. Pierwszy odczyt zapamiętuje punkt startowy. W następnym cyklu przykładowa nowa wypowiedź powinna wywołać jedną kartę. Zamknięcie karty pozostawia obserwację aktywną. Przyciski Pauza, Wznów i Stop są dostępne na karcie oraz w menu Sugestie. Pauza usuwa poprzednią podpowiedź. Pierwszy odczyt po wznowieniu pomija wypowiedzi z przerwy. W menu można również wyciszyć ostatnią kategorię.

## Pilotaż Windows

1. Użyj osobnego nagrania testowego i syntetycznej rozmowy. Uruchom `RUN-DESKTOP-ACCEPTANCE.cmd` z tej wersji, potem uruchom sesję Desktop. Launcher korzysta z konfiguracji i limitów aktualnego profilu odbiorowego. W trybie lokalnym klasyfikator sugestii nie wywołuje modelu. Standardowy host Desktop Live nadal wymaga konfiguracji OpenAI i wykonuje własny prewarm.
2. Zacznij od trybu lokalnego 60 s. Sprawdź start z rozwiniętej i zwiniętej pastylki. Po ustaleniu punktu startowego dodaj syntetyczne ustalenie terminu. Oceń kartę oraz wygląd pastylki przed ruchem myszy, następnie sprawdź jej responsywność. Sprawdź fokus i schowek w innej aplikacji. Przerwij próbę, jeśli automatyczny odczyt przeszkadza w rozmowie.
3. Przez 5 cykli pozostaw treść bez zmian. Sprawdź 10 parafraz tego samego ustalenia i jedną zmianę daty. Podczas odczytu wywołaj ręczne Ctrl+Alt+7. Podczas generowania odpowiedzi wybierz Stop. W obu przypadkach sprawdź pochodzenie wyświetlanej karty i brak spóźnionego wyniku.
4. Osobno wybierz płatny tryb i potwierdź jego zgodę. Dla Notion wcześniej zsynchronizuj indeks i przypnij klienta. Dopasowanie treści do klienta musi zgadzać się z przypięciem. Sprawdź źródła i daty w pełnym wyniku. Spróbuj niejednoznacznego klienta, odmowy dostępu, zmiany spotkania i blokady Windows.
5. Zapisz SHA, wersję Fireflies, stan początkowy panelu, liczbę prób, wyniki, ocenę operatora i opóźnienie. Raport ma zawierać wyłącznie metadane. Odbiór wymaga porównania obu stanów panelu i oceny przydatności w rzeczywistych warunkach przez użytkownika.

## Decyzje robocze i ograniczenia

- Rozpoznawanie nowych wypowiedzi wymaga wspólnej końcówki kolejnych odczytów. Utrata ciągłości, zmiana identyfikatora źródła lub niepewne przywrócenie kończy sesję. To może wymagać ponownego startu także na długim spotkaniu. Przy braku jawnego identyfikatora nagrania mechanizm opiera się na identyfikatorze powierzchni i pokrywających się wypowiedziach.
- Lokalna klasyfikacja korzysta z reguł PL/EN/FR i przygotowanych pytań. Może przeoczyć wypowiedź lub podpowiedzieć zbyt ogólnie. Wyciszenie działa na kategorię do końca sesji. Porównanie używa kategorii, liczb i skrótów charakterystycznych słów, z ograniczonym ujednoliceniem nazw miesięcy. Powtarzające się podobne wypowiedzi przedłużają okres wyciszenia o 10 minut. Jest to heurystyka, która może zarówno przeoczyć parafrazę, jak i uznać różne tematy za podobne. W jednym cyklu wybierana jest ostatnia pasująca wypowiedź, która nie jest wyciszona ani podobna do niedawnej sugestii. Limit 3 kart / 10 min i okres ważności 120 s wymagają oceny użytkownika.
- Obie ścieżki płatne korzystają z tego samego licznika kosztów co ręczne żądania. Opcjonalny limit `limits.maxEstimatedCostPerMonthUsd` dotyczy miesiąca UTC i wspólnego pliku rozliczeń. W profilu eksperymentalnym przyjęto 5 USD bez przeliczenia na PLN. Przy migracji bez historii miesięcznej stary koszt wszystkich spotkań stanowi konserwatywny punkt startowy, aż do zmiany miesiąca. Po anulowaniu rezerwacja bez danych usage nadal obciąża limit. Nazwy klientów, transkrypcje i treści sugestii nie należą do danych rozliczeń.
- Profil odbiorowy zawiera robocze ceny i termin ich ważności. Po wygaśnięciu wymaga weryfikacji cennika. Wyniki z atrapą API pozwalają ocenić przepływ. Jakość, opóźnienie i faktyczny koszt wybranego modelu wymagają oddzielnych prób.
- Włączenie automatyki nie wymaga Fireflies Realtime ani bota. Zgoda dotyczy bieżącej sesji. Ręczne polecenie rozpoczęte w trakcie automatycznego odczytu wstrzymuje automat do wznowienia.

Testy lokalne: `node --test integration/tests/auto-suggestions.test.mjs` oraz w Windows PowerShell 5.1 STA `ci/test-auto-suggestions.ps1`. W Notion status odbioru pozostaje otwarty do przedstawienia dowodów z Windows i Fireflies.
