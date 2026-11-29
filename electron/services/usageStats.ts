import fs from 'node:fs';
import path from 'node:path';
import type { SettingsStore } from './settingsStore';
import type { PtyManager } from './ptyManager';
import type {
  DailyUsageSummary,
  ProfileDailyUsage,
  SessionContextUsage,
  TerminalSession,
} from '../../src/shared/types';

function encodeClaudeProjectDir(cwd: string): string {
  return cwd.replace(/[:\\/ ]/g, '-');
}

function guessMaxContext(model?: string): number {
  if (!model) return 200_000;
  if (/\[1m\]|1m/i.test(model)) return 1_000_000;
  return 200_000;
}

function locateClaudeSessionJsonl(
  session: TerminalSession,
  settingsStore: SettingsStore
): string | null {
  const profile = settingsStore.getProfileById(session.profileId);
  const projectsRoot = path.join(profile.configDir, 'projects');
  if (!fs.existsSync(projectsRoot)) return null;

  const encoded = session.cwd ? encodeClaudeProjectDir(session.cwd) : '';
  const dirs: string[] = [];
  if (encoded) {
    const exact = path.join(projectsRoot, encoded);
    if (fs.existsSync(exact)) dirs.push(exact);
  }
  try {
    for (const d of fs.readdirSync(projectsRoot, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const full = path.join(projectsRoot, d.name);
      if (dirs.includes(full)) continue;
      if (encoded && d.name.toLowerCase() === encoded.toLowerCase()) {
        dirs.unshift(full);
      } else if (session.resumeId) {
        dirs.push(full);
      }
    }
  } catch {
    return null;
  }

  if (session.resumeId) {
    for (const dir of dirs) {
      const candidate = path.join(dir, `${session.resumeId}.jsonl`);
      if (fs.existsSync(candidate)) return candidate;
    }
  }

  const targetDir = dirs[0];
  if (!targetDir) return null;

  let best: string | null = null;
  let bestMtime = 0;
  try {
    for (const entry of fs.readdirSync(targetDir)) {
      if (!entry.endsWith('.jsonl') || entry.startsWith('agent-')) continue;
      const full = path.join(targetDir, entry);
      const st = fs.statSync(full);
      if (st.mtimeMs >= session.createdAt - 15_000 && st.mtimeMs > bestMtime) {
        bestMtime = st.mtimeMs;
        best = full;
      }
    }
  } catch {
    return null;
  }
  return best;
}

function readTailUtf8(filePath: string, maxBytes: number): string {
  const stat = fs.statSync(filePath);
  if (stat.size <= maxBytes) {
    return fs.readFileSync(filePath, 'utf8');
  }
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(maxBytes);
    fs.readSync(fd, buf, 0, maxBytes, stat.size - maxBytes);
    const text = buf.toString('utf8');
    const nl = text.indexOf('\n');
    return nl === -1 ? text : text.slice(nl + 1);
  } finally {
    fs.closeSync(fd);
  }
}

export function getSessionContextUsage(
  sessionId: string,
  ptyManager: PtyManager,
  settingsStore: SettingsStore
): SessionContextUsage {
  const empty: SessionContextUsage = {
    available: false,
    contextTokens: 0,
    maxContextTokens: 200_000,
    pct: 0,
    outputTokens: 0,
    turns: 0,
  };

  const session = ptyManager.listSessions().find((s) => s.id === sessionId);
  if (!session || session.tool !== 'claude') return empty;

  const jsonlPath = locateClaudeSessionJsonl(session, settingsStore);
  if (!jsonlPath) return empty;

  try {
    const raw = readTailUtf8(jsonlPath, 384 * 1024);
    let lastContext = 0;
    let totalOutput = 0;
    let turns = 0;
    let model: string | undefined;

    for (const line of raw.split(/\r?\n/)) {
      if (!line.startsWith('{') || !line.includes('"usage"')) continue;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (obj.isSidechain === true) continue;
      const msg = obj.message as Record<string, unknown> | undefined;
      const usage = msg?.usage as Record<string, unknown> | undefined;
      if (!usage || typeof usage !== 'object') continue;

      const inp = Number(usage.input_tokens) || 0;
      const cacheRead = Number(usage.cache_read_input_tokens) || 0;
      const cacheCreate = Number(usage.cache_creation_input_tokens) || 0;
      const out = Number(usage.output_tokens) || 0;

      const ctx = inp + cacheRead + cacheCreate;
      if (ctx > 0) {
        lastContext = ctx;
        turns += 1;
      }
      totalOutput += out;
      if (typeof msg?.model === 'string' && msg.model) {
        model = msg.model;
      }
    }

    if (lastContext <= 0) return empty;
    const maxContextTokens = guessMaxContext(model);
    const pct = Math.min(100, Math.round((lastContext / maxContextTokens) * 100));
    return {
      available: true,
      contextTokens: lastContext,
      maxContextTokens,
      pct,
      outputTokens: totalOutput,
      turns,
      model,
    };
  } catch {
    return empty;
  }
}

let cachedDaily: DailyUsageSummary | null = null;
let cachedDailyAt = 0;

export function getDailyUsageSummary(settingsStore: SettingsStore): DailyUsageSummary {
  if (cachedDaily && Date.now() - cachedDailyAt < 15_000) {
    return cachedDaily;
  }

  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const profiles = settingsStore.get().profiles;
  const profileStats: ProfileDailyUsage[] = [];

  let totalTokensToday = 0;
  let totalMessagesToday = 0;

  for (const prof of profiles) {
    let inputTokens = 0;
    let cacheReadTokens = 0;
    let outputTokens = 0;
    let messagesToday = 0;
    let sessionsToday = 0;

    const projRoot = path.join(prof.configDir, 'projects');
    if (fs.existsSync(projRoot)) {
      try {
        for (const dir of fs.readdirSync(projRoot, { withFileTypes: true })) {
          if (!dir.isDirectory()) continue;
          const dirPath = path.join(projRoot, dir.name);
          let entries: string[];
          try {
            entries = fs.readdirSync(dirPath);
          } catch {
            continue;
          }
          for (const file of entries) {
            if (!file.endsWith('.jsonl')) continue;
            const full = path.join(dirPath, file);
            let st: fs.Stats;
            try {
              st = fs.statSync(full);
            } catch {
              continue;
            }
            if (st.mtimeMs < startOfDay) continue;

            let countedSession = false;
            try {
              const raw = readTailUtf8(full, 512 * 1024);
              for (const line of raw.split(/\r?\n/)) {
                if (!line.startsWith('{') || !line.includes('"usage"')) continue;
                let obj: Record<string, unknown>;
                try {
                  obj = JSON.parse(line) as Record<string, unknown>;
                } catch {
                  continue;
                }
                const ts = typeof obj.timestamp === 'string' ? Date.parse(obj.timestamp) : st.mtimeMs;
                if (Number.isFinite(ts) && ts < startOfDay) continue;

                const msg = obj.message as Record<string, unknown> | undefined;
                const usage = msg?.usage as Record<string, unknown> | undefined;
                if (!usage) continue;

                const inp = Number(usage.input_tokens) || 0;
                const cRead = Number(usage.cache_read_input_tokens) || 0;
                const cCreate = Number(usage.cache_creation_input_tokens) || 0;
                const out = Number(usage.output_tokens) || 0;
                if (inp + cRead + cCreate + out === 0) continue;

                inputTokens += inp + cCreate;
                cacheReadTokens += cRead;
                outputTokens += out;
                messagesToday += 1;
                if (!countedSession) {
                  sessionsToday += 1;
                  countedSession = true;
                }
              }
            } catch {
              // ignore unreadable file
            }
          }
        }
      } catch {
        // ignore
      }
    }

    totalTokensToday += inputTokens + cacheReadTokens + outputTokens;
    totalMessagesToday += messagesToday;
    profileStats.push({
      profileId: prof.id,
      profileName: prof.name,
      color: prof.color,
      inputTokens,
      cacheReadTokens,
      outputTokens,
      messagesToday,
      sessionsToday,
    });
  }

  cachedDaily = {
    profiles: profileStats,
    totalTokensToday,
    totalMessagesToday,
    updatedAt: Date.now(),
  };
  cachedDailyAt = Date.now();
  return cachedDaily;
}
