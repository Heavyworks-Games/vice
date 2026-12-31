import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Notification,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron';
import { getTerminalTheme, setCustomThemes } from '../../../src/shared/themes';
import { opensAsProgram } from '../desktop';
import { pathKey } from '../fsUtil';
import { moduleSecretKey } from './secretKey';
import { isStrictChildOf, isUncOrDevicePath, pathPolicy } from '../pathPolicy';
import { sendWebhookNotification } from '../notifier';
import { getGitStatus, resolveGitExecutable } from '../gitService';
import { getDefaultClaudeDir, normalizeWinPath } from '../settingsStore';
import { viceAgentPrintLaunch } from '../ptyManager';
import {
  ManifestError,
  isInsideDir,
  isValidModuleId,
  readManifest,
  resolveInsideModule,
} from './manifest';
import { ModuleStateStore, type ModuleStateEntry } from './store';
import { ModuleRegistry, isValidGitRef, isValidRepoUrl, normalizeRepoUrl } from './registry';
import {
  fetchModuleSource,
  gitLsRemote,
  hasNpmDependencies,
  npmInstallProduction,
  removeDirSync,
  scaffoldModule,
  slugToModuleId,
} from './installer';
import { ModuleCallError, ModuleRuntime, type RuntimeLaunch } from './runtime';
import { ActivityStore } from './activity';
import { ensureModuleSession, forgetModuleSession, modulePartition, moduleIdForSession, MODULE_SCHEME } from './protocol';
import type { HostInitPayload, HostModuleInfo, HostRequestMethod, HostSessionInfo, ViceThemeInfo } from './hostProtocol';
import { satisfies } from '../../../src/shared/semver';
import { encodeModuleOpError } from '../../../src/shared/moduleErrors';
import type {
  AppSettings,
  InstallFromGitOptions,
  InstallPlan,
  InstallPlanOptional,
  InstallPlanRequirement,
  InstalledModule,
  ModuleDependent,
  ModuleOpErrorCode,
  ModuleRegistryResult,
  RegistryModule,
  ModuleWorkspaceRequest,
  TerminalSession,
  ModuleViewInfo,
  ViceModuleManifest,
  ViceModulePermission,
} from '../../../src/shared/types';

export type ModuleTerminalTool = 'claude' | 'codex' | 'agy' | 'shell';

/** A module the phone app can open ("mobile" in its manifest). */
export interface MobileModuleInfo {
  id: string;
  name: string;
  title: string;
  description?: string;
  /** ui.entry, module-relative. */
  entry: string;
  /** mobile.readOnly: what a read-only device may still call. */
  readOnly: string[];
  hasIcon: boolean;
}

/** What a phone viewer receives: backend events, theme changes, and lifecycle. */
export type RemoteViewerMessage =
  | { t: 'event'; channel: string; args: unknown[] }
  | { t: 'theme'; theme: ViceThemeInfo }
  | { t: 'reload' }
  | { t: 'closed' };

export type RemoteViewerSink = (msg: RemoteViewerMessage) => void;

export interface ModuleManagerDeps {
  getMainWindow: () => BrowserWindow | null;
  getSettings: () => Readonly<AppSettings>;
  /** Open a terminal tab (same path as the Explorer "Vice ▸ tool" launch requests). */
  openTerminal: (
    folder: string,
    tool: ModuleTerminalTool,
    extra?: { run?: { command: string; args: string[] }; title?: string }
  ) => void;
  /** Live terminal sessions (vice.sessions.get / focus). */
  getSessions: () => TerminalSession[];
  /** Type into a live terminal session (vice.sessions.sendPrompt). */
  writeSession: (sessionId: string, data: string) => void;
  /** Absolute dist-electron/moduleHost.js */
  hostScriptPath: string;
  /** Absolute dist-electron/modulePreload.js */
  preloadScriptPath: string;
  /** App root (repo root in dev, app.asar when packaged): template, sdk, bundled registry. */
  appRoot: string;
  /** !app.isPackaged — enables the VICE_MODULES_DEV_* test hooks. */
  devMode: boolean;
}

const ENV_WHITELIST = [
  'SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATH', 'PATHEXT', 'TEMP', 'TMP',
  'USERPROFILE', 'USERNAME', 'USERDOMAIN', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA',
  'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'CommonProgramFiles',
  'CommonProgramFiles(x86)', 'CommonProgramW6432', 'PUBLIC', 'ALLUSERSPROFILE', 'COMPUTERNAME',
  'OS', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_IDENTIFIER', 'NUMBER_OF_PROCESSORS', 'LANG', 'TZ',
  'HOME', 'USER', 'SHELL', 'LOGNAME',
  // macOS / Linux: locale, temp and config folders, the desktop session (opening links, notifications)
  'LC_ALL', 'LC_CTYPE', 'TMPDIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME',
  'XDG_RUNTIME_DIR', 'XDG_SESSION_TYPE', 'XDG_CURRENT_DESKTOP', 'DISPLAY', 'WAYLAND_DISPLAY',
  'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS', 'SSH_AUTH_SOCK',
];

const TERMINAL_TOOLS: readonly ModuleTerminalTool[] = ['claude', 'codex', 'agy', 'shell'];
const AUTO_OPEN_SUPPRESS_MS = 15_000;
/** vice.modules.call timeouts. */
const CALL_TIMEOUT_DEFAULT_MS = 60_000;
const CALL_TIMEOUT_MAX_MS = 30 * 60_000;
/** Uninstall hook: time to start the backend, then time for its vice.on('uninstall') handlers. */
const UNINSTALL_START_MS = 10_000;
const UNINSTALL_HOOK_MS = 5_000;
/** vice.modules.list() iconDataUrl: max icon file size. */
const ICON_DATA_MAX_BYTES = 64 * 1024;
const ICON_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.gif': 'image/gif',
};

/** Install plans (modules.planInstall) stay valid this long. */
const PLAN_TTL_MS = 10 * 60_000;
const MAX_LIVE_PLANS = 8;
/** Max nesting of hard dependencies (module -> dep -> dep's dep ...). */
const MAX_DEP_DEPTH = 4;

/** A rejected module operation with a machine-readable code (sent to the renderer as a tag). */
export class ModuleOpError extends Error {
  constructor(
    message: string,
    readonly code: ModuleOpErrorCode,
    readonly data?: unknown
  ) {
    super(message);
  }
}

/** A repository cloned into .staging with its validated manifest. */
interface StagedClone {
  staging: string;
  cloneDir: string;
  commit: string;
  manifest: ViceModuleManifest;
  repo: string;
  ref?: string;
}

/** One actionable dependency step of a plan (deps first). */
interface PlanStep {
  id: string;
  name: string;
  action: 'install' | 'update' | 'enable';
  repo?: string;
  ref?: string;
  /** Every range some manifest in the plan requires for this id. */
  ranges: string[];
  requiredBy: string;
}

interface PlanState {
  plan: InstallPlan;
  root: StagedClone;
  steps: PlanStep[];
  optional: Map<string, { steps: PlanStep[]; repo: string; ref?: string; name: string }>;
  timer: NodeJS.Timeout | null;
}

interface ResolveCtx {
  rootId: string;
  rows: Map<string, InstallPlanRequirement>;
  ranges: Map<string, string[]>;
  order: string[];
  errors: string[];
  reg: (id: string) => Promise<RegistryModule | null>;
}

/** An unmet hard dependency of an installed module. */
interface UnmetRequirement {
  id: string;
  name: string;
  range: string;
  problem: 'missing' | 'disabled' | 'version' | 'broken';
  installedVersion?: string;
}

function describeUnmet(u: UnmetRequirement): string {
  switch (u.problem) {
    case 'missing':
      return `${u.name} (not installed)`;
    case 'disabled':
      return `${u.name} (turned off)`;
    case 'version':
      return `${u.name} ${u.installedVersion ?? '?'} (needs ${u.range})`;
    default:
      return `${u.name} (broken install)`;
  }
}

function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Backends that start with Vice / on enable+install (not only when their tab opens). */
function startsInBackground(manifest: ViceModuleManifest | undefined): boolean {
  return Boolean(manifest?.backend && (!manifest.ui || manifest.backgroundStart));
}

/** Reject after `ms` with `onTimeout()`; the original promise keeps running. */
function withTimeout<T>(p: Promise<T>, ms: number, onTimeout: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(onTimeout()), Math.max(1, ms));
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

function errMessage(err: unknown): string {
  return (err as Error)?.message || String(err);
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Windows keeps a just-exited process's cwd handle (and AV/indexer scans of fresh files) busy for
 * a moment: retry EPERM/EBUSY/EACCES/ENOTEMPTY for a few seconds without blocking main.
 */
async function retryFs(op: () => void, totalMs = 6000): Promise<void> {
  const until = Date.now() + totalMs;
  for (let attempt = 0; ; attempt++) {
    try {
      op();
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      const transient = code === 'EPERM' || code === 'EBUSY' || code === 'EACCES' || code === 'ENOTEMPTY';
      if (!transient || Date.now() >= until) throw err;
      await sleep(Math.min(150 * (attempt + 1), 600));
    }
  }
}

export class ModuleManager {
  readonly modulesRoot: string;
  private readonly dataRoot: string;
  private readonly stagingRoot: string;
  private readonly store: ModuleStateStore;
  private readonly registry: ModuleRegistry;
  private readonly runtimes = new Map<string, ModuleRuntime>();
  private readonly guests = new Map<string, Set<WebContents>>();
  /** Module tabs open on the phone: module id -> viewer id (negative) -> where its events go. */
  private readonly remoteViewers = new Map<string, Map<number, RemoteViewerSink>>();
  private nextRemoteViewerId = -1;
  private readonly mobileListeners = new Set<() => void>();
  private readonly updates = new Map<string, { updateAvailable: boolean; latestCommit?: string; latestVersion?: string }>();
  private readonly viewRequestedAt = new Map<string, number>();
  private readonly pickedPaths = new Map<string, Set<string>>();
  private readonly notifications = new Map<number, Notification>();
  private readonly busy = new Set<string>();
  private nextNotificationId = 1;
  /** Modules whose backend may start while disabled, only to run its uninstall hook. */
  private readonly uninstalling = new Set<string>();
  private lastHostModulesJson = '';
  /** id -> icon data: URL, keyed by file path + size + mtime (re-read when the icon changes). */
  private readonly iconDataCache = new Map<string, { key: string; url: string | undefined }>();
  private changedTimer: NodeJS.Timeout | null = null;
  private lastThemeId = '';
  private quitting = false;
  private readonly plans = new Map<string, PlanState>();
  private readonly devRegistryFile: string | undefined;
  /** vice.activity.* cards of all modules (kept here so a renderer reload restores them). */
  private readonly activity: ActivityStore;

  constructor(private readonly deps: ModuleManagerDeps) {
    this.activity = new ActivityStore({
      push: (ev) => this.sendToRenderer('modules:activity', ev),
      moduleIcon: (moduleId) => {
        const entry = isValidModuleId(moduleId) ? this.store.get(moduleId) : undefined;
        return entry ? this.iconDataUrlFor(entry, this.tryManifest(entry).manifest) : undefined;
      },
      deliver: (moduleId, ev) => this.runtimes.get(moduleId)?.notify({ t: 'activity-action', ...ev }),
    });
    const userData = app.getPath('userData');
    this.modulesRoot = path.join(userData, 'modules');
    this.dataRoot = path.join(userData, 'module-data');
    this.stagingRoot = path.join(this.modulesRoot, '.staging');
    fs.mkdirSync(this.modulesRoot, { recursive: true });
    try {
      removeDirSync(this.stagingRoot); // leftovers of an interrupted install
    } catch {
      /* ignore */
    }
    this.store = new ModuleStateStore(path.join(this.modulesRoot, 'state.json'));
    // Dev-only: VICE_MODULES_DEV_REGISTRY=<json> replaces the online registry (ignored when packaged).
    const devReg = deps.devMode ? String(process.env.VICE_MODULES_DEV_REGISTRY || '').trim() : '';
    this.devRegistryFile = devReg && path.isAbsolute(devReg) ? path.resolve(devReg) : undefined;
    this.registry = new ModuleRegistry(
      path.join(this.modulesRoot, '.registry-cache.json'),
      path.join(deps.appRoot, 'modules', 'registry.json'),
      this.devRegistryFile
    );
    this.lastThemeId = this.themeKey(deps.getSettings());
  }

  // ---------------------------------------------------------------------------
  // Startup / shutdown
  // ---------------------------------------------------------------------------

  init(): void {
    this.registerRendererIpc();
    this.registerGuestIpc();
    if (this.deps.devMode) this.applyDevLoad();
    // Backend-only modules (no UI) start with Vice; UI modules start lazily with their tab.
    setTimeout(() => {
      for (const entry of this.store.list()) {
        if (!entry.enabled) continue;
        const manifest = this.tryManifest(entry).manifest;
        // Hard dependencies' backends start first (startBackend).
        if (startsInBackground(manifest)) this.startBackend(entry.id).catch(() => {});
      }
    }, 1500);
  }

  /** Dev-only: VICE_MODULES_DEV_LOAD="C:\a;C:\b" loads local modules without the folder picker. */
  private applyDevLoad(): void {
    const raw = process.env.VICE_MODULES_DEV_LOAD;
    if (!raw) return;
    for (const dir of raw.split(';').map((s) => s.trim()).filter(Boolean)) {
      try {
        this.addLocalDir(path.resolve(dir));
        console.log(`[modules] dev-loaded ${dir}`);
      } catch (err) {
        console.warn(`[modules] dev load failed for ${dir}: ${errMessage(err)}`);
      }
    }
  }

  private get devNoConfirm(): boolean {
    return this.deps.devMode && process.env.VICE_MODULES_DEV_NOCONFIRM === '1';
  }

  /** Dev builds: file:// repositories are accepted (tests with local bare repos). */
  private get devLocalRepos(): boolean {
    return this.devNoConfirm || Boolean(this.devRegistryFile);
  }

  shutdown(): void {
    this.quitting = true;
    this.activity.dispose();
    for (const id of Array.from(this.shortcuts.keys())) this.releaseShortcuts(id);
    for (const rt of this.runtimes.values()) rt.killNow();
  }

  /** accelerator -> owning module, for global shortcuts modules registered through the shim. */
  private shortcuts = new Map<string, Set<string>>();

  private releaseShortcuts(id: string, only?: string): void {
    const set = this.shortcuts.get(id);
    if (!set) return;
    for (const accel of Array.from(set)) {
      if (only && accel.toLowerCase() !== only.toLowerCase()) continue;
      try {
        globalShortcut.unregister(accel);
      } catch {
        /* ignore */
      }
      set.delete(accel);
    }
    if (set.size === 0) this.shortcuts.delete(id);
  }

  hasRunningBackends(): boolean {
    for (const rt of this.runtimes.values()) if (rt.running) return true;
    return false;
  }

  /** Graceful stop on app quit: modules get before-quit/will-quit, then are killed after `graceMs`. */
  async stopAll(graceMs = 2000): Promise<void> {
    this.quitting = true;
    const all = Promise.all(Array.from(this.runtimes.values()).map((rt) => rt.stop().catch(() => {})));
    await Promise.race([all, sleep(graceMs)]);
    this.shutdown();
  }

  // ---------------------------------------------------------------------------
  // State -> InstalledModule
  // ---------------------------------------------------------------------------

  private dirOf(entry: ModuleStateEntry): string {
    return entry.source === 'local' && entry.dir ? entry.dir : path.join(this.modulesRoot, entry.id);
  }

  private dataDirOf(id: string): string {
    return path.join(this.dataRoot, id);
  }

  private tryManifest(entry: ModuleStateEntry): { manifest?: ViceModuleManifest; error?: string } {
    const dir = this.dirOf(entry);
    try {
      if (!fs.existsSync(dir)) return { error: `Module folder not found: ${dir}` };
      const manifest = readManifest(dir);
      if (manifest.id !== entry.id) {
        return { error: `vice-module.json id changed to "${manifest.id}" (expected "${entry.id}"). Remove and re-add the module.` };
      }
      return { manifest };
    } catch (err) {
      return { error: errMessage(err) };
    }
  }

  private iconUrlFor(dir: string, manifest?: ViceModuleManifest, rel?: string): string | undefined {
    const iconRel = rel || manifest?.icon;
    if (!iconRel) return undefined;
    const file = resolveInsideModule(dir, iconRel);
    if (!file) return undefined;
    try {
      const st = fs.statSync(file);
      if (!st.isFile() || st.size > 1024 * 1024) return undefined;
      return `vice-file://local/${encodeURIComponent(path.basename(file))}?path=${encodeURIComponent(file)}&v=${Math.round(st.mtimeMs)}`;
    } catch {
      return undefined;
    }
  }

  private toInstalled(entry: ModuleStateEntry): InstalledModule {
    const dir = this.dirOf(entry);
    const { manifest, error: manifestError } = this.tryManifest(entry);
    const rt = this.runtimes.get(entry.id);
    const upd = this.updates.get(entry.id);
    const out: InstalledModule = {
      id: entry.id,
      manifest: manifest || { id: entry.id, name: entry.id, version: '?' },
      dir,
      source: entry.source,
      repo: entry.repo,
      ref: entry.ref,
      commit: entry.commit,
      enabled: entry.enabled,
      installedAt: entry.installedAt,
      state: rt?.state ?? 'stopped',
      iconUrl: this.iconUrlFor(dir, manifest),
    };
    if (manifestError) {
      out.state = 'crashed';
      out.error = manifestError;
    } else if (rt?.error && (rt.state === 'crashed' || rt.state === 'stopped')) {
      out.error = rt.error;
    }
    if (upd) {
      out.updateAvailable = upd.updateAvailable;
      out.latestCommit = upd.latestCommit;
      if (upd.latestVersion) out.latestVersion = upd.latestVersion;
    }
    if (manifest?.titlebar && manifest.ui) {
      out.titlebar = {
        iconUrl: this.iconUrlFor(dir, manifest, manifest.titlebar.icon) || out.iconUrl,
        title: manifest.titlebar.title || manifest.ui.title || manifest.name,
        // the user's pin / unpin wins; otherwise the manifest's default (pinned unless pinned: false)
        hidden: entry.titlebarHidden ?? manifest.titlebar.pinned === false,
      };
    }
    return out;
  }

  list(): InstalledModule[] {
    return this.store.list().map((e) => this.toInstalled(e));
  }

  private get(id: string): InstalledModule {
    const entry = this.store.get(id);
    if (!entry) throw new Error(`Module "${id}" is not installed.`);
    return this.toInstalled(entry);
  }

  private emitChanged(): void {
    if (this.changedTimer) return;
    this.changedTimer = setTimeout(() => {
      this.changedTimer = null;
      this.sendToRenderer('modules:changed', this.list());
      for (const cb of this.mobileListeners) cb();
      this.pushModulesToHosts();
      this.activity.refreshIcons();
    }, 40);
  }

  /** What vice.modules.list() / isAvailable() see in every backend. */
  private hostModuleList(): HostModuleInfo[] {
    return this.store.list().map((entry) => {
      const manifest = this.tryManifest(entry).manifest;
      const info: HostModuleInfo = {
        id: entry.id,
        name: manifest?.name || entry.id,
        version: manifest?.version || '?',
        enabled: entry.enabled && Boolean(manifest),
        // Always present ([] when none): providers detect requires-support by the field's presence.
        requires: Object.keys(manifest?.requires || {}),
      };
      if (manifest?.uses?.length) info.uses = [...manifest.uses];

      const iconDataUrl = this.iconDataUrlFor(entry, manifest);
      if (iconDataUrl) info.iconDataUrl = iconDataUrl;
      return info;
    });
  }

  private iconDataUrlFor(entry: ModuleStateEntry, manifest: ViceModuleManifest | undefined): string | undefined {
    const file = manifest?.icon ? resolveInsideModule(this.dirOf(entry), manifest.icon) : null;
    if (!file) {
      this.iconDataCache.delete(entry.id);
      return undefined;
    }
    let key: string;
    try {
      const st = fs.statSync(file);
      if (!st.isFile() || st.size > ICON_DATA_MAX_BYTES) {
        this.iconDataCache.delete(entry.id);
        return undefined;
      }
      key = `${file}|${st.size}|${st.mtimeMs}`;
    } catch {
      this.iconDataCache.delete(entry.id);
      return undefined;
    }
    const hit = this.iconDataCache.get(entry.id);
    if (hit && hit.key === key) return hit.url;
    let url: string | undefined;
    const mime = ICON_MIME[path.extname(file).toLowerCase()];
    if (mime) {
      try {
        url = `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
      } catch {
        url = undefined;
      }
    }
    this.iconDataCache.set(entry.id, { key, url });
    return url;
  }

  /** Push the installed-modules list to running backends when it changed. */
  private pushModulesToHosts(): void {
    const list = this.hostModuleList();
    const json = JSON.stringify(list);
    if (json === this.lastHostModulesJson) return;
    this.lastHostModulesJson = json;
    for (const rt of this.runtimes.values()) rt.notify({ t: 'modules', list });
  }

  private sendToRenderer(channel: string, payload: unknown): void {
    const win = this.deps.getMainWindow();
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.send(channel, payload);
  }

  // ---------------------------------------------------------------------------
  // Theme
  // ---------------------------------------------------------------------------

  /** Changes when the theme id changes, or when the active custom theme's colors are edited. */
  private themeKey(settings: Readonly<AppSettings>): string {
    setCustomThemes(settings.customThemes);
    const id = String(settings.theme || '');
    if (!id.startsWith('custom-')) return id;
    const p = getTerminalTheme(settings.theme);
    return `${id}|${p.name}|${JSON.stringify(p.ui)}`;
  }

  currentTheme(): ViceThemeInfo {
    const settings = this.deps.getSettings();
    setCustomThemes(settings.customThemes);
    const preset = getTerminalTheme(settings.theme);
    const ui = preset.ui;
    return {
      id: preset.id,
      name: preset.name,
      isLight: ui.isLight,
      dark: !ui.isLight,
      colors: {
        bg: ui.bgRoot,
        panel: ui.bgPanel,
        elevated: ui.bgElevated,
        hover: ui.bgHover,
        text: ui.textPrimary,
        textSecondary: ui.textSecondary,
        textMuted: ui.textMuted,
        border: ui.borderDefault,
        borderStrong: ui.borderStrong,
        accent: ui.accentPrimary,
        accentSoft: ui.accentPrimarySoft,
        danger: ui.accentDanger,
        success: ui.accentShell,
      },
    };
  }

  /** Call after settings change: pushes theme updates to module backends and tabs. */
  onSettingsChanged(settings: AppSettings): void {
    const key = this.themeKey(settings);
    if (key === this.lastThemeId) return;
    this.lastThemeId = key;
    const theme = this.currentTheme();
    for (const rt of this.runtimes.values()) rt.notify({ t: 'theme', theme });
    for (const set of this.guests.values()) {
      for (const wc of set) if (!wc.isDestroyed()) wc.send('vice-module:theme', theme);
    }
    for (const set of this.remoteViewers.values()) {
      for (const sink of set.values()) {
        try {
          sink({ t: 'theme', theme });
        } catch {
          /* phone gone */
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Runtime
  // ---------------------------------------------------------------------------

  private runtimeFor(id: string): ModuleRuntime {
    let rt = this.runtimes.get(id);
    if (rt) return rt;
    rt = new ModuleRuntime({
      id,
      prepare: () => this.prepareLaunch(id),
      onRequest: (method, params) => this.onHostRequest(id, method, params),
      onUiSend: (channel, args, target) => this.uiSend(id, channel, args, target),
      onLog: (line, stream) => this.onBackendLog(id, line, stream),
      onStateChange: () => {
        // A stopped/crashed backend can't handle its shortcuts any more
        if (!rt?.running) this.releaseShortcuts(id);
        // ...and its activity cards can't react to clicks any more.
        if (rt && (rt.state === 'stopped' || rt.state === 'crashed')) this.activity.clearModule(id);
        this.emitChanged();
      },
    });
    this.runtimes.set(id, rt);
    return rt;
  }

  private prepareLaunch(id: string): { launch: RuntimeLaunch | null; error?: string } {
    if (this.quitting) return { launch: null, error: 'Vice is quitting.' };
    const entry = this.store.get(id);
    if (!entry) return { launch: null, error: 'Module is not installed.' };
    if (!entry.enabled && !this.uninstalling.has(id)) return { launch: null, error: 'Module is disabled.' };
    const { manifest, error } = this.tryManifest(entry);
    if (!manifest) return { launch: null, error };
    const dir = this.dirOf(entry);
    if (!manifest.backend) return { launch: null, error: 'Module has no backend.' };
    if (!this.uninstalling.has(id)) {
      const unmet = this.unmetRequires(manifest);
      if (unmet.length) {
        return { launch: null, error: `Required module${unmet.length > 1 ? 's' : ''} unavailable: ${unmet.map(describeUnmet).join(', ')}.` };
      }
    }
    const backendPath = resolveInsideModule(dir, manifest.backend);
    if (!backendPath) return { launch: null, error: 'Invalid backend path.' };
    if (!fs.existsSync(this.deps.hostScriptPath)) {
      return { launch: null, error: `Module host missing: ${this.deps.hostScriptPath}` };
    }
    const dataDir = this.dataDirOf(id);
    fs.mkdirSync(dataDir, { recursive: true });

    const env: Record<string, string> = {};
    for (const key of ENV_WHITELIST) {
      const v = process.env[key];
      if (typeof v === 'string') env[key] = v;
    }
    env.VICE_MODULE_ID = id;
    env.VICE_MODULE_DIR = dir;
    env.VICE_MODULE_DATA_DIR = dataDir;

    const userPaths: Record<string, string> = {};
    for (const name of ['home', 'desktop', 'documents', 'downloads', 'music', 'pictures', 'videos'] as const) {
      try {
        userPaths[name] = app.getPath(name);
      } catch {
        /* not available */
      }
    }
    const init: HostInitPayload = {
      moduleId: id,
      moduleDir: dir,
      dataDir,
      backendPath,
      manifest: {
        id,
        name: manifest.name,
        version: manifest.version,
        permissions: manifest.permissions || [],
      },
      theme: this.currentTheme(),
      locale: app.getLocale(),
      viceVersion: app.getVersion(),
      userPaths,
      uiUrl: manifest.ui ? `${MODULE_SCHEME}://${id}/${manifest.ui.entry}` : '',
      guests: [
        ...Array.from(this.guests.get(id) || [])
          .filter((wc) => !wc.isDestroyed())
          .map((wc) => ({ guestId: wc.id, url: wc.getURL(), loaded: !wc.isLoading() })),
        // Phone viewers already showing the page.
        ...(manifest.mobile && manifest.ui
          ? Array.from(this.remoteViewers.get(id)?.keys() || []).map((guestId) => ({
              guestId,
              url: this.remoteUrl(id, manifest),
              loaded: true,
            }))
          : []),
      ],
      modules: this.hostModuleList(),
      viceExecutable: process.execPath,
      secretKey: moduleSecretKey(id),
    };
    return { launch: { hostPath: this.deps.hostScriptPath, cwd: dir, env, init } };
  }

  private onBackendLog(id: string, line: string, stream: 'stdout' | 'stderr'): void {
    if (this.deps.devMode) {
      (stream === 'stderr' ? console.warn : console.log)(`[module ${id}] ${line}`);
    }
    const set = this.guests.get(id);
    if (!set) return;
    for (const wc of set) if (!wc.isDestroyed()) wc.send('vice-module:log', { stream, line });
  }

  private uiSend(id: string, channel: string, args: unknown[], target?: number): void {
    const viewers = this.remoteViewers.get(id);
    if (viewers) {
      for (const [viewerId, sink] of viewers) {
        if (typeof target === 'number' && viewerId !== target) continue;
        try {
          sink({ t: 'event', channel, args });
        } catch (err) {
          console.warn(`[modules] ${id}: could not deliver '${channel}' to the phone: ${errMessage(err)}`);
        }
      }
    }
    const set = this.guests.get(id);
    if (!set) return;
    for (const wc of set) {
      if (wc.isDestroyed()) continue;
      if (typeof target === 'number' && wc.id !== target) continue;
      try {
        wc.send('vice-module:event', channel, args);
      } catch (err) {
        console.warn(`[modules] ${id}: could not deliver '${channel}' to the UI: ${errMessage(err)}`);
      }
    }
  }

  private hasPermission(id: string, perm: ViceModulePermission): boolean {
    const entry = this.store.get(id);
    if (!entry) return false;
    const manifest = this.tryManifest(entry).manifest;
    return Boolean(manifest?.permissions?.includes(perm));
  }

  private requestOpen(id: string, auto: boolean): void {
    if (auto) {
      const hasTab = (this.guests.get(id)?.size ?? 0) > 0;
      const recentlyOpened = Date.now() - (this.viewRequestedAt.get(id) ?? 0) < AUTO_OPEN_SUPPRESS_MS;
      if (hasTab || recentlyOpened) return;
    }
    const win = this.deps.getMainWindow();
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      if (!win.isVisible()) win.show();
      win.focus();
    }
    this.sendToRenderer('modules:openRequest', { id });
  }

  private isPathAllowedForModule(id: string, p: string): boolean {
    const entry = this.store.get(id);
    if (!entry) return false;
    if (isInsideDir(p, this.dirOf(entry)) || isInsideDir(p, this.dataDirOf(id))) return true;
    for (const picked of this.pickedPaths.get(id) || []) if (isInsideDir(p, picked)) return true;
    return false;
  }

  private rememberPicked(id: string, paths: string[]): void {
    let set = this.pickedPaths.get(id);
    if (!set) {
      set = new Set();
      this.pickedPaths.set(id, set);
    }
    for (const p of paths) if (p && path.isAbsolute(p) && !isUncOrDevicePath(p)) set.add(path.resolve(p));
  }

  private moduleName(id: string): string {
    const entry = this.store.get(id);
    return (entry && this.tryManifest(entry).manifest?.name) || id;
  }

  private async showBox(opts: Electron.MessageBoxOptions): Promise<Electron.MessageBoxReturnValue> {
    const win = this.deps.getMainWindow();
    return win && !win.isDestroyed() ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts);
  }

  private async onHostRequest(id: string, method: HostRequestMethod, params: Record<string, unknown>): Promise<unknown> {
    const str = (v: unknown, max = 2000) => (typeof v === 'string' ? v.slice(0, max) : '');
    switch (method) {
      case 'ui.open':
        if (!this.get(id).manifest.ui) throw new Error('This module has no UI (add "ui" to vice-module.json).');
        this.requestOpen(id, params.auto === true);
        return null;
      case 'ui.close':
        // BrowserWindow stub .close(): the renderer may close the tab (optional onCloseRequest).
        this.sendToRenderer('modules:closeRequest', { id });
        return null;
      case 'ui.reload':
        for (const wc of this.guests.get(id) || []) if (!wc.isDestroyed()) wc.reloadIgnoringCache();
        this.signalRemoteViewers(id, 'reload');
        return null;
      case 'notify': {
        if (!this.hasPermission(id, 'notifications')) {
          throw new Error('Notifications need the "notifications" permission in vice-module.json.');
        }
        const title = str(params.title, 200) || this.moduleName(id);
        const body = str(params.body, 2000);
        if (params.webhook === true) this.sendModuleWebhook(id, title, body);
        if (!Notification.isSupported()) return null;
        const nid = this.nextNotificationId++;
        const n = new Notification({ title, body, silent: params.silent === true });
        this.notifications.set(nid, n);
        const forget = () => this.notifications.delete(nid);
        n.on('click', () => {
          forget();
          this.runtimes.get(id)?.notify({ t: 'notification-click', nid: Number(params.nid) || 0 });
          if (this.get(id).manifest.ui) this.requestOpen(id, false);
        });
        n.on('close', forget);
        n.show();
        setTimeout(forget, 10 * 60_000);
        return null;
      }
      case 'shell.openExternal': {
        const url = str(params.url).trim();
        if (!/^(https?:\/\/|mailto:)/i.test(url)) throw new Error('Only http(s) and mailto: links can be opened.');
        await shell.openExternal(url);
        return null;
      }
      case 'shell.openPath':
      case 'shell.showItemInFolder': {
        const p = str(params.path, 2000);
        if (!p || !path.isAbsolute(p) || isUncOrDevicePath(p)) throw new Error('An absolute local path is required.');
        // The backend already runs with the user's rights, so any existing local (non-UNC) path
        // may be opened; folders open in Explorer and executables/scripts need a confirmation
        // unless they live inside the module's own folders or were picked by the user.
        const resolved = path.resolve(p);
        if (!fs.existsSync(resolved)) return method === 'shell.openPath' ? `Path not found: ${resolved}` : null;
        try {
          if (isUncOrDevicePath(fs.realpathSync.native(resolved))) throw new Error('Network (UNC) paths cannot be opened.');
        } catch (err) {
          throw new Error(errMessage(err));
        }
        if (method === 'shell.showItemInFolder') {
          shell.showItemInFolder(resolved);
          return null;
        }
        if (
          opensAsProgram(resolved) &&
          !this.isPathAllowedForModule(id, resolved)
        ) {
          const choice = await this.showBox({
            type: 'warning',
            title: 'Run file?',
            message: `The module "${this.moduleName(id)}" wants to run "${path.basename(resolved)}".`,
            detail: `${resolved}\n\nOnly run files you trust.`,
            buttons: ['Run', 'Cancel'],
            defaultId: 1,
            cancelId: 1,
            noLink: true,
          });
          if (choice.response !== 0) return 'Cancelled by the user.';
        }
        return shell.openPath(resolved);
      }
      case 'dialog.open':
      case 'dialog.save': {
        const o = (params.options || {}) as Record<string, unknown>;
        const filters = Array.isArray(o.filters)
          ? (o.filters as Array<Record<string, unknown>>)
              .filter((f) => f && typeof f.name === 'string' && Array.isArray(f.extensions))
              .slice(0, 20)
              .map((f) => ({
                name: str(f.name, 100),
                extensions: (f.extensions as unknown[]).filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 20)).slice(0, 50),
              }))
          : undefined;
        const defaultPath = str(o.defaultPath, 2000);
        const base = {
          title: str(o.title, 200) || this.moduleName(id),
          buttonLabel: str(o.buttonLabel, 60) || undefined,
          message: str(o.message, 500) || undefined,
          defaultPath: defaultPath && !isUncOrDevicePath(defaultPath) ? defaultPath : undefined,
          filters,
        };
        const win = this.deps.getMainWindow();
        if (method === 'dialog.open') {
          const allowedProps = ['openFile', 'openDirectory', 'multiSelections', 'showHiddenFiles', 'createDirectory', 'promptToCreate', 'dontAddToRecent'];
          const properties = (Array.isArray(o.properties) ? o.properties : ['openFile']).filter(
            (p): p is 'openFile' => typeof p === 'string' && allowedProps.includes(p)
          );
          const opts: Electron.OpenDialogOptions = { ...base, properties };
          const res = win && !win.isDestroyed() ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
          if (!res.canceled) this.rememberPicked(id, res.filePaths);
          return { canceled: res.canceled, filePaths: res.filePaths };
        }
        const opts: Electron.SaveDialogOptions = { ...base, nameFieldLabel: str(o.nameFieldLabel, 60) || undefined };
        const res = win && !win.isDestroyed() ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
        if (!res.canceled && res.filePath) this.rememberPicked(id, [res.filePath]);
        return { canceled: res.canceled, filePath: res.filePath };
      }
      case 'dialog.message':
      case 'dialog.error': {
        const o = (params.options || {}) as Record<string, unknown>;
        const types = ['none', 'info', 'error', 'question', 'warning'];
        const buttons = Array.isArray(o.buttons)
          ? (o.buttons as unknown[]).filter((b): b is string => typeof b === 'string').slice(0, 8).map((b) => b.slice(0, 60))
          : undefined;
        const opts: Electron.MessageBoxOptions = {
          type: method === 'dialog.error' ? 'error' : types.includes(String(o.type)) ? (o.type as 'info') : 'none',
          title: str(o.title, 200) || this.moduleName(id),
          message: str(o.message, 4000) || ' ',
          detail: str(o.detail, 8000) || undefined,
          buttons: buttons && buttons.length ? buttons : undefined,
          defaultId: typeof o.defaultId === 'number' ? o.defaultId : undefined,
          cancelId: typeof o.cancelId === 'number' ? o.cancelId : undefined,
          checkboxLabel: str(o.checkboxLabel, 200) || undefined,
          checkboxChecked: o.checkboxChecked === true,
          noLink: true,
        };
        const res = await this.showBox(opts);
        return { response: res.response, checkboxChecked: res.checkboxChecked };
      }
      case 'shell.beep':
        shell.beep();
        return null;
      case 'clipboard.writeText':
        clipboard.writeText(str(params.text, 10 * 1024 * 1024));
        return null;
      case 'terminal.open': {
        if (!this.hasPermission(id, 'terminal')) {
          throw new Error('vice.terminal.open needs the "terminal" permission in vice-module.json.');
        }
        const tool = str(params.tool, 20) as ModuleTerminalTool;
        if (!TERMINAL_TOOLS.includes(tool)) throw new Error(`tool must be one of: ${TERMINAL_TOOLS.join(', ')}`);
        const cwdRaw = str(params.cwd, 2000);
        if (!cwdRaw || !path.isAbsolute(cwdRaw) || isUncOrDevicePath(cwdRaw)) {
          throw new Error('cwd must be an absolute local folder path.');
        }
        const cwd = path.resolve(cwdRaw);
        let isDir = false;
        try {
          isDir = fs.statSync(cwd).isDirectory();
        } catch {
          /* missing */
        }
        if (!isDir) throw new Error(`Folder not found: ${cwd}`);
        this.deps.openTerminal(cwd, tool);
        return null;
      }
      case 'terminal.run': {
        if (!this.hasPermission(id, 'terminal')) {
          throw new Error('vice.terminal.run needs the "terminal" permission in vice-module.json.');
        }
        const command = str(params.command, 2000).trim();
        const isAbs = path.isAbsolute(command);
        if (!command || /[\r\n\0]/.test(command)) throw new Error('command is required.');
        if (isAbs) {
          if (isUncOrDevicePath(command)) throw new Error('command must be a local path.');
          let isFile = false;
          try {
            isFile = fs.statSync(command).isFile();
          } catch {
            /* missing */
          }
          if (!isFile) throw new Error(`Program not found: ${command}`);
        } else if (!/^[\w.-]+$/.test(command)) {
          throw new Error('command must be an absolute path or a bare program name (e.g. "git").');
        }
        const rawArgs = Array.isArray(params.args) ? params.args : [];
        if (rawArgs.length > 64) throw new Error('Too many arguments.');
        const args = rawArgs.map((a) => String(a ?? ''));
        if (args.some((a) => a.length > 2000 || /[\r\n\0]/.test(a))) {
          throw new Error('Arguments must be single-line strings.');
        }
        const cwdRaw = str(params.cwd, 2000);
        let cwd = cwdRaw && path.isAbsolute(cwdRaw) && !isUncOrDevicePath(cwdRaw) ? path.resolve(cwdRaw) : '';
        if (!cwd) cwd = isAbs ? path.dirname(command) : app.getPath('home');
        let isDir = false;
        try {
          isDir = fs.statSync(cwd).isDirectory();
        } catch {
          /* missing */
        }
        if (!isDir) throw new Error(`Folder not found: ${cwd}`);
        const title = str(params.title, 80).trim() || `${this.moduleName(id)}: ${path.basename(command)}`;
        this.deps.openTerminal(cwd, 'shell', { run: { command, args }, title });
        return null;
      }
      case 'shortcut.register': {
        const accel = str(params.accelerator, 100).trim();
        if (!accel) throw new Error('Missing accelerator.');
        for (const [owner, set] of this.shortcuts) {
          if (owner !== id && Array.from(set).some((a) => a.toLowerCase() === accel.toLowerCase())) {
            throw new Error(`"${accel}" is already used by another module.`);
          }
        }
        if (this.shortcuts.get(id)?.has(accel)) return true;
        if (globalShortcut.isRegistered(accel)) throw new Error(`"${accel}" is already used by Vice.`);
        let ok = false;
        try {
          ok = globalShortcut.register(accel, () => {
            this.runtimes.get(id)?.notify({ t: 'shortcut', accelerator: accel });
          });
        } catch (err) {
          throw new Error(`Invalid accelerator "${accel}": ${(err as Error).message}`);
        }
        if (!ok) throw new Error(`"${accel}" is taken by another application.`);
        if (!this.shortcuts.has(id)) this.shortcuts.set(id, new Set());
        this.shortcuts.get(id)!.add(accel);
        return true;
      }
      case 'shortcut.unregister': {
        if (params.all === true) this.releaseShortcuts(id);
        else this.releaseShortcuts(id, str(params.accelerator, 100).trim());
        return null;
      }
      case 'modules.call':
        return this.callModuleExport(id, params);
      case 'modules.open': {
        const target = str(params.id, 100);
        const entry = isValidModuleId(target) ? this.store.get(target) : undefined;
        const manifest = entry?.enabled ? this.tryManifest(entry).manifest : undefined;
        if (!entry || !entry.enabled || !manifest) {
          throw new ModuleCallError(`Module "${target}" is not installed or disabled.`, 'MODULE_UNAVAILABLE');
        }
        if (!manifest.ui) throw new ModuleCallError(`Module "${target}" has no UI.`, 'NO_UI');
        this.requestOpen(target, false);
        return null;
      }
      case 'sessions.get': {
        const s = this.liveSession(str(params.id, 200));
        if (!s) return null;
        const info: HostSessionInfo = { id: s.id, title: s.title, tool: s.tool, cwd: s.cwd, status: s.status };
        return info;
      }
      case 'sessions.focus': {
        const sid = str(params.id, 200);
        if (!this.liveSession(sid)) throw new Error(`Unknown Vice session: ${sid}`);
        this.sendWorkspaceRequest({ kind: 'session', id: sid });
        return null;
      }
      case 'sessions.sendPrompt': {
        if (!this.hasPermission(id, 'terminal')) {
          throw new Error('vice.sessions.sendPrompt needs the "terminal" permission in vice-module.json.');
        }
        const sid = str(params.id, 200);
        const s = this.liveSession(sid);
        if (!s) throw new Error(`Unknown Vice session: ${sid}`);
        if (s.status === 'exited') throw new Error('That session has ended.');
        if (s.tool === 'shell') throw new Error('Prompts can only be sent to agent sessions (claude, codex, agy).');
        const text = str(params.text, 20_000).replace(/\r\n?/g, '\n').replace(/\0/g, '').trim();
        if (!text) throw new Error('text is required.');
        // Same as Vice's own handoff / broadcast: paste (bracketed when multi-line), then Enter.
        const multi = text.includes('\n');
        this.deps.writeSession(sid, multi ? `\x1b[200~${text}\x1b[201~` : text);
        if (params.submit !== false) {
          setTimeout(() => {
            try {
              this.deps.writeSession(sid, '\r');
            } catch {
              /* session gone */
            }
          }, multi ? 120 : 60);
        }
        return null;
      }
      case 'workspace.openPreview': {
        const file = this.resolveWorkspacePath(str(params.path, 4000), 'file');
        const line = typeof params.line === 'number' && Number.isInteger(params.line) && params.line > 0 ? params.line : undefined;
        pathPolicy.addRoot(file);
        // next to a terminal (the agent that asked), when it is still open
        const near = typeof params.sessionId === 'string' ? this.liveSession(str(params.sessionId, 200)) : null;
        this.sendWorkspaceRequest({
          kind: 'preview',
          path: file,
          ...(line ? { line } : {}),
          ...(near ? { sessionId: near.id } : {}),
        });
        return null;
      }
      case 'workspace.openBeside': {
        const sid = str(params.sessionId, 200);
        const s = this.liveSession(sid);
        if (!s) throw new Error(`Unknown Vice session: ${sid}`);
        if (!this.tryManifest(this.store.get(id)!).manifest?.ui) throw new Error('vice.workspace.openBeside needs a module with a "ui".');
        this.sendWorkspaceRequest({ kind: 'companion', moduleId: id, sessionId: s.id, cwd: s.cwd || '' });
        return null;
      }
      case 'workspace.openDiff': {
        const folder = this.resolveWorkspacePath(str(params.folder, 4000), 'folder');
        // Must be inside a git work tree (subfolders of a repo are fine): no empty diff tabs.
        const git = await getGitStatus(folder, true);
        if (!git.isRepo) {
          if (!resolveGitExecutable()) throw new Error('Git executable not found. Install it from https://git-scm.com.');
          throw new Error(`Not a git repository: ${folder}`);
        }
        pathPolicy.addRoot(folder);
        this.sendWorkspaceRequest({ kind: 'diff', folder });
        return null;
      }
      case 'agents.claudeConfigDirs': {
        if (!this.hasPermission(id, 'filesystem')) {
          throw new Error('vice.agents.claudeConfigDirs needs the "filesystem" permission in vice-module.json.');
        }
        return this.claudeConfigDirs();
      }
      case 'agents.claudeSdk': {
        // Hands the module an API key (in the env it is to spawn with): only a module that may
        // already run any program as the user ("shell") gets it, and only for a profile the
        // user turned "Run through Agent SDK" on for.
        if (!this.hasPermission(id, 'shell')) {
          throw new Error('vice.agents.claudeSdk needs the "shell" permission in vice-module.json.');
        }
        const settings = this.deps.getSettings();
        const wanted = str(params.profileId, 200);
        const sdkProfiles = (settings.profiles || []).filter((p) => p.apiKey && p.useAgentSdk);
        const profile = wanted
          ? sdkProfiles.find((p) => p.id === wanted)
          : sdkProfiles.find((p) => p.id === settings.activeProfileId) || sdkProfiles[0];
        if (!profile) {
          throw new Error(
            wanted
              ? `Profile ${wanted} is not an Agent SDK profile.`
              : 'No Agent SDK profile: in Vice > Accounts, give a profile an API key and turn on "Run through Agent SDK".'
          );
        }
        return {
          ...viceAgentPrintLaunch(profile, settings.claudeCommand),
          profile: { id: profile.id, name: profile.name },
        };
      }
      case 'activity.show':
        return this.activity.show(id, params.card);
      case 'activity.update':
        this.activity.update(id, params.id, params.patch);
        return null;
      case 'activity.close':
        this.activity.close(id, params.id);
        return null;
      case 'app.quit':
        setTimeout(() => this.runtimes.get(id)?.stop().catch(() => {}), 0);
        return null;
      case 'app.relaunch':
        setTimeout(() => this.runtimes.get(id)?.restart().catch(() => {}), 0);
        return null;
      default:
        throw new Error(`Unknown request: ${String(method)}`);
    }
  }

  /** vice.notify(..., { webhook: true }): best effort, never fails the notify call. */
  private sendModuleWebhook(id: string, title: string, body: string): void {
    const url = String(this.deps.getSettings().webhookUrl || '').trim();
    if (!url) return;
    sendWebhookNotification(url, { kind: 'done', title, body })
      .then((res) => {
        if (!res.ok) console.warn(`[modules] ${id}: webhook notification failed: ${res.error || 'unknown error'}`);
      })
      .catch((err) => console.warn(`[modules] ${id}: webhook notification failed: ${errMessage(err)}`));
  }

  /** vice.modules.call(target, name, args, { timeoutMs }) from module `from`. */
  private async callModuleExport(from: string, params: Record<string, unknown>): Promise<unknown> {
    const target = typeof params.id === 'string' ? params.id : '';
    const name = typeof params.name === 'string' ? params.name : '';
    const args = Array.isArray(params.args) ? params.args : [];
    const rawTimeout = typeof params.timeoutMs === 'number' && Number.isFinite(params.timeoutMs) ? params.timeoutMs : CALL_TIMEOUT_DEFAULT_MS;
    const timeoutMs = Math.min(CALL_TIMEOUT_MAX_MS, Math.max(1, Math.floor(rawTimeout)));
    if (!name || name.length > 128) throw new Error('vice.modules.call: name must be a non-empty string (max 128 chars).');
    const unavailable = (why: string) => new ModuleCallError(`Module "${target}" is not available: ${why}`, 'MODULE_UNAVAILABLE');
    if (!isValidModuleId(target)) throw unavailable('invalid module id.');
    const entry = this.store.get(target);
    if (!entry) throw unavailable('it is not installed.');
    if (!entry.enabled) throw unavailable('it is disabled.');
    if (this.busy.has(target) || this.uninstalling.has(target)) throw unavailable('it is being installed, updated or removed.');
    const { manifest, error } = this.tryManifest(entry);
    if (!manifest) throw unavailable(error || 'invalid vice-module.json.');
    if (!manifest.backend) throw new ModuleCallError(`Module "${target}" has no backend, so it has no export "${name}".`, 'NO_EXPORT');
    const deadline = Date.now() + timeoutMs;
    const took = timeoutMs < 1000 ? `${timeoutMs} ms` : `${Math.round(timeoutMs / 100) / 10} s`;
    const timeoutErr = () => new ModuleCallError(`${target}.${name}() timed out after ${took}.`, 'TIMEOUT');
    const rt = this.runtimeFor(target);
    try {
      await withTimeout(this.startBackend(target), deadline - Date.now(), timeoutErr);
    } catch (err) {
      if (err instanceof ModuleCallError) throw err;
      throw unavailable(`its backend could not start (${errMessage(err)}).`);
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw timeoutErr();
    try {
      return await rt.callExport(name, args, from, remaining);
    } catch (err) {
      // The runtime only knows the remaining time; report the caller's full timeout.
      if (err instanceof ModuleCallError && err.code === 'TIMEOUT') throw timeoutErr();
      throw err;
    }
  }

  /** Absolute, local (non-UNC), existing, non-secret file / folder for vice.workspace.*. */
  private resolveWorkspacePath(raw: string, kind: 'file' | 'folder'): string {
    if (!raw || !path.isAbsolute(raw) || isUncOrDevicePath(raw)) {
      throw new Error(`An absolute local ${kind} path is required.`);
    }
    const resolved = pathPolicy.resolveLocal(raw);
    if (!resolved) throw new Error(`Access denied: ${raw}`);
    let st: fs.Stats;
    try {
      st = fs.statSync(resolved);
    } catch {
      throw new Error(`${kind === 'file' ? 'File' : 'Folder'} not found: ${resolved}`);
    }
    if (kind === 'file' && !st.isFile()) throw new Error(`Not a file: ${resolved}`);
    if (kind === 'folder' && !st.isDirectory()) throw new Error(`Not a folder: ${resolved}`);
    return resolved;
  }

  private liveSession(sessionId: string): TerminalSession | undefined {
    if (!sessionId) return undefined;
    try {
      return this.deps.getSessions().find((s) => s.id === sessionId);
    } catch {
      return undefined;
    }
  }

  private sendWorkspaceRequest(req: ModuleWorkspaceRequest): void {
    const win = this.deps.getMainWindow();
    if (!win || win.isDestroyed()) throw new Error('The Vice window is not open.');
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
    this.sendToRenderer('modules:workspaceRequest', req);
  }

  /** '' = default Claude profile (CLAUDE_CONFIG_DIR unset), then every extra profile's config dir. */
  private claudeConfigDirs(): string[] {
    const out = [''];
    const seen = new Set<string>([pathKey(getDefaultClaudeDir())]);
    for (const profile of this.deps.getSettings().profiles || []) {
      if (profile.isDefault || !profile.configDir || !path.isAbsolute(profile.configDir)) continue;
      if (isUncOrDevicePath(profile.configDir)) continue;
      const dir = normalizeWinPath(profile.configDir);
      const key = pathKey(dir);
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        if (!fs.statSync(dir).isDirectory()) continue;
      } catch {
        continue;
      }
      out.push(dir);
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Webview (module tab) hardening + guest IPC
  // ---------------------------------------------------------------------------

  /** Main window 'will-attach-webview': allow ONLY enabled module UIs in their own partition. */
  handleWillAttachWebview(
    event: Electron.Event,
    webPreferences: Electron.WebPreferences,
    params: Record<string, string>
  ): void {
    const deny = (why: string) => {
      event.preventDefault();
      console.warn(`[modules] blocked <webview>: ${why}`);
    };
    const src = String(params?.src || '');
    let url: URL;
    try {
      url = new URL(src);
    } catch {
      deny(`invalid src "${src.slice(0, 200)}"`);
      return;
    }
    if (url.protocol !== `${MODULE_SCHEME}:`) {
      deny(`src must be ${MODULE_SCHEME}:// (got ${url.protocol})`);
      return;
    }
    const id = url.host;
    const entry = isValidModuleId(id) ? this.store.get(id) : undefined;
    if (!entry || !entry.enabled) {
      deny(`module "${id}" is not installed or disabled`);
      return;
    }
    if (!src.startsWith(`${MODULE_SCHEME}://${id}/`)) {
      deny('src must be vice-module://<id>/...');
      return;
    }
    const manifest = this.tryManifest(entry).manifest;
    if (!manifest?.ui) {
      deny(`module "${id}" has no UI`);
      return;
    }
    const partition = String(params.partition ?? (webPreferences as { partition?: string }).partition ?? '');
    if (partition !== modulePartition(id)) {
      deny(`partition must be ${modulePartition(id)} (got "${partition}")`);
      return;
    }
    this.ensureSession(id);
    const wp = webPreferences as Electron.WebPreferences & Record<string, unknown>;
    delete wp.preloadURL;
    delete wp.enableBlinkFeatures;
    delete wp.additionalArguments;
    wp.preload = this.deps.preloadScriptPath;
    wp.nodeIntegration = false;
    wp.nodeIntegrationInSubFrames = false;
    wp.nodeIntegrationInWorker = false;
    wp.contextIsolation = true;
    wp.sandbox = true;
    wp.webSecurity = true;
    wp.allowRunningInsecureContent = false;
    wp.webviewTag = false;
    wp.experimentalFeatures = false;
    wp.navigateOnDragDrop = false;
    wp.partition = modulePartition(id);
    delete params.allowpopups;
    delete params.disablewebsecurity;
    delete params.preload;
  }

  /** Main window 'did-attach-webview': bind the guest to its module. */
  handleDidAttachWebview(guest: WebContents): void {
    const id = moduleIdForSession(guest.session);
    if (!id || !this.store.get(id)?.enabled) {
      console.warn('[modules] closing unexpected <webview> guest');
      try {
        guest.close();
      } catch {
        /* ignore */
      }
      return;
    }
    let set = this.guests.get(id);
    if (!set) {
      set = new Set();
      this.guests.set(id, set);
    }
    set.add(guest);
    const guestId = guest.id;
    const prefix = `${MODULE_SCHEME}://${id}/`;
    const openExternalIfWeb = (url: string) => {
      if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
    };
    guest.setWindowOpenHandler(({ url }) => {
      openExternalIfWeb(url);
      return { action: 'deny' };
    });
    guest.on('will-navigate', (e, url) => {
      if (!url.startsWith(prefix)) {
        e.preventDefault();
        openExternalIfWeb(url);
      }
    });
    guest.on('will-redirect', (e, url) => {
      if (!url.startsWith(prefix)) e.preventDefault();
    });
    guest.on('will-attach-webview', (e) => e.preventDefault());
    guest.on('did-finish-load', () => {
      // Replay recent backend output so it shows up in this tab's DevTools console.
      const rt = this.runtimes.get(id);
      if (rt) {
        for (const l of rt.logs.slice(-100)) guest.send('vice-module:log', { stream: l.stream, line: l.line, replay: true });
      }
      rt?.notify({ t: 'ui-loaded', guestId, url: guest.getURL() });
    });
    guest.once('destroyed', () => {
      this.guests.get(id)?.delete(guest);
      this.runtimes.get(id)?.notify({ t: 'ui-detached', guestId });
    });
    const rt = this.runtimeFor(id);
    rt.notify({ t: 'ui-attached', guestId, url: guest.getURL() });
    const manifest = this.tryManifest(this.store.get(id)!).manifest;
    if (manifest?.backend && !rt.running) this.startBackend(id).catch(() => {});
  }

  private ensureSession(id: string): void {
    ensureModuleSession(id, {
      getServeDir: (mid) => {
        const entry = this.store.get(mid);
        if (!entry || !entry.enabled) return null;
        const manifest = this.tryManifest(entry).manifest;
        return manifest?.ui ? this.dirOf(entry) : null;
      },
      allowPermission: (mid, perm) => perm === 'notifications' && this.hasPermission(mid, 'notifications'),
    });
  }

  /** Module id of an IPC sender, only for main-frame module guests we attached. */
  private guestModule(e: IpcMainEvent | IpcMainInvokeEvent): string | null {
    const id = moduleIdForSession(e.sender.session);
    if (!id) return null;
    if (!this.guests.get(id)?.has(e.sender)) return null;
    if (e.senderFrame && e.senderFrame.parent) return null; // sub-frames never get the bridge
    if (!this.store.get(id)?.enabled) return null;
    return id;
  }

  private registerGuestIpc(): void {
    ipcMain.on('vice-module:preload-init', (e) => {
      const id = this.guestModule(e);
      if (!id) {
        e.returnValue = null;
        return;
      }
      let preload: { source: string; filename: string } | null = null;
      try {
        const entry = this.store.get(id)!;
        const manifest = this.tryManifest(entry).manifest;
        if (manifest?.ui?.preload) {
          const file = resolveInsideModule(this.dirOf(entry), manifest.ui.preload);
          if (file) {
            preload = {
              source: fs.readFileSync(file, 'utf8'),
              filename: `${MODULE_SCHEME}://${id}/${manifest.ui.preload.replace(/\\/g, '/')}`,
            };
          }
        }
      } catch (err) {
        console.warn(`[modules] ${id}: could not read ui.preload: ${errMessage(err)}`);
      }
      e.returnValue = { moduleId: id, theme: this.currentTheme(), preload };
    });

    ipcMain.handle('vice-module:invoke', async (e, channel: unknown, args: unknown) => {
      const id = this.guestModule(e);
      if (!id) throw new Error('Not a Vice module view.');
      if (typeof channel !== 'string' || !channel || channel.length > 256) throw new Error('Invalid channel.');
      // Handler errors are returned (not thrown) so module exceptions don't spam Vice's console;
      // modulePreload rethrows them with Electron's exact "Error invoking remote method" text.
      try {
        const manifest = this.tryManifest(this.store.get(id)!).manifest;
        if (!manifest?.backend) throw new Error(`No handler registered for '${channel}' (this module has no backend).`);
        const value = await this.runtimeFor(id).invoke(channel, Array.isArray(args) ? args : [], e.sender.id, e.senderFrame?.url || '');
        return { ok: true, value };
      } catch (err) {
        return { ok: false, error: errMessage(err) };
      }
    });

    ipcMain.on('vice-module:send', (e, channel: unknown, args: unknown) => {
      const id = this.guestModule(e);
      if (!id || typeof channel !== 'string' || !channel || channel.length > 256) return;
      const manifest = this.tryManifest(this.store.get(id)!).manifest;
      if (!manifest?.backend) return;
      this.runtimeFor(id)
        .send(channel, Array.isArray(args) ? args : [], e.sender.id, e.senderFrame?.url || '')
        .catch(() => {});
    });

    ipcMain.handle('vice-module:open-external', async (e, url: unknown) => {
      if (!this.guestModule(e)) return;
      if (typeof url === 'string' && /^(https?:\/\/|mailto:)/i.test(url.trim())) await shell.openExternal(url.trim());
    });
  }

  // ---------------------------------------------------------------------------
  // Renderer API (window.termdesk.modules)
  // ---------------------------------------------------------------------------

  private registerRendererIpc(): void {
    const fromMain = (e: IpcMainInvokeEvent) => {
      const win = this.deps.getMainWindow();
      if (!win || win.isDestroyed() || e.sender !== win.webContents) throw new Error('Not allowed.');
    };
    // Coded errors (HAS_DEPENDENTS, NEEDS_PLAN, ...) keep their code + data as a message tag: IPC
    // only transports Error.message.
    const encode = (err: unknown): unknown =>
      err instanceof ModuleOpError ? new Error(encodeModuleOpError(err.message, err.code, err.data)) : err;
    const h = (channel: string, fn: (...args: any[]) => unknown) =>
      ipcMain.handle(channel, async (e, ...args) => {
        fromMain(e);
        try {
          return await fn(...args);
        } catch (err) {
          throw encode(err);
        }
      });
    const cascadeOf = (o: unknown) => ({ cascade: Boolean(o && typeof o === 'object' && (o as { cascade?: unknown }).cascade === true) });
    h('modules:list', () => this.list());
    h('modules:registry', (force?: boolean) => this.getRegistry(Boolean(force)));
    h('modules:planInstall', (repo: unknown, ref?: unknown) => this.planInstall(repo, ref));
    h('modules:installFromGit', (repo: unknown, ref?: unknown, options?: unknown) => this.installFromGit(repo, ref, options));
    h('modules:dependents', (id: unknown) => this.dependents(String(id)));
    h('modules:addLocal', () => this.addLocal());
    h('modules:create', () => this.create());
    h('modules:uninstall', (id: unknown, options?: unknown) => this.uninstall(String(id), cascadeOf(options)));
    h('modules:setEnabled', (id: unknown, enabled: unknown, options?: unknown) =>
      this.setEnabled(String(id), Boolean(enabled), cascadeOf(options))
    );
    h('modules:setTitlebarHidden', (id: unknown, hidden: unknown) =>
      this.setTitlebarHidden(String(id), Boolean(hidden))
    );
    h('modules:checkUpdates', () => this.checkUpdates());
    h('modules:update', (id: unknown, options?: unknown) => this.update(String(id), options));
    h('modules:reload', (id: unknown) => this.reload(String(id)));
    h('modules:getViewInfo', (id: unknown) => this.getViewInfo(String(id)));
    h('modules:openFolder', (id: unknown) => this.openFolder(String(id)));
    h('modules:activityList', () => this.activity.list());
    h('modules:activityAction', (cardKey: unknown, payload: unknown) => {
      this.activity.action(cardKey, payload);
    });
    h('modules:launch', (id: unknown, ctx: unknown) => this.launch(String(id), ctx));
  }

  /** The user opened a module from a launcher (the sidebar's New menu) for a folder: start its
   *  backend and tell it (vice.on('launch', { cwd })). Only a local, absolute folder is passed. */
  async launch(id: string, ctxRaw: unknown): Promise<void> {
    const entry = this.store.get(id);
    if (!entry || !entry.enabled) return;
    const manifest = this.tryManifest(entry).manifest;
    if (!manifest?.backend) return;
    const raw = ctxRaw && typeof ctxRaw === 'object' ? (ctxRaw as Record<string, unknown>) : {};
    const c = typeof raw.cwd === 'string' ? raw.cwd : '';
    const cwd = c && path.isAbsolute(c) && !c.startsWith('\\\\') && !c.startsWith('//') ? c : '';
    const sessionId = typeof raw.sessionId === 'string' && /^[\w:.-]{1,100}$/.test(raw.sessionId) ? raw.sessionId : '';
    await this.startBackend(id);
    this.runtimes.get(id)?.notify({ t: 'launch', cwd, sessionId });
  }

  getRegistry(force: boolean): Promise<ModuleRegistryResult> {
    return this.registry.get(force);
  }

  getViewInfo(id: string): ModuleViewInfo | null {
    const entry = this.store.get(id);
    if (!entry || !entry.enabled) return null;
    const manifest = this.tryManifest(entry).manifest;
    if (!manifest?.ui) return null;
    this.ensureSession(id);
    this.viewRequestedAt.set(id, Date.now());
    if (manifest.backend) this.startBackend(id).catch(() => {});
    return {
      id,
      title: manifest.ui.title || manifest.name,
      src: `${MODULE_SCHEME}://${id}/${manifest.ui.entry.split('/').map(encodeURIComponent).join('/')}`,
      partition: modulePartition(id),
      iconUrl: this.iconUrlFor(this.dirOf(entry), manifest),
    };
  }

  // ---------------------------------------------------------------------------
  // Phone viewers (Remote Access). Only modules with "mobile" in vice-module.json are offered.
  // A viewer is a module tab on the phone: the backend sees it as one more UI guest (negative
  // ids never clash with WebContents ids), so vice.ui.isOpen(), event.sender.send() and
  // vice.ui.send() reach it like a PC tab.
  // ---------------------------------------------------------------------------

  private mobileModule(id: string): { entry: ModuleStateEntry; manifest: ViceModuleManifest } | null {
    const entry = this.store.get(id);
    if (!entry || !entry.enabled) return null;
    const manifest = this.tryManifest(entry).manifest;
    if (!manifest?.ui || !manifest.mobile) return null;
    return { entry, manifest };
  }

  /** Enabled modules that opted in to the phone app. */
  listMobile(): MobileModuleInfo[] {
    const out: MobileModuleInfo[] = [];
    for (const e of this.store.list()) {
      const m = this.mobileModule(e.id);
      if (!m) continue;
      const { manifest } = m;
      out.push({
        id: e.id,
        name: manifest.name,
        title: manifest.ui!.title || manifest.name,
        description: manifest.description,
        entry: manifest.ui!.entry,
        readOnly: manifest.mobile!.readOnly || [],
        hasIcon: Boolean(manifest.icon && resolveInsideModule(this.dirOf(m.entry), manifest.icon)),
      });
    }
    return out;
  }

  /** Called (debounced) whenever modules change, so the phone can refresh its list. */
  onModulesChanged(cb: () => void): () => void {
    this.mobileListeners.add(cb);
    return () => this.mobileListeners.delete(cb);
  }

  /** A file of a mobile module (module-relative path), or null when not allowed / not found. */
  mobileFile(id: string, rel: string): string | null {
    const m = this.mobileModule(id);
    return m ? resolveInsideModule(this.dirOf(m.entry), rel) : null;
  }

  mobileIcon(id: string): string | null {
    const m = this.mobileModule(id);
    return m?.manifest.icon ? resolveInsideModule(this.dirOf(m.entry), m.manifest.icon) : null;
  }

  private remoteUrl(id: string, manifest: ViceModuleManifest): string {
    return `${MODULE_SCHEME}://${id}/${manifest.ui!.entry.split('/').map(encodeURIComponent).join('/')}?remote=1`;
  }

  /** Opens a phone viewer; returns its id, or null when the module is not available on the phone. */
  attachRemoteViewer(id: string, sink: RemoteViewerSink): number | null {
    const m = this.mobileModule(id);
    if (!m) return null;
    const viewerId = this.nextRemoteViewerId--;
    let set = this.remoteViewers.get(id);
    if (!set) {
      set = new Map();
      this.remoteViewers.set(id, set);
    }
    set.set(viewerId, sink);
    const rt = this.runtimeFor(id);
    rt.notify({ t: 'ui-attached', guestId: viewerId, url: this.remoteUrl(id, m.manifest) });
    if (m.manifest.backend && !rt.running) this.startBackend(id).catch(() => {});
    return viewerId;
  }

  /** The phone finished loading the viewer's page (the backend's did-finish-load). */
  remoteViewerLoaded(id: string, viewerId: number): void {
    const m = this.mobileModule(id);
    if (!m || !this.remoteViewers.get(id)?.has(viewerId)) return;
    this.runtimes.get(id)?.notify({ t: 'ui-loaded', guestId: viewerId, url: this.remoteUrl(id, m.manifest) });
  }

  detachRemoteViewer(id: string, viewerId: number): void {
    const set = this.remoteViewers.get(id);
    if (!set?.delete(viewerId)) return;
    if (!set.size) this.remoteViewers.delete(id);
    this.runtimes.get(id)?.notify({ t: 'ui-detached', guestId: viewerId });
  }

  async remoteInvoke(id: string, viewerId: number, channel: string, args: unknown[]): Promise<unknown> {
    const m = this.mobileModule(id);
    if (!m || !this.remoteViewers.get(id)?.has(viewerId)) throw new Error('This module view is closed.');
    if (!m.manifest.backend) throw new Error(`No handler registered for '${channel}' (this module has no backend).`);
    return this.runtimeFor(id).invoke(channel, args, viewerId, this.remoteUrl(id, m.manifest));
  }

  remoteSend(id: string, viewerId: number, channel: string, args: unknown[]): void {
    const m = this.mobileModule(id);
    if (!m?.manifest.backend || !this.remoteViewers.get(id)?.has(viewerId)) return;
    this.runtimeFor(id).send(channel, args, viewerId, this.remoteUrl(id, m.manifest)).catch(() => {});
  }

  /** Tell a module's phone viewers to reload, or close them (module disabled / uninstalled). */
  private signalRemoteViewers(id: string, kind: 'reload' | 'closed'): void {
    const set = this.remoteViewers.get(id);
    if (!set) return;
    for (const [viewerId, sink] of Array.from(set)) {
      try {
        sink({ t: kind });
      } catch {
        /* phone gone */
      }
      if (kind === 'closed') this.detachRemoteViewer(id, viewerId);
    }
  }

  private async pickFolder(title: string, create: boolean): Promise<string | null> {
    const win = this.deps.getMainWindow();
    const opts: Electron.OpenDialogOptions = {
      title,
      properties: create ? ['openDirectory', 'createDirectory', 'promptToCreate'] : ['openDirectory'],
    };
    const res = win && !win.isDestroyed() ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled || !res.filePaths[0]) return null;
    const dir = path.resolve(res.filePaths[0]);
    if (isUncOrDevicePath(dir)) throw new Error('Network (UNC) folders are not supported for modules.');
    return dir;
  }

  async addLocal(): Promise<InstalledModule | null> {
    const dir = await this.pickFolder('Load unpacked Vice module (folder with vice-module.json)', false);
    if (!dir) return null;
    return this.addLocalDir(dir);
  }

  private addLocalDir(dir: string): InstalledModule {
    if (!path.isAbsolute(dir) || isUncOrDevicePath(dir)) throw new Error('A local absolute folder is required.');
    if (isInsideDir(dir, this.modulesRoot)) throw new Error('Pick your own development folder, not one inside Vice\'s modules folder.');
    const manifest = readManifest(dir);
    const existing = this.store.get(manifest.id);
    if (existing) {
      if (existing.source === 'local' && existing.dir && isInsideDir(dir, existing.dir) && isInsideDir(existing.dir, dir)) {
        if (!existing.enabled && this.unmetRequires(manifest).length === 0) this.store.patch(manifest.id, { enabled: true });
        this.emitChanged();
        return this.get(manifest.id);
      }
      throw new Error(
        existing.source === 'git'
          ? `A module with id "${manifest.id}" is already installed from ${existing.repo || 'git'}. Uninstall it first.`
          : `A local module with id "${manifest.id}" is already loaded from ${existing.dir}. Remove it first.`
      );
    }
    // A module whose hard dependencies are missing is added turned off (the Library shows why).
    const depsMet = this.unmetRequires(manifest).length === 0;
    this.store.set({
      id: manifest.id,
      source: 'local',
      dir,
      enabled: depsMet,
      installedAt: Date.now(),
      grantedPermissions: manifest.permissions || [],
    });
    if (depsMet && startsInBackground(manifest)) this.startBackend(manifest.id).catch(() => {});
    this.emitChanged();
    return this.get(manifest.id);
  }

  async create(): Promise<InstalledModule | null> {
    const dir = await this.pickFolder('Choose an empty folder for the new Vice module', true);
    if (!dir) return null;
    fs.mkdirSync(dir, { recursive: true });
    const entries = fs.readdirSync(dir).filter((n) => n !== 'desktop.ini' && n !== '.DS_Store');
    if (entries.includes('vice-module.json')) return this.addLocalDir(dir);
    if (entries.length > 0) throw new Error(`The folder is not empty: ${dir}\nPick an empty or new folder.`);
    let id = slugToModuleId(path.basename(dir));
    if (!isValidModuleId(id)) id = 'my-module';
    let n = 2;
    const base = id;
    while (this.store.get(id)) id = `${base.slice(0, 60)}-${n++}`;
    const name = path.basename(dir).trim() || id;
    const templateDir = path.join(this.deps.appRoot, 'examples', 'modules', 'hello-vice');
    const sdkTypes = path.join(this.deps.appRoot, 'sdk', 'vice-module.d.ts');
    if (!fs.existsSync(templateDir)) throw new Error(`Module template not found: ${templateDir}`);
    scaffoldModule(templateDir, sdkTypes, dir, id, name);
    return this.addLocalDir(dir);
  }

  private async confirmInstall(
    manifest: ViceModuleManifest,
    repo: string,
    ref: string | undefined,
    commit: string,
    hasDeps: boolean,
    replacing: boolean,
    depLines: string[] = []
  ): Promise<boolean> {
    if (this.devNoConfirm) return true;
    const perms = manifest.permissions?.length ? manifest.permissions.join(', ') : 'none';
    const trusted = this.registry.isTrusted(repo);
    const res = await this.showBox({
      type: 'warning',
      title: replacing ? 'Update Vice module' : 'Install Vice module',
      message: `${replacing ? 'Update' : 'Install'} "${manifest.name}" ${manifest.version}?`,
      detail:
        (trusted
          ? '✓ Trusted: this module is on the reviewed Vice module list.\n\n'
          : '⚠ Not reviewed: this module is not on the trusted Vice module list (community / Git URL).\n\n') +
        `From: ${repo}${ref ? ` (${ref})` : ''}\nCommit: ${commit.slice(0, 10)}` +
        (manifest.author ? `\nAuthor: ${manifest.author}` : '') +
        `\n\nRequested permissions: ${perms}` +
        (depLines.length ? `\n\nWill also install / turn on (required):\n${depLines.map((l) => `• ${l}`).join('\n')}` : '') +
        `\n\nModules run with your Windows user's permissions: the backend is a full Node.js process` +
        (hasDeps ? ' and npm install scripts of its dependencies will run' : '') +
        '. Only install modules from people you trust.',
      buttons: [replacing ? 'Update' : 'Install', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    return res.response === 0;
  }

  // ---------------------------------------------------------------------------
  // Dependencies ("requires" = hard, "uses" = optional add-ons)
  // ---------------------------------------------------------------------------

  /** Hard dependencies of `manifest` that are not installed + enabled + in range. */
  private unmetRequires(manifest: ViceModuleManifest | undefined): UnmetRequirement[] {
    const out: UnmetRequirement[] = [];
    for (const [depId, range] of Object.entries(manifest?.requires || {})) {
      const entry = this.store.get(depId);
      if (!entry) {
        out.push({ id: depId, name: depId, range, problem: 'missing' });
        continue;
      }
      const m = this.tryManifest(entry).manifest;
      if (!m) out.push({ id: depId, name: depId, range, problem: 'broken' });
      else if (!satisfies(m.version, range)) out.push({ id: depId, name: m.name, range, problem: 'version', installedVersion: m.version });
      else if (!entry.enabled) out.push({ id: depId, name: m.name, range, problem: 'disabled', installedVersion: m.version });
    }
    return out;
  }

  /** Installed modules that hard-require `id`: direct ones first, then indirect ones (BFS, with `via`). */
  dependents(id: string): ModuleDependent[] {
    const out: ModuleDependent[] = [];
    const seen = new Set<string>([id]);
    let frontier = [id];
    const entries = this.store.list().map((e) => ({ e, manifest: this.tryManifest(e).manifest }));
    while (frontier.length) {
      const next: string[] = [];
      for (const target of frontier) {
        for (const { e, manifest } of entries) {
          if (seen.has(e.id)) continue;
          const range = manifest?.requires?.[target];
          if (range === undefined) continue;
          seen.add(e.id);
          const dep: ModuleDependent = { id: e.id, name: manifest?.name || e.id, enabled: e.enabled, range };
          if (target !== id) dep.via = target;
          out.push(dep);
          next.push(e.id);
        }
      }
      frontier = next;
    }
    return out;
  }

  /** Start a module's backend after the backends of its (enabled) hard dependencies. */
  private async startBackend(id: string): Promise<void> {
    await this.startDepsOf(id, new Set([id]));
    await this.runtimeFor(id).start();
  }

  private async startDepsOf(id: string, seen: Set<string>): Promise<void> {
    const entry = this.store.get(id);
    const manifest = entry ? this.tryManifest(entry).manifest : undefined;
    for (const depId of Object.keys(manifest?.requires || {})) {
      if (seen.has(depId)) continue;
      seen.add(depId);
      const dep = this.store.get(depId);
      if (!dep?.enabled) continue;
      await this.startDepsOf(depId, seen);
      if (!this.tryManifest(dep).manifest?.backend) continue;
      try {
        await this.runtimeFor(depId).start();
      } catch (err) {
        console.warn(`[modules] ${id}: required module ${depId} did not start: ${errMessage(err)}`);
      }
    }
  }

  private checkRepoRef(repoRaw: unknown, refRaw: unknown): { repo: string; ref?: string } {
    const repo = typeof repoRaw === 'string' ? repoRaw.trim() : '';
    if (!isValidRepoUrl(repo, this.devLocalRepos)) {
      throw new Error('Repository must be an https:// git URL (e.g. https://github.com/user/my-module).');
    }
    const ref = typeof refRaw === 'string' && refRaw.trim() ? refRaw.trim() : undefined;
    if (ref !== undefined && !isValidGitRef(ref)) throw new Error('Invalid branch / tag / commit.');
    return { repo, ref };
  }

  /** git clone into a fresh .staging folder and validate the manifest (caller removes `staging`). */
  private async cloneStaged(repo: string, ref: string | undefined): Promise<StagedClone> {
    fs.mkdirSync(this.stagingRoot, { recursive: true });
    const staging = fs.mkdtempSync(path.join(this.stagingRoot, 'i-'));
    try {
      const cloneDir = path.join(staging, 'src');
      const commit = await fetchModuleSource(repo, ref, cloneDir);
      const manifest = readManifest(cloneDir);
      return { staging, cloneDir, commit, manifest, repo, ref };
    } catch (err) {
      this.removeStaging(staging);
      throw err;
    }
  }

  private removeStaging(staging: string): void {
    try {
      removeDirSync(staging);
    } catch (err) {
      console.warn(`[modules] could not clean staging ${staging}: ${errMessage(err)}`);
    }
  }

  /** Icon of a staged clone as a data: URL (the renderer can't load files from .staging). */
  private stagedIconDataUrl(staged: StagedClone): string | undefined {
    const file = staged.manifest.icon ? resolveInsideModule(staged.cloneDir, staged.manifest.icon) : null;
    const mime = file ? ICON_MIME[path.extname(file).toLowerCase()] : undefined;
    if (!file || !mime) return undefined;
    try {
      const st = fs.statSync(file);
      if (!st.isFile() || st.size > ICON_DATA_MAX_BYTES) return undefined;
      return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
    } catch {
      return undefined;
    }
  }

  private fillFromRegistry(row: InstallPlanRequirement | InstallPlanOptional, reg: RegistryModule): void {
    row.repo = reg.repo;
    row.ref = reg.ref;
    row.name = reg.name;
    row.version = reg.version;
    if (reg.description) row.description = reg.description;
    if (reg.author) row.author = reg.author;
    row.permissions = reg.permissions || reg.manifest?.permissions || [];
    row.trusted = reg.origin === 'listed';
    if (reg.icon && /^https:\/\//i.test(reg.icon)) row.iconUrl = reg.icon;
  }

  /**
   * Resolve `requires` of `owner` recursively (depth-first, dependencies before dependents in
   * ctx.order). Installed modules are used when their version is in range; otherwise the registry
   * (listed first, then community; matched by manifest id) provides the install / update.
   */
  private async resolveRequires(
    owner: { id: string; name: string },
    requires: Record<string, string> | undefined,
    depth: number,
    stack: string[],
    ctx: ResolveCtx
  ): Promise<void> {
    for (const [depId, range] of Object.entries(requires || {})) {
      if (stack.includes(depId)) {
        const msg = `Dependency cycle: ${[...stack, depId].join(' → ')}.`;
        if (!ctx.errors.includes(msg)) ctx.errors.push(msg);
        continue;
      }
      const existing = ctx.rows.get(depId);
      if (existing) {
        ctx.ranges.get(depId)?.push(range);
        if (!existing.error && existing.version !== undefined && !satisfies(existing.version, range)) {
          existing.error = `${owner.name} needs ${existing.name || depId} ${range}, but ${existing.requiredBy} needs ${existing.range} (version ${existing.version}).`;
        }
        continue;
      }
      if (depth > MAX_DEP_DEPTH) {
        ctx.errors.push(`Dependencies are nested more than ${MAX_DEP_DEPTH} levels deep ("${depId}", required by ${owner.name}).`);
        continue;
      }
      const row: InstallPlanRequirement = { id: depId, range, requiredBy: owner.id, satisfied: false, action: 'none' };
      ctx.rows.set(depId, row);
      ctx.ranges.set(depId, [range]);
      let next: Record<string, string> | undefined;
      const entry = this.store.get(depId);
      const reg = await ctx.reg(depId);
      if (entry) {
        const { manifest, error } = this.tryManifest(entry);
        row.installedEnabled = entry.enabled;
        if (!manifest) {
          row.name = depId;
          row.error = `${depId} is installed but its vice-module.json is broken (${error || 'invalid'}). Reinstall it.`;
        } else {
          row.installedVersion = manifest.version;
          row.name = manifest.name;
          row.version = manifest.version;
          if (manifest.description) row.description = manifest.description;
          if (manifest.author) row.author = manifest.author;
          row.permissions = manifest.permissions || [];
          row.trusted = entry.repo ? this.registry.isTrusted(entry.repo) : false;
          if (satisfies(manifest.version, range)) {
            row.satisfied = true;
            row.action = entry.enabled ? 'none' : 'enable';
            next = manifest.requires;
          } else if (
            entry.source === 'git' &&
            entry.repo &&
            reg?.manifest &&
            normalizeRepoUrl(reg.repo) === normalizeRepoUrl(entry.repo) &&
            satisfies(reg.version, range)
          ) {
            this.fillFromRegistry(row, reg);
            row.action = 'update';
            next = reg.manifest.requires;
            const broken = this.dependents(depId).filter(
              (d) => !d.via && d.id !== ctx.rootId && !satisfies(reg.version, d.range)
            );
            if (broken.length) {
              row.error = `${owner.name} needs ${row.name} ${range}, but updating it to ${reg.version} would break ${joinNames(
                broken.map((d) => `${d.name} (needs ${d.range})`)
              )}.`;
            }
          } else {
            row.error =
              `${owner.name} needs ${manifest.name} ${range}, but ${manifest.version} is installed` +
              (entry.source === 'local'
                ? ' from a local folder (update that folder).'
                : reg?.version
                  ? ` and the module list only has ${reg.version}.`
                  : '.');
          }
        }
      } else if (!reg) {
        row.name = depId;
        row.error = `"${depId}" (required by ${owner.name}) was not found in the module list. Install it first (Add from Git URL), then try again.`;
      } else if (!satisfies(reg.version, range)) {
        this.fillFromRegistry(row, reg);
        row.error = `${owner.name} needs ${reg.name} ${range}, but the module list has ${reg.version || 'an unknown version'}.`;
      } else {
        this.fillFromRegistry(row, reg);
        row.action = 'install';
        next = reg.manifest?.requires;
      }
      if (next && !row.error) await this.resolveRequires({ id: depId, name: row.name || depId }, next, depth + 1, [...stack, depId], ctx);
      ctx.order.push(depId);
    }
  }

  private stepsOf(ctx: ResolveCtx, ids: string[]): PlanStep[] {
    const steps: PlanStep[] = [];
    for (const id of ids) {
      const row = ctx.rows.get(id);
      if (!row || row.action === 'none' || row.error) continue;
      steps.push({
        id,
        name: row.name || id,
        action: row.action,
        repo: row.repo,
        ref: row.ref,
        ranges: [...(ctx.ranges.get(id) || [row.range])],
        requiredBy: row.requiredBy,
      });
    }
    return steps;
  }

  /** Resolve the full plan for a staged clone (no side effects besides registry fetches). */
  private async buildPlan(root: StagedClone): Promise<PlanState> {
    const manifest = root.manifest;
    const regCache = new Map<string, RegistryModule | null>();
    let regError: string | undefined;
    const reg = async (id: string): Promise<RegistryModule | null> => {
      if (!regCache.has(id)) {
        try {
          regCache.set(id, await this.registry.findById(id));
        } catch (err) {
          regError = errMessage(err);
          regCache.set(id, null);
        }
      }
      return regCache.get(id) ?? null;
    };
    try {
      await this.registry.get(false); // isTrusted() needs a loaded list
    } catch {
      /* rows will say "not found" */
    }
    const existing = this.store.get(manifest.id);
    const ctx: ResolveCtx = { rootId: manifest.id, rows: new Map(), ranges: new Map(), order: [], errors: [], reg };
    if (existing?.source === 'local') {
      ctx.errors.push(`A local (unpacked) module with id "${manifest.id}" is loaded from ${existing.dir}. Remove it first.`);
    }
    await this.resolveRequires({ id: manifest.id, name: manifest.name }, manifest.requires, 1, [manifest.id], ctx);
    if (regError) ctx.errors.push(`The module list could not be loaded: ${regError}`);

    const warnings: string[] = [];
    if (existing) {
      for (const d of this.dependents(manifest.id)) {
        if (!d.via && !satisfies(manifest.version, d.range)) {
          warnings.push(`${d.name} requires ${manifest.name} ${d.range}; version ${manifest.version} is outside that range.`);
        }
      }
    }

    // Optional add-ons ("uses"): offered when not installed and resolvable.
    const uses: InstallPlanOptional[] = [];
    const optional = new Map<string, { steps: PlanStep[]; repo: string; ref?: string; name: string }>();
    for (const uid of manifest.uses || []) {
      if (uid === manifest.id || manifest.requires?.[uid] !== undefined) continue;
      const inst = this.store.get(uid);
      if (inst) {
        const m = this.tryManifest(inst).manifest;
        uses.push({
          id: uid,
          installed: true,
          enabled: inst.enabled,
          name: m?.name || uid,
          version: m?.version,
          description: m?.description,
          available: false,
        });
        continue;
      }
      if (ctx.rows.has(uid)) {
        uses.push({ id: uid, installed: false, name: ctx.rows.get(uid)!.name || uid, available: false, reason: 'Installed anyway as a required dependency.' });
        continue;
      }
      const r = await reg(uid);
      if (!r?.manifest) {
        uses.push({ id: uid, installed: false, name: uid, available: false, reason: 'Not found in the module list.' });
        continue;
      }
      const opt: InstallPlanOptional = { id: uid, installed: false, available: false };
      this.fillFromRegistry(opt, r);
      const sub: ResolveCtx = {
        rootId: manifest.id,
        rows: new Map(Array.from(ctx.rows, ([k, v]) => [k, { ...v }] as [string, InstallPlanRequirement])),
        ranges: new Map(Array.from(ctx.ranges, ([k, v]) => [k, [...v]] as [string, string[]])),
        order: [],
        errors: [],
        reg,
      };
      await this.resolveRequires({ id: uid, name: r.name }, r.manifest.requires, 2, [manifest.id, uid], sub);
      const subErr = sub.errors[0] || sub.order.map((id) => sub.rows.get(id)?.error).find(Boolean);
      if (subErr) {
        opt.reason = `Can't be added: ${subErr}`;
      } else {
        opt.available = true;
        const steps = this.stepsOf(sub, sub.order);
        if (steps.length) {
          opt.alsoInstalls = steps.map((st) => {
            const row = sub.rows.get(st.id)!;
            return { id: st.id, name: st.name, version: row.version, action: st.action, permissions: row.permissions, trusted: row.trusted };
          });
        }
        optional.set(uid, { steps, repo: r.repo, ref: r.ref, name: r.name });
      }
      uses.push(opt);
    }

    const requires = ctx.order.map((id) => ctx.rows.get(id)!).filter(Boolean);
    const blocked = ctx.errors.length > 0 || requires.some((r) => r.error);
    const plan: InstallPlan = {
      planId: crypto.randomUUID(),
      expiresAt: Date.now() + PLAN_TTL_MS,
      module: {
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        author: manifest.author,
        description: manifest.description,
        repo: root.repo,
        ref: root.ref,
        commit: root.commit,
        permissions: manifest.permissions || [],
        trusted: this.registry.isTrusted(root.repo),
        iconUrl: this.stagedIconDataUrl(root),
        update: Boolean(existing),
        installedVersion: existing ? this.tryManifest(existing).manifest?.version : undefined,
        hasNpmDependencies: hasNpmDependencies(root.cloneDir),
      },
      requires,
      uses,
      blocked,
      errors: ctx.errors,
      warnings,
    };
    return { plan, root, steps: blocked ? [] : this.stepsOf(ctx, ctx.order), optional, timer: null };
  }

  private discardPlan(state: PlanState): void {
    if (state.timer) clearTimeout(state.timer);
    state.timer = null;
    this.plans.delete(state.plan.planId);
    this.removeStaging(state.root.staging);
  }

  /** modules.planInstall: clone (staged, kept for the install) + resolve dependencies. */
  async planInstall(repoRaw: unknown, refRaw?: unknown): Promise<InstallPlan> {
    const { repo, ref } = this.checkRepoRef(repoRaw, refRaw);
    const staged = await this.cloneStaged(repo, ref);
    let state: PlanState;
    try {
      const listedId = this.registry.expectedIdFor(repo, ref);
      if (listedId && staged.manifest.id !== listedId) {
        throw new Error(`The repository contains module "${staged.manifest.id}", but the registry lists it as "${listedId}".`);
      }
      state = await this.buildPlan(staged);
    } catch (err) {
      this.removeStaging(staged.staging);
      throw err;
    }
    // Keep a bounded number of live plans (each holds a staged clone).
    while (this.plans.size >= MAX_LIVE_PLANS) {
      const oldest = this.plans.values().next().value as PlanState | undefined;
      if (!oldest) break;
      this.discardPlan(oldest);
    }
    this.plans.set(state.plan.planId, state);
    state.timer = setTimeout(() => this.discardPlan(state), PLAN_TTL_MS);
    return state.plan;
  }

  private takePlan(planId: unknown, repo: string, ref: string | undefined): PlanState {
    const state = typeof planId === 'string' ? this.plans.get(planId) : undefined;
    if (!state || Date.now() > state.plan.expiresAt) {
      if (state) this.discardPlan(state);
      throw new ModuleOpError('This install review expired. Open it again to install.', 'PLAN_EXPIRED');
    }
    if (normalizeRepoUrl(state.root.repo) !== normalizeRepoUrl(repo) || (state.root.ref || '') !== (ref || '')) {
      throw new Error('The install review belongs to another repository / ref.');
    }
    if (state.plan.blocked) {
      throw new ModuleOpError(this.blockedText(state.plan), 'PLAN_BLOCKED', { planId: state.plan.planId });
    }
    // One use only: detach it from the map now (the caller discards the staging afterwards).
    if (state.timer) clearTimeout(state.timer);
    state.timer = null;
    this.plans.delete(state.plan.planId);
    return state;
  }

  private blockedText(plan: InstallPlan): string {
    const problems = [...plan.errors, ...plan.requires.map((r) => r.error).filter((e): e is string => Boolean(e))];
    return `${plan.module.name} can't be installed:\n- ${problems.join('\n- ')}`;
  }

  private sanitizeInstallOptions(raw: unknown): InstallFromGitOptions {
    const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const out: InstallFromGitOptions = {};
    if (typeof o.planId === 'string' && o.planId.length <= 64) out.planId = o.planId;
    if (Array.isArray(o.withOptional)) {
      out.withOptional = o.withOptional.filter((x): x is string => isValidModuleId(x)).slice(0, 16);
    }
    return out;
  }

  installFromGit(repoRaw: unknown, refRaw?: unknown, optionsRaw?: unknown): Promise<InstalledModule> {
    return this.installOrUpdate(repoRaw, refRaw, this.sanitizeInstallOptions(optionsRaw), null);
  }

  /**
   * Install (expectId = null) or update (expectId = installed id) a git module.
   * With a planId: run that reviewed plan (no native confirm). Without: build the plan from a fresh
   * clone; installs confirm natively (listing required modules), updates reject with NEEDS_PLAN
   * when the new version needs modules that aren't installed / enabled.
   */
  private async installOrUpdate(
    repoRaw: unknown,
    refRaw: unknown,
    options: InstallFromGitOptions,
    expectId: string | null
  ): Promise<InstalledModule> {
    const { repo, ref } = this.checkRepoRef(repoRaw, refRaw);
    if (expectId && this.busy.has(expectId)) throw new Error('This module is already being installed.');
    if (options.planId) {
      const state = this.takePlan(options.planId, repo, ref);
      try {
        if (expectId && state.root.manifest.id !== expectId) {
          throw new Error(`The repository now contains module "${state.root.manifest.id}" instead of "${expectId}".`);
        }
        return await this.executePlan(state, options.withOptional || [], expectId);
      } finally {
        this.discardPlan(state);
      }
    }
    const staged = await this.cloneStaged(repo, ref);
    const state: PlanState = { plan: undefined as unknown as InstallPlan, root: staged, steps: [], optional: new Map(), timer: null };
    try {
      const manifest = staged.manifest;
      if (expectId && manifest.id !== expectId) {
        throw new Error(`The repository now contains module "${manifest.id}" instead of "${expectId}".`);
      }
      if (!expectId) {
        const listedId = this.registry.expectedIdFor(repo, ref);
        if (listedId && manifest.id !== listedId) {
          throw new Error(`The repository contains module "${manifest.id}", but the registry lists it as "${listedId}".`);
        }
      }
      const built = await this.buildPlan(staged);
      state.plan = built.plan;
      state.steps = built.steps;
      if (expectId && (built.plan.blocked || built.steps.length > 0)) {
        const needed = built.plan.requires.filter((r) => r.action !== 'none' || r.error).map((r) => r.name || r.id);
        throw new ModuleOpError(
          `${manifest.name} ${manifest.version} needs ${joinNames(needed)}. Review the update in the Module Library to install ${needed.length > 1 ? 'them' : 'it'}.`,
          'NEEDS_PLAN',
          { id: expectId, repo, ref, requires: built.plan.requires.filter((r) => r.action !== 'none' || r.error).map((r) => r.id) }
        );
      }
      if (built.plan.blocked) throw new ModuleOpError(this.blockedText(built.plan), 'PLAN_BLOCKED');
      const existing = this.store.get(manifest.id);
      const granted = new Set(existing?.grantedPermissions || []);
      const newPerms = (manifest.permissions || []).some((p) => !granted.has(p));
      if (!expectId || newPerms) {
        const depLines = built.steps.map((st) => {
          const row = built.plan.requires.find((r) => r.id === st.id);
          const verb = st.action === 'enable' ? 'turn on' : st.action === 'update' ? 'update to' : 'install';
          const perms = row?.permissions?.length ? ` — permissions: ${row.permissions.join(', ')}` : '';
          const trust = st.action === 'enable' ? '' : row?.trusted ? ' (✓ Trusted)' : ' (not reviewed)';
          return `${st.name}: ${verb}${row?.version && st.action !== 'enable' ? ` ${row.version}` : ''}${trust}${perms}`;
        });
        const ok = await this.confirmInstall(
          manifest,
          repo,
          ref,
          staged.commit,
          hasNpmDependencies(staged.cloneDir),
          Boolean(existing),
          depLines
        );
        if (!ok) throw new Error('Installation cancelled.');
      }
      return await this.executePlan(state, [], expectId);
    } finally {
      this.removeStaging(staged.staging);
    }
  }

  /** Run a plan: hard dependencies (in order), the module, then the opted-in add-ons. */
  private async executePlan(state: PlanState, withOptional: string[], expectId: string | null): Promise<InstalledModule> {
    const notes: string[] = [];
    for (const step of state.steps) {
      try {
        await this.runStep(step, notes);
      } catch (err) {
        throw new Error(`Could not ${step.action === 'enable' ? 'turn on' : step.action} the required module ${step.name}: ${errMessage(err)}`);
      }
    }
    const unmet = this.unmetRequires(state.root.manifest);
    if (unmet.length) {
      throw new Error(`Required modules are still unavailable: ${unmet.map(describeUnmet).join(', ')}. Try again.`);
    }
    const mod = await this.commitStaged(state.root, expectId, !expectId);
    const allowed = state.plan.uses.filter((u) => u.available).map((u) => u.id);
    for (const uid of Array.from(new Set(withOptional))) {
      const opt = state.optional.get(uid);
      if (!opt || !allowed.includes(uid)) {
        notes.push(`${uid} was not installed: it is not an available add-on of ${mod.manifest.name}.`);
        continue;
      }
      if (this.store.get(uid)) continue;
      try {
        for (const step of opt.steps) await this.runStep(step, notes);
        const staged = await this.cloneStaged(opt.repo, opt.ref);
        try {
          if (staged.manifest.id !== uid) throw new Error(`the repository now contains "${staged.manifest.id}".`);
          const unmetOpt = this.unmetRequires(staged.manifest);
          if (unmetOpt.length) throw new Error(`needs ${unmetOpt.map(describeUnmet).join(', ')}.`);
          const added = await this.commitStaged(staged, uid, false);
          notes.push(`Installed add-on ${added.manifest.name} ${added.manifest.version}.`);
        } finally {
          this.removeStaging(staged.staging);
        }
      } catch (err) {
        notes.push(`Add-on ${opt.name} was not installed: ${errMessage(err)}`);
      }
    }
    const out = this.get(mod.id);
    if (notes.length) out.installNotes = notes;
    return out;
  }

  /** One dependency step: turn on, or clone + re-validate (id, version range, its own deps) + install. */
  private async runStep(step: PlanStep, notes: string[]): Promise<void> {
    const entry = this.store.get(step.id);
    const cur = entry ? this.tryManifest(entry).manifest : undefined;
    if (cur && entry?.enabled && step.ranges.every((r) => satisfies(cur.version, r))) return; // already fine
    if (step.action === 'enable') {
      if (!entry || !cur) throw new Error('it is no longer installed.');
      await this.setEnabled(step.id, true);
      notes.push(`Turned on ${cur.name} (required).`);
      return;
    }
    if (!step.repo) throw new Error('no repository.');
    const staged = await this.cloneStaged(step.repo, step.ref);
    try {
      const m = staged.manifest;
      if (m.id !== step.id) throw new Error(`the repository now contains module "${m.id}" instead of "${step.id}".`);
      const bad = step.ranges.find((r) => !satisfies(m.version, r));
      if (bad) throw new Error(`the repository now has version ${m.version}, outside ${bad}. Review the install again.`);
      const unmet = this.unmetRequires(m);
      if (unmet.length) {
        throw new Error(`its own requirements changed (${unmet.map(describeUnmet).join(', ')}). Review the install again.`);
      }
      const before = entry ? cur?.version : undefined;
      const mod = await this.commitStaged(staged, step.id, false);
      if (!mod.enabled) await this.setEnabled(step.id, true);
      notes.push(
        before
          ? `Updated ${mod.manifest.name} ${before} → ${mod.manifest.version} (required).`
          : `Installed ${mod.manifest.name} ${mod.manifest.version} (required).`
      );
    } finally {
      this.removeStaging(staged.staging);
    }
  }

  /** Move a validated staged clone into modules/<id> (npm deps, re-validation, state, start). */
  private async commitStaged(staged: StagedClone, expectId: string | null, checkListedId: boolean): Promise<InstalledModule> {
    const { cloneDir, commit, manifest, repo, ref, staging } = staged;
    const id = manifest.id;
    if (expectId && id !== expectId) throw new Error(`The repository now contains module "${id}" instead of "${expectId}".`);
    if (checkListedId) {
      const listedId = this.registry.expectedIdFor(repo, ref);
      if (listedId && id !== listedId) {
        throw new Error(`The repository contains module "${id}", but the registry lists it as "${listedId}".`);
      }
    }
    if (this.busy.has(id)) throw new Error(`Module "${id}" is already being installed.`);
    this.busy.add(id);
    try {
      const existing = this.store.get(id);
      if (existing?.source === 'local') {
        throw new Error(`A local (unpacked) module with id "${id}" is loaded from ${existing.dir}. Remove it first.`);
      }
      const hasDeps = hasNpmDependencies(cloneDir);
      removeDirSync(path.join(cloneDir, '.git'));
      if (hasDeps && !fs.existsSync(path.join(cloneDir, 'node_modules'))) {
        await npmInstallProduction(cloneDir, (l) => console.log(`[modules] ${l}`));
      }
      // Re-validate after npm (install scripts could have touched files).
      const finalManifest = readManifest(cloneDir);
      if (finalManifest.id !== id) throw new Error('Module id changed during install.');

      await this.runtimes.get(id)?.stop();
      const target = path.join(this.modulesRoot, id);
      if (!isStrictChildOf(target, this.modulesRoot)) throw new Error('Invalid module folder.');
      if (fs.existsSync(target)) {
        const old = path.join(staging, 'old');
        await retryFs(() => fs.renameSync(target, old));
      }
      await retryFs(() => fs.renameSync(cloneDir, target));

      const now = Date.now();
      this.store.set({
        id,
        source: 'git',
        repo,
        ref,
        commit,
        enabled: existing ? existing.enabled : true,
        installedAt: existing?.installedAt ?? now,
        updatedAt: now,
        grantedPermissions: finalManifest.permissions || [],
      });
      this.updates.delete(id);
      const entry = this.store.get(id)!;
      if (entry.enabled) {
        const hasTab = (this.guests.get(id)?.size ?? 0) > 0;
        if (finalManifest.backend && (startsInBackground(finalManifest) || hasTab)) this.startBackend(id).catch(() => {});
        for (const wc of this.guests.get(id) || []) if (!wc.isDestroyed()) wc.reloadIgnoringCache();
        // The new version may have dropped "mobile": then the phone closes its view.
        this.signalRemoteViewers(id, finalManifest.mobile && finalManifest.ui ? 'reload' : 'closed');
      }
      this.emitChanged();
      return this.get(id);
    } finally {
      this.busy.delete(id);
    }
  }

  /** Uninstall; with installed dependents rejects HAS_DEPENDENTS unless `cascade` (dependents go first). */
  async uninstall(id: string, options: { cascade?: boolean } = {}): Promise<void> {
    const entry = this.store.get(id);
    if (!entry) return;
    const dependents = this.dependents(id);
    if (dependents.length) {
      if (!options.cascade) {
        const name = this.moduleName(id);
        throw new ModuleOpError(
          `${name} is required by ${joinNames(dependents.map((d) => d.name))}. Uninstall ${dependents.length > 1 ? 'them' : 'it'} too?`,
          'HAS_DEPENDENTS',
          { id, action: 'uninstall', dependents }
        );
      }
      // Deepest dependents first (reverse BFS order).
      for (const d of [...dependents].reverse()) await this.uninstallOne(d.id);
    }
    await this.uninstallOne(id);
  }

  private async uninstallOne(id: string): Promise<void> {
    const entry = this.store.get(id);
    if (!entry) return;
    if (this.busy.has(id)) throw new Error('This module is being installed / updated.');
    this.busy.add(id);
    try {
      await this.runUninstallHook(id, entry);
      this.activity.clearModule(id);
      await this.runtimes.get(id)?.stop();
      this.runtimes.delete(id);
      this.store.remove(id);
      if (entry.source === 'git') {
        const dir = path.join(this.modulesRoot, id);
        if (isStrictChildOf(dir, this.modulesRoot) && fs.existsSync(dir)) await this.removeOrTrash(dir);
      }
      const data = this.dataDirOf(id);
      if (isStrictChildOf(data, this.dataRoot) && fs.existsSync(data)) {
        try {
          await this.removeOrTrash(data);
        } catch (err) {
          console.warn(`[modules] could not remove data of ${id}: ${errMessage(err)}`);
        }
      }
      forgetModuleSession(id);
      this.updates.delete(id);
      this.pickedPaths.delete(id);
      for (const wc of this.guests.get(id) || []) if (!wc.isDestroyed()) wc.loadURL('about:blank').catch(() => {});
      this.signalRemoteViewers(id, 'closed');
    } finally {
      this.busy.delete(id);
      this.emitChanged();
    }
  }

  /**
   * Give the backend a chance to undo what it wrote outside its data folder (vice.on('uninstall')):
   * start it if needed (even when disabled), send 'uninstall', wait up to 5 s. Never throws.
   */
  private async runUninstallHook(id: string, entry: ModuleStateEntry): Promise<void> {
    const manifest = this.tryManifest(entry).manifest;
    if (!manifest?.backend) return;
    this.uninstalling.add(id);
    try {
      const rt = this.runtimeFor(id);
      await withTimeout(rt.start(), UNINSTALL_START_MS, () => new Error('backend did not start in time'));
      const handled = await rt.runUninstallHook(UNINSTALL_HOOK_MS);
      if (handled) console.log(`[modules] ${id}: uninstall hook finished`);
    } catch (err) {
      console.warn(`[modules] ${id}: uninstall hook skipped: ${errMessage(err)}`);
    } finally {
      this.uninstalling.delete(id);
    }
  }

  /** Delete a folder; if it stays locked, move it into .staging (wiped on next start). */
  private async removeOrTrash(dir: string): Promise<void> {
    try {
      await retryFs(() => removeDirSync(dir));
    } catch (err) {
      fs.mkdirSync(this.stagingRoot, { recursive: true });
      const trash = path.join(this.stagingRoot, `trash-${path.basename(dir)}-${Date.now()}`);
      try {
        await retryFs(() => fs.renameSync(dir, trash), 2000);
        console.warn(`[modules] ${dir} was locked; moved to ${trash} for cleanup on next start`);
      } catch {
        throw err;
      }
    }
  }

  setTitlebarHidden(id: string, hidden: boolean): InstalledModule {
    if (!this.store.get(id)) throw new Error(`Module "${id}" is not installed.`);
    this.store.patch(id, { titlebarHidden: hidden });
    this.emitChanged();
    return this.get(id);
  }

  /**
   * Turning on needs every hard dependency installed + enabled + in range (MISSING_DEPENDENCIES).
   * Turning off a module that enabled modules require rejects HAS_DEPENDENTS unless `cascade`.
   */
  async setEnabled(id: string, enabled: boolean, options: { cascade?: boolean } = {}): Promise<InstalledModule> {
    const entry = this.store.get(id);
    if (!entry) throw new Error(`Module "${id}" is not installed.`);
    if (enabled) {
      const manifest = this.tryManifest(entry).manifest;
      const unmet = this.unmetRequires(manifest);
      if (unmet.length) {
        throw new ModuleOpError(
          `Can't turn on ${manifest?.name || id}: it requires ${unmet.map(describeUnmet).join(', ')}.`,
          'MISSING_DEPENDENCIES',
          { id, missing: unmet }
        );
      }
      if (!entry.enabled) {
        this.store.patch(id, { enabled: true });
        if (startsInBackground(manifest)) this.startBackend(id).catch(() => {});
      }
      this.emitChanged();
      return this.get(id);
    }
    const active = this.dependents(id).filter((d) => d.enabled);
    if (active.length) {
      if (!options.cascade) {
        throw new ModuleOpError(
          `${this.moduleName(id)} is required by ${joinNames(active.map((d) => d.name))}. Turn ${active.length > 1 ? 'them' : 'it'} off too?`,
          'HAS_DEPENDENTS',
          { id, action: 'disable', dependents: active }
        );
      }
      for (const d of [...active].reverse()) await this.disableOne(d.id);
    }
    await this.disableOne(id);
    this.emitChanged();
    return this.get(id);
  }

  private async disableOne(id: string): Promise<void> {
    if (!this.store.get(id)) return;
    this.store.patch(id, { enabled: false });
    this.activity.clearModule(id);
    this.signalRemoteViewers(id, 'closed');
    await this.runtimes.get(id)?.stop();
    for (const wc of this.guests.get(id) || []) if (!wc.isDestroyed()) wc.loadURL('about:blank').catch(() => {});
    this.emitChanged();
  }

  async checkUpdates(): Promise<InstalledModule[]> {
    const gitModules = this.store.list().filter((e) => e.source === 'git' && e.repo);
    await Promise.all(
      gitModules.map(async (e) => {
        try {
          const latest = await gitLsRemote(e.repo!, e.ref);
          if (latest) {
            const updateAvailable = Boolean(e.commit) && latest.toLowerCase() !== String(e.commit).toLowerCase();
            const latestVersion = updateAvailable ? await this.registry.remoteVersion(e.repo!, latest) : undefined;
            this.updates.set(e.id, { latestCommit: latest, updateAvailable, latestVersion });
          }
        } catch (err) {
          console.warn(`[modules] update check failed for ${e.id}: ${errMessage(err)}`);
        }
      })
    );
    this.emitChanged();
    return this.list();
  }

  /** Without a plan rejects NEEDS_PLAN when the new version needs modules that aren't installed / on. */
  async update(id: string, optionsRaw?: unknown): Promise<InstalledModule> {
    const entry = this.store.get(id);
    if (!entry) throw new Error(`Module "${id}" is not installed.`);
    if (entry.source !== 'git' || !entry.repo) throw new Error('Only modules installed from git can be updated. Use Reload for local modules.');
    return this.installOrUpdate(entry.repo, entry.ref, this.sanitizeInstallOptions(optionsRaw), id);
  }

  async reload(id: string): Promise<void> {
    const entry = this.store.get(id);
    if (!entry) throw new Error(`Module "${id}" is not installed.`);
    const { manifest, error } = this.tryManifest(entry);
    this.emitChanged();
    if (!manifest) throw new Error(error || 'Invalid module.');
    if (entry.enabled && manifest.backend) {
      const hasTab = (this.guests.get(id)?.size ?? 0) > 0;
      const rt = this.runtimeFor(id);
      if (rt.running || hasTab || startsInBackground(manifest) || rt.state === 'crashed') await rt.restart();
    }
    for (const wc of this.guests.get(id) || []) if (!wc.isDestroyed()) wc.reloadIgnoringCache();
    this.signalRemoteViewers(id, entry.enabled && manifest.mobile && manifest.ui ? 'reload' : 'closed');
  }

  async openFolder(id: string): Promise<void> {
    const entry = this.store.get(id);
    if (!entry) return;
    const dir = this.dirOf(entry);
    if (fs.existsSync(dir)) await shell.openPath(dir);
  }

  /** Random id helper kept for future per-install tokens. */
  static token(): string {
    return crypto.randomBytes(8).toString('hex');
  }

  /** Thrown errors from readManifest are user-facing; keep the class reachable for callers. */
  static isManifestError(err: unknown): boolean {
    return err instanceof ManifestError;
  }
}
