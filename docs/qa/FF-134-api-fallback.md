# FF-134: zachowanie, gdy API jest niedostępne — raport

Data: 2026-12-18. Gałąź `feat/ff-134-api-fallback`, zbudowana na #38 (FF-119).

## Zakres
Kryteria to LC-Q36 (kontrolowana degradacja przy zmianie planu lub wyłączeniu usługi) oraz brak niewidocznych wywołań AI.

W tej aplikacji tryb Live czyta tekst Fireflies z ekranu, a AI dostarcza OpenAI. Strumień Fireflies Realtime (FF-095) nie jest jeszcze podłączony. Dla Fireflies ten raport dotyczy więc odczytu z ekranu, który już wcześniej zatrzymywał się przy utracie źródła (`source_or_restore`, `continuity_lost`). Wycofanie bety Realtime trzeba będzie obsłużyć razem z FF-095.

## Zmiany
- **Wyczerpane środki na koncie OpenAI** (HTTP 429 z `insufficient_quota` albo zdarzenie strumienia z tym kodem) to teraz osobny błąd `ai_quota_exhausted`. Wcześniej był mylony z chwilowym limitem zapytań.
  - Sprawdzane są najwyżej 4 KiB treści błędu. Treść nie trafia do logów ani komunikatów.
  - Dotyczy to wszystkich trzech ścieżek zapytań: strumieniowej, JSON (`postJson`) i analizy tonu.
- **Błąd stały** to odrzucony klucz, brak klucza albo brak środków. Wtedy automatyczne sugestie z AI:
  - zatrzymują się na stałe, ze stanem `off` i polem `fallback: 'local'`;
  - nie ustawiają zegara, nie ponawiają zapytań w tle, a Wznów nic nie robi;
  - otwarta propozycja zostaje wycofana.
  - To samo dzieje się, gdy błąd przyjdzie po kliknięciu propozycji.
- **Błąd chwilowy** to limit zapytań, przekroczony czas albo awaria. Sugestie zostają wstrzymane i do czasu wznowienia przez użytkownika nic nie jest wysyłane.
- **Komunikaty w aplikacji są po polsku** i nie pokazują technicznych kodów:
  - **błąd stały:** „Sugestie z AI wyłączone, nic więcej nie jest wysyłane”, z przyczyną i podpowiedzią, że można uruchomić sugestie lokalne (bez AI) albo poprosić o podpowiedź ręcznie po naprawie;
  - **błąd chwilowy:** „Sugestie wstrzymane…”, z prośbą o wznowienie, gdy usługa wróci.
  - Ręczna podpowiedź zna nowy kod i pokazuje ten sam komunikat o środkach.

## Testy
- **`api-fallback.test.mjs`:**
  - 429 z brakiem środków kontra zwykły 429; uszkodzona treść błędu; limit 4 KiB;
  - wszystkie ścieżki klienta OpenAI;
  - zatrzymanie przy każdym błędzie stałym: brak kolejnych wywołań, brak zegara, Wznów nic nie robi, tryb lokalny da się od razu włączyć;
  - wstrzymanie przy każdym błędzie chwilowym;
  - błąd stały po kliknięciu propozycji;
  - teksty w interfejsie.
- **`manual-hint.test.mjs`:** mapowanie kodów dla ręcznej podpowiedzi.
- **Kontrola mutacyjna:** 9/9 celowych uszkodzeń wykrytych. Jedna luka wyszła w pierwszym przebiegu (ścieżka `postJson`) i dopisałem dla niej test.

## Ograniczenia
- Komunikat w aplikacji jest sprawdzany przez test tekstu i parsowanie skryptu w testach klikających po interfejsie, a nie przez wywołanie prawdziwego błędu OpenAI w oknie.
- Nie ma automatycznego wznawiania po błędzie chwilowym. To decyzja celowa: bez kliknięcia użytkownika nic nie jest wysyłane.
- Fireflies Realtime (wycofanie bety, zmiana planu) czeka na FF-095.
