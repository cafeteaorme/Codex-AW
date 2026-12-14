import { getConfig, getNetworkAddresses } from './config.mjs';

const PLACEHOLDER_SEGMENTS = new Set(['title', 'body', 'subtitle', 'content', '这里改成你自己的推送内容', '推送内容']);

function safeDecode(seg) {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

export function isBlockedBarkHost(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  // Block link-local / cloud metadata IPv4 169.254.0.0/16 (including IPv4-mapped IPv6)
  const ipv4 = h.startsWith('::ffff:') ? h.slice(7) : h;
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(ipv4)) return true;
  if (/^0\.0\.0\.0$/.test(ipv4)) return true;
  // Block IPv6 link-local fe80::/10
  if (/^fe[89ab][0-9a-f]:/i.test(h)) return true;
  if (h === 'metadata.google.internal' || h === 'metadata') return true;
  return false;
}

function makeStatusError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

export function resolvePublicBaseUrl() {
  const cfg = getConfig();
  const explicit = String(cfg.publicBaseUrl || process.env.CODEX_LAN_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(explicit)) return explicit;

  const port = Number(process.env.CODEX_LAN_PORT || cfg.port || 8788);
  const addrs = getNetworkAddresses(port);
  const candidate = addrs.tailscale?.[0]?.url || addrs.lan?.[0]?.url || '';
  return candidate ? candidate.replace(/\/+$/, '') : '';
}

export function buildThreadDeepLink(threadId = '') {
  const base = resolvePublicBaseUrl();
  if (!base) return '';
  try {
    const u = new URL(base.endsWith('/') ? base : `${base}/`);
    if (threadId) {
      u.searchParams.set('thread', String(threadId));
    }
    return u.toString();
  } catch {
    return threadId ? `${base}/?thread=${encodeURIComponent(String(threadId))}` : base;
  }
}

export function normalizeBarkEndpoint(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    return null;
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  const segs = parsed.pathname.split('/').filter(Boolean);
  const extraParams = {};
  for (const [k, v] of parsed.searchParams.entries()) {
    const kl = k.toLowerCase();
    if (kl === 'group' && String(v).toLowerCase() === 'example') continue;
    if (kl === 'title' || kl === 'body' || kl === 'subtitle') continue;
    if (v !== '') extraParams[k] = v;
  }

  // Case A: Explicit /push endpoint (e.g. https://api.day.app/push)
  if (segs.length >= 1 && segs[segs.length - 1].toLowerCase() === 'push') {
    return {
      endpoint: `${parsed.origin}/${segs.join('/')}`,
      deviceKey: extraParams.device_key || '',
      extraParams,
      isPushApi: true,
    };
  }

  // Case B: Standard https://api.day.app/<DEVICE_KEY>[/title/body?...]
  if (segs.length >= 1) {
    const deviceKey = safeDecode(segs[0]);
    const rest = segs.slice(1).map((s) => safeDecode(s).toLowerCase());
    const looksLikeStandardKeyUrl = segs.length === 1
      || (segs.length <= 4 && rest.every((s) => PLACEHOLDER_SEGMENTS.has(s)));
    if (looksLikeStandardKeyUrl) {
      return {
        endpoint: `${parsed.origin}/${encodeURIComponent(deviceKey)}`,
        deviceKey,
        extraParams,
        isPushApi: false,
      };
    }
  }

  return {
    endpoint: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`,
    deviceKey: '',
    extraParams,
    isPushApi: false,
  };
}

function buildBarkPayload({ title, body, group, sound, url, extraParams = {}, deviceKey = '', isPushApi = false }) {
  const cleanTitle = String(title || 'Codex AW').trim().slice(0, 120);
  const cleanBody = String(body || '').trim().slice(0, 1000) || cleanTitle;
  const payload = {
    ...extraParams,
    title: cleanTitle,
    body: cleanBody,
    group: group || extraParams.group || 'Codex AW',
    sound: sound || extraParams.sound || 'bell',
  };
  if (url) payload.url = url;
  if (isPushApi && deviceKey && !payload.device_key) {
    payload.device_key = deviceKey;
  }
  if (payload.ttl !== undefined) {
    const n = Number(payload.ttl);
    if (Number.isFinite(n) && n > 0) payload.ttl = n;
    else delete payload.ttl;
  }
  return payload;
}

export async function sendBark({ title, body, group = 'Codex AW', url = '', sound = '' }) {
  const cfg = getConfig();
  const bark = cfg.bark || {};
  if (!bark.enabled || !bark.url) return { sent: false, reason: 'disabled' };

  const target = normalizeBarkEndpoint(bark.url);
  if (!target) {
    return { sent: false, reason: 'invalid_url' };
  }

  try {
    const payload = buildBarkPayload({
      title,
      body,
      group,
      sound: sound || bark.sound || 'bell',
      url,
      extraParams: target.extraParams,
      deviceKey: target.deviceKey,
      isPushApi: target.isPushApi,
    });

    const parsedEndpoint = new URL(target.endpoint);
    if (isBlockedBarkHost(parsedEndpoint.hostname)) {
      return { sent: false, reason: 'blocked_host' };
    }

    const res = await fetch(target.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(6000),
    });
    const ok = res.ok;
    const status = res.status;
    await res.body?.cancel().catch(() => {});
    return { sent: ok, status };
  } catch (err) {
    return { sent: false, error: err?.message || String(err) };
  }
}

export async function notifyCodexEvent(kind, { title, body, url = '', threadId = '' } = {}) {
  const cfg = getConfig();
  const bark = cfg.bark || {};
  if (!bark.enabled || !bark.url) return { sent: false, reason: 'disabled' };

  const events = bark.events && typeof bark.events === 'object' ? bark.events : {};
  const flagMap = {
    complete: typeof events.complete === 'boolean' ? events.complete : bark.notifyOnComplete !== false,
    approval: typeof events.approval === 'boolean' ? events.approval : bark.notifyOnApproval !== false,
    user_input: typeof events.user_input === 'boolean' ? events.user_input : bark.notifyOnUserInput !== false,
    error: typeof events.error === 'boolean' ? events.error : bark.notifyOnError !== false,
  };
  if (kind in flagMap && !flagMap[kind]) {
    return { sent: false, reason: `muted:${kind}` };
  }

  const targetUrl = String(url || '').trim() || buildThreadDeepLink(threadId);

  return sendBark({
    title: title || 'Codex AW',
    body: body || title || 'Codex 状态更新',
    group: 'Codex AW',
    url: targetUrl,
    sound: bark.sound || 'bell',
  });
}

export async function testBark(customUrl, sound = 'bell') {
  const target = normalizeBarkEndpoint(customUrl);
  if (!target) {
    throw makeStatusError('Bark 地址需以 https:// 或 http:// 开头', 400);
  }
  const parsedEndpoint = new URL(target.endpoint);
  if (isBlockedBarkHost(parsedEndpoint.hostname)) {
    throw makeStatusError('禁止向链路本地或元数据保留地址发送 Bark 测试请求', 400);
  }
  const payload = buildBarkPayload({
    title: 'Codex AW',
    body: 'Bark 推送测试成功！任务完成、等待审批、需要输入或发生异常时将实时推送摘要。',
    group: 'Codex AW',
    url: resolvePublicBaseUrl(),
    sound,
    extraParams: target.extraParams,
    deviceKey: target.deviceKey,
    isPushApi: target.isPushApi,
  });
  const res = await fetch(target.endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000),
  });
  const ok = res.ok;
  const status = res.status;
  await res.body?.cancel().catch(() => {});
  if (!ok) {
    throw makeStatusError(`Bark 返回 HTTP ${status}`, 502);
  }
  return { ok: true, normalizedEndpoint: target.endpoint };
}
