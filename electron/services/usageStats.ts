import { pathKey } from './fsUtil';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SettingsStore } from './settingsStore';
import type { PtyManager } from './ptyManager';
import type {
  DailyUsageSummary,
  ProfileDailyUsage,
  SessionContextUsage,
} from '../../src/shared/types';
import { IncrementalJsonlReader } from './jsonlIncremental';

/**
 * One deduplicated API response. Claude Code writes one JSONL line per content block and repeats
 * the same message.id / requestId / usage on each, so counting lines inflates usage 2-3x (D3).
 */
interface UsageEntry {
  ts: number;
  inp: number;
  cRead: number;
  cCreate: number;
  out: number;
  sidechain: boolean;
}

interface UsageFileState {
  /** keyed by `${message.id}|${requestId}` */
  entries: Map<string, UsageEntry>;
  /** latest main-chain (non-sidechain) context size */
  lastContext: number;
  model?: string;
  anon: number;
}

function usageLine(line: string, s: UsageFileState): void {
  if (!line.startsWith('{') || !line.includes('"usage"')) return;
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return;
  }
  const msg = obj.message as Record<string, unknown> | undefined;
  const usage = msg?.usage as Record<string, unknown> | undefined;
  if (!usage || typeof usage !== 'object') return;

  const inp = Number(usage.input_tokens) || 0;
  const cRead = Number(usage.cache_read_input_tokens) || 0;
  const cCreate = Number(usage.cache_creation_input_tokens) || 0;
  const out = Number(usage.output_tokens) || 0;
  const sidechain = obj.isSidechain === true;
  const parsedTs = typeof obj.timestamp === 'string' ? Date.parse(obj.timestamp) : NaN;
  const ts = Number.isFinite(parsedTs) ? parsedTs : 0;

  const msgId = typeof msg?.id === 'string' ? msg.id : '';
  const reqId = typeof obj.requestId === 'string' ? obj.requestId : '';
  const key = msgId || reqId ? `${msgId}|${reqId}` : `anon:${s.anon++}`;

  const prev = s.entries.get(key);
  if (prev) {
    // Same API response repeated per content block: keep the most complete numbers
    prev.inp = Math.max(prev.inp, inp);
    prev.cRead = Math.max(prev.cRead, cRead);
    prev.cCreate = Math.max(prev.cCreate, cCreate);
    prev.out = Math.max(prev.out, out);
    if (!prev.ts) prev.ts = ts;
  } else {
    s.entries.set(key, { ts, inp, cRead, cCreate, out, sidechain });
  }

  if (!sidechain) {
    const ctx = inp + cRead + cCreate;
    if (ctx > 0) s.lastContext = ctx;
    if (typeof msg?.model === 'string' && msg.model) s.model = msg.model;
  }
}

/** Per-file incremental cache: only appended bytes are parsed on each poll (D3). */
const usageReader = new IncrementalJsonlReader<UsageFileState>({
  init: () => ({ entries: new Map(), lastContext: 0, anon: 0 }),
  onLine: usageLine,
  maxEntries: 3000,
});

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
  // 0) Claude Code's own auto-compact choice for this model ("compact at 400k" / "keep 1M"),
  //     stored per account in .claude.json. This is the window Claude Code actually works with.
  if (opts.model) {
    const chosen = readAutoCompactWindow(opts.profileConfigDir, baseModel(opts.model));
    if (chosen) return { maxContextTokens: chosen, limitEstimated: false };
  }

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

  // 6) If live context already exceeded 200k, the session is definitely using 1M context.
  //    Remember it: other sessions of this model on this profile get the same window.
  const learnKey = opts.model ? `${pathKey(opts.profileConfigDir)}|${baseModel(opts.model)}` : '';
  if (opts.lastContext > 200_000) {
    if (learnKey) seenOneMillion.add(learnKey);
    return { maxContextTokens: 1_000_000, limitEstimated: false };
  }
  if (learnKey && seenOneMillion.has(learnKey)) {
    return { maxContextTokens: 1_000_000, limitEstimated: false };
  }

  // 7) Opus / Sonnet 4.6 and newer on Max / Enterprise / Team subscription have 1M context natively
  if (
    opts.model &&
    hasNativeOneMillion(opts.model) &&
    opts.planHint &&
    /max|enterprise|team/i.test(opts.planHint)
  ) {
    return { maxContextTokens: 1_000_000, limitEstimated: false };
  }

  return { maxContextTokens: 200_000, limitEstimated: true };
}

type CompactOffers = Record<string, Record<string, { resolved?: { tokens?: unknown } }>>;
const compactOfferCache = new Map<string, { mtimeMs: number; size: number; account?: string; offers?: CompactOffers }>();

/** .claude.json of a Claude profile: inside CLAUDE_CONFIG_DIR, or ~/.claude.json for the default profile. */
function claudeJsonFiles(configDir: string): string[] {
  const files = [path.join(configDir, '.claude.json')];
  const def = path.join(os.homedir(), '.claude');
  if (pathKey(path.resolve(configDir)) === pathKey(path.resolve(def))) {
    files.push(path.join(os.homedir(), '.claude.json'));
  }
  return files;
}

/** The context window the user picked in Claude Code's auto-compact offer for this model, if any. */
export function readAutoCompactWindow(configDir: string, model: string): number | undefined {
  for (const file of claudeJsonFiles(configDir)) {
    let st: fs.Stats;
    try {
      st = fs.statSync(file);
    } catch {
      continue;
    }
    let hit = compactOfferCache.get(file);
    if (!hit || hit.mtimeMs !== st.mtimeMs || hit.size !== st.size) {
      const parsed = readJsonSafe(file);
      const oauth = parsed?.oauthAccount as Record<string, unknown> | undefined;
      hit = {
        mtimeMs: st.mtimeMs,
        size: st.size,
        account: typeof oauth?.accountUuid === 'string' ? oauth.accountUuid : undefined,
        offers:
          parsed?.autoCompactOffer && typeof parsed.autoCompactOffer === 'object'
            ? (parsed.autoCompactOffer as CompactOffers)
            : undefined,
      };
      compactOfferCache.set(file, hit);
    }
    if (!hit.offers) continue;
    // The signed-in account's choice; other accounts' only if this one has none
    const keys = Object.keys(hit.offers).sort((a, b) => Number(b === hit!.account) - Number(a === hit!.account));
    for (const key of keys) {
      const tokens = Number(hit.offers[key]?.[model]?.resolved?.tokens);
      if (Number.isFinite(tokens) && tokens >= 32_000) return tokens;
    }
  }
  return undefined;
}

/** Profile + model pairs a session has been seen running past 200k (so they run with 1M). */
const seenOneMillion = new Set<string>();

function baseModel(model: string): string {
  return model.toLowerCase().replace(/\[[^\]]*\]/g, '').trim();
}

/** claude-opus-4-6, claude-sonnet-5-5, claude-opus-5 ... : Opus or Sonnet, version 4.6 or later. */
export function hasNativeOneMillion(model: string): boolean {
  const m = /(opus|sonnet)-(\d+)(?:-(\d{1,2})(?!\d))?/i.exec(model);
  if (!m) return false;
  const major = Number(m[2]);
  const minor = m[3] ? Number(m[3]) : 0;
  return major > 4 || (major === 4 && minor >= 6);
}

export async function getSessionContextUsage(
  sessionId: string,
  ptyManager: PtyManager,
  settingsStore: SettingsStore
): Promise<SessionContextUsage> {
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
  // D2: the exact jsonl latched for this pty (falls back to freshest unclaimed file before detection)
  const jsonlPath = ptyManager.resolveClaudeSessionFile(sessionId);
  if (!jsonlPath) return empty;

  try {
    const state = await usageReader.read(jsonlPath);
    if (!state) return empty;
    const lastContext = state.lastContext;
    let totalOutput = 0;
    let turns = 0;
    for (const e of state.entries.values()) {
      if (e.sidechain) continue;
      totalOutput += e.out;
      if (e.inp + e.cRead + e.cCreate > 0) turns += 1;
    }
    const model = state.model;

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
const BLOCK_LOOKBACK_MS = 24 * 60 * 60 * 1000;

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
  const key = pathKey(configDir);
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
let dailyInflight: Promise<DailyUsageSummary> | null = null;

export async function getDailyUsageSummary(
  settingsStore: SettingsStore,
  force = false
): Promise<DailyUsageSummary> {
  if (!force && cachedDaily && Date.now() - cachedDailyAt < 15_000) {
    return cachedDaily;
  }
  // Many panes poll at once: share one in-flight computation
  if (dailyInflight) return dailyInflight;
  dailyInflight = computeDailyUsageSummary(settingsStore, force).finally(() => {
    dailyInflight = null;
  });
  return dailyInflight;
}

async function computeDailyUsageSummary(
  settingsStore: SettingsStore,
  force: boolean
): Promise<DailyUsageSummary> {

  const nowMs = Date.now();
  const now = new Date(nowMs);
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  // Look back far enough to reconstruct back-to-back 5h blocks (D4)
  const blockLookback = nowMs - BLOCK_LOOKBACK_MS;
  const scanCutoff = Math.min(startOfDay, blockLookback);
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

    // Dedupe API responses across all of this profile's files (resumed / copied sessions
    // repeat earlier messages with the same message.id + requestId)
    const merged = new Map<string, { e: UsageEntry; file: string }>();
    const projRoot = path.join(prof.configDir, 'projects');
    let dirs: fs.Dirent[] = [];
    try {
      dirs = await fs.promises.readdir(projRoot, { withFileTypes: true });
    } catch {
      dirs = [];
    }
    for (const dir of dirs) {
      if (!dir.isDirectory()) continue;
      const dirPath = path.join(projRoot, dir.name);
      let entries: string[];
      try {
        entries = await fs.promises.readdir(dirPath);
      } catch {
        continue;
      }
      for (const file of entries) {
        if (!file.endsWith('.jsonl')) continue;
        const full = path.join(dirPath, file);
        let st: fs.Stats;
        try {
          st = await fs.promises.stat(full);
        } catch {
          continue;
        }
        if (st.mtimeMs < scanCutoff) continue;
        const state = await usageReader.read(full);
        if (!state) continue;
        for (const [key, e] of state.entries) {
          const ts = e.ts || st.mtimeMs;
          if (ts < scanCutoff) continue;
          const k = key.startsWith('anon:') ? `${full}#${key}` : key;
          const prev = merged.get(k);
          if (!prev) merged.set(k, { e: { ...e, ts }, file: full });
          else if (e.out > prev.e.out) merged.set(k, { e: { ...e, ts }, file: prev.file });
        }
      }
    }

    const sessionFilesToday = new Set<string>();
    const blockTimestamps: number[] = [];
    for (const { e, file } of merged.values()) {
      const sumTok = e.inp + e.cRead + e.cCreate + e.out;
      if (sumTok === 0) continue;
      if (e.ts >= startOfDay) {
        inputTokens += e.inp + e.cCreate;
        cacheReadTokens += e.cRead;
        outputTokens += e.out;
        messagesToday += 1;
        sessionFilesToday.add(file);
      }
      if (e.ts >= blockLookback) blockTimestamps.push(e.ts);
    }
    const sessionsToday = sessionFilesToday.size;

    // D4: model Claude's 5h blocks. A block starts at the first message (floored to the hour)
    // after the previous block ended; the active block resets at its start + 5h.
    blockTimestamps.sort((a, b) => a - b);
    let blockStart = -1;
    for (const ts of blockTimestamps) {
      if (blockStart < 0 || ts >= blockStart + FIVE_HOURS_MS) {
        blockStart = Math.floor(ts / 3_600_000) * 3_600_000;
      }
    }
    const activeBlock = blockStart >= 0 && nowMs < blockStart + FIVE_HOURS_MS;
    const localFiveHourResetsAt = activeBlock ? blockStart + FIVE_HOURS_MS : undefined;

    let window5hTokens = 0;
    let window5hMessages = 0;
    if (activeBlock) {
      for (const { e } of merged.values()) {
        if (e.ts < blockStart) continue;
        const sumTok = e.inp + e.cRead + e.cCreate + e.out;
        if (sumTok === 0) continue;
        window5hTokens += sumTok;
        window5hMessages += 1;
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
