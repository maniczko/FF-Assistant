# FF-116 i FF-114: tryb półautomatyczny i ostrożne ustalanie adresata — raport z pomiarów

Data: 2026-12-17. Gałąź `feat/ff-116-114-semi-auto`, zbudowana na FF-120 → FF-115 → FF-112/113.
Pomiary offline: dane syntetyczne i symulowany strumień. **Nie ma tu pomiaru na prawdziwym Fireflies Realtime ani na prawdziwym spotkaniu.**

## Co się zmieniło

### FF-116: tryb półautomatyczny (`mode: 'semi'`, domyślny)
- Wykryte pytanie daje tylko propozycję `hint.offer` („Przygotować podpowiedź?”). Propozycja niesie wyłącznie identyfikatory i flagi: `offerId`, `turnId`, `chunkIds`, `intent`, `suggested`, `uncertain`, `expiresAtMs`. Nie zawiera tekstu.
- Kontekst rozmowy trafia do generatora wyłącznie w `hint.start`. To zdarzenie powstaje tylko po `accept(offerId)`, więc bez kliknięcia nie ma płatnego zapytania.
- Widoczna jest najwyżej jedna propozycja naraz. Propozycja znika (`hint.offer.withdraw`), gdy:
  - minie jej ważność (30 s);
  - pojawi się nowsze pytanie, a dla dopowiedzenia z tej samej tury powodem jest `updated`;
  - Fireflies poprawi tekst tury, z której powstała (wtedy przychodzi propozycja dla poprawionego pytania);
  - użytkownik wstrzyma lub zatrzyma Live albo zamknie propozycję.
- Kliknięcie po czasie albo na wycofaną propozycję kończy się `offer.rejected` i niczego nie wysyła.
- Zamknięta propozycja jest zapamiętana, więc to samo pytanie zadane ponownie w ciągu 5 minut nie wraca.
- Zaakceptowana podpowiedź omija przerwę między podpowiedziami i limit automatu, bo użytkownik sam o nią poprosił. Obowiązuje jednak zasada „jedna generacja naraz”: nowsza akceptacja anuluje trwającą.
- Propozycje mają własny limit, 10 na 10 minut. Automat ma osobny, 6 na 10 minut, i wzajemnie się nie wypierają.
- `mode: 'auto'` zostaje dla FF-117: jasne pytania startują od razu, a niepewne są propozycjami.

### FF-114: nazwa mówcy tylko jako wskazówka
Klasyfikator zwraca teraz `uncertain`, listę `uncertainty` i `addresseeBasis`. Ta ostatnia mówi, skąd wiadomo, do kogo jest wypowiedź: `explicit` (imię albo zwrot do grupy w tekście), `inferred` (tylko z etykiet lub kolejności wypowiedzi) albo `none`.

| Powód niepewności | Kiedy | Skutek |
|---|---|---|
| `roster_unknown` | Rozmowa wygląda na 1:1, ale skład spotkania nie był podany, a trzecia osoba mogła jeszcze nie mówić | Propozycja zamiast automatu |
| `turn_order_only` | W grupie jedynym dowodem jest to, że użytkownik mówił ostatni | Propozycja |
| `generic_speaker_label` | Etykieta mówcy typu „Speaker 2” (Fireflies nie rozpoznał mówcy) | Propozycja |
| `label_resembles_user` | Etykieta wygląda jak imię użytkownika, ale nie jest jego etykietą, np. „Iwo (telefon)”. Najpewniej to sam użytkownik z drugiego urządzenia | Cisza |
| `reported_question` | Pytanie przekazane od kogoś innego („Szef pyta: kiedy…?”) | Propozycja |
| `conflicting_names` | W pytaniu pada imię użytkownika i innej osoby | Grupa, propozycja |
| `addressee_unknown`, `overlap`, `speaker_unknown` | Jak wcześniej, teraz także jako flaga | Propozycja |

**Zmiana zachowania:** w spotkaniu grupowym pytanie w 2. osobie, zadane zaraz po wypowiedzi użytkownika, dawało wcześniej automat. Teraz daje propozycję. Dotyczy to 4 pozycji z zestawów FF-120 (q47–q49 i h18). Ich oczekiwania zmieniłem z `auto` na `offer` i oznaczyłem polem `note`.

**Poprawka znaleziona przez nowy zestaw:** powitanie przed zdaniem logistycznym („Dzień dobry, możemy zaczynać?”) wywoływało automat. Wzorzec small talku dopuszcza teraz powitanie na początku zdania.

## Wyniki

### FF-116, kryterium odbioru: test 20 triggerów
`live-semi-auto.test.mjs`: 20 różnych pytań do użytkownika w rozmowie 1:1, przesyłanych kawałkami jak strumień Fireflies.

| Scenariusz | Płatne zapytania (`hint.start`) | Propozycje | Wynik |
|---|---|---|---|
| Bez akceptacji | **0** | 20 (każda wygasła po 30 s) | Żadne zdarzenie nie zawiera tekstu rozmowy |
| Z akceptacją po 1,5 s | 20 | 20 | 20/20 dostarczonych. Kontekst każdego zapytania kończy się dokładnie tym pytaniem, które było proponowane. Najwyżej 1 generacja naraz, 0 odrzuceń |

Scenariusze błędów, każdy sprawdzony testem:
- akceptacja po czasie, akceptacja wycofanej propozycji i akceptacja podczas pauzy kończą się odrzuceniem;
- przy korekcie źródła przychodzi nowa propozycja z poprawionym tekstem;
- jeśli generacja po akceptacji się nie uda, nic się nie pokazuje, a kolejna akceptacja działa;
- druga akceptacja w trakcie generacji anuluje pierwszą, a jej spóźniony wynik jest odrzucany.

### FF-114, kryterium odbioru: rozmowy dwugłosowe
`integration/live/fixtures/two-voice-suite.json`: 12 rozmów, 53 wypowiedzi. Pułapki:
- skład spotkania niepodany;
- wypowiedzi użytkownika pod drugą etykietą;
- etykiety generyczne;
- trzecia osoba dołącza w trakcie;
- rozmówca powtarza pytanie użytkownika i sam odpowiada;
- pytanie przekazane od kogoś innego;
- nakładanie się mówców;
- dwa imiona w jednym pytaniu.

Uruchomienie: `node integration/live/eval-two-voice.mjs`.

| Miara | Wynik |
|---|---|
| Pewne, a błędne przypisanie adresata | **0** |
| Automat na wypowiedzi nie do użytkownika | **0** |
| Niejednoznaczne wypowiedzi oznaczone `uncertain` albo przemilczane | **15/15** |
| Jasne pytania do użytkownika z automatem | 13/13 |

### Skutek dla zestawów FF-120
| Zestaw | Trafność | Pytania do użytkownika z automatem | Niechciane automaty |
|---|---|---|---|
| Główny (120) | 100% | 100% | 0% |
| Kontrolny (44) | 75,0% | 83,3% | 26,3% |

Te liczby są takie same jak w FF-120. Zestawy z FF-120 testują treść wypowiedzi, a FF-114 dotyczy etykiet mówców.

### Godzinny pilotaż symulacyjny (`node integration/tests/live-pilot-sim.mjs`)
Rozmowa 1:1, 12 pytań do użytkownika, reszta to wypowiedzi „none” z danego zestawu.

| Dystraktory | Tryb i zachowanie użytkownika | Płatne zapytania | Pytania z podpowiedzią | Niechciane podpowiedzi / 10 min | Niechciane propozycje / 10 min |
|---|---|---|---|---|---|
| główny | auto | 17 | 12/12 | 0 (5 anulowanych przed pokazaniem) | 0 |
| główny | semi, klika tylko pytania | 12 | 12/12 | 0 | 0,83 |
| kontrolny | auto | 31 | 6/12 | 4,17 | 0,83 |
| kontrolny | semi, klika tylko pytania | **10** | **10/12** | **0** | **5,17** |
| kontrolny | semi, nic nie klika | 0 | 0 | 0 | 5,17 |
| kontrolny | semi, klika wszystko | 41 | 10/12 | 5,17 | 5,17 |

## Wnioski
1. **Tryb półautomatyczny spełnia FF-116.** Bez kliknięcia nie ma żadnego płatnego zapytania i żaden tekst nie wychodzi.
2. Przy nowych sformułowaniach (zestaw kontrolny) tryb półautomatyczny w porównaniu z automatem:
   - daje odpowiedź na więcej pytań, 10/12 zamiast 6/12, bo fałszywe alarmy nie zużywają już limitu automatu;
   - jest ponad 3 razy tańszy;
   - nie pokazuje żadnej niechcianej podpowiedzi.
3. **Fałszywe alarmy nie znikają, tylko przenoszą się do propozycji:** 5,17 na 10 minut przy celu QA najwyżej 1. Propozycja jest tania (kosztuje jedno spojrzenie), ale ten cel nadal nie jest spełniony. Jeśli zachowanie użytkownika jest „klikam wszystko”, koszty wracają.
4. **FF-114 spełnia kryterium odbioru na zestawie dwugłosowym.** Ostrożność nie wyłączyła jasnych przypadków: wszystkie 13 dostało automat.
5. **Następne kroki:**
   - zmniejszyć szum propozycji, np. drugim etapem z tanim modelem albo regułami dla pytań retorycznych i logistycznych, które wypadły w zestawie kontrolnym FF-120;
   - zmierzyć oba tryby na zanonimizowanych prawdziwych spotkaniach;
   - podjąć decyzję w FF-121.

## Druga runda: zmniejszanie szumu propozycji

### Metoda
1. Najpierw powstał nowy zestaw kontrolny `question-suite-holdout2.json` (47 wypowiedzi). Napisałem go i zacommitowałem (8251a44) przed jakąkolwiek zmianą i przed sprawdzeniem, które zdania dają fałszywe propozycje.
2. Poprawki wprowadziłem, patrząc tylko na zestaw główny i pierwszy kontrolny. **Ten pierwszy jest od tej chwili zestawem strojenia** i jego 86,4% nie jest już wynikiem na ślepo.
3. Na nowym zestawie uruchomiłem kod raz i podaję wynik bez poprawek.

### Zmiany
- **Wstrzymanie propozycji (`offerHoldMs`, 1,2 s).** Propozycja powstaje niewidoczna i pokazuje się dopiero po chwili. Jeśli w tym czasie mówca mówi dalej albo Fireflies poprawi tekst, propozycja znika po cichu, bez zdarzenia. Akceptacji ukrytej propozycji nie da się wykonać. Koszt to 1,2 s później widoczna propozycja. Na płatne zapytania i na odpowiedzi nie ma to wpływu.
- **Nowe reguły w klasyfikatorze:**
  - angielskie pytania typu „…, wasn't it?” w ogólnej postaci;
  - idiomy retoryczne („what could possibly go wrong”, „kto ma na to czas”);
  - logistyka spotkania („czy wszyscy już są”, „na czym skończyliśmy”).

### Wyniki
| Zestaw | Niechciane propozycje / 10 min (semi), przed → po | Pytania z odpowiedzią |
|---|---|---|
| Główny (strojenie) | 0,83 → **0** | 12/12 |
| Pierwszy kontrolny (teraz strojenie) | 5,17 → **0,83** | 10/12 |
| **Nowy kontrolny, na ślepo** | 8,33 bez wstrzymania → **6,33** ze wstrzymaniem | 12/12 |

Klasyfikator na nowym zestawie, na ślepo:
- trafność 61,7%, **tyle samo co kod sprzed tej rundy**, czyli nowe reguły nie przeniosły się na nowe sformułowania;
- retoryczne pytania: wykryte 2/10;
- small talk i mechanika połączenia („zerwało mi połączenie, możesz powtórzyć?”, „did you have a good weekend?”): wykryte 0/6;
- 3 pytania w rodzaju „Jaki macie czas reakcji?” w rozmowie 1:1 dają propozycję zamiast automatu, bo liczba mnoga jest czytana jako zwrot do grupy.

### Wniosek
- **Wstrzymanie działa ogólnie:** −24% fałszywych propozycji na ślepym zestawie, bez utraty trafień.
- **Reguły słownikowe nie działają ogólnie.** Dobrze wypadają tylko na zdaniach, które widziałem.
- **Cel QA (najwyżej 1 na 10 minut) jest nieosiągalny samymi regułami.** Potrzebna jest ocena znaczenia zdania. Każda droga do niej to decyzja produktowa:
  - mały model lokalny: bez wysyłki tekstu, ale większa aplikacja i więcej pracy;
  - tani model w chmurze oceniający jedno zdanie: łamie zasadę FF-116 „nic nie wychodzi bez kliknięcia”;
  - pogodzenie się z szumem i dyskretny, nieprzeszkadzający wygląd propozycji.

## Dyskretna propozycja w aplikacji (decyzja: opcja 3)

Decyzja z 2026-12-17: szum zostaje na razie zaakceptowany, a propozycja ma nie przeszkadzać. Ocena znaczenia zdania wróci po testach na prawdziwych spotkaniach.

**Co zrobiłem**
- **Podpięcie do istniejącego trybu sugestii.** Propozycja działa w trybie sugestii aplikacji Windows (`createAutoSuggestions`, menu Sugestie). To ten tryb czyta tekst Fireflies z ekranu. Potok z FF-115/116 (strumień Fireflies Realtime) nadal nie jest podpięty do aplikacji, bo aplikacja nie korzysta jeszcze z tego strumienia.
- **Płatne tryby `paid` i `notion` najpierw pytają.** Wypowiedź zostaje w pamięci procesu roboczego. Do interfejsu trafia tylko `auto.offer {offerId, category, expiresAtMs}`, bez tekstu. Fragment idzie do OpenAI dopiero po `auto-accept <offerId>`. Dotychczasowe zachowanie, czyli wysyłka od razu, zostaje pod `paid-now` i `notion-now`, ale nie ma go w menu.
- **Pigułka w prawym dolnym rogu.** Rozmiar 335×43 px, półprzezroczysta, nie przejmuje fokusu i nie pojawia się na pasku zadań. Pokazuje kategorię i pytanie „przygotować podpowiedź?”, przycisk **Przygotuj** oraz ×. Sama znika po 30 s.
- **Kiedy propozycja znika bez kosztów:**
  - pojawi się nowsza propozycja;
  - użytkownik ją zamknie, a wtedy ten sam temat nie wraca przez 10 minut;
  - minie jej czas;
  - użytkownik wstrzyma lub zatrzyma sugestie;
  - zmieni się spotkanie.
- **Kliknięcie spóźnione albo na nieaktualną propozycję** niczego nie wysyła i pokazuje na pasku stanu „nic nie wysłano”.
- **Limit:** najwyżej 10 propozycji na 10 minut, osobno od limitu pokazanych podpowiedzi.
- **Okno zgody** przy włączaniu płatnych sugestii mówi teraz, że bez kliknięcia nic nie jest wysyłane.

**Testy**
- `auto-suggestions.test.mjs`, przypadki „FF-116 offer”:
  - bez kliknięcia 0 płatnych zapytań i brak tekstu w zdarzeniach;
  - zastąpienie, zamknięcie, wygaśnięcie, pauza i kliknięcie nieaktualnej propozycji;
  - nieudana generacja;
  - osobny limit propozycji;
  - pętla obserwacji wznawia się po akceptacji;
  - stary tryb `paid-now` działa bez zmian.
- `desktop-worker.test.mjs`: proces roboczy przyjmuje tylko identyfikatory `o<n>`, a nieaktualne kliknięcie jest odrzucane.
- `ci/test-offer-pill.ps1`, dodany do CI: pigułka pokazuje się bez fokusu, ma mały rozmiar, obsługuje akceptację, zamknięcie, wycofanie i wygaśnięcie.
- **Kontrola mutacyjna** logiki propozycji: 9/9 celowych uszkodzeń wykrytych.

## Klasyfikator FF-113/114 w trybie sugestii aplikacji

**Zmiany**
- **Odczyt ekranu (`windows-text-reader.mjs`)** zwraca teraz także pary `[mówca, wypowiedź]` (najwyżej 120). Zostają one w pamięci procesu roboczego i nie trafiają do żadnego zdarzenia ani zapytania.
- **Sugestie (`auto-suggestions.mjs`, `classifyWithSpeaker`):**
  - własne wypowiedzi użytkownika nigdy nie dają propozycji;
  - kategorie „pytanie” i „pytanie do Ciebie” przechodzą tylko wtedy, gdy klasyfikator nie odrzuci wypowiedzi (retoryczne, z własną odpowiedzią, small talk, skierowane do innej osoby);
  - pytanie retoryczne nie uruchamia też kategorii tematycznych, np. „Who doesn't love a good deadline?” nie daje propozycji o terminie;
  - prośby bez znaku zapytania („Proszę o przesłanie cennika”) są teraz wyłapywane.
- **Imię użytkownika** jest domyślnie „Iwo”, tak jak w istniejącej regule „pytanie do Ciebie”. Zmienia je `FF_SELF_NAMES`.
  - Etykieta typu „Iwo (telefon)” to dla FF-114 tylko podobieństwo i daje ciszę, a nie „to ja”.

**Pomiar (`node integration/live/eval-app-suggestions.mjs`)**

Ten krok nie zmieniał klasyfikatora, więc liczby z nowego zestawu kontrolnego nie są zawyżone strojeniem.

| Zestaw | Propozycje na wypowiedziach „none”: reguły → klasyfikator | Pytania i prośby do użytkownika: reguły → klasyfikator |
|---|---|---|
| Główny | 61,7% → **0%** | 78,3% → **100%** |
| Pierwszy kontrolny | 68,4% → **21,1%** | 71,4% → **81,0%** |
| Nowy kontrolny | 72,0% → **56,0%** | 85,0% → **95,0%** |

Zostaje szum, z którym klasyfikator nie radzi sobie na nowych sformułowaniach: pytania retoryczne i small talk.

**Testy**
- Bramka klasyfikatora, w tym własne wypowiedzi, etykieta „Iwo (telefon)”, prośby bez „?”, zwroty do innej osoby i pytania retoryczne.
- Etykiety mówców docierają do pętli obserwacji, a imiona nie wychodzą poza proces roboczy.
- Test regresji na zestawach.
- **Kontrola mutacyjna:** 7/7 celowych uszkodzeń wykrytych. Ósme, „ignoruj poprzedniego mówcę”, okazało się równoważne, bo w tym trybie wszystko jest propozycją. Ten martwy fragment usunąłem.

## Ograniczenia
- Wszystkie dane są syntetyczne, napisane przez tego samego autora co reguły. Zestaw dwugłosowy powstał razem z regułami FF-114, więc jest zestawem strojenia, a nie kontrolnym.
- Użytkownik w symulacji klika z 1,5 s opóźnieniem i nie myli się („klika tylko pytania”). Prawdziwe zachowanie trzeba zmierzyć.
- **Dyskretna propozycja działa w trybie sugestii aplikacji, który czyta tekst z ekranu.** Potok Fireflies Realtime z FF-115/116 (`accept`, `dismiss`, `hint.offer`) nadal czeka na podpięcie, dopóki aplikacja nie zacznie korzystać z tego strumienia.

Wygląd propozycji (render z `ci/test-offer-pill.ps1`, skala 2×):

![Dyskretna propozycja](FF-116-offer-pill.png)
