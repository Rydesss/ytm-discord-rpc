const stepBridge = document.getElementById('step-bridge');
const bridgeTitle = document.getElementById('bridge-title');
const bridgeDesc = document.getElementById('bridge-desc');
const downloadBox = document.getElementById('download-box');
const discordWaitBox = document.getElementById('discord-wait-box');
const readyBox = document.getElementById('ready-box');
const readyUser = document.getElementById('ready-user');
const liveDot = document.getElementById('live-dot');

function applyStatus(status) {
  stepBridge.classList.remove('done');
  liveDot.classList.remove('live');
  downloadBox.classList.add('hidden');
  discordWaitBox.classList.add('hidden');
  readyBox.classList.add('hidden');

  if (status?.discordConnected) {
    stepBridge.classList.add('done');
    liveDot.classList.add('live');
    const name =
      status.discordUser?.global_name ||
      status.discordUser?.username ||
      'Connecté';
    bridgeTitle.textContent = 'Pont Windows actif et connecté à Discord ✅';
    bridgeDesc.textContent =
      'Tout est configuré ! Il ne reste plus qu’à lancer une musique sur YouTube Music.';
    readyUser.textContent = `✅ Connecté à Discord (${name})`;
    readyBox.classList.remove('hidden');
  } else if (status?.bridgeConnected) {
    liveDot.classList.add('live');
    bridgeTitle.textContent = 'Pont Windows installé — En attente de Discord';
    bridgeDesc.textContent =
      'Le pont tourne bien en arrière-plan. Ouvre simplement l’application Discord sur ton PC.';
    discordWaitBox.classList.remove('hidden');
  } else {
    bridgeTitle.textContent = 'Installer le pont Windows vers Discord';
    bridgeDesc.textContent =
      'Par sécurité, les navigateurs bloquent l’accès direct à Discord. Ce petit programme fait le lien silencieusement en arrière-plan (aucun Node.js requis).';
    downloadBox.classList.remove('hidden');
  }
}

async function pollStatus() {
  try {
    const snap = await chrome.runtime.sendMessage({ type: 'GET_STATE_SNAPSHOT' });
    if (snap?.bridgeStatus) {
      applyStatus(snap.bridgeStatus);
      return;
    }
  } catch {
    // Fallback to direct localhost check
  }

  try {
    const res = await fetch('http://127.0.0.1:28765/status');
    const data = await res.json();
    applyStatus({
      bridgeConnected: Boolean(data.ok),
      discordConnected: Boolean(data.discordConnected),
      discordUser: data.discordUser || null
    });
  } catch {
    applyStatus({ bridgeConnected: false, discordConnected: false });
  }
}

pollStatus();
setInterval(pollStatus, 2000);
