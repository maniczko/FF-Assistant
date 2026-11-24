# FF Assistant P0 — stan prac, 23.11.2026

**Status: NIEUKOŃCZONE.** To jest migawka kodu do dalszych prac, a nie gotowy instalator ani naprawiona integracja desktopowa. Nie używać do spotkań jako potwierdzonego rozwiązania.

Aktualizacja 24.11: dołączono wcześniejszy syntetyczny koordynator capture i prototyp przepływu z jawnym zatwierdzeniem konkretnego tekstu przez PrivacyGate. Testy tych elementów: 14/14 PASS na danych syntetycznych. Dostępna jest diagnostyka `DIAGNOSTYKA-FIREFLIES-P0.cmd`. Kontrola wykryła processCount=0. Żaden z prototypów nie jest rzeczywistym adapterem ani nie jest podłączony do widgetu; odbiór pozostaje BLOCKED.

Aktualizacja diagnostyki na komputerze użytkownika 24.11: Fireflies działa (11 procesów, 2 okna, 1 aktywne nagranie). W stanie zwiniętym diagnostyka nie wykryła Copy ani Transcript. W rozwiniętym widoku Transcript w tym samym dokumencie Live Assist są Stop recording, Copy, Transcript i Search; Copy i Transcript udostępniają InvokePattern. Test syntetyczny `ci/test-observed-fireflies-selection.ps1` potwierdza, że istniejąca reguła akceptuje taki zestaw i odrzuca zwinięty lub niejednoznaczny. Nie uruchomiono kopiowania ani nie potwierdzono zachowania schowka, fokusu i pastylki. Skrypt z poprzedniej diagnostyki wykonanej w odizolowanym środowisku nie widział procesu mimo jego obecności w sesji użytkownika.

## Ustalenia z analizy kodu

* `Copy-Transcript.ps1` zwraca kod 0 po zmianie numeru sekwencji schowka i wykryciu niepustego tekstu. Nie dowodzi, że tekst pochodzi z właściwej transkrypcji ani że jest kompletny. Nie zabezpiecza i nie przywraca schowka.
* W przypadku zwiniętej pastylki skrypt może ją rozwinąć i celowo nie zwija jej z powrotem: w komentarzu wskazano wcześniejsze zamrożenia. Nie spełnia to kryterium zachowania stanu.
* Ten skrypt wymaga dokładnych nazw, typów kontrolek oraz jednego kandydata UIA. Wyjątki i różne niespełnione warunki są sprowadzane do tego samego komunikatu o otwarciu transkrypcji, więc nie pozwalają ustalić rzeczywistej przyczyny konkretnego błędu bez diagnostyki aktywnej aplikacji.
* Host Premium ukrywa i wyłącza poprzednie przyciski capture; jego akcja Podpowiedz wysyła komendę `hint` do sesji demonstracyjnej albo Realtime. Istnieje osobny worker `--desktop`, ale nie jest połączony z tym przyciskiem ani skrótem. Nie stwierdzono kompletnej ścieżki desktop → widget.
* Dostępna w historii paczka FirefliesCopy-test.zip została zidentyfikowana, lecz nie udało się pobrać jej do porównania z powodu braku działającego środowiska Python potrzebnego do transferu. Wniosek o konkretnej regresji względem copy.ps1 pozostaje niepotwierdzony.

## Wykonane

* Odseparowana gałąź z migawką wcześniejszych niezacommitowanych zmian Premium; pierwotny katalog pozostał nietknięty.
* Funkcja ograniczająca aktualny kontekst próbuje rozpoczynać go na granicy zdania, zachowuje końcowe pytanie i chroni pary UTF-16. Dla bardzo długiej wypowiedzi bez granicy zdania stosuje ograniczony fragment końcowy.
* Testy offline: 41 testów modułu i 111 testów integracyjnych PASS; w tym testy kontekstu, pojedynczego żądania oraz anulowania i nieaktualnych odpowiedzi. Są to testy syntetyczne, nie odbiór Fireflies.

## Wyniki odbioru

| Obszar | Status | Dowód / ograniczenie |
| --- | --- | --- |
| Wybór kontekstu i testy syntetyczne | PASS | `npm test` 41 + 111 |
| Dotychczasowa implementacja capture | FAIL | brak gwarancji źródła i przywrócenia stanu pastylki |
| Podłączenie capture do Podpowiedz i Ctrl+Alt+7 | FAIL | host wysyła komendę `hint`, worker desktop nie jest podłączony |
| Fireflies rozwinięty i zwinięty, 20/20 | BLOCKED | proces Fireflies niewidoczny w środowisku testowym |
| Fokus, zamrożenia, schowek i restart Windows | BLOCKED | brak rzeczywistego środowiska spotkania i testów odbiorczych |
| Płatne API i firmowe dane | BLOCKED | bez odrębnej zgody nie wykonywano wywołań i nie używano firmowych transkrypcji |
| Gotowa paczka do instalacji | BLOCKED | nie istnieje ukończona implementacja spełniająca Definition of Done |

## Prace pozostałe

Odzyskać `copy.ps1` i porównać selektory, uzyskać metadane UIA z aktywnej sesji testowej bez danych firmowych, wykonać adapter z ochroną schowka i kontrolą stanu, połączyć go z hostem oraz mechanizmem prywatności i zrealizować testy 20/20 na realnym Windows. Dopiero po uzyskaniu odrębnej zgody przeprowadzić płatną próbę OpenAI i test końcowy całego przepływu.
