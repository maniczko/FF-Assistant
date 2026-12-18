# FF-117: pełny automat podpowiedzi tekstowych (z zabezpieczeniami) — raport

Data: 2026-12-18. Gałąź `feat/ff-117-full-auto`, zbudowana na #41 (FF-125).

## Co już było i co doszło
Pełny automat istniał już w profilu sugestii z FF-119: poziom kategorii „Automatycznie”. Wysyłał jednak każdą wykrytą kategorię od razu, z tymi samymi progami co propozycje. Teraz „Automatycznie” wysyła bez kliknięcia tylko wtedy, gdy spełnione są wszystkie zabezpieczenia. W przeciwnym razie pokazuje dyskretną propozycję z FF-116 z powodem (`reason`), który widać w zdarzeniu.

| Zabezpieczenie | Reguła | Powód propozycji |
|---|---|---|
| Próg pewności | Klasyfikator tur (FF-113/114) mówi `auto`: znana inna osoba, kompletna tura, pytanie lub prośba skierowane do użytkownika. Nieznany mówca, nakładanie, pytanie do kogoś innego, adresat tylko z kolejności wypowiedzi albo rozmowa 1:1 bez znanej listy uczestników nigdy nie dają automatu. | `low_confidence` |
| Odstęp | Najwyżej jedno automatyczne zapytanie na 90 s. | `cooldown` |
| Limit kosztu | Najwyżej 20 automatycznych zapytań na sesję. Licznik rośnie przed zapytaniem, więc liczy też nieudane. Dalej działają też limity budżetu z FF-024. | `auto_limit` |
| Pojedyncze zapytanie | Nigdy dwa odczyty ani dwa zapytania naraz. Duplikaty tematu i limit 3 kart na 10 min zostają jak były. | — |
| Natychmiastowa pauza | Pauza Live z FF-125 (Ctrl+Alt+Shift+P) wstrzymuje analizę od razu. Stop przerywa trwające zapytanie, a spóźniona odpowiedź jest odrzucana. | — |
| Jawna zgoda | Okno zgody mówi, że kategorie „Automatycznie” wysyłają bez kliknięcia. Teraz wymienia też te zabezpieczenia i skrót pauzy. Domyślną odpowiedzią jest „Nie”. | — |

Wynik pokazuje się tylko w karcie (widgecie), jak dotąd.

## Pomiar szumu (Twoje zastrzeżenie)
`node integration/live/eval-app-suggestions.mjs`, wiersz `auto`:

| Zestaw | Automat na zdaniach, które nie powinny niczego wywołać | Pytania do użytkownika wysłane od razu |
|---|---|---|
| główny | **0/47 (0%)** | 6/60 (10%) |
| holdout | **0/19 (0%)** | 2/21 (9,5%) |
| holdout2 | **0/25 (0%)** | 1/20 (5%) |

Dla porównania próg „zrównoważony” daje w holdout2 56% propozycji na takich zdaniach. Automat jest więc bardzo ostrożny. Od razu wychodzą tylko pytania zaadresowane wprost (z imieniem), a reszta zostaje propozycją. To celowe przy obecnym szumie. Poluzowanie, np. rozmowa 1:1 ze znaną listą uczestników, wymaga testu na prawdziwych spotkaniach.

## Testy (`integration/tests/full-auto.test.mjs`)
- **LC-Q17:** pytanie do użytkownika daje dokładnie jedno automatyczne zapytanie. Kolejne odczyty tej samej tury nie wywołują go ponownie.
- **LC-Q18:** pytanie retoryczne, pytanie do innej osoby i własna wypowiedź nie dają żadnego zapytania, najwyżej propozycję.
- **LC-Q19:** nieznany mówca albo brak adresata daje propozycję `low_confidence`, nigdy wysyłkę.
- **LC-Q20:** 30 odczytów rozmowy bez pytań daje 0 zapytań i 0 kart.
- **LC-Q21:**
  - Stop w trakcie zapytania przerywa jego sygnał, więc nie zostaje żadne aktywne połączenie, a spóźniona odpowiedź jest odrzucana.
  - Pauza Live wstrzymuje analizę.
  - Po wznowieniu jest nowy punkt odniesienia, więc mowa z czasu pauzy nie jest analizowana.
- **LC-Q22:** 10 pytań naraz daje 1 zapytanie. Pytanie w czasie odstępu daje propozycję `cooldown`, a limit sesji propozycję `auto_limit`. Nigdy nie było dwóch zapytań naraz.
- **Pomiar:** 0 automatycznych wysyłek na zdaniach „none” we wszystkich zestawach. Automat jest osiągalny na każdym zestawie i obejmuje co najwyżej 25% pytań.
- Test profilu FF-119 zaktualizowany do nowej reguły: zdanie o ryzyku dostaje propozycję, pytanie do użytkownika o ryzyko idzie od razu.
- **Kontrola mutacyjna:** 5/5 zabezpieczeń wykrytych:
  - bez progu pewności;
  - bez odstępu;
  - bez limitu;
  - licznik dopiero po zapytaniu;
  - zabezpieczenie zamienione na ciche porzucenie.

  Dwa mutanty okazały się równoważne (kolejność wypowiedzi i brak mówcy klasyfikator i tak obniża do propozycji), więc martwy kod kolejności usunięto.

## Ograniczenia
- Stary przełącznik startu `paid-now`/`notion-now` (bez profilu) nie dostał tych zabezpieczeń. Interfejs go nie wysyła, używają go tylko testy. Jedyną ścieżką pełnego automatu w aplikacji jest profil.
- Odstęp 90 s i limit 20 na sesję to wartości wstępne, bez ustawień w interfejsie.
- Brak testu na prawdziwych spotkaniach (Gate L2). Pomiar dotyczy zestawów pytań, nie żywej transkrypcji Fireflies.

## Poprawka po przeglądzie (Codex, #42)

Czytnik widzi ostatnią widoczną linię bez dowodu, że rozmówca skończył. Automat wymaga więc zdania zakończonego `.`, `?` lub `!` (`classifyEnding` = `complete`); linia urwana (`Iwo, możesz`, `…termin,`) lub bez znaku końca (`Iwo, kiedy wyślesz ofertę`) daje zwykłą propozycję z powodem `low_confidence`. Test: LC-Q19; mutanty (usunięcie warunku, dopuszczenie `neutral`) zabite. Pomiar bez zmian.

