# Odbiór na prawdziwym Windows — FF-009, FF-010, FF-011, FF-049

Rzeczywiste przebiegi z 24–25.11.2026, w tym wynik B0 na Fireflies Desktop 2.0.10, opisano w sekcji „Wyniki rzeczywiste”.
Pełne serie odbiorowe (A1 20/20, B 30/30, C, D) są nadal **do wykonania**.
Zapisuj wyniki w tabeli na końcu. Nie wklejaj treści transkrypcji ani kluczy.

## Próba widżetu po ponownym uruchomieniu Fireflies

1. Uruchom FF Assistant dotychczasowym skrótem. W osobnym nagraniu testowym powiedz „Test bursztyn”, poczekaj na tę wypowiedź w Transcript i zwiń pastylkę.
2. Wyłącz tryb szybki i kliknij **Podpowiedz**. Sprawdź najnowszą wypowiedź w podglądzie oraz powrót pastylki do początkowego stanu. Zaznacz samo słowo „bursztyn”, zatwierdź wycinek i sprawdź godzinę przy **Nowy odczyt**.
3. Powiedz „Test kobalt”. Na karcie wyniku wybierz tłumaczenie. Oczekiwany wynik pochodzi z poprzedniego wycinka, a **Poprzedni odczyt** ma tę samą godzinę. Następnie kliknij **Pobierz aktualny fragment**. Sprawdź w podglądzie, czy najnowsza wypowiedź zawiera „kobalt”. Możesz tu anulować wysyłkę.
4. Po zakończeniu nagrania zamknij Fireflies. Uruchom Fireflies ponownie, rozpocznij drugie fikcyjne nagranie i powtórz próbę z innym słowem. Odnotuj sposób uruchomienia Fireflies (przez skrót asystenta lub ręcznie), stan początkowy pastylki, wynik odczytu i stan pastylki po odczycie. Przy błędzie wystarczy kod etapu z karty, np. `tab:unconfirmed,last=...`. Zapisuj wyłącznie metadane próby.

## FF-011 p0.12 — jeden start, jedna próba (zacznij tutaj)

**Nie kończ nagrania na potrzeby testu.** Dopiero między nagraniami zamknij pozostałe klienty FF Assistant i inne przewodniki. Nie uruchamiaj ich równolegle z próbą: korzystałyby z tego samego panelu Fireflies. Uruchom w zwykłej konsoli Windows **`.\PROFIL-FIREFLIES.cmd`**, bez parametrów. Potrzebne: zainstalowane Fireflies Desktop, Node.js ≥20, Windows PowerShell 5.1 i lokalna polityka dopuszczająca skrypty. Nie uruchamiaj jako administrator. Nie uruchamiaj skryptów zbiorczych z dalszej części dokumentu.

1. **Enter** wybiera kandydata: zwykły jednorazowy start z `--disable-features=CalculateNativeWinOcclusion`. **`b`** wybiera kontrolę bez argumentów. Sprawdź wyświetlonego wydawcę z niezależnie zaufanym źródłem (np. informacją od administratora o zatwierdzonej instalacji). Tylko `t` potwierdza wydawcę. Enter na **tym** pytaniu oznacza odmowę (`publisher_not_confirmed`), a nie zgodę. Brak czytelnej nazwy w podpisie (`publisher_unavailable`) zatrzymuje start bez pytania. Nie zgaduj nazwy wydawcy. Ważny podpis dowolnej firmy nie jest dowodem tożsamości Fireflies.
2. Jeśli Fireflies działa, przewodnik pamięta ścieżkę **tylko do końca tego uruchomienia** i czeka. Możesz spokojnie dokończyć nagranie lub wpisać `k` i wrócić później. Dopiero **między nagraniami** ręcznie wybierz **Quit/Wyjdź** (także z zasobnika); potem Enter. Samo zamknięcie okna może zostawić proces. Jeżeli nadal działa, przewodnik odmawia startu. Nie zamyka procesów i nie ponawia startu za Ciebie.
3. Po potwierdzeniu startu **Enter** wybiera jedną próbę; **`u`** zostawia uruchomioną aplikację do zwykłego korzystania, bez capture. Na próbę rozpocznij ręcznie **nowe testowe nagranie**, otwórz Notes → **Transcript**, poczekaj na niepoufną wypowiedź. Ustaw konsolę obok Fireflies i wróć do niej klawiaturą. Na pytania runner’a odpowiadaj dopiero po wykonaniu danego kroku. Na drugi komunikat zwiń Notes i odsuń kursor. Startuj tylko od zwykłej pastylki bez paska; od tej chwili nie poruszaj myszą.
4. Reader wykonuje jeden rzeczywisty odczyt z wymaganej widocznej powierzchni Transcript (automatycznie rozwija, czyta i przywraca). **Oceń od razu po przywróceniu, przed ruchem kursora i przed końcową weryfikacją UIA**: `t` = zwykła, bez paska; `n` = szara; `p` = pasek hover; `?` = inna/nie wiem. Pasek, niepewność i niepotwierdzony odczyt nie zaliczają próby. Nie najeżdżaj „dla sprawdzenia”.

**Co jest sprawdzane.** Przewodnik bierze jedną ścieżkę `Fireflies.exe` z procesów bieżącej sesji. Gdy aplikacja jest zamknięta, sprawdza tylko kilka nazw pod systemowymi katalogami Program Files, LocalAppData\\Programs i LocalAppData\\Fireflies — to wskazówki, nie lista gwarantowanych lokalizacji. Przy braku kandydata uruchom swoją zaufaną instalację zwykłym skrótem i ponów przewodnik między nagraniami. Nie podawaj ścieżki EXE. Odmowa m.in. przy niejednoznaczności, nieobsługiwanej lokalizacji/nazwie produktu, punkcie ponownej analizy, braku ważnego osadzonego podpisu Authenticode lub zmianie pliku przed startem. Bez wyszukiwania Fireflies w PATH, instalacji, pobierania czy zmian w rejestrze.

CIM (tylko odczyt) sprawdza **nowy, nadal żywy proces główny**, jego ścieżkę i dokładny pojedynczy argument (kontrola: brak argumentów). Nie zalicza przekazania startu innej instancji ani flagi znalezionej w rendererze. PID okna testowego musi należeć do tego samego drzewa procesów przed i po odczycie. `argument_confirmed` potwierdza **obecność**, nie że dana wersja Electron/Fireflies honoruje przełącznik. Launcher nie steruje myszą, oknami ani schowkiem; zwykły start Fireflies może przejąć fokus. Przewodnik nie wywołuje OpenAI ani nie przesyła raportu. **Nie oznacza to, że Fireflies działa offline.** Podczas zwykłej walidacji Authenticode Windows może skontaktować się z dostawcą certyfikatu, np. w sprawie unieważnienia. To sprawdzenie nie zawiera treści spotkania. Nie wyłączaj walidacji podpisu ani nie zmieniaj zasad Windows.

**Dzienniki i odmowy zapisu.** Profil odmawia przy niepustym `FF_CAPTURE_JOURNAL_DIR`: ta zmienna ma pierwszeństwo przed `%LOCALAPPDATA%` w zwykłym readerze. Profil nie zagląda pod podstawioną ścieżkę i nie pomija jej po cichu. Bez override sprawdza samo istnienie `%LOCALAPPDATA%\FfAssistant-P0\capture-journal.json`. `pending_recovery` oznacza, że próbę zablokowano lub unieważniono; odzyskanie tego pliku należy do zwykłego FF Assistant. Nie usuwaj go.

Przed zapisem przewodnik wymaga systemowego `%LOCALAPPDATA%` i katalogu raportów na stałym lokalnym dysku, bez punktów ponownej analizy w istniejącym łańcuchu. W razie odmowy nie zmieniaj uprawnień ani polityki na potrzeby testu. Tylko dla odczytu testowego tworzy nowy katalog `ff011-run-<id>` pod `FfAssistant-P0`, zabezpiecza go uprawnieniami Windows i podaje go readerowi zamiast katalogu produkcyjnego. Ratunkowe przywrócenie dotyczy tylko tej operacji. Usuwany jest wyłącznie pusty katalog próby. Przy `own_recovery_pending` konsola wskazuje katalog i stan przywrócenia: pozostaw go na miejscu, nie kopiuj dziennika do produkcji, sprawdź panel dopiero między nagraniami. Po awarii całego przewodnika katalog o identyfikatorze pokazanym przed próbą może pozostać bez raportu; kolejny start go nie używa i nie odtwarza starej operacji.

**Wynik i kontrola.** Bieżący raport to nowy plik `%LOCALAPPDATA%\FfAssistant-P0\ff011-profile-candidate-<id>.json` lub `…-control-<id>.json`; linia `Raport:` wskazuje który. Dopiero po udanym zapisie przewodnik wypisuje wynik; `report_write_failed` nie zalicza próby. Nie wczytuje ani nie nadpisuje wcześniejszych raportów. Tylko tryb, wersja, status startu/próby, preflight, liczba prób, wynik odczytu, przywrócenie, stan katalogu dziennika (`not_started`, `clear`, `retained` lub `unchecked`), schowek, fokus i wygląd; bez ścieżek, linii poleceń, PID, tekstu, hashy tekstu czy obrazu. `launch_only` nie jest próbą. `single_trial_passed` wymaga zwykłego `restored`, zachowanego/przywróconego fokusu i nietkniętego schowka. Ratunkowe przywracanie nadal działa, ale nie daje pozytywnej oceny czystej próby. Nawet pojedynczy sukces nie jest odbiorem FF-011. Brak raportu lub odczytu to brak wyniku, nie sukces. Nie ma OpenAI, podglądu tekstu, Copy, repaint ani serii 20/30.

Opcjonalne A/B: w **innej sesji aplikacji**, po bezpiecznym ręcznym wyjściu między nagraniami, użyj tego samego polecenia, wybierz `b`, potem Enter. Zostaw tę samą instalację i wersję, układ okien, położenie kursora i początkowy stan pastylki. Porównuj tylko po jednej kompletnej produkcyjnej próbie na tryb; historyczny B0 nie jest taką kontrolą. Normalna pastylka w obu trybach nie wykazuje przewagi flagi. Szara/pasek przy potwierdzonej fladze to brak naprawy w tej próbie. **Wycofanie:** przy następnym naturalnym zamknięciu po nagraniu wróć do zwykłego skrótu. Niczego nie trzeba odinstalowywać.

## Przygotowanie historycznych prób (ok. 5 minut)

1. Rozpakuj tę gałąź do **nowego folderu** (nie nadpisuj działającej instalacji ani `FF-Assistant-copy-p07/p08`).
2. Zamknij inne kopie FF Assistant (konflikt Ctrl+Alt+7).
3. Uruchom Fireflies Desktop i rozpocznij **testowe** nagranie bez poufnych danych, np. odtwórz
   lub przeczytaj na głos syntetyczny tekst: „Testowe wdrożenie jest gotowe. Jakie są następne kroki?”.
   Odczekaj, aż w Transcript pojawią się co najmniej 3 wypowiedzi.
4. Zanotuj wersję Fireflies Desktop (np. 2.0.9), rozdzielczość i skalowanie DPI.

## Najprościej: preflight ręczny + jedna próba automatyczna (0.8.3-p0.8)

1. Uruchom **`ZBIERZ-WYNIKI-WINDOWS.cmd`** z rozpakowanego źródła (Windows PowerShell 5.1,
   Node ≥20). Po kontroli składni poczekaj na pierwszy komunikat. W trwającym nagraniu
   testowym **ręcznie** rozwiń Notes, kliknij **Transcript**, zostaw widoczne wypowiedzi.
   Wróć do konsoli klawiaturą (np. Alt+Tab) i naciśnij Enter. `k` kończy bez próby.
2. Wstępny odczyt UIA niczego nie klika ani nie odczytuje treści lub schowka. Wymaga
   `expanded/transcript`, jednego włączonego `Stop recording` w jednym oknie Live Assist
   (może być poza ekranem) i wspólnej powierzchni widocznych kontrolek `Transcript`/`Search`/`Copy`.
   Jeśli nie ma potwierdzenia, skrypt zostawia raport i **nie wykonuje żadnego odczytu**.
3. Dopiero na drugi komunikat **ręcznie** zwiń Notes i odsuń kursor. Wróć do konsoli
   klawiaturą i naciśnij Enter. Worker przed zmianą UI sprawdzi, czy nadal widzi to samo
   okno, nagranie i oczekiwany stan. Wykona **jedną** próbę normalną ścieżką z dziennikiem
   i przywracaniem. Zaobserwuj wygląd pastylki bez najeżdżania: `t` normalna, `n` szara,
   `?` niepewne. Nie powtarzaj próby w celu wymuszenia zamrożenia.
4. Sprawdź `%LOCALAPPDATA%\FfAssistant-P0\wyniki-windows.txt` (osobne `preflight`, wynik próby
   i ocena wyglądu). Możesz udostępnić po sprawdzeniu tylko metadane i dopisać wersję
   Fireflies Desktop, rozdzielczość i DPI. Brak tekstu w tej próbie to brak weryfikacji
   najnowszej wypowiedzi (`latest=not_checked`), nie pozytywna ocena. `restore=restored` i
   `verifyOk=true` potwierdzają stan/źródło UIA, **nie** wygląd ani responsywność pastylki.

Uruchamiaj test tylko w środowisku, w którym obowiązująca polityka dopuszcza skrypty PowerShell.
Test nie zmienia tej polityki. Jeśli kontrola składni lub preflight nie może się uruchomić,
skrypt kończy się kodem błędu i zostawia raport. Dołącza wyłącznie JSON bieżącej krótkiej
próby (`capture-trials-short-*.json`); nie nadpisuje `capture-trials.json`.

Ten skrypt nie uruchamia B0 ani OpenAI, nie rusza kursorem i nigdy sam nie rozpoczyna 20 prób.
Jeżeli ręcznie otwarty panel przechodzi preflight, a automatyczny odczyt nie, nie powtarzaj
serii: porównaj `preflight`, `expand:`/`tab:`, `v1:`/`v2:` i `restore` z tego raportu.
Opcjonalnie, tylko gdy pastylka jest normalna, sprawdź pełny odczyt bez automatycznego
rozwijania: `RUN-CAPTURE-TRIALS.cmd --start transcript --show-tail` (jedna próba na tym samym
teście; patrz niżej). To osobny raport `capture-trials.json`.

## Jedno porównanie bez powrotu do konsoli między odczytami (0.8.3-p0.10)

Uruchom `RUN-CAPTURE-TRIALS.cmd --compare` z folderu repozytorium (w PowerShell: `.\RUN-CAPTURE-TRIALS.cmd --compare`).

1. Ustaw konsolę obok Fireflies, by widzieć komunikaty bez przełączania okien. W aktywnym nagraniu
   testowym wypowiedz krótkie, niepoufne zdanie, sprawdź je na Transcript i **zamilknij**. W konsoli
   naciśnij **Enter raz**, by rozpocząć oczekiwanie. Na komunikat **Etap 1** otwórz ręcznie
   **Notes → Transcript** (jeśli nie jest otwarte) i pozostań w Fireflies. Po potwierdzeniu widocznej
   powierzchni i aktywnego nagrania skrypt odczyta Transcript bez zmiany panelu lub zakładki.
2. Po udanym odczycie referencyjnym pojawi się **Etap 2**. Ręcznie zwiń panel i od razu odsuń
   kursor od pastylki. Nie naciskaj Enter i nie wracaj do konsoli. Po dwukrotnym potwierdzeniu
   stanu zwiniętego w tym samym oknie i nagraniu nastąpi dokładnie jeden odczyt z automatycznym
   rozwinięciem i przywróceniem panelu. Zaległy dziennik przerywa porównanie bez zmiany dziennika.
3. Oceń wygląd pastylki **bez najeżdżania**, zanim wrócisz do konsoli. Dopiero wtedy wpisz
   `t` (normalna), `n` (szara) lub `?` (niepewne). Wynik w `%LOCALAPPDATA%\FfAssistant-P0\capture-compare.json`
   nie nadpisuje `capture-trials.json`. Raport zawiera tylko metadane — bez tekstu, skrótu ani
   identyfikatorów okna i nagrania. UIA i ocena wyglądu nie zastępują sprawdzenia responsywności.

Każdy etap gotowości jest tylko obserwacją UIA: sprawdza stan mniej więcej co sekundę przez
maksymalnie 25 s; proces sondy ma limit **30 s** łącznie, również przy wiszącym UIA. `readiness_timeout`
znaczy, że stan nie został potwierdzony; `probe_timeout` — że proces sondy przekroczył twardy limit.
Brak potwierdzenia przerywa dalsze odczyty. Aby przerwać, uaktywnij konsolę i naciśnij **Ctrl+C**.
Tryb nie używa OpenAI, schowka ani odświeżania i odrzuca opcje serii oraz `--show-tail`.

Porównanie w pamięci używa ostatniego niepustego wiersza zwróconego przez oba odczyty (może to być
fragment) oraz znacznika czasu ostatniej wypowiedzi (`lastSeconds`, od początku nagrania):

| `comparison` | Znaczenie |
|---|---|
| `same_tail_and_time` | Wiersz i czas zgodne; nie dowodzi, że to najnowsza wypowiedź poza tym, co pokazało UI. |
| `older_timestamp` | Automatyczny odczyt zwrócił starszy znacznik niż referencja. |
| `newer_timestamp` | Znacznik jest nowszy; nagranie mogło postąpić. To nie potwierdza zgodności wypowiedzi. |
| `different_tail_same_time` | Różny tekst przy tym samym znaczniku; możliwa korekta STT, bez rozstrzygnięcia. |
| `invalid_read` / `source_changed` | Niepoprawny odczyt, brak wymaganego potwierdzenia lub zmiana źródła. |

Kod `0` w tej próbie oznacza zgodny wiersz i czas, udane kontrole źródła i stanu UIA oraz normalny
wygląd pastylki według operatora. Nie jest to pełny odbiór FF-009/FF-011 ani dowód aktualności treści.

## A. FF-009 / FF-010 — pełna seria (dopiero po udanej krótkiej próbie, bez OpenAI)

`RUN-CAPTURE-TRIALS.cmd` domyślnie wykonuje **jedną** próbę po tym samym preflight i zapisuje
metadane do `%LOCALAPPDATA%\FfAssistant-P0\capture-trials.json`. `--count 20` jawnie zleca
20 prób (odstęp 5 s po ocenie operatora); skrypt zatrzymuje się przy pierwszym błędzie odczytu,
weryfikacji lub przywrócenia, a przy zwiniętej pastylce także przy szarym lub niepewnym wyglądzie.

| Seria | Polecenie po udanej krótkiej próbie | Oczekiwany wynik |
|---|---|---|
| A1 | `RUN-CAPTURE-TRIALS.cmd --count 20 --show-tail` | 20/20 OK, najnowsza wypowiedź w każdej, `restore=restored`, po każdej próbie pastylka zwinięta i widoczna |
| A2 | `RUN-CAPTURE-TRIALS.cmd --start transcript --count 20 --show-tail` | 20/20 OK, najnowsza wypowiedź w każdej, `restore=not_needed`, panel bez zmian |
| A3 | `RUN-CAPTURE-TRIALS.cmd --start other` (na drugi komunikat przełącz na Notes) | OK + `restored` (powrót do Notes) **albo** `transcript_tab_required` bez zmiany |
| A4 | `RUN-CAPTURE-TRIALS.cmd --clipboard-fallback` tylko przy rozpoznanej powierzchni i `v2:empty` **bez** `v1:no_active_recording` | Po jawnym włączeniu, dla schowka z tekstem testowym i potwierdzonego Copy: `clipboard=restored` |

- `--show-tail` stosuj **wyłącznie przy testowym nagraniu**: po udanym odczycie i weryfikacji
  konsola wyświetla ostatnie 70 znaków i pyta, czy to najnowsza wypowiedź. Tekst nie trafia do
  raportu. Niepewna lub negatywna odpowiedź kończy serię. 0 udanych odczytów nie daje oceny tekstu.
- `v1:no_active_recording` po wcześniejszym potwierdzeniu UIA oznacza, że czytnik v1 nie znalazł
  **widocznego i włączonego** Stop w swoim ponownym przeszukaniu. Worker próbuje wtedy v2
  tylko w oknie i zakładce potwierdzonego nagrania, z tą samą `recordingId` przed i po odczycie.
  Jeśli v2 odmówi, nie próbuje Copy. Niepotwierdzone rozwinięcie/przełączenie kończy się
  `expand_failed` / `tab_switch_failed`, zanim rozpoczną się czytniki.

### Diagnostyka układu Fireflies (tylko odczyt)

`DIAGNOSTYKA-UKLAD-FIREFLIES.cmd` zapisuje do `%LOCALAPPDATA%\FfAssistant-P0\fireflies-layout.txt`
strukturę kontrolek UI Automation w dwóch stanach (pastylka zwinięta, panel na Transcript):
typy kontrolek, flagi offscreen/enabled/fokus, dostępne wzorce i nazwy przycisków interfejsu.
Węzły tekstowe są zastępowane rodzajem i długością (bez treści wypowiedzi i nazw mówców).
Skrypt niczego nie klika, nie zmienia fokusu i nie używa schowka.

Od 0.8.3-p0.7 panel otwarty przez FF Assistant pozostaje otwarty co najmniej 2 s, zanim zostanie
zwinięty (`FF_CAPTURE_MIN_OPEN_MS`, 0 wyłącza; ta sama zasada w procesie naprawczym, liczona od
zapisu w dzienniku). To test hipotezy FF-011, nie potwierdzona przyczyna. Czas otwarcia jest
raportowany w polu diagnostycznym jako `open=<ms>`. Porównanie: `--min-open-ms 0` w
`capture-trials.mjs`.

## Wyniki rzeczywiste (Windows, Fireflies Desktop)

**25.11.2026, p0.11, Fireflies Desktop 2.0.10** (`pill-repaint-test.txt`, godz. 10:20): 6/6 cykli z potwierdzonym otwarciem i zamknięciem; **6/6 szarych**. W 3/3 `walk` odczyt `v2:ok`, w 3/3 `long` również szara. Sześć razy `after_probe=unchanged`; struktura UIA nadal obecna. Przy prawdziwym najechaniu pojawia się pasek; wygląd po zjechaniu **nieznany**. Ani odczyt v2, ani dłuższe otwarcie nie wystarczyły w tych cyklach. **p0.12: brak wyniku na Windows**, brak potwierdzenia działania flagi.

| Data | Kod | Seria | Wynik | Uwagi |
|---|---|---|---|---|
| 24.11.2026 | 3f3a619 (0.8.3-p0.2) | A1, pastylka zwinięta, 20 prób co 5 s, testowe nagranie | **0/20 OK** — każda próba `source_unconfirmed`, `chars=0`; przywrócenie potwierdzone **20/20** (`restore=restored`); fokus: 19 × `unchanged`, 1 × `not_restored` (próba 1); schowek nietknięty 20/20; czas próby ok. 1,4–1,6 s | Rozwijanie i zwijanie przez Notes działało w każdej próbie. Odczyt tekstu z układu p08 nie rozpoznał układu Fireflies (wersja wg użytkownika 2.0.9). Użytkownik zaobserwował interakcję przy ikonie lupy (Search), a nie Copy; kod w trybie domyślnym nie wywołuje ani Search, ani Copy — do wyjaśnienia diagnostyką układu (pole „keyboard focus”). Wcześniejszy przebieg przerwany ręcznie (widoczne próby 11–12: `no_active_recording`, `source_unconfirmed`). |
| 24.11.2026 | 3f3a619 / 42c417e | Obserwacja użytkownika po operacji FF Assistant | **Zamrożenie pastylki**: po operacji zwinięta pastylka zostaje szarym, pustym prostokątem i nie odświeża się sama; wraca do normy dopiero po najechaniu kursorem myszy | To objaw FF-011. Kontrola `restore=restored` (UI Automation) go **nie wykrywa** — stan w drzewie UIA jest poprawny, obraz nie. Hipoteza (niepotwierdzona): przezroczyste okno Fireflies nie jest odmalowywane, gdy stan zmienia się bez prawdziwego najechania kursorem; to tłumaczyłoby też wcześniejsze zamrożenia po Minimize. |
| 24.11.2026, 15:22 | 4129e4f (0.8.3-p0.4) | B0, `TEST-ODMRAZANIE-PASTYLKI.cmd`, 6 wariantów | **Brak danych** — każdy wariant pominięty z kodem `no_active_recording`; panel nie został ani razu otwarty, żaden wariant odświeżania nie został sprawdzony | Fireflies 2.0.9 był uruchomiony (wersja odczytana z procesu), ale skrypt nie znalazł widocznego okna Live Assist albo przycisku Stop recording. Wersja 0.8.3-p0.4 nie rozróżniała tych przypadków. Od 0.8.3-p0.5 wynik zawiera przyczynę (`detail=no_window`, `window_offscreen`, `no_assist_window,windows=N`, `no_stop_button`), a test pozwala poprawić stan i spróbować ponownie. Do powtórzenia przy trwającym nagraniu testowym. |
| 24.11.2026, 21:07 | 35781b8 (0.8.3-p0.6) | `ZBIERZ-WYNIKI-WINDOWS.cmd`: składnia + diagnostyka układu | Składnia PowerShell 5.1 **PASS** (63 skrypty, pierwsza przesłana kontrola z prawdziwego Windows). Fireflies 2.0.9. Pastylka zwinięta: odczyt v1 `no_active_recording` (przycisk Stop recording jest wtedy poza ekranem), v2 `anchors`. Panel na Transcript: v2 `ok,root=panel,tokens=94`. Okna Fireflies: 4 przy zwiniętej pastylce (w tym 1 okno klasy `FirefliesDockGlassUnderlay`), 8 przy otwartym panelu (5 takich okien) | Tylko struktura, bez treści. Szary prostokąt widoczny przy zamrożeniu najpewniej odpowiada oknu tła (`FirefliesDockGlassUnderlay`) bez narysowanej na nim zawartości pastylki — hipoteza do sprawdzenia licznikiem `ul=` z 0.8.3-p0.7. |
| 24.11.2026, 21:08 | 35781b8 (0.8.3-p0.6) | B0, test odmrażania, 6 wariantów po 1 cyklu (panel otwarty ok. 0,5 s po pokazaniu Transcript) | `none` → **szara**, `redraw` → **szara**, `framechanged` → **szara**, `resize` → **szara** (4/4 zamrożone); `hover` → „inaczej”; `hover-around` → „widać pasek przycisków”. Pomiar obrazu: `vis:base_capture_failed` we wszystkich cyklach | Zamrożenie odtwarza się powtarzalnie w krótkim cyklu. Odświeżenie okna komunikatami Win32 (`redraw`, `framechanged`, `resize`) **nie pomaga**. Komunikaty ruchu myszy zmieniają wygląd, ale zostawiają pastylkę w stanie „najechanej” (pasek przycisków) — nie nadają się jako poprawka. Pomiar obrazu nie działał: w .NET Framework `CopyFromScreen` odrzuca połączone flagi SourceCopy\|CaptureBlt (`InvalidEnumArgumentException`) — poprawione w 0.8.3-p0.7 (Win32 BitBlt). |
| 24.11.2026, 21:13 | 35781b8 (0.8.3-p0.6) | A, 5 prób co 5 s, pastylka zwinięta, testowe nagranie, bez OpenAI | **5/5 OK** (odczyt v2, `root=panel`, 313–334 elementy; odczytane 104–111 wypowiedzi, z których wybrany ograniczony fragment miał 2939–2995 znaków); przywrócenie **5/5** `restored`; fokus 4 × `unchanged`, 1 × `not_restored` (próba 1); schowek nietknięty 5/5; czas próby 2896–5392 ms; kontrola po operacji 5/5 OK (90–107 ms). Ocena operatora: końcówka = najnowsza wypowiedź (**tak**); pastylka szara po próbach: **nigdy** | Pierwszy udany odczyt z prawdziwego Fireflies przy zwiniętej pastylce. To 5 prób, nie wymagane 20. Brak zamrożenia w tych próbach przy zamrożeniu 4/4 w krótkim cyklu B0 sugeruje wpływ czasu otwarcia panelu (w próbach panel był otwarty dłużej) — hipoteza, sprawdzana w 0.8.3-p0.7 (wariant `long` w B0, `open=` w próbach). Obraz pastylki nie był mierzony (ten sam błąd `capture_failed`). |
| 24.11.2026, 21:36–21:41 CET | df007c2 (0.8.3-p0.7) | test zbiorczy, Fireflies 2.0.9 | Próby odczytu **0/20**, wszystkie `no_active_recording`, diagnostyka tylko `v1:no_active_recording` przed metrykami; `open=2000`, `restore=restored` i schowek nietknięty 20/20, 1 × `focus=not_restored` | Oba pomiary układu — także ten podpisany „Transcript” — faktycznie `collapsed/none`, Pause/Stop poza ekranem, v1 `no_active_recording`, v2 `anchors`. Próby automatyczne dotarły do v1 po potwierdzeniu stanu przez UIA; to **nie** dowód, że panel nie otworzył się 20 razy. Odpowiedź „najnowsza wypowiedź: tak” nie potwierdza sukcesu przy 0/20; „chyba wszystkie” szare to niepewna liczba. BitBlt zwrócił metryki 20/20, nie dowód responsywności. |
| 24.11.2026, 21:36–21:41 CET | df007c2 (0.8.3-p0.7) | B0, 3 krótkie / 3 długie | Wszystkie `answer=n` (szara); krótkie 1021–1106 ms, długie 3019–3053 ms, `ul=1-1-1` w 5/6 | Stare `cycle_done` nie wymagało potwierdzenia powierzchni Transcript. Brak dowodu, że dłuższy czas pomaga; wcześniejsze 5/5 udanych v2 bez zgłoszonych szarych (35781b8) nie rozstrzyga przyczyny. |
| 24.11.2026, 22:04:11 CET | 9601cb3 (0.8.3-p0.8) | `ZBIERZ-WYNIKI-WINDOWS.cmd`, jedna próba ze zwiniętej | PowerShell 5.1: **63 PASS**. `v1:no_active_recording` → `v2:ok`, 4848 ms, 51 znaków / 6 wypowiedzi / 19 elementów UIA; `restore=restored`, `verifyOk=true` (99 ms) | Schowek `untouched`; fokus `not_restored`; pastylka `normal` według operatora; `latest=not_checked`. |
| 24.11.2026, 22:06:11 CET | 9601cb3 (0.8.3-p0.8) | Odrębna próba ze zwiniętej, z oceną najnowszej wypowiedzi | `v1:no_active_recording` → `v2:ok`, 4298 ms, 51 znaków / 6 wypowiedzi / 19 elementów UIA; `restore=restored`, `verifyOk=true` (84 ms) | Schowek `untouched`; fokus `not_restored`; pastylka `normal`; `latest=yes` według operatora. |

Równe liczby w tych dwóch próbach nie dowodzą, że zwrócono identyczną lub najnowszą treść. W dwóch
próbach nie zaobserwowano szarej pastylki; to nie zastępuje odbioru FF-011.

**p0.9 (`fefc04b`), 24.11.2026 — `--compare`: 0/2, żadnego odczytu.** Jednorazowy preflight
zwrócił `transcript_tab_required`, `panel=collapsed`, `tab=none`, `active=true`;
`preflight_failed`, `porownanie=not_run`, `pastylka=not_checked`. To nie jest próba zamrożenia ani
dowód, dlaczego Transcript był zwinięty. Operator zgłosił osobno, że fizyczny ruch kursora potrafi
odwiesić pastylkę. Nie przypisujemy tego objawu do przebiegu 0/2.

**p0.10 (`baeb926`), 25.11.2026 — `RUN-PILL-POINTER-DIAG.cmd`: fazy nie ruszyły.** Na zrzutach
ekranu: `Start: recording_unconfirmed; koniec: not_checked; wniosek: not_run` (widać też koniec
wcześniejszego uruchomienia z tym samym komunikatem końcowym). Skrypt nie znalazł dokładnie jednego
aktywnego przycisku Stop recording w jedynym widocznym oknie Live Assist i zakończył się przed
pierwszą fazą. Komunikat launchera o „lokalnej polityce PowerShell” był mylący: skrypt się uruchomił.
Instrukcja kazała uruchomić ten pomiar przy **szarej** pastylce, a ta sama kontrola przy pastylce
wyglądającej normalnie (p0.8, p0.9) przechodziła. Hipoteza do sprawdzenia, nie wniosek: w stanie
„szarym” UI Automation nie pokazuje kontrolek nagrania. Wcześniejsze dane są z nią zgodne: każdy
przebieg, w którym pastylka pozostała normalna (35781b8: 5/5, p0.8: 2/2), zawierał pełny odczyt v2
przy otwartym Transcript; przebiegi z szarą pastylką (3f3a619, B0 w 35781b8 i df007c2, próby df007c2)
go nie miały. Czas otwarcia panelu tego nie wyjaśnia (`long` ok. 3 s był szary 3/3).

Reakcja w 0.8.3-p0.11 (bez zmian w produkcyjnym pobieraniu i przywracaniu):
- pomiar kursora zapisuje, co widzi UIA (`uiaBefore`/`uiaAfter`: liczby i flagi), i przy jednym
  widocznym, zwiniętym oknie Live Assist z poprawnym uchwytem wykonuje fazy także wtedy, gdy UIA nie
  potwierdza Stop recording/Notes (`window_only`); pierwsza ocena wyglądu pada przed jakimkolwiek
  wywołaniem UIA (`looks.initial`), nowy wynik `recovered_before_phases`;
- B0 porównuje domyślnie `walk` (ten sam odczyt co przy pobraniu, tekst tylko w pamięci) i `long`
  (bez odczytu, ten sam czas otwarcia), patrz niżej.

Reakcja w 0.8.3-p0.3: dodany drugi, odporny na układ odczyt tekstu bez schowka (`v2`),
kody etapów w wynikach prób i diagnostyka układu. Wymaga ponownego przebiegu A1.

## B0. FF-011 — test odmrażania pastylki (eksperyment, od 0.8.3-p0.4)

`TEST-ODMRAZANIE-PASTYLKI.cmd` to osobny, opcjonalny eksperyment, **nie** krok preflight.
Od 0.8.3-p0.8 raport zlicza tylko cykle z `open_verified` i `close_verified` dla tego samego
nagrania (potwierdzona powierzchnia Transcript i późniejsze zwinięcie). Po niepotwierdzonym
cyklu kończy przebieg i nie wymusza kolejnej próby. Od 0.8.3-p0.11 szara pastylka nie kończy
przebiegu (porównanie potrzebuje wszystkich cykli; przed każdym operator odmraża pastylkę). Gdy PowerShell
nie uruchomi skryptu, kod błędu trafia do `pill-repaint-launch-failed.txt`; nie zmieniaj polityki.
W starszych wersjach każdy cykl mógł stosować inny sposób wymuszenia odświeżenia: `none` (punkt odniesienia), `redraw`, `framechanged`, `resize`,
`hover` (komunikaty ruchu i opuszczenia myszy wysłane wyłącznie do okna Fireflies, bez ruchu
prawdziwego kursora), `hover-around`. Wynik: `%LOCALAPPDATA%\FfAssistant-P0\pill-repaint-test.txt`.
Wariant, który działa, sprawdza się potem w seriach prób: `RUN-CAPTURE-TRIALS.cmd --repaint <wariant>`.
Domyślnie (bez `--repaint` / `FF_CAPTURE_REPAINT`) żaden z tych mechanizmów nie jest używany.

Od 0.8.3-p0.5: jeśli cykl nie może się zacząć (brak nagrania, panel rozwinięty, kilka okien),
test pokazuje przyczynę i podpowiedź, pozwala poprawić stan i spróbować ponownie (do 3 razy na
wariant) albo zakończyć test (`k`). Próby odczytu raportują przyczynę braku nagrania w polu
diagnostycznym (`obs:no_stop_button` itp.), a diagnostyka układu wypisuje okna procesu Fireflies
(tytuły inne niż nazwy aplikacji są zastąpione długością).

Od 0.8.3-p0.6: pomiar obrazu zwiniętej pastylki (`FirefliesVisual.ps1`). UI Automation nie widzi
zamrożenia, więc test porównuje obraz pastylki przed operacją i po niej: piksele z prostokąta okna
Fireflies są od razu zmniejszane w pamięci do miniatury 32 × 8 w odcieniach szarości; żaden obraz
nie jest zapisywany ani wysyłany, a na zewnątrz trafiają tylko liczby, np.
`vis:d=41,c=78,s0=35,s1=3,sz=0,w=190,h=52,cur=00`:
`d` — średnia różnica jasności (0–255), `c` — procent komórek miniatury zmienionych o więcej niż 32,
`s0`/`s1` — zróżnicowanie jasności przed/po (jednolity szary prostokąt ma bardzo niskie),
`sz` — zmiana rozmiaru okna, `w`/`h` — rozmiar okna, `cur` — kursor nad pastylką przed/po.
Pomiar działa tylko przy zwiniętym panelu (bez transkrypcji na ekranie). W teście odmrażania jest
zapisywany obok odpowiedzi operatora (`before_nudge=…`, `after_nudge=…`), a w próbach odczytu jest
domyślnie włączony (`--no-visual` wyłącza). Progi **nie są jeszcze skalibrowane** — liczby służą
do kalibracji na podstawie odpowiedzi operatora i niczego nie rozstrzygają automatycznie.
Poza próbami (zwykłe użycie FF Assistant) pomiar jest wyłączony, chyba że ustawiono `FF_CAPTURE_VISUAL=1`.

Od 0.8.3-p0.7:
- pomiar obrazu kopiuje piksele przez Win32 `BitBlt` (SRCCOPY | CAPTUREBLT) zamiast
  `Graphics.CopyFromScreen`, który w Windows PowerShell 5.1 odrzucał te flagi; przy błędzie wynik
  zawiera tylko typ wyjątku, np. `vis:base_capture_failed_Win32Exception`;
- obok liczb obrazu raportowana jest liczba widocznych okien tła Fireflies
  (`FirefliesDockGlassUnderlay`): `ul=<przed>-<po>` w próbach, `ul=<przed>-<otwarty>-<po>` w B0;
- domyślny przebieg B0 to 6 cykli bez żadnego „odświeżania”, na przemian `none` (panel otwarty
  ok. 0,5 s) i `long` (ok. 2,5 s); wynik zawiera `open=<ms>`. Jeżeli `none` daje szarą pastylkę,
  a `long` normalną, byłaby to przesłanka, nie dowód przyczyny. W df007c2 oba warianty dały szarą pastylkę.
  Poprzednie warianty są nadal dostępne: `-Modes redraw,framechanged,resize,hover,hover-around`.

Od 0.8.3-p0.11:
- domyślnie 6 cykli na przemian `walk` i `long`, zaczynając od `walk`. `walk` przy otwartym
  Transcript wykonuje ten sam odczyt UIA co pobranie (`FirefliesTranscriptTokens.ps1`, bez schowka,
  bez klikania); fragmenty tekstu zostają w pamięci i są od razu porzucane, do raportu trafia tylko kod
  czytnika, np. `walk=v2:ok,root=scroll,tokens=94`. Potem panel pozostaje otwarty tak długo jak w `long`
  (łącznie ok. 2,5 s od potwierdzenia Transcript), więc oba warianty różnią się tylko odczytem;
- po odpowiedzi operatora skrypt robi migawkę UIA (tylko liczby i flagi, np.
  `uia:stop=1,en=1,off=1,notes=1,nodes=57`; przy braku okna przyczyna, np. `uia:window_offscreen`).
  Przy szarej pastylce pyta jeszcze raz, czy migawka ją zmieniła: `after_probe=unchanged|normal|unknown`.
  Migawka następuje dopiero po ocenie, więc jej nie zmienia;
- `walk` normalna i `long` szara we wszystkich cyklach byłoby mocną przesłanką, że brak odczytu przed
  zwinięciem wywołuje zamrożenie; `after_probe=normal` — że sam odczyt struktury może odwiesić pastylkę.
  Oba wyniki to nadal eksperyment, nie odbiór FF-011.

## B. FF-011 — 30 interakcji bez zamrożenia

Po serii A1, bez restartu Fireflies, 30 razy: kliknij Notes (rozwiń), poczekaj 1 s, kliknij Notes
(zwiń), sprawdź, że przycisk pauzy/stopu reaguje (najedź, nie zatrzymuj nagrania). Co 10 interakcji
wykonaj jeden odczyt Podpowiedz. Kryterium: 0 zamrożeń, pastylka widoczna i responsywna.

## C. Scenariusze negatywne (każdy raz, oczekiwany komunikat i brak wysyłki)

| Scenariusz | Jak wywołać | Oczekiwanie |
|---|---|---|
| Brak Fireflies | zamknij Fireflies | „Uruchom Fireflies Desktop.” |
| Brak nagrania | Fireflies bez nagrania | „Rozpocznij nagrywanie w Fireflies.” |
| Kilka okien | dwa okna Live Assist (jeśli możliwe) | „Wykryto kilka okien Live Assist.” |
| Pusta transkrypcja | nagranie bez mowy | brak podglądu, brak wysyłki |
| Anulowanie | Anuluj zaraz po Podpowiedz przy zwiniętej pastylce | „anulowana”, pastylka zwinięta |
| Zmiana przez użytkownika | w trakcie odczytu kliknij Notes w Fireflies | „Stan Fireflies zmienił się…”, zmiana zachowana |
| Zabicie procesu | podczas odczytu zakończ `powershell.exe` workera w Menedżerze zadań | pastylka przywrócona przez proces naprawczy lub komunikat „Nie potwierdzono przywrócenia…” |
| Awaria hosta | podczas odczytu zamknij FF Assistant, uruchom ponownie w ciągu 2 min i kliknij Podpowiedz | „Przywrócono stan Fireflies po przerwanej operacji.” |
| Konflikt skrótu | zajmij Ctrl+Alt+7 inną aplikacją (np. AutoHotkey) przed startem sesji | „Skrót Ctrl+Alt+7 jest zajęty — kliknij Podpowiedź.”; przycisk działa |
| Błąd OpenAI | zły model w `FF_OPENAI_MODEL` dla jednej próby | komunikat błędu AI, widget bez odpowiedzi |

## D. FF-049 — pełny przepływ (płatne OpenAI, z limitem)

1. Uruchom `RUN-DESKTOP-ACCEPTANCE.cmd`. Ustawia tylko dla tego procesu:
   `FF_LIVE_BUDGET_FILE=config\acceptance-budget-2026-11-24.json` (gpt-5.4-mini: 0,75 USD / 1M tokenów
   wejściowych, 4,50 USD / 1M wyjściowych wg strony modelu OpenAI z 24.11.2026; ważne do 08.12.2026;
   limit 0,10 USD na spotkanie, 0,25 USD dziennie, `maxOutputTokens: 1000`, `60 req/sesję`),
   osobny licznik `acceptance-ledger.json`.
   Klucz OpenAI pobierany jest z istniejącej zmiennej użytkownika — nie jest wyświetlany ani zmieniany.
2. **Tryb szybki (domyślny w Live po jednorazowej zgodzie sesyjnej):**
   - Pastylka zwinięta → użyj skrótów **`Ctrl+Alt+1`** (Podsumuj), **`Ctrl+Alt+2`** (Przetłumacz na francuski), **`Ctrl+Alt+3`** (Oszacuj ryzyko) oraz **`Ctrl+Alt+7`** (Odpowiedz krótko).
   - Sprawdź, czy odpowiedź pojawia się w nowej notyfikacji WPF w stylu Fireflies (formatowanie list/pogrubień, brak ucinania przy 230 znakach), wynik jest automatycznie kopiowany do schowka (`Skopiowano ✓` + `Ctrl+V`), a pastylka Fireflies pozostaje normalna (nie szara) po zwinięciu.
   - Przetestuj przełączenie innego polecenia bezpośrednio pastylką w notyfikacji WPF (ponowna analiza już pobranego fragmentu bez otwierania Fireflies) oraz otwórz **Polecenia** (`Edytor-polecen.ps1`), zapisz zmianę i potwierdź przeładowanie w aktywnej sesji.
3. **Tryb z podglądem (po odznaczeniu „Tryb szybki”):**
   - Pastylka zwinięta → kliknij **Podpowiedź** lub skrót → sprawdź podgląd (najnowsza wypowiedź) → **Wyślij do OpenAI** → odpowiedź w notyfikacji WPF → pastylka zwinięta.
   - Odrzuć/anuluj jeden podgląd: brak wysyłki do OpenAI.

## Formularz wyników

| Test | Data | Wersja FF / kod (SHA) | Warunki | Próby | Wynik | Uwagi |
|---|---|---|---|---|---|---|
| A1 |  |  |  | /20 |  |  |
| A2 |  |  |  | /20 |  |  |
| A3 |  |  |  |  |  |  |
| B |  |  |  | /30 |  |  |
| C |  |  |  |  |  |  |
| D Tryb szybki (3 polecenia + pastylka WPF) |  |  |  |  |  |  |
| D Podgląd + anulowanie |  |  |  |  |  |  |
