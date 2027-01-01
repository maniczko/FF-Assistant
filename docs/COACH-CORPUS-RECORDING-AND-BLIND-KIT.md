# Coach głosu — Pakiet nagrywaniowy korpusu (`FF-262`–`FF-265`), złota prawda Praat (`FF-266`) i ślepa ocena trenerów (`FF-267`)

Ten dokument spina w jeden powtarzalny zestaw cały etap walidacji korpusowej Coacha głosu (`T-01`–`T-09`) bez wycieku nagrań ani danych osobowych do repozytorium i bez wysyłki audio do chmury bez jawnej zgody.

---

## 1. Przygotowanie środowiska nagraniowego (~20 min na cały własny korpus)

- **Format docelowy:** `WAV` PCM 16-bit, `16 kHz` lub `48 kHz`, mono (albo stereo — walidator uśrednia do mono), bez kompresji stratnej i bez automatycznej bramki szumu/AGC w systemie.
- **Akustyka bazowa (`I1–I3`, `N1–N5`, `K1–K2`):** cichy pokój, mikrofon ok. `15 cm` od ust, stabilny poziom wejściowy bez przesteru (`clippingRatioPct <= 0.5%`, cel `SNR >= 15 dB`, a dla oceny HNR/barwy cel `>= 30 dB`).
- **Katalog lokalny (POZA repozytorium Git!):** utwórz np. `corpus-private/` poza drzewem Git i zapisuj pliki wyłącznie pod anonimowymi identyfikatorami (`I1.wav`, `N1.wav`, `K1.wav` itd.).

---

## 2. Tekst wzorcowy i pytania do nagrań (jedno źródło prawdy z `voice-baseline.mjs`)

### Tekst wzorcowy (`I1`, `K1`, `K2`, `N1–N6`, `I1_gain_low`, `I1_gain_high`) — ~45 s
> Zarząd spółki przedstawił dziś wyniki za trzeci kwartał. Przychody wzrosły o dwanaście procent, a marża operacyjna poprawiła się dzięki niższym kosztom logistyki. Największy wzrost odnotowano w segmencie usług cyfrowych, który po raz pierwszy przekroczył jedną trzecią sprzedaży. W kolejnym kwartale firma planuje otwarcie dwóch nowych biur oraz rozbudowę zespołu wsparcia klienta. Prezes podkreślił, że priorytetem pozostaje stabilny rozwój i przewidywalność dla inwestorów.

### Pytania do próby pod presją (`I3`, wybierz 1, bez przygotowania — ~30 s)
1. *Dlaczego projekt jest opóźniony o dwa tygodnie i co zrobisz, żeby to nadrobić?*
2. *Klient mówi, że Wasza oferta jest o 20% za droga. Co odpowiadasz?*
3. *Masz 30 sekund: przekonaj zarząd, żeby nie obcinał Twojego budżetu.*
4. *Co było Twoją największą porażką w tym roku i czego Cię nauczyła?*

---

## 3. Lista 14 wymaganych nagrań (`FF-262`–`FF-265`)

| Zadanie | ID pliku | Czas | Instrukcja nagrania | Dodatkowe zastosowanie |
| --- | --- | --- | --- | --- |
| `FF-262` (T-01) | `I1.wav` | 30–65 s | Tekst wzorcowy, naturalne tempo, mikrofon ~15 cm | Baza dla `FF-265` (3× repeat) |
| `FF-262` (T-01) | `I2.wav` | 45–80 s | Mowa spontaniczna ~60 s (nad czym pracujesz i co jest najtrudniejsze) | Ocena mowy swobodnej |
| `FF-262` (T-01) | `I3.wav` | 20–45 s | Odpowiedź pod presją ~30 s na 1 pytanie z listy wyżej | Zmiana tempa pod presją |
| `FF-262` (T-01) | `I4.wav` | 120–210 s | Fragment rzeczywistego spotkania 2–3 min (z transkrypcją Fireflies) | Izolacja mówcy `FF-261` |
| `FF-263` (T-02) | `K1.wav` | 30–65 s | Lektor / dziennikarz radiowy #1 czyta tekst wzorcowy (`I1`) | `FF-258–260`, `FF-277` (wymagana pisemna zgoda!) |
| `FF-263` (T-02) | `K2.wav` | 30–65 s | Lektor / dziennikarz radiowy #2 (lub 2. podejście) czyta tekst wzorcowy (`I1`) | `FF-258–260`, `FF-277` (wymagana pisemna zgoda!) |
| `FF-264` (T-03) | `N1.wav` | 20–55 s | Tekst `I1` czytany celowo **o ~25% szybciej** | Kontrola tempa |
| `FF-264` (T-03) | `N2.wav` | 30–65 s | Tekst `I1` czytany celowo **monotonnie** (płaska intonacja) | Kalibracja `FF-273` |
| `FF-264` (T-03) | `N3.wav` | 30–65 s | Tekst `I1` z celową **antykadencją** (unoszeniem tonu) na końcach zdań | Walidacja `FF-260` |
| `FF-264` (T-03) | `N4.wav` | 30–65 s | Tekst `I1` z celowym **połykaniem końcówek** (gasnąca głośność) | Walidacja `endingFadeDb` |
| `FF-264` (T-03) | `N5.wav` | 30–70 s | Tekst `I1` z ok. **5 wtrąceniami „yyy” / „eee”** na minutę | Walidacja `FF-258` |
| `FF-264` (T-03) | `N6.wav` | 30–65 s | Tekst `I1` przy mikrofonie **~1 m od ust** (pogorszone SNR) | Walidacja `FF-272` |
| `FF-265` (T-04) | `I1_gain_low.wav` | 30–65 s | Tekst `I1` przy **obniżonym wzmocnieniu** mikrofonu (docelowo ok. -26 do -24 LUFS) | Test stabilności `R1` |
| `FF-265` (T-04) | `I1_gain_high.wav` | 30–65 s | Tekst `I1` przy **podwyższonym wzmocnieniu** mikrofonu (bez przesteru, różnica >= 4 dB LUFS względem `gain_low`) | Test stabilności `R1` |

### Wzór `manifest.json` (zapisz w katalogu korpusu)
```json
{
  "schemaVersion": 1,
  "samples": [
    { "sampleId": "I1", "file": "I1.wav", "language": "pl", "scenario": "update", "permission": "approved" },
    { "sampleId": "I2", "file": "I2.wav", "language": "pl", "scenario": "update", "permission": "approved" },
    { "sampleId": "I3", "file": "I3.wav", "language": "pl", "scenario": "objection", "permission": "approved" },
    { "sampleId": "I4", "file": "I4.wav", "language": "pl", "scenario": "decision", "permission": "approved" },
    { "sampleId": "K1", "file": "K1.wav", "language": "pl", "scenario": "update", "permission": "approved", "writtenConsentConfirmed": true, "cloudExportAllowed": false },
    { "sampleId": "K2", "file": "K2.wav", "language": "pl", "scenario": "update", "permission": "approved", "writtenConsentConfirmed": true, "cloudExportAllowed": false },
    { "sampleId": "N1", "file": "N1.wav", "language": "pl", "scenario": "update", "permission": "approved" },
    { "sampleId": "N2", "file": "N2.wav", "language": "pl", "scenario": "update", "permission": "approved" },
    { "sampleId": "N3", "file": "N3.wav", "language": "pl", "scenario": "update", "permission": "approved" },
    { "sampleId": "N4", "file": "N4.wav", "language": "pl", "scenario": "update", "permission": "approved" },
    { "sampleId": "N5", "file": "N5.wav", "language": "pl", "scenario": "update", "permission": "approved" },
    { "sampleId": "N6", "file": "N6.wav", "language": "pl", "scenario": "update", "permission": "approved" },
    { "sampleId": "I1_gain_low", "file": "I1_gain_low.wav", "language": "pl", "scenario": "update", "permission": "approved" },
    { "sampleId": "I1_gain_high", "file": "I1_gain_high.wav", "language": "pl", "scenario": "update", "permission": "approved" }
  ]
}
```
> **Zasada prywatności `FF-263`:** Dla `K1` i `K2` walidator twardo wymaga `writtenConsentConfirmed: true`. Jeśli `cloudExportAllowed` ma wartość `false`, nagrań nie wolno wysyłać do zewnętrznych modeli AI (wyłącznie lokalna analiza DSP + Praat + trenerzy).

---

## 4. Ścieżka uruchomienia krok po kroku (`0,00 USD`)

### Krok 1 — Walidacja WAV, SNR, clippingu, zgód i separacji wzmocnienia (`FF-262..265`)
```powershell
node scripts/Validate-VoiceCorpus.mjs --dir "C:\sciezka\do\corpus-private" --out "C:\sciezka\do\corpus-private\app-runs-anonymous.json" --blind-out "C:\sciezka\do\corpus-private\blind-pack"
```
Wynik `app-runs-anonymous.json` nie zawiera żadnych ścieżek, nazw plików `.wav`, nazwisk ani treści rozmów — można go bezpiecznie przekazać do `integration/coach/validation-comparator.mjs`.

### Krok 2 — Pomiar złotej prawdy w Praacie / `parselmouth` (`FF-266` / T-05)
```powershell
pip install praat-parselmouth numpy
python scripts/Measure-PraatGold.py --manifest "C:\sciezka\do\corpus-private\manifest.json" --annotations "C:\sciezka\do\corpus-private\annotations.json" --output "C:\sciezka\do\corpus-private\praat-reference.json"
```
Opcjonalny plik `annotations.json` dla ręcznych anotacji z opisu `FF-266` (liczba sylab w 10 fragmentach, liczba wypełniaczy, ręczny kontur końca frazy):
```json
{
  "I1": { "syllables": 182, "speechDurationSec": 39.4, "fillerCount": 0, "cadenceRate": 0.9 },
  "N5": { "syllables": 182, "speechDurationSec": 43.0, "fillerCount": 4, "cadenceRate": 0.85 }
}
```
Jeśli pole nie jest zaanotowane (np. `fillerCount`), skrypt wpisuje `null` (nigdy `0`).

### Krok 3 — Porównanie w komparatorze (`FF-265` / `FF-270`)
Pliki `app-runs-anonymous.json`, `praat-reference.json` oraz wypełnione talie trenerów z Kroku 4 podajemy bezpośrednio do `evaluateRepeatabilityAndGain()` i `evaluateCorpusValidation()` w `integration/coach/validation-comparator.mjs`.

---

## 5. Pakiet ślepej oceny dla dwóch niezależnych trenerów (`FF-267` / T-06)

Polecenie z Kroku 1 (`--blind-out`) generuje za pomocą `blindCards()` (`integration/coach/blind-assessment.mjs`):
- `trainer-a.json` — losowo przetasowana talia kart dla Trenera A (wyłącznie anonimowe UUID `code`, bez etykiet `I1`/`K1`/`N1`!),
- `trainer-b.json` — niezależnie przetasowana talia kart dla Trenera B,
- `blind-key.json` — klucz mapujący `code -> próbka` (przechowywany wyłącznie u koordynatora badania, **nie wysyłać trenerom!**),
- `INSTRUKCJA-TRENERA.md` — gotowa instrukcja do przekazania z paczką plików nazwanych wyłącznie kodem `<code>.wav`.

### Instrukcja dla Trenera (gotowa do wysłania)
1. Odsłuchuj nagrania **w słuchawkach**, w kolejności z Twojego pliku `trainer-a.json` / `trainer-b.json`. Nie znasz źródła ani etykiety próbki (kontrole pozytywne, negatywne i próby robocze są wymieszane).
2. Dla każdej karty oceń wyłącznie to, co rzeczywiście słyszysz, w skali **`1.0`–`5.0` co `0.5`** (`1.0`, `1.5`, `2.0`, `2.5`, `3.0`, `3.5`, `4.0`, `4.5`, `5.0`). Jeśli wymiaru nie da się ocenić z nagrania (np. brak kontekstu spotkania), wpisz `null`.
3. **8 wymiarów karty (zgodne z `blind-assessment.mjs`):**
   - `voice` — emisja głosu, oddech, stabilność fonacji, brak napięcia/gasnących końcówek,
   - `prosody` — intonacja, tempo, pauzy, kadencja/antykadencja, akcent logiczny,
   - `rhetoric` — klarowność tezy (BLUF), struktura argumentu, brak zbędnych zmiękczeń,
   - `meeting` — prowadzenie komunikatu biznesowego, zwięzłość, domykanie myśli,
   - `language` — poprawność językowa i dykcja (bez oceniania akcentu narodowego),
   - `correlation` — spójność między treścią wypowiedzi a sposobem jej wypowiedzenia,
   - `practice` — gotowość do pracy warsztatowej (wyraźna dźwignia poprawy w 1 ćwiczeniu),
   - `reliability` — wiarygodność nagrania do oceny (jakość audio, brak wątpliwości co do mówcy).
4. **Pola obowiązkowe dowodu na każdej karcie (wymagane przez `scoreBlind()`):**
   - `timestampMs` — dokładny moment w milisekundach (np. `12400` dla `00:12.4`) ilustrujący główną obserwację,
   - `strength` — 1 konkretna mocna strona do utrzymania,
   - `exercise` — 1 konkretne ćwiczenie (do 5 min) z mierzalnym warunkiem zaliczenia,
   - `confidence` — pewność oceny: `"low"`, `"medium"` lub `"high"`,
   - `wrongSpeaker` — `false` (lub `true`, jeśli w nagraniu nie da się jednoznacznie wskazać głównego mówcy),
   - `unsupportedAudio` — `false` (lub `true`, jeśli jakość dźwięku uniemożliwia rzetelną ocenę).
5. **Warunek gotowości pełnego pilotażu (`scoreBlind`):** min. `20` ocenionych kart (docelowo cały korpus PL/EN w min. 2 scenariuszach), `0` brakujących pól dowodowych, `0` flag `wrongSpeaker`/`unsupportedAudio` oraz zgodność międzysędziowska obu trenerów (`human`) porównana z `aiMean`.
