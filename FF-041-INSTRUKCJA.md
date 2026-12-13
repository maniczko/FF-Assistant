# FF Assistant — pomiar opóźnień

1. Rozpakuj paczkę do osobnego folderu. Zamknij uruchomioną wersję FF Assistant. Wymagane są Windows, Windows PowerShell 5.1 i Node.js 20+.
2. Uruchom `RUN-WINDOWS-LATENCY-DEMO.cmd`. Kliknij **Uruchom demo**, następnie **Podpowiedz**. Tryb korzysta z przykładowych danych i gotowej odpowiedzi lokalnej. Między podpowiedziami obowiązuje istniejąca przerwa 8 sekund.
3. Kliknij **Eksportuj pomiary** w oknie głównym i wybierz plik JSON. Poczekaj na komunikat **Zapisano pomiary**. Pomiar przechowuje w pamięci do 500 ostatnich zakończonych prób.
4. Aby zobaczyć medianę i p95, uruchom PowerShell w rozpakowanym folderze i wykonaj poniższe polecenie, podając ścieżkę wyeksportowanego pliku.

```powershell
node .\scripts\summarize-latency.mjs "C:\sciezka\FF-041-pomiary.json"
```

Mediana to środkowa wartość uporządkowanej próby lub średnia dwóch środkowych. p95 to wartość na pozycji zaokrąglonej w górę z `0,95 × liczba próbek` w szeregu rosnącym. Każdy etap podaje własną liczbę dostępnych próbek. Brakujące etapy w pliku mają wartość `null`.

## Rzeczywiste API

`RUN-OPENAI-LATENCY-TEST.cmd` analizuje przykładowy tekst przez OpenAI po potwierdzeniu i naciśnięciu **Podpowiedz**. Wymaga dostępu do API, ustawionego klucza OpenAI i aktualnego pliku budżetowego. Dołączona konfiguracja testowa obowiązuje do 23.11.2026 według daty UTC. Później wskaż aktualną konfigurację przez `FF_LIVE_BUDGET_FILE` i użyj tego samego modelu w niej oraz w `FF_OPENAI_MODEL`. Obowiązuje istniejący limit jednego żądania na sesję testową oraz kontrola kosztu. Zapytanie może być płatne.

Z pomiarem Fireflies Live uruchom `$env:FF_LATENCY = '1'` przed `& .\RUN-WINDOWS-LIVE-OPTIN.cmd`. Tryb wymaga istniejącej konfiguracji Fireflies, aktualnego budżetu oraz uprawnionego spotkania testowego. Po zakończeniu możesz usunąć ustawienie z bieżącej sesji przez `Remove-Item Env:FF_LATENCY`.

## Jak czytać wyniki

- `worker_to_snapshot_ms` mierzy czas od przyjęcia komendy przez proces Node do rozpoczęcia odczytu bufora.
- `snapshot_ms` mierzy odczyt lokalnego bufora. Fireflies Live zasila ten bufor przed kliknięciem. Pobranie transkrypcji przez interfejs Fireflies i przywrócenie jego stanu pozostają bez danych w tej ścieżce.
- `generation_ms` mierzy oczekiwanie na generator. W teście API obejmuje m.in. sieć, odpowiedź OpenAI i odczyt treści. Demo zwraca wynik lokalny.
- `worker_ms` obejmuje przetwarzanie w Node do przygotowania odpowiedzi. `bridge_ms` szacuje pozostały czas przed obsługą odpowiedzi w interfejsie, w tym wysłanie komendy, przekazanie wyniku i oczekiwanie na odczyt w Windows.
- `present_ms` kończy się po zgłoszeniu wyświetlenia okna przez aplikację. `click_to_widget_ms` liczy czas od obsługi kliknięcia lub skrótu do tego momentu. Próby bez wyniku mają w tym polu brak danych.

Pomiar jest włączony w uruchomieniach z `FF_LATENCY=1`. Standardowe pliki startowe bez tej zmiennej uruchamiają aplikację bez pomiaru. Żeby wrócić do poprzedniej wersji, zamknij tę i uruchom plik startowy z poprzedniego folderu.
