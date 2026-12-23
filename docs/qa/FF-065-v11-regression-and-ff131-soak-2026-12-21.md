# FF Assistant — Regresja offline V1.1 (`FF-065`), Coach głosu (`FF-260`, `FF-276`, `FF-278`, `FF-281`, `FF-283`) i soak test `FF-131` (21.12.2026)

## Zakres i środowisko
- Gałąź: `local/desktop-test-20261220` (baza przed zmianami: `b4864b506f1e8a02425c7f39dd117753715628c4`)
- Windows PowerShell `5.1` + Node.js (`v24.20.0`)
- Tryb testów: 100% offline / izolowane `LOCALAPPDATA` (bez live API OpenAI/Fireflies/Notion i bez mikrofonu)

## Wyniki regresji offline i testów CI
1. **Strażnicy repozytorium i kontrakty:**
   - `node ci/verify-secrets.mjs` — **PASS** (`0` wycieków sekretów)
   - `node ci/verify-ps-encodings.mjs` — **PASS** (`138` skryptów PowerShell 5.1)
   - `node ci/verify-sources.mjs` — **PASS** (`11/11` plików legacy nienaruszonych)
   - `node ci/verify-artifacts.mjs` — **PASS** (`18` plików Live zablokowanych SHA-256)
   - `node ci/verify-ipc-contract.mjs` — **PASS** (`35` typów zdarzeń workera, L3 TTS podłączone, `live-budget-default.json` ważny do `2027-01-19`)
2. **Testy Node.js (`modules/live-copilot` + `integration/tests/*.test.mjs`):**
   - `modules/live-copilot`: **41/41 PASS**
   - `integration/tests/*.test.mjs` po wszystkich zmianach: **751/751 PASS** (`0` fail, `16.1 s`; baza `b4864b5`: `746/746 PASS`)
   - Pakiet Coach głosu (po zmianach `FF-260`, `FF-276`, `FF-278`, `FF-281`, `FF-283`): **53/53 PASS**
   - `node ci/test-coach-web-buttons.mjs`: **PASS** (`11` widoków, `6` przycisków Stream Deck, `46` akcji, `0` wyjątków JS)
3. **Testy PowerShell 5.1 CI (33/33 + testy dymne — `0` błędów):**
   - Batch 1 (`13/13 PASS`): `test-windows-integration.ps1`, `test-windows-live-ui.ps1`, `test-command-editor.ps1`, `test-auto-suggestions.ps1`, `test-offer-pill.ps1`, `test-suggestion-profile.ps1`, `test-question-controls.ps1`, `test-auto-question-schedule.ps1`, `test-auto-answer-preservation.ps1`, `test-notion-knowledge.ps1`, `test-productivity-ui.ps1`, `test-delta-review.ps1`, `test-executive-templates-and-ui.ps1`
   - Batch 2 (`20/20 PASS`): `test-wpf-main-layout.ps1`, `test-taskbar-identity.ps1`, `test-embedded-navigation.ps1`, `test-embedded-editor-prototype.ps1`, `test-embedded-editor-save.ps1`, `test-integrated-navigation-editor.ps1`, `test-ui-motion.ps1`, `test-dpi-awareness.ps1`, `test-startup-cover.ps1`, `test-fireflies-flag-launcher.ps1`, `test-observed-fireflies-selection.ps1`, `test-copy-full-target.ps1`, `test-premium-modal.ps1`, `test-ff062-ff063-ff069.ps1`, `test-ff064-emotion-mockup.ps1`, `test-ff066-export-import.ps1`, `test-ff067-work-profiles.ps1`, `test-ff104-command-live-settings.ps1`, `test-ff118-ff202-ui.ps1`, `test-p0-guards.ps1`
   - `test-premium-gui.ps1` (`FF-091` techniczny render WPF): **PASS** (`20/20` zero focus steal)
   - `test-all-buttons-smoke.ps1`: **PASS** (`71` akcji UI)
   - `test-desktop-p0-gui.ps1`, `test-ff039-a11y-multiscreen.ps1`, `test-ff132-sleep-lock.ps1`, `test-l3-audio-windows.ps1`, `test-windows-live-manual.ps1`, `test-install-desktop-p0.ps1`: **PASS**

## Przyspieszony soak test `FF-131` (120 min symulowanych, offline)
- `240` kolejnych cyklów `capture -> hint.ready` co `30 s` symulowanego czasu spotkania (`120 min` łącznie) + `260` dodatkowych zapisów `stderr` po `800 B` do `createDiagWriter`:
  - Ukończone podpowiedzi: **`240/240`**, błędy: **`0`**
  - Czas wykonania: **`213 ms`**
  - Przyrost pamięci: **`heapDeltaMb = 0.82 MB`**, **`rssDeltaMb = 4.64 MB`**
  - Rotacja dziennika diagnostycznego: **`diagLines = 200`**, **`diagBytes = 105 400 B`** (`< 256 KB`)
- **Ograniczenie:** wynik dotyczy pętli offline Node.js; rzeczywisty test obciążeniowy 60–120 min na żywym Fireflies Desktop 2.1.2 + OpenAI + słuchawkach pozostaje do odbioru użytkownika.

## Zmiany w Coach głosu
- `FF-281`: dodano deterministyczny pomiar głośności ITU-R BS.1770 K-weighted (`computeLoudnessLufs`: `integratedLufs`, `shortTermMaxLufs`, `peakDbfs`, `loudnessRangeLu`) w `integration/coach/vad-segmenter.mjs` oraz przekazanie do `coach-report-engine.mjs` i UI `coach.mjs`.
- `FF-283`: ujednolicono stałe progów akustycznych i tempa w `COACH_VOICE_THRESHOLDS` (`vad-segmenter.mjs`), współdzielone z `voice-baseline.mjs` i `prosody-score.mjs`.
- `FF-260`: dodano dopasowanie końców zdań (`sentenceEndsMs` / `isSentenceEnd`, tolerancja `450 ms`) w `prosody-score.mjs` — antykadencja raportuje się jako `measured` (`sentence_verified`) wyłącznie przy dopasowanych czasach końców zdań, a bez nich pozostaje uczciwie `not_measured`.
- `FF-276`: rozszerzono `evaluateTrainingCriteria` o metryki `integratedLufs`, `endingFadeCount` i `rhetoricalPauseRatioPct` oraz podłączono opcjonalną walidację w `recordProgramSession` / `complete_program_session`, dzięki czemu dwa zaliczone pomiary (`source: 'validated_metrics'`) podnoszą poziom ćwiczenia.
- `FF-278`: poprawiono mylące etykiety w `integration/calendar/web/coach.mjs` (`Zmiękczenia / 100 słów` zamiast `Wypełniacze`, `Wypełniacze (szacunek modelu)`, `Energia końcówek fraz (DSP)`, `Ocena barwy (AI)`, `krótkie pauzy (300–650 ms)` zamiast `zawahania`).

## Ograniczenia wymagające testu na żywo / decyzji użytkownika
- Odbiór na żywo z Fireflies Desktop 2.1.2, OpenAI API, słuchawkami i MS Teams (`FF-008..011`, `FF-049`, `FF-111`, `FF-121`, `FF-130`, `FF-131` live, `FF-132` realny sleep/lock, `FF-137`, `FF-156`, `FF-164`, `FF-170`).
- Fireflies Realtime beta (`FF-092..FF-098`, `FF-100`) — zablokowane bez dostępu do beta API.
- Przycisk Logitech (`FF-022`), 10 dni porównania (`FF-204`), drugie urządzenie (`FF-205`).
- Korpus nagrań ludzkich i kalibracja Coach głosu (`FF-262..FF-270`, `FF-258..FF-261` kalibracja).
- `FF-123` i `FF-128` — pozostają z adnotacją koordynacyjną przed scaleniem.
