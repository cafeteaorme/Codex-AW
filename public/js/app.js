/* ==========================================================================
   Codex LAN v1.0.0 — Main Frontend Controller
   Zero external dependencies · 100% Emoji-free · Theme UI Forge compliant
   ========================================================================== */

import { ico } from './icons.js';
import { escapeHtml, renderMarkdown } from './markdown.js';
import { sfx } from './sfx.js';
import { initPokespireUI, SpireUIStack, syncSlidingTabs, triggerStagePush } from './pokespire-ui.js';
import {
  extractTokenUsageSummary,
  formatNumberCompact,
  formatTimeAgo,
  renderApprovalBannerHtml,
  renderInspectorTabHtml,
  renderPlanBannerHtml,
  renderRateLimitMiniHtml,
  renderRateLimitPopoverHtml,
  renderThreadTimelineHtml,
  renderToolsTabHtml,
} from './codex-render.js';

const APP_VERSION = '1.0.0';

const PALETTES = [
  { id: 'obsidian', name: '翡翠黑曜石', sub: 'Codex 默认 · 深邃曜石与翡翠终端', theme: 'dark', themeColor: '#070d0f', fullRow: true },
  { id: 'midnight', name: '午夜玻璃', sub: 'Theme 深海青蓝与极光', theme: 'dark', themeColor: '#0a101d' },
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
  questionDrafts: new Map(), // reqId -> { [qId]: { selected: Set, text: '' } }

  // Sidebar filters & prefs
  groupBy: localStorage.getItem('codexlan_grp') || 'project',
  sortBy: localStorage.getItem('codexlan_sort') || 'pinned_updated',
  filterBy: 'all',
  sidebarQuery: '',
  collapsedGroups: new Set(),

  // View state
  collapseAll: false,
  expandedCards: new Map(),
  planBannerExpanded: false,
  rightOpen: false,
  rightTab: 'files', // files | tools | inspector | btw
  fileTreeCwd: '',
  fileTreeShowHidden: false,
  fileTreeItems: [],
  fileFuzzyQuery: '',
  fileFuzzyResults: null,

  // Composer overrides (current thread or next new thread)
  selectedModel: '',
  selectedEffort: 'medium',
  selectedSandbox: 'workspace-write',
  selectedApproval: 'on-request',
  attachments: [],

  // BTW side-questions
  btwEntries: [],
  btwSelectedIds: new Set(),
  btwLoading: false,

  // In-thread search
  chatSearchOpen: false,
  chatSearchQuery: '',
  chatSearchMatches: [],
  chatSearchIdx: -1,

  // Runtime
  sse: null,
  sseReconnectTimer: 0,
  renderRaf: 0,
  toastTimer: 0,
  isNearBottom: true,
  hasUnreadBelow: false,
  activePopover: null,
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
          sfxEnabled: sfx.isUiEnabled(),
        },
      },
    }).catch(() => {});
  }
}

// --- Modal System (SpireUIStack + .ps-focus-blur, zero native dialogs) ---
function openModal(title, bodyHtml, onMount = null) {
  const overlay = $('modalOverlay');
  $('modalTitle').textContent = title;
  const body = $('modalBody');
  body.innerHTML = bodyHtml;
  overlay.classList.remove('hidden');
  sfx.modalOpen();
  SpireUIStack.push('main-modal', () => closeModal(true));
  if (typeof onMount === 'function') onMount(body);
}

function closeModal(fromStack = false) {
  const overlay = $('modalOverlay');
  if (overlay.classList.contains('hidden')) return;
  overlay.classList.add('hidden');
  $('modalBody').innerHTML = '';
  sfx.modalClose();
  if (!fromStack) SpireUIStack.pop('main-modal');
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
const POPOVER_IDS = ['slashPopover', 'skillPopover', 'tplPopover', 'modelPopover', 'sandboxPopover', 'approvalPopover', 'sessionMoreMenu', 'sidebarSortMenu', 'rateLimitPopover'];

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

// --- Thread Helpers ---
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

function syncComposerSettingsFromThread(thread) {
  const cfg = state.config || {};
  state.selectedModel = thread?.model || cfg.defaultModel || state.models[0]?.id || state.models[0]?.model || '';
  state.selectedEffort = thread?.reasoningEffort || thread?.effort || cfg.defaultEffort || 'medium';
  state.selectedSandbox = thread?.sandbox || cfg.defaultSandbox || 'workspace-write';
  state.selectedApproval = thread?.approvalPolicy || cfg.defaultApprovalPolicy || 'on-request';
  renderComposerControls();
}

// --- Render Sidebar ---
function renderSidebar() {
  const listEl = $('sidebarList');
  if (!listEl) return;

  const q = state.sidebarQuery.trim().toLowerCase();
  const pendingThreadIds = new Set(state.pendingApprovals.map((a) => a.threadId).filter(Boolean));

  let items = state.threads.filter((t) => {
    if (state.filterBy === 'archived') {
      if (!t.archived) return false;
    } else {
      if (t.archived) return false;
    }
    if (state.filterBy === 'running' && !isThreadRunning(t)) return false;
    if (state.filterBy === 'approval' && !t.hasPendingApproval && !pendingThreadIds.has(t.id)) return false;
    if (state.filterBy === 'starred' && !t.starred) return false;
    if (q) {
      const hay = `${t.title || ''} ${t.projectName || ''} ${t.cwd || ''} ${t.preview || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const getActTs = (t) => {
    const raw = t.lastActivityAt || t.updatedAt || t.createdAt || 0;
    const n = typeof raw === 'number' ? (raw < 1e12 ? raw * 1000 : raw) : Date.parse(raw);
    return Number.isFinite(n) ? n : 0;
  };

  items.sort((a, b) => {
    if (state.sortBy === 'pinned_updated') {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
    }
    return getActTs(b) - getActTs(a);
  });

  // Update filter chips counters
  const runningCount = state.threads.filter((t) => !t.archived && isThreadRunning(t)).length;
  const approvalCount = state.pendingApprovals.length;
  const runChip = $('filterRunningChip');
  if (runChip) runChip.textContent = runningCount > 0 ? `进行中 (${runningCount})` : '进行中';
  const appChip = $('filterApprovalChip');
  if (appChip) appChip.textContent = approvalCount > 0 ? `待审批 (${approvalCount})` : '待审批';

  // Active tasks pill in topbar
  const activePill = $('activeTasksPill');
  if (activePill) {
    if (approvalCount > 0) {
      activePill.classList.remove('hidden');
      activePill.classList.add('confirm');
      activePill.innerHTML = `${ico('shieldAlert', 'ico-xs')}<span>${approvalCount} 待审批</span>`;
    } else if (runningCount > 0) {
      activePill.classList.remove('hidden', 'confirm');
      activePill.innerHTML = `<span class="pulse-dot"></span><span>${runningCount} 运行中</span>`;
    } else {
      activePill.classList.add('hidden');
    }
  }

  if (!items.length) {
    listEl.innerHTML = `
      <div class="empty-hint" style="padding:26px 14px;text-align:center;">
        ${q ? '未找到匹配线程，按回车可全局检索历史正文' : '暂无线程，点击右上角「新建」开启 Codex 编码'}
      </div>
    `;
    return;
  }

  const renderRow = (t) => {
    const active = t.id === state.currentThreadId;
    const running = isThreadRunning(t);
    const hasApproval = t.hasPendingApproval || pendingThreadIds.has(t.id);
    const timeStr = formatTimeAgo(t.lastActivityAt || t.updatedAt || t.createdAt);
    const title = t.title || t.preview?.slice(0, 42) || `线程 ${t.id.slice(0, 8)}`;
    const tagHtml = hasApproval
      ? '<span class="session-state-tag awaiting_permission">待审批</span>'
      : (running ? '<span class="session-state-tag running">运行中</span>' : '');
    const queueBadge = t.queuedCount > 0 ? `<span class="session-state-tag awaiting_confirm">队列 ${t.queuedCount}</span>` : '';
    const pinIcon = t.pinned ? `<span class="session-flag">${ico('pin', 'ico-xs')}</span>` : '';
    const starIcon = t.starred ? `<span class="session-flag star">${ico('starFilled', 'ico-xs')}</span>` : '';
    return `
      <div class="session-item${active ? ' active' : ''}${running ? ' is-running' : ''}" data-action="select-thread" data-thread-id="${escapeHtml(t.id)}" role="button" tabindex="0">
        <div class="session-item-top">
          <div class="session-title-row">
            ${pinIcon}${starIcon}
            <span class="session-title">${escapeHtml(title)}</span>
          </div>
          ${tagHtml}
          ${queueBadge}
        </div>
        <div class="session-meta">
          <span class="session-project">${escapeHtml(t.projectName || (t.cwd ? t.cwd.split('/').pop() : '默认目录'))}</span>
          <span class="session-meta-sep">·</span>
          <span>${escapeHtml(timeStr)}</span>
          ${t.sandbox === 'danger-full-access' ? '<span class="danger-pill-tag" style="margin-left:auto;padding:0 5px;">全权限</span>' : ''}
        </div>
      </div>
    `;
  };

  if (state.groupBy === 'all') {
    listEl.innerHTML = items.map(renderRow).join('');
    return;
  }

  // Group by project/cwd preserving recent activity order
  const groups = new Map();
  for (const t of items) {
    const key = t.cwd || '__default__';
    const label = t.projectName || (t.cwd ? t.cwd.split('/').filter(Boolean).pop() : '未指定目录') || '未指定目录';
    if (!groups.has(key)) groups.set(key, { key, label, cwd: t.cwd || '', threads: [] });
    groups.get(key).threads.push(t);
  }

  const html = [];
  for (const g of groups.values()) {
    const collapsed = state.collapsedGroups.has(g.key);
    html.push(`
      <div class="project-group${collapsed ? ' collapsed' : ''}">
        <button type="button" class="project-group-head" data-action="toggle-project-group" data-group-key="${escapeHtml(g.key)}">
          <span class="project-group-chevron">${ico(collapsed ? 'chevronRight' : 'chevronDown', 'ico-xs')}</span>
          ${ico('folder', 'ico-xs')}
          <span class="project-group-name">${escapeHtml(g.label)}</span>
          <span class="project-group-count">${g.threads.length}</span>
        </button>
        ${collapsed ? '' : `<div class="project-group-items">${g.threads.map(renderRow).join('')}</div>`}
      </div>
    `);
  }
  listEl.innerHTML = html.join('');
}

// --- Render Topbar & Session More Menu ---
function renderTopbar() {
  const t = state.currentThread || getThreadById(state.currentThreadId);
  const titleEl = $('stageTitle');
  const subEl = $('stageSub');
  const moreWrap = $('sessionMoreWrap');

  if (!t) {
    titleEl.textContent = 'Codex LAN';
    subEl.textContent = state.workspaces.defaultCwd ? `默认工作区：${state.workspaces.defaultCwd}` : '选择左侧线程或新建编码任务';
    moreWrap?.classList.add('hidden');
    return;
  }

  titleEl.textContent = t.title || t.preview?.slice(0, 46) || `线程 ${t.id.slice(0, 8)}`;
  const proj = t.projectName || (t.cwd ? t.cwd.split('/').filter(Boolean).pop() : '默认目录');
  const running = isThreadRunning(t);
  const sbMeta = SANDBOX_OPTIONS.find((s) => s.id === (t.sandbox || state.selectedSandbox)) || SANDBOX_OPTIONS[1];
  subEl.innerHTML = `
    <span class="topbar-sub-state">${running ? '<span class="pulse-dot"></span> 运行中' : '就绪'}</span>
    <span class="topbar-sub-sep">·</span>
    <span>${escapeHtml(proj)}</span>
    <span class="topbar-sub-sep">·</span>
    <span>${escapeHtml(t.model || state.selectedModel || '默认模型')}</span>
    <span class="topbar-sub-sep">·</span>
    <span${sbMeta.danger ? ' style="color:var(--danger);font-weight:700;"' : ''}>${escapeHtml(sbMeta.short)}</span>
  `;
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
      <button type="button" class="session-more-item" data-action="toggle-collapse-all">${ico('chevronsDownUp', 'ico-sm')}<span>${state.collapseAll ? '全部展开步骤卡片' : '全部折叠步骤卡片'}</span></button>
      <div class="session-more-sep"></div>
      <button type="button" class="session-more-item" data-action="thread-fork">${ico('gitBranch', 'ico-sm')}<span>分叉新线程 (Fork)</span></button>
      <button type="button" class="session-more-item" data-action="thread-compact">${ico('minimize2', 'ico-sm')}<span>压缩上下文 (Compact)</span></button>
      <button type="button" class="session-more-item" data-action="thread-revert">${ico('rotateCcw', 'ico-sm')}<span>撤回上一轮 (Revert)</span></button>
      <button type="button" class="session-more-item" data-action="thread-review">${ico('shieldCheck', 'ico-sm')}<span>启动代码审查 (Review)</span></button>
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
  banner.innerHTML = renderApprovalBannerHtml(sorted, state.currentThreadId, getThreadTitle);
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
    return `
      <button type="button" class="ws-card" data-action="quick-new-thread" data-cwd="${escapeHtml(p)}">
        <div class="ws-card-head">${ico('folder', 'ico-sm')}<span>${escapeHtml(name)}</span></div>
        <div class="ws-card-path">${escapeHtml(p)}</div>
      </button>
    `;
  }).join('');

  return `
    <div class="empty-state">
      <img src="icon.svg" alt="Codex LAN" class="empty-logo" style="width:58px;height:58px;border-radius:16px;margin-bottom:12px;" />
      <h2>Codex LAN 实时编码工作台</h2>
      <p style="color:var(--text-muted);max-width:480px;margin:6px auto 16px;">直连本机 OpenAI Codex App Server，支持流式终端输出、实时 Diff 审阅、命令/文件审批卡片与旁路提问。</p>
      <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-bottom:20px;">
        <button type="button" class="btn btn-primary" data-action="open-new-thread">${ico('plus', 'ico-sm')} 新建编码线程</button>
        <button type="button" class="btn btn-ghost" data-action="open-global-search">${ico('search', 'ico-sm')} 全文搜索 (Cmd+K)</button>
      </div>
      ${wsCards ? `<div class="ws-grid">${wsCards}</div>` : ''}
    </div>
  `;
}

function renderChatCanvas(forceScrollBottom = false) {
  const inner = $('chatInner');
  const scroll = $('chatScroll');
  if (!inner || !scroll) return;

  if (!state.currentThreadId || !state.currentThread) {
    inner.innerHTML = renderWelcomeCanvas();
    return;
  }

  const streamingMap = state.streamingByThread.get(state.currentThreadId) || {};
  const html = renderThreadTimelineHtml(state.currentThread, streamingMap, {
    collapseAll: state.collapseAll,
    expandedMap: state.expandedCards,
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

  if (state.chatSearchOpen && state.chatSearchQuery) {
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

function scheduleChatRender(forceScrollBottom = false) {
  if (state.renderRaf) return;
  state.renderRaf = requestAnimationFrame(() => {
    state.renderRaf = 0;
    renderChatCanvas(forceScrollBottom);
    renderComposerControls();
    renderPlanBanner();
    if (state.rightOpen && state.rightTab === 'inspector') renderRightPane();
  });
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
  const modelLabel = modelObj?.displayName || modelObj?.id || state.selectedModel || '默认模型';
  if (modelBtn) {
    modelBtn.innerHTML = `${ico('cpu', 'ico-xs')}<span class="model-tier-name">${escapeHtml(modelLabel)}</span><span class="model-tier-th pill-badge">${escapeHtml(state.selectedEffort || 'medium')}</span>`;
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

  const tok = extractTokenUsageSummary(
    (state.currentThreadId && state.liveTokensByThread.get(state.currentThreadId)) || state.currentThread?.tokenUsage,
  );
  if (ctxBadge) {
    ctxBadge.textContent = tok
      ? (tok.ctxWindow > 0 ? `${formatNumberCompact(tok.total)} · ${tok.ctxPct}%` : `${formatNumberCompact(tok.total)} tok`)
      : '0 tok';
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

  // Queued turns display
  const queued = Array.isArray(state.currentThread?.queuedTurns) ? state.currentThread.queuedTurns : [];
  if (queueStrip) {
    if (!queued.length) {
      queueStrip.classList.add('hidden');
      queueStrip.innerHTML = '';
    } else {
      queueStrip.classList.remove('hidden');
      queueStrip.innerHTML = `${ico('clock', 'ico-xs')}<span>待执行队列 (${queued.length})：${escapeHtml(queued[0].text?.slice(0, 60) || '')}</span>`;
    }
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
function openModelPopover() {
  const pop = $('modelPopover');
  if (!pop) return;
  const open = pop.classList.contains('hidden');
  closeAllPopovers(open ? 'modelPopover' : null);
  if (!open) return;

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

function openSkillPopover() {
  const pop = $('skillPopover');
  if (!pop) return;
  const open = pop.classList.contains('hidden');
  closeAllPopovers(open ? 'skillPopover' : null);
  if (!open) return;
  const list = state.skills.length ? state.skills : (state.workbench?.localSkills || []);
  pop.innerHTML = `
    <div style="font-size:12px;font-weight:700;color:var(--text-muted);margin-bottom:8px;">本地 Codex Skills (${list.length})</div>
    ${list.length
      ? list.slice(0, 30).map((s) => `
          <button type="button" class="policy-opt-card" data-action="insert-prompt" data-text="${escapeHtml(`$${s.name || s.id} `)}">
            <div class="policy-opt-body">
              <div class="policy-opt-title">$${escapeHtml(s.name || s.id)}</div>
              ${s.description ? `<div class="policy-opt-desc">${escapeHtml(s.description.slice(0, 120))}</div>` : ''}
            </div>
          </button>
        `).join('')
      : '<div class="empty-hint">未检测到本地 Skills</div>'}
  `;
  pop.classList.remove('hidden');
  sfx.tap();
}

function openTplPopover() {
  const pop = $('tplPopover');
  if (!pop) return;
  const open = pop.classList.contains('hidden');
  closeAllPopovers(open ? 'tplPopover' : null);
  if (!open) return;
  const prompts = [
    ...(state.workbench?.promptTemplates || []),
    ...(state.config?.customPrompts || []).map((p) => ({ title: p.label, text: p.text })),
  ];
  pop.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
      <span style="font-size:12px;font-weight:700;color:var(--text-muted);">共享 Prompt 模板 (${prompts.length})</span>
      <button type="button" class="btn btn-primary btn-xs" data-action="new-prompt-tpl">${ico('plus', 'ico-xs')} 新增</button>
    </div>
    ${prompts.length
      ? prompts.map((p) => `
          <button type="button" class="policy-opt-card" data-action="insert-prompt" data-text="${escapeHtml(p.text || '')}">
            <div class="policy-opt-body">
              <div class="policy-opt-title">${escapeHtml(p.title || p.label || '模板')}</div>
              <div class="policy-opt-desc">${escapeHtml(String(p.text || '').slice(0, 120))}</div>
            </div>
          </button>
        `).join('')
      : '<div class="empty-hint">暂无模板</div>'}
  `;
  pop.classList.remove('hidden');
  sfx.tap();
}

// --- Right Drawer (Files, Tools, Inspector, BTW) ---
function setRightPaneOpen(open, tab = null) {
  state.rightOpen = Boolean(open);
  if (tab) state.rightTab = tab;
  const pane = $('rightPane');
  pane.classList.toggle('collapsed', !state.rightOpen);
  $('toggleRightBtn')?.classList.toggle('active', state.rightOpen);
  if (window.innerWidth <= 1024) {
    $('mobileBackdrop').classList.toggle('hidden', !state.rightOpen);
  }
  updateRightTabActiveUi();
  if (state.rightOpen) {
    renderRightPane();
    if (state.rightTab === 'files') loadWorkspaceTree();
    if (state.rightTab === 'tools') loadToolsData();
    if (state.rightTab === 'inspector') loadRateLimits();
    if (state.rightTab === 'btw') loadBtwEntries();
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

function renderRightPane() {
  const body = $('rightBody');
  if (!body) return;

  if (state.rightTab === 'files') {
    const cwd = state.fileTreeCwd || state.currentThread?.cwd || state.workspaces.defaultCwd || '';
    const parentPath = cwd && cwd !== '/' ? cwd.replace(/\/+$/, '').split('/').slice(0, -1).join('/') || '/' : '';
    const list = state.fileFuzzyResults || state.fileTreeItems;
    body.innerHTML = `
      <div class="inspector-section">
        <div class="inspector-section-head">
          <span class="inspector-section-title">${ico('folder', 'ico-sm')} 工作区文件</span>
          <div style="display:flex;gap:4px;">
            <button type="button" class="btn btn-ghost btn-xs" data-action="toggle-hidden-files">${state.fileTreeShowHidden ? '隐藏点文件' : '显示隐藏'}</button>
            <button type="button" class="btn btn-ghost btn-xs" data-action="refresh-files">${ico('refresh', 'ico-xs')}</button>
          </div>
        </div>
        <div class="global-search-form" style="margin-bottom:8px;">
          <input id="fileFuzzyInput" class="global-search-input" style="min-height:36px;font-size:14px;" type="search" value="${escapeHtml(state.fileFuzzyQuery)}" placeholder="模糊查找工作区文件..." />
        </div>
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
    body.innerHTML = renderToolsTabHtml({
      skills: state.skills,
      mcpServers: state.mcpServers,
      workbench: state.workbench,
    });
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
    body.innerHTML = `
      <div class="inspector-section" style="margin-bottom:10px;">
        <div class="inspector-section-head">
          <span class="inspector-section-title">${ico('chat', 'ico-sm')} 旁路提问工作台 (${entries.length})</span>
          <div style="display:flex;gap:4px;flex-wrap:wrap;">
            ${entries.length ? `<button type="button" class="btn btn-primary btn-xs" data-action="btw-merge-composer">${ico('cornerDownRight', 'ico-xs')} 合并${selectedCount > 0 ? ` (${selectedCount})` : '全部'}</button>` : ''}
            ${entries.length ? `<button type="button" class="btn btn-ghost btn-xs" data-action="btw-clear-all">${ico('trash', 'ico-xs')}</button>` : ''}
          </div>
        </div>
        <div class="tool-row-desc">独立轻量 Codex 旁路线程，随时追问原理或核对细节，不污染主线程上下文；勾选后可一键汇总回主线程。</div>
      </div>
      ${entries.length
        ? entries.map((e) => {
            const id = e.id || e.btwId;
            const checked = state.btwSelectedIds.has(id);
            const running = e.status === 'running' || e.status === 'streaming';
            return `
              <div class="inspector-section" data-btw-id="${escapeHtml(id)}">
                <div class="inspector-section-head" style="margin-bottom:6px;">
                  <button type="button" class="btn btn-ghost btn-xs" data-action="btw-toggle-select" data-btw-id="${escapeHtml(id)}">
                    ${ico(checked ? 'checkCircle' : 'check', 'ico-xs')} <span>${checked ? '已选合并' : '选择'}</span>
                  </button>
                  <div style="display:flex;gap:4px;">
                    <button type="button" class="btn btn-ghost btn-xs" data-action="btw-merge-one" data-btw-id="${escapeHtml(id)}" title="合并此条到主线程输入框">填入主线</button>
                    <button type="button" class="btn btn-ghost btn-xs" data-action="btw-delete-one" data-btw-id="${escapeHtml(id)}" title="删除">${ico('close', 'ico-xs')}</button>
                  </div>
                </div>
                <div style="font-weight:600;font-size:13px;color:var(--text);margin-bottom:6px;">问：${escapeHtml(e.question || '')}</div>
                ${e.reasoning ? `<div class="codex-reasoning-body" style="font-size:12px;margin-bottom:6px;padding:6px 8px;border-radius:8px;background:var(--bg-subtle);">${escapeHtml(e.reasoning)}</div>` : ''}
                <div class="md-body" style="font-size:13px;">
                  ${e.answer ? renderMarkdown(e.answer) : (running ? '<span class="muted">Codex 正在旁路思考...</span>' : (e.error ? `<span style="color:var(--danger);">${escapeHtml(e.error)}</span>` : '<span class="muted">等待回复</span>'))}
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
  const savedPal = localStorage.getItem('codexlan_palette') || prefs.palette || (PALETTES.some((p) => p.id === prefs.theme) ? prefs.theme : 'obsidian');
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
    state.pendingApprovals = res.pendingApprovals;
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
  const cwd = state.currentThread?.cwd || state.workspaces.defaultCwd || '';
  const qCwd = cwd ? `?cwd=${encodeURIComponent(cwd)}` : '';
  const [skillsRes, mcpRes, wbRes] = await Promise.allSettled([
    api(`api/codex/skills${qCwd}`),
    api('api/codex/mcp'),
    api(`api/workbench${qCwd}`),
  ]);
  if (skillsRes.status === 'fulfilled') state.skills = skillsRes.value.skills || [];
  if (mcpRes.status === 'fulfilled') state.mcpServers = mcpRes.value.servers || [];
  if (wbRes.status === 'fulfilled') state.workbench = wbRes.value || state.workbench;
  if (state.rightOpen && state.rightTab === 'tools') renderRightPane();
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
    const raw = res.files || res.results || res.matches || [];
    state.fileFuzzyResults = raw.map((r) => (typeof r === 'string' ? { path: r, name: r.split('/').pop(), type: 'file' } : r));
    renderRightPane();
  } catch {}
}

async function openThread(threadId, opts = {}) {
  if (!threadId) return;
  state.currentThreadId = threadId;
  state.isNearBottom = true;
  state.planBannerExpanded = false;
  closeAllPopovers();
  if (window.innerWidth <= 1024) closeMobileSidebar();
  renderSidebar();
  try {
    const res = await api(`api/threads/${encodeURIComponent(threadId)}`);
    state.currentThread = res.thread || null;
    if (state.currentThread?.diff) state.liveDiffByThread.set(threadId, state.currentThread.diff);
    if (state.currentThread?.plan) state.livePlanByThread.set(threadId, state.currentThread.plan);
    if (state.currentThread?.tokenUsage) state.liveTokensByThread.set(threadId, state.currentThread.tokenUsage);
    if (state.currentThread?.cwd) state.fileTreeCwd = state.currentThread.cwd;
    syncComposerSettingsFromThread(state.currentThread);
    renderTopbar();
    renderApprovalBanner();
    renderPlanBanner();
    renderChatCanvas(true);
    renderRateLimitMini();
    if (!opts.silent) {
      sfx.pageSwitch();
      triggerStagePush($('chatInner'));
    }
    if (state.rightOpen) {
      if (state.rightTab === 'btw') loadBtwEntries();
      else if (state.rightTab === 'files') loadWorkspaceTree(state.currentThread?.cwd);
      else renderRightPane();
    }
  } catch (err) {
    showToast(`加载线程失败：${err.message}`, true);
  }
}

async function loadBtwEntries() {
  if (!state.currentThreadId) return;
  try {
    const res = await api(`api/threads/${encodeURIComponent(state.currentThreadId)}/btw`);
    state.btwEntries = Array.isArray(res.entries) ? res.entries : [];
    if (state.rightOpen && state.rightTab === 'btw') renderRightPane();
  } catch {}
}

// --- Turn Actions (Start / Steer / Queue / Interrupt / Fork / Compact / Revert / Review) ---
async function sendPrompt() {
  const input = $('promptInput');
  const rawText = input.value.trim();
  if (!rawText && !state.attachments.length) return;

  // Handle slash commands directly
  if (rawText.startsWith('/') && !rawText.includes('\n') && SLASH_COMMANDS.some((c) => rawText === c.cmd || rawText.startsWith(`${c.cmd} `))) {
    const [cmd, ...rest] = rawText.split(/\s+/);
    input.value = '';
    autoResizeTextarea(input);
    await executeSlashCommand(cmd, rest.join(' '));
    return;
  }

  let tid = state.currentThreadId;
  if (!tid) {
    try {
      const created = await api('api/threads', {
        method: 'POST',
        body: {
          cwd: state.workspaces.defaultCwd || undefined,
          model: state.selectedModel || undefined,
          reasoningEffort: state.selectedEffort,
          sandbox: state.selectedSandbox,
          approvalPolicy: state.selectedApproval,
        },
      });
      tid = created.thread?.id;
      if (!tid) throw new Error('未能创建线程');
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
  const payload = {
    text: rawText,
    attachments: state.attachments.map((a) => ({ ...a })),
    mode,
    model: state.selectedModel || undefined,
    reasoningEffort: state.selectedEffort,
    sandbox: state.selectedSandbox,
    approvalPolicy: state.selectedApproval,
  };

  input.value = '';
  autoResizeTextarea(input);
  state.attachments = [];
  renderAttachmentsStrip();
  sfx.send();

  try {
    const res = await api(`api/threads/${encodeURIComponent(tid)}/turns`, {
      method: 'POST',
      body: payload,
    });
    if (res.action === 'queued') {
      showToast(`已加入队列（第 ${res.queuedCount || 1} 条），本轮结束后自动发送`);
    } else if (res.action === 'steered') {
      showToast('已立即插话引导当前轮次');
    }
    await openThread(tid, { silent: true });
  } catch (err) {
    input.value = rawText;
    autoResizeTextarea(input);
    showToast(`发送失败：${err.message}`, true);
    sfx.error();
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
    state.attachments = [];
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

async function doForkThread() {
  if (!state.currentThreadId) return;
  try {
    const res = await api(`api/threads/${encodeURIComponent(state.currentThreadId)}/fork`, { method: 'POST' });
    showToast('已分叉新线程');
    sfx.success();
    await loadThreads();
    if (res.thread?.id) await openThread(res.thread.id);
  } catch (err) {
    showToast(`分叉失败：${err.message}`, true);
  }
}

async function doCompactThread() {
  if (!state.currentThreadId) return;
  try {
    showToast('正在压缩上下文...');
    await api(`api/threads/${encodeURIComponent(state.currentThreadId)}/compact`, { method: 'POST' });
    showToast('上下文已压缩');
    sfx.success();
    await openThread(state.currentThreadId, { silent: true });
  } catch (err) {
    showToast(`压缩失败：${err.message}`, true);
  }
}

async function doRevertThread() {
  if (!state.currentThreadId) return;
  openConfirmModal({
    title: '撤回最后一轮 (Revert)',
    message: '将撤回当前线程最后一轮对话状态（不影响已手动提交的 Git 记录）。确认继续？',
    confirmLabel: '确认撤回',
    onConfirm: async () => {
      try {
        await api(`api/threads/${encodeURIComponent(state.currentThreadId)}/revert`, {
          method: 'POST',
          body: { numTurns: 1 },
        });
        showToast('已撤回上一轮');
        sfx.success();
        await openThread(state.currentThreadId, { silent: true });
      } catch (err) {
        showToast(`撤回失败：${err.message}`, true);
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

async function persistThreadSetting(patch) {
  if (!state.currentThreadId) return;
  try {
    const res = await api(`api/threads/${encodeURIComponent(state.currentThreadId)}`, {
      method: 'PATCH',
      body: patch,
    });
    if (res.thread) {
      state.currentThread = { ...(state.currentThread || {}), ...res.thread };
      const idx = state.threads.findIndex((t) => t.id === state.currentThreadId);
      if (idx >= 0) state.threads[idx] = { ...state.threads[idx], ...res.thread };
    }
    renderTopbar();
    renderSidebar();
  } catch {}
}

// --- Approval & User Input Response ---
async function respondApproval(reqId, decision) {
  const req = state.pendingApprovals.find((a) => String(a.requestId) === String(reqId));
  let body = { decision };
  if (req?.kind === 'permissions_approval') {
    body = decision === 'decline'
      ? { decision: 'decline', permissions: {} }
      : { decision, permissions: req.params?.permissions || {}, scope: decision === 'acceptForSession' ? 'session' : 'turn' };
  } else if (req?.kind === 'mcp_elicitation') {
    body = { result: { action: decision === 'accept' ? 'accept' : 'decline' } };
  }
  try {
    await api(`api/approvals/${encodeURIComponent(reqId)}`, { method: 'POST', body });
    state.pendingApprovals = state.pendingApprovals.filter((a) => String(a.requestId) !== String(reqId));
    renderApprovalBanner();
    renderSidebar();
    showToast(decision === 'decline' || decision === 'cancel' ? '已拒绝该请求' : '已批准并继续执行');
    sfx.success();
  } catch (err) {
    showToast(`审批提交失败：${err.message}`, true);
    sfx.error();
  }
}

async function submitUserInputApproval(reqId) {
  const req = state.pendingApprovals.find((a) => String(a.requestId) === String(reqId));
  if (!req) return;
  const questions = Array.isArray(req.params?.questions) ? req.params.questions : [];
  const draft = state.questionDrafts.get(String(reqId)) || {};
  const answers = {};
  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    const qId = q.id || `q_${i}`;
    const inputEl = document.querySelector(`[data-q-input="${CSS.escape(`${reqId}::${qId}`)}"]`);
    const typed = inputEl ? inputEl.value.trim() : '';
    const picked = draft[qId] ? Array.from(draft[qId]) : [];
    const vals = typed ? [...picked, typed] : picked;
    answers[qId] = { answers: vals.length ? vals : [''] };
  }
  try {
    await api(`api/approvals/${encodeURIComponent(reqId)}`, {
      method: 'POST',
      body: { answers },
    });
    state.pendingApprovals = state.pendingApprovals.filter((a) => String(a.requestId) !== String(reqId));
    state.questionDrafts.delete(String(reqId));
    renderApprovalBanner();
    renderSidebar();
    showToast('已提交回答');
    sfx.success();
  } catch (err) {
    showToast(`提交失败：${err.message}`, true);
    sfx.error();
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
      const res = await api('api/upload', {
        method: 'POST',
        body: { name: file.name, mimeType: file.type || 'application/octet-stream', base64 },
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
async function sendBtwQuestion() {
  const inp = $('btwPanelInput');
  const q = inp.value.trim();
  if (!q || !state.currentThreadId) return;
  inp.value = '';
  autoResizeTextarea(inp);
  sfx.send();
  try {
    const res = await api(`api/threads/${encodeURIComponent(state.currentThreadId)}/btw/ask`, {
      method: 'POST',
      body: {
        question: q,
        model: state.selectedModel || undefined,
        reasoningEffort: state.selectedEffort,
        cwd: state.currentThread?.cwd || undefined,
      },
    });
    if (res.entry) {
      state.btwEntries = [...state.btwEntries.filter((e) => (e.id || e.btwId) !== (res.entry.id || res.entry.btwId)), res.entry];
      renderRightPane();
    }
  } catch (err) {
    showToast(`旁路提问失败：${err.message}`, true);
    sfx.error();
  }
}

async function mergeBtwToMain(btwIds = null) {
  if (!state.currentThreadId) return;
  try {
    const res = await api(`api/threads/${encodeURIComponent(state.currentThreadId)}/btw/merge`, {
      method: 'POST',
      body: {
        btwIds: btwIds && btwIds.length ? btwIds : undefined,
        sendToMain: false,
      },
    });
    if (res.prompt) {
      insertTextIntoComposer(res.prompt);
      showToast('已将旁路结论填入主线输入框');
      sfx.success();
    }
  } catch (err) {
    showToast(`合并失败：${err.message}`, true);
  }
}

// --- Global FTS5 Search Modal, New Thread Modal, Changelog Modal, Settings Modal ---
function openGlobalSearchModal(initialQ = '') {
  openModal(
    '全局全文检索 (SQLite FTS5)',
    `
      <form id="globalSearchForm" class="global-search-form">
        <input id="globalSearchInput" class="global-search-input" type="search" value="${escapeHtml(initialQ)}" placeholder="搜索全部历史线程标题、项目路径与正文内容..." autocomplete="off" />
        <button type="submit" class="btn btn-primary btn-sm">${ico('search', 'ico-xs')} 搜索</button>
      </form>
      <div id="globalSearchResults" class="global-search-list">
        <div class="empty-hint">输入关键词即时检索全部线程记录</div>
      </div>
    `,
    (body) => {
      const inp = body.querySelector('#globalSearchInput');
      const list = body.querySelector('#globalSearchResults');
      const doSearch = async (qStr) => {
        const q = String(qStr || '').trim();
        if (!q) {
          list.innerHTML = '<div class="empty-hint">输入关键词即时检索全部线程记录</div>';
          return;
        }
        list.innerHTML = '<div class="empty-hint">正在检索...</div>';
        try {
          const res = await api(`api/search?q=${encodeURIComponent(q)}&limit=30`);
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
          list.innerHTML = `<div class="empty-hint" style="color:var(--danger);">${escapeHtml(err.message)}</div>`;
        }
      };
      body.querySelector('#globalSearchForm')?.addEventListener('submit', (e) => {
        e.preventDefault();
        doSearch(inp.value);
      });
      setTimeout(() => inp?.focus(), 40);
      if (initialQ) doSearch(initialQ);
    },
  );
}

function openNewThreadModal(presetCwd = '') {
  const defaultCwd = presetCwd || state.currentThread?.cwd || state.workspaces.defaultCwd || '';
  const allWs = [...(state.workspaces.pinned || []), ...(state.workspaces.recent || [])];
  const seen = new Set();
  const wsPills = allWs.filter((w) => {
    const p = typeof w === 'string' ? w : w.path;
    if (!p || seen.has(p)) return false;
    seen.add(p);
    return true;
  }).slice(0, 8);

  openModal(
    '新建 Codex 编码线程',
    `
      <form id="newThreadForm" style="display:flex;flex-direction:column;gap:12px;">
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
          <input id="newThreadTitle" class="global-search-input" style="width:100%;" type="text" placeholder="留空则根据首条指令自动命名" />
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px;">
          <button type="button" class="btn btn-ghost btn-sm" id="newThreadCancel">取消</button>
          <button type="submit" class="btn btn-primary btn-sm">${ico('plus', 'ico-xs')} 创建线程</button>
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
      body.querySelector('#newThreadForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const cwd = cwdInput.value.trim();
        const title = body.querySelector('#newThreadTitle').value.trim();
        closeModal();
        try {
          const res = await api('api/threads', {
            method: 'POST',
            body: {
              cwd: cwd || undefined,
              title: title || undefined,
              model: state.selectedModel || undefined,
              reasoningEffort: state.selectedEffort,
              sandbox: state.selectedSandbox,
              approvalPolicy: state.selectedApproval,
            },
          });
          showToast('已创建新线程');
          sfx.success();
          await loadThreads();
          if (res.thread?.id) await openThread(res.thread.id);
        } catch (err) {
          showToast(`创建失败：${err.message}`, true);
          sfx.error();
        }
      });
    },
  );
}

async function openChangelogModal() {
  openModal('更新日志 (CHANGELOG)', '<div class="empty-hint">正在加载更新日志...</div>');
  try {
    const res = await api('api/changelog');
    const entries = Array.isArray(res.entries) ? res.entries : [];
    const html = entries.length
      ? entries.map((e) => {
          const verStr = String(e.version || '').startsWith('v') ? e.version : `v${e.version || ''}`;
          const mdBody = e.body || e.markdown
            || (Array.isArray(e.changes)
              ? e.changes.map((c) => (typeof c === 'string' ? `- ${c}` : `- ${c.lead ? `**${c.lead}** ` : ''}${c.text || ''}`)).join('\n')
              : (Array.isArray(e.items) ? e.items.map((x) => `- ${x}`).join('\n') : ''));
          return `
            <div class="inspector-section">
              <div class="inspector-section-head">
                <span class="inspector-section-title">${escapeHtml(verStr)} ${escapeHtml(e.title || '')}</span>
                <span class="pill-badge">${escapeHtml(e.date || e.tag || '')}</span>
              </div>
              <div class="md-body">${renderMarkdown(mdBody)}</div>
            </div>
          `;
        }).join('')
      : `<div class="md-body">${renderMarkdown(res.markdown || '暂无更新日志条目')}</div>`;
    $('modalBody').innerHTML = html;
  } catch (err) {
    $('modalBody').innerHTML = `<div class="empty-hint" style="color:var(--danger);">${escapeHtml(err.message)}</div>`;
  }
}

async function openFilePreviewModal(filePath) {
  openModal(filePath.split('/').pop() || '文件预览', '<div class="empty-hint">正在加载文件内容...</div>');
  try {
    const res = await api(`api/workspace/file?path=${encodeURIComponent(filePath)}`);
    const body = $('modalBody');
    if ((res.kind === 'image' || res.isImage) && res.rawUrl) {
      body.innerHTML = `<img src="${escapeHtml(res.rawUrl)}" alt="${escapeHtml(filePath)}" style="max-width:100%;border-radius:10px;display:block;margin:0 auto;" />`;
      return;
    }
    if (res.kind === 'binary') {
      body.innerHTML = `<div class="empty-hint">二进制文件（${escapeHtml(res.mimeType || 'binary')}，${formatNumberCompact(res.size)} B），不支持文本预览。</div>`;
      return;
    }
    const ext = filePath.split('.').pop()?.toLowerCase() || 'text';
    const content = res.content ?? res.text ?? '';
    body.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap;">
        <span style="font-family:var(--font-mono);font-size:12px;color:var(--text-muted);word-break:break-all;">${escapeHtml(filePath)}</span>
        <button type="button" class="btn btn-primary btn-xs" id="previewInsertPathBtn">@引用到输入框</button>
      </div>
      <div class="md-body">${renderMarkdown(`\`\`\`${ext}\n${content}\n\`\`\``)}</div>
    `;
    body.querySelector('#previewInsertPathBtn')?.addEventListener('click', () => {
      insertTextIntoComposer(`@${filePath} `);
      closeModal();
    });
  } catch (err) {
    $('modalBody').innerHTML = `<div class="empty-hint" style="color:var(--danger);">${escapeHtml(err.message)}</div>`;
  }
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

  // Symmetrical 5-palette grid: Obsidian full-row top + 2x2 Theme palettes below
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
          <span class="inspector-section-title">${ico('palette', 'ico-sm')} 主题配色（5 套 Theme 官配）</span>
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
        <div class="tool-row-card">
          <div class="tool-row-main"><div class="tool-row-name">字体缩放 (<span id="zoomValLabel">${state.fontZoom}%</span>)</div><div class="tool-row-desc">支持 85% – 130% 无级调节</div></div>
          <input id="fontZoomRange" type="range" min="85" max="130" step="5" value="${state.fontZoom}" style="width:130px;" />
        </div>
        <div class="tool-row-card">
          <div class="tool-row-main"><div class="tool-row-name">Web Audio 交互与完成提示音</div></div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="filter-chip${sfx.isUiEnabled() ? ' active' : ''}" id="toggleUiSfxBtn">交互音</button>
            <button type="button" class="filter-chip${sfx.isChimeEnabled() ? ' active' : ''}" id="toggleChimeBtn">完成/审批铃</button>
            <button type="button" class="btn btn-ghost btn-xs" id="demoSfxBtn">试听</button>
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
          <span class="inspector-section-title">${ico('bell', 'ico-sm')} Bark 推送通知</span>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
          <input id="barkUrlInput" class="global-search-input" type="url" value="${escapeHtml(bark.url || '')}" placeholder="https://api.day.app/<你的Key>/" />
          <button type="button" class="btn btn-ghost btn-sm" id="saveBarkBtn">保存</button>
          <button type="button" class="btn btn-primary btn-sm" id="testBarkBtn">测试推送</button>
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
      body.querySelectorAll('[data-set-palette]').forEach((btn) => {
        btn.addEventListener('click', () => {
          applyAppearance({ palette: btn.dataset.setPalette }, true);
          sfx.tap();
          closeModal();
          openSettingsModal();
        });
      });
      body.querySelectorAll('[data-set-style]').forEach((btn) => {
        btn.addEventListener('click', () => {
          applyAppearance({ uiStyle: btn.dataset.setStyle }, true);
          sfx.toggle(btn.dataset.setStyle === 'pokespire');
          closeModal();
          openSettingsModal();
        });
      });
      body.querySelectorAll('[data-set-motion]').forEach((btn) => {
        btn.addEventListener('click', () => {
          applyAppearance({ motionTier: btn.dataset.setMotion }, true);
          sfx.tap();
          closeModal();
          openSettingsModal();
        });
      });
      const zoomRange = body.querySelector('#fontZoomRange');
      zoomRange?.addEventListener('input', () => {
        const val = Number(zoomRange.value);
        body.querySelector('#zoomValLabel').textContent = `${val}%`;
        applyAppearance({ fontZoom: val }, false);
      });
      zoomRange?.addEventListener('change', () => {
        applyAppearance({ fontZoom: Number(zoomRange.value) }, true);
      });
      body.querySelector('#toggleUiSfxBtn')?.addEventListener('click', (e) => {
        const next = !sfx.isUiEnabled();
        sfx.setUiEnabled(next);
        e.currentTarget.classList.toggle('active', next);
        sfx.toggle(next);
      });
      body.querySelector('#toggleChimeBtn')?.addEventListener('click', (e) => {
        const next = !sfx.isChimeEnabled();
        sfx.setChimeEnabled(next);
        e.currentTarget.classList.toggle('active', next);
        if (next) sfx.done();
      });
      body.querySelector('#demoSfxBtn')?.addEventListener('click', () => sfx.demo());
      body.querySelectorAll('[data-set-send-policy]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const val = btn.dataset.setSendPolicy;
          await api('api/config', { method: 'PATCH', body: { runningSendPolicy: val } });
          state.config.runningSendPolicy = val;
          renderComposerControls();
          sfx.tap();
          closeModal();
          openSettingsModal();
        });
      });
      body.querySelector('#toggleDaemonPrefBtn')?.addEventListener('click', async () => {
        const next = !(state.config?.useSharedDaemon !== false);
        await api('api/config', { method: 'PATCH', body: { useSharedDaemon: next } });
        state.config.useSharedDaemon = next;
        sfx.toggle(next);
        closeModal();
        openSettingsModal();
      });
      body.querySelector('#saveBarkBtn')?.addEventListener('click', async () => {
        const url = body.querySelector('#barkUrlInput').value.trim();
        await api('api/config', { method: 'PATCH', body: { bark: { url, enabled: Boolean(url) } } });
        state.config.bark = { ...(state.config.bark || {}), url, enabled: Boolean(url) };
        showToast('Bark 推送配置已保存');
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
          await api('api/config/devices/revoke', { method: 'POST', body: { sessionId: btn.dataset.revokeSid } });
          showToast('已吊销该设备会话');
          await loadConfig();
          closeModal();
          openSettingsModal();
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
  document.querySelectorAll('#chatInner .codex-search-hit').forEach((el) => el.classList.remove('codex-search-hit', 'is-active-hit'));
  state.chatSearchMatches = [];
  state.chatSearchIdx = -1;
  $('chatSearchCount').textContent = '0 / 0';
}

function applyChatSearchHighlight() {
  clearChatSearchHighlight();
  const q = state.chatSearchQuery.trim().toLowerCase();
  if (!q) return;
  const nodes = Array.from(document.querySelectorAll('#chatInner .msg-bubble, #chatInner .codex-card'));
  for (const node of nodes) {
    if ((node.textContent || '').toLowerCase().includes(q)) {
      node.classList.add('codex-search-hit');
      state.chatSearchMatches.push(node);
    }
  }
  if (state.chatSearchMatches.length) {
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

function connectSse() {
  closeSse();
  if (!state.authenticated) return;
  const es = new EventSource('api/events');
  state.sse = es;

  es.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    handleSseEvent(msg);
  };

  es.onerror = () => {
    closeSse();
    if (!state.authenticated) return;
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
    if (ev.codexStatus) {
      state.codexStatus = ev.codexStatus;
      renderConnModePill();
    }
    if (Array.isArray(ev.pendingApprovals)) {
      state.pendingApprovals = ev.pendingApprovals;
      renderApprovalBanner();
      renderSidebar();
    }
    return;
  }

  if (type === 'status') {
    state.codexStatus = ev.status || ev;
    renderConnModePill();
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
    state.pendingApprovals = state.pendingApprovals.filter((a) => String(a.requestId) !== rid);
    state.questionDrafts.delete(rid);
    renderApprovalBanner();
    renderSidebar();
    return;
  }

  if (type === 'thread_updated') {
    loadThreads().catch(() => {});
    if (ev.threadId && ev.threadId === state.currentThreadId && (ev.method === 'thread/reverted' || ev.method === 'thread/compacted' || ev.method === 'thread/name/updated')) {
      openThread(ev.threadId, { silent: true });
    }
    return;
  }

  if (type === 'turn_started') {
    const tid = ev.threadId;
    if (tid) {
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
      }
      loadThreads().catch(() => {});
    }
    return;
  }

  if (type === 'turn_queued') {
    if (ev.threadId === state.currentThreadId) {
      openThread(ev.threadId, { silent: true });
    }
    loadThreads().catch(() => {});
    return;
  }

  if (type === 'item_started' || type === 'item_completed') {
    const tid = ev.threadId;
    const item = ev.item || {};
    const itemId = ev.itemId || item.id;
    if (!tid || !itemId) return;
    const map = ensureStreamingMap(tid);
    const prev = map[itemId] || {};
    map[itemId] = {
      ...prev,
      ...item,
      id: itemId,
      status: type === 'item_completed' ? (item.status || 'completed') : (item.status || 'inProgress'),
      raw: item,
    };
    if (tid === state.currentThreadId) scheduleChatRender();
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
    if (tid === state.currentThreadId) scheduleChatRender();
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

  // BTW side-question live streaming
  if (type.startsWith('btw_')) {
    if (ev.threadId && ev.threadId !== state.currentThreadId) return;
    if (type === 'btw_updated' && Array.isArray(ev.entries)) {
      state.btwEntries = ev.entries;
    } else if (ev.btwId) {
      const idx = state.btwEntries.findIndex((e) => (e.id || e.btwId) === ev.btwId);
      if (type === 'btw_started') {
        const entry = ev.entry || { id: ev.btwId, question: ev.question || '', answer: '', reasoning: '', status: 'running' };
        if (idx >= 0) state.btwEntries[idx] = entry;
        else state.btwEntries.push(entry);
      } else if (idx >= 0) {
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
    }
    if (state.rightOpen && state.rightTab === 'btw') renderRightPane();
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
  closeAllPopovers();
}

function autoResizeTextarea(el) {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${Math.min(180, Math.max(38, el.scrollHeight))}px`;
}

function openMobileSidebar() {
  $('sidebar').classList.add('open');
  $('mobileBackdrop').classList.remove('hidden');
}

function closeMobileSidebar() {
  $('sidebar').classList.remove('open');
  if (!state.rightOpen || window.innerWidth > 1024) {
    $('mobileBackdrop').classList.add('hidden');
  }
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
  $('btwOpenBtn').innerHTML = ico('chat', 'ico-sm');
  $('stopBtn').innerHTML = ico('stop', 'ico-sm');
  $('sendBtn').innerHTML = ico('arrowUp', 'ico-sm');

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
  $('brandVersionPill')?.addEventListener('click', () => openChangelogModal());
  $('globalSearchBtn')?.addEventListener('click', () => openGlobalSearchModal($('sidebarSearch').value.trim()));
  $('newSessionBtn')?.addEventListener('click', () => openNewThreadModal());
  $('openSidebarBtn')?.addEventListener('click', () => { openMobileSidebar(); sfx.tap(); });
  $('closeSidebarBtn')?.addEventListener('click', () => closeMobileSidebar());
  $('mobileBackdrop')?.addEventListener('click', () => {
    closeMobileSidebar();
    if (window.innerWidth <= 1024 && state.rightOpen) setRightPaneOpen(false);
  });
  $('openSettingsBtn')?.addEventListener('click', () => openSettingsModal());
  $('refreshSidebarBtn')?.addEventListener('click', async () => {
    sfx.tap();
    await Promise.all([loadThreads(), loadRateLimits()]);
    showToast('已刷新线程与限额');
  });
  $('connModePill')?.addEventListener('click', () => openConnectionModal());
  $('activeTasksPill')?.addEventListener('click', () => {
    const firstApp = state.pendingApprovals[0];
    if (firstApp?.threadId && firstApp.threadId !== state.currentThreadId) {
      openThread(firstApp.threadId);
      return;
    }
    const firstRun = state.threads.find((t) => !t.archived && isThreadRunning(t));
    if (firstRun) openThread(firstRun.id);
  });

  // Sidebar search, group, sort, filter
  $('sidebarSearch')?.addEventListener('input', (e) => {
    state.sidebarQuery = e.target.value;
    renderSidebar();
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
    const val = promptInput.value;
    if (val.startsWith('/') && !val.includes(' ') && !val.includes('\n')) {
      openSlashPopover(val);
    } else if (!$('slashPopover').classList.contains('hidden')) {
      $('slashPopover').classList.add('hidden');
    }
  });
  promptInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendPrompt();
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
      renderSidebar();
      sfx.tap();
      return;
    }
    if (action === 'open-new-thread') {
      openNewThreadModal();
      return;
    }
    if (action === 'quick-new-thread') {
      openNewThreadModal(actEl.dataset.cwd || '');
      return;
    }
    if (action === 'open-global-search') {
      openGlobalSearchModal();
      return;
    }
    if (action === 'copy-text') {
      copyToClipboard(actEl.dataset.text || '');
      return;
    }
    if (action === 'quote-text') {
      const q = String(actEl.dataset.text || '').split('\n').map((l) => `> ${l}`).join('\n');
      insertTextIntoComposer(`${q}\n\n`);
      return;
    }
    if (action === 'insert-prompt') {
      insertTextIntoComposer(actEl.dataset.text || '');
      sfx.command();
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
      const qid = actEl.dataset.qId;
      const val = actEl.dataset.optVal;
      let draft = state.questionDrafts.get(rid);
      if (!draft) { draft = {}; state.questionDrafts.set(rid, draft); }
      if (!draft[qid]) draft[qid] = new Set();
      if (draft[qid].has(val)) {
        draft[qid].delete(val);
        actEl.classList.remove('selected');
      } else {
        draft[qid].clear();
        actEl.closest('.question-opts-grid')?.querySelectorAll('.question-opt-btn').forEach((b) => b.classList.remove('selected'));
        draft[qid].add(val);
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
      state.selectedModel = actEl.dataset.modelId;
      renderComposerControls();
      closeAllPopovers();
      persistThreadSetting({ model: state.selectedModel });
      sfx.tap();
      return;
    }
    if (action === 'pick-effort') {
      state.selectedEffort = actEl.dataset.effortId;
      renderComposerControls();
      openModelPopover();
      persistThreadSetting({ reasoningEffort: state.selectedEffort });
      return;
    }
    if (action === 'pick-sandbox') {
      state.selectedSandbox = actEl.dataset.sandboxId;
      renderComposerControls();
      closeAllPopovers();
      persistThreadSetting({ sandbox: state.selectedSandbox });
      if (state.selectedSandbox === 'danger-full-access') {
        showToast('已切换为完全访问模式 (danger-full-access)，请留意命令与文件写入风险');
      }
      sfx.tap();
      return;
    }
    if (action === 'pick-approval') {
      state.selectedApproval = actEl.dataset.approvalId;
      renderComposerControls();
      closeAllPopovers();
      persistThreadSetting({ approvalPolicy: state.selectedApproval });
      sfx.tap();
      return;
    }
    if (action === 'run-slash') {
      $('promptInput').value = '';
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
      await mergeBtwToMain([actEl.dataset.btwId]);
      return;
    }
    if (action === 'btw-merge-composer') {
      const ids = state.btwSelectedIds.size ? Array.from(state.btwSelectedIds) : null;
      await mergeBtwToMain(ids);
      return;
    }
    if (action === 'btw-delete-one') {
      await api(`api/threads/${encodeURIComponent(state.currentThreadId)}/btw?btwId=${encodeURIComponent(actEl.dataset.btwId)}`, { method: 'DELETE' });
      await loadBtwEntries();
      return;
    }
    if (action === 'btw-clear-all') {
      openConfirmModal({
        title: '清空旁路提问记录',
        message: '将清空本线程全部旁路问答记录，不影响主线程内容。确认清空？',
        confirmLabel: '清空',
        danger: true,
        onConfirm: async () => {
          await api(`api/threads/${encodeURIComponent(state.currentThreadId)}/btw`, { method: 'DELETE' });
          state.btwSelectedIds.clear();
          await loadBtwEntries();
        },
      });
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
    if (action === 'thread-export') {
      closeAllPopovers();
      window.open(`api/threads/${encodeURIComponent(state.currentThreadId)}/export`, '_blank');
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
          state.currentThreadId = null;
          state.currentThread = null;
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

// --- Service Worker & SpireUpdateGuard ---
function initUpdateGuard() {
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
  if (window.SpireUpdateGuard && typeof window.SpireUpdateGuard.init === 'function') {
    const buildMeta = document.querySelector('meta[name="app-build"]')?.getAttribute('content')?.trim() || '';
    const versionMeta = document.querySelector('meta[name="app-version"]')?.getAttribute('content')?.trim() || `v${APP_VERSION}`;
    window.SpireUpdateGuard.init({
      siteId: 'codex-lan',
      versionUrl: 'api/health',
      currentVersion: versionMeta,
      currentBuild: buildMeta,
      swUrl: './sw.js',
      clearCachePrefixes: ['codex-lan-'],
      parseResponse: (data) => ({
        version: data?.version || '',
        build: data?.build || data?.version || '',
      }),
      beforeUpdate: () => {
        const draft = $('promptInput')?.value?.trim();
        const running = isThreadRunning(state.currentThread);
        if (running) return '当前线程正在运行，确认现在刷新更新页面吗？';
        if (draft) return '输入框中还有未发送的草稿，确认现在刷新更新吗？';
        return true;
      },
    });
  }
}

// --- Boot ---
async function bootAuthenticatedApp() {
  showAppShell();
  await loadConfig();
  await Promise.all([loadModels(), loadWorkspaces(), loadThreads(), loadRateLimits(), loadToolsData()]);
  connectSse();
  // Auto-open most recent thread on desktop if none selected
  if (!state.currentThreadId && state.threads.length && window.innerWidth > 900) {
    const first = state.threads.find((t) => !t.archived);
    if (first) await openThread(first.id, { silent: true });
  } else {
    renderTopbar();
    renderComposerControls();
    renderChatCanvas();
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
  initPokespireUI();
  initVisualViewportSync();
  bindEvents();
  initUpdateGuard();

  // Restore sidebar toggle visual state
  $('grpProjectBtn')?.classList.toggle('active', state.groupBy === 'project');
  $('grpAllBtn')?.classList.toggle('active', state.groupBy === 'all');
  $('sidebarSortLabel').textContent = state.sortBy === 'updated' ? '纯最近活动' : '置顶 + 最近活动';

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
