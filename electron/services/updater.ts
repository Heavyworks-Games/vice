import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { app, shell } from 'electron';
import type { UpdateCheckResult } from '../../src/shared/types';

interface BuildInfo {
  sha?: string;
  shortSha?: string;
  repo?: string;
  branch?: string;
  builtAt?: string;
}

const DEFAULT_REPO = 'OxygenButBeta/vice';
const DEFAULT_BRANCH = 'main';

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
  // Fallback: inspect local installed src cache git HEAD if present
  const localAppData = process.env.LOCALAPPDATA || '';
  const srcCandidates = [
    localAppData ? path.join(localAppData, 'Programs', 'Vice', 'src') : '',
    process.cwd(),
  ].filter(Boolean);

  for (const dir of srcCandidates) {
    try {
      if (fs.existsSync(path.join(dir, '.git'))) {
        const out = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], {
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
  const repo = info.repo || DEFAULT_REPO;
  const branch = info.branch || DEFAULT_BRANCH;
  const currentSha = getCurrentSha(info);
  const currentShortSha = currentSha ? currentSha.slice(0, 7) : 'unknown';

  try {
    const apiUrl = `https://api.github.com/repos/${repo}/commits/${branch}`;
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
    if (!latestSha) {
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

export async function applyUpdate(targetSha?: string): Promise<{ ok: boolean; error?: string }> {
  const info = readBuildInfo();
  const repo = info.repo || DEFAULT_REPO;
  const branch = info.branch || DEFAULT_BRANCH;
  const ref = targetSha && /^[a-f0-9]{7,40}$/i.test(targetSha) ? targetSha : branch;

  try {
    const scriptUrl = `https://raw.githubusercontent.com/${repo}/${ref}/install.ps1`;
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

    const tempScript = path.join(os.tmpdir(), 'vice-self-update.ps1');
    const tempCmd = path.join(os.tmpdir(), 'vice-self-update.cmd');
    fs.writeFileSync(tempScript, scriptText, 'utf8');

    const cmdLauncher = [
      '@echo off',
      'title Vice Updater',
      'cd /d "%USERPROFILE%"',
      `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${tempScript}"`,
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
