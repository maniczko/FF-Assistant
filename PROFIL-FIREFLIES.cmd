@echo off
setlocal
if not "%~1"=="" goto usage
set "NODE_OPTIONS="
set "NODE_PATH="
for %%N in (node.exe) do set "FF_NODE=%%~$PATH:N"
if not defined FF_NODE goto neednode
"%FF_NODE%" "%~dp0scripts\ff011-profile.mjs"
set "RC=%ERRORLEVEL%"
goto done
:usage
echo Bez parametrow. Tryb wybierasz w przewodniku.
set "RC=2"
goto done
:neednode
echo Wymagany zainstalowany Node.js 20 lub nowszy.
set "RC=2"
:done
pause
exit /b %RC%
