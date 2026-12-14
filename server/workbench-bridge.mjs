import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const HANDOFF_TTL_MS = 24 * 60 * 60 * 1000;
const HANDOFF_ID_RE = /^[a-zA-Z0-9_-]{4,96}$/;

function getSharedConfigDir() {
  return process.env.AW_SHARED_CONFIG_DIR
    ? path.resolve(process.env.AW_SHARED_CONFIG_DIR)
    : path.join(os.homedir(), '.config', 'aw-shared');
}

function getSharedConfigPath() {
  return path.join(getSharedConfigDir(), 'config.json');
}

function getHandoffsDir() {
  return path.join(getSharedConfigDir(), 'handoffs');
}

const CODEX_HOME = process.env.CODEX_HOME
  ? path.resolve(process.env.CODEX_HOME)
  : path.join(os.homedir(), '.codex');

const SKILL_ROOTS = [
  { source: 'codex', dir: path.join(CODEX_HOME, 'skills') },
  { source: 'agents', dir: path.join(os.homedir(), '.agents', 'skills') },
];

const DEFAULT_PROMPT_TEMPLATES = [
  {
    id: 'tpl-plan-first',
    title: '先对齐方案再动手',
    category: '规划',
    text: '先只读分析相关代码与约束，列出改动范围、边界条件和验证步骤，等我确认后再修改文件。',
  },
  {
    id: 'tpl-strict-review',
    title: '只读严格代码审查',
    category: '审查',
    text: '请以只读视角审查当前未提交改动，按 Blocker / Major / Minor 列出真实缺陷、文件路径与最小修复建议，不要修改无关代码。',
  },
  {
    id: 'tpl-test-fix',
    title: '运行测试并定位根因',
    category: '调试',
    text: '运行当前项目的测试与静态检查，找出所有失败项的根因并给出最小修复方案。',
  },
  {
    id: 'tpl-handoff',
    title: '整理阶段交接摘要',
    category: '协作',
    text: '请汇总当前会话已完成事项、改动文件清单、已跑验证与遗留风险，整理为简洁交接摘要。',
  },
];

function defaultWorkbenchConfig() {
  return {
    version: 1,
    pinnedCommands: ['/review', '/compact', '/diff'],
    favoriteCapabilities: [],
    customDescriptions: {},
    promptTemplates: DEFAULT_PROMPT_TEMPLATES,
    uiPrefs: {
      palette: 'obsidian',
      uiStyle: 'pokespire',
    },
  };
}

function readRawSharedConfig() {
  const cfgPath = getSharedConfigPath();
  try {
    if (!fs.existsSync(cfgPath)) return {};
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function writeRawSharedConfig(next) {
  const cfgDir = getSharedConfigDir();
  const cfgPath = getSharedConfigPath();
  try {
    if (!fs.existsSync(cfgDir)) {
      fs.mkdirSync(cfgDir, { recursive: true, mode: 0o700 });
    }
    const tmp = `${cfgPath}.tmp.${process.pid}.${crypto.randomBytes(2).toString('hex')}`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, cfgPath);
    return true;
  } catch {
    return false;
  }
}

export function loadSharedWorkbenchConfig() {
  const base = defaultWorkbenchConfig();
  const cfgPath = getSharedConfigPath();
  try {
    if (!fs.existsSync(cfgPath)) return base;
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    if (!raw || typeof raw !== 'object') return base;
    return {
      version: 1,
      pinnedCommands: Array.isArray(raw.pinnedCommands)
        ? raw.pinnedCommands
        : base.pinnedCommands,
      favoriteCapabilities: Array.isArray(raw.favoriteCapabilities) ? raw.favoriteCapabilities : [],
      customDescriptions: raw.customDescriptions && typeof raw.customDescriptions === 'object'
        ? raw.customDescriptions
        : {},
      promptTemplates: Array.isArray(raw.promptTemplates)
        ? raw.promptTemplates
        : base.promptTemplates,
      uiPrefs: raw.uiPrefs && typeof raw.uiPrefs === 'object' ? raw.uiPrefs : base.uiPrefs,
      pinnedWorkspaces: Array.isArray(raw.pinnedWorkspaces) ? raw.pinnedWorkspaces : undefined,
      pinnedWorkspacesUpdatedAt: typeof raw.pinnedWorkspacesUpdatedAt === 'string' ? raw.pinnedWorkspacesUpdatedAt : '',
      bark: raw.bark && typeof raw.bark === 'object' ? raw.bark : undefined,
      barkUpdatedAt: typeof raw.barkUpdatedAt === 'string' ? raw.barkUpdatedAt : '',
    };
  } catch {
    return base;
  }
}

export function saveSharedWorkbenchConfig(patch = {}) {
  const raw = readRawSharedConfig();
  const cur = loadSharedWorkbenchConfig();
  const next = {
    ...raw,
    version: 1,
    pinnedCommands: Array.isArray(patch.pinnedCommands) ? patch.pinnedCommands.slice(0, 12) : cur.pinnedCommands,
    favoriteCapabilities: Array.isArray(patch.favoriteCapabilities)
      ? patch.favoriteCapabilities.slice(0, 60)
      : cur.favoriteCapabilities,
    customDescriptions: patch.customDescriptions && typeof patch.customDescriptions === 'object'
      ? { ...cur.customDescriptions, ...patch.customDescriptions }
      : cur.customDescriptions,
    promptTemplates: Array.isArray(patch.promptTemplates)
      ? patch.promptTemplates.slice(0, 80)
      : cur.promptTemplates,
    uiPrefs: patch.uiPrefs && typeof patch.uiPrefs === 'object'
      ? { ...cur.uiPrefs, ...patch.uiPrefs }
      : cur.uiPrefs,
  };
  if (Array.isArray(patch.pinnedWorkspaces)) {
    next.pinnedWorkspaces = patch.pinnedWorkspaces.slice(0, 30);
    next.pinnedWorkspacesUpdatedAt = patch.pinnedWorkspacesUpdatedAt || new Date().toISOString();
  }
  if (patch.bark && typeof patch.bark === 'object') {
    next.bark = {
      ...(raw.bark && typeof raw.bark === 'object' ? raw.bark : {}),
      enabled: Boolean(patch.bark.enabled),
      url: String(patch.bark.url || '').trim(),
      sound: String(patch.bark.sound || 'bell').trim(),
    };
    next.barkUpdatedAt = patch.barkUpdatedAt || new Date().toISOString();
  }
  writeRawSharedConfig(next);
  return next;
}

export function readSharedSyncFields() {
  const raw = readRawSharedConfig();
  return {
    pinnedWorkspaces: Array.isArray(raw.pinnedWorkspaces) ? raw.pinnedWorkspaces : null,
    pinnedWorkspacesUpdatedAt: typeof raw.pinnedWorkspacesUpdatedAt === 'string' ? raw.pinnedWorkspacesUpdatedAt : '',
    bark: raw.bark && typeof raw.bark === 'object' ? raw.bark : null,
    barkUpdatedAt: typeof raw.barkUpdatedAt === 'string' ? raw.barkUpdatedAt : '',
  };
}

export function writeSharedPinnedWorkspaces(pinnedWorkspaces, updatedAt = new Date().toISOString()) {
  if (!Array.isArray(pinnedWorkspaces)) return false;
  const raw = readRawSharedConfig();
  return writeRawSharedConfig({
    ...raw,
    pinnedWorkspaces: pinnedWorkspaces.slice(0, 30),
    pinnedWorkspacesUpdatedAt: updatedAt,
  });
}

export function writeSharedBarkConfig(bark, updatedAt = new Date().toISOString()) {
  if (!bark || typeof bark !== 'object') return false;
  const raw = readRawSharedConfig();
  return writeRawSharedConfig({
    ...raw,
    bark: {
      ...(raw.bark && typeof raw.bark === 'object' ? raw.bark : {}),
      enabled: Boolean(bark.enabled),
      url: String(bark.url || '').trim(),
      sound: String(bark.sound || 'bell').trim(),
    },
    barkUpdatedAt: updatedAt,
  });
}

export function pruneExpiredHandoffs(dir = getHandoffsDir()) {
  let pruned = 0;
  try {
    if (!fs.existsSync(dir)) return 0;
    const now = Date.now();
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
      const fp = path.join(dir, ent.name);
      try {
        const st = fs.statSync(fp);
        if (now - st.mtimeMs > HANDOFF_TTL_MS) {
          fs.unlinkSync(fp);
          pruned += 1;
        }
      } catch {}
    }
  } catch {}
  return pruned;
}

export function writeHandoffRecord(record) {
  if (!record || typeof record !== 'object') {
    const err = new Error('无效的交接数据');
    err.status = 400;
    throw err;
  }
  const id = String(record.id || '').trim();
  if (!HANDOFF_ID_RE.test(id)) {
    const err = new Error('无效的交接 ID');
    err.status = 400;
    throw err;
  }
  const dir = getHandoffsDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  pruneExpiredHandoffs(dir);
  const fp = path.join(dir, `${id}.json`);
  const tmp = `${fp}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, fp);
  return record;
}

export function readHandoffRecord(id) {
  const cleanId = String(id || '').trim();
  if (!HANDOFF_ID_RE.test(cleanId)) return null;
  const fp = path.join(getHandoffsDir(), `${cleanId}.json`);
  try {
    if (!fs.existsSync(fp)) return null;
    const st = fs.statSync(fp);
    if (Date.now() - st.mtimeMs > HANDOFF_TTL_MS) {
      try { fs.unlinkSync(fp); } catch {}
      return null;
    }
    const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
    if (!raw || typeof raw !== 'object') return null;
    const createdMs = Date.parse(raw.createdAt || '');
    if (Number.isFinite(createdMs) && Date.now() - createdMs > HANDOFF_TTL_MS) {
      try { fs.unlinkSync(fp); } catch {}
      return null;
    }
    return raw;
  } catch {
    return null;
  }
}

export function addPromptTemplate({ id = '', title = '', category = '常用', text = '' } = {}) {
  const cleanTitle = String(title || '').trim().slice(0, 80);
  const cleanText = String(text || '').trim().slice(0, 4000);
  const cleanCat = String(category || '常用').trim().slice(0, 24) || '常用';
  if (!cleanTitle || !cleanText) {
    throw new Error('模板标题与内容不能为空');
  }
  const cfg = loadSharedWorkbenchConfig();
  const tplId = String(id || '').trim() || `tpl-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const list = [...(cfg.promptTemplates || [])];
  const idx = list.findIndex((t) => t && t.id === tplId);
  const entry = { id: tplId, title: cleanTitle, category: cleanCat, text: cleanText };
  if (idx >= 0) {
    list[idx] = entry;
  } else {
    list.unshift(entry);
  }
  saveSharedWorkbenchConfig({ promptTemplates: list });
  return entry;
}

export function deletePromptTemplate(id) {
  if (!id) return false;
  const cfg = loadSharedWorkbenchConfig();
  const before = cfg.promptTemplates || [];
  const after = before.filter((t) => t && t.id !== id);
  if (after.length === before.length) return false;
  saveSharedWorkbenchConfig({ promptTemplates: after });
  return true;
}

function parseFrontmatter(md = '') {
  const m = String(md).match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  const out = {};
  let cur = null;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (kv) {
      cur = kv[1];
      const v = kv[2].trim();
      out[cur] = (v === '>-' || v === '|' || v === '>') ? '' : v.replace(/^["']|["']$/g, '');
    } else if (cur && /^\s+/.test(line)) {
      out[cur] = `${out[cur] ? `${out[cur]} ` : ''}${line.trim()}`;
    }
  }
  return out;
}

function scanSkillsDirectory(rootDir, source, seen, favSet, customDesc) {
  const found = [];
  let entries = [];
  try {
    if (!fs.existsSync(rootDir)) return found;
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return found;
  }

  for (const ent of entries) {
    if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
    const skillDir = path.join(rootDir, ent.name);
    const skillMd = path.join(skillDir, 'SKILL.md');
    let rawMd = '';
    try {
      if (!fs.existsSync(skillMd)) continue;
      rawMd = fs.readFileSync(skillMd, 'utf8');
    } catch {
      continue;
    }
    const fm = parseFrontmatter(rawMd);
    const id = String(fm.name || ent.name).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const description = customDesc[id] || String(fm.description || '').trim() || '本地 Codex 技能';
    found.push({
      id,
      name: id,
      source,
      path: skillMd,
      dir: skillDir,
      description,
      favorite: favSet.has(id),
      quickPrompt: `$${id} `,
    });
  }
  return found;
}

export function listLocalSkills(workspacePath = '') {
  const cfg = loadSharedWorkbenchConfig();
  const favSet = new Set(cfg.favoriteCapabilities || []);
  const customDesc = cfg.customDescriptions || {};
  const seen = new Set();
  const skills = [];

  if (workspacePath) {
    const wsSkillsDir = path.join(path.resolve(workspacePath), '.codex', 'skills');
    skills.push(...scanSkillsDirectory(wsSkillsDir, 'workspace', seen, favSet, customDesc));
  }

  for (const root of SKILL_ROOTS) {
    skills.push(...scanSkillsDirectory(root.dir, root.source, seen, favSet, customDesc));
  }

  skills.sort((a, b) => {
    if (a.source === 'workspace' && b.source !== 'workspace') return -1;
    if (b.source === 'workspace' && a.source !== 'workspace') return 1;
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    return a.id.localeCompare(b.id);
  });

  return skills;
}

export function getWorkbenchState(workspacePath = '') {
  const cfg = loadSharedWorkbenchConfig();
  const localSkills = listLocalSkills(workspacePath);
  return {
    workspacePath: workspacePath || '',
    pinnedCommands: cfg.pinnedCommands,
    promptTemplates: cfg.promptTemplates,
    localSkills,
    uiPrefs: cfg.uiPrefs,
  };
}
