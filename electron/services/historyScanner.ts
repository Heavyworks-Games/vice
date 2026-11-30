import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type {
  AppSettings,
  ClaudeProfile,
  FullTextSearchHit,
  HistoryItem,
  HistoryScanResult,
  WorkspaceFolder,
} from '../../src/shared/types';
import { normalizeWinPath, type SettingsStore } from './settingsStore';

function cleanPromptText(raw: string): string {
  let text = raw
    // Strip Claude / IDE injected tags
    .replace(/<ide_opened_file>[\s\S]*?<\/ide_opened_file>/gi, '')
    .replace(/<ide_selection>[\s\S]*?<\/ide_selection>/gi, '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '')
    .replace(/<command-message>[\s\S]*?<\/command-message>/gi, '')
    .replace(/<command-name>([\s\S]*?)<\/command-name>/gi, '$1 ')
    .replace(/<local-command-stdout>[\s\S]*?<\/local-command-stdout>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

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

function parseClaudeSessionFile(
  filePath: string,
  encodedProjectDir: string,
  profile: ClaudeProfile
): HistoryItem | null {
  try {
    const stat = fs.statSync(filePath);
    if (stat.size === 0) return null;

    const sessionId = path.basename(filePath, '.jsonl');
    // Skip sidechain / agent sub-files
    if (sessionId.startsWith('agent-')) return null;

    const lines = readHeadAndTail(filePath);
    let cwd = '';
    let customTitle = '';
    let summaryTitle = '';
    let firstUserPrompt = '';
    let lastUserPrompt = '';
    let gitBranch = '';
    let model = '';
    let messageCount = 0;
    let latestTs = stat.mtimeMs;

    for (const line of lines) {
      if (!line.startsWith('{')) continue;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }

      if (obj.isSidechain === true) continue;

      if (!cwd && typeof obj.cwd === 'string' && obj.cwd.trim()) {
        cwd = normalizeWinPath(obj.cwd);
      }
      if (!gitBranch && typeof obj.gitBranch === 'string' && obj.gitBranch.trim()) {
        gitBranch = obj.gitBranch.trim();
      }

      if (typeof obj.timestamp === 'string') {
        const parsedTs = Date.parse(obj.timestamp);
        if (!Number.isNaN(parsedTs) && parsedTs > latestTs) {
          latestTs = parsedTs;
        }
      }

      if (obj.type === 'custom-title' && typeof obj.customTitle === 'string') {
        customTitle = obj.customTitle.trim();
      } else if (obj.type === 'summary' && typeof obj.summary === 'string') {
        summaryTitle = obj.summary.trim();
      } else if (obj.type === 'user' && !obj.isMeta) {
        messageCount++;
        const message = obj.message as Record<string, unknown> | undefined;
        const rawText = extractTextFromMessageContent(message?.content ?? obj.content);
        const cleaned = cleanPromptText(rawText);
        if (cleaned && !cleaned.startsWith('Caveat:') && cleaned.length > 1) {
          if (!firstUserPrompt) firstUserPrompt = cleaned;
          lastUserPrompt = cleaned;
        }
      } else if (obj.type === 'assistant') {
        messageCount++;
        const message = obj.message as Record<string, unknown> | undefined;
        if (!model && typeof message?.model === 'string') {
          model = message.model;
        }
      }
    }

    const title = customTitle || summaryTitle || firstUserPrompt;
    // Skip empty/system-only sessions that never had a user turn or title
    if (!title && messageCount === 0) return null;

    if (!cwd) {
      cwd = normalizeWinPath(decodeClaudeProjectDirFallback(encodedProjectDir));
    }

    return {
      id: sessionId,
      tool: 'claude',
      cwd,
      title: title || `Claude Session ${sessionId.slice(0, 8)}`,
      preview: lastUserPrompt && lastUserPrompt !== title ? lastUserPrompt : undefined,
      updatedAt: latestTs,
      messageCount,
      profileId: profile.id,
      profileName: profile.name,
      profileColor: profile.color,
      gitBranch: gitBranch || undefined,
      model: model || undefined,
    };
  } catch {
    return null;
  }
}

function scanClaudeProfileHistory(profile: ClaudeProfile, errors: string[]): HistoryItem[] {
  const results: HistoryItem[] = [];
  const projectsDir = path.join(profile.configDir, 'projects');

  if (!fs.existsSync(projectsDir)) return results;

  try {
    const projectFolders = fs.readdirSync(projectsDir, { withFileTypes: true });
    for (const dirent of projectFolders) {
      if (!dirent.isDirectory()) continue;
      const fullProjectDir = path.join(projectsDir, dirent.name);
      let files: fs.Dirent[];
      try {
        files = fs.readdirSync(fullProjectDir, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const file of files) {
        if (!file.isFile() || !file.name.endsWith('.jsonl')) continue;
        const parsed = parseClaudeSessionFile(
          path.join(fullProjectDir, file.name),
          dirent.name,
          profile
        );
        if (parsed) results.push(parsed);
      }
    }
  } catch (err) {
    errors.push(`Claude profile "${profile.name}": ${(err as Error).message}`);
  }

  return results;
}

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
    if (trimmed.startsWith('file:///')) {
      try {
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

function queryAgySqliteRows(dbPath: string, errors: string[]): AgySummaryRow[] {
  // 1) Try native in-process node:sqlite (Node 22.5+ / Electron 35+)
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const sqlite = require('node:sqlite') as {
      DatabaseSync: new (
        file: string,
        opts?: { readOnly?: boolean }
      ) => {
        prepare: (sql: string) => { all: () => AgySummaryRow[] };
        close: () => void;
      };
    };
    const db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    try {
      return db.prepare(AGY_SUMMARY_SQL).all();
    } finally {
      db.close();
    }
  } catch {
    // Fall through to system node helper when running under Electron 34 (Node 20)
  }

  // 2) Fallback: invoke system Node.js (v22.5+/v24) read-only helper (~40ms)
  try {
    const helper = `
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(process.argv[1], { readOnly: true });
      try {
        const rows = db.prepare(${JSON.stringify(AGY_SUMMARY_SQL)}).all();
        process.stdout.write(JSON.stringify(rows));
      } finally {
        db.close();
      }
    `;
    const out = execFileSync('node', ['-e', helper, dbPath], {
      encoding: 'utf8',
      timeout: 5000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    const parsed = JSON.parse(out);
    return Array.isArray(parsed) ? (parsed as AgySummaryRow[]) : [];
  } catch (err) {
    errors.push(`AGY sqlite info: ${(err as Error).message}`);
    return [];
  }
}

function scanAgySqlite(agyRoot: string, errors: string[]): Map<string, HistoryItem> {
  const map = new Map<string, HistoryItem>();
  const dbPath = path.join(agyRoot, 'conversation_summaries.db');
  if (!fs.existsSync(dbPath)) return map;

  const rows = queryAgySqliteRows(dbPath, errors);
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
  if (fs.existsSync(brainDir)) {
    try {
      const entries = fs.readdirSync(brainDir, { withFileTypes: true });
      for (const entry of entries) {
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
        if ((!cwd || !title || title.startsWith('AGY ')) && fs.existsSync(transcriptPath)) {
          try {
            const tStat = fs.statSync(transcriptPath);
            if (tStat.mtimeMs > mtime) mtime = tStat.mtimeMs;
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
              }
              if ((!title || title.startsWith('AGY ')) && line.includes('USER_REQUEST')) {
                const reqMatch = line.match(/<USER_REQUEST>(?:\\n|\s)*([\s\S]{3,140}?)(?:\\n|<\/USER_REQUEST>)/);
                if (reqMatch) {
                  title = cleanPromptText(reqMatch[1].replace(/\\n/g, ' '));
                }
              }
              if (cwd && title && !title.startsWith('AGY ')) break;
            }
          } catch {
            // ignore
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
    } catch {
      // ignore
    }
  }
}

function scanAgyHistory(errors: string[]): HistoryItem[] {
  const agyRoot = path.join(os.homedir(), '.gemini', 'antigravity-cli');
  if (!fs.existsSync(agyRoot)) return [];

  const map = scanAgySqlite(agyRoot, errors);
  scanAgyFilesystem(agyRoot, map);

  return Array.from(map.values()).filter((item) => item.updatedAt > 0 || item.title);
}

function getCodexHome(): string {
  if (process.env.CODEX_HOME && fs.existsSync(process.env.CODEX_HOME)) {
    return normalizeWinPath(process.env.CODEX_HOME);
  }
  return normalizeWinPath(path.join(os.homedir(), '.codex'));
}

function collectJsonlFilesRecursive(rootDir: string, maxDepth = 4, depth = 0): string[] {
  const results: string[] = [];
  if (depth > maxDepth || !fs.existsSync(rootDir)) return results;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return results;
  }
  for (const entry of entries) {
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectJsonlFilesRecursive(full, maxDepth, depth + 1));
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      results.push(full);
    }
  }
  return results;
}

function parseCodexSessionFile(
  filePath: string,
  historyFallbackMap: Map<string, { text: string; ts: number }>
): HistoryItem | null {
  try {
    const stat = fs.statSync(filePath);
    if (stat.size === 0) return null;

    const lines = readHeadAndTail(filePath, 64 * 1024, 24 * 1024);
    let sessionId = '';
    let cwd = '';
    let gitBranch = '';
    let model = '';
    let firstUserPrompt = '';
    let lastUserPrompt = '';
    let messageCount = 0;
    let latestTs = stat.mtimeMs;

    for (const line of lines) {
      if (!line.startsWith('{')) continue;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }

      const ts = parseTimestamp(obj.timestamp);
      if (ts > latestTs) latestTs = ts;

      const payload = (obj.payload && typeof obj.payload === 'object'
        ? obj.payload
        : {}) as Record<string, unknown>;

      if (obj.type === 'session_meta') {
        if (!sessionId && typeof payload.id === 'string') sessionId = payload.id.trim();
        if (!cwd && typeof payload.cwd === 'string') cwd = normalizeWinPath(payload.cwd);
        const gitObj = payload.git as Record<string, unknown> | undefined;
        if (!gitBranch && gitObj && typeof gitObj.branch === 'string') {
          gitBranch = gitObj.branch.trim();
        }
        if (!model && typeof payload.model === 'string') model = payload.model;
      } else if (obj.type === 'turn_context') {
        if (!cwd && typeof payload.cwd === 'string') cwd = normalizeWinPath(payload.cwd);
        if (!model && typeof payload.model === 'string') model = payload.model;
      } else if (obj.type === 'event_msg' && payload.type === 'user_message') {
        messageCount++;
        const cleaned = cleanPromptText(String(payload.message || ''));
        if (cleaned) {
          if (!firstUserPrompt) firstUserPrompt = cleaned;
          lastUserPrompt = cleaned;
        }
      } else if (obj.type === 'response_item' && payload.type === 'message') {
        const role = String(payload.role || '');
        if (role === 'user' || role === 'assistant') {
          messageCount++;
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
              if (!firstUserPrompt) firstUserPrompt = cleaned;
              lastUserPrompt = cleaned;
            }
          }
        }
      }
    }

    if (!sessionId) {
      // Fallback: extract trailing UUID from rollout-YYYY-MM-DDTHH-MM-SS-<uuid>.jsonl
      const base = path.basename(filePath, '.jsonl');
      const uuidMatch = base.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
      sessionId = uuidMatch ? uuidMatch[1] : base;
    }

    const fb = historyFallbackMap.get(sessionId);
    const title = firstUserPrompt || fb?.text || '';
    if (!title && messageCount === 0) return null;

    return {
      id: sessionId,
      tool: 'codex',
      cwd,
      title: title || `Codex ${sessionId.slice(0, 8)}`,
      preview: lastUserPrompt && lastUserPrompt !== title ? lastUserPrompt : undefined,
      updatedAt: Math.max(latestTs, fb?.ts || 0),
      messageCount,
      gitBranch: gitBranch || undefined,
      model: model || undefined,
    };
  } catch {
    return null;
  }
}

function scanCodexHistory(errors: string[]): HistoryItem[] {
  const codexHome = getCodexHome();
  if (!fs.existsSync(codexHome)) return [];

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
    const files = collectJsonlFilesRecursive(sessionsDir, 4);
    for (const file of files) {
      const parsed = parseCodexSessionFile(file, historyFallbackMap);
      if (parsed) results.push(parsed);
    }
  } catch (err) {
    errors.push(`Codex history: ${(err as Error).message}`);
  }

  return results;
}

export function scanAllHistory(settings: AppSettings): HistoryScanResult {
  const errors: string[] = [];
  const allItems: HistoryItem[] = [];

  // 1) Scan every configured Claude profile (deduplicate by configDir)
  const seenConfigDirs = new Set<string>();
  for (const profile of settings.profiles) {
    const normDir = normalizeWinPath(profile.configDir);
    if (!normDir || seenConfigDirs.has(normDir.toLowerCase())) continue;
    seenConfigDirs.add(normDir.toLowerCase());
    allItems.push(...scanClaudeProfileHistory(profile, errors));
  }
  const claudeCount = allItems.length;

  // 2) Scan AGY history
  const agyItems = scanAgyHistory(errors);
  allItems.push(...agyItems);

  // 3) Scan OpenAI Codex CLI history (~/.codex/sessions)
  const codexItems = scanCodexHistory(errors);
  allItems.push(...codexItems);

  // Exclude soft-deleted (Trashed) chats from active history & folder counts
  const trashedKeys = new Set<string>();
  for (const t of settings.trashedChats || []) {
    trashedKeys.add(t.key);
    trashedKeys.add(`${t.tool}:${t.id}`);
  }
  const activeItems = allItems.filter((it) => {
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
    const key = norm.toLowerCase();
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

  for (const pinnedPath of settings.pinnedFolders) {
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
      claudeCount,
      agyCount: agyItems.length,
      codexCount: codexItems.length,
      errors,
    },
  };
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
 * Full-text search across all past Claude (.jsonl message bodies) and AGY history items.
 * Zero extra tokens — reads only local files on disk.
 */
export function searchHistoryFullText(
  settings: AppSettings,
  query: string,
  folderFilter?: string | null
): FullTextSearchHit[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];

  const scan = scanAllHistory(settings);
  const folderNorm = folderFilter ? normalizeWinPath(folderFilter).toLowerCase() : null;

  const candidates = scan.items.filter(
    (it) => !folderNorm || it.cwd.toLowerCase() === folderNorm
  );

  // Build quick lookup of Claude JSONL files by profileId+sessionId
  const jsonlLookup = new Map<string, string>();
  for (const prof of settings.profiles) {
    const projRoot = path.join(prof.configDir, 'projects');
    if (!fs.existsSync(projRoot)) continue;
    try {
      for (const dir of fs.readdirSync(projRoot, { withFileTypes: true })) {
        if (!dir.isDirectory()) continue;
        const dPath = path.join(projRoot, dir.name);
        for (const f of fs.readdirSync(dPath)) {
          if (!f.endsWith('.jsonl') || f.startsWith('agent-')) continue;
          const sid = f.slice(0, -6);
          jsonlLookup.set(`${prof.id}:${sid}`, path.join(dPath, f));
        }
      }
    } catch {
      // ignore
    }
  }

  const hits: FullTextSearchHit[] = [];
  const MAX_HITS = 40;
  const MAX_READ_BYTES = 384 * 1024;

  for (const item of candidates) {
    if (hits.length >= MAX_HITS) break;

    // 1) Check title / preview first
    const metaText = `${item.title} ${item.preview || ''}`;
    const metaIdx = metaText.toLowerCase().indexOf(q);
    if (metaIdx !== -1) {
      hits.push({
        item,
        snippet: extractSnippetAround(metaText, metaIdx, q.length),
        matchCount: 1,
      });
      continue;
    }

    // 2) For Claude sessions, search inside the local .jsonl message text
    if (item.tool === 'claude') {
      const filePath = jsonlLookup.get(`${item.profileId || 'default'}:${item.id}`);
      if (!filePath || !fs.existsSync(filePath)) continue;
      try {
        const stat = fs.statSync(filePath);
        let raw = '';
        if (stat.size <= MAX_READ_BYTES) {
          raw = fs.readFileSync(filePath, 'utf8');
        } else {
          const fd = fs.openSync(filePath, 'r');
          try {
            const buf = Buffer.alloc(MAX_READ_BYTES);
            fs.readSync(fd, buf, 0, MAX_READ_BYTES, stat.size - MAX_READ_BYTES);
            raw = buf.toString('utf8');
          } finally {
            fs.closeSync(fd);
          }
        }

        if (!raw.toLowerCase().includes(q)) continue;

        let matchCount = 0;
        let bestSnippet = '';

        for (const line of raw.split(/\r?\n/)) {
          if (!line.startsWith('{') || !line.toLowerCase().includes(q)) continue;
          try {
            const obj = JSON.parse(line) as Record<string, unknown>;
            if (obj.isSidechain === true) continue;
            const msg = obj.message as Record<string, unknown> | undefined;
            const text = extractTextFromMessageContent(msg?.content);
            if (!text) continue;
            const cleaned = cleanPromptText(text);
            const idx = cleaned.toLowerCase().indexOf(q);
            if (idx !== -1) {
              matchCount += 1;
              if (!bestSnippet) {
                bestSnippet = extractSnippetAround(cleaned, idx, q.length);
              }
            }
          } catch {
            // ignore bad line
          }
        }

        if (matchCount > 0) {
          hits.push({
            item,
            snippet: bestSnippet || item.title,
            matchCount,
          });
        }
      } catch {
        // ignore unreadable file
      }
    }
  }

  return hits;
}

function isSafeSessionId(id: string): boolean {
  return Boolean(id) && id.length >= 4 && !id.includes('..') && !/[\\/]/.test(id);
}

function removeLineMatchingId(filePath: string, id: string): boolean {
  try {
    if (!fs.existsSync(filePath)) return false;
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.includes(id)) return false;
    const lines = raw.split(/\r?\n/);
    const filtered = lines.filter((l) => !l.includes(id));
    if (filtered.length !== lines.length) {
      fs.writeFileSync(filePath, filtered.join('\n'), 'utf8');
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

function deleteAgySqliteRow(dbPath: string, id: string): boolean {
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
    execFileSync('node', ['-e', helper, dbPath, id], {
      timeout: 4000,
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Permanently deletes a Claude, AGY, or Codex chat session's local files from disk.
 */
export function permanentlyDeleteHistoryItem(
  settings: AppSettings,
  target: { id: string; tool: 'claude' | 'agy' | 'codex'; profileId?: string }
): { ok: boolean; deletedFiles: number; error?: string } {
  const { id, tool, profileId } = target;
  if (!isSafeSessionId(id)) {
    return { ok: false, deletedFiles: 0, error: 'Invalid session ID.' };
  }

  let deletedFiles = 0;

  try {
    if (tool === 'claude') {
      const profiles = profileId
        ? settings.profiles.filter((p) => p.id === profileId)
        : settings.profiles;
      const targets = profiles.length > 0 ? profiles : settings.profiles;

      for (const prof of targets) {
        const projRoot = path.join(prof.configDir, 'projects');
        if (!fs.existsSync(projRoot)) continue;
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
          if (fs.existsSync(subDir) && fs.statSync(subDir).isDirectory()) {
            fs.rmSync(subDir, { recursive: true, force: true });
            deletedFiles++;
          }
          // Clean sessions-index.json if present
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
                    fs.writeFileSync(idxFile, JSON.stringify(parsed, null, 2), 'utf8');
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
        if (deleteAgySqliteRow(path.join(root, 'conversation_summaries.db'), id)) {
          deletedFiles++;
        }
        if (removeLineMatchingId(path.join(root, 'history.jsonl'), id)) {
          deletedFiles++;
        }
      }
      return { ok: true, deletedFiles };
    }

    if (tool === 'codex') {
      const codexHome = getCodexHome();
      const sessionsDir = path.join(codexHome, 'sessions');
      for (const file of collectJsonlFilesRecursive(sessionsDir, 4)) {
        if (path.basename(file).includes(id)) {
          fs.rmSync(file, { force: true });
          deletedFiles++;
        }
      }
      if (removeLineMatchingId(path.join(codexHome, 'history.jsonl'), id)) {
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
 * Automatically purges trashed chats whose 14-day retention window has expired.
 */
export function purgeExpiredTrashedChats(settingsStore: SettingsStore): { purged: number } {
  const settings = settingsStore.get();
  const list = settings.trashedChats || [];
  if (list.length === 0) return { purged: 0 };

  const now = Date.now();
  const expired = list.filter((t) => now >= t.expiresAt);
  if (expired.length === 0) return { purged: 0 };

  const kept = list.filter((t) => now < t.expiresAt);
  const nextAliases = { ...(settings.chatAliases || {}) };

  for (const item of expired) {
    permanentlyDeleteHistoryItem(settings, {
      id: item.id,
      tool: item.tool,
      profileId: item.profileId,
    });
    delete nextAliases[`${item.tool}:${item.id}`];
  }

  settingsStore.update({
    trashedChats: kept,
    chatAliases: nextAliases,
  });

  return { purged: expired.length };
}
