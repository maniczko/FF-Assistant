# FF-119: profil sugestii dla każdej kategorii — raport

Data: 2026-12-17. Gałąź `feat/ff-119-suggestion-profile`, zbudowana na #37 (FF-113/114 w trybie sugestii).

## Co jest „komendą” w trybie sugestii
Tryb sugestii nie uruchamia poleceń z edytora poleceń, tylko kategorie: pytania, ryzyka, decyzje i terminy, rozbieżności, pytanie do mnie, wsparcie językowe, negocjacje, wsparcie EN. Dlatego profil jest przypisany do kategorii. Długość i język zwykłych poleceń z edytora już były zapisywane osobno dla każdego polecenia i ta zmiana ich nie dotyka.

## Ustawienia każdej kategorii
| Ustawienie | Wartości | Domyślnie |
|---|---|---|
| Poziom | wyłączone · propozycja (FF-116, wysyła dopiero po kliknięciu) · automatycznie (wysyła od razu) | propozycja; „wsparcie EN” wyłączone |
| Próg | ostrożny · zrównoważony · czuły | zrównoważony |
| Szczegółowość | krótko · standardowo · szczegółowo | standardowo |
| Język | jak w rozmowie · polski · angielski · francuski | jak w rozmowie |

Do tego dochodzi odstęp odczytu (30, 60 lub 180 s).

**Próg**
- **Zrównoważony** to klasyfikator FF-113/114 z #37.
- **Czuły** to same reguły słów kluczowych, czyli więcej propozycji.
- **Ostrożny** wymaga, żeby wypowiedź o coś pytała lub prosiła i była skierowana do użytkownika albo do grupy. Samo stwierdzenie „Mamy ryzyko opóźnienia” nie da propozycji, dopóki ktoś o nie nie zapyta.
- **Własne wypowiedzi nigdy nie dają propozycji**, niezależnie od progu.

**Szczegółowość i język** trafiają tylko do zapytania tej jednej kategorii. Wspólne polecenie sugestii się nie zmienia.

## Zapis i przywracanie
- **Plik:** `%LOCALAPPDATA%\FfAssistant-P0\suggestion-profile.json` (testy podmieniają go zmienną `FF_SUGGESTION_PROFILE_FILE`). Każda zmiana w menu jest zapisywana od razu, przez plik tymczasowy.
- **Uszkodzony plik:** aplikacja przyjmuje ustawienia domyślne i nie nadpisuje pliku, dopóki użytkownik czegoś nie zmieni. Nieprawidłowe pole wraca do wartości domyślnej, a pozostałe pola zostają.
- **Proces roboczy:** profil dociera z poleceniem `auto-start` jako base64 JSON (najwyżej 4096 znaków). Proces roboczy normalizuje go ponownie. Uszkodzony profil oznacza odmowę startu (`invalid_profile`), a nie start z innymi ustawieniami.
- **Bez profilu** (starsze wywołania) wszystko działa jak przed zmianą.
- **Zgoda na OpenAI:** gdy któraś kategoria jest ustawiona na „automatycznie”, okno zgody mówi wprost, że te kategorie wysyłają fragment od razu, bez kliknięcia.

## Pomiar progów (`node integration/live/eval-app-suggestions.mjs`)
| Zestaw | Propozycje na wypowiedziach „none”: czuły / zrównoważony / ostrożny | Pytania i prośby do użytkownika |
|---|---|---|
| Główny | 57,4% / 0% / 0% | 100% przy każdym progu |
| Pierwszy kontrolny | 73,7% / 21,1% / **5,3%** | 81,0% przy każdym progu |
| Nowy kontrolny | 84,0% / 56,0% / 56,0% | 95,0% przy każdym progu |

Na nowym zestawie próg ostrożny nie pomaga. Pozostały szum to pytania retoryczne, które klasyfikator uznaje za prawdziwe pytania do użytkownika, więc żaden próg oparty na nim tego nie odfiltruje.

## Testy
- **`auto-suggestions.test.mjs`:**
  - normalizacja i odczyt argumentu `auto-start`;
  - poziomy dla każdej kategorii (wyłączone, propozycja, od razu) w jednej sesji;
  - szczegółowość i język przekazywane tylko dla kategorii, która je ustawiła;
  - zachowanie bez profilu;
  - progi z przykładami;
  - pomiar progów.
- **`desktop-worker.test.mjs`:** prawdziwy proces roboczy odmawia uszkodzonego profilu, odmawia profilu ze wszystkimi kategoriami wyłączonymi i startuje z poprawnym.
- **`ci/test-suggestion-profile.ps1`:**
  - ustawienia domyślne, uszkodzony plik, zapis i odczyt;
  - argument z interfejsu odczytany przez moduł procesu roboczego;
  - prawdziwe menu WPF: przywrócony stan i zmiana jednej kategorii, po której pozostałe zostają bez zmian.
- **`test-auto-suggestions.ps1` i `test-productivity-ui.ps1`** używają odizolowanego pliku profilu.
- **Kontrola mutacyjna:** 13/13 celowych uszkodzeń wykrytych.
  - W pierwszym przebiegu przeżyły 3: kategoria „wyłączona”, próg w pętli i przyjęcie uszkodzonego profilu.
  - Dopisałem dla nich testy. Test procesu roboczego kończy się teraz błędem zamiast zawieszać się, gdy brakuje zdarzenia.

## Ograniczenia
- Zmiana w menu działa od następnego uruchomienia sugestii. Działającej sesji to nie zmienia.
- Profil jest jeden na komputer, wspólny dla wszystkich spotkań.
- „Automatycznie” bez kliknięcia przy obecnym szumie (56% na nowym zestawie) będzie kosztować. Domyślnie żadna kategoria nie jest automatyczna.
