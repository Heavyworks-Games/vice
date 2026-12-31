import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Atomic file write: write to a sibling temp file, fsync, then rename over the target.
 * A crash or power loss mid-write leaves either the old or the new file, never a truncated one.
 */
export function writeFileAtomicSync(
  filePath: string,
  data: string | Buffer,
  encoding: BufferEncoding = 'utf8'
): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  );
  let fd: number | undefined;
  try {
    fd = fs.openSync(tmp, 'w');
    if (typeof data === 'string') fs.writeSync(fd, data, null, encoding);
    else fs.writeSync(fd, data);
    try {
      fs.fsyncSync(fd);
    } catch {
      /* fsync can fail on some network/virtual drives; rename is still atomic */
    }
    fs.closeSync(fd);
    fd = undefined;
    try {
      fs.renameSync(tmp, filePath);
    } catch (err: any) {
      // Windows: rename over a file briefly locked by AV/indexer -> retry once after a short wait
      if (err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES')) {
        const until = Date.now() + 150;
        while (Date.now() < until) {
          /* spin briefly */
        }
        fs.renameSync(tmp, filePath);
      } else {
        throw err;
      }
    }
  } catch (err) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
    throw err;
  }
}

/**
 * Claude Code stores transcripts under ~/.claude/projects/<encoded-cwd>/ where every
 * non-alphanumeric character of the cwd is replaced by '-'
 * (e.g. C:\Users\me\my.app_v2 -> C--Users-me-my-app-v2).
 */
export function encodeClaudeProjectDir(cwd: string): string {
  return String(cwd || '').replace(/[^A-Za-z0-9]/g, '-');
}

/** Claude session ids are v4-style UUIDs. */
export const CLAUDE_SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Simple (mtime,size)-keyed cache for expensive per-file computations. */
export class FileStatCache<T> {
  private map = new Map<string, { mtimeMs: number; size: number; value: T }>();
  constructor(private readonly maxEntries = 2000) {}

  get(filePath: string, stat: { mtimeMs: number; size: number }): T | undefined {
    const hit = this.map.get(filePath);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
      // refresh LRU position
      this.map.delete(filePath);
      this.map.set(filePath, hit);
      return hit.value;
    }
    return undefined;
  }

  set(filePath: string, stat: { mtimeMs: number; size: number }, value: T): void {
    this.map.delete(filePath);
    this.map.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, value });
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  delete(filePath: string): void {
    this.map.delete(filePath);
  }

  clear(): void {
    this.map.clear();
  }
}

/**
 * Absolute path to a Windows system executable (reg.exe, where.exe, taskkill.exe, ...).
 * Never resolve these through PATH/cwd: a repo-local reg.exe would otherwise be planted.
 */
export function systemExe(name: string): string {
  if (process.platform !== 'win32') return name;
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  return path.join(root, 'System32', name);
}

/**
 * Path as a comparison key: Windows and macOS file systems ignore case, Linux does not (there
 * `Project` and `project` are two folders, also for access checks).
 */
export function pathKey(p: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' || platform === 'darwin' ? p.toLowerCase() : p;
}
