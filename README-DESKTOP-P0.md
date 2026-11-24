# FF Assistant 0.8.2-p0.1

Paczka eksperymentalna do odbioru odczytu z Fireflies Desktop na Windows. Wymaga dostępnych w PATH PowerShell 5.1 i Node.js 20 lub nowszego.

1. Rozpakuj cały ZIP. Możesz uruchomić aplikację z rozpakowanego folderu albo wybrać **INSTALL-DESKTOP-P0.cmd**, aby skopiować wersję do osobnego katalogu w profilu użytkownika.
2. Uruchom syntetyczne nagranie w Fireflies Desktop i otwórz rozwiniętą zakładkę **Transcript**. **DIAGNOSTYKA-ODCZYT-P0.cmd** sprawdza odczyt, wypisując status i liczniki.
3. Uruchom **RUN-DESKTOP-P0.cmd** i kliknij **Uruchom Desktop**. Program korzysta z klucza OpenAI ze zmiennej środowiskowej, również zapisanej w profilu Windows.
4. Wybierz polecenie i użyj **Podpowiedz** lub **Ctrl+Alt+7**. Zobaczysz fragment w oknie FF Assistant. Wybierz **Wyślij do OpenAI** wyłącznie wtedy, gdy podgląd zawiera syntetyczną treść testową. Pojawienie się kolejnej wypowiedzi przed wysłaniem może wymagać ponownego pobrania.
5. W widgecie możesz otworzyć pełną odpowiedź lub skopiować ją ręcznie. **Eksportuj pomiary** zapisuje czasy, status i dostępne liczniki API.

**RUN-DESKTOP-P0-OFFLINE.cmd** ćwiczy przycisk, podgląd, zatwierdzanie i widget na stałym fragmencie oraz odpowiedzi testowej. W trybie Fireflies zwinięta pastylka daje komunikat o otwarciu zakładki **Transcript**. Sprawdzenie aktualnego układu UIA w dowolnej wersji Fireflies może zakończyć się kodem **source_unconfirmed**.

Skrót rejestruje się po uruchomieniu trybu Desktop. Jeśli jest zajęty przez drugą aplikację, użyj przycisku **Podpowiedz**. Stan rzeczywistego odbioru jest w pliku **FF-P0-STAN-I-ODBIOR.md**.
