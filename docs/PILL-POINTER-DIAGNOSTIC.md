# FF-011: czy po ruchu kursora wraca wygląd pastylki?

`RUN-PILL-POINTER-DIAG.cmd` wykonuje **jedną opcjonalną, bierną obserwację**. Nie otwiera panelu, nie wymusza szarości i niczego nie naprawia. Można zacząć, gdy objaw już widać, lub wykonać obserwację bez objawu. Drugi przypadek nie dowodzi, że usterka ustąpiła.

## Windows: jedna próba, bez przełączania okien w trakcie

1. Przygotuj **jedno aktywne nagranie testowe** i zwiń Live Assist. Najlepiej uruchom `.\RUN-PILL-POINTER-DIAG.cmd` z konsoli ustawionej tak, by nie zasłaniała pastylki. Zostaw kursor daleko od pastylki i innych okien Fireflies (np. na dole ekranu). Potwierdź nagranie klawiszem `t` i Enterem. Jeżeli przygotowanie usunęło objaw, nie próbuj go wymuszać.
2. Czytaj komunikaty z tej samej konsoli. Nie klikaj ani nie przełączaj fokusu między fazami. **Zapamiętaj wygląd na początku i pod koniec każdej fazy:**

   | Faza | Co zrobić | Co obserwować |
   | --- | --- | --- |
   | 1. Bez ruchu (5 s) | Nie ruszaj kursorem. | Wygląd na starcie i pod koniec bez ruchu. |
   | 2. Ruch poza (6 s) | Porusz kursorem krótko w miejscu daleko od pastylki i zatrzymaj się tam. | Czy wygląd zmienił się podczas ruchu z dala od pastylki lub tuż po nim? |
   | 3. Wejście i wyjście (8 s) | Najedź na **widoczną** pastylkę na ok. sekundę, zjedź daleko i zatrzymaj się. | Czy wygląd zmienił się przy najechaniu, i czy po zjechaniu jest normalny? Sam pasek przycisków nie oznacza odzyskania wyglądu. |

3. Podaj cztery zapamiętane oceny dopiero po fazach: `s` = szara, `n` = normalna, `i` = inna (np. tylko pasek przycisków albo zmiana chwilowa, która się cofnęła), `?` = nie wiem. Zgłoś plik `pill-pointer-diag-*.json` wskazany w konsoli (w `%LOCALAPPDATA%\FfAssistant-P0`). Każde zapisanie tworzy nowy plik; wcześniejsze raporty pozostają nietknięte.

Preflight sprawdza jedno widoczne Live Assist, pojedynczą aktywną kontrolkę Stop recording oraz kotwice zwinięcia (Notes i brak widocznych kontrolek panelu). Tryb **testowy** potwierdza operator, nie UIA. Niejednoznaczne kotwice przerywają start i zapisują krótki kod; nie najeżdżaj na szarą pastylkę tylko po to, by przejść ten preflight. UIA jest odpytywana wyłącznie przed i po fazach: najpierw o okno Live Assist, potem o ustalone kontrolki w nim. Wywołanie może nie odpowiedzieć; nie ma osobnego limitu oczekiwania. `Ctrl+C` przerywa wyłącznie bierny pomiar, a jeśli wywołanie UIA się zablokuje, zamknij konsolę diagnostyki, nie Fireflies. Anulowanie może nie zostawić raportu.

## Co mierzymy, a czego nie

- `preflight` / `postflight`: `collapsed` na starcie i `collapsed_same` na końcu potwierdzają kotwice tego samego okna i nagrania oraz ten sam HWND na obu krańcach. Nie potwierdzają stanu pomiędzy nimi ani wyglądu. `underlayBefore` / `underlayAfter` liczą widoczne okna klasy `FirefliesDockGlassUnderlay` procesów Fireflies; `-1` oznacza brak pomiaru. To licznik pomocniczy, nie test szarości.
- Próbkowanie kursora mniej więcej co 60 ms: `moved` oznacza zmianę między próbkami w fazie, a `boundaryMoved` – między ostatnią próbką poprzedniej i pierwszą następnej. `outsideSamples` są poza prostokątem HWND i bez trafienia w cel lub underlay. `rectSamples` liczą próbki wewnątrz prostokąta, który może być znacznie większy niż pastylka. To **proxy**, nie hit-test widocznej pastylki. `physicalDpi=false` oznacza, że nie ustawiono pomocniczego kontekstu DPI dla wątku diagnostyki.
- `targetHitSamples`: `WindowFromPoint` zwrócił HWND Live Assist, jego dziecko albo przodka. To mocniejsza wskazówka niż prostokąt, ale nie dowód dostarczenia zdarzenia do widocznej pastylki. Przezroczyste okno może dać trafienie w inne okno. `underlayHitSamples` liczy trafienia w okno klasy tła bez relacji nadrzędnej/podrzędnej z celem; `unknownSamples` oznacza niepewny odczyt. `qualified` wymaga braku niepewnych próbek, ruchu na granicy faz i przerw > 250 ms. Bez ruchu i ruch poza wymagają wyłącznie próbek poza celem; wejście i wyjście wymaga sekwencji poza → natywne trafienie → poza. Szybki ruch między próbkami może zostać pominięty.
- Raport zawiera wyłącznie flagi, liczniki i ustalone kody. Bez współrzędnych, tytułów, uchwytów, identyfikatorów, transkrypcji, schowka, obrazu i pikseli. Nie ma przechwytywania obrazu nawet do pamięci. `d=1,c=0` wystąpiło zarówno w pięciu szarych cyklach, jak i w dwóch normalnych odczytach p0.8; ta para nie klasyfikuje stanu.

## Jak czytać decyzję

| Wynik | Co mówi ta jedna obserwacja |
| --- | --- |
| `normal_at_start` | Objawu nie zaobserwowano na starcie. Próba nie testuje odzyskania po zamrożeniu. |
| `recovered_idle` | Wygląd wrócił przed wykrytym ruchem. W tej próbie nie było potrzebne wykryte przesunięcie ani wejście. |
| `recovered_outside` | Po bezruchu wciąż szara, normalna po ruchu próbkowanym poza celem. Najechanie nie było konieczne w tej próbie; sam upływ czasu pozostaje możliwym wyjaśnieniem. |
| `recovered_enter_leave` | Pierwszy normalny wygląd na końcu fazy wejścia i wyjścia; wcześniej bezruch i ruch poza nie wystarczyły. Związek z najechaniem jest możliwy, ale nie wiadomo, czy zadziałało wejście, wyjście, czas lub coś innego. |
| `grey_throughout` | Szara na wszystkich punktach oceny mimo zarejestrowanej sekwencji. Nie wyklucza krótkiej zmiany pomiędzy ocenami. |
| `*_unconfirmed`, `inconclusive`, `not_run`, `measurement_failed` | Brak podstaw do decyzji, np. inny wygląd, ruch na granicy, brak natywnego trafienia, niepotwierdzony stan lub inny cel. Trafienie tylko w szeroki prostokąt lub tło nie zastępuje natywnego trafienia. Sprawdź osobno `looks` i `phases`. |

Microsoft opisuje [routing ruchu myszy](https://learn.microsoft.com/en-us/windows/win32/learnwin32/mouse-movement) i to, że [`PostMessageW`](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-postmessagew) tylko umieszcza wiadomość w kolejce bez oczekiwania na jej przetworzenie. To uzasadnia rozdzielenie faz, ale nie wyjaśnia przyczyny w Fireflies. Pomiar nie wstrzykuje zdarzeń, nie używa hooków ani usług sieciowych i nie zmienia fokusu ani polityki PowerShell.
