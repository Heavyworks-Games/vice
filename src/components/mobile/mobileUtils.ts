import {
  Bot,
  FilePen,
  FilePlus2,
  FileText,
  Globe,
  ListChecks,
  Plug,
  Search,
  SquareTerminal,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import type { FeedPart, FeedToolCall, TerminalSession, ToolKind } from '../../shared/types';

export const TOOL_LABEL: Record<ToolKind, string> = {
  claude: 'Claude',
  codex: 'Codex',
  agy: 'AGY',
  shell: 'Shell',
};

export function folderName(p: string | undefined): string {
  if (!p) return '';
  return p.split(/[\\/]+/).filter(Boolean).pop() || p;
}

/** "now", "5m", "3h", "Yesterday", "Mon", "12 Mar". */
export function relativeTime(ts: number | undefined, now = Date.now()): string {
  if (!ts) return '';
  const sec = Math.max(0, Math.round((now - ts) / 1000));
  if (sec < 45) return 'now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m`;
  const d = new Date(ts);
  const today = new Date(now);
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  if (ts >= startOfToday) return `${Math.round(min / 60)}h`;
  if (ts >= startOfToday - 86400000) return 'Yesterday';
  if (ts >= startOfToday - 6 * 86400000) return d.toLocaleDateString(undefined, { weekday: 'short' });
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

export function clockTime(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return time;
  return `${d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}, ${time}`;
}

export type StatusTone = 'working' | 'waiting' | 'idle' | 'exited';

export function sessionStatus(s: Pick<TerminalSession, 'status' | 'tool'>): { tone: StatusTone; label: string } {
  switch (s.status) {
    case 'waiting':
      return { tone: 'waiting', label: 'Needs you' };
    case 'running':
      return { tone: 'working', label: s.tool === 'shell' ? 'Running' : 'Working' };
    case 'starting':
      return { tone: 'working', label: 'Starting' };
    case 'exited':
      return { tone: 'exited', label: 'Ended' };
    default:
      return { tone: 'idle', label: 'Idle' };
  }
}

/** Sort order for the session list: needs-you first, then working, then most recent. */
export function sessionRank(s: TerminalSession): number {
  if (s.status === 'waiting') return 0;
  if (s.status === 'running' || s.status === 'starting') return 1;
  if (s.status === 'exited') return 3;
  return 2;
}

/** Plain-language row for one tool call: icon, past-tense verb, short target. */
export function describeToolCall(t: FeedToolCall): { icon: LucideIcon; verb: string; target: string } {
  const name = t.name || '';
  const target = t.summary || '';
  const mcp = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(name);
  if (mcp) return { icon: Plug, verb: mcp[2].replace(/_/g, ' '), target: target || mcp[1] };
  switch (name) {
    case 'Read':
    case 'NotebookRead':
      return { icon: FileText, verb: 'Read', target };
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return { icon: FilePen, verb: 'Edited', target };
    case 'Write':
      return { icon: FilePlus2, verb: 'Wrote', target };
    case 'Bash':
    case 'PowerShell':
    case 'BashOutput':
      return { icon: SquareTerminal, verb: 'Ran', target };
    case 'Grep':
    case 'Glob':
    case 'LS':
      return { icon: Search, verb: 'Searched', target };
    case 'WebFetch':
      return { icon: Globe, verb: 'Fetched', target };
    case 'WebSearch':
      return { icon: Globe, verb: 'Searched the web', target };
    case 'Task':
    case 'Agent':
      return { icon: Bot, verb: 'Delegated', target };
    case 'TodoWrite':
      return { icon: ListChecks, verb: 'Updated the plan', target: '' };
    default:
      return { icon: Wrench, verb: name, target };
  }
}

/** Sends text to a session as one prompt (bracketed paste when multi-line) followed by Enter. */
export function sendPrompt(sessionId: string, text: string): void {
  if (window.termdesk.submitPrompt) {
    window.termdesk.submitPrompt(sessionId, text);
    return;
  }
  const isMulti = text.includes('\n');
  const body = isMulti ? `\x1b[200~${text}\x1b[201~` : text;
  window.termdesk.writeSession(sessionId, body);
  window.setTimeout(() => window.termdesk.writeSession(sessionId, '\r'), isMulti ? 45 : 15);
}

export const KEYS = {
  esc: '\x1b',
  tab: '\t',
  enter: '\r',
  up: '\x1b[A',
  down: '\x1b[B',
  left: '\x1b[D',
  right: '\x1b[C',
  ctrlC: '\x03',
  shiftTab: '\x1b[Z',
} as const;

/**
 * Splits a terminal-read reply (Codex, Antigravity…) into prose and tool steps. Agent CLIs
 * print one "• " (or "● " / "⏺ ") bullet per step: "• Ran npm test" with indented output
 * under it, or a plain sentence. Startup banners (box drawing) and the trailing prompt are dropped.
 */
const TERMINAL_STEP_VERBS: Record<string, string> = {
  edited: 'Edit',
  updated: 'Edit',
  ran: 'Bash',
  running: 'Bash',
  read: 'Read',
  explored: 'Grep',
  searched: 'Grep',
  listed: 'Grep',
  added: 'Write',
  created: 'Write',
  wrote: 'Write',
  deleted: 'Write',
};

export function parseTerminalReply(text: string): FeedPart[] {
  const lines = text.replace(/\r/g, '').split('\n');
  const items: string[][] = [];
  let cur: string[] | null = null;
  const preamble: string[] = [];
  for (const line of lines) {
    if (/^\s*[•●⏺]\s/.test(line)) {
      cur = [line.replace(/^\s*[•●⏺]\s+/, '')];
      items.push(cur);
    } else if (cur) {
      // An unindented line after a blank one is the agent talking again, not step output.
      const prevBlank = cur.length > 1 && !cur[cur.length - 1].trim();
      if (prevBlank && /^\S/.test(line) && !/^[›>❯]/.test(line)) {
        cur = [line];
        items.push(cur);
      } else {
        cur.push(line);
      }
    } else {
      preamble.push(line);
    }
  }
  const out: FeedPart[] = [];
  // Before the first step comes the CLI's startup banner: drop it. With no steps at all
  // it is plain output, kept as-is.
  const pre = items.length ? '' : preamble.join('\n').trim();
  if (pre && !/^[›>❯]\s*$/.test(pre)) out.push({ kind: 'text', text: '```\n' + pre + '\n```' });

  for (const item of items) {
    // Drop the trailing empty prompt line ("›", ">") and blank tail.
    while (item.length > 1 && /^\s*([›>❯]\s*)?$/.test(item[item.length - 1])) item.pop();
    const head = item[0].trim();
    const verb = head.split(/\s+/)[0].toLowerCase();
    const toolName = TERMINAL_STEP_VERBS[verb];
    if (toolName) {
      const rest = item.slice(1);
      const indent = Math.min(...rest.filter((l) => l.trim()).map((l) => l.match(/^\s*/)![0].length), 99);
      const detail = rest
        .map((l) => l.slice(indent === 99 ? 0 : indent).replace(/^└\s?/, ''))
        .join('\n')
        .trim();
      out.push({
        kind: 'tool',
        tool: { name: toolName, summary: head.slice(head.split(/\s+/)[0].length).trim(), detail: detail || undefined },
      });
    } else {
      // Prose: unwrap the hard line breaks the terminal width added, keep blank-line paragraphs.
      const prose = item
        .map((l) => l.trim())
        .join('\n')
        .replace(/([^\n])\n(?=[^\n\-*\d#>|`])/g, '$1 ');
      out.push({ kind: 'text', text: prose.trim() });
    }
  }
  return out;
}

/** A CLI's startup box ("OpenAI Codex (v0.46) · model: … directory: …") with no reply in it. */
export function isStartupBanner(text: string): boolean {
  const t = text.trim();
  if (!t || /^\s*[•●⏺]\s/m.test(t) || t.split('\n').length > 12) return false;
  return /(OpenAI Codex|Antigravity|Claude Code|^>_ )/m.test(t) || /model:.*directory:/i.test(t);
}

const STEP_PHRASES: Record<string, (n: number) => string> = {
  Edited: (n) => (n === 1 ? 'edited a file' : `edited ${n} files`),
  Wrote: (n) => (n === 1 ? 'created a file' : `created ${n} files`),
  Read: (n) => (n === 1 ? 'read a file' : `read ${n} files`),
  Ran: (n) => (n === 1 ? 'ran a command' : `ran ${n} commands`),
  Searched: (n) => (n === 1 ? 'searched the code' : `searched ${n} times`),
  Fetched: (n) => (n === 1 ? 'fetched a page' : `fetched ${n} pages`),
  'Searched the web': (n) => (n === 1 ? 'searched the web' : `searched the web ${n} times`),
  Delegated: (n) => (n === 1 ? 'ran a subagent' : `ran ${n} subagents`),
  'Updated the plan': () => 'updated the plan',
};

/** "Edited 2 files, ran a command and read 3 files", in the order the steps first happened. */
export function summarizeToolCalls(tools: FeedToolCall[]): string {
  const counts = new Map<string, number>();
  for (const t of tools) {
    const v = describeToolCall(t).verb;
    counts.set(v, (counts.get(v) || 0) + 1);
  }
  const parts = [...counts].map(([verb, n]) =>
    STEP_PHRASES[verb] ? STEP_PHRASES[verb](n) : n === 1 ? `used ${verb}` : `used ${verb} ${n} times`
  );
  const shown = parts.slice(0, 3);
  if (parts.length > 3) shown.push(`${parts.length - 3} more`);
  const text = shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}` : shown[0] || '';
  return text.charAt(0).toUpperCase() + text.slice(1);
}
