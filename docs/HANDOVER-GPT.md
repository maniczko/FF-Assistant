# FF Assistant — Pakiet przekazania prac dla GPT (stan na 28.11.2026)

Ten dokument jest kanonicznym punktem startowym dla kolejnego agenta (GPT) przejmującego prace nad **FF Assistant**. Został zsynchronizowany z repozytorium GitHub oraz bazami Notion.

---

## 1. Repozytorium, gałęzie i stan GitHub

- **Repozytorium kanoniczne:** `https://github.com/maniczko/FF-Assistant` (**uwaga: repozytorium jest PUBLICZNE** — zmieniono widoczność na publiczną 28.11.2026, aby odblokować minuty GitHub Actions; obowiązuje bezwzględny zakaz umieszczania tokenów, plików `.dpapi`, zrzutów danych i transkrypcji w repo).
- **Gałąź robocza:** `feat/ff-009-recoverable-capture`
- **Aktywny Draft PR:** `https://github.com/maniczko/FF-Assistant/pull/2` (`feat/ff-009-recoverable-capture` → `main`)
- **Gałąź `main`:** `e44a1b3` (*Initial commit*) — **nadal nietknięta**, brak merge do czasu zakończenia odbioru na docelowym Windows i wyraźnej zgody właściciela (`FF-142`).
- **PR #1 (`import/local-snapshots-20261124`):** archiwalny draft z importem początkowych migawek (nie scalać).
- **Wersja pakietu:** `0.8.3-p0.12` (`BUILD.json`, `package.json`).

### Ostatnie kluczowe commity na `feat/ff-009-recoverable-capture`

- `b7a5bc2` — Stage 1+2 latency, poprawki UIA dla Fireflies Desktop `2.0.11` (`[obs:no_stop_button]`) i 1-klikowy launcher `START-FIREFLIES-FF011.cmd` / `scripts/Start-FirefliesWithFlag.ps1`.
- `8245e3e` — Wdrożenie **V1.1 Notion Knowledge Engine** (`FF-171`–`FF-177`, `FF-180`–`FF-182`).
- `fff0f2d` — Tryb **Całe Notion udostępnione tokenowi** (`accessScope = "workspace"` przez `POST /v1/search` + `Connections`) oraz hot-reload tokenu DPAPI w aktywnej sesji.
- `67ccdea` — `FF-060` (ulotne meeting ID w RAM), `FF-070` (odporność selektorów Fireflies), `ci/verify-secrets.mjs`, `.github/pull_request_template.md`, pełna matryca Ubuntu + Windows 5.1 w `.github/workflows/ci.yml`.
- `24d8cc9` — Wykrywanie wersji Fireflies w `%LOCALAPPDATA%\ai\app-*` (`FF-070`).
- `dcd3d6f` — Utrzymanie aktywnej pętli zdarzeń Node 22 w testach timeout/child-exit (`ff011-profile`, `openai-hint-client`, `security-emotion-resilience`).
- `bdef72c` — Globalny eksport (`function global:...`) funkcji pomocniczych PowerShell dla callbacków `.GetNewClosure()` w Windows PowerShell 5.1 (`Commands.ps1`, `LiveManualUi.ps1`, `PremiumWidget.ps1`, `WpfNotification.ps1`, `ApiSecretStore.ps1`, `NotionKnowledgeWindow.ps1`).
- Bieżąca aktualizacja dokumentacji — dopisanie wieczornego stanu CI w `FF-P0-STAN-I-ODBIOR.md` oraz niniejszego `docs/HANDOVER-GPT.md`.

---

## 2. Zweryfikowany status CI i testów

### GitHub Actions (`.github/workflows/ci.yml`)
Na commitcie `bdef72cbe5874bde407779361f96f401f1775a4a` oba przebiegi CI zakończyły się statusem **SUCCESS**:
- PR run `#46186105008`: `https://github.com/maniczko/FF-Assistant/actions/runs/46186105008`
- Push run `#46186099518`: `https://github.com/maniczko/FF-Assistant/actions/runs/46186099518`
- Przeszły oba joby:
  1. **Ubuntu / Node 22:** `verify-secrets.mjs`, `verify-ps-encodings.mjs`, `verify-sources.mjs` (`11/11` legacy v4 SHA-256), `verify-artifacts.mjs` (`18/18` Live v0.2 SHA-256), `modules/live-copilot` (`41/41`), `integration/tests/*.test.mjs`.
  2. **Windows (`windows-latest`) / PowerShell 5.1 + Node 22:** `npm test` (pełne 282/282 testy integracyjne + 41/41 Live), `ci/parse-powershell.ps1`, wszystkie skrypty `ci/test-*.ps1` (m.in. WinForms/WPF GUI, Command Studio, V1.1 Notion DPAPI & WPF `Wiedza`, `FF-011` launcher, `FF-070` selektory, instalator/rollback, modal/focus checks), `node ci/windows-qa.mjs --smoke` oraz `scripts/Preflight-Windows.ps1`.
- Po dopisaniu aktualizacji dokumentacji w tym samym PR #2 zostanie wyemitowany nowy run Actions dla najnowszego HEAD SHA.

### Lokalne środowisko Windows (ważna uwaga dla testów w sandboxie)
- W zwykłej sesji Windows `scripts/Preflight-Windows.ps1` zwraca `ready: true`, `parseErrors: 0`.
- Jeśli uruchamiasz `npm test` z wnętrza ograniczonego sandboxa (np. agent bez uprawnień do symlinków/ACL), 2 testy w `integration/tests/ff011-profile.test.mjs` mogą zwrócić `EPERM symlink` oraz `storage_unsafe` — w natywnym środowisku Windows i na `windows-latest` w GitHub Actions te same 2 testy przechodzą (`282/282`).

---

## 3. Co jest już zbudowane w kodzie

1. **Przechwytywanie Fireflies Desktop (`FF-009`, `FF-010`, `FF-011`, `FF-060`, `FF-070`):**
   - Bezschowkowy odczyt `V2-first` (`scripts/FirefliesTranscriptTokens.ps1` + `FirefliesUiaCommon.ps1` + `FirefliesCaptureWorker.ps1`), journaling WAL przed zmianą UI (`integration/capture/capture-journal.mjs`, `recoverable-reader.mjs`) i osobny proces ratunkowy `scripts/Restore-FirefliesState.ps1`.
   - Naprawa minimalizacji bez ruchu fizycznego kursora (`Invoke-FfDirectMinimizeCollapse` + `WS_EX_TRANSPARENT` + przywracanie fokusu), `Find-FfSurfaceNamedFallback`, `Invoke-FfHoverWake`, `Get-FfStopMissingProbe` dla Fireflies `2.0.10`/`2.0.11`.
   - 1-klikowy launcher `START-FIREFLIES-FF011.cmd` / `scripts/Start-FirefliesWithFlag.ps1` uruchamiający zaufaną instalację z `--disable-features=CalculateNativeWinOcclusion` (i bezpiecznie restartujący tylko przy braku aktywnego nagrania; wywoływany przez `-EnsureOnly` w `Start-Windows-LiveManual.ps1`).
   - `FF-060`: ulotny resolver `integration/capture/meeting-identity.mjs` (SHA-256 w RAM, przełączanie koszyków `DesktopSession`, `LiveBudgetGuard`, `NotionService` bez zapisu transkrypcji na dysk).
   - `FF-070`: strażnik selektorów `scripts/Test-FirefliesSelectorHealth.ps1` + śledzenie wersji w `%LOCALAPPDATA%\ai\app-*` oraz komunikaty ręcznego fallbacku `Copy`.
2. **Pipeline OpenAI Responses API + Streaming SSE + Budżet (`FF-145`–`FF-169`):**
   - Rezydentny worker `integration/live-manual.mjs` + `integration/live/manual-hint-service.mjs` + `integration/live/openai-hint-client.mjs`: `store: false`, streaming SSE (`hint.delta` → `hint.ready`), HTTP keep-alive + cykliczny prewarm TLS, `LiveBudgetGuard` z twardą rezerwacją przed HTTP i rozliczeniem `usage` (również przy anulowaniu w trakcie strumienia), telemetria `FF-041` (`capture_ms`, `capture_diag`, `openai_ms`, `ttft_ms`, `ui_ms`, `retrieval_ms`, eksport JSONL przy `FF_LATENCY=1`).
3. **Warstwa UI Windows (`WinForms` + `WPF`) i Command Studio (`FF-017`–`FF-038`, `FF-072`–`FF-087`):**
   - `apps/desktop-windows-test/LiveManualUi.ps1`, `Commands.ps1`, `Edytor-polecen.ps1`, `WpfNotification.ps1`.
   - Globalne skróty `RegisterHotKey` per polecenie (`Ctrl+Alt+1` Podsumuj, `Ctrl+Alt+2` Przetłumacz na francuski, `Ctrl+Alt+3` Oszacuj ryzyko, `Ctrl+Alt+7` Odpowiedz krótko), tryb szybki (`oneClick`) vs tryb podglądu i wycinka, `rerun`, przeładowanie `commands.json` w trakcie sesji.
   - Nowoczesna karta WPF (`WS_EX_NOACTIVATE`, brak kradzieży fokusu, pigułki przełączania poleceń, blokada kopiowania G09 w trakcie streamu, auto-kopiowanie po zakończeniu, okno **Pełny wynik** Markdown z przyciskami Plain Text / Markdown, tryb **Emotion** opt-in w `integration/emotion/emotion-analyzer.mjs`).
4. **V1.1 Notion Knowledge Engine (`FF-171`–`FF-177`, `FF-180`–`FF-182`):**
   - Wyłącznie odczytowy klient `integration/notion/notion-client.mjs` (`GET`, `POST /v1/search` dla trybu `workspace`, `POST /databases|/data_sources/*/query` dla `allowlist`, unieważnianie przy `401`/`403`, retry `429`).
   - Parser notatek Fireflies i baz `integration/notion/fireflies-note-parser.mjs`, ulotny indeks w RAM `integration/notion/knowledge-index.mjs` (hybrydowy retrieval PL/EN/FR, detekcja konfliktów, filtr klienta przed rankingiem — `0/20` wycieków międzyklientowych).
   - `integration/notion/notion-privacy.mjs` (separacja `<SOURCE_TEXT>` vs `<NOTION_CONTEXT>`, allowlista HTTPS URL Notion, redakcja tokenów) + `scripts/ApiSecretStore.ps1` (szyfrowanie DPAPI `CurrentUser` tokenu OpenAI i Notion) + okno WPF `scripts/NotionKnowledgeWindow.ps1` (**Wiedza (Notion)** z trybem *Całe Notion* / *Allowlista*, live-reloadem tokenu DPAPI, ręcznym przypięciem klienta i przyciskiem 1-klik `Ctrl+Alt+7 + Notion`).
5. **Instalator, rollback i QA (`FF-045`, `FF-046`, `FF-140`, `FF-143`, `FF-144`):**
   - `INSTALL-DESKTOP-P0.cmd` / `scripts/Install-DesktopP0.ps1` (instalacja do `%LOCALAPPDATA%\Programs\FfAssistant-P0\<wersja>-<sha>`, zachowanie `%LOCALAPPDATA%\FfAssistant-P0\commands.json` i `.dpapi`, sumy `INSTALL-CHECKSUMS.sha256`, `-Update`, `-Rollback`, `-Autostart`).

---

## 4. Otwarte bramki odbioru i prace pozostałe (NIE zamykać bez dowodów)

Mimo zielonego CI na GitHub Actions, projekt **nie przeszedł jeszcze pełnego odbioru live na docelowym Windows**:

1. **Aktualizacja lokalnej instalacji testowej użytkownika na Windows:**
   - Wcześniejszy lokalny build zainstalowany w `%LOCALAPPDATA%\Programs\FfAssistant-P0` pochodził z wcześniejszych commitów (`475f1c2` / `fff0f2d` / `24d8cc9a`). Po `git pull` należy uruchomić `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\Install-DesktopP0.ps1 -Update` (lub `INSTALL-DESKTOP-P0.cmd`), aby zainstalować najnowszy HEAD z poprawkami `bdef72c`.
2. **Odbiór V1.1 Notion Knowledge Engine z prawdziwym tokenem (`FF-172`, `FF-182`):**
   - W Notion na docelowych stronach/bazach (m.in. `Fireflies` `416e1de1-f67a-8003-bce0-ff431967e1d3`) dodać integrację przez `•••` → **Connections**.
   - W aplikacji otworzyć **Wiedza (Notion)** → **Źródła i bezpieczeństwo**, zapisać token read-only przez DPAPI, kliknąć **Testuj połączenie** → **Synchronizuj**, a następnie przetestować `Ctrl+Alt+7 + Notion` na nagraniu testowym i zweryfikować cytowania `[N1]` oraz brak błędów `401`/`403` lub regresji opóźnień przy `UseNotion = false`.
3. **Formalne serie odbiorowe Windows + Fireflies Desktop + OpenAI (`FF-009`, `FF-010`, `FF-011`, `FF-049`, `FF-156`, `FF-159`, `FF-164`, `FF-170`, `FF-050`):**
   - Wykonać serię **20/20** dla rozwiniętej i zwiniętej pastylki (`RUN-CAPTURE-TRIALS.cmd --count 20 --show-tail`, `docs/WINDOWS-ACCEPTANCE.md`), kontrolę wizualną/odmrażania (`FF_CAPTURE_VISUAL=1`, A/B `FF_CAPTURE_MIN_OPEN_MS` w `FF-159`) oraz zebrać pomiary z `FF_LATENCY=1` (`FF-041-pomiary.json` dla przed/po i `FF-042`/`FF-170`).
   - Domknąć `FF-060` na **co najmniej 3 prawdziwych nagraniach** Fireflies oraz zweryfikować `FF-070` podczas aktywnego nagrania.
   - Przeprowadzić test focusu na zewnętrznych oknach (Notatnik/Teams/Outlook) bez `-SkipFocus` (`FF-078`, `FF-088`), test na 2 monitorach i różnych skalowaniach DPI (`FF-079`, `FF-039`), odbiór wizualny (`FF-034`, `FF-036`, `FF-074`, `FF-091`), fizyczny przycisk w Logitech Options+ (`FF-022`, `FF-083`), instrukcję użytkownika (`FF-047`) oraz test restartu/autostartu Windows (`FF-013`, `FF-046`).
   - Opcjonalnie dla `FF-155` / `FF-033` / `FF-058`: przeprowadzić formalny benchmark A/B `reasoning_tokens` i jakości PL/EN/FR na golden-secie z prawdziwym OpenAI.
4. **Zakres V1.2 (poza MVP/V1.1, w Backlog):**
   - `FF-178` (opcjonalne sugestie Live z deduplikacją), `FF-179` (brief przed spotkaniem z historii Notion), `FF-062`–`FF-069`, oraz cała ścieżka Fireflies Realtime beta `FF-092`–`FF-137` (zablokowana do czasu potwierdzenia uprawnień konta w `FF-092`).

---

## 5. Żelazne zasady pracy dla GPT

- **Nie modyfikuj zamrożonych źródeł bazowych:** `legacy/v4-recovered-candidate/` (11/11 SHA-256 w `ci/verify-sources.mjs`) oraz `modules/live-copilot/` (18/18 SHA-256 w `ci/verify-artifacts.mjs`). Nowe pliki `.ps1` w `apps/desktop-windows-test/` wymagają jawnego dopisania do `permittedExtra` w `ci/verify-artifacts.mjs`, inaczej CI padnie.
- **Kodowanie PowerShell 5.1:** każdy plik `.ps1` zawierający znaki spoza ASCII musi być zapisany w **UTF-8 z BOM** (`ci/verify-ps-encodings.mjs`). Funkcje wywoływane z callbacków `.GetNewClosure()` deklaruj jako `function global:...`.
- **Higiena sekretów i prywatności:** zero kluczy (`sk-...`, `ntn_...`, `ghp_...`), plików `.dpapi` i surowych transkrypcji w repo, logach i Notion (`ci/verify-secrets.mjs`). Pamiętaj, że repozytorium `maniczko/FF-Assistant` jest teraz **publiczne**.
- **Kontrakt Notion ↔ GitHub (`FF-142`):** nie oznaczaj kart w Notion jako `Zrobione` na podstawie samych testów offline/CI, jeśli zadanie wymaga odbioru na żywym Windows/Notion. Nie scalaj PR #2 do `main` bez jawnej zgody właściciela i kompletnych dowodów odbioru.

---

## 6. Miejsca startowe w Notion i w repozytorium

- **Hub projektu w Notion:** `https://app.notion.com/p/420e1de1f67a810a9cb8eef5db662330` (*Fireflies GPT — Automation & Emotion | Projekt aplikacji*)
- **Strona przekazania w Notion:** `https://app.notion.com/p/422e1de1f67a816295edc079179024ef` (*FF Assistant — przekazanie agentowi*)
- **Backlog w Notion:** `https://app.notion.com/p/420e1de1f67a810782a2d9021e55591f` (`collection://420e1de1-f67a-813d-8076-000bd6e6ec3f`)
- **Playbook delivery (`FF-142`):** `https://app.notion.com/p/421e1de1f67a81b3b053de84b841ca3e`
- **Pliki w repozytorium:** `FF-P0-STAN-I-ODBIOR.md`, `README-DESKTOP-P0.md`, `docs/WINDOWS-ACCEPTANCE.md`, `.github/workflows/ci.yml`, `.github/pull_request_template.md`.
