@echo off
chcp 65001 >nul
set "VBS_PATH=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\YTM-Discord-Bridge.vbs"

if exist "%VBS_PATH%" (
    del /f /q "%VBS_PATH%"
    echo [OK] Demarrage automatique supprime : %VBS_PATH%
) else (
    echo [INFO] Aucun demarrage automatique trouve.
)

echo Arret des instances en cours du pont (node index.js)...
wmic process where "name='node.exe' and commandline like '%%extension yt\\bridge\\index.js%%'" call terminate >nul 2>&1
echo [OK] Termine.
pause
