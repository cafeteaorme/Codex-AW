import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 6000;
const GIT_MAX_BUFFER = 4 * 1024 * 1024;
const MAX_DIFF_CHARS = 120 * 1024;
const MAX_UNTRACKED_PREVIEW_BYTES = 32 * 1024;
const MAX_UNTRACKED_STAT_BYTES = 512 * 1024;
const MAX_UNTRACKED_STAT_FILES = 60;

async function runGit(args, cwd, timeout = GIT_TIMEOUT_MS) {
  try {
    const { stdout, stderr } = await execFileAsync(
      'git',
      ['-c', 'core.quotepath=false', ...args],
      {
        cwd,
        timeout,
        maxBuffer: GIT_MAX_BUFFER,
        windowsHide: true,
        encoding: 'utf8',
        env: { ...process.env, LC_ALL: 'C', LANG: 'C', GIT_OPTIONAL_LOCKS: '0' },
      },
    );
    return { ok: true, timedOut: false, stdout: stdout || '', stderr: stderr || '' };
  } catch (err) {
    const timedOut = Boolean(err?.killed || err?.code === 'ETIMEDOUT');
    return {
      ok: false,
      timedOut,
      error: err?.message || String(err),
      stdout: typeof err?.stdout === 'string' ? err.stdout : '',
      stderr: typeof err?.stderr === 'string' ? err.stderr : '',
    };
  }
}

function realpathSafe(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function isInsideRoot(rootDir, targetPath) {
  const normRoot = path.resolve(rootDir);
  const normTarget = path.resolve(targetPath);
  if (normTarget === normRoot) return true;
  if (normTarget.startsWith(normRoot + path.sep)) return true;
  // Also allow matching via canonical realpath (e.g. /var vs /private/var on macOS)
  const realRoot = realpathSafe(normRoot);
  const realTarget = realpathSafe(normTarget);
  if (realTarget === realRoot) return true;
  return realTarget.startsWith(realRoot + path.sep);
}

function isRealPathInsideRoot(rootDir, targetPath) {
  const realRoot = realpathSafe(rootDir);
  const normTarget = path.resolve(targetPath);
  try {
    const lst = fs.lstatSync(normTarget);
    if (lst.isSymbolicLink()) return false;
    const realTarget = fs.realpathSync(normTarget);
    return realTarget === realRoot || realTarget.startsWith(realRoot + path.sep);
  } catch {
    return isInsideRoot(realRoot, normTarget);
  }
}

function sanitizeRelFile(repoRoot, rawFile, baseCwd = '') {
  const raw = String(rawFile || '').trim();
  if (!raw || raw.includes('\0')) return '';
  const realRoot = realpathSafe(repoRoot);
  const normRoot = path.resolve(repoRoot);

  // Support absolute paths inside repoRoot
  if (path.isAbsolute(raw)) {
    const abs = path.resolve(raw);
    const realAbs = realpathSafe(abs);
    if (realAbs !== realRoot && realAbs.startsWith(realRoot + path.sep)) {
      return path.relative(realRoot, realAbs).split(path.sep).join('/');
    }
    if (abs !== normRoot && abs.startsWith(normRoot + path.sep)) {
      return path.relative(normRoot, abs).split(path.sep).join('/');
    }
    return '';
  }

  const cleaned = raw.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleaned) return '';

  // Support paths relative to subdirectory baseCwd as well as repoRoot (normalize both via realpath for macOS /var -> /private/var)
  const candidates = [];
  const fromRoot = path.resolve(realRoot, cleaned);
  if (baseCwd) {
    const realBase = realpathSafe(baseCwd);
    if (realBase !== realRoot && realBase.startsWith(realRoot + path.sep)) {
      const fromSub = path.resolve(realBase, cleaned);
      if (fromSub !== realRoot && fromSub.startsWith(realRoot + path.sep)) {
        if (fs.existsSync(fromSub) && !fs.existsSync(fromRoot)) {
          candidates.push(fromSub);
        } else {
          candidates.push(fromRoot, fromSub);
        }
      }
    }
  }
  if (!candidates.includes(fromRoot)) candidates.push(fromRoot);

  for (const abs of candidates) {
    if (abs === realRoot || !abs.startsWith(realRoot + path.sep)) continue;
    const rel = path.relative(realRoot, abs);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      return rel.split(path.sep).join('/');
    }
  }
  return '';
}

async function resolveRepoRoot(cwd) {
  const raw = String(cwd || '').trim();
  if (!raw) return { cwd: '', repoRoot: '', timedOut: false };
  const resolved = path.resolve(raw);
  try {
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      return { cwd: resolved, repoRoot: '', timedOut: false };
    }
  } catch {
    return { cwd: resolved, repoRoot: '', timedOut: false };
  }
  const top = await runGit(['rev-parse', '--show-toplevel'], resolved);
  if (top.timedOut) {
    return { cwd: resolved, repoRoot: '', timedOut: true, error: top.error || 'Git timeout' };
  }
  if (!top.ok || !top.stdout.trim()) {
    return { cwd: resolved, repoRoot: '', timedOut: false };
  }
  return { cwd: resolved, repoRoot: path.resolve(top.stdout.trim()), timedOut: false };
}

function parsePorcelainBranch(headerLine) {
  const line = String(headerLine || '').replace(/^##\s*/, '').trim();
  let branch = '';
  let ahead = 0;
  let behind = 0;

  if (!line) return { branch, ahead, behind };

  const unbornMatch = line.match(/^(?:No commits yet on|Initial commit on)\s+(.+)$/i);
  if (unbornMatch) {
    return { branch: unbornMatch[1].trim(), ahead: 0, behind: 0 };
  }

  if (line.startsWith('HEAD (no branch)')) {
    return { branch: 'HEAD', ahead: 0, behind: 0 };
  }

  const bracketMatch = line.match(/\[([^\]]+)\]\s*$/);
  if (bracketMatch) {
    const info = bracketMatch[1];
    const aheadM = info.match(/ahead\s+(\d+)/i);
    const behindM = info.match(/behind\s+(\d+)/i);
    if (aheadM) ahead = Number(aheadM[1]) || 0;
    if (behindM) behind = Number(behindM[1]) || 0;
  }

  const beforeBracket = bracketMatch ? line.slice(0, bracketMatch.index).trim() : line;
  const dotsIdx = beforeBracket.indexOf('...');
  branch = dotsIdx >= 0 ? beforeBracket.slice(0, dotsIdx).trim() : beforeBracket.trim();
  return { branch, ahead, behind };
}

function mapPorcelainStatus(x, y) {
  if (x === '?' && y === '?') {
    return { status: '?', staged: false, unstaged: true };
  }
  const staged = x !== ' ' && x !== '?';
  const unstaged = y !== ' ' && y !== '?';
  let status = 'M';
  if (x === 'R' || y === 'R') status = 'R';
  else if (x === 'D' || y === 'D') status = 'D';
  else if (x === 'A' || y === 'A' || x === 'C') status = 'A';
  else status = 'M';
  return { status, staged, unstaged };
}

function parseNumstatZ(stdout) {
  const map = new Map();
  if (!stdout) return map;
  const tokens = stdout.split('\0');
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!tok) continue;
    const parts = tok.split('\t');
    if (parts.length < 3) continue;
    const added = parts[0] === '-' ? 0 : (Number(parts[0]) || 0);
    const removed = parts[1] === '-' ? 0 : (Number(parts[1]) || 0);
    let filePath = parts.slice(2).join('\t');
    if (filePath === '' && i + 2 < tokens.length) {
      // Rename/copy format under --numstat -z: "<add>\t<rem>\t\0<old>\0<new>\0"
      i += 2;
      filePath = tokens[i] || '';
    }
    if (!filePath) continue;
    const prev = map.get(filePath) || { added: 0, removed: 0 };
    map.set(filePath, {
      added: prev.added + added,
      removed: prev.removed + removed,
    });
  }
  return map;
}

function countUntrackedFileLines(repoRoot, relFile) {
  const abs = path.resolve(repoRoot, relFile);
  if (!isInsideRoot(repoRoot, abs) || !isRealPathInsideRoot(repoRoot, abs)) return 0;
  try {
    const st = fs.lstatSync(abs);
    if (!st.isFile() || st.size <= 0 || st.size > MAX_UNTRACKED_STAT_BYTES) return 0;
    const buf = fs.readFileSync(abs);
    const sample = buf.subarray(0, Math.min(buf.length, 4096));
    if (sample.includes(0)) return 0; // Binary file
    const text = buf.toString('utf8');
    if (!text) return 0;
    const lines = text.split(/\r?\n/);
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    return lines.length;
  } catch {
    return 0;
  }
}

function buildUntrackedDiff(repoRoot, relFile) {
  const abs = path.resolve(repoRoot, relFile);
  if (!isInsideRoot(repoRoot, abs) || !isRealPathInsideRoot(repoRoot, abs)) {
    return { diff: '', truncated: false, added: 0, removed: 0 };
  }
  let st;
  try {
    st = fs.lstatSync(abs);
  } catch {
    return { diff: '', truncated: false, added: 0, removed: 0 };
  }
  if (!st.isFile()) {
    return { diff: '', truncated: false, added: 0, removed: 0 };
  }

  let fd;
  let buf;
  let truncated = false;
  try {
    const readLen = Math.min(st.size, MAX_UNTRACKED_PREVIEW_BYTES + 1);
    buf = Buffer.alloc(readLen);
    fd = fs.openSync(abs, 'r');
    const bytesRead = fs.readSync(fd, buf, 0, readLen, 0);
    if (bytesRead > MAX_UNTRACKED_PREVIEW_BYTES || st.size > MAX_UNTRACKED_PREVIEW_BYTES) {
      truncated = true;
      buf = buf.subarray(0, Math.min(bytesRead, MAX_UNTRACKED_PREVIEW_BYTES));
    } else {
      buf = buf.subarray(0, bytesRead);
    }
  } catch {
    return { diff: '', truncated: false, added: 0, removed: 0 };
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }

  const probe = buf.subarray(0, Math.min(buf.length, 4096));
  if (probe.includes(0)) {
    const diff = [
      `diff --git a/${relFile} b/${relFile}`,
      'new file mode 100644',
      `Binary file ${relFile} (${st.size} bytes, untracked)`,
    ].join('\n');
    return { diff, truncated: false, added: 0, removed: 0 };
  }

  const text = buf.toString('utf8');
  const lines = text.length > 0 ? text.split(/\r?\n/) : [];
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  const header = [
    `diff --git a/${relFile} b/${relFile}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${relFile}`,
    `@@ -0,0 +1,${lines.length} @@`,
  ];
  const body = lines.map((l) => `+${l}`);
  let diff = [...header, ...body].join('\n');
  if (truncated) {
    diff += '\n... (未跟踪文件预览已截断至 32KB)';
  }
  return { diff, truncated, added: lines.length, removed: 0 };
}

function countDiffAddedRemoved(diffText) {
  let added = 0;
  let removed = 0;
  if (!diffText) return { added, removed };
  const lines = diffText.split('\n');
  for (const line of lines) {
    if (line.startsWith('+++ ') || line.startsWith('--- ')) continue;
    if (line.startsWith('+')) added += 1;
    else if (line.startsWith('-')) removed += 1;
  }
  return { added, removed };
}

export async function getGitStatus(cwd) {
  const { cwd: resolvedCwd, repoRoot, timedOut } = await resolveRepoRoot(cwd);
  if (timedOut) {
    return {
      ok: false,
      timedOut: true,
      error: 'Git 仓库检测超时',
      isGitRepo: false,
      cwd: resolvedCwd,
      repoRoot: '',
      branch: '',
      ahead: 0,
      behind: 0,
      clean: true,
      totalAdded: 0,
      totalRemoved: 0,
      files: [],
    };
  }
  if (!repoRoot) {
    return {
      ok: true,
      isGitRepo: false,
      cwd: resolvedCwd,
      repoRoot: '',
      branch: '',
      ahead: 0,
      behind: 0,
      clean: true,
      totalAdded: 0,
      totalRemoved: 0,
      files: [],
    };
  }

  const [statusRes, headNumRes] = await Promise.all([
    runGit(['status', '--porcelain=v1', '-b', '-uall', '-z'], repoRoot),
    runGit(['diff', 'HEAD', '--numstat', '-z'], repoRoot),
  ]);

  if (statusRes.timedOut || headNumRes.timedOut) {
    return {
      ok: false,
      timedOut: true,
      error: 'Git 状态查询超时',
      isGitRepo: true,
      cwd: resolvedCwd,
      repoRoot,
      branch: '',
      ahead: 0,
      behind: 0,
      clean: true,
      totalAdded: 0,
      totalRemoved: 0,
      files: [],
    };
  }

  if (!statusRes.ok) {
    return {
      ok: false,
      timedOut: false,
      error: statusRes.error || 'Git 状态查询失败',
      isGitRepo: true,
      cwd: resolvedCwd,
      repoRoot,
      branch: '',
      ahead: 0,
      behind: 0,
      clean: true,
      totalAdded: 0,
      totalRemoved: 0,
      files: [],
    };
  }

  let statMap;
  if (headNumRes.ok) {
    // Use `git diff HEAD --numstat -z` so staged+unstaged changes on the same file are never double-counted
    statMap = parseNumstatZ(headNumRes.stdout);
  } else {
    // Fallback for unborn repo (no HEAD commit yet)
    const [unstagedNumRes, stagedNumRes] = await Promise.all([
      runGit(['diff', '--numstat', '-z'], repoRoot),
      runGit(['diff', '--cached', '--numstat', '-z'], repoRoot),
    ]);
    statMap = parseNumstatZ(stagedNumRes.stdout);
    const unstagedMap = parseNumstatZ(unstagedNumRes.stdout);
    for (const [fp, u] of unstagedMap.entries()) {
      const prev = statMap.get(fp) || { added: 0, removed: 0 };
      statMap.set(fp, { added: prev.added + u.added, removed: prev.removed + u.removed });
    }
  }

  const tokens = statusRes.stdout.split('\0');
  let branch = '';
  let ahead = 0;
  let behind = 0;
  const files = [];
  let untrackedCounted = 0;

  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry) continue;
    if (entry.startsWith('## ')) {
      const b = parsePorcelainBranch(entry);
      branch = b.branch;
      ahead = b.ahead;
      behind = b.behind;
      continue;
    }
    if (entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    const filePath = entry.slice(3);
    if ((x === 'R' || x === 'C' || y === 'R' || y === 'C') && i + 1 < tokens.length) {
      // Skip original path token in -z rename record
      i += 1;
    }
    if (!filePath || filePath.endsWith('/')) continue;

    const { status, staged, unstaged } = mapPorcelainStatus(x, y);
    const fStat = statMap.get(filePath) || { added: 0, removed: 0 };
    let added = fStat.added;
    const removed = fStat.removed;

    if (status === '?' && added === 0 && untrackedCounted < MAX_UNTRACKED_STAT_FILES) {
      untrackedCounted += 1;
      added = countUntrackedFileLines(repoRoot, filePath);
    }

    files.push({
      path: filePath,
      status,
      staged,
      unstaged,
      added,
      removed,
    });
  }

  if (branch === 'HEAD') {
    const shortRes = await runGit(['rev-parse', '--short', 'HEAD'], repoRoot);
    if (shortRes.ok && shortRes.stdout.trim()) {
      branch = `HEAD@${shortRes.stdout.trim()}`;
    }
  }

  let totalAdded = 0;
  let totalRemoved = 0;
  for (const f of files) {
    totalAdded += f.added;
    totalRemoved += f.removed;
  }

  return {
    ok: true,
    isGitRepo: true,
    cwd: resolvedCwd,
    repoRoot,
    branch,
    ahead,
    behind,
    clean: files.length === 0,
    totalAdded,
    totalRemoved,
    files,
  };
}

export async function getGitDiff(cwd, file = '') {
  const rawFile = String(file || '').trim();
  const { cwd: resolvedCwd, repoRoot, timedOut } = await resolveRepoRoot(cwd);
  if (timedOut) {
    return {
      ok: false,
      timedOut: true,
      error: 'Git 仓库检测超时',
      isGitRepo: false,
      branch: '',
      file: rawFile,
      diff: '',
      truncated: false,
      added: 0,
      removed: 0,
    };
  }
  if (!repoRoot) {
    return {
      ok: true,
      isGitRepo: false,
      branch: '',
      file: rawFile,
      diff: '',
      truncated: false,
      added: 0,
      removed: 0,
    };
  }

  const [branchRes, headRes] = await Promise.all([
    runGit(['rev-parse', '--abbrev-ref', 'HEAD'], repoRoot),
    runGit(['rev-parse', '--verify', '--quiet', 'HEAD'], repoRoot),
  ]);
  if (branchRes.timedOut || headRes.timedOut) {
    return {
      ok: false,
      timedOut: true,
      error: 'Git Diff 查询超时',
      isGitRepo: true,
      branch: '',
      file: rawFile,
      diff: '',
      truncated: false,
      added: 0,
      removed: 0,
    };
  }
  let branch = branchRes.ok ? branchRes.stdout.trim() : '';
  if (branch === 'HEAD') {
    const shortRes = await runGit(['rev-parse', '--short', 'HEAD'], repoRoot);
    if (shortRes.ok && shortRes.stdout.trim()) branch = `HEAD@${shortRes.stdout.trim()}`;
  }
  const hasHead = headRes.ok && Boolean(headRes.stdout.trim());

  if (rawFile) {
    const cleanFile = sanitizeRelFile(repoRoot, rawFile, resolvedCwd);
    if (!cleanFile) {
      return {
        ok: true,
        isGitRepo: true,
        branch,
        file: rawFile,
        diff: '',
        truncated: false,
        added: 0,
        removed: 0,
      };
    }

    const stRes = await runGit(['status', '--porcelain=v1', '-z', '--', cleanFile], repoRoot);
    const firstTok = stRes.ok ? stRes.stdout.split('\0')[0] || '' : '';
    if (firstTok.startsWith('?? ')) {
      const preview = buildUntrackedDiff(repoRoot, cleanFile);
      return {
        ok: true,
        isGitRepo: true,
        branch,
        file: cleanFile,
        diff: preview.diff,
        truncated: preview.truncated,
        added: preview.added,
        removed: preview.removed,
      };
    }

    let diffText = '';
    if (hasHead) {
      const dRes = await runGit(['diff', 'HEAD', '--', cleanFile], repoRoot);
      diffText = dRes.stdout || '';
    } else {
      const [stagedRes, unstagedRes] = await Promise.all([
        runGit(['diff', '--cached', '--', cleanFile], repoRoot),
        runGit(['diff', '--', cleanFile], repoRoot),
      ]);
      diffText = [stagedRes.stdout, unstagedRes.stdout].filter(Boolean).join('\n');
    }

    const { added, removed } = countDiffAddedRemoved(diffText);
    let truncated = false;
    if (diffText.length > MAX_DIFF_CHARS) {
      diffText = `${diffText.slice(0, MAX_DIFF_CHARS)}\n... (Diff 已截断至 120KB)`;
      truncated = true;
    }

    return {
      ok: true,
      isGitRepo: true,
      branch,
      file: cleanFile,
      diff: diffText,
      truncated,
      added,
      removed,
    };
  }

  // Whole-repo diff
  let diffText = '';
  if (hasHead) {
    const dRes = await runGit(['diff', 'HEAD'], repoRoot);
    diffText = dRes.stdout || '';
  } else {
    const [stagedRes, unstagedRes] = await Promise.all([
      runGit(['diff', '--cached'], repoRoot),
      runGit(['diff'], repoRoot),
    ]);
    diffText = [stagedRes.stdout, unstagedRes.stdout].filter(Boolean).join('\n');
  }

  // Include compact previews for up to 5 untracked files when space remains
  if (diffText.length < MAX_DIFF_CHARS * 0.75) {
    const stAll = await runGit(['status', '--porcelain=v1', '-uall', '-z'], repoRoot);
    if (stAll.ok && stAll.stdout) {
      const untracked = stAll.stdout
        .split('\0')
        .filter((tok) => tok.startsWith('?? '))
        .map((tok) => tok.slice(3))
        .filter((fp) => fp && !fp.endsWith('/'))
        .slice(0, 5);
      for (const uf of untracked) {
        if (diffText.length >= MAX_DIFF_CHARS) break;
        const preview = buildUntrackedDiff(repoRoot, uf);
        if (preview.diff) {
          diffText = diffText ? `${diffText}\n${preview.diff}` : preview.diff;
        }
      }
    }
  }

  const { added, removed } = countDiffAddedRemoved(diffText);
  let truncated = false;
  if (diffText.length > MAX_DIFF_CHARS) {
    diffText = `${diffText.slice(0, MAX_DIFF_CHARS)}\n... (Diff 已截断至 120KB)`;
    truncated = true;
  }

  return {
    ok: true,
    isGitRepo: true,
    branch,
    file: '',
    diff: diffText,
    truncated,
    added,
    removed,
  };
}

export async function getCompactGitDiffSnippet(cwd, maxChars = 3000) {
  const cap = Math.max(400, Number(maxChars) || 3000);
  const status = await getGitStatus(cwd);
  if (!status.isGitRepo || status.clean) return '';

  const headerLines = [
    `# Git 分支: ${status.branch || 'HEAD'} (+${status.totalAdded}/-${status.totalRemoved}, ${status.files.length} 个文件变更)`,
  ];
  for (const f of status.files.slice(0, 15)) {
    headerLines.push(`- [${f.status}] ${f.path} (+${f.added}/-${f.removed})`);
  }
  if (status.files.length > 15) {
    headerLines.push(`- ... 另有 ${status.files.length - 15} 个变更文件`);
  }

  const header = headerLines.join('\n');
  if (header.length >= cap - 80) {
    return header.slice(0, cap);
  }

  const diffRes = await getGitDiff(cwd, '');
  const rawDiff = String(diffRes.diff || '').trim();
  if (!rawDiff) return header;

  const combined = `${header}\n\n${rawDiff}`;
  if (combined.length <= cap) return combined;
  const suffix = '\n... (diff 已截断)';
  return `${combined.slice(0, Math.max(0, cap - suffix.length))}${suffix}`;
}

export async function listGitWorkspaceFiles(cwd) {
  const { cwd: resolvedCwd, repoRoot } = await resolveRepoRoot(cwd);
  if (!repoRoot || !resolvedCwd) return null;
  const res = await runGit(['ls-files', '--cached', '--others', '--exclude-standard', '-z'], resolvedCwd, 2500);
  if (!res.ok) return null;
  return res.stdout.split('\0').filter(Boolean);
}
