@echo off
chcp 65001 >nul
title YTM Listen Together Server
echo Demarrage du serveur Listen Together (WebSocket + page web de secours)...
echo.
if not exist "%~dp0node_modules" (
    echo Installation des dependances npm...
    pushd "%~dp0"
    call npm.cmd install
    popd
)
node "%~dp0index.js"
if errorlevel 1 (
    echo.
    echo [ERREUR] Impossible de lancer le serveur.
    pause
)
