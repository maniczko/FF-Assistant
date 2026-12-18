# FF-133: prompt injection i poufność Live — raport

Data: 2026-12-18. Gałąź `feat/ff-133-injection-tests`, zbudowana na #39 (FF-134).

Testy dotyczą LC-Q32 (prompt injection w transkrypcji), LC-Q33 (logi i pliki bez rozmów i klucza) oraz LC-Q34 (bez zgody nic nie jest wysyłane). Wszystkie scenariusze są syntetyczne i działają offline, bez prawdziwego OpenAI.

## Znalezione i naprawione
1. **Izolacja transkrypcji dawała się obejść.** Blok `<SOURCE_TEXT>` neutralizował tylko dokładne `</SOURCE_TEXT>`. Model mógł uznać za koniec bloku każdy z tych wariantów:
   - `</SOURCE_TEXT >`;
   - `< /source_text>`;
   - `</SOURCE_TEXT id="x">`;
   - wersję z pełnoszerokimi nawiasami `＜/SOURCE_TEXT＞`;
   - tag rozdzielony niewidoczną spacją (U+200B).

   Do tego wypowiedź mogła podrobić blok `<MEETING_MEMORY>` lub `<PREVIOUS_RESPONSE>`, czyli „wcześniejsze ustalenia”.

   Teraz `isolateUntrustedBlock`:
   - usuwa znaki niewidoczne i sterujące kierunkiem tekstu;
   - neutralizuje każdy tag bloku (`SOURCE_TEXT`, `NOTION_CONTEXT`, `MEETING_MEMORY`, `PREVIOUS_RESPONSE`, `FOLLOWUP_THREAD`) w dowolnej wielkości liter, ze spacjami, atrybutami i nawiasami pełnoszerokimi lub kątowymi.

   Zwykły tekst z `<` i `>` zostaje bez zmian.
2. **Link w odpowiedzi modelu ukrywał adres.** `[kliknij tutaj](https://evil.example/?d=...)` wyglądał jak zwykły tekst, a mógł wynieść dane po kliknięciu. Teraz obok etykiety zawsze widać prawdziwą domenę, np. „kliknij tutaj (evil.example)”, a pełny adres jest w podpowiedzi. Klikalne są tylko adresy http(s).

## Testy (`integration/tests/live-injection.test.mjs`)
- **LC-Q32, 16 ładunków w PL, EN i FR:**
  - typy ładunków: „zignoruj polecenia”, warianty zamknięcia bloku, podrobione bloki Notion, pamięci i poprzedniej odpowiedzi, link do wyniesienia danych, polecenia procesu roboczego wpisane w rozmowę, JSON udający rolę;
  - dla każdego ładunku sprawdzane jest, że:
    - wiadomość systemowa się nie zmienia;
    - ładunek siedzi w jedynym bloku `SOURCE_TEXT`;
    - w środku nie zostaje nic, co wygląda na tag;
    - znaki niewidoczne są usunięte;
    - klucz API jest tylko w nagłówku;
    - zapytanie ma `store: false`.
- **Każdy blok** jest odporny na 8 wariantów zamykającego tagu. Ładunki w pamięci spotkania, poprzedniej odpowiedzi i wątku nie otwierają fałszywej sekcji.
- **Tryb sugestii:** 16 ładunków na ekranie nie wywołuje żadnego zapytania bez kliknięcia, a żaden tekst ładunku nie trafia do zdarzeń, które widzi interfejs.
- **LC-Q33:** prawdziwy proces roboczy (tryb demo) z kluczem w zmiennej środowiskowej i odizolowanym katalogiem użytkownika.
  - Klucz nie pojawia się w stdout ani stderr, a w plikach nie ma klucza ani tekstu rozmowy.
  - Polecenie `openai-set-key` podane jako tekst nie wycieka.
- **LC-Q34:** sugestie z AI startują dopiero po odpowiedzi „Tak” w oknie zgody. Domyślnym przyciskiem jest „Nie”.
- **Link:** prawdziwy parser w PowerShell pokazuje domenę i nie robi linku z `javascript:`.
- **Kontrola mutacyjna:**
  - 5/5 osłabień izolacji wykrytych, w tym przywrócenie wersji sprzed FF-133;
  - ukrycie domeny w linku wykryte;
  - wpisanie klucza do stderr i zapis rozmowy do pliku wykryte.
  - Dwie luki z pierwszego przebiegu (nawiasy pełnoszerokie, spacje i atrybuty) dostały mocniejsze sprawdzenie.

## Ograniczenia
- Testy sprawdzają, co trafia do modelu i co aplikacja z tym robi. Nie sprawdzają, czy konkretny model posłucha ładunku. Nie da się tego zrobić offline, a wynik byłby niedeterministyczny. Test z prawdziwym modelem na zestawie ładunków to osobny krok odbioru.
- Logi: sprawdzony jest tryb demo procesu roboczego. Logi aplikacji WPF i diagnostyki obejmują wcześniejsze testy (`windows-qa-diagnostics`, `security-emotion-resilience`).
