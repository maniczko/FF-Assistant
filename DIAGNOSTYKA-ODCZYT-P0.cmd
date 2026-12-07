@echo off
echo Odczyt lokalny. Uruchamiaj tylko w testowym nagraniu Fireflies.
echo Wynik zawiera wylacznie status, liczniki i informacje o wykryciu pytania.
node.exe "%~dp0scripts\check-desktop-reader.mjs"
pause
