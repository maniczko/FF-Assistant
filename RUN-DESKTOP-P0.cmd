@echo off
setlocal
rem No implicit fast-mode approval. Start with a local preview.
set "FF_FAST_MODE_CONSENT=0"
set "FF_DESKTOP_AX_TRIAL=1"
rem Reuse the existing bounded acceptance configuration for desktop live.
call "%~dp0RUN-DESKTOP-ACCEPTANCE.cmd" %*
