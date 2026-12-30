// Structured Codex item, approval card, diff, inspector & tools renderers (100% Emoji-free)
import { ico } from './icons.js';
import { escapeHtml, renderMarkdown } from './markdown.js';

const MIN_VALID_MSG_TS = Date.UTC(2005, 0, 1);
const MAX_CMD_DISPLAY_CHARS = 65536;
const MAX_CMD_DISPLAY_LINES = 1000;
const MAX_DIFF_DISPLAY_LINES = 600;
const MAX_COPY_STORE_ENTRIES = 500;

function getCopyStore() {
  if (typeof window === 'undefined') return null;
  if (!(window.__codexCopyStore instanceof Map)) {
    window.__codexCopyStore = new Map();
  }
  return window.__codexCopyStore;
}

let copyStoreSeq = 0;

export function registerCopyPayload(text) {
  const str = String(text ?? '');
  const store = getCopyStore();
  if (!store) return '';
  if (store.size >= MAX_COPY_STORE_ENTRIES) {
    const oldestKey = store.keys().next().value;
    if (oldestKey !== undefined) store.delete(oldestKey);
  }
  const key = `ck_${++copyStoreSeq}`;
  store.set(key, str);
  return key;
}

export function getCopyPayload(key) {
  const store = getCopyStore();
  if (!store || !key) return '';
  return store.get(String(key)) ?? '';
}

export function clearCopyStore() {
  const store = getCopyStore();
  if (store) store.clear();
}

function copyAttr(text) {
  const key = registerCopyPayload(text);
  return key ? `data-copy-key="${escapeHtml(key)}"` : `data-text="${escapeHtml(String(text || '').slice(0, 2000))}"`;
}

export function extractTextLines(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val;
  if (Array.isArray(val)) {
    return val
      .map((entry) => {
        if (typeof entry === 'string') return entry;
        if (entry && typeof entry === 'object') {
          return String(entry.text ?? entry.summary ?? entry.content ?? '');
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (typeof val === 'object') {
    return String(val.text ?? val.summary ?? '');
  }
  return String(val);
}

export function resolveCommandOutput(item) {
  if (!item || typeof item !== 'object') return '';
  const candidates = [
    typeof item.commandOutput === 'string' ? item.commandOutput : '',
    typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : '',
    typeof item.raw?.aggregatedOutput === 'string' ? item.raw.aggregatedOutput : '',
  ];
  let best = '';
  for (const c of candidates) {
    if (c.length > best.length) best = c;
  }
  return best;
}

export function truncateTerminalOutput(rawOutput) {
  const full = String(rawOutput ?? '');
  if (!full) {
    return { display: '', truncated: false, totalLines: 0, totalChars: 0 };
  }
  let slice = full;
  let truncated = false;
  if (slice.length > MAX_CMD_DISPLAY_CHARS) {
    slice = slice.slice(slice.length - MAX_CMD_DISPLAY_CHARS);
    const firstNl = slice.indexOf('\n');
    if (firstNl >= 0 && firstNl < 200) slice = slice.slice(firstNl + 1);
    truncated = true;
  }
  const lines = slice.split('\n');
  let totalLines = lines.length;
  if (lines.length > MAX_CMD_DISPLAY_LINES) {
    slice = lines.slice(lines.length - MAX_CMD_DISPLAY_LINES).join('\n');
    truncated = true;
  }
  if (truncated) {
    totalLines = full.split('\n').length;
  }
  return { display: slice, truncated, totalLines, totalChars: full.length };
}

const HIGH_RISK_CMD_RE = /(?:^|[\s;&|`(])(?:rm\s+-[a-zA-Z]*r[a-zA-Z]*f|rm\s+-[a-zA-Z]*f[a-zA-Z]*r|rm\s+-rf\b|git\s+push\s+[^\n]*--force|git\s+push\s+[^\n]*-f\b|git\s+reset\s+--hard|sudo\b|chmod\b|chown\b|curl\b[^\n|]*\|\s*(?:ba|z|da)?sh\b|wget\b[^\n|]*\|\s*(?:ba|z|da)?sh\b|dd\s+if=|mkfs\b|diskutil\s+erase)/i;

export function isHighRiskCommand(cmdStr) {
  return HIGH_RISK_CMD_RE.test(String(cmdStr || ''));
}

export function normalizeTimestampMs(isoOrMs) {
  if (isoOrMs === null || isoOrMs === undefined || isoOrMs === '') return 0;
  const ts = typeof isoOrMs === 'number'
    ? (isoOrMs > 0 && isoOrMs < 1e12 ? isoOrMs * 1000 : isoOrMs)
    : Date.parse(String(isoOrMs));
  return Number.isFinite(ts) && ts >= MIN_VALID_MSG_TS ? ts : 0;
}

export function formatMsgTime(isoOrMs) {
  const ms = normalizeTimestampMs(isoOrMs);
  if (!ms) return null;
  const d = new Date(ms);
  const now = new Date();
  const pad2 = (n) => String(n).padStart(2, '0');
  const y = d.getFullYear();
  const mo = pad2(d.getMonth() + 1);
  const dy = pad2(d.getDate());
  const hh = pad2(d.getHours());
  const mm = pad2(d.getMinutes());
  const ss = pad2(d.getSeconds());

  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startYesterday = startToday - 86400000;
  const isToday = ms >= startToday;
  const isYesterday = !isToday && ms >= startYesterday;
  const sameYear = y === now.getFullYear();

  const short = isToday
    ? `${hh}:${mm}`
    : sameYear
      ? `${mo}-${dy} ${hh}:${mm}`
      : `${y}-${mo}-${dy} ${hh}:${mm}`;
  const full = `${y}-${mo}-${dy} ${hh}:${mm}:${ss}`;
  const dayKey = `${y}-${mo}-${dy}`;
  const dayLabel = isToday
    ? '今天'
    : isYesterday
      ? '昨天'
      : sameYear
        ? `${d.getMonth() + 1}月${d.getDate()}日`
        : `${y}年${d.getMonth() + 1}月${d.getDate()}日`;

  return { short, full, dayKey, dayLabel };
}

function stripInlineMarkdown(raw) {
  return String(raw || '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[*_`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatTimeAgo(isoOrMs) {
  if (!isoOrMs) return '';
  const ts = typeof isoOrMs === 'number'
    ? (isoOrMs < 1e12 ? isoOrMs * 1000 : isoOrMs)
    : Date.parse(isoOrMs);
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const diff = Math.max(0, Date.now() - ts);
  const sec = Math.floor(diff / 1000);
  if (sec < 45) return '刚刚';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分钟前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小时前`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function formatNumberCompact(n) {
  const num = Number(n || 0);
  if (!Number.isFinite(num) || num <= 0) return '0';
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
  return String(Math.round(num));
}

export function formatResetCountdown(resetAt) {
  if (!resetAt) return '';
  const ts = typeof resetAt === 'number'
    ? (resetAt < 1e12 ? resetAt * 1000 : resetAt)
    : Date.parse(resetAt);
  if (!Number.isFinite(ts)) return String(resetAt);
  const diff = ts - Date.now();
  if (diff <= 0) return '即将重置';
  const mins = Math.ceil(diff / 60000);
  if (mins < 60) return `${mins}m 后重置`;
  const hrs = Math.floor(mins / 60);
  const remM = mins % 60;
  if (hrs < 24) return `${hrs}h ${remM}m 后重置`;
  const days = Math.floor(hrs / 24);
  const remH = hrs % 24;
  return `${days}d ${remH}h 后重置`;
}

export function parseDiffStats(diffText) {
  const lines = String(diffText || '').split('\n');
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (l.startsWith('+') && !l.startsWith('+++')) added += 1;
    else if (l.startsWith('-') && !l.startsWith('---')) removed += 1;
  }
  return { added, removed, lineCount: lines.length };
}

export function renderDiffLinesHtml(diffText, opts = {}) {
  const {
    maxLines = MAX_DIFF_DISPLAY_LINES,
    expanded = false,
    diffKey = '',
  } = opts || {};
  const allLines = String(diffText || '').replace(/\r\n/g, '\n').split('\n');
  const shouldCap = !expanded && maxLines > 0 && allLines.length > maxLines;
  const visibleLines = shouldCap ? allLines.slice(0, maxLines) : allLines;

  let oldLn = null;
  let newLn = null;
  const rendered = visibleLines.map((line) => {
    const safe = escapeHtml(line);
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git') || line.startsWith('index ')) {
      oldLn = null;
      newLn = null;
      return `<span class="diff-line meta"><span class="diff-ln old"></span><span class="diff-ln new"></span><span class="diff-code">${safe}</span></span>`;
    }
    if (line.startsWith('@@')) {
      const m = line.match(/^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/);
      if (m) {
        oldLn = Number.parseInt(m[1], 10);
        newLn = Number.parseInt(m[2], 10);
      }
      return `<span class="diff-line hunk"><span class="diff-ln old">..</span><span class="diff-ln new">..</span><span class="diff-code">${safe}</span></span>`;
    }
    if (line.startsWith('+')) {
      const nText = newLn !== null ? String(newLn++) : '';
      return `<span class="diff-line add"><span class="diff-ln old"></span><span class="diff-ln new">${nText}</span><span class="diff-code">${safe}</span></span>`;
    }
    if (line.startsWith('-')) {
      const oText = oldLn !== null ? String(oldLn++) : '';
      return `<span class="diff-line del"><span class="diff-ln old">${oText}</span><span class="diff-ln new"></span><span class="diff-code">${safe}</span></span>`;
    }
    const oText = oldLn !== null ? String(oldLn++) : '';
    const nText = newLn !== null ? String(newLn++) : '';
    return `<span class="diff-line"><span class="diff-ln old">${oText}</span><span class="diff-ln new">${nText}</span><span class="diff-code">${safe || ' '}</span></span>`;
  }).join('');

  if (shouldCap) {
    const remain = allLines.length - maxLines;
    const keyAttr = diffKey ? ` data-diff-key="${escapeHtml(diffKey)}"` : '';
    return `${rendered}<div class="diff-trunc-bar"><span>已显示前 ${maxLines} 行（共 ${allLines.length} 行）</span>${diffKey ? `<button type="button" class="btn btn-ghost btn-xs diff-expand-btn" data-action="expand-full-diff"${keyAttr}>展开完整 Diff（+${remain} 行）</button>` : ''}</div>`;
  }
  return rendered;
}

export function splitUnifiedDiffByFile(diffText) {
  const raw = String(diffText || '').trim();
  if (!raw) return [];
  const chunks = raw.split(/(?=^diff --git )/m).filter((c) => c.trim());
  if (!chunks.length) {
    return [{ path: '工作区变更', diff: raw, ...parseDiffStats(raw) }];
  }
  return chunks.map((chunk, idx) => {
    const m = chunk.match(/^diff --git a\/(.+?) b\/(.+?)$/m) || chunk.match(/^\+\+\+ b\/(.+?)$/m);
    const filePath = m ? (m[2] || m[1]) : `变更文件 #${idx + 1}`;
    return {
      path: filePath,
      diff: chunk,
      ...parseDiffStats(chunk),
    };
  });
}

export function normalizeRateLimitWindows(rateLimits) {
  if (!rateLimits || typeof rateLimits !== 'object') return [];
  const rl = rateLimits.rateLimits && typeof rateLimits.rateLimits === 'object' ? rateLimits.rateLimits : rateLimits;
  const byLimitId = rateLimits.rateLimitsByLimitId && typeof rateLimits.rateLimitsByLimitId === 'object'
    ? rateLimits.rateLimitsByLimitId
    : null;
  const out = [];
  const seenKeys = new Set();
  const pushWin = (label, win, bucketMeta = {}) => {
    if (!win || typeof win !== 'object') return;
    const used = Number(win.usedPercent ?? win.used_percent ?? win.percentUsed ?? win.utilization ?? NaN);
    const remaining = Number(win.remainingPercent ?? win.remaining_percent ?? NaN);
    const pct = Number.isFinite(used)
      ? Math.max(0, Math.min(100, used))
      : (Number.isFinite(remaining) ? Math.max(0, Math.min(100, 100 - remaining)) : null);
    if (pct === null) return;
    const resetAt = win.resetsAt || win.resets_at || win.resetAt || win.reset_at || null;
    const durMin = Number(win.windowDurationMins || win.window_duration_mins || 0);
    let niceLabel = label;
    if (!niceLabel && durMin > 0) {
      niceLabel = durMin >= 1440 ? `${Math.round(durMin / 1440)} 天窗口` : `${Math.round(durMin / 60)} 小时窗口`;
    }
    const dedupKey = `${bucketMeta.limitId || 'main'}:${durMin}:${Math.round(pct)}:${resetAt || ''}`;
    if (seenKeys.has(dedupKey)) return;
    seenKeys.add(dedupKey);
    out.push({
      label: niceLabel || '额度窗口',
      usedPercent: Math.round(pct),
      remainingPercent: Math.round(100 - pct),
      resetText: formatResetCountdown(resetAt),
      limitId: bucketMeta.limitId || rl.limitId || '',
      limitName: bucketMeta.limitName || rl.limitName || '',
      normalModelSlug: bucketMeta.normalModelSlug || rl.normalModelSlug || '',
      isSecondaryBucket: Boolean(bucketMeta.isSecondaryBucket),
    });
  };

  if (rl.primary) {
    const pDur = Number(rl.primary.windowDurationMins ?? rl.primary.window_duration_mins ?? 0);
    pushWin(pDur >= 1440 ? '每周额度 (7d)' : '短期额度 (5h)', rl.primary);
  }
  if (rl.secondary) {
    const sDur = Number(rl.secondary.windowDurationMins ?? rl.secondary.window_duration_mins ?? 0);
    pushWin(sDur >= 1440 ? '每周额度 (7d)' : '次级窗口', rl.secondary);
  }
  if (Array.isArray(rl.windows)) {
    rl.windows.forEach((w, idx) => pushWin(w.label || w.name || `窗口 ${idx + 1}`, w));
  }

  // Append extra metered buckets from rateLimitsByLimitId (e.g. model-specific quota pools)
  if (byLimitId) {
    const mainLimitId = String(rl.limitId || '').toLowerCase();
    for (const [lid, snap] of Object.entries(byLimitId)) {
      if (!snap || typeof snap !== 'object') continue;
      if (mainLimitId && lid.toLowerCase() === mainLimitId) continue;
      const bucketLabel = String(snap.limitName || snap.normalModelSlug || lid || '专项额度').trim();
      if (snap.primary) {
        const pDur = Number(snap.primary.windowDurationMins ?? snap.primary.window_duration_mins ?? 0);
        const suffix = pDur >= 1440 ? '7d' : (pDur > 0 ? `${Math.round(pDur / 60)}h` : '');
        pushWin(suffix ? `${bucketLabel} (${suffix})` : bucketLabel, snap.primary, {
          limitId: lid,
          limitName: bucketLabel,
          normalModelSlug: snap.normalModelSlug || '',
          isSecondaryBucket: true,
        });
      }
      if (snap.secondary) {
        const sDur = Number(snap.secondary.windowDurationMins ?? snap.secondary.window_duration_mins ?? 0);
        const suffix = sDur >= 1440 ? '7d' : (sDur > 0 ? `${Math.round(sDur / 60)}h` : '次级');
        pushWin(`${bucketLabel} (${suffix})`, snap.secondary, {
          limitId: lid,
          limitName: bucketLabel,
          normalModelSlug: snap.normalModelSlug || '',
          isSecondaryBucket: true,
        });
      }
    }
  }
  return out;
}

export function extractTokenUsageSummary(tokenUsage) {
  if (!tokenUsage || typeof tokenUsage !== 'object') return null;
  const total = tokenUsage.total || tokenUsage.total_token_usage || tokenUsage;
  const last = tokenUsage.last || tokenUsage.last_token_usage || null;
  const input = Number(total.inputTokens ?? total.input_tokens ?? 0);
  const cached = Number(total.cachedInputTokens ?? total.cached_input_tokens ?? 0);
  const output = Number(total.outputTokens ?? total.output_tokens ?? 0);
  const reasoning = Number(total.reasoningOutputTokens ?? total.reasoning_output_tokens ?? 0);
  const sum = Number(total.totalTokens ?? total.total_tokens ?? (input + output));
  if (!Number.isFinite(sum) || sum <= 0) return null;
  const ctxWindow = Number(tokenUsage.modelContextWindow ?? tokenUsage.model_context_window ?? 0);
  const lastTotal = last ? Number(last.totalTokens ?? last.total_tokens ?? last.inputTokens ?? last.input_tokens ?? 0) : sum;
  const ctxPct = ctxWindow > 0 && lastTotal > 0 ? Math.min(100, Math.round((lastTotal / ctxWindow) * 100)) : null;
  const source = String(tokenUsage.source || '');
  const isTotalOnly = source === 'sqlite' && input === 0 && output === 0 && cached === 0 && reasoning === 0;
  return {
    input,
    cached,
    output,
    reasoning,
    total: sum,
    ctxWindow,
    ctxPct,
    source,
    isTotalOnly,
  };
}

export function renderRateLimitMiniHtml(rateLimits, tokenUsage) {
  const windows = normalizeRateLimitWindows(rateLimits);
  const tok = extractTokenUsageSummary(tokenUsage);
  if (!windows.length && !tok) {
    return `<div class="qm-row"><span class="qm-name">${ico('gauge', 'ico-xs')} Rate Limits</span><span class="qm-pct">点击查看</span></div>`;
  }
  const rows = windows.slice(0, 2).map((w) => {
    const cls = w.usedPercent >= 90 ? 'danger' : (w.usedPercent >= 70 ? 'warn' : '');
    return `
      <div class="qm-row">
        <span class="qm-name">${escapeHtml(w.label)}</span>
        <span class="qm-pct">${w.remainingPercent}% 余</span>
      </div>
      <div class="rate-limit-track" style="height:5px;margin-bottom:5px;">
        <div class="rate-limit-fill ${cls}" style="width:${w.usedPercent}%"></div>
      </div>
    `;
  }).join('');
  const tokRow = tok
    ? `<div class="qm-row"><span class="qm-name">当前线程 Token</span><span class="qm-pct">${formatNumberCompact(tok.total)}</span></div>`
    : '';
  return rows + tokRow;
}

export function renderRateLimitPopoverHtml(rateLimits, tokenUsage) {
  const windows = normalizeRateLimitWindows(rateLimits);
  const tok = extractTokenUsageSummary(tokenUsage);
  const innerRl = rateLimits?.rateLimits && typeof rateLimits.rateLimits === 'object' ? rateLimits.rateLimits : rateLimits;
  const planType = innerRl?.planType || rateLimits?.planType || '';
  const ordinaryBlocked = rateLimits?.ordinaryUsageAllowed === false;
  const spendControlReached = Boolean(innerRl?.spendControlReached);
  const credits = innerRl?.credits || null;

  const statusAlertHtml = (ordinaryBlocked || spendControlReached)
    ? `<div class="rate-limit-alert">${ico('alertTriangle', 'ico-xs')}<span>${spendControlReached ? '已触发预算上限控制，部分请求可能受限' : '当前账号常规包含额度已触发限流，请等待重置或使用额外 Credits'}</span></div>`
    : '';

  const creditsHtml = credits && (credits.unlimited || credits.hasCredits || credits.balance)
    ? `<div class="rate-limit-credits"><span>额外额度 (Credits)</span><strong>${credits.unlimited ? '无限制' : escapeHtml(String(credits.balance || (credits.hasCredits ? '可用' : '0')))}</strong></div>`
    : '';

  const winHtml = windows.length
    ? windows.map((w) => {
        const cls = w.usedPercent >= 90 ? 'danger' : (w.usedPercent >= 70 ? 'warn' : '');
        return `
          <div class="rate-limit-item">
            <div class="rate-limit-top">
              <span>${escapeHtml(w.label)}</span>
              <span>余 ${w.remainingPercent}% · ${escapeHtml(w.resetText || '实时')}</span>
            </div>
            <div class="rate-limit-track"><div class="rate-limit-fill ${cls}" style="width:${w.usedPercent}%"></div></div>
          </div>
        `;
      }).join('')
    : '<div class="empty-hint">暂无账号限额窗口数据（等待 Codex 上报或点击刷新）</div>';

  const tokHtml = tok
    ? (tok.isTotalOnly
      ? `
        <div class="token-stat-grid" style="margin-top:10px;">
          <div class="token-stat-cell"><div class="token-stat-label">累计 Token</div><div class="token-stat-val">${formatNumberCompact(tok.total)}</div></div>
          <div class="token-stat-cell"><div class="token-stat-label">统计来源</div><div class="token-stat-val" style="font-size:12.5px;">SQLite 历史</div></div>
        </div>
      `
      : `
        <div class="token-stat-grid" style="margin-top:10px;">
          <div class="token-stat-cell"><div class="token-stat-label">总计</div><div class="token-stat-val">${formatNumberCompact(tok.total)}</div></div>
          <div class="token-stat-cell"><div class="token-stat-label">缓存命中</div><div class="token-stat-val">${formatNumberCompact(tok.cached)}</div></div>
          <div class="token-stat-cell"><div class="token-stat-label">输入</div><div class="token-stat-val">${formatNumberCompact(tok.input)}</div></div>
          <div class="token-stat-cell"><div class="token-stat-label">输出/推理</div><div class="token-stat-val">${formatNumberCompact(tok.output + tok.reasoning)}</div></div>
        </div>
      `)
    : '';

  return `
    <div class="inspector-section-head">
      <span class="inspector-section-title">${ico('gauge', 'ico-sm')} 账号限额与用量 ${planType ? `<span class="pill-badge">${escapeHtml(planType)}</span>` : ''}</span>
      <button type="button" class="btn btn-ghost btn-xs" data-action="refresh-rate-limits">${ico('refresh', 'ico-xs')} 刷新</button>
    </div>
    ${statusAlertHtml}
    ${winHtml}
    ${creditsHtml}
    ${tokHtml}
  `;
}

// --- Approval & User-Input Action Cards ---
export function renderApprovalBannerHtml(approvals, currentThreadId, threadTitleLookup, opts = {}) {
  if (!Array.isArray(approvals) || !approvals.length) return '';
  const questionDrafts = opts?.questionDrafts instanceof Map ? opts.questionDrafts : new Map();
  const inFlightApprovals = opts?.inFlightApprovals instanceof Set ? opts.inFlightApprovals : new Set();

  return approvals.map((req) => {
    const rawId = String(req.requestId);
    const rid = escapeHtml(rawId);
    const kind = req.kind || 'approval';
    const params = req.params || {};
    const isSubmitting = inFlightApprovals.has(rawId);
    const disAttr = isSubmitting ? ' disabled aria-disabled="true"' : '';
    const isOtherThread = req.threadId && currentThreadId && req.threadId !== currentThreadId;
    const threadBadge = isOtherThread
      ? `<button type="button" class="btn btn-ghost btn-xs" data-action="jump-thread" data-thread-id="${escapeHtml(req.threadId)}">切换到线程：${escapeHtml(threadTitleLookup(req.threadId))}</button>`
      : '';

    if (kind === 'user_input') {
      const questions = Array.isArray(params.questions) ? params.questions : [];
      const reqDraft = questionDrafts.get(rawId) || {};
      const qHtml = questions.map((q, qIdx) => {
        const rawQId = String(q.id || `q_${qIdx}`);
        const qId = escapeHtml(rawQId);
        const qEntry = reqDraft[rawQId];
        const selectedSet = qEntry instanceof Set ? qEntry : (qEntry?.selected instanceof Set ? qEntry.selected : new Set());
        const savedText = typeof qEntry?.text === 'string' ? qEntry.text : '';
        const isMulti = Boolean(q.isMultiSelect || q.multiSelect || q.is_multi_select);
        const header = q.header ? `<span class="pill-badge">${escapeHtml(q.header)}</span> ` : '';
        const multiBadge = isMulti ? '<span class="pill-badge">可多选</span> ' : '';
        const optsList = Array.isArray(q.options) ? q.options : [];
        const optHtml = optsList.length
          ? `<div class="question-opts-grid">${optsList.map((opt) => {
              const lbl = typeof opt === 'string' ? opt : (opt.label || opt.value || '');
              const desc = typeof opt === 'object' && opt.description ? opt.description : '';
              const isSel = selectedSet.has(lbl);
              return `<button type="button" class="question-opt-btn${isSel ? ' selected' : ''}" data-action="select-q-opt" data-req-id="${rid}" data-q-id="${qId}" data-opt-val="${escapeHtml(lbl)}" data-multi="${isMulti ? '1' : '0'}" aria-pressed="${isSel ? 'true' : 'false'}"${disAttr}><span class="question-opt-label">${escapeHtml(lbl)}</span>${desc ? `<span class="muted question-opt-desc">${escapeHtml(desc)}</span>` : ''}</button>`;
            }).join('')}</div>`
          : '';
        const showInput = !optsList.length || q.isOther !== false;
        const inputHtml = showInput
          ? `<input type="${q.isSecret ? 'password' : 'text'}" class="question-free-input" data-q-input="${rid}::${qId}" data-req-id="${rid}" data-q-id="${qId}" value="${escapeHtml(savedText)}" placeholder="${optsList.length ? '或输入自定义回答...' : '请输入回答...'}"${disAttr} />`
          : '';
        return `
          <div class="question-group" data-q-group="${qId}">
            <div class="question-prompt">${header}${multiBadge}${escapeHtml(q.question || '请确认选项')}</div>
            ${optHtml}
            ${inputHtml}
          </div>
        `;
      }).join('');

      return `
        <div class="approval-card is-question${isSubmitting ? ' is-submitting' : ''}" data-approval-id="${rid}" data-approval-kind="user_input">
          <div class="approval-card-head">
            <div class="approval-card-title">${ico('helpCircle', 'ico-sm')} <span>Codex 需要你的回答</span> <span class="approval-type-badge">交互提问</span></div>
            ${threadBadge}
          </div>
          ${qHtml}
          <div class="approval-actions">
            <button type="button" class="btn btn-primary btn-sm" data-action="submit-user-input" data-req-id="${rid}"${disAttr}>${ico('send', 'ico-xs')} ${isSubmitting ? '提交中...' : '提交回答'}</button>
            <button type="button" class="btn btn-sm approval-btn-deny" data-action="respond-approval" data-req-id="${rid}" data-decision="cancel"${disAttr}>${ico('close', 'ico-xs')} 取消</button>
          </div>
        </div>
      `;
    }

    if (kind === 'command_approval') {
      const cmdStr = Array.isArray(params.command)
        ? params.command.join(' ')
        : String(params.command || params.parsedCmd || req.summary || '');
      const highRisk = isHighRiskCommand(cmdStr);
      const cwd = params.cwd ? `<span>cwd: ${escapeHtml(params.cwd)}</span>` : '';
      const reason = params.reason ? `<div class="approval-reason">${escapeHtml(params.reason)}</div>` : '';
      return `
        <div class="approval-card${highRisk ? ' is-danger' : ''}${isSubmitting ? ' is-submitting' : ''}" data-approval-id="${rid}" data-approval-kind="command_approval">
          <div class="approval-card-head">
            <div class="approval-card-title">
              ${ico(highRisk ? 'shieldAlert' : 'terminal', 'ico-sm')}
              <span>请求执行终端命令</span>
              <span class="approval-type-badge">命令审批</span>
              ${highRisk ? `<span class="danger-pill-tag">${ico('alertTriangle', 'ico-xs')} 高危命令风险</span>` : ''}
            </div>
            ${threadBadge}
          </div>
          ${reason}
          <pre class="approval-cmd-pre">${escapeHtml(cmdStr || '(未提供命令详情)')}</pre>
          ${cwd ? `<div class="approval-meta-line">${cwd}</div>` : ''}
          <div class="approval-actions">
            <button type="button" class="btn btn-sm approval-btn-approve" data-action="respond-approval" data-req-id="${rid}" data-decision="accept"${disAttr}>${ico('check', 'ico-xs')} ${isSubmitting ? '提交中...' : '批准本次'}</button>
            <button type="button" class="btn btn-sm approval-btn-session" data-action="respond-approval" data-req-id="${rid}" data-decision="acceptForSession"${disAttr}>${ico('shieldCheck', 'ico-xs')} 本会话允许</button>
            <button type="button" class="btn btn-sm approval-btn-deny" data-action="respond-approval" data-req-id="${rid}" data-decision="decline"${disAttr}>${ico('close', 'ico-xs')} 拒绝</button>
          </div>
        </div>
      `;
    }

    if (kind === 'file_approval') {
      const reason = params.reason || req.summary || 'Codex 请求写入或修改工作区文件';
      const grantRoot = params.grantRoot ? `<span>范围: ${escapeHtml(params.grantRoot)}</span>` : '';
      const filePaths = [];
      if (Array.isArray(params.files)) {
        for (const f of params.files) {
          const p = typeof f === 'string' ? f : (f?.path || f?.filePath || '');
          if (p) filePaths.push(p);
        }
      }
      if (Array.isArray(params.changes)) {
        for (const c of params.changes) {
          const p = typeof c === 'string' ? c : (c?.path || c?.filePath || '');
          if (p && !filePaths.includes(p)) filePaths.push(p);
        }
      }
      if (params.filePath && !filePaths.includes(params.filePath)) filePaths.push(params.filePath);
      if (params.path && !filePaths.includes(params.path)) filePaths.push(params.path);

      let inlineDiff = String(params.diff || params.patch || '');
      if (!inlineDiff && Array.isArray(params.changes)) {
        const parts = params.changes
          .filter((c) => c && typeof c === 'object' && (c.diff || c.patch))
          .map((c) => {
            const d = String(c.diff || c.patch);
            return d.includes('+++') ? d : `--- a/${c.path || 'file'}\n+++ b/${c.path || 'file'}\n${d}`;
          });
        if (parts.length) inlineDiff = parts.join('\n');
      }

      const filesHtml = filePaths.length
        ? `<div class="approval-file-list">${filePaths.slice(0, 12).map((fp) => `<span class="att-chip">${ico('fileDiff', 'ico-xs')}<span class="codex-card-mono">${escapeHtml(fp)}</span></span>`).join('')}${filePaths.length > 12 ? `<span class="pill-badge">+${filePaths.length - 12} 文件</span>` : ''}</div>`
        : '';
      const diffPreviewHtml = inlineDiff
        ? `<pre class="codex-diff-pre approval-diff-preview">${renderDiffLinesHtml(inlineDiff, { maxLines: 120 })}</pre>`
        : '';

      return `
        <div class="approval-card${isSubmitting ? ' is-submitting' : ''}" data-approval-id="${rid}" data-approval-kind="file_approval">
          <div class="approval-card-head">
            <div class="approval-card-title">${ico('fileDiff', 'ico-sm')} <span>请求修改文件</span> <span class="approval-type-badge">文件写入审批</span></div>
            ${threadBadge}
          </div>
          <div class="approval-reason">${escapeHtml(reason)}</div>
          ${grantRoot ? `<div class="approval-meta-line">${grantRoot}</div>` : ''}
          ${filesHtml}
          ${diffPreviewHtml}
          <div class="approval-actions">
            <button type="button" class="btn btn-sm approval-btn-approve" data-action="respond-approval" data-req-id="${rid}" data-decision="accept"${disAttr}>${ico('check', 'ico-xs')} ${isSubmitting ? '提交中...' : '批准写入'}</button>
            <button type="button" class="btn btn-sm approval-btn-session" data-action="respond-approval" data-req-id="${rid}" data-decision="acceptForSession"${disAttr}>${ico('shieldCheck', 'ico-xs')} 本会话允许</button>
            <button type="button" class="btn btn-sm approval-btn-deny" data-action="respond-approval" data-req-id="${rid}" data-decision="decline"${disAttr}>${ico('close', 'ico-xs')} 拒绝</button>
          </div>
        </div>
      `;
    }

    if (kind === 'permissions_approval') {
      const perms = params.permissions ? JSON.stringify(params.permissions, null, 2) : '';
      return `
        <div class="approval-card is-danger${isSubmitting ? ' is-submitting' : ''}" data-approval-id="${rid}" data-approval-kind="permissions_approval">
          <div class="approval-card-head">
            <div class="approval-card-title">${ico('shieldAlert', 'ico-sm')} <span>请求扩展沙盒权限</span> <span class="danger-pill-tag">高权限请求</span></div>
            ${threadBadge}
          </div>
          <div class="approval-reason">${escapeHtml(params.reason || req.summary || 'Codex 请求额外的系统/网络/目录权限')}</div>
          ${perms ? `<pre class="approval-cmd-pre">${escapeHtml(perms)}</pre>` : ''}
          <div class="approval-actions">
            <button type="button" class="btn btn-sm approval-btn-approve" data-action="respond-approval" data-req-id="${rid}" data-decision="accept"${disAttr}>${ico('check', 'ico-xs')} ${isSubmitting ? '提交中...' : '仅本轮授权'}</button>
            <button type="button" class="btn btn-sm approval-btn-session" data-action="respond-approval" data-req-id="${rid}" data-decision="acceptForSession"${disAttr}>${ico('shieldCheck', 'ico-xs')} 本会话授权</button>
            <button type="button" class="btn btn-sm approval-btn-deny" data-action="respond-approval" data-req-id="${rid}" data-decision="decline"${disAttr}>${ico('close', 'ico-xs')} 拒绝</button>
          </div>
        </div>
      `;
    }

    // Generic / MCP elicitation approval
    return `
      <div class="approval-card${isSubmitting ? ' is-submitting' : ''}" data-approval-id="${rid}" data-approval-kind="${escapeHtml(kind)}">
        <div class="approval-card-head">
          <div class="approval-card-title">${ico('plug', 'ico-sm')} <span>工具确认请求</span> <span class="approval-type-badge">${escapeHtml(kind)}</span></div>
          ${threadBadge}
        </div>
        <div class="approval-reason">${escapeHtml(params.message || req.summary || '请确认是否允许继续执行')}</div>
        <div class="approval-actions">
          <button type="button" class="btn btn-sm approval-btn-approve" data-action="respond-approval" data-req-id="${rid}" data-decision="accept"${disAttr}>${ico('check', 'ico-xs')} ${isSubmitting ? '提交中...' : '同意'}</button>
          <button type="button" class="btn btn-sm approval-btn-deny" data-action="respond-approval" data-req-id="${rid}" data-decision="decline"${disAttr}>${ico('close', 'ico-xs')} 拒绝</button>
        </div>
      </div>
    `;
  }).join('');
}

// --- Live Plan Banner ---
export function renderPlanBannerHtml(planPayload, expanded) {
  const steps = Array.isArray(planPayload?.plan) ? planPayload.plan : [];
  if (!steps.length) return '';
  const doneCount = steps.filter((s) => s.status === 'completed' || s.status === 'done').length;
  const activeStep = steps.find((s) => s.status === 'inProgress' || s.status === 'in_progress')
    || steps.find((s) => s.status === 'pending')
    || steps[steps.length - 1];
  const currentLabel = activeStep ? (activeStep.step || activeStep.title || '') : '';
  const rowsHtml = expanded
    ? `<div class="steps-banner-list">${steps.map((s) => {
        const st = s.status === 'completed' || s.status === 'done'
          ? 'done'
          : (s.status === 'inProgress' || s.status === 'in_progress' ? 'in_progress' : 'pending');
        const mark = st === 'done'
          ? ico('check', 'ico-xs')
          : (st === 'in_progress' ? '<span class="pulse-dot"></span>' : '<span class="step-dot-idle"></span>');
        return `<div class="steps-banner-row ${st}"><span class="steps-row-mark">${mark}</span><span>${escapeHtml(s.step || s.title || '')}</span></div>`;
      }).join('')}</div>`
    : '';
  return `
    <button type="button" class="steps-banner-head" data-action="toggle-plan-banner" aria-expanded="${expanded ? 'true' : 'false'}">
      <span class="steps-banner-ico">${ico('listChecks', 'ico-sm')}</span>
      <span class="steps-banner-count">${doneCount}/${steps.length}</span>
      <span class="steps-banner-current">${escapeHtml(currentLabel || planPayload.explanation || '执行计划')}</span>
      <span class="steps-banner-chevron${expanded ? ' open' : ''}">${ico('chevronDown', 'ico-xs')}</span>
    </button>
    ${rowsHtml}
  `;
}

// --- Structured Turn & Item Renderer ---
function extractUserItemContent(item) {
  const parts = Array.isArray(item.content) ? item.content : [];
  const texts = [];
  const images = [];
  const files = [];
  for (const p of parts) {
    if (!p || typeof p !== 'object') continue;
    if (p.type === 'text' && p.text) texts.push(p.text);
    else if (p.type === 'localImage' && p.path) images.push(p.path);
    else if (p.type === 'image' && p.url) images.push(p.url);
    else if (p.type === 'mention' && (p.path || p.name)) files.push(p.path || p.name);
  }
  if (!texts.length && item.text) texts.push(item.text);
  return { text: texts.join('\n').trim(), images, files };
}

function renderTimeChipHtml(timeInfo) {
  if (!timeInfo) return '';
  return `<button type="button" class="msg-time-chip" data-action="toggle-msg-time" data-short-time="${escapeHtml(timeInfo.short)}" data-full-time="${escapeHtml(timeInfo.full)}" title="${escapeHtml(timeInfo.full)}">${ico('clock', 'ico-xs')}<span>${escapeHtml(timeInfo.short)}</span></button>`;
}

function isProcessItemType(type) {
  return type !== 'userMessage' && type !== 'agentMessage';
}

function isProcessItemRunning(item) {
  return item?.status === 'inProgress' || item?.status === 'running';
}

function isProcessItemErrored(item) {
  if (!item) return false;
  if (item.status === 'failed' || item.status === 'error') return true;
  if (item.error) return true;
  const exitCode = item.exitCode ?? item.raw?.exitCode;
  if (item.type === 'commandExecution' && exitCode !== undefined && exitCode !== null && Number(exitCode) !== 0) {
    return true;
  }
  return false;
}

function sanitizeImageSrc(rawSrc) {
  const src = String(rawSrc || '').trim();
  if (!src) return '';
  if (/^https?:\/\//i.test(src) || /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,/i.test(src) || src.startsWith('api/')) {
    return src;
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(src)) {
    return '';
  }
  return `api/workspace/file?raw=1&path=${encodeURIComponent(src)}`;
}

export function renderSingleCodexItem(item, collapseAll, expandedMap, timeInfo = null, opts = {}) {
  if (!item || typeof item !== 'object') return '';
  const type = item.type || 'unknown';
  const fallbackId = opts.fallbackId || `${type}_0`;
  const itemId = String(item.id || fallbackId);
  const expandedDiffs = opts.expandedDiffs instanceof Set ? opts.expandedDiffs : new Set();
  const isRunning = isProcessItemRunning(item);
  const timeChipHtml = renderTimeChipHtml(timeInfo);

  // User message
  if (type === 'userMessage') {
    const { text, images, files } = extractUserItemContent(item);
    const safeImgs = images.map(sanitizeImageSrc).filter(Boolean);
    const imgHtml = safeImgs.length
      ? `<div class="msg-attachments">${safeImgs.map((url) => `<img class="msg-thumb" src="${escapeHtml(url)}" alt="附件图片" data-action="lightbox" data-src="${escapeHtml(url)}" />`).join('')}</div>`
      : '';
    const fileHtml = files.length
      ? `<div class="msg-attachments">${files.map((f) => `<span class="att-chip">${ico('fileText', 'ico-xs')}<span>${escapeHtml(f.split('/').pop() || f)}</span></span>`).join('')}</div>`
      : '';
    return `
      <div class="msg-user-wrap${item._optimistic ? ' msg-optimistic' : ''}" data-item-id="${escapeHtml(itemId)}">
        <div class="msg-bubble msg-user">
          ${imgHtml}
          ${fileHtml}
          <div class="msg-user-text">${escapeHtml(text)}</div>
        </div>
        <div class="msg-actions msg-actions-user">
          ${item._optimistic ? '<span class="msg-sending-tag">发送中...</span>' : timeChipHtml}
          <button type="button" class="msg-act-btn" data-action="copy-text" ${copyAttr(text)} title="复制消息">${ico('copy', 'ico-xs')}</button>
          <button type="button" class="msg-act-btn" data-action="quote-text" ${copyAttr(text)} title="引用到输入框">${ico('quote', 'ico-xs')}</button>
        </div>
      </div>
    `;
  }

  // Agent Markdown message
  if (type === 'agentMessage') {
    const text = String(item.text || '');
    if (!text.trim() && !isRunning) return '';
    const hasActions = (!isRunning && text.trim()) || Boolean(timeChipHtml);
    return `
      <div class="msg-assistant-wrap" data-item-id="${escapeHtml(itemId)}">
        <div class="msg-bubble msg-assistant md-body">
          ${text.trim() ? renderMarkdown(text) : '<span class="muted">正在生成回复...</span>'}
          ${isRunning ? '<span class="stream-cursor" aria-hidden="true"></span>' : ''}
        </div>
        ${hasActions ? `
          <div class="msg-actions">
            ${!isRunning && text.trim() ? `
              <button type="button" class="msg-act-btn" data-action="copy-text" ${copyAttr(text)} title="复制回复">${ico('copy', 'ico-xs')}<span>复制</span></button>
              <button type="button" class="msg-act-btn" data-action="quote-text" ${copyAttr(text.slice(0, 600))} title="引用">${ico('quote', 'ico-xs')}</button>
            ` : ''}
            ${timeChipHtml}
          </div>
        ` : ''}
      </div>
    `;
  }

  // Collapsible Reasoning summary
  if (type === 'reasoning') {
    const summary = extractTextLines(item.reasoningSummary || item.summary);
    const detail = extractTextLines(item.reasoningText || item.content);
    const bodyText = (summary || detail || '').trim();
    if (!bodyText && !isRunning) return '';
    const isExpanded = expandedMap.has(itemId) ? expandedMap.get(itemId) : (!collapseAll && isRunning);
    const preview = stripInlineMarkdown(bodyText).slice(0, 72);
    return `
      <div class="codex-card codex-reasoning-card${isExpanded ? '' : ' is-collapsed'}" data-item-id="${escapeHtml(itemId)}">
        <button type="button" class="codex-card-head" data-action="toggle-codex-card" data-card-id="${escapeHtml(itemId)}">
          <span class="codex-card-chevron">${ico('chevronRight', 'ico-xs')}</span>
          ${ico('brain', 'ico-sm')}
          <span class="codex-card-title">${isRunning ? '正在深度思考...' : escapeHtml(preview || '推理摘要')}</span>
          <span class="pill-badge">${isRunning ? '思考中' : '推理'}</span>
        </button>
        <div class="codex-card-body">
          <div class="codex-reasoning-body">${escapeHtml(bodyText || '思考中...')}</div>
        </div>
      </div>
    `;
  }

  // Collapsible Command Execution terminal card
  if (type === 'commandExecution') {
    const cmd = String(item.command || item.raw?.command || '(命令执行)');
    const cwd = String(item.cwd || item.raw?.cwd || '');
    const output = resolveCommandOutput(item);
    const exitCode = item.exitCode ?? item.raw?.exitCode;
    const durMs = item.durationMs ?? item.raw?.durationMs;
    const hasNonZeroExit = exitCode !== undefined && exitCode !== null && Number(exitCode) !== 0;
    const isExpanded = expandedMap.has(itemId) ? expandedMap.get(itemId) : (!collapseAll && (isRunning || hasNonZeroExit));
    const statusBadge = isRunning
      ? '<span class="codex-exit-pill running">运行中</span>'
      : (exitCode === 0 || exitCode === undefined || exitCode === null
          ? `<span class="codex-exit-pill ok">exit ${escapeHtml(String(exitCode ?? 0))}</span>`
          : `<span class="codex-exit-pill fail">exit ${escapeHtml(String(exitCode))}</span>`);
    const durStr = Number.isFinite(durMs) ? `${(durMs / 1000).toFixed(1)}s` : '';
    const trunc = truncateTerminalOutput(output);
    return `
      <div class="codex-card codex-cmd-card${isExpanded ? '' : ' is-collapsed'}" data-item-id="${escapeHtml(itemId)}">
        <button type="button" class="codex-card-head" data-action="toggle-codex-card" data-card-id="${escapeHtml(itemId)}">
          <span class="codex-card-chevron">${ico('chevronRight', 'ico-xs')}</span>
          ${ico('terminal', 'ico-sm')}
          <span class="codex-card-title codex-card-mono">${escapeHtml(cmd)}</span>
          ${statusBadge}
        </button>
        <div class="codex-card-body" style="padding:0;">
          <div class="codex-cmd-meta">
            <span>${cwd ? `cwd: ${escapeHtml(cwd)}` : 'shell'}${durStr ? ` · ${durStr}` : ''}${trunc.truncated ? ` <span class="pill-badge">已截断较早输出 (${trunc.totalLines} 行)</span>` : ''}</span>
            <button type="button" class="btn btn-ghost btn-xs" data-action="copy-text" ${copyAttr(output || cmd)}>${ico('copy', 'ico-xs')} ${trunc.truncated ? '复制完整输出' : '复制'}</button>
          </div>
          <pre class="codex-cmd-terminal">${escapeHtml(trunc.display || (isRunning ? '正在等待命令输出...' : '(无标准输出)'))}</pre>
        </div>
      </div>
    `;
  }

  // Live Diff / File Patch card
  if (type === 'fileChange') {
    const changes = Array.isArray(item.changes) ? item.changes : (Array.isArray(item.raw?.changes) ? item.raw.changes : []);
    const hasInlineChangeDiff = changes.some((c) => c && typeof c === 'object' && Boolean(c.diff));
    const streamedPatch = String(item.patch || item.fileOutput || '');
    const patchText = changes.length && (hasInlineChangeDiff || !streamedPatch)
      ? changes.map((c) => {
          const header = `--- a/${c.path || 'file'}\n+++ b/${c.path || 'file'}`;
          return c.diff ? (c.diff.includes('+++') ? c.diff : `${header}\n${c.diff}`) : header;
        }).join('\n')
      : streamedPatch;
    const stats = parseDiffStats(patchText);
    const titleLabel = changes.length === 1
      ? (changes[0].path || '文件修改')
      : (changes.length > 1 ? `修改 ${changes.length} 个文件` : '文件补丁变更');
    const isExpanded = expandedMap.has(itemId) ? expandedMap.get(itemId) : (!collapseAll && (isRunning || stats.lineCount <= 40));
    const diffKey = `diff_${itemId}`;
    const isDiffExpanded = expandedDiffs.has(diffKey);
    return `
      <div class="codex-card codex-diff-card${isExpanded ? '' : ' is-collapsed'}" data-item-id="${escapeHtml(itemId)}">
        <button type="button" class="codex-card-head" data-action="toggle-codex-card" data-card-id="${escapeHtml(itemId)}">
          <span class="codex-card-chevron">${ico('chevronRight', 'ico-xs')}</span>
          ${ico('fileDiff', 'ico-sm')}
          <span class="codex-card-title codex-card-mono">${escapeHtml(titleLabel)}</span>
          <span class="codex-diff-stats"><span class="diff-stat-add">+${stats.added}</span><span class="diff-stat-del">-${stats.removed}</span></span>
        </button>
        <div class="codex-card-body" style="padding:0;">
          ${patchText
            ? `
              <div class="codex-cmd-meta diff-toolbar">
                <span>${stats.lineCount} 行变更</span>
                <div style="display:flex;gap:4px;">
                  <button type="button" class="btn btn-ghost btn-xs" data-action="toggle-diff-wrap" aria-pressed="false">自动换行</button>
                  <button type="button" class="btn btn-ghost btn-xs" data-action="copy-text" ${copyAttr(patchText)}>${ico('copy', 'ico-xs')} 复制</button>
                </div>
              </div>
              <pre class="codex-diff-pre">${renderDiffLinesHtml(patchText, { expanded: isDiffExpanded, diffKey })}</pre>
            `
            : `<div class="codex-card-body">${escapeHtml(item.status || '已应用文件变更')}</div>`}
        </div>
      </div>
    `;
  }

  // Inline Plan Item
  if (type === 'plan') {
    const text = String(item.text || '');
    if (!text.trim()) return '';
    const isExpanded = expandedMap.has(itemId) ? expandedMap.get(itemId) : !collapseAll;
    return `
      <div class="codex-card codex-plan-card${isExpanded ? '' : ' is-collapsed'}" data-item-id="${escapeHtml(itemId)}">
        <button type="button" class="codex-card-head" data-action="toggle-codex-card" data-card-id="${escapeHtml(itemId)}">
          <span class="codex-card-chevron">${ico('chevronRight', 'ico-xs')}</span>
          ${ico('listChecks', 'ico-sm')}
          <span class="codex-card-title">执行方案 (Plan)</span>
          <span class="pill-badge">${isRunning ? '规划中' : '计划'}</span>
        </button>
        <div class="codex-card-body md-body">${renderMarkdown(text)}</div>
      </div>
    `;
  }

  // MCP Tool Call / Web Search / Context Compaction / Review Mode
  if (type === 'mcpToolCall' || type === 'webSearch' || type === 'contextCompaction' || type === 'enteredReviewMode' || type === 'exitedReviewMode') {
    const titleMap = {
      mcpToolCall: `MCP: ${item.server ? `${item.server} / ` : ''}${item.tool || '工具调用'}`,
      webSearch: `联网检索: ${item.query || ''}`,
      contextCompaction: '已压缩线程上下文 (Compact)',
      enteredReviewMode: `进入代码审查模式${item.review ? `: ${item.review}` : ''}`,
      exitedReviewMode: '退出代码审查模式',
    };
    const detail = item.result ? JSON.stringify(item.result, null, 2)
      : (item.error ? JSON.stringify(item.error, null, 2)
      : (item.arguments ? JSON.stringify(item.arguments, null, 2) : ''));
    const isExpanded = expandedMap.has(itemId) ? expandedMap.get(itemId) : (!collapseAll && (isRunning || isProcessItemErrored(item)));
    const iconName = type === 'webSearch' ? 'globe' : (type === 'contextCompaction' ? 'minimize2' : 'plug');
    return `
      <div class="codex-card codex-tool-card${isExpanded ? '' : ' is-collapsed'}" data-item-id="${escapeHtml(itemId)}">
        <button type="button" class="codex-card-head" data-action="toggle-codex-card" data-card-id="${escapeHtml(itemId)}">
          <span class="codex-card-chevron">${ico('chevronRight', 'ico-xs')}</span>
          ${ico(iconName, 'ico-sm')}
          <span class="codex-card-title">${escapeHtml(titleMap[type] || type)}</span>
          <span class="pill-badge">${isRunning ? '执行中' : escapeHtml(String(item.status || '完成'))}</span>
        </button>
        ${detail ? `<div class="codex-card-body" style="padding:0;"><pre class="codex-cmd-terminal">${escapeHtml(detail.slice(0, 4000))}</pre></div>` : ''}
      </div>
    `;
  }

  // Image Generation card (lightweight; never injects multi-MB raw base64 unless compact)
  if (type === 'imageGeneration') {
    const promptText = String(item.revisedPrompt || item.prompt || '').trim();
    const rawUrl = typeof item.url === 'string' && /^https?:\/\//i.test(item.url) ? item.url
      : (typeof item.savedPath === 'string' && item.savedPath ? `api/workspace/file?raw=1&path=${encodeURIComponent(item.savedPath)}` : '');
    const isExpanded = expandedMap.has(itemId) ? expandedMap.get(itemId) : (!collapseAll && Boolean(rawUrl));
    const sizeHint = item._omittedLargeBase64 && item._originalBytes
      ? `已省略约 ${(item._originalBytes / 1048576).toFixed(1)} MB 内联图像数据以保障移动端流畅`
      : '';
    return `
      <div class="codex-card codex-tool-card${isExpanded ? '' : ' is-collapsed'}" data-item-id="${escapeHtml(itemId)}">
        <button type="button" class="codex-card-head" data-action="toggle-codex-card" data-card-id="${escapeHtml(itemId)}">
          <span class="codex-card-chevron">${ico('chevronRight', 'ico-xs')}</span>
          ${ico('image', 'ico-sm')}
          <span class="codex-card-title">图像生成${promptText ? `: ${escapeHtml(promptText.slice(0, 64))}` : ''}</span>
          <span class="pill-badge">${isRunning ? '生成中' : escapeHtml(String(item.status || '完成'))}</span>
        </button>
        <div class="codex-card-body">
          ${rawUrl ? `<img class="msg-img-thumb" src="${escapeHtml(rawUrl)}" alt="生成图像" loading="lazy" data-action="lightbox" data-src="${escapeHtml(rawUrl)}" />` : ''}
          ${promptText ? `<div style="font-size:12.5px;color:var(--text-muted);line-height:1.5;margin-top:6px;">${escapeHtml(promptText)}</div>` : ''}
          ${sizeHint ? `<div style="font-size:12px;color:var(--text-muted);margin-top:4px;">${escapeHtml(sizeHint)}</div>` : ''}
        </div>
      </div>
    `;
  }

  return '';
}

function renderProcessStepGroup(groupItems, groupId, collapseAll, expandedMap, renderEntryHtml) {
  if (!groupItems.length) return '';
  let cmdCount = 0;
  let diffCount = 0;
  let toolCount = 0;
  let reasonCount = 0;
  let runningCount = 0;
  let errorCount = 0;

  for (const entry of groupItems) {
    const it = entry.item;
    if (it.type === 'commandExecution') cmdCount += 1;
    else if (it.type === 'fileChange') diffCount += 1;
    else if (it.type === 'reasoning') reasonCount += 1;
    else if (it.type === 'mcpToolCall' || it.type === 'webSearch' || it.type === 'imageGeneration') toolCount += 1;
    if (isProcessItemRunning(it)) runningCount += 1;
    if (isProcessItemErrored(it)) errorCount += 1;
  }

  const detailParts = [];
  if (cmdCount > 0) detailParts.push(`${cmdCount} 条命令`);
  if (diffCount > 0) detailParts.push(`${diffCount} 处 Diff`);
  if (toolCount > 0) detailParts.push(`${toolCount} 次工具`);
  if (reasonCount > 0 && detailParts.length === 0) detailParts.push(`${reasonCount} 段推理`);

  const titlePrefix = runningCount > 0
    ? `正在执行步骤 (${groupItems.length})`
    : `已执行 ${groupItems.length} 个步骤`;
  const summaryText = detailParts.length
    ? `${titlePrefix} · 含 ${detailParts.join(' / ')}`
    : titlePrefix;

  const shouldAutoExpand = runningCount > 0 || errorCount > 0;
  const isExpanded = expandedMap.has(groupId)
    ? expandedMap.get(groupId)
    : (!collapseAll && shouldAutoExpand);

  // Defer rendering collapsed mega-groups (>20 steps) until clicked so mobile Safari never OOMs on huge threads
  const lazyDefer = !isExpanded && groupItems.length > 20;
  const bodyHtml = lazyDefer
    ? ''
    : groupItems
        .map((entry) => (typeof entry.html === 'string' ? entry.html : (renderEntryHtml ? renderEntryHtml(entry) : '')))
        .filter(Boolean)
        .join('');
  if (!lazyDefer && !bodyHtml) return '';

  const badgeHtml = runningCount > 0
    ? '<span class="codex-exit-pill running">运行中</span>'
    : (errorCount > 0
        ? `<span class="codex-exit-pill fail">${errorCount} 项异常</span>`
        : '<span class="codex-exit-pill ok">已完成</span>');

  const leadIcon = runningCount > 0
    ? '<span class="pulse-dot"></span>'
    : (errorCount > 0 ? ico('alertTriangle', 'ico-sm') : ico('layers', 'ico-sm'));

  return `
    <div class="codex-step-group${isExpanded ? '' : ' is-collapsed'}${runningCount > 0 ? ' is-running' : ''}${errorCount > 0 ? ' has-error' : ''}" data-group-id="${escapeHtml(groupId)}"${lazyDefer ? ' data-lazy-steps="1"' : ''}>
      <button type="button" class="codex-step-group-head" data-action="toggle-step-group" data-group-id="${escapeHtml(groupId)}" aria-expanded="${isExpanded ? 'true' : 'false'}">
        <span class="codex-card-chevron">${ico('chevronRight', 'ico-xs')}</span>
        ${leadIcon}
        <span class="codex-step-group-title">${escapeHtml(summaryText)}</span>
        ${badgeHtml}
      </button>
      <div class="codex-step-group-body">
        ${bodyHtml}
      </div>
    </div>
  `;
}

function renderSubThreadsBarHtml(threadDetail, threadTitleLookup) {
  const parentId = threadDetail?.parentThreadId || '';
  const children = Array.isArray(threadDetail?.childThreads) ? threadDetail.childThreads : [];
  if (!parentId && !children.length) return '';

  const parentTitle = threadDetail?.parentThread?.title
    || (threadTitleLookup ? threadTitleLookup(parentId) : '')
    || parentId.slice(0, 8);
  const parentHtml = parentId
    ? `
      <button type="button" class="subthread-chip is-parent" data-action="jump-thread" data-thread-id="${escapeHtml(parentId)}" title="返回父线程：${escapeHtml(parentTitle)}">
        ${ico('arrowLeft', 'ico-xs')}
        <span>父线程：${escapeHtml(parentTitle)}</span>
      </button>
    `
    : '';

  const childrenHtml = children.length
    ? `
      <div class="subthreads-group">
        <span class="subthreads-label">${ico('gitBranch', 'ico-xs')}<span>派生子线程 (${children.length})</span></span>
        <div class="subthreads-chips">
          ${children.map((c) => {
            const cid = c.id || c.threadId || '';
            if (!cid) return '';
            const cTitle = c.title || c.agentNickname || (threadTitleLookup ? threadTitleLookup(cid) : '') || `子线程 ${cid.slice(0, 8)}`;
            const isRun = c.status === 'active' || c.status === 'running';
            return `
              <button type="button" class="subthread-chip${isRun ? ' is-running' : ''}" data-action="jump-thread" data-thread-id="${escapeHtml(cid)}" title="${escapeHtml(cTitle)}">
                <span class="dot${isRun ? ' running' : ''}"></span>
                <span class="subthread-chip-title">${escapeHtml(cTitle)}</span>
                ${c.agentRole ? `<span class="pill-badge">${escapeHtml(c.agentRole)}</span>` : ''}
                ${ico('chevronRight', 'ico-xs')}
              </button>
            `;
          }).join('')}
        </div>
      </div>
    `
    : '';

  return `<div class="codex-subthreads-bar">${parentHtml}${childrenHtml}</div>`;
}

function resolveItemTimestamp(item, turn) {
  const itemTs = item?.completedAt || item?.createdAt || item?.timestamp || item?.startedAt || item?.ts || null;
  if (itemTs) return itemTs;
  if (!turn) return null;
  if (item?.type === 'userMessage') {
    return turn.startedAt || turn.createdAt || turn.timestamp || turn.ts || turn.completedAt || null;
  }
  return turn.completedAt || turn.updatedAt || turn.startedAt || turn.createdAt || turn.timestamp || turn.ts || null;
}

export function renderThreadTimelineHtml(threadDetail, streamingItemsMap, opts = {}) {
  const {
    collapseAll = false,
    expandedMap = new Map(),
    expandedDiffs = new Set(),
    threadTitleLookup = null,
    visibleTurnLimit = 24,
    activeTurnId = '',
    optimisticUserTurn = null,
    pagination = null,
    loadingEarlierTurns = false,
  } = opts;
  const turns = Array.isArray(threadDetail?.turns) ? threadDetail.turns : [];
  const renderedIds = new Set();
  const blocks = [];
  let lastDayKey = '';

  const subBarHtml = renderSubThreadsBarHtml(threadDetail, threadTitleLookup);
  if (subBarHtml) blocks.push(subBarHtml);

  const startIdx = visibleTurnLimit > 0 && turns.length > visibleTurnLimit
    ? turns.length - visibleTurnLimit
    : 0;
  if (startIdx > 0) {
    blocks.push(`
      <div class="chat-load-earlier-wrap">
        <button type="button" class="btn btn-ghost btn-sm chat-load-earlier-btn" data-action="expand-earlier-turns">
          ${ico('history', 'ico-xs')}<span>展开更早 ${startIdx} 轮</span>
        </button>
      </div>
    `);
  } else if (pagination?.hasMore) {
    blocks.push(`
      <div class="chat-load-earlier-wrap">
        <button type="button" class="btn btn-ghost btn-sm chat-load-earlier-btn" data-action="load-earlier-turns"${loadingEarlierTurns ? ' disabled aria-busy="true"' : ''}>
          ${ico('history', 'ico-xs')}<span>${loadingEarlierTurns ? '正在加载更早轮次...' : '加载更早轮次'}</span>
        </button>
      </div>
    `);
  }

  const buildGroupedTurnParts = (rawList, turnObj, turnKey) => {
    const out = [];
    let pendingGroup = [];
    let groupIdx = 0;

    const renderProcessEntry = (entry) => renderSingleCodexItem(entry.item, collapseAll, expandedMap, null, {
      fallbackId: `${turnKey}_${entry.type}_${entry.itemIdx}`,
      expandedDiffs,
    });

    const flushGroup = () => {
      if (!pendingGroup.length) return;
      const gid = `grp_${turnKey}_${groupIdx++}`;
      const grpHtml = renderProcessStepGroup(pendingGroup, gid, collapseAll, expandedMap, renderProcessEntry);
      if (grpHtml) out.push(grpHtml);
      pendingGroup = [];
    };

    for (let itemIdx = 0; itemIdx < rawList.length; itemIdx++) {
      const item = rawList[itemIdx];
      const type = item?.type || 'unknown';
      const isMsg = !isProcessItemType(type);
      if (isMsg) {
        const rawTs = resolveItemTimestamp(item, turnObj);
        const tInfo = rawTs ? formatMsgTime(rawTs) : null;
        const html = renderSingleCodexItem(item, collapseAll, expandedMap, tInfo, {
          fallbackId: `${turnKey}_${type}_${itemIdx}`,
          expandedDiffs,
        });
        if (!html) continue;
        flushGroup();
        if (tInfo && tInfo.dayKey !== lastDayKey) {
          lastDayKey = tInfo.dayKey;
          out.push(`<div class="chat-date-divider"><span>${escapeHtml(tInfo.dayLabel)}</span></div>`);
        }
        out.push(html);
      } else {
        // Keep only renderable process types in pendingGroup
        if (
          type === 'reasoning' || type === 'commandExecution' || type === 'fileChange' || type === 'plan'
          || type === 'mcpToolCall' || type === 'webSearch' || type === 'contextCompaction'
          || type === 'enteredReviewMode' || type === 'exitedReviewMode' || type === 'imageGeneration'
        ) {
          pendingGroup.push({ item, type, itemIdx });
        }
      }
    }
    flushGroup();
    return out;
  };

  for (let tIdx = startIdx; tIdx < turns.length; tIdx++) {
    const turn = turns[tIdx];
    const items = Array.isArray(turn.items) ? turn.items : [];
    const normalizedItems = [];
    let hasRunningItem = false;
    for (const rawItem of items) {
      if (rawItem.id) renderedIds.add(rawItem.id);
      const liveOverride = rawItem.id && streamingItemsMap?.[rawItem.id]
        ? { ...rawItem, ...streamingItemsMap[rawItem.id], raw: rawItem }
        : rawItem;
      if (isProcessItemRunning(liveOverride)) hasRunningItem = true;
      normalizedItems.push(liveOverride);
    }

    const turnKey = String(turn.id || `t${tIdx}`);
    const turnHtmlParts = buildGroupedTurnParts(normalizedItems, turn, turnKey);

    if (turn.error?.message) {
      turnHtmlParts.push(`
        <div class="md-alert md-alert-caution">
          <div class="md-alert-head">${ico('alertTriangle', 'ico-sm')}<span>执行错误</span></div>
          <div class="md-alert-body">${escapeHtml(turn.error.message)}</div>
        </div>
      `);
    }

    const turnIsRunning = Boolean(
      (activeTurnId && turn.id && turn.id === activeTurnId)
      || turn.status === 'inProgress'
      || turn.status === 'running'
      || hasRunningItem,
    );
    if (turnHtmlParts.length) {
      const turnActionsHtml = turn.id && !turnIsRunning
        ? `
          <div class="turn-block-actions">
            <button type="button" class="turn-act-btn" data-action="turn-fork" data-turn-id="${escapeHtml(turn.id)}" title="从此轮状态分叉出独立新线程">${ico('gitBranch', 'ico-xs')}<span>从此轮分叉</span></button>
            <button type="button" class="turn-act-btn is-danger" data-action="turn-revert" data-turn-id="${escapeHtml(turn.id)}" title="回滚线程状态至此轮之前">${ico('rotateCcw', 'ico-xs')}<span>回滚至此轮前</span></button>
          </div>
        `
        : '';
      blocks.push(`<div class="codex-turn-block${turnIsRunning ? ' is-streaming' : ''}" data-turn-id="${escapeHtml(turn.id || '')}">${turnHtmlParts.join('')}${turnActionsHtml}</div>`);
    }
  }

  // Append active streaming items that are not yet materialized in threadDetail.turns
  if (streamingItemsMap && typeof streamingItemsMap === 'object') {
    const extraItems = [];
    for (const [id, stItem] of Object.entries(streamingItemsMap)) {
      if (renderedIds.has(id)) continue;
      extraItems.push({ ...(stItem.raw || {}), ...stItem });
    }
    const extraParts = buildGroupedTurnParts(extraItems, { startedAt: Date.now() }, 'stream');
    if (extraParts.length) {
      blocks.push(`<div class="codex-turn-block is-streaming">${extraParts.join('')}</div>`);
    }
  }

  if (optimisticUserTurn && optimisticUserTurn.threadId === threadDetail?.id) {
    const optContent = [];
    if (optimisticUserTurn.text) optContent.push({ type: 'text', text: optimisticUserTurn.text });
    for (const att of optimisticUserTurn.attachments || []) {
      if (att?.kind === 'image' && (att.previewUrl || att.path)) {
        optContent.push({ type: 'image', url: att.previewUrl || att.path });
      } else if (att?.name || att?.path) {
        optContent.push({ type: 'mention', name: att.name || att.path, path: att.path || att.name });
      }
    }
    const optHtml = renderSingleCodexItem(
      {
        id: 'optimistic_user_msg',
        type: 'userMessage',
        content: optContent,
        text: optimisticUserTurn.text || '',
        _optimistic: true,
      },
      collapseAll,
      expandedMap,
      null,
      { fallbackId: 'optimistic_user_msg', expandedDiffs },
    );
    if (optHtml) {
      blocks.push(`<div class="codex-turn-block is-streaming">${optHtml}</div>`);
    }
  }

  return blocks.join('');
}

// --- Real-Time Read-Only Git Changes Section ---
export function renderGitChangesSectionHtml({ gitStatus, gitLoading = false, gitError = '', expandedFiles = new Set(), fileDiffCache = new Map(), expandedDiffs = new Set(), cwd = '' } = {}) {
  const statusBadge = (st) => {
    const code = String(st || 'M').trim().toUpperCase();
    const cls = code === '?' ? 'Q' : (['M', 'A', 'D', 'R'].includes(code) ? code : 'M');
    return `<span class="git-st-badge git-st-${cls}">${escapeHtml(code)}</span>`;
  };

  let bodyHtml = '';
  if (!cwd) {
    bodyHtml = '<div class="empty-hint">选择工作区或线程后可查看实时 Git 变更</div>';
  } else if (gitLoading && !gitStatus) {
    bodyHtml = '<div class="empty-hint">正在检测工作区 Git 状态...</div>';
  } else if (gitError && !gitStatus) {
    bodyHtml = `<div class="empty-hint" style="color:var(--danger);">${escapeHtml(gitError)}</div>`;
  } else if (gitStatus && !gitStatus.isGitRepo) {
    bodyHtml = '<div class="empty-hint">当前工作区不是 Git 仓库（只读检测）</div>';
  } else if (gitStatus) {
    const files = Array.isArray(gitStatus.files) ? gitStatus.files : [];
    const aheadBehind = [];
    if (gitStatus.ahead > 0) aheadBehind.push(`领先 ${gitStatus.ahead}`);
    if (gitStatus.behind > 0) aheadBehind.push(`落后 ${gitStatus.behind}`);
    const branchBar = `
      <div class="git-meta-bar">
        <span class="pill-badge desktop">${ico('gitBranch', 'ico-xs')}<span>${escapeHtml(gitStatus.branch || 'HEAD')}</span></span>
        ${aheadBehind.length ? `<span class="pill-badge">${escapeHtml(aheadBehind.join(' / '))}</span>` : ''}
        <span class="pill-badge ${gitStatus.clean ? 'live' : 'confirm'}">${gitStatus.clean ? '工作区干净' : `${files.length} 个未提交变更`}</span>
        ${!gitStatus.clean ? `<span class="codex-diff-stats" style="margin-left:auto;"><span class="diff-stat-add">+${Number(gitStatus.totalAdded || 0)}</span><span class="diff-stat-del">-${Number(gitStatus.totalRemoved || 0)}</span></span>` : ''}
      </div>
    `;

    if (gitStatus.clean || !files.length) {
      bodyHtml = `${branchBar}<div class="empty-hint" style="margin-top:8px;">当前无未提交的代码修改</div>`;
    } else {
      const actionsBar = `
        <div class="git-actions-bar">
          <button type="button" class="btn btn-primary btn-xs" data-action="git-review-ai">${ico('sparkles', 'ico-xs')}<span>让 AI 审查当前变更</span></button>
          <button type="button" class="btn btn-ghost btn-xs" data-action="git-copy-diff">${ico('copy', 'ico-xs')}<span>复制 Diff</span></button>
        </div>
      `;
      const fileRows = files.map((f) => {
        const fp = String(f.path || '');
        const isOpen = expandedFiles.has(fp);
        const cached = fileDiffCache.get(fp);
        const diffKey = `git_diff_${fp}`;
        const diffBody = isOpen
          ? (cached === 'loading'
              ? '<div class="empty-hint" style="padding:10px 12px;">正在读取文件 Diff...</div>'
              : (cached && cached.diff
                  ? `
                    <div class="git-file-diff-toolbar">
                      <span class="git-file-diff-note">${cached.truncated ? '已截断显示（前 120KB）' : '只读统一 Diff'}</span>
                      <div style="display:flex;gap:4px;">
                        <button type="button" class="btn btn-ghost btn-xs" data-action="toggle-diff-wrap" aria-pressed="false">自动换行</button>
                        <button type="button" class="btn btn-ghost btn-xs" data-action="copy-text" ${copyAttr(cached.diff)}>${ico('copy', 'ico-xs')} 复制</button>
                        <button type="button" class="btn btn-ghost btn-xs" data-action="git-diff-modal" data-file="${escapeHtml(fp)}">${ico('external', 'ico-xs')} 放大</button>
                      </div>
                    </div>
                    <pre class="codex-diff-pre">${renderDiffLinesHtml(cached.diff, { expanded: expandedDiffs.has(diffKey), diffKey })}</pre>
                  `
                  : '<div class="empty-hint" style="padding:10px 12px;">暂无可展示的文本差异（可能是二进制或空变更）</div>'))
          : '';
        return `
          <div class="git-file-item${isOpen ? ' is-open' : ''}">
            <button type="button" class="git-file-row" data-action="git-toggle-file" data-file="${escapeHtml(fp)}" aria-expanded="${isOpen ? 'true' : 'false'}">
              <span class="codex-card-chevron">${ico('chevronRight', 'ico-xs')}</span>
              ${statusBadge(f.status)}
              <span class="git-file-path" title="${escapeHtml(fp)}">${escapeHtml(fp)}</span>
              <span class="codex-diff-stats">
                ${f.added > 0 ? `<span class="diff-stat-add">+${f.added}</span>` : ''}
                ${f.removed > 0 ? `<span class="diff-stat-del">-${f.removed}</span>` : ''}
              </span>
            </button>
            ${isOpen ? `<div class="git-file-diff-body">${diffBody}</div>` : ''}
          </div>
        `;
      }).join('');
      bodyHtml = `${branchBar}${actionsBar}<div class="git-file-list">${fileRows}</div>`;
    }
  } else {
    bodyHtml = '<div class="empty-hint">点击刷新查看工作区实时 Git 变更</div>';
  }

  return `
    <div class="inspector-section git-changes-section">
      <div class="inspector-section-head">
        <span class="inspector-section-title">${ico('fileDiff', 'ico-sm')} 实时 Git 变更（只读）</span>
        <button type="button" class="btn btn-ghost btn-xs" data-action="refresh-git" title="刷新 Git 状态">${ico('refresh', 'ico-xs')} 刷新</button>
      </div>
      ${bodyHtml}
    </div>
  `;
}

// --- Right Drawer: Inspector Tab (Git Changes + Connection + Rate Limits + Token Usage + Diff + Plan) ---
export function renderInspectorTabHtml({ codexStatus, rateLimits, threadDetail, liveDiff, livePlan, liveTokenUsage, gitState, expandedMap = new Map(), expandedDiffs = new Set() }) {
  const gitHtml = renderGitChangesSectionHtml({ ...(gitState || {}), expandedDiffs });
  const mode = codexStatus?.mode || codexStatus?.connectionMode;
  const state = codexStatus?.state || 'disconnected';
  const modeTitle = state === 'connected'
    ? (mode === 'daemon' ? '共享 Daemon 实时' : '独立托管 App Server')
    : (state === 'reconnecting' ? '正在重连中...' : '未连接');
  const rssText = Number.isFinite(Number(codexStatus?.childRssMb)) && Number(codexStatus.childRssMb) > 0
    ? ` · 内存 ${Number(codexStatus.childRssMb)} MB`
    : '';
  const cliVerText = codexStatus?.connectedCliVersion
    ? ` · CLI v${String(codexStatus.connectedCliVersion).replace(/^v/i, '')}`
    : '';
  const mismatchHtml = codexStatus?.cliVersionMismatch
    ? `
      <div class="conn-upgrade-hint-card">
        <div class="conn-upgrade-hint-copy">
          ${ico('sparkles', 'ico-xs')}
          <span>本机 Codex CLI 已更新至 v${escapeHtml(String(codexStatus.localCliVersion || '').replace(/^v/i, ''))}（当前连接 v${escapeHtml(String(codexStatus.connectedCliVersion || '').replace(/^v/i, ''))}）</span>
        </div>
        <button type="button" class="btn btn-primary btn-xs" data-action="smooth-upgrade-reconnect">${ico('refresh', 'ico-xs')} 空闲平滑重连升级</button>
      </div>
    `
    : '';

  const connHtml = `
    <div class="inspector-section">
      <div class="inspector-section-head">
        <span class="inspector-section-title">${ico('radio', 'ico-sm')} Codex 连接状态</span>
        <button type="button" class="btn btn-ghost btn-xs" data-action="reconnect-codex">${ico('refresh', 'ico-xs')} 重连</button>
      </div>
      <div class="tool-row-card">
        <div class="tool-row-main">
          <div class="tool-row-name">${escapeHtml(modeTitle)}</div>
          <div class="tool-row-desc">${codexStatus?.pid ? `PID ${codexStatus.pid}` : '未启动子进程'}${rssText}${cliVerText}${codexStatus?.daemonSocketExists ? ' · 已发现共享 Socket' : ''}${codexStatus?.lastError ? ` · ${escapeHtml(codexStatus.lastError)}` : ''}</div>
          ${codexStatus?.lastDaemonFailure && mode !== 'daemon' ? `<div class="tool-row-desc" style="margin-top:3px;">共享 Daemon 回退说明：${escapeHtml(codexStatus.lastDaemonFailure)}</div>` : ''}
        </div>
        <span class="pill-badge">${escapeHtml(state)}</span>
      </div>
      ${mismatchHtml}
    </div>
  `;

  const rlHtml = `
    <div class="inspector-section">
      ${renderRateLimitPopoverHtml(rateLimits, liveTokenUsage || threadDetail?.tokenUsage)}
    </div>
  `;

  const plan = livePlan || threadDetail?.plan;
  const planSteps = Array.isArray(plan?.plan) ? plan.plan : [];
  const planHtml = `
    <div class="inspector-section">
      <div class="inspector-section-head">
        <span class="inspector-section-title">${ico('listChecks', 'ico-sm')} 实时执行计划</span>
        <span class="pill-badge">${planSteps.filter((s) => s.status === 'completed' || s.status === 'done').length}/${planSteps.length}</span>
      </div>
      ${planSteps.length
        ? `<div class="steps-banner-list" style="padding:0;border-top:none;max-height:none;">${planSteps.map((s) => {
            const st = s.status === 'completed' || s.status === 'done'
              ? 'done'
              : (s.status === 'inProgress' || s.status === 'in_progress' ? 'in_progress' : 'pending');
            const mark = st === 'done' ? ico('check', 'ico-xs') : (st === 'in_progress' ? '<span class="pulse-dot"></span>' : '<span class="step-dot-idle"></span>');
            return `<div class="steps-banner-row ${st}"><span class="steps-row-mark">${mark}</span><span>${escapeHtml(s.step || s.title || '')}</span></div>`;
          }).join('')}</div>`
        : '<div class="empty-hint">当前线程暂无实时计划步骤</div>'}
    </div>
  `;

  const diffText = (typeof liveDiff === 'string' ? liveDiff : liveDiff?.diff) || (typeof threadDetail?.diff === 'string' ? threadDetail.diff : threadDetail?.diff?.diff) || '';
  const diffFiles = splitUnifiedDiffByFile(diffText);
  const diffHtml = `
    <div class="inspector-section">
      <div class="inspector-section-head">
        <span class="inspector-section-title">${ico('fileDiff', 'ico-sm')} 本轮流式变更 (Turn Diff)</span>
        ${diffText ? `<button type="button" class="btn btn-ghost btn-xs" data-action="copy-text" ${copyAttr(diffText)}>${ico('copy', 'ico-xs')} 复制 Diff</button>` : ''}
      </div>
      ${diffFiles.length
        ? diffFiles.map((f, idx) => {
            const cid = `inspector_diff_${idx}`;
            const isExpanded = expandedMap.has(cid) ? expandedMap.get(cid) : (idx <= 2);
            const dKey = `insp_diff_${idx}_${f.path}`;
            return `
              <div class="codex-card codex-diff-card${isExpanded ? '' : ' is-collapsed'}" data-item-id="${escapeHtml(cid)}" style="margin-bottom:8px;">
                <button type="button" class="codex-card-head" data-action="toggle-codex-card" data-card-id="${escapeHtml(cid)}">
                  <span class="codex-card-chevron">${ico('chevronRight', 'ico-xs')}</span>
                  <span class="codex-card-title codex-card-mono">${escapeHtml(f.path)}</span>
                  <span class="codex-diff-stats"><span class="diff-stat-add">+${f.added}</span><span class="diff-stat-del">-${f.removed}</span></span>
                </button>
                <div class="codex-card-body" style="padding:0;">
                  <div class="codex-cmd-meta diff-toolbar">
                    <span>${f.lineCount} 行</span>
                    <div style="display:flex;gap:4px;">
                      <button type="button" class="btn btn-ghost btn-xs" data-action="toggle-diff-wrap" aria-pressed="false">自动换行</button>
                      <button type="button" class="btn btn-ghost btn-xs" data-action="copy-text" ${copyAttr(f.diff)}>${ico('copy', 'ico-xs')} 复制</button>
                    </div>
                  </div>
                  <pre class="codex-diff-pre">${renderDiffLinesHtml(f.diff, { expanded: expandedDiffs.has(dKey), diffKey: dKey })}</pre>
                </div>
              </div>
            `;
          }).join('')
        : '<div class="empty-hint">当前线程尚未产生流式 Turn Diff</div>'}
    </div>
  `;

  return gitHtml + connHtml + rlHtml + planHtml + diffHtml;
}

// --- Right Drawer: Tools / Skills / MCP & Workbench Prompts Tab ---
export function renderToolsTabResultsHtml({ skills, mcpServers, workbench, toolsQuery = '', favSkills = new Set() }) {
  const q = String(toolsQuery || '').trim().toLowerCase();
  const rawSkills = Array.isArray(skills) ? skills : [];
  const rawMcp = Array.isArray(mcpServers) ? mcpServers : [];
  const rawPrompts = Array.isArray(workbench?.promptTemplates) ? workbench.promptTemplates : [];

  const skillList = rawSkills
    .filter((s) => {
      if (!q) return true;
      const hay = `${s.name || s.id || ''} ${s.description || s.summary || ''}`.toLowerCase();
      return hay.includes(q);
    })
    .sort((a, b) => {
      const aFav = favSkills.has(a.name || a.id || '') ? 1 : 0;
      const bFav = favSkills.has(b.name || b.id || '') ? 1 : 0;
      if (aFav !== bFav) return bFav - aFav;
      return String(a.name || a.id || '').localeCompare(String(b.name || b.id || ''));
    });

  const mcpList = rawMcp.filter((m) => {
    if (!q) return true;
    const hay = `${m.name || m.id || ''} ${m.authStatus || m.status || ''}`.toLowerCase();
    return hay.includes(q);
  });

  const prompts = rawPrompts.filter((p) => {
    if (!q) return true;
    const hay = `${p.title || p.label || ''} ${p.text || ''}`.toLowerCase();
    return hay.includes(q);
  });

  const skillsHtml = `
    <div class="inspector-section">
      <div class="inspector-section-head">
        <span class="inspector-section-title">${ico('sparkles', 'ico-sm')} Codex 技能 (${skillList.length})</span>
        <button type="button" class="btn btn-ghost btn-xs" data-action="refresh-tools" title="刷新工具列表">${ico('refresh', 'ico-xs')}</button>
      </div>
      ${skillList.length
        ? skillList.slice(0, 60).map((s) => {
            const name = s.name || s.id || 'skill';
            const desc = s.description || s.summary || '';
            const isFav = favSkills.has(name);
            return `
              <div class="tool-row-card${isFav ? ' is-fav' : ''}">
                <div class="tool-row-main">
                  <div class="tool-row-name">$${escapeHtml(name)}</div>
                  ${desc ? `<div class="tool-row-desc">${escapeHtml(desc.slice(0, 140))}</div>` : ''}
                </div>
                <div class="tool-row-actions">
                  <button type="button" class="icon-btn btw-mini-btn${isFav ? ' star-active' : ''}" data-action="toggle-fav-skill" data-skill-name="${escapeHtml(name)}" title="${isFav ? '取消收藏' : '星标置顶'}" aria-label="${isFav ? '取消收藏' : '星标置顶'}">${ico(isFav ? 'starFilled' : 'star', 'ico-xs')}</button>
                  <button type="button" class="btn btn-ghost btn-xs" data-action="insert-prompt" data-text="${escapeHtml(`$${name} `)}">插入</button>
                </div>
              </div>
            `;
          }).join('')
        : `<div class="empty-hint">${q ? '未找到匹配的 Skills' : '未发现本地 Codex Skills'}</div>`}
    </div>
  `;

  const mcpHtml = `
    <div class="inspector-section">
      <div class="inspector-section-head">
        <span class="inspector-section-title">${ico('plug', 'ico-sm')} MCP 服务器 (${mcpList.length})</span>
      </div>
      ${mcpList.length
        ? mcpList.map((m) => {
            const name = m.name || m.id || 'mcp';
            const status = m.authStatus || m.status || (m.tools ? `${Object.keys(m.tools).length} 工具` : '已配置');
            return `
              <div class="tool-row-card">
                <div class="tool-row-main">
                  <div class="tool-row-name">${escapeHtml(name)}</div>
                  <div class="tool-row-desc">${escapeHtml(String(status))}</div>
                </div>
                <span class="pill-badge">${ico('server', 'ico-xs')} MCP</span>
              </div>
            `;
          }).join('')
        : `<div class="empty-hint">${q ? '未找到匹配的 MCP 服务器' : '当前未连接 MCP 服务器'}</div>`}
    </div>
  `;

  const promptsHtml = `
    <div class="inspector-section">
      <div class="inspector-section-head">
        <span class="inspector-section-title">${ico('command', 'ico-sm')} 共享 Prompt 模板 (${prompts.length})</span>
        <button type="button" class="btn btn-primary btn-xs" data-action="new-prompt-tpl">${ico('plus', 'ico-xs')} 新增</button>
      </div>
      ${prompts.length
        ? prompts.map((p) => `
            <div class="tool-row-card">
              <div class="tool-row-main">
                <div class="tool-row-name">${escapeHtml(p.title || p.label || '未命名模板')}</div>
                <div class="tool-row-desc">${escapeHtml(String(p.text || '').slice(0, 120))}</div>
              </div>
              <button type="button" class="btn btn-ghost btn-xs" data-action="insert-prompt" ${copyAttr(p.text || '')}>填入</button>
            </div>
          `).join('')
        : `<div class="empty-hint">${q ? '未找到匹配的模板' : '暂无模板，点击上方新增即可跨端共享'}</div>`}
    </div>
  `;

  return promptsHtml + skillsHtml + mcpHtml;
}

export function renderToolsTabHtml(opts) {
  const toolsQuery = opts?.toolsQuery || '';
  const searchBarHtml = `
    <div class="tools-search-bar">
      <div class="search-box">
        ${ico('search', 'ico-xs')}
        <input id="toolsSearchInput" type="search" value="${escapeHtml(toolsQuery)}" placeholder="筛选 Skills、MCP 工具与共享模板..." autocomplete="off" />
      </div>
    </div>
  `;
  return `${searchBarHtml}<div id="toolsTabResults">${renderToolsTabResultsHtml(opts || {})}</div>`;
}
