# Gotowość produkcyjna UI/UX: FF Assistant na tle Fireflies

Data: 2026-12-18 · Wersja: `main` @ 8fc142c (po #44 i #45) · Tryb: Demo (offline) · Ekran 1920×1080 przy skalowaniu 150% (144 DPI), czyli 1280×720 DIP.
Zrzuty: [`docs/qa/production-readiness/`](production-readiness/). Skrypt: [`capture-readiness.ps1`](production-readiness/capture-readiness.ps1).

Zrzuty zrobiono przy szerokościach 1120 i 780 DIP, z oknem przypiętym na wierzchu (`TopMost`). Na `21` zamaskowano klucz API, na `22` ścieżki z nazwą użytkownika, a na `07` i `08` tło za kartą.

> **Korekta (2026-12-18).** Pierwsza wersja raportu podawała ekran 96 DPI i ocenę 4,8. Ekran ma skalowanie 150%, a aplikacja go nie obsługuje, więc tekst jest rozmyty (nowe R1-10). „Długa karta wyższa niż ekran” (R1-5, P1-7) okazała się fałszywym alarmem: wysokość karty w pikselach fizycznych porównano z wysokością ekranu w DIP. Ocena po korekcie: 4,7.

## Werdykt

**4,7 / 10 · nie gotowe do produkcji.**

FF Assistant nie jest na poziomie Fireflies. Ekran „Asystent”, karta podpowiedzi i okna dialogowe są już blisko produktu premium. Całość dalej wygląda jak kilka sklejonych narzędzi:
- jasna powłoka;
- ciemne moduły WPF;
- strony web (Kalendarz, Coach).

Trzy z pięciu problemów P0 z poprzedniego audytu dalej są widoczne na pierwszym kliknięciu w zakładkę. Czwarty (P0-3) ma teraz zmierzony kontrast 1,02:1.

Ocena 4,7 nie oznacza, że jest gorzej niż w audycie z 5/10. Tamten raport używał 11 równych kryteriów. Ta ocena ma wagi, a 15% przypada na layout, gdzie zostały wszystkie P0 oprócz ikony. Szybkie poprawki z #45 podniosły copy, detale i kontrast. Nie dotknęły układu osadzonych widoków.

| # | Kryterium | Waga | Ocena | Najważniejszy dowód | Fireflies (punkt odniesienia) |
|---|---|:-:|:-:|---|---|
| 1 | Spójność systemu wizualnego | 20% | 4 | 3 systemy wizualne obok siebie (`03` vs `10`/`15` vs `14`/`16`). WPF: 232 kolory, 34 style przycisków, 16 rozmiarów fontu. Ciemny motyw ma tylko Coach (`16-view-coach-dark`), a powłoka nie ma go wcale. | Jeden system komponentów w całej aplikacji web, z jasnym i ciemnym motywem. **Gorzej.** |
| 2 | Layout i responsywność | 15% | 3 | Ucięte: Polecenia (`10`: „+ Z sz…”, „Nagraj skró…”), Wiedza przy 780 (`11-780`: „Wiedza Notion (”, status złamany na 6 linii). Licznik „166/12000” wchodzi na etykietę (`10-780`). Nagłówek Produktywności niewidoczny (`15`). Kalendarz zasłania stopkę i ucina niedzielę (`14`). Przyciski w oknie Budżet nachodzą na siebie (`22`). Boczna nawigacja przewija się razem z treścią (`05`). | Stały panel boczny, treść w jednej kolumnie, która się zawija, brak ucinania. **Wyraźnie gorzej.** |
| 3 | Typografia i copy | 15% | 6 | Polskie znaki i polskie etykiety Coach (`16`), brak żargonu w widocznych miejscach (`13`, `11`). Zostały: „UWAGA:” wersalikami i pełne ścieżki w Budżecie (`22`), „Allowlista”, „Do odp.”, stopka „kliknij Wyślij” przy przycisku „Zatwierdź test” (`05`), w zasobniku „Wyślij podpowiedź (Ctrl+Alt+7)”, choć kafelek Ctrl+Alt+7 to „Odpowiedz krótko” (`23` vs `03`). | Krótkie, spójne etykiety, jeden słownik pojęć. **Gorzej, ale blisko.** |
| 4 | Stany i feedback | 15% | 5 | Nowe: pigułka „Wstrzymano” (`06`) i „· bez dźwięku” (`06b`). Problemy: <br>• Gdy podgląd czeka na zatwierdzenie użytkownika, pigułka pokazuje „Przetwarzam…” (`06b`). <br>• Kropka w stopce jest zawsze fioletowa, także przy pauzie (`06`). <br>• Stopka zostawia nieaktualny komunikat „Dźwięk włączony.” na innych widokach (`10`–`16`). <br>Stanów błędu API nie da się sprawdzić w Demo. | Wyraźne stany nagrywania, przetwarzania i gotowości notatek. **Gorzej.** |
| 5 | Nawigacja i architektura | 10% | 5 | Polecenia i Ustawienia mają tę samą ikonę `sliders` (`WpfNotification.ps1:3198`, `:3202`). Kalendarz ma własne „▶ ⚙ Ustawienia” (`14`). Zasobnik ma 17 pozycji (`23`). Przy 780 nawigacja przechodzi do dwóch rzędów (`02-780`). | Jeden panel boczny i jedno miejsce ustawień. **Gorzej.** |
| 6 | Dostępność | 10% | 5 | Kontrast w normie: przyciski 6,09 i 5,80; tekst pomocniczy 4,77–5,20; pigułki 4,92 i 6,43. Wyjątek: tytuł Produktywności ma **1,02:1** (`#F4F5FA` na `#F7F7FA`). Plusy: `AutomationProperties` i `LiveSetting` w stopce, widoczne skróty klawiszowe. Minus: proces PowerShell nie obsługuje skalowania DPI, więc przy 150% (typowy laptop 1920×1080) Windows rozciąga obraz i cały tekst jest rozmyty (R1-10). | Przeglądarka renderuje tekst ostro przy każdym skalowaniu. **Gorzej: rozmyty tekst przy 150% i P0-3.** |
| 7 | Detale premium | 10% | 5 | Plusy: ikona marki w każdym oknie (`20`–`22`), cienki pasek przewijania w powłoce (`03`), ciemniejszy akcent (`21`). Minusy: zero animacji w WPF (`Duration` = 0 wystąpień), emoji ☀/🌙 i glify Unicode zamiast ikon w Coach (`16`), nachodzące przyciski (`22`). | Płynne przejścia, spójne ikony SVG. **Gorzej.** |
| 8 | Wydajność odczuwalna | 5% | 6 | Rejestracja do pierwszego widoku: 3590 ms. Test CI `time_to_ui_ms` (limit 5000 ms) daje na `main` 3,5–3,8 s, raz 6,3 s. Przełączenie widoku: 39–254 ms, ale Polecenia 447 ms i Wiedza 474 ms. Karta podpowiedzi: 98 ms. | Aplikacja web z ładowaniem asynchronicznym; czasów nie mierzono. **Nie zweryfikowano.** |
| | **Średnia ważona** | 100% | **4,7** | | |

Porównanie z Fireflies opiera się na publicznie znanym wyglądzie i zachowaniu aplikacji webowej Fireflies.ai. W tej sesji nie zalogowano się do Fireflies ani go nie mierzono, więc kolumna „Fireflies” jest oceną jakościową, nie pomiarem.

## Status problemów z poprzedniego audytu

| # | Problem | Status | Dowód |
|---|---|---|---|
| P0-1 | Trzy systemy wizualne (jasna powłoka, ciemne moduły, web) | **nadal** | `03` vs `10`, `15`, `14` |
| P0-2 | Polecenia i Wiedza ucięte w powłoce | **nadal**, przy 780 gorzej | `10`, `10-780`, `11-780`; `Edytor-polecen.ps1:33` `MinWidth="860"`, `NotionKnowledgeWindow.ps1:193` `MinWidth="760"` |
| P0-3 | Zakryty nagłówek Produktywności | **nadal** (kontrast 1,02:1) | `15`, `15-780`; `WpfDialogs.ps1` `PrTitle` `Foreground="#F4F5FA"` na jasnym tle powłoki |
| P0-4 | Ikona PowerShella w oknach | **naprawione** | `20`, `21`, `22` |
| P0-5 | WebView zasłania stopkę | **nadal** | `14` (brak „Do zasobnika”, ucięta niedziela) |
| P1-1 | Brak polskich znaków | **naprawione** w widocznych miejscach | `13`, `05`, `15`. Statyczne napisy XAML są nadpisywane w kodzie; do sprawdzenia tytuł okna `WpfDialogs.ps1:1858` |
| P1-2 | Angielskie etykiety Coach | **naprawione** | `16` |
| P1-3 | Żargon | **częściowo**: zostały „Allowlista” i pełne ścieżki w Budżecie | `11-780`, `22` |
| P1-4 | Brak stanu pauzy | **częściowo**: pauza tak, ale „Przetwarzam…” przy czekaniu na zatwierdzenie | `06`, `06b` |
| P1-5 | Stopka z listą skrótów | **częściowo**: krótsza, kropka zawsze fioletowa | `03`, `06` |
| P1-6 | Przyciski Budżetu nachodzą na siebie | **nadal** | `22` |
| P1-7 | Długa karta wyższa niż ekran | **fałszywy alarm**: karta ma 580 DIP (870 px fizycznych), obszar roboczy 672 DIP (1008 px) | `08`; `MaxHeight` karty = min(580, obszar roboczy − 48) |
| P1-8 | Natywny pasek przewijania | **naprawione** w powłoce | `03` |
| P1-9 | Ta sama ikona dla Poleceń i Ustawień | **nadal** | `WpfNotification.ps1:3198`, `:3202` |
| P1-10 | Kalendarz: drugie Ustawienia | **częściowo**: komunikat poprawiony, „▶ ⚙ Ustawienia” zostało | `14` |
| P1-11 | Zasobnik: 17 pozycji, niezgodny Ctrl+Alt+7 | **nadal** | `23` |
| P1-12 | Kontrast przycisków w ciemnych oknach | **naprawione** (6,09:1) | `21` |
| P1-13 | Nawigacja kończy się w połowie wysokości | **nadal** | `12` |
| P1-14 | Nawigacja zawija się przy węższym oknie | **częściowo**: przy 780 są dwa równe rzędy | `02-780` |

## Problemy

### P0: blokują wydanie

| # | Problem | Dowód | Wpływ na użytkownika | Poprawka |
|---|---|---|---|---|
| R0-1 | Osadzone Polecenia i Wiedza mają `MinWidth` większy niż obszar treści | `10`, `10-780`, `11-780` | Ucięte przyciski („+ Z sz…”, „Nagraj skró…”), licznik nachodzi na etykietę, status rozbity na 6 linii. | `Edytor-polecen.ps1:31-33` i `NotionKnowledgeWindow.ps1:191-193`: w trybie osadzonym usunąć `MinWidth`. Poniżej 900 DIP jedna kolumna, `WrapPanel` dla paska akcji. |
| R0-2 | Nagłówek Produktywności ma jasny tekst na jasnym tle | `15`, kontrast 1,02:1 | Użytkownik nie wie, gdzie jest; czarny prostokąt pola klienta wygląda jak błąd renderowania. | `WpfDialogs.ps1` (widok Produktywność): ciemne tło całego widoku albo kolory tytułu z powłoki; pole klienta w osobnym wierszu. |
| R0-3 | WebView2 w Kalendarzu przykrywa stopkę i ucina tydzień | `14`, `14-780` | Brak „Do zasobnika”, ucięta niedziela, dwa paski przewijania. | `UnifiedEditorView.ps1` i `scripts/EmbeddedCalendar.ps1`: WebView tylko w wierszu treści, bez stopki. W `calendar.css` siatka `minmax(0,1fr)`, a poniżej 900 px widok „Lista”. **Zrobione w kroku 5.** Przyczyny z pomiaru: WebView miał 600 DIP wysokości przy 408 DIP widocznego obszaru, a strona miała 513 px szerokości przy siatce `min-width: 575px`. Teraz WebView zajmuje dokładnie widoczny obszar, a siatka mieści cały tydzień. Domyślny widok „Lista” włącza się poniżej 700 px, dopóki użytkownik sam nie wybierze widoku. Kalendarz nie ma już własnego nagłówka z „Ustawieniami”. |
| R0-4 | Trzy systemy wizualne | `03` vs `10`/`15` vs `14`/`16` | Wrażenie sklejonych aplikacji: główny powód, dla którego to „nie jest Fireflies”. | Tokeny z `UI-premium-audit.md` (sekcja „Tokeny”) w jednym `ResourceDictionary`. Moduły dziedziczą motyw powłoki, karta zostaje ciemnym overlayem. **Zrobione w kroku 6 (częściowo).** Polecenia, Wiedza, Produktywność i wszystkie okna dialogowe używają tylko palety powłoki (jasne tło, fiolet #6A3DE8, kolory statusów), jasnych stylów list i pasków przewijania oraz jasnego paska tytułu. Markdown i źródła Notion w oknach wyniku i podsumowania mają jasny wariant. Osadzony Coach zawsze jest jasny i nie ma własnego przełącznika motywu. Karta podpowiedzi zostaje ciemna. Pilnują tego `ui-shell-palette.test.mjs` (tylko kolory palety) i sprawdzenie kontrastu WCAG w `test-unified-editor-surface.ps1`. Zrzuty: `after-step-6/`. Do zrobienia: style przycisków są przekolorowane, ale nie scalone we wspólny `ResourceDictionary`; ciemny motyw dla całej aplikacji to osobne zadanie. |

### P1: wyraźnie obniżają jakość

| # | Problem | Dowód | Poprawka |
|---|---|---|---|
| R1-1 | Boczna nawigacja przewija się razem z treścią | `05` (pusty lewy panel) | Nawigacja poza `MainScroll`, w osobnej kolumnie siatki (`WpfNotification.ps1`, `MainScroll`). |
| R1-2 | „Przetwarzam…”, gdy aplikacja czeka na użytkownika | `06b` | W `$paintConnBadge` osobny stan „Czeka na zatwierdzenie” (podgląd gotowy) zamiast `Busy`. |
| R1-3 | Kropka w stopce zawsze fioletowa; nieaktualny komunikat „Dźwięk włączony.” | `06`, `10`–`16` | Kolor kropki z `ok`/`warn`/`bad`; komunikaty chwilowe znikają po 5 s albo przy zmianie widoku. |
| R1-4 | Przyciski w Budżecie nachodzą na siebie; pełne ścieżki i „UWAGA:” | `22` | `WrapPanel`, akcje drugorzędne w „Więcej”, ścieżki pod „Pokaż folder”, ostrzeżenie w kolorze `warn` bez wersalików. |
| R1-5 | ~~Długa karta wychodzi poza ekran~~ **wycofane** | `08` | Bez zmian: karta (580 DIP) mieści się w obszarze roboczym (672 DIP). Raport porównał 870 px fizycznych z 720 DIP. |
| R1-6 | Zasobnik: 17 pozycji i niezgodne etykiety | `23` | Najwyżej 7 pozycji; etykiety identyczne z kafelkami. |
| R1-7 | Ta sama ikona dla Poleceń i Ustawień; drugie Ustawienia w Kalendarzu | `WpfNotification.ps1:3198/3202`, `14` | Ustawienia: `gear`. Kalendarz kieruje do zakładki Ustawienia. |
| R1-8 | Boczna nawigacja kończy się w połowie wysokości | `12` | `VerticalAlignment=Stretch` dla kolumny nawigacji. |
| R1-9 | Wolne **pierwsze** otwarcie Poleceń i Wiedzy | `timings.json`: 447 i 474 ms | Pomiar po R0-1 (krok 4): widoki już są budowane raz i trzymane, kolejne przełączenia trwają 12–20 ms. Wolne jest tylko pierwsze otwarcie. Około 1 s z 1,3 s pierwszej budowy Poleceń to rozgrzewka PowerShella i WPF, która musi działać w wątku interfejsu. Budowa z wyprzedzeniem zamroziłaby okno po starcie i pokazałaby nieaktualny plik poleceń (edytor nie wczytuje go ponownie). Do zrobienia: odświeżanie edytora z dysku, potem budowa w tle. |
| R1-10 | Rozmyty tekst przy skalowaniu 125% i 150% | Wątek UI ma `DPI_AWARENESS_UNAWARE` (pomiar na ekranie 144 DPI). `SetThreadDpiAwarenessContext` w repo działa tylko chwilowo, przy odczycie okna Fireflies (`FirefliesUiaCommon.ps1`). | Obsługa DPI dla okien WPF przed utworzeniem pierwszego okna (`PerMonitorV2`) i test układu przy 150%. Docelowo host natywny z `docs/NATIVE-HOST-MSIX-PLAN.md` (`PerMonitorV2` w `app.manifest`). **Zrobione w kroku 8, z korektą diagnozy.** Pomiar na prawdziwej aplikacji (start przez `FirefliesGPT.ps1`, zrzuty `PrintWindow`) pokazał, że tekst nie był rozmyty: WPF sam przełączał proces na obsługę DPI. Robił to jednak w trakcie startu, gdy WinForms zapamiętało już 96 DPI, więc przy 150% główne okno otwierało się w rozmiarze dla 96 DPI (1060×690 px, około 707×460 DIP) i wpadało w ciasny układ z zakładkami u góry i uciętą treścią (`after-step-8/before-36`). Teraz `FirefliesGPT.ps1` i samodzielny edytor poleceń włączają obsługę DPI przed pierwszym oknem (`scripts/DpiAwareness.ps1`). Okno ma 1060×640 DIP i panel boczny (`after-37`); WebView2 dostaje `devicePixelRatio` 1,5. Wybrany tryb to system-aware, a nie PerMonitorV2: WinForms i WPF na .NET Framework uruchamiane przez `powershell.exe` nie przeskalują się same po przeniesieniu okna na monitor o innym skalowaniu. Na takim monitorze Windows skaluje obraz jak dotąd. `FF_DPI_AWARENESS=unaware` przywraca stare zachowanie. Test: `test-dpi-awareness.ps1`. Rozmiar okna odróżnia go od starego zachowania tylko na ekranie ze skalowaniem; na CI (100%) test pilnuje kolejności włączenia i trybu okien. |

### P2: detale

| # | Problem | Dowód | Poprawka |
|---|---|---|---|
| R2-1 | Brak animacji przejść | `Duration` = 0 w WPF | 120 ms hover i 200 ms pojawienie karty i widoku. **Zrobione w kroku 7.** Hover w WPF przechodzi płynnie w 120 ms: wspólna funkcja przy ładowaniu XAML dodaje warstwę hover, która się wyłania, zamiast natychmiastowej zmiany koloru. Strona, powrót do Asystenta i karta pojawiają się w 200 ms (karta także unosi się o 8 DIP). Widoki Coach wchodzą w 200 ms, hover na stronach trwa 120 ms. Przy wyłączonych animacjach w Windows (albo FF_REDUCED_MOTION=1) nic się nie rusza. Przy okazji przyciski w kolorze akcentu w dialogach, Wiedzy i Produktywności miały po kroku 6 szary hover z białym tekstem (1,5:1); teraz hover zmienia tylko obramowanie, jak w głównym oknie. Testy: `test-ui-motion.ps1`, `test-coach-web-buttons.mjs`. |
| R2-2 | Emoji ☀/🌙 i glify Unicode w Coach | `16`, `16-dark` | Te same ikony SVG co w WPF. **Zrobione w kroku 7.** Coach rysuje ikony z `icons.mjs`, generowanego z tabeli ikon WPF (12 nowych ikon dodanych do obu: m.in. słońce, księżyc, mikrofon, zegar, pauza, nagrywanie). Nawigacja, przełącznik motywu, link powrotu i przyciski odtwarzania/nagrywania nie mają już emoji ani glifów. Zgodność obu zestawów pilnuje `ui-icons.test.mjs`. Zrzuty: `after-step-7/`. |
| R2-3 | „Do odp.”, ucięty placeholder w karcie | `07` | „Dopytaj”, placeholder „Zapytaj… (Ctrl+Alt+Q)”. |
| R2-4 | Stopka mówi „kliknij Wyślij”, przycisk to „Zatwierdź test” | `05` | Ta sama nazwa akcji w obu miejscach. |
| R2-5 | „Allowlista” | `11-780` | „Wybrane źródła”. |
| R2-6 | Przy starcie widać najpierw stary, ciemny układ WinForms | Zgłoszenie z 2026-12-19. Okno pokazuje się, zanim zamontuje się widok WPF (timer 320 ms i wczytanie XAML). Pomiar z ekranu przy 150% na `main`: ciemny stary układ przez około 1,8 s. | **Zrobione w kroku 8.** Jasna zasłona w kolorze tła okna przykrywa stare kontrolki do chwili zamontowania widoku, a samo okno przełącza się na jasne tło, zanim kontrolki zostaną przeniesione. Gdy widok się nie montuje (szerokość poniżej 680 px), zasłona znika po próbie i zostaje stary interfejs. Po poprawce: 0 ciemnych klatek w 3 startach; przez ułamek sekundy widać jasne puste okno, potem od razu nowy układ. Test: `test-startup-cover.ps1` (sprawdza drzewo kontrolek, bo PrintWindow czeka na zajęty wątek UI i nie widzi tego etapu). |

## Co już jest premium

- **Ekran „Asystent”** (`03`, `06`): jedna główna akcja, pigułki stanu (także „Wstrzymano”), kafelki poleceń ze skrótami, czysta hierarchia.
- **Karta podpowiedzi** (`07`): renderowany Markdown, cytat źródła, „Skopiowano ✓”, nie kradnie fokusu.
- **Okna dialogowe** (`20`, `21`): ikona marki, polskie znaki, czytelny układ, kontrast przycisków 6,09:1.
- **Ustawienia** (`13`): karty, przełączniki, bez żargonu.
- **Coach** (`16`, `16-dark`): polska nawigacja, jasny i ciemny motyw.

## Plan dojścia do 8/10

Kolejność według stosunku wpływu do wysiłku.

| Krok | Zakres | Problemy | Wysiłek | Spodziewany efekt |
|:-:|---|---|:-:|---|
| 1 | Nagłówek Produktywności i stała nawigacja | R0-2, R1-1, R1-8 | S | Layout 3 → 4 |
| 2 | Stany pigułki i stopki | R1-2, R1-3 | S | Stany 5 → 7 |
| 3 | Budżet, zasobnik, ikony, copy | R1-4, R1-6, R1-7, R2-3 do R2-5 | S | Copy 6 → 8, nawigacja 5 → 7 |
| 4 | Osadzone Polecenia i Wiedza bez `MinWidth`, jedna kolumna poniżej 900 | R0-1, R1-9 | M | Layout 4 → 6 |
| 5 | Kalendarz w obszarze treści, widok „Lista” przy wąskim oknie | R0-3 | M | Layout 6 → 7 |
| 6 | Jeden motyw: tokeny w `ResourceDictionary`, moduły dziedziczą powłokę, 34 style przycisków zredukowane do 4–6 | R0-4 | L | Spójność 4 → 8 |
| 7 | Ruch i ikony: 120/200 ms przejść, SVG w Coach | R2-1, R2-2 | M | Detale 5 → 7 |
| 8 | Ostry tekst przy 125% i 150%: obsługa DPI w oknach WPF | R1-10 | M | Dostępność 5 → 7 |

Po krokach 1–5 średnia wyniesie około 6,5 (beta). Do 8 potrzebny jest krok 6: bez jednego motywu aplikacja nie będzie wyglądać jak jeden produkt.

## Zakres i ograniczenia

- **Przechwycono 30 kadrów**, w repo jest 28 przyciętych:
  - główne okno przy 1120 i 780 (bezczynne, połączone, podgląd, przewinięte, pauza, wyciszenie, po zatrzymaniu);
  - 7 zakładek przy obu szerokościach, Coach także w ciemnym motywie;
  - karta podpowiedzi (krótka i długa), 3 okna dialogowe, menu w zasobniku.
- **Czasy** pochodzą z `timings.json` z tego samego przebiegu, na jednej maszynie bez rozgrzewki. Test CI `time_to_ui_ms` waha się na tej maszynie między 3,5 a 6,3 s także na `main`.
- **Nie sprawdzono:**
  - skalowania 100% i 125%: wszystkie kadry są z ekranu 1920×1080 przy 150%. Aplikacja nie obsługuje DPI, więc zrzuty pokazują obraz rozciągnięty przez Windows (R1-10; po kroku 8 ta diagnoza została skorygowana, zob. R1-10);
  - stanów błędu API i braku sieci, bo Demo działa offline;
  - nawigacji samą klawiaturą krok po kroku;
  - Fireflies na żywo (patrz uwaga pod tabelą ocen).
- **Liczniki tokenów** (kolory, rozmiary fontu, style przycisków) policzono tym samym skryptem co w `UI-premium-audit.md`, więc liczby są porównywalne.
- **Kontrast** liczono wzorem WCAG 2.1. Kolory tytułu Produktywności wzięto z pikseli zrzutu `15`: najciemniejszy piksel tytułu to `#F4F5FA` na tle `#F7F7FA`.
