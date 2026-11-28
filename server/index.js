import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3789;
const HOST = process.env.HOST || '0.0.0.0';
const ROOM_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const EMPTY_ROOM_TTL_MS = 2 * 60 * 1000;

const rooms = new Map();
const roomHtmlPath = path.join(__dirname, 'public', 'room.html');

function generateRoomCode() {
  for (let attempt = 0; attempt < 20; attempt++) {
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += ROOM_CHARS[Math.floor(Math.random() * ROOM_CHARS.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

function sanitizeNickname(name, fallback = 'Auditeur') {
  const cleaned = String(name || '').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 32) : fallback;
}

function sanitizeRoomCode(code) {
  return String(code || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 10);
}

function sanitizeState(rawState) {
  if (!rawState || typeof rawState !== 'object') return null;
  const videoId = String(rawState.videoId || '').trim().slice(0, 32);
  if (!videoId) return null;

  return {
    videoId,
    title: String(rawState.title || 'Titre inconnu').slice(0, 140),
    artist: String(rawState.artist || '').slice(0, 140),
    album: String(rawState.album || '').slice(0, 140),
    thumbnail: String(rawState.thumbnail || '').slice(0, 300),
    isPlaying: Boolean(rawState.isPlaying),
    position: Math.max(0, Number(rawState.position) || 0),
    duration: Math.max(0, Number(rawState.duration) || 0),
    updatedAt: Date.now()
  };
}

function serializeRoom(room) {
  const participants = [];
  for (const client of room.clients.values()) {
    participants.push({
      id: client.id,
      nickname: client.nickname,
      isHost: client.id === room.hostId
    });
  }
  const host = room.clients.get(room.hostId);
  return {
    code: room.code,
    hostId: room.hostId,
    hostName: host ? host.nickname : 'Hôte',
    listenerCount: participants.length,
    participants,
    state: room.state
  };
}

function sendWs(ws, payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastRoom(room, payload, excludeId = null) {
  const encoded = JSON.stringify(payload);
  for (const client of room.clients.values()) {
    if (excludeId && client.id === excludeId) continue;
    if (client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(encoded);
    }
  }
}

function leaveCurrentRoom(clientInfo) {
  const code = clientInfo.roomCode;
  if (!code) return;
  clientInfo.roomCode = null;

  const room = rooms.get(code);
  if (!room) return;

  room.clients.delete(clientInfo.id);

  if (room.clients.size === 0) {
    room.emptyTimer = setTimeout(() => {
      if (room.clients.size === 0) {
        rooms.delete(room.code);
      }
    }, EMPTY_ROOM_TTL_MS);
    return;
  }

  if (room.hostId === clientInfo.id) {
    const nextHost = room.clients.values().next().value;
    if (nextHost) {
      room.hostId = nextHost.id;
    }
  }

  broadcastRoom(room, {
    type: 'room_update',
    room: serializeRoom(room)
  });
}

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*'
  });
  res.end(body);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    });
    res.end();
    return;
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    sendJson(res, 200, {
      ok: true,
      rooms: rooms.size,
      uptimeSec: Math.floor(process.uptime())
    });
    return;
  }

  const apiRoomMatch = url.pathname.match(/^\/api\/room\/([A-Za-z0-9]+)$/);
  if (req.method === 'GET' && apiRoomMatch) {
    const code = sanitizeRoomCode(apiRoomMatch[1]);
    const room = rooms.get(code);
    if (!room) {
      sendJson(res, 404, { ok: false, error: 'Room not found' });
      return;
    }
    sendJson(res, 200, { ok: true, room: serializeRoom(room) });
    return;
  }

  const pageRoomMatch = url.pathname.match(/^\/room\/([A-Za-z0-9]+)\/?$/);
  if (req.method === 'GET' && (pageRoomMatch || url.pathname === '/')) {
    fs.readFile(roomHtmlPath, 'utf8', (err, html) => {
      if (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Erreur interne: room.html introuvable.');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    return;
  }

  sendJson(res, 404, { ok: false, error: 'Not found' });
});

const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
  const clientInfo = {
    id: crypto.randomUUID(),
    nickname: 'Auditeur',
    roomCode: null,
    ws,
    isAlive: true
  };

  ws.on('pong', () => {
    clientInfo.isAlive = true;
  });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString('utf8'));
    } catch {
      sendWs(ws, { type: 'error', error: 'Invalid JSON' });
      return;
    }

    if (!msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case 'ping': {
        sendWs(ws, {
          type: 'pong',
          clientTime: Number(msg.clientTime) || Date.now(),
          serverTime: Date.now()
        });
        break;
      }

      case 'create_room': {
        leaveCurrentRoom(clientInfo);
        clientInfo.nickname = sanitizeNickname(msg.nickname, 'Hôte');
        const code = generateRoomCode();
        const room = {
          code,
          hostId: clientInfo.id,
          clients: new Map([[clientInfo.id, clientInfo]]),
          state: sanitizeState(msg.state),
          emptyTimer: null
        };
        rooms.set(code, room);
        clientInfo.roomCode = code;

        sendWs(ws, {
          type: 'room_joined',
          clientId: clientInfo.id,
          room: serializeRoom(room)
        });
        break;
      }

      case 'join_room': {
        const code = sanitizeRoomCode(msg.roomCode);
        if (!code) {
          sendWs(ws, { type: 'error', error: 'Code de session invalide' });
          return;
        }
        const room = rooms.get(code);
        if (!room) {
          sendWs(ws, { type: 'error', error: `Session ${code} introuvable ou expirée` });
          return;
        }

        leaveCurrentRoom(clientInfo);
        if (room.emptyTimer) {
          clearTimeout(room.emptyTimer);
          room.emptyTimer = null;
        }

        clientInfo.nickname = sanitizeNickname(msg.nickname, 'Auditeur');
        clientInfo.roomCode = code;
        room.clients.set(clientInfo.id, clientInfo);

        sendWs(ws, {
          type: 'room_joined',
          clientId: clientInfo.id,
          room: serializeRoom(room)
        });

        broadcastRoom(
          room,
          {
            type: 'room_update',
            room: serializeRoom(room)
          },
          clientInfo.id
        );
        break;
      }

      case 'leave_room': {
        leaveCurrentRoom(clientInfo);
        sendWs(ws, { type: 'room_left' });
        break;
      }

      case 'sync_state': {
        if (!clientInfo.roomCode) return;
        const room = rooms.get(clientInfo.roomCode);
        if (!room || room.hostId !== clientInfo.id) return;

        const nextState = sanitizeState(msg.state);
        if (!nextState) return;
        room.state = nextState;

        broadcastRoom(
          room,
          {
            type: 'state_update',
            roomCode: room.code,
            state: room.state
          },
          clientInfo.id
        );
        break;
      }

      case 'transfer_host': {
        if (!clientInfo.roomCode) return;
        const room = rooms.get(clientInfo.roomCode);
        if (!room || room.hostId !== clientInfo.id) return;

        const targetId = String(msg.targetId || '');
        if (!room.clients.has(targetId)) {
          sendWs(ws, { type: 'error', error: 'Participant introuvable' });
          return;
        }

        room.hostId = targetId;
        broadcastRoom(room, {
          type: 'room_update',
          room: serializeRoom(room)
        });
        break;
      }

      default:
        break;
    }
  });

  ws.on('close', () => {
    leaveCurrentRoom(clientInfo);
  });
});

const keepaliveInterval = setInterval(() => {
  for (const client of wss.clients) {
    if (client.readyState !== WebSocket.OPEN) continue;
    client.ping();
  }
}, 30000);

wss.on('close', () => {
  clearInterval(keepaliveInterval);
});

server.listen(PORT, HOST, () => {
  console.log('=======================================================');
  console.log('  YTM Listen Together Server');
  console.log(`  HTTP & WebSocket (/ws) sur http://${HOST}:${PORT}`);
  console.log('=======================================================');
});
