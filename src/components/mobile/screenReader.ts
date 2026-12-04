import { Terminal } from '@xterm/xterm';

/**
 * What a session's terminal shows right now, as text lines.
 *
 * The PC's raw output is a stream of cursor movements, so stripping ANSI codes does not give
 * the screen. Instead we replay the buffer into an off-screen xterm of the PTY's exact size
 * (never attached to the DOM) and read the visible rows back.
 */
export async function readSessionScreen(sessionId: string): Promise<string[]> {
  const snap = await window.termdesk.getSessionBuffer(sessionId);
  const cols = Math.max(20, Math.min(500, snap.cols || 120));
  const rows = Math.max(8, Math.min(200, snap.rows || 34));
  const term = new Terminal({ cols, rows, scrollback: 0, allowProposedApi: true });
  try {
    await new Promise<void>((resolve) => term.write(snap.buffer || '', resolve));
    const buf = term.buffer.active;
    const lines: string[] = [];
    for (let y = 0; y < rows; y++) {
      lines.push(buf.getLine(buf.viewportY + y)?.translateToString(true) ?? '');
    }
    return lines;
  } finally {
    term.dispose();
  }
}

export interface ApprovalOption {
  /** 1-based number shown by the agent. */
  number: number;
  label: string;
  /** The menu's cursor is on this option. */
  selected: boolean;
}

export interface ApprovalPrompt {
  question: string;
  /** What the agent wants to do (command, file, ...), a few lines. */
  context: string[];
  options: ApprovalOption[];
}

const BORDER_ONLY = /^[\s─━═╭╮╰╯┌┐└┘├┤┬┴┼│┃▔▁\-_=~·•]*$/;
const OPTION = /^(?:([❯›>▶])\s*)?(\d{1,2})[.)]\s+(.+?)$/;

function cleanLine(line: string): string {
  return line
    .replace(/^[\s│┃|]+/, '')
    .replace(/[\s│┃|]+$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Finds a numbered choice menu at the bottom of the screen, as Claude Code and Codex draw for
 * permission prompts ("Do you want to proceed?  ❯ 1. Yes  2. ...  3. No").
 */
export function parseApprovalPrompt(screen: string[]): ApprovalPrompt | null {
  const lines = screen.map(cleanLine);
  let last = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (OPTION.test(lines[i])) {
      last = i;
      break;
    }
  }
  if (last < 0) return null;

  // Walk up through the option block (wrapped option text sits between numbered lines).
  const optionRows: Array<{ idx: number; m: RegExpExecArray }> = [];
  // One blank or border-only row is tolerated: a box's right edge wraps onto its own row
  // when the PTY is a column too narrow.
  let first = last;
  let gap = 0;
  for (let i = last; i >= 0 && last - i < 16; i--) {
    const m = OPTION.exec(lines[i]);
    if (m) {
      optionRows.unshift({ idx: i, m });
      first = i;
      gap = 0;
      if (m[2] === '1') break;
    } else if (!lines[i] || BORDER_ONLY.test(lines[i])) {
      if (++gap > 1) break;
    } else {
      gap = 0;
    }
  }
  if (optionRows.length < 2 || optionRows[0].m[2] !== '1') return null;
  const options: ApprovalOption[] = [];
  for (let k = 0; k < optionRows.length; k++) {
    const { idx, m } = optionRows[k];
    if (Number(m[2]) !== k + 1) return null;
    // Append wrapped continuation lines that follow this option.
    let label = m[3];
    const nextIdx = k + 1 < optionRows.length ? optionRows[k + 1].idx : last + 1;
    for (let j = idx + 1; j < nextIdx; j++) {
      if (lines[j] && !BORDER_ONLY.test(lines[j])) label += ` ${lines[j]}`;
    }
    options.push({ number: k + 1, label: label.replace(/\s*\((?:esc|tab)[^)]*\)\s*$/i, '').trim(), selected: Boolean(m[1]) });
  }
  if (!options.some((o) => o.selected)) options[0].selected = true;

  // Question: the nearest text line above the options; context: the block above that.
  let q = first - 1;
  while (q >= 0 && (!lines[q] || BORDER_ONLY.test(lines[q]))) q--;
  const question = q >= 0 ? lines[q] : 'Choose an option';
  const context: string[] = [];
  for (let i = q - 1; i >= 0 && context.length < 8; i--) {
    const l = lines[i];
    if (BORDER_ONLY.test(l)) {
      if (context.length > 0) break;
      continue;
    }
    context.unshift(l);
  }
  return { question, context, options };
}

/** Keys that move a menu's cursor from the selected option to `target` and confirm it. */
export function keysForOption(prompt: ApprovalPrompt, target: number): string {
  const current = prompt.options.find((o) => o.selected)?.number ?? 1;
  const delta = target - current;
  const step = delta > 0 ? '\x1b[B' : '\x1b[A';
  return step.repeat(Math.abs(delta)) + '\r';
}

/** Last few non-blank lines of the screen, for prompts that are not a numbered menu. */
export function screenTail(screen: string[], max = 6): string[] {
  const out: string[] = [];
  for (let i = screen.length - 1; i >= 0 && out.length < max; i--) {
    const l = cleanLine(screen[i]);
    if (l && !BORDER_ONLY.test(l)) out.unshift(l);
  }
  return out;
}
