# Pakiet A – próby niezawodności

Wydanie testowe. Uruchom RUN-DESKTOP-ACCEPTANCE.cmd. W menu sugestii znajdziesz statystyki, reset pasywnego czytnika i eksport. Reset nie otwiera okna Fireflies i nie wysyła zapytania. Po utracie sesji sprawdź źródło przed kolejnym poleceniem. Odblokowanie Windows wymaga świadomego wznowienia.

Raporty w %LOCALAPPDATA%\FfAssistant-P0\Reliability obejmują siedem dni UTC. Liczniki dotyczą zdarzeń operacji, nie kosztów. Czas pierwszego tekstu liczony od hint.started nie obejmuje pobierania transkrypcji. Monitor RAM dotyczy procesu Node. W teście 12 h liczona jest suma czytnika PowerShell i procesu testowego.

## Odbiór

1. Użyj wyłącznie nagrania testowego. Uruchom RUN-P0-SOAK.cmd. Zarezerwuj 12 godzin i 1000 prób. Raport P0-soak-*.json pozostaje lokalnie. Podczas zmiany fokusu lub schowka test przerywa pomiar, ponieważ nie umie ustalić źródła zmiany.
2. Osobno wykonaj kontrolowane próby uśpienia, blokady, KVM, USB i zmiany spotkania. Test długotrwały bez przerw nie zastępuje tych prób. Sprawdź każdy widoczny skutek w Teams i podczas wpisywania tekstu. Nie zapisuj rozmowy w raporcie.
3. Uruchom node scripts/reliability-gate.mjs raport.json odbior.json. Brak dowodu blokuje wydanie. Drugi plik jest deklaracją testera, nie jest automatycznie uwierzytelniany. Wypełnij pola z faktycznych pomiarów. Pole regression wymaga również pełnego testu GUI.

```json
{"regression":false,"simulatedFailures":0,"commands":0,"duplicates":null,"focusVerified":false,"clipboardVerified":false,"freezes":null,"restarts":null,"crossMeeting":null,"staleSends":null,"faults":0,"recovered":0,"recoveryP95Ms":null,"hangDetectedMs":null,"kvm":false,"sleep":false,"lock":false,"usb":false}
```

## Zakres odbioru

- A-01 **Monitor stanu komponentów**. Osobne sygnały procesu i UI wygasają po 75 s, czytnika, API i Notion po 5 min. Stan usług pochodzi z ostatniej operacji, bez dodatkowych połączeń.
- A-02 **Heartbeat procesów**. Wykryć brak odpowiedzi do 5 s. Sygnał 1,5 s i ostrzeżenie po 4 s przy responsywnym UI. Zakończenie po 16 s.
- A-03 **Klasyfikacja błędów**. Przypisać kod i zalecenie do każdej klasy. Rozszerzenie FF-305. Testy syntetyczne 31 kodów.
- A-04 **Kontrola przed odczytem**. Brak ponowień bez aktywnego źródła. Walidacja istniejącego czytnika i warunek ponowienia.
- A-05 **Historia incydentów**. Maksymalnie 200 wpisów bez treści rozmów. Test retencji, filtrowanie kodów oraz czas UTC.
- A-06 **Audyt ścieżek pobierania**. Wspólna kontrola anulowania po odczycie ręcznym, pasywnym i ze schowka. Schowek respektuje mniejszy limit polecenia i zachowuje pułap 3000 znaków.
- A-07 **Wybór metody odczytu**. Uwzględnić skuteczność, jakość i czas. Po sześciu próbach z minimum pięcioma brakami i średnią ponad 250 ms pomijaj pasywną metodę na 10 s tylko w trybie ręcznym.
- A-08 **Ponawianie odczytu**. Ponowić tylko bezpieczny błąd przejściowy. Jedno ponowienie po 100 ms przed identyfikacją i ingerencją w UI.
- A-09 **Walidacja treści**. Odrzucić niepoprawne wiersze i etykiety UI. Istniejąca walidacja źródła, mówcy i czasu.
- A-10 **Świeżość danych**. Nie używać przeterminowanego bufora. Testy TTL i korekty transkrypcji.
- A-11 **Restart czytnika**. Po awarii kolejna operacja ma działać. Test awarii przed obserwacją i przywrócenia okna.
- A-12 **Restart procesu Node**. Odbudować proces bez ponowienia zapytań. Restart tylko dla bezczynnej sesji Desktop. Weryfikacja na Windows w toku.
- A-13 **Odbudowa połączenia Fireflies**. Po zmianie okna potwierdzić źródło. Istniejące ponowne wykrywanie, niepewne źródło wstrzymuje operacje.
- A-14 **Czasowe wyłączanie niesprawnej metody**. Wstrzymać powtarzające się błędy. 3 awarie czytnika, 15 s przerwy, test resetu.
- A-15 **Odzyskanie sesji**. Zapobiec przejęciu historii innego spotkania. Test tożsamości powierzchni i jawnego identyfikatora.
- A-16 **Stan okna Fireflies**. Zachować stan sprzed operacji. Istniejący dziennik stanu, odbiór sprzętowy potrzebny.
- A-17 **Odtworzenie panelu**. Przywrócić stan po sukcesie, błędzie i anulowaniu. Testy protokołu przywracania.
- A-18 **Responsywność pastylki**. IsHungAppWindow przed analizą kontrolek. Blokada aktywnego odczytu w czasie oczekiwania po wykryciu zawieszenia. Potrzebny test rzeczywistej pastylki.
- A-19 **Ochrona schowka**. Nie nadpisać nowszej zawartości. Próba FF-304 wykrywa zmianę numeru sekwencji.
- A-20 **Ochrona fokusu**. Nie zmieniać aktywnego okna. Pomiar przed i po odczycie. Potrzebny test podczas pisania.
- A-21 **Uśpienie**. Po wybudzeniu sprawdzić źródło i procesy. Istniejąca obsługa PowerModeChanged i reset próbki.
- A-22 **Blokada Windows**. Wstrzymać automatyczne wysyłki. Istniejący SessionSwitch i jawne wznowienie.
- A-23 **Zmiana monitorów**. Widżet pozostaje widoczny po zmianie DPI. Obsługa DisplaySettingsChanged i ograniczenie pozycji okna.
- A-24 **KVM i USB**. Sprawdzić skróty po zmianie urządzeń. Ponowna rejestracja po zmianie wyświetlacza albo listy urządzeń wejściowych (kontrola co 3 s). Potrzebny test samego USB i KVM.
- A-25 **Zmiana wersji Fireflies**. Wykryć zmianę struktury UI. Wersja w kluczu źródła i wykrywanie serii błędów układu.
- A-26 **Monitoring RAM**. Rejestrować pamięć procesów. Node co 30 s, proces czytnika w próbie FF-304. UI zbiera do 1440 próbek pamięci i uchwytów własnego procesu oraz czytników co 30 s.
- A-27 **Wykrywanie wycieków**. Alarm przy utrzymującym się wzroście pamięci. Mediany po rozgrzaniu i próg 15%. Diagnostyka pokazuje ostrzeżenie przy wzroście liczby uchwytów o ponad 50%.
- A-28 **Zwalnianie zasobów**. Po Stop brak wiszących operacji. Testy cyklu życia i zamykania procesów.
- A-29 **Limity buforów**. Limity ramki czytnika 650 tys. znaków, pasywnej 500 tys., kolejki Notion 16, statystyk poleceń 128 i przypomnień 512. Potrzebna próba 12 h.
- A-30 **Raport długotrwały**. Analiza trendu RAM i jakości odczytów. Rozszerzony raport FF-304, brak próby 12 h.
- A-31 **Pomiar przerw odpowiedzi**. Mierzyć czas między porcjami i opóźnienie UI. Rozbudowa FF-305 o największą przerwę sesji i P95.
- A-32 **Limity czasowe API**. Rozdzielić połączenie, pierwszy tekst i bezczynność. Limit nawiązania połączenia 8 s, osobny limit pierwszego tekstu, adaptacyjny limit kolejnych porcji. Zdarzenia podtrzymujące nie przedłużają oczekiwania.
- A-33 **Niepełna odpowiedź**. Zachować część tekstu po błędzie sieci. Tylko zgodny identyfikator zadania i błędy ai_timeout lub ai_unavailable.
- A-34 **Bezpieczne ponowienie płatnego żądania**. Nie obciążyć użytkownika dwukrotnie. Brak kolejnego POST po zerwaniu połączenia przed nagłówkami. Test z symulacją ECONNRESET.
- A-35 **Praca ograniczona**. Zachować funkcje lokalne podczas niedostępności usług. Istniejący tryb lokalny oraz klasyfikacja ai_rate_limited i ai_unavailable.
- A-36 **Stan operacji**. Monitor śledzi przygotowanie, odczyt, akceptację i generowanie. Odrzuca spóźnione zdarzenia z innym identyfikatorem operacji lub generowania.
- A-37 **Eliminacja podwójnego kliknięcia**. Jedno polecenie to jedno żądanie. Blokady równoczesnych żądań. Potrzebny test Stream Deck.
- A-38 **Priorytet ręczny**. Nie blokować użytkownika przez automatykę. Testy yieldToManual.
- A-39 **Anulowanie nieaktualnego wyniku**. Starszy wynik nie nadpisuje nowszego. Testy sygnału anulowania, źródła i wycofywania.
- A-40 **Czyszczenie stanu**. 100 kolejnych poleceń bez blokady. Test 100 odpowiedzi i 10 anulowanych prób na symulatorze.
- A-41 **Panel diagnostyczny**. Jeden widok kondycji komponentów. Menu Statystyki odczytu i diagnostyka. Brak wszystkich sond.
- A-42 **Statystyki 7 dni**. Pokazać liczniki sesji i 7 dni. Agregaty dzienne UTC i raport lokalny.
- A-43 **Historia awarii**. Czas, powód i wynik odzyskania z filtrem. 5 ostatnich błędów w UI, 200 w raporcie HTML z filtrem po kodzie i dacie.
- A-44 **Napraw czytnik**. Bezpieczna naprawa bez restartowania Fireflies. Reset czytnika pasywnego i blokady metody przy bezczynności.
- A-45 **Eksport diagnostyki**. Lokalny JSON i HTML bez prywatnych danych. Test listy dozwolonych pól i odrzucenia danych prywatnych.
- A-46 **Symulator awarii**. Minimum 30 scenariuszy. 31 symulowanych komunikatów błędów i osobny test awarii czytnika. Brak pełnej symulacji sprzętowej.
- A-47 **1000 rzeczywistych odczytów**. Co najmniej 999 poprawnych prób. Blokada FF-304. Brak potwierdzonego nagrania testowego.
- A-48 **100 kolejnych odpowiedzi**. Zero blokad i duplikatów. 100 syntetycznych odpowiedzi, zmiany komend i 10 anulowań.
- A-49 **Test 12 godzin**. Brak restartów i zawieszeń. Blokada FF-304. Test zegara symulowanego nie jest odbiorem.
- A-50 **Bramka wydania**. Raport PASS lub FAIL z brakami dowodów. Wydanie testowe. Odbiór rzeczywistych odczytów i sprzętu jest otwarty.
