import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const stagingDir = path.join(distDir, 'release-staging');
const extensionDir = path.join(rootDir, 'extension');

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(stagingDir, { recursive: true });

// 1. Create clean CommonJS bundle for Node SEA
const ipcSrc = fs
  .readFileSync(path.join(__dirname, 'discord-ipc.js'), 'utf8')
  .replace(/import\s+[^;]+;\s*/g, '')
  .replace(/export\s+class\s+DiscordIPCClient/g, 'class DiscordIPCClient');

const indexSrc = fs
  .readFileSync(path.join(__dirname, 'index.js'), 'utf8')
  .replace(/import\s+[^;]+;\s*/g, '');

const bundleSrc = `'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { execSync, spawnSync } = require('node:child_process');
let sea = null;
try {
  sea = require('node:sea');
} catch {
  sea = null;
}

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
const exePath = path.join(distDir, 'YTM-Discord-Bridge.exe');
fs.copyFileSync(process.execPath, exePath);

execSync(
  `npx.cmd --yes postject "${exePath}" NODE_SEA_BLOB "${blobPath}" --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2 --overwrite`,
  { stdio: 'inherit', shell: 'cmd.exe' }
);

// 4. Build Chrome Web Store zip (manifest.json directly at zip root)
const cwsZipPath = path.join(distDir, 'extension-chrome-web-store.zip');
execFileSync(
  'powershell.exe',
  [
    '-NoProfile',
    '-Command',
    `Compress-Archive -Path "${extensionDir}\\*" -DestinationPath "${cwsZipPath}" -Force`
  ],
  { stdio: 'inherit' }
);

// 5. Stage manual Windows pack (for friends installing without Chrome Web Store)
fs.copyFileSync(exePath, path.join(stagingDir, 'YTM-Discord-Bridge.exe'));
fs.cpSync(extensionDir, path.join(stagingDir, 'extension'), {
  recursive: true
});

fs.writeFileSync(
  path.join(stagingDir, 'LISEZ-MOI.txt'),
  `==========================================================
  YouTube Music -> Discord Rich Presence & Listen Together
  Installation rapide (aucun Node.js requis)
==========================================================

1. Double-cliquez sur "YTM-Discord-Bridge.exe" :
   Il s'installe tout seul, demarre en arriere-plan et
   s'ajoute au demarrage automatique de Windows.
   (Si Windows affiche "Windows a protege votre ordinateur",
    cliquez sur "Informations complementaires" -> "Executer quand meme".)

2. Installez l'extension dans Brave / Chrome / Edge :
   - Ouvrez brave://extensions (ou chrome://extensions)
   - Activez "Mode developpeur" en haut a droite
   - Cliquez sur "Charger l'extension non empaquetee"
   - Selectionnez le dossier "extension" present ici

3. Ouvrez https://music.youtube.com et lancez une musique !
`,
  'utf8'
);

const winZipPath = path.join(distDir, 'ytm-discord-rpc-windows.zip');
execFileSync(
  'powershell.exe',
  [
    '-NoProfile',
    '-Command',
    `Compress-Archive -Path "${stagingDir}\\*" -DestinationPath "${winZipPath}" -Force`
  ],
  { stdio: 'inherit' }
);

for (const file of [exePath, cwsZipPath, winZipPath]) {
  const sizeMb = (fs.statSync(file).size / (1024 * 1024)).toFixed(2);
  console.log(`[OK] ${path.basename(file)} (${sizeMb} Mo)`);
}
