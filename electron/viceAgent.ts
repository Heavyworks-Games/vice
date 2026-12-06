/**
 * Vice Agent: an interactive terminal REPL on the Claude Agent SDK.
 *
 * Claude tabs of an API-key profile with "Run through Agent SDK" on start this instead of the
 * `claude` CLI, so their usage is Agent SDK usage (which API promotional credits can cover) while
 * keeping Claude Code's tools, CLAUDE.md, settings and session files.
 *
 * Runs on the user's node.exe inside a Vice pty (Vice.exe itself is a GUI exe: no console in a pty).
 * Bundled by scripts/build-electron.mjs to dist-electron/viceAgent.mjs; the SDK stays external.
 *
 * Arguments: --resume <id> [--fork-session] | --continue, --model <name>,
 * --permission-mode <mode>, --dangerously-skip-permissions. Other arguments are ignored.
 * Env: ANTHROPIC_API_KEY (from the profile), CLAUDE_CONFIG_DIR, VICE_CLAUDE_EXE (optional path
 * to a native claude.exe; without it the SDK's own bundled binary is used).
 */
import readline from 'node:readline';
import fs from 'node:fs';
import {
  query,
  type CanUseTool,
  type Options,
  type PermissionMode,
  type PermissionResult,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';

// ---------- terminal styling ----------
const esc = (code: string) => (s: string) => `\x1b[${code}m${s}\x1b[0m`;
const dim = esc('2');
const bold = esc('1');
const red = esc('31');
const green = esc('32');
const yellow = esc('33');
const cyan = esc('36');
const accent = esc('38;2;217;119;87');

const out = (s: string) => process.stdout.write(s);
const line = (s = '') => out(`${s}\n`);

// ---------- arguments ----------
const PERMISSION_MODES: PermissionMode[] = ['default', 'acceptEdits', 'bypassPermissions', 'plan', 'dontAsk', 'auto'];

function parseArgs(argv: string[]) {
  const a: {
    resume?: string;
    fork?: boolean;
    cont?: boolean;
    model?: string;
    mode?: PermissionMode;
  } = {};
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    const next = () => argv[++i];
    if (v === '--resume' || v === '-r') a.resume = next();
    else if (v === '--fork-session') a.fork = true;
    else if (v === '--continue' || v === '-c') a.cont = true;
    else if (v === '--model') a.model = next();
    else if (v === '--permission-mode') {
      const m = next() as PermissionMode;
      if (PERMISSION_MODES.includes(m)) a.mode = m;
    } else if (v === '--dangerously-skip-permissions') a.mode = 'bypassPermissions';
  }
  return a;
}

const args = parseArgs(process.argv.slice(2));

// ---------- input queue (streaming input mode keeps one session alive across turns) ----------
const pending: SDKUserMessage[] = [];
let wake: (() => void) | null = null;
let closed = false;

function send(text: string): void {
  pending.push({
    type: 'user',
    message: { role: 'user', content: text },
    parent_tool_use_id: null,
  });
  wake?.();
}

async function* inputStream(): AsyncGenerator<SDKUserMessage> {
  while (!closed) {
    const msg = pending.shift();
    if (msg) {
      yield msg;
      continue;
    }
    await new Promise<void>((r) => (wake = r));
    wake = null;
  }
}

// ---------- readline ----------
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
const PROMPT = `${accent('❯')} `;
rl.setPrompt(PROMPT);

let turnRunning = false;
let lastCtrlC = 0;
let q: Query | null = null;

function showPrompt(): void {
  if (!turnRunning && !closed) rl.prompt();
}

// ---------- spinner (its text matches what Vice reads as "Claude is working") ----------
let spinTimer: NodeJS.Timeout | null = null;
let spinStart = 0;
let spinShown = false;
let outTokens = 0;
const FRAMES = ['✻', '✽', '✶', '✳', '✢', '·'];

function fmtDur(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}m ${s % 60}s` : `${s}s`;
}

function clearSpinner(): void {
  if (spinShown) {
    out('\r\x1b[2K');
    spinShown = false;
  }
}

function drawSpinner(): void {
  if (!turnRunning || askingPermission) return;
  const frame = FRAMES[Math.floor(Date.now() / 150) % FRAMES.length];
  const tok = outTokens > 0 ? ` · ↓ ${outTokens >= 1000 ? `${(outTokens / 1000).toFixed(1)}k` : outTokens} tokens` : '';
  out(`\r\x1b[2K${accent(frame)} ${dim(`Working… (${fmtDur(Date.now() - spinStart)}${tok} · esc to interrupt)`)}`);
  spinShown = true;
}

function startTurn(): void {
  turnRunning = true;
  spinStart = Date.now();
  outTokens = 0;
  atLineStart = true;
  if (spinTimer) clearInterval(spinTimer);
  spinTimer = setInterval(() => {
    if (!streamingText) drawSpinner();
  }, 150);
}

function endTurn(): void {
  turnRunning = false;
  if (spinTimer) clearInterval(spinTimer);
  spinTimer = null;
  clearSpinner();
}

// ---------- permissions ----------
let askingPermission = false;
let permissionChain: Promise<unknown> = Promise.resolve();

function describeTool(name: string, input: Record<string, unknown>): string {
  const s = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '');
  const detail =
    s('command') || s('file_path') || s('path') || s('pattern') || s('url') || s('query') || s('description') || s('prompt');
  const short = detail.replace(/\s+/g, ' ').slice(0, 160);
  return short ? `${name}(${short}${detail.length > 160 ? '…' : ''})` : name;
}

const canUseTool: CanUseTool = (toolName, input, opts) => {
  const run = async (): Promise<PermissionResult> => {
    if (opts.signal.aborted) return { behavior: 'deny', message: 'Interrupted' };
    askingPermission = true;
    clearSpinner();
    if (!atLineStart) line();
    atLineStart = true;
    line(`${yellow('?')} ${bold(describeTool(toolName, input))}`);
    if (opts.blockedPath) line(dim(`  touches ${opts.blockedPath}`));
    if (toolName === 'Bash' && typeof input.command === 'string' && input.command.length > 160) {
      line(dim(input.command.split('\n').map((l) => `  ${l}`).join('\n')));
    }
    const canAlways = Array.isArray(opts.suggestions) && opts.suggestions.length > 0;
    const choices = canAlways ? '[y]es / [a]lways allow / [n]o' : '[y]es / [n]o';
    const answer = await new Promise<string>((resolve) =>
      rl.question(`  Do you want to proceed? (y/n) ${dim(choices)} `, (ans) => resolve(ans.trim().toLowerCase()))
    );
    askingPermission = false;
    if (answer === 'a' && canAlways) {
      return { behavior: 'allow', updatedInput: input, updatedPermissions: opts.suggestions };
    }
    if (answer === 'y' || answer === 'yes' || answer === '') {
      return { behavior: 'allow', updatedInput: input };
    }
    const why = answer && answer !== 'n' && answer !== 'no' ? answer : '';
    return {
      behavior: 'deny',
      message: why ? `The user declined this tool call and said: ${why}` : 'The user declined this tool call.',
    };
  };
  // Parallel tool calls ask one at a time
  const p = permissionChain.then(run, run);
  permissionChain = p.catch(() => undefined);
  return p;
};

// ---------- rendering ----------
let atLineStart = true;
let streamingText = false;
let sessionId = '';
let totalCost = 0;

function writeText(t: string): void {
  if (!t) return;
  if (!streamingText) {
    clearSpinner();
    if (!atLineStart) line();
    streamingText = true;
  }
  out(t.replace(/\r?\n/g, '\r\n'));
  atLineStart = t.endsWith('\n');
}

function endText(): void {
  if (streamingText) {
    if (!atLineStart) line();
    atLineStart = true;
    streamingText = false;
  }
}

function toolResultPreview(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((b) => (b && typeof b === 'object' && (b as { type?: string }).type === 'text' ? (b as { text: string }).text : '[image]'))
      .join('\n');
  }
  return '';
}

function render(msg: SDKMessage): void {
  switch (msg.type) {
    case 'system': {
      if (msg.subtype === 'init') {
        sessionId = msg.session_id;
        if (!initShown) {
          initShown = true;
          clearSpinner();
          line(
            dim(
              `  ${msg.model} · ${msg.permissionMode} mode · Claude Code ${msg.claude_code_version}` +
                (msg.apiKeySource === 'ANTHROPIC_API_KEY' ? ' · API key' : ` · credentials: ${msg.apiKeySource}`)
            )
          );
          if (msg.apiKeySource !== 'ANTHROPIC_API_KEY') {
            line(yellow('  ! Not using the profile API key. Usage will not bill API credits.'));
          }
        }
      }
      return;
    }
    case 'stream_event': {
      if (msg.parent_tool_use_id) return;
      const ev = msg.event;
      if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') writeText(ev.delta.text);
      else if (ev.type === 'content_block_stop') endText();
      else if (ev.type === 'message_delta' && ev.usage?.output_tokens) outTokens += ev.usage.output_tokens;
      return;
    }
    case 'assistant': {
      const sub = Boolean(msg.parent_tool_use_id);
      for (const block of msg.message.content) {
        if (block.type === 'tool_use') {
          endText();
          clearSpinner();
          const input = (block.input ?? {}) as Record<string, unknown>;
          line(`${sub ? '    ' : ''}${green('●')} ${bold(describeTool(block.name, input))}`);
        } else if (block.type === 'text' && msg.error) {
          endText();
          clearSpinner();
          line(red(block.text));
        }
      }
      return;
    }
    case 'user': {
      if (msg.parent_tool_use_id) return;
      const content = msg.message.content;
      if (!Array.isArray(content)) return;
      for (const block of content) {
        if (block.type !== 'tool_result') continue;
        clearSpinner();
        const text = toolResultPreview(block.content).trim();
        const lines = text ? text.split(/\r?\n/) : ['(no output)'];
        const shown = lines.slice(0, 4).map((l) => (l.length > 200 ? `${l.slice(0, 200)}…` : l));
        const more = lines.length > 4 ? dim(` … +${lines.length - 4} lines`) : '';
        const color = block.is_error ? red : dim;
        line(color(`  ⎿ ${shown.join('\n    ')}`) + more);
      }
      return;
    }
    case 'result': {
      endText();
      endTurn();
      if (msg.subtype === 'success') {
        totalCost += msg.total_cost_usd || 0;
        line(dim(`  ${fmtDur(msg.duration_ms)} · $${(msg.total_cost_usd || 0).toFixed(4)} this turn · $${totalCost.toFixed(4)} session`));
      } else {
        totalCost += msg.total_cost_usd || 0;
        line(red(`  ✗ ${msg.subtype}${msg.errors?.length ? `: ${msg.errors.join('; ')}` : ''}`));
      }
      line();
      // Queued messages start the next turn right away
      if (queuedTurns > 0) {
        queuedTurns--;
        startTurn();
      } else {
        showPrompt();
      }
      return;
    }
    default:
      return;
  }
}

let initShown = false;
let queuedTurns = 0;

// ---------- commands ----------
function help(): void {
  line(dim('  /model <name>   switch model (opus, sonnet, haiku or a full id)'));
  line(dim('  /mode <mode>    permission mode: default, acceptEdits, plan, auto, bypassPermissions'));
  line(dim('  /cost           money spent in this session'));
  line(dim('  /exit           quit'));
  line(dim('  Other /commands (like /compact) go to Claude. Esc or Ctrl+C interrupts a turn.'));
}

async function handleLocal(input: string): Promise<boolean> {
  const [cmd, ...rest] = input.split(/\s+/);
  const arg = rest.join(' ').trim();
  switch (cmd) {
    case '/exit':
    case '/quit':
      shutdown(0);
      return true;
    case '/help':
      help();
      return true;
    case '/cost':
      line(dim(`  $${totalCost.toFixed(4)} spent in this session (Agent SDK, API credits)`));
      return true;
    case '/model':
      if (!arg) {
        line(dim('  Usage: /model <name>'));
        return true;
      }
      try {
        await q?.setModel(arg === 'default' ? undefined : arg);
        line(dim(`  Model set to ${arg}`));
      } catch (err) {
        line(red(`  Could not set the model: ${(err as Error).message}`));
      }
      return true;
    case '/mode': {
      const mode = arg as PermissionMode;
      if (!PERMISSION_MODES.includes(mode)) {
        line(dim(`  Usage: /mode ${PERMISSION_MODES.join(' | ')}`));
        return true;
      }
      try {
        await q?.setPermissionMode(mode);
        line(dim(`  Permission mode: ${mode}`));
      } catch (err) {
        line(red(`  Could not change the mode: ${(err as Error).message}`));
      }
      return true;
    }
    default:
      return false;
  }
}

// ---------- main ----------
function shutdown(code: number): void {
  if (closed) return;
  closed = true;
  endTurn();
  wake?.();
  if (sessionId) line(dim(`\n  Session ${sessionId}`));
  try {
    q?.close();
  } catch {
    // already gone
  }
  rl.close();
  setTimeout(() => process.exit(code), 50);
}

function interrupt(): void {
  if (!turnRunning || !q) return;
  clearSpinner();
  if (!atLineStart) line();
  atLineStart = true;
  streamingText = false;
  line(yellow('  ⎿ Interrupted'));
  q.interrupt().catch(() => undefined);
}

async function main(): Promise<void> {
  const exe = process.env.VICE_CLAUDE_EXE;
  // This process is Electron run as Node; tools Claude starts (npm run dev, electron .) must not inherit that
  delete process.env.ELECTRON_RUN_AS_NODE;
  delete process.env.VICE_CLAUDE_EXE;
  const options: Options = {
    cwd: process.cwd(),
    systemPrompt: { type: 'preset', preset: 'claude_code' },
    // CLAUDE.md, permissions, hooks, MCP servers: the same sources the claude CLI reads
    settingSources: ['user', 'project', 'local'],
    includePartialMessages: true,
    canUseTool,
    env: { ...process.env },
    stderr: (data) => {
      if (/error/i.test(data)) {
        clearSpinner();
        out(dim(data.replace(/\r?\n/g, '\r\n')));
      }
    },
  };
  if (exe && fs.existsSync(exe)) {
    options.pathToClaudeCodeExecutable = exe;
    // an npm install without the native binary: its cli.js runs on the user's node
    if (/\.(c|m)?js$/i.test(exe)) options.executable = 'node';
  }
  if (args.model) options.model = args.model;
  if (args.mode) {
    options.permissionMode = args.mode;
    if (args.mode === 'bypassPermissions') options.allowDangerouslySkipPermissions = true;
  } else {
    options.permissionMode = 'default';
  }
  if (args.resume) {
    options.resume = args.resume;
    if (args.fork) options.forkSession = true;
  } else if (args.cont) {
    options.continue = true;
  }

  line(`${accent('✻')} ${bold('Vice Agent')} ${dim('· Claude Agent SDK · bills API credits')}`);
  line(dim(`  ${process.cwd()}`));
  if (args.resume) line(dim(`  Resuming ${args.resume}${args.fork ? ' (fork)' : ''}`));
  line(dim('  /help for commands'));
  line();

  rl.on('line', async (raw) => {
    const input = raw.trim();
    if (!input) {
      showPrompt();
      return;
    }
    if (input.startsWith('/') && (await handleLocal(input))) {
      showPrompt();
      return;
    }
    if (turnRunning) {
      queuedTurns++;
      line(dim('  (queued for the next turn)'));
    } else {
      startTurn();
    }
    send(input);
  });

  rl.on('SIGINT', () => {
    if (turnRunning) {
      interrupt();
      return;
    }
    const now = Date.now();
    if (now - lastCtrlC < 1500) {
      shutdown(0);
      return;
    }
    lastCtrlC = now;
    rl.write(null, { ctrl: true, name: 'u' });
    line();
    line(dim('  Press Ctrl+C again to exit'));
    showPrompt();
  });

  rl.on('close', () => shutdown(0));

  process.stdin.on('keypress', (_s: string, key: { name?: string } | undefined) => {
    if (key?.name === 'escape' && turnRunning && !askingPermission) interrupt();
  });

  q = query({ prompt: inputStream(), options });

  showPrompt();
  try {
    for await (const msg of q) {
      render(msg);
    }
  } catch (err) {
    endTurn();
    line(red(`\n  Agent SDK error: ${(err as Error).message || String(err)}`));
    if (!exe) {
      line(dim('  Is Claude Code installed? Vice points the SDK at your `claude` command.'));
    }
    line(dim('  Press Enter to close.'));
    rl.once('line', () => shutdown(1));
    return;
  }
  shutdown(0);
}

main().catch((err) => {
  const msg = (err as Error).message || String(err);
  line(red(`Vice Agent failed to start: ${msg}`));
  if (/binary .*not found|pathToClaudeCodeExecutable/i.test(msg)) {
    line(dim('  Vice Agent drives your installed Claude Code. Install it (npm i -g @anthropic-ai/claude-code)'));
    line(dim('  or point Settings > Claude command at it, then open the tab again.'));
  }
  process.exit(1);
});
