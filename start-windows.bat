@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Download it from https://nodejs.org/
  pause
  exit /b 1
)

echo Starting Camel Up (2nd Edition) server on http://localhost:3000 ...
start "Camel Up Server" cmd /k "node server.js"

timeout /t 2 /nobreak >nul

where cloudflared >nul 2>nul
if errorlevel 1 (
  echo.
  echo cloudflared is not installed yet.
  echo Install it with: winget install Cloudflare.cloudflared
  echo Then run: cloudflared tunnel --url http://localhost:3000
  echo.
  pause
) else (
  echo Launching Cloudflare Quick Tunnel...
  echo Open the https://....trycloudflare.com URL below in Chrome, create a room, and click Copy Invite Link!
  cloudflared tunnel --url http://localhost:3000
)
