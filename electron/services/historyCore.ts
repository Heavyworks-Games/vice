/**
 * History scanning core (Claude / AGY / Codex). Pure Node — NO electron imports:
 * this module is bundled into the history worker thread (dist-electron/historyWorker.js)
 * and is also used in-process as a fallback when the worker cannot start.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import type {
  ClaudeProfile,
  FullTextSearchHit,
  HistoryItem,
  HistoryScanResult,
  TrashedChatEntry,
  WorkspaceFolder,
} from '../../src/shared/types';
import { FileStatCache, pathKey, writeFileAtomicSync } from './fsUtil';
import { IncrementalJsonlReader } from './jsonlIncremental';

/** Settings subset the scanner needs (structured-clone friendly, sent to the worker). */
export interface HistorySettingsLite {
  profiles: Array<Pick<ClaudeProfile, 'id' | 'name' | 'color' | 'configDir'>>;
  pinnedFolders: string[];
  trashedChats: TrashedChatEntry[];
}

export interface RawHistoryScan {
  items: HistoryItem[];
  claudeCount: number;
  agyCount: number;
  codexCount: number;
  errors: string[];
}

/** Mirrors settingsStore.normalizeWinPath (settingsStore imports electron, so it can't be used in the worker). */
export function normalizeWinPath(input: string): string {
  if (!input) return '';
  let normalized = path.resolve(input.trim());
  if (/^[a-z]:\\/.test(normalized)) {
    normalized = normalized[0].toUpperCase() + normalized.slice(1);
  }
  if (normalized.length > 3 && normalized.endsWith(path.sep)) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}

function stripInjected(raw: string): string {
  return (
    raw
      // Strip Claude / IDE injected tags
      .replace(/<ide_opened_file>[\s\S]*?<\/ide_opened_file>/gi, '')
      .replace(/<ide_selection>[\s\S]*?<\/ide_selection>/gi, '')
      .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '')
      .replace(/<command-message>[\s\S]*?<\/command-message>/gi, '')
      .replace(/<command-name>([\s\S]*?)<\/command-name>/gi, '$1 ')
      .replace(/<local-command-stdout>[\s\S]*?<\/local-command-stdout>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

export function cleanPromptText(raw: string): string {
  let text = stripInjected(raw);
  if (text.length > 110) {
    text = text.slice(0, 107).trimEnd() + '...';
  }
  return text;
}

function extractTextFromMessageContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (typeof block === 'string') {
        parts.push(block);
      } else if (block && typeof block === 'object') {
        const obj = block as Record<string, unknown>;
        if (obj.type === 'text' && typeof obj.text === 'string') {
          parts.push(obj.text);
        }
      }
    }
    return parts.join(' ');
  }
  return '';
}

function decodeClaudeProjectDirFallback(encodedName: string): string {
  // Claude encodes C:\Users\foo\bar as C--Users-foo-bar (or c--Users-foo-bar)
  const driveMatch = encodedName.match(/^([a-zA-Z])--(.*)$/);
  if (!driveMatch) return encodedName;
  const drive = driveMatch[1].toUpperCase();
  const rest = driveMatch[2].replace(/-/g, path.sep);
  return `${drive}:${path.sep}${rest}`;
}

function readHeadAndTail(filePath: string, headBytes = 96 * 1024, tailBytes = 32 * 1024): string[] {
  const fd = fs.openSync(filePath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (stat.size <= headBytes + tailBytes) {
      const buf = Buffer.alloc(stat.size);
      fs.readSync(fd, buf, 0, stat.size, 0);
      return buf.toString('utf8').split(/\r?\n/).filter(Boolean);
    }

    const headBuf = Buffer.alloc(headBytes);
    fs.readSync(fd, headBuf, 0, headBytes, 0);
    const tailBuf = Buffer.alloc(tailBytes);
    fs.readSync(fd, tailBuf, 0, tailBytes, stat.size - tailBytes);

    const headLines = headBuf.toString('utf8').split(/\r?\n/);
    headLines.pop(); // drop possibly truncated last line
    const tailLines = tailBuf.toString('utf8').split(/\r?\n/);
    tailLines.shift(); // drop possibly truncated first line

    return [...headLines, ...tailLines].filter(Boolean);
  } finally {
    fs.closeSync(fd);
  }
}

function safeReaddir(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function parseTimestamp(val: unknown, fallback = 0): number {
  if (typeof val === 'number') {
    // Handle seconds vs milliseconds
    return val > 1e12 ? val : val > 1e9 ? val * 1000 : fallback;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed || trimmed.startsWith('0001-')) return fallback;
    const num = Number(trimmed);
    if (!Number.isNaN(num) && num > 1e9) {
      return num > 1e12 ? num : num * 1000;
    }
    // Handle SQLite / Go timestamps like "2026-11-28 05:36:54.5729817+00:00"
    const normalized = trimmed.replace(/^(\d{4}-\d{2}-\d{2}) /, '$1T');
    const parsed = Date.parse(normalized);
    if (!Number.isNaN(parsed) && parsed > 0) return parsed;
  }
  return fallback;
}

// ---------------------------------------------------------------------------
// Claude: full-file, incremental per-file summary (D6 — messageCount over the whole
// file, custom-title anywhere in the file; only appended bytes re-read on rescans).
// ---------------------------------------------------------------------------

interface ClaudeSummaryState {
  cwd: string;
  customTitle: string;
  /** Topic title Claude Code generates itself (`ai-title` lines) — what `--resume` shows. */
  aiTitle: string;
  summaryTitle: string;
  firstUserPrompt: string;
  lastUserPrompt: string;
  gitBranch: string;
  model: string;
  messageCount: number;
  tsMax: number;
  /** Lines written by a headless run (`claude -p`: entrypoint sdk-*). */
  headless: boolean;
  /** Lines written by an interactive run (e.g. a headless session later resumed by hand). */
  interactive: boolean;
}

function claudeSummaryLine(line: string, s: ClaudeSummaryState): void {
  if (!line.startsWith('{')) return;
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return;
  }
  if (obj.isSidechain === true) return;

  if (typeof obj.entrypoint === 'string') {
    if (obj.entrypoint.startsWith('sdk')) s.headless = true;
    else s.interactive = true;
  }
  if (!s.cwd && typeof obj.cwd === 'string' && obj.cwd.trim()) {
    s.cwd = normalizeWinPath(obj.cwd);
  }
  if (!s.gitBranch && typeof obj.gitBranch === 'string' && obj.gitBranch.trim()) {
    s.gitBranch = obj.gitBranch.trim();
  }
  if (typeof obj.timestamp === 'string') {
    const parsedTs = Date.parse(obj.timestamp);
    if (!Number.isNaN(parsedTs) && parsedTs > s.tsMax) s.tsMax = parsedTs;
  }

  if (obj.type === 'custom-title' && typeof obj.customTitle === 'string') {
    s.customTitle = obj.customTitle.trim();
  } else if (obj.type === 'ai-title' && typeof obj.aiTitle === 'string') {
    s.aiTitle = obj.aiTitle.trim();
  } else if (obj.type === 'summary' && typeof obj.summary === 'string') {
    s.summaryTitle = obj.summary.trim();
  } else if (obj.type === 'user' && !obj.isMeta) {
    s.messageCount++;
    const message = obj.message as Record<string, unknown> | undefined;
    const cleaned = cleanPromptText(extractTextFromMessageContent(message?.content ?? obj.content));
    const synthetic =
      obj.isCompactSummary === true ||
      cleaned.startsWith('Caveat:') ||
      cleaned.startsWith('This session is being continued from a previous conversation') ||
      /^\[Request interrupted by user[^\]]*\]$/.test(cleaned);
    if (cleaned && !synthetic && cleaned.length > 1) {
      if (!s.firstUserPrompt) s.firstUserPrompt = cleaned;
      s.lastUserPrompt = cleaned;
    }
  } else if (obj.type === 'assistant') {
    s.messageCount++;
    const message = obj.message as Record<string, unknown> | undefined;
    if (!s.model && typeof message?.model === 'string') s.model = message.model;
  }
}

const claudeReader = new IncrementalJsonlReader<ClaudeSummaryState>({
  init: () => ({
    cwd: '',
    customTitle: '',
    aiTitle: '',
    summaryTitle: '',
    firstUserPrompt: '',
    lastUserPrompt: '',
    gitBranch: '',
    model: '',
    messageCount: 0,
    tsMax: 0,
    headless: false,
    interactive: false,
  }),
  onLine: claudeSummaryLine,
  maxEntries: 50_000,
});

/** profileId:sessionId -> jsonl path (refreshed on every scan; used by full-text search). */
let claudeFileIndex = new Map<string, string>();

function scanClaudeProfileHistory(
  profile: HistorySettingsLite['profiles'][number],
  errors: string[],
  seenFiles: Set<string>,
  fileIndex: Map<string, string>
): HistoryItem[] {
  const results: HistoryItem[] = [];
  const projectsDir = path.join(profile.configDir, 'projects');
  if (!fs.existsSync(projectsDir)) return results;

  try {
    for (const dirent of fs.readdirSync(projectsDir, { withFileTypes: true })) {
      if (!dirent.isDirectory()) continue;
      const fullProjectDir = path.join(projectsDir, dirent.name);
      for (const file of safeReaddir(fullProjectDir)) {
        if (!file.isFile() || !file.name.endsWith('.jsonl')) continue;
        const sessionId = file.name.slice(0, -6);
        // Skip sidechain / agent sub-files
        if (sessionId.startsWith('agent-')) continue;
        const filePath = path.join(fullProjectDir, file.name);
        seenFiles.add(filePath);
        fileIndex.set(`${profile.id}:${sessionId}`, filePath);

        let stat: fs.Stats;
        try {
          stat = fs.statSync(filePath);
        } catch {
          continue;
        }
        if (stat.size === 0) continue;
        const s = claudeReader.readSync(filePath);
        if (!s) continue;
        // Headless runs (`claude -p` from Autopilot legs, scripts, modules) are not chats.
        // Once someone resumes one interactively ("Take over in a chat") it shows up.
        if (s.headless && !s.interactive) continue;

        const title = s.customTitle || s.aiTitle || s.summaryTitle || s.firstUserPrompt;
        // Skip empty/system-only sessions that never had a user turn or title
        if (!title && s.messageCount === 0) continue;

        results.push({
          id: sessionId,
          tool: 'claude',
          cwd: s.cwd || normalizeWinPath(decodeClaudeProjectDirFallback(dirent.name)),
          title: title || `Claude Session ${sessionId.slice(0, 8)}`,
          preview: s.lastUserPrompt && s.lastUserPrompt !== title ? s.lastUserPrompt : undefined,
          updatedAt: Math.max(stat.mtimeMs, s.tsMax),
          messageCount: s.messageCount,
          profileId: profile.id,
          profileName: profile.name,
          profileColor: profile.color,
          gitBranch: s.gitBranch || undefined,
          model: s.model || undefined,
        });
      }
    }
  } catch (err) {
    errors.push(`Claude profile "${profile.name}": ${(err as Error).message}`);
  }
  return results;
}

// ---------------------------------------------------------------------------
// AGY (Antigravity) — sqlite summaries + filesystem
// ---------------------------------------------------------------------------

function extractPathFromUnknown(val: unknown): string {
  if (!val) return '';
  if (Array.isArray(val)) {
    for (const item of val) {
      const found = extractPathFromUnknown(item);
      if (found) return found;
    }
    return '';
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('[') || trimmed.startsWith('"')) {
      try {
        const parsed = JSON.parse(trimmed);
        const found = extractPathFromUnknown(parsed);
        if (found) return found;
      } catch {
        // continue with string checks
      }
    }
    if (/^[a-zA-Z]:[\\/]/.test(trimmed)) {
      return normalizeWinPath(trimmed);
    }
    if (process.platform !== 'win32' && /^\/[^/]/.test(trimmed)) return normalizeWinPath(trimmed);
    if (trimmed.startsWith('file:///')) {
      try {
        if (process.platform !== 'win32') return normalizeWinPath(decodeURIComponent(trimmed.slice('file://'.length)));
        let p = decodeURIComponent(trimmed.replace(/^file:\/\/\//, ''));
        p = p.replace(/\//g, path.sep);
        if (/^[a-zA-Z]:\\/.test(p)) return normalizeWinPath(p);
      } catch {
        // ignore
      }
    }
    // Check if JSON string embeds a Windows path
    const match = trimmed.match(/([a-zA-Z]:\\\\[^"'\r\n]+|[a-zA-Z]:\\[^"'\r\n]+)/);
    if (match) {
      return normalizeWinPath(match[1].replace(/\\\\/g, '\\'));
    }
  }
  return '';
}

interface AgySummaryRow {
  conversation_id?: string;
  title?: string;
  preview?: string;
  step_count?: number;
  last_modified_time?: string | number;
  workspace_uris?: string;
  parent_conversation_id?: string;
}

const AGY_SUMMARY_SQL = `
  SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris, parent_conversation_id
  FROM conversation_summaries
  WHERE COALESCE(parent_conversation_id, '') = ''
  ORDER BY last_modified_time DESC
  LIMIT 500
`;

let resolvedExternalNode: string | null | undefined;

/**
 * Absolute path of a system Node.js (needed for the node:sqlite helper because Electron 34
 * ships Node 20 without node:sqlite). Never resolved via cwd: only absolute PATH entries,
 * and directories inside the (possibly untrusted) launch cwd are skipped.
 */
export function resolveExternalNode(): string | null {
  if (resolvedExternalNode !== undefined) return resolvedExternalNode;
  const exeName = process.platform === 'win32' ? 'node.exe' : 'node';
  const cwd = pathKey(path.resolve(process.cwd()));
  const home = pathKey(path.resolve(os.homedir()));
  const cwdIsProjectLike = cwd !== home && pathKey(path.parse(cwd).root) !== cwd;
  const insideCwd = (dir: string): boolean => {
    const rel = path.relative(cwd, pathKey(dir));
    return !rel || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };

  const dirs = (process.env.PATH || process.env.Path || '')
    .split(path.delimiter)
    .map((d) => d.trim().replace(/^"|"$/g, ''))
    .filter((d) => d && path.isAbsolute(d));
  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    dirs.push(path.join(pf, 'nodejs'));
  }

  for (const dir of dirs) {
    const resolvedDir = path.resolve(dir);
    if (cwdIsProjectLike && insideCwd(resolvedDir)) continue;
    const candidate = path.join(resolvedDir, exeName);
    try {
      if (fs.statSync(candidate).isFile()) {
        resolvedExternalNode = candidate;
        return candidate;
      }
    } catch {
      // not here
    }
  }
  resolvedExternalNode = null;
  return null;
}

export function execFileAsync(
  file: string,
  args: string[],
  opts: { timeout: number; maxBuffer?: number }
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        encoding: 'utf8',
        timeout: opts.timeout,
        maxBuffer: opts.maxBuffer ?? 4 * 1024 * 1024,
        windowsHide: true,
        cwd: os.homedir(),
      },
      (err, stdout) => {
        if (err) reject(err);
        else resolve(String(stdout));
      }
    );
  });
}

function sqliteStatSig(dbPath: string): { mtimeMs: number; size: number } | null {
  try {
    const st = fs.statSync(dbPath);
    let mtimeMs = st.mtimeMs;
    let size = st.size;
    // WAL-mode writes land in the -wal file first; include it in the cache key
    try {
      const wal = fs.statSync(`${dbPath}-wal`);
      mtimeMs = Math.max(mtimeMs, wal.mtimeMs);
      size += wal.size;
    } catch {
      // no WAL
    }
    return { mtimeMs, size };
  } catch {
    return null;
  }
}

const sqliteRowsCache = new FileStatCache<{ rows: unknown[]; error?: string }>(8);

/**
 * Read-only rows from a sqlite file, cached per (db, query) on the db's (mtime,size) incl. WAL.
 * In-process node:sqlite when the runtime has it, else a short-lived system Node helper.
 */
async function querySqliteRowsCached<T>(
  dbPath: string,
  sql: string,
  label: string,
  errors: string[]
): Promise<T[]> {
  const sig = sqliteStatSig(dbPath);
  if (!sig) return [];
  const cacheKey = `${dbPath}|${sql}`;
  const cached = sqliteRowsCache.get(cacheKey, sig);
  if (cached) {
    if (cached.error) errors.push(cached.error);
    return cached.rows as T[];
  }

  // 1) Try native in-process node:sqlite (Node 22.5+ / Electron 35+)
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const sqlite = require('node:sqlite') as {
      DatabaseSync: new (
        file: string,
        opts?: { readOnly?: boolean }
      ) => {
        prepare: (sql: string) => { all: () => T[] };
        close: () => void;
      };
    };
    const db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    try {
      const rows = db.prepare(sql).all();
      sqliteRowsCache.set(cacheKey, sig, { rows });
      return rows;
    } finally {
      db.close();
    }
  } catch {
    // Fall through to system node helper when running under Electron 34 (Node 20)
  }

  // 2) Fallback: async system Node.js (v22.5+/v24) read-only helper
  const nodeExe = resolveExternalNode();
  if (!nodeExe) {
    const error = `${label} sqlite info: no system Node.js (22.5+) found for node:sqlite`;
    sqliteRowsCache.set(cacheKey, sig, { rows: [], error });
    errors.push(error);
    return [];
  }
  try {
    const helper = `
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(process.argv[1], { readOnly: true });
      try {
        const rows = db.prepare(${JSON.stringify(sql)}).all();
        process.stdout.write(JSON.stringify(rows));
      } finally {
        db.close();
      }
    `;
    const out = await execFileAsync(nodeExe, ['-e', helper, dbPath], { timeout: 5000 });
    const parsed = JSON.parse(out);
    const rows = Array.isArray(parsed) ? (parsed as T[]) : [];
    sqliteRowsCache.set(cacheKey, sig, { rows });
    return rows;
  } catch (err) {
    const error = `${label} sqlite info: ${(err as Error).message}`;
    sqliteRowsCache.set(cacheKey, sig, { rows: [], error });
    errors.push(error);
    return [];
  }
}

async function scanAgySqlite(agyRoot: string, errors: string[]): Promise<Map<string, HistoryItem>> {
  const map = new Map<string, HistoryItem>();
  const dbPath = path.join(agyRoot, 'conversation_summaries.db');
  if (!fs.existsSync(dbPath)) return map;

  const rows = await querySqliteRowsCached<AgySummaryRow>(dbPath, AGY_SUMMARY_SQL, 'AGY', errors);
  for (const row of rows) {
    const id = String(row.conversation_id ?? '').trim();
    if (!id || id.length < 6) continue;

    const cleanTitle = typeof row.title === 'string' ? cleanPromptText(row.title) : '';
    const cleanPreview = typeof row.preview === 'string' ? cleanPromptText(row.preview) : '';
    const title = cleanTitle || cleanPreview || `AGY ${id.slice(0, 8)}`;
    const preview = cleanPreview && cleanPreview !== title ? cleanPreview : undefined;
    const cwd = extractPathFromUnknown(row.workspace_uris);
    const updatedAt = parseTimestamp(row.last_modified_time);
    const messageCount =
      typeof row.step_count === 'number' && row.step_count > 0 ? row.step_count : undefined;

    map.set(id, {
      id,
      tool: 'agy',
      cwd,
      title,
      preview,
      updatedAt,
      messageCount,
    });
  }

  return map;
}

/** (mtime,size)-cached head scan of AGY transcripts: workspace path + first user request. */
const agyTranscriptCache = new FileStatCache<{ cwd: string; title: string }>(4000);

function readAgyTranscriptMeta(transcriptPath: string, stat: fs.Stats): { cwd: string; title: string } {
  const hit = agyTranscriptCache.get(transcriptPath, stat);
  if (hit) return hit;
  let cwd = '';
  let title = '';
  try {
    const lines = readHeadAndTail(transcriptPath, 48 * 1024, 8 * 1024);
    for (const line of lines.slice(0, 30)) {
      if (!cwd) {
        const wsMatch = line.match(/Active Workspaces:[\s\S]*?([a-zA-Z]:\\\\[^\\n"']+|([a-zA-Z]:\\[^\r\n"']+))/);
        if (wsMatch) {
          cwd = normalizeWinPath(wsMatch[1].replace(/\\\\/g, '\\'));
        } else {
          const cmdDir = line.match(/Command Working Directory:\s*([a-zA-Z]:[^\\n"']+)/);
          if (cmdDir) cwd = normalizeWinPath(cmdDir[1].replace(/\\\\/g, '\\'));
        }
        if (!cwd && process.platform !== 'win32') {
          const posix = line.match(/(?:Active Workspaces:[^/]*?|Command Working Directory:\s*)(\/[^\\\r\n"']+)/);
          if (posix) cwd = normalizeWinPath(posix[1]);
        }
      }
      if (!title && line.includes('USER_REQUEST')) {
        const reqMatch = line.match(/<USER_REQUEST>(?:\\n|\s)*([\s\S]{3,140}?)(?:\\n|<\/USER_REQUEST>)/);
        if (reqMatch) {
          title = cleanPromptText(reqMatch[1].replace(/\\n/g, ' '));
        }
      }
      if (cwd && title) break;
    }
  } catch {
    // ignore
  }
  const value = { cwd, title };
  agyTranscriptCache.set(transcriptPath, stat, value);
  return value;
}

function scanAgyFilesystem(agyRoot: string, existingMap: Map<string, HistoryItem>): void {
  // 1) Scan history.jsonl if present
  const historyFile = path.join(agyRoot, 'history.jsonl');
  if (fs.existsSync(historyFile)) {
    try {
      const lines = readHeadAndTail(historyFile, 256 * 1024, 256 * 1024);
      for (const line of lines) {
        if (!line.startsWith('{')) continue;
        try {
          const obj = JSON.parse(line) as Record<string, unknown>;
          const id = String(obj.conversationId || obj.conversation_id || obj.sessionId || obj.id || '').trim();
          const cwd = extractPathFromUnknown(obj.cwd || obj.workspace || obj.projectPath || obj.directory);
          const prompt = cleanPromptText(String(obj.prompt || obj.text || obj.display || obj.title || ''));
          const ts = parseTimestamp(obj.timestamp || obj.updatedAt || obj.createdAt);

          if (id) {
            const prev = existingMap.get(id);
            existingMap.set(id, {
              ...prev,
              id,
              tool: 'agy',
              cwd: cwd || prev?.cwd || '',
              title: prev?.title && !prev.title.startsWith('AGY ') ? prev.title : prompt || `AGY ${id.slice(0, 8)}`,
              updatedAt: Math.max(ts, prev?.updatedAt || 0),
            });
          }
        } catch {
          // ignore malformed line
        }
      }
    } catch {
      // ignore
    }
  }

  // 2) Scan brain/<conversation-uuid> directory for transcripts/metadata
  const brainDir = path.join(agyRoot, 'brain');
  if (!fs.existsSync(brainDir)) return;
  for (const entry of safeReaddir(brainDir)) {
    if (!entry.isDirectory()) continue;
    const id = entry.name;
    if (!/^[0-9a-f-]{16,}$/i.test(id)) continue;

    const convDir = path.join(brainDir, id);
    let mtime = 0;
    try {
      mtime = fs.statSync(convDir).mtimeMs;
    } catch {
      continue;
    }

    const prev = existingMap.get(id);
    let cwd = prev?.cwd || '';
    let title = prev?.title || '';

    // Inspect compact transcript if present to find workspace path & first user prompt
    const transcriptPath = path.join(convDir, '.system_generated', 'logs', 'transcript.jsonl');
    if (!cwd || !title || title.startsWith('AGY ')) {
      try {
        const tStat = fs.statSync(transcriptPath);
        if (tStat.mtimeMs > mtime) mtime = tStat.mtimeMs;
        const meta = readAgyTranscriptMeta(transcriptPath, tStat);
        if (!cwd && meta.cwd) cwd = meta.cwd;
        if ((!title || title.startsWith('AGY ')) && meta.title) title = meta.title;
      } catch {
        // no transcript
      }
    }

    // Also check annotations/<id>.pbtxt or <id>.json if present
    const annPbtxtPath = path.join(agyRoot, 'annotations', `${id}.pbtxt`);
    if ((!title || title.startsWith('AGY ')) && fs.existsSync(annPbtxtPath)) {
      try {
        const raw = fs.readFileSync(annPbtxtPath, 'utf8');
        const m = raw.match(/title:\s*"([^"]+)"/);
        if (m && m[1].trim()) {
          title = cleanPromptText(m[1]);
        }
      } catch {
        // ignore
      }
    }
    const annPath = path.join(agyRoot, 'annotations', `${id}.json`);
    if (fs.existsSync(annPath)) {
      try {
        const ann = JSON.parse(fs.readFileSync(annPath, 'utf8')) as Record<string, unknown>;
        if (typeof ann.title === 'string' && ann.title.trim()) {
          title = cleanPromptText(ann.title);
        }
      } catch {
        // ignore
      }
    }

    if (title || cwd || prev) {
      existingMap.set(id, {
        ...prev,
        id,
        tool: 'agy',
        cwd,
        title: title || `AGY ${id.slice(0, 8)}`,
        updatedAt: Math.max(mtime, prev?.updatedAt || 0),
      });
    }
  }
}

async function scanAgyHistory(errors: string[]): Promise<HistoryItem[]> {
  const agyRoot = path.join(os.homedir(), '.gemini', 'antigravity-cli');
  if (!fs.existsSync(agyRoot)) return [];

  const map = await scanAgySqlite(agyRoot, errors);
  scanAgyFilesystem(agyRoot, map);

  return Array.from(map.values()).filter((item) => item.updatedAt > 0 || item.title);
}

// ---------------------------------------------------------------------------
// Codex — full-file incremental summary per rollout file
// ---------------------------------------------------------------------------

export function getCodexHome(): string {
  if (process.env.CODEX_HOME && fs.existsSync(process.env.CODEX_HOME)) {
    return normalizeWinPath(process.env.CODEX_HOME);
  }
  return normalizeWinPath(path.join(os.homedir(), '.codex'));
}

export function collectJsonlFilesRecursive(rootDir: string, maxDepth = 4, depth = 0): string[] {
  const results: string[] = [];
  if (depth > maxDepth || !fs.existsSync(rootDir)) return results;
  for (const entry of safeReaddir(rootDir)) {
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectJsonlFilesRecursive(full, maxDepth, depth + 1));
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      results.push(full);
    }
  }
  return results;
}

const UUID_TAIL_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** Session id embedded in a Codex rollout filename (rollout-YYYY-MM-DDTHH-MM-SS-<uuid>.jsonl). */
export function codexIdFromFilename(filePath: string): string | null {
  const m = path.basename(filePath, '.jsonl').match(UUID_TAIL_RE);
  return m ? m[1] : null;
}

interface CodexSummaryState {
  sessionId: string;
  cwd: string;
  gitBranch: string;
  model: string;
  firstUserPrompt: string;
  lastUserPrompt: string;
  messageCount: number;
  tsMax: number;
}

function codexSummaryLine(line: string, s: CodexSummaryState): void {
  if (!line.startsWith('{')) return;
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return;
  }

  const ts = parseTimestamp(obj.timestamp);
  if (ts > s.tsMax) s.tsMax = ts;

  const payload = (obj.payload && typeof obj.payload === 'object' ? obj.payload : {}) as Record<
    string,
    unknown
  >;

  if (obj.type === 'session_meta') {
    if (!s.sessionId && typeof payload.id === 'string') s.sessionId = payload.id.trim();
    if (!s.cwd && typeof payload.cwd === 'string') s.cwd = normalizeWinPath(payload.cwd);
    const gitObj = payload.git as Record<string, unknown> | undefined;
    if (!s.gitBranch && gitObj && typeof gitObj.branch === 'string') {
      s.gitBranch = gitObj.branch.trim();
    }
    if (!s.model && typeof payload.model === 'string') s.model = payload.model;
  } else if (obj.type === 'turn_context') {
    if (!s.cwd && typeof payload.cwd === 'string') s.cwd = normalizeWinPath(payload.cwd);
    if (!s.model && typeof payload.model === 'string') s.model = payload.model;
  } else if (obj.type === 'event_msg' && payload.type === 'user_message') {
    s.messageCount++;
    const cleaned = cleanPromptText(String(payload.message || ''));
    if (cleaned) {
      if (!s.firstUserPrompt) s.firstUserPrompt = cleaned;
      s.lastUserPrompt = cleaned;
    }
  } else if (obj.type === 'response_item' && payload.type === 'message') {
    const role = String(payload.role || '');
    if (role === 'user' || role === 'assistant') {
      s.messageCount++;
      if (role === 'user') {
        const contentArr = Array.isArray(payload.content) ? payload.content : [];
        const texts = contentArr
          .map((c: unknown) => {
            if (typeof c === 'string') return c;
            if (c && typeof c === 'object') {
              const rec = c as Record<string, unknown>;
              if (typeof rec.text === 'string') return rec.text;
            }
            return '';
          })
          .filter(Boolean)
          .join(' ');
        const cleaned = cleanPromptText(texts);
        if (
          cleaned &&
          !cleaned.startsWith('# AGENTS.md') &&
          !cleaned.startsWith('<environment_context') &&
          !cleaned.startsWith('You are ')
        ) {
          if (!s.firstUserPrompt) s.firstUserPrompt = cleaned;
          s.lastUserPrompt = cleaned;
        }
      }
    }
  }
}

const codexReader = new IncrementalJsonlReader<CodexSummaryState>({
  init: () => ({
    sessionId: '',
    cwd: '',
    gitBranch: '',
    model: '',
    firstUserPrompt: '',
    lastUserPrompt: '',
    messageCount: 0,
    tsMax: 0,
  }),
  onLine: codexSummaryLine,
  maxEntries: 20_000,
});

interface CodexThreadRow {
  id?: string;
  title?: string;
  name?: string | null;
}

const CODEX_THREADS_SQL = `
  SELECT id, title, name
  FROM threads
  ORDER BY updated_at DESC
  LIMIT 5000
`;

/** Newest Codex state db (state_<n>.sqlite; the number moves with Codex schema versions). */
function findCodexStateDb(codexHome: string): string | null {
  let best: { n: number; file: string } | null = null;
  for (const entry of safeReaddir(codexHome)) {
    const m = entry.isFile() ? entry.name.match(/^state_(\d+)\.sqlite$/) : null;
    if (m && (!best || Number(m[1]) > best.n)) best = { n: Number(m[1]), file: entry.name };
  }
  return best ? path.join(codexHome, best.file) : null;
}

/**
 * Codex's own session titles, keyed by session id: the thread name (generated or /rename'd,
 * also mirrored in session_index.jsonl) wins over the threads.title column (generated topic,
 * or the first message until one is made).
 */
async function readCodexTitles(codexHome: string, errors: string[]): Promise<Map<string, string>> {
  const titles = new Map<string, string>();
  const dbPath = findCodexStateDb(codexHome);
  if (dbPath) {
    const rows = await querySqliteRowsCached<CodexThreadRow>(dbPath, CODEX_THREADS_SQL, 'Codex', errors);
    for (const row of rows) {
      const id = String(row.id ?? '').trim();
      if (!id) continue;
      const name = typeof row.name === 'string' ? cleanPromptText(row.name) : '';
      const title = typeof row.title === 'string' ? cleanPromptText(row.title) : '';
      if (name || title) titles.set(id, name || title);
    }
  }
  const indexFile = path.join(codexHome, 'session_index.jsonl');
  if (fs.existsSync(indexFile)) {
    try {
      // Appended per rename, so later lines win.
      for (const line of readHeadAndTail(indexFile, 256 * 1024, 256 * 1024)) {
        if (!line.startsWith('{')) continue;
        try {
          const obj = JSON.parse(line) as Record<string, unknown>;
          const id = String(obj.id || '').trim();
          const name = cleanPromptText(String(obj.thread_name || ''));
          if (id && name) titles.set(id, name);
        } catch {
          // ignore malformed line
        }
      }
    } catch {
      // ignore
    }
  }
  return titles;
}

async function scanCodexHistory(errors: string[], seenFiles: Set<string>): Promise<HistoryItem[]> {
  const codexHome = getCodexHome();
  if (!fs.existsSync(codexHome)) return [];
  const codexTitles = await readCodexTitles(codexHome, errors);

  const historyFallbackMap = new Map<string, { text: string; ts: number }>();
  const histFile = path.join(codexHome, 'history.jsonl');
  if (fs.existsSync(histFile)) {
    try {
      const lines = readHeadAndTail(histFile, 256 * 1024, 256 * 1024);
      for (const line of lines) {
        if (!line.startsWith('{')) continue;
        try {
          const obj = JSON.parse(line) as Record<string, unknown>;
          const sid = String(obj.session_id || obj.sessionId || '').trim();
          const text = cleanPromptText(String(obj.text || obj.prompt || ''));
          const ts = parseTimestamp(obj.ts || obj.timestamp);
          if (sid && text && !historyFallbackMap.has(sid)) {
            historyFallbackMap.set(sid, { text, ts });
          }
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }
  }

  const results: HistoryItem[] = [];
  const sessionsDir = path.join(codexHome, 'sessions');
  try {
    for (const filePath of collectJsonlFilesRecursive(sessionsDir, 4)) {
      seenFiles.add(filePath);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(filePath);
      } catch {
        continue;
      }
      if (stat.size === 0) continue;
      const s = codexReader.readSync(filePath);
      if (!s) continue;

      // Fallback: extract trailing UUID from rollout-YYYY-MM-DDTHH-MM-SS-<uuid>.jsonl
      const sessionId = s.sessionId || codexIdFromFilename(filePath) || path.basename(filePath, '.jsonl');
      const fb = historyFallbackMap.get(sessionId);
      const title = codexTitles.get(sessionId) || s.firstUserPrompt || fb?.text || '';
      if (!title && s.messageCount === 0) continue;

      results.push({
        id: sessionId,
        tool: 'codex',
        cwd: s.cwd,
        title: title || `Codex ${sessionId.slice(0, 8)}`,
        preview: s.lastUserPrompt && s.lastUserPrompt !== title ? s.lastUserPrompt : undefined,
        updatedAt: Math.max(stat.mtimeMs, s.tsMax, fb?.ts || 0),
        messageCount: s.messageCount,
        gitBranch: s.gitBranch || undefined,
        model: s.model || undefined,
      });
    }
  } catch (err) {
    errors.push(`Codex history: ${(err as Error).message}`);
  }

  return results;
}

// ---------------------------------------------------------------------------
// Persistent summary cache (so app restarts only re-read changed transcripts)
// ---------------------------------------------------------------------------

// v2: Claude state gained aiTitle — old entries were read past their ai-title lines.
// v3: Claude state gained headless/interactive (entrypoint) — hides `claude -p` sessions.
const PERSIST_VERSION = 3;
let persistFile: string | null = null;
let persistedRevision = -1;
let persistTimer: NodeJS.Timeout | null = null;

export function configureHistoryCachePersistence(filePath: string | null): void {
  persistFile = filePath;
  if (!filePath) return;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as { v?: number; claude?: unknown; codex?: unknown };
    if (parsed && parsed.v === PERSIST_VERSION) {
      claudeReader.importEntries(parsed.claude);
      codexReader.importEntries(parsed.codex);
    }
  } catch {
    // no / corrupt cache -> full scan
  }
  persistedRevision = claudeReader.revision + codexReader.revision;
}

function schedulePersist(): void {
  if (!persistFile) return;
  const rev = claudeReader.revision + codexReader.revision;
  if (rev === persistedRevision || persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    if (!persistFile) return;
    persistedRevision = claudeReader.revision + codexReader.revision;
    try {
      writeFileAtomicSync(
        persistFile,
        JSON.stringify({
          v: PERSIST_VERSION,
          claude: claudeReader.exportEntries(),
          codex: codexReader.exportEntries(),
        })
      );
    } catch {
      // cache is best-effort
    }
  }, 4000);
  persistTimer.unref?.();
}

// ---------------------------------------------------------------------------
// Public core API
// ---------------------------------------------------------------------------

export async function collectHistoryItems(
  profiles: HistorySettingsLite['profiles']
): Promise<RawHistoryScan> {
  const errors: string[] = [];
  const items: HistoryItem[] = [];
  const seenFiles = new Set<string>();
  const fileIndex = new Map<string, string>();

  // 1) Scan every configured Claude profile (deduplicate by configDir)
  const seenConfigDirs = new Set<string>();
  for (const profile of profiles) {
    const normDir = normalizeWinPath(profile.configDir);
    if (!normDir || seenConfigDirs.has(pathKey(normDir))) continue;
    seenConfigDirs.add(pathKey(normDir));
    items.push(...scanClaudeProfileHistory(profile, errors, seenFiles, fileIndex));
  }
  const claudeCount = items.length;
  claudeFileIndex = fileIndex;

  // 2) Scan AGY history
  const agyItems = await scanAgyHistory(errors);
  items.push(...agyItems);

  // 3) Scan OpenAI Codex CLI history (~/.codex/sessions)
  const codexItems = await scanCodexHistory(errors, seenFiles);
  items.push(...codexItems);

  claudeReader.prune(seenFiles);
  codexReader.prune(seenFiles);
  schedulePersist();

  return {
    items,
    claudeCount,
    agyCount: agyItems.length,
    codexCount: codexItems.length,
    errors,
  };
}

/** Trash filtering + sorting + folder index (cheap; runs wherever the latest settings are). */
export function buildScanResult(raw: RawHistoryScan, settings: HistorySettingsLite): HistoryScanResult {
  // Exclude soft-deleted (Trashed) chats from active history & folder counts
  const trashedKeys = new Set<string>();
  for (const t of settings.trashedChats || []) {
    trashedKeys.add(t.key);
    trashedKeys.add(`${t.tool}:${t.id}`);
  }
  const activeItems = raw.items.filter((it) => {
    if (trashedKeys.size === 0) return true;
    const k1 = `${it.tool}:${it.id}`;
    const k2 = `${it.tool}:${it.profileId || 'default'}:${it.id}`;
    return !trashedKeys.has(k1) && !trashedKeys.has(k2);
  });

  // Sort all history items newest first
  activeItems.sort((a, b) => b.updatedAt - a.updatedAt);

  // Build unified folder index (pinned + discovered from history)
  const folderMap = new Map<string, WorkspaceFolder>();

  const ensureFolder = (rawPath: string, pinned: boolean, discovered: boolean): WorkspaceFolder | null => {
    if (!rawPath) return null;
    const norm = normalizeWinPath(rawPath);
    const key = pathKey(norm);
    const existing = folderMap.get(key);
    if (existing) {
      existing.pinned = existing.pinned || pinned;
      existing.discovered = existing.discovered || discovered;
      return existing;
    }
    const created: WorkspaceFolder = {
      path: norm,
      name: path.basename(norm) || norm,
      pinned,
      discovered,
      lastActivityAt: 0,
      claudeCount: 0,
      agyCount: 0,
      codexCount: 0,
    };
    folderMap.set(key, created);
    return created;
  };

  for (const pinnedPath of settings.pinnedFolders || []) {
    ensureFolder(pinnedPath, true, false);
  }

  for (const item of activeItems) {
    if (!item.cwd) continue;
    const folder = ensureFolder(item.cwd, false, true);
    if (!folder) continue;
    if (item.tool === 'claude') folder.claudeCount++;
    else if (item.tool === 'agy') folder.agyCount++;
    else folder.codexCount = (folder.codexCount || 0) + 1;
    if (item.updatedAt > folder.lastActivityAt) {
      folder.lastActivityAt = item.updatedAt;
    }
  }

  const folders = Array.from(folderMap.values()).sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.lastActivityAt - a.lastActivityAt;
  });

  return {
    items: activeItems,
    folders,
    scannedAt: Date.now(),
    diagnostics: {
      claudeCount: raw.claudeCount,
      agyCount: raw.agyCount,
      codexCount: raw.codexCount,
      errors: raw.errors,
    },
  };
}

// ---------------------------------------------------------------------------
// Full-text search (whole file, cached extracted message text with a memory budget)
// ---------------------------------------------------------------------------

const MSG_SEP = '\u0001';
// eslint-disable-next-line no-control-regex
const MSG_SEP_RE = /\u0001/g;
const SEARCH_TEXT_BUDGET_CHARS = 24 * 1024 * 1024;

/** (mtime,size)-exact cache of extracted, cleaned message text per Claude jsonl, LRU by char budget. */
const searchTextCache = new Map<string, { mtimeMs: number; size: number; text: string }>();
let searchTextChars = 0;

function cacheSearchText(filePath: string, st: { mtimeMs: number; size: number }, text: string): void {
  const prev = searchTextCache.get(filePath);
  if (prev) {
    searchTextChars -= prev.text.length;
    searchTextCache.delete(filePath);
  }
  if (text.length > SEARCH_TEXT_BUDGET_CHARS / 4) return; // too big to keep; re-extracted on demand
  searchTextCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, text });
  searchTextChars += text.length;
  while (searchTextChars > SEARCH_TEXT_BUDGET_CHARS && searchTextCache.size > 0) {
    const oldestKey = searchTextCache.keys().next().value as string;
    const oldest = searchTextCache.get(oldestKey);
    searchTextCache.delete(oldestKey);
    if (oldest) searchTextChars -= oldest.text.length;
  }
}

/** Streams the whole jsonl and returns message bodies joined by MSG_SEP. */
function extractClaudeSearchText(filePath: string): string | null {
  let st: fs.Stats;
  try {
    st = fs.statSync(filePath);
  } catch {
    return null;
  }
  const hit = searchTextCache.get(filePath);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    searchTextCache.delete(filePath);
    searchTextCache.set(filePath, hit);
    return hit.text;
  }

  const parts: string[] = [];
  const onLine = (line: string) => {
    if (!line.startsWith('{')) return;
    if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"')) return;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    if (obj.isSidechain === true) return;
    const msg = obj.message as Record<string, unknown> | undefined;
    const text = extractTextFromMessageContent(msg?.content);
    if (!text) return;
    const cleaned = stripInjected(text).replace(MSG_SEP_RE, ' ');
    if (cleaned) parts.push(cleaned);
  };

  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(1024 * 1024);
    let pos = 0;
    // Decode with a streaming-safe approach: split only on '\n' bytes
    let carry: Buffer = Buffer.alloc(0);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, pos);
      if (n <= 0) break;
      pos += n;
      const data = carry.length ? Buffer.concat([carry, buf.subarray(0, n)]) : Buffer.from(buf.subarray(0, n));
      const lastNl = data.lastIndexOf(10);
      if (lastNl === -1) {
        carry = data;
        continue;
      }
      const chunkText = data.toString('utf8', 0, lastNl);
      carry = Buffer.from(data.subarray(lastNl + 1));
      for (const raw of chunkText.split('\n')) onLine(raw.endsWith('\r') ? raw.slice(0, -1) : raw);
    }
    if (carry.length) onLine(carry.toString('utf8').trim());
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }

  const text = parts.join(MSG_SEP);
  cacheSearchText(filePath, st, text);
  return text;
}

function extractSnippetAround(haystack: string, idx: number, queryLen: number): string {
  const start = Math.max(0, idx - 48);
  const end = Math.min(haystack.length, idx + queryLen + 72);
  let slice = haystack.slice(start, end).replace(/\s+/g, ' ').trim();
  if (start > 0) slice = '…' + slice;
  if (end < haystack.length) slice = slice + '…';
  return slice;
}

/**
 * Full-text search across all past Claude (.jsonl message bodies, whole file) and history titles.
 * `isStale` lets the caller abort a superseded search between files.
 */
export async function searchHistoryCore(
  settings: HistorySettingsLite,
  query: string,
  folderFilter: string | null | undefined,
  isStale: () => boolean = () => false
): Promise<FullTextSearchHit[]> {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];

  const scan = buildScanResult(await collectHistoryItems(settings.profiles), settings);
  const folderNorm = folderFilter ? pathKey(normalizeWinPath(folderFilter)) : null;
  const candidates = scan.items.filter((it) => !folderNorm || pathKey(it.cwd) === folderNorm);

  const hits: FullTextSearchHit[] = [];
  const MAX_HITS = 40;
  let processed = 0;

  for (const item of candidates) {
    if (hits.length >= MAX_HITS) break;
    if (++processed % 40 === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (isStale()) return hits;
    }

    // 1) Check title / preview first
    const metaText = `${item.title} ${item.preview || ''}`;
    const metaIdx = metaText.toLowerCase().indexOf(q);
    if (metaIdx !== -1) {
      hits.push({ item, snippet: extractSnippetAround(metaText, metaIdx, q.length), matchCount: 1 });
      continue;
    }

    // 2) For Claude sessions, search inside the whole local .jsonl message text
    if (item.tool !== 'claude') continue;
    const filePath = claudeFileIndex.get(`${item.profileId || 'default'}:${item.id}`);
    if (!filePath) continue;
    const text = extractClaudeSearchText(filePath);
    if (!text || !text.toLowerCase().includes(q)) continue;

    let matchCount = 0;
    let bestSnippet = '';
    for (const msg of text.split(MSG_SEP)) {
      const idx = msg.toLowerCase().indexOf(q);
      if (idx === -1) continue;
      matchCount += 1;
      if (!bestSnippet) bestSnippet = extractSnippetAround(msg, idx, q.length);
    }
    if (matchCount > 0) {
      hits.push({ item, snippet: bestSnippet || item.title, matchCount });
    }
  }

  return hits;
}
