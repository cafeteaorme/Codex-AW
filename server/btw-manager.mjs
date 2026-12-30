import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import {
  getConfig,
  recordBtwThreadId,
  removeBtwThreadId,
  isBtwThreadId,
  loadBtwStore,
  saveBtwStore,
  deleteBtwStore,
} from './config.mjs';
import { extractThreadSearchText } from './search-index.mjs';

const MAX_BTW_ENTRIES = 80;
const MAX_MAIN_CONTEXT_CHARS = 7500;
const MAX_DELETED_BTW_IDS = 500;

function makeStatusError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function extractMainContextSnippet(thread, liveState = null) {
  const parts = [];
  if (thread?.name || thread?.title) {
    parts.push(`主会话标题: ${thread.name || thread.title}`);
  }
  if (thread?.cwd) {
    parts.push(`工作区目录: ${thread.cwd}`);
  }

  const turns = Array.isArray(thread?.turns) ? thread.turns : [];
  const recentTurns = turns.slice(-6);
  for (const turn of recentTurns) {
    const items = Array.isArray(turn?.items) ? turn.items : [];
    for (const item of items) {
      if (!item) continue;
      if (item.type === 'userMessage') {
        const text = Array.isArray(item.content)
          ? item.content.map((c) => (c?.type === 'text' ? c.text : '')).filter(Boolean).join('\n')
          : String(item.text || '');
        if (text.trim()) parts.push(`[用户] ${text.trim().slice(0, 1200)}`);
      } else if (item.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim()) {
        parts.push(`[助手] ${item.text.trim().slice(0, 1600)}`);
      } else if (item.type === 'plan' && typeof item.text === 'string' && item.text.trim()) {
        parts.push(`[计划] ${item.text.trim().slice(0, 800)}`);
      }
    }
  }

  if (liveState?.streamingItems) {
    for (const it of Object.values(liveState.streamingItems)) {
      if (it?.type === 'agentMessage' && it.text) {
        parts.push(`[助手(进行中)] ${String(it.text).trim().slice(0, 1200)}`);
      }
    }
  }

  let joined = parts.join('\n\n').trim();
  if (!joined && thread) {
    joined = extractThreadSearchText(thread);
  }
  if (joined.length > MAX_MAIN_CONTEXT_CHARS) {
    joined = joined.slice(-MAX_MAIN_CONTEXT_CHARS);
  }
  return joined;
}

function buildBtwDeveloperInstructions(mainContext) {
  const base = [
    '你是主对话的「旁路提问（BTW）」只读研究助手。',
    '核心约束：',
    '1. 严格只读：绝对不要修改任何文件、不要执行有副作用的写操作命令。',
    '2. 回答务求精准、凝练、结构清晰，方便用户直接查阅或一键合并回主对话。',
    '3. 若需引用代码或结论，明确标出文件路径与关键要点。',
  ];
  if (mainContext) {
    base.push('', '以下是主对话的近期上下文摘要，供你理解背景：', '---', mainContext, '---');
  }
  return base.join('\n');
}

export function formatBtwMergePrompt(entries = []) {
  const valid = (Array.isArray(entries) ? entries : []).filter((e) => e && (e.question || e.answer));
  if (valid.length === 0) return '';

  if (valid.length === 1) {
    const e = valid[0];
    return [
      '【旁路提问（BTW）结论参考】',
      `问题：${String(e.question || '').trim()}`,
      '',
      '结论：',
      String(e.answer || '').trim() || '(尚无回答内容)',
      '',
      '请结合以上旁路讨论的结论，继续推进主会话任务。',
    ].join('\n');
  }

  const lines = [
    `【旁路提问（BTW）汇总参考（共 ${valid.length} 轮）】`,
    '',
  ];
  valid.forEach((e, idx) => {
    lines.push(`### ${idx + 1}. ${String(e.question || '').trim()}`);
    lines.push(String(e.answer || '').trim() || '(尚无回答内容)');
    lines.push('');
  });
  lines.push('请结合以上旁路讨论的结论，继续推进主会话任务。');
  return lines.join('\n');
}

export class BtwManager extends EventEmitter {
  constructor(bridge) {
    super();
    this.bridge = bridge;
    // btwCodexThreadId -> { btwId, mainThreadId, btwCodexThreadId, entry }
    this.activeByBtwThread = new Map();
    // mainThreadId -> { btwId, mainThreadId, btwCodexThreadId, entry }
    this.activeByMainThread = new Map();
    // Synchronous lock for mainThreadIds currently starting a BTW turn (before first await)
    this.pendingAskMainThreads = new Set();
    // Recently deleted btwIds so late _finalizeRun never resurrects deleted entries
    this.deletedBtwIds = new Set();
    this._bindBridgeEvents();
  }

  _markDeletedBtwId(btwId) {
    if (!btwId) return;
    const id = String(btwId);
    this.deletedBtwIds.add(id);
    if (this.deletedBtwIds.size > MAX_DELETED_BTW_IDS) {
      const oldest = this.deletedBtwIds.values().next().value;
      if (oldest) this.deletedBtwIds.delete(oldest);
    }
  }

  _emitEvent(payload) {
    this.emit('event', {
      ...payload,
      ts: Date.now(),
    });
  }

  _bindBridgeEvents() {
    if (!this.bridge) return;

    this.bridge.on('item_delta', (ev) => {
      const run = this.activeByBtwThread.get(ev.threadId);
      if (!run) return;
      const delta = typeof ev.delta === 'string' ? ev.delta : '';
      if (!delta) return;

      if (ev.kind === 'agentMessage') {
        run.entry.answer += delta;
        this._emitEvent({
          type: 'btw_delta',
          mainThreadId: run.mainThreadId,
          threadId: run.mainThreadId,
          btwId: run.btwId,
          delta,
        });
      } else if (ev.kind === 'reasoningSummary' || ev.kind === 'reasoningText' || ev.kind === 'reasoningSummaryPart') {
        const piece = ev.kind === 'reasoningSummaryPart' ? '\n' : delta;
        run.entry.reasoning += piece;
        this._emitEvent({
          type: 'btw_reasoning_delta',
          mainThreadId: run.mainThreadId,
          threadId: run.mainThreadId,
          btwId: run.btwId,
          delta: piece,
        });
      }
    });

    this.bridge.on('item_completed', (ev) => {
      const run = this.activeByBtwThread.get(ev.threadId);
      if (!run) return;
      const item = ev.item || {};
      if (item.type === 'agentMessage' && typeof item.text === 'string' && item.text.length >= run.entry.answer.length) {
        run.entry.answer = item.text;
      } else if (item.type === 'reasoning') {
        const sum = Array.isArray(item.summary) ? item.summary.join('\n') : '';
        if (sum && sum.length >= run.entry.reasoning.length) {
          run.entry.reasoning = sum;
        }
      }
    });

    this.bridge.on('turn_completed', (ev) => {
      const run = this.activeByBtwThread.get(ev.threadId);
      if (!run) return;
      const turn = ev.turn || {};

      // Extract fallback final message from turn.items if delta missed anything
      if (!run.entry.answer && Array.isArray(turn.items)) {
        for (let i = turn.items.length - 1; i >= 0; i -= 1) {
          const it = turn.items[i];
          if (it?.type === 'agentMessage' && it.text) {
            run.entry.answer = it.text;
            break;
          }
        }
      }

      const status = turn.status === 'failed'
        ? 'error'
        : (turn.status === 'interrupted' ? 'cancelled' : 'completed');

      run.entry.status = status;
      run.entry.completedAt = new Date().toISOString();
      if (status === 'error') {
        run.entry.error = turn.error?.message || '旁路提问执行失败';
      }

      this._finalizeRun(run);
      if (status === 'error') {
        this._emitEvent({
          type: 'btw_error',
          mainThreadId: run.mainThreadId,
          threadId: run.mainThreadId,
          btwId: run.btwId,
          error: run.entry.error,
          entry: { ...run.entry },
        });
      } else {
        this._emitEvent({
          type: 'btw_completed',
          mainThreadId: run.mainThreadId,
          threadId: run.mainThreadId,
          btwId: run.btwId,
          entry: { ...run.entry },
        });
      }
    });

    this.bridge.on('error', (ev) => {
      const run = this.activeByBtwThread.get(ev.threadId);
      if (!run || ev.willRetry) return;
      run.entry.status = 'error';
      run.entry.error = ev.error?.message || '旁路提问发生错误';
      run.entry.completedAt = new Date().toISOString();
      this._finalizeRun(run);
      this._emitEvent({
        type: 'btw_error',
        mainThreadId: run.mainThreadId,
        threadId: run.mainThreadId,
        btwId: run.btwId,
        error: run.entry.error,
        entry: { ...run.entry },
      });
    });

    // Safety guard: hidden read-only BTW threads must never stall on interactive approvals
    this.bridge.on('approval_requested', (entry) => {
      if (!entry?.threadId) return;
      const isBtw = this.activeByBtwThread.has(entry.threadId)
        || isBtwThreadId(entry.threadId)
        || Boolean(this.bridge.isHiddenThread?.(entry.threadId));
      if (!isBtw) return;
      let resp;
      if (entry.kind === 'user_input') {
        resp = { answers: {} };
      } else if (entry.kind === 'permissions_approval') {
        resp = { permissions: {} };
      } else if (entry.kind === 'mcp_elicitation') {
        resp = { action: 'decline' };
      } else {
        resp = { decision: 'decline' };
      }
      this.bridge.respondToServerRequest(entry.requestId, resp).catch(() => {});
    });

    // Fail active BTW runs cleanly when Codex connection drops so activeByMainThread never wedges
    this.bridge.on('status', (st) => {
      if (!st || (st.state !== 'disconnected' && st.state !== 'reconnecting' && st.state !== 'error')) {
        return;
      }
      if (this.activeByBtwThread.size === 0) return;
      const reason = st.lastError || 'Codex 连接已断开，旁路提问已中止';
      const nowIso = new Date().toISOString();
      for (const run of [...this.activeByBtwThread.values()]) {
        run.entry.status = 'error';
        run.entry.error = reason;
        run.entry.completedAt = nowIso;
        this._finalizeRun(run);
        if (!this.deletedBtwIds.has(run.btwId)) {
          this._emitEvent({
            type: 'btw_error',
            mainThreadId: run.mainThreadId,
            threadId: run.mainThreadId,
            btwId: run.btwId,
            error: run.entry.error,
            entry: { ...run.entry },
          });
        }
      }
    });
  }

  _loadNormalizedStore(mainThreadId) {
    const raw = loadBtwStore(mainThreadId);
    if (!raw || typeof raw !== 'object') {
      return {
        mainThreadId: String(mainThreadId),
        btwCodexThreadId: null,
        cwd: '',
        entries: [],
      };
    }
    return {
      mainThreadId: String(mainThreadId),
      btwCodexThreadId: raw.btwCodexThreadId || null,
      cwd: raw.cwd || '',
      entries: Array.isArray(raw.entries) ? raw.entries : [],
    };
  }

  _persistEntry(mainThreadId, btwCodexThreadId, cwd, entry) {
    const store = this._loadNormalizedStore(mainThreadId);
    if (btwCodexThreadId) store.btwCodexThreadId = btwCodexThreadId;
    if (cwd) store.cwd = cwd;
    const idx = store.entries.findIndex((e) => e && e.btwId === entry.btwId);
    const snapshot = { ...entry };
    if (idx >= 0) {
      store.entries[idx] = snapshot;
    } else {
      store.entries.push(snapshot);
    }
    store.entries = store.entries.slice(-MAX_BTW_ENTRIES);
    saveBtwStore(mainThreadId, store);
    return store;
  }

  _finalizeRun(run) {
    this.activeByBtwThread.delete(run.btwCodexThreadId);
    if (this.activeByMainThread.get(run.mainThreadId)?.btwId === run.btwId) {
      this.activeByMainThread.delete(run.mainThreadId);
    }
    if (this.deletedBtwIds.has(run.btwId)) {
      return;
    }
    this._persistEntry(run.mainThreadId, run.btwCodexThreadId, run.cwd, run.entry);
  }

  getThread(mainThreadId) {
    if (!mainThreadId) {
      return { mainThreadId: '', btwCodexThreadId: null, cwd: '', entries: [] };
    }
    const store = this._loadNormalizedStore(mainThreadId);
    const active = this.activeByMainThread.get(String(mainThreadId));
    const entries = store.entries.map((e) => {
      if (active && e.btwId === active.btwId) {
        return { ...e, ...active.entry };
      }
      return e;
    });
    if (active && !entries.some((e) => e.btwId === active.btwId)) {
      entries.push({ ...active.entry });
    }
    return {
      mainThreadId: String(mainThreadId),
      btwCodexThreadId: store.btwCodexThreadId,
      cwd: store.cwd,
      entries,
    };
  }

  async _ensureBtwCodexThread(mainThreadId, { cwd, model }) {
    const store = this._loadNormalizedStore(mainThreadId);
    let resolvedCwd = cwd || store.cwd || '';
    let mainThreadObj = null;

    try {
      const metaRes = await this.bridge.readThread(mainThreadId, { includeTurns: false });
      mainThreadObj = metaRes?.thread || null;
      if (!resolvedCwd && mainThreadObj?.cwd) {
        resolvedCwd = mainThreadObj.cwd;
      }
      if (mainThreadObj && typeof this.bridge.listThreadTurns === 'function') {
        try {
          const turnsRes = await this.bridge.listThreadTurns(mainThreadId, {
            limit: 6,
            sortDirection: 'desc',
            itemsView: 'full',
          });
          if (Array.isArray(turnsRes?.data) && turnsRes.data.length > 0) {
            mainThreadObj = { ...mainThreadObj, turns: [...turnsRes.data].reverse() };
          }
        } catch {
          // Fallback to legacy full read only when paginated turns API is unavailable
          const fullRes = await this.bridge.readThread(mainThreadId, { includeTurns: true }).catch(() => null);
          if (fullRes?.thread) mainThreadObj = fullRes.thread;
        }
      } else if (mainThreadObj && (!Array.isArray(mainThreadObj.turns) || mainThreadObj.turns.length === 0)) {
        const fullRes = await this.bridge.readThread(mainThreadId, { includeTurns: true }).catch(() => null);
        if (fullRes?.thread) mainThreadObj = fullRes.thread;
      }
    } catch {
      // Main thread might be newly created or not yet persisted; fallback cleanly
    }
    if (!resolvedCwd) {
      resolvedCwd = getConfig().defaultCwd;
    }

    if (store.btwCodexThreadId) {
      this.bridge.markHiddenThread?.(store.btwCodexThreadId);
      recordBtwThreadId(store.btwCodexThreadId);
      try {
        await this.bridge.resumeThread(store.btwCodexThreadId, {
          cwd: resolvedCwd,
          model: model || undefined,
          sandbox: 'read-only',
          approvalPolicy: 'never',
        });
        return { btwCodexThreadId: store.btwCodexThreadId, cwd: resolvedCwd, isNew: false };
      } catch {
        // Dedicated BTW thread was evicted or deleted — spin up a fresh hidden thread below
      }
    }

    const liveState = this.bridge.getThreadLiveState(mainThreadId);
    const mainContext = extractMainContextSnippet(mainThreadObj, liveState);
    const developerInstructions = buildBtwDeveloperInstructions(mainContext);

    const startRes = await this.bridge.startThread({
      cwd: resolvedCwd,
      model: model || undefined,
      sandbox: 'read-only',
      approvalPolicy: 'never',
      developerInstructions,
      serviceName: 'codex-aw-btw',
      _hiddenBtw: true,
    });
    const newId = startRes?.thread?.id;
    if (!newId) {
      throw new Error('创建旁路提问线程失败：Codex 未返回线程 ID');
    }

    // Immediately register as hidden BEFORE saving or returning so main list stays 100% clean
    this.bridge.markHiddenThread?.(newId);
    recordBtwThreadId(newId);
    store.btwCodexThreadId = newId;
    store.cwd = resolvedCwd;
    saveBtwStore(mainThreadId, store);

    return { btwCodexThreadId: newId, cwd: resolvedCwd, isNew: true };
  }

  async ask(mainThreadId, { question, model = '', effort = '', reasoningEffort = '', cwd = '' } = {}) {
    const mid = String(mainThreadId || '').trim();
    if (!mid) throw makeStatusError('mainThreadId 不能为空', 400);
    const cleanQ = String(question || '').trim();
    if (!cleanQ) throw makeStatusError('旁路提问内容不能为空', 400);

    // Synchronous reservation BEFORE any await prevents concurrent double-clicks from spawning 2 hidden threads
    if (this.activeByMainThread.has(mid) || this.pendingAskMainThreads.has(mid)) {
      throw makeStatusError('当前会话已有进行中的旁路提问，请等待完成或先取消', 409);
    }
    this.pendingAskMainThreads.add(mid);

    let btwCodexThreadId;
    let resolvedCwd;
    let chosenModel;
    let chosenEffort;
    try {
      const cfg = getConfig();
      chosenModel = String(model || cfg.defaultModel || '').trim();
      chosenEffort = String(effort || reasoningEffort || 'low').trim();

      const ensured = await this._ensureBtwCodexThread(mid, {
        cwd,
        model: chosenModel,
      });
      btwCodexThreadId = ensured.btwCodexThreadId;
      resolvedCwd = ensured.cwd;
    } finally {
      this.pendingAskMainThreads.delete(mid);
    }

    const btwId = `btw_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const entry = {
      btwId,
      mainThreadId: mid,
      btwCodexThreadId,
      question: cleanQ,
      answer: '',
      reasoning: '',
      status: 'running',
      model: chosenModel,
      effort: chosenEffort,
      turnId: null,
      createdAt: new Date().toISOString(),
      completedAt: null,
      mergedAt: null,
      error: null,
    };

    const run = { btwId, mainThreadId: mid, btwCodexThreadId, cwd: resolvedCwd, entry };
    this.activeByBtwThread.set(btwCodexThreadId, run);
    this.activeByMainThread.set(mid, run);
    this._persistEntry(mid, btwCodexThreadId, resolvedCwd, entry);

    this._emitEvent({
      type: 'btw_started',
      mainThreadId: mid,
      threadId: mid,
      btwId,
      entry: { ...entry },
    });

    try {
      const turnRes = await this.bridge.startTurn(btwCodexThreadId, {
        text: cleanQ,
        cwd: resolvedCwd,
        model: chosenModel || undefined,
        effort: chosenEffort || undefined,
        sandbox: 'read-only',
        approvalPolicy: 'never',
      });
      if (turnRes?.turn?.id) {
        entry.turnId = turnRes.turn.id;
        if (!this.deletedBtwIds.has(btwId)) {
          this._persistEntry(mid, btwCodexThreadId, resolvedCwd, entry);
        }
      }
      return {
        btwId,
        btwCodexThreadId,
        entry: { ...entry },
      };
    } catch (err) {
      entry.status = 'error';
      entry.error = err?.message || '旁路提问启动失败';
      entry.completedAt = new Date().toISOString();
      this._finalizeRun(run);
      if (!this.deletedBtwIds.has(btwId)) {
        this._emitEvent({
          type: 'btw_error',
          mainThreadId: mid,
          threadId: mid,
          btwId,
          error: entry.error,
          entry: { ...entry },
        });
      }
      throw err;
    }
  }

  async cancel(mainThreadId) {
    const mid = String(mainThreadId || '').trim();
    const run = this.activeByMainThread.get(mid);
    if (!run) return { ok: true, cancelled: false };
    try {
      await this.bridge.interruptTurn(run.btwCodexThreadId, run.entry.turnId || undefined);
    } catch {
      // Mark cancelled locally even if turn already finished
      run.entry.status = 'cancelled';
      run.entry.completedAt = new Date().toISOString();
      this._finalizeRun(run);
      this._emitEvent({
        type: 'btw_completed',
        mainThreadId: mid,
        threadId: mid,
        btwId: run.btwId,
        entry: { ...run.entry },
      });
    }
    return { ok: true, cancelled: true, btwId: run.btwId };
  }

  prepareMerge(mainThreadId, { btwIds = null } = {}) {
    const mid = String(mainThreadId || '').trim();
    if (!mid) throw makeStatusError('mainThreadId 不能为空', 400);
    const store = this._loadNormalizedStore(mid);
    const idFilter = Array.isArray(btwIds) && btwIds.length > 0
      ? new Set(btwIds.map((x) => String(x)))
      : null;

    let selected = [];
    if (idFilter) {
      selected = store.entries.filter((e) => e && idFilter.has(e.btwId));
    } else {
      selected = store.entries.filter((e) => e && e.status === 'completed' && !e.mergedAt && e.answer);
      if (selected.length === 0) {
        const lastCompleted = [...store.entries].reverse().find((e) => e && e.answer);
        if (lastCompleted) selected = [lastCompleted];
      }
    }

    if (selected.length === 0) {
      throw makeStatusError('没有可合并的旁路提问记录', 400);
    }

    const prompt = formatBtwMergePrompt(selected);
    const mergedIds = selected.map((e) => e.btwId);
    return {
      prompt,
      mergedIds,
      entries: store.entries,
    };
  }

  removeMergedEntries(mainThreadId, mergedIds = []) {
    const mid = String(mainThreadId || '').trim();
    if (!mid) return [];
    const mergedSet = new Set((Array.isArray(mergedIds) ? mergedIds : []).map((x) => String(x)));
    if (mergedSet.size === 0) {
      return this._loadNormalizedStore(mid).entries;
    }
    const store = this._loadNormalizedStore(mid);
    // Auto-clear merged entries while keeping unmerged and actively running entries intact
    store.entries = store.entries.filter((e) => e && (!mergedSet.has(e.btwId) || e.status === 'running'));
    saveBtwStore(mid, store);

    this._emitEvent({
      type: 'btw_updated',
      mainThreadId: mid,
      threadId: mid,
      entries: store.entries,
      clearedIds: [...mergedSet],
    });
    return store.entries;
  }

  merge(mainThreadId, { btwIds = null, deferClear = false } = {}) {
    const prepared = this.prepareMerge(mainThreadId, { btwIds });
    if (deferClear) {
      return prepared;
    }
    const entries = this.removeMergedEntries(mainThreadId, prepared.mergedIds);
    return {
      prompt: prepared.prompt,
      mergedIds: prepared.mergedIds,
      entries,
    };
  }

  async delete(mainThreadId, btwId = '') {
    const mid = String(mainThreadId || '').trim();
    if (!mid) throw makeStatusError('mainThreadId 不能为空', 400);
    const store = this._loadNormalizedStore(mid);

    if (btwId) {
      const targetId = String(btwId);
      this._markDeletedBtwId(targetId);
      const active = this.activeByMainThread.get(mid);
      if (active && active.btwId === targetId) {
        await this.cancel(mid).catch(() => {});
      }
      const freshStore = this._loadNormalizedStore(mid);
      freshStore.entries = freshStore.entries.filter((e) => e && e.btwId !== targetId);
      saveBtwStore(mid, freshStore);
      this._emitEvent({
        type: 'btw_updated',
        mainThreadId: mid,
        threadId: mid,
        entries: freshStore.entries,
      });
      return freshStore.entries;
    }

    // Clear entire BTW workbench for this main thread
    const active = this.activeByMainThread.get(mid);
    if (active?.btwId) this._markDeletedBtwId(active.btwId);
    for (const e of store.entries) {
      if (e?.btwId) this._markDeletedBtwId(e.btwId);
    }
    if (active) {
      await this.cancel(mid).catch(() => {});
    }
    const hiddenId = store.btwCodexThreadId;
    deleteBtwStore(mid);
    if (hiddenId) {
      try {
        await this.bridge.unsubscribeThread?.(hiddenId).catch(() => {});
        await this.bridge.deleteThread(hiddenId);
        removeBtwThreadId(hiddenId);
      } catch {
        // Keep hidden ID registered if Codex delete failed so it never leaks into main list
      }
    }
    this._emitEvent({
      type: 'btw_updated',
      mainThreadId: mid,
      threadId: mid,
      entries: [],
    });
    return [];
  }
}
