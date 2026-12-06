@echo off
setlocal
cd /d "%~dp0.."
title MahiSys ERP - starting
echo.
echo ===== MahiSys ERP =====
echo.
docker --version >nul 2>&1
if errorlevel 1 (
  echo Docker Desktop is not installed.
  echo Install it from https://www.docker.com/products/docker-desktop
  echo Restart the PC, open Docker Desktop once, then double-click this file again.
  pause
  exit /b 1
)
docker info >nul 2>&1
if errorlevel 1 (
  echo Docker Desktop is not running. Please open "Docker Desktop" from the Start menu.
  echo Wait until it says "Engine running", then double-click this file again.
  pause
  exit /b 1
)
echo Step 1 of 3: building and starting the app.
echo The FIRST time this takes 20 to 30 minutes. Next times it takes under 1 minute.
echo Do not close this window.
echo.
set COMPOSE_PARALLEL_LIMIT=1
docker compose --profile app build migrate
if errorlevel 1 goto failed
docker compose --profile app build api
if errorlevel 1 goto failed
docker compose --profile app build web
if errorlevel 1 goto failed
docker compose --profile app up -d
if errorlevel 1 (
  echo.
  echo Something went wrong while starting. Take a photo of this window and send it.
  pause
  exit /b 1
)
goto step2
:failed
echo.
echo Something went wrong while building. If Docker Desktop shows an error box, click Quit,
echo open Docker Desktop again, wait for "Engine running", and double-click this file again.
echo It continues from where it stopped.
pause
exit /b 1
:step2
echo.
echo Step 2 of 3: loading the sample company (only the first time).
docker compose --profile app run --rm migrate node dist/seed/index.js >nul 2>&1
echo.
echo Step 3 of 3: waiting for the app to be ready.
powershell -NoProfile -Command "$ok=$false; for($i=0;$i -lt 90;$i++){ try { if((Invoke-WebRequest -UseBasicParsing http://localhost:3000/login -TimeoutSec 5).StatusCode -eq 200){$ok=$true;break} } catch {}; Start-Sleep 2 }; if(-not $ok){exit 1}"
if errorlevel 1 (
  echo The app did not become ready. Take a photo of this window and send it.
  pause
  exit /b 1
)
start "" http://localhost:3000
echo.
echo ================================================
echo  READY. Your browser opened the app.
echo  Email:    rahul@precision.example
echo  Password: mahisys123
echo  You can close this window. The app keeps running.
echo  To stop it, double-click STOP-MAHISYS.bat
echo ================================================
pause
