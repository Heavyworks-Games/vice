import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { app } from 'electron';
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
    fs.writeFileSync(tempScript, scriptText, 'utf8');

    // Launch a clean detached updater console window so it can build, close Vice briefly,
    // swap Vice.exe, and relaunch the updated Vice automatically.
    const child = spawn(
      'cmd.exe',
      [
        '/c',
        'start',
        '"Vice Updater"',
        'powershell.exe',
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        tempScript,
      ],
      {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      }
    );
    child.unref();

    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}
