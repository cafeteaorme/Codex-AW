import { EventEmitter } from 'node:events';
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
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
const MAX_STDOUT_BUF_CHARS = 16 * 1024 * 1024;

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
    this.stdoutBuf = '';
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
        updatedAt: new Date().toISOString(),
      };
      this.threadStates.set(threadId, st);
    }
    return st;
  }

  _setStatus(state, extra = {}) {
    this.state = state;
    if ('mode' in extra) this.mode = extra.mode;
    if ('lastError' in extra) this.lastError = extra.lastError;
    if (state === 'connected') {
      this.connectedAt = new Date().toISOString();
      this.reconnectAttempts = 0;
      this.lastError = null;
    }
    this.emit('status', this.getStatus());
  }

  getStatus() {
    let activeTurnsCount = 0;
    for (const st of this.threadStates.values()) {
      if (st.activeTurnId) activeTurnsCount += 1;
    }
    return {
      state: this.state,
      mode: this.mode,
      pid: this.child?.pid || null,
      connectedAt: this.connectedAt,
      serverInfo: this.serverInfo,
      reconnectAttempts: this.reconnectAttempts,
      lastError: this.lastError,
      pendingApprovalsCount: this.pendingServerRequests.size,
      activeTurnsCount,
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

  _enqueueLifecycle(fn) {
    const run = this._lifecycleTail.then(fn, fn);
    this._lifecycleTail = run.then(() => {}, () => {});
    return run;
  }

  async ensureConnected() {
    if (this.state === 'connected' && this.child && !this.child.killed) {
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
      if (!opts.forceMode && this.state === 'connected' && this.child && !this.child.killed) {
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
        const proxyArgs = ['app-server', 'proxy'];
        if (process.env.CODEX_APP_SERVER_SOCK) {
          proxyArgs.push('--sock', sockPath);
        }
        try {
          await this._spawnAndHandshake(proxyArgs, 'daemon', epoch);
          if (isStale()) {
            await this._killChild(true);
            return this.getStatus();
          }
          return this.getStatus();
        } catch (err) {
          if (isStale()) {
            await this._killChild(true);
            return this.getStatus();
          }
          daemonFailure = `daemon proxy 连接失败: ${err?.message || err}`;
          await this._killChild(true);
          if (forceMode === 'daemon') {
            this._setStatus('error', { mode: null, lastError: daemonFailure });
            throw new Error(daemonFailure);
          }
        }
      } else if (forceMode === 'daemon') {
        const msg = daemonFailure || `未检测到共享 Daemon Socket: ${sockPath}`;
        this._setStatus('error', { mode: null, lastError: msg });
        throw new Error(msg);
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

  async _spawnAndHandshake(args, mode, epoch = this._connectEpoch) {
    await this._killChild(true);
    if (epoch !== this._connectEpoch || this.isShuttingDown) {
      throw new Error('连接已被新的重连或关闭操作中止');
    }

    this.stdoutBuf = '';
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
      this._rejectAllPending(new Error(reason));
      this._clearPendingApprovals(null, 'disconnect');
      this._clearTransientThreadStates();
      if (!this.isShuttingDown && this.state === 'connected') {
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
      this._rejectAllPending(new Error(reason));
      this._clearPendingApprovals(null, 'disconnect');
      this._clearTransientThreadStates();
      if (!this.isShuttingDown && this.state === 'connected') {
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
    const child = this.child;
    if (!child) return;
    this.child = null;
    this._rejectAllPending(new Error(silent ? '连接已重置' : '连接已关闭'));

    try {
      child.stdin?.end();
    } catch {}

    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        resolve();
      };
      child.once('exit', done);
      child.once('close', done);
      try {
        child.kill('SIGTERM');
      } catch {
        done();
        return;
      }
      const killTimer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        done();
      }, 2000);
      if (typeof killTimer.unref === 'function') killTimer.unref();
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
    if (!this.child || !this.child.stdin || !this.child.stdin.writable) {
      throw new Error('Codex app-server 尚未连接');
    }
    this.child.stdin.write(`${JSON.stringify(msg)}\n`);
  }

  _rawRequest(method, params, timeoutMs = DEFAULT_RPC_TIMEOUT_MS) {
    const id = this.nextId++;
    const payload = { jsonrpc: '2.0', id, method };
    if (params !== undefined) payload.params = params;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpc.delete(id);
        reject(new Error(`Codex RPC 超时 (${method}, ${timeoutMs}ms)`));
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
    this.stdoutBuf += chunk;
    if (this.stdoutBuf.length > MAX_STDOUT_BUF_CHARS) {
      console.warn(`[codex-bridge] stdout buffer exceeded ${MAX_STDOUT_BUF_CHARS} chars; resetting buffer`);
      this.stdoutBuf = '';
      return;
    }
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
  }

  _handleIncomingMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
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
          const isTaggedBtw = params?.thread?.serviceName === 'codex-aw-btw'
            || params?.serviceName === 'codex-aw-btw'
            || params?.thread?.ephemeral === true
            || params?.ephemeral === true
            || this._pendingHiddenStarts > 0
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
            this._clearPendingApprovals((e) => e.threadId === threadId, 'thread_deleted');
          } else {
            st.updatedAt = nowIso;
          }
        } else if (method === 'thread/deleted' && threadId) {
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
          st.streamingItems[itemId] = {
            ...prev,
            id: itemId,
            type: item.type || prev.type || 'unknown',
            status: item.status || 'completed',
            text: item.text ?? prev.text ?? '',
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
        this.latestRateLimits = params.rateLimits || params;
        this.emit('rate_limits', {
          rateLimits: this.latestRateLimits,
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
    return this.request('thread/list', compactObject(params));
  }

  async readThread(threadId, { includeTurns = true } = {}) {
    if (!threadId) throw new Error('threadId 不能为空');
    return this.request('thread/read', { threadId: String(threadId), includeTurns: Boolean(includeTurns) });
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
    });
    const res = await this.request('thread/fork', wire);
    if (res?.thread?.id) {
      this._ensureThreadState(res.thread.id);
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
    return this.request('model/list', compactObject(params));
  }

  async listSkills(params = {}) {
    return this.request('skills/list', compactObject(params));
  }

  async listMcpServers(params = {}) {
    return this.request('mcpServerStatus/list', compactObject(params));
  }

  async readRateLimits() {
    const res = await this.request('account/rateLimits/read');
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
