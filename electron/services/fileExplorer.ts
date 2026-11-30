import fs from 'node:fs';
import path from 'node:path';
import { classifyFileKind } from '../../src/shared/filePreview';
import type { ProjectFileEntry } from '../../src/shared/types';

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.next',
  '.nuxt',
  'dist',
  'dist-electron',
  'build',
  'release',
  'out',
  'target',
  'obj',
  'bin',
  'Library',
  'Temp',
  'Logs',
  'UserSettings',
  '__pycache__',
  '.venv',
  'venv',
  '.cache',
  '.idea',
  '.vs',
]);

export function listProjectDir(dirPath: string, rootPath?: string): ProjectFileEntry[] {
  if (!dirPath || !fs.existsSync(dirPath)) return [];
  const baseRoot = rootPath || dirPath;
  if (rootPath) {
    // The listed directory must stay inside the explorer root
    const rel = path.relative(path.resolve(rootPath), path.resolve(dirPath));
    if (rel.startsWith('..') || path.isAbsolute(rel)) return [];
  }
  const out: ProjectFileEntry[] = [];

  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && IGNORED_DIRS.has(entry.name)) continue;
      if (entry.name === '.DS_Store' || entry.name === 'Thumbs.db') continue;

      const full = path.join(dirPath, entry.name);
      let size = 0;
      if (!entry.isDirectory()) {
        try {
          size = fs.statSync(full).size;
        } catch {
          size = 0;
        }
      }
      out.push({
        name: entry.name,
        path: full,
        relPath: path.relative(baseRoot, full),
        isDirectory: entry.isDirectory(),
        kind: classifyFileKind(full, entry.isDirectory()),
        size,
      });
    }
  } catch {
    return [];
  }

  out.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });

  return out.slice(0, 300);
}

export function searchProjectFiles(rootPath: string, query: string): ProjectFileEntry[] {
  if (!rootPath || !fs.existsSync(rootPath)) return [];
  const q = query.trim().toLowerCase();
  const hits: ProjectFileEntry[] = [];
  const MAX_HITS = 50;
  const MAX_VISITED = 2800;
  let visited = 0;

  const queue: Array<{ dir: string; depth: number }> = [{ dir: rootPath, depth: 0 }];

  while (queue.length > 0 && hits.length < MAX_HITS && visited < MAX_VISITED) {
    const cur = queue.shift()!;
    if (cur.depth > 6) continue;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      visited += 1;
      if (visited > MAX_VISITED) break;

      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name)) {
          queue.push({ dir: path.join(cur.dir, entry.name), depth: cur.depth + 1 });
        }
        continue;
      }

      const full = path.join(cur.dir, entry.name);
      const rel = path.relative(rootPath, full);
      const hay = rel.toLowerCase();
      if (!q || hay.includes(q)) {
        let size = 0;
        try {
          size = fs.statSync(full).size;
        } catch {
          size = 0;
        }
        hits.push({
          name: entry.name,
          path: full,
          relPath: rel,
          isDirectory: false,
          kind: classifyFileKind(full, false),
          size,
        });
        if (hits.length >= MAX_HITS) break;
      }
    }
  }

  // Prioritize basename matches first
  if (q) {
    hits.sort((a, b) => {
      const aBase = a.name.toLowerCase().includes(q) ? 0 : 1;
      const bBase = b.name.toLowerCase().includes(q) ? 0 : 1;
      if (aBase !== bBase) return aBase - bBase;
      return a.relPath.length - b.relPath.length;
    });
  }

  return hits;
}
