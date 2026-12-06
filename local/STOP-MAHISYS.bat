@echo off
cd /d "%~dp0.."
docker compose --profile app stop
echo Stopped. Your data is kept. Double-click START-MAHISYS.bat to start again.
pause
