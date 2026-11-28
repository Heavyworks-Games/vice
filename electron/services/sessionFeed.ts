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
  FeedToolCall,
  SessionFeedSnapshot,
  TerminalSession,
} from '../../src/shared/types';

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

function encodeClaudeProjectDir(cwd: string): string {
  // Claude encodes C:\Users\foo\bar as C--Users-foo-bar (replacing :, \, /, spaces with -)
  return cwd.replace(/[:\\/ ]/g, '-');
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

  for (const raw of candidates) {
    if (refs.length >= 6) break;
    const { cleanPath, line } = parsePathAndLine(raw);
    if (!cleanPath) continue;
    const resolved = path.isAbsolute(cleanPath)
      ? path.normalize(cleanPath)
      : baseCwd
        ? path.resolve(baseCwd, cleanPath)
        : cleanPath;
    const key = resolved.toLowerCase();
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

function findClaudeSessionJsonl(
  session: TerminalSession,
  settingsStore: SettingsStore
): string | null {
  const profile = settingsStore.getProfileById(session.profileId);
  const projectsRoot = path.join(profile.configDir, 'projects');
  if (!fs.existsSync(projectsRoot)) return null;

  // 1) If resumed, try direct match across project folders (fast path: encoded cwd first)
  const encodedGuess = session.cwd ? encodeClaudeProjectDir(session.cwd) : '';
  const dirCandidates: string[] = [];

  if (encodedGuess) {
    const exactDir = path.join(projectsRoot, encodedGuess);
    if (fs.existsSync(exactDir)) dirCandidates.push(exactDir);
  }

  try {
    const allDirs = fs.readdirSync(projectsRoot, { withFileTypes: true });
    for (const d of allDirs) {
      if (!d.isDirectory()) continue;
      const full = path.join(projectsRoot, d.name);
      if (!dirCandidates.includes(full)) {
        // Prioritize case-insensitive match on encoded cwd
        if (encodedGuess && d.name.toLowerCase() === encodedGuess.toLowerCase()) {
          dirCandidates.unshift(full);
        } else if (session.resumeId) {
          dirCandidates.push(full);
        }
      }
    }
  } catch {
    return null;
  }

  if (session.resumeId) {
    for (const dir of dirCandidates) {
      const candidate = path.join(dir, `${session.resumeId}.jsonl`);
      if (fs.existsSync(candidate)) return candidate;
    }
  }

  // 2) For brand-new Claude sessions, pick the freshest non-agent JSONL inside this cwd's project dir
  const targetDir = dirCandidates[0];
  if (!targetDir) return null;

  let bestFile: string | null = null;
  let bestMtime = 0;
  try {
    for (const entry of fs.readdirSync(targetDir)) {
      if (!entry.endsWith('.jsonl') || entry.startsWith('agent-')) continue;
      const full = path.join(targetDir, entry);
      const stat = fs.statSync(full);
      if (stat.mtimeMs >= session.createdAt - 15000 && stat.mtimeMs > bestMtime) {
        bestMtime = stat.mtimeMs;
        bestFile = full;
      }
    }
  } catch {
    return null;
  }
  return bestFile;
}

function parseClaudeJsonlFeed(
  filePath: string,
  baseCwd: string,
  forRemote: boolean
): FeedMessage[] {
  const MAX_READ_BYTES = 512 * 1024; // Read up to the latest 512 KB for snappy mobile load
  const stat = fs.statSync(filePath);
  let rawText = '';

  if (stat.size <= MAX_READ_BYTES) {
    rawText = fs.readFileSync(filePath, 'utf8');
  } else {
    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.alloc(MAX_READ_BYTES);
      fs.readSync(fd, buf, 0, MAX_READ_BYTES, stat.size - MAX_READ_BYTES);
      rawText = buf.toString('utf8');
      const nl = rawText.indexOf('\n');
      if (nl !== -1) rawText = rawText.slice(nl + 1);
    } finally {
      fs.closeSync(fd);
    }
  }

  const messages: FeedMessage[] = [];
  const lines = rawText.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith('{')) continue;

    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (obj.isSidechain === true || obj.isMeta === true) continue;

    const ts = typeof obj.timestamp === 'string' ? Date.parse(obj.timestamp) : undefined;
    const msg = obj.message as Record<string, unknown> | undefined;
    const content = msg?.content;

    if (obj.type === 'user') {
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
      if (!text) continue;
      messages.push({
        id: String(obj.uuid || `u-${i}`),
        role: 'user',
        text,
        timestamp: Number.isFinite(ts) ? ts : undefined,
        files: extractFileRefsFromText(text, baseCwd, forRemote),
      });
      continue;
    }

    if (obj.type === 'assistant') {
      const textParts: string[] = [];
      const tools: FeedToolCall[] = [];

      if (typeof content === 'string') {
        textParts.push(content);
      } else if (Array.isArray(content)) {
        for (const blk of content) {
          if (!blk || typeof blk !== 'object') continue;
          const b = blk as Record<string, unknown>;
          if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
            textParts.push(b.text.trim());
          } else if (b.type === 'tool_use' && typeof b.name === 'string') {
            const inp =
              b.input && typeof b.input === 'object' ? (b.input as Record<string, unknown>) : {};
            tools.push(summarizeToolUse(b.name, inp));
          }
        }
      }

      const combinedText = textParts.join('\n\n').trim();
      if (!combinedText && tools.length === 0) continue;

      // Merge consecutive assistant events into one clean card
      const prev = messages[messages.length - 1];
      if (prev && prev.role === 'assistant') {
        if (combinedText) {
          prev.text = prev.text ? `${prev.text}\n\n${combinedText}` : combinedText;
        }
        if (tools.length > 0) {
          prev.tools = [...(prev.tools || []), ...tools];
        }
        prev.timestamp = Number.isFinite(ts) ? ts : prev.timestamp;
        prev.files = extractFileRefsFromText(prev.text, baseCwd, forRemote);
      } else {
        messages.push({
          id: String(obj.uuid || `a-${i}`),
          role: 'assistant',
          text: combinedText,
          timestamp: Number.isFinite(ts) ? ts : undefined,
          tools: tools.length > 0 ? tools : undefined,
          files: extractFileRefsFromText(combinedText, baseCwd, forRemote),
        });
      }
    }
  }

  return messages.slice(-60);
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
      files: extractFileRefsFromText(text, session.cwd, forRemote),
    });
  };

  for (const line of recentLines) {
    const promptMatch = line.match(/^(?:[❯›]\s+|PS\s+[A-Za-z]:\\[^>]*>\s*)(.+)$/);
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

  return messages.slice(-40);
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
    const jsonlPath = findClaudeSessionJsonl(session, settingsStore);
    if (jsonlPath) {
      try {
        const msgs = parseClaudeJsonlFeed(jsonlPath, session.cwd, forRemote);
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
