# FF-120: wykrywanie pytań i alertów (Live Copilot L2), raport z pomiarów

Data: 2026-12-15. Gałąź `feat/ff-120-question-suite`, zbudowana na FF-115 → FF-112/113.
Pomiary są offline: syntetyczne, niesensytywne wypowiedzi i symulowany strumień. **Nie ma tu jeszcze pomiaru na prawdziwym Fireflies Realtime ani na prawdziwym spotkaniu.**

## Co jest mierzone
- **Klasyfikacja tury** (`integration/live/eval-question-suite.mjs`). Każda wypowiedź z zestawu dostaje oczekiwany trigger:
  - `auto`: podpowiedź bez pytania;
  - `offer`: dyskretna propozycja (FF-116);
  - `none`: cisza.

  Wynik klasyfikatora (FF-113, na turze w kształcie z FF-112) jest porównywany z oczekiwanym.
- **Scenariusze rozmów** (`integration/tests/live-question-suite.test.mjs`): przeplot w grupie, pytania do innych, nakładanie się mówców, urwana wypowiedź i dopowiedzenie. Każdy jest odtwarzany przez cały potok z FF-115.
- **Godzinny pilotaż symulacyjny** (`integration/tests/live-pilot-sim.mjs`):
  - spotkanie 1:1, jedna wypowiedź co 30 s, 12 pytań do użytkownika co 5 minut;
  - resztę stanowią „dystraktory” z kategorii `none` i krótkie odpowiedzi użytkownika;
  - strumień spływa kawałkami (4 słowa na chunk, 400 ms opóźnienia), generator odpowiada po 2,5 s;
  - działają cooldown, budżet, deduplikacja i ważność z FF-115.

Uruchomienie:
```
node integration/live/eval-question-suite.mjs
node integration/live/eval-question-suite.mjs --suite integration/live/fixtures/question-suite-holdout.json
node integration/tests/live-pilot-sim.mjs
```

## Zestawy
| Zestaw | Wypowiedzi | Pytania do użytkownika | Uwagi |
|---|---|---|---|
| `question-suite.json` (główny) | 120 | 50 | PL/EN, 1:1 i grupa: prośby, pytania do grupy, retoryczne, do innych, small talk, zdania-pułapki, nakładanie, urwane, nieznany mówca, własne wypowiedzi |
| `question-suite-holdout.json` (kontrolny) | 44 | 18 | Napisany po strojeniu na zestawie głównym, uruchomiony raz, bez dalszego strojenia |

**Zastrzeżenie:** oba zestawy i klasyfikator pisał ten sam autor. Wynik na zestawie głównym po strojeniu jest więc optymistyczny z definicji. O tym, jak reguły radzą sobie z nowymi sformułowaniami, mówi zestaw kontrolny.

## Wyniki: klasyfikacja
| Miara | Główny, pierwszy przebieg (przed strojeniem) | Główny, po strojeniu | Kontrolny, przed poprawką błędu | Kontrolny, końcowy |
|---|---|---|---|---|
| Trafność triggera | 89,2% | 100% | 72,7% | **75,0%** |
| Pytania do użytkownika rozpoznane jako `auto` | 96,0% | 100% | 77,8% | **83,3%** |
| Precyzja `auto` | 89,2% | 100% | 76,2% | **77,3%** |
| Niechciane `auto` wśród `none` | 14,9% (7/47) | 0% | 26,3% (5/19) | **26,3% (5/19)** |
| Niechciane `auto` lub `offer` wśród `none` | 21,3% | 0% | 36,8% | **36,8%** |

**Strojenie na zestawie głównym:** wyłącznie reguły ogólne, bez wyjątków pod konkretne zdania.
- skróty angielskie (`what's`);
- „the question is”;
- znaczniki dyskursu („Co ciekawe,”);
- „I need to…” jako własne zadanie mówcy;
- logistyka („słyszycie mnie?”, „mogę udostępnić ekran?”);
- retoryka:
  - „kto by + pomyślał / spodziewał się”;
  - „who doesn't love…”;
  - odpowiedź zaczynająca się od „Że…”;
  - odpowiedź powtarzająca słowo z pytania („No i co teraz? Teraz…”);
- dopełniacz imion („pytanie do Marka”), wołacz w środku zdania;
- kolizja polskiego „was” z angielskim „was”.

**Poprawka na zestawie kontrolnym:** po pierwszym przebiegu poprawiony został jeden błąd techniczny. Wzorzec logistyki „jesteście (wszyscy)” nie miał kotwicy końca i łapał „Jesteście w stanie dowieźć…”. Dlatego podane są obie kolumny.

**Pomyłki na zestawie kontrolnym** (11/44, nie poprawiane):
- **Pytania bez znaku zapytania i bez typowego słowa pytającego (nie wykryte):**
  - „Którędy idą dane…”;
  - „Powiedz mi, jaki…”;
  - „Tell me more about…”;
  - „Będę wdzięczny za informację do czwartku”.
- **Retoryczne z „?” (fałszywe `auto`):**
  - „Ale kto ma na to czas?”;
  - „What could possibly go wrong?”;
  - „That was quick, wasn't it?”;
  - „Po co nam kolejne narzędzie? Nie potrzebujemy go.”
- **Logistyka:** „Na czym skończyliśmy?” (`auto`), „czy wszyscy już są?” (`offer`).
- **Prośba do innej osoby** w formie „Mam prośbę do Anny:” (`offer` zamiast `none`).

## Wyniki: scenariusze rozmów (przez cały potok)
| Scenariusz | Wynik |
|---|---|
| Przeplot w grupie: Klient→Marek, odpowiedź Marka, Anna→Iwo, podsumowanie | 1 podpowiedź, tylko na pytanie Anny do Iwo |
| Pytania do innych osób, z ich odpowiedziami | 0 podpowiedzi, 0 propozycji |
| Klient pyta, gdy użytkownik jeszcze mówi (nakładanie) | tylko `offer`, bez automatu |
| Urwana wypowiedź („Chciałbym zapytać, czy moglibyśmy”) | tylko `offer` |
| Pytanie z dopowiedzeniem po 1,6 s | 1 pokazana podpowiedź, zbudowana na obu częściach |
| 10 pytań co 4 s (FF-115, LC-Q22) | maksymalnie 1 generacja naraz, ≥ 20 s między startami, wygrywa najnowsze |

**Błąd znaleziony przez scenariusz urwanej wypowiedzi:** wypowiedź kończąca się czasownikiem modalnym („moglibyśmy”, „could”) była traktowana jak zakończona i dostawała `auto`. Modalne i posiłkowe na końcu wypowiedzi są teraz końcówką niepełną. Detektor czeka wtedy 3 s, a klasyfikator daje co najwyżej `offer`.

## Wyniki: godzinny pilotaż symulacyjny
| Dystraktory z zestawu | Pytania z podpowiedzią | Niechciane podpowiedzi pokazane / 10 min | Starty anulowane przed pokazaniem | Odrzucone przez budżet | Maks. generacji naraz |
|---|---|---|---|---|---|
| głównego (34 wzorce) | 12/12 | 0 | 5 | 0 | 1 |
| kontrolnego (15 wzorców) | **6/12** | **4,17** | 0 | 10 | 1 |

- **Na zestawie głównym** 5 startów anulowano, zanim cokolwiek się pokazało. Tura zamknęła się na fragmencie wypowiedzi po 1,5 s ciszy między chunkami, a dalsza część przyszła jako korekta. Użytkownik nic nie widzi, ale każde takie wywołanie kosztowałoby zapytanie do modelu, gdy generator będzie płatny.
- **Na zestawie kontrolnym:**
  - cel QA „≤ 1 niepożądany trigger na 10 minut” **nie jest spełniony**;
  - fałszywe alarmy zużywają budżet 6 na 10 minut, przez co prawdziwe pytania odpadają (`drop_budget` = 10). Limit chroni przed spamem, ale przy wysokim odsetku fałszywych alarmów obniża trafność.

## Proponowane limity (FF-115), potwierdzone w symulacji, nie w pilotażu
| Parametr | Wartość | Co pokazał pomiar |
|---|---|---|
| Cooldown | 20 s | 10 pytań co 4 s: maksymalnie 3 starty, 0 nakładających się odpowiedzi |
| Budżet | 6 na 10 min | Utrzymuje spam w ryzach, ale przy złym klasyfikatorze wypycha prawdziwe pytania |
| Deduplikacja | 5 min | Powtórzone pytanie 3 razy daje 1 podpowiedź; inna liczba daje nowe pytanie |
| Ważność podpowiedzi | 90 s | Pokazana podpowiedź wygasa; nowsza ją zastępuje |
| Cisza po pełnym zdaniu / bez interpunkcji / urwanej | 0,9 / 1,5 / 3 s | Przy chunkach co ~1,4 s próg 1,5 s jest na granicy: 5 przedwczesnych startów na godzinę |

## Wnioski i rekomendacja
1. **Tryb `auto` z samymi regułami nie jest gotowy na prawdziwe spotkania.** Na nowych sformułowaniach 26% wypowiedzi „none” daje niechciany automat, a w godzinnej symulacji wychodzi ~4 na 10 minut przy celu ≤ 1.
2. **Domyślnym trybem powinien być półautomatyczny (FF-116).** Wszystko, co klasyfikator uzna za `auto`, pokazujemy najpierw jako `offer` („Przygotować podpowiedź?”). Fałszywy alarm kosztuje wtedy jedno spojrzenie, a nie zapytanie do modelu.
3. **Następny krok jakościowy:**
   - zebrać 50–100 zanonimizowanych tur z prawdziwych spotkań;
   - dołożyć je jako trzeci zestaw kontrolny;
   - rozważyć drugi etap: tani model potwierdzający `auto` tylko dla kandydatów z reguł.
4. **Próg ciszy 1,5 s dla tekstu bez interpunkcji** trzeba zmierzyć na prawdziwym strumieniu Fireflies: kadencję chunków i to, czy końcowa wersja dostaje interpunkcję.

## Odniesienia do kryteriów
- **FF-112:** protokół z ≥ 50 pytaniami, regresje przy retorycznych i nakładających się. Pokryte offline, zob. tabele powyżej i `live-turn-intent.test.mjs`.
- **FF-113:** ≥ 50 pytań testowych i ręczny przegląd fałszywych triggerów. Pokryte, zob. listę pomyłek.
- **FF-115:** LC-Q17–Q22 i 60 minut bez spamu. Q17–Q22 pokryte w symulacji. 60 minut bez spamu jest spełnione tylko dla dystraktorów z zestawu głównego, dla kontrolnego nie.
- **FF-120:** trafność i false positives podane liczbowo, limity zweryfikowane pomiarami. Tak, ale na danych syntetycznych.
