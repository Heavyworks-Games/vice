import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { systemExe } from './fsUtil';
import type {
  GitChangedFile,
  GitDiffSummary,
  GitFolderStatus,
  GitWorktreeInfo,
} from '../../src/shared/types';

const execFileAsync = promisify(execFile);

interface CacheEntry {
  data: GitFolderStatus;
  fetchedAt: number;
}

const cache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 4000;

// ---------------------------------------------------------------------------
// Git executable resolution (binary-planting safe)
//
// `execFile('git', ..., { cwd })` on Windows searches the *cwd* before PATH, so a repo that
// ships its own `git.exe` would run as soon as the folder is selected (git:status is automatic).
// Resolve git once to an absolute path from PATH via System32\where.exe (run from a trusted
// directory) and only accept absolute, local .exe hits.
// ---------------------------------------------------------------------------

let resolvedGitPath: string | null = null;
let lastGitResolveFailAt = 0;
const GIT_RESOLVE_RETRY_MS = 60_000;

function isUsableGitExe(candidate: string): boolean {
  if (!candidate || !path.isAbsolute(candidate)) return false;
  if (candidate.startsWith('\\\\') || candidate.startsWith('//')) return false;
  if (path.extname(candidate).toLowerCase() !== '.exe') return false;
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

/** Absolute path to git.exe (Windows) or 'git' elsewhere; null when git is not installed. */
export function resolveGitExecutable(): string | null {
  if (process.platform !== 'win32') return 'git';
  if (resolvedGitPath) return resolvedGitPath;
  if (lastGitResolveFailAt && Date.now() - lastGitResolveFailAt < GIT_RESOLVE_RETRY_MS) return null;

  const candidates: string[] = [];
  const whereExe = systemExe('where.exe');
  try {
    // Run from System32 so where.exe's implicit "current directory first" lookup can't hit a
    // planted git.exe in a project folder.
    const out = execFileSync(whereExe, ['git'], {
      cwd: path.dirname(whereExe),
      encoding: 'utf8',
      windowsHide: true,
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    for (const line of out.split(/\r?\n/)) {
      const t = line.trim();
      if (t) candidates.push(t);
    }
  } catch {
    // where.exe exits non-zero when git is not on PATH
  }

  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const pfw = process.env.ProgramW6432 || pf;
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  candidates.push(
    path.join(pfw, 'Git', 'cmd', 'git.exe'),
    path.join(pf, 'Git', 'cmd', 'git.exe'),
    path.join(pf86, 'Git', 'cmd', 'git.exe'),
    path.join(localAppData, 'Programs', 'Git', 'cmd', 'git.exe'),
    path.join(os.homedir(), 'scoop', 'shims', 'git.exe')
  );

  for (const c of candidates) {
    if (isUsableGitExe(c)) {
      resolvedGitPath = path.resolve(c);
      return resolvedGitPath;
    }
  }
  lastGitResolveFailAt = Date.now();
  return null;
}

async function runGit(cwd: string, args: string[], timeout = 8000): Promise<string> {
  const gitExe = resolveGitExecutable();
  if (!gitExe) {
    throw new Error('Git executable not found. Install Git for Windows (https://git-scm.com).');
  }
  const { stdout } = await execFileAsync(gitExe, args, {
    cwd,
    timeout,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
  return stdout;
}

/** Common `-c` overrides: raw (unquoted) UTF-8 paths, and never run a repo-configured fsmonitor hook. */
const GIT_SAFE_CONFIG = ['-c', 'core.quotepath=false', '-c', 'core.fsmonitor=false'];

/**
 * Resolve a repo-relative file path coming from the renderer and make sure it stays inside
 * the repository root. Returns the normalized relative path (forward slashes) or throws.
 */
function toRepoRelative(root: string, filePath: string): string {
  if (!filePath || typeof filePath !== 'string' || filePath.includes('\0')) {
    throw new Error('Invalid file path.');
  }
  const rootAbs = path.resolve(root);
  const abs = path.resolve(rootAbs, filePath);
  const rel = path.relative(rootAbs, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('File path is outside the repository.');
  }
  return rel.split(path.sep).join('/');
}

export function invalidateGitCache(cwd: string): void {
  if (cwd) cache.delete(cwd.toLowerCase());
}

export async function getGitStatus(cwd: string, force = false): Promise<GitFolderStatus> {
  if (!cwd || !fs.existsSync(cwd)) {
    return { isRepo: false };
  }

  const key = cwd.toLowerCase();
  const cached = cache.get(key);
  if (!force && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.data;
  }

  try {
    const stdout = await runGit(cwd, [...GIT_SAFE_CONFIG, 'status', '--porcelain=2', '--branch'], 2500);

    let branch = '';
    let ahead = 0;
    let behind = 0;
    let staged = 0;
    let modified = 0;
    let untracked = 0;

    for (const line of stdout.split(/\r?\n/)) {
      if (!line) continue;
      if (line.startsWith('# branch.head ')) {
        branch = line.slice('# branch.head '.length).trim();
      } else if (line.startsWith('# branch.ab ')) {
        const m = line.match(/\+(\d+)\s+-(\d+)/);
        if (m) {
          ahead = Number(m[1]) || 0;
          behind = Number(m[2]) || 0;
        }
      } else if (line.startsWith('1 ') || line.startsWith('2 ')) {
        const xy = line.slice(2, 4);
        if (xy[0] && xy[0] !== '.') staged++;
        if (xy[1] && xy[1] !== '.') modified++;
      } else if (line.startsWith('u ')) {
        modified++;
      } else if (line.startsWith('? ')) {
        untracked++;
      }
    }

    const result: GitFolderStatus = {
      isRepo: true,
      branch: branch || 'HEAD',
      ahead,
      behind,
      staged,
      modified,
      untracked,
      dirty: staged + modified + untracked > 0,
    };

    cache.set(key, { data: result, fetchedAt: Date.now() });
    return result;
  } catch {
    const fallback: GitFolderStatus = { isRepo: false };
    cache.set(key, { data: fallback, fetchedAt: Date.now() });
    return fallback;
  }
}

/**
 * Parse `git status --porcelain=1 -z` output. Entries are NUL separated ("XY path");
 * rename/copy entries are followed by an extra NUL-terminated field holding the original path.
 * With -z git never C-quotes paths, so non-ASCII names (e.g. Turkish) come through verbatim.
 */
function parsePorcelainV1Z(stdout: string): Array<{ x: string; y: string; path: string }> {
  const out: Array<{ x: string; y: string; path: string }> = [];
  const parts = stdout.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry || entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    const filePath = entry.slice(3);
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      i++; // skip the "from" path field
    }
    out.push({ x, y, path: filePath });
  }
  return out;
}

export async function getGitDiffSummary(cwd: string): Promise<GitDiffSummary> {
  if (!cwd || !fs.existsSync(cwd)) {
    return { isRepo: false, files: [] };
  }
  try {
    const status = await getGitStatus(cwd, true);
    if (!status.isRepo) return { isRepo: false, files: [] };

    const stdout = await runGit(
      cwd,
      [...GIT_SAFE_CONFIG, 'status', '--porcelain=1', '-z', '-uall'],
      5000
    );
    const files: GitChangedFile[] = [];

    for (const { x, y, path: filePath } of parsePorcelainV1Z(stdout)) {
      if (x === '?' && y === '?') {
        files.push({ path: filePath, status: '?', staged: false, unstaged: true });
        continue;
      }
      if (x === '!' && y === '!') continue;

      const staged = x !== ' ' && x !== '?';
      const unstaged = y !== ' ' && y !== '?';
      const primaryCode = (staged ? x : y).toUpperCase();
      const statusChar: GitChangedFile['status'] =
        primaryCode === 'A'
          ? 'A'
          : primaryCode === 'D'
            ? 'D'
            : primaryCode === 'R'
              ? 'R'
              : 'M';

      files.push({ path: filePath, status: statusChar, staged, unstaged });
    }

    return {
      isRepo: true,
      branch: status.branch,
      ahead: status.ahead,
      behind: status.behind,
      files,
    };
  } catch (err) {
    return { isRepo: false, files: [], error: (err as Error).message };
  }
}

async function getRepoRoot(cwd: string): Promise<string> {
  try {
    const out = await runGit(cwd, ['rev-parse', '--show-toplevel'], 3000);
    return path.resolve(out.trim() || cwd);
  } catch {
    return cwd;
  }
}

export async function getGitFileDiff(
  cwd: string,
  filePath: string,
  staged = false
): Promise<string> {
  if (!cwd || !filePath) return '';
  try {
    const root = await getRepoRoot(cwd);
    const rel = toRepoRelative(root, filePath);
    const args = staged
      ? [...GIT_SAFE_CONFIG, 'diff', '--cached', '--no-color', '--', rel]
      : [...GIT_SAFE_CONFIG, 'diff', '--no-color', '--', rel];
    const diff = await runGit(root, args, 6000);
    if (diff.trim()) return diff;

    // If diff is empty, check if it's an untracked new file and synthesize a clean + diff
    const abs = path.join(root, rel);
    if (fs.existsSync(abs)) {
      const lst = fs.lstatSync(abs);
      // Never follow a symlink/junction out of the repo
      if (!lst.isFile()) return '';
      const stat = lst;
      if (stat.size > 512 * 1024) {
        return `--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,1 @@\n+[Binary or large file (${Math.round(stat.size / 1024)} KB)]`;
      }
      const raw = fs.readFileSync(abs, 'utf8');
      if (raw.includes('\u0000')) {
        return `--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,1 @@\n+[Binary file]`;
      }
      const lines = raw.replace(/\r\n/g, '\n').split('\n');
      return [
        `--- /dev/null`,
        `+++ b/${rel}`,
        `@@ -0,0 +1,${lines.length} @@`,
        ...lines.map((l) => `+${l}`),
      ].join('\n');
    }
    return '';
  } catch (err) {
    return `Error reading diff: ${(err as Error).message}`;
  }
}

export async function gitStageFile(
  cwd: string,
  filePath: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const root = await getRepoRoot(cwd);
    const args =
      filePath === 'ALL' ? ['add', '-A'] : ['add', '--', toRepoRelative(root, filePath)];
    await runGit(root, [...GIT_SAFE_CONFIG, ...args], 6000);
    invalidateGitCache(cwd);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export async function gitUnstageFile(
  cwd: string,
  filePath: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const root = await getRepoRoot(cwd);
    const args =
      filePath === 'ALL'
        ? ['reset', 'HEAD']
        : ['reset', 'HEAD', '--', toRepoRelative(root, filePath)];
    await runGit(root, [...GIT_SAFE_CONFIG, ...args], 6000);
    invalidateGitCache(cwd);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export async function gitDiscardFile(
  cwd: string,
  filePath: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const root = await getRepoRoot(cwd);
    const rel = toRepoRelative(root, filePath);
    // Untracked -> `git clean -f` (single file, never recursive); tracked -> `git checkout --`
    const st = await runGit(
      root,
      [...GIT_SAFE_CONFIG, 'status', '--porcelain=1', '-z', '--', rel],
      4000
    );
    const entries = parsePorcelainV1Z(st);
    const isUntracked = entries.length > 0 && entries.every((e) => e.x === '?' && e.y === '?');
    if (isUntracked) {
      await runGit(root, [...GIT_SAFE_CONFIG, 'clean', '-f', '--', rel], 6000);
    } else {
      await runGit(root, [...GIT_SAFE_CONFIG, 'checkout', '--', rel], 6000);
    }
    invalidateGitCache(cwd);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export async function gitCommit(
  cwd: string,
  message: string
): Promise<{ ok: boolean; error?: string }> {
  const msg = message.trim();
  if (!msg) return { ok: false, error: 'Commit message cannot be empty.' };
  try {
    await runGit(cwd, ['commit', '-m', msg], 15000);
    invalidateGitCache(cwd);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export async function gitPush(
  cwd: string
): Promise<{ ok: boolean; output?: string; error?: string }> {
  try {
    const output = await runGit(cwd, ['push'], 25000);
    invalidateGitCache(cwd);
    return { ok: true, output: output.trim() || 'Pushed successfully.' };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export async function gitListWorktrees(cwd: string): Promise<GitWorktreeInfo[]> {
  if (!cwd || !fs.existsSync(cwd)) return [];
  try {
    const stdout = await runGit(cwd, ['worktree', 'list', '--porcelain'], 4000);
    const items: GitWorktreeInfo[] = [];
    let cur: Partial<GitWorktreeInfo> = {};

    const pushCur = () => {
      if (cur.path) {
        items.push({
          path: path.normalize(cur.path),
          branch: cur.branch || 'detached',
          head: (cur.head || '').slice(0, 7),
          isMain: items.length === 0,
        });
      }
      cur = {};
    };

    for (const raw of stdout.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) {
        pushCur();
        continue;
      }
      if (line.startsWith('worktree ')) {
        cur.path = line.slice('worktree '.length).trim();
      } else if (line.startsWith('HEAD ')) {
        cur.head = line.slice('HEAD '.length).trim();
      } else if (line.startsWith('branch ')) {
        cur.branch = line.slice('branch '.length).replace(/^refs\/heads\//, '').trim();
      }
    }
    pushCur();
    return items;
  } catch {
    return [];
  }
}

export async function gitCreateWorktree(
  cwd: string,
  branchName: string
): Promise<{ ok: boolean; path?: string; branch?: string; error?: string }> {
  const cleanBranch = String(branchName || '').trim().replace(/\s+/g, '-');
  if (!cleanBranch) return { ok: false, error: 'Branch name is required.' };
  if (cleanBranch.startsWith('-')) return { ok: false, error: 'Branch name cannot start with "-".' };

  try {
    const repoTop = (await runGit(cwd, ['rev-parse', '--show-toplevel'], 3000)).trim();
    const repoName = path.basename(repoTop);
    const parentDir = path.dirname(repoTop);
    const slug = cleanBranch.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 40);
    const targetPath = path.join(parentDir, `${repoName}-wt-${slug}`);

    // Check if branch already exists
    let branchExists = false;
    try {
      await runGit(cwd, ['show-ref', '--verify', `refs/heads/${cleanBranch}`], 3000);
      branchExists = true;
    } catch {
      branchExists = false;
    }

    if (branchExists) {
      await runGit(cwd, ['worktree', 'add', targetPath, cleanBranch], 15000);
    } else {
      await runGit(cwd, ['worktree', 'add', '-b', cleanBranch, targetPath], 15000);
    }

    invalidateGitCache(cwd);
    return { ok: true, path: path.normalize(targetPath), branch: cleanBranch };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export async function gitRemoveWorktree(
  cwd: string,
  worktreePath: string,
  force = false
): Promise<{ ok: boolean; error?: string }> {
  try {
    // Only remove a (non-main) worktree that git itself reports for this repository
    const known = await gitListWorktrees(cwd);
    const target = path.resolve(String(worktreePath || '')).toLowerCase();
    const match = known.find((w) => !w.isMain && path.resolve(w.path).toLowerCase() === target);
    if (!match) {
      return { ok: false, error: 'Not a linked worktree of this repository.' };
    }
    const args = force
      ? ['worktree', 'remove', '--force', match.path]
      : ['worktree', 'remove', match.path];
    await runGit(cwd, args, 10000);
    invalidateGitCache(cwd);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}
