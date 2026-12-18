# Audyt UI: czy FF Assistant jest premium i spójny

Data: 2026-12-18 · Wersja: `main` @ 320adf2 · Tryb: Demo (offline) · Ekran: 1920×1080 przy skalowaniu 150% (144 DPI), czyli 1280×720 DIP.

> **Korekta (2026-12-18, przy `UI-production-readiness.md`).** Pierwsza wersja podawała ekran 96 DPI (100%). Ekran ma skalowanie 150%, a aplikacja go nie obsługuje, więc Windows rozciąga jej obraz i tekst jest rozmyty. P1-7 (długa karta) to fałszywy alarm. Ocena 5/10 pozostaje bez zmian.
Zrzuty: [`docs/qa/ui-audit/`](ui-audit/) (prawdziwe piksele okna, `CopyFromScreen`). W `21` i `22` zamazano fragment klucza i ścieżki z nazwą użytkownika.

## Werdykt

**5/10.** Ekran „Asystent” i karta podpowiedzi osobno są blisko premium. Jako całość aplikacja nie jest premium, bo składa się z **trzech osobnych systemów wizualnych**:
- jasna powłoka;
- ciemne moduły WPF (Polecenia, Wiedza, Produktywność, okna dialogowe, karta podpowiedzi);
- strony web (Kalendarz, Coach).

Część z nich jest ucięta wewnątrz powłoki. Do tego dochodzą okna z ikoną PowerShella i teksty bez polskich znaków.

| # | Kryterium | Ocena | Najważniejszy dowód |
|---|---|:-:|---|
| 1 | Hierarchia wizualna | 3 | + jedna główna akcja na „Asystencie” (`01`, `03`); − stopka z listą 15 skrótów (`03`), karta z 4 rzędami kontrolek (`07`) |
| 2 | Typografia | 2 | WPF: 16 rozmiarów (9.5–24, m.in. 11 / 11.5 / 12 / 12.5 / 13 / 13.5); web: 12 rozmiarów, w tym `12.8px` |
| 3 | Siatka i odstępy | 2 | WPF: 75 różnych marginesów i 42 paddingi (wartości 3, 5, 7, 9, 9.5); web: 29 paddingów |
| 4 | Kolor | 2 | WPF: 227 różnych kolorów, ok. 20 odcieni fioletu akcentu; jasna powłoka i ciemne moduły obok siebie; biały na `#8E6BFF` = 3.69:1 |
| 5 | Komponenty | 2 | 34 osobne style przycisków; natywny pasek przewijania w powłoce; natywne menu w zasobniku; ikona PowerShella w oknach |
| 6 | Ikonografia | 3 | + jeden zestaw, rozmiary 11/12; − ta sama ikona `sliders` dla Poleceń i Ustawień; Coach używa znaków Unicode i emoji |
| 7 | Ruch i reakcja | 2 | WPF: brak jakichkolwiek animacji (`Duration` = 0 wystąpień); web: 1 `transition`. Stan „Przetwarzam…” widać, ale pauza Live nie ma własnego stanu |
| 8 | Mikrocopy PL | 2 | brak ogonków, angielskie etykiety Coach, żargon (`worker`, `DPAPI`, `FF-189`, `[date_changed]`, surowa data ISO) |
| 9 | Responsywność | 2 | osadzone Polecenia, Wiedza, Kalendarz i Coach są ucięte z prawej; przyciski w oknie Budżet nachodzą na siebie; nawigacja zawija się z jedną zakładką w drugim rzędzie |
| 10 | Dostępność | 3 | + `AutomationProperties` i `LiveSetting` w stopce, widoczny focus (`09`), skróty na kafelkach; − kontrast przycisków w oknach, placeholder 4.38:1 |
| 11 | Spójność między ekranami | 1 | trzy systemy wizualne; dwa „Ustawienia” (zakładka i ▶⚙ w Kalendarzu); komunikat kieruje do „Wiedza”, choć klucze są w „Ustawieniach” |

## Problemy według wagi

### P0: psują wrażenie albo blokują

| # | Ekran / stan | Zrzut | Gdzie | Co jest źle | Jak ma być | Koszt |
|---|---|---|---|---|---|:-:|
| P0-1 | Polecenia, Wiedza, Produktywność, okna dialogowe, karta | `10` `11` `15` `20`–`22` vs `01` | `Edytor-polecen.ps1:42` (`__FF_ED_DARK_STYLES__`), `NotionKnowledgeWindow.ps1:200`, `WpfDialogs.ps1:31/345/656`, powłoka `WpfNotification.ps1:2664` (`Background="White"`) | Ciemne moduły (`#111327` / `#17192D`) są osadzone w jasnej powłoce (`#F4F5FA` / `#FFFFFF`). Wygląda to jak sklejone aplikacje. | Jeden motyw dla całego okna, w którym moduły dziedziczą tokeny powłoki. Karta podpowiedzi może zostać ciemna jako świadomy „overlay”, ale z tych samych tokenów (`surface.overlay`). | L |
| P0-2 | Osadzone Polecenia i Wiedza przy 1120 | `10` `11` | `Edytor-polecen.ps1:31-33` (`Width=990`, `MinWidth=860`), `NotionKnowledgeWindow.ps1:191-193` (`MinWidth=760`) | Treść jest projektowana na 860 / 760 px, a w powłoce dostaje około 780 px. Ucięte są: „Poleceń w profilu: 7”, „+ Z…”, „Nagraj skr…”, pole „Szul…”, tytuł „Wiedza Notion (tylko o…”, przycisk „Ctrl+Alt+7 + Notion: WYŁ.” | W trybie osadzonym usunąć `MinWidth` i przełamać układ do 1 kolumny poniżej 900 px. Teksty mają się zawijać, a nie wychodzić poza okno. | M |
| P0-3 | Produktywność | `15` | `WpfDialogs.ps1:2602-2669` (nagłówek okna Produktywność) | Czarny prostokąt (pole klienta) zakrywa tytuł „Produktywność — Spotk…” i podtytuł. Tytuł ma bardzo niski kontrast. | Nagłówek w osobnym wierszu siatki, pole klienta pod nim. Tytuł w kolorze `text.primary`. | S |
| P0-4 | Wszystkie okna dialogowe | `20` `21` `22` | `WpfDialogs.ps1` (8× `<Window`; brak `Icon=`); ikona jest ustawiana tylko dla formy głównej (`WpfNotification.ps1:2388`) | Na pasku tytułu jest ikona PowerShella, a nie FF Assistant. To najszybciej widoczny sygnał „to nie jest produkt”. | Każde `Window` dostaje `Icon` = ikona marki (ta sama co `$brandIcon`) i `Owner` = okno główne. | S |
| P0-5 | Kalendarz, Coach (WebView2) | `14` `16` | `UnifiedEditorView.ps1:16-75` (przełączanie widoków `IsCalendar` / `IsCoach`); WebView2 to osobne okno HWND, rysowane nad stopką WinForms | Widok web zachodzi na stopkę: „Do zasobnika” jest ucięte przy prawej krawędzi. Są dwa paski przewijania (natywny zewnętrzny i webowy wewnętrzny). Siatka tygodnia ucina niedzielę. Kafelek „Portfel OpenAI” nakłada tekst na tekst. | WebView mieści się w obszarze treści (bez stopki) i ma jeden pasek przewijania. Kalendarz przy szerokości poniżej 900 przełącza się na widok „Lista”. | M |

### P1: wyraźna niespójność

| # | Ekran / stan | Zrzut | Gdzie | Co jest źle | Jak ma być | Koszt |
|---|---|---|---|---|---|:-:|
| P1-1 | Ustawienia, Ton, Produktywność, okna | `13` `12` `15` | `UnifiedEditorView.ps1:141` („Uruchom analize”), `:245` („sesja, pamiec … polaczen”), `:258` / `:271` („budzet”), `WpfDialogs.ps1:2669` („Zobowiazania”), `:645` / `:1022` (tytuły „Wlasne”, „Budzet”) | Brak polskich znaków obok poprawnych napisów, np. „Sterowanie sesją” w tej samej karcie. | Pełne ogonki wszędzie. W plikach ASCII-only zapis `&#x0105;` / `[char]` (jak w `WpfNotification.ps1`). | S |
| P1-2 | Coach, menu w zasobniku | `16` `23` | `coach.html:41`, `coach.mjs:13-15`, `LiveManualUi.ps1:4644`, `WpfNotification.ps1:1432/3163` | Angielskie etykiety w polskiej aplikacji: Dashboard, Meeting Review, Voice / Executive / English / Polish Coach, Training Center, Progress, Audio Library, Settings, API Usage. | Panel, Przegląd spotkania, Głos, Coach menedżerski, Angielski, Polszczyzna, Trening, Postępy, Nagrania, Ustawienia, Zużycie API. | S |
| P1-3 | Wiedza, Produktywność, stopka | `11` `15` `09` | `NotionKnowledgeWindow.ps1:850` (`Stan: synced | … 2026-12-18T06:24:29.606Z`), `WpfDialogs.ps1:2669+` (`(FF-189)` … `(FF-193)`), `LiveManualUi.ps1:4340` („worker zakończył pracę”) | Żargon dewelopera widoczny dla użytkownika: identyfikatory zadań, kod `[date_changed]`, surowa data ISO, `synced`, `worker`, gwiazdki `**` z Markdowna w podglądzie notatki. | „Zsynchronizowano 18 gru, 07:24”, „Sesja zakończona”. Kody zostają w logu, a Markdown jest renderowany jak w karcie. | S |
| P1-4 | Asystent, pauza Live | `06` | `WpfNotification.ps1:3441-3447` | Przy pauzie pigułka statusu pokazuje „Przetwarzam…”, a o pauzie mówi tylko stopka. | Pigułka „Wstrzymano” w kolorze ostrzeżenia (`warn`) i ikona pauzy. „Wyciszono” analogicznie. | S |
| P1-5 | Asystent, połączony | `03` | `WpfNotification.ps1:2864` (`FooterStatusText`) | Stopka wypisuje 15 skrótów w dwóch liniach, więc nie da się jej przeczytać w 2 sekundy. Kropka statusu jest zawsze fioletowa, także po błędzie i zatrzymaniu. | Krótki status („Sesja trwa · Ctrl+Alt+1–7”), pełna lista w podpowiedzi lub w Ustawieniach. Kropka w kolorach `ok` / `warn` / `bad`. | S |
| P1-6 | Okno Budżet | `22` | `WpfDialogs.ps1:1072+` (rząd przycisków) | Przycisk „Zamknij” nachodzi na „Wie…” (Wiedza / cennik), bo 5 przycisków nie mieści się w 900 px. Pokazuje pełne ścieżki plików. „UWAGA:” wielkimi literami. | `WrapPanel` albo akcje drugorzędne w menu „Więcej”. Ścieżki pod przyciskiem „Pokaż folder”. Komunikat ostrzeżenia w kolorze `warn`, bez wersalików. | S |
| P1-7 | Karta podpowiedzi, długa | `08` | `WpfNotification.ps1:1331` (`BodyScroll MaxHeight=340`) i wysokość okna | **Wycofane.** Pierwotnie: okno karty (870 px) wyższe niż ekran 720 px. To porównanie pikseli fizycznych z DIP: karta ma 580 DIP i mieści się w obszarze roboczym 672 DIP. | Bez zmian. | – |
| P1-8 | Powłoka | `01` `03` `13-640` | `WpfNotification.ps1:2653` (`MainScroll`) vs styl `ScrollBar` w karcie `:360` | Powłoka ma natywny szary pasek przewijania Windows, a karta ma własny, cienki. | Ten sam styl `ScrollBar` w zasobach powłoki. | S |
| P1-9 | Nawigacja | `10` `13` | `WpfNotification.ps1:3143/3147` (`sliders` dla Polecenia i Ustawienia) | Dwie zakładki mają tę samą ikonę. Coach i Asystent mają prawie identyczną „iskrę”. | Polecenia: `sliders`; Ustawienia: `gear`; Coach: `mic` / `target`. | S |
| P1-10 | Kalendarz | `14` | `integration/calendar/web/ui.mjs:13` | „Dodaj token w FF Assistant → Wiedza”, a klucze są teraz w „Ustawieniach”. Kalendarz ma też własne „▶ ⚙ Ustawienia”. Nagłówek ma 3 przyciski ułożone pionowo. | Kierować do „Ustawienia → Klucze API”. Jedno miejsce ustawień. Akcje nagłówka w jednym rzędzie. | S |
| P1-11 | Menu w zasobniku | `23` | `LiveManualUi.ps1:4630-4650` | 17 pozycji w natywnym menu. „Wyślij podpowiedź (Ctrl+Alt+7)”, choć na kafelkach Ctrl+Alt+7 to „Odpowiedz krótko”. | Najwyżej 7 pozycji (Pokaż, Start / Stop, Pauza, Wycisz, Kalendarz, Coach, Zakończ), reszta w aplikacji. Etykiety identyczne z kafelkami. | S |
| P1-12 | Kontrast przycisków w ciemnych oknach | `20` `21` | `WpfDialogs.ps1:658-671` (`FfDlgPrimaryBtn`: gradient `#8E6BFF` → `#6A45E6`) i podobne style `Ff*PrimaryBtn` | Biały tekst na jasnej części gradientu ma 3.69:1, poniżej AA 4.5:1 dla tekstu 12.5 px. Etykieta „Użyj polecenia” zaczyna się właśnie tam. | Tło akcentu `#6A3DE8` (biały: 6.09:1), takie jak w powłoce. | S |
| P1-13 | Ton | `12` | `WpfNotification.ps1:2664` (nawigacja bez rozciągnięcia na wysokość) | Białe tło bocznej nawigacji kończy się w połowie wysokości, a niżej jest szare pole. | Nawigacja `VerticalAlignment=Stretch` przez cały wiersz. | S |
| P1-14 | Nawigacja przy ≤1060 | `01` | punkt przełamania nawigacji | Przy górnej belce „Ustawienia” spada samotnie do drugiego rzędu. | Jedna linia z przewijaniem albo „Więcej ▾”, a Ustawienia jako ikona po prawej. | S |

### P2: detale

| # | Gdzie | Co | Jak ma być | Koszt |
|---|---|---|---|:-:|
| P2-1 | `WpfNotification.ps1:1375` | Skrót „Do odp.” jest niezrozumiały. | „Dopytaj” (podpowiedź: „Dołącz do odpowiedzi”). | S |
| P2-2 | `07` | Placeholder „Własne pytanie (Ctrl+Alt+Q) — Enter…” jest ucięty. | „Zapytaj… (Ctrl+Alt+Q)”. | S |
| P2-3 | `07` | Badge skrótu jest przy „Pobierz” i „Kopiuj”, a przy „Pełny wynik” go nie ma (Ctrl+Alt+F jest w menu). | Badge przy każdej akcji ze skrótem albo przy żadnej. | S |
| P2-4 | `coach.css` | `12.8px`, `1.15rem` obok wartości w px; 12 różnych `box-shadow`. | Skala typografii i 3 poziomy cienia (tokeny niżej). | S |
| P2-5 | `16` | Emoji 🌙 przy „Ciemny”, glify ◎ ◆ ⚡ jako ikony nawigacji Coach. | Ten sam zestaw ikon co w WPF (SVG). | M |
| P2-6 | `10` | Skróty w nawiasach w treści listy („Podsumuj [Ctrl+Alt+1]”). | Skrót jako badge po prawej, jak na kafelkach. | S |
| P2-7 | `21` | Żargon „DPAPI”, „Windows CurrentUser” w tytule i na przyciskach. | „Klucz API OpenAI”, „Zapisz bezpiecznie”, a technika w podpowiedzi. | S |
| P2-8 | `02-640`, `13-640` | Okno nie schodzi poniżej około 780 px szerokości (minimum formy), więc punkt przełamania 640 jest martwy przy 100%. | Zostawić, ale sprawdzić przy 150% (780 px fizycznych = 520 DIP). | — |

## Tokeny: jeden zestaw dla WPF i web

Podstawa to wartości już użyte na ekranie „Asystent” (jasny) i w `coach.css` (zmienne `--surface-*`). Ciemne wartości pochodzą z karty podpowiedzi.

| Token | Jasny | Ciemny | Zastępuje (przykłady) |
|---|---|---|---|
| `surface.0` (tło aplikacji) | `#F4F5FA` | `#11121C` | `#F4F4F8`, `#F4F1FF`, `#111327`, `#14141C` |
| `surface.1` (karta) | `#FFFFFF` | `#191A28` | `#17192D`, `#1C1D39`, `#1E2038`, `#16182B` |
| `surface.2` (pole, wnętrze) | `#F8F7FC` | `#212336` | `#252745`, `#2A2D4F`, `#2A2D4D`, `#232238` |
| `line.soft` / `line.strong` | `#E2E4F5` / `#C8C4DC` | `rgba(198,169,255,.14)` / `.34` | `#DEDEE8`, `#E6E8F7`, `#34375C`, `#363965`, `#32345B` |
| `text.primary` | `#14141C` | `#F4F5FA` | `#111327` (jako tekst), `#EFEFF4`, `#E6E8F7` |
| `text.secondary` | `#55556A` (6.7:1) | `#C8CCE6` (10.9:1) | `#6B6B80`, `#B6B8CE`, `#B5AECB`, `#D6D9EE` |
| `text.muted` | `#6B6B80` (5.2:1) | `#9FA4C6` (7.1:1) | `#7D82A8`, `#9B9FBA`, `#B4B8D0` |
| `accent` (tło przycisku) | `#6A3DE8` | `#6A3DE8` | `#6D4AD8`, `#6843E6`, `#6A45E6`, `#5830C7`, `#7C3AED`, `#6D28D9` |
| `accent.fg` (tekst / ikona akcentu) | `#5830C7` | `#C4B5FD` | `#A88BFF`, `#9B7BFF`, `#8E6BFF`, `#8F6EFF`, `#A78BFA`, `#A58BFF`, `#C6A9FF`, `#8B5CF6`, `#A855F7` |
| `accent.soft` (zaznaczenie) | `#EFE9FF` | `rgba(106,61,232,.22)` | `#EDE9FE`, `#DFD6FF`, `#E4DAFF`, `#F3E8FF`, `#251F46`, `#4C3E8F` |
| `ok` / `warn` / `bad` | `#15803D` / `#B45309` / `#B91C1C` | `#4ADE80` / `#FBBF24` / `#F87171` | `#0F7A3E`, `#38A169`, `#86EFAC`, `#8A5000`, `#FBD38D`, `#B4232A`, `#FCA5A5` |
| Typografia | Segoe UI (web: `"Segoe UI", system-ui`); skala **11 · 12.5 · 14 · 17 · 22 · 28**; grubości 400 / 600 | | 16 rozmiarów WPF i 12 rozmiarów web; Consolas tylko w badge skrótów |
| Odstępy | 4 · 8 · 12 · 16 · 24 · 32 | | 3, 5, 6, 7, 9, 9.5, 10, 11, 13, 14, 15 |
| Promienie | 6 (badge) · 10 (przycisk, pole) · 14 (karta) · 999 (pigułka) | | 4, 5, 7, 8, 9, 11, 12, 13, 15, 16 |
| Cień | `sm` 0 2 6 / 8%; `md` 0 6 18 / 16%; `lg` 0 14 36 / 35% (tylko overlay) | | 12 różnych `box-shadow` |
| Wysokość kontrolek | 32 (kompakt) · 40 (standard) | | 26, 28, 30, 36 |
| Ruch | 120 ms (hover, pressed) · 200 ms (pojawienie karty / widoku), ease-out | | WPF: brak; web: 140 / 100 ms |

Wdrożenie: jeden `ResourceDictionary` (`scripts/FfTheme.xaml` jako wspólny ciąg XAML) wczytywany przez powłokę, okna dialogowe, edytor i Wiedzę. W web te same nazwy jako `--ff-*` w `coach.css` i kalendarzu. 34 style przycisków redukują się do 4: `primary`, `secondary`, `ghost`, `danger`, plus `pill` i `nav`.

## 5 szybkich zmian (największy efekt, najmniejszy koszt)

1. **Ikona marki w każdym oknie** (P0-4): `Icon` i `Owner` dla 8 okien w `WpfDialogs.ps1`, Wiedzy i edytora. Koszt S.
2. **Ogonki i polskie etykiety** (P1-1, P1-2): około 15 napisów w `UnifiedEditorView.ps1`, `WpfDialogs.ps1`, `coach.mjs` / `coach.html` i menu w zasobniku. Koszt S.
3. **Usunięcie żargonu** (P1-3, P2-7): bez `FF-1xx` w zakładkach, `[date_changed]`, ISO, `synced`, `worker`, `DPAPI`. Koszt S.
4. **Stan pauzy i wyciszenia w pigułce oraz krótka stopka** (P1-4, P1-5). Koszt S.
5. **Wspólny pasek przewijania i akcent przycisków w ciemnych oknach** (P1-8, P1-12): jeden styl `ScrollBar`, tło `#6A3DE8`. Koszt S.

Potem P0-2 i P0-5 (układ osadzonych widoków, M), a na końcu P0-1 (jeden motyw, L). P0-1 daje największą zmianę wrażenia, ale wymaga tokenów z tabeli wyżej.

## Co już jest premium (nie ruszać)

- **Ekran „Asystent”** (`01`, `03`, `09`):
  - jedna wyraźna akcja (Rozpocznij / Zatrzymaj sesję);
  - pigułki statusu;
  - karty z łagodnym obramowaniem;
  - kafelki poleceń ze skrótem i stanem „Wybrane”;
  - widoczny focus.
- **Karta podpowiedzi** (`07`, `08`):
  - ciemny overlay z akcentem;
  - poprawnie renderowany Markdown (nagłówek z belką, punktory, cytat źródła);
  - polskie znaki i zawijanie bez obcinania;
  - „Skopiowano ✓” jako potwierdzenie;
  - karta nie kradnie fokusu (test `test-premium-gui.ps1`).
- **Okno „Własne polecenie”** (`20`): czysta hierarchia (ikona, tytuł, pytanie, pole, rola, Anuluj / Użyj), dobre proporcje.
- **Przełączniki i stany** w Ustawieniach (`13`), podgląd transkrypcji z licznikiem znaków (`04`).
- **Dostępność bazowa**: `AutomationProperties.Name` na przyciskach nawigacji, `LiveSetting="Polite"` w stopce, skróty pokazane przy akcjach.

## Zakres i ograniczenia

- Przechwycono 22 kadry: 3 szerokości powłoki, 7 zakładek, karta (krótka i długa), pauza, po zatrzymaniu, 3 okna dialogowe, menu w zasobniku. Skrypt: `CopyFromScreen` okien procesu sterowanego jak `ci/test-all-buttons-smoke.ps1`.
- **Nie sprawdzono:**
  - skalowania 100% i 125% (wszystkie kadry są z ekranu przy 150%; aplikacja nie obsługuje DPI, więc obraz jest rozciągnięty przez Windows, a układ liczony jest w DIP jak przy 96 DPI);
  - ciemnego motywu Coach web (WebView2 w trybie osadzonym startuje w jasnym; ciemny oceniony z `coach.css:1-15`);
  - stanów błędu API na żywo (Demo jest offline);
  - czasu reakcji po kliknięciu (wymaga pomiaru na prawdziwej sesji).
- Wartości tokenów policzono skryptem po atrybutach XAML i CSS w `WpfNotification.ps1`, `WpfDialogs.ps1`, `UnifiedEditorView.ps1`, `LiveManualUi.ps1`, `Edytor-polecen.ps1`, `coach.css` i `coach.mjs`. Kolory ustawiane dynamicznie w kodzie są wliczone tylko wtedy, gdy występują jako literał `#RRGGBB`.
- Kontrast liczony wzorem WCAG 2.1 na parach z kodu (np. `#6B6B80`/`#FFFFFF` = 5.20, `#7D82A8`/`#111327` = 4.91, biały/`#8E6BFF` = 3.69, biały/`#6A3DE8` = 6.09).
