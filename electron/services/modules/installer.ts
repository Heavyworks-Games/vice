import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { resolveGitExecutable } from '../gitService';
import { systemExe } from '../fsUtil';
import { isUncOrDevicePath } from '../pathPolicy';
import { MANIFEST_FILE } from './manifest';

/**
 * Install helpers for Vice modules: git clone / ls-remote, npm dependency install targeting
 * Electron's ABI, and the "Create module" scaffold. Everything runs async (never blocks main)
 * with absolute executable paths (never resolved from a module/project cwd).
 */

interface RunResult {
  stdout: string;
  stderr: string;
}

function run(
  file: string,
  args: string[],
  opts: { cwd: string; timeout: number; env?: NodeJS.ProcessEnv }
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        cwd: opts.cwd,
        timeout: opts.timeout,
        env: opts.env,
        windowsHide: true,
        maxBuffer: 32 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        if (err) {
          const tail = `${String(stderr || '')}\n${String(stdout || '')}`.trim().split(/\r?\n/).slice(-15).join('\n');
          const e = new Error(
            (err as NodeJS.ErrnoException & { killed?: boolean }).killed
              ? `${path.basename(file)} timed out.\n${tail}`
              : `${path.basename(file)} ${args[0] ?? ''} failed: ${tail || err.message}`
          );
          reject(e);
          return;
        }
        resolve({ stdout: String(stdout), stderr: String(stderr) });
      }
    );
  });
}

function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.GIT_TERMINAL_PROMPT = '0';
  env.GCM_INTERACTIVE = 'never';
  return env;
}

/** Hardened config: no symlinks, no submodules, no repo hooks/fsmonitor, no exotic transports. */
const GIT_SAFE = [
  '-c', 'core.symlinks=false',
  '-c', 'core.fsmonitor=false',
  '-c', 'core.hooksPath=NUL',
  '-c', 'protocol.ext.allow=never',
  '-c', 'submodule.recurse=false',
  '-c', 'advice.detachedHead=false',
];

function requireGit(): string {
  const git = resolveGitExecutable();
  if (!git) throw new Error('Git was not found. Install Git for Windows (https://git-scm.com) to install modules.');
  return git;
}

const FULL_SHA_RE = /^[0-9a-f]{40}$/i;

/** `git clone --depth 1 [--branch ref] -- repo dest`; supports a full commit SHA as ref. Returns HEAD commit. */
export async function gitClone(repo: string, ref: string | undefined, dest: string): Promise<string> {
  const git = requireGit();
  const env = gitEnv();
  const cwd = path.dirname(dest);
  if (ref && FULL_SHA_RE.test(ref)) {
    await run(git, [...GIT_SAFE, 'clone', '--depth', '1', '--no-tags', '--', repo, dest], { cwd, timeout: 180_000, env });
    await run(git, [...GIT_SAFE, 'fetch', '--depth', '1', 'origin', ref], { cwd: dest, timeout: 180_000, env });
    await run(git, [...GIT_SAFE, 'checkout', '--detach', ref], { cwd: dest, timeout: 60_000, env });
  } else {
    const args = [...GIT_SAFE, 'clone', '--depth', '1', '--no-tags'];
    if (ref) args.push('--branch', ref);
    args.push('--', repo, dest);
    await run(git, args, { cwd, timeout: 180_000, env });
  }
  const { stdout } = await run(git, ['rev-parse', 'HEAD'], { cwd: dest, timeout: 15_000, env });
  return stdout.trim();
}

/** Content of `file` at `ref` in a LOCAL repository folder (bare or not). Dev registry only. */
export async function gitShowFile(repoDir: string, ref: string, file: string): Promise<string> {
  const git = requireGit();
  if (!path.isAbsolute(repoDir) || isUncOrDevicePath(repoDir)) throw new Error('A local repository folder is required.');
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(ref) || !/^[A-Za-z0-9._/-]{1,200}$/.test(file)) throw new Error('Invalid ref / file.');
  const { stdout } = await run(git, [...GIT_SAFE, '--git-dir', resolveGitDir(repoDir), 'show', `${ref}:${file}`], {
    cwd: os.tmpdir(),
    timeout: 15_000,
    env: gitEnv(),
  });
  return stdout;
}

function resolveGitDir(repoDir: string): string {
  const dotGit = path.join(repoDir, '.git');
  return fs.existsSync(dotGit) ? dotGit : repoDir;
}

/** Latest commit of `ref` (or the default branch) on the remote, or null when not resolvable. */
export async function gitLsRemote(repo: string, ref?: string): Promise<string | null> {
  const git = requireGit();
  const args = [...GIT_SAFE, 'ls-remote', '--', repo];
  if (ref && FULL_SHA_RE.test(ref)) return ref.toLowerCase();
  args.push(ref || 'HEAD');
  const { stdout } = await run(git, args, { cwd: os.tmpdir(), timeout: 30_000, env: gitEnv() });
  const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return null;
  const pick =
    (ref && lines.find((l) => l.endsWith(`refs/heads/${ref}`))) ||
    (ref && lines.find((l) => l.endsWith(`refs/tags/${ref}^{}`))) ||
    (ref && lines.find((l) => l.endsWith(`refs/tags/${ref}`))) ||
    lines[0];
  const sha = pick.split(/\s+/)[0];
  return FULL_SHA_RE.test(sha) ? sha.toLowerCase() : null;
}

// ---------------------------------------------------------------------------
// node / npm resolution (absolute, never from the module folder)
// ---------------------------------------------------------------------------

function isLocalExistingFile(p: string): boolean {
  if (!p || !path.isAbsolute(p) || isUncOrDevicePath(p)) return false;
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

let cachedNode: { node: string; npmCli: string } | null = null;

export function resolveNodeAndNpm(): { node: string; npmCli: string } {
  if (cachedNode && isLocalExistingFile(cachedNode.node) && isLocalExistingFile(cachedNode.npmCli)) return cachedNode;
  const candidates: string[] = [];
  if (process.platform === 'win32') {
    try {
      const out = execFileSync(systemExe('where.exe'), ['$PATH:node.exe'], {
        encoding: 'utf8',
        timeout: 4000,
        windowsHide: true,
        cwd: path.dirname(systemExe('where.exe')),
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      for (const l of out.split(/\r?\n/)) if (l.trim()) candidates.push(l.trim());
    } catch {
      /* not on PATH */
    }
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    candidates.push(
      path.join(pf, 'nodejs', 'node.exe'),
      path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'nodejs', 'node.exe'),
      path.join(os.homedir(), 'scoop', 'apps', 'nodejs', 'current', 'node.exe'),
      path.join(os.homedir(), 'scoop', 'apps', 'nodejs-lts', 'current', 'node.exe')
    );
  } else {
    candidates.push('/usr/local/bin/node', '/usr/bin/node', '/opt/homebrew/bin/node');
  }
  for (const node of candidates) {
    if (!isLocalExistingFile(node)) continue;
    const npmCli = path.join(path.dirname(node), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    if (isLocalExistingFile(npmCli)) {
      cachedNode = { node: path.resolve(node), npmCli };
      return cachedNode;
    }
  }
  throw new Error('Node.js / npm was not found. Install Node.js LTS (https://nodejs.org) to install modules with npm dependencies.');
}

export function hasNpmDependencies(dir: string): boolean {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };
    return Object.keys(pkg.dependencies || {}).length + Object.keys(pkg.optionalDependencies || {}).length > 0;
  } catch {
    return false;
  }
}

/**
 * Install production deps so native addons are built/downloaded for Electron's ABI
 * (utilityProcess runs Electron's Node, not the system Node).
 */
export async function npmInstallProduction(dir: string, log?: (line: string) => void): Promise<void> {
  const { node, npmCli } = resolveNodeAndNpm();
  const hasLock = fs.existsSync(path.join(dir, 'package-lock.json')) || fs.existsSync(path.join(dir, 'npm-shrinkwrap.json'));
  const args = hasLock
    ? [npmCli, 'ci', '--omit=dev', '--no-audit', '--no-fund']
    : [npmCli, 'install', '--omit=dev', '--no-audit', '--no-fund', '--no-package-lock'];
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  // Set by Claude Code (inherited when Vice starts from it): cmd then won't run batch files from
  // the current folder, which breaks native builds such as node-pty's GetCommitHash.bat.
  for (const k of Object.keys(env)) if (k.toLowerCase() === 'nodefaultcurrentdirectoryinexepath') delete env[k];
  // node.exe's own folder first so npm lifecycle scripts / node-gyp find the same node.
  env.PATH = `${path.dirname(node)}${path.delimiter}${env.PATH || env.Path || ''}`;
  delete env.Path;
  env.npm_config_runtime = 'electron';
  env.npm_config_target = process.versions.electron;
  env.npm_config_disturl = 'https://electronjs.org/headers';
  env.npm_config_build_from_source = 'false';
  env.npm_config_update_notifier = 'false';
  env.npm_config_yes = 'true';
  log?.(`npm ${args[1]} (Electron ${process.versions.electron} ABI) in ${dir}`);
  await run(node, args, { cwd: dir, timeout: 10 * 60_000, env });
}

// ---------------------------------------------------------------------------
// File helpers (asar-safe: plain read/write instead of fs.cp)
// ---------------------------------------------------------------------------

export function copyDirSync(src: string, dest: string, skip: (rel: string) => boolean = () => false, rel = ''): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const name of fs.readdirSync(src)) {
    const r = rel ? `${rel}/${name}` : name;
    if (skip(r)) continue;
    const s = path.join(src, name);
    const d = path.join(dest, name);
    const st = fs.statSync(s);
    if (st.isDirectory()) copyDirSync(s, d, skip, r);
    else if (st.isFile()) fs.writeFileSync(d, fs.readFileSync(s));
  }
}

export function removeDirSync(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
}

export function slugToModuleId(name: string): string {
  let id = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ı/g, 'i')
    .replace(/[^a-z0-9.-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/[-.]+$/, '')
    .replace(/\.{2,}/g, '.')
    .slice(0, 64);
  if (id.length < 2) id = `my-module${id ? `-${id}` : ''}`;
  return id;
}

/**
 * Scaffold a new module from the bundled template (examples/modules/hello-vice) into `target`
 * and copy the SDK typings next to it.
 */
export function scaffoldModule(templateDir: string, sdkTypesFile: string, target: string, id: string, name: string): void {
  copyDirSync(templateDir, target, (rel) => rel === 'node_modules' || rel === '.git');
  const manifestPath = path.join(target, MANIFEST_FILE);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
  manifest.id = id;
  manifest.name = name;
  manifest.version = '0.1.0';
  manifest.description = `${name} — a Vice module.`;
  try {
    manifest.author = os.userInfo().username || '';
  } catch {
    delete manifest.author;
  }
  if (!manifest.author) delete manifest.author;
  delete manifest.repository;
  if (manifest.ui && typeof manifest.ui === 'object') (manifest.ui as Record<string, unknown>).title = name;
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  try {
    fs.writeFileSync(path.join(target, 'vice-module.d.ts'), fs.readFileSync(sdkTypesFile));
  } catch {
    /* typings are a convenience */
  }
  // Personalise package.json / README if the template has them.
  const pkgPath = path.join(target, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as Record<string, unknown>;
      pkg.name = id.replace(/\./g, '-');
      pkg.version = '0.1.0';
      fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
    } catch {
      /* ignore */
    }
  }
  const readme = path.join(target, 'README.md');
  if (fs.existsSync(readme)) {
    try {
      const text = fs.readFileSync(readme, 'utf8').replace(/^# .*$/m, `# ${name}`);
      fs.writeFileSync(readme, text, 'utf8');
    } catch {
      /* ignore */
    }
  }
}
