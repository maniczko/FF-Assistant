@echo off
setlocal
set "FF_LATENCY=1"
call "%~dp0RUN-WINDOWS-LIVE-DEMO.cmd"
exit /b %ERRORLEVEL%
