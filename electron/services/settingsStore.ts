import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { app } from 'electron';
import type {
  AppSettings,
  ClaudeProfile,
  PromptSnippet,
  RemoteAccessSettings,
} from '../../src/shared/types';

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
    shellPath: process.env.PWSH_PATH || 'powershell.exe',
    claudeCommand: 'claude',
    agyCommand: 'agy',
    codexCommand: 'codex',
    remoteAccess: createDefaultRemoteSettings(),
  };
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
    try {
      if (fs.existsSync(credFile)) {
        const stat = fs.statSync(credFile);
        if (stat.size > 10) {
          hasCredentials = true;
          try {
            const parsed = JSON.parse(fs.readFileSync(credFile, 'utf8')) as Record<string, unknown>;
            const oauth = parsed?.claudeAiOauth as Record<string, unknown> | undefined;
            if (oauth && typeof oauth === 'object') {
              const sub =
                (typeof oauth.subscriptionType === 'string' && oauth.subscriptionType) ||
                (typeof oauth.rateLimitTier === 'string' && oauth.rateLimitTier) ||
                undefined;
              if (sub && !planHint) {
                planHint = sub;
              }
            }
          } catch {
            // ignore parse error
          }
        }
      }
    } catch {
      // ignore permission errors
    }
  }

  // Claude Code stores oauthAccount metadata in .claude.json inside CLAUDE_CONFIG_DIR
  // (or ~/.claude.json for default profile)
  const metaCandidates = [path.join(configDir, '.claude.json')];
  if (normalizeWinPath(configDir) === getDefaultClaudeDir()) {
    metaCandidates.push(path.join(os.homedir(), '.claude.json'));
  }

  for (const metaFile of metaCandidates) {
    try {
      if (!fs.existsSync(metaFile)) continue;
      const raw = fs.readFileSync(metaFile, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const oauth = parsed?.oauthAccount as Record<string, unknown> | undefined;
      if (oauth && typeof oauth === 'object') {
        hasCredentials = true;
        const email = typeof oauth.emailAddress === 'string' ? oauth.emailAddress : undefined;
        const display = typeof oauth.displayName === 'string' ? oauth.displayName : undefined;
        const org = typeof oauth.organizationName === 'string' ? oauth.organizationName : undefined;
        const plan =
          typeof oauth.planDisplayName === 'string' && oauth.planDisplayName
            ? oauth.planDisplayName
            : typeof oauth.seatTier === 'string' && oauth.seatTier
              ? oauth.seatTier
              : undefined;
        accountHint = email || display || org;
        planHint = plan;
        if (accountHint) break;
      }
    } catch {
      // ignore parse/access errors
    }
  }

  return { hasCredentials, accountHint, planHint };
}

export class SettingsStore {
  private filePath: string;
  private settings: AppSettings;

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

  private load(): AppSettings {
    const defaults = createDefaultSettings();
    try {
      if (!fs.existsSync(this.filePath)) {
        this.saveRaw(defaults);
        return defaults;
      }
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<AppSettings>;
      const merged: AppSettings = {
        ...defaults,
        ...parsed,
        pinnedFolders: Array.isArray(parsed.pinnedFolders)
          ? Array.from(new Set(parsed.pinnedFolders.map(normalizeWinPath).filter(Boolean)))
          : defaults.pinnedFolders,
        profiles:
          Array.isArray(parsed.profiles) && parsed.profiles.length > 0
            ? parsed.profiles.map((p) => ({
                ...p,
                configDir: normalizeWinPath(p.configDir),
              }))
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
        remoteAccess: {
          ...createDefaultRemoteSettings(),
          ...(parsed.remoteAccess || {}),
          authToken:
            parsed.remoteAccess?.authToken && parsed.remoteAccess.authToken.length >= 24
              ? parsed.remoteAccess.authToken
              : defaults.remoteAccess!.authToken,
        },
      };

      // Always guarantee default profile exists
      if (!merged.profiles.some((p) => p.id === 'default')) {
        merged.profiles.unshift(defaults.profiles[0]);
      }
      if (!merged.profiles.some((p) => p.id === merged.activeProfileId)) {
        merged.activeProfileId = merged.profiles[0].id;
      }

      return merged;
    } catch {
      return defaults;
    }
  }

  private saveRaw(data: AppSettings): void {
    const serializable: AppSettings = {
      ...data,
      profiles: data.profiles.map(({ hasCredentials: _h, accountHint: _a, planHint: _p, ...rest }) => rest),
    };
    fs.writeFileSync(this.filePath, JSON.stringify(serializable, null, 2), 'utf8');
  }

  get(): AppSettings {
    return {
      ...this.settings,
      profiles: this.settings.profiles.map((profile) => {
        const status = inspectClaudeProfileCredentials(profile.configDir);
        return {
          ...profile,
          hasCredentials: status.hasCredentials,
          accountHint: status.accountHint,
          planHint: status.planHint,
        };
      }),
    };
  }

  getProfileById(id?: string): ClaudeProfile {
    const found =
      this.settings.profiles.find((p) => p.id === id) ||
      this.settings.profiles.find((p) => p.id === this.settings.activeProfileId) ||
      this.settings.profiles[0];
    const status = inspectClaudeProfileCredentials(found.configDir);
    return { ...found, ...status };
  }

  update(patch: Partial<AppSettings>): AppSettings {
    this.settings = {
      ...this.settings,
      ...patch,
      pinnedFolders: patch.pinnedFolders
        ? Array.from(new Set(patch.pinnedFolders.map(normalizeWinPath).filter(Boolean)))
        : this.settings.pinnedFolders,
    };
    this.saveRaw(this.settings);
    return this.get();
  }

  setActiveProfile(id: string): AppSettings {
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
  }): AppSettings {
    const trimmedName = input.name.trim() || `Account ${this.settings.profiles.length + 1}`;
    const slug =
      trimmedName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'account';
    const shortId = crypto.randomBytes(3).toString('hex');
    const id = `${slug}-${shortId}`;

    const configDir = input.customDir?.trim()
      ? normalizeWinPath(input.customDir)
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

    this.settings.profiles.push(profile);
    this.settings.activeProfileId = id;
    this.saveRaw(this.settings);

    if (input.shareConfigFromDefault) {
      this.syncProfileConfig(id);
    }

    return this.get();
  }

  updateProfile(
    id: string,
    patch: Partial<Pick<ClaudeProfile, 'name' | 'color' | 'shareConfigFromDefault'>>
  ): AppSettings {
    const idx = this.settings.profiles.findIndex((p) => p.id === id);
    if (idx === -1) return this.get();

    this.settings.profiles[idx] = {
      ...this.settings.profiles[idx],
      ...patch,
    };
    this.saveRaw(this.settings);
    return this.get();
  }

  deleteProfile(id: string, removeFiles = false): AppSettings {
    const target = this.settings.profiles.find((p) => p.id === id);
    if (!target || target.isDefault) return this.get();

    this.settings.profiles = this.settings.profiles.filter((p) => p.id !== id);
    if (this.settings.activeProfileId === id) {
      this.settings.activeProfileId = 'default';
    }
    this.saveRaw(this.settings);

    if (removeFiles && target.configDir.startsWith(getManagedProfilesRoot())) {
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
          fs.writeFileSync(targetClaudeJson, JSON.stringify(destObj, null, 2), 'utf8');
          synced.push('MCP servers (.claude.json)');
        }
      } catch (err) {
        errors.push(`MCP sync: ${(err as Error).message}`);
      }
    }

    return { ok: errors.length === 0, synced, errors };
  }

  pinFolder(folderPath: string): AppSettings {
    const norm = normalizeWinPath(folderPath);
    if (norm && !this.settings.pinnedFolders.includes(norm)) {
      this.settings.pinnedFolders.unshift(norm);
      this.saveRaw(this.settings);
    }
    return this.get();
  }

  unpinFolder(folderPath: string): AppSettings {
    const norm = normalizeWinPath(folderPath);
    this.settings.pinnedFolders = this.settings.pinnedFolders.filter((f) => f !== norm);
    this.saveRaw(this.settings);
    return this.get();
  }
}
