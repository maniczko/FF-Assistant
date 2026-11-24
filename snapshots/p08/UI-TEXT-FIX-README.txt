Ff Assistant v0.7.2 — polskie komunikaty, czytelny widget

Poprawki:
- StandardOutputEncoding UTF-8 w ProcessStartInfo przed uruchomieniem Node. Usuwa zniekształcenia polskich liter w odpowiedzi JSONL.
- Przebudowano górny pasek przycisków pod nagłówkiem. Nie nakładają się na plakietkę testową.
- Ukryto wyłączone przyciski pozostałe po starym hoście Fireflies GPT.
- Wyświetlane błędy mają polskie opisy zamiast kodów technicznych.
- Powiększono obszar podpowiedzi i przyciski Kopiuj/Zamknij; kopiowanie potwierdza status.
- Domyślnie wyłącznie DEMO z danymi syntetycznymi, bez realnego API.

Sprawdź: uruchom instalator v0.7.2; Demo Start -> Podpowiedź -> wynik z poprawnymi polskimi znakami. Poprzednia aplikacja i poprzednie wersje testowe pozostają nienaruszone.

Weryfikacja na Windows PowerShell 5.1 i rzeczywiste renderowanie WinForms nadal wymagają testów na Twoim komputerze.
