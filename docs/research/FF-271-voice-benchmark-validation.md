# FF-271 (P1-01): Raport projektu i walidacji benchmarku głosu

**Data:** 2026-12-19  
**Gałąź:** `gemini/ff271-voice-benchmark` (`origin/main` @ `296926d84dd6ee31c198f692c9242584ef74eb7a`)  
**Zakres zrealizowany przez Gemini:** rdzeń `benchmark-runner.mjs`, `coach-quality-rubric-audit.mjs`, testy automatyczne `ff271-voice-benchmark.test.mjs`.

---

## 1. Zidentyfikowane braki względem karty `FF-271`

1. Dotychczas `runCoachBenchmark` nie rozróżniał toru tekstowego (`transcript_only` / 20 zdań tekstowych) od toru głosowego.
2. W `explorer-coach-routes.mjs` (`run_benchmark`) tryb offline generował syntetyczną sinusoidę `Math.sin` (140 Hz -> 210 Hz), a oceny lub warianty tekstowe mogły wyglądać jak wynik `GO` bez weryfikacji rzeczywistego nagrania głosu.
3. Tryb chmurowy nie oddzielał jawnie samooceny modelu (`selfEvaluated`) ani wpisanych na stałe ocen awaryjnych (`isHardcodedFallback`) od niezależnych etykiet odniesienia (`FF-266 T-05` / `FF-267 T-06`).

---

## 2. Wprowadzone zmiany i twarde bramki (`fail-closed`)

- **Rozdzielenie ścieżek (`BENCHMARK_TRACKS.TEXT` vs `BENCHMARK_TRACKS.VOICE`)** w `integration/coach/benchmark-runner.mjs`.
- **Nowa funkcja `runVoiceRegressionBenchmark`**:
  - domyślnie testuje wyłącznie warianty głosowe (`VOICE_BENCHMARK_VARIANTS`, bez `transcript_only`),
  - blokuje flagę gotowości (`voiceReady: false`, `goNoGo: 'NO_GO'`) gdy:
    - próba nie posiada zweryfikowanego audio (`real_voice_corpus_required`),
    - wykryto syntetyczny ton `Math.sin` (`synthetic_audio_disallowed`),
    - wykryto ocenę wpisaną na stałe lub samoocenę modelu (`self_evaluation_or_hardcoded_scores_disallowed`).
- **Rozszerzenie `coach-quality-rubric-audit.mjs` i `evaluateVoiceReadinessGate`**:
  - `auditCoachReportQuality` zwraca jawne pole `voiceReady` oraz `voiceReadinessBlockers` (odrzucając `mock_offline`, `usesSyntheticTone`, `selfEvaluated` oraz tryby tekstowe).
  - `evaluateVoiceReadinessGate` ustawia `voiceReady: true` wyłącznie wtedy, gdy zarówno benchmark toru głosowego (`voice`), jak i audyt rubryki przejdą bez blokad pochodzenia danych.

---

## 3. Ograniczenia i kroki pozostałe do pełnego zamknięcia `FF-271`

1. **Integracja z `integration/coach/explorer-coach-routes.mjs`:** celowo **nie modyfikowano** tego pliku w tej gałęzi, ponieważ jest objęty otwartymi pracami GPT w `PR #54` (`FF-261`) i `PR #56`. Po ich scaleniu należy przepiąć `action === 'run_benchmark'` z syntetycznego `Math.sin` na `runVoiceRegressionBenchmark` z prawdziwym korpusem.
2. **Walidacja na prawdziwym korpusie nagrań (`FF-270 T-09`):** obecne testy `ff271-voice-benchmark.test.mjs` potwierdzają logikę i bramki na kontrolowanych fixture’ach Node offline; końcowy raport liczbowy dla głosu wymaga nagrań `FF-262`–`FF-269` (`I1–I4`, `K1–K2`, `N1–N6`, `R1`).
