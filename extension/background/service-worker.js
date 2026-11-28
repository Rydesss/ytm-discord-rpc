const DEFAULT_SETTINGS = {
  enabled: true,
  clientId: '1576362999352922204',
  bridgeUrl: 'http://127.0.0.1:28765',
  serverUrl: 'wss://ytm-listen-together.onrender.com',
  publicRoomBaseUrl: 'https://ytm-listen-together.onrender.com',
  showPaused: true,
  statusDisplayType: 1,
  nickname: 'Auditeur'
};

const HEARTBEAT_ALARM = 'ytm_rpc_heartbeat';

let settings = { ...DEFAULT_SETTINGS };
let currentTrack = null;
let ytmTabId = null;
let lastRpcSignature = null;
let lastRpcTrackIdentity = '';
let pendingDurationSince = 0;
let lastRpcPosition = 0;
let lastRpcSentAt = 0;
let hasSentPresence = false;

let bridgeStatus = {
  bridgeConnected: false,
  discordConnected: false,
  discordUser: null,
  lastError: null
};

let ws = null;
let wsUrlConnected = '';
let wsPingTimer = null;
let pendingWsAction = null;

let roomState = {
  wsStatus: 'disconnected', // disconnected | connecting | connected
  clientId: null,
  room: null,
  clockOffsetMs: 0,
  lastError: null
};

let lastRoomSyncAt = 0;
let lastRoomSyncKey = '';

async function loadSettings() {
  const stored = await chrome.storage.local.get(DEFAULT_SETTINGS);
  settings = { ...DEFAULT_SETTINGS, ...stored };

  if (settings.serverUrl === 'ws://127.0.0.1:3789' && !settings.publicRoomBaseUrl) {
    settings.serverUrl = DEFAULT_SETTINGS.serverUrl;
    settings.publicRoomBaseUrl = DEFAULT_SETTINGS.publicRoomBaseUrl;
    await chrome.storage.local.set({
      serverUrl: settings.serverUrl,
      publicRoomBaseUrl: settings.publicRoomBaseUrl
    });
  }
}

function getInviteUrl() {
  const code = roomState.room?.code;
  if (!code) return null;

  const base = (settings.publicRoomBaseUrl || '').trim().replace(/\/+$/, '');
  if (base && /^https?:\/\//i.test(base)) {
    return `${base}/room/${encodeURIComponent(code)}`;
  }

  const videoId = currentTrack?.videoId || roomState.room?.state?.videoId;
  const url = new URL(
    videoId
      ? `https://music.youtube.com/watch?v=${encodeURIComponent(videoId)}`
      : 'https://music.youtube.com/'
  );
  url.searchParams.set('ytm_room', code);
  if (settings.serverUrl && settings.serverUrl !== DEFAULT_SETTINGS.serverUrl) {
    url.searchParams.set('ytm_server', settings.serverUrl);
  }
  return url.toString();
}

function getUiStatus() {
  const isHost = Boolean(
    roomState.room && roomState.clientId && roomState.room.hostId === roomState.clientId
  );
  return {
    bridgeConnected: bridgeStatus.bridgeConnected,
    discordConnected: bridgeStatus.discordConnected,
    roomCode: roomState.room?.code || null,
    isHost,
    listenerCount: roomState.room?.listenerCount || 0,
    inviteUrl: getInviteUrl()
  };
}

function buildSnapshot() {
  return {
    settings,
    currentTrack,
    bridgeStatus,
    roomState,
    uiStatus: getUiStatus()
  };
}

function broadcastSnapshot() {
  const snapshot = buildSnapshot();
  chrome.runtime.sendMessage({ type: 'STATE_SNAPSHOT', snapshot }).catch(() => {});

  if (ytmTabId !== null) {
    chrome.tabs
      .sendMessage(ytmTabId, { type: 'STATUS_UPDATE', status: snapshot.uiStatus })
      .catch(() => {});
  }
}

async function fetchBridge(path, method = 'GET', body = null) {
  const base = (settings.bridgeUrl || DEFAULT_SETTINGS.bridgeUrl).replace(/\/+$/, '');
  const options = {
    method,
    headers: { 'Content-Type': 'application/json' }
  };
  if (body !== null) {
    options.body = JSON.stringify(body);
  }
  const res = await fetch(`${base}${path}`, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

async function refreshBridgeStatus() {
  try {
    const status = await fetchBridge('/status', 'GET');
    bridgeStatus = {
      bridgeConnected: true,
      discordConnected: Boolean(status.discordConnected),
      discordUser: status.discordUser || null,
      lastError: status.lastError || null
    };
  } catch (err) {
    bridgeStatus = {
      bridgeConnected: false,
      discordConnected: false,
      discordUser: null,
      lastError: err?.message || 'Pont local hors ligne'
    };
  }
  broadcastSnapshot();
  return bridgeStatus;
}

function buildPresencePayload(track) {
  const nowSec = Math.floor(Date.now() / 1000);
  const durSec = Math.max(0, Number(track.duration) || 0);
  const rawPos = Math.max(0, Number(track.position) || 0);
  const posSec = durSec > 0 ? Math.min(durSec, rawPos) : rawPos;

  const activity = {
    type: 2,
    status_display_type: Number(settings.statusDisplayType ?? 1),
    details: track.title || 'YouTube Music',
    state: track.artist || 'YouTube Music',
    assets: {
      large_image: track.thumbnail || undefined,
      large_text: track.album || track.title || 'YouTube Music',
      small_image: track.isPlaying
        ? 'https://music.youtube.com/img/favicon_144.png'
        : undefined,
      small_text: track.isPlaying ? 'En lecture sur YouTube Music' : 'En pause'
    },
    instance: Boolean(roomState.room)
  };

  if (track.isPlaying && durSec > 0) {
    const start = Math.round(nowSec - posSec);
    const end = Math.round(start + durSec);
    if (end > start) {
      activity.timestamps = { start, end };
    }
  }

  const buttons = [];
  if (track.videoId) {
    buttons.push({
      label: 'Écouter sur YouTube Music',
      url: `https://music.youtube.com/watch?v=${encodeURIComponent(track.videoId)}`
    });
  }
  const inviteUrl = getInviteUrl();
  if (inviteUrl && roomState.room) {
    buttons.push({
      label: `Écouter ensemble (${roomState.room.code})`,
      url: inviteUrl
    });
  }
  if (buttons.length > 0) {
    activity.buttons = buttons;
  }

  return activity;
}

function computeExpectedLastPosition() {
  if (!currentTrack?.isPlaying || !lastRpcSentAt) return lastRpcPosition;
  return lastRpcPosition + (Date.now() - lastRpcSentAt) / 1000;
}

async function clearDiscordPresence() {
  if (!hasSentPresence) return;
  hasSentPresence = false;
  lastRpcSignature = null;
  lastRpcTrackIdentity = '';
  pendingDurationSince = 0;
  try {
    await fetchBridge('/clear', 'POST', {});
  } catch {
    // Bridge offline
  }
}

async function syncDiscordPresence(force = false) {
  if (!settings.enabled || !currentTrack || currentTrack.isAd) {
    await clearDiscordPresence();
    return;
  }

  if (!currentTrack.isPlaying && !settings.showPaused) {
    await clearDiscordPresence();
    return;
  }

  const trackIdentity = `${currentTrack.videoId}|${currentTrack.title}`;
  if (trackIdentity !== lastRpcTrackIdentity) {
    lastRpcTrackIdentity = trackIdentity;
    pendingDurationSince = currentTrack.duration > 0 ? 0 : Date.now();
    force = true;
  }

  // Wait briefly (up to 2.5s) for YouTube Music to resolve track duration during track transitions
  // instead of sending a timestamp-less frame that forces Discord into a counting-up elapsed timer.
  if (currentTrack.isPlaying && !(currentTrack.duration > 0)) {
    if (!pendingDurationSince) pendingDurationSince = Date.now();
    if (Date.now() - pendingDurationSince < 2500) {
      return;
    }
  } else {
    pendingDurationSince = 0;
  }

  const signature = [
    currentTrack.videoId,
    currentTrack.title,
    currentTrack.artist,
    currentTrack.album,
    currentTrack.isPlaying,
    Math.round(currentTrack.duration || 0),
    roomState.room?.code || '',
    settings.clientId,
    settings.statusDisplayType,
    settings.publicRoomBaseUrl
  ].join('|');

  const expectedPos = computeExpectedLastPosition();
  const seekDelta = Math.abs((currentTrack.position || 0) - expectedPos);

  if (!force && signature === lastRpcSignature && (!currentTrack.isPlaying || seekDelta < 2.5)) {
    return;
  }

  const activity = buildPresencePayload(currentTrack);

  try {
    const res = await fetchBridge('/presence', 'POST', {
      clientId: settings.clientId,
      activity
    });
    hasSentPresence = true;
    lastRpcSignature = signature;
    lastRpcPosition = Number(currentTrack.position) || 0;
    lastRpcSentAt = Date.now();
    bridgeStatus.bridgeConnected = true;
    bridgeStatus.discordConnected = Boolean(res.discordConnected);
    bridgeStatus.lastError = null;
  } catch (err) {
    bridgeStatus.bridgeConnected = false;
    bridgeStatus.discordConnected = false;
    bridgeStatus.lastError = err?.message || 'Erreur pont local';
  }
  broadcastSnapshot();
}

function normalizeWsUrl(rawUrl) {
  let u = String(rawUrl || DEFAULT_SETTINGS.serverUrl).trim();
  if (!u) u = DEFAULT_SETTINGS.serverUrl;
  if (u.startsWith('http://')) u = `ws://${u.slice(7)}`;
  if (u.startsWith('https://')) u = `wss://${u.slice(8)}`;
  if (!/^wss?:\/\//i.test(u)) u = `ws://${u}`;
  u = u.replace(/\/+$/, '');
  if (!u.endsWith('/ws')) u = `${u}/ws`;
  return u;
}

function sendWs(payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
    return true;
  }
  return false;
}

function closeRoomSocket() {
  if (wsPingTimer) {
    clearInterval(wsPingTimer);
    wsPingTimer = null;
  }
  if (ws) {
    try {
      ws.close();
    } catch {
      // Ignore
    }
    ws = null;
  }
  wsUrlConnected = '';
  roomState = {
    wsStatus: 'disconnected',
    clientId: null,
    room: null,
    clockOffsetMs: 0,
    lastError: null
  };
  broadcastSnapshot();
  syncDiscordPresence(true);
}

async function ensureYtmTabAndRelaySync(syncState) {
  if (!syncState || !syncState.videoId) return;

  if (ytmTabId !== null) {
    try {
      await chrome.tabs.get(ytmTabId);
      await chrome.tabs.sendMessage(ytmTabId, {
        type: 'APPLY_SYNC',
        sync: { ...syncState, clockOffsetMs: roomState.clockOffsetMs }
      });
      return;
    } catch {
      ytmTabId = null;
    }
  }

  const tabs = await chrome.tabs.query({ url: 'https://music.youtube.com/*' });
  if (tabs.length > 0) {
    ytmTabId = tabs[0].id;
    await chrome.tabs
      .sendMessage(ytmTabId, {
        type: 'APPLY_SYNC',
        sync: { ...syncState, clockOffsetMs: roomState.clockOffsetMs }
      })
      .catch(() => {});
    return;
  }

  const created = await chrome.tabs.create({
    url: `https://music.youtube.com/watch?v=${encodeURIComponent(syncState.videoId)}`,
    active: true
  });
  ytmTabId = created.id;
}

function connectRoomSocket(actionToRun) {
  const targetWsUrl = normalizeWsUrl(settings.serverUrl);
  pendingWsAction = actionToRun;

  if (ws && ws.readyState === WebSocket.OPEN && wsUrlConnected === targetWsUrl) {
    const act = pendingWsAction;
    pendingWsAction = null;
    if (act) act();
    return;
  }

  if (ws) {
    try {
      ws.close();
    } catch {
      // Ignore
    }
    ws = null;
  }

  roomState.wsStatus = 'connecting';
  roomState.lastError = null;
  broadcastSnapshot();

  wsUrlConnected = targetWsUrl;
  ws = new WebSocket(targetWsUrl);

  ws.addEventListener('open', () => {
    roomState.wsStatus = 'connected';
    roomState.lastError = null;
    sendWs({ type: 'ping', clientTime: Date.now() });

    if (wsPingTimer) clearInterval(wsPingTimer);
    wsPingTimer = setInterval(() => {
      sendWs({ type: 'ping', clientTime: Date.now() });
    }, 20000);

    const act = pendingWsAction;
    pendingWsAction = null;
    if (act) act();
    broadcastSnapshot();
  });

  ws.addEventListener('message', (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    if (msg.type === 'pong') {
      const rtt = Date.now() - Number(msg.clientTime || Date.now());
      roomState.clockOffsetMs = Number(msg.serverTime) + rtt / 2 - Date.now();
      return;
    }

    if (msg.type === 'room_joined') {
      roomState.clientId = msg.clientId;
      roomState.room = msg.room;
      roomState.lastError = null;
      broadcastSnapshot();
      syncDiscordPresence(true);

      const isHost = roomState.room?.hostId === roomState.clientId;
      if (!isHost && roomState.room?.state) {
        ensureYtmTabAndRelaySync(roomState.room.state);
      } else if (isHost && currentTrack && !currentTrack.isAd) {
        maybeBroadcastHostState(true);
      }
      return;
    }

    if (msg.type === 'room_update') {
      roomState.room = msg.room;
      broadcastSnapshot();
      syncDiscordPresence(true);
      return;
    }

    if (msg.type === 'room_left') {
      closeRoomSocket();
      return;
    }

    if (msg.type === 'state_update') {
      if (roomState.room) {
        roomState.room.state = msg.state;
      }
      const isHost = roomState.room?.hostId === roomState.clientId;
      if (!isHost && msg.state) {
        ensureYtmTabAndRelaySync(msg.state);
      }
      broadcastSnapshot();
      return;
    }

    if (msg.type === 'error') {
      roomState.lastError = msg.error || 'Erreur serveur Listen Together';
      broadcastSnapshot();
    }
  });

  ws.addEventListener('close', () => {
    if (wsPingTimer) {
      clearInterval(wsPingTimer);
      wsPingTimer = null;
    }
    roomState.wsStatus = 'disconnected';
    roomState.room = null;
    roomState.clientId = null;
    broadcastSnapshot();
    syncDiscordPresence(true);
  });

  ws.addEventListener('error', () => {
    roomState.lastError = 'Impossible de joindre le serveur Listen Together';
    broadcastSnapshot();
  });
}

function maybeBroadcastHostState(force = false) {
  if (!roomState.room || !roomState.clientId) return;
  if (roomState.room.hostId !== roomState.clientId) return;
  if (!currentTrack || currentTrack.isAd || !currentTrack.videoId) return;

  const key = `${currentTrack.videoId}|${currentTrack.isPlaying}`;
  const now = Date.now();
  if (!force && key === lastRoomSyncKey && now - lastRoomSyncAt < 3000) {
    return;
  }

  lastRoomSyncKey = key;
  lastRoomSyncAt = now;

  sendWs({
    type: 'sync_state',
    state: {
      videoId: currentTrack.videoId,
      title: currentTrack.title,
      artist: currentTrack.artist,
      album: currentTrack.album,
      thumbnail: currentTrack.thumbnail,
      isPlaying: currentTrack.isPlaying,
      position: currentTrack.position,
      duration: currentTrack.duration
    }
  });
}

function createRoom(nickname) {
  const nick = (nickname || settings.nickname || 'Hôte').trim();
  connectRoomSocket(() => {
    sendWs({
      type: 'create_room',
      nickname: nick,
      state: currentTrack && !currentTrack.isAd ? currentTrack : null
    });
  });
}

function joinRoom(roomCode, nickname, customServerUrl) {
  const code = String(roomCode || '').trim().toUpperCase();
  if (!code) return;
  if (customServerUrl && customServerUrl !== settings.serverUrl) {
    settings.serverUrl = customServerUrl;
    chrome.storage.local.set({ serverUrl: customServerUrl });
  }
  const nick = (nickname || settings.nickname || 'Auditeur').trim();
  connectRoomSocket(() => {
    sendWs({
      type: 'join_room',
      roomCode: code,
      nickname: nick
    });
  });
}

chrome.runtime.onInstalled.addListener(async (details) => {
  await loadSettings();
  chrome.alarms.create(HEARTBEAT_ALARM, { periodInMinutes: 0.33 });
  refreshBridgeStatus();
  if (details?.reason === 'install') {
    chrome.tabs.create({ url: chrome.runtime.getURL('welcome/welcome.html') });
  }
});

chrome.runtime.onStartup.addListener(async () => {
  await loadSettings();
  chrome.alarms.create(HEARTBEAT_ALARM, { periodInMinutes: 0.33 });
  refreshBridgeStatus();
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== HEARTBEAT_ALARM) return;
  await loadSettings();
  if (hasSentPresence && settings.enabled) {
    try {
      const res = await fetchBridge('/heartbeat', 'POST', {});
      bridgeStatus.bridgeConnected = true;
      bridgeStatus.discordConnected = Boolean(res.discordConnected);
      if (!res.hasActivePresence && currentTrack) {
        await syncDiscordPresence(true);
      }
    } catch {
      bridgeStatus.bridgeConnected = false;
      bridgeStatus.discordConnected = false;
    }
    broadcastSnapshot();
  } else {
    refreshBridgeStatus();
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === ytmTabId) {
    ytmTabId = null;
    currentTrack = null;
    clearDiscordPresence();
    broadcastSnapshot();
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;

  (async () => {
    if (!settings.clientId) await loadSettings();

    switch (msg.type) {
      case 'TRACK_UPDATE': {
        if (sender.tab?.id) ytmTabId = sender.tab.id;
        currentTrack = msg.track;
        await syncDiscordPresence(false);
        maybeBroadcastHostState(false);
        broadcastSnapshot();
        sendResponse({ ok: true });
        break;
      }

      case 'GET_STATE_SNAPSHOT': {
        await refreshBridgeStatus();
        sendResponse(buildSnapshot());
        break;
      }

      case 'UPDATE_SETTINGS': {
        settings = { ...settings, ...(msg.settings || {}) };
        await chrome.storage.local.set(settings);
        await syncDiscordPresence(true);
        broadcastSnapshot();
        sendResponse({ ok: true, snapshot: buildSnapshot() });
        break;
      }

      case 'CREATE_ROOM': {
        createRoom(msg.nickname);
        sendResponse({ ok: true });
        break;
      }

      case 'JOIN_ROOM': {
        joinRoom(msg.roomCode, msg.nickname, msg.serverUrl);
        sendResponse({ ok: true });
        break;
      }

      case 'JOIN_ROOM_FROM_LINK': {
        if (sender.tab?.id) ytmTabId = sender.tab.id;
        if (roomState.room?.code === msg.roomCode) {
          sendResponse({ ok: true, alreadyInRoom: true });
          break;
        }
        joinRoom(msg.roomCode, settings.nickname, msg.serverUrl);
        sendResponse({ ok: true });
        break;
      }

      case 'LEAVE_ROOM': {
        sendWs({ type: 'leave_room' });
        closeRoomSocket();
        sendResponse({ ok: true });
        break;
      }

      case 'TRANSFER_HOST': {
        if (msg.targetId) {
          sendWs({ type: 'transfer_host', targetId: msg.targetId });
        }
        sendResponse({ ok: true });
        break;
      }

      case 'FORCE_SYNC': {
        maybeBroadcastHostState(true);
        await syncDiscordPresence(true);
        sendResponse({ ok: true });
        break;
      }

      default:
        sendResponse({ ok: false });
        break;
    }
  })();

  return true;
});

loadSettings().then(() => {
  chrome.alarms.create(HEARTBEAT_ALARM, { periodInMinutes: 0.33 });
  refreshBridgeStatus();
});
