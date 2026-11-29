import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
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

async function runGit(cwd: string, args: string[], timeout = 8000): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    timeout,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
  return stdout;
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
    const stdout = await runGit(cwd, ['status', '--porcelain=2', '--branch'], 2500);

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

export async function getGitDiffSummary(cwd: string): Promise<GitDiffSummary> {
  if (!cwd || !fs.existsSync(cwd)) {
    return { isRepo: false, files: [] };
  }
  try {
    const status = await getGitStatus(cwd, true);
    if (!status.isRepo) return { isRepo: false, files: [] };

    const stdout = await runGit(cwd, ['status', '--porcelain=1', '-uall'], 5000);
    const files: GitChangedFile[] = [];

    for (const rawLine of stdout.split(/\r?\n/)) {
      if (!rawLine || rawLine.length < 4) continue;
      const x = rawLine[0];
      const y = rawLine[1];
      let filePath = rawLine.slice(3).trim();
      // Handle renamed format: old -> new
      if (filePath.includes(' -> ')) {
        filePath = filePath.split(' -> ').pop()!.trim();
      }
      filePath = filePath.replace(/^"|"$/g, '');

      if (x === '?' && y === '?') {
        files.push({ path: filePath, status: '?', staged: false, unstaged: true });
        continue;
      }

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
    return out.trim() || cwd;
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
    const args = staged
      ? ['diff', '--cached', '--no-color', '--', filePath]
      : ['diff', '--no-color', '--', filePath];
    const diff = await runGit(root, args, 6000);
    if (diff.trim()) return diff;

    // If diff is empty, check if it's an untracked new file and synthesize a clean + diff
    const abs = path.join(root, filePath);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      const stat = fs.statSync(abs);
      if (stat.size > 512 * 1024) {
        return `--- /dev/null\n+++ b/${filePath}\n@@ -0,0 +1,1 @@\n+[Binary or large file (${Math.round(stat.size / 1024)} KB)]`;
      }
      const raw = fs.readFileSync(abs, 'utf8');
      if (raw.includes('\u0000')) {
        return `--- /dev/null\n+++ b/${filePath}\n@@ -0,0 +1,1 @@\n+[Binary file]`;
      }
      const lines = raw.replace(/\r\n/g, '\n').split('\n');
      return [
        `--- /dev/null`,
        `+++ b/${filePath}`,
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
    const args = filePath === 'ALL' ? ['add', '-A'] : ['add', '--', filePath];
    await runGit(root, args, 6000);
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
      filePath === 'ALL' ? ['reset', 'HEAD'] : ['reset', 'HEAD', '--', filePath];
    await runGit(root, args, 6000);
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
    // Check if untracked -> delete file; else git checkout -- file
    const st = await runGit(root, ['status', '--porcelain=1', '--', filePath], 4000);
    if (st.startsWith('??')) {
      const abs = path.join(root, filePath);
      if (fs.existsSync(abs)) fs.rmSync(abs, { recursive: true, force: true });
    } else {
      await runGit(root, ['checkout', '--', filePath], 6000);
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
  const cleanBranch = branchName.trim().replace(/\s+/g, '-');
  if (!cleanBranch) return { ok: false, error: 'Branch name is required.' };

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
    const args = force
      ? ['worktree', 'remove', '--force', worktreePath]
      : ['worktree', 'remove', worktreePath];
    await runGit(cwd, args, 10000);
    invalidateGitCache(cwd);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}
