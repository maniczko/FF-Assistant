@echo off
setlocal
rem Fast-mode consent applies to this launcher; the UI switch remains available.
set "FF_FAST_MODE_CONSENT=1"
set "FF_DESKTOP_AX_TRIAL=1"
rem Reuse the existing bounded acceptance configuration for desktop live.
call "%~dp0RUN-DESKTOP-ACCEPTANCE.cmd" %*
