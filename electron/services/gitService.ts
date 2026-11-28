import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { GitFolderStatus } from '../../src/shared/types';

const execFileAsync = promisify(execFile);

interface CacheEntry {
  data: GitFolderStatus;
  fetchedAt: number;
}

const cache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 4000;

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
    const { stdout } = await execFileAsync(
      'git',
      ['status', '--porcelain=2', '--branch'],
      {
        cwd,
        timeout: 2500,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
      }
    );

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
        // XY status codes in porcelain v2: index (X) and worktree (Y)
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
