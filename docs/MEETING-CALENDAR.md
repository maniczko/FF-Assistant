# Kalendarz spotkań FF Assistant

W głównym oknie wybierz **Kalendarz**. Tę samą funkcję znajdziesz w menu zasobnika i po kliknięciu karty widgetu prawym przyciskiem. Domyślny skrót **Ctrl+Alt+Shift+9** można zmienić w edytorze poleceń, wśród skrótów akcji. Przeglądanie archiwum działa także przed rozpoczęciem sesji live.

## Pierwsze otwarcie

Uruchom aplikację z tej gałęzi przez `RUN-DESKTOP-P0.cmd`. Do przetestowania samego okna z pobranej kopii służy również `powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -File .\scripts\Start-MeetingCalendar.ps1`. Otwiera ono lokalne okno Microsoft Edge i korzysta z Node.js używanego przez FF Assistant.

W **Wiedza** skonfiguruj istniejące połączenie z Notion. Przy ograniczonym zakresie dodaj bazę „Notatki Fireflies — klienci, projekty i tematy”, jej źródło danych lub nadrzędną stronę. Po zmianie zakresu ponownie otwórz kalendarz. Integracja musi mieć dostęp również do oryginalnych notatek. Tryb demonstracyjny aplikacji działa bez poświadczeń produkcyjnych.

## Widoki i zakres danych

- **Miesiąc** pokazuje maksymalnie trzy tytuły na dzień. Numer dnia i „+N kolejne” otwierają pełną agendę.
- **Tydzień** pokazuje siedem dni od poniedziałku. **Lista** obejmuje wszystkie daty i pozwala zaznaczyć kilka spotkań do porównania.
- Źródłem wpisów jest katalog. Pole **Oryginał** otwiera konkretną stronę spotkania. Data bez godziny pozostaje datą. Dostępne znaczniki czasu są wyświetlane w strefie Europe/Warsaw.
- Filtry klienta i projektu działają po pobraniu katalogu. Filtry uczestników, podsumowania, transkrypcji i zadań korzystają z odczytanych treści. Licznik w stopce pokazuje pokrycie indeksu. Można je zwiększyć przez **Więcej filtrów → Indeksuj treść spotkań** dla przefiltrowanego zakresu.
- Okno otwiera lokalny cache i aktualizuje katalog w tle. Pierwsze pobranie uzupełnia także metadane zapisane w treści wierszy katalogu. Kolejne pobrania wykorzystują czas ostatniej edycji. Pełne porównanie metadanych odbywa się przy pierwszym odświeżeniu po upływie doby.
- Szczegóły są pobierane z Notion na żądanie. Połączenie z Fireflies jest potrzebne wyłącznie do otwarcia linku do Fireflies. Cache jest szyfrowany i przypisany do tokena oraz zakresu źródeł. Zmiana tokena lub źródeł rozpoczyna nowy cache.
- **Zapytaj AI** pozwala analizować dzień, tydzień, miesiąc, wyniki po filtrach lub zaznaczone spotkania. Przed wysłaniem widać zakres. Transkrypcje są opcjonalne. Model, limity i rozliczanie wywołań pochodzą z mechanizmów FF Assistant. Odpowiedź zawiera odsyłacze do spotkań i liczbę skróconych materiałów.
- Ustawienia widoków, filtrów i motywu są zapamiętywane dla profilu. Motyw zmienisz w **Ustawieniach** w nagłówku. Dedykowany profil okna Edge przechowuje położenie i rozmiar.

## Zakres odbioru

MVP obejmuje katalog, trzy widoki, panel szczegółów, odsyłacze, filtry klienta i projektu, synchronizację w tle, deduplikację i odczyt offline. Rozszerzenia obejmują indeksowanie treści, zaawansowane filtry i analizę AI. Zadania w istniejącym backlogu mają numery FF-183–FF-187.

Test modułu: `node --test integration/tests/meeting-calendar.test.mjs`. Pełna regresja: `npm test`. Przy odbiorze na docelowym Windows sprawdź pierwszą synchronizację z tokenem aplikacji, restart bez sieci, otwarcie konkretnej notatki oraz użycie Ctrl+Alt+7 w trakcie odświeżania kalendarza.
