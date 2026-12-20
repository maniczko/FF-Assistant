# FF-068 — Benchmark modeli OpenAI i długości wejścia

## Cel i zasady
Moduł [model-benchmark.mjs](../../integration/live/model-benchmark.mjs) realizuje powtarzalne porównanie wariantów modelu, kosztu tokenów i opóźnień (`p50`/`p95`, TTFT) dla 3 typów komend (`answer-short`, `summarize`, `assess-risk`) × 3 długości zanonimizowanego wejścia (`short`, `medium`, `long`).

- **Brak automatycznej zmiany modelu (`autoSwitchApplied: false`):** benchmark wyłącznie dostarcza macierz decyzji dla operatora/Iwo (`manual_decision_only`).
- **Jawny rozdział danych:** przebieg domyślny oznacza wyniki jako `offline_simulation` i liczy koszty wyłącznie z jawnego cennika w `config/acceptance-budget-2026-11-24.json`; rzeczywisty pomiar `openai_live` wymaga podpięcia adaptera API i jawnej zgody kosztowej.

## Uruchomienie lokalne (offline simulation)
```powershell
node integration/live/model-benchmark.mjs config/acceptance-budget-2026-11-24.json
```

## Ograniczenia
- Symulacja offline nie zastępuje pomiaru TTFT i jakości na żywym API OpenAI (`openai_live`); służy do weryfikacji kosztów, tokenów i kontraktu raportowania bez zużywania budżetu.
