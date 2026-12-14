import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

export const CONFIG_DIR = process.env.CODEX_LAN_CONFIG_DIR
  ? path.resolve(process.env.CODEX_LAN_CONFIG_DIR)
  : path.join(os.homedir(), '.config', 'codex-lan');
export const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');
export const SESSIONS_FILE = path.join(CONFIG_DIR, 'auth-sessions.json');
export const UPLOADS_DIR = path.join(CONFIG_DIR, 'uploads');
export const ANNOTATIONS_CACHE_FILE = path.join(CONFIG_DIR, 'annotations-cache.json');
export const BTW_THREADS_INDEX_FILE = path.join(CONFIG_DIR, 'btw-thread-ids.json');
export const BTW_THREADS_DIR = path.join(CONFIG_DIR, 'btw-threads');
export const SEARCH_DB_FILE = path.join(CONFIG_DIR, 'search.db');

const DEFAULT_PORT = Number(process.env.CODEX_LAN_PORT || 8788);
const SESSION_TTL_MS = 365 * 24 * 60 * 60 * 1000; // 365-day one-time device login
const MAX_LOGIN_FAILS = 6;
const LOCKOUT_MS = 30 * 1000;

const loginAttempts = new Map(); // ip -> { count, until }
let sharedSyncAdapter = null;

export function registerSharedSyncAdapter(adapter) {
  sharedSyncAdapter = adapter && typeof adapter === 'object' ? adapter : null;
}

function normalizeBarkEvents(bark = {}, fallbackBark = {}) {
  const inEv = bark?.events && typeof bark.events === 'object' ? bark.events : {};
  const fbEv = fallbackBark?.events && typeof fallbackBark.events === 'object' ? fallbackBark.events : {};
  const resolveFlag = (evKey, legacyKey) => {
    if (typeof inEv[evKey] === 'boolean') return inEv[evKey];
    if (typeof bark?.[legacyKey] === 'boolean') return bark[legacyKey];
    if (typeof fbEv[evKey] === 'boolean') return fbEv[evKey];
    if (typeof fallbackBark?.[legacyKey] === 'boolean') return fallbackBark[legacyKey];
    return true;
  };
  return {
    complete: resolveFlag('complete', 'notifyOnComplete'),
    approval: resolveFlag('approval', 'notifyOnApproval'),
    user_input: resolveFlag('user_input', 'notifyOnUserInput'),
    error: resolveFlag('error', 'notifyOnError'),
  };
}

function normalizeOptionalHttpUrl(raw) {
  const str = String(raw || '').trim();
  if (!str) return '';
  if (str.toLowerCase() === 'off' || str.toLowerCase() === 'none' || str.toLowerCase() === 'disabled') {
    return 'disabled';
  }
  try {
    const u = new URL(str);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function syncConfigFromShared() {
  if (!sharedSyncAdapter || typeof sharedSyncAdapter.read !== 'function') return null;
  try {
    const shared = sharedSyncAdapter.read();
    if (!shared || typeof shared !== 'object') return null;
    const cfg = readJsonSafe(CONFIG_FILE, null);
    if (!cfg) return null;

    let changed = false;
    const next = { ...cfg };

    // 1. Bidirectional pinnedWorkspaces sync (newer timestamp wins, or seed if local has none)
    if (Array.isArray(shared.pinnedWorkspaces) && shared.pinnedWorkspaces.length > 0) {
      const sharedTs = Date.parse(shared.pinnedWorkspacesUpdatedAt || '') || 0;
      const localTs = Date.parse(cfg.pinnedWorkspacesUpdatedAt || '') || 0;
      if (sharedTs > localTs) {
        next.pinnedWorkspaces = shared.pinnedWorkspaces.slice(0, 30);
        next.pinnedWorkspacesUpdatedAt = shared.pinnedWorkspacesUpdatedAt;
        changed = true;
      } else if (!localTs && Array.isArray(cfg.pinnedWorkspaces)) {
        const seen = new Set(cfg.pinnedWorkspaces.map((w) => (w?.path ? path.resolve(w.path) : '')).filter(Boolean));
        const merged = [...cfg.pinnedWorkspaces];
        for (const sw of shared.pinnedWorkspaces) {
          if (!sw?.path) continue;
          const norm = path.resolve(sw.path);
          if (!seen.has(norm)) {
            seen.add(norm);
            merged.push({ name: sw.name || path.basename(norm) || norm, path: norm });
          }
        }
        if (merged.length !== cfg.pinnedWorkspaces.length) {
          next.pinnedWorkspaces = merged.slice(0, 30);
          changed = true;
        }
      }
    }

    // 2. Bidirectional Bark sync (adopt shared Bark URL/settings when newer or local URL is empty)
    if (shared.bark && typeof shared.bark === 'object' && shared.bark.url) {
      const sharedBarkTs = Date.parse(shared.barkUpdatedAt || '') || 0;
      const localBarkTs = Date.parse(cfg.barkUpdatedAt || '') || 0;
      const localHasUrl = Boolean(cfg.bark?.url);
      if (sharedBarkTs > localBarkTs || (!localHasUrl && shared.bark.url)) {
        const mergedEvents = normalizeBarkEvents(shared.bark, cfg.bark || {});
        next.bark = {
          ...(cfg.bark || {}),
          enabled: typeof shared.bark.enabled === 'boolean' ? shared.bark.enabled : Boolean(cfg.bark?.enabled),
          url: String(shared.bark.url || '').trim(),
          events: mergedEvents,
          notifyOnComplete: mergedEvents.complete,
          notifyOnApproval: mergedEvents.approval,
          notifyOnUserInput: mergedEvents.user_input,
          notifyOnError: mergedEvents.error,
          sound: String(shared.bark.sound || cfg.bark?.sound || 'bell').trim(),
        };
        if (shared.barkUpdatedAt) next.barkUpdatedAt = shared.barkUpdatedAt;
        changed = true;
      }
    }

    if (changed) {
      writeJsonAtomic(CONFIG_FILE, next, 0o600);
    }
    return next;
  } catch {
    return null;
  }
}

function ensureDir(dir, mode = 0o700) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode });
  }
}

export function hashPin(pin, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(pin), salt, 64).toString('hex');
  return { salt, hash };
}

export function verifyPinHash(pin, salt, expectedHash) {
  if (!pin || !salt || !expectedHash) return false;
  const computed = crypto.scryptSync(String(pin), salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  if (computed.length !== expected.length) return false;
  return crypto.timingSafeEqual(computed, expected);
}

function readJsonSafe(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, data, mode = 0o600) {
  ensureDir(path.dirname(file), 0o700);
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode });
  fs.renameSync(tmp, file);
}

export function initConfig(initialPin = null) {
  ensureDir(CONFIG_DIR, 0o700);
  ensureDir(UPLOADS_DIR, 0o700);
  ensureDir(BTW_THREADS_DIR, 0o700);

  let cfg = readJsonSafe(CONFIG_FILE, null);
  if (!cfg) {
    const providedPin = initialPin || process.env.CODEX_LAN_INIT_PIN;
    const pin = providedPin || String(crypto.randomInt(100000, 999999));
    if (!providedPin) {
      console.log(`[codex-lan] 首次初始化，已生成随机初始访问口令: ${pin}（后续可通过网页设置或 codex-lan reset-pin 修改）`);
    }
    const { salt, hash } = hashPin(pin);
    const docsDir = path.join(os.homedir(), 'Documents');
    const defaultCwd = fs.existsSync(docsDir) ? docsDir : os.homedir();
    cfg = {
      version: 1,
      port: DEFAULT_PORT,
      host: '0.0.0.0',
      pinSalt: salt,
      pinHash: hash,
      defaultCwd,
      defaultModel: '',
      defaultEffort: 'medium',
      defaultSandbox: 'workspace-write',
      defaultApprovalPolicy: 'on-request',
      runningSendPolicy: 'steer',
      useSharedDaemon: true,
      autoStartDaemon: false,
      peerWorkbenchUrl: '',
      publicBaseUrl: '',
      quickPhrases: ['继续', '总结当前进度', '运行测试验证', '解释刚才的改动'],
      pinnedWorkspaces: [
        ...(fs.existsSync(docsDir) ? [{ name: 'Documents', path: docsDir }] : []),
        { name: 'Home', path: os.homedir() },
      ],
      recentWorkspaces: [],
      bark: {
        enabled: false,
        url: '',
        events: {
          complete: true,
          approval: true,
          user_input: true,
          error: true,
        },
        notifyOnComplete: true,
        notifyOnApproval: true,
        notifyOnUserInput: true,
        notifyOnError: true,
        sound: 'bell',
      },
      customPrompts: [
        { label: '项目巡检', text: '快速检查当前工作区 git status 和最近改动，给我一份简明摘要。' },
        { label: '只读分析', text: '先只读分析当前目录结构与核心文件，不要修改任何文件，给出架构说明。' },
        { label: '测试验证', text: '运行项目测试或校验脚本，定位所有失败项并汇总原因。' },
        { label: '代码审查', text: '请审查当前未提交改动中的边界条件、潜在 bug 与安全风险。' },
      ],
      uiPrefs: {
        theme: 'cobalt',
        style: 'pokespire',
        fontZoom: 100,
        sfxEnabled: true,
      },
      createdAt: new Date().toISOString(),
    };
    writeJsonAtomic(CONFIG_FILE, cfg, 0o600);
  }
  return cfg;
}

export function getConfig() {
  return initConfig();
}

export function saveConfig(patch) {
  const cfg = getConfig();
  const next = { ...cfg };
  const nowIso = new Date().toISOString();
  let pinnedTouched = false;
  let barkTouched = false;
  if (patch && typeof patch === 'object') {
    for (const [key, val] of Object.entries(patch)) {
      if (key === 'bark' && val && typeof val === 'object') {
        const events = normalizeBarkEvents(val, cfg.bark || {});
        next.bark = {
          ...(cfg.bark || {}),
          ...val,
          events,
          notifyOnComplete: events.complete,
          notifyOnApproval: events.approval,
          notifyOnUserInput: events.user_input,
          notifyOnError: events.error,
        };
        next.barkUpdatedAt = nowIso;
        barkTouched = true;
      } else if (key === 'uiPrefs' && val && typeof val === 'object') {
        next.uiPrefs = { ...(cfg.uiPrefs || {}), ...val };
      } else if (key === 'peerWorkbenchUrl' && typeof val === 'string') {
        next.peerWorkbenchUrl = normalizeOptionalHttpUrl(val);
      } else if (key === 'publicBaseUrl' && typeof val === 'string') {
        const norm = normalizeOptionalHttpUrl(val);
        next.publicBaseUrl = norm === 'disabled' ? '' : norm;
      } else if (key === 'pinnedWorkspaces' && Array.isArray(val)) {
        next.pinnedWorkspaces = val;
        next.pinnedWorkspacesUpdatedAt = nowIso;
        pinnedTouched = true;
      } else if (val !== undefined) {
        next[key] = val;
      }
    }
  }
  writeJsonAtomic(CONFIG_FILE, next, 0o600);
  if (pinnedTouched && sharedSyncAdapter && typeof sharedSyncAdapter.writePinned === 'function') {
    try { sharedSyncAdapter.writePinned(next.pinnedWorkspaces, next.pinnedWorkspacesUpdatedAt); } catch {}
  }
  if (barkTouched && sharedSyncAdapter && typeof sharedSyncAdapter.writeBark === 'function') {
    try { sharedSyncAdapter.writeBark(next.bark, next.barkUpdatedAt); } catch {}
  }
  return next;
}

export function setPin(newPin) {
  const str = String(newPin || '').trim();
  if (str.length < 4 || str.length > 64) {
    throw new Error('口令长度需在 4–64 位之间');
  }
  const { salt, hash } = hashPin(str);
  return saveConfig({ pinSalt: salt, pinHash: hash, pinUpdatedAt: new Date().toISOString() });
}

export function getPublicConfig() {
  const cfg = getConfig();
  const envPort = process.env.CODEX_LAN_PORT ? Number(process.env.CODEX_LAN_PORT) : null;
  const barkEvents = normalizeBarkEvents(cfg.bark);
  return {
    port: Number.isFinite(envPort) && envPort > 0 ? envPort : (cfg.port || DEFAULT_PORT),
    defaultCwd: cfg.defaultCwd,
    defaultModel: cfg.defaultModel || '',
    defaultEffort: cfg.defaultEffort || 'medium',
    defaultSandbox: cfg.defaultSandbox || 'workspace-write',
    defaultApprovalPolicy: cfg.defaultApprovalPolicy || 'on-request',
    runningSendPolicy: ['steer', 'queue', 'interrupt'].includes(cfg.runningSendPolicy)
      ? cfg.runningSendPolicy
      : 'steer',
    useSharedDaemon: cfg.useSharedDaemon !== false,
    autoStartDaemon: Boolean(cfg.autoStartDaemon),
    peerWorkbenchUrl: cfg.peerWorkbenchUrl || '',
    publicBaseUrl: cfg.publicBaseUrl || '',
    pinnedWorkspaces: Array.isArray(cfg.pinnedWorkspaces) ? cfg.pinnedWorkspaces : [],
    recentWorkspaces: Array.isArray(cfg.recentWorkspaces) ? cfg.recentWorkspaces : [],
    quickPhrases: Array.isArray(cfg.quickPhrases) && cfg.quickPhrases.length
      ? cfg.quickPhrases
      : ['继续', '总结当前进度', '运行测试验证', '解释刚才的改动'],
    bark: {
      enabled: Boolean(cfg.bark?.enabled),
      url: cfg.bark?.url || '',
      events: barkEvents,
      notifyOnComplete: barkEvents.complete,
      notifyOnApproval: barkEvents.approval,
      notifyOnUserInput: barkEvents.user_input,
      notifyOnError: barkEvents.error,
      sound: cfg.bark?.sound || 'bell',
    },
    customPrompts: Array.isArray(cfg.customPrompts) ? cfg.customPrompts : [],
    uiPrefs: {
      theme: cfg.uiPrefs?.theme || 'cobalt',
      style: cfg.uiPrefs?.style || 'pokespire',
      fontZoom: Number(cfg.uiPrefs?.fontZoom) || 100,
      sfxEnabled: cfg.uiPrefs?.sfxEnabled !== false,
    },
  };
}

export function recordRecentWorkspace(dirPath) {
  if (!dirPath) return [];
  const cfg = getConfig();
  const normalized = path.resolve(dirPath);
  const recent = [normalized, ...(cfg.recentWorkspaces || []).filter((p) => p !== normalized)].slice(0, 12);
  saveConfig({ recentWorkspaces: recent });
  return recent;
}

export function addPinnedWorkspace(name, dirPath) {
  if (!dirPath) throw new Error('工作区路径不能为空');
  const normalized = path.resolve(dirPath);
  const label = String(name || path.basename(normalized) || normalized).trim().slice(0, 60);
  const cfg = getConfig();
  const existing = (cfg.pinnedWorkspaces || []).filter((w) => w && path.resolve(w.path) !== normalized);
  const next = [{ name: label, path: normalized }, ...existing].slice(0, 24);
  saveConfig({ pinnedWorkspaces: next });
  return next;
}

export function removePinnedWorkspace(dirPath) {
  if (!dirPath) return getConfig().pinnedWorkspaces || [];
  const normalized = path.resolve(dirPath);
  const cfg = getConfig();
  const next = (cfg.pinnedWorkspaces || []).filter((w) => w && path.resolve(w.path) !== normalized);
  saveConfig({ pinnedWorkspaces: next });
  return next;
}

// --- Persistent Thread Annotations (pinned / starred / archived / rename / per-thread prefs) ---

export function loadAnnotationsCache() {
  return readJsonSafe(ANNOTATIONS_CACHE_FILE, {});
}

export function getAnnotation(threadId) {
  if (!threadId) return null;
  const all = loadAnnotationsCache();
  return all[threadId] || null;
}

export function upsertAnnotation(threadId, patch, opts = {}) {
  if (!threadId || !patch || typeof patch !== 'object') return null;
  const all = loadAnnotationsCache();
  const prev = all[threadId] || {};
  const next = { ...prev };
  if (typeof patch.pinned === 'boolean') next.pinned = patch.pinned;
  if (typeof patch.starred === 'boolean') next.starred = patch.starred;
  if (typeof patch.archived === 'boolean') next.archived = patch.archived;
  if (typeof patch.title === 'string') {
    const trimmed = patch.title.trim();
    if (trimmed) {
      next.title = trimmed;
      if (opts.manual !== false) next.titleManual = true;
    } else {
      delete next.title;
      next.titleManual = false;
    }
  }
  if (typeof patch.model === 'string') next.model = patch.model;
  if (typeof patch.effort === 'string') next.effort = patch.effort;
  if (typeof patch.sandbox === 'string') next.sandbox = patch.sandbox;
  if (typeof patch.approvalPolicy === 'string') next.approvalPolicy = patch.approvalPolicy;
  next.updatedAt = new Date().toISOString();
  all[threadId] = next;
  writeJsonAtomic(ANNOTATIONS_CACHE_FILE, all, 0o600);
  return next;
}

export function deleteAnnotation(threadId) {
  if (!threadId) return false;
  const all = loadAnnotationsCache();
  if (!(threadId in all)) return false;
  delete all[threadId];
  writeJsonAtomic(ANNOTATIONS_CACHE_FILE, all, 0o600);
  return true;
}

// --- Hidden BTW Codex Thread ID Registry & Per-Thread Store Helpers ---

export function loadBtwThreadIds() {
  const arr = readJsonSafe(BTW_THREADS_INDEX_FILE, []);
  return new Set(Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x) : []);
}

export function recordBtwThreadId(codexThreadId) {
  if (!codexThreadId) return;
  const id = String(codexThreadId).trim();
  if (!id) return;
  const arr = readJsonSafe(BTW_THREADS_INDEX_FILE, []);
  const list = Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x && x !== id) : [];
  list.unshift(id);
  writeJsonAtomic(BTW_THREADS_INDEX_FILE, list.slice(0, 1000), 0o600);
}

export function removeBtwThreadId(codexThreadId) {
  if (!codexThreadId) return;
  const id = String(codexThreadId).trim();
  const arr = readJsonSafe(BTW_THREADS_INDEX_FILE, []);
  const list = Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x && x !== id) : [];
  writeJsonAtomic(BTW_THREADS_INDEX_FILE, list, 0o600);
}

export function isBtwThreadId(codexThreadId) {
  if (!codexThreadId) return false;
  return loadBtwThreadIds().has(String(codexThreadId));
}

export function resolveBtwStorePath(mainThreadId) {
  const safeId = String(mainThreadId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 96);
  if (!safeId) return null;
  ensureDir(BTW_THREADS_DIR, 0o700);
  return path.join(BTW_THREADS_DIR, `${safeId}.json`);
}

export function loadBtwStore(mainThreadId) {
  const fp = resolveBtwStorePath(mainThreadId);
  if (!fp) return null;
  return readJsonSafe(fp, null);
}

export function saveBtwStore(mainThreadId, doc) {
  const fp = resolveBtwStorePath(mainThreadId);
  if (!fp) return null;
  const payload = {
    ...(doc || {}),
    mainThreadId: String(mainThreadId),
    updatedAt: new Date().toISOString(),
  };
  writeJsonAtomic(fp, payload, 0o600);
  return payload;
}

export function deleteBtwStore(mainThreadId) {
  const fp = resolveBtwStorePath(mainThreadId);
  if (!fp || !fs.existsSync(fp)) return false;
  try {
    fs.unlinkSync(fp);
    return true;
  } catch {
    return false;
  }
}

// --- Auth Sessions & Brute-Force Lockout ---

function loadAuthSessions() {
  const now = Date.now();
  const list = readJsonSafe(SESSIONS_FILE, []);
  return Array.isArray(list) ? list.filter((s) => s && s.expiresAt > now) : [];
}

function persistAuthSessions(list) {
  writeJsonAtomic(SESSIONS_FILE, list, 0o600);
}

export function checkLoginRateLimit(ip) {
  const key = ip || 'unknown';
  const entry = loginAttempts.get(key);
  if (!entry) return { allowed: true };
  if (entry.until && Date.now() < entry.until) {
    return { allowed: false, retryAfterSec: Math.ceil((entry.until - Date.now()) / 1000) };
  }
  if (entry.until && Date.now() >= entry.until) {
    loginAttempts.delete(key);
  }
  return { allowed: true };
}

export function verifyLogin(pin, ip, userAgent) {
  const rate = checkLoginRateLimit(ip);
  if (!rate.allowed) {
    return { ok: false, status: 429, error: `尝试次数过多，请 ${rate.retryAfterSec} 秒后重试` };
  }
  const cfg = getConfig();
  const valid = verifyPinHash(pin, cfg.pinSalt, cfg.pinHash);
  if (!valid) {
    const key = ip || 'unknown';
    const cur = loginAttempts.get(key) || { count: 0, until: 0 };
    cur.count += 1;
    if (cur.count >= MAX_LOGIN_FAILS) {
      cur.until = Date.now() + LOCKOUT_MS;
      cur.count = 0;
    }
    loginAttempts.set(key, cur);
    return { ok: false, status: 401, error: '口令错误，请重新输入' };
  }

  loginAttempts.delete(ip || 'unknown');
  const token = crypto.randomBytes(32).toString('hex');
  const id = crypto.randomBytes(8).toString('hex');
  const now = Date.now();
  const sessions = loadAuthSessions();
  const session = {
    id,
    tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
    ip: ip || 'unknown',
    device: parseDeviceLabel(userAgent),
    userAgent: String(userAgent || '').slice(0, 180),
    createdAt: new Date(now).toISOString(),
    lastSeen: new Date(now).toISOString(),
    expiresAt: now + SESSION_TTL_MS,
  };
  sessions.push(session);
  persistAuthSessions(sessions);
  return { ok: true, token, session };
}

export function validateSessionToken(token) {
  if (!token) return null;
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const sessions = loadAuthSessions();
  const found = sessions.find((s) => s.tokenHash === tokenHash);
  if (!found) return null;
  const last = Date.parse(found.lastSeen || 0);
  if (Date.now() - last > 5 * 60 * 1000) {
    found.lastSeen = new Date().toISOString();
    persistAuthSessions(sessions);
  }
  return found;
}

export function listActiveDevices(currentSessionId = null) {
  return loadAuthSessions().map((s) => ({
    id: s.id,
    device: s.device,
    ip: s.ip,
    createdAt: s.createdAt,
    lastSeen: s.lastSeen,
    current: s.id === currentSessionId,
  }));
}

export function revokeSession(sessionId) {
  const sessions = loadAuthSessions().filter((s) => s.id !== sessionId);
  persistAuthSessions(sessions);
}

export function revokeAllOtherSessions(keepSessionId = null) {
  const sessions = keepSessionId ? loadAuthSessions().filter((s) => s.id === keepSessionId) : [];
  persistAuthSessions(sessions);
}

export function parseDeviceLabel(ua = '') {
  const s = String(ua);
  if (/iPhone/i.test(s)) return 'iPhone';
  if (/iPad/i.test(s)) return 'iPad';
  if (/Macintosh/i.test(s) && /Mobile/i.test(s)) return 'iPad (Safari)';
  if (/Macintosh/i.test(s)) return 'Mac 浏览器';
  if (/Android/i.test(s)) return 'Android';
  if (/Windows/i.test(s)) return 'Windows';
  return 'Web 设备';
}

export function getNetworkAddresses(port) {
  const nets = os.networkInterfaces();
  const lan = [];
  const tailscale = [];
  for (const [name, addrs] of Object.entries(nets)) {
    for (const addr of addrs || []) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      const url = `http://${addr.address}:${port}/`;
      if (addr.address.startsWith('100.') || /utun/i.test(name)) {
        tailscale.push({ iface: name, ip: addr.address, url });
      } else {
        lan.push({ iface: name, ip: addr.address, url });
      }
    }
  }
  return {
    localhost: `http://127.0.0.1:${port}/`,
    lan,
    tailscale,
  };
}
