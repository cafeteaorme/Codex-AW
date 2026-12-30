import { EventEmitter } from 'node:events';
import { spawn, execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { getConfig, isBtwThreadId, recordBtwThreadId } from './config.mjs';
import { notifyCodexEvent } from './notify.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PKG_VERSION = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'));
    return String(pkg?.version || '1.0.0');
  } catch {
    return '1.0.0';
  }
})();

const CLIENT_INFO = {
  name: 'codex-lan',
  title: 'Codex AW',
  version: PKG_VERSION,
};

const DEFAULT_RPC_TIMEOUT_MS = 45_000;
const HANDSHAKE_TIMEOUT_MS = 10_000;
const MAX_STDOUT_BUF_CHARS = 128 * 1024 * 1024;
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const WS_MAX_HANDSHAKE_HEADER_BYTES = 64 * 1024;
const DEFAULT_WS_MAX_FRAME_BYTES = 8 * 1024 * 1024;
const MODELS_CACHE_TTL_MS = 5 * 60 * 1000;
const WATCHDOG_INTERVAL_MS = 25_000;
const MAINTENANCE_INTERVAL_MS = 60_000;
const CLI_VERSION_CACHE_TTL_MS = 60_000;
const DEFAULT_MAX_LOADED_THREADS = 16;
const DEFAULT_IDLE_THREAD_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MANAGED_RSS_LIMIT_MB = 1536;
const SELF_HEAL_COOLDOWN_MS = 5 * 60 * 1000;
const MAX_MODEL_LIST_PAGES = 10;

export function parseSemverFromString(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const m = s.match(/\b(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\b/);
  return m ? m[1] : '';
}

export function isMethodNotSupportedError(err) {
  if (Number(err?.code) === -32601) return true;
  const msg = String(err?.message || err || '').toLowerCase();
  return /method not found|unknown method|unsupported method|not implemented/.test(msg);
}

export function isUnsupportedParamError(err, paramName = '') {
  const msg = String(err?.message || err || '').toLowerCase();
  const field = String(paramName || '').toLowerCase();
  if (field && msg.includes(field)) return true;
  if (Number(err?.code) === -32602 && /unknown field|unexpected|invalid params|missing|deserialize/.test(msg)) {
    return true;
  }
  return /unknown field|unrecognized field/.test(msg);
}

export function isActiveWriterConflictError(err) {
  const msg = String(err?.message || err || '').toLowerCase();
  return msg.includes('already has an active writer') || msg.includes('thread writer lock');
}

export function normalizeServiceTierForWire(tier) {
  const s = String(tier || '').trim();
  if (!s || s === 'default' || s === 'standard') return undefined;
  return s;
}

export function resolveEffectiveServiceTier({ bodyServiceTier, annotationServiceTier, defaultServiceTier } = {}) {
  if (typeof bodyServiceTier === 'string') {
    const trimmed = bodyServiceTier.trim();
    return trimmed || 'default';
  }
  if (typeof annotationServiceTier === 'string') {
    const trimmed = annotationServiceTier.trim();
    return trimmed || 'default';
  }
  return String(defaultServiceTier || '').trim();
}

export function normalizeModelCatalog(rawList) {
  const arr = Array.isArray(rawList) ? rawList : [];
  const seen = new Set();
  const out = [];
  for (const raw of arr) {
    if (!raw || typeof raw !== 'object') continue;
    const id = String(raw.id || raw.model || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const rawEfforts = Array.isArray(raw.supportedReasoningEfforts) ? raw.supportedReasoningEfforts : [];
    const seenEfforts = new Set();
    const supportedReasoningEfforts = [];
    for (const item of rawEfforts) {
      const effortId = typeof item === 'string'
        ? item.trim()
        : String(item?.reasoningEffort || item?.effort || item?.id || '').trim();
      if (!effortId || seenEfforts.has(effortId)) continue;
      seenEfforts.add(effortId);
      supportedReasoningEfforts.push({
        reasoningEffort: effortId,
        description: typeof item === 'object' && typeof item?.description === 'string' ? item.description : '',
      });
    }

    const rawTiers = Array.isArray(raw.serviceTiers) ? raw.serviceTiers : [];
    const seenTiers = new Set();
    const serviceTiers = [];
    for (const t of rawTiers) {
      if (!t || typeof t !== 'object') continue;
      const tid = String(t.id || t.tier || '').trim();
      if (!tid || seenTiers.has(tid)) continue;
      seenTiers.add(tid);
      serviceTiers.push({
        id: tid,
        name: String(t.name || tid).trim(),
        description: String(t.description || '').trim(),
      });
    }
    if (serviceTiers.length === 0 && Array.isArray(raw.additionalSpeedTiers)) {
      for (const st of raw.additionalSpeedTiers) {
        const s = String(st || '').trim().toLowerCase();
        if (!s) continue;
        const tid = s === 'fast' ? 'priority' : s;
        if (seenTiers.has(tid)) continue;
        seenTiers.add(tid);
        serviceTiers.push({
          id: tid,
          name: s === 'fast' ? 'Fast' : String(st),
          description: s === 'fast' ? '高速优先通道' : '',
        });
      }
    }

    out.push({
      ...raw,
      id,
      model: String(raw.model || id).trim(),
      displayName: String(raw.displayName || raw.name || id).trim(),
      description: String(raw.description || '').trim(),
      hidden: Boolean(raw.hidden),
      isDefault: Boolean(raw.isDefault),
      defaultReasoningEffort: typeof raw.defaultReasoningEffort === 'string' ? raw.defaultReasoningEffort.trim() : '',
      supportedReasoningEfforts,
      serviceTiers,
      defaultServiceTier: typeof raw.defaultServiceTier === 'string' && raw.defaultServiceTier.trim()
        ? raw.defaultServiceTier.trim()
        : null,
      inputModalities: Array.isArray(raw.inputModalities) ? raw.inputModalities : ['text', 'image'],
      upgrade: raw.upgrade || null,
      upgradeInfo: raw.upgradeInfo || null,
      availabilityNux: raw.availabilityNux || null,
      multiAgentVersion: raw.multiAgentVersion || null,
    });
  }
  return out;
}

export function normalizeRateLimitsPayload(rawRes) {
  if (!rawRes || typeof rawRes !== 'object') return null;
  const primarySnapshot = rawRes.rateLimits && typeof rawRes.rateLimits === 'object'
    ? rawRes.rateLimits
    : (rawRes.primary || rawRes.secondary || rawRes.windows || rawRes.credits ? rawRes : null);
  const byLimitId = rawRes.rateLimitsByLimitId && typeof rawRes.rateLimitsByLimitId === 'object'
    ? rawRes.rateLimitsByLimitId
    : null;
  return {
    rateLimits: primarySnapshot,
    rateLimitsByLimitId: byLimitId,
    ordinaryUsageAllowed: typeof rawRes.ordinaryUsageAllowed === 'boolean' ? rawRes.ordinaryUsageAllowed : null,
    accountId: typeof rawRes.accountId === 'string' ? rawRes.accountId : null,
    rateLimitResetCredits: rawRes.rateLimitResetCredits || null,
    updatedAt: new Date().toISOString(),
  };
}

export function resolveCodexBin() {
  if (process.env.CODEX_BIN && fs.existsSync(process.env.CODEX_BIN)) {
    return process.env.CODEX_BIN;
  }
  const candidates = [
    path.join(os.homedir(), '.local', 'bin', 'codex'),
    '/opt/homebrew/bin/codex',
    '/usr/local/bin/codex',
    '/usr/bin/codex',
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return 'codex';
}

export function getDaemonSocketPath() {
  if (process.env.CODEX_APP_SERVER_SOCK) {
    return path.resolve(process.env.CODEX_APP_SERVER_SOCK);
  }
  const codexHome = process.env.CODEX_HOME
    ? path.resolve(process.env.CODEX_HOME)
    : path.join(os.homedir(), '.codex');
  return path.join(codexHome, 'app-server-control', 'app-server-control.sock');
}

export function readDaemonPid(sockPath = getDaemonSocketPath()) {
  try {
    const pidFile = path.join(path.dirname(sockPath), 'daemon.pid');
    if (!fs.existsSync(pidFile)) return null;
    const raw = fs.readFileSync(pidFile, 'utf8').trim();
    const pid = Number.parseInt(raw, 10);
    if (!Number.isInteger(pid) || pid <= 0) return null;
    try {
      process.kill(pid, 0);
      return pid;
    } catch (err) {
      return err?.code === 'EPERM' ? pid : null;
    }
  } catch {
    return null;
  }
}

/**
 * Lightweight zero-dependency RFC 6455 WebSocket client over Unix Domain Socket.
 * Used to connect directly to `codex app-server daemon` (`--listen unix://`).
 */
export class UnixWebSocketClient extends EventEmitter {
  constructor(sockPath, options = {}) {
    super();
    this.sockPath = String(sockPath || '');
    this.resolvedPath = this.sockPath;
    this.maxMessageBytes = Math.max(1024, Number(options.maxMessageBytes || MAX_STDOUT_BUF_CHARS));
    this.maxFrameBytes = Math.max(64, Number(options.maxFrameBytes || DEFAULT_WS_MAX_FRAME_BYTES));
    this.handshakeTimeoutMs = Math.max(500, Number(options.handshakeTimeoutMs || HANDSHAKE_TIMEOUT_MS));
    this.socket = null;
    this.connected = false;
    this.closing = false;
    this._closedEmitted = false;
    this.responseHeaders = {};
    this._recvBuf = Buffer.alloc(0);
    this._fragOpcode = null;
    this._fragChunks = [];
    this._fragBytes = 0;
    this._droppingOversizedMsg = false;
  }

  connect() {
    if (this.socket) {
      return Promise.reject(new Error('UnixWebSocketClient 已处于连接或已使用状态'));
    }
    try {
      this.resolvedPath = fs.realpathSync(this.sockPath);
    } catch {
      this.resolvedPath = this.sockPath;
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      let handshakeDone = false;
      let handshakeBuf = Buffer.alloc(0);
      const secKey = crypto.randomBytes(16).toString('base64');
      const expectedAccept = crypto.createHash('sha1').update(`${secKey}${WS_GUID}`).digest('base64');

      const socket = net.createConnection({ path: this.resolvedPath });
      this.socket = socket;

      const failHandshake = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { socket.destroy(); } catch {}
        if (this.socket === socket) this.socket = null;
        this.connected = false;
        reject(err instanceof Error ? err : new Error(String(err)));
      };

      const timer = setTimeout(() => {
        failHandshake(new Error(`Unix WebSocket 握手超时 (${this.handshakeTimeoutMs}ms)`));
      }, this.handshakeTimeoutMs);
      if (typeof timer.unref === 'function') timer.unref();

      socket.once('connect', () => {
        const reqLines = [
          'GET / HTTP/1.1',
          'Host: localhost',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${secKey}`,
          'Sec-WebSocket-Version: 13',
          '',
          '',
        ].join('\r\n');
        try {
          socket.write(reqLines, 'ascii');
        } catch (err) {
          failHandshake(err);
        }
      });

      socket.on('data', (chunk) => {
        const bufChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (!handshakeDone) {
          handshakeBuf = handshakeBuf.length > 0 ? Buffer.concat([handshakeBuf, bufChunk]) : bufChunk;
          const headerEndIdx = handshakeBuf.indexOf('\r\n\r\n');
          if (headerEndIdx === -1) {
            if (handshakeBuf.length > WS_MAX_HANDSHAKE_HEADER_BYTES) {
              failHandshake(new Error('Unix WebSocket 握手响应头过大'));
            }
            return;
          }

          const headerStr = handshakeBuf.subarray(0, headerEndIdx).toString('latin1');
          const remainder = handshakeBuf.subarray(headerEndIdx + 4);
          handshakeBuf = Buffer.alloc(0);

          const lines = headerStr.split('\r\n');
          const statusLine = lines[0] || '';
          if (!/^HTTP\/1\.[01]\s+101\b/i.test(statusLine)) {
            failHandshake(new Error(`Unix WebSocket Upgrade 失败: ${statusLine || 'empty response'}`));
            return;
          }

          const headers = {};
          for (let i = 1; i < lines.length; i += 1) {
            const sep = lines[i].indexOf(':');
            if (sep <= 0) continue;
            const k = lines[i].slice(0, sep).trim().toLowerCase();
            const v = lines[i].slice(sep + 1).trim();
            headers[k] = v;
          }

          if (!/\bwebsocket\b/i.test(headers.upgrade || '')) {
            failHandshake(new Error('Unix WebSocket 响应缺少 Upgrade: websocket'));
            return;
          }
          if (!/\bupgrade\b/i.test(headers.connection || '')) {
            failHandshake(new Error('Unix WebSocket 响应缺少 Connection: Upgrade'));
            return;
          }
          if ((headers['sec-websocket-accept'] || '') !== expectedAccept) {
            failHandshake(new Error('Unix WebSocket Sec-WebSocket-Accept 校验失败'));
            return;
          }

          const advertisedMax = Number.parseInt(headers['x-codex-websocket-max-unfragmented-message-bytes'] || '', 10);
          if (Number.isFinite(advertisedMax) && advertisedMax >= 64) {
            this.maxFrameBytes = Math.min(this.maxFrameBytes, advertisedMax);
          }
          this.responseHeaders = headers;
          handshakeDone = true;
          this.connected = true;
          settled = true;
          clearTimeout(timer);
          this.emit('open', { headers });
          resolve({ headers, maxFrameBytes: this.maxFrameBytes });

          if (remainder.length > 0) {
            this._appendRecv(remainder);
            this._drainFrames();
          }
          return;
        }

        this._appendRecv(bufChunk);
        this._drainFrames();
      });

      socket.on('error', (err) => {
        if (!handshakeDone) {
          failHandshake(err);
          return;
        }
        this.connected = false;
        if (this.listenerCount('error') > 0) {
          this.emit('error', err);
        }
      });

      socket.on('close', (hadError) => {
        if (!handshakeDone) {
          failHandshake(new Error('Unix WebSocket 握手期间连接提前关闭'));
          return;
        }
        this.connected = false;
        if (this.socket === socket) this.socket = null;
        if (!this._closedEmitted) {
          this._closedEmitted = true;
          this.emit('close', { hadError: Boolean(hadError) });
        }
      });
    });
  }

  _appendRecv(chunk) {
    if (!chunk || chunk.length === 0) return;
    this._recvBuf = this._recvBuf.length > 0 ? Buffer.concat([this._recvBuf, chunk]) : chunk;
  }

  _encodeMaskedFrame(opcode, payloadBuf, fin = true) {
    const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf || '');
    const len = payload.length;
    let headerLen = 2;
    if (len >= 126 && len <= 0xffff) headerLen = 4;
    else if (len > 0xffff) headerLen = 10;

    const frame = Buffer.allocUnsafe(headerLen + 4 + len);
    frame[0] = (fin ? 0x80 : 0x00) | (opcode & 0x0f);
    if (len < 126) {
      frame[1] = 0x80 | len;
    } else if (len <= 0xffff) {
      frame[1] = 0x80 | 126;
      frame.writeUInt16BE(len, 2);
    } else {
      frame[1] = 0x80 | 127;
      frame.writeBigUInt64BE(BigInt(len), 2);
    }

    const mask = crypto.randomBytes(4);
    frame[headerLen] = mask[0];
    frame[headerLen + 1] = mask[1];
    frame[headerLen + 2] = mask[2];
    frame[headerLen + 3] = mask[3];

    const dataOffset = headerLen + 4;
    for (let i = 0; i < len; i += 1) {
      frame[dataOffset + i] = payload[i] ^ mask[i & 3];
    }
    return frame;
  }

  _writeFrame(opcode, payloadBuf, fin = true) {
    if (!this.socket || !this.connected || this.socket.destroyed || !this.socket.writable) {
      throw new Error('Codex Unix WebSocket 尚未连接');
    }
    const frame = this._encodeMaskedFrame(opcode, payloadBuf, fin);
    this.socket.write(frame);
  }

  sendText(text) {
    const payload = Buffer.from(String(text ?? ''), 'utf8');
    if (payload.length <= this.maxFrameBytes) {
      this._writeFrame(0x01, payload, true);
      return;
    }
    let offset = 0;
    while (offset < payload.length) {
      const end = Math.min(payload.length, offset + this.maxFrameBytes);
      const isFirst = offset === 0;
      const isLast = end >= payload.length;
      const opcode = isFirst ? 0x01 : 0x00;
      this._writeFrame(opcode, payload.subarray(offset, end), isLast);
      offset = end;
    }
  }

  sendPing(payload = Buffer.alloc(0)) {
    const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload || ''), 'utf8');
    this._writeFrame(0x09, buf.subarray(0, 125), true);
  }

  sendPong(payload = Buffer.alloc(0)) {
    const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload || ''), 'utf8');
    this._writeFrame(0x0a, buf.subarray(0, 125), true);
  }

  close(code = 1000, reason = '') {
    if (this.closing) return;
    this.closing = true;
    const sock = this.socket;
    if (sock && this.connected && !sock.destroyed && sock.writable) {
      try {
        const reasonBuf = Buffer.from(String(reason || ''), 'utf8').subarray(0, 123);
        const closePayload = Buffer.allocUnsafe(2 + reasonBuf.length);
        closePayload.writeUInt16BE(Number(code) || 1000, 0);
        reasonBuf.copy(closePayload, 2);
        sock.write(this._encodeMaskedFrame(0x08, closePayload, true));
      } catch {}
    }
    this.connected = false;
    if (sock) {
      try { sock.end(); } catch {}
      setTimeout(() => {
        try { if (!sock.destroyed) sock.destroy(); } catch {}
      }, 300).unref?.();
    }
  }

  destroy() {
    this.closing = true;
    this.connected = false;
    const sock = this.socket;
    this.socket = null;
    if (sock) {
      try { sock.destroy(); } catch {}
    }
  }

  _drainFrames() {
    const buf = this._recvBuf;
    let offset = 0;

    while (buf.length - offset >= 2) {
      const b0 = buf[offset];
      const b1 = buf[offset + 1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let headerLen = 2;

      if (payloadLen === 126) {
        if (buf.length - offset < headerLen + 2) break;
        payloadLen = buf.readUInt16BE(offset + headerLen);
        headerLen += 2;
      } else if (payloadLen === 127) {
        if (buf.length - offset < headerLen + 8) break;
        const bigLen = buf.readBigUInt64BE(offset + headerLen);
        if (bigLen > BigInt(this.maxMessageBytes) || bigLen > BigInt(Number.MAX_SAFE_INTEGER)) {
          console.warn(`[codex-bridge] Unix WebSocket frame length ${bigLen} exceeds limit ${this.maxMessageBytes}; closing`);
          this.close(1009, 'Message too big');
          this._recvBuf = Buffer.alloc(0);
          return;
        }
        payloadLen = Number(bigLen);
        headerLen += 8;
      }

      if (masked) {
        if (buf.length - offset < headerLen + 4) break;
      }
      const maskOffset = offset + headerLen;
      const dataOffset = maskOffset + (masked ? 4 : 0);
      const frameEnd = dataOffset + payloadLen;
      if (buf.length < frameEnd) break;

      let payload;
      if (masked) {
        payload = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i += 1) {
          payload[i] = buf[dataOffset + i] ^ buf[maskOffset + (i & 3)];
        }
      } else {
        payload = Buffer.from(buf.subarray(dataOffset, frameEnd));
      }
      offset = frameEnd;

      // Control frames (may be interleaved inside fragmented data messages)
      if (opcode === 0x09) {
        // Ping -> reply with masked Pong
        try { this.sendPong(payload); } catch {}
        this.emit('ping', payload);
        continue;
      }
      if (opcode === 0x0a) {
        this.emit('pong', payload);
        continue;
      }
      if (opcode === 0x08) {
        const closeCode = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
        const closeReason = payload.length > 2 ? payload.subarray(2).toString('utf8') : '';
        this.emit('close_frame', { code: closeCode, reason: closeReason });
        this.close(closeCode === 1005 ? 1000 : closeCode, '');
        this._recvBuf = Buffer.alloc(0);
        return;
      }

      // Data frames: Text(0x1), Binary(0x2), Continuation(0x0)
      if (opcode === 0x01 || opcode === 0x02) {
        if (fin) {
          if (payload.length > this.maxMessageBytes) {
            console.warn(`[codex-bridge] Unix WebSocket message exceeded ${this.maxMessageBytes} bytes; dropping`);
          } else {
            this.emit('message', payload.toString('utf8'), { opcode });
          }
        } else {
          this._fragOpcode = opcode;
          this._fragBytes = payload.length;
          if (this._fragBytes > this.maxMessageBytes) {
            console.warn(`[codex-bridge] Unix WebSocket fragmented message exceeded ${this.maxMessageBytes} bytes; dropping`);
            this._droppingOversizedMsg = true;
            this._fragChunks = [];
          } else {
            this._droppingOversizedMsg = false;
            this._fragChunks = [payload];
          }
        }
      } else if (opcode === 0x00) {
        if (this._fragOpcode === null) continue;
        this._fragBytes += payload.length;
        if (!this._droppingOversizedMsg) {
          if (this._fragBytes > this.maxMessageBytes) {
            console.warn(`[codex-bridge] Unix WebSocket fragmented message exceeded ${this.maxMessageBytes} bytes; dropping`);
            this._droppingOversizedMsg = true;
            this._fragChunks = [];
          } else {
            this._fragChunks.push(payload);
          }
        }
        if (fin) {
          const drop = this._droppingOversizedMsg;
          const chunks = this._fragChunks;
          const origOpcode = this._fragOpcode;
          this._fragOpcode = null;
          this._fragChunks = [];
          this._fragBytes = 0;
          this._droppingOversizedMsg = false;
          if (!drop) {
            this.emit('message', Buffer.concat(chunks).toString('utf8'), { opcode: origOpcode });
          }
        }
      }
    }

    if (offset > 0) {
      this._recvBuf = offset >= buf.length ? Buffer.alloc(0) : Buffer.from(buf.subarray(offset));
    }
  }
}

export function toSandboxMode(sandbox) {
  if (!sandbox) return undefined;
  if (typeof sandbox === 'string') {
    const s = sandbox.trim();
    if (s === 'read-only' || s === 'readOnly') return 'read-only';
    if (s === 'workspace-write' || s === 'workspaceWrite') return 'workspace-write';
    if (s === 'danger-full-access' || s === 'dangerFullAccess') return 'danger-full-access';
    return s;
  }
  if (typeof sandbox === 'object' && sandbox.type) {
    return toSandboxMode(sandbox.type);
  }
  return undefined;
}

export function toSandboxPolicy(sandbox) {
  if (!sandbox) return undefined;
  if (typeof sandbox === 'object' && sandbox.type) {
    return sandbox;
  }
  if (typeof sandbox === 'string') {
    const s = sandbox.trim();
    if (s === 'read-only' || s === 'readOnly') return { type: 'readOnly' };
    if (s === 'workspace-write' || s === 'workspaceWrite') return { type: 'workspaceWrite' };
    if (s === 'danger-full-access' || s === 'dangerFullAccess') return { type: 'dangerFullAccess' };
  }
  return undefined;
}

export function normalizeTurnInput(input) {
  if (typeof input === 'string') {
    return [{ type: 'text', text: input }];
  }
  if (!Array.isArray(input)) {
    return [];
  }
  const out = [];
  for (const item of input) {
    if (typeof item === 'string') {
      out.push({ type: 'text', text: item });
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    if (item.type === 'text') {
      out.push({ type: 'text', text: String(item.text || ''), ...(Array.isArray(item.text_elements) ? { text_elements: item.text_elements } : {}) });
    } else if (item.type === 'localImage' && item.path) {
      out.push({ type: 'localImage', path: String(item.path), ...(item.detail ? { detail: item.detail } : {}) });
    } else if (item.type === 'image' && (item.url || item.fileId)) {
      out.push({ ...item });
    } else if (item.type === 'skill' && item.name && item.path) {
      out.push({ type: 'skill', name: String(item.name), path: String(item.path) });
    } else if (item.type === 'mention' && item.name && item.path) {
      out.push({ type: 'mention', name: String(item.name), path: String(item.path) });
    } else if (item.type) {
      out.push({ ...item });
    }
  }
  return out;
}

function classifyServerRequest(method) {
  switch (method) {
    case 'item/commandExecution/requestApproval':
    case 'execCommandApproval':
      return 'command_approval';
    case 'item/fileChange/requestApproval':
    case 'applyPatchApproval':
      return 'file_approval';
    case 'item/permissions/requestApproval':
      return 'permissions_approval';
    case 'item/tool/requestUserInput':
      return 'user_input';
    case 'mcpServer/elicitation/request':
      return 'mcp_elicitation';
    default:
      return 'other';
  }
}

function summarizeServerRequest(kind, params = {}) {
  if (kind === 'command_approval') {
    const cmd = Array.isArray(params.command)
      ? params.command.join(' ')
      : String(params.command || params.reason || '命令执行审批');
    return cmd.slice(0, 180);
  }
  if (kind === 'file_approval') {
    return String(params.reason || params.grantRoot || '文件修改审批').slice(0, 180);
  }
  if (kind === 'permissions_approval') {
    return String(params.reason || '扩展权限请求').slice(0, 180);
  }
  if (kind === 'user_input') {
    const firstQ = Array.isArray(params.questions) && params.questions[0]
      ? (params.questions[0].question || params.questions[0].header || '')
      : '';
    return String(firstQ || 'Codex 需要你回答问题').slice(0, 180);
  }
  return String(params.reason || params.message || '等待确认').slice(0, 180);
}

function compactObject(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v !== undefined && v !== null) out[k] = v;
  }
  return out;
}

export class CodexBridge extends EventEmitter {
  constructor(options = {}) {
    super();
    this.setMaxListeners(64);
    this.codexBin = options.codexBin || resolveCodexBin();
    this.child = null;
    this.ws = null;
    this.daemonPid = null;
    this.stdoutBuf = '';
    this._droppingOversizedLine = false;
    this.stderrTail = [];
    this.state = 'disconnected'; // disconnected | connecting | connected | reconnecting | error
    this.mode = null; // 'daemon' | 'managed' | null
    this.serverInfo = null;
    this.connectedAt = null;
    this.lastError = null;
    this.reconnectAttempts = 0;
    this.reconnectTimer = null;
    this.isShuttingDown = false;
    this.connectPromise = null;
    this._connectEpoch = 0;
    this._lifecycleTail = Promise.resolve();
    this._pendingHiddenStarts = 0;
    this._hiddenThreadIds = new Set();

    this.nextId = 1;
    this.pendingRpc = new Map(); // id -> { resolve, reject, timer, method }
    this.pendingServerRequests = new Map(); // String(requestId) -> entry
    this.threadStates = new Map(); // threadId -> live state object
    this.latestRateLimits = null;
    this.latestRateLimitsSnapshot = null;
    this.modelsCache = { models: [], fetchedAt: 0, includeHidden: false };
    this.lastMessageAtMs = 0;
    this.lastDisconnectedAt = null;
    this.lastDisconnectReason = null;
    this.consecutiveTimeouts = 0;
    this._watchdogTimer = null;

    // 0.180+ capability flags, LRU idle thread unloading, CLI drift & RSS protection
    this._supportsUseStateDbOnly = true;
    this._supportsPaginatedHistory = true;
    this.loadedThreadLru = new Map(); // threadId -> lastTouchedMs
    this.maxLoadedThreads = Math.max(1, Number(options.maxLoadedThreads ?? process.env.CODEX_LAN_MAX_LOADED_THREADS ?? DEFAULT_MAX_LOADED_THREADS));
    this.idleThreadTtlMs = Math.max(5_000, Number(options.idleThreadTtlMs ?? process.env.CODEX_LAN_IDLE_THREAD_TTL_MS ?? DEFAULT_IDLE_THREAD_TTL_MS));
    this.managedRssLimitMb = Math.max(0, Number(options.managedRssLimitMb ?? process.env.CODEX_LAN_MANAGED_RSS_LIMIT_MB ?? DEFAULT_MANAGED_RSS_LIMIT_MB));
    this.maintenanceIntervalMs = Math.max(5_000, Number(options.maintenanceIntervalMs ?? MAINTENANCE_INTERVAL_MS));
    this._detectCliVersionFn = typeof options.detectCliVersionFn === 'function' ? options.detectCliVersionFn : null;
    this._measureChildRssMbFn = typeof options.measureChildRssMbFn === 'function' ? options.measureChildRssMbFn : null;
    this.localCliVersion = '';
    this.localCliVersionCheckedAtMs = 0;
    this.childRssMb = null;
    this.lastDaemonFailure = null;
    this._lastMaintenanceAtMs = 0;
    this._lastSelfHealAtMs = 0;
    this._lastSelfHealTargetVersion = '';
    this._selfHealInProgress = false;
  }

  get supportsPaginatedHistory() {
    return this._supportsPaginatedHistory;
  }

  set supportsPaginatedHistory(val) {
    this._supportsPaginatedHistory = Boolean(val);
  }

  getConnectedCliVersion() {
    return parseSemverFromString(this.serverInfo?.userAgent || this.serverInfo?.version || '');
  }

  isCliVersionMismatch() {
    const localVer = this.localCliVersion || '';
    const connectedVer = this.getConnectedCliVersion();
    return Boolean(localVer && connectedVer && localVer !== connectedVer);
  }

  isCompletelyIdle() {
    for (const st of this.threadStates.values()) {
      if (st?.activeTurnId || st?.status === 'active') return false;
    }
    return this.pendingServerRequests.size === 0 && this.pendingRpc.size === 0;
  }

  _touchLoadedThread(threadId, nowMs = Date.now()) {
    const id = String(threadId || '').trim();
    if (!id) return;
    this.loadedThreadLru.delete(id);
    this.loadedThreadLru.set(id, nowMs);
  }

  async detectLocalCliVersion({ force = false } = {}) {
    const now = Date.now();
    if (!force && this.localCliVersion && now - this.localCliVersionCheckedAtMs < CLI_VERSION_CACHE_TTL_MS) {
      return this.localCliVersion;
    }
    try {
      let raw = '';
      if (this._detectCliVersionFn) {
        raw = String(await this._detectCliVersionFn() || '');
      } else {
        const { stdout } = await execFileAsync(this.codexBin, ['--version'], {
          timeout: 5000,
          env: this._buildChildEnv(),
        });
        raw = String(stdout || '');
      }
      const parsed = parseSemverFromString(raw);
      if (parsed) {
        this.localCliVersion = parsed;
      }
      this.localCliVersionCheckedAtMs = Date.now();
      return this.localCliVersion;
    } catch {
      this.localCliVersionCheckedAtMs = Date.now();
      return this.localCliVersion;
    }
  }

  _hasLiveTransport() {
    if (this.mode === 'daemon') {
      return Boolean(this.ws && this.ws.connected);
    }
    if (this.mode === 'managed') {
      return Boolean(this.child && !this.child.killed && this.child.exitCode === null);
    }
    return Boolean((this.ws && this.ws.connected) || (this.child && !this.child.killed && this.child.exitCode === null));
  }

  _getMonitoredPid() {
    if (this.mode === 'daemon') {
      const pid = this.daemonPid || readDaemonPid();
      if (pid) this.daemonPid = pid;
      return pid;
    }
    return this.child?.pid || null;
  }

  async measureChildRssMb() {
    const pid = this._getMonitoredPid();
    if (!pid) {
      this.childRssMb = null;
      return null;
    }
    try {
      let mb = null;
      if (this._measureChildRssMbFn) {
        const val = Number(await this._measureChildRssMbFn(pid));
        mb = Number.isFinite(val) && val >= 0 ? Math.round(val * 10) / 10 : null;
      } else {
        const { stdout } = await execFileAsync('ps', ['-o', 'rss=', '-p', String(pid)], {
          timeout: 3000,
        });
        const kb = Number.parseInt(String(stdout || '').trim(), 10);
        if (Number.isFinite(kb) && kb > 0) {
          mb = Math.round((kb / 1024) * 10) / 10;
        }
      }
      this.childRssMb = mb;
      return mb;
    } catch {
      return this.childRssMb;
    }
  }

  async refreshRuntimeMetrics({ force = false } = {}) {
    await Promise.allSettled([
      this.detectLocalCliVersion({ force }),
      this.measureChildRssMb(),
    ]);
    return {
      localCliVersion: this.localCliVersion,
      connectedCliVersion: this.getConnectedCliVersion(),
      cliVersionMismatch: this.isCliVersionMismatch(),
      childRssMb: this.childRssMb,
    };
  }

  async pruneIdleLoadedThreads({ nowMs = Date.now(), force = false } = {}) {
    if (this.state !== 'connected' && !force) return [];
    if (this.loadedThreadLru.size === 0) return [];

    const pendingThreadIds = new Set();
    for (const req of this.pendingServerRequests.values()) {
      if (req?.threadId) pendingThreadIds.add(String(req.threadId));
    }

    const isBusyThread = (tid) => {
      if (pendingThreadIds.has(tid)) return true;
      const st = this.threadStates.get(tid);
      return Boolean(st?.activeTurnId || st?.status === 'active');
    };

    const toEvict = [];
    // 1. Evict threads idle longer than idleThreadTtlMs
    for (const [tid, lastTouched] of this.loadedThreadLru.entries()) {
      if (isBusyThread(tid)) continue;
      if (nowMs - lastTouched >= this.idleThreadTtlMs) {
        toEvict.push(tid);
      }
    }

    // 2. Evict oldest idle threads when count exceeds maxLoadedThreads
    const remainingCount = this.loadedThreadLru.size - toEvict.length;
    if (remainingCount > this.maxLoadedThreads) {
      const evictSet = new Set(toEvict);
      let overflow = remainingCount - this.maxLoadedThreads;
      for (const [tid] of this.loadedThreadLru.entries()) {
        if (overflow <= 0) break;
        if (evictSet.has(tid) || isBusyThread(tid)) continue;
        toEvict.push(tid);
        evictSet.add(tid);
        overflow -= 1;
      }
    }

    const evicted = [];
    for (const tid of toEvict) {
      this.loadedThreadLru.delete(tid);
      try {
        await this.unsubscribeThread(tid);
      } catch {
        // Non-fatal eviction error
      }
      evicted.push(tid);
    }
    return evicted;
  }

  async runMaintenanceTick({ nowMs = Date.now(), force = false } = {}) {
    if (this.isShuttingDown) return { skipped: true };
    if (!force && nowMs - this._lastMaintenanceAtMs < this.maintenanceIntervalMs) {
      return { skipped: true };
    }
    this._lastMaintenanceAtMs = nowMs;

    await this.refreshRuntimeMetrics({ force });
    const evicted = await this.pruneIdleLoadedThreads({ nowMs });

    if (this.state !== 'connected' || this._selfHealInProgress || !this.isCompletelyIdle()) {
      return { skipped: false, evicted, reconnected: false };
    }

    const cooldownReady = nowMs - this._lastSelfHealAtMs >= SELF_HEAL_COOLDOWN_MS;
    const mismatch = this.isCliVersionMismatch();

    // 1. CLI version upgrade self-heal (managed mode upgrades immediately when idle)
    if (mismatch && this.mode === 'managed' && (cooldownReady || this._lastSelfHealTargetVersion !== this.localCliVersion)) {
      this._selfHealInProgress = true;
      this._lastSelfHealAtMs = nowMs;
      this._lastSelfHealTargetVersion = this.localCliVersion;
      try {
        console.log(`[codex-bridge] 检测到 Codex CLI 已升级 (${this.getConnectedCliVersion()} -> ${this.localCliVersion})，当前空闲，执行平滑重连升级...`);
        await this.reconnect({ forceMode: null });
        return { skipped: false, evicted, reconnected: true, reason: 'cli_version_upgrade' };
      } catch (err) {
        console.warn(`[codex-bridge] 空闲版本自愈重连失败: ${err?.message || err}`);
      } finally {
        this._selfHealInProgress = false;
      }
      return { skipped: false, evicted, reconnected: false };
    }

    // 2. Managed mode optional RSS protection recycle (strictly when completely idle)
    if (
      this.mode === 'managed'
      && this.managedRssLimitMb > 0
      && Number.isFinite(this.childRssMb)
      && this.childRssMb >= this.managedRssLimitMb
      && cooldownReady
    ) {
      this._selfHealInProgress = true;
      this._lastSelfHealAtMs = nowMs;
      try {
        console.log(`[codex-bridge] 托管子进程 RSS (${this.childRssMb} MB) 超过阈值 (${this.managedRssLimitMb} MB)，当前空闲，执行平滑回收重连...`);
        await this.reconnect({ forceMode: 'managed' });
        return { skipped: false, evicted, reconnected: true, reason: 'managed_rss_limit' };
      } catch (err) {
        console.warn(`[codex-bridge] 托管子进程 RSS 回收重连失败: ${err?.message || err}`);
      } finally {
        this._selfHealInProgress = false;
      }
    }

    return { skipped: false, evicted, reconnected: false };
  }

  markHiddenThread(threadId) {
    if (!threadId) return;
    this._hiddenThreadIds.add(String(threadId));
  }

  isHiddenThread(threadId) {
    if (!threadId) return false;
    const id = String(threadId);
    return this._hiddenThreadIds.has(id) || isBtwThreadId(id);
  }

  _clearPendingApprovals(filterFn = null, source = 'system') {
    const nowIso = new Date().toISOString();
    for (const [key, entry] of this.pendingServerRequests.entries()) {
      if (typeof filterFn === 'function' && !filterFn(entry)) continue;
      this.pendingServerRequests.delete(key);
      this.emit('approval_resolved', {
        requestId: entry.requestId,
        threadId: entry.threadId,
        turnId: entry.turnId,
        itemId: entry.itemId,
        kind: entry.kind,
        source,
        timestamp: nowIso,
      });
    }
  }

  _clearTransientThreadStates() {
    const nowIso = new Date().toISOString();
    for (const st of this.threadStates.values()) {
      st.activeTurnId = null;
      st.status = 'idle';
      st.activeFlags = [];
      st.streamingItems = {};
      st.updatedAt = nowIso;
    }
  }

  _clearThreadVisualState(threadId) {
    const st = this.threadStates.get(String(threadId || ''));
    if (!st) return;
    st.streamingItems = {};
    st.latestDiff = null;
    st.plan = null;
    st.updatedAt = new Date().toISOString();
  }

  _ensureThreadState(threadId) {
    if (!threadId) return null;
    let st = this.threadStates.get(threadId);
    if (!st) {
      st = {
        threadId,
        activeTurnId: null,
        status: 'idle',
        activeFlags: [],
        streamingItems: {},
        latestDiff: null,
        plan: null,
        tokenUsage: null,
        lastTurn: null,
        lastFinishedAt: '',
        lastFinishedAtMs: 0,
        lastFinishedStatus: '',
        updatedAt: new Date().toISOString(),
      };
      this.threadStates.set(threadId, st);
    }
    return st;
  }

  _startWatchdog() {
    if (this._watchdogTimer || this.isShuttingDown) return;
    this._watchdogTimer = setInterval(() => {
      this._checkLiveness();
    }, WATCHDOG_INTERVAL_MS);
    if (typeof this._watchdogTimer.unref === 'function') {
      this._watchdogTimer.unref();
    }
  }

  _stopWatchdog() {
    if (this._watchdogTimer) {
      clearInterval(this._watchdogTimer);
      this._watchdogTimer = null;
    }
  }

  _checkLiveness() {
    if (this.isShuttingDown || this.state !== 'connected') return;
    if (this.mode === 'daemon') {
      if (!this.ws || !this.ws.connected) {
        this._handleUnexpectedDisconnect('共享 Daemon Unix WebSocket 连接已断开，正在自动重连');
        return;
      }
      if (!fs.existsSync(getDaemonSocketPath())) {
        this._handleUnexpectedDisconnect('检测到共享 Daemon Socket 已消失，正在自动重连');
        return;
      }
      try {
        this.ws.sendPing();
      } catch {
        this._handleUnexpectedDisconnect('共享 Daemon Unix WebSocket 心跳发送失败，正在自动重连');
        return;
      }
    } else if (!this.child || this.child.killed || this.child.exitCode !== null) {
      this._handleUnexpectedDisconnect('Codex app-server 进程已异常退出，正在自动重连');
      return;
    }
    this.runMaintenanceTick().catch(() => {});
  }

  _handleUnexpectedDisconnect(reason) {
    if (this.isShuttingDown) return;
    const prevChild = this.child;
    const prevWs = this.ws;
    this.child = null;
    this.ws = null;
    this.daemonPid = null;
    this.childRssMb = null;
    this.loadedThreadLru.clear();
    this.lastDisconnectedAt = new Date().toISOString();
    this.lastDisconnectReason = String(reason || '连接已断开');
    this._stopWatchdog();
    if (prevWs) {
      try { prevWs.destroy(); } catch {}
    }
    if (prevChild) {
      try { prevChild.stdin?.end(); } catch {}
      try { prevChild.kill('SIGTERM'); } catch {}
    }
    this._rejectAllPending(new Error(this.lastDisconnectReason));
    this._clearPendingApprovals(null, 'disconnect');
    this._clearTransientThreadStates();
    this._setStatus('reconnecting', { lastError: this.lastDisconnectReason });
    this._scheduleReconnect();
  }

  _setStatus(state, extra = {}) {
    this.state = state;
    if ('mode' in extra) this.mode = extra.mode;
    if ('lastError' in extra) this.lastError = extra.lastError;
    if (state === 'connected') {
      this.connectedAt = new Date().toISOString();
      this.lastMessageAtMs = Date.now();
      this.reconnectAttempts = 0;
      this.consecutiveTimeouts = 0;
      this.lastError = null;
      this.modelsCache.fetchedAt = 0;
      this._startWatchdog();
    } else if (state === 'disconnected' || state === 'error') {
      this._stopWatchdog();
    }
    this.emit('status', this.getStatus());
  }

  getStatus() {
    let activeTurnsCount = 0;
    for (const st of this.threadStates.values()) {
      if (st.activeTurnId) activeTurnsCount += 1;
    }
    const connectedCliVersion = this.getConnectedCliVersion();
    const localCliVersion = this.localCliVersion || '';
    const cliVersionMismatch = Boolean(localCliVersion && connectedCliVersion && localCliVersion !== connectedCliVersion);
    return {
      state: this.state,
      mode: this.mode,
      transport: this.mode === 'daemon' ? 'unix-websocket' : (this.mode === 'managed' ? 'stdio' : null),
      pid: this._getMonitoredPid(),
      connectedAt: this.connectedAt,
      lastMessageAt: this.lastMessageAtMs ? new Date(this.lastMessageAtMs).toISOString() : null,
      lastDisconnectedAt: this.lastDisconnectedAt,
      lastDisconnectReason: this.lastDisconnectReason,
      consecutiveTimeouts: this.consecutiveTimeouts,
      serverInfo: this.serverInfo,
      localCliVersion,
      connectedCliVersion,
      cliVersionMismatch,
      childRssMb: this.childRssMb,
      loadedThreadsCount: this.loadedThreadLru.size,
      supportsPaginatedHistory: this._supportsPaginatedHistory,
      supportsUseStateDbOnly: this._supportsUseStateDbOnly,
      reconnectAttempts: this.reconnectAttempts,
      lastError: this.lastError,
      lastDaemonFailure: this.lastDaemonFailure,
      pendingApprovalsCount: this.pendingServerRequests.size,
      activeTurnsCount,
      modelsCachedCount: this.modelsCache.models.length,
      modelsFetchedAt: this.modelsCache.fetchedAt ? new Date(this.modelsCache.fetchedAt).toISOString() : null,
      daemonSocket: getDaemonSocketPath(),
      daemonSocketExists: fs.existsSync(getDaemonSocketPath()),
    };
  }

  getThreadLiveState(threadId) {
    const st = this.threadStates.get(threadId);
    const pendingApprovals = this.listPendingApprovals(threadId);
    if (!st) {
      return {
        threadId,
        activeTurnId: null,
        status: 'idle',
        activeFlags: [],
        streamingItems: {},
        latestDiff: null,
        plan: null,
        tokenUsage: null,
        lastTurn: null,
        lastFinishedAt: '',
        lastFinishedAtMs: 0,
        lastFinishedStatus: '',
        pendingApprovals,
        updatedAt: null,
      };
    }
    return {
      ...st,
      streamingItems: { ...st.streamingItems },
      pendingApprovals,
    };
  }

  getAllLiveStates() {
    const out = {};
    for (const [id] of this.threadStates.entries()) {
      out[id] = this.getThreadLiveState(id);
    }
    return out;
  }

  listPendingApprovals(threadId = null) {
    const out = [];
    for (const entry of this.pendingServerRequests.values()) {
      if (!threadId || entry.threadId === threadId) {
        out.push({ ...entry });
      }
    }
    out.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    return out;
  }

  getLatestRateLimits() {
    return this.latestRateLimits;
  }

  getLatestRateLimitsSnapshot() {
    return this.latestRateLimitsSnapshot;
  }

  _enqueueLifecycle(fn) {
    const run = this._lifecycleTail.then(fn, fn);
    this._lifecycleTail = run.then(() => {}, () => {});
    return run;
  }

  async ensureConnected() {
    if (this.state === 'connected' && this._hasLiveTransport()) {
      return this.getStatus();
    }
    return this.connect();
  }

  async connect(opts = {}) {
    if (this.connectPromise && !opts.forceMode) return this.connectPromise;
    this.isShuttingDown = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const epoch = opts._epoch ?? ++this._connectEpoch;
    const p = this._enqueueLifecycle(async () => {
      if (epoch !== this._connectEpoch || this.isShuttingDown) {
        return this.getStatus();
      }
      if (!opts.forceMode && this.state === 'connected' && this._hasLiveTransport()) {
        return this.getStatus();
      }
      return this._connectInternal(opts, epoch);
    }).finally(() => {
      if (this.connectPromise === p) {
        this.connectPromise = null;
      }
    });
    this.connectPromise = p;
    return p;
  }

  async _connectInternal(opts = {}, epoch = this._connectEpoch) {
    const isStale = () => epoch !== this._connectEpoch || this.isShuttingDown;
    const cfg = getConfig();
    const forceMode = opts.forceMode || null; // 'daemon' | 'managed' | null
    const envDisableDaemon = process.env.CODEX_LAN_DISABLE_DAEMON === '1';
    const wantDaemon = forceMode === 'daemon'
      || (forceMode !== 'managed' && !envDisableDaemon && cfg.useSharedDaemon !== false);

    this._setStatus(this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting');
    this._supportsUseStateDbOnly = true;
    this._supportsPaginatedHistory = true;
    this.loadedThreadLru.clear();
    this.childRssMb = null;
    this.lastDaemonFailure = null;

    let daemonFailure = null;
    if (wantDaemon) {
      let sockPath = getDaemonSocketPath();
      let sockExists = fs.existsSync(sockPath);

      if (!sockExists && (opts.autoStartDaemon ?? cfg.autoStartDaemon) === true) {
        try {
          await execFileAsync(this.codexBin, ['app-server', 'daemon', 'start'], {
            timeout: 8000,
            env: this._buildChildEnv(),
          });
          if (isStale()) return this.getStatus();
          sockExists = fs.existsSync(sockPath);
        } catch (err) {
          daemonFailure = `daemon start 失败: ${err?.message || err}`;
        }
      }

      if (isStale()) return this.getStatus();

      if (sockExists) {
        try {
          await this._connectDaemonUnixSocket(sockPath, epoch);
          if (isStale()) {
            await this._killChild(true);
            return this.getStatus();
          }
          this.lastDaemonFailure = null;
          this.refreshRuntimeMetrics({ force: true }).catch(() => {});
          return this.getStatus();
        } catch (err) {
          if (isStale()) {
            await this._killChild(true);
            return this.getStatus();
          }
          daemonFailure = `daemon Unix WebSocket 连接失败: ${err?.message || err}`;
          this.lastDaemonFailure = daemonFailure;
          await this._killChild(true);
          if (forceMode === 'daemon') {
            this._setStatus('error', { mode: null, lastError: daemonFailure });
            throw new Error(daemonFailure);
          }
        }
      } else {
        const msg = daemonFailure || `未检测到共享 Daemon Socket: ${sockPath}`;
        this.lastDaemonFailure = msg;
        if (forceMode === 'daemon') {
          this._setStatus('error', { mode: null, lastError: msg });
          throw new Error(msg);
        }
      }
    }

    if (isStale()) return this.getStatus();

    // Fallback to managed codex app-server child over stdio
    try {
      await this._spawnAndHandshake(['app-server', '--listen', 'stdio://'], 'managed', epoch);
      if (isStale()) {
        await this._killChild(true);
        return this.getStatus();
      }
      this.refreshRuntimeMetrics({ force: true }).catch(() => {});
      return this.getStatus();
    } catch (err) {
      if (isStale()) {
        await this._killChild(true);
        return this.getStatus();
      }
      const msg = err?.message || String(err);
      await this._killChild(true);
      this._setStatus('error', { mode: null, lastError: msg });
      throw err;
    }
  }

  _buildChildEnv() {
    const extraPath = [
      path.join(os.homedir(), '.local', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
      process.env.PATH || '',
    ].filter(Boolean).join(':');
    return {
      ...process.env,
      PATH: extraPath,
    };
  }

  async _connectDaemonUnixSocket(sockPath, epoch = this._connectEpoch) {
    await this._killChild(true);
    if (epoch !== this._connectEpoch || this.isShuttingDown) {
      throw new Error('连接已被新的重连或关闭操作中止');
    }

    const ws = new UnixWebSocketClient(sockPath, {
      maxMessageBytes: MAX_STDOUT_BUF_CHARS,
      handshakeTimeoutMs: HANDSHAKE_TIMEOUT_MS,
    });
    this.ws = ws;
    this.mode = 'daemon';
    this.daemonPid = readDaemonPid(sockPath);

    let handshakeReject = null;
    let transportErr = null;

    ws.on('message', (text) => {
      if (this.ws !== ws) return;
      const trimmed = String(text || '').trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed);
        this._handleIncomingMessage(msg);
        return;
      } catch {
        // Fallback: handle newline-delimited frames if server ever batches multiple JSON objects
        for (const rawLine of trimmed.split('\n')) {
          const line = rawLine.trim();
          if (!line) continue;
          try {
            this._handleIncomingMessage(JSON.parse(line));
          } catch {
            console.warn(`[codex-bridge] ignoring malformed WS JSON-RPC message: ${line.slice(0, 140)}`);
          }
        }
      }
    });

    ws.on('error', (err) => {
      transportErr = err;
      if (handshakeReject) {
        const rejectFn = handshakeReject;
        handshakeReject = null;
        rejectFn(err);
      }
      if (this.ws !== ws) return;
      this._handleUnexpectedDisconnect(`共享 Daemon Unix WebSocket 错误: ${err?.message || err}`);
    });

    ws.on('close', () => {
      if (handshakeReject) {
        const rejectFn = handshakeReject;
        handshakeReject = null;
        rejectFn(new Error('共享 Daemon Unix WebSocket 在握手期间关闭'));
      }
      if (this.ws !== ws) return;
      if (!this.isShuttingDown && (this.state === 'connected' || this.state === 'reconnecting')) {
        this._handleUnexpectedDisconnect('共享 Daemon Unix WebSocket 连接已关闭，正在自动重连');
      } else {
        this.ws = null;
        this.daemonPid = null;
      }
    });

    await ws.connect();
    if (epoch !== this._connectEpoch || this.isShuttingDown || this.ws !== ws) {
      ws.destroy();
      throw new Error('连接已被新的重连或关闭操作中止');
    }

    const handshakeAbortPromise = new Promise((_, reject) => {
      handshakeReject = reject;
    });
    if (transportErr) {
      handshakeReject = null;
      throw transportErr;
    }

    let initResp;
    try {
      initResp = await Promise.race([
        this._rawRequest('initialize', {
          clientInfo: CLIENT_INFO,
          capabilities: {
            experimentalApi: true,
          },
        }, HANDSHAKE_TIMEOUT_MS),
        handshakeAbortPromise,
      ]);
    } finally {
      handshakeReject = null;
    }

    if (transportErr) throw transportErr;
    if (epoch !== this._connectEpoch || this.isShuttingDown || this.ws !== ws) {
      ws.destroy();
      throw new Error('连接已被新的重连或关闭操作中止');
    }

    this._sendRaw({ jsonrpc: '2.0', method: 'initialized' });
    this.serverInfo = initResp || {};
    this.daemonPid = readDaemonPid(sockPath);
    this._setStatus('connected', { mode: 'daemon', lastError: null });
    return initResp;
  }

  async _spawnAndHandshake(args, mode, epoch = this._connectEpoch) {
    await this._killChild(true);
    if (epoch !== this._connectEpoch || this.isShuttingDown) {
      throw new Error('连接已被新的重连或关闭操作中止');
    }

    this.stdoutBuf = '';
    this._droppingOversizedLine = false;
    this.stderrTail = [];

    const child = spawn(this.codexBin, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: this._buildChildEnv(),
    });
    this.child = child;
    this.mode = mode;

    let handshakeReject = null;
    let spawnErr = null;

    // Persistent EPIPE / write-error guard on stdin
    if (child.stdin) {
      child.stdin.on('error', () => {});
    }

    // Persistent child error handler (prevents uncaught 'error' event on ENOENT/EACCES/etc.)
    child.on('error', (err) => {
      spawnErr = err;
      if (handshakeReject) {
        const rejectFn = handshakeReject;
        handshakeReject = null;
        rejectFn(err);
      }
      if (this.child !== child) return;
      this.child = null;
      const reason = `Codex app-server (${mode}) 进程错误: ${err?.message || err}`;
      this.lastDisconnectedAt = new Date().toISOString();
      this.lastDisconnectReason = reason;
      this._stopWatchdog();
      this._rejectAllPending(new Error(reason));
      this._clearPendingApprovals(null, 'disconnect');
      this._clearTransientThreadStates();
      if (!this.isShuttingDown && (this.state === 'connected' || this.state === 'reconnecting')) {
        this._setStatus('reconnecting', { lastError: reason });
        this._scheduleReconnect();
      }
    });

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (this.child !== child) return;
      this._onStdoutData(chunk);
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      if (this.child !== child) return;
      const lines = String(chunk).split(/\r?\n/).filter(Boolean);
      for (const l of lines) {
        this.stderrTail.push(l);
        if (this.stderrTail.length > 40) this.stderrTail.shift();
      }
    });

    child.on('exit', (code, signal) => {
      if (handshakeReject) {
        const rejectFn = handshakeReject;
        handshakeReject = null;
        const tail = this.stderrTail.slice(-3).join(' | ');
        rejectFn(new Error(`Codex app-server (${mode}) 握手期间退出 (code=${code}, signal=${signal})${tail ? `: ${tail}` : ''}`));
      }
      if (this.child !== child) return;
      this.child = null;
      const tail = this.stderrTail.slice(-3).join(' | ');
      const reason = `Codex app-server (${mode}) 退出 (code=${code}, signal=${signal})${tail ? `: ${tail}` : ''}`;
      this.lastDisconnectedAt = new Date().toISOString();
      this.lastDisconnectReason = reason;
      this._stopWatchdog();
      this._rejectAllPending(new Error(reason));
      this._clearPendingApprovals(null, 'disconnect');
      this._clearTransientThreadStates();
      if (!this.isShuttingDown && (this.state === 'connected' || this.state === 'reconnecting')) {
        this._setStatus('reconnecting', { lastError: reason });
        this._scheduleReconnect();
      }
    });

    const handshakeAbortPromise = new Promise((_, reject) => {
      handshakeReject = reject;
    });
    if (spawnErr) {
      handshakeReject = null;
      throw spawnErr;
    }

    let initResp;
    try {
      initResp = await Promise.race([
        this._rawRequest('initialize', {
          clientInfo: CLIENT_INFO,
          capabilities: {
            experimentalApi: true,
          },
        }, HANDSHAKE_TIMEOUT_MS),
        handshakeAbortPromise,
      ]);
    } finally {
      handshakeReject = null;
    }

    if (spawnErr) throw spawnErr;
    if (epoch !== this._connectEpoch || this.isShuttingDown || this.child !== child) {
      try { child.kill('SIGTERM'); } catch {}
      throw new Error('连接已被新的重连或关闭操作中止');
    }

    this._sendRaw({ jsonrpc: '2.0', method: 'initialized' });
    this.serverInfo = initResp || {};
    this._setStatus('connected', { mode, lastError: null });
    return initResp;
  }

  _scheduleReconnect() {
    if (this.isShuttingDown || this.reconnectTimer) return;
    this.reconnectAttempts += 1;
    const delayMs = Math.min(15_000, 1500 * Math.pow(2, Math.min(this.reconnectAttempts - 1, 4)));
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      if (this.isShuttingDown) return;
      try {
        await this.connect();
      } catch (err) {
        this.lastError = err?.message || String(err);
        if (!this.isShuttingDown) {
          this._scheduleReconnect();
        }
      }
    }, delayMs);
    if (typeof this.reconnectTimer.unref === 'function') {
      this.reconnectTimer.unref();
    }
  }

  async reconnect(opts = {}) {
    this.isShuttingDown = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectAttempts = 0;
    const epoch = ++this._connectEpoch;
    // Immediately reject any in-flight RPCs on superseded connection
    this._rejectAllPending(new Error('连接正在重置'));

    const p = this._enqueueLifecycle(async () => {
      if (epoch !== this._connectEpoch || this.isShuttingDown) {
        return this.getStatus();
      }
      await this._killChild(true);
      this._clearPendingApprovals(null, 'reconnect');
      this._clearTransientThreadStates();
      if (epoch !== this._connectEpoch || this.isShuttingDown) {
        return this.getStatus();
      }
      return this._connectInternal(opts, epoch);
    }).finally(() => {
      if (this.connectPromise === p) {
        this.connectPromise = null;
      }
    });
    this.connectPromise = p;
    return p;
  }

  async shutdown() {
    this.isShuttingDown = true;
    this._connectEpoch += 1;
    this._stopWatchdog();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this._rejectAllPending(new Error('CodexBridge 已关闭'));
    await this._enqueueLifecycle(async () => {
      this._clearPendingApprovals(null, 'shutdown');
      this._clearTransientThreadStates();
      await this._killChild(false);
      this._setStatus('disconnected', { mode: null, lastError: null });
    });
  }

  async _killChild(silent = false) {
    const ws = this.ws;
    const child = this.child;
    this.ws = null;
    this.child = null;
    this.daemonPid = null;

    if (!ws && !child) return;
    this._rejectAllPending(new Error(silent ? '连接已重置' : '连接已关闭'));

    if (ws) {
      try {
        if (silent) ws.destroy();
        else ws.close(1000, 'shutdown');
      } catch {}
    }

    if (!child) return;

    try {
      child.stdin?.end();
    } catch {}

    await new Promise((resolve) => {
      let settled = false;
      let killTimer = null;
      const done = () => {
        if (settled) return;
        settled = true;
        if (killTimer) clearTimeout(killTimer);
        resolve();
      };
      child.once('exit', done);
      child.once('close', done);
      killTimer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        done();
      }, 2000);
      if (typeof killTimer.unref === 'function') killTimer.unref();
      try {
        child.kill('SIGTERM');
      } catch {
        done();
      }
    });
  }

  _rejectAllPending(err) {
    for (const [id, entry] of this.pendingRpc.entries()) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pendingRpc.delete(id);
    }
  }

  _sendRaw(msg) {
    const encoded = JSON.stringify(msg);
    if (this.ws && this.ws.connected) {
      this.ws.sendText(encoded);
      return;
    }
    if (!this.child || !this.child.stdin || !this.child.stdin.writable) {
      throw new Error('Codex app-server 尚未连接');
    }
    this.child.stdin.write(`${encoded}\n`);
  }

  _rawRequest(method, params, timeoutMs = DEFAULT_RPC_TIMEOUT_MS) {
    const id = this.nextId++;
    const payload = { jsonrpc: '2.0', id, method };
    if (params !== undefined) payload.params = params;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpc.delete(id);
        this.consecutiveTimeouts += 1;
        reject(new Error(`Codex RPC 超时 (${method}, ${timeoutMs}ms)`));
        if (this.consecutiveTimeouts >= 2 && this.state === 'connected' && !this.isShuttingDown && method !== 'initialize') {
          this._handleUnexpectedDisconnect(`Codex app-server 连续 RPC 超时 (${method})，正在自动重连`);
        }
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();

      this.pendingRpc.set(id, { resolve, reject, timer, method });
      try {
        this._sendRaw(payload);
      } catch (err) {
        clearTimeout(timer);
        this.pendingRpc.delete(id);
        reject(err);
      }
    });
  }

  async request(method, params, timeoutMs = DEFAULT_RPC_TIMEOUT_MS) {
    await this.ensureConnected();
    return this._rawRequest(method, params, timeoutMs);
  }

  _onStdoutData(chunk) {
    let data = String(chunk || '');
    if (!data) return;

    // If a previous single line exceeded MAX_STDOUT_BUF_CHARS, drain until its terminating newline
    // so subsequent valid JSON-RPC frames on the same stdio pipe are never corrupted.
    if (this._droppingOversizedLine) {
      const nlIdx = data.indexOf('\n');
      if (nlIdx === -1) return;
      this._droppingOversizedLine = false;
      data = data.slice(nlIdx + 1);
      if (!data) return;
    }

    this.stdoutBuf += data;
    let offset = 0;
    let idx;
    while ((idx = this.stdoutBuf.indexOf('\n', offset)) !== -1) {
      const line = this.stdoutBuf.slice(offset, idx).trim();
      offset = idx + 1;
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        console.warn(`[codex-bridge] ignoring malformed JSON-RPC line: ${line.slice(0, 140)}`);
        continue;
      }
      this._handleIncomingMessage(msg);
    }

    if (offset > 0) {
      this.stdoutBuf = offset >= this.stdoutBuf.length ? '' : this.stdoutBuf.slice(offset);
    }

    if (this.stdoutBuf.length > MAX_STDOUT_BUF_CHARS) {
      console.warn(`[codex-bridge] single stdout JSON-RPC line exceeded ${MAX_STDOUT_BUF_CHARS} chars; dropping line until newline`);
      this.stdoutBuf = '';
      this._droppingOversizedLine = true;
    }
  }

  _handleIncomingMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    this.lastMessageAtMs = Date.now();
    this.consecutiveTimeouts = 0;
    const hasId = msg.id !== undefined && msg.id !== null;
    const hasMethod = typeof msg.method === 'string' && msg.method.length > 0;

    // 1. Response to client request
    if (hasId && !hasMethod) {
      const pending = this.pendingRpc.get(msg.id);
      if (!pending) return;
      this.pendingRpc.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) {
        const err = new Error(msg.error.message || `RPC error (${pending.method})`);
        err.code = msg.error.code;
        err.data = msg.error.data;
        pending.reject(err);
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    // 2. Incoming ServerRequest (approvals / user input / elicitation)
    if (hasId && hasMethod) {
      this._handleServerRequest(msg);
      return;
    }

    // 3. ServerNotification
    if (hasMethod) {
      this._handleNotification(msg.method, msg.params || {});
    }
  }

  _handleServerRequest(msg) {
    const requestId = msg.id;
    const key = String(requestId);
    const method = msg.method;
    const params = msg.params || {};
    const kind = classifyServerRequest(method);
    const threadId = params.threadId || params.conversationId || null;
    const turnId = params.turnId || null;
    const itemId = params.itemId || params.callId || null;
    const summary = summarizeServerRequest(kind, params);

    const entry = {
      requestId,
      method,
      kind,
      threadId,
      turnId,
      itemId,
      params,
      summary,
      createdAt: new Date().toISOString(),
    };
    this.pendingServerRequests.set(key, entry);

    if (threadId) {
      const st = this._ensureThreadState(threadId);
      st.updatedAt = entry.createdAt;
    }

    this.emit('approval_requested', entry);

    // Fire Bark push notification (skip hidden BTW threads)
    if (!threadId || !this.isHiddenThread(threadId)) {
      if (kind === 'user_input') {
        notifyCodexEvent('user_input', {
          title: 'Codex 等待你的回答',
          body: summary,
          threadId: threadId || '',
        }).catch(() => {});
      } else if (kind === 'command_approval' || kind === 'file_approval' || kind === 'permissions_approval' || kind === 'mcp_elicitation') {
        const labelMap = {
          command_approval: 'Codex 请求执行命令',
          file_approval: 'Codex 请求修改文件',
          permissions_approval: 'Codex 请求扩展权限',
          mcp_elicitation: 'MCP 工具请求确认',
        };
        notifyCodexEvent('approval', {
          title: labelMap[kind] || 'Codex 请求审批',
          body: summary,
          threadId: threadId || '',
        }).catch(() => {});
      }
    }
  }

  _handleNotification(method, params) {
    const nowIso = new Date().toISOString();
    const threadId = params.threadId || params.thread?.id || null;
    const st = threadId ? this._ensureThreadState(threadId) : null;

    switch (method) {
      case 'thread/started':
      case 'thread/status/changed':
      case 'thread/name/updated':
      case 'thread/archived':
      case 'thread/unarchived':
      case 'thread/deleted':
      case 'thread/closed':
      case 'thread/reverted':
      case 'thread/compacted':
      case 'thread/settings/updated': {
        if (method === 'thread/started') {
          const src = String(params?.thread?.source || params?.source || '');
          const isExternalSource = src === 'vscode' || src === 'cli' || src === 'exec';
          const isTaggedBtw = params?.thread?.serviceName === 'codex-aw-btw'
            || params?.serviceName === 'codex-aw-btw'
            || params?.thread?.ephemeral === true
            || params?.ephemeral === true
            || (this._pendingHiddenStarts > 0 && !isExternalSource)
            || (threadId && this.isHiddenThread(threadId));
          if (isTaggedBtw) {
            if (threadId) {
              this.markHiddenThread(threadId);
              recordBtwThreadId(threadId);
            }
            break;
          }
        }
        if (st) {
          if (method === 'thread/status/changed' && params.status) {
            st.status = params.status.type || st.status;
            st.activeFlags = Array.isArray(params.status.activeFlags) ? params.status.activeFlags : [];
          }
          if (method === 'thread/reverted' || method === 'thread/compacted') {
            st.streamingItems = {};
            st.latestDiff = null;
            st.plan = null;
            if (method === 'thread/reverted') {
              st.activeTurnId = null;
              st.status = 'idle';
            }
          }
          if (method === 'thread/deleted') {
            this.threadStates.delete(threadId);
            this.loadedThreadLru.delete(threadId);
            this._clearPendingApprovals((e) => e.threadId === threadId, 'thread_deleted');
          } else {
            if (method === 'thread/closed') {
              this.loadedThreadLru.delete(threadId);
            }
            st.updatedAt = nowIso;
          }
        } else if (method === 'thread/deleted' && threadId) {
          this.loadedThreadLru.delete(threadId);
          this._clearPendingApprovals((e) => e.threadId === threadId, 'thread_deleted');
        }
        this.emit('thread_updated', {
          method,
          threadId,
          params,
          timestamp: nowIso,
        });
        break;
      }

      case 'turn/started': {
        const turn = params.turn || {};
        if (threadId) this._touchLoadedThread(threadId);
        if (st) {
          st.activeTurnId = turn.id || null;
          st.status = 'active';
          st.streamingItems = {};
          st.updatedAt = nowIso;
        }
        this.emit('turn_started', {
          threadId,
          turnId: turn.id || null,
          turn,
          timestamp: nowIso,
        });
        break;
      }

      case 'turn/completed': {
        const turn = params.turn || {};
        if (threadId) this._touchLoadedThread(threadId);
        let finalReplyPreview = '';
        if (st) {
          for (const item of Object.values(st.streamingItems)) {
            if (item.type === 'agentMessage' && item.text) {
              finalReplyPreview = item.text;
            }
          }
          const isCurrentTurn = st.activeTurnId === turn.id || !turn.id || !st.activeTurnId;
          if (isCurrentTurn) {
            st.activeTurnId = null;
            st.status = turn.status === 'failed' ? 'systemError' : 'idle';
            st.streamingItems = {};
          }
          st.lastTurn = {
            id: turn.id || null,
            status: turn.status || 'completed',
            error: turn.error || null,
            completedAt: nowIso,
          };
          st.lastFinishedAt = nowIso;
          st.lastFinishedAtMs = Date.now();
          st.lastFinishedStatus = turn.status || 'completed';
          st.updatedAt = nowIso;
        }
        if (threadId) {
          this._clearPendingApprovals(
            (e) => e.threadId === threadId && (!turn.id || !e.turnId || e.turnId === turn.id),
            'turn_completed',
          );
        }
        if (!finalReplyPreview && Array.isArray(turn.items)) {
          for (let i = turn.items.length - 1; i >= 0; i -= 1) {
            const it = turn.items[i];
            if (it?.type === 'agentMessage' && it.text) {
              finalReplyPreview = it.text;
              break;
            }
          }
        }

        this.emit('turn_completed', {
          threadId,
          turnId: turn.id || null,
          turn,
          timestamp: nowIso,
        });

        // Bark notification for main threads (skip hidden BTW side-question threads)
        if (!this.isHiddenThread(threadId)) {
          if (turn.status === 'failed') {
            const errMsg = turn.error?.message || '任务执行失败';
            notifyCodexEvent('error', {
              title: 'Codex 任务出错',
              body: errMsg.slice(0, 260),
              threadId: threadId || '',
            }).catch(() => {});
          } else if (turn.status !== 'interrupted') {
            const preview = String(finalReplyPreview || '当前轮次已完成回复').replace(/\s+/g, ' ').trim();
            notifyCodexEvent('complete', {
              title: 'Codex 回复已完成',
              body: preview.slice(0, 260),
              threadId: threadId || '',
            }).catch(() => {});
          }
        }
        break;
      }

      case 'item/started': {
        const item = params.item || {};
        const itemId = item.id || null;
        if (st && itemId) {
          const prev = st.streamingItems[itemId] || {};
          const itemSummary = Array.isArray(item.summary) ? item.summary.join('\n') : '';
          const itemContent = Array.isArray(item.content) ? item.content.join('\n') : '';
          st.streamingItems[itemId] = {
            ...prev,
            id: itemId,
            type: item.type || prev.type || 'unknown',
            status: item.status || prev.status || 'inProgress',
            text: (typeof item.text === 'string' && item.text.length >= (prev.text || '').length)
              ? item.text
              : (prev.text || item.text || ''),
            reasoningSummary: (itemSummary.length >= (prev.reasoningSummary || '').length)
              ? itemSummary
              : (prev.reasoningSummary || itemSummary),
            reasoningText: (itemContent.length >= (prev.reasoningText || '').length)
              ? itemContent
              : (prev.reasoningText || itemContent),
            commandOutput: (typeof item.aggregatedOutput === 'string' && item.aggregatedOutput.length >= (prev.commandOutput || '').length)
              ? item.aggregatedOutput
              : (prev.commandOutput || item.aggregatedOutput || ''),
            fileOutput: prev.fileOutput || '',
            patch: prev.patch || '',
            raw: item,
          };
          st.updatedAt = nowIso;
        }
        this.emit('item_started', {
          threadId,
          turnId: params.turnId || null,
          itemId,
          item,
          startedAtMs: params.startedAtMs || Date.now(),
          timestamp: nowIso,
        });
        break;
      }

      case 'item/completed': {
        const item = params.item || {};
        const itemId = item.id || null;
        if (st && itemId) {
          const prev = st.streamingItems[itemId] || {};
          const itemSummary = Array.isArray(item.summary) ? item.summary.join('\n') : '';
          const itemContent = Array.isArray(item.content) ? item.content.join('\n') : '';
          st.streamingItems[itemId] = {
            ...prev,
            id: itemId,
            type: item.type || prev.type || 'unknown',
            status: item.status || 'completed',
            text: item.text ?? prev.text ?? '',
            reasoningSummary: itemSummary || prev.reasoningSummary || '',
            reasoningText: itemContent || prev.reasoningText || '',
            commandOutput: item.aggregatedOutput ?? prev.commandOutput ?? '',
            raw: item,
          };
          st.updatedAt = nowIso;
        }
        this.emit('item_completed', {
          threadId,
          turnId: params.turnId || null,
          itemId,
          item,
          completedAtMs: params.completedAtMs || Date.now(),
          timestamp: nowIso,
        });
        break;
      }

      case 'item/agentMessage/delta':
      case 'item/plan/delta':
      case 'item/commandExecution/outputDelta':
      case 'item/fileChange/outputDelta':
      case 'item/fileChange/patchUpdated':
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/summaryPartAdded':
      case 'item/reasoning/textDelta':
      case 'item/mcpToolCall/progress': {
        const itemId = params.itemId || null;
        const deltaKindMap = {
          'item/agentMessage/delta': 'agentMessage',
          'item/plan/delta': 'plan',
          'item/commandExecution/outputDelta': 'commandOutput',
          'item/fileChange/outputDelta': 'fileChangeOutput',
          'item/fileChange/patchUpdated': 'fileChangePatch',
          'item/reasoning/summaryTextDelta': 'reasoningSummary',
          'item/reasoning/summaryPartAdded': 'reasoningSummaryPart',
          'item/reasoning/textDelta': 'reasoningText',
          'item/mcpToolCall/progress': 'mcpProgress',
        };
        const deltaKind = deltaKindMap[method] || 'unknown';
        const deltaText = typeof params.delta === 'string'
          ? params.delta
          : (typeof params.message === 'string' ? params.message : '');

        if (st && itemId) {
          const cur = st.streamingItems[itemId] || {
            id: itemId,
            type: deltaKind,
            status: 'inProgress',
            text: '',
            reasoningSummary: '',
            reasoningText: '',
            commandOutput: '',
            fileOutput: '',
            patch: '',
          };
          if (deltaKind === 'agentMessage' || deltaKind === 'plan') cur.text += deltaText;
          else if (deltaKind === 'commandOutput') cur.commandOutput += deltaText;
          else if (deltaKind === 'fileChangeOutput') cur.fileOutput += deltaText;
          else if (deltaKind === 'fileChangePatch') cur.patch = params.patch || params.diff || cur.patch;
          else if (deltaKind === 'reasoningSummary') cur.reasoningSummary += deltaText;
          else if (deltaKind === 'reasoningSummaryPart') cur.reasoningSummary += '\n';
          else if (deltaKind === 'reasoningText') cur.reasoningText += deltaText;
          st.streamingItems[itemId] = cur;
          st.updatedAt = nowIso;
        }

        this.emit('item_delta', {
          threadId,
          turnId: params.turnId || null,
          itemId,
          kind: deltaKind,
          method,
          delta: deltaText,
          params,
          timestamp: nowIso,
        });
        break;
      }

      case 'turn/plan/updated': {
        const payload = {
          threadId,
          turnId: params.turnId || null,
          explanation: params.explanation || null,
          plan: Array.isArray(params.plan) ? params.plan : [],
          timestamp: nowIso,
        };
        if (st) {
          st.plan = payload;
          st.updatedAt = nowIso;
        }
        this.emit('plan_updated', payload);
        break;
      }

      case 'turn/diff/updated': {
        const payload = {
          threadId,
          turnId: params.turnId || null,
          diff: String(params.diff || ''),
          timestamp: nowIso,
        };
        if (st) {
          st.latestDiff = payload;
          st.updatedAt = nowIso;
        }
        this.emit('diff_updated', payload);
        break;
      }

      case 'thread/tokenUsage/updated': {
        const payload = {
          threadId,
          turnId: params.turnId || null,
          tokenUsage: params.tokenUsage || null,
          timestamp: nowIso,
        };
        if (st) {
          st.tokenUsage = params.tokenUsage || null;
          st.updatedAt = nowIso;
        }
        this.emit('token_usage', payload);
        break;
      }

      case 'account/rateLimits/updated': {
        const snap = normalizeRateLimitsPayload(params);
        const prevSnap = this.latestRateLimitsSnapshot;
        const mergedByLimitId = snap?.rateLimitsByLimitId
          ? { ...(prevSnap?.rateLimitsByLimitId || {}), ...snap.rateLimitsByLimitId }
          : (prevSnap?.rateLimitsByLimitId || null);
        const primary = snap?.rateLimits || params.rateLimits || params;
        this.latestRateLimits = primary;
        this.latestRateLimitsSnapshot = {
          rateLimits: primary,
          rateLimitsByLimitId: mergedByLimitId,
          ordinaryUsageAllowed: snap?.ordinaryUsageAllowed ?? prevSnap?.ordinaryUsageAllowed ?? null,
          accountId: snap?.accountId ?? prevSnap?.accountId ?? null,
          rateLimitResetCredits: snap?.rateLimitResetCredits ?? prevSnap?.rateLimitResetCredits ?? null,
          updatedAt: nowIso,
        };
        this.emit('rate_limits', {
          ...this.latestRateLimitsSnapshot,
          timestamp: nowIso,
        });
        break;
      }

      case 'serverRequest/resolved': {
        const key = String(params.requestId);
        const existing = this.pendingServerRequests.get(key);
        if (existing) {
          this.pendingServerRequests.delete(key);
          this.emit('approval_resolved', {
            requestId: existing.requestId,
            threadId: params.threadId || existing.threadId,
            turnId: existing.turnId,
            itemId: existing.itemId,
            kind: existing.kind,
            source: 'remote',
            timestamp: nowIso,
          });
        } else {
          this.emit('approval_resolved', {
            requestId: params.requestId,
            threadId: params.threadId || null,
            source: 'remote',
            timestamp: nowIso,
          });
        }
        break;
      }

      case 'error': {
        const payload = {
          threadId,
          turnId: params.turnId || null,
          error: params.error || { message: 'Unknown Codex error' },
          willRetry: Boolean(params.willRetry),
          timestamp: nowIso,
        };
        if (this.listenerCount('error') > 0) {
          this.emit('error', payload);
        }
        if (!payload.willRetry && (!threadId || !this.isHiddenThread(threadId))) {
          notifyCodexEvent('error', {
            title: 'Codex 运行异常',
            body: String(payload.error?.message || '发生未知错误').slice(0, 260),
            threadId: threadId || '',
          }).catch(() => {});
        }
        break;
      }

      default:
        break;
    }
  }

  // --- ServerRequest Response ---

  async respondToServerRequest(requestId, resultOrError) {
    const key = String(requestId);
    const entry = this.pendingServerRequests.get(key);
    if (!entry) {
      throw new Error(`未找到待处理请求: ${requestId}（可能已被其他端处理或已过期）`);
    }

    const wireId = entry.requestId;
    let payload;
    if (resultOrError && typeof resultOrError === 'object' && 'error' in resultOrError && resultOrError.error) {
      payload = {
        jsonrpc: '2.0',
        id: wireId,
        error: {
          code: Number(resultOrError.error.code ?? -32000),
          message: String(resultOrError.error.message || 'Rejected by user'),
          ...(resultOrError.error.data !== undefined ? { data: resultOrError.error.data } : {}),
        },
      };
    } else {
      const result = (resultOrError && typeof resultOrError === 'object' && 'result' in resultOrError && Object.keys(resultOrError).length === 1)
        ? resultOrError.result
        : resultOrError;
      payload = {
        jsonrpc: '2.0',
        id: wireId,
        result,
      };
    }

    this._sendRaw(payload);
    this.pendingServerRequests.delete(key);

    const resolvedEvent = {
      requestId: wireId,
      threadId: entry.threadId,
      turnId: entry.turnId,
      itemId: entry.itemId,
      kind: entry.kind,
      source: 'local',
      timestamp: new Date().toISOString(),
    };
    this.emit('approval_resolved', resolvedEvent);
    return { ok: true, ...resolvedEvent };
  }

  // --- Codex v2 JSON-RPC Client Methods ---

  async listThreads(params = {}) {
    const wire = compactObject(params);
    const autoInjectedUseStateDbOnly = wire.useStateDbOnly === undefined && this._supportsUseStateDbOnly !== false;
    if (autoInjectedUseStateDbOnly) {
      wire.useStateDbOnly = true;
    }
    try {
      return await this.request('thread/list', wire);
    } catch (err) {
      if (autoInjectedUseStateDbOnly && isUnsupportedParamError(err, 'useStateDbOnly')) {
        this._supportsUseStateDbOnly = false;
        delete wire.useStateDbOnly;
        return this.request('thread/list', wire);
      }
      throw err;
    }
  }

  async readThread(threadId, { includeTurns = true } = {}) {
    if (!threadId) throw new Error('threadId 不能为空');
    const tid = String(threadId);
    const res = await this.request('thread/read', { threadId: tid, includeTurns: Boolean(includeTurns) });
    if (includeTurns) this._touchLoadedThread(tid);
    return res;
  }

  async listThreadTurns(threadId, { limit, cursor, sortDirection, itemsView } = {}) {
    if (!threadId) throw new Error('threadId 不能为空');
    const wire = compactObject({
      threadId: String(threadId),
      limit: limit !== undefined && limit !== null ? Number(limit) : undefined,
      cursor: cursor || undefined,
      sortDirection: sortDirection || undefined,
      itemsView: itemsView || undefined,
    });
    try {
      return await this.request('thread/turns/list', wire);
    } catch (err) {
      if (isMethodNotSupportedError(err)) {
        this._supportsPaginatedHistory = false;
      }
      throw err;
    }
  }

  async listThreadItems(threadId, { turnId, limit, cursor, sortDirection, deferOutput } = {}) {
    if (!threadId) throw new Error('threadId 不能为空');
    const wire = compactObject({
      threadId: String(threadId),
      turnId: turnId || undefined,
      limit: limit !== undefined && limit !== null ? Number(limit) : undefined,
      cursor: cursor || undefined,
      sortDirection: sortDirection || undefined,
      deferOutput: deferOutput || undefined,
    });
    try {
      return await this.request('thread/items/list', wire);
    } catch (err) {
      if (isMethodNotSupportedError(err)) {
        this._supportsPaginatedHistory = false;
      }
      throw err;
    }
  }

  async startThread(params = {}) {
    const isHidden = Boolean(params._hiddenBtw || params.serviceName === 'codex-aw-btw' || params.ephemeral === true);
    const wire = compactObject({
      cwd: params.cwd,
      model: params.model || undefined,
      modelProvider: params.modelProvider,
      sandbox: toSandboxMode(params.sandbox),
      approvalPolicy: params.approvalPolicy,
      approvalsReviewer: params.approvalsReviewer,
      baseInstructions: params.baseInstructions,
      developerInstructions: params.developerInstructions,
      personality: params.personality,
      ephemeral: params.ephemeral,
      config: params.config,
      serviceTier: params.serviceTier,
      serviceName: params.serviceName,
    });
    if (isHidden) this._pendingHiddenStarts += 1;
    try {
      const res = await this.request('thread/start', wire);
      if (res?.thread?.id) {
        if (isHidden) {
          this.markHiddenThread(res.thread.id);
          recordBtwThreadId(res.thread.id);
        }
        this._ensureThreadState(res.thread.id);
        this._touchLoadedThread(res.thread.id);
      }
      return res;
    } finally {
      if (isHidden) this._pendingHiddenStarts = Math.max(0, this._pendingHiddenStarts - 1);
    }
  }

  async resumeThread(threadId, params = {}) {
    if (!threadId) throw new Error('threadId 不能为空');
    const wire = compactObject({
      threadId: String(threadId),
      cwd: params.cwd,
      model: params.model || undefined,
      modelProvider: params.modelProvider,
      sandbox: toSandboxMode(params.sandbox),
      approvalPolicy: params.approvalPolicy,
      approvalsReviewer: params.approvalsReviewer,
      baseInstructions: params.baseInstructions,
      developerInstructions: params.developerInstructions,
      personality: params.personality,
      excludeTurns: params.excludeTurns,
      config: params.config,
      serviceTier: params.serviceTier,
    });
    const res = await this.request('thread/resume', wire);
    this._ensureThreadState(threadId);
    this._touchLoadedThread(threadId);
    return res;
  }

  async forkThread(threadId, params = {}) {
    if (!threadId) throw new Error('threadId 不能为空');
    const wire = compactObject({
      threadId: String(threadId),
      cwd: params.cwd,
      model: params.model || undefined,
      modelProvider: params.modelProvider,
      sandbox: toSandboxMode(params.sandbox),
      approvalPolicy: params.approvalPolicy,
      baseInstructions: params.baseInstructions,
      developerInstructions: params.developerInstructions,
      ephemeral: params.ephemeral,
      excludeTurns: params.excludeTurns,
      lastTurnId: params.lastTurnId,
      config: params.config,
      serviceTier: params.serviceTier,
    });
    const res = await this.request('thread/fork', wire);
    if (res?.thread?.id) {
      this._ensureThreadState(res.thread.id);
      this._touchLoadedThread(res.thread.id);
    }
    return res;
  }

  async archiveThread(threadId) {
    if (!threadId) throw new Error('threadId 不能为空');
    return this.request('thread/archive', { threadId: String(threadId) });
  }

  async unarchiveThread(threadId) {
    if (!threadId) throw new Error('threadId 不能为空');
    return this.request('thread/unarchive', { threadId: String(threadId) });
  }

  async deleteThread(threadId) {
    if (!threadId) throw new Error('threadId 不能为空');
    const tid = String(threadId);
    const res = await this.request('thread/delete', { threadId: tid });
    this.threadStates.delete(tid);
    this.loadedThreadLru.delete(tid);
    this._clearPendingApprovals((e) => e.threadId === tid, 'thread_deleted');
    return res;
  }

  async setThreadName(threadId, name) {
    if (!threadId) throw new Error('threadId 不能为空');
    return this.request('thread/name/set', { threadId: String(threadId), name: String(name || '').trim() });
  }

  async compactThread(threadId) {
    if (!threadId) throw new Error('threadId 不能为空');
    const tid = String(threadId);
    const res = await this.request('thread/compact/start', { threadId: tid });
    this._clearThreadVisualState(tid);
    return res;
  }

  async revertThread(threadId, beforeTurnId) {
    if (!threadId || !beforeTurnId) throw new Error('threadId 与 beforeTurnId 不能为空');
    const tid = String(threadId);
    const res = await this.request('thread/revert', {
      threadId: tid,
      beforeTurnId: String(beforeTurnId),
    });
    this._clearThreadVisualState(tid);
    const st = this.threadStates.get(tid);
    if (st) {
      st.activeTurnId = null;
      st.status = 'idle';
    }
    return res;
  }

  async listLoadedThreads(params = {}) {
    return this.request('thread/loaded/list', compactObject(params));
  }

  async unsubscribeThread(threadId) {
    if (!threadId) return null;
    const tid = String(threadId);
    this.loadedThreadLru.delete(tid);
    try {
      return await this.request('thread/unsubscribe', { threadId: tid });
    } catch {
      return null;
    }
  }

  async startTurn(threadId, params = {}) {
    if (!threadId) throw new Error('threadId 不能为空');
    const normalizedInput = normalizeTurnInput(params.input ?? params.text ?? '');
    if (!normalizedInput.length) throw new Error('输入内容不能为空');

    const wire = compactObject({
      threadId: String(threadId),
      input: normalizedInput,
      cwd: params.cwd,
      model: params.model || undefined,
      effort: params.effort || undefined,
      approvalPolicy: params.approvalPolicy,
      approvalsReviewer: params.approvalsReviewer,
      sandboxPolicy: toSandboxPolicy(params.sandboxPolicy ?? params.sandbox),
      personality: params.personality,
      summary: params.summary,
      outputSchema: params.outputSchema,
      serviceTier: params.serviceTier,
      clientUserMessageId: params.clientUserMessageId,
    });
    const res = await this.request('turn/start', wire);
    const st = this._ensureThreadState(threadId);
    this._touchLoadedThread(threadId);
    if (res?.turn?.id) {
      st.activeTurnId = res.turn.id;
      st.status = 'active';
    }
    return res;
  }

  async steerTurn(threadId, params = {}) {
    if (!threadId) throw new Error('threadId 不能为空');
    const st = this.threadStates.get(threadId);
    const expectedTurnId = params.expectedTurnId || st?.activeTurnId;
    if (!expectedTurnId) {
      throw new Error('当前线程没有运行中的轮次可供 steer');
    }
    const normalizedInput = normalizeTurnInput(params.input ?? params.text ?? '');
    if (!normalizedInput.length) throw new Error('输入内容不能为空');
    return this.request('turn/steer', compactObject({
      threadId: String(threadId),
      expectedTurnId: String(expectedTurnId),
      input: normalizedInput,
      clientUserMessageId: params.clientUserMessageId,
    }));
  }

  async interruptTurn(threadId, turnId = null) {
    if (!threadId) throw new Error('threadId 不能为空');
    const st = this.threadStates.get(threadId);
    const targetTurnId = turnId || st?.activeTurnId;
    if (!targetTurnId) {
      throw new Error('当前线程没有运行中的轮次可中断');
    }
    return this.request('turn/interrupt', {
      threadId: String(threadId),
      turnId: String(targetTurnId),
    });
  }

  async startReview(threadId, { target = { type: 'uncommittedChanges' }, delivery = null } = {}) {
    if (!threadId) throw new Error('threadId 不能为空');
    return this.request('review/start', compactObject({
      threadId: String(threadId),
      target,
      delivery,
    }));
  }

  async listModels(params = {}) {
    const {
      fresh = false,
      paginate = true,
      includeHidden = false,
      modelProvider,
      limit,
      cursor,
    } = params || {};

    const canUseCache = !fresh && !cursor && !modelProvider && !limit
      && this.modelsCache.fetchedAt > 0
      && this.modelsCache.includeHidden === Boolean(includeHidden)
      && (Date.now() - this.modelsCache.fetchedAt) < MODELS_CACHE_TTL_MS
      && this.modelsCache.models.length > 0;
    if (canUseCache) {
      return {
        data: this.modelsCache.models,
        nextCursor: null,
        fetchedAt: new Date(this.modelsCache.fetchedAt).toISOString(),
        cached: true,
      };
    }

    const collected = [];
    let nextCursor = cursor || null;
    let pages = 0;
    do {
      const rpcParams = compactObject({
        includeHidden: includeHidden ? true : undefined,
        modelProvider,
        limit,
        cursor: nextCursor || undefined,
      });
      const res = await this.request('model/list', rpcParams);
      const pageItems = Array.isArray(res?.data)
        ? res.data
        : (Array.isArray(res?.models) ? res.models : []);
      collected.push(...pageItems);
      nextCursor = res?.nextCursor || null;
      pages += 1;
    } while (paginate && nextCursor && pages < MAX_MODEL_LIST_PAGES);

    const normalized = normalizeModelCatalog(collected);
    const fetchedAtMs = Date.now();
    if (!cursor && !modelProvider && !limit) {
      this.modelsCache = {
        models: normalized,
        fetchedAt: fetchedAtMs,
        includeHidden: Boolean(includeHidden),
      };
    }
    return {
      data: normalized,
      nextCursor,
      fetchedAt: new Date(fetchedAtMs).toISOString(),
      cached: false,
    };
  }

  async listSkills(params = {}) {
    return this.request('skills/list', compactObject(params));
  }

  async listMcpServers(params = {}) {
    return this.request('mcpServerStatus/list', compactObject(params));
  }

  async readRateLimits() {
    const res = await this.request('account/rateLimits/read');
    const snap = normalizeRateLimitsPayload(res);
    if (snap) {
      if (snap.rateLimits) {
        this.latestRateLimits = snap.rateLimits;
      }
      this.latestRateLimitsSnapshot = snap;
      return { ...res, ...snap };
    }
    if (res?.rateLimits) {
      this.latestRateLimits = res.rateLimits;
    }
    return res;
  }

  async readUsage() {
    return this.request('account/usage/read');
  }

  async readConfig(params = {}) {
    return this.request('config/read', compactObject(params));
  }

  async fuzzyFileSearch({ query, roots, cancellationToken } = {}) {
    if (!query || !Array.isArray(roots) || !roots.length) {
      throw new Error('fuzzyFileSearch 需要 query 与非空 roots 数组');
    }
    return this.request('fuzzyFileSearch', compactObject({
      query: String(query),
      roots: roots.map((r) => path.resolve(String(r))),
      cancellationToken,
    }));
  }
}

export const codexBridge = new CodexBridge();
