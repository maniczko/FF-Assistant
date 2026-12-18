# FF-125: oddzielne komendy Stop audio, Pauza Live i Wycisz — raport

Data: 2026-12-18. Gałąź `feat/ff-125-live-controls`, zbudowana na #40 (FF-133).

## Co robią
| Komenda | Skrót domyślny | Działanie |
|---|---|---|
| Zatrzymaj odczyt | Ctrl+Alt+Shift+S | Przerywa to, co jest teraz czytane. Nic poza tym się nie zmienia. |
| Pauza / wznów Live | Ctrl+Alt+Shift+P | Proces roboczy nie wysyła żadnego nowego żądania (podpowiedzi, sugestie, Notion, podsumowanie, analiza tonu, zatwierdzenie podglądu). Żądanie, które już trwa, może się skończyć. Sugestie wstrzymane przez pauzę wracają po wznowieniu. Sugestie wstrzymane wcześniej przez użytkownika pozostają wstrzymane. |
| Wycisz / włącz dźwięk | Ctrl+Alt+Shift+M | Zatrzymuje bieżący odczyt i nie pozwala na nowy. Odpowiedzi tekstowe działają dalej. |

- **Skróty globalne.** Działają niezależnie od trybu karty, także przy pisaniu własnego pytania.
- **Boczne przyciski myszy i Logitech.** Każdą z trzech komend można przypisać do przycisku bocznego 1 lub 2.
- **Edytor poleceń.** Zakładka skrótów ma trzy nowe pola i nowe pozycje na listach przycisków myszy.
- **Menu zasobnika.** Ma trzy nowe pozycje: „Zatrzymaj odczyt”, „Pauza Live / Wznów Live” i „Wycisz dźwięk / Włącz dźwięk”.
- **Blokada w procesie roboczym.** Pauza nie zależy od interfejsu: każde polecenie, które mogłoby wysłać żądanie, kończy się `live_paused`, a interfejs pokazuje „Live jest wstrzymany: nic nie zostało wysłane…”. Auto pytania nie startują w czasie pauzy.

## Dowody
- **Kryterium AC „20/20 przerwań zatrzymuje audio”** (`integration/tests/live-controls.test.mjs`).
  - Test używa odtwarzacza o tym samym kształcie co bramka odtwarzania z FF-128 (`stop()`, `status().active`).
  - 20 kolejnych odczytów przerwanych: każdy zatrzymany w czasie poniżej 100 ms, żaden nie dobiegł końca.
  - Przerwanie nie zmienia pauzy ani wyciszenia.
- **Kryterium AC „przy pauzie brak nowych żądań”.**
  - **Prawdziwy proces roboczy** (tryb demo z sugestiami lokalnymi):
    - 20 podpowiedzi w czasie pauzy daje 20 odpowiedzi `live_paused` i zero rozpoczętych żądań;
    - zablokowane są też wyszukiwanie w Notion i start sugestii (licznik `blocked` = 22);
    - sugestie dostają stan `paused/live_paused`, a po wznowieniu `active/resumed`;
    - po wznowieniu podpowiedź przechodzi;
    - wznowienie nie wyłącza wyciszenia.
  - **Lista poleceń:** 19 poleceń wysyłających żądania jest blokowanych. 22 polecenia lokalne pozostają dostępne: stop, anuluj, pamięć, status Notion i same komendy sterujące.
- **Prawdziwy interfejs** (`ci/test-live-controls.ps1`, dodany do CI):
  - pauza, wyciszenie i stop audio uruchamiane przez identyfikatory skrótów;
  - wznowienie i włączenie dźwięku przez przypisane przyciski myszy;
  - podpowiedź w czasie pauzy odrzucona z komunikatem;
  - przełączniki są niezależne;
  - bez sesji komendy nic nie robią.
  - Sprawdzone są też domyślne skróty, brak konfliktów z domyślnymi poleceniami i odrzucenie tego samego skrótu dla dwóch komend.
- **Kontrola mutacyjna: 7/7 osłabień wykrytych.**
  - Usunięta blokada w procesie roboczym.
  - Pauza nie wstrzymuje sugestii.
  - Wznowienie nadpisuje pauzę użytkownika.
  - Zatwierdzenie podglądu (`decide`) nie jest blokowane.
  - Wyciszenie nie zatrzymuje odczytu.
  - Stop audio dodatkowo pauzuje.
  - Notion nie jest blokowany.

## Ograniczenia
- W tym stosie nie ma jeszcze odtwarzania mowy. Bramka odtwarzania jest w FF-128 (gałąź `feat/ff-128-session-audio-gate-20261216`, niescalona). Proces roboczy zgłasza więc `audio: none`, a „Zatrzymaj odczyt” odpowiada „Nic nie jest teraz odczytywane”. Po scaleniu FF-128 bramkę podpina się jako `audio` w `createLiveControls`. Odtwarzacz powinien przed startem pytać `canPlayAudio()`.
- Pomiar na prawdziwym odtwarzaczu z prawdziwymi słuchawkami (opóźnienie przerwania) trzeba zrobić po podpięciu TTS.
- Pomijanie auto pytań w czasie pauzy jest w kodzie interfejsu, ale nie ma na nie osobnego testu. Proces roboczy i tak odrzuca takie żądanie.
