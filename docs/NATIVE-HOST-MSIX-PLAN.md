# Plan migracji do natywnego hosta C# WPF (.exe) i instalatora MSIX/WiX (Etap 2)

> Dokument uzupełnia wykonany **Etap 1** (czysto WPF-owe Command Studio `Edytor-polecen.ps1`, usunięcie ręcznych dialogów WinForms w `LiveManualUi.ps1`, ciemne menu zasobnika, konfigurowalne skróty akcji i obsługa bocznych przycisków myszy `XButton1/XButton2`).

---

## 1. Cel Etapu 2 i punkt wyjścia

Po Etapie 1 warstwa edycji poleceń i wszystkie okna modalne działają natywnie w WPF, natomiast główny host desktopowy ([FirefliesGPT.ps1](apps/desktop-windows-test/FirefliesGPT.ps1) + [LiveManualUi.ps1](apps/desktop-windows-test/LiveManualUi.ps1)) nadal uruchamia się przez Windows PowerShell 5.1, `ElementHost` wewnątrz `Windows.Forms.Form`, a aktualizacja pakietu działa skryptowo przez [Install-DesktopP0.ps1](scripts/Install-DesktopP0.ps1).

### Realia narzędziowe środowiska
- Lokalnie w systemie Windows jest wbudowany kompilator `.NET Framework 4.x` (`C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`), natomiast brak lokalnego `.NET SDK` (`dotnet`) oraz narzędzi pakujących `wix` / `makeappx`.
- Runner Windows w GitHub Actions udostępnia pełny stos build/MSIX/WiX, a docelowa architektura powinna wspierać:
  1. **Ścieżkę lekką / szybkiego startu (.NET Framework 4.8 WPF `.exe` budowany przez `msbuild`/`csc.exe`):** działa na każdym Windows 10/11 bez instalowania dodatkowego runtime’u.
  2. **Ścieżkę docelową (.NET 8 WPF + Windows App SDK / MSIX):** pozwala na pakowanie `MSIX` lub `WiX v4` z autoupdate i nowoczesnym obramowaniem Windows 11 (`WindowChrome` + Mica/Acrylic).

---

## 2. Docelowa architektura (podział warstw bez przepisywania silnika AI)

Logika biznesowa w Node.js (`integration/live-manual.mjs`, `desktop-requests.mjs`, `manual-hint-service.mjs`, `integration/notion/*`, `integration/capture/*`) pozostaje nienaruszona — natywny host C# rozmawia z tym samym workerem `live-manual.mjs` przez ten sam protokół `stdin`/`stdout` JSONL (`hint`, `adhoc`, `rerun`, `decide`, `notion-*`, `reload-commands`, `stop`).

| Warstwa | Obecnie (Etap 1) | Docelowo (Etap 2) |
| --- | --- | --- |
| Główny host UI | `FirefliesGPT.ps1` (`Windows.Forms.Form`) + `ElementHost` | `FfAssistant.Desktop.exe` — 100% natywne WPF `Window` (`PerMonitorV2` DPI, `WindowChrome`, brak `WinForms`) |
| Zasobnik systemowy (tray) | `Windows.Forms.NotifyIcon` + `ContextMenuStrip` | Natywny `NotifyIcon` / `TaskbarIcon` w C# z menu kontekstowym WPF |
| Okna wtórne | `WpfNotification.ps1`, `NotionKnowledgeWindow.ps1`, `Edytor-polecen.ps1` | Wspólne zasoby `Theme.xaml` (ciemny motyw `#0F101E`, ikony Geometry, Markdown `FlowDocument`) |
| Skróty i mysz (`FF-022`/`FF-083`) | `RegisterHotKey` + `WH_MOUSE_LL` w `Add-Type` | Te same API Win32 w wydzielonej usłudze C# `GlobalInputService.cs` + `action-shortcuts.json` |
| Magazyn sekretów (`FF-029`) | `ApiSecretStore.ps1` (`ProtectedData` `CurrentUser`) | Zgodny odczyt/zapis plików `openai-key.dpapi` i `notion-token.dpapi` przez `System.Security.Cryptography.ProtectedData` |
| Podgląd i `PrivacyGate` | `TextBox` w WinForms + kontroler `desktop-requests.mjs` | Natywny panel podglądu WPF z zaznaczaniem fragmentu przed wysyłką (ten sam kontrakt `decide <id> approve start:end`) |
| Odczyt UIA Fireflies | `FirefliesCaptureWorker.ps1` | Bez zmian (osobny proces worker UIA) albo opcjonalna biblioteka `UIAutomationClient` |

---

## 3. Fazy wdrożenia Etapu 2

### Faza A — Wydzielenie czystego binarium `FfAssistant.Desktop.exe`
1. **Szablon projektu `apps/desktop-native/`:**
   - Projekt WPF C# (`PerMonitorV2` w `app.manifest`, pojedyncza instancja `Global/Local Mutex` zgodna z dotychczasową blokadą).
   - `WorkerBridge.cs`: asymchroniczne uruchamianie `node.exe integration/live-manual.mjs` bez okna konsoli (`CreateNoWindow = true`), walidacja rozmiaru linii JSONL i watchdog heartbeatu (`16 s`).
   - `ConfigStore.cs`: zgodny format UTF-8 BOM + atomowa podmiana z kopią `.bak` dla `commands.json`, `action-shortcuts.json` oraz `notion-sources.json` w `%LOCALAPPDATA%\FfAssistant-P0`.
   - `SecretStore.cs`: pełna zgodność binarna z `ApiSecretStore.ps1` (brak migracji kluczy po stronie użytkownika).
2. **Redukcja czasu zimnego startu (< 500 ms):**
   - Prekompilowany XAML (`BAML`) zamiast parsowania XAML w PowerShellu.
   - Preflight offline (`scripts/Preflight-Windows.ps1 -Fast`) uruchamiany opcjonalnie w tle lub przy starcie workera po pokazaniu ikony w trayu.
3. **Zachowanie reguł bezpieczeństwa (`verify-sources.mjs` / `verify-secrets.mjs`):**
   - Skompensowanie ewentualnych zmian w `verify-artifacts.mjs` bez naruszania blokady SHA-256 na `modules/live-copilot` i `legacy/v4-recovered-candidate`.

### Faza B — Obramowanie Windows 11, animacje i natywne toasty
- Zastosowanie `WindowChrome` (lub Windows 11 DWM `DWMWA_SYSTEMBACKDROP_TYPE` / Mica z fallbackiem na `#0F101E` dla Windows 10) w oknie głównym, oknie `Wiedza (Notion)` i `Command Studio`.
- Płynne pojawianie/ukrywanie karty odpowiedzi (`Opacity` + delikatny slide) z twardym zachowaniem `WS_EX_NOACTIVATE` i `ShowActivated="False"`, aby karta nadal dawała `20/20` bez przejmowania fokusu.
- Opcjonalne powiadomienia Windows App SDK / Toast (bez migania balloon-tipów WinForms) przy zachowaniu pełnej poufności treści (brak treści transkrypcji w powiadomieniach systemowych).

### Faza C — Pakiet instalacyjny MSIX lub WiX v4 + autoupdate
1. **Wybór formatu:**
   - **MSIX (+ plik `.appinstaller`):** najprostsza instalacja 1-klik, wbudowane ciche aktualizacje w tle, deklaratywne `desktop:StartupTask` do autostartu, izolacja plików programu w `ProgramFiles\WindowsApps`, a zapisy użytkownika dalej w `%LOCALAPPDATA%\FfAssistant-P0`. Uwaga: wymaga zaufanego certyfikatu *Code Signing* w systemie użytkowników (lub dystrybucji z podpisem zaufanego urzędu).
   - **WiX v4 `.msi` / `.exe` (alternatywa dla środowiska bez własnego PKI):** klasyczny instalator Per-User (`%LOCALAPPDATA%\Programs\FfAssistant`) z zachowaniem kompatybilności względem obecnego [Install-DesktopP0.ps1](scripts/Install-DesktopP0.ps1), wpisem autostartu i automatycznym updaterem weryfikującym sumę `SHA-256` manifestu przed podmianą plików.
2. **Pipeline CI w GitHub Actions (`.github/workflows/ci.yml`):**
   - Krok budowania `FfAssistant.Desktop.exe` i weryfikacji testów jednostkowych C#.
   - Generowanie artefaktu pakietu (`.msix` / `.msi`) + pliku sum kontrolnych `SHA256SUMS.txt`.
   - Zachowanie testów kontraktowych bezpieczeństwa: brak sekretów w artefakcie, tryb domyślny `Demo`, jawne potwierdzenie przed trybem `Live`.

---

## 4. Kolejność bezpiecznego przejścia
1. Po zakończeniu odbioru live (`FF-009`..`FF-182`) na obecnej gałęzi stworzyć `apps/desktop-native/` równolegle do obecnego UI, podpięte pod ten sam worker Node `live-manual.mjs`.
2. Przenieść najpierw okno główne + tray + kartę powiadomień, zachowując zgodność formatu `commands.json`, `action-shortcuts.json` i `.dpapi`.
3. Dopiero po przejściu testów fokusu (`20/20`), globalnych skrótów/myszy i odbioru live z Fireflies przepiąć skrót uruchomieniowy oraz pakiet MSIX/WiX.
