/* ==========================================================================
   Codex AW v1.4.0 — Main Frontend Controller
   Zero external dependencies · 100% Emoji-free · Modern responsive UI compliant
   ========================================================================== */

import { ico } from './icons.js';
import { escapeHtml, renderMarkdown } from './markdown.js';
import { sfx } from './sfx.js';
import { initPokespireUI, SpireUIStack, syncSlidingTabs, triggerStagePush } from './pokespire-ui.js';
import {
  initLocalLinkRuntime,
  onNetworkContextChange,
  refreshNetworkContext,
  renderNetworkSettingsSectionHtml,
  bindNetworkSettingsSection,
  syncSidebarNetworkBadge,
  openLocalFile,
} from './local-link-runtime.js';
import {
  extractTokenUsageSummary,
  formatNumberCompact,
  formatTimeAgo,
  getCopyPayload,
  registerCopyPayload,
  renderApprovalBannerHtml,
  renderDiffLinesHtml,
  renderInspectorTabHtml,
  renderPlanBannerHtml,
  renderRateLimitMiniHtml,
  renderRateLimitPopoverHtml,
  renderSingleCodexItem,
  renderThreadTimelineHtml,
  renderToolsTabHtml,
  renderToolsTabResultsHtml,
  truncateTerminalOutput,
} from './codex-render.js';

const APP_VERSION = '1.4.0';

function isRightOverlayMode() {
  return window.matchMedia('(max-width: 1120px)').matches;
}

function isSidebarOverlayMode() {
  return window.matchMedia('(max-width: 820px), (max-height: 500px) and (orientation: landscape)').matches;
}

const SORT_LABELS = {
  active_pinned_updated: '置顶 + 活跃优先',
  pinned_updated: '置顶 + 最近活动',
  updated: '纯最近活动',
};

const ATTENTION_META = {
  awaiting_permission: { label: '待审批', dotCls: 'awaiting_permission', priority: 0 },
  awaiting_confirm: { label: '待确认', dotCls: 'awaiting_confirm', priority: 1 },
  running: { label: '运行中', dotCls: 'running', priority: 2 },
  idle: { label: '空闲', dotCls: '', priority: 3 },
};

function loadSetFromStorage(key) {
  try {
    const raw = localStorage.getItem(key);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x) : []);
  } catch {
    return new Set();
  }
}

function saveSetToStorage(key, setObj) {
  try {
    localStorage.setItem(key, JSON.stringify(Array.from(setObj || [])));
  } catch {}
}

function normalizeSortMode(raw) {
  if (raw === 'updated' || raw === 'pinned_updated' || raw === 'active_pinned_updated') return raw;
  return 'active_pinned_updated';
}

const PALETTES = [
  { id: 'obsidian', name: '翡翠黑曜石', sub: 'Codex 默认 · 深邃曜石与翡翠终端', theme: 'dark', themeColor: '#070d0f', fullRow: true },
  { id: 'midnight', name: '午夜玻璃', sub: '深海青蓝与极光', theme: 'dark', themeColor: '#0a101d' },
  { id: 'gilded', name: '鎏金黄铜', sub: '暖浓缩咖与 24K 黄铜金', theme: 'dark', themeColor: '#120f0d' },
  { id: 'sky', name: '澄空浅蓝', sub: '日间瓷蓝与樱花粉点缀', theme: 'light', themeColor: '#f4f8fe' },
  { id: 'cream', name: '暖瓷奶油', sub: '杂志温润奶油纸与焦糖棕', theme: 'light', themeColor: '#faf5eb' },
];

const SANDBOX_OPTIONS = [
  {
    id: 'read-only',
    short: '只读',
    title: '只读沙盒 (read-only)',
    desc: '仅允许读取与检索，禁止写入文件或修改工作区。',
    cls: 'is-readonly',
  },
  {
    id: 'workspace-write',
    short: '工作区可写',
    title: '工作区可写 (workspace-write)',
    desc: '允许在当前项目目录内读写与运行常规测试，推荐默认模式。',
    cls: '',
  },
  {
    id: 'danger-full-access',
    short: '完全访问',
    title: '完全访问 (danger-full-access)',
    desc: '解除沙盒隔离，可直接访问全机文件与网络，请谨慎使用。',
    cls: 'is-danger',
    danger: true,
  },
];

const APPROVAL_OPTIONS = [
  {
    id: 'on-request',
    short: '按需审批',
    title: '按需审批 (on-request)',
    desc: '执行高风险命令或越权操作前弹窗请求你批准。',
    cls: '',
  },
  {
    id: 'never',
    short: '全自动',
    title: '全自动免批 (never)',
    desc: '在当前沙盒边界内自动执行，不中断等待人工确认。',
    cls: 'is-warn',
  },
  {
    id: 'untrusted',
    short: '仅信任命令',
    title: '非信任命令审批 (untrusted)',
    desc: '只自动放行已知安全只读命令，其余命令一律询问。',
    cls: '',
  },
  {
    id: 'on-failure',
    short: '失败时审批',
    title: '失败时提权审批 (on-failure)',
    desc: '先在沙盒内尝试运行，失败需提权时再弹出审批卡片。',
    cls: '',
  },
];

const EFFORT_OPTIONS = [
  { id: 'low', label: '低 (low)' },
  { id: 'medium', label: '中 (medium)' },
  { id: 'high', label: '高 (high)' },
  { id: 'xhigh', label: '极高 (xhigh)' },
];

const SLASH_COMMANDS = [
  { cmd: '/fork', desc: '从当前线程分叉出一个新的独立线程' },
  { cmd: '/compact', desc: '压缩当前线程上下文以释放 Token 空间' },
  { cmd: '/revert', desc: '撤回最后一轮对话与模型上下文' },
  { cmd: '/review', desc: '启动 Codex 原生代码审查模式 (Review)' },
  { cmd: '/btw', desc: '打开右侧旁路提问工作台 (不污染主上下文)' },
  { cmd: '/diff', desc: '在右侧监视面板查看当前线程实时 Diff' },
  { cmd: '/plan', desc: '展开或查看当前线程实时执行计划' },
  { cmd: '/clear', desc: '清空输入框草稿与已选附件' },
];

const state = {
  authenticated: false,
  device: null,
  config: null,
  devices: [],
  network: null,
  codexStatus: { state: 'connecting', mode: null },
  models: [],
  skills: [],
  mcpServers: [],
  workbench: { promptTemplates: [], localSkills: [], pinnedCommands: [] },
  workspaces: { defaultCwd: '', pinned: [], recent: [], discovered: [] },
  rateLimits: null,

  threads: [],
  currentThreadId: null,
  currentThread: null,
  streamingByThread: new Map(), // threadId -> { [itemId]: liveItem }
  liveDiffByThread: new Map(),
  livePlanByThread: new Map(),
  liveTokensByThread: new Map(),
  pendingApprovals: [],
  inFlightApprovals: new Set(),
  recentlyResolvedApprovals: new Map(), // reqId -> expiresAtMs (10s TTL)
  questionDrafts: new Map(), // reqId -> { [qId]: { selected: Set, text: '' } }

  // Sidebar filters & prefs
  groupBy: localStorage.getItem('codexlan_grp') || 'project',
  sortBy: normalizeSortMode(localStorage.getItem('codexlan_sort')),
  filterBy: 'all',
  sidebarQuery: '',
  sidebarSearchHits: new Map(), // threadId -> { snippet, title, cwd, updatedAt }
  sidebarSearchTimer: 0,
  collapsedGroups: loadSetFromStorage('codexlan_collapsed_grp'),
  expandedSubthreads: new Set(),

  // View state
  collapseAll: false,
  expandedCards: new Map(),
  expandedDiffs: new Set(),
  visibleTurnLimit: 24,
  planBannerExpanded: false,
  rightOpen: false,
  rightTab: 'files', // files | tools | inspector | btw
  fileTreeCwd: '',
  fileTreeShowHidden: false,
  fileTreeItems: [],
  fileFuzzyQuery: '',
  fileFuzzyResults: null,
  toolsQuery: '',
  favSkills: loadSetFromStorage('codexlan_fav_skills'),
  skillPopoverQuery: '',
  tplPopoverQuery: '',

  // Real-time read-only Git Changes state
  gitStatus: null,
  gitLoading: false,
  gitError: '',
  gitExpandedFiles: new Set(),
  gitDiffCache: new Map(), // filePath -> 'loading' | { diff, added, removed, truncated }
  gitLoadedCwd: '',

  // Composer overrides (current thread or next new thread)
  selectedModel: '',
  selectedEffort: 'medium',
  selectedSandbox: 'workspace-write',
  selectedApproval: 'on-request',
  attachments: [],
  composerMentions: [], // [{ type: 'mention', name, path, relPath }]

  // Inline @ file & $ skill autocomplete
  atSkillMode: null, // 'file' | 'skill' | null
  atSkillTriggerStart: -1,
  atSkillQuery: '',
  atSkillItems: [],
  atSkillActiveIdx: 0,
  atSkillTimer: 0,

  // BTW side-questions
  btwEntries: [],
  btwSelectedIds: new Set(),
  btwLoading: false,
  btwClearConfirm: false,
  btwClearTimer: 0,

  // In-thread search
  chatSearchOpen: false,
  chatSearchQuery: '',
  chatSearchMatches: [],
  chatSearchIdx: -1,

  // Runtime
  sse: null,
  sseReconnectTimer: 0,
  sseHadDisconnect: false,
  sseReconnectCount: 0,
  lastEventId: '',
  clientErrors: [],
  openThreadSeq: 0,
  modalRenderToken: 0,
  sendingPrompt: false,
  optimisticUserTurn: null,
  turnStartedAtByThread: new Map(),
  turnTimerInterval: 0,
  renderRaf: 0,
  renderTimer: 0,
  renderLastTs: 0,
  renderPendingFull: false,
  renderPendingScroll: false,
  pendingPatchItems: new Set(),
  btwRenderTimer: 0,
  unsubNetCtx: null,
  voiceRecognition: null,
  voiceRecording: false,
  toastTimer: 0,
  isNearBottom: true,
  hasUnreadBelow: false,
  activePopover: null,
  toolsLoading: false,
  toolsLoaded: false,
  pendingUpdate: null,
  peerStatus: null,
  peerPollTimer: 0,
  draftCwd: '',
  draftTitle: '',
  pendingHandoff: null,
  dragDepth: 0,
  uiPalette: localStorage.getItem('codexlan_palette') || 'obsidian',
  uiStyle: localStorage.getItem('codexlan_style') || 'pokespire',
  motionTier: localStorage.getItem('codexlan_motion') || 'flagship',
  fontZoom: Number(localStorage.getItem('codexlan_zoom') || '100'),
};

const $ = (id) => document.getElementById(id);

// --- API Helper ---
async function api(path, opts = {}) {
  const fetchOpts = {
    method: opts.method || 'GET',
    credentials: 'same-origin',
    headers: { ...(opts.headers || {}) },
  };
  if (opts.body !== undefined) {
    fetchOpts.headers['Content-Type'] = 'application/json';
    fetchOpts.body = JSON.stringify(opts.body);
  }
  const res = await fetch(path, fetchOpts);
  if (res.status === 401 && !opts.allow401) {
    showLockScreen('会话已过期，请重新输入访问口令');
    throw new Error('Unauthorized');
  }
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || data?.message || `HTTP ${res.status}`);
    return data;
  }
  const txt = await res.text();
  if (!res.ok) throw new Error(txt || `HTTP ${res.status}`);
  return txt;
}

// --- Toast ---
function showToast(msg, isError = false) {
  const el = $('toast');
  if (!el) return;
  clearTimeout(state.toastTimer);
  el.textContent = String(msg || '');
  el.classList.toggle('is-error', Boolean(isError));
  el.classList.remove('hidden');
  state.toastTimer = setTimeout(() => el.classList.add('hidden'), isError ? 3400 : 2200);
}

// --- Theme / Style / Motion / Zoom ---
function applyAppearance({ palette, uiStyle, motionTier, fontZoom } = {}, persist = false) {
  if (palette) {
    const valid = PALETTES.find((p) => p.id === palette) || PALETTES[0];
    state.uiPalette = valid.id;
    document.documentElement.dataset.palette = valid.id;
    document.documentElement.dataset.theme = valid.theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', valid.themeColor);
    try { localStorage.setItem('codexlan_palette', valid.id); } catch {}
  }
  if (uiStyle) {
    state.uiStyle = uiStyle === 'classic' ? 'classic' : 'pokespire';
    document.documentElement.dataset.uiStyle = state.uiStyle;
    try { localStorage.setItem('codexlan_style', state.uiStyle); } catch {}
  }
  if (motionTier) {
    state.motionTier = ['flagship', 'standard', 'minimal'].includes(motionTier) ? motionTier : 'flagship';
    document.documentElement.dataset.motionTier = state.motionTier;
    try { localStorage.setItem('codexlan_motion', state.motionTier); } catch {}
  }
  if (fontZoom !== undefined) {
    const z = Math.max(85, Math.min(130, Number(fontZoom) || 100));
    state.fontZoom = z;
    document.documentElement.style.setProperty('--font-scale', String(z / 100));
    document.documentElement.style.fontSize = `${(z / 100) * 16}px`;
    try { localStorage.setItem('codexlan_zoom', String(z)); } catch {}
  }
  syncSlidingTabs();

  if (persist && state.authenticated) {
    api('api/config', {
      method: 'PATCH',
      body: {
        uiPrefs: {
          theme: state.uiPalette,
          palette: state.uiPalette,
          style: state.uiStyle,
          uiStyle: state.uiStyle,
          motionTier: state.motionTier,
          fontZoom: state.fontZoom,
          sfxEnabled: typeof sfx.isActionEnabled === 'function' ? sfx.isActionEnabled() : sfx.isUiEnabled(),
        },
      },
    }).catch(() => {});
  }
}

// --- Modal System (SpireUIStack + .ps-focus-blur, zero native dialogs) ---
function openModal(title, bodyHtml, onMount = null) {
  const token = ++state.modalRenderToken;
  const overlay = $('modalOverlay');
  $('modalTitle').textContent = title;
  const body = $('modalBody');
  body.innerHTML = bodyHtml;
  overlay.classList.remove('hidden');
  sfx.modalOpen();
  SpireUIStack.push('main-modal', () => closeModal(true));
  if (typeof onMount === 'function') onMount(body);
  return token;
}

function closeModal(fromStack = false) {
  const overlay = $('modalOverlay');
  if (overlay.classList.contains('hidden')) return;
  state.modalRenderToken += 1;
  overlay.classList.add('hidden');
  $('modalBody').innerHTML = '';
  sfx.modalClose();
  if (!fromStack) SpireUIStack.pop('main-modal');
}

function filterResolvedApprovals(list) {
  const now = Date.now();
  for (const [k, exp] of state.recentlyResolvedApprovals.entries()) {
    if (exp <= now) state.recentlyResolvedApprovals.delete(k);
  }
  return (Array.isArray(list) ? list : []).filter((a) => {
    const rid = String(a?.requestId ?? '');
    const exp = state.recentlyResolvedApprovals.get(rid);
    return !exp || exp <= now;
  });
}

function recordClientError(msg) {
  const entry = `${new Date().toISOString().slice(11, 19)} ${String(msg || '').slice(0, 240)}`;
  state.clientErrors.push(entry);
  if (state.clientErrors.length > 20) state.clientErrors.shift();
}

function openConfirmModal({ title, message, confirmLabel = '确认', danger = false, onConfirm }) {
  openModal(
    title,
    `
      <div class="confirm-modal-copy" style="font-size:13.5px;color:var(--text-soft);line-height:1.6;margin-bottom:16px;">${escapeHtml(message)}</div>
      <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;">
        <button type="button" class="btn btn-ghost btn-sm" id="confirmCancelBtn">取消</button>
        <button type="button" class="btn ${danger ? 'approval-btn-deny' : 'btn-primary'} btn-sm" id="confirmOkBtn">${escapeHtml(confirmLabel)}</button>
      </div>
    `,
    (body) => {
      body.querySelector('#confirmCancelBtn')?.addEventListener('click', () => closeModal());
      body.querySelector('#confirmOkBtn')?.addEventListener('click', async () => {
        closeModal();
        await onConfirm?.();
      });
    },
  );
}

function openInputModal({ title, label, value = '', placeholder = '', confirmLabel = '保存', onConfirm }) {
  openModal(
    title,
    `
      <form id="inputModalForm" style="display:flex;flex-direction:column;gap:12px;">
        ${label ? `<label style="font-size:13px;color:var(--text-soft);">${escapeHtml(label)}</label>` : ''}
        <input id="inputModalField" class="global-search-input" type="text" value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}" required />
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          <button type="button" class="btn btn-ghost btn-sm" id="inputModalCancel">取消</button>
          <button type="submit" class="btn btn-primary btn-sm">${escapeHtml(confirmLabel)}</button>
        </div>
      </form>
    `,
    (body) => {
      const inp = body.querySelector('#inputModalField');
      setTimeout(() => { inp?.focus(); inp?.select(); }, 30);
      body.querySelector('#inputModalCancel')?.addEventListener('click', () => closeModal());
      body.querySelector('#inputModalForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const val = inp?.value.trim() || '';
        if (!val) return;
        closeModal();
        await onConfirm?.(val);
      });
    },
  );
}

// --- Lightbox ---
function openLightbox(src) {
  if (!src) return;
  const overlay = $('lightboxOverlay');
  $('lightboxImg').src = src;
  $('lightboxDownload').href = src;
  overlay.classList.remove('hidden');
  SpireUIStack.push('lightbox', () => closeLightbox(true));
}

function closeLightbox(fromStack = false) {
  const overlay = $('lightboxOverlay');
  if (overlay.classList.contains('hidden')) return;
  overlay.classList.add('hidden');
  $('lightboxImg').removeAttribute('src');
  if (!fromStack) SpireUIStack.pop('lightbox');
}

// --- Popovers ---
const POPOVER_IDS = ['slashPopover', 'atSkillPopover', 'skillPopover', 'tplPopover', 'modelPopover', 'sandboxPopover', 'approvalPopover', 'sessionMoreMenu', 'sidebarSortMenu', 'rateLimitPopover'];

function closeAllPopovers(exceptId = null) {
  for (const id of POPOVER_IDS) {
    if (id === exceptId) continue;
    const el = $(id);
    if (el) el.classList.add('hidden');
  }
  if (exceptId !== 'modelPopover') $('modelTierBtn')?.setAttribute('aria-expanded', 'false');
  if (exceptId !== 'sandboxPopover') $('sandboxBtn')?.setAttribute('aria-expanded', 'false');
  if (exceptId !== 'approvalPopover') $('approvalPolicyBtn')?.setAttribute('aria-expanded', 'false');
  if (exceptId !== 'sessionMoreMenu') $('sessionMoreBtn')?.setAttribute('aria-expanded', 'false');
  if (exceptId !== 'sidebarSortMenu') $('sidebarSortBtn')?.setAttribute('aria-expanded', 'false');
  if (exceptId !== 'rateLimitPopover') $('rateLimitMini')?.setAttribute('aria-expanded', 'false');
  if (!exceptId) state.activePopover = null;
}

// --- Auth & Lock Screen ---
function showLockScreen(errMsg = '') {
  state.authenticated = false;
  clearInterval(state.peerPollTimer);
  clearInterval(state.turnTimerInterval);
  state.turnTimerInterval = 0;
  stopVoiceDictation(true);
  if (typeof state.unsubNetCtx === 'function') {
    try { state.unsubNetCtx(); } catch {}
    state.unsubNetCtx = null;
  }
  closeSse();
  $('appShell').classList.add('hidden');
  $('lockScreen').classList.remove('hidden');
  $('loginError').textContent = errMsg;
  setTimeout(() => $('pinInput')?.focus(), 40);
}

function showAppShell() {
  state.authenticated = true;
  $('lockScreen').classList.add('hidden');
  $('appShell').classList.remove('hidden');
  syncSlidingTabs();
}

// --- Connection Mode Pill ---
function renderConnModePill() {
  const pill = $('connModePill');
  const label = $('connModeLabel');
  if (!pill || !label) return;
  const st = state.codexStatus || {};
  pill.classList.remove('mode-daemon', 'mode-managed', 'mode-reconnecting', 'mode-offline');
  if (st.state === 'connected') {
    if (st.mode === 'daemon') {
      pill.classList.add('mode-daemon');
      label.textContent = 'Daemon 共享实时';
    } else {
      pill.classList.add('mode-managed');
      label.textContent = '独立托管';
    }
  } else if (st.state === 'reconnecting' || st.state === 'connecting') {
    pill.classList.add('mode-reconnecting');
    label.textContent = '重连中';
  } else {
    pill.classList.add('mode-offline');
    label.textContent = '未连接';
  }
}

function openConnectionModal() {
  const st = state.codexStatus || {};
  const modeDesc = st.state === 'connected'
    ? (st.mode === 'daemon' ? '已连接到本机共享 Codex App Server Daemon（多终端实时共享状态）' : '已连接到独立托管 codex app-server 子进程')
    : (st.lastError || '尚未建立与 codex app-server 的连接');
  openModal(
    'Codex App Server 连接状态',
    `
      <div class="inspector-section" style="margin-bottom:14px;">
        <div class="tool-row-card">
          <div class="tool-row-main">
            <div class="tool-row-name">当前状态：${escapeHtml(st.state || 'unknown')} (${escapeHtml(st.mode || '无')})</div>
            <div class="tool-row-desc">${escapeHtml(modeDesc)}</div>
            <div class="tool-row-desc" style="margin-top:4px;font-family:var(--font-mono);">PID: ${st.pid || '-'} · 活跃轮次: ${st.activeTurnsCount || 0} · 待审批: ${st.pendingApprovalsCount || 0}</div>
            ${st.daemonSocket ? `<div class="tool-row-desc" style="margin-top:4px;font-family:var(--font-mono);">Daemon Socket: ${escapeHtml(st.daemonSocket)} (${st.daemonSocketExists ? '存在' : '未启动'})</div>` : ''}
          </div>
        </div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;">
        <button type="button" class="btn btn-ghost btn-sm" id="connForceManagedBtn">${ico('terminal', 'ico-xs')} 切独立托管重连</button>
        <button type="button" class="btn btn-primary btn-sm" id="connReconnectBtn">${ico('refresh', 'ico-xs')} 优先共享 Daemon 重连</button>
      </div>
    `,
    (body) => {
      body.querySelector('#connReconnectBtn')?.addEventListener('click', async () => {
        closeModal();
        await triggerReconnect();
      });
      body.querySelector('#connForceManagedBtn')?.addEventListener('click', async () => {
        closeModal();
        await triggerReconnect({ forceMode: 'managed' });
      });
    },
  );
}

async function triggerReconnect(body = {}) {
  try {
    showToast('正在重新连接 Codex App Server...');
    const res = await api('api/codex/reconnect', { method: 'POST', body });
    if (res.status || res.codexStatus) {
      state.codexStatus = res.status || res.codexStatus;
      renderConnModePill();
    }
    showToast('已重新连接 Codex');
    sfx.success();
    await Promise.all([loadThreads(), loadModels(), loadRateLimits()]);
  } catch (err) {
    showToast(`重连失败：${err.message}`, true);
    sfx.error();
  }
}

// --- Thread Helpers & 4-State Attention Semantics ---
function getThreadById(id) {
  return state.threads.find((t) => t.id === id) || null;
}

function getThreadTitle(id) {
  const t = getThreadById(id);
  return t?.title || t?.preview?.slice(0, 32) || (id ? `线程 ${id.slice(0, 8)}` : '未命名线程');
}

function isThreadRunning(thread) {
  if (!thread) return false;
  return Boolean(thread.activeTurnId) || thread.status === 'active' || thread.status === 'running';
}

function getThreadActivityMs(t) {
  if (!t) return 0;
  if (Number.isFinite(t.lastActivityMs) && t.lastActivityMs > 0) return t.lastActivityMs;
  const raw = t.lastActivityAt || t.updatedAt || t.createdAt || 0;
  const n = typeof raw === 'number' ? (raw < 1e12 ? raw * 1000 : raw) : Date.parse(raw);
  return Number.isFinite(n) ? n : 0;
}

function getThreadAttention(thread) {
  if (!thread) return 'idle';
  const tid = thread.id;
  if (tid && Array.isArray(state.pendingApprovals) && state.pendingApprovals.length) {
    let hasPerm = false;
    let hasQuestion = false;
    for (const a of state.pendingApprovals) {
      if (a.threadId !== tid) continue;
      if (a.kind === 'user_input') hasQuestion = true;
      else hasPerm = true;
    }
    if (hasPerm) return 'awaiting_permission';
    if (hasQuestion) return 'awaiting_confirm';
  }
  if (thread.attentionState === 'awaiting_permission' || thread.hasPendingApproval) return 'awaiting_permission';
  if (thread.attentionState === 'awaiting_confirm' || thread.hasPendingQuestion) return 'awaiting_confirm';
  if (isThreadRunning(thread) || thread.attentionState === 'running') return 'running';
  return 'idle';
}

function getActiveWorkspaceCwd() {
  return state.currentThread?.cwd || state.draftCwd || state.workspaces.defaultCwd || '';
}

function getTimeBucketLabel(ms) {
  if (!ms) return '更早';
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startYesterday = startToday - 86400000;
  if (ms >= startToday) return '今天';
  if (ms >= startYesterday) return '昨天';
  return '更早';
}

function syncComposerSettingsFromThread(thread) {
  const cfg = state.config || {};
  state.selectedModel = thread?.model || cfg.defaultModel || state.models[0]?.id || state.models[0]?.model || '';
  state.selectedEffort = thread?.reasoningEffort || thread?.effort || cfg.defaultEffort || 'medium';
  state.selectedSandbox = thread?.sandbox || cfg.defaultSandbox || 'workspace-write';
  state.selectedApproval = thread?.approvalPolicy || cfg.defaultApprovalPolicy || 'on-request';
  renderComposerControls();
}

// --- Per-Thread Draft Cache & Lightweight Draft Mode ---
function getDraftStorageKey(threadId = state.currentThreadId) {
  return threadId ? `codexlan_draft_${threadId}` : 'codexlan_draft_draft';
}

function saveCurrentDraft() {
  const inp = $('promptInput');
  if (!inp) return;
  const key = getDraftStorageKey();
  const val = inp.value || '';
  try {
    if (val.trim()) localStorage.setItem(key, val);
    else localStorage.removeItem(key);
  } catch {}
}

function restoreCurrentDraft() {
  const inp = $('promptInput');
  if (!inp) return;
  const key = getDraftStorageKey();
  let saved = '';
  try {
    saved = localStorage.getItem(key) || '';
  } catch {}
  inp.value = saved;
  autoResizeTextarea(inp);
}

function clearCurrentDraft(threadId = state.currentThreadId) {
  try {
    localStorage.removeItem(getDraftStorageKey(threadId));
  } catch {}
}

function renderDraftBanner() {
  const el = $('draftBanner');
  if (!el) return;
  if (state.currentThreadId || !state.draftCwd || state.pendingHandoff) {
    el.classList.add('hidden');
    el.innerHTML = '';
    return;
  }
  const cwd = state.draftCwd;
  const projName = cwd.split('/').filter(Boolean).pop() || cwd;
  el.innerHTML = `
    <div class="draft-banner-main">
      <span class="pill-badge desktop">${ico('sparkles', 'ico-xs')}<span>草稿模式</span></span>
      <span class="draft-banner-cwd" title="${escapeHtml(cwd)}">${ico('folder', 'ico-xs')}<span>${escapeHtml(projName)}</span></span>
      ${state.draftTitle ? `<span class="draft-banner-title" title="${escapeHtml(state.draftTitle)}">· ${escapeHtml(state.draftTitle)}</span>` : ''}
      <span class="draft-banner-hint">发送首句时再创建真实线程</span>
    </div>
    <div class="draft-banner-actions">
      <button type="button" class="btn btn-ghost btn-xs" data-action="open-new-thread">切换工作区</button>
      <button type="button" class="icon-btn btw-mini-btn" data-action="clear-draft-mode" title="退出草稿模式" aria-label="退出草稿模式">${ico('close', 'ico-xs')}</button>
    </div>
  `;
  el.classList.remove('hidden');
}

function enterDraftMode({ cwd = '', title = '', preserveHandoff = false } = {}) {
  saveCurrentDraft();
  const targetCwd = cwd || state.currentThread?.cwd || state.draftCwd || state.workspaces.defaultCwd || '';
  state.currentThreadId = null;
  state.currentThread = null;
  state.draftCwd = targetCwd;
  state.draftTitle = title || '';
  if (!preserveHandoff) {
    state.pendingHandoff = null;
  }
  state.btwEntries = [];
  state.btwSelectedIds.clear();
  state.composerMentions = [];
  if (targetCwd) state.fileTreeCwd = targetCwd;
  closeAllPopovers();
  if (isSidebarOverlayMode()) closeMobileSidebar();

  renderSidebar();
  renderTopbar();
  renderApprovalBanner();
  renderPlanBanner();
  renderDraftBanner();
  renderHandoffBanner();
  renderChatCanvas(false);
  renderComposerControls();
  syncBtwTriggerUi();
  if (!preserveHandoff) restoreCurrentDraft();
  loadGitStatus({ force: false });
  setTimeout(() => $('promptInput')?.focus(), 40);
}

// --- Sidebar Live FTS5 Search Debounce ---
function scheduleSidebarFullTextSearch(rawQuery) {
  clearTimeout(state.sidebarSearchTimer);
  const q = String(rawQuery || '').trim();
  if (!q) {
    if (state.sidebarSearchHits.size) {
      state.sidebarSearchHits.clear();
      renderSidebar();
    }
    return;
  }
  state.sidebarSearchTimer = setTimeout(async () => {
    try {
      const res = await api(`api/search?q=${encodeURIComponent(q)}&limit=30`);
      if (state.sidebarQuery.trim() !== q) return;
      const hits = new Map();
      for (const r of res.results || []) {
        if (!r?.threadId) continue;
        hits.set(r.threadId, {
          threadId: r.threadId,
          title: r.title || '',
          cwd: r.cwd || '',
          snippet: r.snippet || r.matchSnippet || '',
          updatedAt: r.updatedAt || '',
        });
      }
      state.sidebarSearchHits = hits;
      renderSidebar();
    } catch {}
  }, 280);
}

// --- Active Tasks Overview Modal ---
function openActiveTasksModal() {
  const activePool = state.threads.filter((t) => !t.archived);
  const currentThread = activePool.find((t) => t.id === state.currentThreadId) || null;
  const others = activePool
    .filter((t) => t.id !== state.currentThreadId && getThreadAttention(t) !== 'idle')
    .sort((a, b) => {
      const pa = ATTENTION_META[getThreadAttention(a)].priority;
      const pb = ATTENTION_META[getThreadAttention(b)].priority;
      if (pa !== pb) return pa - pb;
      return getThreadActivityMs(b) - getThreadActivityMs(a);
    });

  const renderTaskRow = (t, isCurrent = false) => {
    const att = getThreadAttention(t);
    const meta = ATTENTION_META[att];
    const title = t.title || t.preview?.slice(0, 44) || `线程 ${t.id.slice(0, 8)}`;
    const proj = t.projectName || (t.cwd ? t.cwd.split('/').filter(Boolean).pop() : '默认目录');
    const timeStr = formatTimeAgo(t.lastActivityAt || t.updatedAt || t.createdAt);
    return `
      <button type="button" class="session-item task-modal-row ${isCurrent ? 'active is-current' : ''}" data-modal-jump-thread="${escapeHtml(t.id)}">
        <div class="session-item-top">
          <span class="dot ${meta.dotCls}"></span>
          <span class="session-item-title">${escapeHtml(title)}</span>
          ${isCurrent ? '<span class="session-current-tag">当前</span>' : ''}
          <span class="session-state-tag ${att}">${meta.label}</span>
        </div>
        <div class="session-item-meta">
          <span class="session-meta-left">${escapeHtml(proj)}${t.queuedCount > 0 ? ` · 队列 ${t.queuedCount}` : ''}</span>
          <span>${escapeHtml(timeStr)}</span>
        </div>
      </button>
    `;
  };

  const rows = [];
  if (currentThread) rows.push(renderTaskRow(currentThread, true));
  for (const t of others) rows.push(renderTaskRow(t, false));

  const activeTotal = activePool.filter((t) => getThreadAttention(t) !== 'idle').length;
  openModal(
    '进行中与待处理线程',
    rows.length
      ? `
        <div class="card-block">
          <div class="row-between">
            <strong style="font-size:13px;">状态总览（当前线程置顶 · 共 ${activeTotal} 个进行中/待处理）</strong>
          </div>
          ${rows.join('')}
        </div>
      `
      : '<div style="color:var(--text-muted);font-size:13.5px;padding:12px 4px;">当前所有线程均处于空闲状态。</div>',
    (body) => {
      body.querySelectorAll('[data-modal-jump-thread]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const tid = btn.dataset.modalJumpThread;
          closeModal();
          if (tid) openThread(tid);
        });
      });
    },
  );
}

// --- Sidebar Quick Hover Pin / Star ---
async function quickToggleThreadFlag(threadId, field) {
  if (!threadId || (field !== 'pinned' && field !== 'starred')) return;
  const hit = getThreadById(threadId);
  const nextVal = !Boolean(hit?.[field]);
  try {
    const res = await api(`api/threads/${encodeURIComponent(threadId)}`, {
      method: 'PATCH',
      body: { [field]: nextVal },
    });
    if (hit) Object.assign(hit, res.thread || { [field]: nextVal });
    if (state.currentThread && state.currentThread.id === threadId) {
      state.currentThread[field] = nextVal;
      renderTopbar();
    }
    sfx.toggle(nextVal);
    renderSidebar();
    showToast(field === 'pinned' ? (nextVal ? '已置顶线程' : '已取消置顶') : (nextVal ? '已添加星标' : '已取消星标'));
  } catch (err) {
    sfx.error();
    showToast(`操作失败：${err.message}`, true);
  }
}

// --- Auto-Expand & Scroll Active Session into View ---
function focusActiveSessionInSidebar() {
  const tid = state.currentThreadId;
  if (!tid) return;
  const activeItem = getThreadById(tid);
  let needRerender = false;
  if (activeItem) {
    if (activeItem.parentThreadId && !state.expandedSubthreads.has(activeItem.parentThreadId)) {
      state.expandedSubthreads.add(activeItem.parentThreadId);
      needRerender = true;
    }
    if (state.groupBy === 'project') {
      const targetForGroup = (activeItem.parentThreadId && getThreadById(activeItem.parentThreadId)) || activeItem;
      const isPinnedMode = state.sortBy === 'active_pinned_updated' || state.sortBy === 'pinned_updated';
      const grpKey = (isPinnedMode && state.filterBy !== 'archived' && targetForGroup.pinned)
        ? '__pinned__'
        : (targetForGroup.cwd || '__default__');
      if (state.collapsedGroups.has(grpKey)) {
        state.collapsedGroups.delete(grpKey);
        saveSetToStorage('codexlan_collapsed_grp', state.collapsedGroups);
        needRerender = true;
      }
    }
  }
  if (needRerender) renderSidebar();
  requestAnimationFrame(() => {
    const activeEl = $('sidebarList')?.querySelector('.session-item.active, .sidebar-subthread-item.active');
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  });
}

function syncSortControlUi() {
  const mode = normalizeSortMode(state.sortBy);
  state.sortBy = mode;
  const lbl = $('sidebarSortLabel');
  if (lbl) lbl.textContent = SORT_LABELS[mode] || SORT_LABELS.active_pinned_updated;
  const menu = $('sidebarSortMenu');
  if (menu) {
    menu.querySelectorAll('[data-sort-val]').forEach((opt) => {
      const hit = opt.dataset.sortVal === mode;
      opt.classList.toggle('active', hit);
      opt.setAttribute('aria-selected', hit ? 'true' : 'false');
    });
  }
}

// --- Render Sidebar (4-State + 3-Tier Activity Sort + Sub-Thread Folding + Live FTS5) ---
function renderSidebar() {
  const listEl = $('sidebarList');
  if (!listEl) return;
  syncSortControlUi();

  const q = state.sidebarQuery.trim().toLowerCase();
  const sortMode = state.sortBy;
  const nonArchived = state.threads.filter((t) => !t.archived);

  // Build parent -> child map from state.threads + summary.childThreads
  const byId = new Map(state.threads.map((t) => [t.id, t]));
  const childrenByParent = new Map();
  const registerChild = (parentId, childObj) => {
    if (!parentId || !childObj?.id || parentId === childObj.id) return;
    if (!childrenByParent.has(parentId)) childrenByParent.set(parentId, new Map());
    const map = childrenByParent.get(parentId);
    const full = byId.get(childObj.id);
    map.set(childObj.id, full ? { ...childObj, ...full } : childObj);
  };
  for (const t of state.threads) {
    if (t.parentThreadId) registerChild(t.parentThreadId, t);
    if (Array.isArray(t.childThreads)) {
      for (const c of t.childThreads) registerChild(t.id, c);
    }
  }

  // Update 4-state filter chips & topbar activeTasksPill
  const permCount = nonArchived.filter((t) => getThreadAttention(t) === 'awaiting_permission').length;
  const confirmCount = nonArchived.filter((t) => getThreadAttention(t) === 'awaiting_confirm').length;
  const runCount = nonArchived.filter((t) => getThreadAttention(t) === 'running').length;
  const activeTotal = permCount + confirmCount + runCount;
  const pendingTotal = permCount + confirmCount;

  const runChip = $('filterRunningChip');
  if (runChip) runChip.textContent = activeTotal > 0 ? `进行中 (${activeTotal})` : '进行中';
  const appChip = $('filterApprovalChip');
  if (appChip) appChip.textContent = pendingTotal > 0 ? `待审批 (${pendingTotal})` : '待审批';

  const activePill = $('activeTasksPill');
  if (activePill) {
    if (activeTotal === 0) {
      activePill.classList.add('hidden');
    } else {
      activePill.classList.remove('hidden', 'live', 'warn', 'confirm');
      const parts = [];
      if (permCount > 0) parts.push(`${permCount} 待审批`);
      if (confirmCount > 0) parts.push(`${confirmCount} 待确认`);
      if (runCount > 0) parts.push(`${runCount} 运行中`);
      let dotCls = 'running';
      if (permCount > 0) {
        activePill.classList.add('warn');
        dotCls = 'awaiting_permission';
      } else if (confirmCount > 0) {
        activePill.classList.add('confirm');
        dotCls = 'awaiting_confirm';
      } else {
        activePill.classList.add('live');
      }
      activePill.innerHTML = `<span class="dot ${dotCls}"></span><span>${parts.join(' · ')}</span>`;
    }
  }

  // Filter + merge FTS5 full-text search hits
  const pool = [...state.threads];
  const existingIds = new Set(pool.map((t) => t.id));
  if (q && state.filterBy === 'all' && state.sidebarSearchHits.size) {
    for (const [tid, hit] of state.sidebarSearchHits.entries()) {
      if (existingIds.has(tid)) continue;
      pool.push({
        id: tid,
        title: hit.title || `线程 ${tid.slice(0, 8)}`,
        cwd: hit.cwd || '',
        projectName: hit.cwd ? (hit.cwd.split('/').filter(Boolean).pop() || '') : '',
        updatedAt: hit.updatedAt || '',
        lastActivityAt: hit.updatedAt || '',
        archived: false,
        matchSnippet: hit.snippet || '',
      });
    }
  }

  let items = pool.filter((t) => {
    if (state.filterBy === 'archived') {
      if (!t.archived) return false;
    } else if (t.archived) {
      return false;
    }
    const att = getThreadAttention(t);
    if (state.filterBy === 'running' && att === 'idle') return false;
    if (state.filterBy === 'approval' && att !== 'awaiting_permission' && att !== 'awaiting_confirm') return false;
    if (state.filterBy === 'starred' && !t.starred) return false;
    if (q) {
      const ftsHit = state.sidebarSearchHits.get(t.id);
      const hay = `${t.title || ''} ${t.projectName || ''} ${t.cwd || ''} ${t.preview || ''}`.toLowerCase();
      if (!hay.includes(q) && !ftsHit) return false;
    }
    return true;
  });

  // Sub-thread folding: hide child threads from top-level clutter when parent is visible & not searching/filtering specifically
  const shouldFoldSubthreads = !q && state.filterBy === 'all';
  if (shouldFoldSubthreads) {
    const visibleIds = new Set(items.map((t) => t.id));
    items = items.filter((t) => !(t.parentThreadId && visibleIds.has(t.parentThreadId)));
  }

  const compareThreads = (a, b, { respectPin = false, activeFirst = false } = {}) => {
    if (respectPin && Boolean(a.pinned) !== Boolean(b.pinned)) {
      return a.pinned ? -1 : 1;
    }
    if (activeFirst) {
      const pa = ATTENTION_META[getThreadAttention(a)].priority;
      const pb = ATTENTION_META[getThreadAttention(b)].priority;
      if (pa !== pb) return pa - pb;
    }
    return getThreadActivityMs(b) - getThreadActivityMs(a);
  };

  items.sort((a, b) => compareThreads(a, b, {
    respectPin: sortMode !== 'updated',
    activeFirst: sortMode === 'active_pinned_updated',
  }));

  if (!items.length) {
    listEl.innerHTML = `
      <div class="empty-hint" style="padding:26px 14px;text-align:center;">
        ${q ? '未找到匹配线程，按回车可全局检索历史正文' : '暂无线程，点击右上角「新建」开启 Codex 编码'}
      </div>
    `;
    syncSlidingTabs($('sidebar'));
    return;
  }

  const renderRow = (t) => {
    const active = t.id === state.currentThreadId;
    const att = getThreadAttention(t);
    const meta = ATTENTION_META[att];
    const timeStr = formatTimeAgo(t.lastActivityAt || t.updatedAt || t.createdAt);
    const title = t.title || t.preview?.slice(0, 42) || `线程 ${t.id.slice(0, 8)}`;
    const tagHtml = att !== 'idle'
      ? `<span class="session-state-tag ${att}">${meta.label}</span>`
      : '';
    const queueBadge = t.queuedCount > 0 ? `<span class="session-state-tag awaiting_confirm">队列 ${t.queuedCount}</span>` : '';
    const currentTag = active ? '<span class="session-current-tag">当前</span>' : '';
    const pinIcon = t.pinned ? `<span class="session-flag">${ico('pin', 'ico-xs')}</span>` : '';
    const starIcon = t.starred ? `<span class="session-flag star-active" style="display:inline-flex;">${ico('starFilled', 'ico-xs')}</span>` : '';
    const snippetText = q ? (state.sidebarSearchHits.get(t.id)?.snippet || t.matchSnippet || '') : '';
    const snippetHtml = snippetText ? `<div class="session-snippet">${escapeHtml(snippetText)}</div>` : '';

    // Expandable child sub-threads pill & inline drawer
    const childMap = childrenByParent.get(t.id);
    const childList = childMap ? Array.from(childMap.values()).sort((a, b) => getThreadActivityMs(b) - getThreadActivityMs(a)) : [];
    const childCount = childList.length || Number(t.childThreadCount || 0);
    const subExpanded = state.expandedSubthreads.has(t.id);
    const hasActiveChild = childList.some((c) => c.id === state.currentThreadId);
    const subToggleHtml = childCount > 0 && shouldFoldSubthreads
      ? `
        <button type="button" class="subthread-fold-pill${subExpanded ? ' is-open' : ''}${hasActiveChild ? ' has-active' : ''}" data-action="toggle-subthreads" data-thread-id="${escapeHtml(t.id)}" aria-expanded="${subExpanded ? 'true' : 'false'}" title="展开或收起派生子线程">
          ${ico('gitBranch', 'ico-xs')}
          <span>${childCount} 子线程</span>
          ${ico(subExpanded ? 'chevronDown' : 'chevronRight', 'ico-xs')}
        </button>
      `
      : '';

    const subListHtml = subExpanded && childList.length && shouldFoldSubthreads
      ? `
        <div class="sidebar-subthread-list">
          ${childList.map((c) => {
            const cActive = c.id === state.currentThreadId;
            const cAtt = getThreadAttention(c);
            const cMeta = ATTENTION_META[cAtt];
            const cTitle = c.title || c.agentNickname || `子线程 ${String(c.id).slice(0, 8)}`;
            return `
              <button type="button" class="sidebar-subthread-item${cActive ? ' active' : ''}" data-action="select-thread" data-thread-id="${escapeHtml(c.id)}" title="${escapeHtml(cTitle)}">
                <span class="dot ${cMeta.dotCls}"></span>
                <span class="sidebar-subthread-title">${escapeHtml(cTitle)}</span>
                ${c.agentRole ? `<span class="sidebar-subthread-role">${escapeHtml(c.agentRole)}</span>` : ''}
                ${cActive ? '<span class="session-current-tag">当前</span>' : ''}
              </button>
            `;
          }).join('')}
        </div>
      `
      : '';

    const projLabel = t.projectName || (t.cwd ? t.cwd.split('/').filter(Boolean).pop() : '默认目录') || '默认目录';
    let metaLeftHtml = '';
    if (att !== 'idle') {
      metaLeftHtml = `${tagHtml}${state.groupBy === 'all' ? `<span class="session-meta-sep">·</span><span>${escapeHtml(projLabel)}</span>` : ''}`;
    } else if (state.groupBy === 'all') {
      metaLeftHtml = `<span>${escapeHtml(projLabel)}</span>`;
    } else if (t.model) {
      metaLeftHtml = `<span>${escapeHtml(t.model)}</span>`;
    } else {
      metaLeftHtml = `<span>${escapeHtml(projLabel)}</span>`;
    }
    if (queueBadge) metaLeftHtml += queueBadge;

    return `
      <div class="session-item-row">
        <div class="session-item${active ? ' active' : ''}${att === 'running' ? ' is-running' : ''}" data-action="select-thread" data-thread-id="${escapeHtml(t.id)}" role="button" tabindex="0"${active ? ' aria-current="page"' : ''}>
          <div class="session-item-top">
            <span class="dot ${meta.dotCls}"></span>
            ${pinIcon}${starIcon}
            <span class="session-item-title" title="${escapeHtml(title)}">${escapeHtml(title)}</span>
            ${currentTag}
          </div>
          ${snippetHtml}
          <div class="session-item-meta">
            <span class="session-meta-left">${metaLeftHtml}</span>
            <span>${escapeHtml(timeStr)}</span>
            ${t.sandbox === 'danger-full-access' ? '<span class="danger-pill-tag" style="padding:0 5px;">全权限</span>' : ''}
          </div>
          ${subToggleHtml}
        </div>
        <div class="session-hover-actions" role="group" aria-label="快捷操作">
          <button type="button" class="session-hover-btn${t.pinned ? ' active' : ''}" data-action="quick-pin-thread" data-thread-id="${escapeHtml(t.id)}" title="${t.pinned ? '取消置顶' : '置顶线程'}" aria-label="${t.pinned ? '取消置顶' : '置顶线程'}">${ico('pin', 'ico-xs')}</button>
          <button type="button" class="session-hover-btn${t.starred ? ' active star-active' : ''}" data-action="quick-star-thread" data-thread-id="${escapeHtml(t.id)}" title="${t.starred ? '取消星标' : '添加星标'}" aria-label="${t.starred ? '取消星标' : '添加星标'}">${ico(t.starred ? 'starFilled' : 'star', 'ico-xs')}</button>
        </div>
        ${subListHtml}
      </div>
    `;
  };

  // --- Group Mode: ALL (Buckets by Sort Tier) ---
  if (state.groupBy === 'all') {
    const bucketOrder = sortMode === 'active_pinned_updated'
      ? ['置顶', '活跃中', '今天', '昨天', '更早']
      : (sortMode === 'pinned_updated' ? ['置顶', '今天', '昨天', '更早'] : ['今天', '昨天', '更早']);
    const buckets = new Map(bucketOrder.map((k) => [k, []]));

    for (const t of items) {
      const att = getThreadAttention(t);
      const ms = getThreadActivityMs(t);
      let bKey;
      if (sortMode !== 'updated' && state.filterBy !== 'archived' && t.pinned) {
        bKey = '置顶';
      } else if (sortMode === 'active_pinned_updated' && att !== 'idle') {
        bKey = '活跃中';
      } else {
        bKey = getTimeBucketLabel(ms);
      }
      if (!buckets.has(bKey)) buckets.set(bKey, []);
      buckets.get(bKey).push(t);
    }

    const html = [];
    for (const [label, list] of buckets.entries()) {
      if (!list.length) continue;
      if (label === '活跃中' || (label === '置顶' && sortMode === 'active_pinned_updated')) {
        list.sort((a, b) => compareThreads(a, b, { activeFirst: true }));
      } else {
        list.sort((a, b) => getThreadActivityMs(b) - getThreadActivityMs(a));
      }
      html.push(`<div class="list-section-head"><span>${escapeHtml(label)}</span><span>${list.length}</span></div>`);
      html.push(list.map(renderRow).join(''));
    }
    listEl.innerHTML = html.join('');
    syncSlidingTabs($('sidebar'));
    return;
  }

  // --- Group Mode: BY PROJECT (Standalone Pinned Group + Activity-Aware Project Sorting) ---
  const html = [];
  let remaining = items;
  const usePinnedGroup = (sortMode === 'active_pinned_updated' || sortMode === 'pinned_updated') && state.filterBy !== 'archived';
  if (usePinnedGroup) {
    const pinnedItems = items.filter((t) => t.pinned);
    if (pinnedItems.length) {
      remaining = items.filter((t) => !t.pinned);
      pinnedItems.sort((a, b) => compareThreads(a, b, { activeFirst: sortMode === 'active_pinned_updated' }));
      const isOpen = !state.collapsedGroups.has('__pinned__') || Boolean(q);
      const hasActivePinned = pinnedItems.some((t) => t.id === state.currentThreadId || (childrenByParent.get(t.id)?.has(state.currentThreadId)));
      html.push(`
        <div class="proj-group${isOpen ? ' open' : ''}${hasActivePinned ? ' has-active' : ''}">
          <div class="proj-group-head">
            <button type="button" class="proj-group-toggle" data-action="toggle-project-group" data-group-key="__pinned__">
              ${ico('chevronRight', 'ico-xs proj-group-chevron')}
              ${ico('pin', 'ico-xs')}
              <span class="proj-group-name">置顶会话</span>
              ${hasActivePinned && !isOpen ? '<span class="proj-active-dot" title="包含当前线程"></span>' : ''}
              <span class="proj-group-count">${pinnedItems.length}</span>
            </button>
          </div>
          <div class="proj-group-body">${pinnedItems.map(renderRow).join('')}</div>
        </div>
      `);
    }
  }

  const groups = new Map();
  for (const t of remaining) {
    const key = t.cwd || '__default__';
    const label = t.projectName || (t.cwd ? t.cwd.split('/').filter(Boolean).pop() : '未指定目录') || '未指定目录';
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        label,
        cwd: t.cwd || '',
        threads: [],
        latestMs: 0,
        hasActiveState: false,
        minPriority: 99,
      });
    }
    const g = groups.get(key);
    g.threads.push(t);
    const ms = getThreadActivityMs(t);
    if (ms > g.latestMs) g.latestMs = ms;
    const att = getThreadAttention(t);
    const prio = ATTENTION_META[att].priority;
    if (prio < g.minPriority) g.minPriority = prio;
    if (att !== 'idle') g.hasActiveState = true;
  }

  const projGroups = Array.from(groups.values());
  for (const g of projGroups) {
    g.threads.sort((a, b) => compareThreads(a, b, { activeFirst: sortMode === 'active_pinned_updated' }));
  }
  projGroups.sort((a, b) => {
    if (sortMode === 'active_pinned_updated') {
      if (a.hasActiveState !== b.hasActiveState) return a.hasActiveState ? -1 : 1;
      if (a.hasActiveState && b.hasActiveState && a.minPriority !== b.minPriority) {
        return a.minPriority - b.minPriority;
      }
    }
    if (a.key === '__default__' && b.key !== '__default__') return 1;
    if (b.key === '__default__' && a.key !== '__default__') return -1;
    return b.latestMs - a.latestMs;
  });

  for (const g of projGroups) {
    const hasCurrentThread = g.threads.some((t) => t.id === state.currentThreadId || (childrenByParent.get(t.id)?.has(state.currentThreadId)));
    const isOpen = !state.collapsedGroups.has(g.key) || Boolean(q);
    const addBtn = g.cwd
      ? `<button type="button" class="proj-group-add" data-action="quick-draft-cwd" data-cwd="${escapeHtml(g.cwd)}" title="在 ${escapeHtml(g.label)} 新建草稿" aria-label="在 ${escapeHtml(g.label)} 新建">${ico('plus', 'ico-xs')}</button>`
      : '';
    html.push(`
      <div class="proj-group${isOpen ? ' open' : ''}${hasCurrentThread ? ' has-active' : ''}">
        <div class="proj-group-head">
          <button type="button" class="proj-group-toggle" data-action="toggle-project-group" data-group-key="${escapeHtml(g.key)}">
            ${ico('chevronRight', 'ico-xs proj-group-chevron')}
            ${ico('folder', 'ico-xs')}
            <span class="proj-group-name" title="${escapeHtml(g.cwd || g.label)}">${escapeHtml(g.label)}</span>
            ${hasCurrentThread && !isOpen ? '<span class="proj-active-dot" title="包含当前线程"></span>' : ''}
            <span class="proj-group-count">${g.threads.length}</span>
          </button>
          ${addBtn}
        </div>
        <div class="proj-group-body">${g.threads.map(renderRow).join('')}</div>
      </div>
    `);
  }
  listEl.innerHTML = html.join('');
  syncSlidingTabs($('sidebar'));
}

// --- Render Topbar & Session More Menu ---
function renderTopbarGitButton() {
  const btn = $('gitChangesTopBtn');
  if (!btn) return;
  const gs = state.gitStatus;
  if (!gs || !gs.isGitRepo) {
    btn.classList.add('hidden');
    return;
  }
  const count = Array.isArray(gs.files) ? gs.files.length : 0;
  btn.classList.remove('hidden', 'confirm', 'live');
  if (count > 0) {
    btn.classList.add('confirm');
    btn.innerHTML = `${ico('gitBranch', 'ico-xs')}<span class="topbar-git-text">Git ${count}</span>`;
    btn.title = `分支 ${gs.branch || 'HEAD'} · ${count} 个未提交变更 (+${gs.totalAdded || 0} / -${gs.totalRemoved || 0})`;
  } else {
    btn.innerHTML = `${ico('gitBranch', 'ico-xs')}<span class="topbar-git-text">${escapeHtml(gs.branch || 'Git')}</span>`;
    btn.title = `分支 ${gs.branch || 'HEAD'} · 工作区干净`;
  }
}

function renderTopbar() {
  const t = state.currentThread || getThreadById(state.currentThreadId);
  const titleEl = $('stageTitle');
  const subEl = $('stageSub');
  const moreWrap = $('sessionMoreWrap');
  const backBtn = $('backParentBtn');

  renderTopbarGitButton();

  if (!t) {
    backBtn?.classList.add('hidden');
    titleEl.textContent = state.draftTitle || (state.draftCwd ? '新建编码草稿' : 'Codex AW');
    const targetCwd = state.draftCwd || state.workspaces.defaultCwd;
    subEl.textContent = targetCwd
      ? `${state.draftCwd ? '草稿工作区' : '默认工作区'}：${targetCwd}`
      : '选择左侧线程或新建编码任务';
    moreWrap?.classList.add('hidden');
    return;
  }

  // Back to parent thread button for child sub-threads
  const parentId = t.parentThreadId || '';
  if (backBtn) {
    if (parentId) {
      backBtn.classList.remove('hidden');
      backBtn.dataset.parentThreadId = parentId;
      backBtn.innerHTML = `${ico('arrowLeft', 'ico-xs')}<span>返回父线程</span>`;
      backBtn.title = `返回父线程：${getThreadTitle(parentId)}`;
    } else {
      backBtn.classList.add('hidden');
      backBtn.dataset.parentThreadId = '';
    }
  }

  titleEl.textContent = t.title || t.preview?.slice(0, 46) || `线程 ${t.id.slice(0, 8)}`;
  const proj = t.projectName || (t.cwd ? t.cwd.split('/').filter(Boolean).pop() : '默认目录');
  const att = getThreadAttention(t);
  const meta = ATTENTION_META[att];
  const sbMeta = SANDBOX_OPTIONS.find((s) => s.id === (t.sandbox || state.selectedSandbox)) || SANDBOX_OPTIONS[1];
  const isRun = isThreadRunning(t);
  const elapsedText = isRun ? formatTurnElapsed(t.id) : '';
  subEl.innerHTML = `
    <span class="topbar-sub-state"><span class="dot ${meta.dotCls}"></span> ${escapeHtml(att === 'idle' ? '就绪' : meta.label)}${isRun ? ` <span id="turnElapsedBadge" class="turn-elapsed-badge">${escapeHtml(elapsedText || '0s')}</span>` : ''}</span>
    <span class="topbar-sub-sep">·</span>
    <span>${escapeHtml(proj)}</span>
    <span class="topbar-sub-sep">·</span>
    <span>${escapeHtml(t.model || state.selectedModel || '默认模型')}</span>
    <span class="topbar-sub-sep">·</span>
    <span${sbMeta.danger ? ' style="color:var(--danger);font-weight:700;"' : ''}>${escapeHtml(sbMeta.short)}</span>
  `;
  syncTurnElapsedTimer();
  moreWrap?.classList.remove('hidden');

  const menu = $('sessionMoreMenu');
  if (menu) {
    menu.innerHTML = `
      <div class="session-more-meta">
        <span class="session-more-folder" title="${escapeHtml(t.cwd || '')}">${ico('folder', 'ico-xs')} ${escapeHtml(proj)}</span>
        <span>${escapeHtml(t.id.slice(0, 8))}</span>
      </div>
      <div class="session-more-sep"></div>
      <button type="button" class="session-more-item" data-action="open-chat-search">${ico('search', 'ico-sm')}<span>线程内搜索 (Cmd+Shift+F)</span></button>
      <button type="button" class="session-more-item" data-action="open-git-inspector">${ico('gitBranch', 'ico-sm')}<span>查看实时 Git 变更</span></button>
      <button type="button" class="session-more-item" data-action="toggle-collapse-all">${ico('chevronsDownUp', 'ico-sm')}<span>${state.collapseAll ? '全部展开步骤卡片' : '全部折叠步骤卡片'}</span></button>
      <div class="session-more-sep"></div>
      <button type="button" class="session-more-item" data-action="thread-fork">${ico('gitBranch', 'ico-sm')}<span>分叉新线程 (Fork)</span></button>
      <button type="button" class="session-more-item" data-action="thread-compact">${ico('minimize2', 'ico-sm')}<span>压缩上下文 (Compact)</span></button>
      <button type="button" class="session-more-item" data-action="thread-revert">${ico('rotateCcw', 'ico-sm')}<span>撤回上一轮 (Revert)</span></button>
      <button type="button" class="session-more-item" data-action="thread-review">${ico('shieldCheck', 'ico-sm')}<span>启动代码审查 (Review)</span></button>
      <button type="button" class="session-more-item" data-action="thread-digest">${ico('fileText', 'ico-sm')}<span>复盘沉淀 (Digest)</span></button>
      <button type="button" class="session-more-item" data-action="thread-handoff-peer">${ico('external', 'ico-sm')}<span>移交到 Antigravity 评审</span></button>
      <button type="button" class="session-more-item" data-action="thread-export">${ico('download', 'ico-sm')}<span>导出 Markdown</span></button>
      <div class="session-more-sep"></div>
      <button type="button" class="session-more-item" data-action="thread-pin">${ico('pin', 'ico-sm')}<span>${t.pinned ? '取消置顶' : '置顶线程'}</span></button>
      <button type="button" class="session-more-item" data-action="thread-star">${ico(t.starred ? 'starFilled' : 'star', 'ico-sm')}<span>${t.starred ? '取消星标' : '加星标'}</span></button>
      <button type="button" class="session-more-item" data-action="thread-rename">${ico('edit', 'ico-sm')}<span>重命名线程</span></button>
      <button type="button" class="session-more-item" data-action="thread-archive">${ico('archive', 'ico-sm')}<span>${t.archived ? '取消归档' : '归档线程'}</span></button>
      <button type="button" class="session-more-item danger" data-action="thread-delete">${ico('trash', 'ico-sm')}<span>删除线程</span></button>
    `;
  }
}

// --- Render Approval Banner & Plan Banner ---
function renderApprovalBanner() {
  const banner = $('approvalBanner');
  if (!banner) return;
  const list = state.pendingApprovals || [];
  if (!list.length) {
    banner.classList.add('hidden');
    banner.innerHTML = '';
    return;
  }
  // Prioritize current thread approvals first
  const sorted = [...list].sort((a, b) => {
    const aCur = a.threadId === state.currentThreadId ? 0 : 1;
    const bCur = b.threadId === state.currentThreadId ? 0 : 1;
    return aCur - bCur;
  });
  banner.innerHTML = renderApprovalBannerHtml(sorted, state.currentThreadId, getThreadTitle, {
    questionDrafts: state.questionDrafts,
    inFlightApprovals: state.inFlightApprovals,
  });
  banner.classList.remove('hidden');
}

function renderPlanBanner() {
  const wrap = $('stepsBannerWrap');
  if (!wrap) return;
  const plan = (state.currentThreadId && state.livePlanByThread.get(state.currentThreadId)) || state.currentThread?.plan || null;
  const html = renderPlanBannerHtml(plan, state.planBannerExpanded);
  if (!html) {
    wrap.classList.add('hidden');
    wrap.innerHTML = '';
    return;
  }
  wrap.innerHTML = html;
  wrap.classList.remove('hidden');
}

// --- Render Chat Canvas ---
function renderWelcomeCanvas() {
  const wsList = [
    ...(state.workspaces.pinned || []),
    ...(state.workspaces.recent || []).slice(0, 4),
  ];
  const seen = new Set();
  const uniqueWs = wsList.filter((w) => {
    const p = w.path || w;
    if (!p || seen.has(p)) return false;
    seen.add(p);
    return true;
  }).slice(0, 6);

  const wsCards = uniqueWs.map((w) => {
    const p = typeof w === 'string' ? w : w.path;
    const name = typeof w === 'string' ? (p.split('/').filter(Boolean).pop() || p) : (w.name || p.split('/').filter(Boolean).pop() || p);
    const isSelected = state.draftCwd && state.draftCwd === p;
    return `
      <button type="button" class="ws-card${isSelected ? ' is-selected' : ''}" data-action="quick-draft-cwd" data-cwd="${escapeHtml(p)}">
        <div class="ws-card-head">${ico('folder', 'ico-sm')}<span>${escapeHtml(name)}</span>${isSelected ? '<span class="pill-badge live" style="margin-left:auto;">已选</span>' : ''}</div>
        <div class="ws-card-path">${escapeHtml(p)}</div>
      </button>
    `;
  }).join('');

  return `
    <div class="empty-state">
      <img src="icon.svg" alt="Codex AW" class="empty-logo" style="width:58px;height:58px;border-radius:16px;margin-bottom:12px;" />
      <h2>${state.draftCwd ? '新建 Codex 编码草稿' : 'Codex AW（AnyWhere）'}</h2>
      <p style="color:var(--text-muted);max-width:480px;margin:6px auto 16px;">${state.draftCwd ? `当前目标目录：${escapeHtml(state.draftCwd)}。直接输入指令发送即可自动创建线程，支持 @ 引用文件与 $ 调用 Skills。` : '直连本机 OpenAI Codex App Server，支持流式终端输出、实时 Git Diff 审阅、命令/文件审批卡片与旁路提问。'}</p>
      <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-bottom:20px;">
        <button type="button" class="btn btn-primary" data-action="open-new-thread">${ico('folder', 'ico-sm')} ${state.draftCwd ? '切换工作区目录' : '选择工作区新建'}</button>
        <button type="button" class="btn btn-ghost" data-action="open-global-search">${ico('search', 'ico-sm')} 全文搜索 (Cmd+K)</button>
      </div>
      ${wsCards ? `<div class="ws-grid">${wsCards}</div>` : ''}
    </div>
  `;
}

function renderChatCanvas(forceScrollBottom = false, opts = {}) {
  const inner = $('chatInner');
  const scroll = $('chatScroll');
  if (!inner || !scroll) return;

  if (!state.currentThreadId || !state.currentThread) {
    if (state.currentThreadId && !state.currentThread) {
      inner.innerHTML = '<div class="empty-state" style="padding:48px 16px;"><p style="color:var(--text-muted);">正在加载线程记录...</p></div>';
      return;
    }
    inner.innerHTML = renderWelcomeCanvas();
    return;
  }

  const streamingMap = state.streamingByThread.get(state.currentThreadId) || {};
  const html = renderThreadTimelineHtml(state.currentThread, streamingMap, {
    collapseAll: state.collapseAll,
    expandedMap: state.expandedCards,
    expandedDiffs: state.expandedDiffs,
    threadTitleLookup: getThreadTitle,
    visibleTurnLimit: state.visibleTurnLimit,
    activeTurnId: state.currentThread.activeTurnId || '',
    optimisticUserTurn: state.optimisticUserTurn,
  });

  if (!html.trim()) {
    inner.innerHTML = `
      <div class="empty-state" style="padding:36px 16px;">
        <h3>${escapeHtml(getThreadTitle(state.currentThreadId))}</h3>
        <p style="color:var(--text-muted);margin:6px 0 14px;">工作区：${escapeHtml(state.currentThread.cwd || '默认目录')} · 在下方输入框发送首条指令</p>
        <div class="quick-phrases-row" style="justify-content:center;">
          ${(state.config?.customPrompts || []).slice(0, 4).map((p) => `
            <button type="button" class="quick-chip" data-action="insert-prompt" data-text="${escapeHtml(p.text)}">${escapeHtml(p.label)}</button>
          `).join('')}
        </div>
      </div>
    `;
  } else {
    inner.innerHTML = html;
  }

  if (!opts.skipSearchHighlight && state.chatSearchOpen && state.chatSearchQuery) {
    applyChatSearchHighlight();
  }

  if (forceScrollBottom || state.isNearBottom) {
    scroll.scrollTop = scroll.scrollHeight;
    state.hasUnreadBelow = false;
    $('scrollUnreadDot')?.classList.add('hidden');
  } else {
    state.hasUnreadBelow = true;
    $('scrollUnreadDot')?.classList.remove('hidden');
  }
}

function patchStreamingItemInPlace(itemId) {
  const inner = $('chatInner');
  const tid = state.currentThreadId;
  if (!inner || !tid || !itemId) return false;
  const streamingMap = state.streamingByThread.get(tid);
  const liveItem = streamingMap?.[itemId];
  if (!liveItem) return false;

  const existingEl = inner.querySelector(`[data-item-id="${CSS.escape(String(itemId))}"]`);
  if (!existingEl) return false;

  const merged = { ...(liveItem.raw || {}), ...liveItem, id: itemId };
  const type = merged.type || 'unknown';

  // Fast-path terminal output update preserving inner terminal scroll position
  if (type === 'commandExecution') {
    const termEl = existingEl.querySelector('.codex-cmd-terminal');
    if (termEl) {
      const nearTermBottom = (termEl.scrollHeight - termEl.scrollTop - termEl.clientHeight) <= 28;
      const prevTermTop = termEl.scrollTop;
      const output = String(merged.aggregatedOutput ?? merged.commandOutput ?? merged.raw?.aggregatedOutput ?? '');
      const trunc = truncateTerminalOutput(output);
      termEl.textContent = trunc.display || (merged.status === 'inProgress' || merged.status === 'running' ? '正在等待命令输出...' : '(无标准输出)');
      const copyBtn = existingEl.querySelector('.codex-cmd-meta [data-action="copy-text"]');
      if (copyBtn) {
        const key = registerCopyPayload(output || String(merged.command || ''));
        if (key) {
          copyBtn.dataset.copyKey = key;
          delete copyBtn.dataset.text;
        }
      }
      if (nearTermBottom) termEl.scrollTop = termEl.scrollHeight;
      else termEl.scrollTop = prevTermTop;
      return true;
    }
  }

  // In-place replacement of the single item node for agentMessage / reasoning / fileChange / plan
  const html = renderSingleCodexItem(merged, state.collapseAll, state.expandedCards, null, {
    fallbackId: String(itemId),
    expandedDiffs: state.expandedDiffs,
  });
  if (!html) return false;
  const tpl = document.createElement('template');
  tpl.innerHTML = html.trim();
  const nextEl = tpl.content.firstElementChild;
  if (!nextEl) return false;
  existingEl.replaceWith(nextEl);
  return true;
}

function flushStreamingRender() {
  state.renderTimer = 0;
  state.renderLastTs = Date.now();
  const forceScroll = state.renderPendingScroll;
  const needFull = state.renderPendingFull;
  const patchIds = Array.from(state.pendingPatchItems);
  state.renderPendingScroll = false;
  state.renderPendingFull = false;
  state.pendingPatchItems.clear();

  let patchedAll = !needFull && patchIds.length > 0;
  if (patchedAll) {
    for (const id of patchIds) {
      if (!patchStreamingItemInPlace(id)) {
        patchedAll = false;
        break;
      }
    }
  }

  if (patchedAll) {
    const scroll = $('chatScroll');
    if (scroll) {
      if (forceScroll || state.isNearBottom) {
        scroll.scrollTop = scroll.scrollHeight;
        state.hasUnreadBelow = false;
        $('scrollUnreadDot')?.classList.add('hidden');
      } else {
        state.hasUnreadBelow = true;
        $('scrollUnreadDot')?.classList.remove('hidden');
      }
    }
  } else {
    renderChatCanvas(forceScroll, { skipSearchHighlight: true });
    renderComposerControls();
    renderPlanBanner();
  }
}

function scheduleChatRender(forceScrollBottom = false, patchItemId = null) {
  if (forceScrollBottom) state.renderPendingScroll = true;
  if (patchItemId) {
    state.pendingPatchItems.add(String(patchItemId));
  } else {
    state.renderPendingFull = true;
  }
  if (state.renderTimer) return;
  const elapsed = Date.now() - state.renderLastTs;
  const delay = elapsed >= 90 ? 16 : Math.max(16, 90 - elapsed);
  state.renderTimer = setTimeout(flushStreamingRender, delay);
}

function formatCompactModelLabel(rawName) {
  const s = String(rawName || '').trim();
  if (!s) return '默认模型';
  return s
    .replace(/^openai\//i, '')
    .replace(/\s*\([^)]*\)\s*/g, '')
    .replace(/^GPT-(\d+(?:\.\d+)?)-Codex/i, 'GPT-$1')
    .trim() || s;
}

function formatTurnElapsed(threadId) {
  if (!threadId) return '';
  let started = state.turnStartedAtByThread.get(threadId);
  if (!started) {
    const t = state.currentThread?.id === threadId ? state.currentThread : getThreadById(threadId);
    const turns = Array.isArray(t?.turns) ? t.turns : [];
    const lastTurn = turns[turns.length - 1];
    const raw = lastTurn?.startedAt || lastTurn?.createdAt || t?.lastActivityAt || 0;
    const ms = typeof raw === 'number' ? (raw < 1e12 ? raw * 1000 : raw) : Date.parse(raw);
    started = Number.isFinite(ms) && ms > 0 ? ms : Date.now();
    state.turnStartedAtByThread.set(threadId, started);
  }
  const sec = Math.max(0, Math.floor((Date.now() - started) / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${m}m${rem < 10 ? '0' : ''}${rem}s`;
}

function syncTurnElapsedTimer() {
  const tid = state.currentThreadId;
  const t = state.currentThread || getThreadById(tid);
  const running = Boolean(tid && isThreadRunning(t));
  if (!running) {
    if (state.turnTimerInterval) {
      clearInterval(state.turnTimerInterval);
      state.turnTimerInterval = 0;
    }
    return;
  }
  const updateBadge = () => {
    const badge = $('turnElapsedBadge');
    if (badge && state.currentThreadId) {
      badge.textContent = formatTurnElapsed(state.currentThreadId);
    }
  };
  updateBadge();
  if (!state.turnTimerInterval) {
    state.turnTimerInterval = setInterval(updateBadge, 1000);
  }
}

// --- Composer Controls (Model/Effort, Sandbox, Approval Policy, Dual Stop+Send) ---
function renderComposerControls() {
  const modelBtn = $('modelTierBtn');
  const sbBtn = $('sandboxBtn');
  const apBtn = $('approvalPolicyBtn');
  const ctxBadge = $('ctxUsageBadge');
  const stopBtn = $('stopBtn');
  const sendBtn = $('sendBtn');
  const queueStrip = $('queueStrip');

  const modelObj = state.models.find((m) => (m.id || m.model) === state.selectedModel);
  const fullModelLabel = modelObj?.displayName || modelObj?.id || state.selectedModel || '默认模型';
  const compactModelLabel = formatCompactModelLabel(fullModelLabel);
  if (modelBtn) {
    modelBtn.title = `模型：${fullModelLabel} · 推理强度：${state.selectedEffort || 'medium'}`;
    modelBtn.innerHTML = `${ico('cpu', 'ico-xs')}<span class="model-tier-name">${escapeHtml(compactModelLabel)}</span><span class="model-tier-th pill-badge">${escapeHtml(state.selectedEffort || 'medium')}</span>`;
  }

  const sb = SANDBOX_OPTIONS.find((s) => s.id === state.selectedSandbox) || SANDBOX_OPTIONS[1];
  if (sbBtn) {
    sbBtn.className = `composer-policy-trigger ${sb.cls || ''}`;
    sbBtn.innerHTML = `${ico(sb.danger ? 'shieldAlert' : 'shield', 'ico-xs')}<span>${escapeHtml(sb.short)}</span>${sb.danger ? '<span class="danger-pill-tag">危险</span>' : ''}`;
  }

  const ap = APPROVAL_OPTIONS.find((a) => a.id === state.selectedApproval) || APPROVAL_OPTIONS[0];
  if (apBtn) {
    apBtn.className = `composer-policy-trigger ${ap.cls || ''}`;
    apBtn.innerHTML = `${ico('shieldCheck', 'ico-xs')}<span>${escapeHtml(ap.short)}</span>`;
  }

  // Red top border when full-access + never approval (unattended high-risk mode)
  const composerBox = document.querySelector('.composer-box');
  if (composerBox) {
    composerBox.classList.toggle(
      'composer-danger-auto',
      state.selectedSandbox === 'danger-full-access' && state.selectedApproval === 'never',
    );
  }

  const tok = extractTokenUsageSummary(
    (state.currentThreadId && state.liveTokensByThread.get(state.currentThreadId))
      || state.currentThread?.tokenUsage
      || getThreadById(state.currentThreadId)?.tokenUsage,
  );
  if (ctxBadge) {
    if (tok && tok.total > 0) {
      const highCtx = tok.ctxPct !== null && tok.ctxPct > 85;
      ctxBadge.textContent = tok.ctxWindow > 0 && tok.ctxPct !== null
        ? `${formatNumberCompact(tok.total)} · ${tok.ctxPct}%${highCtx ? ' · /compact' : ''}`
        : `${formatNumberCompact(tok.total)} tok`;
      ctxBadge.classList.toggle('is-warn', tok.ctxPct !== null && tok.ctxPct > 75 && tok.ctxPct <= 85);
      ctxBadge.classList.toggle('is-danger', highCtx);
      ctxBadge.title = highCtx ? '上下文占用已超过 85%，建议点击或输入 /compact 压缩上下文' : '当前线程上下文 Token 占用';
      ctxBadge.classList.remove('hidden');
    } else {
      ctxBadge.textContent = '';
      ctxBadge.classList.remove('is-warn', 'is-danger');
      ctxBadge.classList.add('hidden');
    }
  }
  const ctxBar = $('ctxProgressBar');
  const ctxFill = $('ctxProgressFill');
  if (ctxBar && ctxFill) {
    if (tok && tok.ctxWindow > 0 && tok.ctxPct !== null) {
      const pct = Math.max(0, Math.min(100, tok.ctxPct));
      ctxBar.classList.remove('hidden');
      ctxBar.setAttribute('aria-valuenow', String(pct));
      ctxFill.style.width = `${pct}%`;
      ctxFill.classList.toggle('is-warn', pct > 75 && pct <= 85);
      ctxFill.classList.toggle('is-danger', pct > 85);
    } else {
      ctxBar.classList.add('hidden');
      ctxFill.style.width = '0%';
      ctxFill.classList.remove('is-warn', 'is-danger');
    }
  }

  const running = isThreadRunning(state.currentThread) || isThreadRunning(getThreadById(state.currentThreadId));
  const policy = state.config?.runningSendPolicy || 'steer';
  if (stopBtn) {
    stopBtn.classList.toggle('hidden', !running);
  }
  if (sendBtn) {
    sendBtn.classList.toggle('is-steer', running && policy === 'steer');
    sendBtn.classList.toggle('is-queue', running && policy === 'queue');
    sendBtn.title = running
      ? (policy === 'steer' ? '立即插话引导当前轮次 (Steer)' : '加入发送队列，本轮结束后自动执行 (Queue)')
      : '发送指令 (Enter)';
  }

  // Queued turns display with per-item promote & cancel controls
  const queued = Array.isArray(state.currentThread?.queuedTurns) ? state.currentThread.queuedTurns : [];
  if (queueStrip) {
    if (!queued.length) {
      queueStrip.classList.add('hidden');
      queueStrip.innerHTML = '';
    } else {
      queueStrip.classList.remove('hidden');
      queueStrip.innerHTML = `
        <div class="queue-strip-head">
          <span class="queue-strip-title">${ico('clock', 'ico-xs')}<span>待执行队列 (${queued.length}) · 当前轮次结束后自动发出</span></span>
        </div>
        <div class="queue-items">
          ${queued.map((q, idx) => {
            const qid = q.queueId || q.id || String(idx);
            const label = String(q.text || '').trim() || '[附件消息]';
            return `
              <div class="queue-item" data-queue-id="${escapeHtml(qid)}">
                <span class="queue-item-text">${ico('cornerDownRight', 'ico-xs')}<span>${escapeHtml(label)}</span></span>
                <div class="queue-item-actions">
                  <button type="button" class="btn btn-ghost btn-xs" data-action="queue-promote" data-queue-id="${escapeHtml(qid)}" title="置顶并立即插队执行">插队</button>
                  <button type="button" class="icon-btn btw-mini-btn" data-action="queue-cancel" data-queue-id="${escapeHtml(qid)}" title="取消此条排队" aria-label="取消排队">${ico('close', 'ico-xs')}</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `;
    }
  }
}

async function cancelQueuedTurn(queueId) {
  if (!state.currentThreadId || !queueId) return;
  try {
    const res = await api(`api/threads/${encodeURIComponent(state.currentThreadId)}/queue/${encodeURIComponent(queueId)}`, {
      method: 'DELETE',
    });
    if (state.currentThread) {
      state.currentThread.queuedTurns = Array.isArray(res.queuedTurns) ? res.queuedTurns : [];
      state.currentThread.queuedCount = Number(res.queuedCount ?? state.currentThread.queuedTurns.length);
    }
    const t = getThreadById(state.currentThreadId);
    if (t) t.queuedCount = Number(res.queuedCount ?? 0);
    renderComposerControls();
    renderSidebar();
    showToast('已取消该条待发消息');
    sfx.tap();
  } catch (err) {
    showToast(`取消排队失败：${err.message}`, true);
    sfx.error();
  }
}

async function promoteQueuedTurn(queueId) {
  if (!state.currentThreadId || !queueId) return;
  try {
    const res = await api(`api/threads/${encodeURIComponent(state.currentThreadId)}/queue/${encodeURIComponent(queueId)}/promote`, {
      method: 'POST',
    });
    if (state.currentThread && Array.isArray(res.queuedTurns)) {
      state.currentThread.queuedTurns = res.queuedTurns;
      state.currentThread.queuedCount = Number(res.queuedCount ?? res.queuedTurns.length);
    }
    renderComposerControls();
    renderSidebar();
    showToast('已置顶插队执行');
    sfx.command();
  } catch (err) {
    showToast(`插队失败：${err.message}`, true);
    sfx.error();
  }
}

function renderAttachmentsStrip() {
  const strip = $('attachStrip');
  if (!strip) return;
  if (!state.attachments.length) {
    strip.classList.add('hidden');
    strip.innerHTML = '';
    return;
  }
  strip.classList.remove('hidden');
  strip.innerHTML = state.attachments.map((att, idx) => `
    <span class="att-chip">
      ${att.kind === 'image' && att.previewUrl
        ? `<img src="${escapeHtml(att.previewUrl)}" alt="" style="width:20px;height:20px;border-radius:4px;object-fit:cover;" />`
        : ico('fileText', 'ico-xs')}
      <span>${escapeHtml(att.name)}</span>
      <button type="button" class="att-remove" data-action="remove-attachment" data-idx="${idx}" aria-label="移除附件">${ico('close', 'ico-xs')}</button>
    </span>
  `).join('');
}

function renderRateLimitMini() {
  const el = $('rateLimitMini');
  const tok = (state.currentThreadId && state.liveTokensByThread.get(state.currentThreadId)) || state.currentThread?.tokenUsage;
  if (el) el.innerHTML = renderRateLimitMiniHtml(state.rateLimits, tok);
  const pop = $('rateLimitPopover');
  if (pop && !pop.classList.contains('hidden')) {
    pop.innerHTML = renderRateLimitPopoverHtml(state.rateLimits, tok);
  }
}

// --- Popover Content Builders ---
function openModelPopover(forceOpen = false) {
  const pop = $('modelPopover');
  if (!pop) return;
  const shouldOpen = forceOpen ? true : pop.classList.contains('hidden');
  closeAllPopovers(shouldOpen ? 'modelPopover' : null);
  if (!shouldOpen) return;

  const modelList = state.models.length
    ? state.models
    : [{ id: state.selectedModel || 'gpt-5.4', displayName: state.selectedModel || '默认模型', description: '由本机 Codex CLI 提供' }];

  const modelsHtml = modelList.map((m) => {
    const id = m.id || m.model;
    const active = id === state.selectedModel;
    return `
      <button type="button" class="policy-opt-card${active ? ' active' : ''}" data-action="pick-model" data-model-id="${escapeHtml(id)}">
        <div class="policy-opt-body">
          <div class="policy-opt-title">${escapeHtml(m.displayName || id)}${m.isDefault ? ' <span class="pill-badge">默认</span>' : ''}</div>
          ${m.description ? `<div class="policy-opt-desc">${escapeHtml(m.description)}</div>` : ''}
        </div>
        ${active ? ico('check', 'ico-sm') : ''}
      </button>
    `;
  }).join('');

  const effortHtml = EFFORT_OPTIONS.map((ef) => `
    <button type="button" class="filter-chip${ef.id === state.selectedEffort ? ' active' : ''}" data-action="pick-effort" data-effort-id="${ef.id}">${escapeHtml(ef.label)}</button>
  `).join('');

  pop.innerHTML = `
    <div style="font-size:12px;font-weight:700;color:var(--text-muted);margin-bottom:6px;">推理强度 (Reasoning Effort)</div>
    <div class="filter-chips-row" style="margin-bottom:10px;">${effortHtml}</div>
    <div style="font-size:12px;font-weight:700;color:var(--text-muted);margin-bottom:6px;">模型选择</div>
    <div style="max-height:240px;overflow-y:auto;">${modelsHtml}</div>
  `;
  pop.classList.remove('hidden');
  $('modelTierBtn')?.setAttribute('aria-expanded', 'true');
  sfx.tap();
}

function openSandboxPopover() {
  const pop = $('sandboxPopover');
  if (!pop) return;
  const open = pop.classList.contains('hidden');
  closeAllPopovers(open ? 'sandboxPopover' : null);
  if (!open) return;

  pop.innerHTML = `
    <div style="font-size:12px;font-weight:700;color:var(--text-muted);margin-bottom:8px;">沙盒隔离模式 (Sandbox)</div>
    ${SANDBOX_OPTIONS.map((opt) => {
      const active = opt.id === state.selectedSandbox;
      return `
        <button type="button" class="policy-opt-card${active ? ' active' : ''}${opt.danger ? ' danger-opt' : ''}" data-action="pick-sandbox" data-sandbox-id="${opt.id}">
          <div class="policy-opt-body">
            <div class="policy-opt-title">
              ${ico(opt.danger ? 'shieldAlert' : 'shield', 'ico-xs')}
              <span>${escapeHtml(opt.title)}</span>
              ${opt.danger ? '<span class="danger-pill-tag">高风险</span>' : ''}
            </div>
            <div class="policy-opt-desc">${escapeHtml(opt.desc)}</div>
          </div>
          ${active ? ico('check', 'ico-sm') : ''}
        </button>
      `;
    }).join('')}
  `;
  pop.classList.remove('hidden');
  $('sandboxBtn')?.setAttribute('aria-expanded', 'true');
  sfx.tap();
}

function openApprovalPopover() {
  const pop = $('approvalPopover');
  if (!pop) return;
  const open = pop.classList.contains('hidden');
  closeAllPopovers(open ? 'approvalPopover' : null);
  if (!open) return;

  pop.innerHTML = `
    <div style="font-size:12px;font-weight:700;color:var(--text-muted);margin-bottom:8px;">审批策略 (Approval Policy)</div>
    ${APPROVAL_OPTIONS.map((opt) => {
      const active = opt.id === state.selectedApproval;
      return `
        <button type="button" class="policy-opt-card${active ? ' active' : ''}" data-action="pick-approval" data-approval-id="${opt.id}">
          <div class="policy-opt-body">
            <div class="policy-opt-title"><span>${escapeHtml(opt.title)}</span></div>
            <div class="policy-opt-desc">${escapeHtml(opt.desc)}</div>
          </div>
          ${active ? ico('check', 'ico-sm') : ''}
        </button>
      `;
    }).join('')}
  `;
  pop.classList.remove('hidden');
  $('approvalPolicyBtn')?.setAttribute('aria-expanded', 'true');
  sfx.tap();
}

function openSlashPopover(filter = '') {
  const pop = $('slashPopover');
  if (!pop) return;
  const q = filter.toLowerCase();
  const list = SLASH_COMMANDS.filter((c) => !q || c.cmd.includes(q) || c.desc.toLowerCase().includes(q));
  if (!list.length) {
    pop.classList.add('hidden');
    return;
  }
  closeAllPopovers('slashPopover');
  pop.innerHTML = list.map((c) => `
    <button type="button" class="slash-item" data-action="run-slash" data-cmd="${c.cmd}">
      <span class="slash-cmd">${escapeHtml(c.cmd)}</span>
      <span class="slash-desc">${escapeHtml(c.desc)}</span>
    </button>
  `).join('');
  pop.classList.remove('hidden');
}

function getMergedSkillsList() {
  const seen = new Set();
  const merged = [];
  for (const s of [...(state.skills || []), ...(state.workbench?.localSkills || [])]) {
    const name = s?.name || s?.id;
    if (!name || seen.has(name)) continue;
    seen.add(name);
    merged.push({ ...s, name });
  }
  merged.sort((a, b) => {
    const aFav = state.favSkills.has(a.name) ? 1 : 0;
    const bFav = state.favSkills.has(b.name) ? 1 : 0;
    if (aFav !== bFav) return bFav - aFav;
    return a.name.localeCompare(b.name);
  });
  return merged;
}

function toggleFavSkill(skillName) {
  if (!skillName) return;
  if (state.favSkills.has(skillName)) state.favSkills.delete(skillName);
  else state.favSkills.add(skillName);
  saveSetToStorage('codexlan_fav_skills', state.favSkills);
  sfx.toggle(state.favSkills.has(skillName));
  if (state.rightOpen && state.rightTab === 'tools') renderRightPane();
  const skillPop = $('skillPopover');
  if (skillPop && !skillPop.classList.contains('hidden')) renderSkillPopoverBody();
  if (state.atSkillMode === 'skill') renderAtSkillPopover();
}

function renderSkillPopoverResults() {
  const pop = $('skillPopover');
  if (!pop) return;
  const q = state.skillPopoverQuery.trim().toLowerCase();
  const all = getMergedSkillsList();
  const list = all.filter((s) => !q || `${s.name} ${s.description || s.summary || ''}`.toLowerCase().includes(q));
  const countEl = pop.querySelector('#skillPopoverCount');
  if (countEl) countEl.textContent = `本地 Codex Skills (${list.length})`;
  const listEl = pop.querySelector('#skillPopoverList');
  if (!listEl) return;
  listEl.innerHTML = list.length
    ? list.slice(0, 40).map((s) => {
        const isFav = state.favSkills.has(s.name);
        return `
          <div class="popover-row-wrap">
            <button type="button" class="policy-opt-card" style="flex:1;margin-top:0;" data-action="insert-prompt" data-text="${escapeHtml(`$${s.name} `)}">
              <div class="policy-opt-body">
                <div class="policy-opt-title">$${escapeHtml(s.name)}</div>
                ${s.description || s.summary ? `<div class="policy-opt-desc">${escapeHtml(String(s.description || s.summary).slice(0, 110))}</div>` : ''}
              </div>
            </button>
            <button type="button" class="icon-btn btw-mini-btn${isFav ? ' star-active' : ''}" data-action="toggle-fav-skill" data-skill-name="${escapeHtml(s.name)}" title="${isFav ? '取消收藏' : '星标置顶'}" aria-label="${isFav ? '取消收藏' : '星标置顶'}">${ico(isFav ? 'starFilled' : 'star', 'ico-xs')}</button>
          </div>
        `;
      }).join('')
    : '<div class="empty-hint">未找到匹配的 Skills</div>';
}

function renderSkillPopoverBody() {
  const pop = $('skillPopover');
  if (!pop) return;
  const existingInp = pop.querySelector('#skillPopoverSearch');
  if (existingInp && pop.querySelector('#skillPopoverList')) {
    if (existingInp.value !== state.skillPopoverQuery) existingInp.value = state.skillPopoverQuery;
    renderSkillPopoverResults();
    return;
  }
  pop.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;">
      <span id="skillPopoverCount" style="font-size:12px;font-weight:700;color:var(--text-muted);">本地 Codex Skills</span>
      <button type="button" class="btn btn-ghost btn-xs" data-action="refresh-tools">${ico('refresh', 'ico-xs')}</button>
    </div>
    <div class="search-box" style="margin-bottom:8px;min-height:36px;">
      ${ico('search', 'ico-xs')}
      <input id="skillPopoverSearch" type="search" value="${escapeHtml(state.skillPopoverQuery)}" placeholder="筛选技能名称或描述..." autocomplete="off" />
    </div>
    <div id="skillPopoverList" style="max-height:240px;overflow-y:auto;"></div>
  `;
  const inp = pop.querySelector('#skillPopoverSearch');
  if (inp) {
    inp.addEventListener('input', () => {
      state.skillPopoverQuery = inp.value;
      renderSkillPopoverResults();
    });
  }
  renderSkillPopoverResults();
}

function openSkillPopover() {
  const pop = $('skillPopover');
  if (!pop) return;
  const open = pop.classList.contains('hidden');
  closeAllPopovers(open ? 'skillPopover' : null);
  if (!open) return;
  renderSkillPopoverBody();
  pop.classList.remove('hidden');
  setTimeout(() => pop.querySelector('#skillPopoverSearch')?.focus(), 20);
  sfx.tap();
}

function renderTplPopoverResults() {
  const pop = $('tplPopover');
  if (!pop) return;
  const q = state.tplPopoverQuery.trim().toLowerCase();
  const all = [
    ...(state.workbench?.promptTemplates || []),
    ...(state.config?.customPrompts || []).map((p) => ({ title: p.label, text: p.text })),
  ];
  const prompts = all.filter((p) => !q || `${p.title || p.label || ''} ${p.text || ''}`.toLowerCase().includes(q));
  const countEl = pop.querySelector('#tplPopoverCount');
  if (countEl) countEl.textContent = `共享 Prompt 模板 (${prompts.length})`;
  const listEl = pop.querySelector('#tplPopoverList');
  if (!listEl) return;
  listEl.innerHTML = prompts.length
    ? prompts.map((p) => {
        const key = registerCopyPayload(p.text || '');
        const attr = key ? `data-copy-key="${escapeHtml(key)}"` : `data-text="${escapeHtml(p.text || '')}"`;
        return `
          <button type="button" class="policy-opt-card" data-action="insert-prompt" ${attr}>
            <div class="policy-opt-body">
              <div class="policy-opt-title">${escapeHtml(p.title || p.label || '模板')}</div>
              <div class="policy-opt-desc">${escapeHtml(String(p.text || '').slice(0, 120))}</div>
            </div>
          </button>
        `;
      }).join('')
    : '<div class="empty-hint">暂无匹配模板</div>';
}

function renderTplPopoverBody() {
  const pop = $('tplPopover');
  if (!pop) return;
  const existingInp = pop.querySelector('#tplPopoverSearch');
  if (existingInp && pop.querySelector('#tplPopoverList')) {
    if (existingInp.value !== state.tplPopoverQuery) existingInp.value = state.tplPopoverQuery;
    renderTplPopoverResults();
    return;
  }
  pop.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
      <span id="tplPopoverCount" style="font-size:12px;font-weight:700;color:var(--text-muted);">共享 Prompt 模板</span>
      <button type="button" class="btn btn-primary btn-xs" data-action="new-prompt-tpl">${ico('plus', 'ico-xs')} 新增</button>
    </div>
    <div class="search-box" style="margin-bottom:8px;min-height:36px;">
      ${ico('search', 'ico-xs')}
      <input id="tplPopoverSearch" type="search" value="${escapeHtml(state.tplPopoverQuery)}" placeholder="搜索模板标题或内容..." autocomplete="off" />
    </div>
    <div id="tplPopoverList" style="max-height:240px;overflow-y:auto;"></div>
  `;
  const inp = pop.querySelector('#tplPopoverSearch');
  if (inp) {
    inp.addEventListener('input', () => {
      state.tplPopoverQuery = inp.value;
      renderTplPopoverResults();
    });
  }
  renderTplPopoverResults();
}

function openTplPopover() {
  const pop = $('tplPopover');
  if (!pop) return;
  const open = pop.classList.contains('hidden');
  closeAllPopovers(open ? 'tplPopover' : null);
  if (!open) return;
  renderTplPopoverBody();
  pop.classList.remove('hidden');
  setTimeout(() => pop.querySelector('#tplPopoverSearch')?.focus(), 20);
  sfx.tap();
}

// --- Inline @ File & $ Skill Autocomplete ---
function closeAtSkillPopover() {
  clearTimeout(state.atSkillTimer);
  state.atSkillMode = null;
  state.atSkillTriggerStart = -1;
  state.atSkillQuery = '';
  state.atSkillItems = [];
  state.atSkillActiveIdx = 0;
  $('atSkillPopover')?.classList.add('hidden');
}

function renderAtSkillPopover() {
  const pop = $('atSkillPopover');
  if (!pop || !state.atSkillMode) return;
  const items = state.atSkillItems || [];
  const isFile = state.atSkillMode === 'file';
  const header = isFile
    ? `引用工作区文件 (@${state.atSkillQuery || ''})`
    : `调用本地 Codex Skill ($${state.atSkillQuery || ''})`;

  if (!items.length) {
    pop.innerHTML = `
      <div class="at-skill-head"><span>${escapeHtml(header)}</span><span class="muted">Esc 关闭</span></div>
      <div class="empty-hint" style="padding:10px 8px;">${isFile ? '未找到匹配的工作区文件' : '未找到匹配的 Skills'}</div>
    `;
    pop.classList.remove('hidden');
    return;
  }

  state.atSkillActiveIdx = Math.max(0, Math.min(state.atSkillActiveIdx, items.length - 1));
  pop.innerHTML = `
    <div class="at-skill-head"><span>${escapeHtml(header)}</span><span class="muted">上下键选择 · Enter 插入</span></div>
    <div class="at-skill-list">
      ${items.map((item, idx) => {
        const active = idx === state.atSkillActiveIdx;
        if (isFile) {
          const rel = item.relPath || item.name || item.path || '';
          return `
            <button type="button" class="slash-item at-skill-item${active ? ' active' : ''}" role="option" aria-selected="${active ? 'true' : 'false'}" data-action="pick-at-skill" data-idx="${idx}">
              <span class="at-skill-main">${ico('fileText', 'ico-xs')}<strong class="codex-card-mono">${escapeHtml(rel)}</strong></span>
            </button>
          `;
        }
        const isFav = state.favSkills.has(item.name);
        return `
          <button type="button" class="slash-item at-skill-item${active ? ' active' : ''}" role="option" aria-selected="${active ? 'true' : 'false'}" data-action="pick-at-skill" data-idx="${idx}">
            <span class="at-skill-main">
              ${isFav ? `<span class="star-active" style="display:inline-flex;">${ico('starFilled', 'ico-xs')}</span>` : ico('sparkles', 'ico-xs')}
              <strong>$${escapeHtml(item.name)}</strong>
            </span>
            ${item.description || item.summary ? `<span>${escapeHtml(String(item.description || item.summary).slice(0, 100))}</span>` : ''}
          </button>
        `;
      }).join('')}
    </div>
  `;
  pop.classList.remove('hidden');
  const activeEl = pop.querySelector('.at-skill-item.active');
  if (activeEl && typeof activeEl.scrollIntoView === 'function') {
    activeEl.scrollIntoView({ block: 'nearest' });
  }
}

function applyAtSkillSelection(idx) {
  const inp = $('promptInput');
  const item = state.atSkillItems[idx];
  if (!inp || !item || state.atSkillTriggerStart < 0) {
    closeAtSkillPopover();
    return;
  }
  const cursor = inp.selectionStart ?? inp.value.length;
  const before = inp.value.slice(0, state.atSkillTriggerStart);
  const after = inp.value.slice(cursor);
  let inserted = '';
  if (state.atSkillMode === 'file') {
    const rel = item.relPath || item.name || item.path || '';
    inserted = `@${rel} `;
    const fullPath = item.path || rel;
    if (fullPath && !state.composerMentions.some((m) => m.path === fullPath)) {
      state.composerMentions.push({
        type: 'mention',
        name: item.name || rel.split('/').pop() || rel,
        path: fullPath,
        relPath: rel,
      });
    }
  } else {
    inserted = `$${item.name} `;
  }
  inp.value = before + inserted + after;
  const nextPos = before.length + inserted.length;
  inp.focus();
  try { inp.setSelectionRange(nextPos, nextPos); } catch {}
  autoResizeTextarea(inp);
  saveCurrentDraft();
  closeAtSkillPopover();
  sfx.command();
}

function detectAtSkillTrigger() {
  const inp = $('promptInput');
  if (!inp) return;
  const cursor = inp.selectionStart ?? inp.value.length;
  const beforeCursor = inp.value.slice(0, cursor);
  const m = beforeCursor.match(/(?:^|[\s(\["'])(@|\$)([^\s@$'"]*)$/);
  if (!m) {
    if (state.atSkillMode) closeAtSkillPopover();
    return;
  }
  const sigil = m[1];
  const query = m[2] || '';
  const triggerStart = beforeCursor.length - (query.length + 1);
  state.atSkillTriggerStart = triggerStart;
  state.atSkillQuery = query;
  state.atSkillActiveIdx = 0;

  if (sigil === '$') {
    state.atSkillMode = 'skill';
    const qLower = query.toLowerCase();
    const skills = getMergedSkillsList().filter((s) => !qLower || `${s.name} ${s.description || s.summary || ''}`.toLowerCase().includes(qLower));
    state.atSkillItems = skills.slice(0, 15);
    closeAllPopovers('atSkillPopover');
    renderAtSkillPopover();
    return;
  }

  // @ file fuzzy autocomplete
  state.atSkillMode = 'file';
  closeAllPopovers('atSkillPopover');
  clearTimeout(state.atSkillTimer);
  const cwd = getActiveWorkspaceCwd();
  if (!cwd) {
    state.atSkillItems = [];
    renderAtSkillPopover();
    return;
  }
  state.atSkillTimer = setTimeout(async () => {
    try {
      const res = await api(`api/workspace/fuzzy?cwd=${encodeURIComponent(cwd)}&q=${encodeURIComponent(query)}`);
      if (state.atSkillMode !== 'file' || state.atSkillQuery !== query) return;
      const raw = res.files || res.results || res.matches || [];
      state.atSkillItems = raw.slice(0, 15).map((r) => (typeof r === 'string'
        ? { path: r, relPath: r, name: r.split('/').pop(), type: 'file' }
        : { path: r.path || r.relPath || r.name, relPath: r.relPath || r.name || r.path, name: r.name || (r.relPath || r.path || '').split('/').pop(), type: r.type || 'file' }));
      state.atSkillActiveIdx = 0;
      renderAtSkillPopover();
    } catch {}
  }, 150);
}

// --- Real-Time Read-Only Git Inspector Helpers ---
async function loadGitStatus({ force = false } = {}) {
  const cwd = getActiveWorkspaceCwd();
  if (!cwd) {
    state.gitStatus = null;
    state.gitLoadedCwd = '';
    renderTopbarGitButton();
    return;
  }
  if (!force && state.gitLoading && state.gitLoadedCwd === cwd) return;
  if (state.gitLoadedCwd && state.gitLoadedCwd !== cwd) {
    state.gitExpandedFiles.clear();
    state.gitDiffCache.clear();
  }
  state.gitLoading = true;
  state.gitError = '';
  state.gitLoadedCwd = cwd;
  try {
    const res = await api(`api/workspace/git-status?cwd=${encodeURIComponent(cwd)}`);
    if (getActiveWorkspaceCwd() !== cwd) return;
    state.gitStatus = res || null;
    if (force) state.gitDiffCache.clear();
  } catch (err) {
    state.gitError = err.message || '读取 Git 状态失败';
  } finally {
    state.gitLoading = false;
    renderTopbarGitButton();
    if (state.rightOpen && (state.rightTab === 'inspector' || state.rightTab === 'files')) {
      renderRightPane();
    }
  }
}

async function loadGitFileDiff(filePath) {
  const cwd = getActiveWorkspaceCwd();
  if (!cwd || !filePath) return;
  state.gitDiffCache.set(filePath, 'loading');
  if (state.rightOpen && state.rightTab === 'inspector') renderRightPane();
  try {
    const res = await api(`api/workspace/git-diff?cwd=${encodeURIComponent(cwd)}&file=${encodeURIComponent(filePath)}`);
    state.gitDiffCache.set(filePath, res || { diff: '' });
  } catch (err) {
    state.gitDiffCache.set(filePath, { diff: '', error: err.message });
  }
  if (state.rightOpen && state.rightTab === 'inspector') renderRightPane();
}

async function openGitDiffModal(filePath) {
  const cwd = getActiveWorkspaceCwd();
  if (!cwd || !filePath) return;
  const token = openModal(`Git Diff · ${filePath.split('/').pop() || filePath}`, '<div class="empty-hint">正在加载完整文件 Diff...</div>');
  let cached = state.gitDiffCache.get(filePath);
  if (!cached || cached === 'loading') {
    try {
      cached = await api(`api/workspace/git-diff?cwd=${encodeURIComponent(cwd)}&file=${encodeURIComponent(filePath)}`);
      state.gitDiffCache.set(filePath, cached);
    } catch (err) {
      if (token !== state.modalRenderToken) return;
      $('modalBody').innerHTML = `<div class="empty-hint" style="color:var(--danger);">${escapeHtml(err.message)}</div>`;
      return;
    }
  }
  if (token !== state.modalRenderToken) return;
  const diffText = cached?.diff || '';
  $('modalBody').innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
      <span class="codex-card-mono" style="color:var(--text-muted);word-break:break-all;">${escapeHtml(filePath)}</span>
      <div style="display:flex;gap:6px;">
        <button type="button" class="btn btn-ghost btn-xs" data-action="toggle-diff-wrap" aria-pressed="false">自动换行</button>
        <button type="button" class="btn btn-ghost btn-xs" id="gitModalCopyBtn">${ico('copy', 'ico-xs')} 复制 Diff</button>
        <button type="button" class="btn btn-primary btn-xs" id="gitModalMentionBtn">@引用文件</button>
      </div>
    </div>
    ${diffText
      ? `<pre class="codex-diff-pre" style="max-height:66dvh;border-radius:11px;border:1px solid var(--border);">${renderDiffLinesHtml(diffText, { expanded: true })}</pre>`
      : '<div class="empty-hint">暂无可显示的文本 Diff</div>'}
  `;
  $('modalBody').querySelector('#gitModalCopyBtn')?.addEventListener('click', () => copyToClipboard(diffText));
  $('modalBody').querySelector('#gitModalMentionBtn')?.addEventListener('click', () => {
    insertTextIntoComposer(`@${filePath} `);
    closeModal();
  });
}

async function copyWorkspaceGitDiff() {
  const cwd = getActiveWorkspaceCwd();
  if (!cwd) return;
  try {
    const res = await api(`api/workspace/git-diff?cwd=${encodeURIComponent(cwd)}`);
    if (!res?.diff) {
      showToast('当前工作区没有可复制的 Git Diff', true);
      return;
    }
    copyToClipboard(res.diff);
  } catch (err) {
    showToast(`读取 Diff 失败：${err.message}`, true);
  }
}

async function triggerAiReviewGitChanges() {
  const cwd = getActiveWorkspaceCwd();
  if (!cwd) return;
  const branch = state.gitStatus?.branch || 'HEAD';
  const files = (state.gitStatus?.files || []).slice(0, 20).map((f) => `- [${f.status}] ${f.path} (+${f.added}/-${f.removed})`).join('\n');
  const prompt = [
    `请帮我严格审查当前工作区（分支 ${branch}）的未提交 Git 变更，重点排查潜在 Bug、边界条件、安全隐患与性能回归，并给出按严重度分级的改进建议：`,
    files ? `\n变更文件概览：\n${files}` : '',
  ].filter(Boolean).join('\n');
  const inp = $('promptInput');
  if (inp) {
    inp.value = prompt;
    autoResizeTextarea(inp);
    saveCurrentDraft();
    inp.focus();
    if (isRightOverlayMode() && state.rightOpen) setRightPaneOpen(false);
    showToast('已载入 Git 变更审查指令，按回车或点发送即可开始审查');
    sfx.command();
  }
}

// --- Right Drawer (Files, Tools, Inspector, BTW) ---
function setRightPaneOpen(open, tab = null) {
  state.rightOpen = Boolean(open);
  if (tab) state.rightTab = tab;
  const pane = $('rightPane');
  if (state.rightOpen && isSidebarOverlayMode() && $('sidebar')?.classList.contains('open')) {
    $('sidebar').classList.remove('open');
  }
  pane.classList.toggle('collapsed', !state.rightOpen);
  $('toggleRightBtn')?.classList.toggle('active', state.rightOpen);
  if (isRightOverlayMode()) {
    const sidebarStillOpen = isSidebarOverlayMode() && $('sidebar')?.classList.contains('open');
    $('mobileBackdrop').classList.toggle('hidden', !state.rightOpen && !sidebarStillOpen);
  } else if (!$('sidebar')?.classList.contains('open')) {
    $('mobileBackdrop').classList.add('hidden');
  }
  updateRightTabActiveUi();
  if (state.rightOpen) {
    if (state.rightTab === 'tools') {
      const toolsEmpty = state.skills.length === 0
        && state.mcpServers.length === 0
        && !(state.workbench?.promptTemplates?.length);
      if (toolsEmpty) {
        loadToolsData();
      } else {
        renderRightPane();
        loadToolsData();
      }
    } else {
      renderRightPane();
      if (state.rightTab === 'files') {
        loadWorkspaceTree();
        loadGitStatus();
      }
      if (state.rightTab === 'inspector') {
        loadRateLimits();
        loadGitStatus({ force: true });
      }
      if (state.rightTab === 'btw') loadBtwEntries();
    }
  }
  syncSlidingTabs();
}

function updateRightTabActiveUi() {
  const tabs = [
    ['rightTabFiles', 'files'],
    ['rightTabTools', 'tools'],
    ['rightTabInspector', 'inspector'],
    ['rightTabBtw', 'btw'],
  ];
  for (const [elId, key] of tabs) {
    $(elId)?.classList.toggle('active', state.rightTab === key);
  }
  $('rightBtwComposer')?.classList.toggle('hidden', state.rightTab !== 'btw');
  syncSlidingTabs();
}

function renderFilesListHtml() {
  const cwd = state.fileTreeCwd || state.currentThread?.cwd || state.workspaces.defaultCwd || '';
  const parentPath = cwd && cwd !== '/' ? cwd.replace(/\/+$/, '').split('/').slice(0, -1).join('/') || '/' : '';
  const list = state.fileFuzzyResults || state.fileTreeItems;
  return `
    <div style="font-family:var(--font-mono);font-size:12px;color:var(--text-muted);word-break:break-all;margin-bottom:8px;">${escapeHtml(cwd || '未选择目录')}</div>
    ${parentPath && !state.fileFuzzyResults ? `
      <button type="button" class="tool-row-card" style="width:100%;text-align:left;" data-action="open-dir" data-path="${escapeHtml(parentPath)}">
        ${ico('arrowLeft', 'ico-xs')} <span class="tool-row-name">.. 返回上级目录</span>
      </button>
    ` : ''}
    ${list.length
      ? list.map((f) => {
          const isDir = f.type === 'dir' || f.isDir;
          const fp = f.path || (cwd ? `${cwd.replace(/\/$/, '')}/${f.name}` : f.name);
          const name = f.name || fp.split('/').pop() || fp;
          return `
            <div class="tool-row-card">
              <button type="button" style="flex:1;min-width:0;display:flex;align-items:center;gap:7px;text-align:left;" data-action="${isDir ? 'open-dir' : 'preview-file'}" data-path="${escapeHtml(fp)}">
                ${ico(isDir ? 'folder' : 'fileText', 'ico-sm')}
                <span class="tool-row-name" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(name)}</span>
              </button>
              <button type="button" class="btn btn-ghost btn-xs" data-action="insert-prompt" data-text="${escapeHtml(`@${fp} `)}" title="引用到输入框">@引用</button>
            </div>
          `;
        }).join('')
      : '<div class="empty-hint">目录为空或未找到匹配文件</div>'}
  `;
}

function renderRightPane() {
  const body = $('rightBody');
  if (!body) return;

  if (state.rightTab === 'files') {
    const gitDirtyCount = state.gitStatus?.isGitRepo ? (state.gitStatus.files?.length || 0) : 0;
    const existingFuzzy = body.querySelector('#fileFuzzyInput');
    const existingList = body.querySelector('#fileTreeResultsContainer');
    if (existingFuzzy && existingList) {
      const gitBtn = body.querySelector('[data-action="open-git-inspector"]');
      if (gitBtn) {
        gitBtn.classList.toggle('is-git-dirty', gitDirtyCount > 0);
        gitBtn.innerHTML = `${ico('gitBranch', 'ico-xs')} Git 变更${gitDirtyCount > 0 ? ` (${gitDirtyCount})` : ''}`;
      }
      const hiddenBtn = body.querySelector('[data-action="toggle-hidden-files"]');
      if (hiddenBtn) hiddenBtn.textContent = state.fileTreeShowHidden ? '隐藏点文件' : '显示隐藏';
      if (existingFuzzy.value !== state.fileFuzzyQuery) existingFuzzy.value = state.fileFuzzyQuery;
      existingList.innerHTML = renderFilesListHtml();
      return;
    }

    body.innerHTML = `
      <div class="inspector-section">
        <div class="inspector-section-head">
          <span class="inspector-section-title">${ico('folder', 'ico-sm')} 工作区文件</span>
          <div style="display:flex;gap:4px;flex-wrap:wrap;">
            <button type="button" class="btn btn-ghost btn-xs${gitDirtyCount > 0 ? ' is-git-dirty' : ''}" data-action="open-git-inspector" title="查看工作区实时 Git 变更">${ico('gitBranch', 'ico-xs')} Git 变更${gitDirtyCount > 0 ? ` (${gitDirtyCount})` : ''}</button>
            <button type="button" class="btn btn-ghost btn-xs" data-action="toggle-hidden-files">${state.fileTreeShowHidden ? '隐藏点文件' : '显示隐藏'}</button>
            <button type="button" class="btn btn-ghost btn-xs" data-action="refresh-files">${ico('refresh', 'ico-xs')}</button>
          </div>
        </div>
        <div class="global-search-form" style="margin-bottom:8px;">
          <input id="fileFuzzyInput" class="global-search-input" style="min-height:36px;" type="search" value="${escapeHtml(state.fileFuzzyQuery)}" placeholder="模糊查找工作区文件..." />
        </div>
        <div id="fileTreeResultsContainer">${renderFilesListHtml()}</div>
      </div>
    `;
    const fuzzyEl = body.querySelector('#fileFuzzyInput');
    if (fuzzyEl) {
      let tmr = 0;
      fuzzyEl.addEventListener('input', () => {
        state.fileFuzzyQuery = fuzzyEl.value;
        clearTimeout(tmr);
        tmr = setTimeout(() => runFuzzyFileSearch(state.fileFuzzyQuery), 220);
      });
    }
    return;
  }

  if (state.rightTab === 'tools') {
    const toolsEmpty = state.skills.length === 0
      && state.mcpServers.length === 0
      && !(state.workbench?.promptTemplates?.length);
    if (state.toolsLoading && toolsEmpty) {
      body.innerHTML = `
        <div class="inspector-section">
          <div class="inspector-section-head">
            <span class="inspector-section-title">${ico('sparkles', 'ico-sm')} 工具、技能与模板</span>
          </div>
          <div class="empty-hint" style="padding:18px 8px;text-align:center;">正在加载本地 Codex Skills、MCP 服务器与共享模板...</div>
        </div>
      `;
      return;
    }
    const toolsPayload = {
      skills: getMergedSkillsList(),
      mcpServers: state.mcpServers,
      workbench: state.workbench,
      toolsQuery: state.toolsQuery,
      favSkills: state.favSkills,
    };
    const existingInp = body.querySelector('#toolsSearchInput');
    const existingRes = body.querySelector('#toolsTabResults');
    if (existingInp && existingRes) {
      if (existingInp.value !== state.toolsQuery) existingInp.value = state.toolsQuery;
      existingRes.innerHTML = renderToolsTabResultsHtml(toolsPayload);
      return;
    }
    body.innerHTML = renderToolsTabHtml(toolsPayload);
    const toolsSearchEl = body.querySelector('#toolsSearchInput');
    if (toolsSearchEl) {
      toolsSearchEl.addEventListener('input', () => {
        state.toolsQuery = toolsSearchEl.value;
        const resEl = $('rightBody')?.querySelector('#toolsTabResults');
        if (resEl) {
          resEl.innerHTML = renderToolsTabResultsHtml({
            skills: getMergedSkillsList(),
            mcpServers: state.mcpServers,
            workbench: state.workbench,
            toolsQuery: state.toolsQuery,
            favSkills: state.favSkills,
          });
        }
      });
    }
    return;
  }

  if (state.rightTab === 'inspector') {
    const tid = state.currentThreadId;
    body.innerHTML = renderInspectorTabHtml({
      codexStatus: state.codexStatus,
      rateLimits: state.rateLimits,
      threadDetail: state.currentThread,
      liveDiff: tid ? state.liveDiffByThread.get(tid) : null,
      livePlan: tid ? state.livePlanByThread.get(tid) : null,
      liveTokenUsage: tid ? state.liveTokensByThread.get(tid) : null,
      expandedMap: state.expandedCards,
      expandedDiffs: state.expandedDiffs,
      gitState: {
        gitStatus: state.gitStatus,
        gitLoading: state.gitLoading,
        gitError: state.gitError,
        expandedFiles: state.gitExpandedFiles,
        fileDiffCache: state.gitDiffCache,
        cwd: getActiveWorkspaceCwd(),
      },
    });
    return;
  }

  if (state.rightTab === 'btw') {
    if (!state.currentThreadId) {
      body.innerHTML = '<div class="empty-hint" style="padding:24px;text-align:center;">请先选择一个主线程，再开启旁路提问 (BTW)</div>';
      return;
    }
    const entries = state.btwEntries || [];
    const selectedCount = state.btwSelectedIds.size;
    const clearBtnCls = state.btwClearConfirm ? 'btn btn-danger btn-xs' : 'btn btn-ghost btn-xs';
    const clearBtnLabel = state.btwClearConfirm ? '确认清空?' : '清空';
    body.innerHTML = `
      <div class="inspector-section" style="margin-bottom:10px;">
        <div class="inspector-section-head">
          <span class="inspector-section-title">${ico('chat', 'ico-sm')} 旁路提问 (${entries.length})</span>
          <div style="display:flex;gap:4px;flex-wrap:wrap;">
            ${entries.length ? `<button type="button" class="btn btn-ghost btn-xs" data-action="btw-merge-composer" title="汇总到主线程输入框">${ico('cornerDownRight', 'ico-xs')} 填入${selectedCount > 0 ? ` (${selectedCount})` : ''}</button>` : ''}
            ${entries.length ? `<button type="button" class="btn btn-primary btn-xs" data-action="btw-merge-send" title="汇总并直接发送到主线程">${ico('send', 'ico-xs')} 发入主线${selectedCount > 0 ? ` (${selectedCount})` : ''}</button>` : ''}
            ${entries.length ? `<button type="button" class="${clearBtnCls}" data-action="btw-clear-all">${ico('trash', 'ico-xs')}<span>${clearBtnLabel}</span></button>` : ''}
          </div>
        </div>
        <div class="tool-row-desc">独立轻量 Codex 旁路线程，随时追问原理或核对细节，不污染主线程上下文；支持一键「填入输入框」或「直接发入主线」。</div>
      </div>
      ${entries.length
        ? entries.map((e) => {
            const id = e.id || e.btwId;
            const checked = state.btwSelectedIds.has(id);
            const running = e.status === 'running' || e.status === 'streaming';
            const copyText = `问：${e.question || ''}\n\n答：${e.answer || ''}`.trim();
            const cKey = registerCopyPayload(copyText);
            const cAttr = cKey ? `data-copy-key="${escapeHtml(cKey)}"` : `data-text="${escapeHtml(copyText)}"`;
            return `
              <div class="inspector-section btw-entry-card${running ? ' is-running' : ''}" data-btw-id="${escapeHtml(id)}">
                <div class="inspector-section-head" style="margin-bottom:6px;">
                  <button type="button" class="btn btn-ghost btn-xs" data-action="btw-toggle-select" data-btw-id="${escapeHtml(id)}">
                    ${ico(checked ? 'checkCircle' : 'check', 'ico-xs')} <span>${checked ? '已选' : '选择'}</span>
                  </button>
                  <button type="button" class="icon-btn btw-mini-btn" data-action="btw-delete-one" data-btw-id="${escapeHtml(id)}" title="删除此条" aria-label="删除">${ico('close', 'ico-xs')}</button>
                </div>
                <div style="font-weight:600;font-size:13px;color:var(--text);margin-bottom:6px;">问：${escapeHtml(e.question || '')}</div>
                ${e.reasoning ? `<div class="codex-reasoning-body" style="font-size:12px;margin-bottom:6px;padding:6px 8px;border-radius:8px;background:var(--bg-subtle);">${escapeHtml(e.reasoning)}</div>` : ''}
                <div class="md-body" style="font-size:13px;">
                  ${e.answer ? renderMarkdown(e.answer) : (running ? '<span class="muted">Codex 正在旁路思考...</span>' : (e.error ? `<span style="color:var(--danger);">${escapeHtml(e.error)}</span>` : '<span class="muted">等待回复</span>'))}
                </div>
                <div class="btw-entry-foot">
                  <button type="button" class="btn btn-ghost btn-xs" data-action="copy-text" ${cAttr}>${ico('copy', 'ico-xs')} 复制</button>
                  <button type="button" class="btn btn-ghost btn-xs" data-action="btw-merge-one" data-btw-id="${escapeHtml(id)}">${ico('cornerDownRight', 'ico-xs')} 填入输入框</button>
                  <button type="button" class="btn btn-primary btn-xs" data-action="btw-merge-send-one" data-btw-id="${escapeHtml(id)}">${ico('send', 'ico-xs')} 直接发入主线</button>
                </div>
              </div>
            `;
          }).join('')
        : '<div class="empty-hint" style="padding:18px;text-align:center;">在下方输入任意旁路问题，回车即问</div>'}
    `;
  }
}

// --- Data Loaders ---
async function loadConfig() {
  const res = await api('api/config');
  state.config = res.config || {};
  state.devices = res.devices || [];
  state.network = res.network || null;
  if (res.codexStatus) {
    state.codexStatus = res.codexStatus;
    renderConnModePill();
  }
  const prefs = state.config.uiPrefs || {};
  const rawPal = localStorage.getItem('codexlan_palette') || prefs.palette || prefs.theme || 'obsidian';
  const savedPal = PALETTES.some((p) => p.id === rawPal) ? rawPal : 'obsidian';
  const savedStyle = localStorage.getItem('codexlan_style') || prefs.uiStyle || prefs.style || 'pokespire';
  const savedMotion = localStorage.getItem('codexlan_motion') || prefs.motionTier || 'flagship';
  const savedZoom = Number(localStorage.getItem('codexlan_zoom') || prefs.fontZoom || 100);
  applyAppearance({ palette: savedPal, uiStyle: savedStyle, motionTier: savedMotion, fontZoom: savedZoom }, false);
  renderQuickCommandsRow();
}

function renderQuickCommandsRow() {
  const row = $('quickCommandsRow');
  if (!row) return;
  const phrases = state.config?.quickPhrases || ['继续', '总结当前进度', '运行测试验证', '解释刚才的改动'];
  row.innerHTML = phrases.map((p) => `
    <button type="button" class="quick-chip" data-action="insert-prompt" data-text="${escapeHtml(p)}">${escapeHtml(p)}</button>
  `).join('');
}

async function loadThreads() {
  const archived = state.filterBy === 'archived' ? '1' : '0';
  const res = await api(`api/threads?archived=${archived}&limit=100`);
  state.threads = Array.isArray(res.threads) ? res.threads : [];
  if (Array.isArray(res.pendingApprovals)) {
    state.pendingApprovals = filterResolvedApprovals(res.pendingApprovals);
    renderApprovalBanner();
  }
  renderSidebar();
  renderTopbar();
}

async function loadModels() {
  try {
    const res = await api('api/codex/models');
    state.models = Array.isArray(res.models) ? res.models : [];
    if (!state.selectedModel && state.models.length) {
      const def = state.models.find((m) => m.isDefault) || state.models[0];
      state.selectedModel = def.id || def.model || '';
    }
    renderComposerControls();
  } catch {}
}

async function loadRateLimits() {
  try {
    const res = await api('api/codex/rate-limits');
    state.rateLimits = res.rateLimits || res.usage || null;
    renderRateLimitMini();
    if (state.rightOpen && state.rightTab === 'inspector') renderRightPane();
  } catch {}
}

async function loadWorkspaces() {
  try {
    const res = await api('api/workspaces');
    state.workspaces = {
      defaultCwd: res.defaultCwd || '',
      pinned: res.pinned || [],
      recent: res.recent || [],
      discovered: res.discovered || [],
    };
    if (!state.currentThreadId) renderChatCanvas();
  } catch {}
}

async function loadToolsData() {
  state.toolsLoading = true;
  const wasEmpty = state.skills.length === 0
    && state.mcpServers.length === 0
    && !(state.workbench?.promptTemplates?.length);
  if (wasEmpty && state.rightOpen && state.rightTab === 'tools') {
    renderRightPane();
  }
  const cwd = state.currentThread?.cwd || state.draftCwd || state.workspaces.defaultCwd || '';
  const qCwd = cwd ? `?cwd=${encodeURIComponent(cwd)}` : '';
  try {
    const [skillsRes, mcpRes, wbRes] = await Promise.allSettled([
      api(`api/codex/skills${qCwd}`),
      api('api/codex/mcp'),
      api(`api/workbench${qCwd}`),
    ]);
    if (skillsRes.status === 'fulfilled') state.skills = skillsRes.value.skills || [];
    if (mcpRes.status === 'fulfilled') state.mcpServers = mcpRes.value.servers || [];
    if (wbRes.status === 'fulfilled') state.workbench = wbRes.value || state.workbench;
    state.toolsLoaded = true;
  } finally {
    state.toolsLoading = false;
    if (state.rightOpen && state.rightTab === 'tools') renderRightPane();
  }
}

async function loadWorkspaceTree(targetPath = null) {
  const cwd = targetPath || state.fileTreeCwd || state.currentThread?.cwd || state.workspaces.defaultCwd || '';
  if (!cwd) return;
  state.fileTreeCwd = cwd;
  try {
    const res = await api(`api/workspace/tree?path=${encodeURIComponent(cwd)}&hidden=${state.fileTreeShowHidden ? '1' : '0'}`);
    state.fileTreeItems = res.entries || res.items || [];
    state.fileFuzzyResults = null;
    if (state.rightOpen && state.rightTab === 'files') renderRightPane();
  } catch (err) {
    showToast(`读取目录失败：${err.message}`, true);
  }
}

async function runFuzzyFileSearch(q) {
  const trimmed = String(q || '').trim();
  if (!trimmed) {
    state.fileFuzzyResults = null;
    renderRightPane();
    return;
  }
  const cwd = state.fileTreeCwd || state.currentThread?.cwd || state.workspaces.defaultCwd || '';
  try {
    const res = await api(`api/workspace/fuzzy?cwd=${encodeURIComponent(cwd)}&q=${encodeURIComponent(trimmed)}`);
    if (state.fileFuzzyQuery.trim() !== trimmed) return;
    const raw = res.files || res.results || res.matches || [];
    state.fileFuzzyResults = raw.map((r) => (typeof r === 'string' ? { path: r, name: r.split('/').pop(), type: 'file' } : r));
    renderRightPane();
  } catch {}
}

async function openThread(threadId, opts = {}) {
  if (!threadId) return;
  const seq = ++state.openThreadSeq;
  const prevThreadId = state.currentThreadId;
  const prevThread = state.currentThread;
  const switching = prevThreadId !== threadId;
  if (switching) {
    saveCurrentDraft();
    state.visibleTurnLimit = 24;
    state.btwClearConfirm = false;
    state.btwEntries = [];
    state.btwSelectedIds.clear();
    syncBtwTriggerUi();
    state.composerMentions = [];
    state.draftTitle = '';
    state.optimisticUserTurn = null;
    state.currentThread = null;
    if (state.chatSearchOpen) toggleChatSearch(false);
  }
  state.currentThreadId = threadId;
  state.isNearBottom = switching ? true : state.isNearBottom;
  if (switching) state.planBannerExpanded = false;
  closeAllPopovers();
  if (isSidebarOverlayMode() && !opts.silent) closeMobileSidebar();
  renderSidebar();
  renderDraftBanner();
  if (switching) {
    renderTopbar();
    renderChatCanvas(false, { skipSearchHighlight: true });
    if (state.rightOpen && state.rightTab === 'btw') renderRightPane();
  }
  try {
    const res = await api(`api/threads/${encodeURIComponent(threadId)}`);
    if (seq !== state.openThreadSeq || state.currentThreadId !== threadId) return;
    state.currentThread = res.thread || null;
    if (state.optimisticUserTurn?.threadId === threadId) {
      state.optimisticUserTurn = null;
    }

    // Reconcile streamingByThread to avoid ghost state
    if (!isThreadRunning(state.currentThread)) {
      state.streamingByThread.delete(threadId);
      state.turnStartedAtByThread.delete(threadId);
    } else {
      const stMap = state.streamingByThread.get(threadId);
      if (stMap && Array.isArray(state.currentThread?.turns)) {
        const terminalStatuses = new Set(['completed', 'failed', 'error', 'cancelled', 'interrupted']);
        for (const turn of state.currentThread.turns) {
          for (const it of turn.items || []) {
            if (it?.id && stMap[it.id] && terminalStatuses.has(String(it.status || '').toLowerCase())) {
              delete stMap[it.id];
            }
          }
        }
        if (Object.keys(stMap).length === 0) state.streamingByThread.delete(threadId);
      }
    }

    if (state.currentThread?.diff) state.liveDiffByThread.set(threadId, state.currentThread.diff);
    if (state.currentThread?.plan) state.livePlanByThread.set(threadId, state.currentThread.plan);
    if (state.currentThread?.tokenUsage) state.liveTokensByThread.set(threadId, state.currentThread.tokenUsage);
    if (state.currentThread?.cwd) state.fileTreeCwd = state.currentThread.cwd;
    syncComposerSettingsFromThread(state.currentThread);
    renderTopbar();
    renderApprovalBanner();
    renderPlanBanner();
    renderChatCanvas(switching || state.isNearBottom);
    renderRateLimitMini();
    if (switching) {
      restoreCurrentDraft();
      loadBtwEntries();
      loadGitStatus({ force: false });
    }
    if (!opts.silent) {
      sfx.pageSwitch();
      triggerStagePush($('chatInner'));
    }
    if (state.rightOpen) {
      if (state.rightTab === 'btw') {
        if (!switching) loadBtwEntries();
      } else if (state.rightTab === 'files') loadWorkspaceTree(state.currentThread?.cwd);
      else if (state.rightTab === 'inspector') {
        if (!switching) loadGitStatus({ force: false });
        renderRightPane();
      } else renderRightPane();
    }
  } catch (err) {
    if (seq === state.openThreadSeq && switching) {
      state.currentThreadId = prevThreadId;
      state.currentThread = prevThread;
      renderSidebar();
      renderTopbar();
      renderChatCanvas(false);
    }
    if (!opts.silent) showToast(`加载线程失败：${err.message}`, true);
  }
}

function syncBtwTriggerUi() {
  const btn = $('btwOpenBtn');
  const badge = $('btwBtnBadge');
  const entries = state.btwEntries || [];
  const hasRunning = entries.some((e) => e.status === 'running' || e.status === 'streaming');
  if (btn) btn.classList.toggle('has-live', hasRunning || entries.length > 0);
  if (badge) {
    if (hasRunning) {
      badge.className = 'btw-btn-badge live';
      badge.textContent = '';
    } else if (entries.length > 0) {
      badge.className = 'btw-btn-badge';
      badge.textContent = String(entries.length > 99 ? '99+' : entries.length);
    } else {
      badge.className = 'btw-btn-badge hidden';
      badge.textContent = '';
    }
  }
}

async function loadBtwEntries() {
  if (!state.currentThreadId) {
    state.btwEntries = [];
    syncBtwTriggerUi();
    return;
  }
  const reqTid = state.currentThreadId;
  try {
    const res = await api(`api/threads/${encodeURIComponent(reqTid)}/btw`);
    if (state.currentThreadId !== reqTid) return;
    state.btwEntries = Array.isArray(res.entries) ? res.entries : [];
    syncBtwTriggerUi();
    if (state.rightOpen && state.rightTab === 'btw') renderRightPane();
  } catch {}
}

// --- Turn Actions (Start / Steer / Queue / Interrupt / Fork / Compact / Revert / Review) ---
async function sendPrompt() {
  if (state.sendingPrompt) return;
  const input = $('promptInput');
  const rawText = input.value.trim();
  if (!rawText && !state.attachments.length) return;

  // Handle slash commands directly
  if (rawText.startsWith('/') && !rawText.includes('\n') && SLASH_COMMANDS.some((c) => rawText === c.cmd || rawText.startsWith(`${c.cmd} `))) {
    const [cmd, ...rest] = rawText.split(/\s+/);
    input.value = '';
    autoResizeTextarea(input);
    clearCurrentDraft();
    await executeSlashCommand(cmd, rest.join(' '));
    return;
  }

  state.sendingPrompt = true;
  const prevAttachments = state.attachments.map((a) => ({ ...a }));
  const prevMentions = state.composerMentions.map((m) => ({ ...m }));

  try {
    let tid = state.currentThreadId;
    const wasDraft = !tid;
    if (!tid) {
      try {
        const targetCwd = state.draftCwd || state.workspaces.defaultCwd || undefined;
        const draftTitle = state.draftTitle || state.pendingHandoff?.title || undefined;
        const created = await api('api/threads', {
          method: 'POST',
          body: {
            cwd: targetCwd,
            title: draftTitle,
            model: state.selectedModel || undefined,
            reasoningEffort: state.selectedEffort,
            sandbox: state.selectedSandbox,
            approvalPolicy: state.selectedApproval,
          },
        });
        tid = created.thread?.id;
        if (!tid) throw new Error('未能创建线程');
        clearCurrentDraft(null);
        state.pendingHandoff = null;
        state.draftCwd = '';
        state.draftTitle = '';
        renderDraftBanner();
        renderHandoffBanner();
        await loadThreads();
        await openThread(tid, { silent: true });
      } catch (err) {
        showToast(`新建线程失败：${err.message}`, true);
        sfx.error();
        return;
      }
    }

    const running = isThreadRunning(state.currentThread) || isThreadRunning(getThreadById(tid));
    const mode = running ? (state.config?.runningSendPolicy || 'steer') : 'start';
    const activeMentions = prevMentions
      .filter((m) => m && m.path && (!m.relPath || rawText.includes(`@${m.relPath}`)))
      .map((m) => ({ type: 'mention', name: m.name, path: m.path }));
    const payload = {
      text: rawText,
      attachments: prevAttachments,
      ...(activeMentions.length ? { mentions: activeMentions } : {}),
      mode,
      model: state.selectedModel || undefined,
      reasoningEffort: state.selectedEffort,
      sandbox: state.selectedSandbox,
      approvalPolicy: state.selectedApproval,
    };

    input.value = '';
    autoResizeTextarea(input);
    clearCurrentDraft(wasDraft ? null : tid);
    state.attachments = [];
    state.composerMentions = [];
    closeAtSkillPopover();
    renderAttachmentsStrip();
    sfx.send();

    // Optimistic user bubble while posting (for start / steer modes)
    if (mode !== 'queue' && state.currentThreadId === tid && state.currentThread) {
      state.optimisticUserTurn = {
        threadId: tid,
        text: rawText,
        attachments: prevAttachments,
        createdAt: Date.now(),
      };
      renderChatCanvas(true, { skipSearchHighlight: true });
    }

    try {
      const res = await api(`api/threads/${encodeURIComponent(tid)}/turns`, {
        method: 'POST',
        body: payload,
      });
      if (state.optimisticUserTurn?.threadId === tid) {
        state.optimisticUserTurn = null;
      }
      if (res.action === 'queued') {
        showToast(`已加入队列（第 ${res.queuedCount || 1} 条），本轮结束后自动发送`);
      } else if (res.action === 'steered') {
        showToast('已立即插话引导当前轮次');
      }
      if (state.currentThreadId === tid) {
        await openThread(tid, { silent: true });
      }
    } catch (err) {
      if (state.optimisticUserTurn?.threadId === tid) {
        state.optimisticUserTurn = null;
        if (state.currentThreadId === tid) renderChatCanvas(false);
      }
      input.value = rawText;
      autoResizeTextarea(input);
      state.attachments = prevAttachments;
      state.composerMentions = prevMentions;
      renderAttachmentsStrip();
      saveCurrentDraft();
      showToast(`发送失败：${err.message}`, true);
      sfx.error();
    }
  } finally {
    state.sendingPrompt = false;
  }
}

async function interruptCurrentTurn() {
  if (!state.currentThreadId) return;
  try {
    await api(`api/threads/${encodeURIComponent(state.currentThreadId)}/interrupt`, { method: 'POST' });
    showToast('已发送中断信号');
    sfx.toggle(false);
  } catch (err) {
    showToast(`中断失败：${err.message}`, true);
    sfx.error();
  }
}

async function executeSlashCommand(cmd, arg = '') {
  closeAllPopovers();
  sfx.command();
  if (cmd === '/clear') {
    $('promptInput').value = '';
    autoResizeTextarea($('promptInput'));
    clearCurrentDraft();
    state.attachments = [];
    state.composerMentions = [];
    renderAttachmentsStrip();
    showToast('已清空草稿');
    return;
  }
  if (cmd === '/btw') {
    setRightPaneOpen(true, 'btw');
    setTimeout(() => $('btwPanelInput')?.focus(), 60);
    return;
  }
  if (cmd === '/diff') {
    setRightPaneOpen(true, 'inspector');
    return;
  }
  if (cmd === '/plan') {
    state.planBannerExpanded = !state.planBannerExpanded;
    renderPlanBanner();
    return;
  }
  if (!state.currentThreadId) {
    showToast('请先打开一个线程再执行此命令', true);
    return;
  }
  if (cmd === '/fork') return doForkThread();
  if (cmd === '/compact') return doCompactThread();
  if (cmd === '/revert') return doRevertThread();
  if (cmd === '/review') return doReviewThread(arg);
}

async function doForkThread(lastTurnId = null) {
  if (!state.currentThreadId) return;
  try {
    const res = await api(`api/threads/${encodeURIComponent(state.currentThreadId)}/fork`, {
      method: 'POST',
      body: lastTurnId ? { lastTurnId } : {},
    });
    showToast(lastTurnId ? '已从选定轮次分叉新线程' : '已分叉新线程');
    sfx.success();
    await loadThreads();
    if (res.thread?.id) await openThread(res.thread.id);
  } catch (err) {
    showToast(`分叉失败：${err.message}`, true);
  }
}

function clearThreadLiveCaches(tid) {
  if (!tid) return;
  state.streamingByThread.delete(tid);
  state.liveDiffByThread.delete(tid);
  state.livePlanByThread.delete(tid);
  state.liveTokensByThread.delete(tid);
  state.turnStartedAtByThread.delete(tid);
}

async function doCompactThread() {
  const tid = state.currentThreadId;
  if (!tid) return;
  try {
    showToast('正在压缩上下文...');
    await api(`api/threads/${encodeURIComponent(tid)}/compact`, { method: 'POST' });
    showToast('上下文已压缩');
    sfx.success();
    if (state.currentThreadId === tid) {
      await openThread(tid, { silent: true });
    }
  } catch (err) {
    showToast(`压缩失败：${err.message}`, true);
  }
}

async function doRevertThread(beforeTurnId = null) {
  const tid = state.currentThreadId;
  if (!tid) return;
  const isTargeted = Boolean(beforeTurnId);
  openConfirmModal({
    title: isTargeted ? '回滚至此轮之前 (Revert)' : '撤回最后一轮 (Revert)',
    message: isTargeted
      ? '将回滚当前线程状态至此轮对话之前（该轮及之后的对话上下文将被撤回，不影响已手动提交的 Git 记录）。确认回滚？'
      : '将撤回当前线程最后一轮对话状态（不影响已手动提交的 Git 记录）。确认继续？',
    confirmLabel: isTargeted ? '确认回滚' : '确认撤回',
    danger: isTargeted,
    onConfirm: async () => {
      try {
        await api(`api/threads/${encodeURIComponent(tid)}/revert`, {
          method: 'POST',
          body: isTargeted ? { beforeTurnId } : { numTurns: 1 },
        });
        clearThreadLiveCaches(tid);
        showToast(isTargeted ? '已回滚至目标轮次之前' : '已撤回上一轮');
        sfx.success();
        if (state.currentThreadId === tid) {
          await openThread(tid, { silent: true });
          loadGitStatus({ force: true });
        }
      } catch (err) {
        showToast(`回滚失败：${err.message}`, true);
      }
    },
  });
}

async function doReviewThread(instructions = '') {
  if (!state.currentThreadId) return;
  try {
    showToast('正在启动 Codex 代码审查...');
    await api(`api/threads/${encodeURIComponent(state.currentThreadId)}/review`, {
      method: 'POST',
      body: instructions ? { instructions } : {},
    });
    sfx.success();
  } catch (err) {
    showToast(`启动审查失败：${err.message}`, true);
  }
}

async function persistThreadSetting(patch, prevSnap = null) {
  const tid = state.currentThreadId;
  if (!tid) return;
  const snap = prevSnap || {
    model: state.currentThread?.model ?? state.selectedModel,
    effort: state.currentThread?.reasoningEffort ?? state.currentThread?.effort ?? state.selectedEffort,
    sandbox: state.currentThread?.sandbox ?? state.selectedSandbox,
    approval: state.currentThread?.approvalPolicy ?? state.selectedApproval,
  };
  try {
    const res = await api(`api/threads/${encodeURIComponent(tid)}`, {
      method: 'PATCH',
      body: patch,
    });
    if (res.thread) {
      if (state.currentThreadId === tid) {
        state.currentThread = { ...(state.currentThread || {}), ...res.thread };
      }
      const idx = state.threads.findIndex((t) => t.id === tid);
      if (idx >= 0) state.threads[idx] = { ...state.threads[idx], ...res.thread };
    }
    renderTopbar();
    renderSidebar();
  } catch (err) {
    if (state.currentThreadId === tid) {
      if ('model' in patch) state.selectedModel = snap.model;
      if ('reasoningEffort' in patch) state.selectedEffort = snap.effort;
      if ('sandbox' in patch) state.selectedSandbox = snap.sandbox;
      if ('approvalPolicy' in patch) state.selectedApproval = snap.approval;
      renderComposerControls();
      renderTopbar();
    }
    showToast(`保存线程设置失败：${err.message}`, true);
    sfx.error();
  }
}

// --- Approval & User Input Response ---
async function respondApproval(reqId, decision) {
  const rid = String(reqId);
  if (state.inFlightApprovals.has(rid)) return;
  const req = state.pendingApprovals.find((a) => String(a.requestId) === rid);
  let body = { decision };
  if (req?.kind === 'permissions_approval') {
    body = decision === 'decline'
      ? { decision: 'decline', permissions: {} }
      : { decision, permissions: req.params?.permissions || {}, scope: decision === 'acceptForSession' ? 'session' : 'turn' };
  } else if (req?.kind === 'mcp_elicitation') {
    body = { result: { action: decision === 'accept' ? 'accept' : 'decline' } };
  }
  state.inFlightApprovals.add(rid);
  renderApprovalBanner();
  try {
    await api(`api/approvals/${encodeURIComponent(rid)}`, { method: 'POST', body });
    state.recentlyResolvedApprovals.set(rid, Date.now() + 10000);
    state.pendingApprovals = state.pendingApprovals.filter((a) => String(a.requestId) !== rid);
    state.questionDrafts.delete(rid);
    showToast(decision === 'decline' || decision === 'cancel' ? '已拒绝该请求' : '已批准并继续执行');
    sfx.success();
  } catch (err) {
    showToast(`审批提交失败：${err.message}`, true);
    sfx.error();
  } finally {
    state.inFlightApprovals.delete(rid);
    renderApprovalBanner();
    renderSidebar();
  }
}

async function submitUserInputApproval(reqId) {
  const rid = String(reqId);
  if (state.inFlightApprovals.has(rid)) return;
  const req = state.pendingApprovals.find((a) => String(a.requestId) === rid);
  if (!req) return;
  const questions = Array.isArray(req.params?.questions) ? req.params.questions : [];
  const draft = state.questionDrafts.get(rid) || {};
  const answers = {};
  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    const qId = String(q.id || `q_${i}`);
    const inputEl = document.querySelector(`[data-q-input="${CSS.escape(`${rid}::${qId}`)}"]`);
    const qEntry = draft[qId];
    const typed = (inputEl ? inputEl.value : (qEntry?.text || '')).trim();
    const selSet = qEntry instanceof Set ? qEntry : (qEntry?.selected instanceof Set ? qEntry.selected : null);
    const picked = selSet ? Array.from(selSet) : [];
    const vals = typed ? [...picked, typed] : picked;
    answers[qId] = { answers: vals.length ? vals : [''] };
  }
  state.inFlightApprovals.add(rid);
  renderApprovalBanner();
  try {
    await api(`api/approvals/${encodeURIComponent(rid)}`, {
      method: 'POST',
      body: { answers },
    });
    state.recentlyResolvedApprovals.set(rid, Date.now() + 10000);
    state.pendingApprovals = state.pendingApprovals.filter((a) => String(a.requestId) !== rid);
    state.questionDrafts.delete(rid);
    showToast('已提交回答');
    sfx.success();
  } catch (err) {
    showToast(`提交失败：${err.message}`, true);
    sfx.error();
  } finally {
    state.inFlightApprovals.delete(rid);
    renderApprovalBanner();
    renderSidebar();
  }
}

// --- Upload Handler ---
async function handleFilesUpload(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  for (const file of files) {
    try {
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const raw = String(reader.result || '');
          const idx = raw.indexOf(',');
          resolve(idx >= 0 ? raw.slice(idx + 1) : raw);
        };
        reader.onerror = () => reject(new Error('文件读取失败'));
        reader.readAsDataURL(file);
      });
      const safeName = file.name || `clipboard-${Date.now()}.${(file.type || 'image/png').split('/')[1] || 'png'}`;
      const res = await api('api/upload', {
        method: 'POST',
        body: { name: safeName, mimeType: file.type || 'application/octet-stream', base64 },
      });
      if (res.attachment) {
        state.attachments.push(res.attachment);
        renderAttachmentsStrip();
      }
      sfx.success();
    } catch (err) {
      showToast(`上传 ${file.name} 失败：${err.message}`, true);
      sfx.error();
    }
  }
}

// --- BTW Side-Questions ---
function scheduleBtwRender() {
  if (state.btwRenderTimer) return;
  state.btwRenderTimer = setTimeout(() => {
    state.btwRenderTimer = 0;
    syncBtwTriggerUi();
    if (state.rightOpen && state.rightTab === 'btw') renderRightPane();
  }, 90);
}

async function sendBtwQuestion() {
  const inp = $('btwPanelInput');
  const q = inp.value.trim();
  const tid = state.currentThreadId;
  if (!q || !tid) return;
  inp.value = '';
  autoResizeTextarea(inp);
  sfx.send();
  try {
    const res = await api(`api/threads/${encodeURIComponent(tid)}/btw/ask`, {
      method: 'POST',
      body: {
        question: q,
        model: state.selectedModel || undefined,
        reasoningEffort: state.selectedEffort,
        cwd: state.currentThread?.cwd || undefined,
      },
    });
    if (state.currentThreadId !== tid) return;
    if (res.entry) {
      state.btwEntries = [...state.btwEntries.filter((e) => (e.id || e.btwId) !== (res.entry.id || res.entry.btwId)), res.entry];
      syncBtwTriggerUi();
      if (state.rightOpen && state.rightTab === 'btw') renderRightPane();
    }
  } catch (err) {
    if (state.currentThreadId === tid && inp) {
      inp.value = q;
      autoResizeTextarea(inp);
    }
    showToast(`旁路提问失败：${err.message}`, true);
    sfx.error();
  }
}

async function mergeBtwToMain(btwIds = null, sendToMain = false) {
  if (!state.currentThreadId) return;
  try {
    const running = isThreadRunning(state.currentThread) || isThreadRunning(getThreadById(state.currentThreadId));
    const mode = running ? (state.config?.runningSendPolicy || 'steer') : 'start';
    const res = await api(`api/threads/${encodeURIComponent(state.currentThreadId)}/btw/merge`, {
      method: 'POST',
      body: {
        btwIds: btwIds && btwIds.length ? btwIds : undefined,
        sendToMain: Boolean(sendToMain),
        ...(sendToMain ? { mode } : {}),
      },
    });
    if (Array.isArray(res.entries)) {
      state.btwEntries = res.entries;
      const remainIds = new Set(state.btwEntries.map((e) => e.id || e.btwId));
      for (const sid of Array.from(state.btwSelectedIds)) {
        if (!remainIds.has(sid)) state.btwSelectedIds.delete(sid);
      }
      syncBtwTriggerUi();
      if (state.rightOpen && state.rightTab === 'btw') renderRightPane();
    } else if (btwIds && btwIds.length) {
      btwIds.forEach((id) => state.btwSelectedIds.delete(id));
    } else {
      state.btwSelectedIds.clear();
    }
    if (sendToMain) {
      showToast('已汇总旁路结论并直接发入主线');
      sfx.send();
      await openThread(state.currentThreadId, { silent: true });
    } else if (res.prompt) {
      insertTextIntoComposer(res.prompt);
      showToast('已将旁路结论填入主线输入框并清理已合并条目');
      sfx.success();
    }
  } catch (err) {
    showToast(`合并失败：${err.message}`, true);
  }
}

// --- Global Cmd+K Universal Command Palette (> commands, @ files, #/default FTS5 threads) ---
function getCommandPaletteActions() {
  const hasThread = Boolean(state.currentThreadId);
  return [
    { id: 'new-thread', title: '新建线程 / 切换工作区', sub: '进入轻量草稿模式', icon: 'plus', run: () => openNewThreadModal() },
    { id: 'cmd-fork', title: '/fork · 分叉当前线程', sub: '从此线程创建独立分支', icon: 'gitBranch', disabled: !hasThread, run: () => executeSlashCommand('/fork') },
    { id: 'cmd-compact', title: '/compact · 压缩上下文', sub: '释放当前线程 Token 占用', icon: 'minimize2', disabled: !hasThread, run: () => executeSlashCommand('/compact') },
    { id: 'cmd-review', title: '/review · 启动代码审查', sub: '运行 Codex 原生代码审查模式', icon: 'shieldCheck', disabled: !hasThread, run: () => executeSlashCommand('/review') },
    { id: 'cmd-revert', title: '/revert · 撤回上一轮', sub: '回滚最后一轮对话上下文', icon: 'rotateCcw', disabled: !hasThread, run: () => executeSlashCommand('/revert') },
    { id: 'cmd-btw', title: '/btw · 打开旁路提问面板', sub: '不污染主上下文的独立追问', icon: 'chat', run: () => executeSlashCommand('/btw') },
    { id: 'cmd-diff', title: '/diff · 查看实时变更与 Git', sub: '打开右侧监视面板', icon: 'fileDiff', run: () => executeSlashCommand('/diff') },
    { id: 'cmd-digest', title: '复盘沉淀 (Digest)', sub: '生成当前线程结构化 Markdown 复盘摘要', icon: 'fileText', disabled: !hasThread, run: () => openThreadDigestModal() },
    { id: 'cmd-diag', title: '连接与性能诊断浮窗', sub: '查看服务内存、SSE 状态、DOM 与错误日志', icon: 'activity', run: () => openDiagnosticsModal() },
    { id: 'cmd-settings', title: '工作台与外观设置', sub: '主题配色、网络路由、推送与设备管理', icon: 'settings', run: () => openSettingsModal() },
    { id: 'cmd-git-refresh', title: '刷新工作区 Git 状态', sub: '立即重新检测未提交变更', icon: 'refresh', run: () => { loadGitStatus({ force: true }); showToast('已刷新 Git 状态'); } },
  ];
}

function openGlobalSearchModal(initialQ = '') {
  const modalToken = openModal(
    '万能指令与检索面板 (Cmd+K)',
    `
      <div class="cmd-palette-modes">
        <button type="button" class="filter-chip cmd-mode-chip" data-prefix=""># 线程全文</button>
        <button type="button" class="filter-chip cmd-mode-chip" data-prefix=">">&gt; 执行指令</button>
        <button type="button" class="filter-chip cmd-mode-chip" data-prefix="@">@ 工作区文件</button>
      </div>
      <form id="globalSearchForm" class="global-search-form">
        <input id="globalSearchInput" class="global-search-input" type="search" value="${escapeHtml(initialQ)}" placeholder="输入关键词搜索线程，键入 > 运行指令，键入 @ 查找文件..." autocomplete="off" />
        <button type="submit" class="btn btn-primary btn-sm">${ico('search', 'ico-xs')} 搜索</button>
      </form>
      <div id="globalSearchResults" class="global-search-list">
        <div class="empty-hint">输入关键词即时检索，或点击上方前缀快速切换模式</div>
      </div>
    `,
    (body) => {
      const inp = body.querySelector('#globalSearchInput');
      const list = body.querySelector('#globalSearchResults');
      let searchTimer = 0;
      let reqSeq = 0;

      const syncModeChips = (rawVal) => {
        const s = String(rawVal || '').trimStart();
        const mode = s.startsWith('>') ? '>' : (s.startsWith('@') ? '@' : '');
        body.querySelectorAll('.cmd-mode-chip').forEach((chip) => {
          chip.classList.toggle('active', chip.dataset.prefix === mode);
        });
      };

      const doSearch = async (rawStr) => {
        const mySeq = ++reqSeq;
        const s = String(rawStr || '').trim();
        syncModeChips(s);

        // Mode 1: > Commands
        if (s.startsWith('>')) {
          const q = s.slice(1).trim().toLowerCase();
          const actions = getCommandPaletteActions().filter((a) => !q || `${a.title} ${a.sub}`.toLowerCase().includes(q));
          if (!actions.length) {
            list.innerHTML = '<div class="empty-hint">未找到匹配的指令</div>';
            return;
          }
          list.innerHTML = actions.map((a) => `
            <button type="button" class="global-search-item${a.disabled ? ' is-disabled' : ''}" data-cmd-id="${escapeHtml(a.id)}"${a.disabled ? ' disabled' : ''}>
              <div class="global-search-title" style="display:flex;align-items:center;gap:7px;">${ico(a.icon, 'ico-xs')}<span>${escapeHtml(a.title)}</span></div>
              <div class="global-search-meta"><span>${escapeHtml(a.sub)}</span>${a.disabled ? '<span>需要先打开线程</span>' : ''}</div>
            </button>
          `).join('');
          list.querySelectorAll('[data-cmd-id]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const hit = actions.find((x) => x.id === btn.dataset.cmdId);
              if (!hit || hit.disabled) return;
              closeModal();
              hit.run();
            });
          });
          return;
        }

        // Mode 2: @ Workspace Files
        if (s.startsWith('@')) {
          const q = s.slice(1).trim();
          const cwd = getActiveWorkspaceCwd();
          if (!cwd) {
            list.innerHTML = '<div class="empty-hint">请先选择一个工作区或线程再搜索文件</div>';
            return;
          }
          list.innerHTML = '<div class="empty-hint">正在搜索工作区文件...</div>';
          try {
            const res = await api(`api/workspace/fuzzy?cwd=${encodeURIComponent(cwd)}&q=${encodeURIComponent(q)}`);
            if (mySeq !== reqSeq || modalToken !== state.modalRenderToken) return;
            const raw = res.files || res.results || res.matches || [];
            if (!raw.length) {
              list.innerHTML = '<div class="empty-hint">未找到匹配的工作区文件</div>';
              return;
            }
            const files = raw.slice(0, 30).map((r) => (typeof r === 'string'
              ? { path: r, relPath: r, name: r.split('/').pop() }
              : { path: r.path || r.relPath || r.name, relPath: r.relPath || r.name || r.path, name: r.name || (r.relPath || r.path || '').split('/').pop() }));
            list.innerHTML = files.map((f) => `
              <div class="global-search-item" style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                <button type="button" style="flex:1;min-width:0;text-align:left;" data-open-file="${escapeHtml(f.path)}">
                  <div class="global-search-title codex-card-mono">${escapeHtml(f.relPath)}</div>
                  <div class="global-search-meta"><span>${escapeHtml(f.path)}</span></div>
                </button>
                <button type="button" class="btn btn-ghost btn-xs" data-cite-file="${escapeHtml(f.relPath)}">@引用</button>
              </div>
            `).join('');
            list.querySelectorAll('[data-open-file]').forEach((btn) => {
              btn.addEventListener('click', () => {
                const fp = btn.dataset.openFile;
                closeModal();
                openFilePreviewModal(fp);
              });
            });
            list.querySelectorAll('[data-cite-file]').forEach((btn) => {
              btn.addEventListener('click', () => {
                const rel = btn.dataset.citeFile;
                closeModal();
                insertTextIntoComposer(`@${rel} `);
              });
            });
          } catch (err) {
            if (mySeq !== reqSeq || modalToken !== state.modalRenderToken) return;
            list.innerHTML = `<div class="empty-hint" style="color:var(--danger);">${escapeHtml(err.message)}</div>`;
          }
          return;
        }

        // Mode 3: # or Default SQLite FTS5 Thread Search
        const q = s.startsWith('#') ? s.slice(1).trim() : s;
        if (!q) {
          list.innerHTML = '<div class="empty-hint">输入关键词全文检索历史线程；键入 &gt; 运行快捷指令，键入 @ 查找工作区文件</div>';
          return;
        }
        list.innerHTML = '<div class="empty-hint">正在检索...</div>';
        try {
          const res = await api(`api/search?q=${encodeURIComponent(q)}&limit=30`);
          if (mySeq !== reqSeq || modalToken !== state.modalRenderToken) return;
          const rows = res.results || [];
          if (!rows.length) {
            list.innerHTML = '<div class="empty-hint">未找到匹配结果</div>';
            return;
          }
          list.innerHTML = rows.map((r) => `
            <button type="button" class="global-search-item" data-search-tid="${escapeHtml(r.threadId)}">
              <div class="global-search-title">${escapeHtml(r.title || r.threadId)}</div>
              <div class="global-search-meta">
                <span>${escapeHtml(r.cwd || '')}</span>
                <span>${escapeHtml(formatTimeAgo(r.updatedAt))}</span>
              </div>
              ${r.snippet ? `<div class="global-search-snippet">${escapeHtml(r.snippet)}</div>` : ''}
            </button>
          `).join('');
          list.querySelectorAll('[data-search-tid]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const tid = btn.dataset.searchTid;
              closeModal();
              openThread(tid);
            });
          });
        } catch (err) {
          if (mySeq !== reqSeq || modalToken !== state.modalRenderToken) return;
          list.innerHTML = `<div class="empty-hint" style="color:var(--danger);">${escapeHtml(err.message)}</div>`;
        }
      };

      body.querySelectorAll('.cmd-mode-chip').forEach((chip) => {
        chip.addEventListener('click', () => {
          const pref = chip.dataset.prefix || '';
          const stripped = inp.value.replace(/^\s*[>@#]\s*/, '');
          inp.value = pref ? `${pref} ${stripped}`.trimEnd() + (stripped ? '' : '') : stripped;
          inp.focus();
          doSearch(inp.value);
          sfx.tap();
        });
      });

      inp?.addEventListener('input', () => {
        syncModeChips(inp.value);
        clearTimeout(searchTimer);
        const val = inp.value;
        if (val.trimStart().startsWith('>')) {
          doSearch(val);
        } else {
          searchTimer = setTimeout(() => doSearch(val), 200);
        }
      });

      body.querySelector('#globalSearchForm')?.addEventListener('submit', (e) => {
        e.preventDefault();
        clearTimeout(searchTimer);
        doSearch(inp.value);
      });
      setTimeout(() => inp?.focus(), 40);
      syncModeChips(initialQ);
      if (initialQ) doSearch(initialQ);
    },
  );
}

// --- Tier S: Session One-Click Digest ("复盘沉淀") ---
function buildThreadDigestMarkdown(thread) {
  if (!thread) return '';
  const title = thread.title || `线程 ${String(thread.id || '').slice(0, 8)}`;
  const cwd = thread.cwd || '未指定目录';
  const turns = Array.isArray(thread.turns) ? thread.turns : [];
  const userGoals = [];
  const decisions = [];
  const touchedFiles = new Set();
  const commands = [];

  for (const turn of turns) {
    for (const item of turn.items || []) {
      if (!item || typeof item !== 'object') continue;
      if (item.type === 'userMessage') {
        const parts = Array.isArray(item.content) ? item.content.filter((p) => p?.type === 'text' && p.text).map((p) => p.text) : [];
        const txt = (parts.join(' ') || item.text || '').replace(/\s+/g, ' ').trim();
        if (txt) userGoals.push(txt.slice(0, 180));
      } else if (item.type === 'agentMessage') {
        const txt = String(item.text || '').trim();
        if (txt) {
          const firstLine = txt.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('```')) || txt;
          decisions.push(firstLine.slice(0, 220));
        }
      } else if (item.type === 'fileChange') {
        const changes = Array.isArray(item.changes) ? item.changes : (Array.isArray(item.raw?.changes) ? item.raw.changes : []);
        for (const c of changes) {
          if (c?.path) touchedFiles.add(c.path);
        }
      } else if (item.type === 'commandExecution') {
        const cmd = String(item.command || item.raw?.command || '').replace(/\s+/g, ' ').trim();
        const code = item.exitCode ?? item.raw?.exitCode;
        if (cmd) commands.push({ cmd: cmd.slice(0, 120), code: code === undefined || code === null ? '-' : String(code) });
      }
    }
  }

  const plan = (thread.id && state.livePlanByThread.get(thread.id)) || thread.plan;
  const planSteps = Array.isArray(plan?.plan) ? plan.plan : [];
  const pendingTodos = planSteps.filter((s) => s.status !== 'completed' && s.status !== 'done').map((s) => s.step || s.title || '').filter(Boolean);

  const lines = [
    `# 会话复盘沉淀：${title}`,
    '',
    `- **工作区**：\`${cwd}\``,
    `- **线程 ID**：\`${thread.id || '-'}\``,
    `- **模型 / 策略**：${thread.model || state.selectedModel || '默认'} · ${thread.sandbox || state.selectedSandbox} / ${thread.approvalPolicy || state.selectedApproval}`,
    `- **总轮次**：${turns.length} 轮 · 生成时间：${new Date().toLocaleString('zh-CN')}`,
    '',
    '## 核心诉求与关键决策',
    ...(userGoals.slice(0, 6).map((g, i) => `${i + 1}. **诉求**：${g}`)),
    ...(decisions.slice(-4).map((d) => `- **结论摘要**：${d}`)),
    '',
    '## 涉及修改的文件',
    ...(touchedFiles.size ? Array.from(touchedFiles).map((f) => `- \`${f}\``) : ['- （本线程暂无记录的文件补丁变更）']),
    '',
    '## 执行的关键命令',
    ...(commands.length ? commands.slice(-12).map((c) => `- \`${c.cmd}\` (exit ${c.code})`) : ['- （本线程未执行终端命令）']),
    '',
    '## 待办与下一步 (TODO)',
    ...(pendingTodos.length ? pendingTodos.map((t) => `- [ ] ${t}`) : ['- [ ] 无未完成计划步骤，可继续下一里程碑']),
  ];
  return lines.join('\n');
}

function openThreadDigestModal() {
  if (!state.currentThread) {
    showToast('请先打开一个线程再生成复盘沉淀', true);
    return;
  }
  const md = buildThreadDigestMarkdown(state.currentThread);
  openModal(
    '会话一键复盘沉淀',
    `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
        <span style="font-size:12.5px;color:var(--text-muted);">已自动提取本线程决策、修改文件、命令记录与待办</span>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn btn-ghost btn-xs" id="digestInsertBtn">${ico('cornerDownRight', 'ico-xs')} 插入输入框</button>
          <button type="button" class="btn btn-primary btn-xs" id="digestCopyBtn">${ico('copy', 'ico-xs')} 复制复盘 Markdown</button>
        </div>
      </div>
      <pre class="approval-cmd-pre digest-pre">${escapeHtml(md)}</pre>
    `,
    (body) => {
      body.querySelector('#digestCopyBtn')?.addEventListener('click', () => copyToClipboard(md));
      body.querySelector('#digestInsertBtn')?.addEventListener('click', () => {
        insertTextIntoComposer(md);
        closeModal();
      });
    },
  );
}

// --- Tier S: Connection & Performance Diagnostics Modal ---
async function openDiagnosticsModal() {
  const token = openModal(
    '连接与性能诊断浮窗',
    '<div class="empty-hint" style="padding:18px;text-align:center;">正在采集服务端与前端运行时诊断信息...</div>',
  );
  let serverDiag = null;
  let diagErr = '';
  try {
    serverDiag = await api('api/diagnostics');
  } catch (err) {
    diagErr = err.message || '无法拉取 /api/diagnostics';
  }
  if (token !== state.modalRenderToken) return;

  let swState = '未注册';
  if ('serviceWorker' in navigator) {
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg?.active) swState = `${reg.active.state}${reg.waiting ? ' (有待激活新版本)' : ''}`;
      else if (reg?.installing) swState = 'installing';
    } catch {
      swState = '查询受限';
    }
  } else {
    swState = '不支持';
  }
  if (token !== state.modalRenderToken) return;

  const domNodes = document.getElementsByTagName('*').length;
  const sseStateMap = ['CONNECTING', 'OPEN', 'CLOSED'];
  const sseReady = state.sse ? (sseStateMap[state.sse.readyState] || String(state.sse.readyState)) : 'NONE';
  const copyStoreSize = window.__codexCopyStore instanceof Map ? window.__codexCopyStore.size : 0;
  const bundle = {
    capturedAt: new Date().toISOString(),
    appVersion: `v${APP_VERSION}`,
    server: serverDiag || { error: diagErr },
    client: {
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      dpr: window.devicePixelRatio || 1,
      sseReadyState: sseReady,
      sseReconnectCount: state.sseReconnectCount,
      lastEventId: state.lastEventId || null,
      domNodeCount: domNodes,
      copyStoreEntries: copyStoreSize,
      streamingThreads: state.streamingByThread.size,
      serviceWorker: swState,
      recentErrors: state.clientErrors,
    },
  };
  const bundleText = JSON.stringify(bundle, null, 2);

  $('modalBody').innerHTML = `
    <div class="inspector-section">
      <div class="inspector-section-head">
        <span class="inspector-section-title">${ico('server', 'ico-sm')} 服务端状态</span>
        <span class="pill-badge">${escapeHtml(serverDiag?.connectionMode || state.codexStatus?.mode || 'unknown')}</span>
      </div>
      ${diagErr ? `<div class="empty-hint" style="color:var(--danger);">${escapeHtml(diagErr)}</div>` : `
        <div class="token-stat-grid diag-grid">
          <div class="token-stat-cell"><div class="token-stat-label">运行时间</div><div class="token-stat-val">${serverDiag?.uptimeSec ?? '-'}s</div></div>
          <div class="token-stat-cell"><div class="token-stat-label">RSS 内存</div><div class="token-stat-val">${serverDiag?.memRssMb ?? '-'} MB</div></div>
          <div class="token-stat-cell"><div class="token-stat-label">SSE 客户端 / 活跃轮次</div><div class="token-stat-val">${serverDiag?.sseClients ?? 0} / ${serverDiag?.activeTurns ?? 0}</div></div>
          <div class="token-stat-cell"><div class="token-stat-label">Node / 版本</div><div class="token-stat-val" style="font-size:12.5px;">${escapeHtml(serverDiag?.nodeVersion || '-')} · ${escapeHtml(serverDiag?.version || '')}</div></div>
        </div>
      `}
    </div>
    <div class="inspector-section">
      <div class="inspector-section-head">
        <span class="inspector-section-title">${ico('activity', 'ico-sm')} 前端运行时指标</span>
        <span class="pill-badge">${escapeHtml(sseReady)}</span>
      </div>
      <div class="token-stat-grid diag-grid">
        <div class="token-stat-cell"><div class="token-stat-label">DOM 节点数</div><div class="token-stat-val">${domNodes}</div></div>
        <div class="token-stat-cell"><div class="token-stat-label">SSE 重连 / Last-ID</div><div class="token-stat-val">${state.sseReconnectCount} / ${escapeHtml(String(state.lastEventId || '-'))}</div></div>
        <div class="token-stat-cell"><div class="token-stat-label">Service Worker</div><div class="token-stat-val" style="font-size:12.5px;">${escapeHtml(swState)}</div></div>
        <div class="token-stat-cell"><div class="token-stat-label">视口 / 缓存槽</div><div class="token-stat-val" style="font-size:12.5px;">${window.innerWidth}x${window.innerHeight} · ${copyStoreSize}</div></div>
      </div>
      ${state.clientErrors.length ? `
        <div style="margin-top:10px;">
          <div style="font-size:12px;color:var(--text-muted);margin-bottom:4px;">最近客户端错误 (${state.clientErrors.length})</div>
          <pre class="approval-cmd-pre">${escapeHtml(state.clientErrors.join('\n'))}</pre>
        </div>
      ` : '<div class="empty-hint" style="margin-top:8px;">无最近客户端异常记录</div>'}
    </div>
    <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;">
      <button type="button" class="btn btn-ghost btn-sm" id="diagConnBtn">${ico('radio', 'ico-xs')} 连接管理</button>
      <button type="button" class="btn btn-primary btn-sm" id="diagCopyBtn">${ico('copy', 'ico-xs')} 一键复制诊断包</button>
    </div>
  `;
  $('modalBody').querySelector('#diagCopyBtn')?.addEventListener('click', () => copyToClipboard(bundleText));
  $('modalBody').querySelector('#diagConnBtn')?.addEventListener('click', () => {
    closeModal();
    openConnectionModal();
  });
}

function openNewThreadModal(presetCwd = '') {
  const defaultCwd = presetCwd || state.draftCwd || state.currentThread?.cwd || state.workspaces.defaultCwd || '';
  const allWs = [...(state.workspaces.pinned || []), ...(state.workspaces.recent || [])];
  const seen = new Set();
  const wsPills = allWs.filter((w) => {
    const p = typeof w === 'string' ? w : w.path;
    if (!p || seen.has(p)) return false;
    seen.add(p);
    return true;
  }).slice(0, 8);

  openModal(
    '选择工作区（轻量草稿模式）',
    `
      <form id="newThreadForm" style="display:flex;flex-direction:column;gap:12px;">
        <div style="font-size:12.5px;color:var(--text-muted);line-height:1.5;">
          选择目录后将立即进入轻量草稿态，不会产生空白线程；发送首条指令时自动创建真实线程。
        </div>
        <div>
          <label style="display:block;font-size:12.5px;color:var(--text-muted);margin-bottom:5px;">工作区目录 (cwd)</label>
          <input id="newThreadCwd" class="global-search-input" style="width:100%;" type="text" value="${escapeHtml(defaultCwd)}" placeholder="~/projects/my-app" required />
          ${wsPills.length ? `<div class="filter-chips-row" style="margin-top:7px;">${wsPills.map((w) => {
            const p = typeof w === 'string' ? w : w.path;
            const n = typeof w === 'string' ? p.split('/').pop() : (w.name || p.split('/').pop());
            return `<button type="button" class="filter-chip" data-pick-cwd="${escapeHtml(p)}">${escapeHtml(n)}</button>`;
          }).join('')}</div>` : ''}
        </div>
        <div>
          <label style="display:block;font-size:12.5px;color:var(--text-muted);margin-bottom:5px;">线程标题（可选）</label>
          <input id="newThreadTitle" class="global-search-input" style="width:100%;" type="text" value="${escapeHtml(state.draftTitle || '')}" placeholder="留空则根据首条指令自动命名" />
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px;">
          <button type="button" class="btn btn-ghost btn-sm" id="newThreadCancel">取消</button>
          <button type="submit" class="btn btn-primary btn-sm">${ico('sparkles', 'ico-xs')} 进入草稿态</button>
        </div>
      </form>
    `,
    (body) => {
      const cwdInput = body.querySelector('#newThreadCwd');
      body.querySelectorAll('[data-pick-cwd]').forEach((b) => {
        b.addEventListener('click', () => {
          cwdInput.value = b.dataset.pickCwd;
          sfx.tap();
        });
      });
      body.querySelector('#newThreadCancel')?.addEventListener('click', () => closeModal());
      body.querySelector('#newThreadForm')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const cwd = cwdInput.value.trim();
        const title = body.querySelector('#newThreadTitle').value.trim();
        closeModal();
        enterDraftMode({ cwd, title });
        showToast('已进入草稿模式，输入首条指令发送即创建线程');
        sfx.tap();
      });
    },
  );
}

function clTagClass(tag) {
  if (tag === '新增') return 'tag-add';
  if (tag === '修复') return 'tag-fix';
  if (tag === '优化') return 'tag-opt';
  return 'tag-upd';
}

function buildChangelogTimelineHtml(res) {
  const entries = Array.isArray(res?.entries) ? res.entries : [];
  const curVer = res?.current_version || `v${APP_VERSION}`;
  const sub = `${curVer} · 共 ${entries.length} 个版本记录 · 单一真源 CHANGELOG.md`;
  if (!entries.length) {
    return `<div class="cl-modal-sub">${ico('history', 'ico-xs')}<span>${escapeHtml(sub)}</span></div><div class="md-body">${renderMarkdown(res?.markdown || '暂无更新日志条目')}</div>`;
  }
  const fmtInline = (raw) => escapeHtml(raw || '').replace(/`([^`\n]+)`/g, '<code>$1</code>');
  const cardsHtml = entries.map((e, idx) => {
    const verStr = String(e.version || '').startsWith('v') ? e.version : `v${e.version || ''}`;
    const isLatest = e.isLatest === true || idx === 0;
    const sections = Array.isArray(e.sections) ? e.sections : [];
    let bodyHtml = '';
    if (sections.length) {
      bodyHtml = sections.map((sec) => {
        const tag = sec.tag || '更新';
        const itemsHtml = (sec.items || []).map((it) => {
          if (it && typeof it === 'object') {
            const lead = it.lead ? `<strong>${fmtInline(it.lead)}</strong>${it.text ? '：' : ''}` : '';
            return `<li>${lead}${fmtInline(it.text || '')}</li>`;
          }
          return `<li>${fmtInline(String(it || ''))}</li>`;
        }).join('');
        return `
          <div class="cl-section-block">
            <div class="cl-section-head">
              <span class="cl-tag ${clTagClass(tag)}">${escapeHtml(tag)}</span>
              ${sec.heading ? `<span class="cl-section-heading">${escapeHtml(sec.heading)}</span>` : ''}
            </div>
            ${itemsHtml ? `<ul class="cl-changes">${itemsHtml}</ul>` : ''}
          </div>
        `;
      }).join('');
    } else if (Array.isArray(e.changes) && e.changes.length) {
      const itemsHtml = e.changes.map((c) => {
        if (c && typeof c === 'object') {
          const lead = c.lead ? `<strong>${fmtInline(c.lead)}</strong>${c.text ? '：' : ''}` : '';
          return `<li${c.sub ? ' class="cl-sub"' : ''}>${lead}${fmtInline(c.text || '')}</li>`;
        }
        return `<li>${fmtInline(String(c || ''))}</li>`;
      }).join('');
      bodyHtml = `<ul class="cl-changes">${itemsHtml}</ul>`;
    } else if (e.markdown || e.body) {
      bodyHtml = `<div class="md-body">${renderMarkdown(e.markdown || e.body)}</div>`;
    }
    const topTag = e.tag || sections[0]?.tag || '更新';
    return `
      <article class="cl-item${isLatest ? ' is-latest' : ''}">
        <div class="cl-head">
          <span class="cl-ver">${escapeHtml(verStr)}</span>
          <span class="cl-tag ${clTagClass(topTag)}">${escapeHtml(topTag)}</span>
          ${isLatest ? '<span class="cl-latest">最新</span>' : ''}
          <span class="cl-date">${escapeHtml(e.date || '')}</span>
        </div>
        ${e.title ? `<h4 class="cl-title">${escapeHtml(e.title)}</h4>` : ''}
        ${bodyHtml}
      </article>
    `;
  }).join('');

  return `
    <div class="cl-modal-sub">${ico('history', 'ico-xs')}<span>${escapeHtml(sub)}</span></div>
    <div class="cl-timeline">${cardsHtml}</div>
  `;
}

async function openChangelogModal() {
  const token = openModal('更新日志时间轴', '<div class="empty-hint" style="padding:20px;text-align:center;">正在加载 CHANGELOG.md...</div>');
  try {
    const res = await api('api/changelog');
    if (token !== state.modalRenderToken) return;
    $('modalBody').innerHTML = buildChangelogTimelineHtml(res);
  } catch (err) {
    if (token !== state.modalRenderToken) return;
    $('modalBody').innerHTML = `<div class="empty-hint" style="color:var(--danger);">${escapeHtml(err.message)}</div>`;
  }
}

async function openFilePreviewModal(filePath) {
  return openLocalFile(filePath);
}

function openNewPromptTemplateModal() {
  openModal(
    '新增共享 Prompt 模板',
    `
      <form id="newTplForm" style="display:flex;flex-direction:column;gap:11px;">
        <input id="tplTitleInput" class="global-search-input" type="text" placeholder="模板标题（如：安全审计与边界排查）" required />
        <textarea id="tplTextInput" class="composer-textarea" rows="5" style="border:1px solid var(--border-strong);border-radius:11px;padding:10px;background:var(--bg-input);font-size:16px;" placeholder="模板正文内容..." required></textarea>
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          <button type="button" class="btn btn-ghost btn-sm" id="tplCancelBtn">取消</button>
          <button type="submit" class="btn btn-primary btn-sm">保存模板</button>
        </div>
      </form>
    `,
    (body) => {
      body.querySelector('#tplCancelBtn')?.addEventListener('click', () => closeModal());
      body.querySelector('#newTplForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const title = body.querySelector('#tplTitleInput').value.trim();
        const text = body.querySelector('#tplTextInput').value.trim();
        if (!title || !text) return;
        closeModal();
        try {
          const res = await api('api/workbench/prompts', { method: 'POST', body: { title, text } });
          if (res.state) state.workbench = res.state;
          showToast('模板已保存并同步');
          sfx.success();
          if (state.rightOpen && state.rightTab === 'tools') renderRightPane();
        } catch (err) {
          showToast(`保存失败：${err.message}`, true);
        }
      });
    },
  );
}

function openSettingsModal() {
  const cfg = state.config || {};
  const runningPolicy = cfg.runningSendPolicy || 'steer';
  const bark = cfg.bark || {};

  // Symmetrical 5-palette grid: Obsidian full-row top + 2x2 theme palettes below
  const paletteCards = PALETTES.map((p) => {
    const active = state.uiPalette === p.id;
    return `
      <button type="button" class="policy-opt-card${active ? ' active' : ''}" data-set-palette="${p.id}" style="${p.fullRow ? 'grid-column:1/-1;' : ''}margin-top:0;">
        <div class="policy-opt-body">
          <div class="policy-opt-title"><span>${escapeHtml(p.name)}</span><span class="pill-badge">${p.theme === 'dark' ? '深色' : '浅色'}</span></div>
          <div class="policy-opt-desc">${escapeHtml(p.sub)}</div>
        </div>
        ${active ? ico('check', 'ico-sm') : ''}
      </button>
    `;
  }).join('');

  const devicesHtml = (state.devices || []).map((d) => `
    <div class="tool-row-card">
      <div class="tool-row-main">
        <div class="tool-row-name">${escapeHtml(d.label || d.device || '已登录设备')}${d.current ? ' <span class="pill-badge">本机</span>' : ''}</div>
        <div class="tool-row-desc">最近活跃：${escapeHtml(formatTimeAgo(d.lastSeenAt || d.createdAt))}</div>
      </div>
      ${!d.current ? `<button type="button" class="btn btn-ghost btn-xs" data-revoke-sid="${escapeHtml(d.id || d.sessionId)}">踢下线</button>` : ''}
    </div>
  `).join('');

  openModal(
    '工作台与外观设置',
    `
      <div class="inspector-section">
        <div class="inspector-section-head">
          <span class="inspector-section-title">${ico('globe', 'ico-sm')} 网络连接与本地链接路由（内网 / NAS / 外网）</span>
        </div>
        ${renderNetworkSettingsSectionHtml()}
      </div>

      <div class="inspector-section">
        <div class="inspector-section-head">
          <span class="inspector-section-title">${ico('palette', 'ico-sm')} 主题配色（5 套官配主题）</span>
        </div>
        <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;">${paletteCards}</div>
      </div>

      <div class="inspector-section">
        <div class="inspector-section-head">
          <span class="inspector-section-title">${ico('sparkles', 'ico-sm')} 界面风格、动效、字号与音效</span>
        </div>
        <div class="tool-row-card">
          <div class="tool-row-main"><div class="tool-row-name">界面风格</div><div class="tool-row-desc">精工玻璃版 / 经典原版</div></div>
          <div class="filter-chips-row">
            <button type="button" class="filter-chip${state.uiStyle === 'pokespire' ? ' active' : ''}" data-set-style="pokespire">精工版</button>
            <button type="button" class="filter-chip${state.uiStyle === 'classic' ? ' active' : ''}" data-set-style="classic">经典原版</button>
          </div>
        </div>
        <div class="tool-row-card">
          <div class="tool-row-main"><div class="tool-row-name">动效档位</div></div>
          <div class="filter-chips-row">
            <button type="button" class="filter-chip${state.motionTier === 'flagship' ? ' active' : ''}" data-set-motion="flagship">旗舰</button>
            <button type="button" class="filter-chip${state.motionTier === 'standard' ? ' active' : ''}" data-set-motion="standard">标准</button>
            <button type="button" class="filter-chip${state.motionTier === 'minimal' ? ' active' : ''}" data-set-motion="minimal">极简</button>
          </div>
        </div>
        <div class="tool-row-card" style="flex-direction:column;align-items:stretch;gap:8px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <div class="tool-row-main"><div class="tool-row-name">字体缩放 (<span id="zoomValLabel">${state.fontZoom}%</span>)</div><div class="tool-row-desc">4 档快捷或 85% – 130% 滑块无级调节</div></div>
            <input id="fontZoomRange" type="range" min="85" max="130" step="5" value="${state.fontZoom}" style="width:130px;accent-color:var(--accent);" />
          </div>
          <div class="filter-chips-row" id="fontZoomPresets">
            ${[90, 100, 115, 125].map((pct) => `<button type="button" class="filter-chip${state.fontZoom === pct ? ' active' : ''}" data-zoom-preset="${pct}">${pct}%</button>`).join('')}
          </div>
          <div class="font-preview-box">
            <div class="font-preview-line">对话阅读预览：缩放聊天正文、代码块与侧栏标题，保持紧凑按钮骨架不溢出。</div>
            <code class="font-preview-code" id="fontPreviewCode">const fontZoom = "${state.fontZoom}%";</code>
          </div>
        </div>
        <div class="tool-row-card" style="flex-direction:column;align-items:stretch;gap:8px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <div class="tool-row-main"><div class="tool-row-name">${ico('volume', 'ico-xs')} 交互微音效与提醒</div><div class="tool-row-desc">三通道独立开关，互不干扰</div></div>
            <button type="button" class="btn btn-ghost btn-xs" id="demoSfxBtn">试听</button>
          </div>
          <div class="sfx-channel-list">
            <div class="sfx-channel-row">
              <div class="sfx-channel-copy">
                <div class="sfx-channel-name">交互与操作音</div>
                <div class="sfx-channel-desc">发送、指令、成功与报错反馈</div>
              </div>
              <button type="button" class="filter-chip${(typeof sfx.isActionEnabled === 'function' ? sfx.isActionEnabled() : sfx.isUiEnabled()) ? ' active' : ''}" id="toggleActionSfxBtn">${(typeof sfx.isActionEnabled === 'function' ? sfx.isActionEnabled() : sfx.isUiEnabled()) ? '已开启' : '已关闭'}</button>
            </div>
            <div class="sfx-channel-row">
              <div class="sfx-channel-copy">
                <div class="sfx-channel-name">切换与弹窗微音效</div>
                <div class="sfx-channel-desc">点击、翻页、折叠展开与弹窗微音</div>
              </div>
              <button type="button" class="filter-chip${(typeof sfx.isNavEnabled === 'function' ? sfx.isNavEnabled() : sfx.isUiEnabled()) ? ' active' : ''}" id="toggleNavSfxBtn">${(typeof sfx.isNavEnabled === 'function' ? sfx.isNavEnabled() : sfx.isUiEnabled()) ? '已开启' : '已关闭'}</button>
            </div>
            <div class="sfx-channel-row">
              <div class="sfx-channel-copy">
                <div class="sfx-channel-name">完成与审批提示音</div>
                <div class="sfx-channel-desc">轮次完成与待审批请求提示铃</div>
              </div>
              <button type="button" class="filter-chip${sfx.isChimeEnabled() ? ' active' : ''}" id="toggleChimeBtn">${sfx.isChimeEnabled() ? '已开启' : '已关闭'}</button>
            </div>
            ${typeof sfx.getVolume === 'function' ? `
              <div class="sfx-channel-row">
                <span class="sfx-channel-desc">音效音量 (<span id="sfxVolLabel">${Math.round(sfx.getVolume() * 100)}%</span>)</span>
                <input id="sfxVolRange" type="range" min="15" max="100" step="5" value="${Math.round(sfx.getVolume() * 100)}" style="width:130px;accent-color:var(--accent);" />
              </div>
            ` : ''}
          </div>
        </div>
      </div>

      <div class="inspector-section">
        <div class="inspector-section-head">
          <span class="inspector-section-title">${ico('sliders', 'ico-sm')} Codex 执行行为设置</span>
        </div>
        <div class="tool-row-card">
          <div class="tool-row-main">
            <div class="tool-row-name">运行中点「发送」行为</div>
            <div class="tool-row-desc">Steer 立即插话修正当前轮次；Queue 排队等待本轮结束</div>
          </div>
          <div class="filter-chips-row">
            <button type="button" class="filter-chip${runningPolicy === 'steer' ? ' active' : ''}" data-set-send-policy="steer">立即插话</button>
            <button type="button" class="filter-chip${runningPolicy === 'queue' ? ' active' : ''}" data-set-send-policy="queue">排队发送</button>
          </div>
        </div>
        <div class="tool-row-card">
          <div class="tool-row-main">
            <div class="tool-row-name">优先连接共享 Daemon</div>
            <div class="tool-row-desc">与终端 CLI 共享 codex app-server 实时状态</div>
          </div>
          <button type="button" class="filter-chip${cfg.useSharedDaemon !== false ? ' active' : ''}" id="toggleDaemonPrefBtn">${cfg.useSharedDaemon !== false ? '已开启' : '已关闭'}</button>
        </div>
      </div>

      <div class="inspector-section">
        <div class="inspector-section-head">
          <span class="inspector-section-title">${ico('bell', 'ico-sm')} Bark 推送通知与公网回调</span>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
          <input id="barkUrlInput" class="global-search-input" type="url" value="${escapeHtml(bark.url || '')}" placeholder="https://api.day.app/<你的Key>/" />
        </div>
        <div style="margin-bottom:9px;">
          <div style="font-size:12px;color:var(--text-muted);margin-bottom:5px;">推送触发事件</div>
          <div class="filter-chips-row" id="barkEventsChips">
            ${[
              { key: 'complete', label: '完成', on: bark.events ? bark.events.complete !== false : bark.notifyOnComplete !== false },
              { key: 'approval', label: '审批', on: bark.events ? bark.events.approval !== false : bark.notifyOnApproval !== false },
              { key: 'user_input', label: '提问', on: bark.events ? bark.events.user_input !== false : bark.notifyOnUserInput !== false },
              { key: 'error', label: '报错', on: bark.events ? bark.events.error !== false : bark.notifyOnError !== false },
            ].map((ev) => `<button type="button" class="filter-chip${ev.on ? ' active' : ''}" data-bark-event="${ev.key}" aria-pressed="${ev.on ? 'true' : 'false'}">${ev.label}</button>`).join('')}
          </div>
        </div>
        <div style="margin-bottom:10px;">
          <label for="publicBaseUrlInput" style="display:block;font-size:12px;color:var(--text-muted);margin-bottom:4px;">工作台回调地址 (publicBaseUrl，点击 Bark 通知直达对应线程)</label>
          <input id="publicBaseUrlInput" class="global-search-input" style="width:100%;" type="url" value="${escapeHtml(cfg.publicBaseUrl || '')}" placeholder="https://your-domain.example/codex/" />
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;">
          <button type="button" class="btn btn-ghost btn-sm" id="testBarkBtn">测试推送</button>
          <button type="button" class="btn btn-primary btn-sm" id="saveBarkBtn">保存通知与地址</button>
        </div>
      </div>

      <div class="inspector-section">
        <div class="inspector-section-head">
          <span class="inspector-section-title">${ico('lock', 'ico-sm')} 安全与设备管理</span>
          <button type="button" class="btn btn-ghost btn-xs" id="changePinBtn">修改口令</button>
        </div>
        ${devicesHtml || '<div class="empty-hint">暂无其他活跃设备</div>'}
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
          <button type="button" class="btn btn-sm approval-btn-deny" id="logoutBtn">${ico('lock', 'ico-xs')} 退出登录</button>
        </div>
      </div>
    `,
    (body) => {
      const syncSettingsInPlace = () => {
        body.querySelectorAll('[data-set-palette]').forEach((b) => {
          const active = b.dataset.setPalette === state.uiPalette;
          b.classList.toggle('active', active);
          const checkIco = b.querySelector(':scope > svg.ico');
          if (active && !checkIco) b.insertAdjacentHTML('beforeend', ico('check', 'ico-sm'));
          else if (!active && checkIco) checkIco.remove();
        });
        body.querySelectorAll('[data-set-style]').forEach((b) => {
          b.classList.toggle('active', b.dataset.setStyle === state.uiStyle);
        });
        body.querySelectorAll('[data-set-motion]').forEach((b) => {
          b.classList.toggle('active', b.dataset.setMotion === state.motionTier);
        });
        body.querySelectorAll('[data-set-send-policy]').forEach((b) => {
          b.classList.toggle('active', b.dataset.setSendPolicy === (state.config?.runningSendPolicy || 'steer'));
        });
        const dmBtn = body.querySelector('#toggleDaemonPrefBtn');
        if (dmBtn) {
          const on = state.config?.useSharedDaemon !== false;
          dmBtn.classList.toggle('active', on);
          dmBtn.textContent = on ? '已开启' : '已关闭';
        }
      };

      bindNetworkSettingsSection(body);
      body.querySelectorAll('[data-set-palette]').forEach((btn) => {
        btn.addEventListener('click', () => {
          applyAppearance({ palette: btn.dataset.setPalette }, true);
          sfx.tap();
          syncSettingsInPlace();
        });
      });
      body.querySelectorAll('[data-set-style]').forEach((btn) => {
        btn.addEventListener('click', () => {
          applyAppearance({ uiStyle: btn.dataset.setStyle }, true);
          sfx.toggle(btn.dataset.setStyle === 'pokespire');
          syncSettingsInPlace();
        });
      });
      body.querySelectorAll('[data-set-motion]').forEach((btn) => {
        btn.addEventListener('click', () => {
          applyAppearance({ motionTier: btn.dataset.setMotion }, true);
          sfx.tap();
          syncSettingsInPlace();
        });
      });
      const zoomRange = body.querySelector('#fontZoomRange');
      const syncZoomUi = (val, persist = false) => {
        applyAppearance({ fontZoom: val }, persist);
        const zLbl = body.querySelector('#zoomValLabel');
        if (zLbl) zLbl.textContent = `${state.fontZoom}%`;
        if (zoomRange) zoomRange.value = String(state.fontZoom);
        const codeEl = body.querySelector('#fontPreviewCode');
        if (codeEl) codeEl.textContent = `const fontZoom = "${state.fontZoom}%";`;
        body.querySelectorAll('[data-zoom-preset]').forEach((b) => {
          b.classList.toggle('active', Number(b.dataset.zoomPreset) === state.fontZoom);
        });
      };
      zoomRange?.addEventListener('input', () => syncZoomUi(Number(zoomRange.value), false));
      zoomRange?.addEventListener('change', () => syncZoomUi(Number(zoomRange.value), true));
      body.querySelectorAll('[data-zoom-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
          syncZoomUi(Number(btn.dataset.zoomPreset), true);
          sfx.tap();
        });
      });
      body.querySelector('#toggleActionSfxBtn')?.addEventListener('click', (e) => {
        const cur = typeof sfx.isActionEnabled === 'function' ? sfx.isActionEnabled() : sfx.isUiEnabled();
        const next = !cur;
        if (typeof sfx.setActionEnabled === 'function') sfx.setActionEnabled(next);
        else sfx.setUiEnabled(next);
        e.currentTarget.classList.toggle('active', next);
        e.currentTarget.textContent = next ? '已开启' : '已关闭';
        if (next) sfx.success();
      });
      body.querySelector('#toggleNavSfxBtn')?.addEventListener('click', (e) => {
        const cur = typeof sfx.isNavEnabled === 'function' ? sfx.isNavEnabled() : sfx.isUiEnabled();
        const next = !cur;
        if (typeof sfx.setNavEnabled === 'function') sfx.setNavEnabled(next);
        e.currentTarget.classList.toggle('active', next);
        e.currentTarget.textContent = next ? '已开启' : '已关闭';
        if (next) sfx.toggle(true);
      });
      body.querySelector('#toggleChimeBtn')?.addEventListener('click', (e) => {
        const next = !sfx.isChimeEnabled();
        sfx.setChimeEnabled(next);
        e.currentTarget.classList.toggle('active', next);
        e.currentTarget.textContent = next ? '已开启' : '已关闭';
        if (next) sfx.done();
      });
      const volRange = body.querySelector('#sfxVolRange');
      volRange?.addEventListener('input', () => {
        const pct = Number(volRange.value) || 80;
        const lbl = body.querySelector('#sfxVolLabel');
        if (lbl) lbl.textContent = `${pct}%`;
        if (typeof sfx.setVolume === 'function') sfx.setVolume(pct / 100);
      });
      volRange?.addEventListener('change', () => {
        if (typeof sfx.isNavEnabled === 'function' ? sfx.isNavEnabled() : true) sfx.tap();
      });
      body.querySelector('#demoSfxBtn')?.addEventListener('click', () => sfx.demo());
      body.querySelectorAll('[data-set-send-policy]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const val = btn.dataset.setSendPolicy;
          await api('api/config', { method: 'PATCH', body: { runningSendPolicy: val } });
          state.config.runningSendPolicy = val;
          renderComposerControls();
          sfx.tap();
          syncSettingsInPlace();
        });
      });
      body.querySelector('#toggleDaemonPrefBtn')?.addEventListener('click', async () => {
        const next = !(state.config?.useSharedDaemon !== false);
        await api('api/config', { method: 'PATCH', body: { useSharedDaemon: next } });
        state.config.useSharedDaemon = next;
        sfx.toggle(next);
        syncSettingsInPlace();
      });
      body.querySelectorAll('[data-bark-event]').forEach((chip) => {
        chip.addEventListener('click', () => {
          const next = !chip.classList.contains('active');
          chip.classList.toggle('active', next);
          chip.setAttribute('aria-pressed', next ? 'true' : 'false');
          sfx.tap();
        });
      });
      body.querySelector('#saveBarkBtn')?.addEventListener('click', async () => {
        const url = body.querySelector('#barkUrlInput').value.trim();
        const publicBaseUrl = body.querySelector('#publicBaseUrlInput')?.value.trim() || '';
        const events = {};
        body.querySelectorAll('[data-bark-event]').forEach((chip) => {
          events[chip.dataset.barkEvent] = chip.classList.contains('active');
        });
        const barkPayload = {
          url,
          enabled: Boolean(url),
          events,
          notifyOnComplete: events.complete !== false,
          notifyOnApproval: events.approval !== false,
          notifyOnUserInput: events.user_input !== false,
          notifyOnError: events.error !== false,
        };
        await api('api/config', { method: 'PATCH', body: { bark: barkPayload, publicBaseUrl } });
        state.config.bark = { ...(state.config.bark || {}), ...barkPayload };
        state.config.publicBaseUrl = publicBaseUrl;
        showToast('Bark 通知与回调地址已保存');
        sfx.success();
      });
      body.querySelector('#testBarkBtn')?.addEventListener('click', async () => {
        const url = body.querySelector('#barkUrlInput').value.trim();
        try {
          await api('api/notify/test', { method: 'POST', body: { url } });
          showToast('测试推送已发送');
          sfx.success();
        } catch (err) {
          showToast(`推送失败：${err.message}`, true);
        }
      });
      body.querySelector('#changePinBtn')?.addEventListener('click', () => {
        closeModal();
        openInputModal({
          title: '修改访问口令 (PIN)',
          label: '请输入 4–32 位新访问口令：',
          placeholder: '输入新口令',
          confirmLabel: '更新口令',
          onConfirm: async (newPin) => {
            try {
              await api('api/config/pin', { method: 'POST', body: { newPin } });
              showToast('访问口令已更新');
              sfx.success();
            } catch (err) {
              showToast(`更新失败：${err.message}`, true);
            }
          },
        });
      });
      body.querySelectorAll('[data-revoke-sid]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const sid = btn.dataset.revokeSid;
          await api('api/config/devices/revoke', { method: 'POST', body: { sessionId: sid } });
          btn.closest('.tool-row-card')?.remove();
          showToast('已吊销该设备会话');
          await loadConfig();
        });
      });
      body.querySelector('#logoutBtn')?.addEventListener('click', async () => {
        closeModal();
        await api('api/auth/logout', { method: 'POST' }).catch(() => {});
        showLockScreen('');
      });
    },
  );
}

// --- In-Thread Search (Cmd+Shift+F) ---
function toggleChatSearch(forceOpen = null) {
  state.chatSearchOpen = forceOpen === null ? !state.chatSearchOpen : Boolean(forceOpen);
  const bar = $('chatSearchBar');
  bar.classList.toggle('hidden', !state.chatSearchOpen);
  if (state.chatSearchOpen) {
    setTimeout(() => $('chatSearchInput')?.focus(), 30);
    applyChatSearchHighlight();
  } else {
    state.chatSearchQuery = '';
    $('chatSearchInput').value = '';
    clearChatSearchHighlight();
  }
}

function clearChatSearchHighlight() {
  const inner = $('chatInner');
  if (inner) {
    inner.querySelectorAll('mark.chat-search-mark').forEach((m) => {
      const parent = m.parentNode;
      if (!parent) return;
      parent.replaceChild(document.createTextNode(m.textContent || ''), m);
      parent.normalize();
    });
  }
  state.chatSearchMatches = [];
  state.chatSearchIdx = -1;
  const countEl = $('chatSearchCount');
  if (countEl) countEl.textContent = '0 / 0';
}

function applyChatSearchHighlight() {
  clearChatSearchHighlight();
  const rawQ = state.chatSearchQuery.trim();
  if (!rawQ) return;

  // Auto-expand earlier hidden turns so search covers full conversation history
  if (state.visibleTurnLimit < 9999 && document.querySelector('[data-action="expand-earlier-turns"]')) {
    state.visibleTurnLimit = 9999;
    renderChatCanvas(false);
    return; // renderChatCanvas re-invokes applyChatSearchHighlight()
  }

  const inner = $('chatInner');
  if (!inner) return;
  const qLower = rawQ.toLowerCase();
  const roots = inner.querySelectorAll('.msg-bubble, .codex-card-title, .codex-card-body, .codex-reasoning-body, .codex-cmd-terminal');
  const marks = [];

  for (const root of roots) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        const p = node.parentElement;
        if (!p || p.closest('script, style, button, .md-copy-btn, .turn-block-actions, mark.chat-search-mark')) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const textNodes = [];
    let cur;
    while ((cur = walker.nextNode())) textNodes.push(cur);

    for (const tn of textNodes) {
      const val = tn.nodeValue;
      const lower = val.toLowerCase();
      let idx = lower.indexOf(qLower);
      if (idx < 0) continue;
      const frag = document.createDocumentFragment();
      let last = 0;
      while (idx >= 0) {
        if (idx > last) frag.appendChild(document.createTextNode(val.slice(last, idx)));
        const mark = document.createElement('mark');
        mark.className = 'chat-search-mark';
        mark.textContent = val.slice(idx, idx + rawQ.length);
        frag.appendChild(mark);
        marks.push(mark);
        last = idx + rawQ.length;
        idx = lower.indexOf(qLower, last);
      }
      if (last < val.length) frag.appendChild(document.createTextNode(val.slice(last)));
      tn.parentNode.replaceChild(frag, tn);
    }
  }

  state.chatSearchMatches = marks;
  if (marks.length) {
    jumpChatSearchMatch(0);
  }
}

function jumpChatSearchMatch(nextIdx) {
  const total = state.chatSearchMatches.length;
  if (!total) {
    $('chatSearchCount').textContent = '0 / 0';
    return;
  }
  state.chatSearchIdx = (nextIdx + total) % total;
  state.chatSearchMatches.forEach((n, i) => n.classList.toggle('is-active-hit', i === state.chatSearchIdx));
  const target = state.chatSearchMatches[state.chatSearchIdx];
  const parentGroup = target.closest('.codex-step-group.is-collapsed');
  if (parentGroup) {
    parentGroup.classList.remove('is-collapsed');
    const gid = parentGroup.dataset.groupId;
    if (gid) state.expandedCards.set(gid, true);
  }
  const parentCard = target.closest('.codex-card.is-collapsed');
  if (parentCard) parentCard.classList.remove('is-collapsed');
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  $('chatSearchCount').textContent = `${state.chatSearchIdx + 1} / ${total}`;
}

// --- SSE Real-Time Event Stream ---
function closeSse() {
  clearTimeout(state.sseReconnectTimer);
  if (state.sse) {
    try { state.sse.close(); } catch {}
    state.sse = null;
  }
}

function silentForegroundRecovery() {
  if (!state.authenticated) return;
  loadThreads().catch(() => {});
  loadPeerStatus();
  api('api/codex/status')
    .then((res) => {
      if (res && typeof res === 'object') {
        state.codexStatus = res.status && typeof res.status === 'object' ? res.status : res;
        renderConnModePill();
      }
    })
    .catch(() => {});
  if (state.currentThreadId) {
    openThread(state.currentThreadId, { silent: true }).catch(() => {});
  }
  if (state.rightOpen && state.rightTab === 'inspector') {
    loadGitStatus({ force: true });
  }
}

function connectSse() {
  closeSse();
  if (!state.authenticated) return;
  const qs = state.lastEventId ? `?lastEventId=${encodeURIComponent(state.lastEventId)}` : '';
  const es = new EventSource(`api/events${qs}`);
  state.sse = es;

  es.onopen = () => {
    if (state.sseHadDisconnect) {
      state.sseHadDisconnect = false;
      silentForegroundRecovery();
    }
  };

  es.onmessage = (ev) => {
    if (ev.lastEventId) state.lastEventId = String(ev.lastEventId);
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg && msg.lastEventId !== undefined && msg.lastEventId !== null) {
      state.lastEventId = String(msg.lastEventId);
    }
    handleSseEvent(msg);
  };

  es.onerror = () => {
    closeSse();
    if (!state.authenticated) return;
    state.sseHadDisconnect = true;
    state.sseReconnectCount += 1;
    state.codexStatus = { ...(state.codexStatus || {}), state: 'reconnecting' };
    renderConnModePill();
    state.sseReconnectTimer = setTimeout(connectSse, 2500);
  };
}

function ensureStreamingMap(threadId) {
  let m = state.streamingByThread.get(threadId);
  if (!m) {
    m = {};
    state.streamingByThread.set(threadId, m);
  }
  return m;
}

function handleSseEvent(ev) {
  const type = ev.type;
  if (!type || type === 'ping' || type === 'heartbeat') return;

  if (type === 'connected') {
    if (ev.codexStatus && typeof ev.codexStatus === 'object') {
      state.codexStatus = ev.codexStatus;
      renderConnModePill();
    }
    if (Array.isArray(ev.pendingApprovals)) {
      state.pendingApprovals = filterResolvedApprovals(ev.pendingApprovals);
      renderApprovalBanner();
      renderSidebar();
    }
    return;
  }

  if (type === 'status') {
    const prevState = state.codexStatus?.state;
    const nextStatus = (ev.status && typeof ev.status === 'object')
      ? ev.status
      : (ev.codexStatus && typeof ev.codexStatus === 'object' ? ev.codexStatus : ev);
    state.codexStatus = nextStatus;
    renderConnModePill();
    if (state.codexStatus?.state === 'connected' && prevState !== 'connected') {
      if (state.skills.length === 0 && state.mcpServers.length === 0) {
        loadToolsData().catch(() => {});
      }
    }
    if (state.rightOpen && state.rightTab === 'inspector') renderRightPane();
    return;
  }

  if (type === 'rate_limits') {
    state.rateLimits = ev.rateLimits || ev;
    renderRateLimitMini();
    if (state.rightOpen && state.rightTab === 'inspector') renderRightPane();
    return;
  }

  if (type === 'approval_requested') {
    const req = ev.approval || ev;
    const filtered = filterResolvedApprovals([req]);
    if (!filtered.length) return;
    const exists = state.pendingApprovals.some((a) => String(a.requestId) === String(req.requestId));
    if (!exists) {
      state.pendingApprovals = [...state.pendingApprovals, req];
      sfx.permission();
    }
    renderApprovalBanner();
    renderSidebar();
    return;
  }

  if (type === 'approval_resolved') {
    const rid = String(ev.requestId);
    state.recentlyResolvedApprovals.set(rid, Date.now() + 10000);
    state.pendingApprovals = state.pendingApprovals.filter((a) => String(a.requestId) !== rid);
    state.questionDrafts.delete(rid);
    renderApprovalBanner();
    renderSidebar();
    return;
  }

  if (type === 'thread_updated') {
    loadThreads().catch(() => {});
    const isCurrentChanged = ev.threadId && ev.threadId === state.currentThreadId;
    const changedIds = Array.isArray(ev.changedThreadIds) ? ev.changedThreadIds : (Array.isArray(ev.threadIds) ? ev.threadIds : []);
    const isCurrentInList = Boolean(state.currentThreadId && changedIds.includes(state.currentThreadId));
    if (isCurrentChanged && (ev.method === 'thread/reverted' || ev.method === 'thread/compacted' || ev.method === 'thread/name/updated' || ev.source === 'sqlite')) {
      openThread(ev.threadId, { silent: true });
    } else if (isCurrentInList && !isThreadRunning(state.currentThread)) {
      openThread(state.currentThreadId, { silent: true });
    }
    return;
  }

  if (type === 'turn_started') {
    const tid = ev.threadId;
    if (tid) {
      state.turnStartedAtByThread.set(tid, Date.now());
      const t = getThreadById(tid);
      if (t) {
        t.activeTurnId = ev.turnId || 'active';
        t.status = 'active';
        t.lastActivityAt = ev.timestamp || new Date().toISOString();
      }
      if (state.currentThread && state.currentThread.id === tid) {
        state.currentThread.activeTurnId = ev.turnId || 'active';
        state.currentThread.status = 'active';
        renderTopbar();
        renderComposerControls();
      }
      renderSidebar();
    }
    return;
  }

  if (type === 'turn_completed') {
    const tid = ev.threadId;
    if (tid) {
      state.streamingByThread.delete(tid);
      state.turnStartedAtByThread.delete(tid);
      const t = getThreadById(tid);
      if (t) {
        t.activeTurnId = null;
        t.status = ev.turn?.status === 'failed' ? 'systemError' : 'idle';
        t.lastActivityAt = ev.timestamp || new Date().toISOString();
      }
      if (tid === state.currentThreadId) {
        if (ev.turn?.status === 'failed') sfx.error();
        else if (ev.turn?.status !== 'interrupted') sfx.done();
        openThread(tid, { silent: true });
        loadGitStatus({ force: true });
      }
      loadThreads().catch(() => {});
    }
    return;
  }

  if (type === 'turn_queued') {
    if (ev.threadId === state.currentThreadId) {
      if (state.currentThread && Array.isArray(ev.queuedTurns)) {
        state.currentThread.queuedTurns = ev.queuedTurns;
        state.currentThread.queuedCount = Number(ev.queuedCount ?? ev.queuedTurns.length);
        renderComposerControls();
      } else {
        openThread(ev.threadId, { silent: true });
      }
    }
    loadThreads().catch(() => {});
    return;
  }

  if (type === 'item_started' || type === 'item_completed') {
    const tid = ev.threadId;
    const item = ev.item || {};
    const itemId = ev.itemId || item.id;
    if (!tid || !itemId) return;
    if (type === 'item_started' && item.type === 'userMessage' && state.optimisticUserTurn?.threadId === tid) {
      state.optimisticUserTurn = null;
    }
    const map = ensureStreamingMap(tid);
    const prev = map[itemId] || {};
    map[itemId] = {
      ...prev,
      ...item,
      id: itemId,
      status: type === 'item_completed' ? (item.status || 'completed') : (item.status || 'inProgress'),
      raw: item,
    };
    if (tid === state.currentThreadId) scheduleChatRender(false, null);
    return;
  }

  if (type === 'item_delta') {
    const tid = ev.threadId;
    const itemId = ev.itemId;
    if (!tid || !itemId) return;
    const map = ensureStreamingMap(tid);
    const cur = map[itemId] || {
      id: itemId,
      type: ev.kind === 'commandOutput' ? 'commandExecution' : (ev.kind === 'reasoningSummary' || ev.kind === 'reasoningText' ? 'reasoning' : (ev.kind === 'fileChangePatch' || ev.kind === 'fileChangeOutput' ? 'fileChange' : (ev.kind === 'plan' ? 'plan' : 'agentMessage'))),
      status: 'inProgress',
      text: '',
      reasoningSummary: '',
      reasoningText: '',
      commandOutput: '',
      fileOutput: '',
      patch: '',
    };
    const delta = String(ev.delta || '');
    if (ev.kind === 'agentMessage' || ev.kind === 'plan') cur.text = `${cur.text || ''}${delta}`;
    else if (ev.kind === 'commandOutput') cur.commandOutput = `${cur.commandOutput || ''}${delta}`;
    else if (ev.kind === 'fileChangeOutput') cur.fileOutput = `${cur.fileOutput || ''}${delta}`;
    else if (ev.kind === 'fileChangePatch') cur.patch = ev.params?.patch || ev.params?.diff || cur.patch;
    else if (ev.kind === 'reasoningSummary') cur.reasoningSummary = `${cur.reasoningSummary || ''}${delta}`;
    else if (ev.kind === 'reasoningSummaryPart') cur.reasoningSummary = `${cur.reasoningSummary || ''}\n`;
    else if (ev.kind === 'reasoningText') cur.reasoningText = `${cur.reasoningText || ''}${delta}`;
    map[itemId] = cur;
    if (tid === state.currentThreadId) scheduleChatRender(false, itemId);
    return;
  }

  if (type === 'plan_updated') {
    if (ev.threadId) {
      state.livePlanByThread.set(ev.threadId, ev);
      if (ev.threadId === state.currentThreadId) {
        renderPlanBanner();
        if (state.rightOpen && state.rightTab === 'inspector') renderRightPane();
      }
    }
    return;
  }

  if (type === 'diff_updated') {
    if (ev.threadId) {
      state.liveDiffByThread.set(ev.threadId, ev);
      if (ev.threadId === state.currentThreadId && state.rightOpen && state.rightTab === 'inspector') {
        renderRightPane();
      }
    }
    return;
  }

  if (type === 'token_usage') {
    if (ev.threadId && ev.tokenUsage) {
      state.liveTokensByThread.set(ev.threadId, ev.tokenUsage);
      if (ev.threadId === state.currentThreadId) {
        renderComposerControls();
        renderRateLimitMini();
        if (state.rightOpen && state.rightTab === 'inspector') renderRightPane();
      }
    }
    return;
  }

  // BTW side-question live streaming (handles orphan deltas + throttled render)
  if (type.startsWith('btw_')) {
    if (ev.threadId && ev.threadId !== state.currentThreadId) return;
    if (type === 'btw_updated' && Array.isArray(ev.entries)) {
      state.btwEntries = ev.entries;
      const validIds = new Set(ev.entries.map((item) => item.id || item.btwId));
      for (const sid of Array.from(state.btwSelectedIds)) {
        if (!validIds.has(sid)) state.btwSelectedIds.delete(sid);
      }
      syncBtwTriggerUi();
      if (state.rightOpen && state.rightTab === 'btw') renderRightPane();
      return;
    }
    if (ev.btwId) {
      let idx = state.btwEntries.findIndex((e) => (e.id || e.btwId) === ev.btwId);
      if (type === 'btw_started') {
        const entry = ev.entry || { id: ev.btwId, question: ev.question || '', answer: '', reasoning: '', status: 'running' };
        if (idx >= 0) state.btwEntries[idx] = entry;
        else state.btwEntries.push(entry);
      } else {
        if (idx < 0) {
          state.btwEntries.push({
            id: ev.btwId,
            question: ev.question || '旁路提问',
            answer: '',
            reasoning: '',
            status: 'running',
          });
          idx = state.btwEntries.length - 1;
        }
        if (type === 'btw_delta') state.btwEntries[idx].answer = `${state.btwEntries[idx].answer || ''}${ev.delta || ''}`;
        if (type === 'btw_reasoning_delta') state.btwEntries[idx].reasoning = `${state.btwEntries[idx].reasoning || ''}${ev.delta || ''}`;
        if (type === 'btw_completed') {
          state.btwEntries[idx].status = 'completed';
          if (ev.answer !== undefined) state.btwEntries[idx].answer = ev.answer;
          sfx.done();
        }
        if (type === 'btw_error') {
          state.btwEntries[idx].status = 'error';
          state.btwEntries[idx].error = ev.error || '旁路请求出错';
        }
      }
      if (type === 'btw_delta' || type === 'btw_reasoning_delta') {
        scheduleBtwRender();
      } else {
        clearTimeout(state.btwRenderTimer);
        state.btwRenderTimer = 0;
        syncBtwTriggerUi();
        if (state.rightOpen && state.rightTab === 'btw') renderRightPane();
      }
    }
  }
}

// --- Helpers ---
function insertTextIntoComposer(text) {
  const inp = $('promptInput');
  if (!inp) return;
  const start = inp.selectionStart ?? inp.value.length;
  const end = inp.selectionEnd ?? inp.value.length;
  inp.value = inp.value.slice(0, start) + text + inp.value.slice(end);
  inp.focus();
  autoResizeTextarea(inp);
  saveCurrentDraft();
  closeAllPopovers();
}

function autoResizeTextarea(el) {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${Math.min(180, Math.max(38, el.scrollHeight))}px`;
}

function openMobileSidebar() {
  if (isRightOverlayMode() && state.rightOpen) {
    setRightPaneOpen(false);
  }
  $('sidebar').classList.add('open');
  $('mobileBackdrop').classList.remove('hidden');
  focusActiveSessionInSidebar();
}

function closeMobileSidebar() {
  $('sidebar').classList.remove('open');
  if (!state.rightOpen || !isRightOverlayMode()) {
    $('mobileBackdrop').classList.add('hidden');
  }
}

// --- Tier S: Voice Dictation (Web Speech API) ---
function stopVoiceDictation(silent = false) {
  const btn = $('voiceDictateBtn');
  if (state.voiceRecognition) {
    try { state.voiceRecognition.stop(); } catch {}
    state.voiceRecognition = null;
  }
  state.voiceRecording = false;
  if (btn) {
    btn.classList.remove('is-recording', 'active');
    btn.setAttribute('aria-pressed', 'false');
    btn.title = '语音速记输入';
  }
  if (!silent) sfx.toggle(false);
}

function toggleVoiceDictation() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    showToast('当前浏览器不支持语音速记输入', true);
    return;
  }
  if (state.voiceRecording) {
    stopVoiceDictation(false);
    return;
  }
  const inp = $('promptInput');
  const btn = $('voiceDictateBtn');
  const rec = new SR();
  rec.lang = 'zh-CN';
  rec.continuous = true;
  rec.interimResults = true;
  const baseText = inp ? inp.value : '';
  let finalBuf = '';

  rec.onstart = () => {
    state.voiceRecording = true;
    if (btn) {
      btn.classList.add('is-recording', 'active');
      btn.setAttribute('aria-pressed', 'true');
      btn.title = '正在听写，点击停止';
    }
    showToast('语音听写已开始，请说话...');
    sfx.toggle(true);
  };
  rec.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const seg = e.results[i][0]?.transcript || '';
      if (e.results[i].isFinal) finalBuf += seg;
      else interim += seg;
    }
    if (inp) {
      const prefix = baseText && !/\s$/.test(baseText) ? `${baseText} ` : baseText;
      inp.value = `${prefix}${finalBuf}${interim}`;
      autoResizeTextarea(inp);
      saveCurrentDraft();
    }
  };
  rec.onerror = (e) => {
    if (e?.error && e.error !== 'aborted' && e.error !== 'no-speech') {
      showToast(`语音听写失败：${e.error}`, true);
    }
    stopVoiceDictation(true);
  };
  rec.onend = () => {
    if (state.voiceRecording) stopVoiceDictation(true);
  };
  state.voiceRecognition = rec;
  try {
    rec.start();
  } catch (err) {
    stopVoiceDictation(true);
    showToast(`无法启动语音听写：${err.message}`, true);
  }
}

function initVoiceDictationUi() {
  const btn = $('voiceDictateBtn');
  if (!btn) return;
  const supported = Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  btn.classList.toggle('hidden', !supported);
  if (supported) {
    btn.innerHTML = '<svg class="ico ico-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="22"/></svg>';
  }
}

// --- Tier A: Coarse-Pointer Edge-Swipe for Overlay Drawers ---
function initEdgeSwipeDrawers() {
  const shell = $('appShell');
  if (!shell) return;
  let startX = 0;
  let startY = 0;
  let startEdge = null; // 'left' | 'right' | 'sidebar' | 'rightPane' | null
  let tracking = false;

  const isHorizontalScroller = (target) => {
    if (!target || typeof target.closest !== 'function') return false;
    return Boolean(target.closest('pre, code, table, .codex-diff-pre, .codex-cmd-terminal, .codex-controls-scroll, .filter-chips-row, .md-table-wrap, input, textarea, [contenteditable="true"]'));
  };

  shell.addEventListener('touchstart', (e) => {
    if (!e.touches || e.touches.length !== 1) return;
    if (!window.matchMedia('(pointer: coarse)').matches) return;
    if (!$('modalOverlay')?.classList.contains('hidden') || !$('lightboxOverlay')?.classList.contains('hidden')) return;
    const t = e.touches[0];
    startX = t.clientX;
    startY = t.clientY;
    startEdge = null;
    tracking = false;

    const sidebarOpen = $('sidebar')?.classList.contains('open');
    const rightOverlayOpen = state.rightOpen && isRightOverlayMode();
    if (sidebarOpen) {
      startEdge = 'sidebar';
      tracking = true;
      return;
    }
    if (rightOverlayOpen) {
      if (isHorizontalScroller(e.target)) return;
      startEdge = 'rightPane';
      tracking = true;
      return;
    }
    if (isHorizontalScroller(e.target)) return;
    if (startX <= 26 && isSidebarOverlayMode()) {
      startEdge = 'left';
      tracking = true;
    } else if (startX >= window.innerWidth - 26 && isRightOverlayMode()) {
      startEdge = 'right';
      tracking = true;
    }
  }, { passive: true });

  shell.addEventListener('touchend', (e) => {
    if (!tracking || !startEdge || !e.changedTouches || !e.changedTouches.length) return;
    tracking = false;
    const t = e.changedTouches[0];
    const dx = t.clientX - startX;
    const dy = Math.abs(t.clientY - startY);
    if (dy > 48) return;
    if (startEdge === 'left' && dx > 56) {
      openMobileSidebar();
      sfx.tap();
    } else if (startEdge === 'right' && dx < -56) {
      setRightPaneOpen(true);
      sfx.tap();
    } else if (startEdge === 'sidebar' && dx < -56) {
      closeMobileSidebar();
    } else if (startEdge === 'rightPane' && dx > 56) {
      setRightPaneOpen(false);
    }
    startEdge = null;
  }, { passive: true });
}

function copyToClipboard(text) {
  if (!navigator.clipboard) {
    showToast('当前浏览器不支持自动复制', true);
    return;
  }
  navigator.clipboard.writeText(String(text || ''))
    .then(() => { showToast('已复制到剪贴板'); sfx.success(); })
    .catch(() => showToast('复制失败', true));
}

// --- Mount Static SVG Icons (Zero Emoji) ---
function mountStaticIcons() {
  $('globalSearchBtn').innerHTML = ico('search', 'ico-sm');
  $('newSessionBtn').innerHTML = `${ico('plus', 'ico-xs')}<span>新建</span>`;
  $('closeSidebarBtn').innerHTML = ico('close', 'ico-sm');
  $('searchIconSlot').innerHTML = ico('search', 'ico-xs');
  $('openSettingsBtn').innerHTML = `${ico('settings', 'ico-sm')}<span>设置</span>`;
  $('refreshSidebarBtn').innerHTML = ico('refresh', 'ico-sm');
  const peerArrow = $('peerSwitchArrow');
  if (peerArrow) peerArrow.innerHTML = ico('external', 'ico-xs');
  $('openSidebarBtn').innerHTML = ico('menu', 'ico-md');
  $('sessionMoreBtn').innerHTML = ico('moreHorizontal', 'ico-md');
  $('toggleRightBtn').innerHTML = ico('panelRight', 'ico-md');
  $('chatSearchIconSlot').innerHTML = ico('search', 'ico-xs');
  $('chatSearchPrev').innerHTML = ico('chevronUp', 'ico-xs');
  $('chatSearchNext').innerHTML = ico('chevronDown', 'ico-xs');
  $('chatSearchClose').innerHTML = ico('close', 'ico-xs');
  $('scrollBottomBtn').insertAdjacentHTML('beforeend', ico('arrowDown', 'ico-sm'));

  $('slashBtn').innerHTML = `${ico('slash', 'ico-xs')}<span>斜杠命令</span>`;
  $('skillBtn').innerHTML = `${ico('sparkles', 'ico-xs')}<span>Skills</span>`;
  $('tplBtn').innerHTML = `${ico('command', 'ico-xs')}<span>模板库</span>`;
  $('composerExtrasBtn').innerHTML = ico('plus', 'ico-sm');
  $('photoBtn').innerHTML = ico('image', 'ico-sm');
  $('fileBtn').innerHTML = ico('paperclip', 'ico-sm');
  $('btwOpenBtn').innerHTML = `${ico('chat', 'ico-sm')}<span id="btwBtnBadge" class="btw-btn-badge hidden"></span>`;
  $('stopBtn').innerHTML = ico('stop', 'ico-sm');
  $('sendBtn').innerHTML = ico('arrowUp', 'ico-sm');
  const dropIco = $('dropOverlayIcon');
  if (dropIco) dropIco.innerHTML = ico('upload', 'ico-xl');

  $('rightTabFiles').innerHTML = `${ico('folder', 'ico-xs')}<span>文件</span>`;
  $('rightTabTools').innerHTML = `${ico('wrench', 'ico-xs')}<span>工具</span>`;
  $('rightTabInspector').innerHTML = `${ico('gauge', 'ico-xs')}<span>监视</span>`;
  $('rightTabBtw').innerHTML = `${ico('chat', 'ico-xs')}<span>旁路</span>`;
  $('closeRightBtn').innerHTML = ico('close', 'ico-sm');
  $('btwPanelSendBtn').innerHTML = ico('arrowUp', 'ico-sm');
  $('modalCloseBtn').innerHTML = ico('close', 'ico-sm');
  $('lightboxClose').innerHTML = ico('close', 'ico-sm');
}

// --- Event Wiring ---
function bindEvents() {
  // Login form
  $('loginForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pin = $('pinInput').value.trim();
    if (!pin) return;
    $('loginError').textContent = '';
    try {
      const res = await api('api/auth/login', { method: 'POST', body: { pin }, allow401: true });
      state.device = res.device || null;
      $('pinInput').value = '';
      sfx.success();
      await bootAuthenticatedApp();
    } catch (err) {
      $('loginError').textContent = err.message || '口令错误，请重试';
      sfx.error();
    }
  });

  // Sidebar & Topbar buttons
  $('brandUpdateBtn')?.addEventListener('click', () => handleBrandUpdateClick());
  $('brandVersionPill')?.addEventListener('click', () => openChangelogModal());
  $('peerSwitchBtn')?.addEventListener('click', () => {
    sfx.tap();
    const cwd = state.currentThread?.cwd || state.draftCwd || state.workspaces.defaultCwd || '';
    const url = buildPeerUrl({ cwd });
    const win = window.open(url, '_blank', 'noopener');
    if (!win) window.location.href = url;
  });
  $('globalSearchBtn')?.addEventListener('click', () => openGlobalSearchModal($('sidebarSearch').value.trim()));
  $('newSessionBtn')?.addEventListener('click', () => {
    enterDraftMode({ cwd: state.currentThread?.cwd || state.draftCwd || state.workspaces.defaultCwd || '' });
    sfx.tap();
  });
  $('backParentBtn')?.addEventListener('click', () => {
    const pid = $('backParentBtn')?.dataset.parentThreadId;
    if (pid) openThread(pid);
  });
  $('gitChangesTopBtn')?.addEventListener('click', () => {
    setRightPaneOpen(true, 'inspector');
    loadGitStatus({ force: true });
    sfx.tap();
  });
  $('openSidebarBtn')?.addEventListener('click', () => { openMobileSidebar(); sfx.tap(); });
  $('closeSidebarBtn')?.addEventListener('click', () => closeMobileSidebar());
  $('mobileBackdrop')?.addEventListener('click', () => {
    closeMobileSidebar();
    if (isRightOverlayMode() && state.rightOpen) setRightPaneOpen(false);
  });
  $('openSettingsBtn')?.addEventListener('click', () => openSettingsModal());
  $('sidebarNetPill')?.addEventListener('click', () => { sfx.tap(); openSettingsModal(); });
  $('refreshSidebarBtn')?.addEventListener('click', async () => {
    sfx.tap();
    await Promise.all([loadThreads(), loadRateLimits()]);
    showToast('已刷新线程与限额');
  });

  // Conn mode pill: click -> connection modal; long-press (500ms) or Shift-click -> diagnostics modal
  const connPill = $('connModePill');
  if (connPill) {
    let lpTimer = 0;
    let lpTriggered = false;
    const cancelLp = () => {
      clearTimeout(lpTimer);
      lpTimer = 0;
    };
    connPill.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      lpTriggered = false;
      cancelLp();
      lpTimer = setTimeout(() => {
        lpTimer = 0;
        lpTriggered = true;
        sfx.command();
        openDiagnosticsModal();
      }, 500);
    });
    connPill.addEventListener('pointerup', cancelLp);
    connPill.addEventListener('pointerleave', cancelLp);
    connPill.addEventListener('pointercancel', cancelLp);
    connPill.addEventListener('click', (e) => {
      if (lpTriggered) {
        lpTriggered = false;
        e.preventDefault();
        return;
      }
      if (e.shiftKey) {
        e.preventDefault();
        sfx.command();
        openDiagnosticsModal();
        return;
      }
      openConnectionModal();
    });
  }

  $('voiceDictateBtn')?.addEventListener('click', () => toggleVoiceDictation());
  $('ctxUsageBadge')?.addEventListener('click', () => {
    if ($('ctxUsageBadge')?.classList.contains('is-danger') && state.currentThreadId) {
      executeSlashCommand('/compact');
    }
  });

  // Keyboard activation (Enter / Space) on role="button" .session-item rows
  $('sidebarList')?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const item = e.target.closest('.session-item[data-action="select-thread"]');
    if (!item || e.target !== item) return;
    e.preventDefault();
    if (item.dataset.threadId) openThread(item.dataset.threadId);
  });

  // Persist user-input approval free-text drafts so re-renders never wipe typed text
  $('approvalBanner')?.addEventListener('input', (e) => {
    const inp = e.target.closest('.question-free-input');
    if (!inp) return;
    const rid = String(inp.dataset.reqId || '');
    const qid = String(inp.dataset.qId || '');
    if (!rid || !qid) return;
    let draft = state.questionDrafts.get(rid);
    if (!draft) { draft = {}; state.questionDrafts.set(rid, draft); }
    const cur = draft[qid];
    if (cur instanceof Set) {
      draft[qid] = { selected: cur, text: inp.value };
    } else if (!cur || typeof cur !== 'object') {
      draft[qid] = { selected: new Set(), text: inp.value };
    } else {
      cur.text = inp.value;
    }
  });
  $('activeTasksPill')?.addEventListener('click', () => {
    sfx.tap();
    openActiveTasksModal();
  });

  // Sidebar search, group, sort, filter
  $('sidebarSearch')?.addEventListener('input', (e) => {
    state.sidebarQuery = e.target.value;
    renderSidebar();
    scheduleSidebarFullTextSearch(state.sidebarQuery);
  });
  $('sidebarSearch')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      openGlobalSearchModal(e.target.value.trim());
    }
  });
  $('grpProjectBtn')?.addEventListener('click', () => {
    state.groupBy = 'project';
    localStorage.setItem('codexlan_grp', 'project');
    $('grpProjectBtn').classList.add('active');
    $('grpAllBtn').classList.remove('active');
    syncSlidingTabs();
    renderSidebar();
    sfx.tap();
  });
  $('grpAllBtn')?.addEventListener('click', () => {
    state.groupBy = 'all';
    localStorage.setItem('codexlan_grp', 'all');
    $('grpAllBtn').classList.add('active');
    $('grpProjectBtn').classList.remove('active');
    syncSlidingTabs();
    renderSidebar();
    sfx.tap();
  });
  $('sidebarSortBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const menu = $('sidebarSortMenu');
    const open = menu.classList.contains('hidden');
    closeAllPopovers(open ? 'sidebarSortMenu' : null);
    menu.classList.toggle('hidden', !open);
    $('sidebarSortBtn').setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  $('sidebarSortMenu')?.addEventListener('click', (e) => {
    const opt = e.target.closest('[data-sort-val]');
    if (!opt) return;
    state.sortBy = opt.dataset.sortVal;
    localStorage.setItem('codexlan_sort', state.sortBy);
    $('sidebarSortLabel').textContent = opt.textContent;
    $('sidebarSortMenu').querySelectorAll('[data-sort-val]').forEach((b) => {
      const act = b === opt;
      b.classList.toggle('active', act);
      b.setAttribute('aria-selected', act ? 'true' : 'false');
    });
    closeAllPopovers();
    renderSidebar();
    sfx.tap();
  });
  $('sidebarFilters')?.addEventListener('click', async (e) => {
    const chip = e.target.closest('[data-filter]');
    if (!chip) return;
    const prev = state.filterBy;
    state.filterBy = chip.dataset.filter;
    $('sidebarFilters').querySelectorAll('[data-filter]').forEach((c) => c.classList.toggle('active', c === chip));
    sfx.tap();
    if (prev === 'archived' || state.filterBy === 'archived') {
      await loadThreads();
    } else {
      renderSidebar();
    }
  });

  // Rate limits mini popover
  const toggleRatePop = (e) => {
    e?.stopPropagation?.();
    const pop = $('rateLimitPopover');
    const open = pop.classList.contains('hidden');
    closeAllPopovers(open ? 'rateLimitPopover' : null);
    if (open) {
      const tok = (state.currentThreadId && state.liveTokensByThread.get(state.currentThreadId)) || state.currentThread?.tokenUsage;
      pop.innerHTML = renderRateLimitPopoverHtml(state.rateLimits, tok);
      pop.classList.remove('hidden');
      $('rateLimitMini').setAttribute('aria-expanded', 'true');
      loadRateLimits();
    }
  };
  $('rateLimitMini')?.addEventListener('click', toggleRatePop);
  $('rateLimitMini')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleRatePop(e); }
  });

  // Topbar session more menu
  $('sessionMoreBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const menu = $('sessionMoreMenu');
    const open = menu.classList.contains('hidden');
    closeAllPopovers(open ? 'sessionMoreMenu' : null);
    menu.classList.toggle('hidden', !open);
    $('sessionMoreBtn').setAttribute('aria-expanded', open ? 'true' : 'false');
  });

  // Right drawer controls
  $('toggleRightBtn')?.addEventListener('click', () => { setRightPaneOpen(!state.rightOpen); sfx.tap(); });
  $('closeRightBtn')?.addEventListener('click', () => { setRightPaneOpen(false); sfx.tap(); });
  $('rightTabFiles')?.addEventListener('click', () => { setRightPaneOpen(true, 'files'); sfx.tap(); });
  $('rightTabTools')?.addEventListener('click', () => { setRightPaneOpen(true, 'tools'); sfx.tap(); });
  $('rightTabInspector')?.addEventListener('click', () => { setRightPaneOpen(true, 'inspector'); sfx.tap(); });
  $('rightTabBtw')?.addEventListener('click', () => { setRightPaneOpen(true, 'btw'); sfx.tap(); });

  // Composer controls & popovers
  $('composerExtrasBtn')?.addEventListener('click', () => {
    const ext = $('composerExtras');
    const collapsed = ext.classList.toggle('collapsed');
    document.body.classList.toggle('composer-extras-open', !collapsed);
    $('composerExtrasBtn').setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    $('composerExtrasBtn').classList.toggle('active', !collapsed);
    sfx.toggle(!collapsed);
  });
  $('slashBtn')?.addEventListener('click', (e) => { e.stopPropagation(); openSlashPopover(''); });
  $('skillBtn')?.addEventListener('click', (e) => { e.stopPropagation(); openSkillPopover(); });
  $('tplBtn')?.addEventListener('click', (e) => { e.stopPropagation(); openTplPopover(); });
  $('modelTierBtn')?.addEventListener('click', (e) => { e.stopPropagation(); openModelPopover(); });
  $('sandboxBtn')?.addEventListener('click', (e) => { e.stopPropagation(); openSandboxPopover(); });
  $('approvalPolicyBtn')?.addEventListener('click', (e) => { e.stopPropagation(); openApprovalPopover(); });
  $('btwOpenBtn')?.addEventListener('click', () => {
    setRightPaneOpen(true, 'btw');
    setTimeout(() => $('btwPanelInput')?.focus(), 60);
    sfx.tap();
  });
  $('photoBtn')?.addEventListener('click', () => $('photoInput').click());
  $('fileBtn')?.addEventListener('click', () => $('fileInput').click());
  $('photoInput')?.addEventListener('change', (e) => { handleFilesUpload(e.target.files); e.target.value = ''; });
  $('fileInput')?.addEventListener('change', (e) => { handleFilesUpload(e.target.files); e.target.value = ''; });

  const promptInput = $('promptInput');
  promptInput?.addEventListener('input', () => {
    autoResizeTextarea(promptInput);
    saveCurrentDraft();
    const val = promptInput.value;
    if (val.startsWith('/') && !val.includes(' ') && !val.includes('\n')) {
      closeAtSkillPopover();
      openSlashPopover(val);
    } else {
      if (!$('slashPopover').classList.contains('hidden')) {
        $('slashPopover').classList.add('hidden');
      }
      detectAtSkillTrigger();
    }
  });
  promptInput?.addEventListener('click', () => detectAtSkillTrigger());
  promptInput?.addEventListener('keydown', (e) => {
    if (state.atSkillMode && !$('atSkillPopover')?.classList.contains('hidden')) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (state.atSkillItems.length) {
          state.atSkillActiveIdx = (state.atSkillActiveIdx + 1) % state.atSkillItems.length;
          renderAtSkillPopover();
        }
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (state.atSkillItems.length) {
          state.atSkillActiveIdx = (state.atSkillActiveIdx - 1 + state.atSkillItems.length) % state.atSkillItems.length;
          renderAtSkillPopover();
        }
        return;
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && !e.isComposing && state.atSkillItems.length) {
        e.preventDefault();
        applyAtSkillSelection(state.atSkillActiveIdx);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        closeAtSkillPopover();
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendPrompt();
    }
  });
  // Clipboard paste image/file auto-upload
  promptInput?.addEventListener('paste', (e) => {
    const dt = e.clipboardData;
    if (!dt) return;
    const files = [];
    if (dt.files && dt.files.length) {
      for (const f of dt.files) files.push(f);
    } else if (dt.items && dt.items.length) {
      for (const item of dt.items) {
        if (item.kind === 'file') {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
    }
    if (files.length) {
      e.preventDefault();
      showToast(`正在上传剪贴板中的 ${files.length} 个附件...`);
      handleFilesUpload(files);
    }
  });

  // Drag-and-drop overlay on main stage & composer
  const mainStage = document.querySelector('.main-stage');
  const dropOverlay = $('dropOverlay');
  const hasDraggedFiles = (e) => {
    const types = e.dataTransfer?.types;
    return Boolean(types && (types.includes('Files') || Array.from(types).includes('Files')));
  };
  mainStage?.addEventListener('dragenter', (e) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    state.dragDepth += 1;
    dropOverlay?.classList.remove('hidden');
  });
  mainStage?.addEventListener('dragover', (e) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  mainStage?.addEventListener('dragleave', (e) => {
    if (!hasDraggedFiles(e)) return;
    state.dragDepth = Math.max(0, state.dragDepth - 1);
    if (state.dragDepth === 0) dropOverlay?.classList.add('hidden');
  });
  mainStage?.addEventListener('drop', (e) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    state.dragDepth = 0;
    dropOverlay?.classList.add('hidden');
    if (e.dataTransfer?.files?.length) {
      showToast(`正在上传拖入的 ${e.dataTransfer.files.length} 个附件...`);
      handleFilesUpload(e.dataTransfer.files);
    }
  });
  $('sendBtn')?.addEventListener('click', () => sendPrompt());
  $('stopBtn')?.addEventListener('click', () => interruptCurrentTurn());

  // BTW panel input
  const btwInput = $('btwPanelInput');
  btwInput?.addEventListener('input', () => autoResizeTextarea(btwInput));
  btwInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendBtwQuestion();
    }
  });
  $('btwPanelSendBtn')?.addEventListener('click', () => sendBtwQuestion());

  // Chat scroll & scroll-to-bottom FAB
  const chatScroll = $('chatScroll');
  chatScroll?.addEventListener('scroll', () => {
    const gap = chatScroll.scrollHeight - chatScroll.scrollTop - chatScroll.clientHeight;
    state.isNearBottom = gap < 90;
    $('scrollBottomBtn').classList.toggle('hidden', state.isNearBottom);
    if (state.isNearBottom) {
      state.hasUnreadBelow = false;
      $('scrollUnreadDot')?.classList.add('hidden');
    }
  }, { passive: true });
  $('scrollBottomBtn')?.addEventListener('click', () => {
    chatScroll.scrollTo({ top: chatScroll.scrollHeight, behavior: 'smooth' });
  });

  // In-thread search bar
  $('chatSearchInput')?.addEventListener('input', (e) => {
    state.chatSearchQuery = e.target.value;
    applyChatSearchHighlight();
  });
  $('chatSearchInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      jumpChatSearchMatch(state.chatSearchIdx + (e.shiftKey ? -1 : 1));
    } else if (e.key === 'Escape') {
      toggleChatSearch(false);
    }
  });
  $('chatSearchPrev')?.addEventListener('click', () => jumpChatSearchMatch(state.chatSearchIdx - 1));
  $('chatSearchNext')?.addEventListener('click', () => jumpChatSearchMatch(state.chatSearchIdx + 1));
  $('chatSearchClose')?.addEventListener('click', () => toggleChatSearch(false));

  // Modal & Lightbox close
  $('modalCloseBtn')?.addEventListener('click', () => closeModal());
  $('modalOverlay')?.addEventListener('click', (e) => { if (e.target === $('modalOverlay')) closeModal(); });
  $('lightboxClose')?.addEventListener('click', () => closeLightbox());
  $('lightboxOverlay')?.addEventListener('click', (e) => { if (e.target === $('lightboxOverlay')) closeLightbox(); });

  // Global keyboard shortcuts (Cmd+K global search, Cmd+Shift+F in-thread search)
  document.addEventListener('keydown', (e) => {
    if (!state.authenticated) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openGlobalSearchModal();
    } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      toggleChatSearch(true);
    }
  });

  // Close popovers when clicking outside
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.model-popover, .slash-popover, .workbench-popover, .session-more-wrap, .sort-pill-wrap, #rateLimitPopover, #rateLimitMini')) {
      closeAllPopovers();
    }
  });

  // Delegated Actions across Sidebar, Chat, Approvals, Right Drawer & Popovers
  document.addEventListener('click', async (e) => {
    // Code block copy buttons inside rendered Markdown
    const copyCodeBtn = e.target.closest('[data-copy-code]');
    if (copyCodeBtn) {
      const codeEl = copyCodeBtn.closest('.md-code-wrap')?.querySelector('pre code');
      if (codeEl) copyToClipboard(codeEl.textContent || '');
      return;
    }

    // Inline Markdown images with data-lightbox attribute
    const lbEl = e.target.closest('[data-lightbox]');
    if (lbEl) {
      const src = lbEl.dataset.lightbox || lbEl.getAttribute('src') || '';
      if (src) {
        e.preventDefault();
        openLightbox(src);
      }
      return;
    }

    const actEl = e.target.closest('[data-action]');
    if (!actEl) return;
    const action = actEl.dataset.action;

    if (action === 'select-thread' || action === 'jump-thread') {
      openThread(actEl.dataset.threadId);
      return;
    }
    if (action === 'toggle-project-group') {
      const k = actEl.dataset.groupKey;
      if (state.collapsedGroups.has(k)) state.collapsedGroups.delete(k);
      else state.collapsedGroups.add(k);
      saveSetToStorage('codexlan_collapsed_grp', state.collapsedGroups);
      renderSidebar();
      sfx.tap();
      return;
    }
    if (action === 'toggle-subthreads') {
      e.stopPropagation();
      const tid = actEl.dataset.threadId;
      if (tid) {
        if (state.expandedSubthreads.has(tid)) state.expandedSubthreads.delete(tid);
        else state.expandedSubthreads.add(tid);
        renderSidebar();
        sfx.tap();
      }
      return;
    }
    if (action === 'quick-pin-thread') {
      e.stopPropagation();
      await quickToggleThreadFlag(actEl.dataset.threadId, 'pinned');
      return;
    }
    if (action === 'quick-star-thread') {
      e.stopPropagation();
      await quickToggleThreadFlag(actEl.dataset.threadId, 'starred');
      return;
    }
    if (action === 'quick-draft-cwd') {
      e.stopPropagation();
      enterDraftMode({ cwd: actEl.dataset.cwd || '' });
      sfx.tap();
      return;
    }
    if (action === 'clear-draft-mode') {
      state.draftCwd = '';
      state.draftTitle = '';
      renderDraftBanner();
      renderTopbar();
      renderChatCanvas(false);
      sfx.tap();
      return;
    }
    if (action === 'pick-at-skill') {
      applyAtSkillSelection(Number(actEl.dataset.idx));
      return;
    }
    if (action === 'toggle-fav-skill') {
      e.stopPropagation();
      toggleFavSkill(actEl.dataset.skillName);
      return;
    }
    if (action === 'expand-earlier-turns') {
      const scroll = $('chatScroll');
      const prevHeight = scroll ? scroll.scrollHeight : 0;
      const prevTop = scroll ? scroll.scrollTop : 0;
      state.visibleTurnLimit = 9999;
      renderChatCanvas(false);
      if (scroll) {
        const diff = scroll.scrollHeight - prevHeight;
        scroll.scrollTop = Math.max(0, prevTop + diff);
      }
      sfx.tap();
      return;
    }
    if (action === 'turn-fork') {
      await doForkThread(actEl.dataset.turnId || null);
      return;
    }
    if (action === 'turn-revert') {
      await doRevertThread(actEl.dataset.turnId || null);
      return;
    }
    if (action === 'queue-cancel') {
      await cancelQueuedTurn(actEl.dataset.queueId);
      return;
    }
    if (action === 'queue-promote') {
      await promoteQueuedTurn(actEl.dataset.queueId);
      return;
    }
    if (action === 'open-git-inspector') {
      closeAllPopovers();
      setRightPaneOpen(true, 'inspector');
      loadGitStatus({ force: true });
      sfx.tap();
      return;
    }
    if (action === 'refresh-git') {
      await loadGitStatus({ force: true });
      showToast('已刷新 Git 变更状态');
      sfx.tap();
      return;
    }
    if (action === 'git-toggle-file') {
      const fp = actEl.dataset.file;
      if (fp) {
        if (state.gitExpandedFiles.has(fp)) {
          state.gitExpandedFiles.delete(fp);
          renderRightPane();
        } else {
          state.gitExpandedFiles.add(fp);
          if (!state.gitDiffCache.has(fp)) {
            await loadGitFileDiff(fp);
          } else {
            renderRightPane();
          }
        }
        sfx.tap();
      }
      return;
    }
    if (action === 'git-diff-modal') {
      await openGitDiffModal(actEl.dataset.file);
      return;
    }
    if (action === 'git-review-ai') {
      await triggerAiReviewGitChanges();
      return;
    }
    if (action === 'git-copy-diff') {
      await copyWorkspaceGitDiff();
      return;
    }
    if (action === 'handoff-back-origin') {
      const h = state.pendingHandoff;
      if (h) {
        const url = buildPeerUrl({
          cwd: h.cwd || '',
          convId: h.fromId || '',
          fromUrl: h.fromUrl || '',
        });
        sfx.tap();
        const win = window.open(url, '_blank', 'noopener');
        if (!win) window.location.href = url;
      }
      return;
    }
    if (action === 'open-new-thread') {
      openNewThreadModal();
      return;
    }
    if (action === 'quick-new-thread') {
      enterDraftMode({ cwd: actEl.dataset.cwd || '' });
      return;
    }
    if (action === 'open-global-search') {
      openGlobalSearchModal();
      return;
    }
    if (action === 'copy-text') {
      const txt = actEl.dataset.copyKey ? getCopyPayload(actEl.dataset.copyKey) : (actEl.dataset.text || '');
      copyToClipboard(txt);
      return;
    }
    if (action === 'quote-text') {
      const raw = actEl.dataset.copyKey ? getCopyPayload(actEl.dataset.copyKey) : (actEl.dataset.text || '');
      const q = String(raw).split('\n').map((l) => `> ${l}`).join('\n');
      insertTextIntoComposer(`${q}\n\n`);
      return;
    }
    if (action === 'insert-prompt') {
      const txt = actEl.dataset.copyKey ? getCopyPayload(actEl.dataset.copyKey) : (actEl.dataset.text || '');
      insertTextIntoComposer(txt);
      sfx.command();
      return;
    }
    if (action === 'expand-full-diff') {
      const dk = actEl.dataset.diffKey;
      if (dk) {
        state.expandedDiffs.add(dk);
        if (actEl.closest('#rightBody')) renderRightPane();
        else renderChatCanvas(false);
        sfx.tap();
      }
      return;
    }
    if (action === 'toggle-diff-wrap') {
      const container = actEl.closest('.codex-card-body, .git-file-diff-body, .modal-body');
      const pre = container?.querySelector('.codex-diff-pre');
      if (pre) {
        const wrapped = pre.classList.toggle('is-wrapped');
        actEl.classList.toggle('active', wrapped);
        actEl.setAttribute('aria-pressed', wrapped ? 'true' : 'false');
        sfx.toggle(wrapped);
      }
      return;
    }
    if (action === 'lightbox') {
      openLightbox(actEl.dataset.src);
      return;
    }
    if (action === 'toggle-codex-card') {
      const card = actEl.closest('.codex-card');
      const cid = actEl.dataset.cardId;
      if (card) {
        const nowCollapsed = card.classList.toggle('is-collapsed');
        if (cid) state.expandedCards.set(cid, !nowCollapsed);
        sfx.toggle(!nowCollapsed);
      }
      return;
    }
    if (action === 'toggle-step-group') {
      const group = actEl.closest('.codex-step-group');
      const gid = actEl.dataset.groupId;
      if (group) {
        const nowCollapsed = group.classList.toggle('is-collapsed');
        actEl.setAttribute('aria-expanded', nowCollapsed ? 'false' : 'true');
        if (gid) state.expandedCards.set(gid, !nowCollapsed);
        sfx.toggle(!nowCollapsed);
      }
      return;
    }
    if (action === 'toggle-msg-time') {
      const span = actEl.querySelector('span');
      if (span) {
        const showingFull = actEl.dataset.showingFull === '1';
        span.textContent = showingFull ? (actEl.dataset.shortTime || '') : (actEl.dataset.fullTime || '');
        actEl.dataset.showingFull = showingFull ? '0' : '1';
        sfx.tap();
      }
      return;
    }
    if (action === 'dismiss-handoff') {
      state.pendingHandoff = null;
      renderHandoffBanner();
      sfx.tap();
      return;
    }
    if (action === 'toggle-plan-banner') {
      state.planBannerExpanded = !state.planBannerExpanded;
      renderPlanBanner();
      sfx.toggle(state.planBannerExpanded);
      return;
    }
    if (action === 'respond-approval') {
      await respondApproval(actEl.dataset.reqId, actEl.dataset.decision);
      return;
    }
    if (action === 'select-q-opt') {
      const rid = String(actEl.dataset.reqId);
      const qid = String(actEl.dataset.qId || '');
      const val = actEl.dataset.optVal;
      let draft = state.questionDrafts.get(rid);
      if (!draft) { draft = {}; state.questionDrafts.set(rid, draft); }
      let entry = draft[qid];
      if (entry instanceof Set) {
        entry = { selected: entry, text: '' };
        draft[qid] = entry;
      } else if (!entry || typeof entry !== 'object') {
        entry = { selected: new Set(), text: '' };
        draft[qid] = entry;
      }
      if (!(entry.selected instanceof Set)) entry.selected = new Set();
      if (entry.selected.has(val)) {
        entry.selected.delete(val);
        actEl.classList.remove('selected');
      } else {
        entry.selected.clear();
        actEl.closest('.question-opts-grid')?.querySelectorAll('.question-opt-btn').forEach((b) => b.classList.remove('selected'));
        entry.selected.add(val);
        actEl.classList.add('selected');
      }
      sfx.tap();
      return;
    }
    if (action === 'submit-user-input') {
      await submitUserInputApproval(actEl.dataset.reqId);
      return;
    }
    if (action === 'pick-model') {
      const prevSnap = { model: state.selectedModel, effort: state.selectedEffort, sandbox: state.selectedSandbox, approval: state.selectedApproval };
      state.selectedModel = actEl.dataset.modelId;
      renderComposerControls();
      renderTopbar();
      closeAllPopovers();
      persistThreadSetting({ model: state.selectedModel }, prevSnap);
      sfx.tap();
      return;
    }
    if (action === 'pick-effort') {
      const prevSnap = { model: state.selectedModel, effort: state.selectedEffort, sandbox: state.selectedSandbox, approval: state.selectedApproval };
      state.selectedEffort = actEl.dataset.effortId;
      renderComposerControls();
      renderTopbar();
      openModelPopover(true);
      persistThreadSetting({ reasoningEffort: state.selectedEffort }, prevSnap);
      return;
    }
    if (action === 'pick-sandbox') {
      const prevSnap = { model: state.selectedModel, effort: state.selectedEffort, sandbox: state.selectedSandbox, approval: state.selectedApproval };
      state.selectedSandbox = actEl.dataset.sandboxId;
      renderComposerControls();
      renderTopbar();
      closeAllPopovers();
      persistThreadSetting({ sandbox: state.selectedSandbox }, prevSnap);
      if (state.selectedSandbox === 'danger-full-access') {
        showToast('已切换为完全访问模式 (danger-full-access)，请留意命令与文件写入风险');
      }
      sfx.tap();
      return;
    }
    if (action === 'pick-approval') {
      const prevSnap = { model: state.selectedModel, effort: state.selectedEffort, sandbox: state.selectedSandbox, approval: state.selectedApproval };
      state.selectedApproval = actEl.dataset.approvalId;
      renderComposerControls();
      renderTopbar();
      closeAllPopovers();
      persistThreadSetting({ approvalPolicy: state.selectedApproval }, prevSnap);
      sfx.tap();
      return;
    }
    if (action === 'run-slash') {
      const pi = $('promptInput');
      if (pi) {
        pi.value = '';
        autoResizeTextarea(pi);
      }
      clearCurrentDraft();
      await executeSlashCommand(actEl.dataset.cmd);
      return;
    }
    if (action === 'remove-attachment') {
      state.attachments.splice(Number(actEl.dataset.idx), 1);
      renderAttachmentsStrip();
      return;
    }
    if (action === 'refresh-rate-limits') {
      await loadRateLimits();
      showToast('已刷新账号限额');
      return;
    }
    if (action === 'reconnect-codex') {
      await triggerReconnect();
      return;
    }
    if (action === 'refresh-tools') {
      await loadToolsData();
      showToast('已刷新技能与 MCP 列表');
      return;
    }
    if (action === 'new-prompt-tpl') {
      closeAllPopovers();
      openNewPromptTemplateModal();
      return;
    }
    if (action === 'open-dir') {
      await loadWorkspaceTree(actEl.dataset.path);
      return;
    }
    if (action === 'preview-file') {
      await openFilePreviewModal(actEl.dataset.path);
      return;
    }
    if (action === 'toggle-hidden-files') {
      state.fileTreeShowHidden = !state.fileTreeShowHidden;
      await loadWorkspaceTree();
      return;
    }
    if (action === 'refresh-files') {
      await loadWorkspaceTree();
      return;
    }
    if (action === 'btw-toggle-select') {
      const id = actEl.dataset.btwId;
      if (state.btwSelectedIds.has(id)) state.btwSelectedIds.delete(id);
      else state.btwSelectedIds.add(id);
      renderRightPane();
      sfx.tap();
      return;
    }
    if (action === 'btw-merge-one') {
      await mergeBtwToMain([actEl.dataset.btwId], false);
      return;
    }
    if (action === 'btw-merge-send-one') {
      await mergeBtwToMain([actEl.dataset.btwId], true);
      return;
    }
    if (action === 'btw-merge-composer') {
      const ids = state.btwSelectedIds.size ? Array.from(state.btwSelectedIds) : null;
      await mergeBtwToMain(ids, false);
      return;
    }
    if (action === 'btw-merge-send') {
      const ids = state.btwSelectedIds.size ? Array.from(state.btwSelectedIds) : null;
      await mergeBtwToMain(ids, true);
      return;
    }
    if (action === 'btw-delete-one') {
      await api(`api/threads/${encodeURIComponent(state.currentThreadId)}/btw?btwId=${encodeURIComponent(actEl.dataset.btwId)}`, { method: 'DELETE' });
      await loadBtwEntries();
      return;
    }
    if (action === 'btw-clear-all') {
      if (!state.btwClearConfirm) {
        state.btwClearConfirm = true;
        clearTimeout(state.btwClearTimer);
        state.btwClearTimer = setTimeout(() => {
          state.btwClearConfirm = false;
          if (state.rightOpen && state.rightTab === 'btw') renderRightPane();
        }, 4000);
        renderRightPane();
        sfx.tap();
        return;
      }
      clearTimeout(state.btwClearTimer);
      state.btwClearConfirm = false;
      await api(`api/threads/${encodeURIComponent(state.currentThreadId)}/btw`, { method: 'DELETE' });
      state.btwSelectedIds.clear();
      await loadBtwEntries();
      showToast('已清空本线程旁路记录');
      sfx.success();
      return;
    }

    // Session More Menu Actions
    if (action === 'open-chat-search') { closeAllPopovers(); toggleChatSearch(true); return; }
    if (action === 'toggle-collapse-all') {
      closeAllPopovers();
      state.collapseAll = !state.collapseAll;
      state.expandedCards.clear();
      renderChatCanvas();
      renderTopbar();
      return;
    }
    if (action === 'thread-fork') { closeAllPopovers(); await doForkThread(); return; }
    if (action === 'thread-compact') { closeAllPopovers(); await doCompactThread(); return; }
    if (action === 'thread-revert') { closeAllPopovers(); await doRevertThread(); return; }
    if (action === 'thread-review') { closeAllPopovers(); await doReviewThread(); return; }
    if (action === 'thread-digest') { closeAllPopovers(); openThreadDigestModal(); return; }
    if (action === 'thread-handoff-peer') { closeAllPopovers(); await handoffCurrentThreadToPeer(); return; }
    if (action === 'thread-export') {
      closeAllPopovers();
      window.open(`api/threads/${encodeURIComponent(state.currentThreadId)}/export`, '_blank', 'noopener');
      return;
    }
    if (action === 'thread-pin') {
      closeAllPopovers();
      await persistThreadSetting({ pinned: !state.currentThread?.pinned });
      return;
    }
    if (action === 'thread-star') {
      closeAllPopovers();
      await persistThreadSetting({ starred: !state.currentThread?.starred });
      return;
    }
    if (action === 'thread-rename') {
      closeAllPopovers();
      openInputModal({
        title: '重命名线程',
        value: getThreadTitle(state.currentThreadId),
        placeholder: '输入新的线程名称',
        onConfirm: async (title) => {
          await persistThreadSetting({ title });
          showToast('已重命名线程');
        },
      });
      return;
    }
    if (action === 'thread-archive') {
      closeAllPopovers();
      const next = !state.currentThread?.archived;
      await persistThreadSetting({ archived: next });
      showToast(next ? '线程已归档' : '已取消归档');
      await loadThreads();
      return;
    }
    if (action === 'thread-delete') {
      closeAllPopovers();
      const tid = state.currentThreadId;
      openConfirmModal({
        title: '删除线程',
        message: `确认永久删除「${getThreadTitle(tid)}」？此操作不可撤销。`,
        confirmLabel: '确认删除',
        danger: true,
        onConfirm: async () => {
          await api(`api/threads/${encodeURIComponent(tid)}`, { method: 'DELETE' });
          clearThreadLiveCaches(tid);
          if (state.currentThreadId === tid) {
            state.currentThreadId = null;
            state.currentThread = null;
          }
          showToast('线程已删除');
          await loadThreads();
          renderTopbar();
          renderChatCanvas();
        },
      });
    }
  });
}

// --- iOS VisualViewport Keyboard Height Sync ---
function initVisualViewportSync() {
  const vv = window.visualViewport;
  if (!vv) return;
  const sync = () => {
    const kbOpen = window.innerHeight - vv.height > 120;
    document.body.classList.toggle('kb-open', kbOpen);
    document.documentElement.style.setProperty('--vv-height', `${Math.round(vv.height)}px`);
    document.documentElement.style.setProperty('--vv-top', `${Math.round(vv.offsetTop)}px`);
  };
  vv.addEventListener('resize', sync);
  vv.addEventListener('scroll', sync);
  sync();
}

// --- Service Worker, Brand NEW Badge & SpireUpdateGuard ---
let codexUpdateGuard = null;
let skipUpdateGuardPromptOnce = false;

function normalizeSemver(v) {
  return String(v || '').trim().replace(/^v/i, '');
}

function syncBrandUpdateBadge() {
  const btn = $('brandUpdateBtn');
  const badge = $('brandNewBadge');
  const hasNew = Boolean(state.pendingUpdate);
  if (badge) badge.classList.toggle('hidden', !hasNew);
  if (btn) {
    btn.classList.toggle('has-update', hasNew);
    const verText = state.pendingUpdate?.version
      ? (String(state.pendingUpdate.version).startsWith('v') ? state.pendingUpdate.version : `v${state.pendingUpdate.version}`)
      : '';
    btn.title = hasNew
      ? `发现新版本${verText ? ` ${verText}` : ''}，点击确认更新`
      : '点击检查工作台更新';
  }
}

function openUpdateConfirmModal() {
  const info = state.pendingUpdate || (codexUpdateGuard?.getState?.() || {});
  const curVer = document.querySelector('meta[name="app-version"]')?.getAttribute('content') || `v${APP_VERSION}`;
  const rawNextVer = info.version || info.latestVersion || '';
  const nextVer = rawNextVer ? (String(rawNextVer).startsWith('v') ? rawNextVer : `v${rawNextVer}`) : '';
  const nextBuild = info.build || info.latestBuild || '';
  const hasDraft = Boolean($('promptInput')?.value?.trim());
  const running = isThreadRunning(state.currentThread);
  const warnLines = [];
  if (hasDraft) warnLines.push('输入框中还有未发送的草稿，请先确认是否需要复制留存。');
  if (running) warnLines.push('当前线程正在后台运行，刷新页面不会中断后台任务，刷新后可继续查看进度。');

  const verLine = nextVer && normalizeSemver(nextVer) !== normalizeSemver(curVer)
    ? `${escapeHtml(curVer)} -> <strong>${escapeHtml(nextVer)}</strong>`
    : `${escapeHtml(curVer)} -> <strong>最新构建${nextBuild ? ` (${escapeHtml(String(nextBuild).slice(0, 8))})` : ''}</strong>`;

  openModal(
    '确认更新工作台',
    `
      <div class="card-block update-confirm-card">
        <div class="row-between">
          <strong>发现新版本可用</strong>
          <span class="pill-badge live">NEW</span>
        </div>
        <div class="update-confirm-ver">${verLine}</div>
        <div style="font-size:12.5px;color:var(--text-muted);line-height:1.55;">
          确认后将自动清理旧前端缓存并热刷新页面，加载最新界面与功能。
        </div>
        ${warnLines.length ? `<div class="update-confirm-warn">${warnLines.map((w) => `<div>${escapeHtml(w)}</div>`).join('')}</div>` : ''}
      </div>
      <div style="display:flex;gap:8px;margin-top:12px;">
        <button id="confirmBrandUpdateBtn" type="button" class="btn btn-primary" style="flex:1;">${ico('refresh', 'ico-sm')}<span>确认更新</span></button>
        <button id="laterBrandUpdateBtn" type="button" class="btn btn-ghost" style="flex:1;">稍后</button>
      </div>
    `,
    (body) => {
      body.querySelector('#confirmBrandUpdateBtn')?.addEventListener('click', () => {
        sfx.tap();
        closeModal();
        if (codexUpdateGuard) {
          skipUpdateGuardPromptOnce = true;
          codexUpdateGuard.applyUpdate();
        } else {
          window.location.reload();
        }
      });
      body.querySelector('#laterBrandUpdateBtn')?.addEventListener('click', () => {
        sfx.tap();
        closeModal();
      });
    },
  );
}

async function handleBrandUpdateClick() {
  sfx.tap();
  if (state.pendingUpdate) {
    openUpdateConfirmModal();
    return;
  }
  if (!codexUpdateGuard) {
    showToast(`当前已是最新版本（v${APP_VERSION}）`);
    return;
  }
  showToast('正在检查更新...');
  const found = await codexUpdateGuard.checkNow();
  const guardState = codexUpdateGuard.getState?.();
  if (found || guardState?.hasUpdate || state.pendingUpdate) {
    if (!state.pendingUpdate && guardState) {
      state.pendingUpdate = {
        version: guardState.latestVersion || '',
        build: guardState.latestBuild || '',
        source: 'manual-check',
      };
    }
    syncBrandUpdateBadge();
    openUpdateConfirmModal();
  } else {
    showToast(`当前已是最新版本（v${APP_VERSION}）`);
  }
}

function initUpdateGuard() {
  if (window.SpireUpdateGuard && typeof window.SpireUpdateGuard.init === 'function') {
    const buildMeta = document.querySelector('meta[name="app-build"]')?.getAttribute('content')?.trim() || '';
    const versionMeta = document.querySelector('meta[name="app-version"]')?.getAttribute('content')?.trim() || `v${APP_VERSION}`;
    const baselineVer = normalizeSemver(versionMeta);
    const baselineBuild = normalizeSemver(buildMeta || baselineVer);
    codexUpdateGuard = window.SpireUpdateGuard.init({
      siteId: 'codex-lan',
      versionUrl: 'api/health',
      currentVersion: baselineVer,
      currentBuild: baselineBuild,
      clearCachePrefixes: ['codex-lan-'],
      copy: {
        message: '工作台已发布新版本',
        updateBtn: '立即更新',
        confirmBtn: '确认更新',
        updatingBtn: '正在更新',
        laterBtn: '稍后',
        ariaLabel: 'Codex AW 版本更新提示',
      },
      parseResponse: (data) => ({
        version: normalizeSemver(data?.version),
        build: normalizeSemver(data?.build || data?.version),
      }),
      onAvailable: (info) => {
        state.pendingUpdate = {
          version: info?.version || '',
          build: info?.build || '',
          source: info?.source || 'version',
        };
        syncBrandUpdateBadge();
      },
      beforeUpdate: () => {
        if (skipUpdateGuardPromptOnce) {
          skipUpdateGuardPromptOnce = false;
          return '';
        }
        const draft = $('promptInput')?.value?.trim();
        const running = isThreadRunning(state.currentThread);
        if (running) return '当前线程正在运行，再次点击确认更新';
        if (draft) return '输入框有未发内容，再次点击确认更新';
        return '';
      },
    });
  }
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        if (codexUpdateGuard && reg) codexUpdateGuard.attachServiceWorker(reg);
      })
      .catch(() => {});
  }
}

// --- Dual-Engine Peer Status, Switch Pill & Handoff ---
function buildPeerUrl({ cwd = '', handoffId = '', convId = '', fromUrl = '' } = {}) {
  const peer = state.peerStatus?.peer || {};
  const peerPath = peer.path || '/antigravity/';
  const peerPort = Number(peer.localPort) || 8787;
  let baseUrl = '';
  if (/\/codex(\/|$)/.test(window.location.pathname)) {
    const normalizedPath = peerPath.endsWith('/') ? peerPath : `${peerPath}/`;
    const mappedPath = window.location.pathname.replace(/\/codex(\/.*)?$/, normalizedPath);
    baseUrl = `${window.location.origin}${mappedPath}`;
  } else {
    const host = window.location.hostname || '127.0.0.1';
    baseUrl = `http://${host}:${peerPort}/`;
  }
  const url = new URL(baseUrl, window.location.href);
  if (fromUrl) {
    try {
      const parsed = new URL(fromUrl, url);
      parsed.searchParams.forEach((v, k) => {
        if (!url.searchParams.has(k)) url.searchParams.set(k, v);
      });
    } catch {}
  }
  if (convId && !url.searchParams.has('conv')) {
    url.searchParams.set('conv', convId);
  }
  if (cwd && !url.searchParams.has('cwd')) {
    url.searchParams.set('cwd', cwd);
  }
  if (handoffId) url.hash = `handoff=${encodeURIComponent(handoffId)}`;
  return url.toString();
}

function renderPeerSwitchPill() {
  const btn = $('peerSwitchBtn');
  const labelEl = $('peerSwitchLabel');
  const badgeEl = $('peerActivityBadge');
  if (!btn || !labelEl || !badgeEl) return;

  const ps = state.peerStatus;
  if (!ps || (!ps.configured && !ps.online)) {
    btn.classList.add('hidden');
    return;
  }

  const online = Boolean(ps.online);
  const peer = ps.peer || {};
  const name = peer.name || 'Antigravity';
  const activeCount = Number(peer.activeCount || 0);
  const pendingCount = Number(peer.pendingCount || 0);
  const dot = btn.querySelector('.peer-dot');

  btn.classList.remove('hidden');
  btn.classList.toggle('is-online', online);
  btn.classList.toggle('is-offline', !online);
  if (dot) {
    dot.classList.toggle('online', online);
    dot.classList.toggle('offline', !online);
  }
  labelEl.textContent = online ? name : `${name} (离线)`;

  badgeEl.classList.remove('is-warn', 'is-live');
  if (online && pendingCount > 0) {
    badgeEl.textContent = `待确认 ${pendingCount}`;
    badgeEl.classList.add('is-warn');
    badgeEl.classList.remove('hidden');
  } else if (online && activeCount > 0) {
    badgeEl.textContent = `运行 ${activeCount}`;
    badgeEl.classList.add('is-live');
    badgeEl.classList.remove('hidden');
  } else {
    badgeEl.textContent = '';
    badgeEl.classList.add('hidden');
  }

  const verTag = peer.version ? ` v${normalizeSemver(peer.version)}` : '';
  btn.title = online
    ? `切换到 ${name}${verTag} 工作台`
    : `${name} 当前离线，点击尝试打开`;
}

async function loadPeerStatus() {
  if (!state.authenticated) return;
  try {
    const res = await api('api/peer/status');
    state.peerStatus = res || null;
    renderPeerSwitchPill();
  } catch {
    // Keep last known status silently
  }
}

function startPeerPolling() {
  clearInterval(state.peerPollTimer);
  loadPeerStatus();
  state.peerPollTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && state.authenticated) {
      loadPeerStatus();
    }
  }, 30000);
}

async function handoffCurrentThreadToPeer() {
  if (!state.currentThreadId) {
    showToast('请先打开一个线程再发起交接', true);
    return;
  }
  const cwd = state.currentThread?.cwd || state.workspaces.defaultCwd || '';
  const title = getThreadTitle(state.currentThreadId);
  try {
    showToast('正在打包交接上下文...');
    const res = await api('api/handoff', {
      method: 'POST',
      body: {
        threadId: state.currentThreadId,
        toEngine: 'antigravity',
        cwd,
        title,
      },
    });
    const hid = res?.id || res?.handoff?.id;
    if (!hid) throw new Error('未获取到交接单编号');
    const url = buildPeerUrl({ cwd, handoffId: hid });
    showToast('已生成交接包，正在打开 Antigravity...');
    sfx.success();
    const win = window.open(url, '_blank', 'noopener');
    if (!win) window.location.href = url;
  } catch (err) {
    showToast(`发起交接失败：${err.message}`, true);
    sfx.error();
  }
}

function buildHandoffDraftPrompt(h) {
  const fromName = h.fromEngine === 'antigravity' ? 'Antigravity' : (h.fromEngine || '协同工作台');
  const lines = [
    `【来自 ${fromName} 的跨引擎交接任务】`,
    h.title ? `主题：${h.title}` : '',
    h.cwd ? `工作区：${h.cwd}` : '',
    h.summary ? `\n背景与交接摘要：\n${h.summary}` : '',
    h.diffSnippet ? `\n相关变更片段：\n\`\`\`diff\n${String(h.diffSnippet).slice(0, 3000)}\n\`\`\`` : '',
    '\n请基于以上上下文继续编码实现与验证。',
  ].filter(Boolean);
  return lines.join('\n');
}

function renderHandoffBanner() {
  const el = $('handoffBanner');
  if (!el) return;
  const h = state.pendingHandoff;
  if (!h) {
    el.classList.add('hidden');
    el.innerHTML = '';
    return;
  }
  const fromName = h.fromEngine === 'antigravity' ? 'Antigravity' : (h.fromEngine || '协同引擎');
  const cwdLabel = h.cwd ? (h.cwd.split('/').filter(Boolean).pop() || h.cwd) : '默认目录';
  const hasOriginBacklink = Boolean(h.fromUrl || h.fromId);
  el.innerHTML = `
    <div class="handoff-banner-main">
      <div class="handoff-banner-top">
        <span class="pill-badge live">${ico('external', 'ico-xs')}<span>来自 ${escapeHtml(fromName)} 交接草稿</span></span>
        <span class="handoff-banner-cwd" title="${escapeHtml(h.cwd || '')}">${ico('folder', 'ico-xs')}<span>${escapeHtml(cwdLabel)}</span></span>
        ${hasOriginBacklink ? `<button type="button" class="btn btn-ghost btn-xs" data-action="handoff-back-origin" title="返回 ${escapeHtml(fromName)} 原会话">${ico('cornerUpLeft', 'ico-xs')}<span>回跳原会话</span></button>` : ''}
      </div>
      <div class="handoff-banner-title">${escapeHtml(h.title || '待审阅交接任务')}</div>
      <div class="handoff-banner-hint">已预填至下方输入框，审阅或补充要求后点击发送，将自动在目标工作区创建新线程。</div>
    </div>
    <button type="button" class="icon-btn btw-mini-btn" data-action="dismiss-handoff" title="关闭交接提示" aria-label="关闭交接提示">${ico('close', 'ico-xs')}</button>
  `;
  el.classList.remove('hidden');
}

function extractHandoffIdFromHash() {
  const raw = String(window.location.hash || '').replace(/^#/, '');
  if (!raw) return '';
  const m = raw.match(/(?:^|&)handoff=([^&]+)/);
  if (!m) return '';
  try {
    return decodeURIComponent(m[1]).trim();
  } catch {
    return m[1].trim();
  }
}

async function applyIncomingHandoff(handoffId) {
  if (!handoffId) return false;
  try {
    const res = await api(`api/handoff/${encodeURIComponent(handoffId)}`);
    const h = res?.handoff || res;
    if (!h || (!h.summary && !h.title && !h.id)) throw new Error('交接记录为空或已过期');
    try {
      const cleanUrl = window.location.pathname + window.location.search;
      window.history.replaceState(window.history.state, '', cleanUrl);
    } catch {}

    state.currentThreadId = null;
    state.currentThread = null;
    if (h.cwd) state.draftCwd = h.cwd;
    state.pendingHandoff = h;

    const inp = $('promptInput');
    if (inp) {
      inp.value = buildHandoffDraftPrompt(h);
      autoResizeTextarea(inp);
    }

    renderSidebar();
    renderTopbar();
    renderComposerControls();
    renderChatCanvas();
    renderHandoffBanner();
    setTimeout(() => inp?.focus(), 60);
    showToast('已载入跨引擎交接草稿，确认后点击发送');
    sfx.pageSwitch();
    return true;
  } catch (err) {
    showToast(`加载交接包失败：${err.message}`, true);
    return false;
  }
}

async function handleBootDeepLinks() {
  let url;
  try {
    url = new URL(window.location.href);
  } catch {
    return false;
  }
  const handoffId = extractHandoffIdFromHash();
  const threadParam = (url.searchParams.get('thread') || '').trim();
  const cwdParam = (url.searchParams.get('cwd') || '').trim();

  if (cwdParam) {
    state.draftCwd = cwdParam;
  }

  if (handoffId) {
    const ok = await applyIncomingHandoff(handoffId);
    if (ok) return true;
  }

  if (threadParam) {
    try {
      url.searchParams.delete('thread');
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    } catch {}
    await openThread(threadParam, { silent: true });
    return true;
  }

  if (cwdParam) {
    state.currentThreadId = null;
    state.currentThread = null;
    renderTopbar();
    renderComposerControls();
    renderDraftBanner();
    renderChatCanvas();
    loadGitStatus({ force: false });
    const shortName = cwdParam.split('/').filter(Boolean).pop() || cwdParam;
    showToast(`已预选工作区：${shortName}`);
    return true;
  }

  return false;
}

// --- Boot ---
async function bootAuthenticatedApp() {
  showAppShell();
  await loadConfig();
  await Promise.all([loadModels(), loadWorkspaces(), loadThreads(), loadRateLimits(), loadToolsData()]);
  connectSse();
  startPeerPolling();
  initLocalLinkRuntime({
    api,
    openModal,
    closeModal,
    openLightbox,
    showToast,
    sfxTap: () => sfx.tap(),
    onOpenDir: async (dirPath) => {
      setRightPaneOpen(true, 'files');
      await loadWorkspaceTree(dirPath);
    },
    onInsertCite: (fp) => {
      insertTextIntoComposer(`@${fp} `);
      showToast('已将路径引用到输入框');
    },
    onOpenConv: async (threadId) => {
      await openThread(threadId);
    },
  });
  if (typeof state.unsubNetCtx === 'function') {
    try { state.unsubNetCtx(); } catch {}
    state.unsubNetCtx = null;
  }
  state.unsubNetCtx = onNetworkContextChange(() => syncSidebarNetworkBadge($('sidebarNetPill')));
  syncSidebarNetworkBadge($('sidebarNetPill'));
  renderConnModePill();

  const handledDeepLink = await handleBootDeepLinks();
  // Auto-open most recent thread on desktop if none selected and no deep link took over
  if (!handledDeepLink && !state.currentThreadId && state.threads.length && window.innerWidth > 900) {
    const first = state.threads.find((t) => !t.archived);
    if (first) {
      await openThread(first.id, { silent: true });
      focusActiveSessionInSidebar();
    }
  } else if (!handledDeepLink) {
    renderTopbar();
    renderComposerControls();
    renderDraftBanner();
    renderChatCanvas();
    loadGitStatus({ force: false });
  }
  renderRateLimitMini();
}

async function init() {
  applyAppearance({
    palette: state.uiPalette,
    uiStyle: state.uiStyle,
    motionTier: state.motionTier,
    fontZoom: state.fontZoom,
  }, false);

  mountStaticIcons();
  const verPill = $('brandVersionPill');
  if (verPill) verPill.textContent = `v${APP_VERSION}`;
  initVoiceDictationUi();
  initPokespireUI();
  initVisualViewportSync();
  initEdgeSwipeDrawers();
  bindEvents();
  initUpdateGuard();
  renderConnModePill();

  window.addEventListener('error', (e) => {
    recordClientError(e?.message || 'window error');
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e?.reason;
    recordClientError(r?.message || String(r || 'unhandledrejection'));
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.authenticated) {
      if (!state.sse || state.sse.readyState === EventSource.CLOSED) {
        connectSse();
      }
      silentForegroundRecovery();
      refreshNetworkContext({ force: true });
    }
  });
  window.addEventListener('hashchange', () => {
    if (!state.authenticated) return;
    const hid = extractHandoffIdFromHash();
    if (hid) applyIncomingHandoff(hid);
  });

  // Restore sidebar toggle visual state
  $('grpProjectBtn')?.classList.toggle('active', state.groupBy === 'project');
  $('grpAllBtn')?.classList.toggle('active', state.groupBy === 'all');
  syncSortControlUi();

  try {
    const auth = await api('api/auth/status', { allow401: true });
    if (auth?.authenticated) {
      state.device = auth.device || null;
      await bootAuthenticatedApp();
    } else {
      showLockScreen('');
    }
  } catch {
    showLockScreen('');
  }
}

init();
