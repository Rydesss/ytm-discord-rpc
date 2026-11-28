@echo off
chcp 65001 >nul
title YTM Discord Bridge
echo Demarrage du pont local Discord Rich Presence pour YouTube Music...
echo Laissez cette fenetre ouverte (ou utilisez install-autostart.bat pour le lancer en arriere-plan).
echo.
node "%~dp0index.js"
if errorlevel 1 (
    echo.
    echo [ERREUR] Verifiez que Node.js est installe ^(https://nodejs.org^).
    pause
)
