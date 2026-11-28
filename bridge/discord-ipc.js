import { EventEmitter } from 'node:events';
import net from 'node:net';
import crypto from 'node:crypto';
import path from 'node:path';

const OP_HANDSHAKE = 0;
const OP_FRAME = 1;
const OP_CLOSE = 2;
const OP_PING = 3;
const OP_PONG = 4;

/**
 * Resolves candidate Discord IPC socket/pipe paths for the current OS.
 */
function getIpcPaths() {
  const paths = [];
  if (process.platform === 'win32') {
    for (let i = 0; i < 10; i++) {
      paths.push(`\\\\.\\pipe\\discord-ipc-${i}`);
    }
    return paths;
  }

  const baseDir =
    process.env.XDG_RUNTIME_DIR ||
    process.env.TMPDIR ||
    process.env.TMP ||
    process.env.TEMP ||
    '/tmp';

  const subDirs = [
    '',
    'app/com.discordapp.Discord',
    'snap.discord',
    'snap.discord-canary'
  ];

  for (const sub of subDirs) {
    const dir = sub ? path.join(baseDir, sub) : baseDir;
    for (let i = 0; i < 10; i++) {
      paths.push(path.join(dir, `discord-ipc-${i}`));
    }
  }
  return paths;
}

/**
 * Encodes a Discord IPC frame: 4-byte LE opcode + 4-byte LE byteLength + UTF-8 JSON.
 */
function encodeFrame(opcode, payload) {
  const json = JSON.stringify(payload);
  const body = Buffer.from(json, 'utf8');
  const header = Buffer.allocUnsafe(8);
  header.writeUInt32LE(opcode, 0);
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
}

/**
 * Lightweight zero-dependency Discord Desktop IPC client.
 */
export class DiscordIPCClient extends EventEmitter {
  constructor(clientId) {
    super();
    this.clientId = clientId || '';
    this.socket = null;
    this.connected = false;
    this.ready = false;
    this.connecting = false;
    this.destroyed = false;
    this.user = null;
    this.readBuffer = Buffer.alloc(0);
    this.pendingNonces = new Map();
    this.reconnectTimer = null;
    this.lastActivity = null;
  }

  /**
   * Starts connecting to Discord Desktop IPC with automatic retry.
   */
  start() {
    this.destroyed = false;
    if (!this.clientId) return;
    if (!this.connected && !this.connecting) {
      this._connect();
    }
  }

  /**
   * Updates the Discord Application Client ID and reconnects if changed.
   */
  async setClientId(nextClientId) {
    const normalized = String(nextClientId || '').trim();
    if (!normalized || normalized === this.clientId) {
      if (!this.connected && !this.connecting && !this.destroyed) {
        this.start();
      }
      return;
    }
    this.clientId = normalized;
    this._teardownSocket();
    if (!this.destroyed) {
      await this._connect();
    }
  }

  /**
   * Gracefully closes the IPC connection and stops reconnecting.
   */
  destroy() {
    this.destroyed = true;
    this.lastActivity = null;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this._teardownSocket();
  }

  _scheduleReconnect() {
    if (this.destroyed || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.destroyed && !this.connected && !this.connecting) {
        this._connect();
      }
    }, 3000);
  }

  _teardownSocket() {
    this.ready = false;
    this.connected = false;
    this.connecting = false;
    this.user = null;
    this.readBuffer = Buffer.alloc(0);

    for (const [nonce, pending] of this.pendingNonces.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Discord IPC connection closed'));
      this.pendingNonces.delete(nonce);
    }

    if (this.socket) {
      try {
        this.socket.removeAllListeners();
        this.socket.destroy();
      } catch {
        // Ignore socket cleanup errors
      }
      this.socket = null;
    }
  }

  async _connect() {
    if (this.destroyed || this.connecting || this.connected || !this.clientId) {
      return;
    }
    this.connecting = true;

    const candidates = getIpcPaths();
    let socket = null;

    for (const ipcPath of candidates) {
      try {
        socket = await this._tryOpenSocket(ipcPath);
        break;
      } catch {
        // Try next candidate pipe
      }
    }

    if (!socket) {
      this.connecting = false;
      this.emit('disconnected', new Error('Discord Desktop IPC pipe not found'));
      this._scheduleReconnect();
      return;
    }

    this.socket = socket;
    this.connected = true;
    this.connecting = false;
    this.readBuffer = Buffer.alloc(0);

    socket.on('data', (chunk) => this._handleData(chunk));
    socket.on('error', (err) => {
      this.emit('error', err);
    });
    socket.on('close', () => {
      const wasReady = this.ready;
      this._teardownSocket();
      if (wasReady) {
        this.emit('disconnected');
      }
      this._scheduleReconnect();
    });

    try {
      this._sendRaw(OP_HANDSHAKE, {
        v: 1,
        client_id: this.clientId
      });
    } catch (err) {
      this._teardownSocket();
      this.emit('error', err);
      this._scheduleReconnect();
    }
  }

  _tryOpenSocket(ipcPath) {
    return new Promise((resolve, reject) => {
      const sock = net.createConnection(ipcPath);
      const onError = (err) => {
        sock.removeListener('connect', onConnect);
        try {
          sock.destroy();
        } catch {
          // Ignore
        }
        reject(err);
      };
      const onConnect = () => {
        sock.removeListener('error', onError);
        resolve(sock);
      };
      sock.once('error', onError);
      sock.once('connect', onConnect);
    });
  }

  _sendRaw(opcode, payload) {
    if (!this.socket || this.socket.destroyed) {
      throw new Error('Discord IPC socket is not connected');
    }
    const frame = encodeFrame(opcode, payload);
    this.socket.write(frame);
  }

  _handleData(chunk) {
    this.readBuffer = Buffer.concat([this.readBuffer, chunk]);

    while (this.readBuffer.length >= 8) {
      const opcode = this.readBuffer.readUInt32LE(0);
      const length = this.readBuffer.readUInt32LE(4);

      if (length > 1024 * 1024) {
        this._teardownSocket();
        this._scheduleReconnect();
        return;
      }

      if (this.readBuffer.length < 8 + length) {
        break;
      }

      const bodyBuf = this.readBuffer.subarray(8, 8 + length);
      this.readBuffer = this.readBuffer.subarray(8 + length);

      let payload = null;
      try {
        payload = JSON.parse(bodyBuf.toString('utf8'));
      } catch {
        continue;
      }

      this._handleFrame(opcode, payload);
    }
  }

  _handleFrame(opcode, payload) {
    if (opcode === OP_PING) {
      try {
        this._sendRaw(OP_PONG, payload ?? {});
      } catch {
        // Ignore pong errors
      }
      return;
    }

    if (opcode === OP_CLOSE) {
      const reason = payload?.message || 'Discord closed IPC connection';
      this._teardownSocket();
      this.emit('disconnected', new Error(reason));
      this._scheduleReconnect();
      return;
    }

    if (opcode !== OP_FRAME || !payload) {
      return;
    }

    if (payload.cmd === 'DISPATCH' && payload.evt === 'READY') {
      this.ready = true;
      this.user = payload.data?.user || null;
      this.emit('ready', this.user);

      if (this.lastActivity) {
        this.setActivity(this.lastActivity).catch((err) => {
          this.emit('error', err);
        });
      }
      return;
    }

    if (payload.nonce && this.pendingNonces.has(payload.nonce)) {
      const pending = this.pendingNonces.get(payload.nonce);
      this.pendingNonces.delete(payload.nonce);
      clearTimeout(pending.timer);

      if (payload.evt === 'ERROR') {
        const code = payload.data?.code ?? 'UNKNOWN';
        const msg = payload.data?.message ?? 'Discord IPC error';
        pending.reject(new Error(`Discord RPC error (${code}): ${msg}`));
      } else {
        pending.resolve(payload.data ?? null);
      }
      return;
    }

    if (payload.evt === 'ERROR') {
      const code = payload.data?.code ?? 'UNKNOWN';
      const msg = payload.data?.message ?? 'Discord IPC error';
      this.emit('error', new Error(`Discord RPC error (${code}): ${msg}`));
    }
  }

  _sendCommand(cmd, args) {
    if (!this.ready || !this.socket || this.socket.destroyed) {
      return Promise.reject(new Error('Discord Desktop is not connected'));
    }

    const nonce = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingNonces.delete(nonce);
        reject(new Error(`Discord IPC timeout for command ${cmd}`));
      }, 5000);

      this.pendingNonces.set(nonce, { resolve, reject, timer });

      try {
        this._sendRaw(OP_FRAME, { cmd, args, nonce });
      } catch (err) {
        clearTimeout(timer);
        this.pendingNonces.delete(nonce);
        reject(err);
      }
    });
  }

  /**
   * Sends SET_ACTIVITY to Discord Desktop.
   */
  async setActivity(activity) {
    this.lastActivity = activity;
    if (!this.ready) {
      return { queued: true, discordConnected: false };
    }
    return this._sendCommand('SET_ACTIVITY', {
      pid: process.pid,
      activity
    });
  }

  /**
   * Clears the current Rich Presence activity on Discord Desktop.
   */
  async clearActivity() {
    this.lastActivity = null;
    if (!this.ready) {
      return { cleared: true, discordConnected: false };
    }
    return this._sendCommand('SET_ACTIVITY', {
      pid: process.pid,
      activity: null
    });
  }
}
