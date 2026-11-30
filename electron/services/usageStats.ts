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

function parseContextLimitFromText(value?: string): number | undefined {
  if (!value) return undefined;
  const m = value.match(/\[(\d+(?:\.\d+)?)\s*([km])\]/i);
  if (m) {
    const num = Number(m[1]);
    const unit = m[2].toLowerCase();
    if (Number.isFinite(num) && num > 0) {
      return Math.round(num * (unit === 'm' ? 1_000_000 : 1_000));
    }
  }
  if (/\b1m\b/i.test(value)) return 1_000_000;
  return undefined;
}

function readJsonSafe(filePath: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function detectMaxContext(opts: {
  model?: string;
  extraArgs?: string[];
  profileConfigDir: string;
  planHint?: string;
  latchedPtyLimit?: number;
  ptyFull?: string;
  cwd?: string;
  lastContext: number;
}): { maxContextTokens: number; limitEstimated: boolean } {
  // 1) Live context limit latched directly from Claude Code's own startup banner or /model output
  if (opts.latchedPtyLimit && opts.latchedPtyLimit >= 32_000) {
    return { maxContextTokens: opts.latchedPtyLimit, limitEstimated: false };
  }

  // 2) Explicit model string from .jsonl (e.g. claude-opus-4-6[1m])
  const fromModel = parseContextLimitFromText(opts.model);
  if (fromModel) return { maxContextTokens: fromModel, limitEstimated: false };

  // 3) Explicit --model CLI arg passed when launching session
  if (opts.extraArgs && opts.extraArgs.length > 0) {
    for (const arg of opts.extraArgs) {
      const fromArg = parseContextLimitFromText(arg);
      if (fromArg) return { maxContextTokens: fromArg, limitEstimated: false };
    }
  }

  // 4) Full PTY transcript check (startup banner at top + recent statusline at bottom)
  if (opts.ptyFull) {
    const sample = `${opts.ptyFull.slice(0, 3200)}\n${opts.ptyFull.slice(-2400)}`;
    if (/\b1m\s*context\b|\[1m\]|\(\s*1m\s*\)|\/\s*1m\b|\/\s*1000k\b/i.test(sample)) {
      return { maxContextTokens: 1_000_000, limitEstimated: false };
    }
    if (/\b200k\s*context\b|\[200k\]|\(\s*200k\s*\)|\/\s*200k\b/i.test(sample)) {
      return { maxContextTokens: 200_000, limitEstimated: false };
    }
  }

  // 5) Local Claude Code config files (project-level overrides profile-level)
  const configCandidates: string[] = [];
  if (opts.cwd) {
    configCandidates.push(
      path.join(opts.cwd, '.claude', 'settings.local.json'),
      path.join(opts.cwd, '.claude', 'settings.json')
    );
  }
  configCandidates.push(
    path.join(opts.profileConfigDir, 'settings.local.json'),
    path.join(opts.profileConfigDir, 'settings.json')
  );

  for (const cfgPath of configCandidates) {
    const cfg = readJsonSafe(cfgPath);
    if (!cfg) continue;
    const env = (cfg.env && typeof cfg.env === 'object' ? cfg.env : {}) as Record<string, unknown>;
    const explicitNum =
      Number(cfg.contextWindow) ||
      Number(env.CLAUDE_CODE_MAX_CONTEXT_TOKENS) ||
      Number(env.MAX_CONTEXT_TOKENS) ||
      0;
    if (explicitNum >= 32_000) return { maxContextTokens: explicitNum, limitEstimated: false };

    const cfgModel =
      (typeof cfg.model === 'string' && cfg.model) ||
      (typeof env.ANTHROPIC_MODEL === 'string' && env.ANTHROPIC_MODEL) ||
      '';
    const fromCfgModel = parseContextLimitFromText(cfgModel);
    if (fromCfgModel) return { maxContextTokens: fromCfgModel, limitEstimated: false };
  }

  // 6) If live context already exceeded 200k, the session is definitely using 1M context
  if (opts.lastContext > 200_000) {
    return { maxContextTokens: 1_000_000, limitEstimated: false };
  }

  // 7) Claude 4.6+ models on Max / Enterprise / Team subscription have 1M context natively
  if (
    opts.model &&
    /opus-4-6|sonnet-4-6|opus-4-7|sonnet-4-7/i.test(opts.model) &&
    opts.planHint &&
    /max|enterprise|team/i.test(opts.planHint)
  ) {
    return { maxContextTokens: 1_000_000, limitEstimated: false };
  }

  return { maxContextTokens: 200_000, limitEstimated: true };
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

  const profile = settingsStore.getProfileById(session.profileId);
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
    const ptyFull = ptyManager.getCleanTranscript(sessionId);
    const latchedPtyLimit = ptyManager.getDetectedContextLimit(sessionId);
    const { maxContextTokens, limitEstimated } = detectMaxContext({
      model,
      extraArgs: session.extraArgs,
      profileConfigDir: profile.configDir,
      planHint: profile.planHint,
      latchedPtyLimit,
      ptyFull,
      cwd: session.cwd,
      lastContext,
    });
    const pct = Math.min(100, Math.round((lastContext / maxContextTokens) * 100));
    return {
      available: true,
      contextTokens: lastContext,
      maxContextTokens,
      pct,
      limitEstimated,
      outputTokens: totalOutput,
      turns,
      model,
    };
  } catch {
    return empty;
  }
}

interface OAuthUsageResult {
  fiveHourPct?: number;
  fiveHourResetsAt?: number;
  sevenDayPct?: number;
  sevenDayResetsAt?: number;
  oauthStatus?: string;
}

const oauthCache = new Map<string, { data: OAuthUsageResult | null; fetchedAt: number }>();
const OAUTH_CACHE_TTL_MS = 90_000;
const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;

function readOAuthAccessToken(configDir: string): { token: string | null; reason?: string } {
  const candidates = [
    path.join(configDir, '.credentials.json'),
    path.join(configDir, 'credentials.json'),
  ];
  for (const file of candidates) {
    const parsed = readJsonSafe(file);
    if (!parsed) continue;
    const oauth = parsed.claudeAiOauth as Record<string, unknown> | undefined;
    const token =
      (oauth && typeof oauth.accessToken === 'string' && oauth.accessToken) ||
      (typeof parsed.accessToken === 'string' && parsed.accessToken) ||
      '';
    if (token && token.length > 20) {
      return { token };
    }
  }
  return { token: null, reason: 'No Claude OAuth token in profile' };
}

async function fetchOAuthUsage(
  configDir: string,
  force = false
): Promise<OAuthUsageResult | null> {
  const key = configDir.toLowerCase();
  const cached = oauthCache.get(key);
  const ttl = force ? 15_000 : OAUTH_CACHE_TTL_MS;
  if (cached && Date.now() - cached.fetchedAt < ttl) {
    return cached.data;
  }

  const { token, reason } = readOAuthAccessToken(configDir);
  if (!token) {
    const res: OAuthUsageResult = { oauthStatus: reason };
    oauthCache.set(key, { data: res, fetchedAt: Date.now() });
    return res;
  }

  try {
    const resp = await fetch('https://api.anthropic.com/api/oauth/usage', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'anthropic-beta': 'oauth-2025-04-20',
        Accept: 'application/json',
        'User-Agent': 'claude-code/2.1',
      },
      signal: AbortSignal.timeout(4000),
    });
    if (!resp.ok) {
      const statusText =
        resp.status === 401
          ? 'OAuth token expired — send 1 turn in Claude to refresh'
          : resp.status === 429
            ? 'Quota endpoint throttled — showing cached/local'
            : `HTTP ${resp.status}`;
      const fallback: OAuthUsageResult =
        resp.status === 429 && cached?.data?.fiveHourPct !== undefined
          ? { ...cached.data, oauthStatus: statusText }
          : { oauthStatus: statusText };
      oauthCache.set(key, { data: fallback, fetchedAt: Date.now() });
      return fallback;
    }
    const json = (await resp.json()) as Record<string, unknown>;
    const five = json.five_hour as Record<string, unknown> | undefined;
    const seven = json.seven_day as Record<string, unknown> | undefined;

    const parsePct = (v: unknown): number | undefined => {
      const n = Number(v);
      if (!Number.isFinite(n)) return undefined;
      return Math.max(0, Math.min(100, Math.round(n)));
    };
    const parseIso = (v: unknown): number | undefined => {
      if (typeof v !== 'string' || !v) return undefined;
      const t = Date.parse(v);
      return Number.isFinite(t) ? t : undefined;
    };

    const result: OAuthUsageResult = {
      fiveHourPct: parsePct(five?.utilization),
      fiveHourResetsAt: parseIso(five?.resets_at),
      sevenDayPct: parsePct(seven?.utilization),
      sevenDayResetsAt: parseIso(seven?.resets_at),
    };

    oauthCache.set(key, { data: result, fetchedAt: Date.now() });
    return result;
  } catch (err) {
    const fallback: OAuthUsageResult = cached?.data?.fiveHourPct !== undefined
      ? cached.data
      : { oauthStatus: err instanceof Error ? err.message : 'Network error' };
    oauthCache.set(key, { data: fallback, fetchedAt: Date.now() });
    return fallback;
  }
}

let cachedDaily: DailyUsageSummary | null = null;
let cachedDailyAt = 0;

export async function getDailyUsageSummary(
  settingsStore: SettingsStore,
  force = false
): Promise<DailyUsageSummary> {
  if (!force && cachedDaily && Date.now() - cachedDailyAt < 15_000) {
    return cachedDaily;
  }

  const nowMs = Date.now();
  const now = new Date(nowMs);
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const window5hCutoff = nowMs - FIVE_HOURS_MS;
  const scanCutoff = Math.min(startOfDay, window5hCutoff);
  const profiles = settingsStore.get().profiles;

  // Fetch official 0-token OAuth 5h/7d utilization for all profiles in parallel
  const oauthResults = await Promise.all(
    profiles.map((p) => fetchOAuthUsage(p.configDir, force).catch(() => null))
  );

  const profileStats: ProfileDailyUsage[] = [];
  let totalTokensToday = 0;
  let totalMessagesToday = 0;

  for (let idx = 0; idx < profiles.length; idx++) {
    const prof = profiles[idx];
    const oauthUsage = oauthResults[idx];

    let inputTokens = 0;
    let cacheReadTokens = 0;
    let outputTokens = 0;
    let messagesToday = 0;
    let sessionsToday = 0;

    let window5hTokens = 0;
    let window5hMessages = 0;
    let earliest5hTs = 0;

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
            if (st.mtimeMs < scanCutoff) continue;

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
                if (!Number.isFinite(ts) || ts < scanCutoff) continue;

                const msg = obj.message as Record<string, unknown> | undefined;
                const usage = msg?.usage as Record<string, unknown> | undefined;
                if (!usage) continue;

                const inp = Number(usage.input_tokens) || 0;
                const cRead = Number(usage.cache_read_input_tokens) || 0;
                const cCreate = Number(usage.cache_creation_input_tokens) || 0;
                const out = Number(usage.output_tokens) || 0;
                const sumTok = inp + cRead + cCreate + out;
                if (sumTok === 0) continue;

                if (ts >= startOfDay) {
                  inputTokens += inp + cCreate;
                  cacheReadTokens += cRead;
                  outputTokens += out;
                  messagesToday += 1;
                  if (!countedSession) {
                    sessionsToday += 1;
                    countedSession = true;
                  }
                }

                if (ts >= window5hCutoff) {
                  window5hTokens += sumTok;
                  window5hMessages += 1;
                  if (earliest5hTs === 0 || ts < earliest5hTs) {
                    earliest5hTs = ts;
                  }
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

    // Approximate local 5h block reset: earliest activity in window rounded down to the hour + 5h
    const localFiveHourResetsAt =
      earliest5hTs > 0
        ? Math.floor(earliest5hTs / 3_600_000) * 3_600_000 + FIVE_HOURS_MS
        : undefined;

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
      fiveHourPct: oauthUsage?.fiveHourPct,
      fiveHourResetsAt: oauthUsage?.fiveHourResetsAt || localFiveHourResetsAt,
      sevenDayPct: oauthUsage?.sevenDayPct,
      sevenDayResetsAt: oauthUsage?.sevenDayResetsAt,
      window5hTokens,
      window5hMessages,
      limitSource: oauthUsage?.fiveHourPct !== undefined ? 'oauth' : 'local',
      oauthStatus: oauthUsage?.oauthStatus,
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
