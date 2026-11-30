import type { PreviewFileKind } from './filePreview';

export type { PreviewFileKind };

export type ToolKind = 'claude' | 'agy' | 'codex' | 'shell';

export type SessionStatus = 'starting' | 'running' | 'idle' | 'waiting' | 'exited';

export type LayoutMode = 'single' | 'split-h' | 'split-v' | 'grid';

export type TerminalThemeId =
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
}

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
  status: SessionStatus;
  exitCode?: number;
  createdAt: number;
  lastActivityAt: number;
  extraArgs?: string[];
}

export interface CreateSessionRequest {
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
}

export interface PromptSnippet {
  id: string;
  title: string;
  content: string;
  tool: ToolKind | 'all';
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

export type RemoteTunnelMode = 'quick' | 'named' | 'lan';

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
}

export interface RemoteDeviceSession {
  /** Random 256-bit hex id stored in the HttpOnly cookie. */
  id: string;
  userAgent: string;
  ip: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
}

export interface RemoteDeviceInfo {
  id: string;
  userAgent: string;
  ip: string;
  connectedAt: number;
  lastSeenAt: number;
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
  pairedDevices?: Array<Pick<RemoteDeviceSession, 'id' | 'userAgent' | 'ip' | 'createdAt' | 'lastSeenAt'>>;
  /** Expiry (epoch ms) of the current one-time pairing code shown in the QR. */
  pairingExpiresAt?: number;
  /** True when serving plain HTTP on a LAN interface (no TLS). */
  insecureTransport?: boolean;
  /** LAN mode: selectable local interfaces and the currently bound address. */
  lanInterfaces?: Array<{ name: string; address: string; tailscale: boolean }>;
  lanBindAddress?: string;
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
  smoothCursor: boolean;
  notifyOnWaiting: boolean;
  notifyOnDone: boolean;
  soundAlerts: boolean;
  autoRestoreWorkspace: boolean;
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

export interface ToolAvailability {
  claude: { found: boolean; path?: string; version?: string };
  agy: { found: boolean; path?: string; version?: string };
  codex?: { found: boolean; path?: string; version?: string };
  shell: { found: boolean; path: string };
}

export interface SessionBufferSnapshot {
  buffer: string;
  seq: number;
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

export interface FeedMessage {
  id: string;
  role: 'user' | 'assistant' | 'terminal';
  text: string;
  timestamp?: number;
  tools?: FeedToolCall[];
  files?: FeedFileRef[];
}

export interface SessionFeedSnapshot {
  source: 'claude-jsonl' | 'terminal-reader';
  messages: FeedMessage[];
  updatedAt: number;
}

export interface UpdateCheckResult {
  ok: boolean;
  currentSha: string;
  currentShortSha: string;
  latestSha: string;
  latestShortSha: string;
  latestMessage?: string;
  latestDate?: string;
  updateAvailable: boolean;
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

export interface TermDeskAPI {
  // Settings & Profiles
  getSettings: () => Promise<AppSettings>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  addProfile: (input: {
    name: string;
    color: string;
    customDir?: string;
    shareConfigFromDefault: boolean;
  }) => Promise<AppSettings>;
  updateProfile: (
    id: string,
    patch: Partial<Pick<ClaudeProfile, 'name' | 'color' | 'shareConfigFromDefault'>>
  ) => Promise<AppSettings>;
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
  saveTranscript: (defaultFilename: string, content: string) => Promise<{ saved: boolean; path?: string }>;

  // PTY Sessions
  createSession: (req: CreateSessionRequest) => Promise<TerminalSession>;
  listSessions: () => Promise<TerminalSession[]>;
  writeSession: (sessionId: string, data: string) => void;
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
  onRemoteStatus: (cb: (status: RemoteAccessStatus) => void) => () => void;

  // Self-Updater (GitHub main branch)
  checkForUpdates: () => Promise<UpdateCheckResult>;
  applyUpdate: (targetSha?: string) => Promise<{ ok: boolean; error?: string }>;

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
  consumeLaunchRequests: () => Promise<Array<{ folder: string; tool: ToolKind }>>;
  onLaunchRequest: (cb: () => void) => () => void;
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
