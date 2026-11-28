import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const stagingDir = path.join(distDir, 'release-staging');

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(stagingDir, { recursive: true });

// 1. Create clean CommonJS bundle for Node SEA
const ipcSrc = fs
  .readFileSync(path.join(__dirname, 'discord-ipc.js'), 'utf8')
  .replace(/import\s+\{\s*EventEmitter\s*\}\s+from\s+'node:events';\s*/g, '')
  .replace(/import\s+net\s+from\s+'node:net';\s*/g, '')
  .replace(/import\s+crypto\s+from\s+'node:crypto';\s*/g, '')
  .replace(/import\s+path\s+from\s+'node:path';\s*/g, '')
  .replace(/export\s+class\s+DiscordIPCClient/g, 'class DiscordIPCClient');

const indexSrc = fs
  .readFileSync(path.join(__dirname, 'index.js'), 'utf8')
  .replace(/import\s+http\s+from\s+'node:http';\s*/g, '')
  .replace(/import\s+\{\s*DiscordIPCClient\s*\}\s+from\s+'\.\/discord-ipc\.js';\s*/g, '');

const bundleSrc = `'use strict';
const { EventEmitter } = require('node:events');
const net = require('node:net');
const crypto = require('node:crypto');
const path = require('node:path');
const http = require('node:http');

${ipcSrc}

${indexSrc}
`;

const bundlePath = path.join(distDir, 'bridge-bundle.cjs');
fs.writeFileSync(bundlePath, bundleSrc, 'utf8');
execFileSync(process.execPath, ['--check', bundlePath], { stdio: 'inherit' });

// 2. Build SEA blob
const blobPath = path.join(distDir, 'sea-prep.blob');
const seaConfigPath = path.join(distDir, 'sea-config.json');
fs.writeFileSync(
  seaConfigPath,
  JSON.stringify(
    {
      main: bundlePath,
      output: blobPath,
      disableExperimentalSEAWarning: true
    },
    null,
    2
  )
);

execFileSync(process.execPath, ['--experimental-sea-config', seaConfigPath], {
  stdio: 'inherit'
});

// 3. Copy Node binary and inject SEA blob via postject
const exePath = path.join(distDir, 'ytm-discord-bridge.exe');
fs.copyFileSync(process.execPath, exePath);

execSync(
  `npx.cmd --yes postject "${exePath}" NODE_SEA_BLOB "${blobPath}" --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2 --overwrite`,
  { stdio: 'inherit', shell: 'cmd.exe' }
);

// 4. Stage friend-ready Windows folder
fs.copyFileSync(exePath, path.join(stagingDir, 'ytm-discord-bridge.exe'));
fs.cpSync(path.join(rootDir, 'extension'), path.join(stagingDir, 'extension'), {
  recursive: true
});

fs.writeFileSync(
  path.join(stagingDir, '1-Lancer-Bridge.bat'),
  `@echo off
chcp 65001 >nul
title YTM Discord Bridge
echo Demarrage du pont local Discord Rich Presence pour YouTube Music...
echo Laissez cette fenetre ouverte (ou lancez 2-Activer-Demarrage-Auto-Windows.bat).
echo.
"%~dp0ytm-discord-bridge.exe"
if errorlevel 1 (
    echo.
    echo [ERREUR] Impossible de demarrer ytm-discord-bridge.exe
    pause
)
`,
  'utf8'
);

fs.writeFileSync(
  path.join(stagingDir, '2-Activer-Demarrage-Auto-Windows.bat'),
  `@echo off
chcp 65001 >nul
set "STARTUP_DIR=%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Startup"
set "VBS_PATH=%STARTUP_DIR%\\YTM-Discord-Bridge.vbs"
set "APP_DIR=%~dp0"
if "%APP_DIR:~-1%"=="\\" set "APP_DIR=%APP_DIR:~0,-1%"

(
  echo Set WshShell = CreateObject^("WScript.Shell"^)
  echo WshShell.CurrentDirectory = "%APP_DIR%"
  echo WshShell.Run """%APP_DIR%\\ytm-discord-bridge.exe""", 0, False
) > "%VBS_PATH%"

echo [OK] Demarrage automatique installe :
echo %VBS_PATH%
echo.
echo Lancement immediat en arriere-plan...
wscript.exe "%VBS_PATH%"
echo [OK] Le pont Discord tourne maintenant en arriere-plan !
pause
`,
  'utf8'
);

fs.writeFileSync(
  path.join(stagingDir, 'Desactiver-Demarrage-Auto.bat'),
  `@echo off
chcp 65001 >nul
set "VBS_PATH=%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\YTM-Discord-Bridge.vbs"
if exist "%VBS_PATH%" (
    del /f /q "%VBS_PATH%"
    echo [OK] Demarrage automatique supprime.
) else (
    echo [INFO] Aucun demarrage automatique trouve.
)
taskkill /IM ytm-discord-bridge.exe /F >nul 2>&1
echo [OK] Termine.
pause
`,
  'utf8'
);

fs.writeFileSync(
  path.join(stagingDir, 'LISEZ-MOI.txt'),
  `==========================================================
  YouTube Music -> Discord Rich Presence & Listen Together
  Installation rapide (aucun Node.js requis)
==========================================================

1. Lancez Discord Desktop sur votre PC.
   Verifiez dans Discord > Parametres > Confidentialite des activites
   que "Partager mon activite" est bien active.

2. Double-cliquez sur "1-Lancer-Bridge.bat"
   (ou "2-Activer-Demarrage-Auto-Windows.bat" pour qu'il demarre tout seul avec Windows).

3. Installez l'extension dans Brave / Chrome / Edge :
   - Ouvrez brave://extensions (ou chrome://extensions)
   - Activez "Mode developpeur" en haut a droite
   - Cliquez sur "Charger l'extension non empaquetee"
   - Selectionnez le dossier "extension" present ici

4. Ouvrez https://music.youtube.com et lancez une musique !
`,
  'utf8'
);

// 5. Create zip archive
const zipPath = path.join(distDir, 'ytm-discord-rpc-windows.zip');
execFileSync(
  'powershell.exe',
  [
    '-NoProfile',
    '-Command',
    `Compress-Archive -Path "${stagingDir}\\*" -DestinationPath "${zipPath}" -Force`
  ],
  { stdio: 'inherit' }
);

const stats = fs.statSync(zipPath);
console.log(`\n[OK] Package cree : ${zipPath} (${(stats.size / (1024 * 1024)).toFixed(1)} Mo)`);
