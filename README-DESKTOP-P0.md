# FF Assistant 0.8.3-p0.12 — Desktop MVP / Odbiór na Windows

Paczka testowo-odbiorowa integracji z **Fireflies Desktop**, **OpenAI Responses API**, **Command Studio** i nowoczesną kartą powiadomień **WPF**. Wymaga dostępnych w `PATH`: **Windows PowerShell 5.1** oraz **Node.js 20+**.

## 1. Instalacja, aktualizacja i rollback (`FF-045` / `FF-046`)

- **Świeża instalacja:** uruchom **`INSTALL-DESKTOP-P0.cmd`** (instaluje do `%LOCALAPPDATA%\Programs\FfAssistant-P0\<wersja>-<sha>`, zapisuje `INSTALL-CHECKSUMS.sha256` i nie nadpisuje `%LOCALAPPDATA%\FirefliesGPT-v4` ani `%LOCALAPPDATA%\FfAssistant-P0\commands.json`).
- **Aktualizacja bez utraty poleceń:** `powershell -NoProfile -File scripts\Install-DesktopP0.ps1 -Update`
- **Cofnięcie (rollback) do poprzedniej wersji:** `powershell -NoProfile -File scripts\Install-DesktopP0.ps1 -Rollback`
- **Opcjonalny autostart z Windows (opt-in):** dodaj parametr `-Autostart` (lub `-DisableAutostart`, aby wyłączyć).

## 2. Konfiguracja OpenAI, Logitech Options+ i skrótów (`FF-047`)

1. **Klucz OpenAI:** zapisz w zmiennej środowiskowej użytkownika `OPENAI_API_KEY` (nigdy nie wpisuj go do repozytorium ani `commands.json`).
2. **Polecenia i skróty (Command Studio):** kliknij przycisk **Polecenia** w aplikacji (otwiera `Edytor-polecen.ps1`).
   - Domyślne polecenia: `Podsumuj` (`Ctrl+Alt+1`), `Przetłumacz na francuski` (`Ctrl+Alt+2`), `Oszacuj ryzyko` (`Ctrl+Alt+3`), `Odpowiedz krótko` (`Ctrl+Alt+7`).
   - Kliknij **Nagraj skrót**, aby przechwycić kombinację `Ctrl+Alt+(Shift)+klawisz` (`Esc` anuluje nagrywanie). Edytor wykrywa konflikty między poleceniami i ostrzega o kolizji z polskim `AltGr` (`Ctrl+Alt+litera`).
   - Dostępne są też **Duplikuj**, **Importuj**, **Eksportuj** (bez sekretów) oraz **Cofnij .bak**.
3. **Logitech Options+:** przypnij dowolny przycisk myszy/klawiatury Logitech do akcji *Skrót klawiaturowy* (`Keyboard shortcut`), np. `Ctrl+Alt+1` lub `Ctrl+Alt+7`. Skróty działają globalnie z dowolnego okna, dopóki sesja Desktop w `FF Assistant` jest połączona.

## 3. Uruchomienie i przepływ pracy

- **Uruchomienie Fireflies z flagą FF-011 (1 klik):** uruchom **`START-FIREFLIES-FF011.cmd`** (automatycznie wybiera najnowszą zaufaną instalację `Fireflies.ai`, startuje z `--disable-features=CalculateNativeWinOcclusion`, a przy bezczynnym procesie w zasobniku bezpiecznie go restartuje; nigdy nie przerywa aktywnego nagrania).
- **Test z prawdziwym Fireflies + OpenAI (z limitem budżetu sesji):** uruchom **`RUN-DESKTOP-ACCEPTANCE.cmd`** (lub **`RUN-DESKTOP-P0.cmd`**), kliknij **Uruchom Desktop** (w trybie Live host sprawdza/uruchamia bezpiecznie Fireflies przez `Start-FirefliesWithFlag.ps1 -EnsureOnly`).
  - **Tryb szybki (domyślny w Live):** pojedynczy skrót -> odczyt pastylki -> OpenAI -> wynik w karcie WPF + automatyczne kopiowanie do schowka.
  - **Tryb podglądu i wycinka (`FF-027`):** odznacz *Tryb szybki*, aby zobaczyć przechwycony tekst w oknie przed wysłaniem. Możesz zaznaczyć wycinek myszą -> **Wyślij zaznaczenie** (albo **Całość**, by wrócić do oryginału) -> **Wyślij do OpenAI**.
  - **Karta WPF i Pełny wynik Markdown (`FF-080` / `FF-085`):** po otrzymaniu wyniku możesz przełączać polecenia pigułkami bez ponownego czytania pastylki, przeciągać kartę między monitorami (`FF-079`) lub kliknąć **Pełny wynik**, aby otworzyć widok Markdown z przyciskami **Kopiuj tekst** i **Kopiuj Markdown**.
- **Test offline (bez Fireflies i bez opłat OpenAI):** uruchom **`RUN-DESKTOP-P0-OFFLINE.cmd`**.

## 4. V1.1 — Notion Knowledge Engine (`FF-171`–`FF-182`, opt-in)

1. **Token Notion (tylko odczyt, DPAPI):** otwórz aplikację w trybie Desktop, kliknij przycisk **Wiedza (Notion)** -> **Źródła i bezpieczeństwo**, wklej swój Internal Integration Token Notion (`ntn_...` / `secret_...` z dostępem wyłącznie Read content) i kliknij **Zapisz (DPAPI)** (zapisywany zaszyfrowanie w `%LOCALAPPDATA%\FfAssistant-P0\notion-token.dpapi`, nigdy w repozytorium ani `commands.json`).
2. **Dostęp do Notion (`Connections`):** domyślnie obowiązuje **Tylko wybrana allowlista źródeł**. Dodaj wybrane strony lub bazy i udostępnij je integracji w Notion przez **`•••` -> Connections**. Szerszy tryb **Całe Notion udostępnione tokenowi** (`accessScope = "workspace"`) wymaga jawnego wyboru i obejmuje strony widoczne dla tokenu. Brak lub błąd konfiguracji nie włącza tego trybu. Indeks wiedzy działa w pamięci RAM sesji; okno **Wiedza** sygnalizuje niepełny indeks, ograniczenie `429` oraz osiągnięcie limitów (2000 stron / 250 bloków), chroniąc poprzedni kompletny indeks przed nadpisaniem przez częściowy sync.
3. **Polecenia, własne pytanie `+ Notion` i cytowania:** w **Command Studio** (`Polecenia`) każde polecenie ma domyślnie `UseNotion = false`, aby nie zmieniać opóźnienia klasycznych skrótów. Możesz włączyć **Użyj bazy wiedzy Notion** na wybranym skrócie (np. `Ctrl+Alt+7`), dodać szablon `notion-context`, przełączyć pill **`+ Notion`** przy polu **Własne pytanie (`Ctrl+Alt+Q`)** na karcie lub użyć **Zapytaj AI** bezpośrednio w oknie **Wiedza** (także przed spotkaniem). Wyszukiwanie łączy treść pytania z transkrypcją, obsługuje tabele oraz relacje bazodanowe, a przy wieloznacznym kliencie pozwala wybrać klienta jednym kliknięciem na karcie. W zakładce **Źródła i bezpieczeństwo** dostępny jest też przycisk **Wykryj źródła** (`/v1/search`) i mapowanie kolumn bazy.

## 5. Kontrola selektorów Fireflies i porządek CI (`FF-060`, `FF-070`, `FF-140`)

- **Wykrywanie aktualizacji Fireflies (`FF-070`):** po aktualizacji `Fireflies Desktop` uruchom `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\Test-FirefliesSelectorHealth.ps1` (lub `ci\test-fireflies-selectors.ps1`), aby potwierdzić zgodność selektorów UIA. Jeśli nowa wersja Fireflies zmieni układ interfejsu, aplikacja zatrzyma odczyt *fail-closed* i wskaże ręczny przycisk **Copy** w Fireflies.
- **Rozpoznawanie sesji (`FF-060`):** `meeting-identity.mjs` izoluje koszyki budżetu i kontekst przy zmianie nagrania w trakcie tej samej sesji Desktop (zero zapisu transkrypcji).

Szczegółowa procedura serii odbiorowych (`FF-009`, `FF-010`, `FF-011`, `FF-049`) znajduje się w `docs/WINDOWS-ACCEPTANCE.md` oraz `FF-P0-STAN-I-ODBIOR.md`.
