import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as pty from 'node-pty';
import type {
  CreateSessionRequest,
  SessionBufferSnapshot,
  SessionStatus,
  TerminalSession,
  ToolAvailability,
  ToolKind,
} from '../../src/shared/types';
import { normalizeWinPath, SettingsStore } from './settingsStore';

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
}

const MAX_BUFFER_CHARS = 260_000;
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

function whereFirst(command: string): string | undefined {
  if (!command) return undefined;
  if (path.isAbsolute(command) && fs.existsSync(command)) {
    return command;
  }
  try {
    const out = execFileSync('where.exe', [command], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
    });
    const lines = out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    // Prefer .exe over .cmd over .ps1
    const exe = lines.find((l) => l.toLowerCase().endsWith('.exe'));
    if (exe) return exe;
    const cmd = lines.find((l) => l.toLowerCase().endsWith('.cmd'));
    if (cmd) return cmd;
    return lines[0];
  } catch {
    return undefined;
  }
}

/**
 * Resolves npm .cmd shims (like claude.cmd) directly to [node.exe, script.js, ...args]
 * to avoid cmd.exe wrapper quirks ("Terminate batch job (Y/N)?") on Windows ConPTY.
 */
function resolveWindowsCommand(commandName: string, extraArgs: string[]): ResolvedSpawn {
  const found = whereFirst(commandName);

  if (!found) {
    // Fallback to cmd.exe so user gets a clear PATH message inside the terminal
    return {
      file: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/c', commandName, ...extraArgs],
    };
  }

  const lower = found.toLowerCase();
  if (lower.endsWith('.exe')) {
    return { file: found, args: extraArgs };
  }

  if (lower.endsWith('.cmd') || lower.endsWith('.bat')) {
    try {
      const content = fs.readFileSync(found, 'utf8');
      // Direct native binary shim: "%dp0%\node_modules\@anthropic-ai\claude-code\bin\claude.exe" %*
      const exeMatch = content.match(/"%dp0%\\([^"]+\.exe)"/i);
      if (exeMatch) {
        const exePath = path.resolve(path.dirname(found), exeMatch[1]);
        if (fs.existsSync(exePath)) {
          return { file: exePath, args: extraArgs };
        }
      }
      // Typical npm Node shim: "%_prog%" "%dp0%\node_modules\@anthropic-ai\claude-code\cli.js" %*
      const match = content.match(/"%dp0%\\([^"]+\.(?:js|mjs|cjs))"/i);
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
      file: 'powershell.exe',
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
      'powershell.exe';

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

    let codexVersion: string | undefined;
    if (codexPath) {
      try {
        const resolved = resolveWindowsCommand(settings.codexCommand || 'codex', ['--version']);
        codexVersion = execFileSync(resolved.file, resolved.args, {
          encoding: 'utf8',
          timeout: 4000,
          windowsHide: true,
        }).trim();
      } catch {
        // optional
      }
    }

    return {
      claude: { found: Boolean(claudePath), path: claudePath, version: claudeVersion },
      agy: { found: Boolean(agyPath), path: agyPath, version: agyVersion },
      codex: { found: Boolean(codexPath), path: codexPath, version: codexVersion },
      shell: { found: Boolean(shellPath), path: shellPath },
    };
  }

  listSessions(): TerminalSession[] {
    return Array.from(this.sessions.values()).map((s) => ({ ...s.meta }));
  }

  getBuffer(sessionId: string): SessionBufferSnapshot {
    const live = this.sessions.get(sessionId);
    return {
      buffer: live?.buffer || '',
      seq: live?.seq || 0,
    };
  }

  getCleanTranscript(sessionId: string): string {
    const live = this.sessions.get(sessionId);
    if (!live) return '';
    return stripAnsi(live.buffer).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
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

    const userArgs = Array.isArray(req.extraArgs) ? req.extraArgs.filter(Boolean) : [];

    if (req.tool === 'claude') {
      const profile = this.settingsStore.getProfileById(req.profileId);
      if (profile.isDefault) {
        delete env.CLAUDE_CONFIG_DIR;
      } else {
        fs.mkdirSync(profile.configDir, { recursive: true });
        env.CLAUDE_CONFIG_DIR = profile.configDir;
      }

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
    const resolvedShell = whereFirst(shellCmd) || 'powershell.exe';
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

  private defaultTitle(tool: ToolKind, cwd: string, resumeId?: string): string {
    const folder = path.basename(cwd) || cwd;
    if (tool === 'claude') return resumeId ? `Claude · ${folder}` : `Claude · ${folder}`;
    if (tool === 'agy') return resumeId ? `AGY · ${folder}` : `AGY · ${folder}`;
    if (tool === 'codex') return `Codex · ${folder}`;
    return `Shell · ${folder}`;
  }

  createSession(req: CreateSessionRequest, existingId?: string): TerminalSession {
    const id = existingId || crypto.randomUUID();
    const cwd = req.cwd && fs.existsSync(req.cwd) ? normalizeWinPath(req.cwd) : os.homedir();
    const { spawn, env, profileMeta } = this.buildSpawnSpec({ ...req, cwd });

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

    const now = Date.now();
    const meta: TerminalSession = {
      id,
      tool: req.tool,
      cwd,
      title: req.title?.trim() || this.defaultTitle(req.tool, cwd, req.resumeId),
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
    };

    this.sessions.set(id, live);

    proc.onData((data) => {
      live.seq += 1;
      live.buffer += data;
      if (live.buffer.length > MAX_BUFFER_CHARS) {
        live.buffer = live.buffer.slice(-MAX_BUFFER_CHARS);
      }

      const stripped = stripAnsi(data);
      live.tailAnsiStripped = (live.tailAnsiStripped + stripped).slice(-1200);
      live.meta.lastActivityAt = Date.now();

      // Only transition back to 'running' if a user-submitted turn is actively armed
      // (prevents TUI status bar redraws / cursor repaints / resizes from spamming notifications!)
      if (live.meta.status !== 'running' && stripped.trim().length > 0) {
        if (live.meta.status === 'starting' || live.turnArmed) {
          this.setSessionStatus(live, 'running');
        }
      }

      this.scheduleIdleCheck(live);
      this.emit('data', { sessionId: id, data, seq: live.seq });
    });

    proc.onExit(({ exitCode, signal }) => {
      if (live.idleTimer) {
        clearTimeout(live.idleTimer);
        live.idleTimer = null;
      }
      live.meta.exitCode = exitCode;
      this.setSessionStatus(live, 'exited');
      this.emit('exit', { sessionId: id, exitCode, signal });
    });

    this.emit('status', { ...meta });
    return { ...meta };
  }

  private setSessionStatus(live: LiveSession, next: SessionStatus): void {
    if (live.meta.status === next) return;
    live.meta.status = next;
    this.emit('status', { ...live.meta });
  }

  private scheduleIdleCheck(live: LiveSession): void {
    if (live.idleTimer) clearTimeout(live.idleTimer);

    // After 2.2s of silence, classify whether the tool is waiting for approval or idle
    live.idleTimer = setTimeout(() => {
      if (live.meta.status === 'exited') return;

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
    }, 2400);
  }

  write(sessionId: string, data: string): void {
    const live = this.sessions.get(sessionId);
    if (!live || live.meta.status === 'exited') return;
    const isSubmit = data.includes('\r') || data.includes('\n');
    const isPromptReply =
      live.meta.status === 'waiting' && data.length > 0 && !data.startsWith('\x1b');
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

  kill(sessionId: string): void {
    const live = this.sessions.get(sessionId);
    if (!live) return;
    if (live.idleTimer) clearTimeout(live.idleTimer);
    try {
      live.proc.kill();
    } catch {
      // already exited
    }
    this.sessions.delete(sessionId);
  }

  restart(sessionId: string): TerminalSession | null {
    const live = this.sessions.get(sessionId);
    if (!live) return null;
    const req = { ...live.request };
    this.kill(sessionId);
    return this.createSession(req, sessionId);
  }

  killAll(): void {
    for (const id of Array.from(this.sessions.keys())) {
      this.kill(id);
    }
  }
}
