@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
 echo ERROR: Node.js 20 or newer is required.
 exit /b 2
)
echo === Automated offline tests ===
call npm test
if errorlevel 1 exit /b 1
echo === Simulated reconnect demo ===
call npm run recovery-demo
if errorlevel 1 exit /b 1
echo Tests and demo completed successfully. No Fireflies/OpenAI API calls were made.
