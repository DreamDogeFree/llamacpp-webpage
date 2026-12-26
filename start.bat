@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title llama-frontend launcher

rem ============================================================
rem  Double-click to start the local gateway (port 8091) and
rem  open the app in your default browser.
rem
rem  Usage:
rem    start.bat        -> real mode: proxy /v1/* to LlamaTools (8090)
rem    start.bat mock   -> mock mode: built-in fake answers, offline test
rem
rem  The gateway runs in a minimized window titled
rem  "llama-frontend gateway"; close that window to stop it.
rem ============================================================

set "PORT=8091"
set "URL=http://127.0.0.1:%PORT%/"

set "UPSTREAM=real"
if /i "%~1"=="mock" set "UPSTREAM=mock"

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js was not found in PATH. Please install Node.js first.
    pause
    exit /b 1
)

rem ---- already running? (same-origin health check) ----
curl -s -m 1 -o nul "%URL%health" >nul 2>nul
if not errorlevel 1 (
    echo Gateway is already running on %URL%
    goto :open
)

echo Starting llama-frontend gateway (%UPSTREAM% mode) on %URL% ...
start "llama-frontend gateway" /min node mock-server.js

set /a TRIES=0
:wait
timeout /t 1 /nobreak >nul
set /a TRIES+=1
curl -s -m 1 -o nul "%URL%health" >nul 2>nul
if not errorlevel 1 goto :open
if %TRIES% lss 12 goto :wait

echo [WARN] Gateway did not respond within 12 seconds.
echo        Check the minimized "llama-frontend gateway" window for errors.
pause
exit /b 1

:open
if defined NO_BROWSER exit /b 0
start "" "%URL%"
exit /b 0
