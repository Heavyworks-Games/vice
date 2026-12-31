import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { systemExe } from './fsUtil';

/**
 * Where programs live on each OS: PATH as the user's shell sees it, the usual CLI install folders,
 * lookups that never touch the (untrusted) project folder, and the default shell.
 * Windows, macOS and Linux differences for launching belong here, not in the callers.
 */

export const IS_WINDOWS = process.platform === 'win32';
export const IS_MAC = process.platform === 'darwin';

/** Windows PowerShell by absolute path: a bare name could be resolved from the project cwd. */
export const WINDOWS_POWERSHELL = systemExe('WindowsPowerShell\\v1.0\\powershell.exe');

/** Name of the Node.js program on PATH. */
export const NODE_NAME = IS_WINDOWS ? 'node.exe' : 'node';

let cachedPathDirs: { dirs: string[]; at: number } | null = null;

/** Forget the PATH read a moment ago (after installing a CLI). */
export function resetPathCache(): void {
  cachedPathDirs = null;
}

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

/** Folders CLIs are commonly installed to, whether or not they are on PATH yet. */
export function standardCliDirs(platform: NodeJS.Platform, home: string, env: NodeJS.ProcessEnv): string[] {
  if (platform === 'win32') {
    const p = path.win32;
    const appData = env.APPDATA || p.join(home, 'AppData', 'Roaming');
    const localAppData = env.LOCALAPPDATA || p.join(home, 'AppData', 'Local');
    return [
      p.join(appData, 'npm'),
      p.join(localAppData, 'pnpm'),
      p.join(home, '.local', 'bin'),
      p.join(home, '.bun', 'bin'),
      p.join(home, '.cargo', 'bin'),
      p.join(home, '.volta', 'bin'),
      p.join(home, 'scoop', 'shims'),
      p.join(home, '.codex', 'bin'),
      p.join(localAppData, 'Programs', 'OpenAI', 'Codex', 'bin'),
      p.join(localAppData, 'agy', 'bin'),
      p.join(localAppData, 'Microsoft', 'WinGet', 'Links'),
      p.join(localAppData, 'Microsoft', 'WindowsApps'),
    ];
  }
  const p = path.posix;
  return [
    p.join(home, '.local', 'bin'),
    p.join(home, 'bin'),
    p.join(home, '.npm-global', 'bin'),
    p.join(home, '.bun', 'bin'),
    p.join(home, '.cargo', 'bin'),
    p.join(home, '.volta', 'bin'),
    p.join(home, '.codex', 'bin'),
    ...(platform === 'darwin'
      ? [p.join(home, 'Library', 'pnpm'), '/opt/homebrew/bin', '/opt/homebrew/sbin']
      : [p.join(home, '.local', 'share', 'pnpm'), '/home/linuxbrew/.linuxbrew/bin', '/snap/bin']),
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ];
}

/** Absolute, de-duplicated folders. Relative entries (e.g. '.') would resolve against the project cwd. */
export function cleanPathDirs(segments: string[], platform: NodeJS.Platform): string[] {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const seen = new Set<string>();
  const dirs: string[] = [];
  for (const seg of segments) {
    const clean = seg.trim().replace(/^"|"$/g, '');
    if (!clean || !p.isAbsolute(clean)) continue;
    const key = platform === 'win32' ? clean.toLowerCase() : clean;
    if (seen.has(key)) continue;
    seen.add(key);
    dirs.push(clean);
  }
  return dirs;
}

/** PATH folders, fresh from the registry on Windows, plus the standard CLI folders. */
export function getPathDirs(): string[] {
  if (cachedPathDirs && Date.now() - cachedPathDirs.at < 30_000) return cachedPathDirs.dirs;
  const segments: string[] = [];
  if (process.env.PATH) segments.push(...process.env.PATH.split(path.delimiter));
  if (IS_WINDOWS) {
    segments.push(...readRegistryPath('HKCU\\Environment').split(';'));
    segments.push(
      ...readRegistryPath('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment').split(';')
    );
  }
  segments.push(...standardCliDirs(process.platform, os.homedir(), process.env));
  const dirs = cleanPathDirs(segments, process.platform);
  cachedPathDirs = { dirs, at: Date.now() };
  return dirs;
}

/** A file this user can start (on Windows any file: the extension decides there). */
export function isRunnableFile(file: string): boolean {
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (!IS_WINDOWS) fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Absolute path of `command` (a name or an absolute path), or undefined. Never searches the cwd. */
export function findProgram(command: string): string | undefined {
  if (!command) return undefined;
  if (path.isAbsolute(command)) return isRunnableFile(command) ? command : undefined;
  if (/[\\/]/.test(command)) return undefined;
  const exts = IS_WINDOWS && !/\.(exe|cmd|bat|ps1)$/i.test(command) ? ['.exe', '.cmd', '.bat', '.ps1', ''] : [''];
  for (const ext of exts) {
    for (const dir of getPathDirs()) {
      const candidate = path.join(dir, `${command}${ext}`);
      if (isRunnableFile(candidate)) return candidate;
    }
  }
  return undefined;
}

/** The user's shell: PowerShell on Windows, $SHELL (else zsh / bash) elsewhere. */
export function defaultShell(): string {
  if (IS_WINDOWS) return process.env.PWSH_PATH || 'powershell.exe';
  const own = process.env.SHELL || '';
  if (path.isAbsolute(own) && isRunnableFile(own)) return own;
  for (const s of IS_MAC ? ['/bin/zsh', '/bin/bash'] : ['/bin/bash', '/usr/bin/bash']) if (isRunnableFile(s)) return s;
  return '/bin/sh';
}

export function shQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function psQuote(arg: string): string {
  return `'${arg.replace(/'/g, "''")}'`;
}

const PATH_MARK = '__VICE_PATH__';

/** PATH printed between two marks (shell startup files may print anything around it). */
export function parseMarkedPath(out: string): string {
  const parts = out.split(PATH_MARK);
  return parts.length >= 3 ? parts[1].trim() : '';
}

/**
 * macOS and Linux: an app started from the Dock or a desktop menu gets a bare PATH without
 * Homebrew, nvm, ~/.local/bin... Ask the user's login shell for its PATH and use that for Vice and
 * everything it starts. No-op on Windows (the registry has it). Never throws.
 */
export async function adoptLoginShellPath(timeoutMs = 5000): Promise<void> {
  if (IS_WINDOWS) return;
  const shell = defaultShell();
  const out = await new Promise<string>((resolve) => {
    let text = '';
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(text);
    };
    // Own process group: an interactive shell must not take over the terminal Vice was started from
    const child = spawn(shell, ['-ilc', `printf '%s' ${PATH_MARK}; printenv PATH; printf '%s' ${PATH_MARK}`], {
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      cwd: os.homedir(),
    });
    const timer = setTimeout(() => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // already gone
      }
      finish();
    }, timeoutMs);
    child.stdout.on('data', (d) => {
      text += String(d);
      if (text.split(PATH_MARK).length >= 3) finish();
    });
    child.on('error', finish);
    child.on('close', finish);
  });
  const dirs = cleanPathDirs(
    [
      ...parseMarkedPath(out).split(':'),
      ...(process.env.PATH || '').split(':'),
      ...standardCliDirs(process.platform, os.homedir(), process.env),
    ],
    process.platform
  );
  process.env.PATH = dirs.join(':');
  resetPathCache();
}
