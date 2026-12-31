import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { app, safeStorage } from 'electron';
import { FileStatCache, writeFileAtomicSync } from './fsUtil';
import { defaultShell } from './platform';
import { isInsideRoot, isStrictChildOf, isUncOrDevicePath } from './pathPolicy';
import { isMaskedSecret } from '../../src/shared/types';
import { sanitizeCustomThemes } from '../../src/shared/customThemes';
import { sanitizeModuleRail } from '../../src/shared/moduleRail';
import type {
  ClaudeProfilePatch,
AppSettings,
  ClaudeProfile,
  PromptSnippet,
  RemoteAccessSettings,
} from '../../src/shared/types';

// ---------------------------------------------------------------------------
// Secrets at rest (webhookUrl, remoteAccess.authToken, remoteAccess.namedTunnelToken)
// Stored as `enc:v1:<base64>` via Electron safeStorage (DPAPI on Windows). In memory the store
// always holds plaintext (remote bridge needs it); the renderer only ever sees masked values.
// ---------------------------------------------------------------------------

const ENC_PREFIX = 'enc:v1:';

function canEncrypt(): boolean {
  try {
    return safeStorage.isEncryptionAvailable();
  } catch {
    return false;
  }
}

function encryptSecret(value: string | undefined): string {
  const v = value || '';
  if (!v || v.startsWith(ENC_PREFIX) || !canEncrypt()) return v;
  try {
    return ENC_PREFIX + safeStorage.encryptString(v).toString('base64');
  } catch {
    return v;
  }
}

/** Returns plaintext; `plain` = value was stored unencrypted (needs migration), `failed` = undecryptable. */
function decryptSecret(value: unknown): { value: string; plain: boolean; failed: boolean } {
  if (typeof value !== 'string' || !value) return { value: '', plain: false, failed: false };
  if (!value.startsWith(ENC_PREFIX)) return { value, plain: true, failed: false };
  try {
    const buf = Buffer.from(value.slice(ENC_PREFIX.length), 'base64');
    return { value: safeStorage.decryptString(buf), plain: false, failed: false };
  } catch {
    // e.g. settings copied from another Windows user/machine: DPAPI key differs
    return { value: '', plain: false, failed: true };
  }
}

// ---------------------------------------------------------------------------
// Renderer patch whitelist (settings:update)
// ---------------------------------------------------------------------------

const RENDERER_SETTABLE_KEYS = new Set<keyof AppSettings>([
  'pinnedFolders',
  'snippets',
  'fontSize',
  'fontFamily',
  'theme',
  'customThemes',
  'smoothCursor',
  'notifyOnWaiting',
  'notifyOnDone',
  'soundAlerts',
  'autoRestoreWorkspace',
  'setupShown',
  'startWithWindows',
  'startMinimizedToTray',
  'quakeShortcut',
  'webhookUrl',
  'webhookOnWaiting',
  'webhookOnDone',
  'workspacePresets',
  'chatAliases',
  'pinnedChats',
  'trashedChats',
  'shellPath',
  'claudeCommand',
  'agyCommand',
  'codexCommand',
  'savedWorkspace',
  'autoReapIdleSessions',
  'idleReapMinutes',
  'uiScale',
  'explorerContextMenu',
  'paneInfoInStatusBar',
  'moduleRail',
]);

/** 0 = auto (picked from the display), otherwise a zoom factor clamped to 0.8-1.6. */
export function normalizeUiScale(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(Math.max(0.8, Math.min(1.6, n)) * 100) / 100;
}

const BOOLEAN_KEYS = new Set<keyof AppSettings>([
  'smoothCursor',
  'notifyOnWaiting',
  'notifyOnDone',
  'soundAlerts',
  'autoRestoreWorkspace',
  'setupShown',
  'startWithWindows',
  'startMinimizedToTray',
  'webhookOnWaiting',
  'webhookOnDone',
  'autoReapIdleSessions',
  'explorerContextMenu',
  'paneInfoInStatusBar',
]);

const ARRAY_KEYS = new Set<keyof AppSettings>([
  'pinnedFolders',
  'snippets',
  'workspacePresets',
  'pinnedChats',
  'trashedChats',
]);

const COMMAND_KEYS = new Set<keyof AppSettings>(['shellPath', 'claudeCommand', 'agyCommand', 'codexCommand']);

/**
 * A launchable command setting is accepted only when it is empty, a bare command name
 * (resolved later through PATH, no path separators) or an existing absolute local file.
 */
export function isAcceptableCommandSetting(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const t = value.trim();
  if (!t) return true;
  if (/^[\w.-]+$/.test(t) && !/^\.+$/.test(t)) return true;
  if (!path.isAbsolute(t) || isUncOrDevicePath(t)) return false;
  try {
    return fs.statSync(t).isFile();
  } catch {
    return false;
  }
}

function clampIdleReapMinutes(v: unknown): number {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n <= 0) return 5;
  return Math.max(1, Math.min(24 * 60, n));
}

/**
 * Filters a renderer-supplied settings patch down to the keys the UI legitimately changes,
 * with basic type checks. Profiles, activeProfileId and remoteAccess have dedicated IPCs.
 */
export function sanitizeRendererSettingsPatch(input: unknown): {
  patch: Partial<AppSettings>;
  rejected: string[];
} {
  const patch: Record<string, unknown> = {};
  const rejected: string[] = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { patch, rejected };

  for (const [rawKey, value] of Object.entries(input as Record<string, unknown>)) {
    const key = rawKey as keyof AppSettings;
    if (!RENDERER_SETTABLE_KEYS.has(key)) {
      rejected.push(rawKey);
      continue;
    }
    if (value === undefined) continue;
    if (BOOLEAN_KEYS.has(key)) {
      patch[key] = Boolean(value);
    } else if (ARRAY_KEYS.has(key)) {
      if (!Array.isArray(value)) {
        rejected.push(rawKey);
        continue;
      }
      patch[key] = key === 'pinnedFolders' ? value.filter((v) => typeof v === 'string') : value;
    } else if (COMMAND_KEYS.has(key)) {
      if (!isAcceptableCommandSetting(value)) {
        rejected.push(rawKey);
        continue;
      }
      patch[key] = String(value).trim();
    } else if (key === 'fontSize') {
      const n = Number(value);
      if (!Number.isFinite(n)) {
        rejected.push(rawKey);
        continue;
      }
      patch[key] = Math.max(8, Math.min(40, n));
    } else if (key === 'idleReapMinutes') {
      patch[key] = clampIdleReapMinutes(value);
    } else if (key === 'uiScale') {
      patch[key] = normalizeUiScale(value);
    } else if (key === 'webhookUrl') {
      const s = typeof value === 'string' ? value.trim() : '';
      if (s && !isMaskedSecret(s) && !/^https?:\/\//i.test(s)) {
        rejected.push(rawKey);
        continue;
      }
      patch[key] = s;
    } else if (key === 'fontFamily' || key === 'theme' || key === 'quakeShortcut') {
      if (typeof value !== 'string') {
        rejected.push(rawKey);
        continue;
      }
      patch[key] = value;
    } else if (key === 'customThemes') {
      if (!Array.isArray(value)) {
        rejected.push(rawKey);
        continue;
      }
      patch[key] = sanitizeCustomThemes(value);
    } else if (key === 'moduleRail') {
      if (!Array.isArray(value)) {
        rejected.push(rawKey);
        continue;
      }
      patch[key] = sanitizeModuleRail(value);
    } else if (key === 'chatAliases' || key === 'savedWorkspace') {
      if (value !== null && (typeof value !== 'object' || Array.isArray(value))) {
        rejected.push(rawKey);
        continue;
      }
      patch[key] = value ?? undefined;
    } else {
      patch[key] = value;
    }
  }
  return { patch: patch as Partial<AppSettings>, rejected };
}

export const PROFILE_COLORS = [
  '#d49a6a', // warm sand
  '#78aed3', // mist blue
  '#b494cf', // soft lavender
  '#6db892', // sage
  '#cf7f8f', // dusty rose
  '#d6a674', // soft ochre
  '#74b8b0', // muted teal
  '#c795c2', // soft orchid
];

const DEFAULT_SNIPPETS: PromptSnippet[] = [
  {
    id: 'snip-git-review',
    title: 'Git Diff Review',
    content: 'Review current changes with git diff and summarize any bugs or edge cases.',
    tool: 'all',
  },
  {
    id: 'snip-compact',
    title: 'Compact Context',
    content: '/compact',
    tool: 'all',
  },
  {
    id: 'snip-plan',
    title: 'Plan First',
    content: 'Before writing any code, outline a concise implementation plan and wait for approval.',
    tool: 'all',
  },
];

export function normalizeWinPath(input: string): string {
  if (!input) return '';
  let normalized = path.resolve(input.trim());
  // Normalize drive letter to uppercase for consistent grouping on Windows
  if (/^[a-z]:\\/.test(normalized)) {
    normalized = normalized[0].toUpperCase() + normalized.slice(1);
  }
  // Strip trailing slash except root like C:\
  if (normalized.length > 3 && normalized.endsWith(path.sep)) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}

export function getDefaultClaudeDir(): string {
  return normalizeWinPath(path.join(os.homedir(), '.claude'));
}

export function getManagedProfilesRoot(): string {
  return normalizeWinPath(path.join(os.homedir(), '.vice', 'claude-profiles'));
}

export function createDefaultRemoteSettings(): RemoteAccessSettings {
  return {
    port: 4789,
    mode: 'quick',
    namedTunnelToken: '',
    namedPublicUrl: '',
    authToken: crypto.randomBytes(32).toString('hex'),
    readOnly: false,
    autoStart: false,
  };
}

function createDefaultSettings(): AppSettings {
  const defaultProfile: ClaudeProfile = {
    id: 'default',
    name: 'Default',
    configDir: getDefaultClaudeDir(),
    color: '#f59e0b',
    isDefault: true,
    shareConfigFromDefault: false,
  };

  return {
    pinnedFolders: [],
    profiles: [defaultProfile],
    activeProfileId: 'default',
    snippets: DEFAULT_SNIPPETS,
    fontSize: 13,
    fontFamily: "'Cascadia Code', 'JetBrains Mono', 'Fira Code', Consolas, monospace",
    theme: 'obsidian',
    smoothCursor: true,
    notifyOnWaiting: true,
    notifyOnDone: true,
    soundAlerts: false,
    autoRestoreWorkspace: false,
    setupShown: false,
    startWithWindows: false,
    startMinimizedToTray: true,
    quakeShortcut: 'Alt+Space',
    webhookUrl: '',
    webhookOnWaiting: true,
    webhookOnDone: true,
    workspacePresets: [],
    chatAliases: {},
    pinnedChats: [],
    trashedChats: [],
    shellPath: defaultShell(),
    claudeCommand: 'claude',
    agyCommand: 'agy',
    codexCommand: 'codex',
    remoteAccess: createDefaultRemoteSettings(),
    autoReapIdleSessions: false,
    idleReapMinutes: 5,
    uiScale: 0,
    explorerContextMenu: true,
    paneInfoInStatusBar: true,
  };
}

// (mtime,size)-keyed caches: settingsStore.get()/getProfileById() are called very often
// (context polling per pane), and ~/.claude.json is frequently several MB.
const credentialsPlanCache = new FileStatCache<{ plan?: string }>(200);
const claudeJsonMetaCache = new FileStatCache<{
  hasOauth: boolean;
  accountHint?: string;
  planHint?: string;
}>(200);

function statFile(p: string): fs.Stats | null {
  try {
    const st = fs.statSync(p);
    return st.isFile() ? st : null;
  } catch {
    return null;
  }
}

function readCredentialsPlan(credFile: string, stat: fs.Stats): string | undefined {
  const hit = credentialsPlanCache.get(credFile, stat);
  if (hit) return hit.plan;
  let plan: string | undefined;
  try {
    const parsed = JSON.parse(fs.readFileSync(credFile, 'utf8')) as Record<string, unknown>;
    const oauth = parsed?.claudeAiOauth as Record<string, unknown> | undefined;
    if (oauth && typeof oauth === 'object') {
      plan =
        (typeof oauth.subscriptionType === 'string' && oauth.subscriptionType) ||
        (typeof oauth.rateLimitTier === 'string' && oauth.rateLimitTier) ||
        undefined;
    }
  } catch {
    // ignore parse error
  }
  credentialsPlanCache.set(credFile, stat, { plan });
  return plan;
}

function readClaudeJsonMeta(
  metaFile: string,
  stat: fs.Stats
): { hasOauth: boolean; accountHint?: string; planHint?: string } {
  const hit = claudeJsonMetaCache.get(metaFile, stat);
  if (hit) return hit;
  let result: { hasOauth: boolean; accountHint?: string; planHint?: string } = { hasOauth: false };
  try {
    const parsed = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as Record<string, unknown>;
    const oauth = parsed?.oauthAccount as Record<string, unknown> | undefined;
    if (oauth && typeof oauth === 'object') {
      const email = typeof oauth.emailAddress === 'string' ? oauth.emailAddress : undefined;
      const display = typeof oauth.displayName === 'string' ? oauth.displayName : undefined;
      const org = typeof oauth.organizationName === 'string' ? oauth.organizationName : undefined;
      const plan =
        typeof oauth.planDisplayName === 'string' && oauth.planDisplayName
          ? oauth.planDisplayName
          : typeof oauth.seatTier === 'string' && oauth.seatTier
            ? oauth.seatTier
            : undefined;
      result = { hasOauth: true, accountHint: email || display || org, planHint: plan };
    }
  } catch {
    // ignore parse/access errors
  }
  claudeJsonMetaCache.set(metaFile, stat, result);
  return result;
}

function inspectClaudeProfileCredentials(configDir: string): {
  hasCredentials: boolean;
  accountHint?: string;
  planHint?: string;
} {
  let hasCredentials = false;
  let accountHint: string | undefined;
  let planHint: string | undefined;

  const credCandidates = [
    path.join(configDir, '.credentials.json'),
    path.join(configDir, 'credentials.json'),
  ];

  for (const credFile of credCandidates) {
    const stat = statFile(credFile);
    if (stat && stat.size > 10) {
      hasCredentials = true;
      const sub = readCredentialsPlan(credFile, stat);
      if (sub && !planHint) {
        planHint = sub;
      }
    }
  }

  // Claude Code stores oauthAccount metadata in .claude.json inside CLAUDE_CONFIG_DIR
  // (or ~/.claude.json for default profile)
  const metaCandidates = [path.join(configDir, '.claude.json')];
  if (normalizeWinPath(configDir) === getDefaultClaudeDir()) {
    metaCandidates.push(path.join(os.homedir(), '.claude.json'));
  }

  for (const metaFile of metaCandidates) {
    const stat = statFile(metaFile);
    if (!stat) continue;
    const meta = readClaudeJsonMeta(metaFile, stat);
    if (meta.hasOauth) {
      hasCredentials = true;
      accountHint = meta.accountHint;
      planHint = meta.planHint;
      if (accountHint) break;
    }
  }

  return { hasCredentials, accountHint, planHint };
}

/**
 * Login status as the UI shows it. A profile with an API key runs on API credits (Claude Code
 * prefers ANTHROPIC_API_KEY over a subscription login), so it counts as signed in on its own.
 */
function profileStatus(
  configDir: string,
  hasApiKey: boolean
): { hasCredentials: boolean; accountHint?: string; planHint?: string; hasApiKey: boolean } {
  const status = inspectClaudeProfileCredentials(configDir);
  if (!hasApiKey) return { ...status, hasApiKey: false };
  return {
    hasCredentials: true,
    accountHint: status.accountHint ? `API key · ${status.accountHint}` : 'API key',
    planHint: 'API credits',
    hasApiKey: true,
  };
}

/** Trimmed key, '' to clear; throws on something that is not an Anthropic API key. */
function normalizeApiKey(raw: unknown): string {
  const key = typeof raw === 'string' ? raw.trim() : '';
  if (!key) return '';
  if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(key)) {
    throw new Error('That does not look like an Anthropic API key (it should start with "sk-ant-").');
  }
  return key;
}

/** Custom profile config folders must be absolute local folders (not a drive root / the home dir). */
function isAcceptableCustomProfileDir(dir: string): boolean {
  if (!dir || !path.isAbsolute(dir) || isUncOrDevicePath(dir)) return false;
  const resolved = path.resolve(dir);
  if (path.dirname(resolved) === resolved) return false;
  if (isInsideRoot(os.homedir(), resolved)) return false; // home itself or one of its parents
  return true;
}

export class SettingsStore {
  private filePath: string;
  private settings: AppSettings;
  /** (mtime,size) of the settings file as last read/written by this process. */
  private lastDiskStat: { mtimeMs: number; size: number } | null = null;
  /** Set once when the settings file could not be parsed and was moved aside. */
  private corruptBackupPath: string | null = null;

  constructor() {
    const userData = app.getPath('userData');
    fs.mkdirSync(userData, { recursive: true });
    this.filePath = path.join(userData, 'vice-settings.json');
    // One-time seamless migration from legacy TermDesk settings if present
    if (!fs.existsSync(this.filePath)) {
      const legacyPath = path.join(path.dirname(userData), 'termdesk', 'termdesk-settings.json');
      try {
        if (fs.existsSync(legacyPath)) {
          fs.copyFileSync(legacyPath, this.filePath);
        }
      } catch {
        // non-fatal
      }
    }
    this.settings = this.load();
  }

  getFilePath(): string {
    return this.filePath;
  }

  /**
   * Returns the backup path once if the settings file was corrupt at startup (so main can tell
   * the user), then null.
   */
  consumeCorruptionNotice(): string | null {
    const p = this.corruptBackupPath;
    this.corruptBackupPath = null;
    return p;
  }

  private rememberDiskStat(): void {
    try {
      const st = fs.statSync(this.filePath);
      this.lastDiskStat = { mtimeMs: st.mtimeMs, size: st.size };
    } catch {
      this.lastDiskStat = null;
    }
  }

  /** Reads + parses the settings file. Throws on read/parse errors. */
  private readDisk(): Partial<AppSettings> {
    const raw = fs.readFileSync(this.filePath, 'utf8');
    const parsed = JSON.parse(raw.replace(/^﻿/, '')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new SyntaxError('Settings root is not a JSON object');
    }
    return parsed as Partial<AppSettings>;
  }

  /** Merge raw on-disk settings over defaults, decrypting secrets. */
  private normalize(parsed: Partial<AppSettings>): { settings: AppSettings; needsResave: boolean } {
    const defaults = createDefaultSettings();
    let needsResave = false;

    const webhook = decryptSecret(parsed.webhookUrl);
    const auth = decryptSecret(parsed.remoteAccess?.authToken);
    const tunnel = decryptSecret(parsed.remoteAccess?.namedTunnelToken);
    if (canEncrypt() && (webhook.plain || auth.plain || tunnel.plain)) {
      needsResave = true; // migrate plaintext secrets to encrypted storage
    }

    const merged: AppSettings = {
      ...defaults,
      ...parsed,
      webhookUrl: webhook.value,
      pinnedFolders: Array.isArray(parsed.pinnedFolders)
        ? Array.from(new Set(parsed.pinnedFolders.map(normalizeWinPath).filter(Boolean)))
        : defaults.pinnedFolders,
      profiles:
        Array.isArray(parsed.profiles) && parsed.profiles.length > 0
          ? parsed.profiles.map((p) => {
              const { hasApiKey: _k, ...rest } = p;
              const key = decryptSecret(p.apiKey);
              if (key.plain && canEncrypt()) needsResave = true;
              const profile: ClaudeProfile = { ...rest, configDir: normalizeWinPath(p.configDir) };
              if (key.value) profile.apiKey = key.value;
              else delete profile.apiKey;
              return profile;
            })
          : defaults.profiles,
      snippets: Array.isArray(parsed.snippets) ? parsed.snippets : defaults.snippets,
      workspacePresets: Array.isArray(parsed.workspacePresets)
        ? parsed.workspacePresets
        : defaults.workspacePresets,
      chatAliases:
        parsed.chatAliases && typeof parsed.chatAliases === 'object'
          ? parsed.chatAliases
          : {},
      pinnedChats: Array.isArray(parsed.pinnedChats) ? parsed.pinnedChats : [],
      trashedChats: Array.isArray(parsed.trashedChats) ? parsed.trashedChats : [],
      autoReapIdleSessions: Boolean(parsed.autoReapIdleSessions),
      idleReapMinutes: clampIdleReapMinutes(parsed.idleReapMinutes ?? 5),
      uiScale: normalizeUiScale(parsed.uiScale),
      explorerContextMenu: parsed.explorerContextMenu !== false,
      paneInfoInStatusBar: parsed.paneInfoInStatusBar !== false,
      moduleRail: sanitizeModuleRail(parsed.moduleRail),
      remoteAccess: {
        ...createDefaultRemoteSettings(),
        // keeps deviceSessions / lanBindAddress and any other remote fields as stored
        ...(parsed.remoteAccess || {}),
        namedTunnelToken: tunnel.value,
        authToken:
          auth.value && auth.value.length >= 24 ? auth.value : defaults.remoteAccess!.authToken,
      },
    };

    // Always guarantee default profile exists
    if (!merged.profiles.some((p) => p.id === 'default')) {
      merged.profiles.unshift(defaults.profiles[0]);
    }
    if (!merged.profiles.some((p) => p.id === merged.activeProfileId)) {
      merged.activeProfileId = merged.profiles[0].id;
    }

    return { settings: merged, needsResave };
  }

  private load(): AppSettings {
    const defaults = createDefaultSettings();
    if (!fs.existsSync(this.filePath)) {
      try {
        this.saveRaw(defaults);
      } catch {
        // non-fatal: keep defaults in memory
      }
      return defaults;
    }

    let parsed: Partial<AppSettings>;
    try {
      parsed = this.readDisk();
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
        // Transient lock (AV/indexer/another instance mid-rename): retry once.
        try {
          parsed = this.readDisk();
        } catch {
          return this.handleCorruptFile(defaults);
        }
      } else {
        return this.handleCorruptFile(defaults);
      }
    }

    const { settings, needsResave } = this.normalize(parsed);
    this.rememberDiskStat();
    if (needsResave) {
      try {
        this.saveRaw(settings);
      } catch {
        // non-fatal; retried on next save
      }
    }
    return settings;
  }

  /**
   * Unparseable settings: move the file aside as `vice-settings.json.corrupt-<ts>` (so the next
   * save can't silently destroy profiles/pins/trash) and remember it for a one-time notice.
   */
  private handleCorruptFile(defaults: AppSettings): AppSettings {
    const backup = `${this.filePath}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(this.filePath, backup);
      this.corruptBackupPath = backup;
    } catch {
      try {
        fs.copyFileSync(this.filePath, backup);
        this.corruptBackupPath = backup;
      } catch {
        this.corruptBackupPath = this.filePath;
      }
    }
    this.lastDiskStat = null;
    return defaults;
  }

  /**
   * Another Vice instance (e.g. `--new-window`) may have written the file since we last
   * read/wrote it. Re-read so a mutation is applied over the fresh disk state instead of
   * overwriting the other instance's changes.
   */
  private refreshFromDiskIfChanged(): void {
    let st: fs.Stats;
    try {
      st = fs.statSync(this.filePath);
    } catch {
      return;
    }
    if (
      this.lastDiskStat &&
      this.lastDiskStat.mtimeMs === st.mtimeMs &&
      this.lastDiskStat.size === st.size
    ) {
      return;
    }
    try {
      const parsed = this.readDisk();
      this.settings = this.normalize(parsed).settings;
      this.lastDiskStat = { mtimeMs: st.mtimeMs, size: st.size };
    } catch {
      // unreadable right now: keep in-memory state
    }
  }

  private saveRaw(data: AppSettings): void {
    const serializable: AppSettings = {
      ...data,
      webhookUrl: encryptSecret(data.webhookUrl),
      profiles: data.profiles.map(
        ({ hasCredentials: _h, accountHint: _a, planHint: _p, hasApiKey: _k, apiKey, ...rest }) =>
          apiKey ? { ...rest, apiKey: encryptSecret(apiKey) } : rest
      ),
      remoteAccess: data.remoteAccess
        ? {
            ...data.remoteAccess,
            authToken: encryptSecret(data.remoteAccess.authToken),
            namedTunnelToken: encryptSecret(data.remoteAccess.namedTunnelToken),
          }
        : data.remoteAccess,
    };
    writeFileAtomicSync(this.filePath, JSON.stringify(serializable, null, 2));
    this.rememberDiskStat();
  }

  get(): AppSettings {
    return {
      ...this.settings,
      // apiKey never leaves through get(): renderer, remote bridge and scanners only see hasApiKey
      profiles: this.settings.profiles.map(({ apiKey, ...profile }) => ({
        ...profile,
        ...profileStatus(profile.configDir, Boolean(apiKey)),
      })),
    };
  }

  /** Cheap read of the in-memory settings (no credential inspection). Do not mutate. */
  peek(): Readonly<AppSettings> {
    return this.settings;
  }

  getProfileById(id?: string): ClaudeProfile {
    const found =
      this.settings.profiles.find((p) => p.id === id) ||
      this.settings.profiles.find((p) => p.id === this.settings.activeProfileId) ||
      this.settings.profiles[0];
    // Main-process callers (ptyManager) get apiKey; it must not be forwarded to the renderer.
    return { ...found, ...profileStatus(found.configDir, Boolean(found.apiKey)) };
  }

  update(patch: Partial<AppSettings>): AppSettings {
    this.refreshFromDiskIfChanged();
    const next: Partial<AppSettings> = { ...patch };
    // Masked secrets coming back from the renderer mean "unchanged"
    if (isMaskedSecret(next.webhookUrl)) delete next.webhookUrl;
    if (next.remoteAccess) {
      const cur = this.settings.remoteAccess || createDefaultRemoteSettings();
      next.remoteAccess = {
        ...next.remoteAccess,
        authToken: isMaskedSecret(next.remoteAccess.authToken)
          ? cur.authToken
          : next.remoteAccess.authToken,
        namedTunnelToken: isMaskedSecret(next.remoteAccess.namedTunnelToken)
          ? cur.namedTunnelToken
          : next.remoteAccess.namedTunnelToken,
      };
    }
    if ('idleReapMinutes' in next) next.idleReapMinutes = clampIdleReapMinutes(next.idleReapMinutes);
    if ('autoReapIdleSessions' in next) next.autoReapIdleSessions = Boolean(next.autoReapIdleSessions);

    this.settings = {
      ...this.settings,
      ...next,
      pinnedFolders: next.pinnedFolders
        ? Array.from(new Set(next.pinnedFolders.map(normalizeWinPath).filter(Boolean)))
        : this.settings.pinnedFolders,
    };
    this.saveRaw(this.settings);
    return this.get();
  }

  setActiveProfile(id: string): AppSettings {
    this.refreshFromDiskIfChanged();
    if (this.settings.profiles.some((p) => p.id === id)) {
      this.settings.activeProfileId = id;
      this.saveRaw(this.settings);
    }
    return this.get();
  }

  addProfile(input: {
    name: string;
    color: string;
    customDir?: string;
    shareConfigFromDefault: boolean;
    apiKey?: string;
  }): AppSettings {
    this.refreshFromDiskIfChanged();
    const apiKey = normalizeApiKey(input.apiKey);
    const customDir = typeof input.customDir === 'string' ? input.customDir.trim() : '';
    if (customDir && !isAcceptableCustomProfileDir(customDir)) {
      throw new Error(
        'Custom config folder must be an absolute local folder (not a drive root, network path or your home folder).'
      );
    }
    const trimmedName = String(input.name || '').trim() || `Account ${this.settings.profiles.length + 1}`;
    const slug =
      trimmedName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'account';
    const shortId = crypto.randomBytes(3).toString('hex');
    const id = `${slug}-${shortId}`;

    const configDir = customDir
      ? normalizeWinPath(customDir)
      : normalizeWinPath(path.join(getManagedProfilesRoot(), id));

    fs.mkdirSync(configDir, { recursive: true });

    const profile: ClaudeProfile = {
      id,
      name: trimmedName,
      configDir,
      color: input.color || PROFILE_COLORS[this.settings.profiles.length % PROFILE_COLORS.length],
      isDefault: false,
      shareConfigFromDefault: input.shareConfigFromDefault,
    };
    if (apiKey) profile.apiKey = apiKey;

    this.settings.profiles.push(profile);
    this.settings.activeProfileId = id;
    this.saveRaw(this.settings);

    if (input.shareConfigFromDefault) {
      this.syncProfileConfig(id);
    }

    return this.get();
  }

  updateProfile(id: string, patch: ClaudeProfilePatch): AppSettings {
    this.refreshFromDiskIfChanged();
    const idx = this.settings.profiles.findIndex((p) => p.id === id);
    if (idx === -1) return this.get();

    // Only cosmetic fields + the API key are patchable here (never configDir / isDefault / id)
    const safe: Partial<Pick<ClaudeProfile, 'name' | 'color' | 'shareConfigFromDefault' | 'useAgentSdk'>> = {};
    if (patch && typeof patch.useAgentSdk === 'boolean') safe.useAgentSdk = patch.useAgentSdk;
    if (patch && typeof patch.name === 'string') safe.name = patch.name;
    if (patch && typeof patch.color === 'string') safe.color = patch.color;
    if (patch && typeof patch.shareConfigFromDefault === 'boolean') {
      safe.shareConfigFromDefault = patch.shareConfigFromDefault;
    }
    const next: ClaudeProfile = { ...this.settings.profiles[idx], ...safe };
    if (patch && typeof patch.apiKey === 'string') {
      const key = normalizeApiKey(patch.apiKey);
      if (key) next.apiKey = key;
      else delete next.apiKey;
    }
    this.settings.profiles[idx] = next;
    this.saveRaw(this.settings);
    return this.get();
  }

  deleteProfile(id: string, removeFiles = false): AppSettings {
    this.refreshFromDiskIfChanged();
    const target = this.settings.profiles.find((p) => p.id === id);
    if (!target || target.isDefault) return this.get();

    this.settings.profiles = this.settings.profiles.filter((p) => p.id !== id);
    if (this.settings.activeProfileId === id) {
      this.settings.activeProfileId = 'default';
    }
    this.saveRaw(this.settings);

    // Only ever delete a strict child of the managed profiles root (never the root itself, a
    // sibling like "claude-profiles-old", or the default ~/.claude).
    if (
      removeFiles &&
      target.configDir &&
      isStrictChildOf(target.configDir, getManagedProfilesRoot()) &&
      !isInsideRoot(getDefaultClaudeDir(), target.configDir)
    ) {
      try {
        fs.rmSync(target.configDir, { recursive: true, force: true });
      } catch {
        // best-effort cleanup
      }
    }

    return this.get();
  }

  /**
   * Syncs non-auth Claude configuration (skills, commands, agents, hooks, CLAUDE.md, settings.json)
   * from the default ~/.claude directory into a secondary profile directory using Windows directory
   * junctions (no Admin required) while keeping credentials & session history completely isolated.
   */
  syncProfileConfig(id: string): { ok: boolean; synced: string[]; errors: string[] } {
    const profile = this.settings.profiles.find((p) => p.id === id);
    if (!profile || profile.isDefault) {
      return { ok: false, synced: [], errors: ['Cannot sync default or missing profile'] };
    }

    const sourceDir = getDefaultClaudeDir();
    const targetDir = profile.configDir;
    const synced: string[] = [];
    const errors: string[] = [];

    if (!fs.existsSync(sourceDir)) {
      return { ok: false, synced, errors: [`Source folder not found: ${sourceDir}`] };
    }

    fs.mkdirSync(targetDir, { recursive: true });

    const sharedDirs = ['skills', 'commands', 'agents', 'hooks', 'plugins'];
    for (const dirName of sharedDirs) {
      const src = path.join(sourceDir, dirName);
      const dest = path.join(targetDir, dirName);
      if (!fs.existsSync(src)) continue;

      try {
        if (fs.existsSync(dest)) {
          const stat = fs.lstatSync(dest);
          if (stat.isSymbolicLink()) {
            synced.push(`${dirName}/ (linked)`);
            continue;
          }
          // Don't clobber an existing non-symlink user directory
          continue;
        }
        fs.symlinkSync(src, dest, 'junction');
        synced.push(`${dirName}/`);
      } catch (err) {
        errors.push(`${dirName}: ${(err as Error).message}`);
      }
    }

    const copyFiles = ['CLAUDE.md', 'settings.json'];
    for (const fileName of copyFiles) {
      const src = path.join(sourceDir, fileName);
      const dest = path.join(targetDir, fileName);
      if (!fs.existsSync(src)) continue;

      try {
        // Copy settings.json only if not present (so profile can customize), always refresh CLAUDE.md
        if (fileName === 'settings.json' && fs.existsSync(dest)) continue;
        fs.copyFileSync(src, dest);
        synced.push(fileName);
      } catch (err) {
        errors.push(`${fileName}: ${(err as Error).message}`);
      }
    }

    // Also merge MCP server configs (global mcpServers + per-project mcpServers) from ~/.claude.json
    // into <targetDir>/.claude.json while keeping oauthAccount & auth completely isolated!
    const defaultClaudeJson = path.join(os.homedir(), '.claude.json');
    const targetClaudeJson = path.join(targetDir, '.claude.json');
    if (fs.existsSync(defaultClaudeJson)) {
      try {
        const srcObj = JSON.parse(fs.readFileSync(defaultClaudeJson, 'utf8')) as Record<string, unknown>;
        const destObj = fs.existsSync(targetClaudeJson)
          ? (JSON.parse(fs.readFileSync(targetClaudeJson, 'utf8')) as Record<string, unknown>)
          : {};

        let mcpChanged = false;
        if (srcObj.mcpServers && typeof srcObj.mcpServers === 'object') {
          destObj.mcpServers = {
            ...((destObj.mcpServers as Record<string, unknown>) || {}),
            ...(srcObj.mcpServers as Record<string, unknown>),
          };
          mcpChanged = true;
        }
        if (srcObj.projects && typeof srcObj.projects === 'object') {
          const srcProjs = srcObj.projects as Record<string, Record<string, unknown>>;
          const destProjs = ((destObj.projects as Record<string, Record<string, unknown>>) || {});
          for (const [projKey, projVal] of Object.entries(srcProjs)) {
            if (projVal && projVal.mcpServers && typeof projVal.mcpServers === 'object') {
              destProjs[projKey] = {
                ...(destProjs[projKey] || {}),
                mcpServers: {
                  ...((destProjs[projKey]?.mcpServers as Record<string, unknown>) || {}),
                  ...(projVal.mcpServers as Record<string, unknown>),
                },
              };
              mcpChanged = true;
            }
          }
          if (mcpChanged) destObj.projects = destProjs;
        }
        if (mcpChanged) {
          writeFileAtomicSync(targetClaudeJson, JSON.stringify(destObj, null, 2));
          synced.push('MCP servers (.claude.json)');
        }
      } catch (err) {
        errors.push(`MCP sync: ${(err as Error).message}`);
      }
    }

    return { ok: errors.length === 0, synced, errors };
  }

  pinFolder(folderPath: string): AppSettings {
    this.refreshFromDiskIfChanged();
    if (typeof folderPath !== 'string' || !path.isAbsolute(folderPath.trim()) || isUncOrDevicePath(folderPath.trim())) {
      return this.get();
    }
    const norm = normalizeWinPath(folderPath);
    if (norm && !this.settings.pinnedFolders.includes(norm)) {
      this.settings.pinnedFolders.unshift(norm);
      this.saveRaw(this.settings);
    }
    return this.get();
  }

  unpinFolder(folderPath: string): AppSettings {
    this.refreshFromDiskIfChanged();
    if (typeof folderPath !== 'string') return this.get();
    const norm = normalizeWinPath(folderPath);
    this.settings.pinnedFolders = this.settings.pinnedFolders.filter((f) => f !== norm);
    this.saveRaw(this.settings);
    return this.get();
  }
}
