import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, net, shell } from 'electron';
import type { UpdateCheckResult, UpdateInstallKind } from '../../src/shared/types';

/**
 * Updates come from GitHub Releases (built by .github/workflows/release.yml), never from source:
 *  - check: one call to the releases/latest API, compared with app.getVersion();
 *  - apply: download Vice-Setup-<version>.exe, verify its SHA-256 (GitHub's asset digest, or the
 *    release's SHA256SUMS.txt), then a small visible updater window waits for Vice to quit, stops
 *    whatever still runs from the install folder, runs the installer silently and starts Vice again
 *    itself (not --force-run: that NSIS plugin crashes when elevated). Nothing needs Node.js, Git or
 *    a compiler on the user's PC.
 * Portable (zip) copies, macOS, Linux and development builds open the release page instead.
 */

const REPO = 'Heavyworks-Games/vice';
const RELEASES_PAGE = `https://github.com/${REPO}/releases/latest`;
const SETUP_ASSET_RE = /^Vice-Setup-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.exe$/;
const SUMS_ASSET = 'SHA256SUMS.txt';
const SHA256_RE = /^[a-f0-9]{64}$/;
const MAX_INSTALLER_BYTES = 600 * 1024 * 1024;

interface ReleaseAsset {
  name: string;
  browser_download_url: string;
  size: number;
  digest?: string | null;
}

interface Release {
  tag_name: string;
  name?: string | null;
  body?: string | null;
  published_at?: string | null;
  html_url?: string | null;
  assets?: ReleaseAsset[];
}

/** How this copy was installed: only an installer copy updates itself in place. */
export function installKind(): UpdateInstallKind {
  if (!app.isPackaged) return 'dev';
  const exeDir = path.dirname(process.execPath);
  const uninstaller = `Uninstall ${path.basename(process.execPath, '.exe')}.exe`;
  return fs.existsSync(path.join(exeDir, uninstaller)) ? 'installer' : 'portable';
}

type Version = { nums: [number, number, number]; pre: string };

function parseVersion(v: string): Version | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(v || '').trim());
  return m ? { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] || '' } : null;
}

/** >0 when a is newer than b (a prerelease sorts before its release). */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] - pb.nums[i];
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre < pb.pre ? -1 : 1;
}

async function fetchWithTimeout(url: string, timeoutMs: number, accept: string): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await net.fetch(url, {
      signal: controller.signal,
      cache: 'no-store',
      headers: { Accept: accept, 'User-Agent': 'Vice-Updater' },
    } as RequestInit);
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw new Error('GitHub did not answer in time.');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchLatestRelease(): Promise<Release> {
  const res = await fetchWithTimeout(
    `https://api.github.com/repos/${REPO}/releases/latest`,
    15_000,
    'application/vnd.github+json'
  );
  if (res.status === 404) throw new Error('No release has been published yet.');
  if (res.status === 403 || res.status === 429) throw new Error('GitHub rate limit reached; try again later.');
  if (!res.ok) throw new Error(`GitHub API returned HTTP ${res.status}`);
  const data = (await res.json()) as Release;
  if (!data || typeof data.tag_name !== 'string' || !parseVersion(data.tag_name)) {
    throw new Error('The latest release has no version tag.');
  }
  return data;
}

function setupAsset(release: Release): ReleaseAsset | undefined {
  return (release.assets || []).find((a) => a && SETUP_ASSET_RE.test(a.name) && /^https:\/\//.test(a.browser_download_url));
}

/** Does the release have a download for this computer? */
export function hasDownloadFor(names: string[], platform: string = process.platform, arch: string = process.arch): boolean {
  if (platform === 'win32') return names.some((n) => SETUP_ASSET_RE.test(n));
  if (platform === 'darwin') return names.some((n) => n.endsWith('.dmg') && n.includes(`-mac-${arch}`));
  // The archive install.sh uses: it runs on every glibc distribution
  return names.some((n) => n.endsWith(`-linux-${arch}.tar.gz`));
}

/** Expected SHA-256 of `asset`: GitHub's own digest, else the release's SHA256SUMS.txt. */
async function expectedSha256(release: Release, asset: ReleaseAsset): Promise<string | null> {
  const digest = typeof asset.digest === 'string' ? asset.digest.trim().toLowerCase() : '';
  if (digest.startsWith('sha256:') && SHA256_RE.test(digest.slice(7))) return digest.slice(7);
  const sums = (release.assets || []).find((a) => a.name === SUMS_ASSET);
  if (!sums) return null;
  const res = await fetchWithTimeout(sums.browser_download_url, 20_000, 'text/plain, application/octet-stream');
  if (!res.ok) return null;
  const text = (await res.text()).slice(0, 64 * 1024);
  for (const line of text.split(/\r?\n/)) {
    const m = /^([a-fA-F0-9]{64})\s+\*?(.+)$/.exec(line.trim());
    if (m && m[2].trim() === asset.name) return m[1].toLowerCase();
  }
  return null;
}

function firstLine(s: string | null | undefined): string {
  return String(s || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
}

export async function checkForUpdates(): Promise<UpdateCheckResult> {
  const currentVersion = app.getVersion();
  const kind = installKind();
  try {
    const release = await fetchLatestRelease();
    const latestVersion = release.tag_name.replace(/^v/, '');
    const notes = String(release.body || '').trim();
    return {
      ok: true,
      currentVersion,
      latestVersion,
      latestTitle: firstLine(release.name) || `Vice ${latestVersion}`,
      latestNotes: notes ? notes.slice(0, 4000) : undefined,
      latestDate: release.published_at || undefined,
      releaseUrl: release.html_url || RELEASES_PAGE,
      updateAvailable: compareVersions(latestVersion, currentVersion) > 0 && hasDownloadFor((release.assets || []).map((a) => a?.name || '')),
      installKind: kind,
    };
  } catch (err) {
    return {
      ok: false,
      currentVersion,
      latestVersion: '',
      updateAvailable: false,
      installKind: kind,
      error: (err as Error).message,
    };
  }
}

/** Streams `url` to `file`, returning the SHA-256 of what was written. */
async function download(url: string, file: string, expectedSize: number): Promise<string> {
  const res = await fetchWithTimeout(url, 15 * 60_000, 'application/octet-stream');
  if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status}).`);
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(file, { flags: 'wx' });
  let written = 0;
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      written += value.byteLength;
      if (written > MAX_INSTALLER_BYTES) throw new Error('The installer is larger than expected.');
      hash.update(value);
      if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()));
    }
  } finally {
    await new Promise<void>((r) => out.end(() => r()));
  }
  if (expectedSize > 0 && written !== expectedSize) throw new Error('The download is incomplete.');
  return hash.digest('hex');
}

function psQuote(v: string): string {
  return `'${v.replace(/'/g, "''")}'`;
}

/** Visible updater window: wait for Vice, free the install folder, install silently, restart. */
export function updaterScript(installer: string, installDir: string, version: string): string {
  return `$ErrorActionPreference = 'Continue'
$Host.UI.RawUI.WindowTitle = 'Vice Updater'
$installer = ${psQuote(installer)}
$installDir = ${psQuote(installDir)}
Write-Host ''
Write-Host '  Updating Vice to ${version}' -ForegroundColor Cyan
Write-Host '  Waiting for Vice to close...' -ForegroundColor DarkGray
Wait-Process -Id ${process.pid} -Timeout 25 -ErrorAction SilentlyContinue
# Vice windows and terminal helpers (OpenConsole.exe, winpty-agent.exe) keep files locked.
$prefix = $installDir.TrimEnd('\\') + '\\'
Get-Process -ErrorAction SilentlyContinue |
  Where-Object { $_.Path -and $_.Path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) } |
  Stop-Process -Force -ErrorAction SilentlyContinue
# A source install's Windows 11 menu DLL lives in the install folder: release it first.
if (Test-Path (Join-Path $installDir 'shell')) {
  Get-AppxPackage -Name 'ViceTerminal.ExplorerMenu' -ErrorAction SilentlyContinue | Remove-AppxPackage -ErrorAction SilentlyContinue
  Get-Process -Name dllhost -ErrorAction SilentlyContinue | Where-Object {
    try { @($_.Modules | Where-Object { $_.ModuleName -ieq 'ViceExplorerCommand.dll' }).Count -gt 0 } catch { $false }
  } | Stop-Process -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Milliseconds 800
Write-Host '  Installing...' -ForegroundColor DarkGray
$p = Start-Process -FilePath $installer -ArgumentList @('/S', '--updated') -Wait -PassThru
Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue
if ($p.ExitCode -ne 0) {
  Write-Host "  The installer failed (exit code $($p.ExitCode))." -ForegroundColor Red
  Write-Host '  Download it from ${RELEASES_PAGE}' -ForegroundColor Yellow
  exit 1
}
Write-Host '  Done. Vice is starting.' -ForegroundColor Green
$vice = Join-Path $installDir 'Vice.exe'
if (Test-Path $vice) { Start-Process -FilePath (Join-Path $env:WINDIR 'explorer.exe') -ArgumentList ('"' + $vice + '"') }
Start-Sleep -Seconds 1
exit 0
`;
}

/** Prepared by applyUpdate; quitting Vice starts it. */
export interface PreparedUpdate {
  version: string;
  /** Opens the visible updater window (call right before quitting). */
  launch: () => Promise<void>;
}

/**
 * Downloads and verifies the latest installer. For portable / dev copies it opens the release
 * page instead (`opened: true`). The caller asks the user first and quits Vice after `launch()`.
 */
export async function prepareUpdate(
  expectedVersion?: string
): Promise<{ ok: true; update?: PreparedUpdate; opened?: boolean } | { ok: false; error: string }> {
  try {
    const release = await fetchLatestRelease();
    const version = release.tag_name.replace(/^v/, '');
    if (expectedVersion && compareVersions(version, expectedVersion) !== 0) {
      throw new Error(`The latest release changed to ${version}; check again.`);
    }
    if (installKind() !== 'installer') {
      await shell.openExternal(release.html_url || RELEASES_PAGE);
      return { ok: true, opened: true };
    }
    const asset = setupAsset(release);
    if (!asset) throw new Error(`Release ${version} has no Windows installer.`);
    const expected = await expectedSha256(release, asset);
    if (!expected) throw new Error(`Release ${version} has no checksum for ${asset.name}.`);

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vice-update-'));
    const installer = path.join(workDir, asset.name);
    const actual = await download(asset.browser_download_url, installer, asset.size);
    if (actual !== expected) {
      fs.rmSync(workDir, { recursive: true, force: true });
      throw new Error('The downloaded installer failed its checksum check.');
    }

    const installDir = path.dirname(process.execPath);
    const script = path.join(workDir, 'vice-update.ps1');
    const launcher = path.join(workDir, 'vice-update.cmd');
    fs.writeFileSync(script, updaterScript(installer, installDir, version), 'utf8');
    fs.writeFileSync(
      launcher,
      [
        '@echo off',
        'title Vice Updater',
        'cd /d "%USERPROFILE%"',
        `"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "${script}"`,
        'if errorlevel 1 (',
        '  echo.',
        '  echo Update failed. Press any key to close...',
        '  pause >nul',
        ')',
        '',
      ].join('\r\n'),
      'utf8'
    );
    return {
      ok: true,
      update: {
        version,
        launch: async () => {
          // ShellExecute: a real, visible, detached console that outlives Vice.
          const err = await shell.openPath(launcher);
          if (err) throw new Error(err);
        },
      },
    };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}
