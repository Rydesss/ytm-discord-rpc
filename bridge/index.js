import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import sea from 'node:sea';
import { execSync, spawnSync } from 'node:child_process';
import { DiscordIPCClient } from './discord-ipc.js';

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT) || 28765;
const DEFAULT_CLIENT_ID = process.env.DISCORD_CLIENT_ID || '1576362999352922204';
const STALE_TIMEOUT_MS = 45000;
const BRIDGE_VERSION = '1.1.1';

function isRunningAsSea() {
  try {
    return Boolean(sea && typeof sea.isSea === 'function' && sea.isSea());
  } catch {
    return false;
  }
}

function maybeSelfInstallWindowsExe() {
  if (process.platform !== 'win32') return;
  if (!isRunningAsSea()) return;
  if (process.argv.includes('--daemon') || process.argv.includes('--no-install')) return;

  const localAppData = process.env.LOCALAPPDATA;
  const appData = process.env.APPDATA;
  if (!localAppData || !appData) return;

  const installDir = path.join(localAppData, 'YTM-Discord-Bridge');
  const installExePath = path.join(installDir, 'YTM-Discord-Bridge.exe');
  const currentExe = path.resolve(process.execPath).toLowerCase();

  if (currentExe === path.resolve(installExePath).toLowerCase()) {
    return;
  }

  try {
    execSync(`taskkill /FI "PID ne ${process.pid}" /IM YTM-Discord-Bridge.exe /F`, {
      stdio: 'ignore'
    });
  } catch {
    // Ignore if no previous instance is running
  }

  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);

  fs.mkdirSync(installDir, { recursive: true });
  fs.copyFileSync(process.execPath, installExePath);

  const startupDir = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
  const vbsPath = path.join(startupDir, 'YTM-Discord-Bridge.vbs');
  fs.mkdirSync(startupDir, { recursive: true });

  const vbsContent = [
    'Set WshShell = CreateObject("WScript.Shell")',
    `WshShell.CurrentDirectory = "${installDir}"`,
    `WshShell.Run """${installExePath}"" --daemon", 0, False`,
    ''
  ].join('\r\n');
  fs.writeFileSync(vbsPath, vbsContent, 'utf8');

  const uninstallBat = [
    '@echo off',
    'chcp 65001 >nul',
    `if exist "${vbsPath}" del /f /q "${vbsPath}"`,
    'taskkill /IM YTM-Discord-Bridge.exe /F >nul 2>&1',
    `rmdir /s /q "${installDir}"`,
    'echo [OK] YTM Discord Bridge desinstalle.',
    'pause',
    ''
  ].join('\r\n');
  fs.writeFileSync(path.join(installDir, 'Desinstaller.bat'), uninstallBat, 'utf8');

  spawnSync('wscript.exe', [vbsPath], { stdio: 'ignore', windowsHide: true });

  const msgVbsPath = path.join(os.tmpdir(), `ytm-bridge-ok-${process.pid}.vbs`);
  const msgVbs = [
    'Set WshShell = CreateObject("WScript.Shell")',
    'WshShell.Popup "YTM Discord Bridge est installé et actif !" & vbCrLf & vbCrLf & "Il démarrera automatiquement avec Windows." & vbCrLf & "Retournez dans votre navigateur et ouvrez YouTube Music.", 0, "YTM Discord Bridge", 64',
    ''
  ].join('\r\n');
  try {
    fs.writeFileSync(msgVbsPath, msgVbs, 'utf8');
    spawnSync('wscript.exe', [msgVbsPath], { stdio: 'ignore' });
  } finally {
    try {
      fs.unlinkSync(msgVbsPath);
    } catch {
      // Ignore cleanup errors
    }
  }

  process.exit(0);
}

maybeSelfInstallWindowsExe();

const ipc = new DiscordIPCClient(DEFAULT_CLIENT_ID);

let hasActivePresence = false;
let lastUpdatedAt = null;
let staleTimer = null;
let lastDiscordError = null;
let lastActivity = null;
let lastDiscordResponse = null;

ipc.on('ready', (user) => {
  lastDiscordError = null;
  const tag = user ? `${user.global_name || user.username} (@${user.username})` : 'connecté';
  console.log(`[Discord IPC] Connecté en tant que ${tag} (Client ID: ${ipc.clientId})`);
});

ipc.on('disconnected', (err) => {
  if (err && err.message) {
    console.log(`[Discord IPC] En attente de Discord Desktop (${err.message})...`);
  } else {
    console.log('[Discord IPC] Déconnecté de Discord Desktop. Reconnexion automatique...');
  }
});

ipc.on('error', (err) => {
  lastDiscordError = err?.message || String(err);
  console.error(`[Discord IPC] Erreur: ${lastDiscordError}`);
});

ipc.start();

/**
 * Pads single-char strings to satisfy Discord's 2-character minimum requirement
 * and caps strings at maxLen characters.
 */
function clampText(value, maxLen = 128, fallback = undefined) {
  if (value === undefined || value === null) return fallback;
  let str = String(value).replace(/\s+/g, ' ').trim();
  if (!str) return fallback;
  if (str.length === 1) {
    str = `${str}\u200b`;
  }
  if (str.length > maxLen) {
    str = `${str.slice(0, maxLen - 1)}…`;
  }
  return str;
}

/**
 * Sanitizes incoming activity payloads against Discord Rich Presence limits.
 */
function sanitizeActivity(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid activity payload');
  }

  const activity = {
    type: Number.isInteger(raw.type) ? raw.type : 2,
    instance: Boolean(raw.instance)
  };

  if (Number.isInteger(raw.status_display_type) && raw.status_display_type >= 0 && raw.status_display_type <= 2) {
    activity.status_display_type = raw.status_display_type;
  }

  const details = clampText(raw.details, 128);
  const state = clampText(raw.state, 128);
  if (details) activity.details = details;
  if (state) activity.state = state;

  if (raw.timestamps && typeof raw.timestamps === 'object') {
    const start = Number(raw.timestamps.start);
    const end = Number(raw.timestamps.end);
    const timestamps = {};
    if (Number.isFinite(start) && start > 0) {
      timestamps.start = Math.floor(start);
    }
    if (Number.isFinite(end) && end > 0) {
      timestamps.end = Math.floor(end);
    }
    if (timestamps.start && timestamps.end && timestamps.end <= timestamps.start) {
      delete timestamps.end;
      delete timestamps.start;
    }
    if (Object.keys(timestamps).length > 0) {
      activity.timestamps = timestamps;
    }
  }

  if (raw.assets && typeof raw.assets === 'object') {
    const assets = {};
    if (typeof raw.assets.large_image === 'string' && raw.assets.large_image.trim()) {
      const img = raw.assets.large_image.trim();
      if (img.length <= 256) {
        assets.large_image = img;
      }
    }
    const largeText = clampText(raw.assets.large_text, 128);
    if (largeText) assets.large_text = largeText;

    if (typeof raw.assets.small_image === 'string' && raw.assets.small_image.trim()) {
      const smallImg = raw.assets.small_image.trim();
      if (smallImg.length <= 256) {
        assets.small_image = smallImg;
      }
    }
    const smallText = clampText(raw.assets.small_text, 128);
    if (smallText) assets.small_text = smallText;

    if (Object.keys(assets).length > 0) {
      activity.assets = assets;
    }
  }

  if (Array.isArray(raw.buttons) && raw.buttons.length > 0) {
    const validButtons = [];
    for (const btn of raw.buttons.slice(0, 2)) {
      if (!btn || typeof btn !== 'object') continue;
      const label = clampText(btn.label, 32);
      const url = typeof btn.url === 'string' ? btn.url.trim() : '';
      if (label && /^https?:\/\/.+/i.test(url) && url.length <= 512) {
        validButtons.push({ label, url });
      }
    }
    if (validButtons.length > 0) {
      activity.buttons = validButtons;
    }
  }

  return activity;
}

function resetStaleTimer() {
  if (staleTimer) {
    clearTimeout(staleTimer);
  }
  staleTimer = setTimeout(async () => {
    staleTimer = null;
    if (hasActivePresence) {
      hasActivePresence = false;
      try {
        await ipc.clearActivity();
        console.log('[Bridge] Présence effacée automatiquement (inactivité > 45s)');
      } catch {
        // Ignore clear errors on stale cleanup
      }
    }
  }, STALE_TIMEOUT_MS);
}

function cancelStaleTimer() {
  if (staleTimer) {
    clearTimeout(staleTimer);
    staleTimer = null;
  }
}

function isOriginAllowed(origin) {
  if (!origin) return true;
  if (origin.startsWith('chrome-extension://')) return true;
  if (origin.startsWith('moz-extension://')) return true;
  if (/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) return true;
  return false;
}

function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (origin && isOriginAllowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
}

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 64 * 1024) {
        reject(new Error('Request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (origin && !isOriginAllowed(origin)) {
    sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
    return;
  }

  setCorsHeaders(req, res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const reqUrl = new URL(req.url || '/', `http://${HOST}:${PORT}`);

  if (req.method === 'GET' && reqUrl.pathname === '/status') {
    sendJson(res, 200, {
      ok: true,
      bridgeVersion: BRIDGE_VERSION,
      discordConnected: ipc.ready,
      discordUser: ipc.user
        ? {
            id: ipc.user.id,
            username: ipc.user.username,
            global_name: ipc.user.global_name || ipc.user.username
          }
        : null,
      clientId: ipc.clientId,
      hasActivePresence,
      lastUpdatedAt,
      lastError: lastDiscordError,
      lastActivity,
      lastDiscordResponse
    });
    return;
  }

  if (req.method === 'POST' && reqUrl.pathname === '/presence') {
    try {
      const body = await readJsonBody(req);
      if (body.clientId && String(body.clientId).trim() !== ipc.clientId) {
        await ipc.setClientId(String(body.clientId).trim());
      }

      const rawActivity = body.activity || body;
      const activity = sanitizeActivity(rawActivity);

      const result = await ipc.setActivity(activity);
      hasActivePresence = true;
      lastUpdatedAt = Date.now();
      lastDiscordError = null;
      lastActivity = activity;
      lastDiscordResponse = result;
      resetStaleTimer();

      const tsInfo = activity.timestamps
        ? `start=${activity.timestamps.start}, end=${activity.timestamps.end ?? '-'} (${activity.timestamps.end && activity.timestamps.start ? activity.timestamps.end - activity.timestamps.start + 's' : 'elapsed'})`
        : 'no-timestamps';
      console.log(`[Presence] ${activity.details || '?'} — ${activity.state || '?'} | ${tsInfo}`);

      sendJson(res, 200, {
        ok: true,
        discordConnected: ipc.ready,
        queued: Boolean(result?.queued),
        lastUpdatedAt
      });
    } catch (err) {
      lastDiscordError = err?.message || String(err);
      sendJson(res, 400, {
        ok: false,
        discordConnected: ipc.ready,
        error: lastDiscordError
      });
    }
    return;
  }

  if (req.method === 'POST' && reqUrl.pathname === '/heartbeat') {
    if (hasActivePresence) {
      resetStaleTimer();
    }
    sendJson(res, 200, {
      ok: true,
      discordConnected: ipc.ready,
      hasActivePresence
    });
    return;
  }

  if (req.method === 'POST' && reqUrl.pathname === '/clear') {
    cancelStaleTimer();
    hasActivePresence = false;
    lastActivity = null;
    lastDiscordResponse = null;
    lastUpdatedAt = Date.now();
    try {
      await ipc.clearActivity();
      sendJson(res, 200, {
        ok: true,
        discordConnected: ipc.ready,
        cleared: true
      });
    } catch (err) {
      sendJson(res, 200, {
        ok: true,
        discordConnected: ipc.ready,
        cleared: false,
        warning: err?.message || String(err)
      });
    }
    return;
  }

  sendJson(res, 404, { ok: false, error: 'Not found' });
});

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.log(`[Bridge] Le pont tourne déjà sur http://${HOST}:${PORT}.`);
    ipc.destroy();
    process.exit(0);
  }
  console.error('[Bridge] Erreur serveur HTTP:', err?.message || err);
  ipc.destroy();
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log('=======================================================');
  console.log('  YTM Discord Rich Presence Bridge v' + BRIDGE_VERSION);
  console.log(`  Écoute HTTP locale : http://${HOST}:${PORT}`);
  console.log(`  Client ID Discord  : ${ipc.clientId}`);
  console.log('=======================================================');
});

async function shutdown(signal) {
  console.log(`\n[Bridge] Arrêt (${signal})...`);
  cancelStaleTimer();
  try {
    await ipc.clearActivity();
  } catch {
    // Ignore clear error during shutdown
  }
  ipc.destroy();
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
