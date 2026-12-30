import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { DatabaseSync } from 'node:sqlite';

const META_CACHE_TTL_MS = 1500;
const ROLLOUT_CACHE_MAX = 40;
const ROLLOUT_SYNC_MAX_BYTES = 2 * 1024 * 1024;
const ROLLOUT_ASYNC_MAX_BYTES = 32 * 1024 * 1024;
const ROLLOUT_LIGHTWEIGHT_MAX_BYTES = 4 * 1024 * 1024;
const HISTORY_ITEM_MAX_JSON_BYTES = 200_000;
const HISTORY_TEXT_MAX_CHARS = 240_000;
const HISTORY_INDEXABLE_ITEM_TYPES = [
  'userMessage',
  'agentMessage',
  'plan',
  'reasoning',
  'commandExecution',
  'fileChange',
  'webSearch',
  'user_message',
  'agent_message',
  'command_execution',
  'file_change',
  'web_search',
];

let metaCache = {
  dbPath: '',
  sig: '',
  fetchedAt: 0,
  map: new Map(),
};

let spawnSummaryCache = {
  dbPath: '',
  sig: '',
  fetchedAt: 0,
  byParentCount: new Map(),
  byChildParent: new Map(),
  byParentChildren: new Map(),
};

// rolloutPath -> { mtimeMs, turnTimestamps: Map<turnId, { startedAt, completedAt }> }
const rolloutTsCache = new Map();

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

export function resolveCodexHome() {
  return process.env.CODEX_HOME
    ? path.resolve(process.env.CODEX_HOME)
    : path.join(os.homedir(), '.codex');
}

export function resolveCodexSqlitePath() {
  if (process.env.CODEX_SQLITE_PATH) {
    return path.resolve(process.env.CODEX_SQLITE_PATH);
  }
  const home = resolveCodexHome();
  const preferred = path.join(home, 'state_5.sqlite');
  if (fs.existsSync(preferred)) return preferred;

  // Graceful fallback: pick highest state_*.sqlite if Codex upgraded schema version
  try {
    if (!fs.existsSync(home)) return preferred;
    const candidates = fs.readdirSync(home)
      .map((name) => {
        const m = name.match(/^state_(\d+)\.sqlite$/);
        return m ? { name, ver: Number(m[1]), full: path.join(home, name) } : null;
      })
      .filter(Boolean)
      .sort((a, b) => b.ver - a.ver);
    if (candidates.length > 0) return candidates[0].full;
  } catch {
    // Ignore directory read errors
  }
  return preferred;
}

export function resolveCodexThreadHistoryPath(opts = {}) {
  if (opts?.historyDbPath) {
    return path.resolve(opts.historyDbPath);
  }
  if (process.env.CODEX_THREAD_HISTORY_SQLITE_PATH) {
    return path.resolve(process.env.CODEX_THREAD_HISTORY_SQLITE_PATH);
  }
  const home = opts?.codexHome ? path.resolve(opts.codexHome) : resolveCodexHome();
  try {
    if (fs.existsSync(home)) {
      const candidates = fs.readdirSync(home)
        .map((name) => {
          const m = name.match(/^thread_history_(\d+)\.sqlite$/);
          return m ? { name, ver: Number(m[1]), full: path.join(home, name) } : null;
        })
        .filter(Boolean)
        .sort((a, b) => b.ver - a.ver);
      if (candidates.length > 0) return candidates[0].full;
    }
  } catch {
    // Ignore directory read errors
  }
  return path.join(home, 'thread_history_1.sqlite');
}

function getFileSignature(dbPath) {
  try {
    if (!dbPath || !fs.existsSync(dbPath)) return '';
    const st = fs.statSync(dbPath);
    let sig = `${st.mtimeMs}:${st.size}`;
    const walPath = `${dbPath}-wal`;
    try {
      if (fs.existsSync(walPath)) {
        const wst = fs.statSync(walPath);
        sig += `|${wst.mtimeMs}:${wst.size}`;
      }
    } catch {}
    return sig;
  } catch {
    return '';
  }
}

function openReadOnlyDb(dbPath) {
  if (!dbPath || !fs.existsSync(dbPath)) return null;
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 3000;');
    } catch {}
    return db;
  } catch {
    return null;
  }
}

function buildNormalizedTsExpr(cols, prefix = '') {
  const hasMs = cols.has('updated_at_ms');
  const hasSec = cols.has('updated_at');
  const normSec = `CASE WHEN typeof(${prefix}updated_at)='integer' AND ${prefix}updated_at < 100000000000 THEN ${prefix}updated_at * 1000 ELSE ${prefix}updated_at END`;
  if (hasMs && hasSec) {
    return `COALESCE(${prefix}updated_at_ms, ${normSec}, 0)`;
  }
  if (hasMs) {
    return `COALESCE(${prefix}updated_at_ms, 0)`;
  }
  if (hasSec) {
    return `COALESCE(${normSec}, 0)`;
  }
  return '0';
}

function getTableColumns(db, tableName) {
  try {
    const rows = db.prepare(`PRAGMA table_info(${tableName})`).all();
    return new Set(rows.map((r) => String(r?.name || '')));
  } catch {
    return new Set();
  }
}

function tableExists(db, tableName) {
  try {
    const row = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
      .get(tableName);
    return Boolean(row?.name);
  } catch {
    return false;
  }
}

export function buildSqliteTokenUsage(tokensUsed) {
  const total = Number(tokensUsed || 0);
  if (!Number.isFinite(total) || total <= 0) return null;
  return {
    total: {
      totalTokens: Math.round(total),
    },
    source: 'sqlite',
  };
}

/**
 * Read all thread metadata from Codex's read-only SQLite state database.
 * Gracefully returns an empty Map if the DB is absent or schema differs.
 */
export function readThreadMetaMap(opts = {}) {
  const dbPath = opts.dbPath || resolveCodexSqlitePath();
  const sig = getFileSignature(dbPath);
  if (!sig) return new Map();

  const now = Date.now();
  if (
    !opts.force
    && metaCache.dbPath === dbPath
    && metaCache.sig === sig
    && now - metaCache.fetchedAt < META_CACHE_TTL_MS
  ) {
    return metaCache.map;
  }

  const db = openReadOnlyDb(dbPath);
  if (!db) {
    return metaCache.dbPath === dbPath && metaCache.map.size > 0 ? metaCache.map : new Map();
  }

  const map = new Map();
  try {
    if (!tableExists(db, 'threads')) return map;
    const cols = getTableColumns(db, 'threads');
    if (!cols.has('id')) return map;

    const wanted = [
      'id',
      'tokens_used',
      'updated_at_ms',
      'updated_at',
      'created_at_ms',
      'created_at',
      'recency_at',
      'recency_at_ms',
      'model',
      'reasoning_effort',
      'git_branch',
      'title',
      'name',
      'cwd',
      'archived',
      'agent_nickname',
      'agent_role',
      'rollout_path',
      'history_mode',
    ].filter((c) => cols.has(c));

    const rows = db.prepare(`SELECT ${wanted.join(', ')} FROM threads`).all();
    for (const row of rows) {
      const id = String(row.id || '').trim();
      if (!id) continue;
      const tokensUsed = Number(row.tokens_used || 0);
      const updatedAtMs = Math.max(toMs(row.updated_at_ms), toMs(row.updated_at));
      const createdAtMs = Math.max(toMs(row.created_at_ms), toMs(row.created_at));
      const recencyAtMs = Math.max(toMs(row.recency_at_ms), toMs(row.recency_at), updatedAtMs);
      map.set(id, {
        id,
        tokensUsed: Number.isFinite(tokensUsed) && tokensUsed > 0 ? Math.round(tokensUsed) : 0,
        tokenUsage: buildSqliteTokenUsage(tokensUsed),
        updatedAtMs,
        createdAtMs,
        recencyAtMs,
        model: typeof row.model === 'string' ? row.model : '',
        reasoningEffort: typeof row.reasoning_effort === 'string' ? row.reasoning_effort : '',
        gitBranch: typeof row.git_branch === 'string' ? row.git_branch : '',
        title: typeof row.name === 'string' && row.name.trim()
          ? row.name.trim()
          : (typeof row.title === 'string' ? row.title.trim() : ''),
        cwd: typeof row.cwd === 'string' ? row.cwd : '',
        archived: Boolean(row.archived),
        agentNickname: typeof row.agent_nickname === 'string' ? row.agent_nickname : '',
        agentRole: typeof row.agent_role === 'string' ? row.agent_role : '',
        rolloutPath: typeof row.rollout_path === 'string' ? row.rollout_path : '',
        historyMode: typeof row.history_mode === 'string' ? row.history_mode : '',
      });
    }

    metaCache = { dbPath, sig, fetchedAt: now, map };
    return map;
  } catch {
    // Keep last good snapshot on transient SQLITE_BUSY / read lock errors instead of caching empty map
    if (metaCache.dbPath === dbPath && metaCache.map.size > 0) {
      return metaCache.map;
    }
    return new Map();
  } finally {
    try { db.close(); } catch {}
  }
}

export function readThreadMeta(threadId, opts = {}) {
  if (!threadId) return null;
  const map = readThreadMetaMap(opts);
  return map.get(String(threadId)) || null;
}

/**
 * Lightweight cached summary of spawn edges across all threads for list views.
 */
export function readSpawnSummaryMap(opts = {}) {
  const dbPath = opts.dbPath || resolveCodexSqlitePath();
  const sig = getFileSignature(dbPath);
  if (!sig) return { byParentCount: new Map(), byChildParent: new Map(), byParentChildren: new Map() };

  const now = Date.now();
  if (
    !opts.force
    && spawnSummaryCache.dbPath === dbPath
    && spawnSummaryCache.sig === sig
    && now - spawnSummaryCache.fetchedAt < META_CACHE_TTL_MS
  ) {
    return {
      byParentCount: spawnSummaryCache.byParentCount,
      byChildParent: spawnSummaryCache.byChildParent,
      byParentChildren: spawnSummaryCache.byParentChildren,
    };
  }

  const db = openReadOnlyDb(dbPath);
  if (!db) {
    if (spawnSummaryCache.dbPath === dbPath && spawnSummaryCache.fetchedAt > 0) {
      return {
        byParentCount: spawnSummaryCache.byParentCount,
        byChildParent: spawnSummaryCache.byChildParent,
        byParentChildren: spawnSummaryCache.byParentChildren,
      };
    }
    return { byParentCount: new Map(), byChildParent: new Map(), byParentChildren: new Map() };
  }

  const byParentCount = new Map();
  const byChildParent = new Map();
  const byParentChildren = new Map();
  try {
    if (!tableExists(db, 'thread_spawn_edges')) {
      return { byParentCount, byChildParent, byParentChildren };
    }
    const cols = getTableColumns(db, 'thread_spawn_edges');
    if (!cols.has('parent_thread_id') || !cols.has('child_thread_id')) {
      return { byParentCount, byChildParent, byParentChildren };
    }

    const hasThreads = tableExists(db, 'threads');
    const threadCols = hasThreads ? getTableColumns(db, 'threads') : new Set();
    const hasStatus = cols.has('status');

    const selectFields = [
      'e.parent_thread_id AS parent_thread_id',
      'e.child_thread_id AS child_thread_id',
      hasStatus ? 'e.status AS status' : "'open' AS status",
    ];
    if (hasThreads && threadCols.has('id')) {
      if (threadCols.has('title')) selectFields.push('t.title AS title');
      if (threadCols.has('name')) selectFields.push('t.name AS name');
      if (threadCols.has('updated_at_ms')) selectFields.push('t.updated_at_ms AS updated_at_ms');
      if (threadCols.has('updated_at')) selectFields.push('t.updated_at AS updated_at');
      if (threadCols.has('agent_nickname')) selectFields.push('t.agent_nickname AS agent_nickname');
      if (threadCols.has('agent_role')) selectFields.push('t.agent_role AS agent_role');
    }

    const joinSql = hasThreads && threadCols.has('id')
      ? 'LEFT JOIN threads t ON t.id = e.child_thread_id'
      : '';
    const orderSql = hasThreads && (threadCols.has('updated_at_ms') || threadCols.has('updated_at'))
      ? `ORDER BY ${buildNormalizedTsExpr(threadCols, 't.')} DESC`
      : '';

    const rows = db.prepare(`SELECT ${selectFields.join(', ')} FROM thread_spawn_edges e ${joinSql} ${orderSql}`).all();
    for (const r of rows) {
      const pid = String(r.parent_thread_id || '').trim();
      const cid = String(r.child_thread_id || '').trim();
      if (!pid || !cid) continue;
      byParentCount.set(pid, (byParentCount.get(pid) || 0) + 1);
      byChildParent.set(cid, pid);

      const updatedMs = Math.max(toMs(r.updated_at_ms), toMs(r.updated_at));
      const rawTitle = String(r.name || r.title || '').trim();
      const nick = String(r.agent_nickname || '').trim();
      const title = rawTitle || (nick ? `${nick} 子线程` : '子线程');
      const childSummary = {
        id: cid,
        title: title.length > 96 ? `${title.slice(0, 96)}…` : title,
        status: String(r.status || 'open'),
        updatedAt: updatedMs ? new Date(updatedMs).toISOString() : '',
        agentNickname: nick,
        agentRole: r.agent_role ? String(r.agent_role) : '',
      };
      let list = byParentChildren.get(pid);
      if (!list) {
        list = [];
        byParentChildren.set(pid, list);
      }
      list.push(childSummary);
    }
    spawnSummaryCache = { dbPath, sig, fetchedAt: now, byParentCount, byChildParent, byParentChildren };
    return { byParentCount, byChildParent, byParentChildren };
  } catch {
    if (spawnSummaryCache.dbPath === dbPath && spawnSummaryCache.fetchedAt > 0) {
      return {
        byParentCount: spawnSummaryCache.byParentCount,
        byChildParent: spawnSummaryCache.byChildParent,
        byParentChildren: spawnSummaryCache.byParentChildren,
      };
    }
    return { byParentCount, byChildParent, byParentChildren };
  } finally {
    try { db.close(); } catch {}
  }
}

/**
 * Read parent and child spawn edges for a single thread (multi-agent sub-thread drilldown).
 */
export function readSpawnEdges(threadId, opts = {}) {
  const empty = { parentThreadId: null, parentTitle: '', childThreads: [] };
  const tid = String(threadId || '').trim();
  if (!tid) return empty;

  const dbPath = opts.dbPath || resolveCodexSqlitePath();
  const db = openReadOnlyDb(dbPath);
  if (!db) return empty;

  try {
    if (!tableExists(db, 'thread_spawn_edges')) return empty;
    const edgeCols = getTableColumns(db, 'thread_spawn_edges');
    if (!edgeCols.has('parent_thread_id') || !edgeCols.has('child_thread_id')) {
      return empty;
    }

    const hasThreads = tableExists(db, 'threads');
    const threadCols = hasThreads ? getTableColumns(db, 'threads') : new Set();
    const hasStatus = edgeCols.has('status');

    const parentEdge = db
      .prepare('SELECT parent_thread_id FROM thread_spawn_edges WHERE child_thread_id = ? LIMIT 1')
      .get(tid);
    const parentThreadId = parentEdge?.parent_thread_id ? String(parentEdge.parent_thread_id) : null;

    let parentTitle = '';
    if (parentThreadId && hasThreads && threadCols.has('id')) {
      const tSelect = ['title', 'name'].filter((c) => threadCols.has(c));
      if (tSelect.length > 0) {
        const pRow = db
          .prepare(`SELECT ${tSelect.join(', ')} FROM threads WHERE id = ? LIMIT 1`)
          .get(parentThreadId);
        parentTitle = String(pRow?.name || pRow?.title || '').trim();
      }
    }

    const childSelect = [
      'e.child_thread_id AS id',
      hasStatus ? 'e.status AS status' : "'open' AS status",
    ];
    if (hasThreads && threadCols.has('id')) {
      if (threadCols.has('title')) childSelect.push('t.title AS title');
      if (threadCols.has('name')) childSelect.push('t.name AS name');
      if (threadCols.has('updated_at_ms')) childSelect.push('t.updated_at_ms AS updated_at_ms');
      if (threadCols.has('updated_at')) childSelect.push('t.updated_at AS updated_at');
      if (threadCols.has('tokens_used')) childSelect.push('t.tokens_used AS tokens_used');
      if (threadCols.has('agent_nickname')) childSelect.push('t.agent_nickname AS agent_nickname');
      if (threadCols.has('agent_role')) childSelect.push('t.agent_role AS agent_role');
    }

    const joinSql = hasThreads && threadCols.has('id')
      ? 'LEFT JOIN threads t ON t.id = e.child_thread_id'
      : '';
    const orderSql = hasThreads && (threadCols.has('updated_at_ms') || threadCols.has('updated_at'))
      ? `ORDER BY ${buildNormalizedTsExpr(threadCols, 't.')} DESC`
      : '';

    const childRows = db
      .prepare(`SELECT ${childSelect.join(', ')} FROM thread_spawn_edges e ${joinSql} WHERE e.parent_thread_id = ? ${orderSql}`)
      .all(tid);

    const childThreads = childRows
      .filter((r) => r && r.id)
      .map((r) => {
        const updatedMs = Math.max(toMs(r.updated_at_ms), toMs(r.updated_at));
        const rawTitle = String(r.name || r.title || '').trim();
        const nick = String(r.agent_nickname || '').trim();
        const title = rawTitle || (nick ? `${nick} 子线程` : '子线程');
        const tokensUsed = Number(r.tokens_used || 0);
        return {
          id: String(r.id),
          title: title.length > 96 ? `${title.slice(0, 96)}…` : title,
          status: String(r.status || 'open'),
          updatedAt: updatedMs ? new Date(updatedMs).toISOString() : '',
          ...(tokensUsed > 0 ? { tokensUsed: Math.round(tokensUsed) } : {}),
          ...(nick ? { agentNickname: nick } : {}),
          ...(r.agent_role ? { agentRole: String(r.agent_role) } : {}),
        };
      });

    return { parentThreadId, parentTitle, childThreads };
  } catch {
    return empty;
  } finally {
    try { db.close(); } catch {}
  }
}

function extractContentPartsText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const part of content) {
    if (!part) continue;
    if (typeof part === 'string') {
      parts.push(part);
    } else if ((part.type === 'text' || part.type === 'input_text' || part.type === 'output_text') && typeof part.text === 'string') {
      parts.push(part.text);
    } else if (part.type === 'skill' && part.name) {
      parts.push(`$${part.name}`);
    } else if (part.type === 'mention' && part.name) {
      parts.push(`@${part.name}`);
    } else if (part.type === 'localImage' && part.path) {
      parts.push(path.basename(part.path));
    }
  }
  return parts.join('\n');
}

function extractHistoryItemText(item, fallbackType = '') {
  if (!item || typeof item !== 'object') return '';
  const t = String(item.type || item.kind || fallbackType || '');
  if (t === 'userMessage' || t === 'user_message' || t === 'user') {
    return extractContentPartsText(item.content ?? item.text ?? '');
  }
  if (t === 'agentMessage' || t === 'agent_message' || t === 'assistant' || t === 'assistantMessage') {
    if (typeof item.text === 'string') return item.text;
    return extractContentPartsText(item.content ?? '');
  }
  if (t === 'plan') {
    return typeof item.text === 'string' ? item.text : '';
  }
  if (t === 'reasoning') {
    const summary = Array.isArray(item.summary)
      ? item.summary.map((s) => (typeof s === 'string' ? s : (s?.text || ''))).filter(Boolean).join('\n')
      : (typeof item.summary === 'string' ? item.summary : '');
    const content = Array.isArray(item.content)
      ? item.content.map((s) => (typeof s === 'string' ? s : (s?.text || ''))).filter(Boolean).join('\n')
      : (typeof item.content === 'string' ? item.content : '');
    return [summary, content].filter(Boolean).join('\n');
  }
  if (t === 'commandExecution' || t === 'command_execution' || t === 'command') {
    const cmd = Array.isArray(item.command) ? item.command.join(' ') : String(item.command || '');
    const rawOut = typeof item.aggregatedOutput === 'string'
      ? item.aggregatedOutput
      : (typeof item.aggregated_output === 'string' ? item.aggregated_output : (typeof item.output === 'string' ? item.output : ''));
    const out = rawOut ? rawOut.slice(0, 2000) : '';
    return [cmd, out].filter(Boolean).join('\n');
  }
  if (t === 'fileChange' || t === 'file_change') {
    const changes = Array.isArray(item.changes) ? item.changes : [];
    return changes
      .map((c) => `${c?.path || ''} ${typeof c?.diff === 'string' ? c.diff.slice(0, 800) : ''}`.trim())
      .filter(Boolean)
      .join('\n');
  }
  if (t === 'webSearch' || t === 'web_search') {
    return String(item.query || '');
  }
  if (typeof item.text === 'string') return item.text;
  return '';
}

async function readSmallRolloutTextFallback(rolloutPath, { maxBytes = ROLLOUT_LIGHTWEIGHT_MAX_BYTES, maxChars = HISTORY_TEXT_MAX_CHARS } = {}) {
  if (!rolloutPath || typeof rolloutPath !== 'string') return '';
  let st;
  try {
    st = await fs.promises.stat(rolloutPath);
  } catch {
    return '';
  }
  if (!st.isFile() || st.size <= 0 || st.size >= maxBytes) return '';

  const chunks = [];
  let totalChars = 0;
  let stream = null;
  try {
    stream = fs.createReadStream(rolloutPath, { encoding: 'utf8', highWaterMark: 64 * 1024 });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line || line.length > HISTORY_ITEM_MAX_JSON_BYTES) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      const p = obj?.payload;
      if (!p || typeof p !== 'object') continue;
      let txt = '';
      if (obj.type === 'event_msg') {
        if (p.type === 'user_message' && typeof p.message === 'string') {
          txt = p.message;
        } else if (p.type === 'agent_message' && typeof p.message === 'string') {
          txt = p.message;
        } else if (p.type === 'agent_reasoning' && typeof p.text === 'string') {
          txt = p.text;
        }
      } else if (obj.type === 'response_item') {
        if (p.type === 'message' && (p.role === 'user' || p.role === 'assistant')) {
          txt = extractContentPartsText(p.content);
        } else if (p.type === 'reasoning') {
          txt = extractHistoryItemText(p, 'reasoning');
        }
      } else if (p.item && typeof p.item === 'object') {
        txt = extractHistoryItemText(p.item);
      }
      const clean = String(txt || '').trim();
      if (!clean) continue;
      const remain = maxChars - totalChars;
      if (remain <= 0) break;
      const piece = clean.length > remain ? clean.slice(0, remain) : clean;
      chunks.push(piece);
      totalChars += piece.length + 1;
      if (totalChars >= maxChars) break;
    }
  } catch {
    // Non-fatal fallback error
  } finally {
    if (stream && !stream.destroyed) {
      try { stream.destroy(); } catch {}
    }
  }
  const joined = chunks.join('\n').trim();
  return joined.length > maxChars ? joined.slice(0, maxChars) : joined;
}

/**
 * Zero-RPC FTS5 text extraction: reads persisted thread_items directly from
 * ~/.codex/thread_history_*.sqlite with SQL-level item_type & length(item_json) filtering
 * (skipping huge base64 images & oversized outputs). Falls back ONLY to streaming
 * rollout JSONL files strictly smaller than 4 MB when SQLite history is absent.
 */
export async function readThreadHistoryText(threadId, opts = {}) {
  const tid = String(threadId || '').trim();
  if (!tid) return '';

  const maxChars = Math.max(1024, Number(opts.maxChars || HISTORY_TEXT_MAX_CHARS));
  const maxItemBytes = Math.max(1024, Number(opts.maxItemBytes || HISTORY_ITEM_MAX_JSON_BYTES));
  const historyDbPath = resolveCodexThreadHistoryPath(opts);

  const db = openReadOnlyDb(historyDbPath);
  let foundInSqlite = false;
  if (db) {
    try {
      if (tableExists(db, 'thread_items')) {
        const cols = getTableColumns(db, 'thread_items');
        if (cols.has('thread_id') && cols.has('item_json')) {
          const hasItemType = cols.has('item_type');
          const orderParts = [];
          if (cols.has('rollout_ordinal')) orderParts.push('rollout_ordinal ASC');
          if (cols.has('created_at_ms')) orderParts.push('created_at_ms ASC');
          const orderSql = orderParts.length > 0 ? `ORDER BY ${orderParts.join(', ')}` : '';
          const typePlaceholders = HISTORY_INDEXABLE_ITEM_TYPES.map(() => '?').join(', ');
          const whereTypeSql = hasItemType ? `AND item_type IN (${typePlaceholders})` : '';
          const selectCols = hasItemType ? 'item_type, item_json' : "'' AS item_type, item_json";
          const sql = `
            SELECT ${selectCols}
            FROM thread_items
            WHERE thread_id = ?
              ${whereTypeSql}
              AND item_json IS NOT NULL
              AND length(item_json) <= ?
            ${orderSql}
          `;
          const params = hasItemType
            ? [tid, ...HISTORY_INDEXABLE_ITEM_TYPES, maxItemBytes]
            : [tid, maxItemBytes];
          const rows = db.prepare(sql).all(...params);
          if (rows.length > 0) {
            foundInSqlite = true;
            const chunks = [];
            let totalChars = 0;
            for (const row of rows) {
              if (!row?.item_json) continue;
              let parsed;
              try {
                parsed = JSON.parse(String(row.item_json));
              } catch {
                continue;
              }
              const txt = extractHistoryItemText(parsed, row.item_type).trim();
              if (!txt) continue;
              const remain = maxChars - totalChars;
              if (remain <= 0) break;
              const piece = txt.length > remain ? txt.slice(0, remain) : txt;
              chunks.push(piece);
              totalChars += piece.length + 1;
              if (totalChars >= maxChars) break;
            }
            const joined = chunks.join('\n').trim();
            return joined.length > maxChars ? joined.slice(0, maxChars) : joined;
          }
          // Check if the thread exists in thread_turns or thread_items at all (e.g., all items were non-text/oversized)
          if (tableExists(db, 'thread_turns')) {
            const existsRow = db
              .prepare('SELECT 1 AS ok FROM thread_turns WHERE thread_id = ? LIMIT 1')
              .get(tid);
            if (existsRow?.ok) foundInSqlite = true;
          }
        }
      }
    } catch {
      // Fall through to small-rollout fallback
    } finally {
      try { db.close(); } catch {}
    }
  }

  if (foundInSqlite) return '';

  // Lightweight streaming fallback ONLY for small (< 4 MB) rollout JSONL files
  const rolloutPath = opts.rolloutPath || readThreadMeta(tid, opts)?.rolloutPath || '';
  if (!rolloutPath) return '';
  return readSmallRolloutTextFallback(rolloutPath, {
    maxBytes: Number(opts.rolloutMaxBytes || ROLLOUT_LIGHTWEIGHT_MAX_BYTES),
    maxChars,
  });
}

/**
 * Fast millisecond-level per-turn timestamp lookup directly from ~/.codex/thread_history_*.sqlite
 * (`thread_turns`), falling back to small-rollout (< 4 MB) streaming parse only if missing.
 */
export async function readThreadTurnTimestamps(threadId, opts = {}) {
  const tid = String(threadId || '').trim();
  if (!tid) return new Map();

  const historyDbPath = resolveCodexThreadHistoryPath(opts);
  const db = openReadOnlyDb(historyDbPath);
  if (db) {
    try {
      if (tableExists(db, 'thread_turns')) {
        const cols = getTableColumns(db, 'thread_turns');
        if (cols.has('thread_id') && cols.has('turn_id')) {
          const wanted = ['turn_id', 'started_at', 'completed_at', 'started_at_ms', 'completed_at_ms', 'duration_ms']
            .filter((c) => cols.has(c));
          const orderSql = cols.has('rollout_ordinal') ? 'ORDER BY rollout_ordinal ASC' : '';
          const rows = db
            .prepare(`SELECT ${wanted.join(', ')} FROM thread_turns WHERE thread_id = ? ${orderSql}`)
            .all(tid);
          if (rows.length > 0) {
            const map = new Map();
            for (const row of rows) {
              const turnId = String(row?.turn_id || '').trim();
              if (!turnId) continue;
              const startedAtMs = Math.max(toMs(row.started_at_ms), toMs(row.started_at));
              const completedAtMs = Math.max(toMs(row.completed_at_ms), toMs(row.completed_at));
              const durationMs = Number.isFinite(Number(row.duration_ms)) && Number(row.duration_ms) >= 0
                ? Number(row.duration_ms)
                : (startedAtMs > 0 && completedAtMs >= startedAtMs ? completedAtMs - startedAtMs : null);
              map.set(turnId, {
                startedAt: startedAtMs > 0 ? new Date(startedAtMs).toISOString() : '',
                completedAt: completedAtMs > 0 ? new Date(completedAtMs).toISOString() : '',
                startedAtMs,
                completedAtMs,
                ...(durationMs !== null ? { durationMs } : {}),
              });
            }
            return map;
          }
        }
      }
    } catch {
      // Fall through to small-rollout fallback
    } finally {
      try { db.close(); } catch {}
    }
  }

  if (opts.skipRolloutFallback) return new Map();
  const rolloutPath = opts.rolloutPath || readThreadMeta(tid, opts)?.rolloutPath || '';
  if (!rolloutPath) return new Map();
  return readRolloutTurnTimestampsAsync(rolloutPath, {
    maxBytes: Number(opts.rolloutMaxBytes || ROLLOUT_LIGHTWEIGHT_MAX_BYTES),
  });
}

function consumeRolloutLine(line, map) {
  if (!line || !line.includes('turn_id')) return;
  let obj;
  try {
    obj = JSON.parse(line);
  } catch {
    return;
  }
  const turnId = obj?.payload?.turn_id;
  const ts = obj?.timestamp;
  if (!turnId || !ts) return;
  const iso = toIso(ts);
  if (!iso) return;
  let rec = map.get(turnId);
  if (!rec) {
    rec = { startedAt: '', completedAt: '' };
    map.set(turnId, rec);
  }
  const ptype = obj?.payload?.type;
  if (ptype === 'task_started' || obj.type === 'turn_context') {
    if (!rec.startedAt) rec.startedAt = iso;
  } else if (ptype === 'task_complete' || ptype === 'turn_aborted') {
    rec.completedAt = iso;
  } else if (!rec.startedAt) {
    rec.startedAt = iso;
  }
}

function storeRolloutCache(rolloutPath, mtimeMs, map) {
  if (rolloutTsCache.size >= ROLLOUT_CACHE_MAX) {
    const oldestKey = rolloutTsCache.keys().next().value;
    if (oldestKey) rolloutTsCache.delete(oldestKey);
  }
  rolloutTsCache.set(rolloutPath, { mtimeMs, turnTimestamps: map });
}

/**
 * Non-blocking streaming parser for Codex rollout JSONL timestamps so large
 * (up to 32 MB) rollout files never block the Node.js event loop.
 */
export async function readRolloutTurnTimestampsAsync(rolloutPath, opts = {}) {
  if (!rolloutPath || typeof rolloutPath !== 'string') return new Map();
  const maxBytes = Number(opts?.maxBytes || ROLLOUT_ASYNC_MAX_BYTES);
  let st;
  try {
    st = await fs.promises.stat(rolloutPath);
  } catch {
    return new Map();
  }
  if (!st.isFile() || st.size > maxBytes) return new Map();

  const cached = rolloutTsCache.get(rolloutPath);
  if (cached && cached.mtimeMs === st.mtimeMs) {
    return cached.turnTimestamps;
  }

  const map = new Map();
  let stream = null;
  try {
    stream = fs.createReadStream(rolloutPath, { encoding: 'utf8', highWaterMark: 64 * 1024 });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    for await (const line of rl) {
      consumeRolloutLine(line, map);
    }
    storeRolloutCache(rolloutPath, st.mtimeMs, map);
    return map;
  } catch {
    return map;
  } finally {
    if (stream && !stream.destroyed) {
      try { stream.destroy(); } catch {}
    }
  }
}

/**
 * Optional fallback: extract per-turn timestamps from a Codex rollout JSONL file
 * when RPC turns omit startedAt/completedAt.
 */
export function readRolloutTurnTimestamps(rolloutPath) {
  if (!rolloutPath || typeof rolloutPath !== 'string') return new Map();
  try {
    if (!fs.existsSync(rolloutPath)) return new Map();
    const st = fs.statSync(rolloutPath);
    const cached = rolloutTsCache.get(rolloutPath);
    if (cached && cached.mtimeMs === st.mtimeMs) {
      return cached.turnTimestamps;
    }
    // Avoid blocking event loop synchronously on large rollouts (> 2 MB); warm cache asynchronously
    if (st.size > ROLLOUT_SYNC_MAX_BYTES) {
      if (st.size <= ROLLOUT_ASYNC_MAX_BYTES) {
        readRolloutTurnTimestampsAsync(rolloutPath).catch(() => {});
      }
      return cached?.turnTimestamps || new Map();
    }

    const raw = fs.readFileSync(rolloutPath, 'utf8');
    const map = new Map();
    for (const line of raw.split('\n')) {
      consumeRolloutLine(line, map);
    }

    storeRolloutCache(rolloutPath, st.mtimeMs, map);
    return map;
  } catch {
    return new Map();
  }
}

/**
 * Hybrid fs.watch (debounced 250ms) + lightweight fallback poll watching
 * ~/.codex/state_5.sqlite (+ WAL) for threads created, renamed, archived,
 * updated, or deleted by Desktop Codex App or CLI.
 */
export function createCodexSqliteWatcher(onChange, opts = {}) {
  const intervalMs = Math.max(1000, Number(opts.intervalMs || 2500));
  const debounceMs = Math.max(80, Number(opts.debounceMs || 250));
  const dbPath = opts.dbPath || resolveCodexSqlitePath();
  const dbBase = path.basename(dbPath);
  let stopped = false;
  let lastSig = '';
  let lastCount = -1;
  let lastMaxUpdatedMs = -1;
  let lastTopDigest = '';
  let lastTopMap = new Map(); // id -> sig
  let initialized = false;
  let fsWatcher = null;
  let debounceTimer = null;

  const querySnapshot = () => {
    const db = openReadOnlyDb(dbPath);
    if (!db) return null;
    try {
      if (!tableExists(db, 'threads')) return null;
      const cols = getTableColumns(db, 'threads');
      if (!cols.has('id')) return null;

      const tsExpr = buildNormalizedTsExpr(cols);
      const archivedExpr = cols.has('archived') ? 'COALESCE(archived, 0)' : '0';
      const titleExpr = cols.has('name') && cols.has('title')
        ? "COALESCE(name, title, '')"
        : (cols.has('name') ? "COALESCE(name, '')" : (cols.has('title') ? "COALESCE(title, '')" : "''"));
      const tokExpr = cols.has('tokens_used') ? 'COALESCE(tokens_used, 0)' : '0';

      const agg = db
        .prepare(`SELECT COUNT(*) AS cnt, COALESCE(MAX(${tsExpr}), 0) AS max_ts FROM threads`)
        .get();
      const count = Number(agg?.cnt || 0);
      const maxUpdatedMs = Number(agg?.max_ts || 0);

      const topRows = db
        .prepare(`SELECT id, ${tsExpr} AS ts, ${archivedExpr} AS arch, ${titleExpr} AS lbl, ${tokExpr} AS tok FROM threads ORDER BY ts DESC, id ASC LIMIT 60`)
        .all();
      const topMap = new Map();
      const digestParts = [];
      for (const r of topRows) {
        const id = String(r.id || '').trim();
        if (!id) continue;
        const ts = Number(r.ts || 0);
        const arch = r.arch ? 1 : 0;
        const lbl = String(r.lbl || '').slice(0, 80);
        const tok = Number(r.tok || 0);
        const rowSig = `${ts}:${arch}:${tok}:${lbl}`;
        topMap.set(id, rowSig);
        digestParts.push(`${id}=${rowSig}`);
      }
      const topDigest = digestParts.join('|');

      let changedIds = [];
      if (initialized) {
        const changedSet = new Set();
        for (const [id, rowSig] of topMap.entries()) {
          if (!lastTopMap.has(id) || lastTopMap.get(id) !== rowSig) {
            changedSet.add(id);
          }
        }
        for (const id of lastTopMap.keys()) {
          if (!topMap.has(id)) {
            changedSet.add(id);
          }
        }
        changedIds = [...changedSet].slice(0, 30);
      }

      return { count, maxUpdatedMs, topDigest, topMap, changedIds };
    } catch {
      return null;
    } finally {
      try { db.close(); } catch {}
    }
  };

  const checkNow = () => {
    if (stopped) return;
    const sig = getFileSignature(dbPath);
    if (!sig) return;
    if (initialized && sig === lastSig) return;

    const snap = querySnapshot();
    if (!snap) return;

    lastSig = sig;
    if (!initialized) {
      initialized = true;
      lastCount = snap.count;
      lastMaxUpdatedMs = snap.maxUpdatedMs;
      lastTopDigest = snap.topDigest;
      lastTopMap = snap.topMap;
      return;
    }

    const changed = snap.count !== lastCount
      || snap.maxUpdatedMs !== lastMaxUpdatedMs
      || snap.topDigest !== lastTopDigest;
    lastCount = snap.count;
    lastMaxUpdatedMs = snap.maxUpdatedMs;
    lastTopDigest = snap.topDigest;
    lastTopMap = snap.topMap;

    if (changed && typeof onChange === 'function') {
      // Invalidate local meta cache so subsequent API reads immediately see fresh data
      metaCache.fetchedAt = 0;
      spawnSummaryCache.fetchedAt = 0;
      try {
        onChange(snap.changedIds, {
          totalCount: snap.count,
          maxUpdatedMs: snap.maxUpdatedMs,
        });
      } catch {
        // Ignore callback errors
      }
    }
  };

  const scheduleCheck = () => {
    if (stopped) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      checkNow();
    }, debounceMs);
    if (typeof debounceTimer.unref === 'function') {
      debounceTimer.unref();
    }
  };

  const startFsWatch = () => {
    if (stopped || fsWatcher || opts.useFsWatch === false) return;
    const watchDir = path.dirname(dbPath);
    try {
      if (!fs.existsSync(watchDir)) return;
      fsWatcher = fs.watch(watchDir, { persistent: false }, (_eventType, filename) => {
        if (stopped) return;
        const name = String(filename || '');
        if (!name || name === dbBase || name.startsWith(`${dbBase}-`) || /^state_\d+\.sqlite/.test(name)) {
          scheduleCheck();
        }
      });
      fsWatcher.on('error', () => {
        try { fsWatcher?.close(); } catch {}
        fsWatcher = null;
      });
    } catch {
      fsWatcher = null;
    }
  };

  // Establish initial baseline immediately (silent, does not emit change)
  checkNow();
  startFsWatch();

  const timer = setInterval(() => {
    if (!fsWatcher && !stopped) startFsWatch();
    checkNow();
  }, intervalMs);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return {
    stop() {
      stopped = true;
      clearInterval(timer);
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      if (fsWatcher) {
        try { fsWatcher.close(); } catch {}
        fsWatcher = null;
      }
    },
    checkNow,
    dbPath,
  };
}
