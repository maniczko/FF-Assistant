Ff Assistant v0.8.0 — bezpieczne testy jednym kliknięciem

1. Rozpakuj ZIP albo uruchom samowystarczalny instalator v0.8.0.
2. Na pulpicie wybierz „Ff Assistant v0.8.0 (DIAGNOSTYKA)” albo w katalogu aplikacji kliknij RUN-DIAGNOSTYKA.cmd.
3. Program automatycznie sprawdza SHA256, kodowanie skryptów, testy Node, PowerShell 5.1, most Node↔PowerShell i kompilację WinForms.
4. Raport: %LOCALAPPDATA%\FfAssistant-Preview\Diagnostyka\FfAssistant-QA-*.json.
5. Lista testów interfejsu: ten sam folder, ODBIOR-WINDOWS.txt.

Bez uprawnień administratora, bez połączeń Fireflies/OpenAI, bez kopiowania transkrypcji i bez modyfikowania obecnej instalacji. Każda sesja QA usuwa klucze API ze środowiska uruchamianych podprocesów. Wynik na Windows jest do potwierdzenia dopiero po uruchomieniu przez użytkownika. Gdy raport pokazuje BŁĄD, nie przechodź do LIVE OPT-IN.
