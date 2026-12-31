import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { execFile, execFileSync } from 'node:child_process';
import { app, net } from 'electron';
import { resolveGitExecutable } from '../gitService';
import { systemExe } from '../fsUtil';
import { findProgram, IS_WINDOWS, shQuote } from '../platform';
import { isUncOrDevicePath } from '../pathPolicy';
import { isInsideDir, MANIFEST_FILE } from './manifest';
import { parseGithubRepo } from './registry';

/**
 * Install helpers for Vice modules: fetching a module's source, npm dependency install targeting
 * Electron's ABI, and the "Create module" scaffold. Everything runs async (never blocks main)
 * with absolute executable paths (never resolved from a module/project cwd).
 *
 * Nothing here needs Git or Node.js on the PC for GitHub modules: refs are read from GitHub's
 * smart-HTTP ref advertisement, sources come as a tarball, and npm (bundled in resources\npm)
 * runs on Vice's own Node (ELECTRON_RUN_AS_NODE). Git is only used for other https hosts and
 * local file:// repos (developer registry).
 */

const gunzip = promisify(zlib.gunzip);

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
  if (!git) throw new Error('Git was not found. Install it from https://git-scm.com to install modules.');
  return git;
}

const FULL_SHA_RE = /^[0-9a-f]{40}$/i;

// ---------------------------------------------------------------------------
// GitHub without git: smart-HTTP refs + tarballs
// ---------------------------------------------------------------------------

const MAX_REFS_BYTES = 8 * 1024 * 1024;
const MAX_TARBALL_BYTES = 200 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 800 * 1024 * 1024;

async function fetchBuffer(url: string, timeoutMs: number, maxBytes: number, accept: string): Promise<Buffer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await net.fetch(url, {
      signal: controller.signal,
      cache: 'no-store',
      headers: { Accept: accept, 'User-Agent': 'Vice-Modules' },
    } as RequestInit);
    if (res.status === 404 || res.status === 401) {
      throw Object.assign(new Error('Repository not found. Private repositories need Git (https://git-scm.com).'), {
        code: 'REPO_NOT_FOUND',
      });
    }
    if (!res.ok || !res.body) throw new Error(`GitHub returned HTTP ${res.status}.`);
    const len = Number(res.headers.get('content-length') || 0);
    if (len > maxBytes) throw new Error('Download is too large.');
    const chunks: Buffer[] = [];
    let total = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new Error('Download is too large.');
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, total);
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw new Error('GitHub did not answer in time.');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Parses a git smart-HTTP v0 ref advertisement (`info/refs?service=git-upload-pack`) into
 * ref name -> commit. HEAD is included; annotated tags also appear peeled as `refs/tags/x^{}`.
 */
export function parseRefAdvertisement(body: Buffer): Map<string, string> {
  const refs = new Map<string, string>();
  let off = 0;
  while (off + 4 <= body.length) {
    const len = parseInt(body.toString('ascii', off, off + 4), 16);
    if (!Number.isFinite(len)) throw new Error('Unexpected reply from GitHub.');
    if (len === 0) {
      off += 4; // flush-pkt
      continue;
    }
    if (len < 4 || off + len > body.length) throw new Error('Unexpected reply from GitHub.');
    let line = body.toString('utf8', off + 4, off + len);
    off += len;
    if (line.startsWith('#')) continue; // "# service=git-upload-pack"
    const nul = line.indexOf('\0');
    if (nul >= 0) line = line.slice(0, nul);
    const m = /^([0-9a-f]{40}) (\S+)\s*$/.exec(line);
    if (m) refs.set(m[2], m[1]);
  }
  return refs;
}

/** Commit for `ref` (branch / tag; default branch when empty) in parsed refs, or null. */
export function pickRef(refs: Map<string, string>, ref?: string): string | null {
  if (!ref) return refs.get('HEAD') || null;
  return (
    refs.get(`refs/heads/${ref}`) ||
    refs.get(`refs/tags/${ref}^{}`) ||
    refs.get(`refs/tags/${ref}`) ||
    refs.get(ref) ||
    null
  );
}

async function githubLsRemote(owner: string, name: string, ref?: string): Promise<string | null> {
  if (ref && FULL_SHA_RE.test(ref)) return ref.toLowerCase();
  const body = await fetchBuffer(
    `https://github.com/${owner}/${name}.git/info/refs?service=git-upload-pack`,
    30_000,
    MAX_REFS_BYTES,
    'application/x-git-upload-pack-advertisement'
  );
  return pickRef(parseRefAdvertisement(body), ref);
}

function tarString(h: Buffer, start: number, len: number): string {
  const raw = h.subarray(start, start + len);
  const nul = raw.indexOf(0);
  return raw.subarray(0, nul < 0 ? raw.length : nul).toString('utf8');
}

function tarOctal(h: Buffer, start: number, len: number): number {
  if (h[start] & 0x80) throw new Error('Archive entry is too large.');
  const s = tarString(h, start, len).trim();
  const n = s ? parseInt(s, 8) : 0;
  if (!Number.isFinite(n) || n < 0) throw new Error('Corrupt archive.');
  return n;
}

function paxPath(data: Buffer): string | null {
  let off = 0;
  let found: string | null = null;
  while (off < data.length) {
    const sp = data.indexOf(0x20, off);
    if (sp < 0) break;
    const len = parseInt(data.toString('ascii', off, sp), 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const rec = data.toString('utf8', sp + 1, off + len - 1); // drop trailing \n
    const eq = rec.indexOf('=');
    if (eq > 0 && rec.slice(0, eq) === 'path') found = rec.slice(eq + 1);
    off += len;
  }
  return found;
}

/**
 * Extracts a (GitHub) tar archive into `dest`, dropping its top-level folder. Only regular files
 * and folders are written; links and devices are skipped, and every path must stay inside dest.
 */
export function extractTarball(tar: Buffer, dest: string): void {
  const root = path.resolve(dest);
  fs.mkdirSync(root, { recursive: true });
  let off = 0;
  let longName: string | null = null;
  let pax: string | null = null;
  let unpacked = 0;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const size = tarOctal(h, 124, 12);
    const type = h[156] === 0 ? '0' : String.fromCharCode(h[156]);
    const dataStart = off + 512;
    if (dataStart + size > tar.length) throw new Error('Corrupt archive (truncated).');
    const data = tar.subarray(dataStart, dataStart + size);
    off = dataStart + Math.ceil(size / 512) * 512;

    if (type === 'x') {
      pax = paxPath(data);
      continue;
    }
    if (type === 'g') continue; // global header (GitHub puts the commit id there)
    if (type === 'L') {
      longName = tarString(data, 0, data.length);
      continue;
    }
    const prefix = tarString(h, 345, 155);
    const name = tarString(h, 0, 100);
    const full = longName ?? pax ?? (prefix ? `${prefix}/${name}` : name);
    longName = null;
    pax = null;

    const parts = full.split('/').filter((p) => p && p !== '.');
    parts.shift(); // <repo>-<sha>/
    if (!parts.length) continue;
    if (parts.some((p) => p === '..' || /[\\:*?"<>|\x00-\x1f]/.test(p))) {
      throw new Error(`Unsafe path in archive: ${full}`);
    }
    const target = path.join(root, ...parts);
    if (!isInsideDir(target, root) || target === root) throw new Error(`Unsafe path in archive: ${full}`);

    if (type === '5') {
      fs.mkdirSync(target, { recursive: true });
    } else if (type === '0' || type === '7') {
      unpacked += size;
      if (unpacked > MAX_UNPACKED_BYTES) throw new Error('Module source is too large.');
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, data);
    }
    // '1' / '2' (hard / symbolic links) and others: skipped, like git with core.symlinks=false
  }
}

/**
 * A private GitHub repo answers 404 without credentials: when git is installed, let it (and the
 * user's git credentials) handle the repo instead.
 */
function privateRepoFallback(err: unknown): boolean {
  return (err as { code?: string })?.code === 'REPO_NOT_FOUND' && Boolean(resolveGitExecutable());
}

/**
 * Puts the module source of `repo` at `ref` into `dest` and returns its commit. GitHub repos are
 * fetched as a tarball over HTTPS (no git needed); other https hosts, file:// and private GitHub
 * repos (when git is installed) use git.
 */
export async function fetchModuleSource(repo: string, ref: string | undefined, dest: string): Promise<string> {
  const gh = parseGithubRepo(repo);
  if (!gh) return gitClone(repo, ref, dest);
  let commit: string | null;
  try {
    commit = await githubLsRemote(gh.owner, gh.name, ref);
  } catch (err) {
    if (privateRepoFallback(err)) return gitClone(repo, ref, dest);
    throw err;
  }
  if (!commit) throw new Error(ref ? `Branch or tag "${ref}" was not found in ${repo}.` : `Could not read ${repo}.`);
  // github.com/<o>/<n>/archive/<sha>.tar.gz follows renames (codeload is the CDN behind it).
  const tgz = await fetchBuffer(
    `https://github.com/${gh.owner}/${gh.name}/archive/${commit}.tar.gz`,
    5 * 60_000,
    MAX_TARBALL_BYTES,
    'application/gzip, application/octet-stream'
  );
  const tar = await gunzip(tgz, { maxOutputLength: MAX_UNPACKED_BYTES + 64 * 1024 * 1024 });
  extractTarball(tar, dest);
  return commit;
}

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
  if (ref && FULL_SHA_RE.test(ref)) return ref.toLowerCase();
  const gh = parseGithubRepo(repo);
  if (gh) {
    try {
      return await githubLsRemote(gh.owner, gh.name, ref);
    } catch (err) {
      if (!privateRepoFallback(err)) throw err;
    }
  }
  const git = requireGit();
  const args = [...GIT_SAFE, 'ls-remote', '--', repo];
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
    const own = findProgram('node');
    if (own) candidates.push(own);
  }
  for (const node of candidates) {
    if (!isLocalExistingFile(node)) continue;
    // Windows: npm sits next to node.exe; elsewhere <prefix>/bin/node has <prefix>/lib/node_modules
    const npmCli = [
      path.join(path.dirname(node), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      path.join(path.dirname(node), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    ].find(isLocalExistingFile);
    if (npmCli) {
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
/** npm shipped with Vice (resources\npm; node_modules\npm in development), or null. */
function bundledNpmCli(): string | null {
  const cli = app.isPackaged
    ? path.join(process.resourcesPath, 'npm', 'bin', 'npm-cli.js')
    : path.join(app.getAppPath(), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  return isLocalExistingFile(cli) ? cli : null;
}

/**
 * Folder holding a `node` (Windows: `node.cmd`) that runs Vice's own Node (ELECTRON_RUN_AS_NODE), put first on PATH
 * so npm lifecycle scripts that call `node` work on PCs without Node.js.
 */
function viceNodeShimDir(): string {
  const dir = path.join(app.getPath('userData'), 'node-shim');
  const file = path.join(dir, IS_WINDOWS ? 'node.cmd' : 'node');
  const content = IS_WINDOWS
    ? `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${process.execPath}" %*\r\nexit /b %ERRORLEVEL%\r\n`
    : `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${shQuote(process.execPath)} "$@"\n`;
  let current = '';
  try {
    current = fs.readFileSync(file, 'utf8');
  } catch {
    /* first use */
  }
  if (current !== content) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, content, { encoding: 'utf8', mode: 0o755 });
  }
  return dir;
}

export async function npmInstallProduction(dir: string, log?: (line: string) => void): Promise<void> {
  // Prefer the bundled npm on Vice's own Node (same everywhere, nothing to install); a system
  // Node.js is only the fallback for builds without resources\npm.
  const bundled = bundledNpmCli();
  const { node, npmCli } = bundled ? { node: process.execPath, npmCli: bundled } : resolveNodeAndNpm();
  const hasLock = fs.existsSync(path.join(dir, 'package-lock.json')) || fs.existsSync(path.join(dir, 'npm-shrinkwrap.json'));
  const args = hasLock
    ? [npmCli, 'ci', '--omit=dev', '--no-audit', '--no-fund']
    : [npmCli, 'install', '--omit=dev', '--no-audit', '--no-fund', '--no-package-lock'];
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  // Set by Claude Code (inherited when Vice starts from it): cmd then won't run batch files from
  // the current folder, which breaks native builds such as node-pty's GetCommitHash.bat.
  for (const k of Object.keys(env)) if (k.toLowerCase() === 'nodefaultcurrentdirectoryinexepath') delete env[k];
  const pathVar = env.PATH || env.Path || '';
  delete env.Path;
  if (bundled) {
    // Vice.exe acts as node for npm and for everything npm starts (scripts inherit the variable).
    env.ELECTRON_RUN_AS_NODE = '1';
    env.PATH = `${viceNodeShimDir()}${path.delimiter}${pathVar}`;
  } else {
    // node.exe's own folder first so npm lifecycle scripts / node-gyp find the same node.
    env.PATH = `${path.dirname(node)}${path.delimiter}${pathVar}`;
  }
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
