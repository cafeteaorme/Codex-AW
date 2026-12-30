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
process.env.CODEX_LAN_INIT_PIN = '246810';
process.env.CODEX_LAN_TEST_NO_LISTEN = '1';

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
const sqliteMod = await import('../server/codex-sqlite.mjs');
const localBridgeMod = await import('../server/local-link-bridge.mjs');
const serverMod = await import('../server/index.mjs');
const renderMod = await import('../public/js/codex-render.js');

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

// ============================================================
// 7. codex-bridge.mjs — writer lock detection & oversized stdout line recovery
// ============================================================
test('codex-bridge.mjs: detects active writer lock errors and drains oversized lines without corrupting subsequent frames', () => {
  assert.equal(
    bridgeMod.isActiveWriterConflictError(new Error('thread 01a277f9-159d-7c10-b757-73cd5823d2cb already has an active writer')),
    true,
  );
  assert.equal(
    bridgeMod.isActiveWriterConflictError(new Error('failed to acquire thread writer lock')),
    true,
  );
  assert.equal(
    bridgeMod.isActiveWriterConflictError(new Error('thread not loaded')),
    false,
  );

  // Verify _onStdoutData recovers cleanly after an oversized single line ends with newline
  const br = new bridgeMod.CodexBridge();
  const received = [];
  br._handleIncomingMessage = (msg) => received.push(msg);
  br._droppingOversizedLine = true;
  br._onStdoutData('still-giant-payload-chunk-without-newline');
  assert.equal(br._droppingOversizedLine, true);
  assert.equal(received.length, 0);
  br._onStdoutData('tail-of-giant-line\n{"jsonrpc":"2.0","id":42,"result":{"ok":true}}\n');
  assert.equal(br._droppingOversizedLine, false);
  assert.equal(received.length, 1);
  assert.equal(received[0].id, 42);
  assert.equal(received[0].result.ok, true);
});

// ============================================================
// 8. v1.5.0: Codex 0.179 model catalog, pagination, serviceTiers & rateLimits
// ============================================================
test('codex-bridge.mjs: normalizes 0.179 models, paginates/caches listModels, and preserves multi-bucket rateLimits', async () => {
  const normalized = bridgeMod.normalizeModelCatalog([
    {
      id: 'gpt-6.3-astra',
      displayName: 'GPT-6.3-Astra',
      isDefault: true,
      defaultReasoningEffort: 'low',
      supportedReasoningEfforts: [
        { reasoningEffort: 'low', description: 'Fast' },
        { reasoningEffort: 'xhigh', description: 'Extra high' },
        { reasoningEffort: 'persistent', description: 'Long running' },
      ],
      serviceTiers: [{ id: 'priority', name: 'Fast', description: '2x speed' }],
    },
    {
      id: 'gpt-6.3-astra', // duplicate should be dropped
      displayName: 'Duplicate',
    },
    {
      id: 'gpt-5.5',
      displayName: 'GPT-5.5',
      additionalSpeedTiers: ['fast'],
    },
  ]);

  assert.equal(normalized.length, 2);
  assert.equal(normalized[0].supportedReasoningEfforts.length, 3);
  assert.equal(normalized[0].supportedReasoningEfforts[2].reasoningEffort, 'persistent');
  assert.equal(normalized[0].serviceTiers[0].id, 'priority');
  assert.equal(normalized[1].serviceTiers[0].id, 'priority', 'legacy additionalSpeedTiers=["fast"] maps to priority tier');

  // Verify cursor pagination + cache hit + fresh bypass
  const br = new bridgeMod.CodexBridge();
  let calls = 0;
  br.request = async (method, params) => {
    assert.equal(method, 'model/list');
    calls += 1;
    if (!params?.cursor) {
      return {
        data: [{ id: 'gpt-6.3-astra', displayName: 'GPT-6.3-Astra', isDefault: true }],
        nextCursor: 'page-2',
      };
    }
    return {
      data: [{ id: 'gpt-6.2-sol', displayName: 'GPT-6.2-Sol' }],
      nextCursor: null,
    };
  };

  const first = await br.listModels({ includeHidden: false });
  assert.equal(first.data.length, 2);
  assert.equal(first.cached, false);
  assert.equal(calls, 2);

  const second = await br.listModels({ includeHidden: false });
  assert.equal(second.cached, true);
  assert.equal(second.data.length, 2);
  assert.equal(calls, 2, 'subsequent call must hit cache');

  const refreshed = await br.listModels({ includeHidden: false, fresh: true });
  assert.equal(refreshed.cached, false);
  assert.equal(calls, 4, 'fresh:true must bypass cache');

  // Verify multi-bucket rateLimits normalization & notification merge
  br._handleNotification('account/rateLimits/updated', {
    rateLimits: {
      limitId: 'codex',
      planType: 'pro',
      primary: { usedPercent: 25, windowDurationMins: 300 },
    },
    rateLimitsByLimitId: {
      'gpt-6.3-astra': {
        limitId: 'gpt-6.3-astra',
        normalModelSlug: 'gpt-6.3-astra',
        primary: { usedPercent: 40, windowDurationMins: 300 },
      },
    },
    ordinaryUsageAllowed: true,
    accountId: 'acc-1',
  });
  const snap = br.getLatestRateLimitsSnapshot();
  assert.equal(snap.ordinaryUsageAllowed, true);
  assert.equal(snap.accountId, 'acc-1');
  assert.equal(snap.rateLimits.primary.usedPercent, 25);
  assert.equal(snap.rateLimitsByLimitId['gpt-6.3-astra'].primary.usedPercent, 40);
});

// ============================================================
// 9. v1.5.0: turn/completed finish metadata, reasoning completion, watchdog & serviceTier config
// ============================================================
test('codex-bridge.mjs & config.mjs: tracks lastFinishedAt across disconnect, merges reasoning completion, and persists serviceTier', () => {
  const br = new bridgeMod.CodexBridge();
  br._handleNotification('turn/started', { threadId: 'th-fin-1', turn: { id: 'turn-a' } });
  br._handleNotification('item/completed', {
    threadId: 'th-fin-1',
    item: {
      id: 'item-r1',
      type: 'reasoning',
      summary: ['Step 1', 'Step 2'],
      content: ['Detailed thought'],
    },
  });
  const mid = br.getThreadLiveState('th-fin-1');
  assert.equal(mid.streamingItems['item-r1'].reasoningSummary, 'Step 1\nStep 2');
  assert.equal(mid.streamingItems['item-r1'].reasoningText, 'Detailed thought');

  br._handleNotification('turn/completed', { threadId: 'th-fin-1', turn: { id: 'turn-a', status: 'completed' } });
  const doneState = br.getThreadLiveState('th-fin-1');
  assert.ok(doneState.lastFinishedAtMs > 0);
  assert.equal(doneState.lastFinishedStatus, 'completed');

  // Disconnect transient clear must NOT wipe lastFinishedAtMs
  br._clearTransientThreadStates();
  assert.equal(br.getThreadLiveState('th-fin-1').lastFinishedAtMs, doneState.lastFinishedAtMs);

  // Watchdog liveness check detects dead child and enters reconnecting
  br.state = 'connected';
  br.mode = 'managed';
  br.child = { killed: true, exitCode: 1, kill() {} };
  br._scheduleReconnect = () => {};
  br._checkLiveness();
  assert.equal(br.state, 'reconnecting');
  assert.ok(br.lastDisconnectReason);

  // Config & annotation serviceTier persistence & explicit-default override over global defaultServiceTier
  configMod.saveConfig({ defaultServiceTier: 'priority' });
  assert.equal(configMod.getPublicConfig().defaultServiceTier, 'priority');
  configMod.upsertAnnotation('th-fin-1', { serviceTier: 'priority', model: 'gpt-6.3-astra', effort: 'high' });
  const ann = configMod.getAnnotation('th-fin-1');
  assert.equal(ann.serviceTier, 'priority');
  assert.equal(ann.effort, 'high');

  // Explicit per-thread 'default' or body '' MUST override global defaultServiceTier='priority' (no rebound!)
  const explicitStandard = bridgeMod.resolveEffectiveServiceTier({
    bodyServiceTier: 'default',
    annotationServiceTier: 'priority',
    defaultServiceTier: 'priority',
  });
  assert.equal(explicitStandard, 'default');
  assert.equal(bridgeMod.normalizeServiceTierForWire(explicitStandard), undefined);

  const threadStandard = bridgeMod.resolveEffectiveServiceTier({
    bodyServiceTier: undefined,
    annotationServiceTier: 'default',
    defaultServiceTier: 'priority',
  });
  assert.equal(threadStandard, 'default');
  assert.equal(bridgeMod.normalizeServiceTierForWire(threadStandard), undefined);

  const inheritedFast = bridgeMod.resolveEffectiveServiceTier({
    bodyServiceTier: undefined,
    annotationServiceTier: undefined,
    defaultServiceTier: 'priority',
  });
  assert.equal(inheritedFast, 'priority');
  assert.equal(bridgeMod.normalizeServiceTierForWire(inheritedFast), 'priority');
});

// ============================================================
// 10. v1.5.0: codex-sqlite watcher detects title & archive changes + multi-bucket renderer
// ============================================================
test('codex-sqlite.mjs & codex-render.js: watcher detects Desktop title/archive changes and renderer displays multi-bucket quota alerts', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const dbPath = path.join(TMP_ROOT, 'state_5.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE threads (
      id TEXT PRIMARY KEY,
      name TEXT,
      title TEXT,
      cwd TEXT,
      archived INTEGER DEFAULT 0,
      tokens_used INTEGER DEFAULT 0,
      updated_at_ms INTEGER DEFAULT 0
    );
  `);
  db.prepare('INSERT INTO threads (id, name, cwd, archived, tokens_used, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?)')
    .run('th-sync-1', 'Old Name', '/tmp/work', 0, 100, 1_700_000_000_000);
  db.close();

  const seenChanges = [];
  const watcher = sqliteMod.createCodexSqliteWatcher((ids) => {
    seenChanges.push(ids);
  }, { dbPath, intervalMs: 60_000, useFsWatch: false });

  try {
    // Update title & archived WITHOUT changing updated_at_ms
    const db2 = new DatabaseSync(dbPath);
    db2.prepare('UPDATE threads SET name = ?, archived = 1 WHERE id = ?').run('Desktop Renamed Title', 'th-sync-1');
    db2.close();
    // Touch mtime slightly so file signature advances
    const future = new Date(Date.now() + 2000);
    fs.utimesSync(dbPath, future, future);

    watcher.checkNow();
    assert.equal(seenChanges.length, 1);
    assert.deepEqual(seenChanges[0], ['th-sync-1']);
  } finally {
    watcher.stop();
  }

  // Verify multi-bucket rate limits + ordinaryUsageAllowed=false alert rendering
  const rlPayload = {
    rateLimits: {
      limitId: 'codex',
      planType: 'plus',
      primary: { usedPercent: 92, windowDurationMins: 300 },
      credits: { hasCredits: true, unlimited: false, balance: '$12.50' },
    },
    rateLimitsByLimitId: {
      'gpt-6.3-astra': {
        limitId: 'gpt-6.3-astra',
        limitName: 'Astra 专项',
        normalModelSlug: 'gpt-6.3-astra',
        primary: { usedPercent: 30, windowDurationMins: 300 },
      },
    },
    ordinaryUsageAllowed: false,
  };
  const wins = renderMod.normalizeRateLimitWindows(rlPayload);
  assert.equal(wins.length, 2);
  assert.equal(wins[0].remainingPercent, 8);
  assert.ok(wins[1].label.includes('Astra 专项'));

  const html = renderMod.renderRateLimitPopoverHtml(rlPayload, null);
  assert.ok(html.includes('rate-limit-alert'));
  assert.ok(html.includes('$12.50'));
  assert.ok(html.includes('Astra 专项'));
});

// ============================================================
// 11. Zero-RPC SQLite thread_history_1.sqlite reader & timestamps
// ============================================================
test('codex-sqlite.mjs: reads thread_history_*.sqlite text & timestamps with SQL length/type filtering and <4MB rollout fallback', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const codexHome = path.join(TMP_ROOT, 'codex-home-hist');
  fs.mkdirSync(codexHome, { recursive: true });

  // Verify resolveCodexThreadHistoryPath picks highest numbered thread_history_*.sqlite
  const db1 = path.join(codexHome, 'thread_history_1.sqlite');
  const db2 = path.join(codexHome, 'thread_history_2.sqlite');
  fs.writeFileSync(db1, '');
  const conn = new DatabaseSync(db2);
  conn.exec(`
    CREATE TABLE thread_turns (
      thread_id TEXT NOT NULL,
      turn_id TEXT NOT NULL,
      rollout_ordinal INTEGER DEFAULT 0,
      status TEXT DEFAULT 'completed',
      error_json TEXT,
      started_at INTEGER,
      completed_at INTEGER,
      duration_ms INTEGER
    );
    CREATE TABLE thread_items (
      thread_id TEXT NOT NULL,
      turn_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      rollout_ordinal INTEGER DEFAULT 0,
      created_at_ms INTEGER DEFAULT 0,
      item_type TEXT NOT NULL,
      item_json TEXT NOT NULL
    );
  `);

  conn.prepare(`
    INSERT INTO thread_turns (thread_id, turn_id, rollout_ordinal, status, started_at, completed_at, duration_ms)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run('th-hist-1', 'turn-1', 1, 'completed', 1735000000, 1735000012, 12000);

  const insertItem = conn.prepare(`
    INSERT INTO thread_items (thread_id, turn_id, item_id, rollout_ordinal, created_at_ms, item_type, item_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  insertItem.run('th-hist-1', 'turn-1', 'it-1', 1, 1735000000100, 'userMessage', JSON.stringify({
    type: 'userMessage',
    content: [{ type: 'text', text: 'Optimize sqlite indexing pipeline' }],
  }));
  insertItem.run('th-hist-1', 'turn-1', 'it-2', 2, 1735000005000, 'agentMessage', JSON.stringify({
    type: 'agentMessage',
    text: 'Implemented zero-RPC SQLite FTS5 extraction.',
  }));
  insertItem.run('th-hist-1', 'turn-1', 'it-3', 3, 1735000006000, 'imageGeneration', JSON.stringify({
    type: 'imageGeneration',
    result: 'SHOULD_BE_EXCLUDED_IMAGE_TYPE',
  }));
  // Oversized item (> 200,000 chars) must be filtered out directly by SQL length(item_json) <= 200000
  insertItem.run('th-hist-1', 'turn-1', 'it-4', 4, 1735000007000, 'commandExecution', JSON.stringify({
    type: 'commandExecution',
    command: 'cat giant.bin',
    aggregatedOutput: `GIANT_MARKER_${'A'.repeat(210_000)}`,
  }));
  insertItem.run('th-hist-1', 'turn-1', 'it-5', 5, 1735000008000, 'webSearch', JSON.stringify({
    type: 'webSearch',
    query: 'sqlite fts5 trigram performance',
  }));
  conn.close();

  assert.equal(sqliteMod.resolveCodexThreadHistoryPath({ codexHome }), db2);

  const extracted = await sqliteMod.readThreadHistoryText('th-hist-1', { codexHome });
  assert.ok(extracted.includes('Optimize sqlite indexing pipeline'));
  assert.ok(extracted.includes('Implemented zero-RPC SQLite FTS5 extraction.'));
  assert.ok(extracted.includes('sqlite fts5 trigram performance'));
  assert.ok(!extracted.includes('SHOULD_BE_EXCLUDED_IMAGE_TYPE'));
  assert.ok(!extracted.includes('GIANT_MARKER_'));

  // Fast turn timestamp lookup from thread_turns
  const tsMap = await sqliteMod.readThreadTurnTimestamps('th-hist-1', { codexHome });
  assert.equal(tsMap.size, 1);
  const t1 = tsMap.get('turn-1');
  assert.equal(t1.startedAtMs, 1735000000000);
  assert.equal(t1.completedAtMs, 1735000012000);
  assert.equal(t1.durationMs, 12000);

  // Small (< 4 MB) rollout JSONL fallback when thread is not in thread_history_*.sqlite
  const smallRollout = path.join(TMP_ROOT, 'small-rollout.jsonl');
  fs.writeFileSync(smallRollout, [
    JSON.stringify({ type: 'event_msg', timestamp: '2026-12-30T10:00:00.000Z', payload: { type: 'user_message', message: 'Fallback small rollout text' } }),
    JSON.stringify({ type: 'event_msg', timestamp: '2026-12-30T10:00:02.000Z', payload: { type: 'agent_message', message: 'Fallback assistant reply' } }),
  ].join('\n'), 'utf8');
  const fallbackText = await sqliteMod.readThreadHistoryText('th-missing-in-db', { codexHome, rolloutPath: smallRollout });
  assert.ok(fallbackText.includes('Fallback small rollout text'));
  assert.ok(fallbackText.includes('Fallback assistant reply'));

  // Rollout >= rolloutMaxBytes is skipped cleanly
  const skippedText = await sqliteMod.readThreadHistoryText('th-missing-in-db', {
    codexHome,
    rolloutPath: smallRollout,
    rolloutMaxBytes: 10,
  });
  assert.equal(skippedText, '');
});

// ============================================================
// 12. Codex 0.180.0 Protocol: useStateDbOnly downgrade, pagination & fallback
// ============================================================
test('codex-bridge.mjs & index.mjs: supports useStateDbOnly downgrade, paginated turns/items hydration, and graceful fallback', async () => {
  const br = new bridgeMod.CodexBridge();
  const seenParams = [];
  br.request = async (method, params) => {
    seenParams.push({ method, params: { ...params } });
    if (method === 'thread/list' && params.useStateDbOnly) {
      const err = new Error('invalid params: unknown field `useStateDbOnly`');
      err.code = -32602;
      throw err;
    }
    return { data: [{ id: 'th-1' }], nextCursor: null };
  };

  // First call injects useStateDbOnly:true, catches -32602, downgrades and retries cleanly
  const list1 = await br.listThreads({ limit: 20 });
  assert.equal(list1.data.length, 1);
  assert.equal(seenParams.length, 2);
  assert.equal(seenParams[0].params.useStateDbOnly, true);
  assert.equal('useStateDbOnly' in seenParams[1].params, false);
  assert.equal(br._supportsUseStateDbOnly, false);

  // Subsequent call remembers capability flag and skips useStateDbOnly immediately
  await br.listThreads({ limit: 10 });
  assert.equal(seenParams.length, 3);
  assert.equal('useStateDbOnly' in seenParams[2].params, false);

  // Paginated thread loading + summary item hydration + descending -> ascending ordering
  const paginatedBridge = new bridgeMod.CodexBridge();
  paginatedBridge.request = async (method, params) => {
    if (method === 'thread/read') {
      assert.equal(params.includeTurns, false);
      return { thread: { id: 'th-pg-1', cwd: TMP_ROOT, preview: 'Paginated thread', turns: [] } };
    }
    if (method === 'thread/turns/list') {
      assert.equal(params.sortDirection, 'desc');
      assert.equal(params.itemsView, 'full');
      assert.equal(params.limit, 2);
      return {
        data: [
          { id: 'turn-3', status: 'completed', itemsView: 'summary', items: [] },
          { id: 'turn-2', status: 'completed', itemsView: 'full', items: [{ id: 'i-2', type: 'agentMessage', text: 'Turn 2 answer' }] },
        ],
        nextCursor: 'cursor-older-1',
      };
    }
    if (method === 'thread/items/list') {
      assert.equal(params.turnId, 'turn-3');
      return {
        data: [
          { turnId: 'turn-3', startedAtMs: 1735000010000, item: { id: 'i-3', type: 'agentMessage', text: 'Turn 3 hydrated' } },
        ],
        nextCursor: null,
      };
    }
    throw new Error(`Unexpected RPC: ${method}`);
  };

  const loaded = await serverMod.loadThreadWithPagination('th-pg-1', {
    includeTurns: true,
    turnLimit: 2,
    bridge: paginatedBridge,
  });
  assert.equal(loaded.pagination.paginated, true);
  assert.equal(loaded.pagination.hasMore, true);
  assert.equal(loaded.pagination.nextCursor, 'cursor-older-1');
  assert.equal(loaded.pagination.turnLimit, 2);
  assert.equal(loaded.pagination.returnedTurns, 2);
  // Must be chronological ascending (turn-2 before turn-3)
  assert.deepEqual(loaded.rawThread.turns.map((t) => t.id), ['turn-2', 'turn-3']);
  assert.equal(loaded.rawThread.turns[1].items[0].text, 'Turn 3 hydrated');

  // Legacy fallback when thread/turns/list is unsupported (-32601)
  const legacyBridge = new bridgeMod.CodexBridge();
  legacyBridge.request = async (method, params) => {
    if (method === 'thread/turns/list') {
      const err = new Error('Method not found');
      err.code = -32601;
      throw err;
    }
    if (method === 'thread/read') {
      return {
        thread: {
          id: 'th-legacy-1',
          cwd: TMP_ROOT,
          turns: params.includeTurns ? [{ id: 't-old', status: 'completed', items: [] }] : [],
        },
      };
    }
    throw new Error(`Unexpected RPC: ${method}`);
  };
  const fallbackLoaded = await serverMod.loadThreadWithPagination('th-legacy-1', {
    includeTurns: true,
    turnLimit: 30,
    bridge: legacyBridge,
  });
  assert.equal(legacyBridge.supportsPaginatedHistory, false);
  assert.equal(fallbackLoaded.pagination.paginated, false);
  assert.equal(fallbackLoaded.pagination.hasMore, false);
  assert.equal(fallbackLoaded.rawThread.turns.length, 1);
});

// ============================================================
// 13. LRU Idle Thread Unloading, CLI Version Drift & RSS Recycle
// ============================================================
test('codex-bridge.mjs: evicts idle loaded threads via thread/unsubscribe and self-heals CLI drift / RSS only when idle', async () => {
  const unsubscribed = [];
  let reconnectCalls = 0;
  let fakeCliVer = 'codex-cli 0.180.0';
  let fakeRssMb = 250;

  const br = new bridgeMod.CodexBridge({
    maxLoadedThreads: 2,
    idleThreadTtlMs: 10_000,
    managedRssLimitMb: 1000,
    maintenanceIntervalMs: 1000,
    detectCliVersionFn: async () => fakeCliVer,
    measureChildRssMbFn: async () => fakeRssMb,
  });
  br.state = 'connected';
  br.mode = 'managed';
  br.child = { pid: 12345, killed: false, exitCode: null };
  br.serverInfo = { userAgent: 'codex-app-server/0.179.0' };
  br.unsubscribeThread = async (tid) => {
    unsubscribed.push(tid);
    br.loadedThreadLru.delete(tid);
    return { status: 'unsubscribed' };
  };
  br.reconnect = async () => {
    reconnectCalls += 1;
    br.serverInfo = { userAgent: 'codex-app-server/0.180.0' };
    return br.getStatus();
  };

  // Seed 3 loaded threads: th-active is running, th-old-1 is idle past TTL, th-recent is within TTL
  const t0 = 1_750_000_000_000;
  br._touchLoadedThread('th-old-1', t0 - 20_000);
  br._touchLoadedThread('th-active', t0 - 25_000);
  br._touchLoadedThread('th-recent', t0 - 1_000);
  br._ensureThreadState('th-active').activeTurnId = 'turn-live';

  const evicted = await br.pruneIdleLoadedThreads({ nowMs: t0 });
  assert.deepEqual(evicted, ['th-old-1']);
  assert.deepEqual(unsubscribed, ['th-old-1']);
  assert.equal(br.loadedThreadLru.has('th-active'), true, 'active turn thread must never be evicted');

  // While th-active is running, CLI drift must NOT reconnect yet, but status must expose cliVersionMismatch
  const busyTick = await br.runMaintenanceTick({ nowMs: t0, force: true });
  assert.equal(busyTick.reconnected, false);
  assert.equal(reconnectCalls, 0);
  const st = br.getStatus();
  assert.equal(st.localCliVersion, '0.180.0');
  assert.equal(st.connectedCliVersion, '0.179.0');
  assert.equal(st.cliVersionMismatch, true);
  assert.equal(st.childRssMb, 250);

  // Once idle, maintenance tick smoothly reconnects to upgrade CLI
  br._ensureThreadState('th-active').activeTurnId = null;
  const idleTick = await br.runMaintenanceTick({ nowMs: t0 + 5_000, force: true });
  assert.equal(idleTick.reconnected, true);
  assert.equal(idleTick.reason, 'cli_version_upgrade');
  assert.equal(reconnectCalls, 1);
  assert.equal(br.getStatus().cliVersionMismatch, false);

  // Managed RSS threshold recycle after cooldown when completely idle
  fakeRssMb = 1800;
  const rssTick = await br.runMaintenanceTick({ nowMs: t0 + 6 * 60 * 1000, force: true });
  assert.equal(rssTick.reconnected, true);
  assert.equal(rssTick.reason, 'managed_rss_limit');
  assert.equal(reconnectCalls, 2);
});

// ============================================================
// 14. HTTP Integration: /api/health, returnToken, Bearer auth, /api/mobile/pair-qr, approvals & ?thumb=
// ============================================================
test('index.mjs & local-link-bridge.mjs: HTTP contract for health, login returnToken, pair-qr, approvals validation, and ?thumb=', async () => {
  const { Readable, Writable } = await import('node:stream');
  const zlib = await import('node:zlib');

  // Ensure PIN is known
  configMod.setPin('246810');

  async function invokeApi(method, urlPath, { headers = {}, body = null } = {}) {
    const rawBody = body === null
      ? Buffer.alloc(0)
      : (Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8'));
    const lowerHeaders = { host: '127.0.0.1:8788' };
    for (const [k, v] of Object.entries(headers)) {
      lowerHeaders[k.toLowerCase()] = v;
    }
    if (body !== null && !lowerHeaders['content-type']) {
      lowerHeaders['content-type'] = 'application/json';
    }

    const req = new Readable({
      read() {
        if (rawBody.length > 0) this.push(rawBody);
        this.push(null);
      },
    });
    req.method = method;
    req.url = urlPath;
    req.headers = lowerHeaders;
    req.socket = { remoteAddress: '127.0.0.1' };
    req.complete = true;

    const chunks = [];
    const resHeaders = {};
    let statusCode = 200;
    let resolveEnd;
    const ended = new Promise((r) => { resolveEnd = r; });

    const res = new Writable({
      write(chunk, enc, cb) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, enc));
        cb();
      },
    });
    res.headersSent = false;
    res.setHeader = (k, v) => { resHeaders[String(k).toLowerCase()] = v; };
    res.getHeader = (k) => resHeaders[String(k).toLowerCase()];
    res.writeHead = (code, hdrs = {}) => {
      statusCode = code;
      res.headersSent = true;
      for (const [k, v] of Object.entries(hdrs)) {
        resHeaders[String(k).toLowerCase()] = v;
      }
      return res;
    };
    const origEnd = res.end.bind(res);
    res.end = (chunk, enc, cb) => {
      const ret = origEnd(chunk, enc, cb);
      resolveEnd();
      return ret;
    };

    const urlObj = new URL(urlPath, 'http://127.0.0.1:8788');
    try {
      await serverMod.handleApi(req, res, urlObj);
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(Number(err?.status) || 500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: err?.message || 'err' }));
      }
    }
    await ended;
    const buf = Buffer.concat(chunks);
    return {
      status: statusCode,
      headers: resHeaders,
      buffer: buf,
      json() {
        const text = resHeaders['content-encoding'] === 'gzip'
          ? zlib.gunzipSync(buf).toString('utf8')
          : buf.toString('utf8');
        return JSON.parse(text);
      },
    };
  }

  // 1. /api/health exposes activeCount, pendingCount, localCliVersion, cliVersionMismatch
  const healthRes = await invokeApi('GET', '/api/health');
  assert.equal(healthRes.status, 200);
  const health = healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.service, 'codex-lan');
  assert.equal(typeof health.activeCount, 'number');
  assert.equal(typeof health.pendingCount, 'number');
  assert.equal(typeof health.cliVersionMismatch, 'boolean');
  assert.equal(typeof health.localCliVersion, 'string');

  // 2. POST /api/auth/login without returnToken omits token; with returnToken:true returns token
  const loginNoTok = await invokeApi('POST', '/api/auth/login', { body: { pin: '246810' } });
  const noTokJson = loginNoTok.json();
  assert.equal(noTokJson.ok, true);
  assert.equal(noTokJson.token, undefined);

  const loginWithTok = await invokeApi('POST', '/api/auth/login', { body: { pin: '246810', returnToken: true } });
  const withTokJson = loginWithTok.json();
  assert.equal(withTokJson.ok, true);
  assert.ok(typeof withTokJson.token === 'string' && withTokJson.token.length === 64);

  // 3. Bearer auth works even when a stale invalid Cookie is present
  const statusRes = await invokeApi('GET', '/api/auth/status', {
    headers: {
      Authorization: `Bearer ${withTokJson.token}`,
      Cookie: 'codexlan_sid=stale-invalid-cookie',
    },
  });
  const statusJson = statusRes.json();
  assert.equal(statusJson.authenticated, true);

  // 4. GET /api/mobile/pair-qr returns 1:1 aw-pair/v1 payload for codex-lan and minted token authenticates
  const qrRes = await invokeApi('GET', '/api/mobile/pair-qr', {
    headers: { Authorization: `Bearer ${withTokJson.token}` },
  });
  assert.equal(qrRes.status, 200);
  const qrJson = qrRes.json();
  assert.equal(qrJson.ok, true);
  assert.equal(qrJson.schema, 'aw-pair/v1');
  assert.equal(qrJson.service, 'codex-lan');
  assert.ok(qrJson.name.endsWith(' · Codex AW'));
  assert.ok(Array.isArray(qrJson.endpoints));
  assert.ok(typeof qrJson.token === 'string' && qrJson.token.length === 64);
  assert.equal(qrJson.payload.schema, 'aw-pair/v1');
  assert.equal(qrJson.payload.token, qrJson.token);

  const diagRes = await invokeApi('GET', '/api/diagnostics', {
    headers: { Authorization: `Bearer ${qrJson.token}` },
  });
  assert.equal(diagRes.status, 200);
  const diagJson = diagRes.json();
  assert.equal(diagJson.ok, true);
  assert.equal(typeof diagJson.cliVersionMismatch, 'boolean');
  assert.equal(typeof diagJson.localCliVersion, 'string');
  assert.equal(typeof diagJson.loadedThreadsCount, 'number');

  // 5. Approval validation: 404 on unknown ID, multi-select user_input, invalid decision -> 400
  const missingApproval = await invokeApi('POST', '/api/approvals/nonexistent-req-id', {
    headers: { Authorization: `Bearer ${qrJson.token}` },
    body: { decision: 'accept' },
  });
  assert.equal(missingApproval.status, 404);

  const multiInputPayload = serverMod.buildApprovalResponsePayload(
    { kind: 'user_input', params: { questions: [{ id: 'q1', header: 'Choices', question: 'Pick' }] } },
    { answers: { q1: ['Option A', 'Option B', 'Option A', '  '] } },
  );
  assert.deepEqual(multiInputPayload, { answers: { q1: { answers: ['Option A', 'Option B'] } } });

  assert.throws(
    () => serverMod.buildApprovalResponsePayload({ kind: 'command_approval' }, { decision: 'invalid_choice' }),
    (err) => err?.status === 400,
  );

  // 6. ?thumb=320 on /api/fs/raw & /api/fs/browse/* (uses macOS sips on a real generated 640x640 PNG)
  assert.equal(localBridgeMod.parseThumbMaxDim('80'), 160);
  assert.equal(localBridgeMod.parseThumbMaxDim('4000'), 1440);
  assert.equal(localBridgeMod.parseThumbMaxDim('320'), 320);

  if (process.platform === 'darwin') {
    const width = 640;
    const height = 640;
    const rawScanlines = Buffer.alloc((width * 3 + 1) * height);
    for (let y = 0; y < height; y += 1) {
      const rowOff = y * (width * 3 + 1);
      rawScanlines[rowOff] = 0;
      for (let x = 0; x < width; x += 1) {
        const px = rowOff + 1 + x * 3;
        rawScanlines[px] = (x * 13 + y * 7) & 0xff;
        rawScanlines[px + 1] = (x * 3 + y * 29) & 0xff;
        rawScanlines[px + 2] = ((x ^ y) * 17) & 0xff;
      }
    }
    const crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      crcTable[n] = c >>> 0;
    }
    const makeChunk = (type, data) => {
      const tBuf = Buffer.from(type, 'ascii');
      const lenBuf = Buffer.alloc(4);
      lenBuf.writeUInt32BE(data.length, 0);
      const body = Buffer.concat([tBuf, data]);
      let crc = 0xffffffff;
      for (let i = 0; i < body.length; i += 1) crc = crcTable[(crc ^ body[i]) & 0xff] ^ (crc >>> 8);
      const crcBuf = Buffer.alloc(4);
      crcBuf.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 0);
      return Buffer.concat([lenBuf, body, crcBuf]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const pngBuf = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      makeChunk('IHDR', ihdr),
      makeChunk('IDAT', zlib.deflateSync(rawScanlines, { level: 0 })),
      makeChunk('IEND', Buffer.alloc(0)),
    ]);
    const imgPath = path.join(TMP_ROOT, 'sample-640.png');
    fs.writeFileSync(imgPath, pngBuf);

    const thumbRes = await invokeApi('GET', `/api/fs/raw?path=${encodeURIComponent(imgPath)}&thumb=320`, {
      headers: { Authorization: `Bearer ${qrJson.token}` },
    });
    assert.equal(thumbRes.status, 200);
    assert.equal(thumbRes.headers['content-type'], 'image/jpeg');
    assert.equal(thumbRes.headers['x-thumb-max-dim'], '320');
    assert.ok(thumbRes.buffer.length > 0 && thumbRes.buffer.length < pngBuf.length, 'thumbnail must be smaller JPEG');

    // Second request hits thumbnail cache
    const thumbHit = await invokeApi('GET', `/api/fs/raw?path=${encodeURIComponent(imgPath)}&thumb=320`, {
      headers: { Authorization: `Bearer ${qrJson.token}` },
    });
    assert.equal(thumbHit.status, 200);
    assert.equal(thumbHit.headers['x-thumb-cache'], 'hit');

    // Also verify /api/fs/browse/<path>?thumb=320 returns JPEG thumbnail
    const browsePath = imgPath.startsWith('/') ? imgPath.slice(1) : imgPath;
    const browseThumb = await invokeApi('GET', `/api/fs/browse/${browsePath.split('/').map(encodeURIComponent).join('/')}?thumb=320`, {
      headers: { Authorization: `Bearer ${qrJson.token}` },
    });
    assert.equal(browseThumb.status, 200);
    assert.equal(browseThumb.headers['content-type'], 'image/jpeg');
    assert.equal(browseThumb.headers['x-thumb-cache'], 'hit');
  }
});

// ============================================================
// 15. RFC 6455 Unix Domain Socket WebSocket Daemon Client & Fallback
// ============================================================
test('codex-bridge.mjs: UnixWebSocketClient & daemon mode over real Unix Domain Socket (Upgrade, masking, fragmentation, Ping/Pong, reconnect, fallback)', async () => {
  const net = await import('node:net');
  const crypto = await import('node:crypto');
  const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

  const encodeServerFrame = (opcode, payloadBuf, fin = true) => {
    const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(String(payloadBuf || ''), 'utf8');
    const len = payload.length;
    let hdrLen = 2;
    if (len >= 126 && len <= 0xffff) hdrLen = 4;
    else if (len > 0xffff) hdrLen = 10;
    const frame = Buffer.alloc(hdrLen + len);
    frame[0] = (fin ? 0x80 : 0x00) | (opcode & 0x0f);
    if (len < 126) {
      frame[1] = len;
    } else if (len <= 0xffff) {
      frame[1] = 126;
      frame.writeUInt16BE(len, 2);
    } else {
      frame[1] = 127;
      frame.writeBigUInt64BE(BigInt(len), 2);
    }
    payload.copy(frame, hdrLen);
    return frame;
  };

  function createMockUnixWsServer(sockPath, { rejectUpgrade = false, maxUnfragBytes = 512, onJsonRpc = null } = {}) {
    const pongsReceived = [];
    const clientFragmentsSeen = [];
    const sockets = new Set();

    const server = net.createServer((socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));

      let upgraded = false;
      let buf = Buffer.alloc(0);
      let fragChunks = [];
      let fragOpcode = null;

      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        if (!upgraded) {
          const endIdx = buf.indexOf('\r\n\r\n');
          if (endIdx < 0) return;
          const reqStr = buf.subarray(0, endIdx).toString('latin1');
          buf = buf.subarray(endIdx + 4);
          if (rejectUpgrade) {
            socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
            socket.end();
            return;
          }
          const keyMatch = reqStr.match(/sec-websocket-key:\s*([^\r\n]+)/i);
          const secKey = keyMatch ? keyMatch[1].trim() : '';
          const accept = crypto.createHash('sha1').update(`${secKey}${WS_GUID}`).digest('base64');
          socket.write([
            'HTTP/1.1 101 Switching Protocols',
            'Upgrade: websocket',
            'Connection: Upgrade',
            `Sec-WebSocket-Accept: ${accept}`,
            `x-codex-websocket-max-unfragmented-message-bytes: ${maxUnfragBytes}`,
            '',
            '',
          ].join('\r\n'));
          upgraded = true;
        }

        // Parse client-to-server masked frames
        let offset = 0;
        while (buf.length - offset >= 2) {
          const b0 = buf[offset];
          const b1 = buf[offset + 1];
          const fin = (b0 & 0x80) !== 0;
          const opcode = b0 & 0x0f;
          const masked = (b1 & 0x80) !== 0;
          assert.equal(masked, true, 'RFC 6455 requires client frames to be masked');
          let payloadLen = b1 & 0x7f;
          let hdrLen = 2;
          if (payloadLen === 126) {
            if (buf.length - offset < 4) break;
            payloadLen = buf.readUInt16BE(offset + 2);
            hdrLen = 4;
          } else if (payloadLen === 127) {
            if (buf.length - offset < 10) break;
            payloadLen = Number(buf.readBigUInt64BE(offset + 2));
            hdrLen = 10;
          }
          if (buf.length - offset < hdrLen + 4 + payloadLen) break;
          const mask = buf.subarray(offset + hdrLen, offset + hdrLen + 4);
          const maskedData = buf.subarray(offset + hdrLen + 4, offset + hdrLen + 4 + payloadLen);
          const payload = Buffer.alloc(payloadLen);
          for (let i = 0; i < payloadLen; i += 1) payload[i] = maskedData[i] ^ mask[i & 3];
          offset += hdrLen + 4 + payloadLen;

          if (opcode === 0x0a) {
            pongsReceived.push(payload.toString('utf8'));
            continue;
          }
          if (opcode === 0x09) {
            socket.write(encodeServerFrame(0x0a, payload, true));
            continue;
          }
          if (opcode === 0x08) {
            socket.write(encodeServerFrame(0x08, Buffer.alloc(0), true));
            socket.end();
            continue;
          }
          if (opcode === 0x01 || opcode === 0x02) {
            if (fin) {
              clientFragmentsSeen.push(1);
              handleText(socket, payload.toString('utf8'));
            } else {
              fragOpcode = opcode;
              fragChunks = [payload];
            }
          } else if (opcode === 0x00 && fragOpcode !== null) {
            fragChunks.push(payload);
            if (fin) {
              clientFragmentsSeen.push(fragChunks.length);
              const fullText = Buffer.concat(fragChunks).toString('utf8');
              fragChunks = [];
              fragOpcode = null;
              handleText(socket, fullText);
            }
          }
        }
        if (offset > 0) buf = buf.subarray(offset);
      });
    });

    function handleText(socket, text) {
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (typeof onJsonRpc === 'function') {
        onJsonRpc(socket, msg, encodeServerFrame);
      }
    }

    return {
      server,
      sockets,
      pongsReceived,
      clientFragmentsSeen,
      listen: () => new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(sockPath, () => {
          server.off('error', reject);
          resolve();
        });
      }),
      close: () => new Promise((resolve) => {
        for (const s of sockets) {
          try { s.destroy(); } catch {}
        }
        server.close(() => resolve());
      }),
    };
  }

  const runId = crypto.randomBytes(4).toString('hex');
  const realSock = path.join('/tmp', `cl-ws-real-${runId}.sock`);
  const symSock = path.join('/tmp', `cl-ws-link-${runId}.sock`);
  const badSock = path.join('/tmp', `cl-ws-bad-${runId}.sock`);
  const prevSockEnv = process.env.CODEX_APP_SERVER_SOCK;

  let goodSrv = null;
  let badSrv = null;
  const br = new bridgeMod.CodexBridge({
    detectCliVersionFn: async () => 'codex-cli 0.180.0',
    measureChildRssMbFn: async () => 128,
  });

  try {
    let initCount = 0;
    let seenUseStateDbOnly = false;
    goodSrv = createMockUnixWsServer(realSock, {
      maxUnfragBytes: 300, // Force multi-frame client fragmentation on large payloads
      onJsonRpc(socket, msg, makeFrame) {
        if (msg.method === 'initialize') {
          initCount += 1;
          socket.write(makeFrame(0x01, JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: { userAgent: 'codex-app-server/0.180.0' },
          }), true));
          return;
        }
        if (msg.method === 'thread/list') {
          seenUseStateDbOnly = Boolean(msg.params?.useStateDbOnly);
          const respJson = JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              data: [{ id: 'th-ws-1', title: 'Over Unix WebSocket', preview: 'Z'.repeat(400) }],
              nextCursor: null,
            },
          });
          // Send fragmented server response with interleaved Ping frame in the middle!
          const half = Math.floor(respJson.length / 2);
          socket.write(makeFrame(0x01, respJson.slice(0, half), false));
          socket.write(makeFrame(0x09, 'hb-ping-1', true));
          socket.write(makeFrame(0x00, respJson.slice(half), true));
          return;
        }
        if (msg.method === 'echo/large') {
          socket.write(makeFrame(0x01, JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: { echoedLen: String(msg.params?.blob || '').length },
          }), true));
        }
      },
    });
    await goodSrv.listen();
    fs.symlinkSync(realSock, symSock);

    // 1. Connect CodexBridge in daemon mode via symlinked Unix Domain Socket
    process.env.CODEX_APP_SERVER_SOCK = symSock;
    const st = await br.connect({ forceMode: 'daemon' });
    assert.equal(st.state, 'connected');
    assert.equal(st.mode, 'daemon');
    assert.equal(st.transport, 'unix-websocket');
    assert.equal(st.connectedCliVersion, '0.180.0');
    assert.equal(initCount, 1);

    // 2. Fragmented server response + interleaved Ping/Pong heartbeat
    const listed = await br.listThreads({ limit: 5 });
    assert.equal(seenUseStateDbOnly, true);
    assert.equal(listed.data.length, 1);
    assert.equal(listed.data[0].id, 'th-ws-1');
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(goodSrv.pongsReceived.includes('hb-ping-1'), 'client must auto-reply masked Pong to server Ping');

    // 3. Large client message (> maxUnfragBytes=300) triggers RFC 6455 multi-frame fragmented send
    const largeRes = await br.request('echo/large', { blob: 'X'.repeat(900) });
    assert.equal(largeRes.echoedLen, 900);
    assert.ok(goodSrv.clientFragmentsSeen.some((n) => n >= 3), 'large message must be sent in >=3 WS fragments');

    // 4. Server-initiated Close frame triggers disconnect -> reconnecting -> automatic reconnect
    let sawReconnecting = false;
    br.on('status', (s) => {
      if (s.state === 'reconnecting') sawReconnecting = true;
    });
    const reconnectedPromise = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timed out waiting for auto-reconnect')), 5000);
      const onStatus = (s) => {
        if (s.state === 'connected' && initCount >= 2) {
          clearTimeout(t);
          br.off('status', onStatus);
          resolve(s);
        }
      };
      br.on('status', onStatus);
    });
    for (const sock of goodSrv.sockets) {
      sock.write(encodeServerFrame(0x08, Buffer.from([0x03, 0xe8]), true));
    }
    const reconnectedStatus = await reconnectedPromise;
    assert.equal(sawReconnecting, true);
    assert.equal(reconnectedStatus.mode, 'daemon');
    assert.ok(initCount >= 2);

    await br.shutdown();

    // 5. Handshake failure on bad Unix socket gracefully falls back to managed mode with diagnostic lastDaemonFailure
    badSrv = createMockUnixWsServer(badSock, { rejectUpgrade: true });
    await badSrv.listen();
    process.env.CODEX_APP_SERVER_SOCK = badSock;

    const fbBridge = new bridgeMod.CodexBridge({
      detectCliVersionFn: async () => 'codex-cli 0.180.0',
    });
    let managedSpawnArgs = null;
    fbBridge._spawnAndHandshake = async (args, mode) => {
      managedSpawnArgs = { args, mode };
      fbBridge.mode = mode;
      const fakeChild = new EventEmitter();
      fakeChild.pid = 99999;
      fakeChild.killed = false;
      fakeChild.exitCode = null;
      fakeChild.kill = () => {
        fakeChild.killed = true;
        fakeChild.exitCode = 0;
        fakeChild.emit('exit', 0, null);
      };
      fbBridge.child = fakeChild;
      fbBridge.serverInfo = { userAgent: 'codex-app-server/0.180.0' };
      fbBridge._setStatus('connected', { mode, lastError: null });
      return fbBridge.serverInfo;
    };
    const fbStatus = await fbBridge.connect();
    assert.equal(fbStatus.mode, 'managed');
    assert.equal(fbStatus.state, 'connected');
    assert.deepEqual(managedSpawnArgs, { args: ['app-server', '--listen', 'stdio://'], mode: 'managed' });
    assert.ok(fbStatus.lastDaemonFailure && fbStatus.lastDaemonFailure.includes('Unix WebSocket'));
    await fbBridge.shutdown();
  } finally {
    if (prevSockEnv === undefined) delete process.env.CODEX_APP_SERVER_SOCK;
    else process.env.CODEX_APP_SERVER_SOCK = prevSockEnv;
    try { await br.shutdown(); } catch {}
    if (goodSrv) await goodSrv.close().catch(() => {});
    if (badSrv) await badSrv.close().catch(() => {});
    for (const f of [symSock, realSock, badSock]) {
      try { fs.unlinkSync(f); } catch {}
    }
  }
});

// ============================================================
// 18. sanitizeItemForClient & slimTurnsForClient — Base64 stripping & byte budget
// ============================================================
test('server/index.mjs: strips 64KB JPEG/PNG Base64 from commandExecution and enforces page byte budget', () => {
  const fakeJpegB64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/' + 'AbCdEfGh0123456789+/'.repeat(3275); // ~65.5KB
  const fakePngB64 = 'iVBORw0KGgoAAAANSUhEUgAA' + 'XyZaBc0987654321+/'.repeat(1000);
  const fakeDataUri = `preview: data:image/png;base64,${'AaBbCc123456+/'.repeat(400)} done`;

  const sanitizedJpeg = serverMod.sanitizeItemForClient({
    type: 'commandExecution',
    id: 'exec-jpeg',
    command: 'python dump_frame.py',
    aggregatedOutput: fakeJpegB64,
  });
  assert.equal(sanitizedJpeg._omittedLargeBase64, true);
  assert.ok(sanitizedJpeg.aggregatedOutput.includes('已省略 Base64 图像数据'));
  assert.ok(sanitizedJpeg.aggregatedOutput.length < 200);

  const sanitizedPng = serverMod.sanitizeItemForClient({
    type: 'commandExecution',
    id: 'exec-png',
    command: 'python dump_png.py',
    aggregatedOutput: `before\n${fakePngB64}\nafter`,
  });
  assert.equal(sanitizedPng._omittedLargeBase64, true);
  assert.ok(sanitizedPng.aggregatedOutput.includes('before'));
  assert.ok(sanitizedPng.aggregatedOutput.includes('after'));
  assert.ok(sanitizedPng.aggregatedOutput.length < 300);

  const sanitizedDataUri = serverMod.sanitizeItemForClient({
    type: 'commandExecution',
    id: 'exec-uri',
    command: 'echo uri',
    aggregatedOutput: fakeDataUri,
  });
  assert.equal(sanitizedDataUri._omittedLargeBase64, true);
  assert.ok(sanitizedDataUri.aggregatedOutput.includes('已省略内联图像 Base64 数据'));

  // Long plain text output is head+tail truncated at 12,000 chars while preserving start & end
  const longText = 'HEAD_MARKER_' + 'line of build log 12345\n'.repeat(2000) + '_TAIL_MARKER';
  const sanitizedText = serverMod.sanitizeItemForClient({
    type: 'commandExecution',
    id: 'exec-text',
    command: 'npm test',
    aggregatedOutput: longText,
  });
  assert.equal(sanitizedText._outputTruncated, true);
  assert.ok(sanitizedText.aggregatedOutput.startsWith('HEAD_MARKER_'));
  assert.ok(sanitizedText.aggregatedOutput.endsWith('_TAIL_MARKER'));
  assert.ok(sanitizedText.aggregatedOutput.length < 13_000);

  // Page byte budget compacts older turns while keeping the most recent turns high-fidelity
  const manyTurns = [];
  for (let i = 0; i < 16; i += 1) {
    const items = [];
    for (let j = 0; j < 10; j += 1) {
      items.push({
        type: 'commandExecution',
        id: `t${i}-c${j}`,
        command: `step ${i}-${j}`,
        aggregatedOutput: `TURN_${i}_START ` + 'regular text log line '.repeat(450) + ` TURN_${i}_END`,
      });
    }
    manyTurns.push({ id: `turn-${i}`, items });
  }
  const slimmed = serverMod.slimTurnsForClient(manyTurns, { maxTotalBytes: 400_000 });
  const finalBytes = Buffer.byteLength(JSON.stringify(slimmed), 'utf8');
  assert.ok(finalBytes <= 400_000, `expected <= 400KB, got ${finalBytes}`);
  assert.equal(slimmed[0].items[0]._budgetCompacted, true, 'older turn must be compacted under budget');
  assert.ok(
    slimmed[slimmed.length - 1].items[0].aggregatedOutput.length > slimmed[0].items[0].aggregatedOutput.length,
    'recent turn must keep higher fidelity than older turns',
  );
});
