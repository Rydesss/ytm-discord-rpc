@echo off
chcp 65001 >nul
set "STARTUP_DIR=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "VBS_PATH=%STARTUP_DIR%\YTM-Discord-Bridge.vbs"
set "BRIDGE_DIR=%~dp0"
if "%BRIDGE_DIR:~-1%"=="\" set "BRIDGE_DIR=%BRIDGE_DIR:~0,-1%"

(
  echo Set WshShell = CreateObject^("WScript.Shell"^)
  echo WshShell.CurrentDirectory = "%BRIDGE_DIR%"
  echo WshShell.Run "node.exe ""%BRIDGE_DIR%\index.js""", 0, False
) > "%VBS_PATH%"

echo [OK] Demarrage automatique installe :
echo %VBS_PATH%
echo.
echo Lancement immediat du pont en arriere-plan...
wscript.exe "%VBS_PATH%"
echo [OK] Le pont tourne maintenant en arriere-plan.
pause
