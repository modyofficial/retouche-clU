@echo off
setlocal
cd /d "%~dp0"
if not exist node_modules (
  echo Installing RETOUCH dependencies...
  call npm install
  if errorlevel 1 pause & exit /b 1
)
start "RETOUCH Studio" cmd /k "npm run dev -- --host 0.0.0.0 --port 4173"
timeout /t 2 /nobreak >nul
start "" "http://localhost:4173"
endlocal
