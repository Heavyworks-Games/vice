import fs from 'node:fs';
import path from 'node:path';
import type { SettingsStore } from './settingsStore';
import type { PtyManager } from './ptyManager';
import {
  classifyFileKind,
  getFileBasename,
  parsePathAndLine,
} from '../../src/shared/filePreview';
import type {
  FeedFileRef,
  FeedMessage,
  FeedPart,
  FeedToolCall,
  SessionFeedSnapshot,
  TerminalSession,
} from '../../src/shared/types';
import { FileStatCache, pathKey } from './fsUtil';
import { findPosixPaths } from '../../src/shared/pathText';
import { IncrementalJsonlReader } from './jsonlIncremental';

function stripInjectedTags(raw: string): string {
  return raw
    .replace(/<ide_opened_file>[\s\S]*?<\/ide_opened_file>/gi, '')
    .replace(/<ide_selection>[\s\S]*?<\/ide_selection>/gi, '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '')
    .replace(/<command-message>[\s\S]*?<\/command-message>/gi, '')
    .replace(/<command-name>([\s\S]*?)<\/command-name>/gi, '$1 ')
    .replace(/<local-command-stdout>[\s\S]*?<\/local-command-stdout>/gi, '')
    .trim();
}

/**
 * Claude Code puts background-task events into the chat as a user message:
 * <task-notification>…<status>completed</status><summary>Background command "x" completed</summary>…
 * followed by a hint for the model. They are shown as short notices, never as raw XML.
 */
function taskNotices(raw: string): string[] | null {
  if (!/<task-notification>/i.test(raw)) return null;
  const out: string[] = [];
  const re = /<task-notification>([\s\S]*?)<\/task-notification>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const body = m[1];
    const summary = /<summary>([\s\S]*?)<\/summary>/i.exec(body)?.[1]?.trim();
    const status = /<status>([\s\S]*?)<\/status>/i.exec(body)?.[1]?.trim();
    out.push(summary || (status ? `Background task ${status}` : 'Background task update'));
  }
  return out;
}

function extractFileRefsFromText(text: string, baseCwd: string, forRemote: boolean): FeedFileRef[] {
  const seen = new Set<string>();
  const refs: FeedFileRef[] = [];

  const candidates: string[] = [];
  const quotedRe = /["']([A-Za-z]:[\\/][^"'\r\n<>|*?\t]{2,})["']/g;
  let m: RegExpExecArray | null;
  while ((m = quotedRe.exec(text)) !== null) {
    candidates.push(m[1].trim());
  }

  const extRe =
    /(?:^|[\s([{'"`])([A-Za-z]:[\\/](?:[^\\/:*?"<>|\r\n]+[\\/])*[^\\/:*?"<>|\r\n]+\.[A-Za-z0-9]{1,8}(?::\d+(?::\d+)?)?)/g;
  while ((m = extRe.exec(text)) !== null) {
    candidates.push(m[1].trim());
  }
  if (process.platform !== 'win32') candidates.push(...findPosixPaths(text).map((h) => h.text));

  for (const raw of candidates) {
    if (refs.length >= 6) break;
    const { cleanPath, line } = parsePathAndLine(raw);
    if (!cleanPath) continue;
    const resolved = path.isAbsolute(cleanPath)
      ? path.normalize(cleanPath)
      : baseCwd
        ? path.resolve(baseCwd, cleanPath)
        : cleanPath;
    const key = pathKey(resolved);
    if (seen.has(key)) continue;

    try {
      if (!fs.existsSync(resolved)) continue;
      const stat = fs.statSync(resolved);
      const kind = classifyFileKind(resolved, stat.isDirectory());
      if (kind === 'folder' || kind === 'unsupported') continue;
      seen.add(key);

      const name = getFileBasename(resolved);
      const mediaUrl =
        kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'pdf'
          ? forRemote
            ? `/api/media?path=${encodeURIComponent(resolved)}&v=${Math.round(stat.mtimeMs)}`
            : `vice-file://local/${encodeURIComponent(name)}?path=${encodeURIComponent(resolved)}&v=${Math.round(stat.mtimeMs)}`
          : undefined;

      refs.push({ path: resolved, name, kind, line, mediaUrl });
    } catch {
      // ignore unreadable paths
    }
  }

  return refs;
}

function summarizeToolUse(name: string, input: Record<string, unknown>): FeedToolCall {
  const str = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '');
  let summary = '';
  let detail = '';

  const filePath = str('file_path') || str('path') || str('notebook_path');
  const command = str('command');
  const pattern = str('pattern') || str('query') || str('url');

  if (filePath) {
    summary = getFileBasename(filePath);
    detail = filePath;
    if (str('old_string') || str('new_string')) {
      const oldLines = str('old_string')
        .split('\n')
        .slice(0, 14)
        .map((l) => `- ${l}`);
      const newLines = str('new_string')
        .split('\n')
        .slice(0, 14)
        .map((l) => `+ ${l}`);
      detail = `${filePath}\n\n${[...oldLines, ...newLines].join('\n')}`;
    }
  } else if (command) {
    summary = command.length > 70 ? `${command.slice(0, 67)}...` : command;
    detail = command;
  } else if (pattern) {
    summary = pattern.length > 70 ? `${pattern.slice(0, 67)}...` : pattern;
    detail = pattern;
  } else {
    try {
      const raw = JSON.stringify(input, null, 2);
      summary = Object.keys(input).slice(0, 3).join(', ');
      detail = raw.length > 600 ? `${raw.slice(0, 600)}\n...` : raw;
    } catch {
      summary = '';
    }
  }

  return { name, summary, detail: detail || undefined };
}

interface RawFeedMessage {
  id: string;
  role: 'user' | 'assistant' | 'notice';
  text: string;
  timestamp?: number;
  tools?: FeedToolCall[];
  parts?: FeedPart[];
  /** Images the assistant looked at or sent (Read / SendUserFile), shown under its reply. */
  media?: string[];
}

const IMAGE_PATH_RE = /^(?:[A-Za-z]:[\\/]|\/).+\.(png|jpe?g|gif|webp|bmp|svg)$/i;

/** Image files an assistant tool call opened or sent to the user. */
function toolMedia(name: string, input: Record<string, unknown>): string[] {
  if (!/^(Read|SendUserFile)$/.test(name)) return [];
  const out: string[] = [];
  for (const k of ['file_path', 'path', 'file']) {
    const v = input[k];
    if (typeof v === 'string' && IMAGE_PATH_RE.test(v.trim())) out.push(v.trim());
  }
  const files = input.files;
  if (Array.isArray(files)) for (const f of files) if (typeof f === 'string' && IMAGE_PATH_RE.test(f.trim())) out.push(f.trim());
  return out;
}

interface FeedFileState {
  messages: RawFeedMessage[];
  lineNo: number;
}

const COMPACT_NOTICE = 'Context compacted: Claude continues from a summary';

/** A short notice line; the same notice twice in a row (a summary split over entries) shows once. */
function pushNotice(s: FeedFileState, id: string, text: string, timestamp?: number): void {
  const last = s.messages[s.messages.length - 1];
  if (last && last.role === 'notice' && last.text === text) return;
  s.messages.push({ id, role: 'notice', text, timestamp });
}

const FEED_MAX_MESSAGES = 60;
const FEED_KEEP_MESSAGES = 120;

function feedLine(rawLine: string, s: FeedFileState): void {
  const i = s.lineNo++;
  const line = rawLine.trim();
  if (!line.startsWith('{')) return;

  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return;
  }

  if (obj.isSidechain === true || obj.isMeta === true) return;

  const parsedTs = typeof obj.timestamp === 'string' ? Date.parse(obj.timestamp) : NaN;
  const ts = Number.isFinite(parsedTs) ? parsedTs : undefined;
  const msg = obj.message as Record<string, unknown> | undefined;
  const content = msg?.content;

  // A message typed while Claude was working is delivered into the running turn and stored as an
  // attachment, not as a user message: show it like one (task notifications become notices).
  if (obj.type === 'attachment') {
    const att = obj.attachment as Record<string, unknown> | undefined;
    if (!att || att.type !== 'queued_command') return;
    const prompt = att.prompt;
    let raw = '';
    if (typeof prompt === 'string') raw = prompt;
    else if (Array.isArray(prompt)) {
      raw = prompt
        .map((b) => (b && typeof b === 'object' && (b as Record<string, unknown>).type === 'text' ? String((b as Record<string, unknown>).text || '') : ''))
        .join('\n');
    }
    const notices = taskNotices(raw);
    if (notices) {
      notices.forEach((n, k) => s.messages.push({ id: `${String(obj.uuid || `q-${i}`)}-n${k}`, role: 'notice', text: n, timestamp: ts }));
      return;
    }
    const text = stripInjectedTags(raw);
    if (!text) return;
    const last = s.messages[s.messages.length - 1];
    if (last && last.role === 'user' && last.text === text) return;
    s.messages.push({ id: String(obj.uuid || `q-${i}`), role: 'user', text, timestamp: ts });
    return;
  }

  if (obj.type === 'user') {
    // Claude Code stores the summary it writes when the context is compacted as a user message
    // (not isMeta): show one short notice, not a wall of text in the user's own bubble.
    if (obj.isCompactSummary === true) {
      pushNotice(s, String(obj.uuid || `c-${i}`), COMPACT_NOTICE, ts);
      return;
    }
    let text = '';
    if (typeof content === 'string') {
      text = stripInjectedTags(content);
    } else if (Array.isArray(content)) {
      const parts: string[] = [];
      for (const blk of content) {
        if (typeof blk === 'string') {
          parts.push(blk);
        } else if (blk && typeof blk === 'object') {
          const b = blk as Record<string, unknown>;
          if (b.type === 'text' && typeof b.text === 'string') {
            parts.push(b.text);
          }
        }
      }
      text = stripInjectedTags(parts.join('\n'));
    }
    const notices = taskNotices(text);
    if (notices) {
      notices.forEach((n, k) => s.messages.push({ id: `${String(obj.uuid || `u-${i}`)}-n${k}`, role: 'notice', text: n, timestamp: ts }));
      return;
    }
    if (!text) return;
    // older transcripts carry no isCompactSummary flag; "[Request interrupted…]" is written by the CLI
    if (text.startsWith('This session is being continued from a previous conversation')) {
      pushNotice(s, String(obj.uuid || `c-${i}`), COMPACT_NOTICE, ts);
      return;
    }
    if (/^\[Request interrupted by user[^\]]*\]$/.test(text)) {
      pushNotice(s, String(obj.uuid || `x-${i}`), 'Interrupted', ts);
      return;
    }
    s.messages.push({ id: String(obj.uuid || `u-${i}`), role: 'user', text, timestamp: ts });
  } else if (obj.type === 'assistant') {
    const textParts: string[] = [];
    const tools: FeedToolCall[] = [];
    const parts: FeedPart[] = [];
    const media: string[] = [];

    if (typeof content === 'string') {
      if (content.trim()) {
        textParts.push(content);
        parts.push({ kind: 'text', text: content.trim() });
      }
    } else if (Array.isArray(content)) {
      for (const blk of content) {
        if (!blk || typeof blk !== 'object') continue;
        const b = blk as Record<string, unknown>;
        if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
          textParts.push(b.text.trim());
          parts.push({ kind: 'text', text: b.text.trim() });
        } else if (b.type === 'tool_use' && typeof b.name === 'string') {
          const inp =
            b.input && typeof b.input === 'object' ? (b.input as Record<string, unknown>) : {};
          const tool = summarizeToolUse(b.name, inp);
          media.push(...toolMedia(b.name, inp));
          tools.push(tool);
          parts.push({ kind: 'tool', tool });
        }
      }
    }

    const combinedText = textParts.join('\n\n').trim();
    if (!combinedText && tools.length === 0) return;

    // Merge consecutive assistant events into one clean card (file refs are computed later,
    // once, on the final messages only — no O(n²) rescans of the growing text)
    const prev = s.messages[s.messages.length - 1];
    if (prev && prev.role === 'assistant') {
      if (combinedText) {
        prev.text = prev.text ? `${prev.text}\n\n${combinedText}` : combinedText;
      }
      if (tools.length > 0) {
        prev.tools = [...(prev.tools || []), ...tools];
      }
      prev.parts = [...(prev.parts || []), ...parts];
      if (media.length) prev.media = [...(prev.media || []), ...media].slice(-6);
      prev.timestamp = ts ?? prev.timestamp;
    } else {
      s.messages.push({
        id: String(obj.uuid || `a-${i}`),
        role: 'assistant',
        text: combinedText,
        timestamp: ts,
        media: media.length ? media.slice(-6) : undefined,
        tools: tools.length > 0 ? tools : undefined,
        parts,
      });
    }
  } else {
    return;
  }

  if (s.messages.length > FEED_KEEP_MESSAGES * 2) {
    s.messages.splice(0, s.messages.length - FEED_KEEP_MESSAGES);
  }
}

/**
 * Per-file incremental feed state: first read covers the latest 512 KB (snappy mobile load),
 * afterwards only appended bytes are parsed while the agent streams.
 */
const feedReader = new IncrementalJsonlReader<FeedFileState>({
  init: () => ({ messages: [], lineNo: 0 }),
  onLine: feedLine,
  initialTailBytes: 512 * 1024,
  maxEntries: 64,
});

/**
 * File refs per (message id, text length, remote flag): a finished message is scanned once
 * (short TTL so newly created / overwritten files and their media `v=` stamps refresh).
 */
const fileRefsMemo = new Map<string, { refs: FeedFileRef[]; at: number }>();
const FILE_REFS_TTL_MS = 20_000;

function fileRefsFor(msg: RawFeedMessage, baseCwd: string, forRemote: boolean): FeedFileRef[] {
  const key = `${forRemote ? 'r' : 'l'}|${msg.id}|${msg.text.length}|${msg.media?.length || 0}`;
  const now = Date.now();
  const hit = fileRefsMemo.get(key);
  if (hit && now - hit.at < FILE_REFS_TTL_MS) return hit.refs;
  // images the assistant opened/sent go first (quoted, so paths with spaces resolve)
  const scan = msg.media?.length ? [...msg.media.map((m) => `"${m}"`), msg.text].join('\n') : msg.text;
  const refs = extractFileRefsFromText(scan, baseCwd, forRemote);
  fileRefsMemo.delete(key);
  fileRefsMemo.set(key, { refs, at: now });
  while (fileRefsMemo.size > 1500) {
    const oldest = fileRefsMemo.keys().next().value;
    if (oldest === undefined) break;
    fileRefsMemo.delete(oldest);
  }
  return refs;
}

/** Built feed per (session, file, remote flag), valid while the file's (mtime,size) is unchanged. */
const builtFeedCache = new FileStatCache<FeedMessage[]>(64);

function parseClaudeJsonlFeed(
  sessionId: string,
  filePath: string,
  baseCwd: string,
  forRemote: boolean
): FeedMessage[] {
  const stat = fs.statSync(filePath);
  const cacheKey = `${sessionId}|${forRemote ? 'r' : 'l'}|${filePath}`;
  const cached = builtFeedCache.get(cacheKey, stat);
  if (cached) return cached;

  const state = feedReader.readSync(filePath);
  if (!state) return [];
  // Cut to the final messages BEFORE extracting file refs
  const messages: FeedMessage[] = state.messages.slice(-FEED_MAX_MESSAGES).map((m) => ({
    id: m.id,
    role: m.role,
    text: m.text,
    timestamp: m.timestamp,
    tools: m.tools,
    parts: m.parts,
    files: fileRefsFor(m, baseCwd, forRemote),
  }));
  builtFeedCache.set(cacheKey, stat, messages);
  return messages;
}

function cleanTerminalForReader(rawTranscript: string): string {
  const lines = rawTranscript
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n');

  const cleaned: string[] = [];
  let blankStreak = 0;

  for (let line of lines) {
    // Strip pure box-drawing separator lines (e.g. ──────────, ════════, ╭─────╮)
    const trimmed = line.trim();
    if (!trimmed) {
      blankStreak += 1;
      if (blankStreak <= 1) cleaned.push('');
      continue;
    }
    if (/^[─━═╭╮╰╯┌┐└┘├┤┬┴┼│┃▀▄█░▒▓·•\-_=~]{4,}$/.test(trimmed)) {
      continue;
    }
    // Strip leading/trailing single vertical box borders │
    line = line.replace(/^\s*[│┃]\s?/, '').replace(/\s?[│┃]\s*$/, '');
    if (!line.trim()) continue;
    // Skip spinner-only / tiny status-noise lines
    if (/^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏◐◓◑◒⣾⣽⣻⢿⡿⣟⣯⣷]+$/.test(line.trim())) {
      continue;
    }
    blankStreak = 0;
    cleaned.push(line.replace(/\s+$/, ''));
  }

  return cleaned.join('\n').trim();
}

function buildTerminalReaderFeed(
  session: TerminalSession,
  cleanTranscript: string,
  forRemote: boolean
): FeedMessage[] {
  const cleaned = cleanTerminalForReader(cleanTranscript);
  if (!cleaned) return [];

  // Keep the most recent ~300 lines so mobile scrolling stays super fast
  const allLines = cleaned.split('\n');
  const recentLines = allLines.slice(-320);

  // Split into readable blocks whenever a prompt line starts (❯ ..., > ..., PS C:\...> ...)
  const messages: FeedMessage[] = [];
  let curRole: 'user' | 'terminal' = 'terminal';
  let curBuf: string[] = [];
  let idx = 0;

  const flush = () => {
    const text = curBuf.join('\n').trim();
    curBuf = [];
    if (!text) return;
    idx += 1;
    messages.push({
      id: `term-${idx}`,
      role: curRole,
      text,
    });
  };

  for (const line of recentLines) {
    const promptMatch = line.match(/^(?:[❯›]\s+|PS\s+[A-Za-z]:\\[^>]*>\s*|[\w.-]+@[\w.-]+[: ][^$%#]*[$%#]\s+)(.+)$/);
    if (promptMatch && promptMatch[1].trim().length > 0 && promptMatch[1].trim().length < 220) {
      flush();
      curRole = 'user';
      curBuf.push(promptMatch[1].trim());
      flush();
      curRole = 'terminal';
      continue;
    }
    curBuf.push(line);
  }
  flush();

  // Cut first, then extract file refs only for the blocks actually returned
  return messages.slice(-40).map((m) => ({
    ...m,
    files: extractFileRefsFromText(m.text, session.cwd, forRemote),
  }));
}

export function buildSessionFeed(
  sessionId: string,
  ptyManager: PtyManager,
  settingsStore: SettingsStore,
  forRemote: boolean
): SessionFeedSnapshot {
  const session = ptyManager.listSessions().find((s) => s.id === sessionId);
  if (!session) {
    return { source: 'terminal-reader', messages: [], updatedAt: Date.now() };
  }

  if (session.tool === 'claude') {
    // D2: exact transcript latched for this pty (not just the freshest file in the folder)
    const jsonlPath = ptyManager.resolveClaudeSessionFile(sessionId);
    if (jsonlPath) {
      try {
        const msgs = parseClaudeJsonlFeed(sessionId, jsonlPath, session.cwd, forRemote);
        if (msgs.length > 0) {
          return {
            source: 'claude-jsonl',
            messages: msgs,
            updatedAt: Date.now(),
          };
        }
      } catch {
        // fall back to terminal reader
      }
    }
  }

  const clean = ptyManager.getCleanTranscript(sessionId);
  return {
    source: 'terminal-reader',
    messages: buildTerminalReaderFeed(session, clean, forRemote),
    updatedAt: Date.now(),
  };
}
