import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const META_CACHE_TTL_MS = 1500;
const ROLLOUT_CACHE_MAX = 40;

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
    return new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return null;
  }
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
  if (!db) return new Map();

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
      });
    }

    metaCache = { dbPath, sig, fetchedAt: now, map };
    return map;
  } catch {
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
  if (!db) return { byParentCount: new Map(), byChildParent: new Map(), byParentChildren: new Map() };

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
      ? `ORDER BY COALESCE(${threadCols.has('updated_at_ms') ? 't.updated_at_ms' : '0'}, ${threadCols.has('updated_at') ? 't.updated_at * 1000' : '0'}, 0) DESC`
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
      ? `ORDER BY COALESCE(${threadCols.has('updated_at_ms') ? 't.updated_at_ms' : '0'}, ${threadCols.has('updated_at') ? 't.updated_at * 1000' : '0'}, 0) DESC`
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

/**
 * Optional fallback: extract per-turn timestamps from a Codex rollout JSONL file
 * when RPC turns omit startedAt/completedAt.
 */
export function readRolloutTurnTimestamps(rolloutPath) {
  if (!rolloutPath || typeof rolloutPath !== 'string') return new Map();
  try {
    if (!fs.existsSync(rolloutPath)) return new Map();
    const st = fs.statSync(rolloutPath);
    // Avoid parsing giant rollout files synchronously on hot paths (> 12 MB)
    if (st.size > 12 * 1024 * 1024) return new Map();
    const cached = rolloutTsCache.get(rolloutPath);
    if (cached && cached.mtimeMs === st.mtimeMs) {
      return cached.turnTimestamps;
    }

    const raw = fs.readFileSync(rolloutPath, 'utf8');
    const map = new Map();
    for (const line of raw.split('\n')) {
      if (!line || !line.includes('turn_id')) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      const turnId = obj?.payload?.turn_id;
      const ts = obj?.timestamp;
      if (!turnId || !ts) continue;
      const iso = toIso(ts);
      if (!iso) continue;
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

    if (rolloutTsCache.size >= ROLLOUT_CACHE_MAX) {
      const oldestKey = rolloutTsCache.keys().next().value;
      if (oldestKey) rolloutTsCache.delete(oldestKey);
    }
    rolloutTsCache.set(rolloutPath, { mtimeMs: st.mtimeMs, turnTimestamps: map });
    return map;
  } catch {
    return new Map();
  }
}

/**
 * Lightweight 3s read-only poll watching ~/.codex/state_5.sqlite (+ WAL) for
 * threads created or updated by Desktop Codex App or CLI.
 */
export function createCodexSqliteWatcher(onChange, opts = {}) {
  const intervalMs = Math.max(1000, Number(opts.intervalMs || 3000));
  const dbPath = opts.dbPath || resolveCodexSqlitePath();
  let stopped = false;
  let lastSig = '';
  let lastCount = -1;
  let lastMaxUpdatedMs = -1;
  let initialized = false;

  const querySnapshot = () => {
    const db = openReadOnlyDb(dbPath);
    if (!db) return null;
    try {
      if (!tableExists(db, 'threads')) return null;
      const cols = getTableColumns(db, 'threads');
      if (!cols.has('id')) return null;

      const tsExpr = cols.has('updated_at_ms') && cols.has('updated_at')
        ? 'COALESCE(updated_at_ms, updated_at * 1000, 0)'
        : (cols.has('updated_at_ms')
            ? 'COALESCE(updated_at_ms, 0)'
            : (cols.has('updated_at') ? 'COALESCE(updated_at * 1000, 0)' : '0'));

      const agg = db
        .prepare(`SELECT COUNT(*) AS cnt, COALESCE(MAX(${tsExpr}), 0) AS max_ts FROM threads`)
        .get();
      const count = Number(agg?.cnt || 0);
      const maxUpdatedMs = Number(agg?.max_ts || 0);

      let changedIds = [];
      if (initialized && (maxUpdatedMs > lastMaxUpdatedMs || count !== lastCount)) {
        const sinceMs = Math.max(0, lastMaxUpdatedMs);
        const rows = db
          .prepare(`SELECT id FROM threads WHERE ${tsExpr} > ? ORDER BY ${tsExpr} DESC LIMIT 30`)
          .all(sinceMs);
        changedIds = rows.map((r) => String(r.id || '')).filter(Boolean);
      }

      return { count, maxUpdatedMs, changedIds };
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
      return;
    }

    const changed = snap.count !== lastCount || snap.maxUpdatedMs !== lastMaxUpdatedMs;
    lastCount = snap.count;
    lastMaxUpdatedMs = snap.maxUpdatedMs;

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

  // Establish initial baseline immediately (silent, does not emit change)
  checkNow();

  const timer = setInterval(checkNow, intervalMs);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
    checkNow,
    dbPath,
  };
}
