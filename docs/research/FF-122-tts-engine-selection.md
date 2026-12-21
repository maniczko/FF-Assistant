# FF-122 — Wybór silnika streaming TTS i kosztów (L3 Audio)

**Cel:** Porównanie silników OpenAI Audio TTS oraz Realtime API pod kątem krótkich wskazówek mówionych (pojedyncze zdania, 30 zanonimizowanych próbek PL/EN/FR), czasu **first frame** (`p50`/`p95`) oraz kosztów — **bez podłączania do mikrofonu** (`FF-126`) i z zachowaniem bramki `opt-in` (`FF-128`, `FF-123`).

---

## 1. Kluczowe ustalenie rynkowo-architektoniczne (20.12.2026)

Z oficjalnego wykazu wycofań OpenAI wynika, że starsze modele jednokierunkowe HTTP `/v1/audio/speech` (**`tts-1`**, **`tts-1-hd`** oraz **`gpt-4o-mini-tts`**) zostały objęte harmonogramem wygaszania na **6 stycznia 2027**, a oficjalnie wskazanym następcą dla zastosowań interaktywnych jest **`gpt-realtime-2.1-mini`** (przez WebSocket/WebRTC Realtime API).

---

## 2. Zestawienie kandydatów, kosztów i charakterystyki

Ceny pochodzą z [cennika w repozytorium](../../config/tts-benchmark-pricing-2026-12-20.json) (stan na `2026-12-20`, źródło: `https://platform.openai.com/docs/pricing` oraz `https://platform.openai.com/docs/deprecations`). Dla krótkich wskazówek (~55 znaków ≈ ~3,9 s mowy ≈ ~98 tokenów audio przy ~25 tokenów/s oraz ~14 znaków/s):

| Model | Transport | Status OpenAI | Koszt wejścia / wyjścia | Koszt 30 pytań (offline) | Koszt 1000 wskazówek/mies. | Rola docelowa |
| --- | --- | --- | --- | --- | --- | --- |
| **`gpt-realtime-2.1-mini`** | WebSocket / WebRTC | **Aktywny (zalecany następca)** | `$0.60 / 1M` tok. tekstu in + `$20.00 / 1M` tok. audio out | `$0.05612` | `$1.871` | **Wybór podstawowy do wdrożenia L3 (`FF-124`)** |
| `gpt-4o-mini-tts` | HTTP `/v1/audio/speech` | Wycofanie **2027-01-06** | `$0.60 / 1M` tok. tekstu in + `$12.00 / 1M` tok. audio out | `$0.03377` | `$1.126` | Ewentualny fallback wyłącznie przed 01.2027 |
| `tts-1` | HTTP `/v1/audio/speech` | Wycofanie **2027-01-06** | `$15.00 / 1M` znaków | `$0.02347` | `$0.782` | Najtańszy przy bardzo krótkich zdaniach, lecz wygasa za ~2 tygodnie |
| `gpt-realtime-2.1` | WebSocket / WebRTC | Aktywny (flagowy) | `$4.00 / 1M` tok. tekstu in + `$64.00 / 1M` tok. audio out | `$0.18043` | `$6.014` | Odrzucony dla L3 (ponad 3x droższy bez zysku jakości dla 1-zdaniowych wskazówek) |

*(Wartości `firstFrameP50Ms` / `firstFrameP95Ms` w domyślnym przebiegu pochodzą z `offline_simulation`; uruchomienie rzeczywistego pomiaru `first frame` na żywym API wymaga jawnego runnera sieciowego + `allowPaidLive: true` oraz klucza API operatora.)*

---

## 3. Rekomendacja po benchmarku (`manual_decision_only`)

1. **Docelowy silnik dla `FF-124` (L3 Streaming):** **`gpt-realtime-2.1-mini`** w trybie **tylko wyjście audio (`modalities: ["audio"]` lub odpowiedź na gotowy tekst podpowiedzi)** — unika martwego toru przed zamknięciem `tts-1` / `gpt-4o-mini-tts` **6 stycznia 2027**, daje najniższe docelowe opóźnienie strumieniowe przez utrzymywany WebSocket i koszt ok. **$0.002 na krótką wskazówkę** (~$2 za 1000 wskazówek).
2. **Warunek bezpieczeństwa (zero mikrofonu):** Adapter Realtime w `FF-124` **nie może otwierać wejścia audio/mikrofonu** — wysyła wyłącznie zatwierdzony krótki tekst wskazówki i odtwarza zwrotny strumień PCM wyłącznie na jawnie wybrane słuchawki (`FF-123`) po bramce `createAudioPlaybackGate` (`FF-128`).
3. **Budżet i kontrola kosztów:** Rejestracja kosztu w `LiveBudgetGuard` (`FF-110`) przed wywołaniem + przerwanie strumienia w trakcie odtwarzania przyciskiem **Stop TTS / Mute (`FF-125`)** zatrzymuje dalsze pobieranie ramek.

---

## 4. Uruchomienie offline benchmarku 30 pytań

```powershell
node integration/live/tts-benchmark.mjs config/tts-benchmark-pricing-2026-12-20.json
```

Testy automatyczne (30 syntetycznych pytań, blokada mikrofonu, blokada niejawnego `openai_live`, walidacja cennika):
```powershell
node --test integration/tests/ff122-tts-benchmark.test.mjs
```
