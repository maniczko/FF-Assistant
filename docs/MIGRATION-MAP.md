# Mapa migracji i wybór baseline — 24.11.2026

Repozytorium kanoniczne: **github.com/maniczko/FF-Assistant** (prywatne; wskazane przez właściciela
24.11.2026). Wcześniejsze przeszukanie konta `maniczko` (14 repozytoriów) nie znalazło innego repo
z kodem FF Assistant (wyszukiwanie kodu: `Fireflies`, `TranscriptBuffer`, `Live Assist`, `Podpowiedz`).

## Źródła i ich stan

| Źródło | Gdzie jest | Historia Git | Na GitHub | Uwagi |
|---|---|---|---|---|
| `FF-Assistant-copy-p08` | komputer użytkownika | brak `.git` | migawka `snapshots/p08` (PR #1, commit `7c2030d`) | baza p07 + koordynator syntetyczny; `BUILD.json` wskazuje `fix/ff-p0-desktop-capture` @ `2d95875` |
| `FF-Assistant-copy-p07` | komputer użytkownika | brak danych | **nie** (osobno) | według Notion baza p08; różnice p07→p08 opisane w `CZYTAJ-NAJPIERW-COPY.txt` |
| `FF-P0-experimental` | komputer użytkownika | lokalny `fix/ff-p0-desktop-capture` @ `2d95875`, origin = lokalny bundle | migawka drzewa roboczego `snapshots/p0-experimental-working-tree`; **historia commitów nie** | pliki nieśledzone; część wyłączona z importu (QA, budżet, benchmarki, `.env.example`) |
| `ff-premium-work` | komputer użytkownika | lokalny `feat/FF-premium-feedback-widget` @ `4e529e9`, origin = lokalny bundle | migawka `snapshots/premium-working-tree`; **historia nie** | zmiany śledzone i nieśledzone |
| `FirefliesCopy` (copy.ps1, ahk, README) | `Documents\Codex\2026-11-21\new-chat` | brak | `snapshots/legacy-copy` | Notes → Transcript → Copy, przywracanie przez Minimize |
| Inne kopie/archiwa w `Documents\ChatGPT\Fire` | komputer użytkownika | — | **nie** | niezweryfikowane — agent nie miał dostępu do komputera |
| Wcześniejsze commity `a2a4ff3`, `22b01aa`, `ab74102`, `bf353d5` | lokalne repozytoria | lokalnie | **nie** | wymienione w Notion; zawartość końcowa jest w migawkach, historia nie |

## Porównanie zawartości (migawki z commitu `7c2030d`)

- `premium-working-tree` ⊂ `p0-experimental-working-tree` funkcjonalnie: P0 rozwija te same pliki
  (tryb Desktop, `MOD_NOREPEAT` dla Ctrl+Alt+7, `transcript-context`, liczniki tokenów w pomiarze).
  Brak funkcji Premium, której nie ma w P0.
- `p08` = `p0-experimental` + czytnik schowka (`Read-FirefliesClipboard.ps1`, `Select-FirefliesFull.ps1`),
  koordynator z AbortSignal, dodatkowe kody błędów, testy schowka — **ale bez 4 plików Premium/P0**:
  `FF-041-INSTRUKCJA.md`, `RUN-OPENAI-FEEDBACK-TEST.cmd`, `RUN-OPENAI-LATENCY-TEST.cmd`,
  `RUN-WINDOWS-LATENCY-DEMO.cmd` (identyczne w P0 i Premium).
- `legacy-copy`: osobny mechanizm, nie jest częścią aplikacji; jego sekwencję wykorzystano
  w nowym workerze (bez Minimize).

## Wybrany baseline

`p08` + 4 brakujące pliki Premium/P0 (bajtowo identyczne z migawkami). Uzasadnienie: najnowsza linia
(`BUILD.json`: zbudowana na `2d95875`), nadzbiór P0 i Premium poza tymi 4 plikami; testy offline na
niezmienionej p08 w tym środowisku: moduł Live 41/41, integracja 137 PASS + 1 pominięty (test tylko
dla Windows), Node v24.22.1 / Linux.

## Konflikty i luki

- `FF-041-INSTRUKCJA.md` i `RUN-OPENAI-FEEDBACK-TEST.cmd` odwołują się do
  `config/openai-test-budget-2026-11-23.json`, którego nie ma w żadnej migawce (wyłączony z importu,
  data ważności minęła). Do odbioru przygotowano osobny `config/acceptance-budget-2026-11-24.json`.
- Historia lokalnych commitów nie została przeniesiona — wymaga dostępu do komputera
  (`git bundle create` lub `git push` z lokalnych repozytoriów do osobnych gałęzi archiwalnych).
- Pliki wyłączone z importu (zrzuty QA, budżet, benchmarki, raporty QA) pozostają tylko lokalnie
  i nie powinny trafić do repozytorium bez przeglądu.
