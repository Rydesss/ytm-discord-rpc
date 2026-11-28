(() => {
  const HOST_NAV_GUARD_MS = 3000;
  let lastNavigationAt = 0;
  let lastAutoJoinKey = '';
  let lastScrapedKey = '';
  let lastTrackIdentity = '';
  let transitionTimers = [];
  let syncRateTimeout = null;
  let autoplayBanner = null;
  let pendingSyncState = null;
  let pillEl = null;
  let pillDotEl = null;
  let pillTextEl = null;
  let latestUiStatus = {
    discordConnected: false,
    bridgeConnected: false,
    roomCode: null,
    isHost: false,
    listenerCount: 0,
    inviteUrl: null
  };

  function getVideoEl() {
    return document.querySelector('video.html5-main-video') || document.querySelector('video');
  }

  function upgradeThumbnailUrl(rawUrl, videoId) {
    if (rawUrl && rawUrl.startsWith('https://')) {
      if (
        rawUrl.includes('lh3.googleusercontent.com') ||
        rawUrl.includes('yt3.googleusercontent.com') ||
        rawUrl.includes('yt3.ggpht.com')
      ) {
        const upgraded = rawUrl.replace(/=w\d+-h\d+[^&?\s]*/i, '=w544-h544-l90-rj');
        if (upgraded.length <= 256) return upgraded;
      }
      if (rawUrl.length <= 256 && !rawUrl.startsWith('data:')) {
        return rawUrl;
      }
    }
    if (videoId) {
      return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
    }
    return '';
  }

  function extractVideoIdFromUrl(urlStr) {
    if (!urlStr) return '';
    try {
      const u = new URL(urlStr, location.origin);
      const v = u.searchParams.get('v');
      if (v) return v;
    } catch {
      // Ignore malformed URL
    }
    const ytImgMatch = String(urlStr).match(/\/vi(?:_webp)?\/([A-Za-z0-9_-]{11})\//);
    return ytImgMatch ? ytImgMatch[1] : '';
  }

  function extractVideoId(rawThumbUrl) {
    const candidates = [
      document.querySelector('a.ytp-title-link')?.getAttribute('href'),
      document.querySelector('ytmusic-player-bar .title a')?.getAttribute('href'),
      document.querySelector('ytmusic-player-queue-item[selected] a')?.getAttribute('href'),
      location.href,
      rawThumbUrl
    ];
    for (const candidate of candidates) {
      const id = extractVideoIdFromUrl(candidate);
      if (id) return id;
    }
    const playerImg = document.querySelector('ytmusic-player #song-image img')?.getAttribute('src');
    return extractVideoIdFromUrl(playerImg);
  }

  function parseByline() {
    const bylineEl = document.querySelector('ytmusic-player-bar .byline');
    const rawText = (bylineEl?.textContent || '').replace(/\s+/g, ' ').trim();
    if (!rawText) {
      const ms = navigator.mediaSession?.metadata;
      return {
        artist: ms?.artist || '',
        album: ms?.album || ''
      };
    }

    const parts = rawText
      .split('•')
      .map((p) => p.trim())
      .filter((p) => p && !/^\d{4}$/.test(p) && !/vues|views|lectures|plays/i.test(p));

    const artist = parts[0] || navigator.mediaSession?.metadata?.artist || '';
    const album = parts[1] || navigator.mediaSession?.metadata?.album || '';
    return { artist, album };
  }

  function parseClockSeconds(text) {
    if (!text) return null;
    const match = String(text).trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$/);
    if (!match) return null;
    const hours = Number(match[1] || 0);
    const mins = Number(match[2] || 0);
    const secs = Number(match[3] || 0);
    return hours * 3600 + mins * 60 + secs;
  }

  function getUiTimeInfo() {
    const timeInfoEl = document.querySelector('ytmusic-player-bar .time-info');
    if (timeInfoEl) {
      const parts = (timeInfoEl.textContent || '').split('/');
      if (parts.length === 2) {
        const uiPos = parseClockSeconds(parts[0]);
        const uiDur = parseClockSeconds(parts[1]);
        if (uiPos !== null && uiDur !== null && uiDur > 0) {
          return { position: uiPos, duration: uiDur };
        }
      }
    }

    const sliderEl = document.querySelector('ytmusic-player-bar #progress-bar');
    if (sliderEl) {
      const maxVal = Number(sliderEl.getAttribute('aria-valuemax') ?? sliderEl.max);
      const nowVal = Number(sliderEl.getAttribute('aria-valuenow') ?? sliderEl.value);
      if (Number.isFinite(maxVal) && maxVal > 0 && Number.isFinite(nowVal) && nowVal >= 0) {
        return { position: nowVal, duration: maxVal };
      }
    }

    return null;
  }

  function getUiIsPlaying(video) {
    if (video && Number.isFinite(video.duration) && video.duration > 0) {
      return !video.paused && !video.ended;
    }
    const playBtn = document.querySelector(
      'ytmusic-player-bar #play-pause-button, ytmusic-player-bar .play-pause-button'
    );
    const label = (
      playBtn?.getAttribute('aria-label') ||
      playBtn?.getAttribute('title') ||
      ''
    ).toLowerCase();
    if (label) {
      return label.includes('pause') || label.includes('suspendre');
    }
    return video ? !video.paused && !video.ended : false;
  }

  function scrapeTrack() {
    const moviePlayer = document.getElementById('movie_player');
    const isAd = Boolean(moviePlayer?.classList.contains('ad-showing'));

    const titleEl = document.querySelector('ytmusic-player-bar .title');
    const title = (titleEl?.textContent || navigator.mediaSession?.metadata?.title || '').trim();
    if (!title) return null;

    const { artist, album } = parseByline();

    const thumbEl = document.querySelector('ytmusic-player-bar .thumbnail-image-wrapper img');
    const rawThumb =
      thumbEl?.getAttribute('src') ||
      navigator.mediaSession?.metadata?.artwork?.[0]?.src ||
      '';

    const videoId = extractVideoId(rawThumb);
    const thumbnail = upgradeThumbnailUrl(rawThumb, videoId);
    const video = getVideoEl();

    const videoDur =
      video && Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    const videoPos =
      video && Number.isFinite(video.currentTime) && video.currentTime >= 0
        ? video.currentTime
        : 0;

    const uiTime = getUiTimeInfo();
    let duration = 0;
    let position = 0;

    if (uiTime && uiTime.duration > 0) {
      if (videoDur > 0 && Math.abs(videoDur - uiTime.duration) <= 3) {
        duration = videoDur;
        position = videoPos;
      } else {
        duration = uiTime.duration;
        position = uiTime.position;
      }
    } else if (videoDur > 0) {
      duration = videoDur;
      position = videoPos;
    }

    if (duration > 0) {
      position = Math.min(duration, Math.max(0, position));
    } else {
      position = Math.max(0, position);
    }

    const isPlaying = getUiIsPlaying(video);

    return {
      title,
      artist,
      album,
      videoId,
      thumbnail,
      isPlaying,
      position,
      duration,
      isAd,
      capturedAt: Date.now()
    };
  }

  function scheduleTransitionRefreshes() {
    for (const timer of transitionTimers) {
      clearTimeout(timer);
    }
    transitionTimers = [
      setTimeout(() => sendTrackUpdate(true), 500),
      setTimeout(() => sendTrackUpdate(true), 1500)
    ];
  }

  function sendTrackUpdate(force = false) {
    const track = scrapeTrack();
    if (!track) return;

    const identity = `${track.videoId}|${track.title}`;
    if (identity !== lastTrackIdentity) {
      lastTrackIdentity = identity;
      force = true;
      scheduleTransitionRefreshes();
    }

    const key = `${track.videoId}|${track.title}|${track.isPlaying}|${Math.round(track.position)}|${Math.round(track.duration)}|${track.isAd}`;
    if (!force && key === lastScrapedKey) return;
    lastScrapedKey = key;

    chrome.runtime.sendMessage({ type: 'TRACK_UPDATE', track }).catch(() => {
      // Service worker may be waking up
    });
  }

  function removeAutoplayBanner() {
    if (autoplayBanner) {
      autoplayBanner.remove();
      autoplayBanner = null;
    }
  }

  function showAutoplayBanner() {
    if (autoplayBanner) return;
    autoplayBanner = document.createElement('button');
    autoplayBanner.type = 'button';
    autoplayBanner.className = 'ytm-rpc-autoplay-banner';
    autoplayBanner.textContent = '🎵 Cliquer ici pour lancer la synchro audio';
    autoplayBanner.addEventListener('click', async () => {
      const video = getVideoEl();
      if (video) {
        try {
          await video.play();
          removeAutoplayBanner();
          if (pendingSyncState) {
            applySyncState(pendingSyncState);
          }
        } catch {
          // Wait for user click inside player
        }
      }
    });
    document.body.appendChild(autoplayBanner);
  }

  function computeTargetPosition(sync) {
    const basePos = Number(sync.position) || 0;
    if (!sync.isPlaying) return basePos;
    const serverNow = Date.now() + (Number(sync.clockOffsetMs) || 0);
    const elapsedSec = Math.max(0, (serverNow - (Number(sync.updatedAt) || serverNow)) / 1000);
    return basePos + elapsedSec;
  }

  function applySyncState(sync) {
    if (!sync || !sync.videoId) return;
    pendingSyncState = sync;

    const currentTrack = scrapeTrack();
    const currentVideoId = currentTrack?.videoId || extractVideoIdFromUrl(location.href);

    if (currentVideoId !== sync.videoId) {
      if (Date.now() - lastNavigationAt > HOST_NAV_GUARD_MS) {
        lastNavigationAt = Date.now();
        location.href = `https://music.youtube.com/watch?v=${encodeURIComponent(sync.videoId)}`;
      }
      return;
    }

    const video = getVideoEl();
    if (!video) return;

    const targetPos = computeTargetPosition(sync);
    const drift = targetPos - (video.currentTime || 0);

    if (sync.isPlaying) {
      if (video.paused) {
        video.play().then(removeAutoplayBanner).catch(() => {
          showAutoplayBanner();
        });
      } else {
        removeAutoplayBanner();
      }
    } else if (!video.paused) {
      video.pause();
    }

    if (Math.abs(drift) > 1.8) {
      if (syncRateTimeout) {
        clearTimeout(syncRateTimeout);
        syncRateTimeout = null;
      }
      video.playbackRate = 1.0;
      video.currentTime = Math.max(0, targetPos);
    } else if (sync.isPlaying && Math.abs(drift) > 0.35) {
      video.playbackRate = drift > 0 ? 1.04 : 0.96;
      if (syncRateTimeout) clearTimeout(syncRateTimeout);
      syncRateTimeout = setTimeout(() => {
        const v = getVideoEl();
        if (v) v.playbackRate = 1.0;
      }, 2200);
    } else if (video.playbackRate !== 1.0) {
      video.playbackRate = 1.0;
    }
  }

  function ensurePlayerPill() {
    if (pillEl && document.contains(pillEl)) return;
    const rightControls = document.querySelector('ytmusic-player-bar .right-controls-buttons');
    if (!rightControls) return;

    pillEl = document.createElement('button');
    pillEl.type = 'button';
    pillEl.className = 'ytm-rpc-pill disconnected';
    pillEl.title = 'Statut Discord Rich Presence & Listen Together';

    pillDotEl = document.createElement('span');
    pillDotEl.className = 'ytm-rpc-dot';

    pillTextEl = document.createElement('span');
    pillTextEl.textContent = 'RPC';

    pillEl.appendChild(pillDotEl);
    pillEl.appendChild(pillTextEl);

    pillEl.addEventListener('click', async () => {
      if (latestUiStatus.inviteUrl) {
        try {
          await navigator.clipboard.writeText(latestUiStatus.inviteUrl);
          const previous = pillTextEl.textContent;
          pillTextEl.textContent = 'Lien copié !';
          setTimeout(() => {
            if (pillTextEl) pillTextEl.textContent = previous;
          }, 1600);
        } catch {
          // Clipboard restricted
        }
      }
    });

    rightControls.prepend(pillEl);
    renderPill();
  }

  function renderPill() {
    ensurePlayerPill();
    if (!pillEl || !pillDotEl || !pillTextEl) return;

    pillEl.classList.remove('disconnected', 'in-room');
    pillDotEl.classList.remove('online', 'pending');

    if (latestUiStatus.roomCode) {
      pillEl.classList.add('in-room');
      pillDotEl.classList.add('online');
      const role = latestUiStatus.isHost ? 'Hôte' : 'Écoute';
      pillTextEl.textContent = `${role} · ${latestUiStatus.roomCode} (${latestUiStatus.listenerCount})`;
      pillEl.title = 'Cliquer pour copier le lien Listen Together';
    } else if (latestUiStatus.discordConnected) {
      pillDotEl.classList.add('online');
      pillTextEl.textContent = 'Discord RPC';
      pillEl.title = 'Connecté à Discord Rich Presence';
    } else if (latestUiStatus.bridgeConnected) {
      pillDotEl.classList.add('pending');
      pillTextEl.textContent = 'Discord en attente';
      pillEl.title = 'Pont local actif — ouvrez Discord Desktop';
    } else {
      pillEl.classList.add('disconnected');
      pillTextEl.textContent = 'Bridge off';
      pillEl.title = 'Lancez bridge/start-bridge.bat pour activer Discord RPC';
    }
  }

  function checkInviteQueryParams() {
    const params = new URLSearchParams(location.search);
    const roomCode = (params.get('ytm_room') || '').trim().toUpperCase();
    if (!roomCode) return;

    const serverUrl = (params.get('ytm_server') || '').trim();
    const key = `${roomCode}|${serverUrl}`;
    if (key === lastAutoJoinKey) return;
    lastAutoJoinKey = key;

    chrome.runtime
      .sendMessage({
        type: 'JOIN_ROOM_FROM_LINK',
        roomCode,
        serverUrl: serverUrl || undefined
      })
      .catch(() => {});
  }

  function attachVideoListeners() {
    const video = getVideoEl();
    if (!video || video.dataset.ytmRpcBound === '1') return;
    video.dataset.ytmRpcBound = '1';

    for (const evt of ['play', 'pause', 'seeked', 'loadedmetadata']) {
      video.addEventListener(evt, () => sendTrackUpdate(true));
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== 'object') return false;

    if (msg.type === 'APPLY_SYNC') {
      applySyncState(msg.sync);
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'STATUS_UPDATE') {
      latestUiStatus = { ...latestUiStatus, ...(msg.status || {}) };
      renderPill();
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'REQUEST_TRACK') {
      sendResponse({ ok: true, track: scrapeTrack() });
      return false;
    }

    return false;
  });

  window.addEventListener('yt-navigate-finish', () => {
    checkInviteQueryParams();
    attachVideoListeners();
    sendTrackUpdate(true);
  });

  checkInviteQueryParams();
  attachVideoListeners();
  ensurePlayerPill();
  sendTrackUpdate(true);

  chrome.runtime
    .sendMessage({ type: 'GET_STATE_SNAPSHOT' })
    .then((snap) => {
      if (snap?.uiStatus) {
        latestUiStatus = { ...latestUiStatus, ...snap.uiStatus };
        renderPill();
      }
    })
    .catch(() => {});

  setInterval(() => {
    attachVideoListeners();
    ensurePlayerPill();
    sendTrackUpdate(false);
  }, 1000);
})();
