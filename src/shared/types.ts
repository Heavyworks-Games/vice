import type { PreviewFileKind } from './filePreview';
import type { CustomThemeDef } from './customThemes';
import type { ModuleRailEntry } from './moduleRail';

export type { PreviewFileKind };

export type ToolKind = 'claude' | 'agy' | 'codex' | 'shell';

export type SessionStatus = 'starting' | 'running' | 'idle' | 'waiting' | 'exited';

export type LayoutMode = 'single' | 'split-h' | 'split-v' | 'grid';

export type BuiltinThemeId =
  | 'obsidian'
  | 'oled-black'
  | 'arc-midnight'
  | 'zinc-studio'
  | 'carbon-copper'
  | 'github-dark'
  | 'tokyo-night'
  | 'catppuccin'
  | 'rose-pine'
  | 'solarized-dark'
  | 'dracula'
  | 'gruvbox-dark'
  | 'kanagawa'
  | 'monokai-pro'
  | 'one-dark'
  | 'ayu-dark'
  | 'everforest'
  | 'crimson-noir'
  | 'emerald-matrix'
  | 'alabaster-light'
  | 'warm-paper'
  | 'github-light'
  | 'catppuccin-latte'
  | 'aurora'
  | 'graphite-mono'
  | 'nord-frost'
  | 'synthwave-dusk'
  | 'oceanic-deep'
  | 'amber-dusk'
  | 'solarized-light'
  | 'sakura-dawn';

/** Theme Maker themes (settings.customThemes). */
export type CustomThemeId = `custom-${string}`;

export type TerminalThemeId = BuiltinThemeId | CustomThemeId;

export interface ClaudeProfile {
  id: string;
  name: string;
  configDir: string;
  color: string;
  isDefault?: boolean;
  shareConfigFromDefault?: boolean;
  hasCredentials?: boolean;
  accountHint?: string;
  planHint?: string;
  /**
   * Anthropic API key (Console credits). Main process only: encrypted on disk, stripped from
   * every settings object that leaves the main process. Claude tabs of this profile get it as
   * ANTHROPIC_API_KEY, so they bill API credits instead of the subscription login.
   */
  apiKey?: string;
  /** Renderer-visible: this profile has an API key set. */
  hasApiKey?: boolean;
  /**
   * With an API key: Claude tabs run Vice Agent (Claude Agent SDK) instead of the `claude` CLI,
   * so usage counts as Agent SDK usage (which API promotional credits can cover).
   */
  useAgentSdk?: boolean;
}

/** Profile fields the renderer may change (apiKey: a new key sets it, '' removes it). */
export type ClaudeProfilePatch = Partial<Pick<ClaudeProfile, 'name' | 'color' | 'shareConfigFromDefault' | 'apiKey' | 'useAgentSdk'>>;

export interface WorkspaceFolder {
  path: string;
  name: string;
  pinned: boolean;
  discovered: boolean;
  lastActivityAt: number;
  claudeCount: number;
  agyCount: number;
  codexCount?: number;
  /** The folder no longer exists on disk (moved/deleted project, stale pin). */
  missing?: boolean;
}

export interface GitFolderStatus {
  isRepo: boolean;
  branch?: string;
  ahead?: number;
  behind?: number;
  staged?: number;
  modified?: number;
  untracked?: number;
  dirty?: boolean;
}

export interface HistoryItem {
  id: string;
  tool: 'claude' | 'agy' | 'codex';
  cwd: string;
  title: string;
  preview?: string;
  updatedAt: number;
  messageCount?: number;
  profileId?: string;
  profileName?: string;
  profileColor?: string;
  gitBranch?: string;
  model?: string;
}

export interface TerminalSession {
  id: string;
  tool: ToolKind;
  cwd: string;
  title: string;
  profileId?: string;
  profileName?: string;
  profileColor?: string;
  resumeId?: string;
  /** Claude: the chat (transcript id) this terminal is on now, once Vice attributed it — also
   *  for chats started fresh or switched with /clear or /resume. Restore resumes this one. */
  chatId?: string;
  status: SessionStatus;
  exitCode?: number;
  createdAt: number;
  lastActivityAt: number;
  extraArgs?: string[];
}

export interface CreateSessionRequest {
  /** Run the vendor's installer for this CLI instead of a shell (the user agreed to it). */
  installTool?: InstallTarget;
  /** New sessions only: fail with "Folder not found" instead of falling back to the home folder. */
  strictCwd?: boolean;
  tool: ToolKind;
  cwd: string;
  title?: string;
  profileId?: string;
  sourceProfileId?: string;
  resumeId?: string;
  forkSession?: boolean;
  continueLatest?: boolean;
  extraArgs?: string[];
  cols?: number;
  rows?: number;
  /** Shell sessions only: a program to run in the new shell once it is ready (typed into it,
   *  so the user can interact with it, e.g. a login prompt). Set by modules via vice.terminal.run. */
  run?: { command: string; args: string[] };
}

export interface SavedSessionSnapshot {
  tool: ToolKind;
  cwd: string;
  title: string;
  profileId?: string;
  resumeId?: string;
  extraArgs?: string[];
}

export interface SavedWorkspaceState {
  layoutVersion?: number;
  layoutMode?: LayoutMode;
  sidebarOpen: boolean;
  sidebarWidth: number;
  selectedFolder: string | null;
  sessions: SavedSessionSnapshot[];
  paneIndices?: Array<number | null>;
  /** Per-pane tab groups: for each pane (same order as paneIndices) the session indices it holds. */
  paneGroups?: number[][];
  /** Workspaces (newer saves): the workspace index of each pane (same order as paneGroups) ... */
  paneWorkspaces?: number[];
  /** ... the workspace names, in order ... */
  workspaceNames?: string[];
  /** ... and the one that was shown. */
  activeWorkspace?: number;
}

export interface PromptSnippet {
  id: string;
  title: string;
  content: string;
  tool: ToolKind | 'all';
  /** Press Enter after pasting it (send the prompt) instead of leaving it in the input. */
  autoSend?: boolean;
}

export interface WorkspacePresetPane {
  tool: ToolKind;
  cwd: string;
  profileId?: string;
  title?: string;
  extraArgs?: string[];
}

export interface WorkspacePreset {
  id: string;
  name: string;
  layout: LayoutMode;
  panes: WorkspacePresetPane[];
}

export interface GitChangedFile {
  path: string;
  status: 'M' | 'A' | 'D' | 'R' | '?';
  staged: boolean;
  unstaged: boolean;
}

export interface GitDiffSummary {
  isRepo: boolean;
  branch?: string;
  ahead?: number;
  behind?: number;
  files: GitChangedFile[];
  error?: string;
}

export interface GitWorktreeInfo {
  path: string;
  branch: string;
  head: string;
  isMain: boolean;
}

export interface SessionContextUsage {
  available: boolean;
  contextTokens: number;
  maxContextTokens: number;
  pct: number;
  limitEstimated?: boolean;
  outputTokens: number;
  turns: number;
  model?: string;
}

export interface ProfileDailyUsage {
  profileId: string;
  profileName: string;
  color: string;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  messagesToday: number;
  sessionsToday: number;
  fiveHourPct?: number;
  fiveHourResetsAt?: number;
  sevenDayPct?: number;
  sevenDayResetsAt?: number;
  window5hTokens: number;
  window5hMessages: number;
  limitSource?: 'oauth' | 'local';
  oauthStatus?: string;
}

export interface DailyUsageSummary {
  profiles: ProfileDailyUsage[];
  totalTokensToday: number;
  totalMessagesToday: number;
  updatedAt: number;
}

export interface ProjectFileEntry {
  name: string;
  path: string;
  relPath: string;
  isDirectory: boolean;
  kind: PreviewFileKind;
  size: number;
}

export interface FullTextSearchHit {
  item: HistoryItem;
  snippet: string;
  matchCount: number;
}

export interface GitDiffTab {
  id: string;
  cwd: string;
  name: string;
  initialFile?: string;
}

export type RemoteTunnelMode = 'quick' | 'named' | 'lan' | 'tailscale';

/** Local Tailscale client as seen by Remote Access (tailscale mode). */
export interface TailscaleInfo {
  installed: boolean;
  path?: string;
  version?: string;
  /** Client is new enough for `tailscale serve --bg`. */
  versionOk?: boolean;
  /** tailscaled BackendState: Running, NeedsLogin, Stopped, Starting, ... */
  backendState?: string;
  /** MagicDNS name of this PC, e.g. "desk.tail1234.ts.net" (no trailing dot). */
  dnsName?: string;
  ips?: string[];
  tailnet?: string;
  magicDns?: boolean;
  /** HTTPS certificates are enabled for this tailnet (CertDomains includes dnsName). */
  httpsEnabled?: boolean;
  /** Admin-console link Tailscale printed to enable HTTPS / Serve (first start only). */
  actionUrl?: string;
  /** Why tailscale mode cannot start right now (signed out, MagicDNS off, ...). */
  error?: string;
  checkedAt: number;
}

/** Health of the public leg (cloudflared / tailscale serve) while Remote Access runs. */
export type RemoteTunnelState = 'up' | 'reconnecting' | 'down';

export interface RemoteAccessSettings {
  port: number;
  mode: RemoteTunnelMode;
  namedTunnelToken: string;
  namedPublicUrl: string;
  authToken: string;
  readOnly: boolean;
  autoStart: boolean;
  /** Per-device paired sessions (cookie = random session id). Revoked on disconnect/rotate. */
  deviceSessions?: RemoteDeviceSession[];
  /** LAN mode: interface IP to bind to (never 0.0.0.0). Empty = auto (Tailscale 100.64/10 preferred). */
  lanBindAddress?: string;
  /** Tailscale mode: HTTPS port `tailscale serve` publishes on (default 443). */
  tailscaleHttpsPort?: number;
}

export interface RemoteDeviceSession {
  /** Random 256-bit hex id stored in the HttpOnly cookie. */
  id: string;
  userAgent: string;
  ip: string;
  createdAt: number;
  lastSeenAt: number;
  /** Sliding: pushed forward on use, so a pairing only lapses after 30 days without use. */
  expiresAt: number;
  /** Tailscale login that paired this device (tailscale mode; from tailscaled, not the client). */
  tailnetUser?: string;
}

export interface RemoteDeviceInfo {
  id: string;
  userAgent: string;
  ip: string;
  connectedAt: number;
  lastSeenAt: number;
  tailnetUser?: string;
}

export interface RemoteAccessStatus {
  running: boolean;
  starting: boolean;
  mode: RemoteTunnelMode;
  port: number;
  localUrl: string;
  lanUrl?: string;
  publicUrl?: string;
  pairingUrl?: string;
  qrDataUrl?: string;
  authToken?: string;
  readOnly: boolean;
  autoStart: boolean;
  cloudflaredInstalled: boolean;
  cloudflaredPath?: string;
  devices: RemoteDeviceInfo[];
  /** Paired (not necessarily connected) device sessions, for revoke UI. */
  pairedDevices?: Array<
    Pick<RemoteDeviceSession, 'id' | 'userAgent' | 'ip' | 'createdAt' | 'lastSeenAt' | 'expiresAt' | 'tailnetUser'>
  >;
  /** Expiry (epoch ms) of the current one-time pairing code shown in the QR. */
  pairingExpiresAt?: number;
  /** True when serving plain HTTP on a LAN interface (no TLS). */
  insecureTransport?: boolean;
  /** LAN mode: selectable local interfaces and the currently bound address. */
  lanInterfaces?: Array<{ name: string; address: string; tailscale: boolean }>;
  lanBindAddress?: string;
  /** Public leg health while running: 'reconnecting' = supervisor is restoring it. */
  tunnelState?: RemoteTunnelState;
  /** Automatic tunnel restarts since Start. */
  tunnelRestarts?: number;
  /** Epoch ms of the next automatic reconnect attempt (tunnelState 'reconnecting'). */
  nextRetryAt?: number;
  /** Tailscale mode settings + live client probe. */
  tailscaleHttpsPort?: number;
  tailscale?: TailscaleInfo;
  error?: string;
  logs: string[];
}

export interface TrashedChatEntry {
  key: string;
  id: string;
  tool: 'claude' | 'agy' | 'codex';
  profileId?: string;
  profileName?: string;
  profileColor?: string;
  title: string;
  cwd: string;
  trashedAt: number;
  expiresAt: number;
}

export interface AppSettings {
  pinnedFolders: string[];
  profiles: ClaudeProfile[];
  activeProfileId: string;
  snippets: PromptSnippet[];
  fontSize: number;
  fontFamily: string;
  theme: TerminalThemeId;
  /** Themes made with the Theme Maker (Settings → Appearance). */
  customThemes?: CustomThemeDef[];
  smoothCursor: boolean;
  notifyOnWaiting: boolean;
  notifyOnDone: boolean;
  soundAlerts: boolean;
  autoRestoreWorkspace: boolean;
  /** Remote clients only: the OS of the computer Vice runs on. */
  hostPlatform?: string;
  /** The first-start question about missing programs was shown. */
  setupShown?: boolean;
  startWithWindows: boolean;
  startMinimizedToTray: boolean;
  quakeShortcut: string;
  webhookUrl: string;
  webhookOnWaiting: boolean;
  webhookOnDone: boolean;
  workspacePresets: WorkspacePreset[];
  chatAliases?: Record<string, string>;
  pinnedChats?: string[];
  trashedChats?: TrashedChatEntry[];
  shellPath: string;
  claudeCommand: string;
  agyCommand: string;
  codexCommand?: string;
  savedWorkspace?: SavedWorkspaceState;
  remoteAccess?: RemoteAccessSettings;
  /** Opt-in: auto-terminate sessions the user closed (hidden tabs) after N idle minutes. Default off. */
  autoReapIdleSessions?: boolean;
  idleReapMinutes?: number;
  /** Whole-interface zoom (Electron zoom factor), 0.8-1.6. Terminal font size is separate. */
  uiScale?: number;
  /** Windows Explorer right-click "Vice ▸ Claude / Codex / AGY / Shell" (default on). */
  explorerContextMenu?: boolean;
  /** The focused pane's chips (account, branch, context) and Prompts / Find live in the status bar instead of the tab bar (default true). */
  paneInfoInStatusBar?: boolean;
  /** Order of the module rail and its folders (see shared/moduleRail.ts). */
  moduleRail?: ModuleRailEntry[];
}

export interface HistoryScanResult {
  items: HistoryItem[];
  folders: WorkspaceFolder[];
  scannedAt: number;
  diagnostics: {
    claudeCount: number;
    agyCount: number;
    codexCount?: number;
    errors: string[];
  };
}

/** An agent CLI Vice can launch and install. */
export type AgentTool = 'claude' | 'codex' | 'agy';

/** Other programs Vice or its modules use and can install. */
export type Requirement = 'node' | 'git' | 'dotnet' | 'python';

export type InstallTarget = AgentTool | Requirement;

export interface ToolInstallInfo {
  tool: InstallTarget;
  found: boolean;
  label: string;
  vendor: string;
  /** The vendor's install script (or the package) Vice would use. */
  url: string;
  docs: string;
  /** Requirements: what it is for. */
  why?: string;
  /** Vice cannot install it here: only the vendor's page (`docs`) helps. */
  manual?: boolean;
  /** Settings names another program for this tool: installing the CLI would not provide it. */
  customCommand?: string;
}

export interface ToolAvailability {
  claude: { found: boolean; path?: string; version?: string };
  agy: { found: boolean; path?: string; version?: string };
  codex?: { found: boolean; path?: string; version?: string };
  shell: { found: boolean; path: string };
}

export interface SessionBufferSnapshot {
  buffer: string;
  seq: number;
  /** PTY size the buffer was rendered at (needed to replay it into an off-screen terminal). */
  cols?: number;
  rows?: number;
}

export interface FeedToolCall {
  name: string;
  summary: string;
  detail?: string;
}

export interface FeedFileRef {
  path: string;
  name: string;
  kind: PreviewFileKind;
  line?: number;
  mediaUrl?: string;
}

/** One piece of an assistant turn, in the order it happened. */
export type FeedPart = { kind: 'text'; text: string } | { kind: 'tool'; tool: FeedToolCall };

export interface FeedMessage {
  id: string;
  /** notice: an automated event shown as a small line (e.g. a background task finished). */
  role: 'user' | 'assistant' | 'terminal' | 'notice';
  text: string;
  timestamp?: number;
  tools?: FeedToolCall[];
  /** Assistant turns: text and tool calls interleaved in their real order (text/tools kept too). */
  parts?: FeedPart[];
  files?: FeedFileRef[];
}

export interface SessionFeedSnapshot {
  source: 'claude-jsonl' | 'terminal-reader';
  messages: FeedMessage[];
  updatedAt: number;
}

/** installer: updates itself in place; portable (zip) and dev (from source) open the release page. */
export type UpdateInstallKind = 'installer' | 'portable' | 'dev';

export interface UpdateCheckResult {
  ok: boolean;
  currentVersion: string;
  latestVersion: string;
  /** Release title. */
  latestTitle?: string;
  /** Release notes (Markdown, trimmed). */
  latestNotes?: string;
  latestDate?: string;
  releaseUrl?: string;
  updateAvailable: boolean;
  installKind: UpdateInstallKind;
  error?: string;
}

export interface ClipboardImageResult {
  hasImage: boolean;
  path?: string;
  name?: string;
  width?: number;
  height?: number;
  previewUrl?: string;
  error?: string;
}

export interface FileInspectResult {
  ok: boolean;
  error?: string;
  path: string;
  name: string;
  ext: string;
  kind: PreviewFileKind;
  size: number;
  mtimeMs: number;
  line?: number;
  mediaUrl?: string;
  textContent?: string;
  truncated?: boolean;
}

export interface PreviewTab {
  id: string;
  path: string;
  name: string;
  kind: PreviewFileKind;
  line?: number;
  reloadNonce: number;
}

/* ============================================================================
   Vice Modules (extensions) — shared contract between main and renderer
   ============================================================================ */

/** Capabilities a module asks for; shown on install. Backend code runs with the user's rights. */
export type ViceModulePermission = 'terminal' | 'notifications' | 'network' | 'filesystem' | 'shell';

/** vice-module.json at the module root. */
export interface ViceModuleManifest {
  /** Unique id: lowercase letters, digits, '.', '-' (e.g. "steampipe" or "dev.ali.steampipe"). */
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  /** Relative path to a png/svg/ico icon inside the module. */
  icon?: string;
  repository?: string;
  /** Minimum Vice version, e.g. ">=0.1.0" (informational for now). */
  engines?: { vice?: string };
  /** Node entry (relative) run in its own utility process. `require('electron')` is a Vice
   *  compatibility layer (ipcMain, BrowserWindow stub, app.getPath, shell, dialog, Notification);
   *  `require('vice')` is the Vice module API. */
  backend?: string;
  /** Module UI shown as a tab (rendered from vice-module://<id>/<entry>). */
  ui?: {
    entry: string;
    /** Optional Electron-style preload (contextBridge + ipcRenderer) run in the tab. */
    preload?: string;
    /** Tab title (defaults to name). */
    title?: string;
    /** Allow several tabs of this module at once (default false: focus the existing one). */
    multiInstance?: boolean;
    /** Opened from the sidebar's New menu, Vice makes a workspace with this terminal on the left
     *  (in the selected folder, started with `args`) and a new tab of the module on the right. The
     *  tab's URL carries `?cwd=…&session=…` (the terminal's session id). */
    companion?: { tool: 'claude' | 'codex' | 'agy' | 'shell'; args?: string[] };
  };
  permissions?: ViceModulePermission[];
  /** Other module ids this module can work with (optional / soft dependencies), e.g. ["agent-tools"].
   *  Offered as opt-in add-ons when installing; the module must work without them. */
  uses?: string[];
  /** Hard dependencies: module id -> version range ("*", "1.2.3", ">=1.2.3", "^1.2.3", "~1.2.3"), max 16.
   *  Installed automatically with the module; the module can't be enabled while one is missing / disabled. */
  requires?: Record<string, string>;
  /** Programs the module runs. Vice offers to install missing ones when the module is installed or opened. */
  needs?: Requirement[];
  /** Start the backend with Vice (and on enable/install) even when no tab is open, for hubs /
   *  services other modules call. Costs memory: use only when needed. Needs a "backend". */
  backgroundStart?: boolean;
  /** Opt-in button in Vice's title bar (left of Vice's own icons) that opens the module's tab.
   *  Needs a "ui". icon defaults to the module icon; title is the tooltip. */
  /** pinned: false = listed in the Modules menu but not pinned to the title bar until the user pins it. */
  titlebar?: { icon?: string; title?: string; pinned?: boolean };
  /** Opt-in: show the module's UI in Vice's phone app (Remote Access). Needs a "ui". Modules
   *  without it never show on the phone. `true` or an object: `readOnly` lists what a read-only
   *  device may still call ("channel" allows the whole channel, "channel:first-arg" one method of
   *  a dispatcher channel, e.g. "api:list"); everything else is refused on read-only devices. */
  mobile?: { readOnly?: string[] };
}

/** A mobile-enabled module, as Vice's phone app lists it. */
export interface RemoteModuleInfo {
  id: string;
  name: string;
  title: string;
  description?: string;
  /** Authenticated icon URL on the Remote Access server, if the module has an icon. */
  iconUrl?: string;
  /** False when the device is read-only and the module allows nothing in read-only mode. */
  usable: boolean;
}

export type ViceModuleRuntimeState = 'stopped' | 'starting' | 'running' | 'crashed';

export interface InstalledModule {
  id: string;
  manifest: ViceModuleManifest;
  /** Absolute module folder. */
  dir: string;
  /** git = installed by Vice from a repository; local = "Load unpacked" dev folder (live). */
  source: 'git' | 'local';
  repo?: string;
  /** Branch / tag / commit the git module was installed from (undefined = default branch). */
  ref?: string;
  /** Installed commit (git modules). */
  commit?: string;
  enabled: boolean;
  installedAt: number;
  state: ViceModuleRuntimeState;
  error?: string;
  /** vice-module://<id>/<icon> or undefined. */
  iconUrl?: string;
  /** Set by checkUpdates(): remote has a newer commit. */
  updateAvailable?: boolean;
  latestCommit?: string;
  /** Present when the manifest asks for a title-bar button (and the module has a UI). */
  titlebar?: { iconUrl?: string; title: string; hidden: boolean };
  /** Set by checkUpdates() for GitHub modules with an update: manifest version at latestCommit. */
  latestVersion?: string;
  /** Only on the value returned by installFromGit / update: what else happened (dependencies
   *  installed / enabled, optional add-ons installed or failed). */
  installNotes?: string[];
}

/** An installed module that hard-requires another one (modules.dependents). */
export interface ModuleDependent {
  id: string;
  name: string;
  enabled: boolean;
  /** The version range it requires (for indirect dependents: of the module in `via`). */
  range: string;
  /** Indirect dependents: the module through which it depends on the queried one. */
  via?: string;
}

/** What happens to a hard dependency when the plan runs. */
export type InstallPlanAction = 'none' | 'install' | 'update' | 'enable';

/** One hard dependency ("requires") of a planned install, resolved recursively. */
export interface InstallPlanRequirement {
  id: string;
  /** Version range from the requiring manifest. */
  range: string;
  /** Id of the module whose manifest requires it (the planned module or another dependency). */
  requiredBy: string;
  /** Installed version (when installed). */
  installedVersion?: string;
  installedEnabled?: boolean;
  /** Installed and the installed version is in range. */
  satisfied: boolean;
  action: InstallPlanAction;
  /** Resolved from the registry (install / update). */
  repo?: string;
  ref?: string;
  name?: string;
  /** Version that will be installed (install / update) or is installed. */
  version?: string;
  description?: string;
  author?: string;
  permissions?: ViceModulePermission[];
  /** On the reviewed (listed) module list. */
  trusted?: boolean;
  iconUrl?: string;
  /** Why this dependency can't be satisfied (makes the plan blocked). */
  error?: string;
}

/** One optional add-on ("uses") offered at install time. */
export interface InstallPlanOptional {
  id: string;
  installed: boolean;
  enabled?: boolean;
  repo?: string;
  ref?: string;
  name?: string;
  version?: string;
  description?: string;
  author?: string;
  permissions?: ViceModulePermission[];
  trusted?: boolean;
  iconUrl?: string;
  /** Can be opted in (not installed, found in the registry, its own dependencies resolvable). */
  available: boolean;
  /** Why it can't be opted in (available === false and not installed). */
  reason?: string;
  /** Hard dependencies of the add-on that would be installed / enabled along with it. */
  alsoInstalls?: Array<{
    id: string;
    name: string;
    version?: string;
    action: InstallPlanAction;
    permissions?: ViceModulePermission[];
    trusted?: boolean;
  }>;
}

/** modules.planInstall(): what installFromGit(repo, ref, { planId }) will do. Valid for 10 minutes. */
export interface InstallPlan {
  planId: string;
  expiresAt: number;
  module: {
    id: string;
    name: string;
    version: string;
    author?: string;
    description?: string;
    repo: string;
    ref?: string;
    commit: string;
    permissions: ViceModulePermission[];
    trusted: boolean;
    iconUrl?: string;
    /** The module is already installed (this plan updates / reinstalls it). */
    update: boolean;
    installedVersion?: string;
    /** Runs npm install (its dependencies' install scripts run too). */
    hasNpmDependencies: boolean;
  };
  /** Hard dependencies, in install order (dependencies first). */
  requires: InstallPlanRequirement[];
  /** Optional add-ons from the manifest's "uses". */
  uses: InstallPlanOptional[];
  /** true when a hard dependency can't be satisfied: installFromGit with this plan rejects. */
  blocked: boolean;
  /** Plan-level problems (cycles, depth, conflicts) in addition to per-row `error`s. */
  errors: string[];
  /** Non-blocking notes (e.g. an installed module requires a version range this update leaves). */
  warnings: string[];
}

export interface InstallFromGitOptions {
  /** A plan from planInstall() for the same repo/ref: skips Vice's native confirmation (the
   *  renderer's install dialog was the confirmation) and installs its dependencies first. */
  planId?: string;
  /** Ids from plan.uses (available) to install after the module. */
  withOptional?: string[];
}

/**
 * Error codes of rejected module operations. Electron IPC only keeps the message, so the code (and
 * data) travel as a trailing "[[vice-code:CODE:{json}]]" tag; parse it with parseModuleOpError()
 * (src/shared/moduleErrors.ts).
 */
export type ModuleOpErrorCode =
  | 'HAS_DEPENDENTS'
  | 'NEEDS_PLAN'
  | 'MISSING_DEPENDENCIES'
  | 'PLAN_EXPIRED'
  | 'PLAN_BLOCKED';

/** One entry of modules/registry.json (the community module list in the Vice repo). */
/**
 * modules/registry.json only lists repositories:
 *   { "modules": [ { "repo": "https://github.com/<owner>/<name>", "ref"?: "<branch|tag>" } ] }
 * Everything else is read from each repo's own vice-module.json (fetched from
 * raw.githubusercontent.com/<owner>/<name>/<ref|HEAD>/vice-module.json), so authors keep their
 * metadata in one place. Entries whose manifest is missing/invalid are returned with valid=false.
 */
export interface RegistryEntry {
  /** Public https GitHub repository URL. */
  repo: string;
  /** Optional branch / tag / commit to install (default: the repo's default branch). */
  ref?: string;
}

export interface RegistryModule {
  /** From the manifest (falls back to the repo name when the manifest can't be read). */
  id: string;
  name: string;
  description?: string;
  author?: string;
  /** Git clone URL (https). */
  repo: string;
  /** Optional branch / tag / commit to install. */
  ref?: string;
  /** Absolute https URL of an icon (raw.githubusercontent.com URL of manifest.icon). */
  icon?: string;
  tags?: string[];
  /** Manifest version at the listed ref. */
  version?: string;
  permissions?: ViceModulePermission[];
  /** Parsed manifest (when valid). */
  manifest?: ViceModuleManifest;
  /** false when the repo/manifest couldn't be fetched or failed validation (not installable). */
  valid?: boolean;
  /** Human-readable reason when valid === false. */
  invalidReason?: string;
  /** listed = in modules/registry.json; community = public repo with the `vice-module` GitHub topic. */
  origin?: 'listed' | 'community';
  /** Community entries: GitHub stars and last push time (ms) from the search result. */
  stars?: number;
  updatedAt?: number;
}

export interface ModuleRegistryResult {
  modules: RegistryModule[];
  /** Where the list came from (URL or bundled file). */
  source: string;
  fetchedAt: number;
  error?: string;
}

/** What the renderer needs to mount a module tab as <webview>. */
export interface ModuleViewInfo {
  id: string;
  title: string;
  src: string;
  partition: string;
  iconUrl?: string;
}

/** A module backend asked Vice to show a file preview / git diff tab (vice.workspace.*). */
export type ModuleWorkspaceRequest =
  /** sessionId: open it next to that terminal (in its workspace), e.g. the agent that asked. */
  | { kind: 'preview'; path: string; line?: number; sessionId?: string }
  | { kind: 'diff'; folder: string }
  /** vice.sessions.focus(): bring that terminal session's tab to front. */
  | { kind: 'session'; id: string }
  /** vice.workspace.openBeside(): the session moves into its own workspace with a tab of the
   *  module on its right, bound to it (?cwd=…&session=…). */
  | { kind: 'companion'; moduleId: string; sessionId: string; cwd: string };

/** vice.activity.*: card / item states (sdk/vice-module.d.ts ActivityStatus). */
export type ActivityStatus = 'running' | 'waiting' | 'done' | 'error' | 'stopped' | 'idle';
export type ActivityItemStatus = 'running' | 'done' | 'error' | 'waiting' | 'stopped';

export interface ActivityItemView {
  id: string;
  label: string;
  detail?: string;
  status: ActivityItemStatus;
  durationMs?: number;
  startedAt?: number;
}

/** An activity card as main validated / sanitized it (what the renderer draws). */
export interface ActivityCardView {
  /** `<moduleId>:<id>`: unique across modules. */
  key: string;
  moduleId: string;
  /** The module's own card id. */
  id: string;
  sessionId?: string;
  title: string;
  subtitle?: string;
  /** Resolved icon (the iconModuleId module's icon or the module's iconDataUrl), a data:image URL. */
  iconUrl?: string;
  status: ActivityStatus;
  /** Newest last, at most 50. */
  items: ActivityItemView[];
  /** Items the module sent beyond the 50 kept. */
  droppedItems: number;
  question?: { id: string; text: string; options: string[]; allowText: boolean; placeholder?: string };
  actions: Array<{ id: string; label: string; kind: 'primary' | 'danger' | 'default' }>;
  autoCollapseMs?: number;
  /** A step list: every step is shown (pending ones as empty circles, finished ones struck through). */
  checklist?: boolean;
  /** Checklist only: the user can check / uncheck steps, reword them and add steps right on the
   *  card. Each change goes to the module as an `item` activity action; the module updates the card. */
  editable?: boolean;
  /** A pin in the card's header (next to collapse / close); the user's click comes to the module as
   *  'vice:pin' / 'vice:unpin'. A pinned card never hides itself when quiet. */
  pinnable?: boolean;
  pinned?: boolean;
  /** An update (refresh) icon in the header, left of the pin; the click comes to the module as
   *  'vice:refresh'. What it updates is up to the module. */
  refreshable?: boolean;
  /** Epoch ms: first shown. */
  createdAt: number;
  /** Epoch ms: when the status last became done / error / stopped (undefined while active). */
  endedAt?: number;
  /** Increases with every change (lets the renderer detect replaced questions etc.). */
  rev: number;
}

export type ActivityEvent =
  | { type: 'upsert'; card: ActivityCardView }
  | { type: 'remove'; keys: string[] };

/** Renderer -> main: what the user did on a card. `dismiss` = the card's close (×) button. */
export interface ActivityActionPayload {
  actionId?: string;
  questionId?: string;
  answer?: string;
  dismiss?: boolean;
  /** Pinnable card: the user pinned (true) or unpinned (false) it. */
  pin?: boolean;
  /** Refreshable card: the user clicked the update icon. */
  refresh?: boolean;
  /** Editable checklist: the user checked / unchecked (toggle), reworded (edit) or added (add) a step. */
  item?: ActivityItemEdit;
}

export interface ActivityItemEdit {
  op: 'toggle' | 'edit' | 'add';
  /** The step (toggle / edit), or the step to add after (add; omitted = at the end). */
  id?: string;
  /** New text (edit / add). */
  text?: string;
}

export interface ModulesAPI {
  list: () => Promise<InstalledModule[]>;
  registry: (force?: boolean) => Promise<ModuleRegistryResult>;
  /** Clone the repo (staged) and resolve its hard / optional dependencies through the registry. */
  planInstall: (repoUrl: string, ref?: string) => Promise<InstallPlan>;
  /** Clone + install (npm deps for Electron ABI) + start. Without a planId main asks the user to
   *  confirm natively (listing required dependencies); with one the plan's dependencies are
   *  installed first and `withOptional` add-ons after. */
  installFromGit: (repoUrl: string, ref?: string, options?: InstallFromGitOptions) => Promise<InstalledModule>;
  /** Folder picker -> add a local (dev) module. null if cancelled. */
  addLocal: () => Promise<InstalledModule | null>;
  /** Folder picker -> scaffold a new module there, then add it as local. null if cancelled. */
  create: () => Promise<InstalledModule | null>;
  /** Rejects with HAS_DEPENDENTS when installed modules require it, unless `cascade` (then they
   *  are uninstalled first). */
  uninstall: (id: string, options?: { cascade?: boolean }) => Promise<void>;
  /** Enabling rejects with MISSING_DEPENDENCIES when a hard dependency is missing / disabled.
   *  Disabling rejects with HAS_DEPENDENTS when enabled modules require it, unless `cascade`. */
  setEnabled: (id: string, enabled: boolean, options?: { cascade?: boolean }) => Promise<InstalledModule>;
  /** Installed modules that require `id` (direct first, then indirect ones with `via`). */
  dependents: (id: string) => Promise<ModuleDependent[]>;
  /** Show / hide the module's title-bar button (user preference). */
  setTitlebarHidden: (id: string, hidden: boolean) => Promise<InstalledModule>;
  checkUpdates: () => Promise<InstalledModule[]>;
  /** Rejects with NEEDS_PLAN when the new version needs dependencies that aren't installed /
   *  enabled: planInstall(repo, ref), show it, then update(id, { planId }). */
  update: (id: string, options?: InstallFromGitOptions) => Promise<InstalledModule>;
  /** Restart the backend and reload open module tabs. */
  reload: (id: string) => Promise<void>;
  getViewInfo: (id: string) => Promise<ModuleViewInfo | null>;
  openFolder: (id: string) => Promise<void>;
  onChanged: (cb: (modules: InstalledModule[]) => void) => () => void;
  /** Backend/module asked Vice to open its tab (e.g. BrowserWindow stub .show()). */
  onOpenRequest: (cb: (payload: { id: string }) => void) => () => void;
  /** Optional (additive): backend asked Vice to close its tab(s) (BrowserWindow stub .close()). */
  onCloseRequest?: (cb: (payload: { id: string }) => void) => () => void;
  /** Optional (additive): a module backend asked to open a preview / git diff tab (main validated the
   *  path) or to focus a terminal session tab. */
  onWorkspaceRequest?: (cb: (req: ModuleWorkspaceRequest) => void) => () => void;
  /** Optional (additive): activity cards (vice.activity.*) currently shown, oldest first. */
  activityList?: () => Promise<ActivityCardView[]>;
  /** Optional (additive): activity cards were created / changed / removed. */
  onActivity?: (cb: (ev: ActivityEvent) => void) => () => void;
  /** Optional (additive): the user clicked a card button / answered its question / closed it. */
  activityAction?: (cardKey: string, payload: ActivityActionPayload) => Promise<void>;
  /** Optional (additive): the user opened the module from a launcher (New menu) for a folder;
   *  its backend gets vice.on('launch', { cwd }). */
  launch?: (id: string, ctx: { cwd?: string; sessionId?: string }) => Promise<void>;
}

export interface TermDeskAPI {
  // Settings & Profiles
  getSettings: () => Promise<AppSettings>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  addProfile: (input: {
    name: string;
    color: string;
    customDir?: string;
    shareConfigFromDefault: boolean;
    apiKey?: string;
  }) => Promise<AppSettings>;
  updateProfile: (id: string, patch: ClaudeProfilePatch) => Promise<AppSettings>;
  deleteProfile: (id: string, removeFiles?: boolean) => Promise<AppSettings>;
  syncProfileConfig: (id: string) => Promise<{ ok: boolean; synced: string[]; errors: string[] }>;
  setActiveProfile: (id: string) => Promise<AppSettings>;

  // Workspaces, Git & History
  pickFolder: () => Promise<string | null>;
  pickFile: () => Promise<string | null>;
  pinFolder: (folderPath: string) => Promise<AppSettings>;
  unpinFolder: (folderPath: string) => Promise<AppSettings>;
  scanHistory: () => Promise<HistoryScanResult>;
  openInExplorer: (folderPath: string) => Promise<void>;
  openLocalPath: (
    targetPath: string,
    reveal?: boolean,
    baseCwd?: string
  ) => Promise<{ ok: boolean; error?: string }>;
  inspectLocalFile: (targetPath: string, baseCwd?: string) => Promise<FileInspectResult>;
  openExternal: (url: string) => Promise<void>;
  getGitStatus: (cwd: string, force?: boolean) => Promise<GitFolderStatus>;
  checkTools: () => Promise<ToolAvailability>;
  /** Looks for one CLI again and says how it would be installed. */
  getToolInstallInfo: (tool: InstallTarget) => Promise<ToolInstallInfo>;
  /** OS Vice runs on; 'web' in a remote browser (settings.hostPlatform has the computer's). */
  platform: string;
  saveTranscript: (defaultFilename: string, content: string) => Promise<{ saved: boolean; path?: string }>;

  // PTY Sessions
  createSession: (req: CreateSessionRequest) => Promise<TerminalSession>;
  listSessions: () => Promise<TerminalSession[]>;
  writeSession: (sessionId: string, data: string) => void;
  /**
   * Phone only: type a prompt and press Enter, with the Enter timed on the PC. Sent from the
   * phone as two writes, text and Enter often reach the PC together over the network, and the
   * agent CLI takes "text\r" in one chunk for a paste (a newline, not a submit).
   */
  submitPrompt?: (sessionId: string, text: string) => void;
  resizeSession: (sessionId: string, cols: number, rows: number) => void;
  renameSession: (sessionId: string, title: string) => Promise<TerminalSession | null>;
  killSession: (sessionId: string) => Promise<void>;
  restartSession: (sessionId: string) => Promise<TerminalSession | null>;
  getSessionBuffer: (sessionId: string) => Promise<SessionBufferSnapshot>;
  getCleanTranscript: (sessionId: string) => Promise<string>;
  getSessionFeed: (sessionId: string) => Promise<SessionFeedSnapshot>;

  // Window controls
  minimizeWindow: () => void;
  maximizeWindow: () => void;
  closeWindow: () => void;
  openNewWindow: () => void;
  quitApp: () => void;
  getPathForFile: (file: File) => string;

  // Remote Access (Cloudflare Tunnel + Local HTTP/WS Bridge)
  getRemoteStatus: () => Promise<RemoteAccessStatus>;
  updateRemoteSettings: (patch: Partial<RemoteAccessSettings>) => Promise<RemoteAccessStatus>;
  startRemoteAccess: () => Promise<RemoteAccessStatus>;
  stopRemoteAccess: () => Promise<RemoteAccessStatus>;
  rotateRemoteToken: () => Promise<RemoteAccessStatus>;
  refreshRemotePairingCode: () => Promise<RemoteAccessStatus>;
  disconnectRemoteDevice: (deviceId?: string) => Promise<RemoteAccessStatus>;
  installCloudflared: () => Promise<{ ok: boolean; path?: string; error?: string }>;
  /** Skip the supervisor's backoff and try to restore the tunnel now. */
  retryRemoteTunnel: () => Promise<RemoteAccessStatus>;
  onRemoteStatus: (cb: (status: RemoteAccessStatus) => void) => () => void;

  // Self-updater (GitHub Releases)
  checkForUpdates: () => Promise<UpdateCheckResult>;
  /** `version`: the release the user saw; `opened`: the release page was opened instead. */
  applyUpdate: (version?: string) => Promise<{ ok: boolean; error?: string; opened?: boolean }>;

  // Clipboard image paste helper (saves clipboard screenshot to %TEMP%\vice-screenshots)
  saveClipboardImage: () => Promise<ClipboardImageResult>;

  // Git Diff & Worktree Manager
  getGitDiffSummary: (cwd: string) => Promise<GitDiffSummary>;
  getGitFileDiff: (cwd: string, filePath: string, staged?: boolean) => Promise<string>;
  gitStageFile: (cwd: string, filePath: string) => Promise<{ ok: boolean; error?: string }>;
  gitUnstageFile: (cwd: string, filePath: string) => Promise<{ ok: boolean; error?: string }>;
  gitDiscardFile: (cwd: string, filePath: string) => Promise<{ ok: boolean; error?: string }>;
  gitCommit: (cwd: string, message: string) => Promise<{ ok: boolean; error?: string }>;
  gitPush: (cwd: string) => Promise<{ ok: boolean; output?: string; error?: string }>;
  gitListWorktrees: (cwd: string) => Promise<GitWorktreeInfo[]>;
  gitCreateWorktree: (
    cwd: string,
    branchName: string
  ) => Promise<{ ok: boolean; path?: string; branch?: string; error?: string }>;
  gitRemoveWorktree: (
    cwd: string,
    worktreePath: string,
    force?: boolean
  ) => Promise<{ ok: boolean; error?: string }>;

  // Live Context Meter & Daily / 5h Usage (0 extra LLM tokens)
  getSessionContextUsage: (sessionId: string) => Promise<SessionContextUsage>;
  /** The history chat a terminal session shows (null = not known yet), for the sidebar highlight. */
  getSessionChatId: (sessionId: string) => Promise<{ tool: 'claude' | 'codex' | 'agy'; chatId: string } | null>;
  getDailyUsageSummary: (force?: boolean) => Promise<DailyUsageSummary>;

  // Project File Explorer & Quick Open (Ctrl+P)
  listProjectDir: (dirPath: string, rootPath?: string) => Promise<ProjectFileEntry[]>;
  searchProjectFiles: (rootPath: string, query: string) => Promise<ProjectFileEntry[]>;

  // Global Full-Text History Search & Chat Deletion
  searchHistoryFullText: (query: string, folderFilter?: string | null) => Promise<FullTextSearchHit[]>;
  permanentlyDeleteHistoryItem: (target: {
    id: string;
    tool: 'claude' | 'agy' | 'codex';
    profileId?: string;
  }) => Promise<{ ok: boolean; deletedFiles: number; error?: string }>;
  purgeExpiredTrash: () => Promise<{ purged: number }>;

  // Webhook Notifications Test
  testWebhook: (url: string) => Promise<{ ok: boolean; error?: string }>;

  // Events
  onSessionData: (
    cb: (payload: { sessionId: string; data: string; seq: number }) => void
  ) => () => void;
  onSessionStatus: (cb: (session: TerminalSession) => void) => () => void;
  onSessionExit: (
    cb: (payload: { sessionId: string; exitCode: number; signal?: number }) => void
  ) => () => void;
  onSessionNotification: (
    cb: (payload: { sessionId: string; kind: 'waiting' | 'done'; title: string; body: string }) => void
  ) => () => void;
  onOpenFolder: (cb: (folderPath: string) => void) => () => void;
  /** Explorer "Vice ▸ <tool>" requests queued in main (pull after bootstrap / on notify). */
  consumeLaunchRequests: () => Promise<
    Array<{ folder: string; tool: ToolKind; run?: { command: string; args: string[] }; title?: string }>
  >;
  onLaunchRequest: (cb: () => void) => () => void;
  /** Vice Modules (extensions). */
  modules: ModulesAPI;
}

declare global {
  interface Window {
    termdesk: TermDeskAPI;
  }
}

/**
 * Secrets (webhookUrl, remoteAccess.authToken, remoteAccess.namedTunnelToken) are never sent
 * to the renderer in clear text. They are returned as SECRET_MASK + last 4 chars (or '' if unset).
 * Any incoming update whose value starts with SECRET_MASK means "unchanged — keep stored value".
 */
export const SECRET_MASK = '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022';
export function isMaskedSecret(v: unknown): boolean {
  return typeof v === 'string' && v.startsWith(SECRET_MASK);
}
export function maskSecret(v: string | undefined | null): string {
  if (!v) return '';
  return SECRET_MASK + v.slice(-4);
}
