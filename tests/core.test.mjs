import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';

// Isolate all config & shared workbench state in temporary directories BEFORE importing modules
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-lan-test-'));
const TEST_CONFIG_DIR = path.join(TMP_ROOT, 'codex-lan-cfg');
const TEST_SHARED_DIR = path.join(TMP_ROOT, 'aw-shared');
process.env.CODEX_LAN_CONFIG_DIR = TEST_CONFIG_DIR;
process.env.AW_SHARED_CONFIG_DIR = TEST_SHARED_DIR;

const configMod = await import('../server/config.mjs');
const notifyMod = await import('../server/notify.mjs');
const searchMod = await import('../server/search-index.mjs');
const gitMod = await import('../server/git-inspector.mjs');
const universalPath = new URL('../universal-templates/workbench-bridge.mjs', import.meta.url);
const universalWorkbenchMod = fs.existsSync(universalPath)
  ? await import('../universal-templates/workbench-bridge.mjs')
  : await import('../server/workbench-bridge.mjs');
const btwMod = await import('../server/btw-manager.mjs');
const bridgeMod = await import('../server/codex-bridge.mjs');

test.after(() => {
  try {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  } catch {}
});

// ============================================================
// 1. notify.mjs — Bark URL normalization & SSRF host blocking
// ============================================================
test('notify.mjs: preserves self-hosted subpath Bark URLs and normalizes standard api.day.app URLs', () => {
  const selfHosted = notifyMod.normalizeBarkEndpoint('https://nas.example.com/bark/MY_DEVICE_KEY?sound=minuet');
  assert.ok(selfHosted);
  assert.equal(selfHosted.endpoint, 'https://nas.example.com/bark/MY_DEVICE_KEY');
  assert.equal(selfHosted.extraParams.sound, 'minuet');

  const deeperSubpath = notifyMod.normalizeBarkEndpoint('https://home.example.com/services/bark/KEY123');
  assert.ok(deeperSubpath);
  assert.equal(deeperSubpath.endpoint, 'https://home.example.com/services/bark/KEY123');

  const standardKeyOnly = notifyMod.normalizeBarkEndpoint('https://api.day.app/ABC_KEY_999');
  assert.ok(standardKeyOnly);
  assert.equal(standardKeyOnly.endpoint, 'https://api.day.app/ABC_KEY_999');
  assert.equal(standardKeyOnly.deviceKey, 'ABC_KEY_999');

  const standardWithPlaceholders = notifyMod.normalizeBarkEndpoint('https://api.day.app/ABC_KEY_999/title/body?group=example');
  assert.ok(standardWithPlaceholders);
  assert.equal(standardWithPlaceholders.endpoint, 'https://api.day.app/ABC_KEY_999');
  assert.equal(standardWithPlaceholders.deviceKey, 'ABC_KEY_999');
  assert.equal(standardWithPlaceholders.extraParams.group, undefined);

  const pushApi = notifyMod.normalizeBarkEndpoint('https://api.day.app/push?device_key=DK1');
  assert.ok(pushApi);
  assert.equal(pushApi.endpoint, 'https://api.day.app/push');
  assert.equal(pushApi.isPushApi, true);
  assert.equal(pushApi.deviceKey, 'DK1');

  // Malformed percent encoding must not throw
  const malformed = notifyMod.normalizeBarkEndpoint('https://api.day.app/KEY%ZZ/title');
  assert.ok(malformed);
});

test('notify.mjs: blocks link-local cloud metadata IP 169.254.169.254 in testBark', async () => {
  assert.equal(notifyMod.isBlockedBarkHost('169.254.169.254'), true);
  assert.equal(notifyMod.isBlockedBarkHost('::ffff:169.254.169.254'), true);
  assert.equal(notifyMod.isBlockedBarkHost('fe80::1'), true);
  assert.equal(notifyMod.isBlockedBarkHost('api.day.app'), false);

  await assert.rejects(
    () => notifyMod.testBark('http://169.254.169.254/latest/meta-data'),
    (err) => err?.status === 400,
  );
});

// ============================================================
// 2. search-index.mjs — full_indexed_at, HTML escaping, TX & FTS5
// ============================================================
test('search-index.mjs: partial:true never suppresses Desktop turn backfill via full_indexed_at', () => {
  const dbPath = path.join(TMP_ROOT, 'search-backfill.db');
  const idx = new searchMod.SearchIndex(dbPath);
  try {
    const t0 = 1_700_000_000_000;
    // Full index at t0
    idx.indexThread({
      threadId: 'th-desktop-1',
      title: 'Initial Title',
      cwd: '/tmp/proj',
      body: 'Initial full conversation body alpha',
      updatedAt: t0,
      archived: false,
      partial: false,
    });

    // Not needed at t0
    assert.deepEqual(
      idx.getNeedsBackfillIds([{ threadId: 'th-desktop-1', updatedAt: t0 + 500 }], 10),
      [],
    );

    // Desktop Codex adds a new turn at t1; thread/list arrives first and writes partial:true with t1
    const t1 = t0 + 10_000;
    idx.indexThread({
      threadId: 'th-desktop-1',
      title: 'Initial Title',
      cwd: '/tmp/proj',
      body: 'short preview',
      updatedAt: t1,
      archived: false,
      partial: true,
    });

    // Even though updated_at moved to t1, full_indexed_at stayed at t0 -> MUST need backfill!
    assert.deepEqual(
      idx.getNeedsBackfillIds([{ threadId: 'th-desktop-1', updatedAt: t1 }], 10),
      ['th-desktop-1'],
    );

    // Once fully indexed at t1, no longer needs backfill
    idx.indexThread({
      threadId: 'th-desktop-1',
      title: 'Initial Title',
      cwd: '/tmp/proj',
      body: 'Initial full conversation body alpha + new desktop turn beta',
      updatedAt: t1,
      archived: false,
      partial: false,
    });
    assert.deepEqual(
      idx.getNeedsBackfillIds([{ threadId: 'th-desktop-1', updatedAt: t1 }], 10),
      [],
    );
  } finally {
    idx.close();
  }
});

test('search-index.mjs: escapes raw HTML in snippets and supports transactional update & delete', () => {
  const dbPath = path.join(TMP_ROOT, 'search-html.db');
  const idx = new searchMod.SearchIndex(dbPath);
  try {
    idx.indexThread({
      threadId: 'th-xss',
      title: 'Check <img src=x onerror=alert(1)> safety',
      cwd: '/tmp/xss',
      body: 'Payload <script>alert("boom")</script> contains needleword and xy token',
      updatedAt: Date.now(),
      archived: false,
      partial: false,
    });

    // Trigram FTS5 search (>= 3 chars)
    const ftsHits = idx.search('needleword');
    assert.equal(ftsHits.length, 1);
    assert.equal(ftsHits[0].threadId, 'th-xss');
    assert.ok(ftsHits[0].snippet.includes('<mark>needleword</mark>'));
    assert.ok(!ftsHits[0].snippet.includes('<script>'), 'raw <script> must be escaped in FTS5 snippet');
    assert.ok(ftsHits[0].snippet.includes('&lt;script&gt;'));

    // Short LIKE fallback (< 3 chars) with multi-token AND
    const likeHits = idx.search('xy script');
    assert.equal(likeHits.length, 1);
    assert.ok(!likeHits[0].snippet.includes('<script>'), 'raw <script> must be escaped in fallback snippet');
    assert.ok(likeHits[0].snippet.includes('<mark>'));

    // Update content transactionally
    idx.indexThread({
      threadId: 'th-xss',
      title: 'Updated title',
      cwd: '/tmp/xss',
      body: 'Completely replaced body omegaToken',
      updatedAt: Date.now() + 5000,
      archived: false,
      partial: false,
    });
    assert.equal(idx.search('needleword').length, 0);
    assert.equal(idx.search('omegaToken').length, 1);

    // Delete transactionally
    idx.removeThread('th-xss');
    assert.equal(idx.search('omegaToken').length, 0);
    assert.equal(idx.getStats().totalThreads, 0);
  } finally {
    idx.close();
  }
});

// ============================================================
// 3. git-inspector.mjs — LC_ALL=C, no double counting, symlink safety
// ============================================================
test('git-inspector.mjs: parses under LC_ALL=C, avoids double-counting staged+unstaged, and guards symlinks', async () => {
  const repoDir = path.join(TMP_ROOT, 'git-repo');
  const subDir = path.join(repoDir, 'sub');
  fs.mkdirSync(subDir, { recursive: true });

  const gitExec = (args) => execFileSync('git', args, {
    cwd: repoDir,
    env: {
      ...process.env,
      LC_ALL: 'C',
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
    stdio: 'pipe',
  });

  gitExec(['init']);
  const fileA = path.join(subDir, 'app.txt');
  fs.writeFileSync(fileA, 'line1\nline2\nline3\n', 'utf8');
  gitExec(['add', '.']);
  gitExec(['commit', '-m', 'init']);

  // Modify line2, stage it, then modify line2 again (total net diff vs HEAD is 1 added, 1 removed — NOT 2/2!)
  fs.writeFileSync(fileA, 'line1\nline2-staged\nline3\n', 'utf8');
  gitExec(['add', 'sub/app.txt']);
  fs.writeFileSync(fileA, 'line1\nline2-final\nline3\n', 'utf8');

  // Create an untracked symlink pointing outside the repo
  const outsideFile = path.join(TMP_ROOT, 'outside-secret.txt');
  fs.writeFileSync(outsideFile, 'SECRET_LINE_1\nSECRET_LINE_2\n', 'utf8');
  fs.symlinkSync(outsideFile, path.join(repoDir, 'evil-link.txt'));

  const status = await gitMod.getGitStatus(repoDir);
  assert.equal(status.ok, true);
  assert.equal(status.isGitRepo, true);
  assert.equal(status.clean, false);

  const appEntry = status.files.find((f) => f.path === 'sub/app.txt');
  assert.ok(appEntry);
  assert.equal(appEntry.staged, true);
  assert.equal(appEntry.unstaged, true);
  assert.equal(appEntry.added, 1, 'must not double-count staged + unstaged edits');
  assert.equal(appEntry.removed, 1, 'must not double-count staged + unstaged edits');

  // Symlink outside repo must have 0 counted lines and empty untracked diff preview
  const linkEntry = status.files.find((f) => f.path === 'evil-link.txt');
  if (linkEntry) {
    assert.equal(linkEntry.added, 0);
  }
  const linkDiff = await gitMod.getGitDiff(repoDir, 'evil-link.txt');
  assert.equal(linkDiff.diff, '');

  // Subdirectory relative path and absolute path both resolve cleanly in getGitDiff
  const subDiff = await gitMod.getGitDiff(subDir, 'app.txt');
  assert.equal(subDiff.ok, true);
  assert.equal(subDiff.file, 'sub/app.txt');
  assert.ok(subDiff.diff.includes('+line2-final'));

  const absDiff = await gitMod.getGitDiff(repoDir, fileA);
  assert.equal(absDiff.ok, true);
  assert.equal(absDiff.file, 'sub/app.txt');
  assert.ok(absDiff.diff.includes('+line2-final'));
});

// ============================================================
// 4. universal-templates/workbench-bridge.mjs — ALL 12 exports + handoff round-trip
// ============================================================
test('universal-templates/workbench-bridge.mjs: exports all 12 functions, obsidian default, and handoff round-trip', () => {
  const requiredExports = [
    'loadSharedWorkbenchConfig',
    'saveSharedWorkbenchConfig',
    'readSharedSyncFields',
    'writeSharedPinnedWorkspaces',
    'writeSharedBarkConfig',
    'pruneExpiredHandoffs',
    'writeHandoffRecord',
    'readHandoffRecord',
    'addPromptTemplate',
    'deletePromptTemplate',
    'listLocalSkills',
    'getWorkbenchState',
  ];
  for (const name of requiredExports) {
    assert.equal(typeof universalWorkbenchMod[name], 'function', `missing export: ${name}`);
  }

  const defaultCfg = universalWorkbenchMod.loadSharedWorkbenchConfig();
  assert.equal(defaultCfg.uiPrefs.palette, 'obsidian');

  // Empty promptTemplates must NOT resurrect defaults
  universalWorkbenchMod.saveSharedWorkbenchConfig({ promptTemplates: [] });
  const afterEmpty = universalWorkbenchMod.loadSharedWorkbenchConfig();
  assert.deepEqual(afterEmpty.promptTemplates, []);

  // Shared sync fields round-trip
  universalWorkbenchMod.writeSharedPinnedWorkspaces([{ name: 'Proj', path: '/tmp/proj' }], '2026-01-01T00:00:00.000Z');
  universalWorkbenchMod.writeSharedBarkConfig({ enabled: true, url: 'https://api.day.app/TESTKEY', sound: 'bell' }, '2026-01-01T00:00:01.000Z');
  const syncFields = universalWorkbenchMod.readSharedSyncFields();
  assert.equal(syncFields.pinnedWorkspaces.length, 1);
  assert.equal(syncFields.bark.url, 'https://api.day.app/TESTKEY');

  // Handoff write/read round-trip
  const rec = {
    id: 'ho_test_roundtrip_1234',
    fromEngine: 'codex',
    toEngine: 'antigravity',
    title: 'Test Handoff',
    summary: 'Cross-AW handoff works!',
    createdAt: new Date().toISOString(),
  };
  universalWorkbenchMod.writeHandoffRecord(rec);
  const loaded = universalWorkbenchMod.readHandoffRecord('ho_test_roundtrip_1234');
  assert.ok(loaded);
  assert.equal(loaded.title, 'Test Handoff');
  assert.equal(loaded.summary, 'Cross-AW handoff works!');
  assert.equal(universalWorkbenchMod.readHandoffRecord('../bad'), null);
});

// ============================================================
// 5. config.mjs — obsidian default, verifyPinHashAsync, BTW cache
// ============================================================
test('config.mjs: default palette is obsidian, verifyPinHashAsync works, and BTW cache tracks IDs', async () => {
  const cfg = configMod.initConfig('246810');
  assert.equal(cfg.uiPrefs.theme, 'obsidian');
  assert.equal(configMod.getPublicConfig().uiPrefs.theme, 'obsidian');

  const okAsync = await configMod.verifyPinHashAsync('246810', cfg.pinSalt, cfg.pinHash);
  assert.equal(okAsync, true);
  const badAsync = await configMod.verifyPinHashAsync('000000', cfg.pinSalt, cfg.pinHash);
  assert.equal(badAsync, false);

  const loginRes = await configMod.verifyLoginAsync('246810', '127.0.0.1', 'Mozilla/5.0 (iPhone)');
  assert.equal(loginRes.ok, true);
  assert.ok(loginRes.token);
  assert.equal(loginRes.session.device, 'iPhone');

  // BTW ID cache
  configMod.recordBtwThreadId('btw-hidden-1');
  assert.equal(configMod.isBtwThreadId('btw-hidden-1'), true);
  configMod.removeBtwThreadId('btw-hidden-1');
  assert.equal(configMod.isBtwThreadId('btw-hidden-1'), false);
});

// ============================================================
// 6. btw-manager.mjs & codex-bridge.mjs — concurrency, auto-decline, anti-resurrection
// ============================================================
test('btw-manager.mjs: enforces synchronous ask lock, per-kind auto-decline, disconnect cleanup, and deferred merge clear', async () => {
  class MockBridge extends EventEmitter {
    constructor() {
      super();
      this.startedThreads = 0;
      this.responses = [];
      this.hidden = new Set();
    }
    markHiddenThread(id) { this.hidden.add(id); }
    isHiddenThread(id) { return this.hidden.has(id); }
    getThreadLiveState() { return { streamingItems: {} }; }
    async readThread() { return { thread: { id: 'main-1', cwd: TMP_ROOT, turns: [] } }; }
    async startThread(params) {
      this.startedThreads += 1;
      await new Promise((r) => setTimeout(r, 20));
      return { thread: { id: `btw-codex-${this.startedThreads}`, serviceName: params.serviceName } };
    }
    async resumeThread() { return {}; }
    async startTurn() { return { turn: { id: 'turn-1' } }; }
    async interruptTurn() { return {}; }
    async deleteThread() { return {}; }
    async respondToServerRequest(reqId, resp) {
      this.responses.push({ reqId, resp });
      return { ok: true };
    }
  }

  const mock = new MockBridge();
  const mgr = new btwMod.BtwManager(mock);

  // Concurrent double-click ask must fail synchronously with 409 and only spawn 1 hidden thread
  const p1 = mgr.ask('main-1', { question: 'First question' });
  await assert.rejects(
    () => mgr.ask('main-1', { question: 'Duplicate click' }),
    (err) => err?.status === 409,
  );
  const res1 = await p1;
  assert.equal(mock.startedThreads, 1);

  // Per-kind auto-decline responses
  mock.emit('approval_requested', { requestId: 101, threadId: res1.btwCodexThreadId, kind: 'permissions_approval' });
  mock.emit('approval_requested', { requestId: 102, threadId: res1.btwCodexThreadId, kind: 'mcp_elicitation' });
  mock.emit('approval_requested', { requestId: 103, threadId: res1.btwCodexThreadId, kind: 'command_approval' });
  mock.emit('approval_requested', { requestId: 104, threadId: res1.btwCodexThreadId, kind: 'user_input' });
  assert.deepEqual(mock.responses, [
    { reqId: 101, resp: { permissions: {} } },
    { reqId: 102, resp: { action: 'decline' } },
    { reqId: 103, resp: { decision: 'decline' } },
    { reqId: 104, resp: { answers: {} } },
  ]);

  // Simulate answer + completion
  mock.emit('item_delta', { threadId: res1.btwCodexThreadId, kind: 'agentMessage', delta: 'Ready answer' });
  mock.emit('turn_completed', { threadId: res1.btwCodexThreadId, turn: { id: 'turn-1', status: 'completed' } });

  // Deferred merge clear: prepareMerge leaves entry intact until removeMergedEntries is called
  const prepared = mgr.prepareMerge('main-1');
  assert.equal(prepared.mergedIds.length, 1);
  assert.equal(mgr.getThread('main-1').entries.length, 1);
  mgr.removeMergedEntries('main-1', prepared.mergedIds);
  assert.equal(mgr.getThread('main-1').entries.length, 0);

  // Disconnect fails active run cleanly so mainThreadId never wedges
  const res2 = await mgr.ask('main-1', { question: 'Second question' });
  mock.emit('status', { state: 'disconnected', lastError: 'socket closed' });
  assert.equal(mgr.activeByMainThread.has('main-1'), false);
  const afterDrop = mgr.getThread('main-1').entries.find((e) => e.btwId === res2.btwId);
  assert.equal(afterDrop?.status, 'error');

  // Verify CodexBridge clears pending approvals & visual state cleanly
  const br = new bridgeMod.CodexBridge();
  const resolvedEvents = [];
  br.on('approval_resolved', (ev) => resolvedEvents.push(ev));
  br.pendingServerRequests.set('77', { requestId: 77, threadId: 't-x', turnId: 'turn-x', itemId: 'i-1', kind: 'command_approval' });
  br._clearPendingApprovals((e) => e.threadId === 't-x', 'thread_deleted');
  assert.equal(br.pendingServerRequests.size, 0);
  assert.equal(resolvedEvents.length, 1);
  assert.equal(resolvedEvents[0].source, 'thread_deleted');
});
