import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { app } from 'electron';
import type {
  AppSettings,
  FullTextSearchHit,
  HistoryScanResult,
} from '../../src/shared/types';
import type { SettingsStore } from './settingsStore';
import { CLAUDE_SESSION_ID_RE, writeFileAtomicSync } from './fsUtil';
import {
  buildScanResult,
  codexIdFromFilename,
  collectHistoryItems,
  collectJsonlFilesRecursive,
  configureHistoryCachePersistence,
  execFileAsync,
  getCodexHome,
  normalizeWinPath,
  resolveExternalNode,
  searchHistoryCore,
  type HistorySettingsLite,
  type RawHistoryScan,
} from './historyCore';

// ---------------------------------------------------------------------------
// Worker plumbing: all transcript scanning / full-text search runs in a worker thread
// (dist-electron/historyWorker.js) so the main process never blocks on history I/O.
// Falls back to running the same core in-process if the worker can't start.
// ---------------------------------------------------------------------------

type WorkerOp =
  | { op: 'collect'; settings: HistorySettingsLite }
  | { op: 'search'; settings: HistorySettingsLite; query: string; folderFilter?: string | null };

let worker: Worker | null = null;
let workerFailures = 0;
let nextRequestId = 1;
const pendingRequests = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
let inProcessConfigured = false;

class WorkerUnavailableError extends Error {}

function historyCacheFile(): string | null {
  try {
    return path.join(app.getPath('userData'), 'history-scan-cache.json');
  } catch {
    return null;
  }
}

function failPending(err: Error): void {
  const all = Array.from(pendingRequests.values());
  pendingRequests.clear();
  for (const p of all) p.reject(new WorkerUnavailableError(err.message));
}

function ensureWorker(): Worker | null {
  if (worker) return worker;
  if (workerFailures >= 3) return null;
  try {
    // Read through Electron's asar-aware fs and eval: works in dev and inside a packaged app.asar.
    const code = fs.readFileSync(path.join(__dirname, 'historyWorker.js'), 'utf8');
    const w = new Worker(code, { eval: true, workerData: { cacheFile: historyCacheFile() } });
    w.unref();
    w.on('message', (msg: { id: number; ok: boolean; result?: unknown; error?: string }) => {
      const p = pendingRequests.get(msg.id);
      if (!p) return;
      pendingRequests.delete(msg.id);
      if (msg.ok) p.resolve(msg.result);
      else p.reject(new Error(msg.error || 'History worker error'));
    });
    w.on('error', (err) => {
      workerFailures++;
      if (worker === w) worker = null;
      failPending(err instanceof Error ? err : new Error(String(err)));
    });
    w.on('exit', () => {
      if (worker === w) worker = null;
      failPending(new Error('History worker exited'));
    });
    worker = w;
    return w;
  } catch {
    workerFailures++;
    return null;
  }
}

async function runInProcess(req: WorkerOp): Promise<unknown> {
  if (!inProcessConfigured) {
    inProcessConfigured = true;
    configureHistoryCachePersistence(historyCacheFile());
  }
  if (req.op === 'collect') return collectHistoryItems(req.settings.profiles);
  return searchHistoryCore(req.settings, req.query, req.folderFilter);
}

async function callHistoryWorker<T>(req: WorkerOp): Promise<T> {
  const w = ensureWorker();
  if (!w) return (await runInProcess(req)) as T;
  try {
    return await new Promise<T>((resolve, reject) => {
      const id = nextRequestId++;
      pendingRequests.set(id, { resolve: resolve as (v: unknown) => void, reject });
      w.postMessage({ ...req, id });
    });
  } catch (err) {
    if (err instanceof WorkerUnavailableError) return (await runInProcess(req)) as T;
    throw err;
  }
}

function toLiteSettings(settings: AppSettings): HistorySettingsLite {
  return {
    profiles: (settings.profiles || []).map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      configDir: p.configDir,
    })),
    pinnedFolders: [...(settings.pinnedFolders || [])],
    trashedChats: (settings.trashedChats || []).map((t) => ({ ...t })),
  };
}

// Deletions in flight: scans/searches wait for them so purged chats never reappear.
let pendingDeletes: Promise<unknown> = Promise.resolve();
function trackDelete<T>(job: Promise<T>): Promise<T> {
  pendingDeletes = pendingDeletes.then(() => job.catch(() => undefined));
  return job;
}

let inflightCollect: { sig: string; promise: Promise<RawHistoryScan> } | null = null;

/** Concurrent scan requests for the same profile set share one in-flight worker scan. */
function collectCoalesced(lite: HistorySettingsLite): Promise<RawHistoryScan> {
  const sig = JSON.stringify(lite.profiles.map((p) => [p.id, p.configDir, p.name, p.color]));
  if (inflightCollect && inflightCollect.sig === sig) return inflightCollect.promise;
  const previous = inflightCollect ? inflightCollect.promise.catch(() => undefined) : Promise.resolve();
  const promise = (async () => {
    await previous;
    await pendingDeletes;
    return callHistoryWorker<RawHistoryScan>({ op: 'collect', settings: lite });
  })();
  const entry = { sig, promise };
  inflightCollect = entry;
  promise
    .finally(() => {
      if (inflightCollect === entry) inflightCollect = null;
    })
    .catch(() => undefined);
  return promise;
}

export async function scanAllHistory(settings: AppSettings): Promise<HistoryScanResult> {
  const lite = toLiteSettings(settings);
  const raw = await collectCoalesced(lite);
  return buildScanResult(raw, lite);
}

/**
 * Full-text search across all past Claude (.jsonl message bodies) and AGY history items.
 * Zero extra tokens — reads only local files on disk (in the history worker).
 */
export async function searchHistoryFullText(
  settings: AppSettings,
  query: string,
  folderFilter?: string | null
): Promise<FullTextSearchHit[]> {
  if (String(query || '').trim().length < 2) return [];
  await pendingDeletes;
  return callHistoryWorker<FullTextSearchHit[]>({
    op: 'search',
    settings: toLiteSettings(settings),
    query: String(query),
    folderFilter: folderFilter ?? null,
  });
}

// ---------------------------------------------------------------------------
// Deletion (B8: exact id matching only)
// ---------------------------------------------------------------------------

/** Generic AGY/Codex id: no separators, no traversal, sane charset. */
function isSafeGenericId(id: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{5,127}$/.test(id) && !id.includes('..');
}

/** Removes JSONL lines whose parsed object has one of `fields` exactly equal to `id`. */
function removeJsonlLinesById(filePath: string, id: string, fields: string[]): boolean {
  try {
    if (!fs.existsSync(filePath)) return false;
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.includes(id)) return false;
    const eol = raw.includes('\r\n') ? '\r\n' : '\n';
    const lines = raw.split(/\r?\n/);
    const filtered = lines.filter((line) => {
      if (!line.includes(id)) return true;
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        return !fields.some((f) => obj[f] === id);
      } catch {
        return true;
      }
    });
    if (filtered.length !== lines.length) {
      writeFileAtomicSync(filePath, filtered.join(eol));
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

async function deleteAgySqliteRow(dbPath: string, id: string): Promise<boolean> {
  if (!fs.existsSync(dbPath)) return false;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const sqlite = require('node:sqlite') as {
      DatabaseSync: new (file: string) => {
        prepare: (sql: string) => { run: (...args: unknown[]) => void };
        close: () => void;
      };
    };
    const db = new sqlite.DatabaseSync(dbPath);
    try {
      db.prepare('DELETE FROM conversation_summaries WHERE conversation_id = ?').run(id);
      return true;
    } finally {
      db.close();
    }
  } catch {
    // fallback to system node
  }
  const nodeExe = resolveExternalNode();
  if (!nodeExe) return false;
  try {
    const helper = `
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(process.argv[1]);
      try {
        db.prepare('DELETE FROM conversation_summaries WHERE conversation_id = ?').run(process.argv[2]);
      } finally {
        db.close();
      }
    `;
    await execFileAsync(nodeExe, ['-e', helper, dbPath, id], { timeout: 4000 });
    return true;
  } catch {
    return false;
  }
}

/** Reads the session_meta id from the head of a Codex rollout file (for files without an id in the name). */
function readCodexSessionMetaId(filePath: string): string | null {
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(64 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    for (const line of buf.toString('utf8', 0, n).split(/\r?\n/).slice(0, 5)) {
      if (!line.startsWith('{')) continue;
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        const payload = obj.payload as Record<string, unknown> | undefined;
        if (obj.type === 'session_meta' && payload && typeof payload.id === 'string') {
          return payload.id.trim();
        }
      } catch {
        // truncated line
      }
    }
  } catch {
    // ignore
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
  return null;
}

function uniqueProfileConfigDirs(settings: AppSettings): string[] {
  const seen = new Set<string>();
  const dirs: string[] = [];
  for (const p of settings.profiles || []) {
    const norm = normalizeWinPath(p.configDir);
    if (!norm || seen.has(norm.toLowerCase())) continue;
    seen.add(norm.toLowerCase());
    dirs.push(norm);
  }
  return dirs;
}

async function deleteHistoryItemInternal(
  settings: AppSettings,
  target: { id: string; tool: 'claude' | 'agy' | 'codex'; profileId?: string }
): Promise<{ ok: boolean; deletedFiles: number; error?: string }> {
  const id = String(target?.id || '').trim();
  const tool = target?.tool;
  let deletedFiles = 0;

  try {
    if (tool === 'claude') {
      if (!CLAUDE_SESSION_ID_RE.test(id)) {
        return { ok: false, deletedFiles: 0, error: 'Invalid session ID.' };
      }
      // Delete in EVERY profile: cross-account resume (ptyManager) copies <id>.jsonl (+ companion
      // folder) into other accounts' projects dirs; leaving them would resurrect the chat there.
      for (const configDir of uniqueProfileConfigDirs(settings)) {
        const projRoot = path.join(configDir, 'projects');
        let dirs: fs.Dirent[];
        try {
          dirs = fs.readdirSync(projRoot, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const d of dirs) {
          if (!d.isDirectory()) continue;
          const dirPath = path.join(projRoot, d.name);
          const jsonl = path.join(dirPath, `${id}.jsonl`);
          if (fs.existsSync(jsonl)) {
            fs.rmSync(jsonl, { force: true });
            deletedFiles++;
          }
          const subDir = path.join(dirPath, id);
          try {
            if (fs.statSync(subDir).isDirectory()) {
              fs.rmSync(subDir, { recursive: true, force: true });
              deletedFiles++;
            }
          } catch {
            // no companion folder
          }
          // Clean sessions-index.json if present (exact sessionId match only)
          const idxFile = path.join(dirPath, 'sessions-index.json');
          if (fs.existsSync(idxFile)) {
            try {
              const raw = fs.readFileSync(idxFile, 'utf8');
              if (raw.includes(id)) {
                const parsed = JSON.parse(raw) as { entries?: Array<{ sessionId?: string }> };
                if (Array.isArray(parsed.entries)) {
                  const next = parsed.entries.filter((e) => e.sessionId !== id);
                  if (next.length !== parsed.entries.length) {
                    parsed.entries = next;
                    writeFileAtomicSync(idxFile, JSON.stringify(parsed, null, 2));
                  }
                }
              }
            } catch {
              // ignore malformed index
            }
          }
        }
      }
      return { ok: true, deletedFiles };
    }

    if (tool === 'agy') {
      if (!isSafeGenericId(id)) return { ok: false, deletedFiles: 0, error: 'Invalid session ID.' };
      const roots = [
        path.join(os.homedir(), '.gemini', 'antigravity-cli'),
        path.join(os.homedir(), '.gemini', 'antigravity'),
      ];
      for (const root of roots) {
        if (!fs.existsSync(root)) continue;
        const brainDir = path.join(root, 'brain', id);
        if (fs.existsSync(brainDir)) {
          fs.rmSync(brainDir, { recursive: true, force: true });
          deletedFiles++;
        }
        for (const sub of ['conversations', 'annotations']) {
          const folder = path.join(root, sub);
          if (!fs.existsSync(folder)) continue;
          try {
            for (const f of fs.readdirSync(folder)) {
              if (f === id || f.startsWith(`${id}.`)) {
                fs.rmSync(path.join(folder, f), { recursive: true, force: true });
                deletedFiles++;
              }
            }
          } catch {
            // ignore
          }
        }
        if (await deleteAgySqliteRow(path.join(root, 'conversation_summaries.db'), id)) {
          deletedFiles++;
        }
        if (
          removeJsonlLinesById(path.join(root, 'history.jsonl'), id, [
            'conversationId',
            'conversation_id',
            'sessionId',
            'id',
          ])
        ) {
          deletedFiles++;
        }
      }
      return { ok: true, deletedFiles };
    }

    if (tool === 'codex') {
      if (!isSafeGenericId(id)) return { ok: false, deletedFiles: 0, error: 'Invalid session ID.' };
      const codexHome = getCodexHome();
      const sessionsDir = path.join(codexHome, 'sessions');
      const idLower = id.toLowerCase();
      for (const file of collectJsonlFilesRecursive(sessionsDir, 4)) {
        const fileId = codexIdFromFilename(file);
        const matches = fileId
          ? fileId.toLowerCase() === idLower
          : path.basename(file, '.jsonl') === id || readCodexSessionMetaId(file) === id;
        if (matches) {
          fs.rmSync(file, { force: true });
          deletedFiles++;
        }
      }
      if (removeJsonlLinesById(path.join(codexHome, 'history.jsonl'), id, ['session_id', 'sessionId'])) {
        deletedFiles++;
      }
      return { ok: true, deletedFiles };
    }

    return { ok: false, deletedFiles: 0, error: 'Unknown tool.' };
  } catch (err) {
    return { ok: false, deletedFiles, error: (err as Error).message };
  }
}

/**
 * Permanently deletes a Claude, AGY, or Codex chat session's local files from disk.
 */
export function permanentlyDeleteHistoryItem(
  settings: AppSettings,
  target: { id: string; tool: 'claude' | 'agy' | 'codex'; profileId?: string }
): Promise<{ ok: boolean; deletedFiles: number; error?: string }> {
  return trackDelete(deleteHistoryItemInternal(settings, target));
}

/**
 * Automatically purges trashed chats whose 14-day retention window has expired.
 * The deletions are registered synchronously, so a scan started right after this call
 * (even without awaiting it) waits for them and never shows purged chats.
 */
export function purgeExpiredTrashedChats(settingsStore: SettingsStore): Promise<{ purged: number }> {
  try {
    const settings = settingsStore.get();
    const list = settings.trashedChats || [];
    if (list.length === 0) return Promise.resolve({ purged: 0 });

    const now = Date.now();
    const expired = list.filter((t) => now >= t.expiresAt);
    if (expired.length === 0) return Promise.resolve({ purged: 0 });

    const kept = list.filter((t) => now < t.expiresAt);
    const nextAliases = { ...(settings.chatAliases || {}) };

    const job = trackDelete(
      (async () => {
        for (const item of expired) {
          await deleteHistoryItemInternal(settings, {
            id: item.id,
            tool: item.tool,
            profileId: item.profileId,
          });
        }
      })()
    );
    for (const item of expired) {
      delete nextAliases[`${item.tool}:${item.id}`];
    }

    settingsStore.update({
      trashedChats: kept,
      chatAliases: nextAliases,
    });

    return job.then(
      () => ({ purged: expired.length }),
      () => ({ purged: expired.length })
    );
  } catch {
    return Promise.resolve({ purged: 0 });
  }
}
