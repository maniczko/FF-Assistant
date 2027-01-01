# FF-275 (P1-05): Spike techniczny — polski Montreal Forced Aligner (akcent i tempo lokalne)

**Data analizy:** 2026-12-19  
**Gałąź / zakres:** `gemini/ff275-mfa-spike` (`origin/main` @ `296926d84dd6ee31c198f692c9242584ef74eb7a`)  
**Status walidacji na żywo:** **NIEZWERYFIKOWANE na korpusie audio** (oczekuje na nagrania `FF-262`–`FF-263` oraz pomiary referencyjne Praat z `FF-266 T-05`).

---

## 1. Cel Spike’a

Sprawdzenie wykonalności i architektury wdrożenia polskiego modelu **Montreal Forced Aligner (MFA)** do:
1. Dopasowania czasowego słów i głosek (`.TextGrid`) do nagrania użytkownika w języku polskim.
2. Obliczania rzeczywistego **lokalnego tempa artykulacji** (sylaby/s oraz głoski/s w oknach mowy z wykluczeniem pauz) zamiast globalnego WPM lub stałego przelicznika `2,2` sylaby/słowo.
3. Weryfikacji **akcentu wyrazowego** (paroksytoniczny vs wyjątki `-yka/-ika` oraz przesunięcia akcentowe) w powiązaniu z konturem F0, energii i czasu trwania sylaby.

---

## 2. Kontrola środowiska docelowego Windows (pomiar rzeczywisty z 19.12.2026)

Na badanym hoście Windows sprawdzono obecność zależności wymaganych do uruchomienia MFA:

| Narzędzie | Wynik sprawdzenia na hoście |
|---|---|
| `python` / `python3` | Stub Microsoft Store (`AppData\Local\Microsoft\WindowsApps\python.exe`, exit `9009` — brak zainstalowanego Pythona) |
| `conda` | `NOT FOUND` |
| `mfa` | `NOT FOUND` |
| `praat` | `NOT FOUND` |
| `ffmpeg` / `ffprobe` | `NOT FOUND` |

**Wniosek architektoniczny:**  
Bundlowanie MFA + Kaldi/PyTorch + słowników (`~1,5–2,0 GB`) bezpośrednio w lekkim pakiecie Desktop P0 (`Install-DesktopP0.ps1`, obecny rozmiar rzędu kilkudziesięciu MB z WebView2) jest **niezasadne** (`bundleInDesktopP0Installer: false`). MFA może działać wyłącznie jako **opcjonalny zewnętrzny etap wsadowy po spotkaniu** (uruchamiany tylko wtedy, gdy na stanowisku wykryto lokalne środowisko MFA + model `polish_mfa`, z pełnym trybem awaryjnym „nieocenione” przy braku narzędzia).

---

## 3. Prototyp przygotowany w ramach Spike’a

Dodano bezinwazyjny moduł [mfa-alignment-spike.mjs](../../integration/coach/mfa-alignment-spike.mjs) oraz testy jednostkowe [ff275-mfa-spike.test.mjs](../../integration/tests/ff275-mfa-spike.test.mjs):
- `parsePraatTextGrid`: parser warstw `words` / `phones` z formatu Praat `TextGrid` (walidacja granic `xmax > xmin`).
- `computeLocalArticulationRate`: grupowanie słów w ciągłe okna mowy (rozdzielane pauzami `>= 250 ms`), liczenie rzeczywistego czasu mowy aktywnej (bez ciszy) oraz lokalnego tempa `syllablesPerSec` i `phonesPerSec`.
- `evaluatePolishStressPlacement`: reguły paroksytoniczne + wyjątki `-yka/-ika` oraz porównanie z profilem akustycznym sylab — **fail-closed** (`status: 'unobserved_acoustics'`) gdy brak pomiaru F0/energii/czasu.
- `evaluateMfaFeasibilityDecision`: jawna bramka gotowości wymagająca obecności binariów + przejścia walidacji `T-05`.

---

## 4. Kryteria decyzji Go / No-Go po dostarczeniu korpusu (`FF-266 T-05`)

Przejście z `HOLD_PENDING_HOST_AND_CORPUS_T05` na `GO_OPTIONAL_MODULE` wymaga wykonania na korpusie `K1–K2` oraz `I1–I4`:
1. **Dokładność granic słów i głosek:** mediana błędu dopasowania granic MFA względem ręcznego oznaczania w Praat (`T-05`) **≤ 25 ms**.
2. **Zgodność oceny akcentu z dwoma trenerami (`T-06`):** zgodność detekcji przesunięć akcentowych **≥ 85%**.
3. **Wydajność na CPU Windows:** czas wyrównania pojedynczego pliku MP3/WAV **< 0,5×** czasu trwania wypowiedzi (bez blokowania wątku UI).
4. **Licencja i prywatność:** pełne wykonanie offline (`0` wysyłek audio poza host użytkownika dla etapu alignmentu).
