// Structured Codex item, approval card, diff, inspector & tools renderers (100% Emoji-free)
import { ico } from './icons.js';
import { escapeHtml, renderMarkdown } from './markdown.js';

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

export function renderDiffLinesHtml(diffText) {
  const lines = String(diffText || '').replace(/\r\n/g, '\n').split('\n');
  return lines.map((line) => {
    const safe = escapeHtml(line);
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git') || line.startsWith('index ')) {
      return `<span class="diff-line meta">${safe}</span>`;
    }
    if (line.startsWith('@@')) {
      return `<span class="diff-line hunk">${safe}</span>`;
    }
    if (line.startsWith('+')) {
      return `<span class="diff-line add">${safe}</span>`;
    }
    if (line.startsWith('-')) {
      return `<span class="diff-line del">${safe}</span>`;
    }
    return `<span class="diff-line">${safe || ' '}</span>`;
  }).join('');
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
  const rl = rateLimits.rateLimits || rateLimits;
  const out = [];
  const pushWin = (label, win) => {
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
    out.push({
      label: niceLabel || '额度窗口',
      usedPercent: Math.round(pct),
      remainingPercent: Math.round(100 - pct),
      resetText: formatResetCountdown(resetAt),
    });
  };

  if (rl.primary) pushWin(rl.primary.windowDurationMins >= 1440 ? '每周额度 (7d)' : '短期额度 (5h)', rl.primary);
  if (rl.secondary) pushWin(rl.secondary.windowDurationMins >= 1440 ? '每周额度 (7d)' : '次级窗口', rl.secondary);
  if (Array.isArray(rl.windows)) {
    rl.windows.forEach((w, idx) => pushWin(w.label || w.name || `窗口 ${idx + 1}`, w));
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
  const ctxWindow = Number(tokenUsage.modelContextWindow ?? tokenUsage.model_context_window ?? 0);
  const lastTotal = last ? Number(last.totalTokens ?? last.total_tokens ?? last.inputTokens ?? last.input_tokens ?? 0) : sum;
  const ctxPct = ctxWindow > 0 ? Math.min(100, Math.round((lastTotal / ctxWindow) * 100)) : null;
  return {
    input,
    cached,
    output,
    reasoning,
    total: sum,
    ctxWindow,
    ctxPct,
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
  const planType = rateLimits?.planType || rateLimits?.rateLimits?.planType || '';
  const winHtml = windows.length
    ? windows.map((w) => {
        const cls = w.usedPercent >= 90 ? 'danger' : (w.usedPercent >= 70 ? 'warn' : '');
        return `
          <div class="rate-limit-item">
            <div class="rate-limit-top">
              <span>${escapeHtml(w.label)}</span>
              <span>已用 ${w.usedPercent}% · ${escapeHtml(w.resetText || '实时')}</span>
            </div>
            <div class="rate-limit-track"><div class="rate-limit-fill ${cls}" style="width:${w.usedPercent}%"></div></div>
          </div>
        `;
      }).join('')
    : '<div class="empty-hint">暂无账号限额窗口数据（等待 Codex 上报或点击刷新）</div>';

  const tokHtml = tok
    ? `
      <div class="token-stat-grid" style="margin-top:10px;">
        <div class="token-stat-cell"><div class="token-stat-label">总计</div><div class="token-stat-val">${formatNumberCompact(tok.total)}</div></div>
        <div class="token-stat-cell"><div class="token-stat-label">缓存命中</div><div class="token-stat-val">${formatNumberCompact(tok.cached)}</div></div>
        <div class="token-stat-cell"><div class="token-stat-label">输入</div><div class="token-stat-val">${formatNumberCompact(tok.input)}</div></div>
        <div class="token-stat-cell"><div class="token-stat-label">输出/推理</div><div class="token-stat-val">${formatNumberCompact(tok.output + tok.reasoning)}</div></div>
      </div>
    `
    : '';

  return `
    <div class="inspector-section-head">
      <span class="inspector-section-title">${ico('gauge', 'ico-sm')} 账号限额与用量 ${planType ? `<span class="pill-badge">${escapeHtml(planType)}</span>` : ''}</span>
      <button type="button" class="btn btn-ghost btn-xs" data-action="refresh-rate-limits">${ico('refresh', 'ico-xs')} 刷新</button>
    </div>
    ${winHtml}
    ${tokHtml}
  `;
}

// --- Approval & User-Input Action Cards ---
export function renderApprovalBannerHtml(approvals, currentThreadId, threadTitleLookup) {
  if (!Array.isArray(approvals) || !approvals.length) return '';
  return approvals.map((req) => {
    const rid = escapeHtml(String(req.requestId));
    const kind = req.kind || 'approval';
    const params = req.params || {};
    const isOtherThread = req.threadId && currentThreadId && req.threadId !== currentThreadId;
    const threadBadge = isOtherThread
      ? `<button type="button" class="btn btn-ghost btn-xs" data-action="jump-thread" data-thread-id="${escapeHtml(req.threadId)}">切换到线程：${escapeHtml(threadTitleLookup(req.threadId))}</button>`
      : '';

    if (kind === 'user_input') {
      const questions = Array.isArray(params.questions) ? params.questions : [];
      const qHtml = questions.map((q, qIdx) => {
        const qId = escapeHtml(q.id || `q_${qIdx}`);
        const header = q.header ? `<span class="pill-badge">${escapeHtml(q.header)}</span> ` : '';
        const opts = Array.isArray(q.options) ? q.options : [];
        const optHtml = opts.length
          ? `<div class="question-opts-grid">${opts.map((opt) => {
              const lbl = typeof opt === 'string' ? opt : (opt.label || opt.value || '');
              const desc = typeof opt === 'object' && opt.description ? ` — ${opt.description}` : '';
              return `<button type="button" class="question-opt-btn" data-action="select-q-opt" data-req-id="${rid}" data-q-id="${qId}" data-opt-val="${escapeHtml(lbl)}"><span>${escapeHtml(lbl)}</span>${desc ? `<span class="muted">${escapeHtml(desc)}</span>` : ''}</button>`;
            }).join('')}</div>`
          : '';
        const showInput = !opts.length || q.isOther !== false;
        const inputHtml = showInput
          ? `<input type="${q.isSecret ? 'password' : 'text'}" class="question-free-input" data-q-input="${rid}::${qId}" placeholder="${opts.length ? '或输入自定义回答...' : '请输入回答...'}" />`
          : '';
        return `
          <div class="question-group" data-q-group="${qId}">
            <div class="question-prompt">${header}${escapeHtml(q.question || '请确认选项')}</div>
            ${optHtml}
            ${inputHtml}
          </div>
        `;
      }).join('');

      return `
        <div class="approval-card is-question" data-approval-id="${rid}" data-approval-kind="user_input">
          <div class="approval-card-head">
            <div class="approval-card-title">${ico('helpCircle', 'ico-sm')} <span>Codex 需要你的回答</span> <span class="approval-type-badge">交互提问</span></div>
            ${threadBadge}
          </div>
          ${qHtml}
          <div class="approval-actions">
            <button type="button" class="btn btn-primary btn-sm" data-action="submit-user-input" data-req-id="${rid}">${ico('send', 'ico-xs')} 提交回答</button>
            <button type="button" class="btn btn-sm approval-btn-deny" data-action="respond-approval" data-req-id="${rid}" data-decision="cancel">${ico('close', 'ico-xs')} 取消</button>
          </div>
        </div>
      `;
    }

    if (kind === 'command_approval') {
      const cmdStr = Array.isArray(params.command)
        ? params.command.join(' ')
        : String(params.command || params.parsedCmd || req.summary || '');
      const cwd = params.cwd ? `<span>cwd: ${escapeHtml(params.cwd)}</span>` : '';
      const reason = params.reason ? `<div class="approval-reason">${escapeHtml(params.reason)}</div>` : '';
      return `
        <div class="approval-card" data-approval-id="${rid}" data-approval-kind="command_approval">
          <div class="approval-card-head">
            <div class="approval-card-title">${ico('terminal', 'ico-sm')} <span>请求执行终端命令</span> <span class="approval-type-badge">命令审批</span></div>
            ${threadBadge}
          </div>
          ${reason}
          <pre class="approval-cmd-pre">${escapeHtml(cmdStr || '(未提供命令详情)')}</pre>
          ${cwd ? `<div class="approval-meta-line">${cwd}</div>` : ''}
          <div class="approval-actions">
            <button type="button" class="btn btn-sm approval-btn-approve" data-action="respond-approval" data-req-id="${rid}" data-decision="accept">${ico('check', 'ico-xs')} 批准本次</button>
            <button type="button" class="btn btn-sm approval-btn-session" data-action="respond-approval" data-req-id="${rid}" data-decision="acceptForSession">${ico('shieldCheck', 'ico-xs')} 本会话允许</button>
            <button type="button" class="btn btn-sm approval-btn-deny" data-action="respond-approval" data-req-id="${rid}" data-decision="decline">${ico('close', 'ico-xs')} 拒绝</button>
          </div>
        </div>
      `;
    }

    if (kind === 'file_approval') {
      const reason = params.reason || req.summary || 'Codex 请求写入或修改工作区文件';
      const grantRoot = params.grantRoot ? `<span>范围: ${escapeHtml(params.grantRoot)}</span>` : '';
      return `
        <div class="approval-card" data-approval-id="${rid}" data-approval-kind="file_approval">
          <div class="approval-card-head">
            <div class="approval-card-title">${ico('fileDiff', 'ico-sm')} <span>请求修改文件</span> <span class="approval-type-badge">文件写入审批</span></div>
            ${threadBadge}
          </div>
          <div class="approval-reason">${escapeHtml(reason)}</div>
          ${grantRoot ? `<div class="approval-meta-line">${grantRoot}</div>` : ''}
          <div class="approval-actions">
            <button type="button" class="btn btn-sm approval-btn-approve" data-action="respond-approval" data-req-id="${rid}" data-decision="accept">${ico('check', 'ico-xs')} 批准写入</button>
            <button type="button" class="btn btn-sm approval-btn-session" data-action="respond-approval" data-req-id="${rid}" data-decision="acceptForSession">${ico('shieldCheck', 'ico-xs')} 本会话允许</button>
            <button type="button" class="btn btn-sm approval-btn-deny" data-action="respond-approval" data-req-id="${rid}" data-decision="decline">${ico('close', 'ico-xs')} 拒绝</button>
          </div>
        </div>
      `;
    }

    if (kind === 'permissions_approval') {
      const perms = params.permissions ? JSON.stringify(params.permissions, null, 2) : '';
      return `
        <div class="approval-card is-danger" data-approval-id="${rid}" data-approval-kind="permissions_approval">
          <div class="approval-card-head">
            <div class="approval-card-title">${ico('shieldAlert', 'ico-sm')} <span>请求扩展沙盒权限</span> <span class="danger-pill-tag">高权限请求</span></div>
            ${threadBadge}
          </div>
          <div class="approval-reason">${escapeHtml(params.reason || req.summary || 'Codex 请求额外的系统/网络/目录权限')}</div>
          ${perms ? `<pre class="approval-cmd-pre">${escapeHtml(perms)}</pre>` : ''}
          <div class="approval-actions">
            <button type="button" class="btn btn-sm approval-btn-approve" data-action="respond-approval" data-req-id="${rid}" data-decision="accept">${ico('check', 'ico-xs')} 仅本轮授权</button>
            <button type="button" class="btn btn-sm approval-btn-session" data-action="respond-approval" data-req-id="${rid}" data-decision="acceptForSession">${ico('shieldCheck', 'ico-xs')} 本会话授权</button>
            <button type="button" class="btn btn-sm approval-btn-deny" data-action="respond-approval" data-req-id="${rid}" data-decision="decline">${ico('close', 'ico-xs')} 拒绝</button>
          </div>
        </div>
      `;
    }

    // Generic / MCP elicitation approval
    return `
      <div class="approval-card" data-approval-id="${rid}" data-approval-kind="${escapeHtml(kind)}">
        <div class="approval-card-head">
          <div class="approval-card-title">${ico('plug', 'ico-sm')} <span>工具确认请求</span> <span class="approval-type-badge">${escapeHtml(kind)}</span></div>
          ${threadBadge}
        </div>
        <div class="approval-reason">${escapeHtml(params.message || req.summary || '请确认是否允许继续执行')}</div>
        <div class="approval-actions">
          <button type="button" class="btn btn-sm approval-btn-approve" data-action="respond-approval" data-req-id="${rid}" data-decision="accept">${ico('check', 'ico-xs')} 同意</button>
          <button type="button" class="btn btn-sm approval-btn-deny" data-action="respond-approval" data-req-id="${rid}" data-decision="decline">${ico('close', 'ico-xs')} 拒绝</button>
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

function renderSingleCodexItem(item, collapseAll, expandedMap) {
  if (!item || typeof item !== 'object') return '';
  const type = item.type || 'unknown';
  const itemId = String(item.id || `${type}_${Math.random().toString(36).slice(2, 7)}`);
  const isRunning = item.status === 'inProgress' || item.status === 'running';

  // User message
  if (type === 'userMessage') {
    const { text, images, files } = extractUserItemContent(item);
    const imgHtml = images.length
      ? `<div class="msg-attachments">${images.map((src) => {
          const url = src.startsWith('http') || src.startsWith('data:') || src.startsWith('api/')
            ? src
            : `api/workspace/file?raw=1&path=${encodeURIComponent(src)}`;
          return `<img class="msg-thumb" src="${escapeHtml(url)}" alt="附件图片" data-action="lightbox" data-src="${escapeHtml(url)}" />`;
        }).join('')}</div>`
      : '';
    const fileHtml = files.length
      ? `<div class="msg-attachments">${files.map((f) => `<span class="att-chip">${ico('fileText', 'ico-xs')}<span>${escapeHtml(f.split('/').pop() || f)}</span></span>`).join('')}</div>`
      : '';
    return `
      <div class="msg-user-wrap" data-item-id="${escapeHtml(itemId)}">
        <div class="msg-bubble msg-user">
          ${imgHtml}
          ${fileHtml}
          <div class="msg-user-text">${escapeHtml(text)}</div>
        </div>
        <div class="msg-actions">
          <button type="button" class="msg-act-btn" data-action="copy-text" data-text="${escapeHtml(text)}" title="复制消息">${ico('copy', 'ico-xs')}</button>
          <button type="button" class="msg-act-btn" data-action="quote-text" data-text="${escapeHtml(text)}" title="引用到输入框">${ico('quote', 'ico-xs')}</button>
        </div>
      </div>
    `;
  }

  // Agent Markdown message
  if (type === 'agentMessage') {
    const text = String(item.text || '');
    if (!text.trim() && !isRunning) return '';
    return `
      <div class="msg-assistant-wrap" data-item-id="${escapeHtml(itemId)}">
        <div class="msg-bubble msg-assistant md-body">
          ${text.trim() ? renderMarkdown(text) : '<span class="muted">正在生成回复...</span>'}
          ${isRunning ? '<span class="stream-cursor" aria-hidden="true"></span>' : ''}
        </div>
        ${!isRunning && text.trim() ? `
          <div class="msg-actions">
            <button type="button" class="msg-act-btn" data-action="copy-text" data-text="${escapeHtml(text)}" title="复制回复">${ico('copy', 'ico-xs')}<span>复制</span></button>
            <button type="button" class="msg-act-btn" data-action="quote-text" data-text="${escapeHtml(text.slice(0, 600))}" title="引用">${ico('quote', 'ico-xs')}</button>
          </div>
        ` : ''}
      </div>
    `;
  }

  // Collapsible Reasoning summary
  if (type === 'reasoning') {
    const summary = Array.isArray(item.summary)
      ? item.summary.join('\n')
      : String(item.reasoningSummary || item.summary || '');
    const detail = Array.isArray(item.content)
      ? item.content.join('\n')
      : String(item.reasoningText || '');
    const bodyText = (summary || detail || '').trim();
    if (!bodyText && !isRunning) return '';
    const isExpanded = expandedMap.has(itemId) ? expandedMap.get(itemId) : (!collapseAll && isRunning);
    const preview = bodyText.replace(/\s+/g, ' ').slice(0, 72);
    return `
      <div class="codex-card codex-reasoning-card${isExpanded ? '' : ' is-collapsed'}" data-item-id="${escapeHtml(itemId)}">
        <button type="button" class="codex-card-head" data-action="toggle-codex-card" data-card-id="${escapeHtml(itemId)}">
          <span class="codex-card-chevron">${ico('chevronRight', 'ico-xs')}</span>
          ${ico('brain', 'ico-sm')}
          <span class="codex-card-title">${isRunning ? '正在深度思考...' : (preview || '推理摘要')}</span>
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
    const output = String(item.aggregatedOutput ?? item.commandOutput ?? item.raw?.aggregatedOutput ?? '');
    const exitCode = item.exitCode ?? item.raw?.exitCode;
    const durMs = item.durationMs ?? item.raw?.durationMs;
    const isExpanded = expandedMap.has(itemId) ? expandedMap.get(itemId) : (!collapseAll && (isRunning || exitCode > 0));
    const statusBadge = isRunning
      ? '<span class="codex-exit-pill running">运行中</span>'
      : (exitCode === 0 || exitCode === undefined
          ? `<span class="codex-exit-pill ok">exit ${exitCode ?? 0}</span>`
          : `<span class="codex-exit-pill fail">exit ${exitCode}</span>`);
    const durStr = Number.isFinite(durMs) ? `${(durMs / 1000).toFixed(1)}s` : '';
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
            <span>${cwd ? `cwd: ${escapeHtml(cwd)}` : 'shell'}${durStr ? ` · ${durStr}` : ''}</span>
            <button type="button" class="btn btn-ghost btn-xs" data-action="copy-text" data-text="${escapeHtml(output || cmd)}">${ico('copy', 'ico-xs')} 复制</button>
          </div>
          <pre class="codex-cmd-terminal">${escapeHtml(output || (isRunning ? '正在等待命令输出...' : '(无标准输出)'))}</pre>
        </div>
      </div>
    `;
  }

  // Live Diff / File Patch card
  if (type === 'fileChange') {
    const changes = Array.isArray(item.changes) ? item.changes : (Array.isArray(item.raw?.changes) ? item.raw.changes : []);
    const patchText = changes.length
      ? changes.map((c) => {
          const header = `--- a/${c.path || 'file'}\n+++ b/${c.path || 'file'}`;
          return c.diff ? (c.diff.includes('+++') ? c.diff : `${header}\n${c.diff}`) : header;
        }).join('\n')
      : String(item.patch || item.fileOutput || '');
    const stats = parseDiffStats(patchText);
    const titleLabel = changes.length === 1
      ? (changes[0].path || '文件修改')
      : (changes.length > 1 ? `修改 ${changes.length} 个文件` : '文件补丁变更');
    const isExpanded = expandedMap.has(itemId) ? expandedMap.get(itemId) : !collapseAll;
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
            ? `<pre class="codex-diff-pre">${renderDiffLinesHtml(patchText)}</pre>`
            : `<div class="codex-card-body">${escapeHtml(item.status || '已应用文件变更')}</div>`}
        </div>
      </div>
    `;
  }

  // Inline Plan Item
  if (type === 'plan') {
    const text = String(item.text || '');
    if (!text.trim()) return '';
    return `
      <div class="codex-card codex-plan-card" data-item-id="${escapeHtml(itemId)}">
        <div class="codex-card-head">
          ${ico('listChecks', 'ico-sm')}
          <span class="codex-card-title">执行方案 (Plan)</span>
          <span class="pill-badge">${isRunning ? '规划中' : '计划'}</span>
        </div>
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
    const isExpanded = expandedMap.has(itemId) ? expandedMap.get(itemId) : false;
    const iconName = type === 'webSearch' ? 'globe' : (type === 'contextCompaction' ? 'minimize2' : 'plug');
    return `
      <div class="codex-card codex-tool-card${isExpanded ? '' : ' is-collapsed'}" data-item-id="${escapeHtml(itemId)}">
        <button type="button" class="codex-card-head" data-action="toggle-codex-card" data-card-id="${escapeHtml(itemId)}">
          <span class="codex-card-chevron">${ico('chevronRight', 'ico-xs')}</span>
          ${ico(iconName, 'ico-sm')}
          <span class="codex-card-title">${escapeHtml(titleMap[type] || type)}</span>
          <span class="pill-badge">${isRunning ? '执行中' : (item.status || '完成')}</span>
        </button>
        ${detail ? `<div class="codex-card-body" style="padding:0;"><pre class="codex-cmd-terminal">${escapeHtml(detail.slice(0, 4000))}</pre></div>` : ''}
      </div>
    `;
  }

  return '';
}

export function renderThreadTimelineHtml(threadDetail, streamingItemsMap, opts = {}) {
  const { collapseAll = false, expandedMap = new Map() } = opts;
  const turns = Array.isArray(threadDetail?.turns) ? threadDetail.turns : [];
  const renderedIds = new Set();
  const blocks = [];

  for (const turn of turns) {
    const items = Array.isArray(turn.items) ? turn.items : [];
    const turnHtmlParts = [];
    for (const rawItem of items) {
      if (rawItem.id) renderedIds.add(rawItem.id);
      const liveOverride = rawItem.id && streamingItemsMap?.[rawItem.id]
        ? { ...rawItem, ...streamingItemsMap[rawItem.id], raw: rawItem }
        : rawItem;
      const part = renderSingleCodexItem(liveOverride, collapseAll, expandedMap);
      if (part) turnHtmlParts.push(part);
    }
    if (turn.error?.message) {
      turnHtmlParts.push(`
        <div class="md-alert md-alert-caution">
          <div class="md-alert-head">${ico('alertTriangle', 'ico-sm')}<span>执行错误</span></div>
          <div class="md-alert-body">${escapeHtml(turn.error.message)}</div>
        </div>
      `);
    }
    if (turnHtmlParts.length) {
      blocks.push(`<div class="codex-turn-block" data-turn-id="${escapeHtml(turn.id || '')}">${turnHtmlParts.join('')}</div>`);
    }
  }

  // Append active streaming items that are not yet materialized in threadDetail.turns
  if (streamingItemsMap && typeof streamingItemsMap === 'object') {
    const extraParts = [];
    for (const [id, stItem] of Object.entries(streamingItemsMap)) {
      if (renderedIds.has(id)) continue;
      const merged = { ...(stItem.raw || {}), ...stItem };
      const part = renderSingleCodexItem(merged, collapseAll, expandedMap);
      if (part) extraParts.push(part);
    }
    if (extraParts.length) {
      blocks.push(`<div class="codex-turn-block is-streaming">${extraParts.join('')}</div>`);
    }
  }

  return blocks.join('');
}

// --- Right Drawer: Inspector Tab (Connection + Rate Limits + Token Usage + Diff + Plan) ---
export function renderInspectorTabHtml({ codexStatus, rateLimits, threadDetail, liveDiff, livePlan, liveTokenUsage }) {
  const mode = codexStatus?.mode;
  const state = codexStatus?.state || 'disconnected';
  const modeTitle = state === 'connected'
    ? (mode === 'daemon' ? 'Daemon 共享实时' : '独立托管 App Server')
    : (state === 'reconnecting' ? '正在重连中...' : '未连接');

  const connHtml = `
    <div class="inspector-section">
      <div class="inspector-section-head">
        <span class="inspector-section-title">${ico('radio', 'ico-sm')} Codex 连接状态</span>
        <button type="button" class="btn btn-ghost btn-xs" data-action="reconnect-codex">${ico('refresh', 'ico-xs')} 重连</button>
      </div>
      <div class="tool-row-card">
        <div class="tool-row-main">
          <div class="tool-row-name">${escapeHtml(modeTitle)}</div>
          <div class="tool-row-desc">${codexStatus?.pid ? `PID ${codexStatus.pid}` : '未启动子进程'}${codexStatus?.daemonSocketExists ? ' · 已发现共享 Socket' : ''}${codexStatus?.lastError ? ` · ${escapeHtml(codexStatus.lastError)}` : ''}</div>
        </div>
        <span class="pill-badge">${escapeHtml(state)}</span>
      </div>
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
        <span class="inspector-section-title">${ico('fileDiff', 'ico-sm')} 实时代码变更 (Diff)</span>
        ${diffText ? `<button type="button" class="btn btn-ghost btn-xs" data-action="copy-text" data-text="${escapeHtml(diffText)}">${ico('copy', 'ico-xs')} 复制 Diff</button>` : ''}
      </div>
      ${diffFiles.length
        ? diffFiles.map((f, idx) => `
            <div class="codex-card codex-diff-card${idx > 2 ? ' is-collapsed' : ''}" style="margin-bottom:8px;">
              <button type="button" class="codex-card-head" data-action="toggle-codex-card" data-card-id="inspector_diff_${idx}">
                <span class="codex-card-chevron">${ico('chevronRight', 'ico-xs')}</span>
                <span class="codex-card-title codex-card-mono">${escapeHtml(f.path)}</span>
                <span class="codex-diff-stats"><span class="diff-stat-add">+${f.added}</span><span class="diff-stat-del">-${f.removed}</span></span>
              </button>
              <div class="codex-card-body" style="padding:0;">
                <pre class="codex-diff-pre">${renderDiffLinesHtml(f.diff)}</pre>
              </div>
            </div>
          `).join('')
        : '<div class="empty-hint">当前线程尚未产生文件变更 Diff</div>'}
    </div>
  `;

  return connHtml + rlHtml + planHtml + diffHtml;
}

// --- Right Drawer: Tools / Skills / MCP & Workbench Prompts Tab ---
export function renderToolsTabHtml({ skills, mcpServers, workbench }) {
  const skillList = Array.isArray(skills) ? skills : [];
  const mcpList = Array.isArray(mcpServers) ? mcpServers : [];
  const prompts = Array.isArray(workbench?.promptTemplates) ? workbench.promptTemplates : [];

  const skillsHtml = `
    <div class="inspector-section">
      <div class="inspector-section-head">
        <span class="inspector-section-title">${ico('sparkles', 'ico-sm')} Codex 技能 (${skillList.length})</span>
        <button type="button" class="btn btn-ghost btn-xs" data-action="refresh-tools">${ico('refresh', 'ico-xs')}</button>
      </div>
      ${skillList.length
        ? skillList.slice(0, 40).map((s) => {
            const name = s.name || s.id || 'skill';
            const desc = s.description || s.summary || '';
            return `
              <div class="tool-row-card">
                <div class="tool-row-main">
                  <div class="tool-row-name">$${escapeHtml(name)}</div>
                  ${desc ? `<div class="tool-row-desc">${escapeHtml(desc.slice(0, 140))}</div>` : ''}
                </div>
                <button type="button" class="btn btn-ghost btn-xs" data-action="insert-prompt" data-text="${escapeHtml(`$${name} `)}">插入</button>
              </div>
            `;
          }).join('')
        : '<div class="empty-hint">未发现本地 Codex Skills</div>'}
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
        : '<div class="empty-hint">当前未连接 MCP 服务器</div>'}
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
              <button type="button" class="btn btn-ghost btn-xs" data-action="insert-prompt" data-text="${escapeHtml(p.text || '')}">填入</button>
            </div>
          `).join('')
        : '<div class="empty-hint">暂无模板，点击上方新增即可跨端共享</div>'}
    </div>
  `;

  return promptsHtml + skillsHtml + mcpHtml;
}
