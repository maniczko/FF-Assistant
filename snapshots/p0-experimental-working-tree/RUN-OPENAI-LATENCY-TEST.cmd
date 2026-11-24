@echo off
setlocal
set "FF_LATENCY=1"
call "%~dp0RUN-OPENAI-FEEDBACK-TEST.cmd"
exit /b %ERRORLEVEL%
