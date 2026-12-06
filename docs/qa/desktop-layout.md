# Odbiór układu FF Assistant — Windows

Baza zmiany: `461a47384dbbced780346b89f8d659b1439755a0`. Zmiana dotyczy okna uruchamianego przez `RUN-DESKTOP-P0.cmd` (host WinForms z powierzchnią WPF), edytora WPF oraz lokalnego kalendarza w Edge. Nie zmienia instalatora, zgód, przechwytywania, wywołań AI/Notion, skrótów ani konfiguracji domyślnej.

## Co zostaje pod ręką

- **Asystent:** stan sesji, start/stop, anulowanie, szybkie polecenia, akcje schowka i podsumowania, diagnostyka oraz pomoc przy błędzie. Przy szybkich poleceniach widać **Wybrane: …**, a nazwa dostępna każdego polecenia zawiera jego skrót (jeśli nadany). Opis szybkiego wysłania lub podglądu dotyczy podpowiedzi ręcznych. Włączone osobną zgodą pytania automatyczne mają widoczny licznik i osobny komunikat o wysyłce fragmentów bez podglądu; w demo tekst informuje o symulacji bez wysyłki. Pamięć i lokalny bufor pozostają na wierzchu. W ręcznym podglądzie nadal można zawęzić fragment lub anulować. Odpowiedź nadal trafia na kartę lub do okna wyniku, zgodnie z ustawieniem polecenia.
- **Polecenia:** nazwa, instrukcja, skrót, pola wyniku, ustawienia kontekstu Notion i pasek zapisu pozostają w formularzu. Nazwy kontrolek i obsługa plików profilu są bez zmian.
- **Kalendarz:** Miesiąc, Tydzień, Lista, wyszukiwanie, klient/projekt, synchronizacja, szczegóły spotkania i **Zapytaj AI**. Wysyłka nadal wymaga wyboru zakresu, a transkrypcje są opcjonalne. Kolory odróżniają grupy, a brak przypisania ma opis tekstowy.

## Co przeniesiono i dlaczego

- **Ustawienia sesji:** częstotliwość i rola pytań automatycznych oraz eksport pomiarów, jeśli jest dostępny w danej wersji startu. To ustawienia rzadziej zmieniane niż samo włączanie pytań; aktywny licznik zostaje na wierzchu. Przycisk **Do zasobnika** przesunięto do stopki. Usunięto powtórzenia podsumowań, nie działania.
- **Operacje na profilu:** import, eksport i przywrócenie kopii zapasowej. **Zaawansowane: model i rola:** model, rozumowanie i perspektywa polecenia. Obie grupy są zwinięte domyślnie; otwierają się z klawiatury. Ustawienia zakresu Notion nie zostały schowane.
- **Ustawienia** w kalendarzu: motyw jasny/ciemny. Filtry szczegółowe i indeksowanie pozostają pod **Więcej filtrów**; nagłówek i wiersze bez spotkań zajmują mniej miejsca.

## Ikony

Pliki `.b64` są wyłącznie transportem tekstowym. Skróty SHA-256 oryginałów i plików zdekodowanych są identyczne.

| Oryginał | Ścieżka w repozytorium | SHA-256 (oryginał i dekodowanie) |
| --- | --- | --- |
| `windows/ff-assistant.ico` | `apps/desktop-windows-test/brand/ff-assistant.ico.b64` | `b8a4d852bc4491248023418f459be7c3a5534cafe7992c92e63af3b035065523` |
| `zasobnik/tray.ico` | `apps/desktop-windows-test/brand/tray.ico.b64` | `8a1ae75ea50b8d1b5cb94f34c05855a37991c56da6034cadd0e106ac163d3081` |
| `web/favicon.ico` | `integration/calendar/web/favicon.ico.b64` | `7e4ac0683af5a478660351c4eda6e363735c4be9f96735d18270179bfeb52f69` |

Ikony są wczytywane lokalnie do pamięci. Przy braku pliku, złym skrócie lub błędzie dekodera natywnego aplikacja zostawia dotychczasową ikonę zastępczą. Lokalny kalendarz udostępnia favicon jako `image/vnd.microsoft.icon`, a przy braku lub błędzie pliku odpada tylko grafika. Instalator już kopiuje `apps/` i `integration/` rekurencyjnie; ikony istniejących skrótów Windows nie są zmieniane.

## Weryfikacja

- Lokalnie (Linux/Node 24): `node --test integration/tests/desktop-layout-assets.test.mjs integration/tests/meeting-calendar.test.mjs` — **14/14**. Sprawdzono dziewięć wariantów przypisania spotkania, dostarczone bajty i zestawy rozdzielczości oraz prawdziwy lokalny serwer kalendarza (favicon, niedozwolone pochodzenie/metoda, API/zakres danych). Osobno sprawdzono odpowiedź `404` dla brakującej i uszkodzonej ikony przy nadal działającej stronie.
- Przeszły `node --check` dla `server.mjs`, `web/ui.mjs` i `web/dates.mjs`, walidacja HTML5 i XML szablonów XAML po złożeniu, porównanie identyfikatorów i wartości domyślnych kontrolek oraz `git diff --check` z zachowaniem zakończeń CRLF. Kontrole kodowania i braku sekretów przeszły na dostępnej, zweryfikowanej części drzewa.
- **Do sprawdzenia na Windows 11:** z czystej kopii uruchomić `powershell.exe -NoProfile -STA -File .\scripts\Start-Windows-LiveManual.ps1 -DesktopMode Demo`. Sprawdzić skalowanie 100%/150%, Tab/Spację w rozwijanych sekcjach, skróty, start/stop, podgląd i przycinanie, anulowanie, ponowną podpowiedź, stan po błędzie, logo w oknach i ikonę zasobnika oraz jego przywracanie. W edytorze przejść przez zapis/anulowanie i operacje profilu na danych demonstracyjnych. W Edge sprawdzić oba motywy, wszystkie trzy widoki, szczegóły i zakres analizy. Do samego okna offline użyć `powershell.exe -NoProfile -STA -File .\scripts\Start-MeetingCalendar.ps1 -Offline`.
- **Celowany odbiór poprawek po przeglądzie na Windows 11:**
  1. W demo włącz pytania automatyczne po zatwierdzeniu osobnej zgody. Tekst obok licznika ma mówić o symulacji bez wysyłki. Na czas zaplanowanego odczytu wykonaj dłuższą podpowiedź albo użyj `ci/test-auto-question-schedule.ps1`: przy odroczeniu licznik ma pokazać oczekiwanie zamiast obiecywać wysłanie o `00:00`. Po wyłączeniu, zatrzymaniu lub blokadzie sesji komunikat ma zniknąć, a przycisk pokazać stan wyłączony. Przy osobno autoryzowanej próbie live sprawdź, że po pozostawieniu ręcznego trybu podglądu włączone pytania automatyczne pokazują „wysyłka fragmentów transkrypcji do OpenAI bez podglądu”, także przy odroczeniu.
  2. Przy minimalnej szerokości i 150% DPI wybierz dwa różne szybkie polecenia klawiaturą. **Wybrane: …** aktualizuje się nad listą, a akcje nie tracą szerokości. W Narratorze sprawdź nazwę, stan „Wybrane” i skrót polecenia po przejściu na jego przycisk; dla polecenia bez skrótu nie ma pustej etykiety.
  3. Na danych testowych porównaj spotkanie z pustym klientem i projektem, spotkanie z wartością `Nie ustalono` oraz spotkanie z jednym potwierdzonym polem. W tygodniu i na liście dwa pierwsze mają jeden napis **Do przypisania**, trzecie ma znaną nazwę; w miesiącu taki sam opis jest w podpowiedzi po najechaniu i w nazwie dostępnej.
- Nie uruchamiano parsera PowerShell, WPF, Edge, testu instalatora ani sesji klienta na tym środowisku Linux. Pełne CI Windows i odbiór na docelowym komputerze są wymagane przed użyciem produkcyjnym; test z danymi przesyłanymi na zewnątrz tylko za odrębną zgodą.

## Odbiór natywnego układu Premium (tylko główne okno)

- Zamiast ciemnego stosu pasków: jasne płótno, białe karty, fioletowy znak i widoczne uruchamianie/zatrzymywanie sesji. Nawigacja ma boczną kolumnę od 720 DIP; poniżej menu zawija się u góry. Polecenia są kaflami z nazwą i skrótem, a **Akcje na żywo** stanowią osobną grupę. Od 960 DIP sterowanie sesją, pamięć i diagnostyka tworzą prawą kolumnę; poniżej przechodzą pod obszar roboczy. Treść przewija się w pionie, stopka zachowuje zawijanie diagnostyki i przycisk naprawczy.
- To adaptacja wzorca, nie kopia wszystkich jego ekranów. Okno główne jest jasne, bez nowego przełącznika motywu. Edytor, kalendarz, modalne komunikaty i karta wyniku zachowują układ z wcześniejszej zmiany. W oknie głównym pozostaje istniejący podgląd wysyłanego fragmentu, nie dodano stałego panelu transkrypcji ani przykładowych odpowiedzi AI.
- Na Windows uruchom osobno syntetyczny test `powershell.exe -NoProfile -STA -File .\ci\test-wpf-main-layout.ps1`. Następnie w kopii Demo sprawdź domyślny rozmiar i minimum przy 100% i 150%, małą powierzchnię roboczą, zmianę wielkości przy otwartych ustawieniach oraz powrót z zasobnika. Przejdź Tabem/Spacją przez kafle, anulowanie i podgląd, sprawdź zachowanie fokusu po zmianie wyboru, przewijany podgląd i czytelność długiej diagnostyki. Przy małym oknie przesuń widok na górę i poproś o ręczną podpowiedź: aplikacja ma raz przewinąć do nowego podglądu, bez zmiany fokusu. Przewiń z powrotem do góry; kolejne aktualizacje nie powinny powtarzać przewinięcia. Sprawdź dostęp do **Wyślij zaznaczenie**, **Całość** i **Wyślij do OpenAI** (w Demo bez wysyłania). Potwierdź, że tryb podglądu/szybki dotyczy żądań ręcznych, a automatyczne pytania mają osobną informację.
