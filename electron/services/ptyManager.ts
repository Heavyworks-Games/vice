import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as pty from 'node-pty';
import type {
  ClaudeProfile,
  CreateSessionRequest,
  SessionBufferSnapshot,
  SessionStatus,
  TerminalSession,
  ToolAvailability,
} from '../../src/shared/types';
import { normalizeWinPath, SettingsStore } from './settingsStore';
import { CLAUDE_SESSION_ID_RE, encodeClaudeProjectDir, systemExe } from './fsUtil';

interface ResolvedSpawn {
  file: string;
  args: string[];
}

interface LiveSession {
  meta: TerminalSession;
  request: CreateSessionRequest;
  proc: pty.IPty;
  buffer: string;
  seq: number;
  tailAnsiStripped: string;
  idleTimer: NodeJS.Timeout | null;
  runningSince: number;
  turnArmed: boolean;
  notifiedForTurn: boolean;
  lastNotifiedAt: number;
  detectedContextLimit?: number;
  /** Set by kill()/restart(): late node-pty events of this instance must be ignored (C1). */
  disposed: boolean;
  disposables: pty.IDisposable[];
  /** D2: exact Claude transcript (.jsonl) latched for this pty once detected. */
  claudeSessionFile?: string;
  claudeSuccessorCheckAt: number;
  /** Timestamps of submitted turns (anchors to attribute newly created Claude transcripts). */
  submitTimes: number[];
  /** Last read of the transcript's tail (re-read only when the file changed). */
  claudeTurnCache?: { file: string; mtime: number; size: number; state: ClaudeTurnState };
}

/**
 * Where Claude's current turn is, from the end of its transcript: `ended` (the last reply ended the
 * turn, the user interrupted, or a local slash command ran), `working` (a tool call or tool result
 * is the last word, or a reply is still streaming), `prompt` (a prompt nobody answered yet).
 */
type ClaudeTurnState = 'ended' | 'working' | 'prompt' | 'unknown';

function readClaudeTurnState(file: string): ClaudeTurnState {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 256 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    if (len < size) lines.shift(); // a partial first line
    for (let i = lines.length - 1; i >= 0; i--) {
      const raw = lines[i].trim();
      if (!raw || (!raw.includes('"type":"assistant"') && !raw.includes('"type":"user"'))) continue;
      let entry: { type?: string; isSidechain?: boolean; isMeta?: boolean; message?: { stop_reason?: string | null; content?: unknown } };
      try {
        entry = JSON.parse(raw);
      } catch {
        continue;
      }
      if (entry.isSidechain || entry.isMeta) continue;
      if (entry.type === 'assistant') {
        const stop = entry.message?.stop_reason;
        return !stop || stop === 'tool_use' ? 'working' : 'ended';
      }
      if (entry.type !== 'user') continue;
      const content = entry.message?.content;
      const parts = Array.isArray(content) ? (content as Array<{ type?: string; text?: string }>) : [];
      if (parts.some((p) => p?.type === 'tool_result')) return 'working';
      const text = typeof content === 'string' ? content : parts.map((p) => (p?.type === 'text' ? p.text || '' : '')).join('\n');
      if (/\[Request interrupted|<command-name>|<local-command-std(out|err)>/.test(text)) return 'ended';
      return 'prompt';
    }
    return 'unknown';
  } catch {
    return 'unknown';
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

interface ClaudeFileCandidate {
  path: string;
  birth: number;
  mtime: number;
}

/** Claude Code's working spinner: "Warping… (3m 27s · ↓ 4.8k tokens)" / "Thinking… (12s · esc to interrupt)". */
const CLAUDE_WORKING_RE = /…\s*\((?:\d+h\s*)?(?:\d+m\s*)?\d+s\s*·/;

const MAX_BUFFER_CHARS = 260_000;
// Absolute fallback; a bare 'powershell.exe' could be resolved from the (untrusted) project cwd
const WINDOWS_POWERSHELL = systemExe('WindowsPowerShell\\v1.0\\powershell.exe');
const NOTIFY_COOLDOWN_MS = 15_000;

// eslint-disable-next-line no-control-regex
const ANSI_REGEX = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1B\\))/g;

const WAITING_PATTERNS = [
  /do you want to proceed/i,
  /allow once|allow always|yes, allow|yes, and don't ask/i,
  /approve this|approve tool/i,
  /\[y\/n\]|\(y\/n\)/i,
  /press enter to continue/i,
  /enter to confirm/i,
];

function stripAnsi(input: string): string {
  return input.replace(ANSI_REGEX, '');
}

let cachedPathDirs: { dirs: string[]; at: number } | null = null;

function expandEnvVars(input: string): string {
  return input.replace(/%([^%]+)%/g, (_m, name: string) => {
    const val = process.env[name] || process.env[name.toUpperCase()];
    return val ?? `%${name}%`;
  });
}

function readRegistryPath(hiveKey: string): string {
  try {
    const out = execFileSync(systemExe('reg.exe'), ['query', hiveKey, '/v', 'Path'], {
      encoding: 'utf8',
      timeout: 2000,
      windowsHide: true,
      cwd: os.homedir(),
    });
    const m = out.match(/Path\s+REG_(?:EXPAND_)?SZ\s+(.+)/i);
    return m ? expandEnvVars(m[1].trim()) : '';
  } catch {
    return '';
  }
}

function getFreshWindowsPathDirs(): string[] {
  if (cachedPathDirs && Date.now() - cachedPathDirs.at < 30_000) {
    return cachedPathDirs.dirs;
  }
  const home = os.homedir();
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');

  const rawSegments: string[] = [];
  if (process.env.PATH) rawSegments.push(...process.env.PATH.split(';'));
  if (process.platform === 'win32') {
    const userPath = readRegistryPath('HKCU\\Environment');
    const machinePath = readRegistryPath(
      'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'
    );
    if (userPath) rawSegments.push(...userPath.split(';'));
    if (machinePath) rawSegments.push(...machinePath.split(';'));
  }

  // Standard Windows CLI install locations
  rawSegments.push(
    path.join(appData, 'npm'),
    path.join(localAppData, 'pnpm'),
    path.join(home, '.local', 'bin'),
    path.join(home, '.bun', 'bin'),
    path.join(home, '.cargo', 'bin'),
    path.join(home, '.volta', 'bin'),
    path.join(home, 'scoop', 'shims'),
    path.join(home, '.codex', 'bin'),
    path.join(localAppData, 'Microsoft', 'WinGet', 'Links'),
    path.join(localAppData, 'Microsoft', 'WindowsApps')
  );

  const seen = new Set<string>();
  const dirs: string[] = [];
  for (const seg of rawSegments) {
    const clean = seg.trim().replace(/^"|"$/g, '');
    // Relative PATH entries (e.g. '.') would resolve against the project cwd -> binary planting
    if (!clean || !path.isAbsolute(clean)) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    dirs.push(clean);
  }

  cachedPathDirs = { dirs, at: Date.now() };
  return dirs;
}

function findBundledCodexBinary(): string | undefined {
  const home = os.homedir();
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');

  // 1) Official VS Code / Cursor / Windsurf / Antigravity OpenAI Codex extension bundled binary
  const extRoots = [
    path.join(home, '.vscode', 'extensions'),
    path.join(home, '.vscode-insiders', 'extensions'),
    path.join(home, '.cursor', 'extensions'),
    path.join(home, '.windsurf', 'extensions'),
    path.join(home, '.antigravity', 'extensions'),
    path.join(localAppData, 'Programs', 'codex'),
  ];

  const candidates: Array<{ file: string; mtime: number }> = [];
  for (const root of extRoots) {
    if (!fs.existsSync(root)) continue;
    try {
      const entries = fs.readdirSync(root, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (!/^openai\.(chatgpt|codex)/i.test(entry.name)) continue;
        const base = path.join(root, entry.name);
        const subPaths = [
          path.join(base, 'bin', 'windows-x86_64', 'codex.exe'),
          path.join(base, 'bin', 'windows-aarch64', 'codex.exe'),
          path.join(base, 'bin', 'codex.exe'),
        ];
        for (const p of subPaths) {
          if (fs.existsSync(p)) {
            const st = fs.statSync(p);
            candidates.push({ file: p, mtime: st.mtimeMs });
          }
        }
      }
    } catch {
      // ignore unreadable extension dir
    }
  }

  if (candidates.length > 0) {
    candidates.sort((a, b) => b.mtime - a.mtime);
    return candidates[0].file;
  }

  // 2) Global npm @openai/codex binary fallback
  const npmCodexPaths = [
    path.join(appData, 'npm', 'codex.cmd'),
    path.join(appData, 'npm', 'codex.exe'),
    path.join(appData, 'npm', 'node_modules', '@openai', 'codex', 'bin', 'codex.exe'),
    path.join(localAppData, 'pnpm', 'codex.cmd'),
    path.join(localAppData, 'pnpm', 'codex.exe'),
  ];
  for (const p of npmCodexPaths) {
    if (fs.existsSync(p)) return p;
  }

  return undefined;
}

function whereFirst(command: string): string | undefined {
  if (!command) return undefined;
  if (path.isAbsolute(command) && fs.existsSync(command)) {
    return command;
  }

  // 1) Fast direct lookup across live Registry PATH + current PATH + standard Windows CLI dirs
  const hasExt = /\.(exe|cmd|bat|ps1)$/i.test(command);
  const exts = hasExt ? [''] : ['.exe', '.cmd', '.bat', '.ps1', ''];
  const dirs = getFreshWindowsPathDirs();

  for (const ext of exts) {
    for (const dir of dirs) {
      const candidate = path.join(dir, `${command}${ext}`);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {
        // ignore permission error on protected dir
      }
    }
  }

  // 2) Fallback to where.exe (absolute System32 path; `$PATH:` restricts the search to PATH so
  //    the current directory is never searched)
  try {
    const out = execFileSync(systemExe('where.exe'), [`$PATH:${command}`], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
      cwd: os.homedir(),
    });
    const lines = out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && path.isAbsolute(l));
    const exe = lines.find((l) => l.toLowerCase().endsWith('.exe'));
    if (exe) return exe;
    const cmd = lines.find((l) => l.toLowerCase().endsWith('.cmd'));
    if (cmd) return cmd;
    if (lines[0]) return lines[0];
  } catch {
    // not in current PATH
  }

  // 3) Special auto-discovery for OpenAI Codex CLI (VS Code/Cursor extension or npm global)
  if (/^codex(\.exe|\.cmd)?$/i.test(command.trim())) {
    const bundled = findBundledCodexBinary();
    if (bundled) return bundled;
  }

  return undefined;
}

function psQuoteArg(arg: string): string {
  return `'${arg.replace(/'/g, "''")}'`;
}

/** Command line that runs `command args...` in the given shell (PowerShell, cmd or POSIX sh). */
function buildShellRunLine(shellFile: string, command: string, args: string[]): string | null {
  const parts = [command, ...args];
  if (parts.some((p) => typeof p !== 'string' || /[\r\n\0]/.test(p))) return null;
  const shell = path.basename(shellFile).toLowerCase();
  if (shell.includes('powershell') || shell.includes('pwsh')) {
    return `& ${parts.map(psQuoteArg).join(' ')}`;
  }
  if (shell === 'cmd.exe' || shell === 'cmd') {
    return parts.map((p) => (p === '' || /[\s"&|<>^%]/.test(p) ? `"${p.replace(/"/g, '""')}"` : p)).join(' ');
  }
  return parts.map((p) => `'${p.replace(/'/g, `'\\''`)}'`).join(' ');
}

function probeViaPowerShell(commandName: string): { found: boolean; path?: string } {
  const psShell = whereFirst('pwsh.exe') || whereFirst('powershell.exe') || WINDOWS_POWERSHELL;
  try {
    const out = execFileSync(
      psShell,
      [
        '-NoLogo',
        '-Command',
        `$c = Get-Command ${psQuoteArg(commandName)} -ErrorAction SilentlyContinue; if ($c) { if ($c.Source) { $c.Source } elseif ($c.Definition) { "PowerShell: " + $c.CommandType } }`,
      ],
      { encoding: 'utf8', timeout: 4000, windowsHide: true }
    ).trim();
    if (out) return { found: true, path: out };
  } catch {
    // not found in PowerShell either
  }
  return { found: false };
}

/**
 * A Vice Agent script (dist-electron/viceAgent.mjs or viceAgentPrint.mjs) on real disk: in a
 * packaged app it is unpacked from app.asar (see asarUnpack), so a plain node.exe can run it and
 * its SDK import resolves outside the archive.
 */
export function viceAgentScriptPath(name: 'viceAgent.mjs' | 'viceAgentPrint.mjs'): string | undefined {
  const inAsar = path.join(__dirname, name);
  const unpacked = inAsar.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
  for (const p of [unpacked, inAsar]) {
    try {
      if (fs.statSync(p).isFile()) return p;
    } catch {
      // try the next
    }
  }
  return undefined;
}

/**
 * The user's own Claude Code for the Agent SDK to drive: a native claude.exe, or the cli.js an
 * npm shim runs. Undefined leaves the SDK to its own bundled binary (present in dev only).
 */
export function claudeExecutableForSdk(command: string): string | undefined {
  try {
    const resolved = resolveWindowsCommand(command, []);
    const file = resolved.file;
    const base = path.basename(file).toLowerCase();
    if (/\.exe$/i.test(file) && !['node.exe', 'pwsh.exe', 'powershell.exe', 'cmd.exe'].includes(base)) {
      return file;
    }
    const js = resolved.args.find((a) => /\.(c|m)?js$/i.test(a));
    if (js && fs.existsSync(js)) return js;
  } catch {
    // fall through
  }
  return undefined;
}

export interface ViceAgentLaunch {
  command: string;
  args: string[];
  /** Added to the caller's env: the profile's API key and config dir, the Claude Code to drive. */
  env: Record<string, string>;
}

/**
 * The command line for one headless Vice Agent task (viceAgentPrint.mjs) on an Agent SDK
 * profile: modules (Crew helpers) run it through vice.agents.claudeSdk(). Throws with a message
 * for the user when something is missing.
 */
export function viceAgentPrintLaunch(profile: ClaudeProfile, claudeCommand: string): ViceAgentLaunch {
  if (!profile.apiKey) throw new Error(`Profile "${profile.name}" has no API key.`);
  const script = viceAgentScriptPath('viceAgentPrint.mjs');
  if (!script) throw new Error('This Vice build has no Vice Agent (dist-electron/viceAgentPrint.mjs).');
  // A console program must host it: Vice.exe is a GUI exe (no stdio as a child in a console)
  const node = whereFirst('node.exe');
  if (!node) throw new Error('Vice Agent needs Node.js 18.14 or newer on PATH (https://nodejs.org).');
  const env: Record<string, string> = { ANTHROPIC_API_KEY: profile.apiKey };
  if (!profile.isDefault) env.CLAUDE_CONFIG_DIR = profile.configDir;
  const exe = claudeExecutableForSdk(claudeCommand || 'claude');
  if (exe) env.VICE_CLAUDE_EXE = exe;
  return { command: node, args: [script], env };
}

/**
 * Resolves npm .cmd shims (like claude.cmd / codex.cmd) directly to [node.exe, script.js, ...args]
 * to avoid cmd.exe wrapper quirks ("Terminate batch job (Y/N)?") on Windows ConPTY.
 * Falls back to PowerShell (with user $PROFILE) if not found in cmd PATH so .ps1 shims,
 * PowerShell aliases/functions, and $PROFILE PATH additions all launch seamlessly.
 */
function resolveWindowsCommand(commandName: string, extraArgs: string[]): ResolvedSpawn {
  const found = whereFirst(commandName);

  if (!found) {
    const psShell = whereFirst('pwsh.exe') || whereFirst('powershell.exe') || WINDOWS_POWERSHELL;
    const quotedArgs = extraArgs.map(psQuoteArg).join(' ');
    const cmdExpr = /\s/.test(commandName) ? `& ${psQuoteArg(commandName)}` : `& ${commandName}`;
    const psCmd = quotedArgs ? `${cmdExpr} ${quotedArgs}` : cmdExpr;
    return {
      file: psShell,
      args: ['-NoLogo', '-ExecutionPolicy', 'Bypass', '-Command', psCmd],
    };
  }

  const lower = found.toLowerCase();
  if (lower.endsWith('.exe')) {
    return { file: found, args: extraArgs };
  }

  if (lower.endsWith('.cmd') || lower.endsWith('.bat')) {
    try {
      const content = fs.readFileSync(found, 'utf8');
      // Direct native binary shim: "%dp0%\node_modules\...\bin\claude.exe" or "%~dp0..."
      const exeMatch = content.match(/"%(?:~?dp0%?)\\?([^"]+\.exe)"/i);
      if (exeMatch) {
        const exePath = path.resolve(path.dirname(found), exeMatch[1]);
        if (fs.existsSync(exePath)) {
          return { file: exePath, args: extraArgs };
        }
      }
      // Typical npm Node shim: "%_prog%" "%dp0%\node_modules\...\cli.js" %*
      const match = content.match(/"%(?:~?dp0%?)\\?([^"]+\.(?:js|mjs|cjs))"/i);
      if (match) {
        const scriptPath = path.resolve(path.dirname(found), match[1]);
        const nodeExe = whereFirst('node.exe') || whereFirst('node') || 'node.exe';
        if (fs.existsSync(scriptPath)) {
          return { file: nodeExe, args: [scriptPath, ...extraArgs] };
        }
      }
    } catch {
      // fall through to cmd.exe
    }
    return {
      file: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/c', found, ...extraArgs],
    };
  }

  if (lower.endsWith('.ps1')) {
    return {
      file: WINDOWS_POWERSHELL,
      args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', found, ...extraArgs],
    };
  }

  return { file: found, args: extraArgs };
}

export class PtyManager extends EventEmitter {
  private sessions = new Map<string, LiveSession>();
  private settingsStore: SettingsStore;

  constructor(settingsStore: SettingsStore) {
    super();
    this.settingsStore = settingsStore;
  }

  checkTools(): ToolAvailability {
    const settings = this.settingsStore.get();
    const claudePath = whereFirst(settings.claudeCommand || 'claude');
    const agyPath = whereFirst(settings.agyCommand || 'agy');
    const codexPath = whereFirst(settings.codexCommand || 'codex');
    const shellPath =
      whereFirst(settings.shellPath || 'powershell.exe') ||
      whereFirst('pwsh.exe') ||
      WINDOWS_POWERSHELL;

    let claudeVersion: string | undefined;
    if (claudePath) {
      try {
        const resolved = resolveWindowsCommand(settings.claudeCommand || 'claude', ['--version']);
        claudeVersion = execFileSync(resolved.file, resolved.args, {
          encoding: 'utf8',
          timeout: 4000,
          windowsHide: true,
        }).trim();
      } catch {
        // optional
      }
    }

    let agyVersion: string | undefined;
    if (agyPath) {
      try {
        const resolved = resolveWindowsCommand(settings.agyCommand || 'agy', ['--version']);
        agyVersion = execFileSync(resolved.file, resolved.args, {
          encoding: 'utf8',
          timeout: 4000,
          windowsHide: true,
        }).trim();
      } catch {
        // optional
      }
    }

    let codexFound = Boolean(codexPath);
    let resolvedCodexPath = codexPath;
    if (!codexFound) {
      const psProbe = probeViaPowerShell(settings.codexCommand || 'codex');
      if (psProbe.found) {
        codexFound = true;
        resolvedCodexPath = psProbe.path || 'PowerShell Profile';
      }
    }

    let codexVersion: string | undefined;
    if (codexFound) {
      try {
        const resolved = resolveWindowsCommand(settings.codexCommand || 'codex', ['--version']);
        codexVersion = execFileSync(resolved.file, resolved.args, {
          encoding: 'utf8',
          timeout: 5000,
          windowsHide: true,
        }).trim();
      } catch {
        // optional
      }
    }

    return {
      claude: { found: Boolean(claudePath), path: claudePath, version: claudeVersion },
      agy: { found: Boolean(agyPath), path: agyPath, version: agyVersion },
      codex: { found: codexFound, path: resolvedCodexPath, version: codexVersion },
      shell: { found: Boolean(shellPath), path: shellPath },
    };
  }

  listSessions(): TerminalSession[] {
    return Array.from(this.sessions.values()).map((s) => ({ ...s.meta }));
  }

  getBuffer(sessionId: string): SessionBufferSnapshot {
    const live = this.sessions.get(sessionId);
    let cols: number | undefined;
    let rows: number | undefined;
    try {
      cols = live?.proc.cols;
      rows = live?.proc.rows;
    } catch {
      // exited pty
    }
    return {
      buffer: live?.buffer || '',
      seq: live?.seq || 0,
      cols,
      rows,
    };
  }

  getCleanTranscript(sessionId: string): string {
    const live = this.sessions.get(sessionId);
    if (!live) return '';
    return stripAnsi(live.buffer).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  }

  getDetectedContextLimit(sessionId: string): number | undefined {
    return this.sessions.get(sessionId)?.detectedContextLimit;
  }

  renameSession(sessionId: string, title: string): TerminalSession | null {
    const live = this.sessions.get(sessionId);
    if (!live) return null;
    const cleaned = title.trim();
    if (!cleaned) return { ...live.meta };
    live.meta.title = cleaned;
    live.request.title = cleaned;
    this.emit('status', { ...live.meta });
    return { ...live.meta };
  }

  private buildSpawnSpec(
    req: CreateSessionRequest
  ): { spawn: ResolvedSpawn; env: Record<string, string>; profileMeta?: { id: string; name: string; color: string } } {
    const settings = this.settingsStore.get();
    const env: Record<string, string> = {};

    for (const [k, v] of Object.entries(process.env)) {
      if (typeof v === 'string') env[k] = v;
    }

    // Prevent Electron internals from leaking into spawned Node/CLI tools
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NO_COLOR;
    env.TERM = 'xterm-256color';
    env.COLORTERM = 'truecolor';
    env.FORCE_COLOR = '1';
    // Inject fresh Windows Registry PATH + standard CLI dirs so newly installed tools work immediately
    const freshPath = getFreshWindowsPathDirs().join(';');
    if (freshPath) {
      for (const k of Object.keys(env)) {
        if (k.toLowerCase() === 'path') delete env[k];
      }
      env.PATH = freshPath;
    }

    const userArgs = Array.isArray(req.extraArgs) ? req.extraArgs.filter(Boolean) : [];

    if (req.tool === 'claude') {
      const profile = this.settingsStore.getProfileById(req.profileId);
      if (profile.isDefault) {
        delete env.CLAUDE_CONFIG_DIR;
      } else {
        fs.mkdirSync(profile.configDir, { recursive: true });
        env.CLAUDE_CONFIG_DIR = profile.configDir;
      }
      // API-key profile: this tab bills Console API credits instead of the subscription login.
      // Profiles without a key keep whatever the user's own environment has.
      if (profile.apiKey) env.ANTHROPIC_API_KEY = profile.apiKey;

      // Cross-account Claude resume: if resuming a chat created under another profile (Account A -> Account B),
      // copy its <resumeId>.jsonl (and companion session folder if any) into the target profile's projects dir
      // so `claude --resume <id>` loads the exact conversation seamlessly under Account B!
      if (req.resumeId) {
        this.ensureClaudeSessionInProfile(req.resumeId, profile.configDir, req.sourceProfileId);
      }

      const args: string[] = [];
      if (req.resumeId) {
        args.push('--resume', req.resumeId);
        if (req.forkSession) args.push('--fork-session');
      } else if (req.continueLatest) {
        args.push('--continue');
      }
      args.push(...userArgs);

      // Agent SDK profile: run Vice Agent (electron/viceAgent.ts) on the Claude Agent SDK, so the
      // tab's usage is Agent SDK usage. Same config dir, transcripts and resume ids as the CLI.
      const runner = profile.apiKey && profile.useAgentSdk ? viceAgentScriptPath('viceAgent.mjs') : undefined;
      if (runner) {
        const profileMeta = { id: profile.id, name: profile.name, color: profile.color };
        // A console program must host it: Vice.exe is a GUI-subsystem exe, so run as Node inside a
        // pty it gets no console, sees no input and exits at once. The user's node.exe is one.
        const node = whereFirst('node.exe');
        if (!node) {
          const msg =
            'Vice Agent needs Node.js 18.14 or newer on PATH (https://nodejs.org). ' +
            'Install it, or turn off "Run through Agent SDK" for this profile in Accounts.';
          return {
            spawn: {
              file: WINDOWS_POWERSHELL,
              args: [
                '-NoLogo',
                '-NoProfile',
                '-Command',
                `Write-Host ${psQuoteArg(msg)} -ForegroundColor Red; Read-Host 'Press Enter to close' | Out-Null`,
              ],
            },
            env,
            profileMeta,
          };
        }
        const exe = claudeExecutableForSdk(settings.claudeCommand || 'claude');
        if (exe) env.VICE_CLAUDE_EXE = exe;
        else delete env.VICE_CLAUDE_EXE;
        return { spawn: { file: node, args: [runner, ...args] }, env, profileMeta };
      }

      return {
        spawn: resolveWindowsCommand(settings.claudeCommand || 'claude', args),
        env,
        profileMeta: { id: profile.id, name: profile.name, color: profile.color },
      };
    }

    if (req.tool === 'agy') {
      const args: string[] = [];
      if (req.resumeId) {
        args.push('--resume', req.resumeId);
      } else if (req.continueLatest) {
        args.push('--continue');
      }
      args.push(...userArgs);

      return {
        spawn: resolveWindowsCommand(settings.agyCommand || 'agy', args),
        env,
      };
    }

    if (req.tool === 'codex') {
      const args: string[] = [];
      if (req.resumeId) {
        args.push('resume', req.resumeId);
      } else if (req.continueLatest) {
        args.push('resume', '--last');
      }
      args.push(...userArgs);

      return {
        spawn: resolveWindowsCommand(settings.codexCommand || 'codex', args),
        env,
      };
    }

    // Plain shell (PowerShell / pwsh / cmd)
    const shellCmd = settings.shellPath || 'powershell.exe';
    const resolvedShell = whereFirst(shellCmd) || WINDOWS_POWERSHELL;
    const shellArgs = resolvedShell.toLowerCase().includes('powershell') || resolvedShell.toLowerCase().includes('pwsh')
      ? ['-NoLogo', ...userArgs]
      : userArgs;

    return {
      spawn: { file: resolvedShell, args: shellArgs },
      env,
    };
  }

  private ensureClaudeSessionInProfile(
    resumeId: string,
    targetConfigDir: string,
    sourceProfileId?: string
  ): void {
    try {
      const allProfiles = this.settingsStore.get().profiles;
      const targetNorm = normalizeWinPath(targetConfigDir).toLowerCase();
      const targetProjects = path.join(targetConfigDir, 'projects');

      // Find source <resumeId>.jsonl (prefer explicit sourceProfileId, else search all other profiles)
      const orderedSources = sourceProfileId
        ? [
            ...allProfiles.filter((p) => p.id === sourceProfileId),
            ...allProfiles.filter((p) => p.id !== sourceProfileId),
          ]
        : allProfiles;

      let srcJsonl: string | null = null;
      let srcProjectFolderName = '';
      let srcMtime = 0;

      for (const p of orderedSources) {
        if (normalizeWinPath(p.configDir).toLowerCase() === targetNorm) continue;
        const projRoot = path.join(p.configDir, 'projects');
        if (!fs.existsSync(projRoot)) continue;
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(projRoot, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const d of entries) {
          if (!d.isDirectory()) continue;
          const candidate = path.join(projRoot, d.name, `${resumeId}.jsonl`);
          if (fs.existsSync(candidate)) {
            const mtime = fs.statSync(candidate).mtimeMs;
            if (mtime > srcMtime) {
              srcMtime = mtime;
              srcJsonl = candidate;
              srcProjectFolderName = d.name;
            }
          }
        }
        if (srcJsonl && sourceProfileId && p.id === sourceProfileId) break;
      }

      if (!srcJsonl || !srcProjectFolderName) return;

      const destDir = path.join(targetProjects, srcProjectFolderName);
      const destJsonl = path.join(destDir, `${resumeId}.jsonl`);

      // Skip copy only if target already has an equal-or-newer version of this session file
      if (fs.existsSync(destJsonl) && fs.statSync(destJsonl).mtimeMs >= srcMtime) {
        return;
      }

      fs.mkdirSync(destDir, { recursive: true });
      fs.copyFileSync(srcJsonl, destJsonl);

      // Copy companion sub-folder (e.g. tool-results / subagents) if present
      const srcSubDir = path.join(path.dirname(srcJsonl), resumeId);
      const destSubDir = path.join(destDir, resumeId);
      if (fs.existsSync(srcSubDir) && fs.statSync(srcSubDir).isDirectory()) {
        fs.cpSync(srcSubDir, destSubDir, { recursive: true, force: true });
      }
    } catch {
      // Non-fatal: fall through to normal claude --resume
    }
  }

  /** Just the folder: the tab's tool icon already names the tool. */
  private defaultTitle(cwd: string): string {
    return path.basename(cwd) || cwd;
  }

  createSession(req: CreateSessionRequest, existingId?: string): TerminalSession {
    const id = existingId || crypto.randomUUID();
    const requestedExists = Boolean(req.cwd) && fs.existsSync(req.cwd as string);
    if (req.strictCwd && req.cwd && !requestedExists && !req.resumeId && !existingId) {
      // New session in a folder that no longer exists (moved/deleted project, stale pin):
      // fail loudly instead of quietly starting in the home directory.
      throw new Error(`Folder not found: ${req.cwd}`);
    }
    const cwd = requestedExists ? normalizeWinPath(req.cwd as string) : os.homedir();
    const { spawn, env, profileMeta } = this.buildSpawnSpec({ ...req, cwd });
    // Lets programs started inside the session (e.g. an MCP server launched by Claude Code) tell
    // Vice modules which tab they belong to (vice.sessions.get / focus).
    env.VICE_SESSION_ID = id;

    const cols = Math.max(40, req.cols || 120);
    const rows = Math.max(12, req.rows || 34);

    const proc = pty.spawn(spawn.file, spawn.args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd,
      env,
      useConpty: true,
    });

    // vice.terminal.run: type the program into the shell once it has printed its prompt
    if (req.tool === 'shell' && req.run && typeof req.run.command === 'string') {
      const line = buildShellRunLine(spawn.file, req.run.command, Array.isArray(req.run.args) ? req.run.args : []);
      if (line) {
        let sent = false;
        const send = () => {
          if (sent) return;
          sent = true;
          try {
            proc.write(line + '\r');
          } catch {
            /* session already gone */
          }
        };
        const first = proc.onData(() => {
          first.dispose();
          setTimeout(send, 250);
        });
        setTimeout(send, 3000);
      }
    }

    const now = Date.now();
    const meta: TerminalSession = {
      id,
      tool: req.tool,
      cwd,
      title: req.title?.trim() || this.defaultTitle(cwd),
      profileId: profileMeta?.id,
      profileName: profileMeta?.name,
      profileColor: profileMeta?.color,
      resumeId: req.resumeId,
      status: 'starting',
      createdAt: now,
      lastActivityAt: now,
      extraArgs: req.extraArgs,
    };

    const live: LiveSession = {
      meta,
      request: { ...req, cwd },
      proc,
      buffer: '',
      seq: 0,
      tailAnsiStripped: '',
      idleTimer: null,
      runningSince: now,
      turnArmed: false,
      notifiedForTurn: false,
      lastNotifiedAt: 0,
      disposed: false,
      disposables: [],
      claudeSuccessorCheckAt: 0,
      submitTimes: [],
    };

    this.sessions.set(id, live);

    // C1: every handler ignores events from a killed/replaced pty instance (restart reuses the id)
    const isCurrent = () => !live.disposed && this.sessions.get(id) === live;

    const dataSub = proc.onData((data) => {
      if (!isCurrent()) return;
      live.seq += 1;
      live.buffer += data;
      if (live.buffer.length > MAX_BUFFER_CHARS) {
        live.buffer = live.buffer.slice(-MAX_BUFFER_CHARS);
      }

      const stripped = stripAnsi(data);
      live.tailAnsiStripped = (live.tailAnsiStripped + stripped).slice(-1200);
      live.meta.lastActivityAt = Date.now();

      // Latch Claude Code's real context window straight from its startup banner / /model output
      if (live.meta.tool === 'claude' && stripped.length > 0) {
        const recent = live.tailAnsiStripped.slice(-500);
        if (/\b1m\s*context\b|\[1m\]|\(\s*1m\s*\)|\/\s*1m\b|\/\s*1000k\b|1,000,000\s*tokens/i.test(recent)) {
          live.detectedContextLimit = 1_000_000;
        } else if (/\b200k\s*context\b|\[200k\]|\(\s*200k\s*\)|\/\s*200k\b|200,000\s*tokens/i.test(recent)) {
          live.detectedContextLimit = 200_000;
        }
      }

      // Claude working on a turn the user did not start (a background task finished and woke it
      // up, a scheduled wake-up): its spinner line "✻ Warping… (3m 27s · ↓ 4.8k tokens)" arms it.
      if (
        live.meta.tool === 'claude' &&
        live.meta.status !== 'running' &&
        live.meta.status !== 'starting' &&
        !live.turnArmed &&
        CLAUDE_WORKING_RE.test(stripped)
      ) {
        live.turnArmed = true;
        live.runningSince = Date.now();
        live.notifiedForTurn = false;
      }

      // Only transition back to 'running' if a turn is actively armed
      // (prevents TUI status bar redraws / cursor repaints / resizes from spamming notifications!)
      if (live.meta.status !== 'running' && stripped.trim().length > 0) {
        if (live.meta.status === 'starting' || live.turnArmed) {
          this.setSessionStatus(live, 'running');
        }
      }

      this.scheduleIdleCheck(live);
      this.emit('data', { sessionId: id, data, seq: live.seq });
    });

    const exitSub = proc.onExit(({ exitCode, signal }) => {
      if (!isCurrent()) return;
      if (live.idleTimer) {
        clearTimeout(live.idleTimer);
        live.idleTimer = null;
      }
      live.meta.exitCode = exitCode;
      this.setSessionStatus(live, 'exited');
      this.emit('exit', { sessionId: id, exitCode, signal });
    });
    live.disposables.push(dataSub, exitSub);

    this.emit('status', { ...meta });
    return { ...meta };
  }

  private setSessionStatus(live: LiveSession, next: SessionStatus): void {
    if (live.meta.status === next) return;
    live.meta.status = next;
    // A Claude turn ended: note which chat it is on, so a restore resumes that chat and not a
    // blank one (new chats have no resume id; /clear and /resume switch chats). Once per turn.
    if (live.meta.tool === 'claude' && (next === 'idle' || next === 'waiting')) {
      try {
        this.resolveClaudeSessionFile(live.meta.id);
        const id = live.claudeSessionFile ? path.basename(live.claudeSessionFile, '.jsonl') : '';
        if (id && CLAUDE_SESSION_ID_RE.test(id)) live.meta.chatId = id;
      } catch {
        // attribution is best effort
      }
    }
    this.emit('status', { ...live.meta });
  }

  /**
   * Claude went quiet but its transcript says the turn goes on (a long tool call, a stopped spinner
   * in an unfocused pane, a slow reply): not "finished". Only the transcript latched to this pty
   * counts; without one the old silence rule stands. A prompt left unanswered for a minute (a slash
   * command that writes nothing) and a turn quiet for 30 minutes end the wait.
   */
  private claudeStillWorking(live: LiveSession, now: number): boolean {
    if (live.meta.tool !== 'claude' || !live.turnArmed) return false;
    this.resolveClaudeSessionFile(live.meta.id);
    const file = live.claudeSessionFile;
    if (!file) return false;
    let st: fs.Stats;
    try {
      st = fs.statSync(file);
    } catch {
      return false;
    }
    const c = live.claudeTurnCache;
    const state =
      c && c.file === file && c.mtime === st.mtimeMs && c.size === st.size ? c.state : readClaudeTurnState(file);
    live.claudeTurnCache = { file, mtime: st.mtimeMs, size: st.size, state };
    const quiet = now - Math.max(st.mtimeMs, live.meta.lastActivityAt || 0);
    if (state === 'working') return quiet < 30 * 60_000;
    if (state === 'prompt') return now - st.mtimeMs < 60_000;
    return false;
  }

  private scheduleIdleCheck(live: LiveSession, delayMs = 2400): void {
    if (live.idleTimer) clearTimeout(live.idleTimer);

    // After 2.4s of silence, classify whether the tool is waiting for approval or idle
    live.idleTimer = setTimeout(() => {
      if (live.disposed || live.meta.status === 'exited') return;

      const now = Date.now();
      const tail = live.tailAnsiStripped.slice(-450);
      const isWaitingPrompt =
        live.meta.tool !== 'shell' && WAITING_PATTERNS.some((re) => re.test(tail));

      const ranLongEnough = now - live.runningSince >= 5000;
      const cooledDown = now - live.lastNotifiedAt >= NOTIFY_COOLDOWN_MS;

      if (isWaitingPrompt) {
        this.setSessionStatus(live, 'waiting');
        if (live.turnArmed && !live.notifiedForTurn && cooledDown) {
          live.notifiedForTurn = true;
          live.lastNotifiedAt = now;
          this.emit('notification', {
            sessionId: live.meta.id,
            kind: 'waiting' as const,
            title: `${live.meta.title} needs approval`,
            body: 'A permission prompt or user input is waiting in this terminal.',
          });
        }
      } else if (this.claudeStillWorking(live, now)) {
        // quiet, not done: stays "running", looked at again (a stat; the tail is read on change)
        this.setSessionStatus(live, 'running');
        this.scheduleIdleCheck(live, 4000);
      } else {
        this.setSessionStatus(live, 'idle');
        if (
          live.turnArmed &&
          ranLongEnough &&
          live.meta.tool !== 'shell' &&
          !live.notifiedForTurn &&
          cooledDown
        ) {
          live.notifiedForTurn = true;
          live.turnArmed = false;
          live.lastNotifiedAt = now;
          this.emit('notification', {
            sessionId: live.meta.id,
            kind: 'done' as const,
            title: `${live.meta.title} finished`,
            body: 'The agent completed its turn and is ready for input.',
          });
        }
      }
    }, delayMs);
  }

  write(sessionId: string, data: string): void {
    const live = this.sessions.get(sessionId);
    if (!live || live.meta.status === 'exited') return;
    const isSubmit = data.includes('\r') || data.includes('\n');
    const isPromptReply =
      live.meta.status === 'waiting' && data.length > 0 && !data.startsWith('\x1b');
    if (isSubmit && live.meta.tool === 'claude') {
      live.submitTimes.push(Date.now());
      if (live.submitTimes.length > 50) live.submitTimes.splice(0, live.submitTimes.length - 50);
    }
    if (isSubmit || isPromptReply) {
      live.runningSince = Date.now();
      live.turnArmed = true;
      live.notifiedForTurn = false;
      live.tailAnsiStripped = '';
    }
    live.proc.write(data);
  }

  resize(sessionId: string, cols: number, rows: number): void {
    const live = this.sessions.get(sessionId);
    if (!live || live.meta.status === 'exited') return;
    const safeCols = Math.max(20, Math.floor(cols));
    const safeRows = Math.max(8, Math.floor(rows));
    try {
      live.proc.resize(safeCols, safeRows);
    } catch {
      // ConPTY occasionally throws during rapid layout changes
    }
  }

  /** Ends a session. `restarting`: the id lives on (restart), so listeners are not told it is gone. */
  kill(sessionId: string, restarting = false): void {
    const live = this.sessions.get(sessionId);
    if (!live) return;
    if (!restarting) this.emit('removed', { sessionId });
    // C1: mark disposed + detach node-pty listeners first so late onData/onExit can't leak
    // into a restarted session that reuses this id.
    live.disposed = true;
    if (live.idleTimer) {
      clearTimeout(live.idleTimer);
      live.idleTimer = null;
    }
    for (const d of live.disposables) {
      try {
        d.dispose();
      } catch {
        // ignore
      }
    }
    live.disposables = [];
    this.sessions.delete(sessionId);

    const proc = live.proc;
    const pid = proc.pid;
    const killPty = () => {
      try {
        proc.kill();
      } catch {
        // already exited
      }
    };

    // C3: never taskkill an already-exited session (its PID may have been reused by an unrelated
    // process tree). Otherwise kill the full tree (claude/node/MCP children) BEFORE closing the
    // pty, so the parent still exists while taskkill walks its children.
    if (process.platform === 'win32' && pid && pid > 0 && live.meta.status !== 'exited') {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        killPty();
      };
      try {
        execFile(
          systemExe('taskkill.exe'),
          ['/PID', String(pid), '/T', '/F'],
          { windowsHide: true, timeout: 4000, cwd: os.homedir() },
          () => finish()
        );
        const fallback = setTimeout(finish, 2500);
        fallback.unref?.();
      } catch {
        finish();
      }
      return;
    }
    killPty();
  }

  // ---------------------------------------------------------------------------
  // D2: per-pty Claude transcript latching
  // ---------------------------------------------------------------------------

  private claudeProjectDirFor(live: LiveSession): string | null {
    if (!live.meta.cwd) return null;
    const profile = this.settingsStore.getProfileById(live.meta.profileId);
    const projectsRoot = path.join(profile.configDir, 'projects');
    const encoded = encodeClaudeProjectDir(live.meta.cwd);
    const exact = path.join(projectsRoot, encoded);
    if (fs.existsSync(exact)) return exact;
    try {
      for (const d of fs.readdirSync(projectsRoot, { withFileTypes: true })) {
        if (d.isDirectory() && d.name.toLowerCase() === encoded.toLowerCase()) {
          return path.join(projectsRoot, d.name);
        }
      }
    } catch {
      // no projects dir yet
    }
    return null;
  }

  private claudeDirKey(live: LiveSession): string {
    const profile = this.settingsStore.getProfileById(live.meta.profileId);
    return `${normalizeWinPath(profile.configDir).toLowerCase()}|${encodeClaudeProjectDir(live.meta.cwd).toLowerCase()}`;
  }

  /** Transcript files already latched by OTHER live sessions. */
  private claimedClaudeFiles(except: LiveSession): Set<string> {
    const claimed = new Set<string>();
    for (const other of this.sessions.values()) {
      if (other === except || !other.claudeSessionFile) continue;
      claimed.add(other.claudeSessionFile.toLowerCase());
    }
    return claimed;
  }

  private listClaudeCandidates(dir: string, exclude: Set<string>): ClaudeFileCandidate[] {
    const out: ClaudeFileCandidate[] = [];
    let entries: string[];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      return out;
    }
    for (const entry of entries) {
      if (!entry.endsWith('.jsonl')) continue;
      if (!CLAUDE_SESSION_ID_RE.test(entry.slice(0, -6))) continue;
      const full = path.join(dir, entry);
      if (exclude.has(full.toLowerCase())) continue;
      try {
        const st = fs.statSync(full);
        out.push({ path: full, birth: st.birthtimeMs || st.mtimeMs, mtime: st.mtimeMs });
      } catch {
        // vanished
      }
    }
    return out;
  }

  /** Could `live` have created a transcript born at `birth`? (pty start or a submitted turn just before) */
  private claudeAnchorMatches(live: LiveSession, birth: number): boolean {
    const anchors = [live.meta.createdAt, ...live.submitTimes];
    return anchors.some((a) => birth >= a - 2_000 && birth <= a + 30_000);
  }

  /** Unlatched live Claude sessions in the same profile + project dir (could own the same new files). */
  private claudeRivals(live: LiveSession): LiveSession[] {
    const key = this.claudeDirKey(live);
    const rivals: LiveSession[] = [];
    for (const other of this.sessions.values()) {
      if (other === live || other.meta.tool !== 'claude' || other.claudeSessionFile) continue;
      if (this.claudeDirKey(other) === key) rivals.push(other);
    }
    return rivals;
  }

  /** Freshest candidate this session provably owns (anchor match, and no rival matches too). */
  private pickOwnedClaudeFile(live: LiveSession, files: ClaudeFileCandidate[]): ClaudeFileCandidate | null {
    if (files.length === 0) return null;
    const rivals = this.claudeRivals(live);
    const owned = files.filter(
      (f) =>
        this.claudeAnchorMatches(live, f.birth) &&
        !rivals.some((r) => this.claudeAnchorMatches(r, f.birth))
    );
    if (owned.length === 0) return null;
    owned.sort((a, b) => b.birth - a.birth);
    return owned[0];
  }

  private findClaudeFileById(live: LiveSession, claudeId: string): string | null {
    const name = `${claudeId}.jsonl`;
    const dir = this.claudeProjectDirFor(live);
    if (dir) {
      const direct = path.join(dir, name);
      if (fs.existsSync(direct)) return direct;
    }
    const profile = this.settingsStore.getProfileById(live.meta.profileId);
    const projectsRoot = path.join(profile.configDir, 'projects');
    try {
      for (const d of fs.readdirSync(projectsRoot, { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        const candidate = path.join(projectsRoot, d.name, name);
        if (fs.existsSync(candidate)) return candidate;
      }
    } catch {
      // ignore
    }
    return null;
  }

  /** After /clear (or a resume that forked), Claude writes a new transcript: follow it. */
  private maybeFollowClaudeSuccessor(live: LiveSession): void {
    const now = Date.now();
    if (now - live.claudeSuccessorCheckAt < 2_500) return;
    live.claudeSuccessorCheckAt = now;
    const current = live.claudeSessionFile;
    if (!current) return;
    let curBirth = 0;
    let curMtime = 0;
    try {
      const st = fs.statSync(current);
      curBirth = st.birthtimeMs || st.mtimeMs;
      curMtime = st.mtimeMs;
    } catch {
      return;
    }
    const exclude = this.claimedClaudeFiles(live);
    exclude.add(current.toLowerCase());
    const newer = this.listClaudeCandidates(path.dirname(current), exclude).filter(
      (f) => f.birth > curBirth && f.mtime >= curMtime
    );
    const owned = this.pickOwnedClaudeFile(live, newer);
    if (owned) live.claudeSessionFile = owned.path;
  }

  /**
   * D2: exact Claude transcript for a pty. Latched once known (resume id, or a new transcript
   * provably created by this pty), so two tabs in the same folder never show each other's chat.
   * Before detection it falls back to the freshest transcript not latched by another session.
   */
  resolveClaudeSessionFile(sessionId: string): string | null {
    const live = this.sessions.get(sessionId);
    if (!live || live.meta.tool !== 'claude') return null;
    try {
      if (live.claudeSessionFile) {
        if (fs.existsSync(live.claudeSessionFile)) {
          this.maybeFollowClaudeSuccessor(live);
          return live.claudeSessionFile;
        }
        live.claudeSessionFile = undefined;
      }

      const resumeId = live.meta.resumeId;
      if (resumeId && !live.request.forkSession && CLAUDE_SESSION_ID_RE.test(resumeId)) {
        const found = this.findClaudeFileById(live, resumeId);
        if (found) {
          live.claudeSessionFile = found;
          live.claudeSuccessorCheckAt = 0;
          return found;
        }
      }

      const dir = this.claudeProjectDirFor(live);
      if (!dir) return null;
      const exclude = this.claimedClaudeFiles(live);
      if (resumeId && live.request.forkSession) {
        exclude.add(path.join(dir, `${resumeId}.jsonl`).toLowerCase());
      }
      const candidates = this.listClaudeCandidates(dir, exclude).filter(
        (f) => f.mtime >= live.meta.createdAt - 15_000
      );
      if (candidates.length === 0) return null;

      const owned = this.pickOwnedClaudeFile(
        live,
        candidates.filter((f) => f.birth >= live.meta.createdAt - 2_000)
      );
      if (owned) {
        live.claudeSessionFile = owned.path;
        return owned.path;
      }
      // Not yet attributable: freshest unclaimed transcript (not latched)
      candidates.sort((a, b) => b.mtime - a.mtime);
      return candidates[0].path;
    } catch {
      return null;
    }
  }

  private detectActiveClaudeSessionId(live: LiveSession): string | undefined {
    const file = this.resolveClaudeSessionFile(live.meta.id);
    if (!file) return undefined;
    const id = path.basename(file, '.jsonl');
    return CLAUDE_SESSION_ID_RE.test(id) ? id : undefined;
  }

  /**
   * The history chat this terminal is showing (to highlight it in the sidebar), or null when it
   * isn't known yet. Claude: the transcript Vice attributed to this session (also new chats, once
   * Claude has written its file; follows /clear successors), else the resumed id. Codex / AGY: the
   * resumed id only. A fork is a new chat, so its source id is never reported.
   */
  getSessionChatId(sessionId: string): { tool: 'claude' | 'codex' | 'agy'; chatId: string } | null {
    const live = this.sessions.get(sessionId);
    if (!live) return null;
    const tool = live.meta.tool;
    if (tool !== 'claude' && tool !== 'codex' && tool !== 'agy') return null;
    if (tool === 'claude') {
      this.resolveClaudeSessionFile(sessionId);
      // Only a latched (attributed) transcript: the unattributed "freshest file" guess could be
      // another session's chat.
      const file = live.claudeSessionFile;
      if (file) {
        const id = path.basename(file, '.jsonl');
        if (CLAUDE_SESSION_ID_RE.test(id)) return { tool, chatId: id };
      }
    }
    const resumeId = live.meta.resumeId;
    if (resumeId && !live.request.forkSession && !live.request.continueLatest) return { tool, chatId: resumeId };
    return null;
  }

  restart(sessionId: string): TerminalSession | null {
    const live = this.sessions.get(sessionId);
    if (!live) return null;
    const req: CreateSessionRequest = {
      ...live.request,
      forkSession: false,
    };

    // Preserve the active conversation on Restart instead of wiping to a blank session!
    if (!req.resumeId) {
      if (req.tool === 'claude') {
        const detectedId = this.detectActiveClaudeSessionId(live);
        if (detectedId) {
          req.resumeId = detectedId;
        } else if (live.meta.lastActivityAt > live.meta.createdAt + 4000) {
          req.continueLatest = true;
        }
      } else if (
        (req.tool === 'agy' || req.tool === 'codex') &&
        live.meta.lastActivityAt > live.meta.createdAt + 4000
      ) {
        req.continueLatest = true;
      }
    }

    this.kill(sessionId, true);
    return this.createSession(req, sessionId);
  }

  killAll(): void {
    for (const id of Array.from(this.sessions.keys())) {
      this.kill(id);
    }
  }
}
