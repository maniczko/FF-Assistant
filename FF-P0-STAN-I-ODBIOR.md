# FF Assistant P0 — dziennik stanu prac i odbioru

## 28.11.2026 (wieczór) — Zielone GitHub Actions CI (`dcd3d6f`, `bdef72c`) i pakiet przekazania dla GPT

- **Naprawa kompatybilności Node 22 oraz PowerShell 5.1 `GetNewClosure()`:**
  - `dcd3d6f`: utrzymanie aktywnej pętli zdarzeń Node 22 przy `unref`/timeoutach w `integration/tests/{ff011-profile,openai-hint-client,security-emotion-resilience}.test.mjs`.
  - `bdef72c`: globalny eksport (`function global:...`) helperów UI/Commands/DPAPI/Notion w `apps/desktop-windows-test/{Commands,LiveManualUi,PremiumWidget,WpfNotification}.ps1` oraz `scripts/{ApiSecretStore,NotionKnowledgeWindow}.ps1`, aby callbacki `.GetNewClosure()` w Windows PowerShell 5.1 miały dostęp do funkcji pomocniczych.
- **Zielone GitHub Actions CI (`maniczko/FF-Assistant` przełączone na PUBLIC, PR #2):**
  - Runy `bdef72c` (`#46186105008` `pull_request` i `#46186099518` `push`) przeszły **w 100%** w obu zadaniach: `Node 22 offline tests, secret guard & source provenance` (Ubuntu, pełne `integration/tests/*.test.mjs` oraz `modules/live-copilot` 41/41) i `Windows PowerShell 5.1 full CI, UI contracts & QA smoke` (wszystkie 18 kroków, w tym `npm test`, `parse-powershell.ps1`, 14 skryptów `ci/*.ps1`, `windows-qa --smoke` i `Preflight-Windows.ps1`).
- **Przekazanie prac dla GPT (`docs/HANDOVER-GPT.md`):** przygotowano uaktualniony dokument przekazania z mapą repozytorium, bilansem dowodów i listą pozostałych bramek odbiorowych na żywym Windows/Notion.
- **Zakres nadal otwarty (bez zmian reguł release gate):** `FF-182` (test live z prawdziwym tokenem Notion w `Wiedza (Notion)` przeciw `416e1de1-f67a-8003-bce0-ff431967e1d3`), formalne serie live Windows (`FF-009`, `FF-010`, `FF-011`, `FF-049`, `FF-156`, `FF-159`, `FF-164`, `FF-170`, `FF-050`), wielomonitorowy focus (`FF-078`/`FF-079`/`FF-088`), fizyczny przycisk Logitech (`FF-022`/`FF-083`), restart Windows (`FF-013`/`FF-046`) oraz lokalna aktualizacja zainstalowanego pakietu przez `Install-DesktopP0.ps1 -Update` do aktualnego HEAD.

## 28.11.2026 — Porządek wydaniowy CI (`FF-140`, `FF-142`, `FF-050`) oraz stabilne meeting ID / selektory Fireflies (`FF-060`, `FF-070`)

- **Stabilny identyfikator spotkania i granice sesji (`FF-060`):** dodano ulotny resolver w RAM (`integration/capture/meeting-identity.mjs`) łączący opcjonalny jawny URL/UUID Fireflies (`Get-FfExplicitMeetingIdHint` w `scripts/FirefliesUiaCommon.ps1` + `FirefliesCaptureWorker.ps1`, w aktualnym Desktop `2.0.9`–`2.0.11` opcjonalny) z nieodwracalnymi skrótami SHA-256 nakładających się wypowiedzi i `sourceId`. Zmiana nagrania automatycznie przydziela nowy koszyk `meetingId` w `DesktopSession`, `LiveBudgetGuard` i `NotionService` (`epoch++`) bez zapisywania treści transkrypcji na dysk.
- **Odporność na aktualizacje Fireflies i kontrola selektorów (`FF-070`):** dodano `scripts/Test-FirefliesSelectorHealth.ps1` + `ci/test-fireflies-selectors.ps1` oraz śledzenie wersji (`app-2.0.9`, `2.0.10`, `2.0.11`+) w `Start-FirefliesWithFlag.ps1` (`fireflies-version-state.json`) i kontrolowane komunikaty ręcznego kopiowania `Copy` w `LiveManualUi.ps1` przy utracie układu UIA (`selector_contract_broken` / `source_unconfirmed`).
- **Porządek wydaniowy i GitHub Actions (`FF-140`, `FF-142`, `FF-050`):** dodano `ci/verify-secrets.mjs`, szablon `.github/pull_request_template.md` oraz rozszerzono `.github/workflows/ci.yml` o pełną matrycę Ubuntu + Windows PowerShell 5.1 (wszystkie testy Node, 14 skryptów CI PowerShell, `windows-qa --smoke` i `Preflight-Windows.ps1`).

## 28.11.2026 — V1.1 Notion Knowledge Engine (`FF-171`–`FF-177`, `FF-180`–`FF-182`): implementacja i weryfikacja offline/GUI

- **Zakres V1.1 (`REQ-N01`–`REQ-N08`, `REQ-N11`–`REQ-N16`):** wdrożono wyłącznie-odczytowego klienta REST Notion (`integration/notion/notion-client.mjs` — `GET`, `/search` dla trybu `workspace` oraz `/databases|/data_sources/*/query` dla `allowlist`, unieważnienie po `401`/`403`, retry `429`), parser stron potomnych Fireflies + wierszy baz (`integration/notion/fireflies-note-parser.mjs`), ulotny indeks wiedzy w pamięci RAM (`integration/notion/knowledge-index.mjs` z filtrem klienta przed rankingiem, hybrydowym wyszukiwaniem PL/EN/FR i detekcją konfliktów), koordynator `notion-service.mjs`, moduł `notion-privacy.mjs` (izolacja `<SOURCE_TEXT>` vs `<NOTION_CONTEXT>`, allowlista HTTPS Notion URL, redakcja tokenów/treści) oraz szyfrowany magazyn tokenu Notion w `scripts/ApiSecretStore.ps1` (`DPAPI`). Domyślnie tryb **Całe Notion udostępnione tokenowi** (`workspace` przez Connections) z możliwością zawężenia do allowlisty stron/baz.
- **UI Desktop i Command Studio:** dodano przycisk **Wiedza (Notion)** oraz przeglądarkę `scripts/NotionKnowledgeWindow.ps1` (wyszukiwarka RAM, przypięcie klienta, edytor allowlisty, przycisk 1-klik dla `Ctrl+Alt+7 + Notion`, magazyn DPAPI), opcje `UseNotion`/`NotionMode`/`NotionLimit` i szablon `notion-context` w `Commands.ps1` / `Edytor-polecen.ps1` (domyślnie `UseNotion=false` bez wpływu na klasyczne skróty) oraz bezpieczne klikalne źródła `[N1]` w `WpfNotification.ps1` i oknie **Pełny wynik**.
- **Stan odbioru i zakres pozostały do próby z prawdziwym Notion:** testy jednostkowe/integracyjne Node (mock REST Notion, 30-zapytaniowy test PL/EN/FR, benchmark 1000 notatek, 20 prób izolacji międzyklientowej, PrivacyGate i worker `--desktop-demo`) oraz testy PowerShell 5.1 (DPAPI, Command Studio, przeglądarka WPF `Wiedza`) weryfikują zachowanie w środowisku testowym i offline. Końcowy odbiór `FF-182` z prawdziwym tokenem integracji Notion (`Live` + strona `416e1de1-f67a-8003-bce0-ff431967e1d3`) pozostaje otwarty (`W testach`) do pierwszej próby użytkownika na własnym tokenie. Funkcje `FF-178` / `FF-179` (`V1.2`) pozostają poza zakresem V1.1 w backlogu.

## 28.11.2026 — Optymalizacje Stage 1+2, UIA 2.0.11 i 1-klik launcher FF-011

- **Wydajność capture/OpenAI (Stage 1 + bezpieczny Stage 2):** odczyt `V2-first` z ograniczonym ogonem (`600` węzłów / `36000` znaków), buforowanie warunków i `CacheRequest` UIA, filtrowanie `-WindowId`/`-SkipTabName` w `Get-FfObservation`, przyspieszony `Invoke-FfDirectMinimizeCollapse` oraz poprawiona detekcja gniazda TLS i prewarm przy starcie `--desktop`.
- **Odporność UIA i `FF-011` na Fireflies Desktop `2.0.11`:** zdiagnozowano przyczynę `[obs:no_stop_button]` (uruchomienie bez `--disable-features=CalculateNativeWinOcclusion` oraz stan zwiniętej pastylki), dodano `Find-FfSurfaceNamedFallback`, `Invoke-FfHoverWake` i numeryczną sondę `Get-FfStopMissingProbe`.
- **Launcher 1-klik FF-011:** dodano `START-FIREFLIES-FF011.cmd` + `scripts/Start-FirefliesWithFlag.ps1` (wybór najnowszej podpisanej przez `Fireflies.ai` wersji bez błędu `ambiguous_image`, bezpieczny restart tylko bez aktywnego nagrania) oraz wywołanie `-EnsureOnly` w `Start-Windows-LiveManual.ps1`.
- **Potwierdzenie live i dalsze kroki:** po starcie Fireflies `2.0.11` z flagą przez `PROFIL-FIREFLIES.cmd` ręczny test E2E (odczyt + podpowiedź OpenAI SSE) zadziałał poprawnie. Do formalnego zamknięcia bramek `FF-156`, `FF-159`, `FF-164` i `FF-170` pozostaje zapis pomiarów (`FF-041-pomiary.json`) / seria prób live z `FF_LATENCY=1` i `FF_CAPTURE_VISUAL=1`.

## 25.11.2026 — FF-011: kandydat p0.12, odbiór Windows otwarty

**Ostatni wynik z urządzenia** (`pill-repaint-test.txt`, 10:20, Fireflies Desktop 2.0.10, p0.11): 6/6 zwinięć skończyło się szarą pastylką przy poprawnej strukturze. Wszystkie 3 `walk` dotarły do `v2:ok`; wszystkie 3 `long` również były szare; 6/6 `after_probe=unchanged`. Fizyczne najechanie pokazuje pasek. Po zjechaniu brak obserwacji — nie jest to potwierdzone odblokowanie.

**Zmiana w p0.12:** `PROFIL-FIREFLIES.cmd` uruchamia zaufaną lokalną instalację w nowej sesji aplikacji z argumentem `--disable-features=CalculateNativeWinOcclusion` albo — dla porównania — bez argumentów. Profil nie korzysta z produkcyjnego dziennika do zapisu ani odzyskiwania. Reader działa jak dotąd w zwykłym FF Assistant; tylko próba ma własny chroniony katalog i zachowuje nieodzyskany dziennik. Wynik pozytywny jest ogłaszany po zapisie raportu. To zmiana sposobu startu, nie modyfikacja aplikacji ani zastąpienie produkcyjnego odczytu diagnostyką. [Instrukcja i interpretacja pojedynczej próby](docs/WINDOWS-ACCEPTANCE.md#ff-011-p012--jeden-start-jedna-próba-zacznij-tutaj).

**Weryfikacja lokalna p0.12:** pełny `npm test` na Linux, Node v24.22.1: Live 41/41, integracyjne 236/238 zaliczonych, 2 pominięte (wyłącznie Windows), 0 błędów. Kodowanie 66 skryptów PowerShell i obie kontrole integralności źródeł przeszły. Testy obejmowały m.in. produkcyjny dziennik pojawiający się po ostatnim sprawdzeniu, odzyskanie i zachowanie własnego dziennika, odmowę zapisu raportu, pustą odpowiedź o wydawcy oraz start przez alias ścieżki. Nie uruchamiano Fireflies. Natywny test PowerShell 5.1 z fikcyjnymi rekordami CIM i katalogiem testowym (atrybuty, ACL) pozostaje do wykonania na Windows.

**Status:** brak rzeczywistego uruchomienia profilu, nagrania i wyniku A/B na Windows dla p0.12. Potwierdzenie argumentu nie dowodzi, że Fireflies honoruje flagę. Nie zamykamy FF-011. Następny krok: jedna próba z flagą między nagraniami; kontrola bez flagi jest dobrowolna i wymaga osobnej sesji.

## Stan paczki 0.8.2-p0.1 — 24.11.2026

Paczka instalacyjna jest kandydatem do odbioru. Przycisk i skrót używają jednego przepływu. Odczyt korzysta z UIA TextPattern na podstawie układu kontrolek i uporządkowanych wierszy z czasem wypowiedzi. Działa w osobnym procesie, który host zamyka po przekroczeniu limitu. Fragment jest wyświetlany w oknie FF Assistant. Jednorazowa akceptacja jest powiązana z podglądem, a przed wysłaniem aplikacja sprawdza ponownie źródło i kontekst. Wynik trafia do istniejącego widgetu. Tryb eksperymentalny używa własnego katalogu ustawień.

| Weryfikacja | Status | Dowód albo przeszkoda |
| --- | --- | --- |
| Regresja offline | PASS | Zestaw Node obejmuje rozpoznawanie wierszy, odrzucanie przypadków niejednoznacznych, restart zablokowanego workera, zatwierdzenie i blokadę duplikatów. |
| Interfejs WinForms z danymi testowymi | PASS | Test uruchamia przycisk, podgląd, anulowanie, ponowną próbę, akceptację i widget. |
| Brak Fireflies | PASS | Rzeczywisty proces odczytu zwraca fireflies_not_running. |
| Rozwinięta pastylka 20/20 | BLOCKED | Oddzielna sesja powłoki widzi brak procesu Fireflies. W sesji użytkownika czekamy na test z treścią wyłącznie syntetyczną. Walidacja układu rzeczywistych wierszy pozostaje otwarta. |
| Zwinięta pastylka 20/20 i przywracanie | BLOCKED | Brak potwierdzonej ścieżki odczytu lub bezpiecznego rozwijania. Aplikacja prosi o otwarcie Transcript. |
| Fokus 20/20, skrót 20/20, zamrażanie | BLOCKED | Wymagają serii prób w sesji z Fireflies. |
| API i widget dla tej samej rzeczywistej transkrypcji | BLOCKED | W tej iteracji 0 żądań do OpenAI. Poprzedni osobny test łączności zakończył się HTTP 200 i zużyciem 12 tokenów wejściowych oraz 5 wyjściowych. |
| Restart Windows | BLOCKED | Nie wykonano restartu. Skrót jest rejestrowany po ręcznym uruchomieniu sesji Desktop. |

Założenie do sprawdzenia w Fireflies to lista wierszy oddzielanych elementami Image, z etykietą mówcy, czasem i tekstem. Nowy układ lub dodatkowe elementy mogą dać source_unconfirmed. Przed uznaniem odbioru za zaliczony trzeba porównać dokładny podgląd, kolejność i najnowsze pytanie z syntetyczną sesją.

## Historia diagnostyki

**Status: NIEUKOŃCZONE.** To jest migawka kodu do dalszych prac, a nie gotowy instalator ani naprawiona integracja desktopowa. Nie używać do spotkań jako potwierdzonego rozwiązania.

Aktualizacja 24.11: dołączono wcześniejszy syntetyczny koordynator capture i prototyp przepływu z jawnym zatwierdzeniem konkretnego tekstu przez PrivacyGate. Testy tych elementów: 14/14 PASS na danych syntetycznych. Dostępna jest diagnostyka `DIAGNOSTYKA-FIREFLIES-P0.cmd`. Kontrola wykryła processCount=0. Żaden z prototypów nie jest rzeczywistym adapterem ani nie jest podłączony do widgetu; odbiór pozostaje BLOCKED.

Aktualizacja diagnostyki na komputerze użytkownika 24.11: Fireflies działa (11 procesów, 2 okna, 1 aktywne nagranie). W stanie zwiniętym diagnostyka nie wykryła Copy ani Transcript. W rozwiniętym widoku Transcript w tym samym dokumencie Live Assist są Stop recording, Copy, Transcript i Search; Copy i Transcript udostępniają InvokePattern. Test syntetyczny `ci/test-observed-fireflies-selection.ps1` potwierdza, że istniejąca reguła akceptuje taki zestaw i odrzuca zwinięty lub niejednoznaczny. Nie uruchomiono kopiowania ani nie potwierdzono zachowania schowka, fokusu i pastylki. Skrypt z poprzedniej diagnostyki wykonanej w odizolowanym środowisku nie widział procesu mimo jego obecności w sesji użytkownika.

Odzyskano `Documents/Codex/2026-11-21/new-chat/FirefliesCopy/copy.ps1`. Stara wersja szukała kontrolek w całym oknie, rozwijała Notes, zawsze wywoływała Transcript i po kopiowaniu próbowała użyć Minimize; nie zachowywała wcześniejszej zawartości schowka. Nowsza wersja wymaga jednego dokumentu z aktywnym nagrywaniem, Transcript, Search i Copy, oraz celowo nie zwija otwartej pastylki z uwagi na wcześniejsze zawieszenia. Obie wersje uznają zmianę schowka i niepusty tekst za sukces, co nie dowodzi pochodzenia. Nowy prototyp Get-FirefliesTranscript obsługuje tylko już rozwiniętą pastylkę i próbuje przywrócić schowek; jego działanie, opóźnione operacje schowka, równoległe zmiany i wszystkie formaty danych nie zostały zweryfikowane. Nie jest on podłączony do aplikacji ani gotowy do testów produkcyjnych.

Kolejna aktualizacja: prototyp nie zwraca już tekstu jako potwierdzonego, jeśli ma wyłącznie heurystykę zmiany schowka; zwraca source_unconfirmed. Worker desktopowy wymaga jawnego pola privacyApproved=true, jednak sam znacznik nie zastępuje implementacji i integracji rzeczywistego PrivacyGate. Test syntetyczny sprawdza odrzucenie niezatwierdzonej wiadomości i jedno żądanie po zatwierdzeniu. Rzeczywiste wywołania OpenAI: 0. Klucz istnieje w zakresie użytkownika, ale nie ma skonfigurowanego pliku limitu; sieć środowiska dopuszcza tylko wskazane domeny, bez api.openai.com. Kopiowanie w prawdziwym Windows nadal nie jest zweryfikowane; zagrożenia związane z opóźnionym zapisem i przechowaniem wszystkich formatów schowka pozostają otwarte.

Aktualizacja testu API 24.11: po wyraźnej zgodzie użytkownika wykonano trzy próby HTTP z krótkim syntetycznym wejściem. Dwie pierwsze dla gpt-4.1-nano zakończyły się HTTP 404 model_not_found, bez informacji o zużyciu; druga służyła ustaleniu kodu błędu. Trzecia próba, z modelem gpt-5.4-mini używanym w konfiguracji projektu, zakończyła się HTTP 200 i completed; API zwróciło 12 tokenów wejściowych, 5 wyjściowych, razem 17. API nie zwróciło kosztu. Był to osobny test łączności, nie pełny przepływ Fireflies → widget; mechanizm limitu istniejącego workera nie był w tym teście użyty.

Kolejna kontrola wykazała, że prototyp wywoływał Copy i mógł zmienić schowek mimo iż zawsze odrzucał wynik jako source_unconfirmed. Wyłączono ten efekt uboczny: prototyp nie wywołuje Copy i nie czyta ani nie zapisuje schowka. To zabezpieczenie, nie ukończony adapter. Wywołania UIA służące znalezieniu kontrolek nadal mogą się blokować; brak gwarancji timeout. Testy offline pipeline, worker i PrivacyGate 9/9 PASS, nie są odbiorem Windows.

Test znacznika tekstowego użytkownika: TextPattern wykrył znacznik 2468 w dwóch kontrolkach typu Text dokumentu Live Assist, jednej widocznej i jednej offscreen. Test wykazuje możliwość znalezienia fragmentu bez schowka, nie wskazuje stabilnego selektora kontenera ani nie dowodzi poprawnego odczytu pełnej lub najnowszej transkrypcji. Podane indeksy potomków są zmienne i nie mogą być selektorem produkcyjnym. Dla kolejnych prób wymagane odrębne nagranie wyłącznie syntetyczne; w widocznym kontekście poprzedniego testu były także inne wypowiedzi. Tekst w tym teście był przetwarzany wyłącznie w pamięci, bez wyjścia do logu lub API.

W kolejnym nagraniu testowym wykryto pojedynczą widoczną kontrolkę Text z markerem, w dokumencie Live Assist, pod pięcioma widocznymi przodkami typu Group. Jest to dowód odczytu jednego znacznika bez schowka, ale typ Group nie identyfikuje unikalnie kontenera, a indeks 23 nie jest stabilnym selektorem. Brak dowodu, że można odczytać wszystkie wypowiedzi lub wybrać właściwy fragment przy zmianach treści. Nie podłączać tej obserwacji bezpośrednio do wysyłki. Realny capture 20/20 i pełny przepływ nadal BLOCKED.

Kolejny wynik użytkownika po dodaniu wypowiedzi: ten sam syntetyczny znacznik został wykryty jako offscreen, mimo że był powyżej widocznego obszaru przewijania. To potwierdza dostępność tego fragmentu przez TextPattern poza widokiem, ale nie kompletny dostęp do wcześniejszych wypowiedzi ani stabilne rozpoznanie kontenera. Jeden z przodków zawiera wiele kontrolek Text, więc sam typ Group i liczba dzieci nie stanowią jednoznacznej identyfikacji transkrypcji. Rozszerzono metadane diagnostyczne o liczniki znanych kontrolek w kolejnych przodkach, bez ujawniania nazw innych elementów lub treści transkrypcji.

Następny wynik: najbliższy badany rodzic znacznika nie zawiera kontrolek Transcript, Search i Copy, natomiast następny przodek zawiera każdą z nich po jednej. To obiecująca relacja strukturalna; nie dowodzi, że w tej grupie jest dokładnie jeden kontener transkrypcji, ani że zawiera on wyłącznie wypowiedzi. Nie zastępuje walidacji i nie potwierdza możliwości wysłania tekstu. Próbny syntetyczny test takiej hipotezy nie jest testem rzeczywistego adaptera ani odbiorem.

## Ustalenia z analizy kodu

* `Copy-Transcript.ps1` zwraca kod 0 po zmianie numeru sekwencji schowka i wykryciu niepustego tekstu. Nie dowodzi, że tekst pochodzi z właściwej transkrypcji ani że jest kompletny. Nie zabezpiecza i nie przywraca schowka.
* W przypadku zwiniętej pastylki skrypt może ją rozwinąć i celowo nie zwija jej z powrotem: w komentarzu wskazano wcześniejsze zamrożenia. Nie spełnia to kryterium zachowania stanu.
* Ten skrypt wymaga dokładnych nazw, typów kontrolek oraz jednego kandydata UIA. Wyjątki i różne niespełnione warunki są sprowadzane do tego samego komunikatu o otwarciu transkrypcji, więc nie pozwalają ustalić rzeczywistej przyczyny konkretnego błędu bez diagnostyki aktywnej aplikacji.
* Host Premium ukrywa i wyłącza poprzednie przyciski capture; jego akcja Podpowiedz wysyła komendę `hint` do sesji demonstracyjnej albo Realtime. Istnieje osobny worker `--desktop`, ale nie jest połączony z tym przyciskiem ani skrótem. Nie stwierdzono kompletnej ścieżki desktop → widget.
* Wcześniejszy `copy.ps1` odnaleziono lokalnie i porównano; nadal nie potwierdzono przyczyny konkretnego błędu na uruchomionej aplikacji.

## Wykonane

* Odseparowana gałąź z migawką wcześniejszych niezacommitowanych zmian Premium; pierwotny katalog pozostał nietknięty.
* Funkcja ograniczająca aktualny kontekst próbuje rozpoczynać go na granicy zdania, zachowuje końcowe pytanie i chroni pary UTF-16. Dla bardzo długiej wypowiedzi bez granicy zdania stosuje ograniczony fragment końcowy.
* Testy offline: 41 testów modułu i 111 testów integracyjnych PASS; w tym testy kontekstu, pojedynczego żądania oraz anulowania i nieaktualnych odpowiedzi. Są to testy syntetyczne, nie odbiór Fireflies.

## Wyniki odbioru

| Obszar | Status | Dowód / ograniczenie |
| --- | --- | --- |
| Wybór kontekstu i testy syntetyczne | PASS | `npm test` 41 + 111 |
| Dotychczasowa implementacja capture | FAIL | brak gwarancji źródła i przywrócenia stanu pastylki |
| Podłączenie capture do Podpowiedz i Ctrl+Alt+7 | FAIL | host wysyła komendę `hint`, worker desktop nie jest podłączony |
| Fireflies rozwinięty i zwinięty, 20/20 | BLOCKED | proces Fireflies niewidoczny w środowisku testowym |
| Fokus, zamrożenia, schowek i restart Windows | BLOCKED | brak rzeczywistego środowiska spotkania i testów odbiorczych |
| Płatne API i firmowe dane | BLOCKED | bez odrębnej zgody nie wykonywano wywołań i nie używano firmowych transkrypcji |
| Gotowa paczka do instalacji | BLOCKED | nie istnieje ukończona implementacja spełniająca Definition of Done |

## Prace pozostałe

Zweryfikować i poprawić prototyp adaptera oraz ochrony schowka, rozwiązać bezpieczne przywrócenie zwiniętej pastylki, połączyć adapter z hostem i mechanizmem prywatności oraz zrealizować testy 20/20 na realnym Windows. Dopiero po uzyskaniu odrębnej zgody przeprowadzić płatną próbę OpenAI i test końcowy całego przepływu.
