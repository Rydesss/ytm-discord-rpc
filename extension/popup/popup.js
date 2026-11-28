const enabledToggle = document.getElementById('enabled-toggle');
const connSubtitle = document.getElementById('conn-subtitle');
const bridgeInstallBanner = document.getElementById('bridge-install-banner');
const openWelcomeBtn = document.getElementById('open-welcome-btn');
const rpcBadge = document.getElementById('rpc-badge');
const previewCover = document.getElementById('preview-cover');
const previewTitle = document.getElementById('preview-title');
const previewArtist = document.getElementById('preview-artist');
const previewAlbum = document.getElementById('preview-album');
const progressFill = document.getElementById('progress-fill');
const timeCurrent = document.getElementById('time-current');
const timeTotal = document.getElementById('time-total');

const roomStatusPill = document.getElementById('room-status-pill');
const roomIdle = document.getElementById('room-idle');
const roomActive = document.getElementById('room-active');
const nicknameInput = document.getElementById('nickname-input');
const joinCodeInput = document.getElementById('join-code-input');
const createRoomBtn = document.getElementById('create-room-btn');
const joinRoomBtn = document.getElementById('join-room-btn');
const roomCodeDisplay = document.getElementById('room-code-display');
const roomRoleBadge = document.getElementById('room-role-badge');
const participantsList = document.getElementById('participants-list');
const copyInviteBtn = document.getElementById('copy-invite-btn');
const leaveRoomBtn = document.getElementById('leave-room-btn');
const roomError = document.getElementById('room-error');

const clientIdInput = document.getElementById('client-id-input');
const statusDisplaySelect = document.getElementById('status-display-select');
const showPausedCheck = document.getElementById('show-paused-check');
const bridgeUrlInput = document.getElementById('bridge-url-input');
const serverUrlInput = document.getElementById('server-url-input');
const publicBaseInput = document.getElementById('public-base-input');
const saveSettingsBtn = document.getElementById('save-settings-btn');
const saveFeedback = document.getElementById('save-feedback');

let currentSnapshot = null;
let settingsLoaded = false;

function formatTime(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function renderProgress() {
  const track = currentSnapshot?.currentTrack;
  if (!track || !track.duration) {
    progressFill.style.width = '0%';
    timeCurrent.textContent = '0:00';
    timeTotal.textContent = '0:00';
    return;
  }

  let pos = Number(track.position) || 0;
  if (track.isPlaying && track.capturedAt) {
    pos += (Date.now() - track.capturedAt) / 1000;
  }
  pos = Math.min(track.duration, Math.max(0, pos));
  const pct = Math.min(100, (pos / track.duration) * 100);
  progressFill.style.width = `${pct.toFixed(1)}%`;
  timeCurrent.textContent = formatTime(pos);
  timeTotal.textContent = formatTime(track.duration);
}

function renderSnapshot(snap) {
  currentSnapshot = snap;
  if (!snap) return;

  const { settings, currentTrack, bridgeStatus, roomState, uiStatus } = snap;
  enabledToggle.checked = Boolean(settings.enabled);

  if (!settingsLoaded) {
    settingsLoaded = true;
    nicknameInput.value = settings.nickname || 'Auditeur';
    clientIdInput.value = settings.clientId || '';
    statusDisplaySelect.value = String(settings.statusDisplayType ?? 1);
    showPausedCheck.checked = Boolean(settings.showPaused);
    bridgeUrlInput.value = settings.bridgeUrl || '';
    serverUrlInput.value = settings.serverUrl || '';
    publicBaseInput.value = settings.publicRoomBaseUrl || '';
  }

  connSubtitle.classList.remove('ok', 'warn');
  if (bridgeStatus?.discordConnected) {
    const userLabel = bridgeStatus.discordUser?.global_name || bridgeStatus.discordUser?.username || 'Connecté';
    connSubtitle.textContent = `Discord connecté · ${userLabel}`;
    connSubtitle.classList.add('ok');
    bridgeInstallBanner.classList.add('hidden');
  } else if (bridgeStatus?.bridgeConnected) {
    connSubtitle.textContent = 'Pont actif — Discord Desktop non détecté';
    connSubtitle.classList.add('warn');
    bridgeInstallBanner.classList.add('hidden');
  } else {
    connSubtitle.textContent = 'Pont local hors ligne';
    bridgeInstallBanner.classList.remove('hidden');
  }

  rpcBadge.classList.remove('live');
  if (!settings.enabled) {
    rpcBadge.textContent = 'Désactivé';
  } else if (currentTrack?.isAd) {
    rpcBadge.textContent = 'Publicité (en pause)';
  } else if (currentTrack?.isPlaying) {
    rpcBadge.textContent = 'En écoute';
    rpcBadge.classList.add('live');
  } else if (currentTrack) {
    rpcBadge.textContent = 'En pause';
  } else {
    rpcBadge.textContent = 'En attente';
  }

  if (currentTrack) {
    previewTitle.textContent = currentTrack.title || 'Titre inconnu';
    previewArtist.textContent = currentTrack.artist || 'YouTube Music';
    previewAlbum.textContent = currentTrack.album || '';
    previewCover.src = currentTrack.thumbnail || '../icons/icon128.png';
  } else {
    previewTitle.textContent = 'Aucune musique détectée';
    previewArtist.textContent = 'Ouvre music.youtube.com';
    previewAlbum.textContent = '';
    previewCover.src = '../icons/icon128.png';
  }

  renderProgress();

  roomStatusPill.classList.remove('live');
  if (roomState?.room) {
    roomIdle.classList.add('hidden');
    roomActive.classList.remove('hidden');
    roomStatusPill.textContent = `${roomState.room.listenerCount} connecté(s)`;
    roomStatusPill.classList.add('live');

    roomCodeDisplay.textContent = roomState.room.code;
    roomRoleBadge.textContent = uiStatus?.isHost ? 'Hôte' : 'Auditeur';

    participantsList.innerHTML = '';
    for (const p of roomState.room.participants || []) {
      const item = document.createElement('div');
      item.className = 'participant-item';
      const nameSpan = document.createElement('span');
      nameSpan.textContent = p.nickname + (p.id === roomState.clientId ? ' (toi)' : '');
      const roleSpan = document.createElement('span');
      roleSpan.textContent = p.isHost ? '👑 Hôte' : '🎧';
      item.appendChild(nameSpan);
      item.appendChild(roleSpan);
      participantsList.appendChild(item);
    }
  } else {
    roomIdle.classList.remove('hidden');
    roomActive.classList.add('hidden');
    roomStatusPill.textContent =
      roomState?.wsStatus === 'connecting' ? 'Connexion...' : 'Hors session';
  }

  if (roomState?.lastError) {
    roomError.textContent = roomState.lastError;
    roomError.classList.remove('hidden');
  } else {
    roomError.classList.add('hidden');
  }
}

async function fetchSnapshot() {
  try {
    const snap = await chrome.runtime.sendMessage({ type: 'GET_STATE_SNAPSHOT' });
    renderSnapshot(snap);
  } catch {
    // Ignore transient wakeup errors
  }
}

enabledToggle.addEventListener('change', async () => {
  await chrome.runtime.sendMessage({
    type: 'UPDATE_SETTINGS',
    settings: { enabled: enabledToggle.checked }
  });
});

openWelcomeBtn.addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('welcome/welcome.html') });
});

createRoomBtn.addEventListener('click', async () => {
  const nickname = nicknameInput.value.trim() || 'Hôte';
  await chrome.runtime.sendMessage({
    type: 'UPDATE_SETTINGS',
    settings: { nickname }
  });
  await chrome.runtime.sendMessage({ type: 'CREATE_ROOM', nickname });
});

joinRoomBtn.addEventListener('click', async () => {
  const code = joinCodeInput.value.trim().toUpperCase();
  if (!code) return;
  const nickname = nicknameInput.value.trim() || 'Auditeur';
  await chrome.runtime.sendMessage({
    type: 'UPDATE_SETTINGS',
    settings: { nickname }
  });
  await chrome.runtime.sendMessage({ type: 'JOIN_ROOM', roomCode: code, nickname });
});

leaveRoomBtn.addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'LEAVE_ROOM' });
});

copyInviteBtn.addEventListener('click', async () => {
  const inviteUrl = currentSnapshot?.uiStatus?.inviteUrl;
  if (!inviteUrl) return;
  await navigator.clipboard.writeText(inviteUrl);
  const oldText = copyInviteBtn.textContent;
  copyInviteBtn.textContent = 'Lien copié !';
  setTimeout(() => {
    copyInviteBtn.textContent = oldText;
  }, 1500);
});

saveSettingsBtn.addEventListener('click', async () => {
  await chrome.runtime.sendMessage({
    type: 'UPDATE_SETTINGS',
    settings: {
      clientId: clientIdInput.value.trim() || '1576362999352922204',
      statusDisplayType: Number(statusDisplaySelect.value),
      showPaused: showPausedCheck.checked,
      bridgeUrl: bridgeUrlInput.value.trim() || 'http://127.0.0.1:28765',
      serverUrl: serverUrlInput.value.trim() || 'ws://127.0.0.1:3789',
      publicRoomBaseUrl: publicBaseInput.value.trim()
    }
  });
  saveFeedback.classList.remove('hidden');
  setTimeout(() => saveFeedback.classList.add('hidden'), 1800);
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'STATE_SNAPSHOT' && msg.snapshot) {
    renderSnapshot(msg.snapshot);
  }
});

fetchSnapshot();
setInterval(renderProgress, 500);
