import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import {
  CONFIG_DIR,
  SEARCH_DB_FILE,
  UPLOADS_DIR,
  initConfig,
  getConfig,
  saveConfig,
  getPublicConfig,
  normalizePeerWorkbenches,
  registerSharedSyncAdapter,
  syncConfigFromShared,
  setPin,
  verifyLoginAsync,
  validateSessionToken,
  listActiveDevices,
  revokeSession,
  revokeAllOtherSessions,
  getNetworkAddresses,
  issueMobilePairingPayload,
  recordRecentWorkspace,
  addPinnedWorkspace,
  removePinnedWorkspace,
  loadAnnotationsCache,
  getAnnotation,
  upsertAnnotation,
  deleteAnnotation,
  loadBtwThreadIds,
  isBtwThreadId,
} from './config.mjs';
import {
  codexBridge,
  isActiveWriterConflictError,
  isMethodNotSupportedError,
  normalizeServiceTierForWire,
  resolveEffectiveServiceTier,
} from './codex-bridge.mjs';
import {
  getMimeType,
  listDirectory,
  readFilePreview,
  saveUpload,
  resolveUploadPath,
} from './workspace.mjs';
import { testBark } from './notify.mjs';
import * as workbenchBridge from './workbench-bridge.mjs';
import { SearchIndex, extractThreadSearchText } from './search-index.mjs';
import { BtwManager } from './btw-manager.mjs';
import {
  readThreadMetaMap,
  readThreadMeta,
  readSpawnSummaryMap,
  readSpawnEdges,
  readThreadHistoryText,
  readThreadTurnTimestamps,
  createCodexSqliteWatcher,
} from './codex-sqlite.mjs';
import {
  getGitStatus,
  getGitDiff,
  getCompactGitDiffSnippet,
  listGitWorkspaceFiles,
} from './git-inspector.mjs';
import {
  buildNetworkContext,
  resolveAllowedLocalPath,
  inspectLocalFileMeta,
  serveLocalBrowseFile,
  serveImageThumbnailIfRequested,
  proxyLocalHttpService,
} from './local-link-bridge.mjs';

const {
  getWorkbenchState,
  saveSharedWorkbenchConfig,
  addPromptTemplate,
  deletePromptTemplate,
} = workbenchBridge;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const COOKIE_NAME = 'codexlan_sid';

const cfgInit = initConfig();
if (typeof workbenchBridge.readSharedSyncFields === 'function') {
  registerSharedSyncAdapter({
    read: workbenchBridge.readSharedSyncFields,
    writePinned: workbenchBridge.writeSharedPinnedWorkspaces,
    writeBark: workbenchBridge.writeSharedBarkConfig,
  });
  syncConfigFromShared();
}
const PORT = Number(process.env.CODEX_LAN_PORT || cfgInit.port || 8788);
const HOST = process.env.CODEX_LAN_HOST || cfgInit.host || '0.0.0.0';
let rateLimitsCache = { ts: 0, promise: null, data: null };

const PKG_JSON = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  } catch {
    return { version: '1.0.0' };
  }
})();
const APP_VERSION = String(PKG_JSON.version || '1.0.0');
const CHANGELOG_PATH = path.join(ROOT_DIR, 'CHANGELOG.md');
let changelogCache = { mtimeMs: 0, payload: null };

function computeServerBuildHash() {
  const h = crypto.createHash('sha256');
  h.update(APP_VERSION);
  const files = [
    'index.html',
    'sw.js',
    'manifest.webmanifest',
    'css/app.css',
    'css/spire-update-guard.css',
    'js/app.js',
    'js/codex-render.js',
    'js/markdown.js',
    'js/local-link-runtime.js',
    'js/icons.js',
    'js/qr-svg.js',
    'js/pokespire-ui.js',
    'js/sfx.js',
    'js/spire-update-guard.js',
  ];
  for (const rel of files) {
    const fp = path.join(PUBLIC_DIR, rel);
    try {
      if (fs.existsSync(fp)) h.update(fs.readFileSync(fp));
    } catch {}
  }
  return h.digest('hex').slice(0, 8);
}
const SERVER_BUILD_HASH = computeServerBuildHash();

const searchIndex = new SearchIndex(SEARCH_DB_FILE);
const btwManager = new BtwManager(codexBridge);

// Per-thread queued turns (when a turn is already running and mode === 'queue')
// threadId -> Array<{ queueId, text, input, model, effort, serviceTier, sandbox, approvalPolicy, cwd, createdAt }>
const threadQueues = new Map();
// External desktop finish timestamps detected via SQLite token growth (threadId -> ms)
const externalFinishedAtMs = new Map();
const lastKnownSqliteTokens = new Map();
const sseClients = new Set();
const SSE_RING_BUFFER_MAX = 200;
const SSE_MAX_WRITABLE_BYTES = 512 * 1024;
let sseSeq = 0;
const sseRingBuffer = []; // Array<{ id, frame }>

function evictSseClient(res) {
  sseClients.delete(res);
  try {
    if (!res.destroyed) res.destroy();
  } catch {}
}

function broadcastSse(payload) {
  const id = ++sseSeq;
  const frame = `id: ${id}\ndata: ${JSON.stringify(payload)}\n\n`;
  sseRingBuffer.push({ id, frame });
  if (sseRingBuffer.length > SSE_RING_BUFFER_MAX) {
    sseRingBuffer.shift();
  }
  for (const res of [...sseClients]) {
    if (res.writableEnded || res.destroyed || res.writableLength > SSE_MAX_WRITABLE_BYTES) {
      evictSseClient(res);
      continue;
    }
    try {
      res.write(frame);
    } catch {
      evictSseClient(res);
    }
  }
}

// Keep mobile Safari & Tailscale proxies alive
const heartbeatTimer = setInterval(() => {
  for (const res of [...sseClients]) {
    if (res.writableEnded || res.destroyed || res.writableLength > SSE_MAX_WRITABLE_BYTES) {
      evictSseClient(res);
      continue;
    }
    try {
      res.write(': ping\n\n');
    } catch {
      evictSseClient(res);
    }
  }
}, 20_000);
if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();

// --- Timestamp & Thread Normalization Helpers ---

function toMs(val) {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return val > 0 && val < 1e11 ? Math.round(val * 1000) : Math.round(val);
  }
  if (typeof val === 'string' && val.trim()) {
    const n = Number(val);
    if (Number.isFinite(n) && n > 0) return n < 1e11 ? Math.round(n * 1000) : Math.round(n);
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function toIso(val) {
  const ms = toMs(val);
  return ms > 0 ? new Date(ms).toISOString() : '';
}

function deriveThreadStatus(rawStatus, liveState, pendingCount) {
  if (pendingCount > 0) return 'awaiting_approval';
  if (liveState?.activeTurnId || liveState?.status === 'active') return 'running';
  const rawType = typeof rawStatus === 'string' ? rawStatus : rawStatus?.type;
  if (rawType === 'active') return 'running';
  if (rawType === 'systemError' || liveState?.status === 'systemError') return 'error';
  return 'idle';
}

function deriveAttentionState(rawStatus, liveState, pending = []) {
  const hasPermission = pending.some((a) => a && a.kind !== 'user_input');
  if (hasPermission) return 'awaiting_permission';
  const hasQuestion = pending.some((a) => a && a.kind === 'user_input');
  if (hasQuestion) return 'awaiting_confirm';
  if (liveState?.activeTurnId || liveState?.status === 'active') return 'running';
  const rawType = typeof rawStatus === 'string' ? rawStatus : rawStatus?.type;
  if (rawType === 'active') return 'running';
  return 'idle';
}

function deriveThreadTitle(rawThread, ann) {
  if (ann?.titleManual && ann.title) return ann.title;
  const nativeName = String(rawThread?.name || '').trim();
  if (nativeName) return nativeName;
  if (ann?.title) return ann.title;
  const preview = String(rawThread?.preview || '').replace(/\s+/g, ' ').trim();
  if (preview) return preview.length > 64 ? `${preview.slice(0, 64)}…` : preview;
  return '新对话';
}

function projectNameFromCwd(cwd) {
  if (!cwd) return '未指定工作区';
  const trimmed = String(cwd).replace(/[\\/]+$/, '');
  return path.basename(trimmed) || trimmed;
}

function normalizeThreadSummary(rawThread, annMap = null, sqliteMetaMap = null, spawnSummary = null) {
  const id = String(rawThread?.id || '');
  const ann = annMap ? (annMap[id] || {}) : (getAnnotation(id) || {});
  const live = codexBridge.getThreadLiveState(id);
  const sq = sqliteMetaMap ? sqliteMetaMap.get(id) : readThreadMeta(id);
  const pending = live.pendingApprovals || [];
  const queued = threadQueues.get(id) || [];

  const createdAtMs = Math.max(toMs(rawThread?.createdAt), toMs(sq?.createdAtMs));
  const createdAt = createdAtMs ? new Date(createdAtMs).toISOString() : '';
  const rawUpdatedMs = Math.max(
    toMs(rawThread?.recencyAt),
    toMs(rawThread?.updatedAt),
    toMs(sq?.recencyAtMs),
    toMs(sq?.updatedAtMs),
    toMs(live?.updatedAt),
    createdAtMs,
  );
  const lastActivityAt = rawUpdatedMs ? new Date(rawUpdatedMs).toISOString() : '';
  const cwd = String(rawThread?.cwd || sq?.cwd || '');
  const title = deriveThreadTitle(rawThread, ann);
  const status = deriveThreadStatus(rawThread?.status, live, pending.length);
  const attentionState = deriveAttentionState(rawThread?.status, live, pending);
  const pendingPermissionCount = pending.filter((a) => a && a.kind !== 'user_input').length;
  const pendingQuestionCount = pending.filter((a) => a && a.kind === 'user_input').length;
  const hasPendingApproval = pendingPermissionCount > 0;
  const hasPendingQuestion = pendingQuestionCount > 0;

  let lastFinishedAtMs = Math.max(
    Number(live?.lastFinishedAtMs || 0),
    toMs(live?.lastTurn?.completedAt),
    externalFinishedAtMs.get(id) || 0,
  );
  if (!lastFinishedAtMs && status !== 'running' && status !== 'awaiting_approval') {
    const hasActivityWork = Boolean((sq?.tokensUsed || 0) > 0 || String(rawThread?.preview || '').trim());
    const desktopUpdatedMs = Math.max(toMs(sq?.updatedAtMs), toMs(rawThread?.updatedAt));
    if (hasActivityWork && desktopUpdatedMs > 0 && (!createdAtMs || desktopUpdatedMs >= createdAtMs + 2000)) {
      lastFinishedAtMs = desktopUpdatedMs;
    }
  }
  const lastFinishedAt = lastFinishedAtMs > 0 ? new Date(lastFinishedAtMs).toISOString() : '';
  const lastFinishedStatus = live?.lastFinishedStatus || live?.lastTurn?.status || (status === 'error' ? 'failed' : (lastFinishedAtMs > 0 ? 'completed' : ''));

  const gitBranch = String(rawThread?.gitInfo?.branch || sq?.gitBranch || '').trim();
  const gitInfo = rawThread?.gitInfo
    ? { ...rawThread.gitInfo, ...(gitBranch ? { branch: gitBranch } : {}) }
    : (gitBranch ? { branch: gitBranch } : null);
  const tokenUsage = live.tokenUsage || sq?.tokenUsage || null;
  const parentThreadId = rawThread?.parentThreadId || spawnSummary?.byChildParent?.get(id) || null;
  const rawChildThreads = spawnSummary?.byParentChildren?.get(id) || [];
  const childThreads = rawChildThreads.slice(0, 12);
  const childThreadCount = spawnSummary?.byParentCount?.get(id) || rawChildThreads.length || 0;

  const rawPreview = String(rawThread?.preview || '').trim();
  const preview = rawPreview.length > 240 ? `${rawPreview.slice(0, 240)}…` : rawPreview;

  return {
    id,
    title,
    name: rawThread?.name || sq?.title || '',
    preview,
    cwd,
    projectName: projectNameFromCwd(cwd),
    model: ann.model || rawThread?.model || sq?.model || '',
    reasoningEffort: ann.effort || rawThread?.reasoningEffort || sq?.reasoningEffort || '',
    effort: ann.effort || rawThread?.reasoningEffort || sq?.reasoningEffort || '',
    serviceTier: typeof ann.serviceTier === 'string' ? (ann.serviceTier || 'default') : (rawThread?.serviceTier || ''),
    sandbox: ann.sandbox || '',
    approvalPolicy: ann.approvalPolicy || '',
    status,
    attentionState,
    rawStatus: rawThread?.status || null,
    activeTurnId: live.activeTurnId || null,
    pinned: Boolean(ann.pinned),
    starred: Boolean(ann.starred),
    archived: typeof ann.archived === 'boolean' ? ann.archived : Boolean(rawThread?.archived),
    createdAt,
    updatedAt: toIso(rawThread?.updatedAt) || toIso(sq?.updatedAtMs) || lastActivityAt,
    lastActivityAt,
    lastActivityMs: rawUpdatedMs,
    lastFinishedAt,
    lastFinishedAtMs,
    lastFinishedStatus,
    tokenUsage,
    hasPendingApproval,
    hasPendingQuestion,
    pendingPermissionCount,
    pendingQuestionCount,
    pendingApprovalCount: pending.length,
    queuedCount: queued.length,
    forkedFromId: rawThread?.forkedFromId || null,
    parentThreadId,
    childThreads,
    childThreadCount,
    agentNickname: rawThread?.agentNickname || sq?.agentNickname || '',
    agentRole: rawThread?.agentRole || sq?.agentRole || '',
    gitBranch,
    gitInfo,
    source: rawThread?.source || rawThread?.threadSource || null,
  };
}

async function normalizeTurnsWithTimestamps(rawTurns = [], rawThread = null, sqMeta = null) {
  const turns = Array.isArray(rawTurns) ? rawTurns : [];
  if (turns.length === 0) return [];

  const needsTsFallback = turns.some((t) => {
    if (!t || typeof t !== 'object') return false;
    const hasOwn = Boolean(toMs(t.startedAt) || toMs(t.completedAt) || toMs(t.createdAt));
    if (hasOwn) return false;
    const tItems = Array.isArray(t.items) ? t.items : [];
    return !tItems.some((it) => Boolean(toMs(it?.startedAtMs) || toMs(it?.completedAtMs) || toMs(it?.createdAt)));
  });

  const tid = String(rawThread?.id || sqMeta?.id || '').trim();
  const historyTsMap = needsTsFallback && tid
    ? await readThreadTurnTimestamps(tid, { rolloutPath: sqMeta?.rolloutPath })
    : null;
  const fallbackThreadCreatedIso = toIso(rawThread?.createdAt) || toIso(sqMeta?.createdAtMs) || '';

  return turns.map((turn, idx) => {
    if (!turn || typeof turn !== 'object') return turn;
    const rawItems = Array.isArray(turn.items) ? turn.items : [];
    let firstItemMs = 0;
    let lastItemMs = 0;
    for (const it of rawItems) {
      const sMs = toMs(it?.startedAtMs ?? it?.startedAt ?? it?.createdAt);
      const cMs = toMs(it?.completedAtMs ?? it?.completedAt);
      if (sMs > 0 && (!firstItemMs || sMs < firstItemMs)) firstItemMs = sMs;
      if (cMs > 0 && cMs > lastItemMs) lastItemMs = cMs;
      if (sMs > 0 && sMs > lastItemMs) lastItemMs = sMs;
    }

    const rRec = turn.id && historyTsMap ? historyTsMap.get(turn.id) : null;
    const startedMs = toMs(turn.startedAt) || toMs(turn.startedAtMs) || firstItemMs || toMs(rRec?.startedAtMs ?? rRec?.startedAt) || 0;
    const completedMs = toMs(turn.completedAt) || toMs(turn.completedAtMs) || lastItemMs || toMs(rRec?.completedAtMs ?? rRec?.completedAt) || 0;
    const createdMs = toMs(turn.createdAt) || startedMs || completedMs || (idx === 0 ? toMs(fallbackThreadCreatedIso) : 0);
    const durationMs = Number.isFinite(Number(turn.durationMs)) && Number(turn.durationMs) >= 0
      ? Number(turn.durationMs)
      : (Number.isFinite(Number(rRec?.durationMs)) && Number(rRec?.durationMs) >= 0
          ? Number(rRec.durationMs)
          : (startedMs > 0 && completedMs >= startedMs ? completedMs - startedMs : null));

    const startedAt = startedMs ? new Date(startedMs).toISOString() : (createdMs ? new Date(createdMs).toISOString() : '');
    const completedAt = completedMs ? new Date(completedMs).toISOString() : '';
    const createdAt = createdMs ? new Date(createdMs).toISOString() : startedAt;

    const items = rawItems.map((it) => {
      if (!it || typeof it !== 'object') return it;
      const itStartMs = toMs(it.startedAtMs ?? it.startedAt ?? it.createdAt);
      const itEndMs = toMs(it.completedAtMs ?? it.completedAt);
      const itStartedAt = itStartMs ? new Date(itStartMs).toISOString() : startedAt;
      const itCompletedAt = itEndMs ? new Date(itEndMs).toISOString() : completedAt;
      const isAgent = it.type === 'agentMessage';
      const preferredIso = isAgent
        ? (itCompletedAt || itStartedAt || completedAt || createdAt)
        : (itStartedAt || createdAt || completedAt);
      return {
        ...it,
        startedAt: itStartedAt,
        completedAt: itCompletedAt,
        createdAt: itStartedAt || createdAt,
        timestamp: preferredIso,
      };
    });

    return {
      ...turn,
      items,
      startedAt,
      completedAt,
      createdAt,
      ...(startedMs ? { startedAtMs: startedMs } : {}),
      ...(completedMs ? { completedAtMs: completedMs } : {}),
      ...(durationMs !== null ? { durationMs } : {}),
    };
  });
}

function flattenTurnsToItems(turns = [], liveState = null) {
  const items = [];
  const seenIds = new Set();

  for (const turn of (Array.isArray(turns) ? turns : [])) {
    const turnId = turn?.id || null;
    const turnStatus = turn?.status || 'completed';
    const turnItems = Array.isArray(turn?.items) ? turn.items : [];
    for (const item of turnItems) {
      if (!item) continue;
      if (item.id) seenIds.add(item.id);
      items.push({
        ...item,
        turnId,
        turnStatus,
        startedAt: item.startedAt || turn?.startedAt || '',
        completedAt: item.completedAt || turn?.completedAt || '',
        createdAt: item.createdAt || turn?.createdAt || turn?.startedAt || '',
        timestamp: item.timestamp || (item.type === 'agentMessage'
          ? (item.completedAt || turn?.completedAt || item.startedAt || turn?.startedAt || '')
          : (item.startedAt || turn?.startedAt || turn?.createdAt || '')),
      });
    }
  }

  // Merge in-flight streaming items ONLY while a turn is actively running
  if (liveState?.activeTurnId && liveState?.streamingItems) {
    for (const sItem of Object.values(liveState.streamingItems)) {
      if (!sItem || !sItem.id) continue;
      const idx = items.findIndex((x) => x.id === sItem.id);
      const liveTs = liveState.updatedAt || new Date().toISOString();
      const mergedObj = {
        ...(sItem.raw || {}),
        id: sItem.id,
        type: sItem.type || sItem.raw?.type || 'agentMessage',
        status: sItem.status || 'inProgress',
        turnId: liveState.activeTurnId || null,
        text: sItem.text || sItem.raw?.text || '',
        reasoningSummary: sItem.reasoningSummary || '',
        reasoningText: sItem.reasoningText || '',
        aggregatedOutput: sItem.commandOutput || sItem.raw?.aggregatedOutput || '',
        fileOutput: sItem.fileOutput || '',
        patch: sItem.patch || '',
        createdAt: toIso(sItem.raw?.startedAtMs) || liveTs,
        timestamp: toIso(sItem.raw?.completedAtMs ?? sItem.raw?.startedAtMs) || liveTs,
      };
      if (idx >= 0) {
        items[idx] = { ...items[idx], ...mergedObj };
      } else if (!seenIds.has(sItem.id)) {
        items.push(mergedObj);
      }
    }
  }

  return items;
}

const MAX_CLIENT_CMD_OUTPUT_CHARS = 12_000;
const CLIENT_CMD_HEAD_CHARS = 4_000;
const CLIENT_CMD_TAIL_CHARS = 8_000;
const MAX_CLIENT_CMD_TEXT_CHARS = 16_000;
const MAX_CLIENT_DIFF_CHARS = 80_000;
const MAX_CLIENT_TOOL_RESULT_CHARS = 32_000;
const MAX_CLIENT_INLINE_IMAGE_CHARS = 256 * 1024;
const MAX_CLIENT_RAW_B64_CHARS = 32 * 1024;
const MAX_CLIENT_CMD_BASE64_CHARS = 4_096;
const MAX_CLIENT_TURNS_TOTAL_BYTES = 1_500_000;

const INLINE_DATA_IMAGE_B64_RE = /data:image\/[a-z0-9.+-]+;base64,(?:[A-Za-z0-9+/=]{1024,}|(?:[A-Za-z0-9+/]{60,}=*\r?\n){16,}[A-Za-z0-9+/=]*)/gi;
const KNOWN_IMAGE_B64_RUN_RE = /(?:\/9j\/|iVBORw0KGgo|R0lGOD[lh]|UklGR)(?:[A-Za-z0-9+/=]{1024,}|(?:[A-Za-z0-9+/]{60,}=*\r?\n){16,}[A-Za-z0-9+/=]*)/g;
const GENERIC_LONG_B64_RUN_RE = /[A-Za-z0-9+/]{4096,}={0,2}/g;

function looksLikeHighEntropyBase64(token) {
  if (!token || token.length < MAX_CLIENT_CMD_BASE64_CHARS) return false;
  const sample = token.slice(0, 1024);
  let hasUpper = false;
  let hasLower = false;
  let hasDigit = false;
  for (let i = 0; i < sample.length; i += 1) {
    const code = sample.charCodeAt(i);
    if (code >= 65 && code <= 90) hasUpper = true;
    else if (code >= 97 && code <= 122) hasLower = true;
    else if (code >= 48 && code <= 57) hasDigit = true;
    if (hasUpper && hasLower && hasDigit) return true;
  }
  return false;
}

export function stripBase64FromCommandText(text) {
  if (typeof text !== 'string' || text.length < 1024) {
    return { text, stripped: false, strippedBytes: 0 };
  }
  let strippedBytes = 0;
  let out = text.replace(INLINE_DATA_IMAGE_B64_RE, (match) => {
    strippedBytes += match.length;
    return `[已省略内联图像 Base64 数据，约 ${Math.max(1, Math.round(match.length / 1024))} KB]`;
  });
  out = out.replace(KNOWN_IMAGE_B64_RUN_RE, (match) => {
    strippedBytes += match.length;
    return `[已省略 Base64 图像数据，约 ${Math.max(1, Math.round(match.length / 1024))} KB]`;
  });
  if (out.length >= MAX_CLIENT_CMD_BASE64_CHARS) {
    out = out.replace(GENERIC_LONG_B64_RUN_RE, (match) => {
      if (!looksLikeHighEntropyBase64(match)) return match;
      strippedBytes += match.length;
      return `[已省略 Base64 二进制数据，约 ${Math.max(1, Math.round(match.length / 1024))} KB]`;
    });
  }
  return { text: out, stripped: strippedBytes > 0, strippedBytes };
}

function truncateMiddleKeepHeadTail(text, maxChars, headChars, tailChars, label = '输出') {
  if (typeof text !== 'string' || text.length <= maxChars) return text;
  const safeHead = Math.max(0, Math.min(headChars, maxChars));
  const safeTail = Math.max(0, Math.min(tailChars, maxChars - safeHead));
  const omitted = text.length - safeHead - safeTail;
  const head = safeHead > 0 ? text.slice(0, safeHead) : '';
  const tail = safeTail > 0 ? text.slice(-safeTail) : '';
  return `${head}\n... [${label}过长已省略 ${omitted} 字符，原始 ${text.length} 字符] ...\n${tail}`;
}

function stripLargeBase64Deep(val, depth = 0) {
  if (depth > 5 || val === null || val === undefined) return val;
  if (typeof val === 'string') {
    if (val.length >= 1024) {
      const cleanedCmd = stripBase64FromCommandText(val);
      if (cleanedCmd.stripped) {
        const resStr = cleanedCmd.text;
        return resStr.length > MAX_CLIENT_TOOL_RESULT_CHARS
          ? `${resStr.slice(0, MAX_CLIENT_TOOL_RESULT_CHARS)}\n... [已截断，原始长度 ${val.length} 字符]`
          : resStr;
      }
    }
    if (val.length > MAX_CLIENT_RAW_B64_CHARS) {
      if (val.startsWith('data:image/') || /^[A-Za-z0-9+/=\r\n]{1024,}$/.test(val.slice(0, 2048))) {
        return `[已省略内联图像/二进制数据，约 ${Math.round(val.length / 1024)} KB]`;
      }
      if (val.length > MAX_CLIENT_TOOL_RESULT_CHARS) {
        return `${val.slice(0, MAX_CLIENT_TOOL_RESULT_CHARS)}\n... [已截断，原始长度 ${val.length} 字符]`;
      }
    }
    return val;
  }
  if (Array.isArray(val)) {
    return val.map((v) => stripLargeBase64Deep(v, depth + 1));
  }
  if (typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = stripLargeBase64Deep(v, depth + 1);
    }
    return out;
  }
  return val;
}

export function sanitizeItemForClient(item) {
  if (!item || typeof item !== 'object') return item;
  const t = item.type || '';

  if (t === 'imageGeneration') {
    const next = { ...item };
    let omittedBytes = 0;
    for (const key of ['result', 'b64_json', 'image_base64', 'imageBase64', 'image', 'data']) {
      if (typeof next[key] === 'string' && next[key].length > MAX_CLIENT_RAW_B64_CHARS) {
        omittedBytes = Math.max(omittedBytes, next[key].length);
        delete next[key];
      }
    }
    if (typeof next.url === 'string' && next.url.startsWith('data:image/') && next.url.length > MAX_CLIENT_INLINE_IMAGE_CHARS) {
      omittedBytes = Math.max(omittedBytes, next.url.length);
      delete next.url;
    }
    if (omittedBytes > 0) {
      next._omittedLargeBase64 = true;
      next._originalBytes = omittedBytes;
    }
    return next;
  }

  if (t === 'commandExecution' || t === 'command') {
    let changed = false;
    let next = item;
    if (typeof item.command === 'string' && item.command.length >= 1024) {
      const cleanedCmd = stripBase64FromCommandText(item.command);
      let cmdStr = cleanedCmd.text;
      if (cmdStr.length > MAX_CLIENT_CMD_TEXT_CHARS) {
        cmdStr = truncateMiddleKeepHeadTail(cmdStr, MAX_CLIENT_CMD_TEXT_CHARS, 6_000, 4_000, '命令文本');
      }
      if (cmdStr !== item.command) {
        if (!changed) { next = { ...item }; changed = true; }
        next.command = cmdStr;
        if (cleanedCmd.stripped) next._omittedLargeBase64 = true;
      }
    }
    for (const key of ['aggregatedOutput', 'commandOutput', 'output']) {
      if (typeof item[key] !== 'string' || item[key].length === 0) continue;
      const cleaned = stripBase64FromCommandText(item[key]);
      let outStr = cleaned.text;
      let truncated = false;
      if (outStr.length > MAX_CLIENT_CMD_OUTPUT_CHARS) {
        outStr = truncateMiddleKeepHeadTail(
          outStr,
          MAX_CLIENT_CMD_OUTPUT_CHARS,
          CLIENT_CMD_HEAD_CHARS,
          CLIENT_CMD_TAIL_CHARS,
          '命令输出',
        );
        truncated = true;
      }
      if (outStr !== item[key]) {
        if (!changed) { next = { ...item }; changed = true; }
        next[key] = outStr;
        if (cleaned.stripped) {
          next._omittedLargeBase64 = true;
          next._originalBytes = Math.max(Number(next._originalBytes || 0), cleaned.strippedBytes);
        }
        if (truncated) next._outputTruncated = true;
      }
    }
    return next;
  }

  if (t === 'fileChange' && Array.isArray(item.changes)) {
    let changed = false;
    const nextChanges = item.changes.map((ch) => {
      if (ch && typeof ch.diff === 'string' && ch.diff.length > MAX_CLIENT_DIFF_CHARS) {
        changed = true;
        return {
          ...ch,
          diff: `${ch.diff.slice(0, MAX_CLIENT_DIFF_CHARS)}\n... [Diff 过大已截断，原始 ${ch.diff.length} 字符]`,
          _diffTruncated: true,
        };
      }
      return ch;
    });
    return changed ? { ...item, changes: nextChanges } : item;
  }

  if (t === 'mcpToolCall' || t === 'dynamicToolCall' || t === 'webSearch') {
    const next = { ...item };
    if (next.result !== undefined) {
      const cleaned = stripLargeBase64Deep(next.result);
      const serialized = typeof cleaned === 'string' ? cleaned : (() => {
        try { return JSON.stringify(cleaned); } catch { return ''; }
      })();
      if (serialized.length > MAX_CLIENT_TOOL_RESULT_CHARS) {
        next.result = `${serialized.slice(0, MAX_CLIENT_TOOL_RESULT_CHARS)}\n... [工具结果过大已截断，原始 ${serialized.length} 字符]`;
        next._resultTruncated = true;
      } else {
        next.result = cleaned;
      }
    }
    if (next.arguments !== undefined) {
      next.arguments = stripLargeBase64Deep(next.arguments);
    }
    return next;
  }

  if ((t === 'userMessage' || t === 'agentMessage') && Array.isArray(item.content)) {
    let changed = false;
    const nextContent = item.content.map((part) => {
      if (part && typeof part === 'object' && typeof part.url === 'string' && part.url.startsWith('data:image/') && part.url.length > MAX_CLIENT_INLINE_IMAGE_CHARS) {
        changed = true;
        return { ...part, url: '', _omittedLargeBase64: true, _originalBytes: part.url.length };
      }
      return part;
    });
    return changed ? { ...item, content: nextContent } : item;
  }

  return item;
}

function compactItemUnderBudget(item, { cmdLimit, diffLimit, toolLimit }) {
  if (!item || typeof item !== 'object') return item;
  const t = item.type || '';

  if (t === 'commandExecution' || t === 'command') {
    let changed = false;
    let next = item;
    for (const key of ['aggregatedOutput', 'commandOutput', 'output']) {
      if (typeof item[key] === 'string' && item[key].length > cmdLimit) {
        if (!changed) { next = { ...item }; changed = true; }
        const head = Math.floor(cmdLimit * 0.35);
        const tail = Math.max(0, cmdLimit - head);
        next[key] = truncateMiddleKeepHeadTail(item[key], cmdLimit, head, tail, '历史命令输出');
        next._outputTruncated = true;
        next._budgetCompacted = true;
      }
    }
    if (typeof item.command === 'string' && item.command.length > Math.max(2000, cmdLimit)) {
      if (!changed) { next = { ...item }; changed = true; }
      next.command = truncateMiddleKeepHeadTail(item.command, Math.max(2000, cmdLimit), 1000, 1000, '历史命令');
      next._budgetCompacted = true;
    }
    return next;
  }

  if (t === 'fileChange' && Array.isArray(item.changes)) {
    let changed = false;
    const nextChanges = item.changes.map((ch) => {
      if (ch && typeof ch.diff === 'string' && ch.diff.length > diffLimit) {
        changed = true;
        return {
          ...ch,
          diff: `${ch.diff.slice(0, diffLimit)}\n... [历史 Diff 已按响应预算压缩，原始 ${ch.diff.length} 字符]`,
          _diffTruncated: true,
          _budgetCompacted: true,
        };
      }
      return ch;
    });
    return changed ? { ...item, changes: nextChanges } : item;
  }

  if (t === 'mcpToolCall' || t === 'dynamicToolCall' || t === 'webSearch') {
    if (item.result !== undefined) {
      const serialized = typeof item.result === 'string' ? item.result : (() => {
        try { return JSON.stringify(item.result); } catch { return ''; }
      })();
      if (serialized.length > toolLimit) {
        return {
          ...item,
          result: `${serialized.slice(0, toolLimit)}\n... [历史工具结果已按响应预算压缩，原始 ${serialized.length} 字符]`,
          _resultTruncated: true,
          _budgetCompacted: true,
        };
      }
    }
  }

  return item;
}

export function slimTurnsForClient(turns = [], { maxTotalBytes = MAX_CLIENT_TURNS_TOTAL_BYTES } = {}) {
  if (!Array.isArray(turns)) return [];
  const sanitized = turns.map((turn) => {
    if (!turn || typeof turn !== 'object' || !Array.isArray(turn.items)) return turn;
    return {
      ...turn,
      items: turn.items.map(sanitizeItemForClient),
    };
  });

  const budget = Number(maxTotalBytes);
  if (!Number.isFinite(budget) || budget <= 0) return sanitized;

  const measureTurn = (turn) => {
    try {
      return Buffer.byteLength(JSON.stringify(turn), 'utf8');
    } catch {
      return 0;
    }
  };

  const sizes = sanitized.map(measureTurn);
  let totalBytes = sizes.reduce((acc, n) => acc + n, 0);
  if (totalBytes <= budget) return sanitized;

  const result = [...sanitized];
  const preserveRecentCount = Math.min(3, Math.max(1, result.length > 3 ? 3 : 0));

  // Pass 1: compact older turns first while keeping recent turns high-fidelity
  const olderLimitIdx = Math.max(0, result.length - preserveRecentCount);
  for (let i = 0; i < olderLimitIdx && totalBytes > budget; i += 1) {
    const turn = result[i];
    if (!turn || !Array.isArray(turn.items)) continue;
    const compacted = {
      ...turn,
      items: turn.items.map((it) => compactItemUnderBudget(it, {
        cmdLimit: 1_500,
        diffLimit: 8_000,
        toolLimit: 3_000,
      })),
    };
    const nextSize = measureTurn(compacted);
    totalBytes += (nextSize - sizes[i]);
    sizes[i] = nextSize;
    result[i] = compacted;
  }

  // Pass 2: if still over budget, compact remaining turns (including recent turns) tighter
  if (totalBytes > budget) {
    for (let i = 0; i < result.length && totalBytes > budget; i += 1) {
      const turn = result[i];
      if (!turn || !Array.isArray(turn.items)) continue;
      const compacted = {
        ...turn,
        items: turn.items.map((it) => compactItemUnderBudget(it, {
          cmdLimit: 600,
          diffLimit: 3_000,
          toolLimit: 1_500,
        })),
      };
      const nextSize = measureTurn(compacted);
      totalBytes += (nextSize - sizes[i]);
      sizes[i] = nextSize;
      result[i] = compacted;
    }
  }

  return result;
}

async function hydrateTurnItemsIfNeeded(bridge, threadId, turn) {
  if (!turn || typeof turn !== 'object' || !turn.id) return turn;
  if (!turn.itemsView || turn.itemsView === 'full') return turn;
  if (typeof bridge.listThreadItems !== 'function') return turn;

  const collected = [];
  let cursor = null;
  for (let page = 0; page < 5; page += 1) {
    const res = await bridge.listThreadItems(threadId, {
      turnId: turn.id,
      sortDirection: 'asc',
      limit: 500,
      ...(cursor ? { cursor } : {}),
    });
    const entries = Array.isArray(res?.data) ? res.data : [];
    for (const entry of entries) {
      if (!entry) continue;
      if (entry.item && typeof entry.item === 'object') {
        collected.push({
          ...entry.item,
          ...(entry.startedAtMs ? { startedAtMs: entry.startedAtMs } : {}),
          ...(entry.completedAtMs ? { completedAtMs: entry.completedAtMs } : {}),
        });
      } else if (typeof entry === 'object' && entry.type) {
        collected.push(entry);
      }
    }
    cursor = res?.nextCursor || null;
    if (!cursor) break;
  }
  return {
    ...turn,
    items: collected,
    itemsView: 'full',
  };
}

export async function loadThreadWithPagination(tid, {
  includeTurns = true,
  allTurns = false,
  turnLimit = 30,
  turnCursor = null,
  bridge = codexBridge,
} = {}) {
  const safeLimit = Math.max(1, Math.min(200, Number(turnLimit) || 30));
  const cleanCursor = turnCursor ? String(turnCursor).trim() : null;

  if (!includeTurns) {
    const readRes = await bridge.readThread(tid, { includeTurns: false });
    const rawThread = readRes?.thread || null;
    return {
      rawThread,
      pagination: {
        paginated: false,
        hasMore: false,
        nextCursor: null,
        turnLimit: safeLimit,
        returnedTurns: 0,
      },
    };
  }

  const canTryPaginated = !allTurns
    && bridge.supportsPaginatedHistory !== false
    && typeof bridge.listThreadTurns === 'function';

  if (canTryPaginated) {
    const metaRes = await bridge.readThread(tid, { includeTurns: false });
    const metaThread = metaRes?.thread || null;
    if (!metaThread) {
      return { rawThread: null, pagination: null };
    }

    try {
      const turnsRes = await bridge.listThreadTurns(tid, {
        limit: safeLimit,
        ...(cleanCursor ? { cursor: cleanCursor } : {}),
        sortDirection: 'desc',
        itemsView: 'full',
      });
      let pageTurns = Array.isArray(turnsRes?.data) ? turnsRes.data : [];

      // Hydrate any non-full turn items (e.g., if server returned summary/notLoaded)
      if (pageTurns.some((t) => t && t.id && t.itemsView && t.itemsView !== 'full')) {
        pageTurns = await Promise.all(pageTurns.map((t) => hydrateTurnItemsIfNeeded(bridge, tid, t)));
      }

      // sortDirection: 'desc' returns newest-first -> reverse to chronological ascending order
      const chronologicalTurns = [...pageTurns].reverse();
      const nextCursor = turnsRes?.nextCursor || null;

      // Edge-case: legacy non-paginated thread with empty turns/list on initial page
      if (!cleanCursor && chronologicalTurns.length === 0) {
        const sqMeta = readThreadMeta(tid);
        if (sqMeta?.historyMode && sqMeta.historyMode !== 'paginated') {
          const legacyRes = await bridge.readThread(tid, { includeTurns: true });
          const legacyThread = legacyRes?.thread || metaThread;
          const legacyTurns = Array.isArray(legacyThread?.turns) ? legacyThread.turns : [];
          return {
            rawThread: legacyThread,
            pagination: {
              paginated: false,
              hasMore: false,
              nextCursor: null,
              turnLimit: safeLimit,
              returnedTurns: legacyTurns.length,
            },
          };
        }
      }

      return {
        rawThread: { ...metaThread, turns: chronologicalTurns },
        pagination: {
          paginated: true,
          hasMore: Boolean(nextCursor),
          nextCursor,
          turnLimit: safeLimit,
          returnedTurns: chronologicalTurns.length,
        },
      };
    } catch (err) {
      if (isMethodNotSupportedError(err)) {
        bridge.supportsPaginatedHistory = false;
      }
      // Graceful fallback to legacy readThread(includeTurns: true)
    }
  }

  const readRes = await bridge.readThread(tid, { includeTurns: true });
  const rawThread = readRes?.thread || null;
  const rawTurns = Array.isArray(rawThread?.turns) ? rawThread.turns : [];
  return {
    rawThread,
    pagination: {
      paginated: false,
      hasMore: false,
      nextCursor: null,
      turnLimit: safeLimit,
      returnedTurns: rawTurns.length,
    },
  };
}

async function normalizeFullThread(rawThread, opts = {}) {
  const { includeFlatItems = true, slimForClient = false, pagination = null } = opts;
  const id = String(rawThread?.id || '');
  const sqMeta = readThreadMeta(id);
  const summary = normalizeThreadSummary(rawThread);
  const live = codexBridge.getThreadLiveState(summary.id);
  const edges = readSpawnEdges(summary.id);
  const fullTurns = await normalizeTurnsWithTimestamps(rawThread?.turns || [], rawThread, sqMeta);
  const turns = slimForClient ? slimTurnsForClient(fullTurns) : fullTurns;
  const items = includeFlatItems ? flattenTurnsToItems(turns, live) : undefined;
  const queuedTurns = (threadQueues.get(summary.id) || []).map((q) => ({
    queueId: q.queueId,
    text: q.text,
    createdAt: q.createdAt,
  }));
  const parentThreadId = edges.parentThreadId || summary.parentThreadId || null;
  const childThreads = Array.isArray(edges.childThreads) ? edges.childThreads : [];

  return {
    ...summary,
    parentThreadId,
    parentThread: parentThreadId ? { id: parentThreadId, title: edges.parentTitle || '' } : null,
    childThreads,
    childThreadCount: childThreads.length,
    turns,
    ...(pagination ? { pagination } : {}),
    ...(includeFlatItems ? { items } : {}),
    diff: live.latestDiff?.diff || '',
    latestDiff: live.latestDiff || null,
    plan: live.plan || null,
    tokenUsage: live.tokenUsage || summary.tokenUsage || null,
    pendingApprovals: live.pendingApprovals || [],
    queuedTurns,
    streamingItems: live.streamingItems || {},
  };
}

function groupThreadsByCwd(threads = []) {
  const map = new Map();
  for (const t of threads) {
    const key = t.cwd || '__none__';
    let grp = map.get(key);
    if (!grp) {
      grp = {
        cwd: t.cwd || '',
        projectName: t.projectName || '未指定工作区',
        latestActivityMs: 0,
        lastActivityAt: '',
        hasPinned: false,
        hasRunning: false,
        threads: [],
      };
      map.set(key, grp);
    }
    grp.threads.push(t);
    if (t.pinned) grp.hasPinned = true;
    if ((t.attentionState && t.attentionState !== 'idle') || t.status === 'running' || t.status === 'awaiting_approval') {
      grp.hasRunning = true;
    }
    if ((t.lastActivityMs || 0) > grp.latestActivityMs) {
      grp.latestActivityMs = t.lastActivityMs || 0;
      grp.lastActivityAt = t.lastActivityAt || '';
    }
  }

  const groups = [...map.values()];
  for (const g of groups) {
    g.threads.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return (b.lastActivityMs || 0) - (a.lastActivityMs || 0);
    });
  }
  groups.sort((a, b) => {
    if (a.hasRunning !== b.hasRunning) return a.hasRunning ? -1 : 1;
    if (a.hasPinned !== b.hasPinned) return a.hasPinned ? -1 : 1;
    return (b.latestActivityMs || 0) - (a.latestActivityMs || 0);
  });
  return groups;
}

// --- Turn Dispatch & Queue Execution ---

function buildCodexTurnInput(body = {}) {
  if (Array.isArray(body.input) && body.input.length > 0) {
    return body.input;
  }
  const input = [];
  const textParts = [];
  const rawText = String(body.text || '').trim();
  if (rawText) textParts.push(rawText);

  const attachments = Array.isArray(body.attachments) ? body.attachments : [];
  for (const att of attachments) {
    if (!att || typeof att !== 'object') continue;
    // Resolve uploaded files strictly via storedName -> resolveUploadPath() (never trust client att.savedPath)
    let storedName = typeof att.storedName === 'string' ? att.storedName.trim() : '';
    if (!storedName && typeof att.previewUrl === 'string' && att.previewUrl.includes('api/uploads/')) {
      const seg = att.previewUrl.split('api/uploads/').pop().split('?')[0];
      try {
        storedName = decodeURIComponent(seg);
      } catch {
        storedName = '';
      }
    }
    if (!storedName) continue;
    let verifiedPath = '';
    try {
      verifiedPath = resolveUploadPath(storedName);
    } catch {
      continue;
    }
    if (att.kind === 'image') {
      input.push({ type: 'localImage', path: verifiedPath });
    } else {
      const preview = typeof att.textPreview === 'string' && att.textPreview.trim()
        ? `\n\`\`\`\n${att.textPreview.slice(0, 4000)}\n\`\`\``
        : '';
      textParts.push(`[附件: ${att.name || path.basename(verifiedPath)} | 路径: ${verifiedPath}]${preview}`);
    }
  }

  const mentions = Array.isArray(body.mentions) ? body.mentions : [];
  const seenMentionPaths = new Set();
  for (const m of mentions) {
    if (!m || typeof m !== 'object' || !m.path) continue;
    const mentionPath = String(m.path).trim();
    if (!mentionPath || seenMentionPaths.has(mentionPath)) continue;
    seenMentionPaths.add(mentionPath);
    const mentionName = String(m.name || path.basename(mentionPath) || mentionPath).trim();
    input.push({ type: 'mention', name: mentionName, path: mentionPath });
  }

  const skills = Array.isArray(body.skills) ? body.skills : [];
  for (const sk of skills) {
    if (!sk || typeof sk !== 'object' || !sk.name || !sk.path) continue;
    input.push({ type: 'skill', name: String(sk.name).trim(), path: String(sk.path).trim() });
  }

  const finalText = textParts.join('\n\n').trim();
  if (finalText) {
    input.unshift({ type: 'text', text: finalText });
  }
  return input;
}

function makeWriterConflictError(threadId, rawMessage = '') {
  const err = new Error('该线程正被桌面端 Codex App（或其它本机 Codex 进程）占用写锁，无法同时直接写入。你可以选择「分叉并继续发送」无损延续上下文，或在桌面端关闭该会话后重试。');
  err.status = 409;
  err.code = 'THREAD_ACTIVE_WRITER';
  err.extra = {
    threadId: String(threadId || ''),
    canForkContinue: true,
    rawError: String(rawMessage || ''),
  };
  return err;
}

async function forkAndStartTurn(sourceThreadId, turnOpts) {
  const forkRes = await codexBridge.forkThread(sourceThreadId, {
    cwd: turnOpts.cwd || undefined,
    model: turnOpts.model || undefined,
    serviceTier: normalizeServiceTierForWire(turnOpts.serviceTier),
    sandbox: turnOpts.sandbox || undefined,
    approvalPolicy: turnOpts.approvalPolicy || undefined,
  });
  const rawForked = forkRes?.thread;
  if (!rawForked?.id) {
    throw makeHttpError('自动分叉会话失败，请手动分叉后重试', 502);
  }
  const forkedId = String(rawForked.id);
  const annPatch = {};
  if (turnOpts.model) annPatch.model = turnOpts.model;
  if (turnOpts.effort) annPatch.effort = turnOpts.effort;
  if (typeof turnOpts.effectiveServiceTier === 'string' && turnOpts.effectiveServiceTier) {
    annPatch.serviceTier = turnOpts.effectiveServiceTier;
  } else if (turnOpts.serviceTier) {
    annPatch.serviceTier = turnOpts.serviceTier;
  }
  if (turnOpts.sandbox) annPatch.sandbox = turnOpts.sandbox;
  if (turnOpts.approvalPolicy) annPatch.approvalPolicy = turnOpts.approvalPolicy;
  if (Object.keys(annPatch).length > 0) {
    upsertAnnotation(forkedId, annPatch, { manual: false });
  }
  const forkedSummary = normalizeThreadSummary(rawForked);
  if (!isBtwThreadId(forkedId)) {
    try {
      searchIndex.indexThread({
        threadId: forkedId,
        title: forkedSummary.title,
        cwd: forkedSummary.cwd,
        body: extractThreadSearchText(rawForked),
        updatedAt: Date.now(),
        archived: false,
        partial: false,
      });
    } catch {}
    broadcastSse({
      type: 'thread_updated',
      method: 'local/fork',
      threadId: forkedId,
      forkedFromId: sourceThreadId,
      thread: forkedSummary,
      ts: Date.now(),
    });
  }
  const turnRes = await startTurnWithAutoResume(forkedId, turnOpts);
  return {
    ok: true,
    action: 'forked_and_started',
    threadId: forkedId,
    forkedFromId: sourceThreadId,
    thread: forkedSummary,
    turn: turnRes?.turn || null,
    queuedCount: 0,
  };
}

async function startTurnWithAutoResume(threadId, params) {
  try {
    return await codexBridge.startTurn(threadId, params);
  } catch (err) {
    if (isActiveWriterConflictError(err)) throw err;
    const msg = String(err?.message || '').toLowerCase();
    const looksUnloaded = msg.includes('not loaded') || msg.includes('not found') || msg.includes('unknown thread') || msg.includes('no active thread');
    if (!looksUnloaded) throw err;
    await codexBridge.resumeThread(threadId, {
      cwd: params.cwd,
      model: params.model,
      serviceTier: normalizeServiceTierForWire(params.serviceTier),
      sandbox: params.sandbox,
      approvalPolicy: params.approvalPolicy,
    });
    return codexBridge.startTurn(threadId, params);
  }
}

async function dispatchTurnForThread(threadId, body = {}) {
  const input = buildCodexTurnInput(body);
  if (input.length === 0) {
    const err = new Error('发送内容不能为空');
    err.status = 400;
    throw err;
  }

  const cfg = getConfig();
  const ann = getAnnotation(threadId) || {};
  const live = codexBridge.getThreadLiveState(threadId);
  const isBusy = Boolean(live.activeTurnId || live.status === 'active');

  const effectiveServiceTier = resolveEffectiveServiceTier({
    bodyServiceTier: body.serviceTier,
    annotationServiceTier: ann.serviceTier,
    defaultServiceTier: cfg.defaultServiceTier,
  });

  const turnOpts = {
    input,
    cwd: body.cwd || undefined,
    model: body.model || ann.model || cfg.defaultModel || undefined,
    effort: body.effort || body.reasoningEffort || ann.effort || cfg.defaultEffort || undefined,
    serviceTier: normalizeServiceTierForWire(effectiveServiceTier),
    effectiveServiceTier,
    sandbox: body.sandbox || ann.sandbox || cfg.defaultSandbox || undefined,
    approvalPolicy: body.approvalPolicy || ann.approvalPolicy || cfg.defaultApprovalPolicy || undefined,
  };

  if (turnOpts.cwd) recordRecentWorkspace(turnOpts.cwd);

  const requestedMode = String(body.mode || (body.interrupt ? 'interrupt' : '') || '').trim().toLowerCase();
  const forkOnWriterConflict = Boolean(body.forkOnWriterConflict);

  if (!isBusy) {
    try {
      const res = await startTurnWithAutoResume(threadId, turnOpts);
      return {
        ok: true,
        action: 'started',
        turn: res?.turn || null,
        queuedCount: (threadQueues.get(threadId) || []).length,
      };
    } catch (err) {
      if (isActiveWriterConflictError(err)) {
        if (forkOnWriterConflict) {
          return await forkAndStartTurn(threadId, turnOpts);
        }
        throw makeWriterConflictError(threadId, err?.message || '');
      }
      throw err;
    }
  }

  const effectiveMode = requestedMode || cfg.runningSendPolicy || 'steer';

  if (effectiveMode === 'steer') {
    try {
      const steerRes = await codexBridge.steerTurn(threadId, {
        expectedTurnId: live.activeTurnId,
        input,
      });
      return {
        ok: true,
        action: 'steered',
        turnId: steerRes?.turnId || live.activeTurnId,
        queuedCount: (threadQueues.get(threadId) || []).length,
      };
    } catch {
      // Turn may have just finished right as steer arrived -> fallback to startTurn
      try {
        const res = await startTurnWithAutoResume(threadId, turnOpts);
        return {
          ok: true,
          action: 'started',
          turn: res?.turn || null,
          queuedCount: (threadQueues.get(threadId) || []).length,
        };
      } catch (err) {
        if (isActiveWriterConflictError(err)) {
          if (forkOnWriterConflict) {
            return await forkAndStartTurn(threadId, turnOpts);
          }
          throw makeWriterConflictError(threadId, err?.message || '');
        }
        throw err;
      }
    }
  }

  const queueItem = {
    queueId: `q_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    text: String(body.text || '').trim() || '[附件消息]',
    turnOpts,
    createdAt: new Date().toISOString(),
  };
  const queue = threadQueues.get(threadId) || [];

  if (effectiveMode === 'interrupt') {
    queue.unshift(queueItem);
    threadQueues.set(threadId, queue);
    await codexBridge.interruptTurn(threadId).catch(() => {});
    const afterLive = codexBridge.getThreadLiveState(threadId);
    if (!afterLive.activeTurnId && afterLive.status !== 'active') {
      await drainNextQueuedTurn(threadId).catch(() => {});
    }
  } else {
    queue.push(queueItem);
    threadQueues.set(threadId, queue);
  }

  const latestQueue = threadQueues.get(threadId) || [];
  const queuedTurns = latestQueue.map((q) => ({ queueId: q.queueId, text: q.text, createdAt: q.createdAt }));
  broadcastSse({
    type: 'turn_queued',
    threadId,
    queueId: queueItem.queueId,
    queuedCount: latestQueue.length,
    queuedTurns,
    ts: Date.now(),
  });

  return {
    ok: true,
    action: latestQueue.some((q) => q.queueId === queueItem.queueId) ? 'queued' : 'started',
    interrupted: effectiveMode === 'interrupt',
    queueId: queueItem.queueId,
    queuedCount: latestQueue.length,
    queuedTurns,
  };
}

async function drainNextQueuedTurn(threadId) {
  const live = codexBridge.getThreadLiveState(threadId);
  if (live.activeTurnId || live.status === 'active') return;
  const queue = threadQueues.get(threadId);
  if (!queue || queue.length === 0) return;
  const next = queue.shift();
  if (queue.length === 0) threadQueues.delete(threadId);

  const remaining = (threadQueues.get(threadId) || []).map((q) => ({
    queueId: q.queueId,
    text: q.text,
    createdAt: q.createdAt,
  }));
  broadcastSse({
    type: 'turn_queued',
    threadId,
    dequeuedId: next.queueId,
    queuedCount: remaining.length,
    queuedTurns: remaining,
    ts: Date.now(),
  });

  try {
    await startTurnWithAutoResume(threadId, next.turnOpts);
  } catch (err) {
    broadcastSse({
      type: 'error',
      threadId,
      error: { message: `队列消息发送失败: ${err?.message || err}` },
      willRetry: false,
      ts: Date.now(),
    });
  }
}

const FTS_FAIL_BACKOFF_MS = 30 * 60 * 1000;
const SQLITE_ACTIVE_WRITE_COOLDOWN_MS = 15_000;
const ftsFailedBackoff = new Map(); // threadId -> retryAfterMs
const ftsCooldownTimers = new Map(); // threadId -> Timeout (coalesces active Desktop writes)

function isHiddenOrBtwThread(threadId) {
  if (!threadId) return false;
  const tid = String(threadId);
  return isBtwThreadId(tid) || codexBridge.isHiddenThread(tid);
}

/**
 * Zero-RPC background FTS5 indexer: reads thread metadata from state_5.sqlite
 * and text directly from thread_history_*.sqlite (with < 4 MB rollout fallback).
 * NEVER calls codexBridge.readThread(includeTurns: true).
 */
async function indexThreadByIdAsync(threadId) {
  if (!threadId || isHiddenOrBtwThread(threadId)) return;
  try {
    const sqMeta = readThreadMeta(threadId);
    const ann = getAnnotation(threadId) || {};
    const body = await readThreadHistoryText(threadId, {
      rolloutPath: sqMeta?.rolloutPath || '',
    });

    if (!sqMeta && !body) {
      ftsFailedBackoff.set(threadId, Date.now() + FTS_FAIL_BACKOFF_MS);
      return;
    }

    const title = (ann.titleManual && ann.title)
      ? ann.title
      : (sqMeta?.title || ann.title || `线程 ${String(threadId).slice(0, 8)}`);
    const updatedAt = Math.max(sqMeta?.recencyAtMs || 0, sqMeta?.updatedAtMs || 0, Date.now());
    searchIndex.indexThread({
      threadId: String(threadId),
      title,
      cwd: sqMeta?.cwd || '',
      body: body || title || '',
      updatedAt,
      archived: typeof ann.archived === 'boolean' ? ann.archived : Boolean(sqMeta?.archived),
      partial: false,
    });
    ftsFailedBackoff.delete(threadId);
  } catch {
    // Non-fatal background indexing error; cool down to avoid spin loops
    ftsFailedBackoff.set(threadId, Date.now() + FTS_FAIL_BACKOFF_MS);
  }
}

// --- Bind CodexBridge & BtwManager Events to SSE Hub ---

const BRIDGE_SSE_EVENTS = [
  'status',
  'thread_updated',
  'turn_started',
  'turn_completed',
  'item_started',
  'item_delta',
  'item_completed',
  'plan_updated',
  'diff_updated',
  'token_usage',
  'rate_limits',
  'approval_requested',
  'approval_resolved',
  'error',
];

for (const evName of BRIDGE_SSE_EVENTS) {
  codexBridge.on(evName, (payload) => {
    const tid = payload?.threadId || payload?.params?.threadId || payload?.params?.thread?.id || null;
    if (tid && isHiddenOrBtwThread(tid)) {
      return; // Never leak hidden BTW side-thread events into main UI SSE stream
    }
    broadcastSse({
      type: evName,
      ...(payload && typeof payload === 'object' ? payload : { data: payload }),
      ts: Date.now(),
    });

    if (evName === 'thread_updated' && tid) {
      const mth = payload?.method || '';
      if (mth === 'thread/name/updated') {
        const remoteName = String(payload?.params?.name || payload?.params?.thread?.name || '').trim();
        if (remoteName) {
          upsertAnnotation(tid, { title: remoteName }, { manual: false });
        }
      } else if (mth === 'thread/archived' || mth === 'thread/unarchived') {
        upsertAnnotation(tid, { archived: mth === 'thread/archived' }, { manual: false });
      }
    }

    if (evName === 'turn_completed' && tid) {
      externalFinishedAtMs.delete(tid);
      indexThreadByIdAsync(tid);
      // Dispatch queued turn if any
      setTimeout(() => {
        drainNextQueuedTurn(tid).catch(() => {});
      }, 150);
    }
  });
}

btwManager.on('event', (ev) => {
  broadcastSse(ev);
});

// --- Background FTS5 Backfill & Read-Only Codex SQLite Watcher ---

const FTS_BACKFILL_INITIAL_DELAY_MS = 5000;
const FTS_BACKFILL_STEP_MS = 120;
const FTS_BACKFILL_MAX_PER_CYCLE = 25;
const FTS_BACKFILL_CYCLE_INTERVAL_MS = 60_000;

const ftsPriorityQueue = [];
let ftsBackfillTimer = null;
let ftsBackfillRunning = false;

function enqueueFtsBackfillId(threadId) {
  const tid = String(threadId || '').trim();
  if (!tid || isHiddenOrBtwThread(tid)) return;
  if (!ftsPriorityQueue.includes(tid)) {
    ftsPriorityQueue.push(tid);
    if (ftsPriorityQueue.length > 50) ftsPriorityQueue.shift();
  }
}

function scheduleDeferredFtsIndex(threadId, delayMs = SQLITE_ACTIVE_WRITE_COOLDOWN_MS) {
  const tid = String(threadId || '').trim();
  if (!tid || shuttingDown || isHiddenOrBtwThread(tid)) return;
  const existing = ftsCooldownTimers.get(tid);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    ftsCooldownTimers.delete(tid);
    if (shuttingDown) return;
    enqueueFtsBackfillId(tid);
    if (!ftsBackfillRunning) {
      scheduleFtsBackfill(500);
    }
  }, Math.max(1000, delayMs));
  if (typeof timer.unref === 'function') timer.unref();
  ftsCooldownTimers.set(tid, timer);
}

function scheduleFtsBackfill(delayMs) {
  if (shuttingDown || ftsBackfillTimer) return;
  ftsBackfillTimer = setTimeout(() => {
    ftsBackfillTimer = null;
    runFtsBackfillCycle().catch(() => {});
  }, delayMs);
  if (typeof ftsBackfillTimer.unref === 'function') {
    ftsBackfillTimer.unref();
  }
}

async function runFtsBackfillCycle() {
  if (shuttingDown || ftsBackfillRunning) return;
  ftsBackfillRunning = true;
  let processed = 0;
  let moreRemaining = false;

  try {
    const btwIds = loadBtwThreadIds();
    const candidates = [];
    const seen = new Set();

    while (ftsPriorityQueue.length > 0 && candidates.length < FTS_BACKFILL_MAX_PER_CYCLE) {
      const tid = ftsPriorityQueue.shift();
      if (tid && !btwIds.has(tid) && !codexBridge.isHiddenThread(tid) && !seen.has(tid)) {
        seen.add(tid);
        candidates.push({ threadId: tid, updatedAt: Date.now() });
      }
    }

    // Pull candidate order from read-only SQLite (newest first) + partial rows in search.db
    const nowMs = Date.now();
    const sqMap = readThreadMetaMap();
    if (sqMap.size > 0) {
      const sortedSq = [...sqMap.values()]
        .filter((m) => m && m.id && !btwIds.has(m.id) && !codexBridge.isHiddenThread(m.id))
        .sort((a, b) => (b.recencyAtMs || b.updatedAtMs || 0) - (a.recencyAtMs || a.updatedAtMs || 0))
        .slice(0, 160);
      for (const m of sortedSq) {
        if (seen.has(m.id)) continue;
        // Skip threads actively being written by Desktop within the 15s cooldown window
        const lastWriteMs = Math.max(m.recencyAtMs || 0, m.updatedAtMs || 0);
        if (lastWriteMs > 0 && nowMs - lastWriteMs < SQLITE_ACTIVE_WRITE_COOLDOWN_MS) {
          scheduleDeferredFtsIndex(m.id, SQLITE_ACTIVE_WRITE_COOLDOWN_MS);
          continue;
        }
        seen.add(m.id);
        candidates.push({ threadId: m.id, updatedAt: lastWriteMs });
      }
    }

    for (const partialId of searchIndex.getPartialThreadIds(80)) {
      if (!partialId || btwIds.has(partialId) || codexBridge.isHiddenThread(partialId) || seen.has(partialId)) continue;
      seen.add(partialId);
      candidates.push({ threadId: partialId, updatedAt: 0 });
    }

    const eligibleCandidates = candidates.filter((c) => {
      if (ftsCooldownTimers.has(c.threadId)) return false;
      const until = ftsFailedBackoff.get(c.threadId) || 0;
      if (until > nowMs) return false;
      if (until) ftsFailedBackoff.delete(c.threadId);
      return true;
    });
    const toIndex = searchIndex.getNeedsBackfillIds(eligibleCandidates, FTS_BACKFILL_MAX_PER_CYCLE + 1);
    if (toIndex.length > FTS_BACKFILL_MAX_PER_CYCLE) {
      moreRemaining = true;
      toIndex.length = FTS_BACKFILL_MAX_PER_CYCLE;
    }

    for (const tid of toIndex) {
      if (shuttingDown) break;
      const live = codexBridge.getThreadLiveState(tid);
      if (live?.activeTurnId) continue;
      await indexThreadByIdAsync(tid);
      processed += 1;
      if (processed < toIndex.length && !shuttingDown) {
        await new Promise((resolve) => {
          const t = setTimeout(resolve, FTS_BACKFILL_STEP_MS);
          if (typeof t.unref === 'function') t.unref();
        });
      }
    }
  } catch {
    // Non-fatal background backfill error
  } finally {
    ftsBackfillRunning = false;
    if (!shuttingDown && (moreRemaining || ftsPriorityQueue.length > 0)) {
      scheduleFtsBackfill(FTS_BACKFILL_CYCLE_INTERVAL_MS);
    }
  }
}

// Seed baseline token counts from read-only SQLite so external Desktop completions can be detected accurately
try {
  for (const [tid, meta] of readThreadMetaMap().entries()) {
    if (tid && Number.isFinite(meta?.tokensUsed)) {
      lastKnownSqliteTokens.set(tid, meta.tokensUsed);
    }
  }
} catch {}

const sqliteWatcher = createCodexSqliteWatcher((changedThreadIds) => {
  const btwIds = loadBtwThreadIds();
  const filtered = (Array.isArray(changedThreadIds) ? changedThreadIds : [])
    .filter((id) => id && !btwIds.has(id) && !codexBridge.isHiddenThread(id));

  // Detect external Desktop turn completions & archive/title sync via fresh SQLite read
  const freshMeta = (() => {
    try {
      return readThreadMetaMap({ force: true });
    } catch {
      return new Map();
    }
  })();

  const nowMs = Date.now();
  try {
    for (const tid of filtered) {
      const sq = freshMeta.get(tid);
      if (!sq) continue;
      const prevTok = lastKnownSqliteTokens.get(tid);
      const curTok = Number(sq.tokensUsed || 0);
      lastKnownSqliteTokens.set(tid, curTok);
      const live = codexBridge.getThreadLiveState(tid);
      const isLocallyActive = Boolean(live?.activeTurnId || live?.status === 'active');
      if (!isLocallyActive && prevTok !== undefined && curTok > prevTok) {
        externalFinishedAtMs.set(tid, sq.updatedAtMs || nowMs);
      }
      const ann = getAnnotation(tid);
      if (ann && typeof ann.archived === 'boolean' && ann.archived !== Boolean(sq.archived)) {
        upsertAnnotation(tid, { archived: Boolean(sq.archived) }, { manual: false });
      }
    }
  } catch {}

  if (sseClients.size > 0) {
    broadcastSse({
      type: 'thread_updated',
      method: 'sqlite/changed',
      source: 'sqlite',
      threadId: filtered[0] || null,
      changedThreadIds: filtered,
      ts: Date.now(),
    });
  }

  // Coalesce active Desktop writes behind a 15s cooldown so streaming threads are never re-indexed every 2s
  for (const tid of filtered.slice(0, 6)) {
    const sq = freshMeta.get(tid);
    const lastWriteMs = Math.max(sq?.recencyAtMs || 0, sq?.updatedAtMs || 0);
    if (!lastWriteMs || nowMs - lastWriteMs < SQLITE_ACTIVE_WRITE_COOLDOWN_MS) {
      scheduleDeferredFtsIndex(tid, SQLITE_ACTIVE_WRITE_COOLDOWN_MS);
    } else {
      enqueueFtsBackfillId(tid);
      if (!ftsBackfillRunning) {
        scheduleFtsBackfill(2000);
      }
    }
  }
}, { intervalMs: 2500, debounceMs: 250 });

// --- Dual-Engine Peer Status (10s Cache) & Handoff Box ---

const PEER_STATUS_CACHE_TTL_MS = 10_000;
const PEER_DEFAULT_URL = 'http://127.0.0.1:8787';
const SELF_ENGINE_ID = 'codex';
const SELF_SERVICE_NAME = 'codex-lan';
const AW_PEER_CATALOG = [
  { id: 'antigravity', name: 'Antigravity', path: '/antigravity/', localPort: 8787, expectedService: 'antigravity-lan' },
  { id: 'codex', name: 'Codex', path: '/codex/', localPort: 8788, expectedService: 'codex-lan' },
  { id: 'zcode', name: 'ZCode', path: '/zcode/', localPort: 8789, expectedService: 'zcode-lan' },
];
const KNOWN_AW_SERVICES = new Set(AW_PEER_CATALOG.map((p) => p.expectedService));
const HANDOFF_ID_RE = /^[a-zA-Z0-9_-]{4,96}$/;
const HANDOFF_TTL_MS = 24 * 60 * 60 * 1000;
const LOCAL_HANDOFFS_DIR = path.join(CONFIG_DIR, 'handoffs');

let peerStatusCache = { key: '', fetchedAt: 0, payload: null };
let peersStatusCache = { key: '', fetchedAt: 0, payload: null };

function parsePortFromUrl(urlStr, fallbackPort = 8787) {
  try {
    const u = new URL(urlStr);
    if (u.port) return Number(u.port) || fallbackPort;
    return u.protocol === 'https:' ? 443 : 80;
  } catch {
    return fallbackPort;
  }
}

async function fetchPeerWorkbenchStatus({ fresh = false } = {}) {
  const cfg = getConfig();
  const rawSetting = String(cfg.peerWorkbenchUrl || '').trim();
  const lowered = rawSetting.toLowerCase();
  if (lowered === 'disabled' || lowered === 'off' || lowered === 'none') {
    return {
      ok: true,
      configured: false,
      online: false,
      peer: {
        id: 'antigravity',
        name: 'Antigravity',
        path: '/antigravity/',
        localPort: 8787,
        version: '',
        activeCount: 0,
        pendingCount: 0,
      },
    };
  }

  const configured = Boolean(rawSetting);
  const probeBase = (rawSetting || PEER_DEFAULT_URL).replace(/\/+$/, '');
  const cacheKey = `${configured ? '1' : '0'}:${probeBase}`;
  const now = Date.now();
  if (!fresh && peerStatusCache.payload && peerStatusCache.key === cacheKey && now - peerStatusCache.fetchedAt < PEER_STATUS_CACHE_TTL_MS) {
    return peerStatusCache.payload;
  }

  const localPort = parsePortFromUrl(probeBase, 8787);
  let online = false;
  let version = '';
  let activeCount = 0;
  let pendingCount = 0;

  try {
    const res = await fetch(`${probeBase}/api/health`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(1500),
    });
    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (data && data.ok === true && data.service !== SELF_SERVICE_NAME) {
        online = true;
        version = String(data.version || '');
        activeCount = Number(
          data.activeCount
          ?? data.activeSessionsCount
          ?? data.runningSessionsCount
          ?? data.activeTurnsCount
          ?? 0,
        ) || 0;
        pendingCount = Number(
          data.pendingCount
          ?? data.pendingPermissionsCount
          ?? data.pendingApprovalsCount
          ?? 0,
        ) || 0;
      }
    }
  } catch {
    online = false;
  }

  const payload = {
    ok: true,
    configured,
    online,
    peer: {
      id: 'antigravity',
      name: 'Antigravity',
      path: '/antigravity/',
      localPort,
      version,
      activeCount,
      pendingCount,
    },
  };
  peerStatusCache = { key: cacheKey, fetchedAt: now, payload };
  return payload;
}

function resolveMultiPeerSpecs(cfg) {
  const byId = new Map();
  for (const base of AW_PEER_CATALOG) {
    if (base.id === SELF_ENGINE_ID) continue;
    byId.set(base.id, {
      id: base.id,
      name: base.name,
      path: base.path,
      localPort: base.localPort,
      expectedService: base.expectedService,
      url: '',
      configured: false,
      disabled: false,
    });
  }

  // Legacy peerWorkbenchUrl overrides the primary legacy peer ('antigravity')
  const rawSetting = String(cfg.peerWorkbenchUrl || process.env.CODEX_LAN_PEER_URL || '').trim();
  const lowered = rawSetting.toLowerCase();
  const legacySpec = byId.get('antigravity');
  if (legacySpec) {
    if (lowered === 'disabled' || lowered === 'off' || lowered === 'none') {
      legacySpec.disabled = true;
      legacySpec.configured = false;
      legacySpec.url = '';
    } else if (rawSetting) {
      try {
        const parsed = new URL(rawSetting);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          legacySpec.url = parsed.toString().replace(/\/+$/, '');
          legacySpec.configured = true;
          legacySpec.localPort = parsePortFromUrl(legacySpec.url, legacySpec.localPort);
          if (parsed.pathname && parsed.pathname !== '/') {
            legacySpec.path = parsed.pathname.endsWith('/') ? parsed.pathname : `${parsed.pathname}/`;
          }
        }
      } catch {}
    }
  }

  // Optional peerWorkbenches overrides / extends peer list
  const extraPeers = normalizePeerWorkbenches(cfg.peerWorkbenches);
  for (const entry of extraPeers) {
    if (entry.id === SELF_ENGINE_ID) continue;
    const prev = byId.get(entry.id);
    if (prev) {
      if (entry.name) prev.name = entry.name;
      if (entry.path) prev.path = entry.path;
      if (entry.localPort > 0) prev.localPort = entry.localPort;
      if (entry.url === 'disabled') {
        prev.disabled = true;
        prev.configured = false;
        prev.url = '';
      } else if (entry.url) {
        prev.disabled = false;
        prev.configured = true;
        prev.url = entry.url;
      }
    } else {
      const isDisabled = entry.url === 'disabled';
      byId.set(entry.id, {
        id: entry.id,
        name: entry.name || entry.id,
        path: entry.path || `/${entry.id}/`,
        localPort: entry.localPort || 0,
        expectedService: '',
        url: isDisabled ? '' : (entry.url || ''),
        configured: Boolean(!isDisabled && entry.url),
        disabled: isDisabled,
      });
    }
  }

  return Array.from(byId.values());
}

async function probeSinglePeer(spec) {
  if (spec.disabled) {
    return {
      id: spec.id,
      name: spec.name,
      path: spec.path,
      localPort: spec.localPort,
      configured: false,
      online: false,
      version: '',
      activeCount: 0,
      pendingCount: 0,
    };
  }

  const probeBase = spec.url
    ? spec.url.replace(/\/+$/, '')
    : (spec.localPort > 0 ? `http://127.0.0.1:${spec.localPort}` : '');

  if (!probeBase) {
    return {
      id: spec.id,
      name: spec.name,
      path: spec.path,
      localPort: spec.localPort,
      configured: Boolean(spec.configured),
      online: false,
      version: '',
      activeCount: 0,
      pendingCount: 0,
      ...(spec.url ? { url: spec.url } : {}),
    };
  }

  try {
    const res = await fetch(`${probeBase}/api/health`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json().catch(() => null);
    if (!data || typeof data !== 'object' || data.ok === false) {
      throw new Error('Unexpected peer health payload');
    }
    const svc = String(data.service || '').trim();
    if (svc === SELF_SERVICE_NAME) {
      throw new Error('Self-echo peer health rejected');
    }
    if (spec.expectedService && svc && svc !== spec.expectedService && svc !== spec.id && KNOWN_AW_SERVICES.has(svc)) {
      throw new Error(`Mismatched peer service: ${svc}`);
    }
    const activeCount = Number(
      data.activeCount
      ?? data.activeSessionsCount
      ?? data.runningSessionsCount
      ?? data.activeTurnsCount
      ?? 0,
    ) || 0;
    const pendingCount = Number(
      data.pendingCount
      ?? data.pendingPermissionsCount
      ?? data.pendingApprovalsCount
      ?? 0,
    ) || 0;
    const version = String(data.version || '').trim();
    return {
      id: spec.id,
      name: spec.name,
      path: spec.path,
      localPort: spec.localPort,
      configured: true,
      online: true,
      version,
      activeCount,
      pendingCount,
      ...(spec.url ? { url: spec.url } : {}),
    };
  } catch {
    return {
      id: spec.id,
      name: spec.name,
      path: spec.path,
      localPort: spec.localPort,
      configured: Boolean(spec.configured),
      online: false,
      version: '',
      activeCount: 0,
      pendingCount: 0,
      ...(spec.url ? { url: spec.url } : {}),
    };
  }
}

async function fetchPeersWorkbenchStatus({ fresh = false } = {}) {
  const cfg = getConfig();
  const specs = resolveMultiPeerSpecs(cfg);
  const cacheKey = specs.map((s) => `${s.id}|${s.url}|${s.path}|${s.localPort}|${s.disabled ? 1 : 0}`).join(';');
  const now = Date.now();
  if (!fresh && peersStatusCache.payload && peersStatusCache.key === cacheKey && now - peersStatusCache.fetchedAt < PEER_STATUS_CACHE_TTL_MS) {
    return peersStatusCache.payload;
  }

  const peers = await Promise.all(specs.map((spec) => probeSinglePeer(spec)));
  const payload = {
    ok: true,
    self: SELF_ENGINE_ID,
    peers,
  };
  peersStatusCache = { key: cacheKey, fetchedAt: now, payload };
  return payload;
}

function makeHttpError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function safeDecodeUriSegment(raw) {
  try {
    return decodeURIComponent(String(raw ?? ''));
  } catch {
    throw makeHttpError('无效的 URL 路径编码', 400);
  }
}

function getExtraAllowedRoots(cfg = getConfig()) {
  const pinned = Array.isArray(cfg.pinnedWorkspaces)
    ? cfg.pinnedWorkspaces.map((w) => (typeof w === 'string' ? w : w?.path)).filter(Boolean)
    : [];
  return [cfg.defaultCwd, ...pinned].filter(Boolean);
}

function isLoopbackRemoteAddress(addr) {
  const ip = String(addr || '').trim().replace(/^::ffff:/, '');
  return ip === '127.0.0.1' || ip === '::1' || /^127\.\d+\.\d+\.\d+$/.test(ip);
}

function formatByteLimit(maxBytes) {
  if (maxBytes >= 1024 * 1024) {
    const mb = Math.round((maxBytes / (1024 * 1024)) * 10) / 10;
    return `${mb}MB`;
  }
  if (maxBytes >= 1024) {
    return `${Math.round(maxBytes / 1024)}KB`;
  }
  return `${maxBytes}B`;
}

function saveHandoffRecord(record) {
  if (typeof workbenchBridge.writeHandoffRecord === 'function') {
    return workbenchBridge.writeHandoffRecord(record);
  }
  const id = String(record?.id || '').trim();
  if (!HANDOFF_ID_RE.test(id)) throw makeHttpError('无效的交接 ID', 400);
  fs.mkdirSync(LOCAL_HANDOFFS_DIR, { recursive: true, mode: 0o700 });
  try {
    const now = Date.now();
    for (const ent of fs.readdirSync(LOCAL_HANDOFFS_DIR, { withFileTypes: true })) {
      if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
      const fp = path.join(LOCAL_HANDOFFS_DIR, ent.name);
      try {
        if (now - fs.statSync(fp).mtimeMs > HANDOFF_TTL_MS) fs.unlinkSync(fp);
      } catch {}
    }
  } catch {}
  const fp = path.join(LOCAL_HANDOFFS_DIR, `${id}.json`);
  const tmp = `${fp}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, fp);
  return record;
}

function loadHandoffRecord(id) {
  if (typeof workbenchBridge.readHandoffRecord === 'function') {
    return workbenchBridge.readHandoffRecord(id);
  }
  const cleanId = String(id || '').trim();
  if (!HANDOFF_ID_RE.test(cleanId)) return null;
  const fp = path.join(LOCAL_HANDOFFS_DIR, `${cleanId}.json`);
  try {
    if (!fs.existsSync(fp)) return null;
    if (Date.now() - fs.statSync(fp).mtimeMs > HANDOFF_TTL_MS) {
      try { fs.unlinkSync(fp); } catch {}
      return null;
    }
    return JSON.parse(fs.readFileSync(fp, 'utf8'));
  } catch {
    return null;
  }
}

async function extractThreadHandoffContext(threadId) {
  const tid = String(threadId || '').trim();
  if (!tid) return { cwd: '', title: '', summary: '', diffSnippet: '' };
  let rawThread = null;
  try {
    const loaded = await loadThreadWithPagination(tid, {
      includeTurns: true,
      allTurns: false,
      turnLimit: 6,
    });
    rawThread = loaded?.rawThread || null;
  } catch {}

  const ann = getAnnotation(tid) || {};
  const live = codexBridge.getThreadLiveState(tid);
  const sq = readThreadMeta(tid);
  const cwd = String(rawThread?.cwd || sq?.cwd || '');
  const title = rawThread ? deriveThreadTitle(rawThread, ann) : (ann.title || sq?.title || 'Codex 会话交接');

  const summaryParts = [];
  const diffChunks = [];
  const turns = Array.isArray(rawThread?.turns) ? rawThread.turns : [];
  const recentTurns = turns.slice(-6);

  for (const turn of recentTurns) {
    const items = Array.isArray(turn?.items) ? turn.items : [];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      if (item.type === 'userMessage') {
        const text = Array.isArray(item.content)
          ? item.content.map((c) => (c?.type === 'text' ? c.text : '')).filter(Boolean).join('\n')
          : String(item.text || '');
        if (text.trim()) summaryParts.push(`用户需求：${text.trim().slice(0, 600)}`);
      } else if (item.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim()) {
        summaryParts.push(`Codex 进展/结论：${item.text.trim().slice(0, 1000)}`);
      } else if (item.type === 'plan' && typeof item.text === 'string' && item.text.trim()) {
        summaryParts.push(`执行计划：${item.text.trim().slice(0, 500)}`);
      } else if (item.type === 'fileChange' && Array.isArray(item.changes)) {
        const paths = item.changes.map((c) => c?.path).filter(Boolean);
        if (paths.length) summaryParts.push(`已修改文件：${paths.join(', ')}`);
        for (const c of item.changes) {
          if (c?.diff) {
            diffChunks.push(c.diff.includes('+++') ? c.diff : `--- a/${c.path || 'file'}\n+++ b/${c.path || 'file'}\n${c.diff}`);
          }
        }
      }
    }
  }

  let summary = summaryParts.join('\n\n').trim();
  if (!summary && rawThread) {
    summary = extractThreadSearchText(rawThread).slice(0, 3600);
  }
  if (summary.length > 4800) {
    summary = summary.slice(-4800);
  }

  let diffSnippet = String(live?.latestDiff?.diff || '').trim();
  if (!diffSnippet && diffChunks.length > 0) {
    diffSnippet = diffChunks.join('\n').trim();
  }
  if (diffSnippet.length > 6000) {
    diffSnippet = `${diffSnippet.slice(0, 6000)}\n... (diff 已截断)`;
  }

  return { cwd, title, summary, diffSnippet };
}

// --- HTTP Utilities, Auth, Security Headers, Multipart & Static Serving ---

function applySecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
}

function parseCookies(req) {
  const raw = req.headers.cookie || '';
  const map = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      try {
        map[k] = decodeURIComponent(v);
      } catch {
        map[k] = v;
      }
    }
  }
  return map;
}

function getClientIp(req) {
  const remoteAddr = req.socket?.remoteAddress || 'unknown';
  if (isLoopbackRemoteAddress(remoteAddr)) {
    const fwd = req.headers['x-forwarded-for'];
    if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
  }
  return remoteAddr;
}

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function sendJsonGzip(req, res, status, obj, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const acceptEnc = String(req?.headers?.['accept-encoding'] || '');
  if (body.length > 4096 && /\bgzip\b/i.test(acceptEnc)) {
    try {
      const gz = zlib.gzipSync(body, { level: 6 });
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Encoding': 'gzip',
        Vary: 'Accept-Encoding',
        'Cache-Control': 'no-store',
        ...extraHeaders,
      });
      res.end(gz);
      return;
    } catch {}
  }
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function readRawBody(req, maxBytes = 24 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let settled = false;
    const chunks = [];
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(val);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        finish(makeHttpError(`请求体过大（超过 ${formatByteLimit(maxBytes)} 限制）`, 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => finish(null, Buffer.concat(chunks)));
    req.on('aborted', () => finish(makeHttpError('客户端中止了请求上传', 400)));
    req.on('close', () => {
      if (!settled && !req.complete) {
        finish(makeHttpError('请求连接提前关闭', 400));
      }
    });
    req.on('error', (err) => finish(err));
  });
}

async function readJsonBody(req, maxBytes = 24 * 1024 * 1024) {
  const buf = await readRawBody(req, maxBytes);
  if (buf.length === 0) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw makeHttpError('无效的 JSON 请求体', 400);
  }
}

function parseMultipartSingleFile(buf, contentType) {
  const m = String(contentType || '').match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (!m) throw makeHttpError('无效的 multipart/form-data 边界', 400);
  const boundary = m[1] || m[2];
  const delim = Buffer.from(`--${boundary}`);
  const headerSep = Buffer.from('\r\n\r\n');

  let pos = buf.indexOf(delim);
  while (pos >= 0) {
    const start = pos + delim.length;
    if (buf[start] === 45 && buf[start + 1] === 45) break; // -- closing boundary
    const partStart = buf[start] === 13 && buf[start + 1] === 10 ? start + 2 : start;
    const nextPos = buf.indexOf(delim, partStart);
    if (nextPos < 0) break;

    const part = buf.subarray(partStart, nextPos >= 2 && buf[nextPos - 2] === 13 && buf[nextPos - 1] === 10 ? nextPos - 2 : nextPos);
    const sepIdx = part.indexOf(headerSep);
    if (sepIdx > 0) {
      const headersStr = part.subarray(0, sepIdx).toString('utf8');
      const fileData = part.subarray(sepIdx + 4);
      const dispMatch = headersStr.match(/content-disposition:[^\r\n]*filename="([^"]+)"/i);
      if (dispMatch) {
        const typeMatch = headersStr.match(/content-type:\s*([^\r\n;]+)/i);
        return {
          name: dispMatch[1],
          mimeType: typeMatch ? typeMatch[1].trim() : 'application/octet-stream',
          base64: fileData.toString('base64'),
        };
      }
    }
    pos = nextPos;
  }
  throw makeHttpError('未在表单中找到上传文件', 400);
}

export function extractAuthToken(req) {
  const authHeader = String(req?.headers?.authorization || '').trim();
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  const bearer = bearerMatch ? bearerMatch[1].trim() : '';
  const cookies = parseCookies(req);
  return bearer || cookies[COOKIE_NAME] || '';
}

export function resolveAuthSession(req) {
  const authHeader = String(req?.headers?.authorization || '').trim();
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  const bearer = bearerMatch ? bearerMatch[1].trim() : '';
  if (bearer) {
    const bearerSession = validateSessionToken(bearer);
    if (bearerSession) return bearerSession;
  }
  const cookies = parseCookies(req);
  const cookieToken = cookies[COOKIE_NAME] || '';
  if (cookieToken && cookieToken !== bearer) {
    return validateSessionToken(cookieToken);
  }
  return null;
}

function requireAuth(req, res) {
  const session = resolveAuthSession(req);
  if (!session) {
    sendJson(res, 401, { ok: false, error: '未登录或会话已过期', code: 'UNAUTHORIZED' });
    return null;
  }
  return session;
}

const UNSAFE_INLINE_EXTS = new Set(['.html', '.htm', '.svg']);

function serveStaticFile(req, res, filePath, opts = {}) {
  let stat;
  try {
    fs.accessSync(filePath, fs.constants.R_OK);
    stat = fs.statSync(filePath);
  } catch (err) {
    const code = err?.code === 'EACCES' || err?.code === 'EPERM' ? 403 : 404;
    res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(code === 403 ? 'Forbidden' : 'Not Found');
    return;
  }
  if (!stat.isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const mime = getMimeType(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const base = path.basename(filePath);
  const isFont = ext === '.woff2' || ext === '.woff';
  const noCache = ext === '.html' || ext === '.js' || ext === '.css' || base === 'sw.js';
  const isHead = req?.method === 'HEAD';

  if (path.resolve(filePath) === path.join(PUBLIC_DIR, 'index.html')) {
    const raw = fs.readFileSync(filePath, 'utf8');
    const injected = raw
      .replace(/^\s*<meta\s+name="app-(?:version|build)"[^>]*>\r?\n?/gim, '')
      .replace(/(<button\s+id="brandVersionPill"[^>]*>)v[^<]*(<\/button>)/i, `$1v${APP_VERSION}$2`)
      .replace(
        '</head>',
        `  <meta name="app-build" content="${SERVER_BUILD_HASH}" />\n  <meta name="app-version" content="v${APP_VERSION}" />\n</head>`,
      );
    const bodyBuf = Buffer.from(injected, 'utf8');
    res.writeHead(200, {
      'Content-Type': mime,
      'Content-Length': bodyBuf.length,
      'Cache-Control': 'no-cache',
    });
    res.end(isHead ? undefined : bodyBuf);
    return;
  }

  const headers = {
    'Content-Type': mime,
    'Content-Length': stat.size,
    'Cache-Control': opts.noStore
      ? 'private, no-store'
      : (isFont
          ? 'public, max-age=31536000, immutable'
          : (noCache ? 'no-cache' : 'public, max-age=3600')),
  };
  if (base === 'sw.js') {
    headers['Service-Worker-Allowed'] = '/';
  }
  if (opts.sandboxUnsafe && UNSAFE_INLINE_EXTS.has(ext)) {
    const asciiFallback = base.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '') || 'download';
    headers['Content-Disposition'] = `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(base)}`;
    headers['Content-Security-Policy'] = 'sandbox';
  }
  res.writeHead(200, headers);
  if (isHead) {
    res.end();
    return;
  }
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Internal Server Error');
    } else if (!res.writableEnded) {
      res.destroy();
    }
  });
  res.on('close', () => {
    if (!stream.destroyed) stream.destroy();
  });
  stream.pipe(res);
}

// --- Changelog Parser ---

function parseSemverTuple(verStr = '') {
  const m = String(verStr || '').match(/(\d+)\.(\d+)\.(\d+)/);
  if (!m) return [0, 0, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function classifyChangelogTag(headings = []) {
  const arr = Array.isArray(headings) ? headings : [String(headings || '')];
  const joined = arr.join(' ').toLowerCase();
  const hasAdd = /added|feat|new|新增/.test(joined);
  const hasUpd = /upgraded|changed|更新|升级/.test(joined);
  const hasFix = /fixed|bug|修复/.test(joined);
  const hasOpt = /polished|opt|perf|优化|体验/.test(joined);
  if (hasAdd && !hasUpd && !hasFix) return '新增';
  if (hasFix && !hasAdd && !hasUpd) return '修复';
  if (hasOpt && !hasAdd && !hasUpd) return '优化';
  if (hasAdd) return '新增';
  if (hasFix) return '修复';
  if (hasUpd) return '更新';
  return '优化';
}

function parseChangelogFile() {
  try {
    if (!fs.existsSync(CHANGELOG_PATH)) {
      return { ok: true, current_version: `v${APP_VERSION}`, latest_date: '', total: 0, entries: [] };
    }
    const st = fs.statSync(CHANGELOG_PATH);
    if (changelogCache.payload && changelogCache.mtimeMs === st.mtimeMs) {
      return changelogCache.payload;
    }
    const raw = fs.readFileSync(CHANGELOG_PATH, 'utf8').replace(/\r\n/g, '\n');
    const lines = raw.split('\n');
    const entries = [];
    let cur = null;
    let curSection = null;

    const flushCur = () => {
      if (!cur) return;
      cur.tag = classifyChangelogTag(cur._headings);
      const firstLead = cur.changes[0]?.lead || cur.changes[0]?.text || '';
      cur.title = firstLead.replace(/（[^）]*）/g, '').slice(0, 48) || `版本 ${cur.version} 更新`;
      cur.markdown = cur._rawLines.join('\n').trim();
      delete cur._headings;
      delete cur._rawLines;
      entries.push(cur);
      cur = null;
      curSection = null;
    };

    for (const line of lines) {
      const h2 = line.match(/^##\s+\[?v?([0-9]+\.[0-9]+\.[0-9]+)\]?\s*(?:[-–—]\s*(\d{4}-\d{2}-\d{2}))?/i);
      if (h2) {
        flushCur();
        cur = {
          version: `v${h2[1]}`,
          date: h2[2] || '',
          isLatest: false,
          tag: '更新',
          title: '',
          sections: [],
          changes: [],
          markdown: '',
          _headings: [],
          _rawLines: [line],
        };
        curSection = null;
        continue;
      }
      if (!cur) continue;
      cur._rawLines.push(line);

      const h3 = line.match(/^###\s+(.+)$/);
      if (h3) {
        const heading = h3[1].trim();
        cur._headings.push(heading);
        curSection = {
          heading,
          tag: classifyChangelogTag(heading),
          items: [],
        };
        cur.sections.push(curSection);
        continue;
      }
      const bullet = line.match(/^(\s*)[-*]\s+(.+)$/);
      if (bullet) {
        const indent = bullet[1].length;
        const body = bullet[2].trim();
        const leadMatch = body.match(/^\*\*(.+?)\*\*(?:[：:]\s*(.*))?$/);
        const item = leadMatch
          ? { lead: leadMatch[1].trim(), text: (leadMatch[2] || '').trim() }
          : { lead: '', text: body.replace(/\*\*(.+?)\*\*/g, '$1') };

        if (!curSection) {
          curSection = { heading: '更新内容', tag: '更新', items: [] };
          cur.sections.push(curSection);
        }
        curSection.items.push(item);
        cur.changes.push({ ...item, sub: indent >= 2 });
      }
    }
    flushCur();

    entries.sort((a, b) => {
      const da = a.date || '';
      const db = b.date || '';
      if (da !== db) return db.localeCompare(da);
      const va = parseSemverTuple(a.version);
      const vb = parseSemverTuple(b.version);
      for (let i = 0; i < 3; i += 1) {
        if (va[i] !== vb[i]) return vb[i] - va[i];
      }
      return 0;
    });

    entries.forEach((entry, idx) => {
      entry.isLatest = idx === 0;
    });

    const payload = {
      ok: true,
      current_version: `v${APP_VERSION}`,
      latest_date: entries[0]?.date || '',
      total: entries.length,
      entries,
    };
    changelogCache = { mtimeMs: st.mtimeMs, payload };
    return payload;
  } catch (err) {
    return { ok: false, error: err?.message || '读取更新日志失败', current_version: `v${APP_VERSION}`, entries: [] };
  }
}

// --- Markdown Export Formatter ---

function exportThreadToMarkdown(thread) {
  const lines = [];
  lines.push(`# ${thread.title || 'Codex 会话记录'}`);
  lines.push('');
  lines.push(`- **会话 ID**: \`${thread.id}\``);
  if (thread.cwd) lines.push(`- **工作区**: \`${thread.cwd}\``);
  if (thread.model) lines.push(`- **模型**: \`${thread.model}\``);
  if (thread.createdAt) lines.push(`- **创建时间**: ${thread.createdAt}`);
  lines.push(`- **导出时间**: ${new Date().toISOString()}`);
  lines.push('');
  lines.push('---');
  lines.push('');

  const items = Array.isArray(thread.items) ? thread.items : [];
  for (const item of items) {
    const t = item.type || '';
    if (t === 'userMessage') {
      const text = Array.isArray(item.content)
        ? item.content.map((c) => (c?.type === 'text' ? c.text : (c?.type === 'localImage' ? `[图片: ${path.basename(c.path || '')}]` : ''))).filter(Boolean).join('\n')
        : String(item.text || '');
      lines.push('## 用户');
      lines.push('');
      lines.push(text.trim() || '(空消息)');
      lines.push('');
    } else if (t === 'agentMessage') {
      lines.push('## Codex');
      lines.push('');
      lines.push(String(item.text || '').trim());
      lines.push('');
    } else if (t === 'reasoning') {
      const sum = Array.isArray(item.summary) ? item.summary.join('\n') : String(item.reasoningSummary || '');
      if (sum.trim()) {
        lines.push('<details><summary>思考摘要</summary>');
        lines.push('');
        lines.push(sum.trim());
        lines.push('');
        lines.push('</details>');
        lines.push('');
      }
    } else if (t === 'commandExecution') {
      const cmd = Array.isArray(item.command) ? item.command.join(' ') : String(item.command || '');
      lines.push(`### 命令执行: \`${cmd}\``);
      if (item.aggregatedOutput) {
        lines.push('');
        lines.push('```text');
        lines.push(String(item.aggregatedOutput).trimEnd().slice(0, 8000));
        lines.push('```');
      }
      lines.push('');
    } else if (t === 'fileChange') {
      lines.push('### 文件变更');
      const changes = Array.isArray(item.changes) ? item.changes : [];
      for (const c of changes) {
        lines.push(`- \`${c.path || ''}\` (${c.kind?.type || c.kind || 'modified'})`);
        if (c.diff) {
          lines.push('```diff');
          lines.push(String(c.diff).trimEnd().slice(0, 8000));
          lines.push('```');
        }
      }
      lines.push('');
    } else if (t === 'plan' && item.text) {
      lines.push('### 计划');
      lines.push('');
      lines.push(String(item.text).trim());
      lines.push('');
    }
  }
  return lines.join('\n');
}

// --- Local Fuzzy File Search Fallback ---

function scoreFuzzyFile(relPath, name, q) {
  const lowerRel = relPath.toLowerCase();
  const lowerName = name.toLowerCase();
  if (!q) {
    const depth = relPath.split('/').length;
    return 1000 - depth * 40 - relPath.length;
  }
  if (lowerName === q) return 1000 - relPath.length;
  if (lowerName.startsWith(q)) return 850 - relPath.length;
  const nameIdx = lowerName.indexOf(q);
  if (nameIdx >= 0) return 700 - nameIdx * 4 - relPath.length;
  const relIdx = lowerRel.indexOf(q);
  if (relIdx >= 0) return 500 - relIdx * 2 - relPath.length;

  // Ordered subsequence match
  let qi = 0;
  let consecutive = 0;
  let bonus = 0;
  for (let i = 0; i < lowerRel.length && qi < q.length; i += 1) {
    if (lowerRel[i] === q[qi]) {
      qi += 1;
      consecutive += 1;
      bonus += consecutive * 6;
    } else {
      consecutive = 0;
    }
  }
  if (qi === q.length) {
    return 250 + bonus - relPath.length;
  }
  return -1;
}

const FUZZY_IGNORED_RE = /(^|\/)(\.git|node_modules)(\/|$)/;

function isIgnoredFuzzyPath(relPath, name = '') {
  const norm = String(relPath || '').replace(/\\/g, '/');
  const base = String(name || path.basename(norm));
  if (base === '.DS_Store') return true;
  return FUZZY_IGNORED_RE.test(norm);
}

function normalizeFuzzyFileEntry(item, resolvedCwd) {
  if (!item || typeof item !== 'object') return null;
  const root = item.root ? path.resolve(String(item.root)) : resolvedCwd;
  const rawPath = String(item.fullPath || item.path || '').trim();
  if (!rawPath) return null;
  const fullPath = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(root, rawPath);
  const relPath = String(item.relPath || path.relative(resolvedCwd, fullPath))
    .split(path.sep)
    .join('/');
  const name = String(item.name || item.file_name || path.basename(fullPath) || relPath).trim();
  if (isIgnoredFuzzyPath(relPath, name)) return null;
  return {
    path: fullPath,
    relPath,
    name,
    type: 'file',
    file_name: name,
    root: resolvedCwd,
  };
}

async function localFuzzyFileSearch(rootDir, query, limit = 30) {
  const resolved = path.resolve(rootDir || getConfig().defaultCwd);
  try {
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) return [];
  } catch {
    return [];
  }

  const q = String(query || '').trim().toLowerCase();
  const candidates = [];

  const gitFiles = await listGitWorkspaceFiles(resolved);
  if (Array.isArray(gitFiles) && gitFiles.length > 0) {
    for (const relRaw of gitFiles) {
      const rel = relRaw.split(path.sep).join('/');
      const name = path.basename(rel);
      if (isIgnoredFuzzyPath(rel, name)) continue;
      const score = scoreFuzzyFile(rel, name, q);
      if (score < 0) continue;
      candidates.push({
        path: path.resolve(resolved, relRaw),
        relPath: rel,
        name,
        type: 'file',
        file_name: name,
        root: resolved,
        score,
      });
    }
  } else {
    const skipDirs = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '__pycache__', '.venv', 'target']);
    const queue = [{ dir: resolved, depth: 0 }];
    let visited = 0;
    const maxVisit = 2500;
    const maxDepth = 5;

    while (queue.length > 0 && visited < maxVisit) {
      const { dir, depth } = queue.shift();
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries) {
        visited += 1;
        if (visited >= maxVisit) break;
        if (ent.name === '.DS_Store') continue;
        if (ent.isDirectory()) {
          if (depth < maxDepth && !skipDirs.has(ent.name)) {
            queue.push({ dir: path.join(dir, ent.name), depth: depth + 1 });
          }
          continue;
        }
        if (!ent.isFile()) continue;
        const full = path.join(dir, ent.name);
        const rel = path.relative(resolved, full).split(path.sep).join('/');
        const score = scoreFuzzyFile(rel, ent.name, q);
        if (score < 0) continue;
        candidates.push({
          path: full,
          relPath: rel,
          name: ent.name,
          type: 'file',
          file_name: ent.name,
          root: resolved,
          score,
        });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.relPath.localeCompare(b.relPath));
  return candidates.slice(0, limit).map(({ score: _score, ...entry }) => entry);
}

// --- Approval Response Normalizer ---

export function buildApprovalResponsePayload(pending, body = {}) {
  if (!body || typeof body !== 'object') {
    throw makeHttpError('审批响应体必须为 JSON 对象', 400);
  }
  if (body.error) return { error: body.error };
  if (body.result !== undefined) return { result: body.result };

  const kind = pending?.kind || 'other';
  if (kind === 'user_input') {
    const rawDec = String(body.decision || body.action || '').trim().toLowerCase();
    if (rawDec === 'cancel' || rawDec === 'decline' || rawDec === 'dismiss') {
      return { answers: {} };
    }
    const questions = Array.isArray(pending?.params?.questions) ? pending.params.questions : [];
    let rawAnswers = body.answers && typeof body.answers === 'object' && !Array.isArray(body.answers)
      ? body.answers
      : null;

    // Allow concise single-question shorthand { answer: "..." } or { answer: ["a", "b"] }
    if (!rawAnswers && body.answer !== undefined && questions.length === 1 && questions[0]?.id) {
      rawAnswers = { [questions[0].id]: body.answer };
    }
    if (!rawAnswers) {
      throw makeHttpError('缺少 answers 回答映射对象', 400);
    }

    const normalized = {};
    for (const [qId, val] of Object.entries(rawAnswers)) {
      const cleanQid = String(qId || '').trim();
      if (!cleanQid) continue;
      let list = [];
      if (val && typeof val === 'object' && !Array.isArray(val) && Array.isArray(val.answers)) {
        list = val.answers.map((x) => String(x ?? '').trim()).filter(Boolean);
      } else if (Array.isArray(val)) {
        list = val.map((x) => String(x ?? '').trim()).filter(Boolean);
      } else if (val !== undefined && val !== null) {
        const s = String(val).trim();
        if (s) list = [s];
      }
      // Deduplicate multi-select choices while preserving order
      const deduped = [...new Set(list)];
      normalized[cleanQid] = { answers: deduped };
    }
    if (questions.length > 0 && Object.keys(normalized).length === 0) {
      throw makeHttpError('请至少提供一个问题的回答', 400);
    }
    return { answers: normalized };
  }

  if (kind === 'permissions_approval') {
    const scopeRaw = body.scope !== undefined ? String(body.scope).trim() : '';
    if (scopeRaw && scopeRaw !== 'turn' && scopeRaw !== 'session') {
      throw makeHttpError(`无效的权限授权范围 scope: ${scopeRaw}（仅支持 turn / session）`, 400);
    }
    if (body.permissions && typeof body.permissions === 'object' && !Array.isArray(body.permissions)) {
      return {
        permissions: body.permissions,
        ...(scopeRaw ? { scope: scopeRaw } : {}),
      };
    }
    const dec = String(body.decision || '').trim();
    if (dec === 'accept' || dec === 'approve' || dec === 'allow') {
      return {
        permissions: pending?.params?.permissions || {},
        scope: scopeRaw || 'turn',
      };
    }
    if (dec === 'acceptForSession' || dec === 'allow_session') {
      return {
        permissions: pending?.params?.permissions || {},
        scope: 'session',
      };
    }
    if (!dec || dec === 'decline' || dec === 'deny' || dec === 'reject' || dec === 'cancel') {
      return { permissions: {} };
    }
    throw makeHttpError(`无效的权限审批决策: ${dec}`, 400);
  }

  if (kind === 'mcp_elicitation') {
    const dec = String(body.action || body.decision || '').trim();
    if (!dec) {
      throw makeHttpError('缺少 MCP 确认动作 action/decision', 400);
    }
    const actionMap = {
      accept: 'accept',
      approve: 'accept',
      allow: 'accept',
      decline: 'decline',
      deny: 'decline',
      reject: 'decline',
      cancel: 'cancel',
    };
    const action = actionMap[dec];
    if (!action) {
      throw makeHttpError(`无效的 MCP 确认动作: ${dec}`, 400);
    }
    return {
      action,
      ...(body.content !== undefined ? { content: body.content } : {}),
    };
  }

  // command_approval / file_approval
  const rawDec = body.decision;
  if (rawDec === undefined || rawDec === null || rawDec === '') {
    throw makeHttpError('缺少审批决策 decision', 400);
  }
  if (rawDec && typeof rawDec === 'object' && !Array.isArray(rawDec)) {
    const validObjKey = 'acceptWithExecpolicyAmendment' in rawDec || 'applyNetworkPolicyAmendment' in rawDec;
    if (!validObjKey) {
      throw makeHttpError('不支持的对象型审批决策格式', 400);
    }
    return { decision: rawDec };
  }
  const decMap = {
    accept: 'accept',
    approve: 'accept',
    allow: 'accept',
    allow_once: 'accept',
    acceptForSession: 'acceptForSession',
    allow_session: 'acceptForSession',
    session: 'acceptForSession',
    decline: 'decline',
    deny: 'decline',
    reject: 'decline',
    cancel: 'cancel',
  };
  const decision = decMap[String(rawDec).trim()];
  if (!decision) {
    throw makeHttpError(`无效的审批决策: ${String(rawDec)}`, 400);
  }
  return { decision };
}

// --- API Router ---

async function handleApi(req, res, urlObj) {
  const p = urlObj.pathname;
  const method = req.method || 'GET';

  // --- Public Endpoints ---

  if (p === '/api/health' && method === 'GET') {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Access-Control-Allow-Origin', '*');
    const status = codexBridge.getStatus();
    return sendJson(res, 200, {
      ok: true,
      service: 'codex-lan',
      version: `v${APP_VERSION}`,
      build: SERVER_BUILD_HASH,
      codexReady: status.state === 'connected',
      connectionState: status.state,
      connectionMode: status.mode || 'disconnected',
      codexVersion: status.serverInfo?.userAgent || '',
      localCliVersion: status.localCliVersion || '',
      connectedCliVersion: status.connectedCliVersion || '',
      cliVersionMismatch: Boolean(status.cliVersionMismatch),
      childRssMb: status.childRssMb ?? null,
      activeTurnsCount: status.activeTurnsCount,
      pendingApprovalsCount: status.pendingApprovalsCount,
      activeCount: status.activeTurnsCount,
      pendingCount: status.pendingApprovalsCount,
    });
  }

  if (p === '/api/changelog' && method === 'GET') {
    return sendJson(res, 200, parseChangelogFile());
  }

  if (p === '/api/auth/status' && method === 'GET') {
    const session = resolveAuthSession(req);
    return sendJson(res, 200, {
      ok: true,
      authenticated: Boolean(session),
      device: session ? { id: session.id, device: session.device, ip: session.ip } : null,
    });
  }

  if (p === '/api/auth/login' && method === 'POST') {
    const body = await readJsonBody(req, 8192);
    const result = await verifyLoginAsync(body.pin, getClientIp(req), req.headers['user-agent']);
    if (!result.ok) {
      return sendJson(res, result.status || 401, { ok: false, error: result.error });
    }
    const maxAge = 365 * 24 * 60 * 60;
    const isHttps = String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https';
    const cookie = `${COOKIE_NAME}=${encodeURIComponent(result.token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps ? '; Secure' : ''}`;
    return sendJson(
      res,
      200,
      {
        ok: true,
        ...(body.returnToken === true ? { token: result.token } : {}),
        device: { id: result.session.id, device: result.session.device },
        expiresInDays: 365,
      },
      { 'Set-Cookie': cookie },
    );
  }

  if (p === '/api/auth/logout' && method === 'POST') {
    const session = resolveAuthSession(req);
    if (session) revokeSession(session.id);
    const isHttps = String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https';
    const clearCookie = `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isHttps ? '; Secure' : ''}`;
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearCookie });
  }

  // --- Auth Gate ---

  const authSession = requireAuth(req, res);
  if (!authSession) return;

  // --- Mobile QR Pairing (AWiOS 1:1 protocol) ---

  if (p === '/api/mobile/pair-qr' && method === 'GET') {
    const payload = issueMobilePairingPayload({
      port: PORT,
      ip: getClientIp(req),
    });
    return sendJson(res, 200, {
      ok: true,
      ...payload,
      payload,
    });
  }

  // --- SSE Stream ---

  if (p === '/api/events' && method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const pendingApprovals = codexBridge
      .listPendingApprovals()
      .filter((a) => !a.threadId || !isHiddenOrBtwThread(a.threadId));
    const connectedPayload = {
      type: 'connected',
      ts: Date.now(),
      lastEventId: sseSeq,
      codexStatus: codexBridge.getStatus(),
      pendingApprovals,
      rateLimits: codexBridge.getLatestRateLimits(),
      rateLimitsSnapshot: codexBridge.getLatestRateLimitsSnapshot(),
    };
    let writeFailed = false;
    try {
      res.write(`id: ${sseSeq}\ndata: ${JSON.stringify(connectedPayload)}\n\n`);
    } catch {
      writeFailed = true;
    }

    const rawLastId = req.headers['last-event-id'] || urlObj.searchParams.get('lastEventId') || '';
    const lastId = Number.parseInt(String(rawLastId).trim(), 10);
    if (!writeFailed && Number.isFinite(lastId) && lastId > 0 && lastId < sseSeq) {
      for (const item of sseRingBuffer) {
        if (item.id > lastId) {
          try {
            res.write(item.frame);
          } catch {
            writeFailed = true;
            break;
          }
        }
      }
    }

    if (writeFailed || res.writableEnded || res.destroyed) {
      evictSseClient(res);
      return;
    }

    const cleanup = () => {
      sseClients.delete(res);
    };
    sseClients.add(res);
    req.on('close', cleanup);
    req.on('aborted', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
    return;
  }

  // --- Diagnostics ---

  if (p === '/api/diagnostics' && method === 'GET') {
    const status = codexBridge.getStatus();
    const mem = process.memoryUsage();
    return sendJson(res, 200, {
      ok: true,
      uptimeSec: Math.round(process.uptime()),
      memRssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
      childRssMb: status.childRssMb ?? null,
      sseClients: sseClients.size,
      connectionMode: status.mode || 'disconnected',
      connectionState: status.state,
      codexVersion: status.serverInfo?.userAgent || '',
      localCliVersion: status.localCliVersion || '',
      connectedCliVersion: status.connectedCliVersion || '',
      cliVersionMismatch: Boolean(status.cliVersionMismatch),
      loadedThreadsCount: status.loadedThreadsCount || 0,
      lastDaemonFailure: status.lastDaemonFailure || null,
      pendingApprovals: status.pendingApprovalsCount,
      activeTurns: status.activeTurnsCount,
      port: PORT,
      version: `v${APP_VERSION}`,
      nodeVersion: process.version,
    });
  }

  // --- Config & Notifications ---

  if (p === '/api/config' && method === 'GET') {
    syncConfigFromShared();
    return sendJson(res, 200, {
      ok: true,
      config: getPublicConfig(),
      devices: listActiveDevices(authSession.id),
      network: getNetworkAddresses(PORT),
      codexStatus: codexBridge.getStatus(),
      searchStats: searchIndex.getStats(),
    });
  }

  if ((p === '/api/config' || p === '/api/settings') && (method === 'PATCH' || method === 'POST')) {
    const body = await readJsonBody(req, 65536);
    const patch = {};
    if (typeof body.defaultCwd === 'string' && body.defaultCwd.trim()) patch.defaultCwd = body.defaultCwd.trim();
    if (typeof body.defaultModel === 'string') patch.defaultModel = body.defaultModel.trim();
    if (typeof body.defaultEffort === 'string') patch.defaultEffort = body.defaultEffort.trim();
    if (typeof body.defaultServiceTier === 'string') patch.defaultServiceTier = body.defaultServiceTier.trim();
    if (typeof body.defaultSandbox === 'string') patch.defaultSandbox = body.defaultSandbox.trim();
    if (typeof body.defaultApprovalPolicy === 'string') patch.defaultApprovalPolicy = body.defaultApprovalPolicy.trim();
    if (typeof body.runningSendPolicy === 'string' && ['steer', 'queue', 'interrupt'].includes(body.runningSendPolicy)) {
      patch.runningSendPolicy = body.runningSendPolicy;
    }
    if (typeof body.useSharedDaemon === 'boolean') patch.useSharedDaemon = body.useSharedDaemon;
    if (typeof body.autoStartDaemon === 'boolean') patch.autoStartDaemon = body.autoStartDaemon;
    if (typeof body.peerWorkbenchUrl === 'string') patch.peerWorkbenchUrl = body.peerWorkbenchUrl.trim();
    if (Array.isArray(body.peerWorkbenches)) patch.peerWorkbenches = normalizePeerWorkbenches(body.peerWorkbenches);
    if (typeof body.publicBaseUrl === 'string') patch.publicBaseUrl = body.publicBaseUrl.trim();
    if (Array.isArray(body.pinnedWorkspaces)) {
      const cleanedPinned = [];
      const seenPaths = new Set();
      for (const item of body.pinnedWorkspaces) {
        const rawPath = typeof item === 'string'
          ? item.trim()
          : (item && typeof item === 'object' && typeof item.path === 'string' ? item.path.trim() : '');
        if (!rawPath || rawPath.includes('\0')) continue;
        const normPath = path.resolve(rawPath);
        if (seenPaths.has(normPath)) continue;
        seenPaths.add(normPath);
        const rawName = (item && typeof item === 'object' && typeof item.name === 'string')
          ? item.name.trim()
          : '';
        const name = (rawName || path.basename(normPath) || normPath).slice(0, 60);
        cleanedPinned.push({ name, path: normPath });
        if (cleanedPinned.length >= 30) break;
      }
      patch.pinnedWorkspaces = cleanedPinned;
    }
    if (Array.isArray(body.customPrompts)) patch.customPrompts = body.customPrompts.slice(0, 40);
    if (Array.isArray(body.quickPhrases)) patch.quickPhrases = body.quickPhrases.slice(0, 16);
    if (body.bark && typeof body.bark === 'object') {
      const curBark = getConfig().bark || {};
      const curEv = curBark.events && typeof curBark.events === 'object' ? curBark.events : {};
      const inEv = body.bark.events && typeof body.bark.events === 'object' ? body.bark.events : {};
      const resolveEv = (evKey, legacyKey) => {
        if (typeof inEv[evKey] === 'boolean') return inEv[evKey];
        if (typeof body.bark[legacyKey] === 'boolean') return body.bark[legacyKey];
        if (typeof curEv[evKey] === 'boolean') return curEv[evKey];
        return curBark[legacyKey] !== false;
      };
      const events = {
        complete: resolveEv('complete', 'notifyOnComplete'),
        approval: resolveEv('approval', 'notifyOnApproval'),
        user_input: resolveEv('user_input', 'notifyOnUserInput'),
        error: resolveEv('error', 'notifyOnError'),
      };
      patch.bark = {
        enabled: typeof body.bark.enabled === 'boolean' ? body.bark.enabled : Boolean(curBark.enabled),
        url: typeof body.bark.url === 'string' ? body.bark.url.trim() : String(curBark.url || '').trim(),
        events,
        notifyOnComplete: events.complete,
        notifyOnApproval: events.approval,
        notifyOnUserInput: events.user_input,
        notifyOnError: events.error,
        sound: typeof body.bark.sound === 'string' ? (body.bark.sound.trim() || 'bell') : String(curBark.sound || 'bell'),
      };
    }
    if (body.uiPrefs && typeof body.uiPrefs === 'object') {
      patch.uiPrefs = {
        ...(typeof body.uiPrefs.theme === 'string' ? { theme: body.uiPrefs.theme } : {}),
        ...(typeof body.uiPrefs.style === 'string' ? { style: body.uiPrefs.style } : {}),
        ...(typeof body.uiPrefs.fontZoom === 'number' ? { fontZoom: body.uiPrefs.fontZoom } : {}),
        ...(typeof body.uiPrefs.sfxEnabled === 'boolean' ? { sfxEnabled: body.uiPrefs.sfxEnabled } : {}),
      };
    }

    const prevCfg = getConfig();
    const prevUseDaemon = prevCfg.useSharedDaemon;
    const prevAutoStartDaemon = Boolean(prevCfg.autoStartDaemon);
    saveConfig(patch);
    if ('peerWorkbenchUrl' in patch || 'peerWorkbenches' in patch) {
      peerStatusCache.fetchedAt = 0;
      peersStatusCache.fetchedAt = 0;
    }
    const pub = getPublicConfig();

    const daemonModeChanged = typeof patch.useSharedDaemon === 'boolean' && patch.useSharedDaemon !== prevUseDaemon;
    const autoStartEnabled = patch.autoStartDaemon === true && !prevAutoStartDaemon && pub.useSharedDaemon !== false && codexBridge.mode !== 'daemon';
    if (daemonModeChanged || autoStartEnabled) {
      codexBridge.reconnect().catch(() => {});
    }

    broadcastSse({ type: 'config_updated', config: pub, ts: Date.now() });
    return sendJson(res, 200, { ok: true, config: pub });
  }

  if (p === '/api/config/pin' && method === 'POST') {
    const body = await readJsonBody(req, 8192);
    setPin(body.newPin);
    if (body.revokeOthers) revokeAllOtherSessions(authSession.id);
    return sendJson(res, 200, { ok: true });
  }

  if (p === '/api/config/devices/revoke' && method === 'POST') {
    const body = await readJsonBody(req, 8192);
    if (body.allOthers) revokeAllOtherSessions(authSession.id);
    else if (body.sessionId) revokeSession(body.sessionId);
    return sendJson(res, 200, { ok: true, devices: listActiveDevices(authSession.id) });
  }

  if (p === '/api/notify/test' && method === 'POST') {
    const body = await readJsonBody(req, 8192);
    const cfg = getConfig();
    const resBark = await testBark(body.url || cfg.bark?.url, body.sound || cfg.bark?.sound);
    return sendJson(res, 200, resBark);
  }

  // --- Multi-Engine Peer Status & Handoff Box ---

  if (p === '/api/peer/status' && method === 'GET') {
    const fresh = urlObj.searchParams.get('fresh') === '1' || urlObj.searchParams.get('force') === '1';
    const status = await fetchPeerWorkbenchStatus({ fresh });
    return sendJson(res, 200, status);
  }

  if (p === '/api/peers/status' && method === 'GET') {
    const fresh = urlObj.searchParams.get('fresh') === '1' || urlObj.searchParams.get('force') === '1';
    const status = await fetchPeersWorkbenchStatus({ fresh });
    return sendJson(res, 200, status);
  }

  if (p === '/api/handoff' && method === 'POST') {
    const body = await readJsonBody(req, 512 * 1024);
    const threadId = String(body.sourceId || body.threadId || body.fromId || '').trim();
    const manualSummary = typeof body.summary === 'string' ? body.summary.trim() : '';
    const manualDiff = typeof body.diffSnippet === 'string' ? body.diffSnippet.trim() : '';

    let extracted = { cwd: '', title: '', summary: '', diffSnippet: '' };
    if (threadId && (!manualSummary || !body.cwd || !body.title || !manualDiff)) {
      extracted = await extractThreadHandoffContext(threadId);
    }

    const cfg = getConfig();
    const cwd = String(body.cwd || extracted.cwd || cfg.defaultCwd || '').trim();
    let diffSnippet = manualDiff;
    if (!diffSnippet && cwd) {
      diffSnippet = await getCompactGitDiffSnippet(cwd, 3000).catch(() => '');
    }
    if (!diffSnippet) {
      diffSnippet = extracted.diffSnippet || '';
    }

    const id = `ho_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`;
    const fromUrl = threadId ? `?thread=${encodeURIComponent(threadId)}` : '';
    const record = {
      id,
      fromEngine: String(body.fromEngine || body.sourceEngine || 'codex').trim() || 'codex',
      toEngine: String(body.toEngine || body.targetEngine || 'antigravity').trim() || 'antigravity',
      fromId: threadId,
      fromKind: 'thread',
      fromUrl,
      cwd,
      title: String(body.title || extracted.title || 'Codex 会话交接').trim().slice(0, 160),
      summary: (manualSummary || extracted.summary || '').slice(0, 12_000),
      diffSnippet: diffSnippet.slice(0, 12_000),
      sourceId: threadId,
      createdAt: new Date().toISOString(),
    };
    saveHandoffRecord(record);
    return sendJson(res, 200, { ok: true, ...record, id: record.id, handoff: record });
  }

  let m;

  if ((m = p.match(/^\/api\/handoff\/([^/]+)$/)) && method === 'GET') {
    const hid = safeDecodeUriSegment(m[1]);
    const record = loadHandoffRecord(hid);
    if (!record) {
      return sendJson(res, 404, { ok: false, error: '交接包不存在或已过期' });
    }
    const normalized = { ...record };
    if (!normalized.fromId && normalized.sourceId) {
      normalized.fromId = String(normalized.sourceId);
    }
    if (!normalized.fromUrl && normalized.fromId) {
      if (normalized.fromEngine === 'codex') {
        normalized.fromUrl = `?thread=${encodeURIComponent(normalized.fromId)}`;
      } else if (normalized.fromEngine === 'antigravity') {
        normalized.fromUrl = `?conv=${encodeURIComponent(normalized.fromId)}`;
      } else if (normalized.fromEngine === 'zcode') {
        normalized.fromUrl = `?session=${encodeURIComponent(normalized.fromId)}`;
      }
    }
    return sendJson(res, 200, { ok: true, ...normalized, handoff: normalized });
  }

  // --- Codex Runtime ---

  if (p === '/api/codex/status' && method === 'GET') {
    return sendJson(res, 200, { ok: true, ...codexBridge.getStatus() });
  }

  if (p === '/api/codex/reconnect' && method === 'POST') {
    const body = await readJsonBody(req, 8192);
    const status = await codexBridge.reconnect({
      forceMode: body.forceMode || null,
      autoStartDaemon: typeof body.autoStartDaemon === 'boolean' ? body.autoStartDaemon : undefined,
    });
    return sendJson(res, 200, { ok: true, status });
  }

  if (p === '/api/codex/models' && method === 'GET') {
    const includeHidden = urlObj.searchParams.get('includeHidden') === '1';
    const fresh = urlObj.searchParams.get('fresh') === '1';
    const resModels = await codexBridge.listModels({ includeHidden, fresh });
    const models = Array.isArray(resModels?.data)
      ? resModels.data
      : (Array.isArray(resModels?.models) ? resModels.models : []);
    return sendJson(res, 200, {
      ok: true,
      models,
      fetchedAt: resModels?.fetchedAt || new Date().toISOString(),
      cached: Boolean(resModels?.cached),
    });
  }

  if (p === '/api/codex/models/refresh' && method === 'POST') {
    const body = await readJsonBody(req, 8192).catch(() => ({}));
    const includeHidden = Boolean(body?.includeHidden);
    const [resModels, rlRes, usageRes] = await Promise.all([
      codexBridge.listModels({ includeHidden, fresh: true }),
      codexBridge.readRateLimits().catch(() => null),
      codexBridge.readUsage().catch(() => null),
    ]);
    const models = Array.isArray(resModels?.data)
      ? resModels.data
      : (Array.isArray(resModels?.models) ? resModels.models : []);
    const snap = codexBridge.getLatestRateLimitsSnapshot();
    const rateLimits = rlRes?.rateLimits || snap?.rateLimits || codexBridge.getLatestRateLimits();
    const rateLimitsByLimitId = rlRes?.rateLimitsByLimitId || snap?.rateLimitsByLimitId || null;
    const ordinaryUsageAllowed = rlRes?.ordinaryUsageAllowed ?? snap?.ordinaryUsageAllowed ?? null;
    const accountId = rlRes?.accountId ?? snap?.accountId ?? null;
    const fetchedAt = resModels?.fetchedAt || new Date().toISOString();

    broadcastSse({
      type: 'models_updated',
      modelsCount: models.length,
      fetchedAt,
      ts: Date.now(),
    });
    if (rateLimits || rateLimitsByLimitId) {
      broadcastSse({
        type: 'rate_limits',
        rateLimits,
        rateLimitsByLimitId,
        ordinaryUsageAllowed,
        accountId,
        updatedAt: snap?.updatedAt || fetchedAt,
        ts: Date.now(),
      });
    }

    return sendJson(res, 200, {
      ok: true,
      models,
      fetchedAt,
      rateLimits,
      rateLimitsByLimitId,
      ordinaryUsageAllowed,
      accountId,
      usage: usageRes || null,
    });
  }

  if (p === '/api/codex/skills' && method === 'GET') {
    const cwd = urlObj.searchParams.get('cwd') || '';
    const params = cwd ? { cwds: [path.resolve(cwd)] } : {};
    const resSkills = await codexBridge.listSkills(params);
    const data = Array.isArray(resSkills?.data) ? resSkills.data : [];
    const skills = [];
    const seen = new Set();
    for (const bucket of data) {
      const list = Array.isArray(bucket?.skills) ? bucket.skills : [];
      for (const sk of list) {
        const key = sk?.name || sk?.path;
        if (!key || seen.has(key)) continue;
        seen.add(key);
        skills.push(sk);
      }
    }
    return sendJson(res, 200, { ok: true, skills, byCwd: data });
  }

  if (p === '/api/codex/mcp' && method === 'GET') {
    const resMcp = await codexBridge.listMcpServers();
    const servers = Array.isArray(resMcp?.data)
      ? resMcp.data
      : (Array.isArray(resMcp?.servers) ? resMcp.servers : []);
    return sendJson(res, 200, { ok: true, servers });
  }

  if (p === '/api/codex/rate-limits' && method === 'GET') {
    const force = urlObj.searchParams.get('force') === '1' || urlObj.searchParams.get('fresh') === '1';
    const now = Date.now();
    if (!force && rateLimitsCache.data && now - rateLimitsCache.ts < 30_000) {
      return sendJson(res, 200, rateLimitsCache.data);
    }
    if (!force && rateLimitsCache.promise) {
      return sendJson(res, 200, await rateLimitsCache.promise);
    }
    const fetchPromise = (async () => {
      const [rlRes, usageRes] = await Promise.all([
        codexBridge.readRateLimits().catch(() => null),
        codexBridge.readUsage().catch(() => null),
      ]);
      const snap = codexBridge.getLatestRateLimitsSnapshot();
      const payload = {
        ok: true,
        rateLimits: rlRes?.rateLimits || snap?.rateLimits || rlRes || codexBridge.getLatestRateLimits(),
        rateLimitsByLimitId: rlRes?.rateLimitsByLimitId || snap?.rateLimitsByLimitId || null,
        ordinaryUsageAllowed: rlRes?.ordinaryUsageAllowed ?? snap?.ordinaryUsageAllowed ?? null,
        accountId: rlRes?.accountId ?? snap?.accountId ?? null,
        rateLimitResetCredits: rlRes?.rateLimitResetCredits || snap?.rateLimitResetCredits || null,
        updatedAt: snap?.updatedAt || new Date().toISOString(),
        usage: usageRes || null,
      };
      rateLimitsCache = { ts: Date.now(), promise: null, data: payload };
      return payload;
    })().finally(() => {
      if (rateLimitsCache.promise === fetchPromise) rateLimitsCache.promise = null;
    });
    rateLimitsCache.promise = fetchPromise;
    return sendJson(res, 200, await fetchPromise);
  }

  // --- Threads CRUD & Actions ---

  if (p === '/api/threads' && method === 'GET') {
    const archivedParam = urlObj.searchParams.get('archived');
    const limit = Math.max(1, Math.min(200, Number(urlObj.searchParams.get('limit') || 100)));
    const cwdFilter = urlObj.searchParams.get('cwd') || '';
    const searchTerm = urlObj.searchParams.get('q') || '';

    const rpcParams = { limit };
    if (archivedParam === '1' || archivedParam === 'true') rpcParams.archived = true;
    else if (archivedParam === '0' || archivedParam === 'false') rpcParams.archived = false;
    if (cwdFilter) rpcParams.cwd = cwdFilter;
    if (searchTerm) rpcParams.searchTerm = searchTerm;

    const listRes = await codexBridge.listThreads(rpcParams);
    const rawList = Array.isArray(listRes?.data)
      ? listRes.data
      : (Array.isArray(listRes?.threads) ? listRes.threads : []);

    const btwIds = loadBtwThreadIds();
    const annCache = loadAnnotationsCache();
    const sqliteMetaMap = readThreadMetaMap();
    const spawnSummary = readSpawnSummaryMap();

    const threads = [];
    const indexBatch = [];
    for (const raw of rawList) {
      if (!raw || !raw.id) continue;
      if (btwIds.has(raw.id) || codexBridge.isHiddenThread(raw.id)) continue;
      const norm = normalizeThreadSummary(raw, annCache, sqliteMetaMap, spawnSummary);
      if (archivedParam !== '1' && archivedParam !== 'true' && archivedParam !== 'all' && norm.archived) {
        continue;
      }
      threads.push(norm);
      indexBatch.push({
        threadId: norm.id,
        title: norm.title,
        cwd: norm.cwd,
        body: norm.preview || '',
        updatedAt: norm.lastActivityMs || Date.now(),
        archived: norm.archived,
        partial: true,
      });
    }

    if (indexBatch.length > 0) {
      try { searchIndex.indexThreadsBatch(indexBatch); } catch {}
    }

    threads.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return (b.lastActivityMs || 0) - (a.lastActivityMs || 0);
    });

    const includeGroupThreads = urlObj.searchParams.get('includeGroupThreads') === '1';
    const rawGroups = groupThreadsByCwd(threads);
    const groups = includeGroupThreads
      ? rawGroups
      : rawGroups.map((g) => ({
          cwd: g.cwd,
          projectName: g.projectName,
          latestActivityMs: g.latestActivityMs,
          lastActivityAt: g.lastActivityAt,
          hasPinned: g.hasPinned,
          hasRunning: g.hasRunning,
          count: g.threads.length,
          threadIds: g.threads.map((t) => t.id),
        }));
    const pendingApprovals = codexBridge
      .listPendingApprovals()
      .filter((a) => !a.threadId || (!btwIds.has(a.threadId) && !codexBridge.isHiddenThread(a.threadId)));

    return sendJsonGzip(req, res, 200, {
      ok: true,
      threads,
      groups,
      nextCursor: listRes?.nextCursor || null,
      pendingApprovals,
    });
  }

  if (p === '/api/threads' && method === 'POST') {
    const body = await readJsonBody(req, 16384);
    const cfg = getConfig();
    const cwd = String(body.cwd || cfg.defaultCwd || os.homedir()).trim();
    const model = String(body.model || cfg.defaultModel || '').trim() || undefined;
    const effort = String(body.effort || body.reasoningEffort || cfg.defaultEffort || '').trim();
    const serviceTier = resolveEffectiveServiceTier({
      bodyServiceTier: body.serviceTier,
      defaultServiceTier: cfg.defaultServiceTier,
    });
    const sandbox = String(body.sandbox || cfg.defaultSandbox || 'workspace-write').trim();
    const approvalPolicy = String(body.approvalPolicy || cfg.defaultApprovalPolicy || 'on-request').trim();

    const startRes = await codexBridge.startThread({
      cwd,
      model,
      serviceTier: normalizeServiceTierForWire(serviceTier),
      sandbox,
      approvalPolicy,
      personality: body.personality || undefined,
    });
    const rawThread = startRes?.thread;
    if (!rawThread?.id) {
      throw new Error('创建会话失败：Codex 未返回线程信息');
    }
    recordRecentWorkspace(cwd);

    const annPatch = {
      model: model || rawThread.model || '',
      effort,
      ...(typeof body.serviceTier === 'string' ? { serviceTier } : (serviceTier ? { serviceTier } : {})),
      sandbox,
      approvalPolicy,
    };
    if (typeof body.title === 'string' && body.title.trim()) {
      annPatch.title = body.title.trim();
      await codexBridge.setThreadName(rawThread.id, body.title.trim()).catch(() => {});
    }
    upsertAnnotation(rawThread.id, annPatch, { manual: Boolean(body.title) });

    const thread = await normalizeFullThread(rawThread);
    searchIndex.indexThread({
      threadId: thread.id,
      title: thread.title,
      cwd: thread.cwd,
      body: '',
      updatedAt: Date.now(),
      archived: false,
      partial: true,
    });

    return sendJson(res, 200, { ok: true, thread });
  }

  if ((m = p.match(/^\/api\/threads\/([^/]+)$/)) && method === 'GET') {
    const tid = safeDecodeUriSegment(m[1]);
    const includeTurns = urlObj.searchParams.get('turns') !== '0';
    const includeFlatItems = urlObj.searchParams.get('includeFlatItems') === '1';
    const slimForClient = urlObj.searchParams.get('raw') !== '1';
    const allTurns = urlObj.searchParams.get('allTurns') === '1' || urlObj.searchParams.get('allTurns') === 'true';
    const rawLimit = Number(urlObj.searchParams.get('turnLimit') || 30);
    const turnLimit = Math.max(1, Math.min(200, Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : 30));
    const turnCursor = (urlObj.searchParams.get('turnCursor') || '').trim() || null;

    const { rawThread, pagination } = await loadThreadWithPagination(tid, {
      includeTurns,
      allTurns,
      turnLimit,
      turnCursor,
    });
    if (!rawThread) {
      return sendJson(res, 404, { ok: false, error: '未找到指定会话' });
    }
    const thread = await normalizeFullThread(rawThread, { includeFlatItems, slimForClient, pagination });
    if (includeTurns && !isHiddenOrBtwThread(tid)) {
      if (!pagination?.paginated || !pagination?.hasMore) {
        try {
          searchIndex.indexThread({
            threadId: thread.id,
            title: thread.title,
            cwd: thread.cwd,
            body: extractThreadSearchText(rawThread),
            updatedAt: thread.lastActivityMs || Date.now(),
            archived: thread.archived,
            partial: false,
          });
        } catch {}
      } else {
        // For paginated multi-page threads, never truncate FTS index with a single page; index via zero-RPC SQLite
        indexThreadByIdAsync(tid).catch(() => {});
      }
    }
    return sendJsonGzip(req, res, 200, { ok: true, thread, pagination });
  }

  if ((m = p.match(/^\/api\/threads\/([^/]+)$/)) && method === 'PATCH') {
    const tid = safeDecodeUriSegment(m[1]);
    const body = await readJsonBody(req, 16384);
    const annPatch = {};

    if (typeof body.title === 'string' && body.title.trim()) {
      const cleanTitle = body.title.trim();
      annPatch.title = cleanTitle;
      await codexBridge.setThreadName(tid, cleanTitle).catch(() => {});
    }
    if (typeof body.pinned === 'boolean') annPatch.pinned = body.pinned;
    if (typeof body.starred === 'boolean') annPatch.starred = body.starred;
    if (typeof body.archived === 'boolean') {
      annPatch.archived = body.archived;
      if (body.archived) {
        await codexBridge.archiveThread(tid).catch(() => {});
      } else {
        await codexBridge.unarchiveThread(tid).catch(() => {});
      }
    }
    if (typeof body.model === 'string') annPatch.model = body.model.trim();
    if (typeof body.effort === 'string') annPatch.effort = body.effort.trim();
    if (typeof body.reasoningEffort === 'string') annPatch.effort = body.reasoningEffort.trim();
    if (typeof body.serviceTier === 'string') {
      const cleanTier = body.serviceTier.trim();
      annPatch.serviceTier = cleanTier || 'default';
    }
    if (typeof body.sandbox === 'string') annPatch.sandbox = body.sandbox.trim();
    if (typeof body.approvalPolicy === 'string') annPatch.approvalPolicy = body.approvalPolicy.trim();

    upsertAnnotation(tid, annPatch, { manual: typeof body.title === 'string' });

    const readRes = await codexBridge.readThread(tid, { includeTurns: false }).catch(() => null);
    const thread = readRes?.thread
      ? normalizeThreadSummary(readRes.thread, null, null, readSpawnSummaryMap())
      : { id: tid, ...annPatch };

    if (!isBtwThreadId(tid)) {
      const affectsSearch = typeof annPatch.title === 'string' || typeof annPatch.archived === 'boolean';
      if (affectsSearch) {
        searchIndex.indexThread({
          threadId: tid,
          title: thread.title,
          cwd: thread.cwd,
          updatedAt: thread.lastActivityMs || 0,
          archived: Boolean(thread.archived),
          partial: true,
        });
      }

      broadcastSse({
        type: 'thread_updated',
        method: 'local/patch',
        threadId: tid,
        thread,
        ts: Date.now(),
      });
    }
    return sendJson(res, 200, { ok: true, thread });
  }

  if ((m = p.match(/^\/api\/threads\/([^/]+)$/)) && method === 'DELETE') {
    const tid = safeDecodeUriSegment(m[1]);
    threadQueues.delete(tid);
    try {
      await codexBridge.deleteThread(tid);
    } catch {
      await codexBridge.archiveThread(tid).catch(() => {});
    }
    deleteAnnotation(tid);
    searchIndex.removeThread(tid);
    await btwManager.delete(tid).catch(() => {});
    broadcastSse({ type: 'thread_deleted', threadId: tid, ts: Date.now() });
    return sendJson(res, 200, { ok: true });
  }

  if ((m = p.match(/^\/api\/threads\/([^/]+)\/fork$/)) && method === 'POST') {
    const tid = safeDecodeUriSegment(m[1]);
    const body = await readJsonBody(req, 16384);
    const forkRes = await codexBridge.forkThread(tid, {
      cwd: body.cwd || undefined,
      model: body.model || undefined,
      serviceTier: normalizeServiceTierForWire(body.serviceTier),
      sandbox: body.sandbox || undefined,
      approvalPolicy: body.approvalPolicy || undefined,
      lastTurnId: body.lastTurnId || body.turnId || undefined,
    });
    const rawThread = forkRes?.thread;
    if (!rawThread?.id) {
      throw new Error('分支会话创建失败');
    }
    const thread = await normalizeFullThread(rawThread);
    searchIndex.indexThread({
      threadId: thread.id,
      title: thread.title,
      cwd: thread.cwd,
      body: extractThreadSearchText(rawThread),
      updatedAt: Date.now(),
      archived: false,
      partial: false,
    });
    return sendJson(res, 200, { ok: true, thread });
  }

  if ((m = p.match(/^\/api\/threads\/([^/]+)\/compact$/)) && method === 'POST') {
    const tid = safeDecodeUriSegment(m[1]);
    let result;
    try {
      result = await codexBridge.compactThread(tid);
    } catch (err) {
      const msg = String(err?.message || '').toLowerCase();
      if (msg.includes('not loaded') || msg.includes('not found')) {
        await codexBridge.resumeThread(tid);
        result = await codexBridge.compactThread(tid);
      } else {
        throw err;
      }
    }
    return sendJson(res, 200, { ok: true, result });
  }

  if ((m = p.match(/^\/api\/threads\/([^/]+)\/revert$/)) && method === 'POST') {
    const tid = safeDecodeUriSegment(m[1]);
    const body = await readJsonBody(req, 8192);
    let beforeTurnId = String(body.beforeTurnId || body.turnId || '').trim();
    if (!beforeTurnId) {
      const numTurns = Math.max(1, Math.min(200, Number(body.numTurns || 1)));
      let turns = [];
      try {
        const listRes = await codexBridge.listThreadTurns(tid, {
          limit: numTurns,
          sortDirection: 'desc',
          itemsView: 'notLoaded',
        });
        if (Array.isArray(listRes?.data)) {
          turns = [...listRes.data].reverse();
        }
      } catch {
        const readRes = await codexBridge.readThread(tid, { includeTurns: true });
        turns = Array.isArray(readRes?.thread?.turns) ? readRes.thread.turns : [];
      }
      if (turns.length === 0) {
        throw makeHttpError('当前会话没有可回退的轮次', 400);
      }
      const targetIdx = Math.max(0, turns.length - numTurns);
      beforeTurnId = turns[targetIdx]?.id || '';
    }
    if (!beforeTurnId) {
      throw makeHttpError('无法确定回退目标轮次 ID', 400);
    }
    try {
      await codexBridge.revertThread(tid, beforeTurnId);
    } catch (err) {
      const msg = String(err?.message || '').toLowerCase();
      if (msg.includes('not loaded') || msg.includes('not found')) {
        await codexBridge.resumeThread(tid);
        await codexBridge.revertThread(tid, beforeTurnId);
      } else {
        throw err;
      }
    }
    threadQueues.delete(tid);
    const { rawThread: afterRaw, pagination } = await loadThreadWithPagination(tid, {
      includeTurns: true,
      turnLimit: 30,
    });
    const thread = afterRaw ? await normalizeFullThread(afterRaw, { pagination }) : null;
    if (afterRaw && !isHiddenOrBtwThread(tid)) {
      indexThreadByIdAsync(tid).catch(() => {});
    }
    if (!isHiddenOrBtwThread(tid)) {
      broadcastSse({
        type: 'thread_updated',
        method: 'local/revert',
        threadId: tid,
        beforeTurnId,
        thread,
        ts: Date.now(),
      });
    }
    return sendJson(res, 200, { ok: true, beforeTurnId, thread, pagination });
  }

  if ((m = p.match(/^\/api\/threads\/([^/]+)\/export$/)) && method === 'GET') {
    const tid = safeDecodeUriSegment(m[1]);
    const readRes = await codexBridge.readThread(tid, { includeTurns: true });
    if (!readRes?.thread) {
      return sendJson(res, 404, { ok: false, error: '未找到指定会话' });
    }
    const thread = await normalizeFullThread(readRes.thread);
    const markdown = exportThreadToMarkdown(thread);
    const safeTitle = String(thread.title || tid)
      .replace(/[\\/:*?"<>|\r\n]/g, '_')
      .slice(0, 60);
    const filename = `${safeTitle}.md`;

    if (urlObj.searchParams.get('format') === 'json') {
      return sendJson(res, 200, { ok: true, filename, markdown });
    }
    res.writeHead(200, {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="codex-thread.md"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    });
    res.end(markdown);
    return;
  }

  // --- Turns ---

  if ((m = p.match(/^\/api\/threads\/([^/]+)\/turns$/)) && method === 'POST') {
    const tid = safeDecodeUriSegment(m[1]);
    const body = await readJsonBody(req, 24 * 1024 * 1024);
    const result = await dispatchTurnForThread(tid, body);
    return sendJson(res, 200, result);
  }

  if ((m = p.match(/^\/api\/threads\/([^/]+)\/queue\/([^/]+)$/)) && method === 'DELETE') {
    const tid = safeDecodeUriSegment(m[1]);
    const qid = safeDecodeUriSegment(m[2]);
    const queue = (threadQueues.get(tid) || []).filter((q) => q.queueId !== qid);
    if (queue.length > 0) threadQueues.set(tid, queue);
    else threadQueues.delete(tid);
    const queuedTurns = queue.map((q) => ({ queueId: q.queueId, text: q.text, createdAt: q.createdAt }));
    broadcastSse({
      type: 'turn_queued',
      threadId: tid,
      queuedCount: queuedTurns.length,
      queuedTurns,
      ts: Date.now(),
    });
    return sendJson(res, 200, { ok: true, queuedCount: queuedTurns.length, queuedTurns });
  }

  if ((m = p.match(/^\/api\/threads\/([^/]+)\/queue\/([^/]+)\/promote$/)) && method === 'POST') {
    const tid = safeDecodeUriSegment(m[1]);
    const qid = safeDecodeUriSegment(m[2]);
    const queue = threadQueues.get(tid) || [];
    const idx = queue.findIndex((q) => q.queueId === qid);
    if (idx < 0) {
      return sendJson(res, 404, { ok: false, error: '未找到指定排队消息' });
    }

    const [promoted] = queue.splice(idx, 1);
    const live = codexBridge.getThreadLiveState(tid);
    const isBusy = Boolean(live.activeTurnId || live.status === 'active');

    if (isBusy) {
      queue.unshift(promoted);
      threadQueues.set(tid, queue);
      const queuedTurns = queue.map((q) => ({ queueId: q.queueId, text: q.text, createdAt: q.createdAt }));
      broadcastSse({
        type: 'turn_queued',
        threadId: tid,
        promotedId: qid,
        queuedCount: queuedTurns.length,
        queuedTurns,
        ts: Date.now(),
      });
      try {
        await codexBridge.interruptTurn(tid);
      } catch {
        const afterLive = codexBridge.getThreadLiveState(tid);
        if (!afterLive.activeTurnId && afterLive.status !== 'active') {
          await drainNextQueuedTurn(tid).catch(() => {});
        }
      }
      const latestQueue = (threadQueues.get(tid) || []).map((q) => ({
        queueId: q.queueId,
        text: q.text,
        createdAt: q.createdAt,
      }));
      return sendJson(res, 200, { ok: true, queuedCount: latestQueue.length, queuedTurns: latestQueue });
    }

    if (queue.length > 0) threadQueues.set(tid, queue);
    else threadQueues.delete(tid);
    const queuedTurns = queue.map((q) => ({ queueId: q.queueId, text: q.text, createdAt: q.createdAt }));
    broadcastSse({
      type: 'turn_queued',
      threadId: tid,
      dequeuedId: promoted.queueId,
      promotedId: qid,
      queuedCount: queuedTurns.length,
      queuedTurns,
      ts: Date.now(),
    });
    await startTurnWithAutoResume(tid, promoted.turnOpts);
    return sendJson(res, 200, { ok: true, queuedCount: queuedTurns.length, queuedTurns });
  }

  if ((m = p.match(/^\/api\/threads\/([^/]+)\/interrupt$/)) && method === 'POST') {
    const tid = safeDecodeUriSegment(m[1]);
    const body = await readJsonBody(req, 4096);
    if (body.clearQueue) threadQueues.delete(tid);
    const result = await codexBridge.interruptTurn(tid, body.turnId || null);
    return sendJson(res, 200, { ok: true, result });
  }

  if ((m = p.match(/^\/api\/threads\/([^/]+)\/review$/)) && method === 'POST') {
    const tid = safeDecodeUriSegment(m[1]);
    const body = await readJsonBody(req, 16384);
    let target = body.target;
    if (!target) {
      if (body.baseBranch) {
        target = { type: 'baseBranch', branch: String(body.baseBranch) };
      } else if (body.commit || body.sha) {
        target = { type: 'commit', sha: String(body.commit || body.sha), ...(body.title ? { title: body.title } : {}) };
      } else if (body.instructions) {
        target = { type: 'custom', instructions: String(body.instructions) };
      } else {
        target = { type: 'uncommittedChanges' };
      }
    }
    const review = await codexBridge.startReview(tid, {
      target,
      delivery: body.delivery || undefined,
    });
    return sendJson(res, 200, { ok: true, review });
  }

  // --- Approvals & User Input ---

  if (p === '/api/approvals' && method === 'GET') {
    const tid = urlObj.searchParams.get('threadId') || null;
    const btwIds = loadBtwThreadIds();
    const approvals = codexBridge
      .listPendingApprovals(tid)
      .filter((a) => !a.threadId || (!btwIds.has(a.threadId) && !codexBridge.isHiddenThread(a.threadId)));
    return sendJson(res, 200, { ok: true, approvals });
  }

  if ((m = p.match(/^\/api\/approvals\/([^/]+)$/)) && method === 'POST') {
    const rawReqId = safeDecodeUriSegment(m[1]);
    const body = await readJsonBody(req, 32768);
    const pending = codexBridge.listPendingApprovals().find((a) => String(a.requestId) === String(rawReqId));
    if (!pending) {
      return sendJson(res, 404, { ok: false, error: `未找到待处理请求: ${rawReqId}（可能已被其他端处理或已过期）` });
    }
    const responsePayload = buildApprovalResponsePayload(pending, body);
    const result = await codexBridge.respondToServerRequest(rawReqId, responsePayload);
    return sendJson(res, 200, result);
  }

  // --- BTW Side-Question Workbench ---

  if ((m = p.match(/^\/api\/threads\/([^/]+)\/btw$/)) && method === 'GET') {
    const tid = safeDecodeUriSegment(m[1]);
    const data = btwManager.getThread(tid);
    return sendJson(res, 200, { ok: true, threadId: tid, ...data });
  }

  if ((m = p.match(/^\/api\/threads\/([^/]+)\/btw\/ask$/)) && method === 'POST') {
    const tid = safeDecodeUriSegment(m[1]);
    const body = await readJsonBody(req, 65536);
    const resAsk = await btwManager.ask(tid, {
      question: body.question,
      model: body.model,
      effort: body.effort || body.reasoningEffort,
      cwd: body.cwd,
    });
    return sendJson(res, 200, { ok: true, ...resAsk });
  }

  if ((m = p.match(/^\/api\/threads\/([^/]+)\/btw\/cancel$/)) && method === 'POST') {
    const tid = safeDecodeUriSegment(m[1]);
    const resCancel = await btwManager.cancel(tid);
    return sendJson(res, 200, resCancel);
  }

  if ((m = p.match(/^\/api\/threads\/([^/]+)\/btw\/merge$/)) && method === 'POST') {
    const tid = safeDecodeUriSegment(m[1]);
    const body = await readJsonBody(req, 32768);
    const btwIds = Array.isArray(body.btwIds)
      ? body.btwIds
      : (body.btwId ? [body.btwId] : null);
    const sendToMain = body.sendToMain === true;

    let merged;
    let turnResult = null;
    if (sendToMain) {
      // Only remove merged entries from disk AFTER dispatchTurnForThread succeeds
      const prepared = btwManager.prepareMerge(tid, { btwIds });
      turnResult = await dispatchTurnForThread(tid, {
        text: prepared.prompt,
        mode: body.mode || undefined,
      });
      const entries = btwManager.removeMergedEntries(tid, prepared.mergedIds);
      merged = { prompt: prepared.prompt, mergedIds: prepared.mergedIds, entries };
    } else {
      merged = btwManager.merge(tid, { btwIds });
    }

    return sendJson(res, 200, {
      ok: true,
      sent: sendToMain,
      prompt: merged.prompt,
      mergedIds: merged.mergedIds,
      entries: merged.entries,
      turnResult,
    });
  }

  if ((m = p.match(/^\/api\/threads\/([^/]+)\/btw$/)) && method === 'DELETE') {
    const tid = safeDecodeUriSegment(m[1]);
    const btwId = urlObj.searchParams.get('btwId') || '';
    const entries = await btwManager.delete(tid, btwId);
    return sendJson(res, 200, { ok: true, entries });
  }

  // --- Search ---

  if (p === '/api/search' && method === 'GET') {
    const q = urlObj.searchParams.get('q') || '';
    const limit = Number(urlObj.searchParams.get('limit') || 30);
    const cwd = urlObj.searchParams.get('cwd') || '';
    const includeArchived = urlObj.searchParams.get('archived') === '1';
    const btwIds = loadBtwThreadIds();
    const results = searchIndex
      .search(q, { limit, cwd, includeArchived })
      .filter((r) => !r?.threadId || (!btwIds.has(r.threadId) && !codexBridge.isHiddenThread(r.threadId)));
    return sendJson(res, 200, { ok: true, query: q, results });
  }

  // --- Workspaces & Files ---

  if (p === '/api/workspaces' && method === 'GET') {
    syncConfigFromShared();
    const cfg = getConfig();
    const discovered = [];
    const seen = new Set();
    for (const w of (cfg.pinnedWorkspaces || [])) {
      if (w?.path) seen.add(path.resolve(w.path));
    }
    for (const r of (cfg.recentWorkspaces || [])) {
      if (r) seen.add(path.resolve(r));
    }
    // Also discover active workspaces from recent Codex threads
    try {
      const listRes = await codexBridge.listThreads({ limit: 50 });
      const rawList = Array.isArray(listRes?.data) ? listRes.data : [];
      for (const t of rawList) {
        if (!t?.cwd) continue;
        const norm = path.resolve(t.cwd);
        if (!seen.has(norm) && fs.existsSync(norm)) {
          seen.add(norm);
          discovered.push({ name: path.basename(norm) || norm, path: norm });
        }
      }
    } catch {}
    return sendJson(res, 200, {
      ok: true,
      defaultCwd: cfg.defaultCwd,
      pinned: cfg.pinnedWorkspaces || [],
      recent: cfg.recentWorkspaces || [],
      discovered: discovered.slice(0, 20),
    });
  }

  if (p === '/api/workspaces' && method === 'POST') {
    const body = await readJsonBody(req, 8192);
    if (body.action === 'unpin' || body.action === 'remove') {
      const pinned = removePinnedWorkspace(body.path);
      return sendJson(res, 200, { ok: true, pinned });
    }
    const pinned = addPinnedWorkspace(body.name, body.path);
    return sendJson(res, 200, { ok: true, pinned });
  }

  if (p === '/api/workspace/tree' && method === 'GET') {
    const cfg = getConfig();
    const dir = urlObj.searchParams.get('path') || cfg.defaultCwd;
    const check = resolveAllowedLocalPath(dir, getExtraAllowedRoots(cfg));
    if (!check.ok) {
      return sendJson(res, check.statusCode || 403, { ok: false, error: check.error });
    }
    if (!check.isDir) {
      return sendJson(res, 400, { ok: false, error: `不是目录: ${check.resolved}` });
    }
    const showHidden = urlObj.searchParams.get('hidden') === '1';
    const dirsOnly = urlObj.searchParams.get('dirsOnly') === '1';
    const result = listDirectory(check.realPath, { showHidden, dirsOnly });
    return sendJson(res, 200, { ok: true, ...result });
  }

  if (p === '/api/workspace/file' && (method === 'GET' || method === 'HEAD')) {
    const cfg = getConfig();
    const target = urlObj.searchParams.get('path') || '';
    if (!target) {
      return sendJson(res, 400, { ok: false, error: '缺少 path 参数' });
    }
    const check = resolveAllowedLocalPath(target, getExtraAllowedRoots(cfg));
    if (!check.ok) {
      return sendJson(res, check.statusCode || 403, { ok: false, error: check.error });
    }
    if (!check.isFile) {
      return sendJson(res, 400, { ok: false, error: '目标不是文件' });
    }
    if (urlObj.searchParams.get('raw') === '1') {
      const thumb = urlObj.searchParams.get('thumb');
      if (thumb && await serveImageThumbnailIfRequested(req, res, check.realPath, thumb, { stat: check.stat })) {
        return;
      }
      return serveStaticFile(req, res, check.realPath, { noStore: true, sandboxUnsafe: true });
    }
    const preview = readFilePreview(check.realPath);
    return sendJson(res, 200, { ok: true, ...preview });
  }

  // --- Network Context, Raw Local File + Thumbnails, Path-Preserving Browse & Loopback Proxy ---
  if (p === '/api/network/context' && method === 'GET') {
    return sendJson(res, 200, buildNetworkContext(req, { port: PORT, service: 'codex-aw' }));
  }

  if (p === '/api/fs/meta' && method === 'GET') {
    const extraRoots = getExtraAllowedRoots();
    const target = urlObj.searchParams.get('path') || '';
    const meta = inspectLocalFileMeta(target, extraRoots);
    return sendJson(res, meta.ok ? 200 : (meta.statusCode || 400), meta);
  }

  if (p === '/api/fs/raw' && (method === 'GET' || method === 'HEAD')) {
    const target = urlObj.searchParams.get('path') || '';
    const check = resolveAllowedLocalPath(target, getExtraAllowedRoots());
    if (!check.ok) {
      return sendJson(res, check.statusCode || 403, { ok: false, error: check.error });
    }
    if (!check.isFile) {
      return sendJson(res, 400, { ok: false, error: '目标不是文件' });
    }
    const thumb = urlObj.searchParams.get('thumb');
    if (thumb && await serveImageThumbnailIfRequested(req, res, check.realPath, thumb, { stat: check.stat })) {
      return;
    }
    return serveStaticFile(req, res, check.realPath, { noStore: true, sandboxUnsafe: true });
  }

  if (p.startsWith('/api/fs/browse/') && (method === 'GET' || method === 'HEAD')) {
    const extraRoots = getExtraAllowedRoots();
    const subPath = p.slice('/api/fs/browse/'.length);
    const download = urlObj.searchParams.get('download') === '1';
    const thumb = urlObj.searchParams.get('thumb');
    return serveLocalBrowseFile(req, res, subPath, extraRoots, { download, thumb });
  }

  {
    const proxyMatch = p.match(/^\/api\/local-proxy\/(\d+)(\/.*)?$/);
    if (proxyMatch) {
      const portStr = proxyMatch[1];
      const restPath = proxyMatch[2];
      if (!restPath) {
        res.writeHead(302, { Location: `${portStr}/${urlObj.search || ''}` });
        return res.end();
      }
      return proxyLocalHttpService(req, res, portStr, restPath, urlObj.search, { selfPort: PORT });
    }
  }

  if (p === '/api/workspace/fuzzy' && method === 'GET') {
    const query = (urlObj.searchParams.get('q') || urlObj.searchParams.get('query') || '').trim();
    const cwd = urlObj.searchParams.get('cwd') || getConfig().defaultCwd;
    const resolvedCwd = path.resolve(cwd || getConfig().defaultCwd);
    const limit = Math.max(1, Math.min(100, Number(urlObj.searchParams.get('limit') || 30)));
    if (!query) {
      const files = await localFuzzyFileSearch(resolvedCwd, '', Math.min(limit, 25));
      return sendJson(res, 200, { ok: true, source: 'local', files });
    }
    try {
      const rpcRes = await codexBridge.fuzzyFileSearch({ query, roots: [resolvedCwd] });
      const rawFiles = Array.isArray(rpcRes?.files) ? rpcRes.files : [];
      const files = rawFiles
        .map((item) => normalizeFuzzyFileEntry(item, resolvedCwd))
        .filter(Boolean)
        .slice(0, limit);
      if (files.length > 0) {
        return sendJson(res, 200, { ok: true, source: 'codex', files });
      }
    } catch {
      // Fallback to fast local fuzzy search below
    }
    const files = await localFuzzyFileSearch(resolvedCwd, query, limit);
    return sendJson(res, 200, { ok: true, source: 'local', files });
  }

  if (p === '/api/workspace/git-status' && method === 'GET') {
    const cwd = urlObj.searchParams.get('cwd') || getConfig().defaultCwd;
    const status = await getGitStatus(cwd);
    return sendJson(res, 200, status);
  }

  if (p === '/api/workspace/git-diff' && method === 'GET') {
    const cwd = urlObj.searchParams.get('cwd') || getConfig().defaultCwd;
    const file = urlObj.searchParams.get('file') || '';
    const diffRes = await getGitDiff(cwd, file);
    return sendJson(res, 200, diffRes);
  }

  // --- Uploads ---

  if (p === '/api/upload' && method === 'POST') {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    let payload;
    if (contentType.startsWith('multipart/form-data')) {
      const rawBuf = await readRawBody(req, 24 * 1024 * 1024);
      payload = parseMultipartSingleFile(rawBuf, req.headers['content-type']);
    } else {
      payload = await readJsonBody(req, 24 * 1024 * 1024);
    }
    const attachment = saveUpload(payload);
    return sendJson(res, 200, { ok: true, attachment });
  }

  if ((m = p.match(/^\/api\/uploads\/([^/]+)$/)) && (method === 'GET' || method === 'HEAD')) {
    const full = resolveUploadPath(safeDecodeUriSegment(m[1]));
    const thumb = urlObj.searchParams.get('thumb');
    if (thumb && await serveImageThumbnailIfRequested(req, res, full, thumb)) {
      return;
    }
    return serveStaticFile(req, res, full, { noStore: true, sandboxUnsafe: true });
  }

  // --- Workbench ---

  if (p === '/api/workbench' && method === 'GET') {
    const cwdParam = urlObj.searchParams.get('cwd') || getConfig().defaultCwd || '';
    const state = getWorkbenchState(cwdParam);
    return sendJson(res, 200, { ok: true, ...state });
  }

  if (p === '/api/workbench/prompts' && method === 'POST') {
    const body = await readJsonBody(req, 65536);
    const cwdParam = String(body.cwd || getConfig().defaultCwd || '');

    if (body.action === 'delete' && body.id) {
      deletePromptTemplate(body.id);
    } else if (body.action === 'add' || (body.title && body.text)) {
      addPromptTemplate({
        id: body.id || '',
        title: body.title,
        category: body.category || '常用',
        text: body.text,
      });
    } else {
      const patch = {};
      if (Array.isArray(body.promptTemplates)) patch.promptTemplates = body.promptTemplates;
      else if (Array.isArray(body.prompts)) patch.promptTemplates = body.prompts;
      if (Array.isArray(body.pinnedCommands)) patch.pinnedCommands = body.pinnedCommands;
      if (Array.isArray(body.favoriteCapabilities)) patch.favoriteCapabilities = body.favoriteCapabilities;
      if (body.customDescriptions && typeof body.customDescriptions === 'object') {
        patch.customDescriptions = body.customDescriptions;
      }
      if (body.uiPrefs && typeof body.uiPrefs === 'object') patch.uiPrefs = body.uiPrefs;
      saveSharedWorkbenchConfig(patch);

      if (Array.isArray(body.customPrompts)) {
        saveConfig({ customPrompts: body.customPrompts.slice(0, 40) });
      }
    }

    const state = getWorkbenchState(cwdParam);
    return sendJson(res, 200, { ok: true, state });
  }

  return sendJson(res, 404, { ok: false, error: `未知接口: ${method} ${p}` });
}

// --- HTTP Server ---

const server = http.createServer(async (req, res) => {
  applySecurityHeaders(res);
  try {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (urlObj.pathname.startsWith('/api/')) {
      await handleApi(req, res, urlObj);
      return;
    }

    let relPath = urlObj.pathname === '/' ? '/index.html' : urlObj.pathname;
    relPath = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
    const fullPath = path.resolve(PUBLIC_DIR, '.' + relPath);
    if (fullPath !== PUBLIC_DIR && !fullPath.startsWith(PUBLIC_DIR + path.sep)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
      serveStaticFile(req, res, fullPath);
      return;
    }

    const ext = path.extname(fullPath).toLowerCase();
    const isAssetExt = ['.js', '.mjs', '.css', '.png', '.jpg', '.jpeg', '.webp', '.svg', '.ico', '.woff', '.woff2', '.map', '.json'].includes(ext);
    if (isAssetExt) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    serveStaticFile(req, res, path.join(PUBLIC_DIR, 'index.html'));
  } catch (err) {
    if (!res.headersSent) {
      const status = Number(err?.status) || 500;
      const payload = {
        ok: false,
        error: err?.message || '服务器内部错误',
        ...(err?.code ? { code: err.code } : {}),
        ...(err?.extra && typeof err.extra === 'object' ? err.extra : {}),
      };
      sendJson(res, status, payload);
    } else {
      try { res.end(); } catch {}
    }
  }
});

// Pre-warm Codex bridge connection, model catalog & rate limits (non-blocking so HTTP server comes up immediately)
if (process.env.CODEX_LAN_TEST_NO_LISTEN !== '1') {
  codexBridge.connect().then(async () => {
    Promise.allSettled([
      codexBridge.listModels({ includeHidden: false, fresh: true }),
      codexBridge.readRateLimits(),
    ]).catch(() => {});
    try {
      const res = await codexBridge.listThreads({ limit: 80 });
      const rawList = Array.isArray(res?.data) ? res.data : [];
      const btwIds = loadBtwThreadIds();
      const annCache = loadAnnotationsCache();
      const batch = rawList
        .filter((t) => t && t.id && !btwIds.has(t.id) && !codexBridge.isHiddenThread(t.id))
        .map((t) => {
          const ann = annCache[t.id] || {};
          return {
            threadId: t.id,
            title: deriveThreadTitle(t, ann),
            cwd: t.cwd || '',
            body: String(t.preview || ''),
            updatedAt: Math.max(toMs(t.recencyAt), toMs(t.updatedAt), toMs(t.createdAt)) || Date.now(),
            archived: typeof ann.archived === 'boolean' ? ann.archived : Boolean(t.archived),
            partial: true,
          };
        });
      if (batch.length > 0) searchIndex.indexThreadsBatch(batch);
    } catch {}
    scheduleFtsBackfill(FTS_BACKFILL_INITIAL_DELAY_MS);
  }).catch((err) => {
    console.warn(`[codex-lan] 初始连接 Codex app-server 失败（将在请求时或后台重试）: ${err?.message || err}`);
    codexBridge._scheduleReconnect?.();
    scheduleFtsBackfill(FTS_BACKFILL_INITIAL_DELAY_MS * 2);
  });
}

let shuttingDown = false;
async function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[codex-lan] 收到 ${signal}，正在优雅关闭...`);
  const hardExitTimer = setTimeout(() => {
    console.warn('[codex-lan] 优雅关闭超时（3s），强制退出');
    process.exit(0);
  }, 3000);
  if (typeof hardExitTimer.unref === 'function') hardExitTimer.unref();

  clearInterval(heartbeatTimer);
  if (ftsBackfillTimer) {
    clearTimeout(ftsBackfillTimer);
    ftsBackfillTimer = null;
  }
  for (const timer of ftsCooldownTimers.values()) {
    clearTimeout(timer);
  }
  ftsCooldownTimers.clear();
  try { sqliteWatcher.stop(); } catch {}
  for (const res of sseClients) {
    try { res.end(); } catch {}
  }
  sseClients.clear();
  try {
    server.closeIdleConnections?.();
    await new Promise((resolve) => server.close(() => resolve()));
    server.closeAllConnections?.();
  } catch {}
  try { searchIndex.close(); } catch {}
  try { await codexBridge.shutdown(); } catch {}
  clearTimeout(hardExitTimer);
  process.exit(0);
}

if (process.env.CODEX_LAN_TEST_NO_LISTEN !== '1') {
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

  server.listen(PORT, HOST, () => {
    const addrs = getNetworkAddresses(PORT);
    console.log(`[codex-lan v${APP_VERSION}] 服务已启动 -> ${addrs.localhost}`);
    for (const l of addrs.lan) console.log(`[codex-lan] 局域网 Wi-Fi -> ${l.url}`);
    for (const t of addrs.tailscale) console.log(`[codex-lan] Tailscale    -> ${t.url}`);
  });
} else {
  // In test mode, stop background watchers/timers so test runner exits cleanly
  clearInterval(heartbeatTimer);
  try { sqliteWatcher.stop(); } catch {}
}

export { server, handleApi };
