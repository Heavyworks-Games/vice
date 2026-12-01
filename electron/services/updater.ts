import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { app, shell } from 'electron';
import { resolveGitExecutable } from './gitService';
import type { UpdateCheckResult } from '../../src/shared/types';

interface BuildInfo {
  sha?: string;
  shortSha?: string;
  repo?: string;
  branch?: string;
  builtAt?: string;
}

const DEFAULT_REPO = 'Heavyworks-Games/vice';
const DEFAULT_BRANCH = 'main';
const FULL_SHA_RE = /^[a-f0-9]{40}$/i;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BRANCH_RE = /^[A-Za-z0-9._\/-]+$/;

function getRepo(info: BuildInfo): string {
  return info.repo && REPO_RE.test(info.repo) ? info.repo : DEFAULT_REPO;
}

function getBranch(info: BuildInfo): string {
  return info.branch && BRANCH_RE.test(info.branch) && !info.branch.startsWith('-')
    ? info.branch
    : DEFAULT_BRANCH;
}

function readBuildInfo(): BuildInfo {
  const candidates = [
    path.join(__dirname, 'build-info.json'),
    path.join(app.getAppPath(), 'dist-electron', 'build-info.json'),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        return JSON.parse(fs.readFileSync(p, 'utf8')) as BuildInfo;
      }
    } catch {
      // ignore
    }
  }
  return {};
}

function getCurrentSha(info: BuildInfo): string {
  if (info.sha && /^[a-f0-9]{7,40}$/i.test(info.sha)) {
    return info.sha;
  }
  // Fallback: inspect local installed src cache git HEAD if present (or the dev checkout)
  const localAppData = process.env.LOCALAPPDATA || '';
  const srcCandidates = [
    localAppData ? path.join(localAppData, 'Programs', 'Vice', 'src') : '',
    app.isPackaged ? '' : app.getAppPath(),
  ].filter(Boolean);

  // Absolute git path: never resolve `git` through the process cwd (binary planting)
  const gitExe = resolveGitExecutable();
  if (!gitExe) return '';
  for (const dir of srcCandidates) {
    try {
      if (fs.existsSync(path.join(dir, '.git'))) {
        const out = execFileSync(gitExe, ['-C', dir, 'rev-parse', 'HEAD'], {
          cwd: dir,
          encoding: 'utf8',
          windowsHide: true,
          timeout: 3000,
        }).trim();
        if (out) return out;
      }
    } catch {
      // ignore
    }
  }
  return '';
}

export async function checkForUpdates(): Promise<UpdateCheckResult> {
  const info = readBuildInfo();
  const repo = getRepo(info);
  const branch = getBranch(info);
  const currentSha = getCurrentSha(info);
  const currentShortSha = currentSha ? currentSha.slice(0, 7) : 'unknown';

  try {
    const apiUrl = `https://api.github.com/repos/${repo}/commits/${encodeURIComponent(branch)}`;
    const res = await fetch(apiUrl, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Vice-Updater',
        'Cache-Control': 'no-cache',
      },
    });
    if (!res.ok) {
      throw new Error(`GitHub API returned HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      sha?: string;
      commit?: { message?: string; committer?: { date?: string } };
    };
    const latestSha = (data.sha || '').trim();
    if (!latestSha || !FULL_SHA_RE.test(latestSha)) {
      throw new Error('Could not read latest commit SHA from GitHub.');
    }
    const latestShortSha = latestSha.slice(0, 7);
    const firstLineMsg = (data.commit?.message || '').split(/\r?\n/)[0].trim();
    const latestDate = data.commit?.committer?.date;

    const updateAvailable =
      Boolean(latestSha) &&
      (!currentSha || !latestSha.toLowerCase().startsWith(currentSha.toLowerCase()));

    return {
      ok: true,
      currentSha,
      currentShortSha,
      latestSha,
      latestShortSha,
      latestMessage: firstLineMsg,
      latestDate,
      updateAvailable,
    };
  } catch (err) {
    return {
      ok: false,
      currentSha,
      currentShortSha,
      latestSha: '',
      latestShortSha: '',
      updateAvailable: false,
      error: (err as Error).message,
    };
  }
}

/** Resolve the commit an update should install: a validated full SHA, or the branch tip's SHA. */
export async function resolveUpdateTargetSha(
  targetSha?: string
): Promise<{ ok: true; sha: string } | { ok: false; error: string }> {
  const given = typeof targetSha === 'string' ? targetSha.trim() : '';
  if (FULL_SHA_RE.test(given)) return { ok: true, sha: given.toLowerCase() };
  const latest = await checkForUpdates();
  if (latest.ok && FULL_SHA_RE.test(latest.latestSha)) {
    return { ok: true, sha: latest.latestSha.toLowerCase() };
  }
  return { ok: false, error: latest.error || 'Could not resolve the target commit SHA.' };
}

/**
 * Launches the installer pinned to an exact commit:
 *  - install.ps1 itself is downloaded from raw.githubusercontent.com/<repo>/<sha>/install.ps1
 *    (immutable per commit, not the moving branch tip),
 *  - it runs with `-Sha <sha>` so it checks out exactly that commit and installs with `npm ci`.
 * The installer closes running Vice/OpenConsole processes, ending all terminal sessions;
 * main.ts asks the user to confirm that before calling this.
 */
export async function applyUpdate(targetSha?: string): Promise<{ ok: boolean; error?: string }> {
  const info = readBuildInfo();
  const repo = getRepo(info);
  const branch = getBranch(info);

  try {
    const target = await resolveUpdateTargetSha(targetSha);
    if (!target.ok) throw new Error(target.error);
    const sha = target.sha;

    const scriptUrl = `https://raw.githubusercontent.com/${repo}/${sha}/install.ps1`;
    const res = await fetch(scriptUrl, {
      headers: { 'User-Agent': 'Vice-Updater', 'Cache-Control': 'no-cache' },
    });
    if (!res.ok) {
      throw new Error(`Failed to download installer (HTTP ${res.status})`);
    }
    const scriptText = await res.text();
    if (!scriptText.includes('VICE - Windows Terminal Setup')) {
      throw new Error('Downloaded installer payload failed sanity check.');
    }
    if (!/\[string\]\$Sha\b/i.test(scriptText)) {
      throw new Error('The installer at this commit does not support pinned (-Sha) updates.');
    }

    // Fresh private temp dir per run (no predictable, pre-creatable file names)
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vice-update-'));
    const tempScript = path.join(workDir, 'vice-self-update.ps1');
    const tempCmd = path.join(workDir, 'vice-self-update.cmd');
    fs.writeFileSync(tempScript, scriptText, 'utf8');

    const repoUrl = `https://github.com/${repo}.git`;
    const cmdLauncher = [
      '@echo off',
      'title Vice Updater',
      'cd /d "%USERPROFILE%"',
      `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${tempScript}" -RepoUrl "${repoUrl}" -Branch "${branch}" -Sha ${sha}`,
      'if errorlevel 1 (',
      '  echo.',
      '  echo Update failed. Press any key to close...',
      '  pause >nul',
      ')',
      '',
    ].join('\r\n');
    fs.writeFileSync(tempCmd, cmdLauncher, 'utf8');

    // shell.openPath uses Win32 ShellExecute so it always opens a real, visible, detached
    // console window that survives when install.ps1 closes Vice.exe to swap the binary.
    const openErr = await shell.openPath(tempCmd);
    if (openErr) {
      throw new Error(openErr);
    }

    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}
