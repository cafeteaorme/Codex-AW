import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const DEFAULT_CONFIG_DIR = process.env.CODEX_LAN_CONFIG_DIR
  ? path.resolve(process.env.CODEX_LAN_CONFIG_DIR)
  : path.join(os.homedir(), '.config', 'codex-lan');

const MAX_BODY_CHARS = 240_000;
const MARK_OPEN = '\uE000';
const MARK_CLOSE = '\uE001';

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function renderFtsSnippet(raw) {
  if (!raw) return '';
  return escapeHtml(raw)
    .replaceAll(MARK_OPEN, '<mark>')
    .replaceAll(MARK_CLOSE, '</mark>');
}

function normalizeTimestampMs(val) {
  if (typeof val === 'number' && Number.isFinite(val)) {
    // Codex timestamps can be unix seconds (~1.7e9) or milliseconds (~1.7e12)
    return val > 0 && val < 1e11 ? Math.round(val * 1000) : Math.round(val);
  }
  if (typeof val === 'string' && val.trim()) {
    const num = Number(val);
    if (Number.isFinite(num) && num > 0) {
      return num < 1e11 ? Math.round(num * 1000) : Math.round(num);
    }
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function extractUserInputText(content) {
  if (!Array.isArray(content)) return typeof content === 'string' ? content : '';
  const parts = [];
  for (const part of content) {
    if (!part) continue;
    if (typeof part === 'string') {
      parts.push(part);
    } else if (part.type === 'text' && typeof part.text === 'string') {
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

function extractItemText(item) {
  if (!item || typeof item !== 'object') return '';
  const t = item.type || item.kind || '';
  if (t === 'userMessage' || t === 'user_message' || t === 'user') {
    return extractUserInputText(item.content ?? item.text ?? '');
  }
  if (t === 'agentMessage' || t === 'agent_message' || t === 'assistant' || t === 'assistantMessage') {
    if (typeof item.text === 'string') return item.text;
    if (Array.isArray(item.content)) return extractUserInputText(item.content);
    return '';
  }
  if (t === 'plan') {
    return typeof item.text === 'string' ? item.text : '';
  }
  if (t === 'reasoning') {
    const summary = Array.isArray(item.summary) ? item.summary.join('\n') : (typeof item.summary === 'string' ? item.summary : '');
    const content = Array.isArray(item.content) ? item.content.join('\n') : (typeof item.content === 'string' ? item.content : '');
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
    return changes.map((c) => `${c.path || ''} ${typeof c.diff === 'string' ? c.diff.slice(0, 800) : ''}`).join('\n');
  }
  if (t === 'mcpToolCall' || t === 'mcp_tool_call' || t === 'dynamicToolCall' || t === 'dynamic_tool_call') {
    return [item.server, item.tool, typeof item.result === 'string' ? item.result.slice(0, 800) : ''].filter(Boolean).join(' ');
  }
  if (t === 'webSearch' || t === 'web_search') {
    return String(item.query || '');
  }
  if (typeof item.text === 'string') return item.text;
  return '';
}

export function extractThreadSearchText(thread) {
  if (!thread || typeof thread !== 'object') return '';
  const chunks = [];
  if (typeof thread.preview === 'string' && thread.preview.trim()) {
    chunks.push(thread.preview.trim());
  }
  const turns = Array.isArray(thread.turns) ? thread.turns : [];
  for (const turn of turns) {
    const items = Array.isArray(turn?.items) ? turn.items : [];
    for (const item of items) {
      const txt = extractItemText(item).trim();
      if (txt) chunks.push(txt);
    }
  }
  if (turns.length === 0 && Array.isArray(thread.items)) {
    for (const item of thread.items) {
      const txt = extractItemText(item).trim();
      if (txt) chunks.push(txt);
    }
  }
  const joined = chunks.join('\n').trim();
  return joined.length > MAX_BODY_CHARS ? joined.slice(0, MAX_BODY_CHARS) : joined;
}

function buildFallbackSnippet(text, query, maxLen = 140) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const tokens = String(query || '')
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/"/g, '').trim())
    .filter(Boolean);
  const lower = clean.toLowerCase();
  let hitIdx = -1;
  let hitLen = 0;
  for (const tok of tokens) {
    const idx = lower.indexOf(tok.toLowerCase());
    if (idx >= 0 && (hitIdx < 0 || idx < hitIdx)) {
      hitIdx = idx;
      hitLen = tok.length;
    }
  }
  if (hitIdx < 0) {
    const plain = clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
    return escapeHtml(plain);
  }
  const before = 40;
  const start = Math.max(0, hitIdx - before);
  const end = Math.min(clean.length, start + maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < clean.length ? '…' : '';
  const slice = clean.slice(start, end);
  const relHit = hitIdx - start;
  if (relHit >= 0 && hitLen > 0 && relHit + hitLen <= slice.length) {
    const marked = `${escapeHtml(slice.slice(0, relHit))}<mark>${escapeHtml(slice.slice(relHit, relHit + hitLen))}</mark>${escapeHtml(slice.slice(relHit + hitLen))}`;
    return `${prefix}${marked}${suffix}`;
  }
  return `${prefix}${escapeHtml(slice)}${suffix}`;
}

function sanitizeFtsTrigramQuery(rawQuery) {
  const tokens = String(rawQuery || '')
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/"/g, '').trim())
    .filter(Boolean)
    .slice(0, 16);
  if (tokens.length === 0) return { ftsQuery: '', tokens: [], canUseTrigram: false };
  const canUseTrigram = tokens.every((t) => [...t].length >= 3);
  const ftsQuery = tokens.map((t) => `"${t}"`).join(' ');
  return { ftsQuery, tokens, canUseTrigram };
}

export class SearchIndex {
  constructor(dbPath = path.join(DEFAULT_CONFIG_DIR, 'search.db')) {
    this.dbPath = path.resolve(dbPath);
    this.db = null;
    this._stmts = null;
    this._savepointSeq = 0;
    this._init();
  }

  _withTx(fn) {
    const sp = `sp_si_${++this._savepointSeq}`;
    this.db.exec(`SAVEPOINT ${sp}`);
    try {
      const result = fn();
      this.db.exec(`RELEASE SAVEPOINT ${sp}`);
      return result;
    } catch (err) {
      try {
        this.db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
        this.db.exec(`RELEASE SAVEPOINT ${sp}`);
      } catch {}
      throw err;
    }
  }

  _init() {
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA temp_store = MEMORY;

      CREATE TABLE IF NOT EXISTS threads_meta (
        thread_id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        cwd TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL DEFAULT 0,
        full_indexed_at INTEGER NOT NULL DEFAULT 0,
        content_hash TEXT NOT NULL DEFAULT '',
        archived INTEGER NOT NULL DEFAULT 0,
        partial INTEGER NOT NULL DEFAULT 1
      );

      CREATE INDEX IF NOT EXISTS idx_threads_meta_updated ON threads_meta(updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_threads_meta_cwd ON threads_meta(cwd);
    `);

    // Safe schema migration for existing search.db files without `partial` or `full_indexed_at` columns
    try {
      const cols = new Set(this.db.prepare('PRAGMA table_info(threads_meta)').all().map((c) => String(c?.name || '')));
      if (!cols.has('partial')) {
        this.db.exec('ALTER TABLE threads_meta ADD COLUMN partial INTEGER NOT NULL DEFAULT 1');
      }
      if (!cols.has('full_indexed_at')) {
        this.db.exec('ALTER TABLE threads_meta ADD COLUMN full_indexed_at INTEGER DEFAULT 0');
        this.db.exec('UPDATE threads_meta SET full_indexed_at = updated_at WHERE partial = 0 AND (full_indexed_at IS NULL OR full_indexed_at = 0)');
      }
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_threads_meta_partial ON threads_meta(partial, updated_at DESC)');
    } catch {}

    // Ensure external-content FTS5 table (O(log N) rowid updates/deletes; auto-migrate legacy table)
    const ftsRow = this.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'threads_fts'")
      .get();
    const ftsSql = String(ftsRow?.sql || '');
    const needsExternalFtsMigration = !ftsSql || !ftsSql.includes("content='threads_meta'");
    if (needsExternalFtsMigration) {
      this._withTx(() => {
        this.db.exec(`
          DROP TABLE IF EXISTS threads_fts;
          CREATE VIRTUAL TABLE threads_fts USING fts5(
            title,
            cwd,
            body,
            content='threads_meta',
            content_rowid='rowid',
            tokenize='trigram'
          );
          INSERT INTO threads_fts(threads_fts) VALUES('rebuild');
        `);
      });
    }

    this._stmts = {
      getMeta: this.db.prepare(
        'SELECT rowid, thread_id, title, cwd, body, updated_at, full_indexed_at, content_hash, archived, partial FROM threads_meta WHERE thread_id = ?',
      ),
      insertMeta: this.db.prepare(`
        INSERT INTO threads_meta (thread_id, title, cwd, body, updated_at, full_indexed_at, content_hash, archived, partial)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),
      updateMetaByRowid: this.db.prepare(`
        UPDATE threads_meta
        SET title = ?, cwd = ?, body = ?, updated_at = ?, full_indexed_at = ?, content_hash = ?, archived = ?, partial = ?
        WHERE rowid = ?
      `),
      deleteFtsRow: this.db.prepare(
        "INSERT INTO threads_fts(threads_fts, rowid, title, cwd, body) VALUES('delete', ?, ?, ?, ?)",
      ),
      insertFtsRow: this.db.prepare(
        'INSERT INTO threads_fts(rowid, title, cwd, body) VALUES (?, ?, ?, ?)',
      ),
      deleteMetaByRowid: this.db.prepare('DELETE FROM threads_meta WHERE rowid = ?'),
      countMeta: this.db.prepare('SELECT COUNT(*) AS cnt, SUM(CASE WHEN partial = 1 THEN 1 ELSE 0 END) AS partialCnt FROM threads_meta'),
      listPartial: this.db.prepare('SELECT thread_id AS threadId FROM threads_meta WHERE partial = 1 ORDER BY updated_at DESC LIMIT ?'),
      searchFts: this.db.prepare(`
        SELECT
          m.thread_id AS threadId,
          m.title AS title,
          m.cwd AS cwd,
          m.updated_at AS updatedAt,
          m.archived AS archived,
          snippet(threads_fts, 2, '${MARK_OPEN}', '${MARK_CLOSE}', '…', 64) AS bodySnippet,
          snippet(threads_fts, 0, '${MARK_OPEN}', '${MARK_CLOSE}', '…', 32) AS titleSnippet,
          bm25(threads_fts, 5.0, 2.0, 1.0) AS rankScore
        FROM threads_fts
        JOIN threads_meta m ON m.rowid = threads_fts.rowid
        WHERE threads_fts MATCH ?
          AND (? = 1 OR m.archived = 0)
          AND (? = '' OR m.cwd = ?)
        ORDER BY rankScore ASC, m.updated_at DESC
        LIMIT ?
      `),
    };
  }

  indexThread(entry) {
    if (!this.db || !entry || !entry.threadId) return false;
    const threadId = String(entry.threadId);

    return this._withTx(() => {
      const prev = this._stmts.getMeta.get(threadId);

      const title = String(entry.title ?? prev?.title ?? '').trim();
      const cwd = String(entry.cwd ?? prev?.cwd ?? '').trim();
      const incomingBody = typeof entry.body === 'string' ? entry.body.trim() : '';
      let body = incomingBody;
      if (entry.partial) {
        // Never overwrite an already-indexed rich body with a short preview from thread/list
        const prevBody = prev?.body || '';
        body = prevBody.length >= incomingBody.length ? prevBody : incomingBody;
      } else if (!incomingBody && prev?.body) {
        body = prev.body;
      }
      if (body.length > MAX_BODY_CHARS) body = body.slice(0, MAX_BODY_CHARS);

      const incomingTs = normalizeTimestampMs(entry.updatedAt);
      const updatedAt = Math.max(incomingTs, Number(prev?.updated_at || 0)) || Date.now();
      const archived = typeof entry.archived === 'boolean'
        ? (entry.archived ? 1 : 0)
        : Number(prev?.archived || 0);

      const nextPartial = entry.partial ? (prev ? Number(prev.partial ?? 1) : 1) : 0;
      // CRITICAL: Never advance full_indexed_at on partial updates so Desktop Codex turns are never skipped
      const prevFullIndexedAt = Number(prev?.full_indexed_at || 0);
      const nextFullIndexedAt = entry.partial
        ? prevFullIndexedAt
        : Math.max(updatedAt, prevFullIndexedAt);

      const hash = crypto
        .createHash('sha1')
        .update(`${title}\0${cwd}\0${body}\0${archived}`)
        .digest('hex');

      if (
        prev
        && prev.content_hash === hash
        && Number(prev.updated_at) === updatedAt
        && prevFullIndexedAt === nextFullIndexedAt
        && Number(prev.partial ?? 1) === nextPartial
      ) {
        return false;
      }

      if (prev) {
        this._stmts.deleteFtsRow.run(prev.rowid, prev.title, prev.cwd, prev.body);
        this._stmts.updateMetaByRowid.run(
          title,
          cwd,
          body,
          updatedAt,
          nextFullIndexedAt,
          hash,
          archived,
          nextPartial,
          prev.rowid,
        );
        this._stmts.insertFtsRow.run(prev.rowid, title, cwd, body);
      } else {
        const info = this._stmts.insertMeta.run(
          threadId,
          title,
          cwd,
          body,
          updatedAt,
          nextFullIndexedAt,
          hash,
          archived,
          nextPartial,
        );
        this._stmts.insertFtsRow.run(info.lastInsertRowid, title, cwd, body);
      }
      return true;
    });
  }

  getPartialThreadIds(limit = 25) {
    if (!this.db) return [];
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 25));
    try {
      return this._stmts.listPartial.all(safeLimit).map((r) => String(r.threadId || '')).filter(Boolean);
    } catch {
      return [];
    }
  }

  getNeedsBackfillIds(candidates = [], limit = 25) {
    if (!this.db || !Array.isArray(candidates) || candidates.length === 0) return [];
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 25));
    const needed = [];
    const seen = new Set();
    for (const cand of candidates) {
      if (needed.length >= safeLimit) break;
      const threadId = typeof cand === 'string' ? cand.trim() : String(cand?.threadId || cand?.id || '').trim();
      if (!threadId || seen.has(threadId)) continue;
      seen.add(threadId);
      const prev = this._stmts.getMeta.get(threadId);
      if (!prev || Number(prev.partial ?? 1) === 1) {
        needed.push(threadId);
        continue;
      }
      const candUpdatedMs = typeof cand === 'object' ? normalizeTimestampMs(cand.updatedAt || cand.updatedAtMs) : 0;
      const fullIndexedAt = Number(prev.full_indexed_at || 0);
      if (candUpdatedMs > 0 && candUpdatedMs > fullIndexedAt + 2000) {
        needed.push(threadId);
      }
    }
    return needed;
  }

  indexThreadsBatch(entries = []) {
    if (!this.db || !Array.isArray(entries) || entries.length === 0) return 0;
    return this._withTx(() => {
      let updated = 0;
      for (const entry of entries) {
        if (this.indexThread(entry)) updated += 1;
      }
      return updated;
    });
  }

  removeThread(threadId) {
    if (!this.db || !threadId) return;
    const id = String(threadId);
    this._withTx(() => {
      const prev = this._stmts.getMeta.get(id);
      if (!prev) return;
      this._stmts.deleteFtsRow.run(prev.rowid, prev.title, prev.cwd, prev.body);
      this._stmts.deleteMetaByRowid.run(prev.rowid);
    });
  }

  search(query, { limit = 30, cwd = '', includeArchived = false } = {}) {
    if (!this.db) return [];
    const q = String(query || '').trim();
    if (!q) return [];
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 30));
    const archFlag = includeArchived ? 1 : 0;
    const cwdFilter = String(cwd || '').trim();

    const { ftsQuery, tokens, canUseTrigram } = sanitizeFtsTrigramQuery(q);
    const results = [];
    const seen = new Set();
    let ftsSucceeded = false;

    if (canUseTrigram && ftsQuery) {
      try {
        const rows = this._stmts.searchFts.all(ftsQuery, archFlag, cwdFilter, cwdFilter, safeLimit);
        ftsSucceeded = true;
        for (const r of rows) {
          seen.add(r.threadId);
          const bodySnip = renderFtsSnippet(String(r.bodySnippet || '').trim());
          const titleSnip = renderFtsSnippet(String(r.titleSnippet || '').trim());
          const snippet = bodySnip.includes('<mark>')
            ? bodySnip
            : (titleSnip.includes('<mark>') ? titleSnip : (bodySnip || titleSnip || escapeHtml(r.title)));
          results.push({
            threadId: r.threadId,
            title: r.title || '(未命名会话)',
            cwd: r.cwd || '',
            snippet,
            updatedAt: Number(r.updatedAt) ? new Date(Number(r.updatedAt)).toISOString() : '',
            archived: Boolean(r.archived),
            score: Number(r.rankScore || 0),
          });
        }
      } catch {
        // Fall through to LIKE fallback on malformed FTS syntax
      }
    }

    // Fallback for short CJK/ASCII queries (<3 chars) or when FTS failed; skip redundant LIKE scan when trigram FTS succeeded
    if (!(canUseTrigram && ftsSucceeded) && results.length < safeLimit && tokens.length > 0) {
      const orderedTokens = [...tokens]
        .sort((a, b) => [...b].length - [...a].length)
        .slice(0, 8);
      const tokenClauses = [];
      const params = [archFlag, cwdFilter, cwdFilter];
      for (const tok of orderedTokens) {
        const escaped = tok.toLowerCase().replace(/[\\%_]/g, (ch) => `\\${ch}`);
        const pat = `%${escaped}%`;
        tokenClauses.push("(lower(title) LIKE ? ESCAPE '\\' OR lower(cwd) LIKE ? ESCAPE '\\' OR lower(body) LIKE ? ESCAPE '\\')");
        params.push(pat, pat, pat);
      }
      params.push(safeLimit * 3);

      const likeSql = `
        SELECT
          thread_id AS threadId,
          title,
          cwd,
          body,
          updated_at AS updatedAt,
          archived
        FROM threads_meta
        WHERE (? = 1 OR archived = 0)
          AND (? = '' OR cwd = ?)
          AND ${tokenClauses.join(' AND ')}
        ORDER BY updated_at DESC
        LIMIT ?
      `;
      const candidates = this.db.prepare(likeSql).all(...params);
      for (const row of candidates) {
        if (seen.has(row.threadId)) continue;
        const haystack = `${row.title}\n${row.cwd}\n${row.body}`.toLowerCase();
        if (!tokens.every((t) => haystack.includes(t.toLowerCase()))) continue;
        seen.add(row.threadId);
        const bodyMatch = row.body && tokens.some((t) => row.body.toLowerCase().includes(t.toLowerCase()));
        const snippet = bodyMatch
          ? buildFallbackSnippet(row.body, q)
          : buildFallbackSnippet(row.title || row.cwd, q);
        results.push({
          threadId: row.threadId,
          title: row.title || '(未命名会话)',
          cwd: row.cwd || '',
          snippet,
          updatedAt: Number(row.updatedAt) ? new Date(Number(row.updatedAt)).toISOString() : '',
          archived: Boolean(row.archived),
          score: 0,
        });
        if (results.length >= safeLimit) break;
      }
    }

    return results;
  }

  getStats() {
    if (!this.db) return { totalThreads: 0, fullIndexedThreads: 0, partialThreads: 0, dbPath: this.dbPath };
    const row = this._stmts.countMeta.get();
    const totalThreads = Number(row?.cnt || 0);
    const partialThreads = Number(row?.partialCnt || 0);
    return {
      totalThreads,
      fullIndexedThreads: Math.max(0, totalThreads - partialThreads),
      partialThreads,
      dbPath: this.dbPath,
    };
  }

  close() {
    if (this.db) {
      try { this.db.close(); } catch {}
      this.db = null;
    }
  }
}
