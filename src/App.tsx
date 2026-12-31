import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { hk, modKey, primaryKey } from './shared/keys';
import { fileManagerName, hostPlatform, isWindowsHost, shellLabel } from './shared/hostUi';
import { ToolInstallDialog } from './components/ToolInstallDialog';
import { SetupDialog } from './components/SetupDialog';
import { moduleNeeds, REQUIREMENTS } from './shared/requirements';
import './app-shell.css';
import {
  Activity,
  AlertTriangle,
  ArrowUpCircle,
  ArrowDown,
  ArrowUp,
  BellRing,
  Blocks,
  Check,
  ChevronDown,
  Columns2,
  Download,
  ExternalLink,
  EyeOff,
  FileDiff,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  History,
  Keyboard,
  KeyRound,
  Loader2,
  Maximize2,
  Minus,
  Palette,
  Pencil,
  Pin,
  Plus,
  Power,
  Radio,
  RefreshCw,
  Rows2,
  Search,
  Send,
  Settings,
  Smartphone,
  Square,
  Wand2,
  X,
  Zap,
  SquarePlus,
  ArrowRightToLine,
} from 'lucide-react';
import type {
  AppSettings,
  ClaudeProfile,
  CreateSessionRequest,
  DailyUsageSummary,
  GitDiffTab,
  GitFolderStatus,
  HistoryItem,
  InstalledModule,
  ModuleViewInfo,
  PreviewTab,
  PromptSnippet,
  SessionStatus,
  RemoteAccessStatus,
  SavedWorkspaceState,
  TerminalSession,
  TerminalThemeId,
  AgentTool,
  InstallTarget,
  Requirement,
  ToolAvailability,
  ToolInstallInfo,
  ToolKind,
  TrashedChatEntry,
  UpdateCheckResult,
  WorkspaceFolder,
  WorkspacePreset,
} from './shared/types';
import {
  activateTab,
  collectAllTabIds,
  collectLeaves,
  collectVisibleSessionIds,
  createDualDock,
  createEmptyDock,
  createLeaf,
  dockTabAt,
  findLeafById,
  findLeafByTab,
  genDockId,
  moveTabToGroup,
  placeTabInDock,
  reconcileDockTabs,
  removeTab,
  sanitizeDockTree,
  undockLeaf,
  updateSplitSizes,
  type DockDropZone,
  type DockLeaf,
  type DockNode,
} from './shared/dockTree';
import { findRelocationCandidate, Sidebar } from './components/Sidebar';
import { SidebarRail } from './components/SidebarRail';
import type { ModuleRailEntry } from './shared/moduleRail';
import { STATUSBAR_PANE_SLOT_ID, TABBAR_ACTIONS_ID, TerminalPane } from './components/TerminalPane';
import { PreviewFileIcon, PreviewPane } from './components/PreviewPane';
import { GitDiffPane } from './components/GitDiffPane';
import { DockLayout, type PersistentPlacement } from './components/DockLayout';
import { WorkspaceBar } from './components/WorkspaceBar';
import {
  adoptTabs,
  createWorkspace,
  inactiveWorkspaceOfTab,
  initialWorkspaces,
  nextWorkspaceName,
  pruneWorkspace,
  removeTabFromWorkspace,
  sanitizeWorkspaces,
  tabsOfOtherWorkspaces,
  withDefaultWorkspace,
  workspaceShortcuts,
  DEFAULT_WORKSPACE_NAME,
  type DockWorkspace,
  type WorkspacesState,
} from './shared/workspaces';
import { ActivityCards } from './components/ActivityCards';
import {
  getModulesApi,
  ModuleIcon,
  moduleErrorText,
  moduleHasUi,
  ModulePane,
  moduleStateKey,
  moduleStateLabel,
  moduleTitle,
} from './components/ModulePane';
import { ModuleLibrary } from './components/ModuleLibrary';
import { AccountsModal } from './components/AccountsModal';
import { SettingsModal } from './components/SettingsModal';
import { RemoteAccessModal } from './components/RemoteAccessModal';
import { CommandPalette } from './components/CommandPalette';
import { NewTabModal } from './components/NewTabModal';
import { ViceLogo } from './components/ViceLogo';
import { AgyIcon, ClaudeIcon, CodexIcon, ShellIcon, ToolLogo } from './components/ToolIcons';
import {
  getAllThemes,
  getTerminalTheme,
  setCustomThemes,
  setThemeDraft,
  themeRegistryVersion,
} from './shared/themes';
import type { TerminalThemePreset } from './shared/themes';
import type { CustomThemeDef } from './shared/customThemes';
import { ThemeEditor } from './components/ThemeEditor';
import { isRemoteBrowserMode } from './remote/webTransport';
import { buildChatTitleMap, resolveChatTitle, sessionTabTitle } from './shared/chatTitle';

function playSoftChime(kind: 'waiting' | 'done'): void {
  try {
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = kind === 'waiting' ? [587.33, 880] : [523.25, 659.25];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.11);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.06, now + idx * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.24);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.26);
    });
    window.setTimeout(() => ctx.close().catch(() => {}), 700);
  } catch {
    // ignore audio errors
  }
}

function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

const EMPTY_SNIPPETS: PromptSnippet[] = [];

function formatResetCountdown(resetsAt?: number): string {
  if (!resetsAt) return '';
  const diffMs = resetsAt - Date.now();
  if (diffMs <= 60_000) return 'soon';
  const totalMins = Math.ceil(diffMs / 60_000);
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  return `${mins}m`;
}

const TOOL_LABEL: Record<ToolKind, string> = {
  claude: 'Claude',
  agy: 'AGY',
  codex: 'Codex',
  shell: 'Shell',
};

const STATUS_LABEL: Record<SessionStatus, string> = {
  starting: 'Starting…',
  running: 'Working',
  idle: 'Idle · ready for input',
  waiting: 'Waiting for you',
  exited: 'Exited',
};

function folderBaseName(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, '');
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed || p;
}

function parentDirOf(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, '');
  const idx = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  return idx > 0 ? trimmed.slice(0, idx) : trimmed;
}

function sameFolder(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const norm = (v: string) => v.replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();
  return norm(a) === norm(b);
}

function formatRelativeTime(ts: number): string {
  if (!ts) return '';
  const diff = Date.now() - ts;
  if (diff < 60_000) return 'just now';
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

// Per-window pane-group layout for renderer reloads (sessions survive in main, ids stay valid).
const DOCK_LAYOUT_KEY = 'vice.dockLayout.v1';

function writeSessionDockLayout(tree: DockNode, focusedLeafId: string, hidden: Set<string>): void {
  try {
    sessionStorage.setItem(
      DOCK_LAYOUT_KEY,
      JSON.stringify({ tree, focusedLeafId, hidden: Array.from(hidden) })
    );
  } catch {
    // storage unavailable: a reload then falls back to one group
  }
}

// Workspaces of this window (each with its own layout), for renderer reloads.
const WORKSPACES_KEY = 'vice.workspaces.v1';

function writeSessionWorkspaces(state: WorkspacesState): void {
  try {
    sessionStorage.setItem(WORKSPACES_KEY, JSON.stringify(state));
  } catch {
    // storage unavailable: a reload then shows one workspace
  }
}

function readSessionWorkspaces(): WorkspacesState | null {
  try {
    const raw = sessionStorage.getItem(WORKSPACES_KEY);
    return raw ? sanitizeWorkspaces(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

/** `excluded`: live tabs that belong to another workspace (never adopted into this layout). */
function readSessionDockLayout(
  liveIds: string[],
  excluded: Set<string> = new Set()
): { tree: DockNode; focusedLeafId: string; hidden: Set<string> } | null {
  try {
    const raw = sessionStorage.getItem(DOCK_LAYOUT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { tree?: unknown; focusedLeafId?: unknown; hidden?: unknown };
    const base = sanitizeDockTree(parsed.tree);
    if (!base) return null;
    const live = new Set(liveIds);
    const hidden = new Set(
      (Array.isArray(parsed.hidden) ? parsed.hidden : []).filter(
        (id): id is string => typeof id === 'string' && live.has(id)
      )
    );
    const own = liveIds.filter((id) => !excluded.has(id));
    const known = new Set(own.filter((id) => !hidden.has(id)));
    const tree = reconcileDockTabs(base, known, own, null);
    const leaves = collectLeaves(tree);
    if (leaves.every((l) => l.tabs.length === 0) && known.size > 0) return null;
    const focusedLeafId =
      typeof parsed.focusedLeafId === 'string' && findLeafById(tree, parsed.focusedLeafId)
        ? parsed.focusedLeafId
        : leaves[0]?.id || '';
    return { tree, focusedLeafId, hidden };
  } catch {
    return null;
  }
}

// Open module / Library tabs of this window, for renderer reloads (like the dock layout above).
const MODULE_TABS_KEY = 'vice.moduleTabs.v1';
/** Dock tab id of the (single) Module Library tab. */
const LIBRARY_TAB_ID = 'library:modules';

interface ModuleTabState {
  id: string;
  moduleId: string;
  /** From ModuleViewInfo once the pane resolved it. */
  title?: string;
  iconUrl?: string;
  /** Opened with a companion terminal: passed to the tab as ?cwd=…&session=… */
  context?: { cwd?: string; sessionId?: string };
}

/** "Crew · my-project" */
function companionWorkspaceName(mod: InstalledModule, cwd: string): string {
  const base = cwd ? cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() : '';
  return base ? `${moduleTitle(mod)} · ${base}` : moduleTitle(mod);
}

function isModuleTabId(id: string): boolean {
  return id.startsWith('module:');
}

function readSessionModuleTabs(): { tabs: ModuleTabState[]; library: boolean; seq: number } {
  try {
    const raw = sessionStorage.getItem(MODULE_TABS_KEY);
    if (!raw) return { tabs: [], library: false, seq: 0 };
    const parsed = JSON.parse(raw) as { tabs?: unknown; library?: unknown; seq?: unknown };
    const tabs = (Array.isArray(parsed.tabs) ? parsed.tabs : [])
      .filter(
        (t): t is ModuleTabState =>
          Boolean(t) &&
          typeof (t as ModuleTabState).id === 'string' &&
          isModuleTabId((t as ModuleTabState).id) &&
          typeof (t as ModuleTabState).moduleId === 'string'
      )
      .map((t) => {
        const ctx = (t as ModuleTabState).context;
        const context =
          ctx && typeof ctx === 'object'
            ? {
                ...(typeof ctx.cwd === 'string' ? { cwd: ctx.cwd } : {}),
                ...(typeof ctx.sessionId === 'string' ? { sessionId: ctx.sessionId } : {}),
              }
            : undefined;
        return { id: t.id, moduleId: t.moduleId, title: typeof t.title === 'string' ? t.title : undefined, ...(context ? { context } : {}) };
      });
    return { tabs, library: parsed.library === true, seq: Number(parsed.seq) || tabs.length };
  } catch {
    return { tabs: [], library: false, seq: 0 };
  }
}

function writeSessionModuleTabs(tabs: ModuleTabState[], library: boolean, seq: number): void {
  try {
    sessionStorage.setItem(
      MODULE_TABS_KEY,
      JSON.stringify({ tabs: tabs.map((t) => ({ id: t.id, moduleId: t.moduleId, title: t.title })), library, seq })
    );
  } catch {
    // storage unavailable
  }
}

/** `:root{…}` block of the active theme's tokens, injected into module webviews. */
function buildModuleThemeCss(vars: Record<string, string>, isLight: boolean): string {
  const decl = Object.entries(vars)
    .map(([k, v]) => `${k}:${v}`)
    .join(';');
  return `:root{${decl};color-scheme:${isLight ? 'light' : 'dark'}}`;
}

/** DOM id of a pane group's action slot (its active pane portals its header actions there). */
function groupSlotId(leafId: string): string {
  return `${TABBAR_ACTIONS_ID}-${leafId}`;
}

/** Scrolls only the tab strip itself (scrollIntoView could also nudge overflow:hidden ancestors). */
function scrollTabIntoStrip(host: HTMLElement, el: HTMLElement): void {
  const hostRect = host.getBoundingClientRect();
  const tabRect = el.getBoundingClientRect();
  if (tabRect.left < hostRect.left) {
    host.scrollLeft -= hostRect.left - tabRect.left + 8;
  } else if (tabRect.right > hostRect.right) {
    host.scrollLeft += tabRect.right - hostRect.right + 8;
  }
}

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

type LaunchNewOpts = {
  tool: ToolKind;
  cwd: string;
  extraArgs?: string[];
  continueLatest?: boolean;
  profileId?: string;
  inNewPane?: boolean;
  targetLeafId?: string;
  run?: { command: string; args: string[] };
  title?: string;
};

type StatusDensity = 'full' | 'compact' | 'tight' | 'min';

const START_TOOLS: Array<{ tool: ToolKind; label: string; hint: string; key: string }> = [
  { tool: 'claude', label: 'Claude', hint: 'Claude Code', key: '1' },
  { tool: 'agy', label: 'AGY', hint: 'Antigravity', key: '2' },
  { tool: 'codex', label: 'Codex', hint: 'OpenAI Codex', key: '3' },
  { tool: 'shell', label: 'Shell', hint: 'Plain terminal', key: '4' },
];

const START_SHORTCUTS: Array<{ keys: string[]; label: string }> = [
  { keys: [hk('Ctrl'), 'K'], label: 'Command palette' },
  { keys: [hk('Ctrl'), 'Shift', 'T'], label: 'New tab' },
  { keys: [hk('Ctrl'), 'Shift', 'P'], label: 'Find file' },
  { keys: [hk('Ctrl'), 'Tab'], label: 'Next tab in pane' },
  { keys: [hk('Ctrl'), '1–9'], label: 'Jump to tab in pane' },
  { keys: [hk('Alt'), 'W'], label: 'Next waiting session' },
  { keys: [hk('Ctrl'), 'Shift', 'Z'], label: 'Maximize pane' },
  { keys: [hk('Ctrl'), 'Shift', 'B'], label: 'Broadcast prompt' },
  { keys: [hk('Ctrl'), '\\'], label: 'Toggle sidebar' },
  { keys: [hk('Ctrl'), '+ / −'], label: 'Font size' },
];

/** The CLI is not installed and the user did not (or could not) install it. */
class ToolMissingError extends Error {
  constructor(tool: string) {
    super(`${tool} is not installed.`);
  }
}

function greetingForNow(): string {
  const h = new Date().getHours();
  if (h < 5) return 'Working late';
  if (h < 12) return 'Good morning';
  if (h < 18) return 'Good afternoon';
  return 'Good evening';
}

interface StartPageProps {
  leafId: string;
  folders: WorkspaceFolder[];
  selectedFolder: string | null;
  historyItems: HistoryItem[];
  chatAliases: Record<string, string>;
  trashedChats: TrashedChatEntry[];
  backgroundSessions: TerminalSession[];
  activeProfile: ClaudeProfile;
  tools: ToolAvailability | null;
  isScanning: boolean;
  onLaunch: (tool: ToolKind, cwd: string, leafId: string) => void;
  onSelectFolder: (path: string) => void;
  onAddFolder: () => void;
  onResume: (item: HistoryItem) => void;
  onFocusSession: (id: string) => void;
  onOpenPalette: () => void;
  /** Enabled modules with a tab UI (start page "Modules" row). */
  modules: InstalledModule[];
  onOpenModule?: (moduleId: string, leafId: string) => void;
  onOpenLibrary?: () => void;
  onRelocateFolder: (fromPath: string, to: WorkspaceFolder) => void;
}

/** Launchpad shown in the (single, empty) dock pane when nothing is docked. */
function StartPage({
  leafId,
  folders,
  selectedFolder,
  historyItems,
  chatAliases,
  trashedChats,
  backgroundSessions,
  activeProfile,
  tools,
  isScanning,
  onLaunch,
  onSelectFolder,
  onAddFolder,
  onResume,
  onFocusSession,
  onOpenPalette,
  modules,
  onOpenModule,
  onOpenLibrary,
  onRelocateFolder,
}: StartPageProps) {
  const launchCwd = selectedFolder || '';
  const launchFolderMissing = Boolean(
    launchCwd && folders.some((f) => f.missing && sameFolder(f.path, launchCwd))
  );
  const relocation = useMemo(
    () => (launchFolderMissing ? findRelocationCandidate({ path: launchCwd }, folders) : null),
    [launchFolderMissing, launchCwd, folders]
  );

  const recentProjects = useMemo(() => {
    const sorted = folders.filter((f) => !f.missing).sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return (b.lastActivityAt || 0) - (a.lastActivityAt || 0);
    });
    return sorted.slice(0, 6);
  }, [folders]);

  const recentChats = useMemo(() => {
    const trashed = new Set(trashedChats.map((t) => `${t.tool}:${t.id}`));
    return historyItems
      .filter((h) => !trashed.has(`${h.tool}:${h.id}`))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, 6);
  }, [historyItems, trashedChats]);

  // 1–4 launch a tool while the start page is showing (never while typing in an input or a modal).
  const launchRef = useRef({ onLaunch, launchCwd, leafId });
  launchRef.current = { onLaunch, launchCwd, leafId };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.repeat) return;
      if (isTypingTarget(e.target)) return;
      if (document.querySelector('.modal-backdrop, [role="dialog"], .term-context-menu')) return;
      const entry = START_TOOLS.find((t) => t.key === e.key);
      if (!entry) return;
      e.preventDefault();
      const cur = launchRef.current;
      cur.onLaunch(entry.tool, cur.launchCwd, cur.leafId);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const toolMissing = (tool: ToolKind): boolean => {
    if (!tools) return false;
    if (tool === 'claude') return !tools.claude.found;
    if (tool === 'agy') return !tools.agy.found;
    if (tool === 'codex') return tools.codex ? !tools.codex.found : false;
    return false;
  };

  return (
    <div className="start-page">
      <div className="start-inner">
        <header className="start-hero">
          <div className="start-hero-logo">
            <ViceLogo size={34} />
          </div>
          <div className="start-hero-text">
            <h1>{greetingForNow()}</h1>
            <p>
              Launch in{' '}
              {launchCwd ? (
                <span
                  className={`start-cwd-pill ${launchFolderMissing ? 'is-missing' : ''}`}
                  title={launchFolderMissing ? `${launchCwd}\nThis folder no longer exists` : launchCwd}
                >
                  {launchFolderMissing ? <AlertTriangle size={11} /> : <Folder size={11} />}
                  {folderBaseName(launchCwd)}
                  {launchFolderMissing && <span className="start-cwd-missing">not found</span>}
                </span>
              ) : (
                <span className="start-cwd-pill muted">home folder</span>
              )}
              {launchFolderMissing && relocation ? (
                <span className="start-hero-sub">
                  {' '}
                  · moved?{' '}
                  <button
                    className="start-inline-link"
                    title={`Switch to ${relocation.path}`}
                    onClick={() => onRelocateFolder(launchCwd, relocation)}
                  >
                    Use {relocation.path}
                  </button>
                </span>
              ) : (
                <span className="start-hero-sub"> · pick a project below to change</span>
              )}
            </p>
          </div>
          <button className="start-palette-btn" onClick={onOpenPalette} title="Command palette">
            <Search size={12} />
            <span>Search everything</span>
            <span className="kbd">{hk('Ctrl K')}</span>
          </button>
        </header>

        <section className="start-launch-grid" aria-label="Start a session">
          {START_TOOLS.map((t) => {
            const missing = toolMissing(t.tool);
            return (
              <button
                key={t.tool}
                className={`start-launch-card tool-${t.tool} ${missing ? 'is-missing' : ''}`}
                onClick={() => onLaunch(t.tool, launchCwd, leafId)}
                title={
                  missing
                    ? `${t.hint} is not installed — click to download it`
                    : `Start ${t.hint}${launchCwd ? ` in ${launchCwd}` : ''} (${t.key})`
                }
              >
                <span className="start-launch-icon">
                  <ToolLogo tool={t.tool} size={18} />
                </span>
                <span className="start-launch-text">
                  <span className="start-launch-name">{t.label}</span>
                  <span className="start-launch-hint">
                    {missing
                      ? 'Not installed · get it'
                      : t.tool === 'claude'
                        ? activeProfile.name
                        : t.hint}
                  </span>
                </span>
                <span className="kbd start-launch-key">{t.key}</span>
              </button>
            );
          })}
        </section>

        {modules.length > 0 && onOpenModule ? (
          <section className="start-section" aria-label="Modules">
            <div className="start-section-head">
              <span>
                <Blocks size={12} /> Modules
              </span>
              {onOpenLibrary && (
                <button className="start-link-btn" onClick={onOpenLibrary} title="Open the Module Library">
                  Browse modules
                </button>
              )}
            </div>
            <div className="start-module-grid">
              {modules.slice(0, 8).map((m) => (
                <button
                  key={m.id}
                  className="start-module-card"
                  onClick={() => onOpenModule(m.id, leafId)}
                  title={`Open ${m.manifest.name}${m.manifest.description ? `\n${m.manifest.description}` : ''}`}
                >
                  <ModuleIcon id={m.id} iconUrl={m.iconUrl} size={28} />
                  <span className="start-module-text">
                    <span className="start-module-name">{m.manifest.ui?.title || m.manifest.name}</span>
                    <span className="start-module-sub">
                      {m.state === 'crashed'
                        ? 'Crashed — open to restart'
                        : m.manifest.description || m.manifest.author || `v${m.manifest.version}`}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </section>
        ) : (
          onOpenLibrary && (
            <button className="start-link-btn start-modules-link" onClick={onOpenLibrary}>
              <Blocks size={12} /> Browse modules
            </button>
          )
        )}

        {backgroundSessions.length > 0 && (
          <section className="start-section">
            <div className="start-section-head">
              <span>Running in background</span>
              <span className="start-section-count">{backgroundSessions.length}</span>
            </div>
            <div className="start-bg-list">
              {backgroundSessions.slice(0, 8).map((s) => (
                <button
                  key={s.id}
                  className={`start-bg-item st-${s.status}`}
                  onClick={() => onFocusSession(s.id)}
                  title={`${s.title}\n${STATUS_LABEL[s.status]}\n${s.cwd}`}
                >
                  <span className={`tab-tool-badge solid tool-${s.tool} st-${s.status}`}>
                    <ToolLogo tool={s.tool} size={12} />
                    <span className="tab-status-dot" />
                  </span>
                  <span className="start-bg-title">{s.title}</span>
                  <span className="start-bg-status">{STATUS_LABEL[s.status]}</span>
                </button>
              ))}
            </div>
          </section>
        )}

        <div className="start-columns">
          <section className="start-section">
            <div className="start-section-head">
              <span>Recent projects</span>
              <button className="start-link-btn" onClick={onAddFolder} title="Pin a folder">
                <FolderPlus size={12} /> Add folder
              </button>
            </div>
            {recentProjects.length === 0 ? (
              <div className="start-empty-note">
                {isScanning ? 'Scanning your history…' : 'No projects yet — add a folder to get started.'}
              </div>
            ) : (
              <div className="start-list">
                {recentProjects.map((f) => {
                  const isSelected = sameFolder(f.path, selectedFolder);
                  return (
                    <div
                      key={f.path}
                      role="button"
                      tabIndex={0}
                      className={`start-row ${isSelected ? 'is-selected' : ''}`}
                      onClick={() => onSelectFolder(f.path)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onSelectFolder(f.path);
                        }
                      }}
                      title={`${f.path}\nClick to make this the launch folder`}
                    >
                      <span className="start-row-icon">
                        {f.pinned ? <Pin size={12} /> : <Folder size={12} />}
                      </span>
                      <span className="start-row-main">
                        <span className="start-row-title">{f.name || folderBaseName(f.path)}</span>
                        <span className="start-row-sub">{parentDirOf(f.path)}</span>
                      </span>
                      <span className="start-row-meta">
                        {f.lastActivityAt ? formatRelativeTime(f.lastActivityAt) : ''}
                      </span>
                      <span className="start-row-actions">
                        {START_TOOLS.map((t) => (
                          <button
                            key={t.tool}
                            className="start-row-launch"
                            title={`Start ${t.label} in ${f.name || folderBaseName(f.path)}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectFolder(f.path);
                              onLaunch(t.tool, f.path, leafId);
                            }}
                          >
                            <ToolLogo tool={t.tool} size={12} />
                          </button>
                        ))}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="start-section">
            <div className="start-section-head">
              <span>Recent chats</span>
              {isScanning && <Loader2 size={12} className="spin start-head-spin" />}
            </div>
            {recentChats.length === 0 ? (
              <div className="start-empty-note">
                {isScanning ? 'Scanning your history…' : 'Chats you have with Claude, AGY or Codex show up here.'}
              </div>
            ) : (
              <div className="start-list">
                {recentChats.map((h) => {
                  const title =
                    resolveChatTitle(h.title || '', h.cwd || '', chatAliases[`${h.tool}:${h.id}`] || '', h.preview).text ||
                    'Untitled chat';
                  return (
                    <button
                      key={`${h.tool}:${h.id}:${h.profileId || ''}`}
                      className="start-row"
                      onClick={() => onResume(h)}
                      title={`Resume “${title}”\n${h.cwd}${h.preview ? `\n\n${h.preview.slice(0, 220)}` : ''}`}
                    >
                      <span className={`start-row-icon tool tool-${h.tool}`}>
                        <ToolLogo tool={h.tool} size={12} />
                      </span>
                      <span className="start-row-main">
                        <span className="start-row-title">{title}</span>
                        <span className="start-row-sub">
                          {h.cwd ? folderBaseName(h.cwd) : 'Unknown folder'}
                          {h.gitBranch ? ` · ${h.gitBranch}` : ''}
                          {typeof h.messageCount === 'number' ? ` · ${h.messageCount} msgs` : ''}
                        </span>
                      </span>
                      <span className="start-row-meta">{formatRelativeTime(h.updatedAt)}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        <section className="start-section start-shortcuts">
          <div className="start-section-head">
            <span>
              <Keyboard size={12} /> Keyboard
            </span>
            <span className="start-section-hint">Drag tabs onto any pane edge to split</span>
          </div>
          <div className="start-shortcut-grid">
            {START_SHORTCUTS.map((sc) => (
              <div key={sc.label} className="start-shortcut">
                <span className="start-shortcut-label">{sc.label}</span>
                <span className="start-shortcut-keys">
                  {sc.keys.map((k) => (
                    <span key={k} className="kbd">
                      {k}
                    </span>
                  ))}
                </span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}

interface ToastItem {
  id: string;
  sessionId: string;
  kind: 'waiting' | 'done';
  title: string;
  body: string;
  /** Optional one-click follow-up (e.g. "Switch & start"). */
  action?: { label: string; run: () => void };
}

export default function App() {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [tools, setTools] = useState<ToolAvailability | null>(null);
  const toolsRef = useRef<ToolAvailability | null>(null);
  toolsRef.current = tools;
  const [installPrompt, setInstallPrompt] = useState<{
    info: ToolInstallInfo;
    answer: (install: boolean) => void;
  } | null>(null);
  /** Installs asked for or running: a second launch of the same tool waits for the first. */
  const pendingInstallsRef = useRef(new Map<InstallTarget, Promise<boolean>>());
  /** Requirements the user was asked about since the start: "Not now" is not asked again. */
  const askedRequirementsRef = useRef(new Set<Requirement>());
  const [setupPrompt, setSetupPrompt] = useState<{
    items: ToolInstallInfo[];
    preselected: InstallTarget[];
    answer: (install: InstallTarget[]) => void;
  } | null>(null);
  /** Install tabs being waited for: session id -> told the exit code (null = tab closed). */
  const installExitRef = useRef(new Map<string, (exitCode: number | null) => void>());
  const [folders, setFolders] = useState<WorkspaceFolder[]>([]);
  const [historyItems, setHistoryItems] = useState<HistoryItem[]>([]);
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [selectedFolderGit, setSelectedFolderGit] = useState<GitFolderStatus | null>(null);
  const [isScanning, setIsScanning] = useState(false);

  const [sessions, setSessions] = useState<TerminalSession[]>([]);
  const [hiddenTabIds, setHiddenTabIds] = useState<Set<string>>(() => new Set());
  const [previewTabs, setPreviewTabs] = useState<PreviewTab[]>([]);
  const [gitDiffTabs, setGitDiffTabs] = useState<GitDiffTab[]>([]);
  const [dockTree, setDockTree] = useState<DockNode>(() => createEmptyDock());
  // Workspaces: each has its own layout; the active one's layout is `dockTree` (its entry in the
  // list is a snapshot refreshed on switch). Tabs of other workspaces stay mounted, hidden.
  const [workspaces, setWorkspaces] = useState<WorkspacesState>(() => initialWorkspaces());
  const workspacesRef = useRef(workspaces);
  workspacesRef.current = workspaces;
  workspaceShortcuts.enabled = workspaces.list.length > 1;
  const previewSeqRef = useRef(0);
  const gitDiffSeqRef = useRef(0);

  // Vice Modules: installed list (from main), open module tabs and the Library tab
  const modulesApi = useMemo(() => (isRemoteBrowserMode() ? null : getModulesApi()), []);
  const [installedModules, setInstalledModules] = useState<InstalledModule[]>([]);
  const [modulesLoaded, setModulesLoaded] = useState(false);
  const [moduleTabs, setModuleTabs] = useState<ModuleTabState[]>([]);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [libraryFocus, setLibraryFocus] = useState<{ id: string | null; nonce: number }>({
    id: null,
    nonce: 0,
  });
  const moduleSeqRef = useRef(0);
  // True once main answered list() / onChanged (a failed list() must not close restored tabs)
  const modulesListOkRef = useRef(false);
  const [focusedLeafId, setFocusedLeafId] = useState<string>('');
  const [zoomedLeafId, setZoomedLeafId] = useState<string | null>(null);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  // Open/close motion: the sidebar slides and fades (compositor only). The panes resize once,
  // not every frame (a width animation would resize every terminal ~10 times).
  const [sidebarShown, setSidebarShown] = useState(true);
  const [sidebarMotion, setSidebarMotion] = useState<'enter' | 'leave' | null>(null);
  const sidebarMountedAtRef = useRef(Date.now());
  useEffect(() => {
    // startup (the saved open/closed state arriving): no motion
    if (Date.now() - sidebarMountedAtRef.current < 1500) {
      setSidebarShown(sidebarOpen);
      setSidebarMotion(null);
      return;
    }
    if (sidebarOpen) {
      setSidebarShown(true);
      setSidebarMotion('enter');
      const t = window.setTimeout(() => setSidebarMotion(null), 200);
      return () => window.clearTimeout(t);
    }
    setSidebarMotion('leave');
    const t = window.setTimeout(() => {
      setSidebarShown(false);
      setSidebarMotion(null);
    }, 150);
    return () => window.clearTimeout(t);
  }, [sidebarOpen]);
  const [sidebarWidth, setSidebarWidth] = useState(280);
  const [isResizingSidebar, setIsResizingSidebar] = useState(false);

  const [dailyUsage, setDailyUsage] = useState<DailyUsageSummary | null>(null);
  const [usagePopoverOpen, setUsagePopoverOpen] = useState(false);
  const usageMenuRef = useRef<HTMLDivElement | null>(null);

  const [brandMenuOpen, setBrandMenuOpen] = useState(false);
  const brandMenuRef = useRef<HTMLDivElement | null>(null);
  const [accountDropdownOpen, setAccountDropdownOpen] = useState(false);
  const [themePopoverOpen, setThemePopoverOpen] = useState(false);
  const themeMenuRef = useRef<HTMLDivElement | null>(null);
  /** Theme Maker drawer: edit a custom theme (editingId) or start a new one from baseId. */
  const [themeMaker, setThemeMaker] = useState<{ editingId?: string; baseId: string; key: number } | null>(null);
  const [themeDraft, setThemeDraftState] = useState<TerminalThemePreset | null>(null);
  const [accountsModalOpen, setAccountsModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [remoteModalOpen, setRemoteModalOpen] = useState(false);
  const [remoteStatus, setRemoteStatus] = useState<RemoteAccessStatus | null>(null);
  const remoteReconnecting = Boolean(remoteStatus?.running && remoteStatus.tunnelState === 'reconnecting');
  const remoteLive = Boolean(remoteStatus?.running && !remoteReconnecting);
  const [updatePopoverOpen, setUpdatePopoverOpen] = useState(false);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateApplying, setUpdateApplying] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [updateApplyMessage, setUpdateApplyMessage] = useState<string | null>(null);
  const updateMenuRef = useRef<HTMLDivElement | null>(null);
  const [newTabModalOpen, setNewTabModalOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteMode, setPaletteMode] = useState<'all' | 'files'>('all');
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const isRemoteBrowser = isRemoteBrowserMode();

  // Inline tab renaming
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  // Tab context menu (for explicit Hide vs Terminate & Quick Split)
  const [tabMenu, setTabMenu] = useState<{ sessionId: string; x: number; y: number } | null>(null);
  const tabMenuRef = useRef<HTMLDivElement | null>(null);

  // Tab drag-and-drop state
  // Insertion point while a tab is dragged over a group's strip (index into that group's tabs)
  const [stripDrop, setStripDrop] = useState<{ leafId: string; index: number } | null>(null);
  const [dragOverEmptyLeafId, setDragOverEmptyLeafId] = useState<string | null>(null);

  // Tabs playing their close animation (the real close/hide runs once it finishes).
  const [closingTabIds, setClosingTabIds] = useState<Set<string>>(() => new Set());
  const closingTabIdsRef = useRef<Set<string>>(new Set());

  // Status bar: width-driven density (progressively hides lower-priority items)
  const statusBarRef = useRef<HTMLElement | null>(null);
  const [statusDensity, setStatusDensity] = useState<StatusDensity>('full');
  const [statusGit, setStatusGit] = useState<{ cwd: string; git: GitFolderStatus | null } | null>(
    null
  );

  // Broadcast Multi-Prompt Composer
  const [broadcastOpen, setBroadcastOpen] = useState(false);
  const [broadcastText, setBroadcastText] = useState('');
  const [broadcastScope, setBroadcastScope] = useState<'visible' | 'all'>('visible');
  const [broadcastAutoEnter, setBroadcastAutoEnter] = useState(true);
  const broadcastInputRef = useRef<HTMLTextAreaElement | null>(null);

  // Workspace restore banner
  const [pendingRestore, setPendingRestore] = useState<SavedWorkspaceState | null>(null);
  const [restoringWorkspace, setRestoringWorkspace] = useState(false);
  const bootstrappedRef = useRef(false);

  const accountMenuRef = useRef<HTMLDivElement | null>(null);

  const leaves = useMemo(() => collectLeaves(dockTree), [dockTree]);
  const visibleSessionIds = useMemo(() => collectVisibleSessionIds(dockTree), [dockTree]);
  const visibleSessionSet = useMemo(() => new Set(visibleSessionIds), [visibleSessionIds]);

  const activeLeaf = useMemo(() => {
    if (focusedLeafId) {
      const found = findLeafById(dockTree, focusedLeafId);
      if (found) return found;
    }
    return leaves[0] || null;
  }, [dockTree, focusedLeafId, leaves]);

  const focusedSessionId = activeLeaf?.sessionId || null;

  const openTabSessions = useMemo(
    () => sessions.filter((s) => !hiddenTabIds.has(s.id)),
    [sessions, hiddenTabIds]
  );

  // Latest refs for clean, pure state transitions
  const sessionsRef = useRef(sessions);
  const foldersRef = useRef(folders);
  foldersRef.current = folders;
  const hiddenTabIdsRef = useRef(hiddenTabIds);
  const previewTabsRef = useRef(previewTabs);
  const gitDiffTabsRef = useRef(gitDiffTabs);
  const moduleTabsRef = useRef(moduleTabs);
  const libraryOpenRef = useRef(libraryOpen);
  const installedModulesRef = useRef(installedModules);
  const dockTreeRef = useRef(dockTree);
  const focusedLeafIdRef = useRef(activeLeaf?.id || '');
  const focusedSessionIdRef = useRef(focusedSessionId);
  const settingsRef = useRef(settings);
  const zoomedLeafIdRef = useRef(zoomedLeafId);
  // Session ids the user (or the idle reaper) terminated. Late pty status events for these ids
  // must never resurrect them as "exited" ghost tabs.
  const terminatedIdsRef = useRef<Set<string>>(new Set());

  sessionsRef.current = sessions;
  hiddenTabIdsRef.current = hiddenTabIds;
  previewTabsRef.current = previewTabs;
  gitDiffTabsRef.current = gitDiffTabs;
  moduleTabsRef.current = moduleTabs;
  libraryOpenRef.current = libraryOpen;
  installedModulesRef.current = installedModules;
  dockTreeRef.current = dockTree;
  focusedLeafIdRef.current = activeLeaf?.id || '';
  focusedSessionIdRef.current = focusedSessionId;
  settingsRef.current = settings;
  zoomedLeafIdRef.current = zoomedLeafId;

  const pushToast = useCallback(
    (title: string, body: string, ttlMs = 4200, action?: ToastItem['action']) => {
    const toastId = `app-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [
      ...prev.slice(-2),
      { id: toastId, sessionId: '', kind: 'waiting', title, body, action },
    ]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== toastId));
    }, ttlMs);
    },
    []
  );

  const refreshSettings = useCallback(async () => {
    const fresh = await window.termdesk.getSettings();
    setSettings(fresh);
    return fresh;
  }, []);

  const refreshRemoteStatus = useCallback(async () => {
    if (isRemoteBrowser) return;
    try {
      const st = await window.termdesk.getRemoteStatus();
      setRemoteStatus(st);
    } catch {
      // ignore
    }
  }, [isRemoteBrowser]);

  const lastUpdateCheckRef = useRef(0);
  /** `silent`: a background check (no spinner; a failed one keeps the last good answer). */
  const handleCheckUpdates = useCallback(async (silent = false) => {
    if (isRemoteBrowser) return;
    lastUpdateCheckRef.current = Date.now();
    if (!silent) {
      setUpdateChecking(true);
      setUpdateApplyMessage(null);
    }
    try {
      const res = await window.termdesk.checkForUpdates();
      if (!silent || res.ok) setUpdateInfo(res);
    } finally {
      if (!silent) setUpdateChecking(false);
    }
  }, [isRemoteBrowser]);

  const handleApplyUpdate = useCallback(async () => {
    if (isRemoteBrowser || updateApplying) return;
    setUpdateApplying(true);
    setUpdateApplyMessage(null);
    try {
      const res = await window.termdesk.applyUpdate(updateInfo?.latestVersion || undefined);
      if (res.ok) {
        setUpdateApplyMessage(
          res.opened
            ? 'Opened the release page: download the new version there.'
            : 'Installing the update: Vice restarts in a moment.'
        );
      } else if (res.error !== 'Update cancelled.') {
        setUpdateApplyMessage(res.error || 'Could not update.');
      }
    } finally {
      setUpdateApplying(false);
    }
  }, [isRemoteBrowser, updateApplying, updateInfo?.latestVersion]);

  // Silent background update checks: 4s after startup, every 30 min, and when the window comes
  // back after 10+ min (one small GitHub API call each; the Update button appears by itself)
  useEffect(() => {
    if (isRemoteBrowser) return;
    const check = () => handleCheckUpdates(true).catch(() => {});
    const t = window.setTimeout(check, 4000);
    const every = window.setInterval(check, 30 * 60 * 1000);
    const onFocus = () => {
      if (Date.now() - lastUpdateCheckRef.current > 10 * 60 * 1000) check();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearTimeout(t);
      window.clearInterval(every);
      window.removeEventListener('focus', onFocus);
    };
  }, [isRemoteBrowser, handleCheckUpdates]);

  useEffect(() => {
    if (!updatePopoverOpen) return;
    const onDown = (e: MouseEvent) => {
      if (updateMenuRef.current && !updateMenuRef.current.contains(e.target as Node)) {
        setUpdatePopoverOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setUpdatePopoverOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [updatePopoverOpen]);

  /** `silent`: background refresh (live chats) - no "Scanning…" spinner or disabled Rescan button. */
  const refreshHistory = useCallback(async (opts?: { silent?: boolean }) => {
    const silent = opts?.silent === true;
    if (!silent) setIsScanning(true);
    try {
      const result = await window.termdesk.scanHistory();
      setHistoryItems(result.items);
      setFolders(result.folders);
      setSelectedFolder((prev) => {
        // Keep "Any" (null) if user chose Any; keep prev folder if still present
        if (prev === null) return null;
        if (result.folders.some((f) => f.path.toLowerCase() === prev.toLowerCase())) {
          return prev;
        }
        return result.folders[0]?.path || null;
      });
    } catch (err) {
      if (!silent) throw err;
    } finally {
      if (!silent) setIsScanning(false);
    }
  }, []);

  // New / ongoing chats: their transcript only exists (and gets a title) once the first prompt is
  // sent, so rescan quietly when an AI turn ends, and every 20 s while an AI chat is open and the
  // window is visible. The scan is incremental and runs in the history worker (cheap).
  const liveHistoryTimerRef = useRef<number | null>(null);
  const scheduleLiveHistoryRefresh = useCallback(
    (delayMs = 1500) => {
      if (liveHistoryTimerRef.current !== null) return;
      liveHistoryTimerRef.current = window.setTimeout(() => {
        liveHistoryTimerRef.current = null;
        void refreshHistory({ silent: true });
      }, delayMs);
    },
    [refreshHistory]
  );
  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      const live = sessionsRef.current.some((s) => s.tool !== 'shell' && s.status !== 'exited');
      if (live) scheduleLiveHistoryRefresh(0);
    }, 20_000);
    return () => {
      window.clearInterval(id);
      if (liveHistoryTimerRef.current !== null) window.clearTimeout(liveHistoryTimerRef.current);
      liveHistoryTimerRef.current = null;
    };
  }, [scheduleLiveHistoryRefresh]);

  const refreshSelectedGit = useCallback(
    (force = false) => {
      if (!selectedFolder) {
        setSelectedFolderGit(null);
        return;
      }
      window.termdesk
        .getGitStatus(selectedFolder, force)
        .then(setSelectedFolderGit)
        .catch(() => setSelectedFolderGit(null));
    },
    [selectedFolder]
  );

  useEffect(() => {
    refreshSelectedGit(false);
  }, [refreshSelectedGit]);

  const restoreWorkspaceState = useCallback(async (saved: SavedWorkspaceState) => {
    if (!saved || saved.sessions.length === 0) return;
    setRestoringWorkspace(true);
    setPendingRestore(null);
    try {
      const createdList: TerminalSession[] = [];
      for (const snap of saved.sessions) {
        const created = await window.termdesk.createSession({
          tool: snap.tool,
          cwd: snap.cwd,
          title: snap.title,
          profileId: snap.profileId,
          resumeId: snap.resumeId,
          extraArgs: snap.extraArgs,
        });
        createdList.push(created);
      }
      setSessions(createdList);
      // paneIndices[i] = index into saved.sessions (== createdList) of the i-th pane's ACTIVE tab
      // (null for non-terminal panes like previews). paneGroups[i] (newer saves) = every session
      // index of that pane's tab group, in tab order. Older saves without paneGroups: one group
      // per docked session, the remaining sessions become inactive tabs of the first group.
      const valid = (idx: unknown): idx is number =>
        typeof idx === 'number' && idx >= 0 && idx < createdList.length;
      const used = new Set<number>();
      const groups: Array<{ tabs: number[]; active: number | null; ws: number }> = [];
      const paneWs = Array.isArray(saved.paneWorkspaces) ? saved.paneWorkspaces : [];
      const paneIndices = saved.paneIndices || [0];
      const paneGroups = Array.isArray(saved.paneGroups) ? saved.paneGroups : null;
      const paneCount = Math.max(paneIndices.length, paneGroups?.length || 0);
      for (let i = 0; i < paneCount; i++) {
        const tabs: number[] = [];
        const candidates = paneGroups?.[i] ?? [];
        for (const idx of Array.isArray(candidates) ? candidates : []) {
          if (valid(idx) && !used.has(idx)) {
            tabs.push(idx);
            used.add(idx);
          }
        }
        const act = paneIndices[i];
        if (valid(act) && !used.has(act)) {
          tabs.push(act);
          used.add(act);
        }
        if (tabs.length === 0) continue; // e.g. a preview-only pane
        const wsIdx = paneWs[i];
        groups.push({
          tabs,
          active: valid(act) && tabs.includes(act) ? act : tabs[0],
          ws: typeof wsIdx === 'number' && wsIdx >= 0 ? wsIdx : 0,
        });
      }
      const leftovers = createdList.map((_, idx) => idx).filter((idx) => !used.has(idx));
      if (groups.length === 0) {
        if (leftovers.length > 0) groups.push({ tabs: leftovers, active: leftovers[0], ws: 0 });
      } else {
        groups[0].tabs.push(...leftovers);
      }

      // Groups side by side in one row (same geometry the old per-pane restore produced)
      const rowTree = (gs: typeof groups): DockNode => {
        const groupLeaves = gs.map((g) =>
          createLeaf(
            g.tabs.map((idx) => createdList[idx].id),
            g.active !== null ? createdList[g.active].id : null
          )
        );
        return groupLeaves.length === 0
          ? createEmptyDock()
          : groupLeaves.length === 1
            ? groupLeaves[0]
            : {
                type: 'split',
                id: genDockId('split'),
                direction: 'row',
                sizes: groupLeaves.map(() => 100 / groupLeaves.length),
                children: groupLeaves,
              };
      };
      // One layout per saved workspace (older saves: everything in one workspace)
      const names = Array.isArray(saved.workspaceNames) ? saved.workspaceNames.slice(0, 64) : [];
      const wsList = names
        .map((name, i) => ({
          i,
          ws: createWorkspace(
            typeof name === 'string' && name.trim() ? name.trim().slice(0, 40) : i === 0 ? DEFAULT_WORKSPACE_NAME : `Workspace ${i}`,
            rowTree(groups.filter((g) => g.ws === i))
          ),
        }))
        .filter(({ i }) => groups.some((g) => g.ws === i) || i === saved.activeWorkspace);
      let wsState: WorkspacesState;
      let tree: DockNode;
      if (wsList.length > 1) {
        const active = (wsList.find(({ i }) => i === saved.activeWorkspace) || wsList[0]).ws;
        wsState = withDefaultWorkspace({ list: wsList.map(({ ws }) => ws), activeId: active.id });
        tree = active.tree;
      } else {
        tree = rowTree(groups);
        wsState = initialWorkspaces();
      }
      const focusId = collectLeaves(tree)[0]?.id || '';
      workspacesRef.current = wsState;
      dockTreeRef.current = tree;
      focusedLeafIdRef.current = focusId;
      zoomedLeafIdRef.current = null;
      setWorkspaces(wsState);
      setDockTree(tree);
      setFocusedLeafId(focusId);
      setZoomedLeafId(null);
    } finally {
      setRestoringWorkspace(false);
    }
  }, []);

  // Bootstrap settings, tools, history, existing sessions & saved workspace
  useEffect(() => {
    Promise.all([
      window.termdesk.getSettings(),
      window.termdesk.checkTools(),
      window.termdesk.listSessions(),
    ]).then(([s, t, existing]) => {
      setSettings(s);
      setTools(t);
      setSessions(existing);
      if (s.savedWorkspace) {
        if (typeof s.savedWorkspace.sidebarOpen === 'boolean') {
          setSidebarOpen(s.savedWorkspace.sidebarOpen);
        }
        if (
          typeof s.savedWorkspace.sidebarWidth === 'number' &&
          (s.savedWorkspace.layoutVersion || 0) >= 4
        ) {
          setSidebarWidth(Math.max(236, Math.min(440, s.savedWorkspace.sidebarWidth)));
        } else {
          setSidebarWidth(280);
        }
        if (s.savedWorkspace.selectedFolder) {
          setSelectedFolder(s.savedWorkspace.selectedFolder);
        }
      }

      // Module / Library tabs of this window survive a renderer reload (sessionStorage)
      const savedModuleTabs = modulesApi ? readSessionModuleTabs() : { tabs: [], library: false, seq: 0 };
      if (savedModuleTabs.tabs.length > 0 || savedModuleTabs.library) {
        moduleSeqRef.current = Math.max(moduleSeqRef.current, savedModuleTabs.seq);
        moduleTabsRef.current = savedModuleTabs.tabs;
        libraryOpenRef.current = savedModuleTabs.library;
        setModuleTabs(savedModuleTabs.tabs);
        setLibraryOpen(savedModuleTabs.library);
      }
      const extraTabIds = [
        ...savedModuleTabs.tabs.map((t) => t.id),
        ...(savedModuleTabs.library ? [LIBRARY_TAB_ID] : []),
      ];

      if (existing.length > 0 || extraTabIds.length > 0) {
        // Sessions still alive in main (window reload / second window). A reload of this window
        // gets its pane groups back from sessionStorage; otherwise all become tabs of one group.
        const liveIds = [...existing.map((s) => s.id), ...extraTabIds];
        const savedWs = readSessionWorkspaces();
        const liveSet = new Set(liveIds);
        const elsewhere = savedWs ? tabsOfOtherWorkspaces(savedWs) : new Set<string>();
        const restored = readSessionDockLayout(liveIds, elsewhere);
        if (savedWs && savedWs.list.length > 1) {
          const ws: WorkspacesState = {
            ...savedWs,
            list: savedWs.list.map((w) => (w.id === savedWs.activeId ? w : pruneWorkspace(w, liveSet))),
          };
          workspacesRef.current = ws;
          setWorkspaces(ws);
        }
        if (restored) {
          hiddenTabIdsRef.current = restored.hidden;
          setHiddenTabIds(restored.hidden);
          setDockTree(restored.tree);
          setFocusedLeafId(restored.focusedLeafId);
        } else {
          const own = liveIds.filter((id) => !elsewhere.has(id));
          const initial = createLeaf(own, own[0]);
          setDockTree(initial);
          setFocusedLeafId(initial.id);
        }
      } else if (s.savedWorkspace && s.savedWorkspace.sessions.length > 0) {
        if (s.autoRestoreWorkspace) {
          restoreWorkspaceState(s.savedWorkspace);
        } else {
          setPendingRestore(s.savedWorkspace);
        }
      }
      bootstrappedRef.current = true;
      refreshHistory();
      refreshRemoteStatus();
    });
  }, [refreshHistory, refreshRemoteStatus, restoreWorkspaceState, modulesApi]);

  // Debounced persistence of workspace & open sessions
  useEffect(() => {
    if (!bootstrappedRef.current || !settings || pendingRestore || restoringWorkspace) return;
    const timer = setTimeout(() => {
      // Closed-but-running sessions (hidden tabs) are not part of the saved layout
      const persistSessions = sessions.filter((s) => !hiddenTabIds.has(s.id));
      const idToIdx = new Map<string, number>();
      persistSessions.forEach((s, idx) => idToIdx.set(s.id, idx));
      // Panes of every workspace, in workspace order (the active one's layout is the live tree)
      const wsList = workspaces.list;
      const paneWorkspaces: number[] = [];
      const groupLeaves = wsList.flatMap((w, wi) => {
        const ls = collectLeaves(w.id === workspaces.activeId ? dockTree : w.tree);
        for (let k = 0; k < ls.length; k++) paneWorkspaces.push(wi);
        return ls;
      });
      const multiWs = wsList.length > 1;

      const snapshot: SavedWorkspaceState = {
        layoutVersion: 4,
        sidebarOpen,
        sidebarWidth,
        selectedFolder,
        sessions: persistSessions.map((s) => ({
          tool: s.tool,
          cwd: s.cwd,
          title: s.title,
          profileId: s.profileId,
          // the chat it is on now (fresh / switched chats), else the one it was opened with
          resumeId: (s.tool === 'claude' && s.chatId) || s.resumeId,
          extraArgs: s.extraArgs,
        })),
        // One entry per pane (tab group), in leaf order: its active tab ...
        paneIndices: groupLeaves.map((l) =>
          l.sessionId && idToIdx.has(l.sessionId) ? idToIdx.get(l.sessionId)! : null
        ),
        // ... and all of its terminal tabs, in tab order (previews / diffs are not restored)
        paneGroups: groupLeaves.map((l) =>
          l.tabs.filter((id) => idToIdx.has(id)).map((id) => idToIdx.get(id)!)
        ),
        ...(multiWs
          ? {
              paneWorkspaces,
              workspaceNames: wsList.map((w) => w.name),
              activeWorkspace: Math.max(0, wsList.findIndex((w) => w.id === workspaces.activeId)),
            }
          : {}),
      };
      window.termdesk.updateSettings({ savedWorkspace: snapshot }).catch(() => {});
    }, 600);

    return () => clearTimeout(timer);
  }, [
    sidebarOpen,
    sidebarWidth,
    selectedFolder,
    sessions,
    hiddenTabIds,
    dockTree,
    workspaces,
    settings,
    pendingRestore,
    restoringWorkspace,
  ]);

  // Subscribe to live PTY & Remote Access events
  useEffect(() => {
    const unsubStatus = window.termdesk.onSessionStatus((updated) => {
      // Late events from a killed pty must not resurrect the session as an "exited" ghost.
      if (terminatedIdsRef.current.has(updated.id)) return;
      // An AI turn just ended: its transcript changed (a new chat now has a title) -> rescan quietly.
      const before = sessionsRef.current.find((s) => s.id === updated.id)?.status;
      if (
        updated.tool !== 'shell' &&
        (updated.status === 'waiting' || updated.status === 'idle') &&
        before !== updated.status
      ) {
        scheduleLiveHistoryRefresh();
      }
      setSessions((prev) => {
        const exists = prev.some((s) => s.id === updated.id);
        if (exists) {
          return prev.map((s) => (s.id === updated.id ? { ...s, ...updated } : s));
        }
        // Unknown id: only adopt live sessions (e.g. created from the Remote/mobile client or
        // whose status arrived before createSession resolved). Never adopt an exited one.
        if (updated.status === 'exited') return prev;
        return [...prev, updated];
      });
    });

    const unsubRemote = window.termdesk.onRemoteStatus((st) => {
      setRemoteStatus(st);
    });

    const unsubExit = window.termdesk.onSessionExit(({ sessionId, exitCode }) => {
      installExitRef.current.get(sessionId)?.(exitCode);
      const exited = sessionsRef.current.find((s) => s.id === sessionId);
      if (!exited && !terminatedIdsRef.current.has(sessionId)) return;
      // Only ever mark known sessions as exited (prev.map never adds unknown ids)
      setSessions((prev) =>
        prev.map((s) =>
          s.id === sessionId ? { ...s, status: 'exited', exitCode } : s
        )
      );
      setTimeout(() => {
        refreshHistory();
        if (exited?.tool === 'claude') {
          refreshSettings().catch(() => {});
        }
      }, 700);
    });

    const unsubNotif = window.termdesk.onSessionNotification((payload) => {
      if (payload.sessionId === focusedSessionIdRef.current && document.hasFocus()) {
        return;
      }
      if (settingsRef.current?.soundAlerts) {
        playSoftChime(payload.kind);
      }
      const toastId = `${payload.sessionId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [...prev.slice(-2), { id: toastId, ...payload }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== toastId));
      }, 6500);
    });

    const unsubOpenFolder = window.termdesk.onOpenFolder((folderPath) => {
      setSelectedFolder(folderPath);
      refreshSettings().catch(() => {});
      refreshHistory();
    });

    return () => {
      unsubStatus();
      unsubRemote();
      unsubExit();
      unsubNotif();
      unsubOpenFolder();
    };
  }, [refreshHistory, refreshSettings, scheduleLiveHistoryRefresh]);

  // Daily & 5-hour rolling Claude usage summary (0 extra LLM tokens)
  const [usageRefreshing, setUsageRefreshing] = useState(false);
  const refreshDailyUsage = useCallback((force = false) => {
    setUsageRefreshing(true);
    window.termdesk
      .getDailyUsageSummary(force)
      .then(setDailyUsage)
      .catch(() => {})
      .finally(() => setUsageRefreshing(false));
  }, []);

  useEffect(() => {
    const t0 = window.setTimeout(() => refreshDailyUsage(false), 1800);
    const interval = window.setInterval(() => refreshDailyUsage(false), 60_000);
    return () => {
      window.clearTimeout(t0);
      window.clearInterval(interval);
    };
  }, [refreshDailyUsage]);

  // Close dropdowns / tab context menu on outside click
  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (brandMenuRef.current && !brandMenuRef.current.contains(e.target as Node)) {
        setBrandMenuOpen(false);
      }
      if (accountMenuRef.current && !accountMenuRef.current.contains(e.target as Node)) {
        setAccountDropdownOpen(false);
      }
      if (themeMenuRef.current && !themeMenuRef.current.contains(e.target as Node)) {
        setThemePopoverOpen(false);
      }
      if (usageMenuRef.current && !usageMenuRef.current.contains(e.target as Node)) {
        setUsagePopoverOpen(false);
      }
      if (tabMenuRef.current && !tabMenuRef.current.contains(e.target as Node)) {
        setTabMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setBrandMenuOpen(false);
        setTabMenu(null);
        setThemePopoverOpen(false);
        setUsagePopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  // Sidebar drag resizing
  useEffect(() => {
    if (!isResizingSidebar) return;
    const onMove = (e: MouseEvent) => {
      // the panel starts after the module rail at the far left
      const rail = document.querySelector('.sb-rail')?.getBoundingClientRect().right || 0;
      const next = Math.max(236, Math.min(440, e.clientX - rail));
      setSidebarWidth(next);
    };
    const onUp = () => setIsResizingSidebar(false);
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    return () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
  }, [isResizingSidebar]);

  const handleAdjustFontSize = useCallback((delta: number | 'reset') => {
    setSettings((prev) => {
      if (!prev) return prev;
      const nextSize =
        delta === 'reset' ? 13 : Math.max(10, Math.min(24, prev.fontSize + delta));
      if (nextSize === prev.fontSize) return prev;
      window.termdesk.updateSettings({ fontSize: nextSize }).then(setSettings).catch(() => {});
      return { ...prev, fontSize: nextSize };
    });
  }, []);

  // Global Ctrl + Wheel Zoom (works anywhere in the window too)
  useEffect(() => {
    let lastAt = 0;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !modKey(e)) return;
      e.preventDefault();
      const now = Date.now();
      if (now - lastAt < 55) return;
      lastAt = now;
      if (e.deltaY < 0) handleAdjustFontSize(1);
      else if (e.deltaY > 0) handleAdjustFontSize(-1);
    };
    window.addEventListener('wheel', onWheel, { passive: false });
    return () => window.removeEventListener('wheel', onWheel);
  }, [handleAdjustFontSize]);

  // ---------------------------------------------------------------- workspaces
  const commitWorkspaces = useCallback((next: WorkspacesState) => {
    workspacesRef.current = next;
    setWorkspaces(next);
  }, []);

  /** The list with the active entry refreshed from the live layout. */
  const snapshotWorkspaces = useCallback((): DockWorkspace[] => {
    const st = workspacesRef.current;
    return st.list.map((w) =>
      w.id === st.activeId
        ? {
            ...w,
            tree: dockTreeRef.current,
            focusedLeafId: focusedLeafIdRef.current,
            zoomedLeafId: zoomedLeafIdRef.current,
          }
        : w
    );
  }, []);

  /** Makes `ws` the live layout (refs updated in the same tick for callers that continue). */
  const loadWorkspaceLayout = useCallback((ws: DockWorkspace) => {
    const focus = findLeafById(ws.tree, ws.focusedLeafId) ? ws.focusedLeafId : collectLeaves(ws.tree)[0]?.id || '';
    dockTreeRef.current = ws.tree;
    focusedLeafIdRef.current = focus;
    zoomedLeafIdRef.current = ws.zoomedLeafId;
    setDockTree(ws.tree);
    setFocusedLeafId(focus);
    setZoomedLeafId(ws.zoomedLeafId);
  }, []);

  const switchWorkspace = useCallback(
    (id: string) => {
      const st = workspacesRef.current;
      if (id === st.activeId) return;
      const list = snapshotWorkspaces();
      const target = list.find((w) => w.id === id);
      if (!target) return;
      commitWorkspaces({ list, activeId: id });
      loadWorkspaceLayout(target);
    },
    [commitWorkspaces, loadWorkspaceLayout, snapshotWorkspaces]
  );

  /** Ctrl+PageUp / PageDown: previous / next workspace (wraps). */
  const cycleWorkspace = useCallback(
    (delta: number) => {
      const { list, activeId } = workspacesRef.current;
      if (list.length < 2) return false;
      const i = list.findIndex((w) => w.id === activeId);
      switchWorkspace(list[(i + delta + list.length) % list.length].id);
      return true;
    },
    [switchWorkspace]
  );

  /** A new workspace (optionally taking `moveTabId` with it) becomes the active one. */
  const newWorkspace = useCallback(
    (moveTabId?: string) => {
      let list = snapshotWorkspaces();
      const activeId = workspacesRef.current.activeId;
      if (moveTabId) {
        list = list.map((w) => (w.id === activeId ? removeTabFromWorkspace(w, moveTabId) : w));
        unhideTabRef.current(moveTabId);
      }
      const ws = createWorkspace(
        nextWorkspaceName(list),
        moveTabId ? createLeaf([moveTabId], moveTabId) : createEmptyDock()
      );
      list.push(ws);
      commitWorkspaces({ list, activeId: ws.id });
      loadWorkspaceLayout(ws);
    },
    [commitWorkspaces, loadWorkspaceLayout, snapshotWorkspaces]
  );

  /** Moves a tab of the current workspace into another one and follows it there. */
  const moveTabToWorkspace = useCallback(
    (tabId: string, targetId: string) => {
      const st = workspacesRef.current;
      if (targetId === st.activeId) return;
      const owner = inactiveWorkspaceOfTab(st, tabId);
      let list = snapshotWorkspaces().map((w) =>
        w.id === st.activeId || w.id === owner?.id ? removeTabFromWorkspace(w, tabId) : w
      );
      unhideTabRef.current(tabId);
      list = list.map((w) => {
        if (w.id !== targetId) return w;
        const res = placeTabInDock(w.tree, tabId, { focusedLeafId: w.focusedLeafId });
        return { ...w, tree: res.tree, focusedLeafId: res.focusedLeafId, zoomedLeafId: null };
      });
      const target = list.find((w) => w.id === targetId);
      if (!target) return;
      commitWorkspaces({ list, activeId: targetId });
      loadWorkspaceLayout(target);
    },
    [commitWorkspaces, loadWorkspaceLayout, snapshotWorkspaces]
  );

  /** Closes a workspace: nothing is terminated, its tabs move into the neighboring workspace. */
  const closeWorkspace = useCallback(
    (id: string) => {
      const st = workspacesRef.current;
      if (st.list.length < 2) return;
      const list = snapshotWorkspaces();
      const idx = list.findIndex((w) => w.id === id);
      if (idx <= 0) return; // the Default workspace (first) never closes
      const victim = list[idx];
      const heirIdx = idx > 0 ? idx - 1 : 1;
      const heir = adoptTabs(list[heirIdx], collectAllTabIds(victim.tree));
      const next = list.map((w, i) => (i === heirIdx ? heir : w)).filter((w) => w.id !== id);
      const activeId = st.activeId === id || st.activeId === heir.id ? heir.id : st.activeId;
      commitWorkspaces({ list: next, activeId });
      if (activeId === heir.id) loadWorkspaceLayout(heir);
    },
    [commitWorkspaces, loadWorkspaceLayout, snapshotWorkspaces]
  );

  const renameWorkspace = useCallback(
    (id: string, name: string) => {
      const clean = name.trim().slice(0, 40);
      if (!clean) return;
      const st = workspacesRef.current;
      commitWorkspaces({ ...st, list: st.list.map((w) => (w.id === id ? { ...w, name: clean } : w)) });
    },
    [commitWorkspaces]
  );

  const reorderWorkspace = useCallback(
    (id: string, toIndex: number) => {
      const st = workspacesRef.current;
      const from = st.list.findIndex((w) => w.id === id);
      if (from <= 0) return; // Default stays first
      const list = [...st.list];
      const [w] = list.splice(from, 1);
      list.splice(Math.max(1, Math.min(list.length, toIndex)), 0, w);
      commitWorkspaces({ ...st, list });
    },
    [commitWorkspaces]
  );

  /** Takes a tab out of whichever OTHER workspace holds it (it is about to be placed here). */
  const claimTabForActiveWorkspace = useCallback(
    (tabId: string) => {
      const st = workspacesRef.current;
      const owner = inactiveWorkspaceOfTab(st, tabId);
      if (!owner) return;
      commitWorkspaces({
        ...st,
        list: st.list.map((w) => (w.id === owner.id ? removeTabFromWorkspace(w, tabId) : w)),
      });
    },
    [commitWorkspaces]
  );

  // unhideTab is declared below; workspace ops reach it through this ref
  const unhideTabRef = useRef<(tabId: string) => void>(() => {});

  // Show / focus a tab: activates it in its group, or opens it as a new tab in the focused group
  // (`inNewPane`: a new group split to the right; `targetLeafId`: that group). Also reopens a
  // closed-but-running session (hidden tab).
  const showSessionInDock = useCallback(
    (sessionId: string, opts?: { inNewPane?: boolean; targetLeafId?: string }) => {
      // A tab of another workspace: an explicit placement ("into this pane", "in a new pane")
      // brings it here; plain focus goes to its workspace (keeps that layout intact).
      const owner = inactiveWorkspaceOfTab(workspacesRef.current, sessionId);
      if (owner) {
        if (opts?.targetLeafId || opts?.inNewPane) claimTabForActiveWorkspace(sessionId);
        else switchWorkspace(owner.id);
      }
      if (hiddenTabIdsRef.current.has(sessionId)) {
        const nextHidden = new Set(hiddenTabIdsRef.current);
        nextHidden.delete(sessionId);
        hiddenTabIdsRef.current = nextHidden;
        setHiddenTabIds(nextHidden);
      }
      const res = placeTabInDock(dockTreeRef.current, sessionId, {
        targetLeafId: opts?.targetLeafId,
        focusedLeafId: focusedLeafIdRef.current,
        inNewPane: opts?.inNewPane,
      });
      dockTreeRef.current = res.tree;
      focusedLeafIdRef.current = res.focusedLeafId;
      setDockTree(res.tree);
      setFocusedLeafId(res.focusedLeafId);
      const curZoom = zoomedLeafIdRef.current;
      if (opts?.inNewPane) {
        setZoomedLeafId(null);
      } else if (curZoom && curZoom !== res.focusedLeafId) {
        setZoomedLeafId(res.focusedLeafId);
      }
    },
    [claimTabForActiveWorkspace, switchWorkspace]
  );

  const handleApplyTheme = useCallback((themeId: TerminalThemeId) => {
    setSettings((prev) => (prev ? { ...prev, theme: themeId } : prev));
    window.termdesk
      .updateSettings({ theme: themeId })
      .then(setSettings)
      .catch(() => {});
  }, []);

  // Applies a new dock tree + focused group (and keeps the refs current for same-tick callers).
  const commitDock = useCallback((tree: DockNode, focusId: string | null) => {
    dockTreeRef.current = tree;
    setDockTree(tree);
    if (focusId) {
      focusedLeafIdRef.current = focusId;
      setFocusedLeafId(focusId);
    }
  }, []);

  const unhideTab = useCallback((tabId: string) => {
    if (!hiddenTabIdsRef.current.has(tabId)) return;
    const next = new Set(hiddenTabIdsRef.current);
    next.delete(tabId);
    hiddenTabIdsRef.current = next;
    setHiddenTabIds(next);
  }, []);
  unhideTabRef.current = unhideTab;

  // Drag-and-drop onto a pane: an edge splits the target group, creating a new group that holds
  // the dragged tab; center moves the tab into the target group. A source group left empty
  // collapses. The only tab of a group dropped on its own edge docks to the outer workspace edge.
  const handleDockDrop = useCallback(
    (draggedSessionId: string, targetLeafId: string, zone: DockDropZone) => {
      claimTabForActiveWorkspace(draggedSessionId);
      unhideTab(draggedSessionId);
      const res = dockTabAt(dockTreeRef.current, draggedSessionId, targetLeafId, zone);
      commitDock(res.tree, res.focusedLeafId);
      setZoomedLeafId(null);
    },
    [claimTabForActiveWorkspace, commitDock, unhideTab]
  );

  // Drop onto a group's tab strip: reorder (same group) or move into that group at `index`.
  const handleTabStripDrop = useCallback(
    (draggedId: string, targetLeafId: string, index?: number) => {
      claimTabForActiveWorkspace(draggedId);
      unhideTab(draggedId);
      const res = moveTabToGroup(dockTreeRef.current, draggedId, targetLeafId, index);
      commitDock(res.tree, res.focusedLeafId);
      const curZoom = zoomedLeafIdRef.current;
      if (curZoom && !findLeafById(res.tree, curZoom)) setZoomedLeafId(null);
    },
    [claimTabForActiveWorkspace, commitDock, unhideTab]
  );

  // Activate a tab of a group (click) and focus that group.
  const handleActivateTab = useCallback(
    (tabId: string) => {
      const leaf = findLeafByTab(dockTreeRef.current, tabId);
      if (!leaf) return;
      commitDock(activateTab(dockTreeRef.current, tabId), leaf.id);
    },
    [commitDock]
  );

  // Tier 1: Close the tab WITHOUT killing the running agent process (a "closed-but-running"
  // hidden tab). It stays controllable (Focus / Terminate) in Sidebar -> Active and is the only
  // kind of session the opt-in idle reaper may terminate.
  const handleHideSessionFromDock = useCallback((sessionId: string) => {
    const nextHidden = new Set(hiddenTabIdsRef.current);
    nextHidden.add(sessionId);
    hiddenTabIdsRef.current = nextHidden;
    setHiddenTabIds(nextHidden);
    commitDock(removeTab(dockTreeRef.current, sessionId), null);
  }, [commitDock]);

  const handleHideLeafFromDock = useCallback(
    (leafId: string) => {
      const targetLeaf = findLeafById(dockTreeRef.current, leafId);
      if (targetLeaf?.sessionId) {
        handleHideSessionFromDock(targetLeaf.sessionId);
        return;
      }
      if (collectLeaves(dockTreeRef.current).length > 1) {
        commitDock(undockLeaf(dockTreeRef.current, leafId), null);
      }
    },
    [commitDock, handleHideSessionFromDock]
  );

  // Tier 2: Actually terminate / kill the PTY process & remove from open sessions list
  // All state transitions are functional so several concurrent terminations (Clean Idle, idle
  // reaper) can never resurrect each other's sessions from a stale ref snapshot.
  // Never throws: failures surface as a toast.
  const handleTerminateSession = useCallback(
    async (sessionId: string) => {
      const killed = terminatedIdsRef.current;
      const alreadyPending = killed.has(sessionId);
      killed.add(sessionId);
      installExitRef.current.get(sessionId)?.(null);
      try {
        await window.termdesk.killSession(sessionId);
      } catch (err) {
        if (!alreadyPending) killed.delete(sessionId);
        pushToast(
          'Could not terminate session',
          err instanceof Error ? err.message : String(err || 'Unknown error')
        );
        return;
      }

      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      setHiddenTabIds((prev) => {
        if (!prev.has(sessionId)) return prev;
        const next = new Set(prev);
        next.delete(sessionId);
        hiddenTabIdsRef.current = next;
        return next;
      });
      // Close its tab: the neighbor tab of the same group becomes active; a group left empty
      // collapses (the last remaining group shows the start page). If the focused group
      // disappeared, activeLeaf falls back to the first remaining group; a stale zoom is cleared
      // by the effect that watches the tree.
      setDockTree((prevTree) => {
        const nextTree = findLeafByTab(prevTree, sessionId) ? removeTab(prevTree, sessionId) : prevTree;
        dockTreeRef.current = nextTree;
        return nextTree;
      });
    },
    [pushToast]
  );

  // 1-click "Clean Idle" (explicit user action): terminate every idle/exited session.
  const handleTerminateIdleSessions = useCallback(async () => {
    const idleTargets = sessionsRef.current.filter(
      (s) => s.status === 'idle' || s.status === 'exited'
    );
    await Promise.all(idleTargets.map((s) => handleTerminateSession(s.id)));
  }, [handleTerminateSession]);

  // Optional RAM guard (Settings → opt-in, default off): terminate sessions the user CLOSED to the
  // background (hidden tabs) once they have been idle for N minutes. Open tabs are never reaped.
  // (Their transcript is already safely persisted on disk in ~/.claude / AGY / Codex history.)
  const autoReapEnabled = Boolean(settings?.autoReapIdleSessions);
  const idleReapMinutes = Math.max(1, Math.min(1440, Number(settings?.idleReapMinutes) || 5));
  useEffect(() => {
    if (!autoReapEnabled) return;
    const reapMs = idleReapMinutes * 60 * 1000;
    const timer = window.setInterval(() => {
      const now = Date.now();
      const hidden = hiddenTabIdsRef.current;
      const visibleNow = new Set(collectVisibleSessionIds(dockTreeRef.current));
      for (const s of sessionsRef.current) {
        const isClosedByUser = hidden.has(s.id) && !visibleNow.has(s.id);
        const isIdle = s.status === 'idle' || s.status === 'exited';
        if (
          isClosedByUser &&
          isIdle &&
          !terminatedIdsRef.current.has(s.id) &&
          now - s.lastActivityAt >= reapMs
        ) {
          void handleTerminateSession(s.id);
        }
      }
    }, Math.min(60_000, Math.max(15_000, reapMs / 4)));
    return () => window.clearInterval(timer);
  }, [autoReapEnabled, idleReapMinutes, handleTerminateSession]);

  // Open a local file (image, video, audio, PDF, markdown, code, text) inside a Vice dockable Preview Tab
  const handleOpenFileInTab = useCallback(
    async (rawPath: string, baseCwd?: string, nearSessionId?: string) => {
      let inspected: Awaited<ReturnType<typeof window.termdesk.inspectLocalFile>>;
      try {
        inspected = await window.termdesk.inspectLocalFile(rawPath, baseCwd);
      } catch (err) {
        // Main may reject paths outside the allowed roots
        pushToast('Could not open file', err instanceof Error ? err.message : rawPath);
        return;
      }
      if (!inspected.ok) {
        pushToast('Could not open file', inspected.error || rawPath);
        return;
      }

      if (inspected.kind === 'folder' || inspected.kind === 'unsupported') {
        try {
          await window.termdesk.openLocalPath(inspected.path, false);
        } catch (err) {
          pushToast('Could not open path', err instanceof Error ? err.message : inspected.path);
        }
        return;
      }

      // Next to a given terminal (the agent that asked): go to its workspace and pane first, so
      // the preview opens beside that chat and not in whatever workspace is showing.
      const near = nearSessionId && sessionsRef.current.some((s) => s.id === nearSessionId) ? nearSessionId : null;
      if (near) showSessionInDock(near);

      const normLower = inspected.path.toLowerCase();
      const existing = previewTabsRef.current.find((t) => t.path.toLowerCase() === normLower);
      if (existing && near && inactiveWorkspaceOfTab(workspacesRef.current, existing.id)) {
        // already open in another workspace: bring it here, beside the chat
        setPreviewTabs((prev) => prev.map((t) => (t.id === existing.id ? { ...t, line: inspected.line, reloadNonce: t.reloadNonce + 1 } : t)));
        showSessionInDock(existing.id, { inNewPane: true });
        return;
      }
      if (existing) {
        setPreviewTabs((prev) =>
          prev.map((t) =>
            t.id === existing.id
              ? {
                  ...t,
                  name: inspected.name,
                  kind: inspected.kind,
                  line: inspected.line,
                  reloadNonce: t.reloadNonce + 1,
                }
              : t
          )
        );
        showSessionInDock(existing.id);
        return;
      }

      previewSeqRef.current += 1;
      const newTab: PreviewTab = {
        id: `preview-${previewSeqRef.current}`,
        path: inspected.path,
        name: inspected.name,
        kind: inspected.kind,
        line: inspected.line,
        reloadNonce: 1,
      };
      setPreviewTabs((prev) => [...prev, newTab]);

      // Smart dock placement:
      // 1) Add it to a group that already shows / holds previews (keeps workspace tidy)
      // 2) Otherwise open side-by-side next to the active terminal pane!
      const currentLeaves = collectLeaves(dockTreeRef.current);
      const previewIdSet = new Set(previewTabsRef.current.map((t) => t.id));
      const previewLeaf =
        currentLeaves.find((l) => l.sessionId && previewIdSet.has(l.sessionId)) ||
        currentLeaves.find((l) => l.tabs.some((id) => previewIdSet.has(id)));
      if (previewLeaf) {
        showSessionInDock(newTab.id, { targetLeafId: previewLeaf.id });
      } else {
        const hasVisibleContent = currentLeaves.some((l) => l.sessionId !== null);
        showSessionInDock(newTab.id, { inNewPane: hasVisibleContent });
      }
    },
    [showSessionInDock, pushToast]
  );

  const handleClosePreviewTab = useCallback(
    (tabId: string) => {
      const remainingPreviews = previewTabsRef.current.filter((t) => t.id !== tabId);
      previewTabsRef.current = remainingPreviews;
      setPreviewTabs(remainingPreviews);
      commitDock(removeTab(dockTreeRef.current, tabId), null);
    },
    [commitDock]
  );

  const handlePickAndOpenFile = useCallback(async () => {
    const picked = await window.termdesk.pickFile();
    if (picked) {
      await handleOpenFileInTab(picked);
    }
  }, [handleOpenFileInTab]);

  // Open a dockable Git Diff & Commit Review tab
  const ensureRequirementsRef = useRef<(needs: Requirement[]) => Promise<void>>(async () => {});
  const handleOpenGitDiffTab = useCallback(
    (cwd: string, initialFile?: string) => {
      if (!cwd) return;
      ensureRequirementsRef.current(['git']).catch(() => {});
      const norm = cwd.toLowerCase();
      const existing = gitDiffTabsRef.current.find((t) => t.cwd.toLowerCase() === norm);
      if (existing) {
        if (initialFile) {
          setGitDiffTabs((prev) =>
            prev.map((t) => (t.id === existing.id ? { ...t, initialFile } : t))
          );
        }
        showSessionInDock(existing.id);
        return;
      }
      gitDiffSeqRef.current += 1;
      const folderName = cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || 'Git Diff';
      const newTab: GitDiffTab = {
        id: `gitdiff-${gitDiffSeqRef.current}`,
        cwd,
        name: `Diff · ${folderName}`,
        initialFile,
      };
      setGitDiffTabs((prev) => [...prev, newTab]);
      const hasVisibleContent = collectLeaves(dockTreeRef.current).some((l) => l.sessionId !== null);
      showSessionInDock(newTab.id, { inNewPane: hasVisibleContent });
    },
    [showSessionInDock]
  );

  const handleCloseGitDiffTab = useCallback(
    (tabId: string) => {
      const remaining = gitDiffTabsRef.current.filter((t) => t.id !== tabId);
      gitDiffTabsRef.current = remaining;
      setGitDiffTabs(remaining);
      commitDock(removeTab(dockTreeRef.current, tabId), null);
    },
    [commitDock]
  );

  // ---- Vice Modules ---------------------------------------------------------------------------

  const refreshModules = useCallback(async () => {
    if (!modulesApi) return;
    try {
      const list = await modulesApi.list();
      modulesListOkRef.current = true;
      installedModulesRef.current = list;
      setInstalledModules(list);
    } catch {
      // main not ready / module runtime failed: keep the last list
    } finally {
      setModulesLoaded(true);
    }
  }, [modulesApi]);

  // A single module changed (enable / update...) before main's onChanged event arrived.
  const handleModuleUpdated = useCallback((mod: InstalledModule) => {
    setInstalledModules((prev) => {
      const next = prev.some((m) => m.id === mod.id)
        ? prev.map((m) => (m.id === mod.id ? mod : m))
        : [...prev, mod];
      installedModulesRef.current = next;
      return next;
    });
  }, []);

  /**
   * Opens a module's tab. `newTab` says what to do when the module already has a tab:
   * true = open another one (Ctrl / middle click), false = focus it (a module or agent asking to
   * show itself), undefined = the module's choice: a `ui.multiInstance` module gets a new tab on
   * each click, like a new chat; others focus theirs. Placement follows the other launchers
   * (focused group, `inNewPane` split, or an explicit group).
   */
  const ensureModuleNeedsRef = useRef<(mod: InstalledModule | undefined) => void>(() => {});
  const openModuleTab = useCallback(
    (moduleId: string, opts?: { inNewPane?: boolean; targetLeafId?: string; cwd?: string; newTab?: boolean }) => {
      const mod = installedModulesRef.current.find((m) => m.id === moduleId);
      ensureModuleNeedsRef.current(mod);
      // a companion tab (bound to one chat) is not "the" tab of the module: reuse the free one
      const existing = moduleTabsRef.current.find((t) => t.moduleId === moduleId && !t.context?.sessionId);
      // Opened from a launcher for a folder: tell the module (vice.on('launch', { cwd }))
      if (opts?.cwd !== undefined) modulesApi?.launch?.(moduleId, { cwd: opts.cwd }).catch(() => {});
      const newTab = opts?.newTab ?? Boolean(mod?.manifest.ui?.multiInstance);
      if (existing && !newTab) {
        showSessionInDock(existing.id, opts);
        return;
      }
      moduleSeqRef.current += 1;
      const tab: ModuleTabState = {
        id: `module:${moduleId}:${moduleSeqRef.current}`,
        moduleId,
        title: mod ? moduleTitle(mod) : undefined,
        iconUrl: mod?.iconUrl,
      };
      const next = [...moduleTabsRef.current, tab];
      moduleTabsRef.current = next;
      setModuleTabs(next);
      showSessionInDock(tab.id, opts);
    },
    [showSessionInDock, modulesApi]
  );

  const handleCloseModuleTab = useCallback(
    (tabId: string) => {
      const next = moduleTabsRef.current.filter((t) => t.id !== tabId);
      moduleTabsRef.current = next;
      setModuleTabs(next);
      commitDock(removeTab(dockTreeRef.current, tabId), null);
    },
    [commitDock]
  );

  const handleModuleViewInfo = useCallback((tabId: string, info: ModuleViewInfo | null) => {
    if (!info) return;
    setModuleTabs((prev) => {
      const next = prev.map((t) =>
        t.id === tabId && (t.title !== info.title || t.iconUrl !== info.iconUrl)
          ? { ...t, title: info.title || t.title, iconUrl: info.iconUrl || t.iconUrl }
          : t
      );
      moduleTabsRef.current = next;
      return next;
    });
  }, []);

  const openModuleLibrary = useCallback(
    (focusModuleId?: string, opts?: { inNewPane?: boolean; targetLeafId?: string }) => {
      if (!libraryOpenRef.current) {
        libraryOpenRef.current = true;
        setLibraryOpen(true);
      }
      if (focusModuleId) setLibraryFocus((prev) => ({ id: focusModuleId, nonce: prev.nonce + 1 }));
      showSessionInDock(LIBRARY_TAB_ID, opts);
    },
    [showSessionInDock]
  );

  const handleCloseLibrary = useCallback(() => {
    libraryOpenRef.current = false;
    setLibraryOpen(false);
    commitDock(removeTab(dockTreeRef.current, LIBRARY_TAB_ID), null);
  }, [commitDock]);

  // Installed list + live updates from main; a module asking to show itself opens its tab
  const openModuleTabRef = useRef(openModuleTab);
  openModuleTabRef.current = openModuleTab;
  useEffect(() => {
    if (!modulesApi) return;
    refreshModules().catch(() => {});
    let unsubChanged: (() => void) | undefined;
    let unsubOpen: (() => void) | undefined;
    try {
      unsubChanged = modulesApi.onChanged((list) => {
        modulesListOkRef.current = true;
        installedModulesRef.current = list;
        setInstalledModules(list);
        setModulesLoaded(true);
      });
      unsubOpen = modulesApi.onOpenRequest(({ id }) => {
        if (!id) return;
        // A request can race the onChanged that installed the module
        const run = () => openModuleTabRef.current(id, { newTab: false });
        if (installedModulesRef.current.some((m) => m.id === id)) run();
        else refreshModules().then(run).catch(run);
      });
    } catch {
      // partial API (stub): list() only
    }
    return () => {
      unsubChanged?.();
      unsubOpen?.();
    };
  }, [modulesApi, refreshModules]);

  // Activity cards: re-measure their anchor panes whenever the dock layout changes
  const activityLayoutKey = useMemo(
    () => ({ dockTree, zoomedLeafId, sidebarWidth }),
    [dockTree, zoomedLeafId, sidebarWidth]
  );
  const focusSessionFromActivity = useCallback(
    (id: string) => {
      if (sessionsRef.current.some((s) => s.id === id)) showSessionInDock(id);
    },
    [showSessionInDock]
  );

  // vice.workspace.openPreview / openDiff from a module backend (main validated the path)
  // declared below (it needs the workspace helpers); the request listener reaches it through this
  const openModuleBesideSessionRef = useRef<(moduleId: string, sessionId: string, cwd: string) => void>(() => {});
  useEffect(() => {
    if (!modulesApi?.onWorkspaceRequest) return;
    return modulesApi.onWorkspaceRequest((req) => {
      if (req?.kind === 'preview' && req.path) {
        void handleOpenFileInTab(req.line ? `${req.path}:${req.line}` : req.path, undefined, req.sessionId);
      } else if (req?.kind === 'diff' && req.folder) {
        handleOpenGitDiffTab(req.folder);
      } else if (req?.kind === 'session' && req.id) {
        if (sessionsRef.current.some((s) => s.id === req.id)) showSessionInDock(req.id);
      } else if (req?.kind === 'companion' && req.moduleId && req.sessionId) {
        openModuleBesideSessionRef.current(req.moduleId, req.sessionId, req.cwd || '');
      }
    });
  }, [modulesApi, handleOpenFileInTab, handleOpenGitDiffTab, showSessionInDock]);

  /** A module tab bound to a session (companion), split to the right of the focused group. */
  const addCompanionTab = useCallback(
    (mod: InstalledModule, cwd: string, sessionId: string) => {
      moduleSeqRef.current += 1;
      const tab: ModuleTabState = {
        id: `module:${mod.id}:${moduleSeqRef.current}`,
        moduleId: mod.id,
        title: moduleTitle(mod),
        iconUrl: mod.iconUrl,
        context: { cwd, sessionId },
      };
      const next = [...moduleTabsRef.current, tab];
      moduleTabsRef.current = next;
      setModuleTabs(next);
      showSessionInDock(tab.id, { inNewPane: true });
      showSessionInDock(sessionId); // typing goes to the terminal
    },
    [showSessionInDock]
  );

  /**
   * vice.workspace.openBeside: the module opens to the right of the chat, splitting the chat's own
   * pane group where it is (its workspace stays; nothing moves to a new workspace).
   */
  const openModuleBesideSession = useCallback(
    (moduleId: string, sessionId: string, cwd: string) => {
      const mod = installedModulesRef.current.find((m) => m.id === moduleId);
      if (!mod || !sessionsRef.current.some((s) => s.id === sessionId)) return;
      const existing = moduleTabsRef.current.find((t) => t.moduleId === moduleId && t.context?.sessionId === sessionId);
      if (existing) {
        showSessionInDock(existing.id);
        showSessionInDock(sessionId);
        return;
      }
      // go to the chat (its workspace, its group), then split its group to the right
      const owner = inactiveWorkspaceOfTab(workspacesRef.current, sessionId);
      if (owner) switchWorkspace(owner.id);
      showSessionInDock(sessionId);
      addCompanionTab(mod, cwd, sessionId);
    },
    [addCompanionTab, showSessionInDock, switchWorkspace]
  );
  openModuleBesideSessionRef.current = openModuleBesideSession;

  // Uninstalled modules close their tabs (only once main has answered at least once)
  useEffect(() => {
    if (!modulesLoaded || !modulesListOkRef.current) return;
    const ids = new Set(installedModules.map((m) => m.id));
    const stale = moduleTabsRef.current.filter((t) => !ids.has(t.moduleId));
    if (stale.length === 0) return;
    let tree = dockTreeRef.current;
    for (const t of stale) tree = removeTab(tree, t.id);
    const next = moduleTabsRef.current.filter((t) => ids.has(t.moduleId));
    moduleTabsRef.current = next;
    setModuleTabs(next);
    commitDock(tree, null);
  }, [installedModules, modulesLoaded, commitDock]);

  useEffect(() => {
    if (!bootstrappedRef.current) return;
    writeSessionModuleTabs(moduleTabs, libraryOpen, moduleSeqRef.current);
  }, [moduleTabs, libraryOpen]);

  const launchableModules = useMemo(
    () =>
      installedModules
        .filter((m) => m.enabled && moduleHasUi(m))
        .sort((a, b) => a.manifest.name.localeCompare(b.manifest.name)),
    [installedModules]
  );

  const handlePastePathToTerminal = useCallback((filePath: string) => {
    const quoted = /\s/.test(filePath) ? `"${filePath.replace(/"/g, '\\"')}"` : filePath;
    const targetId = focusedSessionIdRef.current;
    const isTerminal = targetId && sessionsRef.current.some((s) => s.id === targetId);
    if (isTerminal && targetId) {
      window.termdesk.writeSession(targetId, `${quoted} `);
    } else {
      navigator.clipboard.writeText(quoted).catch(() => {});
    }
  }, []);

  /** Running modules got their PATH when they started: restart those that use the new program. */
  const reloadModulesNeeding = async (need: Requirement) => {
    for (const m of installedModulesRef.current) {
      if (m.enabled && moduleNeeds(m).includes(need)) await modulesApi?.reload(m.id).catch(() => {});
    }
  };

  /** Offers the installer of a missing program and runs it in a tab. true: ready to use. */
  const offerInstall = useCallback(
    async (tool: InstallTarget, agreedAlready = false): Promise<boolean> => {
      const refreshTools = () => window.termdesk.checkTools().then(setTools).catch(() => {});
      const info = await window.termdesk.getToolInstallInfo(tool);
      if (info.found) {
        void refreshTools();
        return true;
      }
      if (info.customCommand) {
        pushToast(
          `${info.label} was not found`,
          `Settings points it to "${info.customCommand}". Fix it under Settings → System → CLI commands.`,
          9000
        );
        return false;
      }
      const agreed = agreedAlready || await new Promise<boolean>((resolve) => {
        setInstallPrompt({
          info,
          answer: (install) => {
            setInstallPrompt(null);
            resolve(install);
          },
        });
      });
      if (!agreed) return false;

      const created = await window.termdesk.createSession({
        tool: 'shell',
        cwd: '',
        title: `Install ${info.label}`,
        installTool: tool,
      });
      const exit = new Promise<number | null>((resolve) => installExitRef.current.set(created.id, resolve));
      setSessions((prev) => (prev.some((s) => s.id === created.id) ? prev : [...prev, created]));
      showSessionInDock(created.id);
      // It may have ended before anyone listened (no network tool, for example)
      const now = (await window.termdesk.listSessions()).find((s) => s.id === created.id);
      if (now?.status === 'exited') installExitRef.current.get(created.id)?.(now.exitCode ?? 1);
      const code = await exit;
      installExitRef.current.delete(created.id);
      if (code === null) return false;

      const after = await window.termdesk.getToolInstallInfo(tool);
      void refreshTools();
      // (winget and package managers can end with an error although the program is there)
      if (!after.found) {
        pushToast(
          `${info.label} was not installed`,
          code !== 0 ? 'The installer failed: its tab says why.' : 'The installer ended, but Vice cannot find the program.',
          9000
        );
        return false;
      }
      await handleTerminateSession(created.id);
      return true;
    },
    [handleTerminateSession, pushToast, showSessionInDock]
  );

  /** Before starting `tool`: true when its CLI is there (or was just installed). */
  const ensureTool = useCallback(
    async (tool: ToolKind): Promise<boolean> => {
      if (tool === 'shell' || hostPlatform() === 'web') return true;
      if (toolsRef.current?.[tool]?.found !== false) return true;
      let pending = pendingInstallsRef.current.get(tool);
      if (!pending) {
        pending = offerInstall(tool).finally(() => pendingInstallsRef.current.delete(tool));
        pendingInstallsRef.current.set(tool, pending);
      }
      return pending;
    },
    [offerInstall]
  );

  /** Asks (once) about programs that are missing and installs them. */
  const ensureRequirements = useCallback(
    async (needs: Requirement[]): Promise<void> => {
      if (hostPlatform() === 'web') return;
      for (const need of needs) {
        if (askedRequirementsRef.current.has(need)) {
          await pendingInstallsRef.current.get(need);
          continue;
        }
        askedRequirementsRef.current.add(need);
        const before = await window.termdesk.getToolInstallInfo(need);
        if (before.found) continue;
        const pending = offerInstall(need).finally(() => pendingInstallsRef.current.delete(need));
        pendingInstallsRef.current.set(need, pending);
        if (await pending) await reloadModulesNeeding(need);
      }
    },
    [offerInstall]
  );
  const ensureModuleNeeds = useCallback(
    (mod: InstalledModule | undefined) => {
      if (!mod?.enabled) return;
      ensureRequirements(moduleNeeds(mod)).catch((err) =>
        pushToast('Could not check what the module needs', String((err as Error)?.message || err))
      );
    },
    [ensureRequirements, pushToast]
  );
  ensureModuleNeedsRef.current = ensureModuleNeeds;
  ensureRequirementsRef.current = ensureRequirements;

  /** Which programs are missing, and which of them to install. `always`: also when nothing is. */
  const runSetup = useCallback(
    async (always: boolean) => {
      const targets: InstallTarget[] = always
        ? ['claude', 'codex', 'agy', ...REQUIREMENTS]
        : ['claude', 'codex', 'agy', 'node', 'git'];
      const items = await Promise.all(targets.map((t) => window.termdesk.getToolInstallInfo(t)));
      const missing = items.filter((i) => !i.found && !i.customCommand);
      const agents = items.filter((i) => !(REQUIREMENTS as readonly string[]).includes(i.tool));
      // One agent CLI is enough to work with: the others are offered when they are started
      const worthAsking = agents.every((i) => !i.found) || missing.some((i) => i.tool === 'node' || i.tool === 'git');
      if (!always) {
        const saved = await window.termdesk.updateSettings({ setupShown: true });
        setSettings(saved);
        if (!worthAsking) return;
      }
      const chosen = await new Promise<InstallTarget[]>((resolve) => {
        setSetupPrompt({
          items: items.filter((i) => !i.customCommand),
          preselected: missing.filter((i) => !i.manual && (i.tool === 'node' || i.tool === 'git')).map((i) => i.tool),
          answer: (install) => {
            setSetupPrompt(null);
            resolve(install);
          },
        });
      });
      // One after the other: two package managers at once would block each other
      for (const tool of chosen) {
        const pending = offerInstall(tool, true).finally(() => pendingInstallsRef.current.delete(tool));
        pendingInstallsRef.current.set(tool, pending);
        if ((await pending) && (REQUIREMENTS as readonly string[]).includes(tool)) {
          await reloadModulesNeeding(tool as Requirement);
        }
      }
    },
    [offerInstall]
  );

  // First start
  const setupStartedRef = useRef(false);
  useEffect(() => {
    if (!settings || !tools || settings.setupShown || setupStartedRef.current || hostPlatform() === 'web') return;
    setupStartedRef.current = true;
    runSetup(false).catch(() => {});
  }, [settings, tools, runSetup]);

  // A module installed since the start: ask for what it needs right away
  const knownModulesRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!modulesLoaded) return;
    const known = knownModulesRef.current;
    knownModulesRef.current = new Set(installedModules.map((m) => m.id));
    if (known) for (const m of installedModules) if (!known.has(m.id)) ensureModuleNeeds(m);
  }, [installedModules, modulesLoaded, ensureModuleNeeds]);

  const createAndShowSession = useCallback(
    async (
      req: CreateSessionRequest,
      opts?: { inNewPane?: boolean; targetLeafId?: string }
    ) => {
      if (!(await ensureTool(req.tool))) throw new ToolMissingError(req.tool);
      if (req.tool === 'claude') {
        const s = await window.termdesk.getSettings();
        const profile = s.profiles.find((p) => p.id === (req.profileId || s.activeProfileId));
        if (profile?.apiKey && profile.useAgentSdk) await ensureRequirements(['node']); // Vice Agent
      }
      setPendingRestore(null);
      const created = await window.termdesk.createSession(req);
      terminatedIdsRef.current.delete(created.id);
      setSessions((prev) =>
        prev.some((s) => s.id === created.id)
          ? prev.map((s) => (s.id === created.id ? { ...s, ...created } : s))
          : [...prev, created]
      );
      showSessionInDock(created.id, opts);
      return created;
    },
    [ensureTool, ensureRequirements, showSessionInDock]
  );

  const activeProfile = useMemo<ClaudeProfile>(() => {
    if (!settings) {
      return { id: 'default', name: 'Default', configDir: '', color: '#d49a6a', isDefault: true };
    }
    return (
      settings.profiles.find((p) => p.id === settings.activeProfileId) || settings.profiles[0]
    );
  }, [settings]);

  // Latest handleLaunchNew (Explorer launch requests, toast "Switch & start" actions)
  const launchNewRef = useRef<(opts: LaunchNewOpts) => Promise<void>>(
    async () => {}
  );

  // A missing (moved) folder -> its same-named replacement: select it and, when the old one was
  // pinned, move the pin (pin the new folder first, then unpin the old one; sequential IPC).
  const handleRelocateFolder = useCallback(
    async (fromPath: string, to: WorkspaceFolder) => {
      setSelectedFolder(to.path);
      const from = foldersRef.current.find((f) => sameFolder(f.path, fromPath));
      if (!from?.pinned) return;
      try {
        if (!to.pinned) await window.termdesk.pinFolder(to.path);
        const updated = await window.termdesk.unpinFolder(from.path);
        setSettings(updated);
      } catch (err) {
        pushToast('Could not move the pin', err instanceof Error ? err.message : String(err || ''));
      }
      await refreshHistory();
    },
    [pushToast, refreshHistory]
  );

  const handleLaunchNew = useCallback(
    async (opts: {
      tool: ToolKind;
      cwd: string;
      extraArgs?: string[];
      continueLatest?: boolean;
      profileId?: string;
      inNewPane?: boolean;
      targetLeafId?: string;
      /** Module vice.terminal.run: program typed into the new shell. */
      run?: { command: string; args: string[] };
      title?: string;
    }) => {
      // No sidebar folder ("Any"): start where the user is working (focused tab's folder) instead
      // of silently falling back to the home directory.
      let cwd = opts.cwd;
      if (!cwd) {
        const focused = sessionsRef.current.find((s) => s.id === focusedSessionIdRef.current);
        cwd = focused?.cwd || '';
      }
      try {
        await createAndShowSession(
          {
            tool: opts.tool,
            cwd,
            strictCwd: true,
            profileId: opts.tool === 'claude' ? opts.profileId || activeProfile.id : undefined,
            extraArgs: opts.extraArgs,
            continueLatest: opts.continueLatest,
            ...(opts.run ? { run: opts.run } : {}),
            ...(opts.title ? { title: opts.title } : {}),
          },
          { inNewPane: opts.inNewPane, targetLeafId: opts.targetLeafId }
        );
      } catch (err) {
        if (err instanceof ToolMissingError) return; // the user was asked, and knows
        const msg = String((err as Error)?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
        if (/Folder not found/i.test(msg)) {
          // Moved project: a same-named folder elsewhere is offered as a one-click switch
          const candidate = cwd ? findRelocationCandidate({ path: cwd }, foldersRef.current) : null;
          if (candidate) {
            pushToast(
              'Folder not found',
              `${cwd} no longer exists. It looks like it moved to ${candidate.path}.`,
              12000,
              {
                label: 'Switch & start',
                run: () => {
                  void handleRelocateFolder(cwd, candidate);
                  void launchNewRef.current({ ...opts, cwd: candidate.path });
                },
              }
            );
          } else {
            pushToast(
              'Folder not found',
              `${cwd} — it was moved or deleted. Unpin it or pick another folder.`,
              7000
            );
          }
          return;
        }
        pushToast('Could not start session', msg, 7000);
      }
    },
    [activeProfile.id, createAndShowSession, pushToast, handleRelocateFolder]
  );

  /**
   * New menu -> a module with a `ui.companion`: a new workspace with the companion terminal on the
   * left (in the folder) and a tab of the module bound to that terminal on the right.
   */
  const launchModuleWithCompanion = useCallback(
    async (moduleId: string, cwdIn: string) => {
      const mod = installedModulesRef.current.find((m) => m.id === moduleId);
      const comp = mod?.manifest.ui?.companion;
      if (!mod || !comp) return;
      if (!(await ensureTool(comp.tool))) return;
      let cwd = cwdIn;
      if (!cwd) {
        const focused = sessionsRef.current.find((s) => s.id === focusedSessionIdRef.current);
        cwd = focused?.cwd || '';
      }
      newWorkspace();
      renameWorkspace(workspacesRef.current.activeId, companionWorkspaceName(mod, cwd));
      let created: { id: string };
      try {
        created = await createAndShowSession({
          tool: comp.tool,
          cwd,
          strictCwd: true,
          profileId: comp.tool === 'claude' ? activeProfile.id : undefined,
          extraArgs: comp.args,
        });
      } catch (err) {
        const msg = String((err as Error)?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
        pushToast('Could not start session', msg, 7000);
        return;
      }
      addCompanionTab(mod, cwd, created.id);
      modulesApi?.launch?.(moduleId, { cwd, sessionId: created.id }).catch(() => {});
    },
    [activeProfile.id, addCompanionTab, createAndShowSession, ensureTool, modulesApi, newWorkspace, pushToast, renameWorkspace]
  );

  /** Sidebar / rail: open a module in the selected project (a companion module gets its chat). */
  const openModuleFromSidebar = useMemo(
    () =>
      modulesApi
        ? (id: string, opts?: { inNewPane?: boolean; cwd?: string; newTab?: boolean }) => {
            const mod = installedModules.find((m) => m.id === id);
            if (opts?.cwd !== undefined && mod?.manifest.ui?.companion) void launchModuleWithCompanion(id, opts.cwd);
            else openModuleTab(id, opts);
          }
        : undefined,
    [modulesApi, installedModules, launchModuleWithCompanion, openModuleTab]
  );

  // Explorer right-click "Vice ▸ Claude / Codex / AGY / Shell": main queues the request; we pull it
  // once bootstrapped (fresh launch) and whenever main notifies (running / tray instance).
  launchNewRef.current = handleLaunchNew;
  useEffect(() => {
    let disposed = false;
    let busy = false;
    const run = async () => {
      if (disposed || busy || !bootstrappedRef.current) return;
      busy = true;
      try {
        const requests = await window.termdesk.consumeLaunchRequests().catch(() => []);
        for (const req of requests) {
          if (disposed) break;
          // Module terminal.run requests don't change the sidebar folder
          if (!req.run) setSelectedFolder(req.folder);
          await launchNewRef
            .current({ tool: req.tool, cwd: req.folder, run: req.run, title: req.title })
            .catch(() => {});
        }
      } finally {
        busy = false;
      }
    };
    const unsub = window.termdesk.onLaunchRequest(() => {
      run().catch(() => {});
    });
    const boot = window.setInterval(() => {
      if (!bootstrappedRef.current) return;
      window.clearInterval(boot);
      run().catch(() => {});
    }, 150);
    return () => {
      disposed = true;
      unsub();
      window.clearInterval(boot);
    };
  }, []);

  const handleLaunchDual = useCallback(
    async (cwd: string) => {
      if (!(await ensureTool('claude')) || !(await ensureTool('agy'))) return;
      setPendingRestore(null);
      const claudeSess = await window.termdesk.createSession({
        tool: 'claude',
        cwd,
        profileId: activeProfile.id,
      });
      const agySess = await window.termdesk.createSession({
        tool: 'agy',
        cwd,
      });
      setSessions((prev) => {
        const next = [...prev];
        for (const item of [claudeSess, agySess]) {
          const idx = next.findIndex((s) => s.id === item.id);
          if (idx === -1) next.push(item);
          else next[idx] = { ...next[idx], ...item };
        }
        return next;
      });
      const dual = createDualDock(claudeSess.id, agySess.id);
      setDockTree(dual);
      setFocusedLeafId(dual.children[0].id);
      setZoomedLeafId(null);
    },
    [activeProfile.id, ensureTool]
  );

  // 1-Click Agent Handoff: transfers clean recent transcript to another tool/account in a split pane (0 extra API calls)
  const handleHandoffSession = useCallback(
    async (sourceSession: TerminalSession, targetTool: ToolKind, targetProfileId?: string) => {
      const clean = await window.termdesk.getCleanTranscript(sourceSession.id);
      const tail = clean ? clean.slice(-4200).trim() : '';
      const handoffPrompt = tail
        ? `Continue from the previous ${sourceSession.tool.toUpperCase()} session ("${sourceSession.title}") in this repository. Recent terminal context:\n\n${tail}\n\nPlease review the current state and tell me you are ready to continue.`
        : `Continue working on the task from "${sourceSession.title}" in this repository.`;
      navigator.clipboard.writeText(handoffPrompt).catch(() => {});
      const created = await createAndShowSession(
        {
          tool: targetTool,
          cwd: sourceSession.cwd,
          title: `Handoff · ${sourceSession.title}`,
          profileId: targetTool === 'claude' ? targetProfileId || activeProfile.id : undefined,
        },
        { inNewPane: true }
      );
      window.setTimeout(() => {
        window.termdesk.writeSession(created.id, `\x1b[200~${handoffPrompt}\x1b[201~`);
      }, 2200);
    },
    [activeProfile.id, createAndShowSession]
  );

  // 1-Click Git Diff Review with Claude or AGY
  const handleReviewGitWithAgent = useCallback(
    async (tool: ToolKind, cwd: string, prompt: string) => {
      const created = await createAndShowSession(
        {
          tool,
          cwd,
          title: `Git Review · ${tool.toUpperCase()}`,
          profileId: tool === 'claude' ? activeProfile.id : undefined,
        },
        { inNewPane: true }
      );
      window.setTimeout(() => {
        window.termdesk.writeSession(created.id, `\x1b[200~${prompt}\x1b[201~`);
      }, 2200);
    },
    [activeProfile.id, createAndShowSession]
  );

  // Saved Workspace Presets
  const handleSaveCurrentAsPreset = useCallback(
    (name: string) => {
      const visibleIds = collectVisibleSessionIds(dockTreeRef.current);
      const panes = visibleIds
        .map((id) => sessionsRef.current.find((s) => s.id === id))
        .filter((s): s is TerminalSession => Boolean(s))
        .map((s) => ({
          tool: s.tool,
          cwd: s.cwd,
          profileId: s.profileId,
          extraArgs: s.extraArgs,
        }));
      if (panes.length === 0) return;
      const preset: WorkspacePreset = {
        id: `preset-${Date.now()}`,
        name,
        layout: panes.length === 1 ? 'single' : panes.length === 2 ? 'split-h' : 'grid',
        panes,
      };
      const existing = settingsRef.current?.workspacePresets || [];
      const nextPresets = [...existing, preset];
      setSettings((prev) => (prev ? { ...prev, workspacePresets: nextPresets } : prev));
      window.termdesk
        .updateSettings({ workspacePresets: nextPresets })
        .then(setSettings)
        .catch(() => {});
    },
    []
  );

  const handleModuleRailChange = useCallback((moduleRail: ModuleRailEntry[]) => {
    setSettings((prev) => (prev ? { ...prev, moduleRail } : prev));
    window.termdesk
      .updateSettings({ moduleRail })
      .then(setSettings)
      .catch(() => {});
  }, []);

  const handleDeletePreset = useCallback((id: string) => {
    const existing = settingsRef.current?.workspacePresets || [];
    const nextPresets = existing.filter((p) => p.id !== id);
    setSettings((prev) => (prev ? { ...prev, workspacePresets: nextPresets } : prev));
    window.termdesk
      .updateSettings({ workspacePresets: nextPresets })
      .then(setSettings)
      .catch(() => {});
  }, []);

  const handleLaunchPreset = useCallback(
    async (preset: WorkspacePreset) => {
      if (!preset.panes.length) return;
      for (const tool of new Set(preset.panes.map((p) => p.tool))) if (!(await ensureTool(tool))) return;
      setPendingRestore(null);
      let tree: DockNode = createEmptyDock();
      let focusId = tree.id;
      const createdList: TerminalSession[] = [];
      for (let i = 0; i < preset.panes.length; i++) {
        const pn = preset.panes[i];
        const created = await window.termdesk.createSession({
          tool: pn.tool,
          cwd: pn.cwd || selectedFolder || '',
          profileId: pn.tool === 'claude' ? pn.profileId || activeProfile.id : undefined,
          extraArgs: pn.extraArgs,
        });
        createdList.push(created);
        // One group per preset pane (tabs that were open before are adopted by the first group)
        const placed = placeTabInDock(tree, created.id, {
          focusedLeafId: focusId,
          inNewPane: i > 0,
        });
        tree = placed.tree;
        focusId = placed.focusedLeafId;
      }
      setSessions((prev) => {
        const next = [...prev];
        for (const item of createdList) {
          const idx = next.findIndex((s) => s.id === item.id);
          if (idx === -1) next.push(item);
          else next[idx] = { ...next[idx], ...item };
        }
        return next;
      });
      setDockTree(tree);
      setFocusedLeafId(focusId);
      setZoomedLeafId(null);
    },
    [activeProfile.id, ensureTool, selectedFolder]
  );

  const handleResumeHistory = useCallback(
    async (
      item: HistoryItem,
      opts?: { fork?: boolean; inNewPane?: boolean; profileId?: string }
    ) => {
      const targetProfileId =
        item.tool === 'claude' ? opts?.profileId || item.profileId || activeProfile.id : undefined;
      const aliasTitle = settingsRef.current?.chatAliases?.[`${item.tool}:${item.id}`];
      const displayTitle = aliasTitle || item.title;

      if (!opts?.fork) {
        const existing = sessionsRef.current.find(
          (s) =>
            s.tool === item.tool &&
            s.resumeId === item.id &&
            s.status !== 'exited' &&
            (item.tool !== 'claude' || s.profileId === targetProfileId)
        );
        if (existing) {
          showSessionInDock(existing.id, { inNewPane: opts?.inNewPane });
          return;
        }
      }

      const cwd = item.cwd || selectedFolder || '';
      await createAndShowSession(
        {
          tool: item.tool,
          cwd,
          title: displayTitle,
          profileId: targetProfileId,
          sourceProfileId: item.tool === 'claude' ? item.profileId : undefined,
          resumeId: item.id,
          forkSession: opts?.fork,
        },
        { inNewPane: opts?.inNewPane }
      );
    },
    [activeProfile.id, showSessionInDock, createAndShowSession, selectedFolder]
  );

  const handleSetChatAlias = useCallback((item: HistoryItem, rawAlias: string) => {
    const key = `${item.tool}:${item.id}`;
    const trimmed = rawAlias.trim();
    const prevAliases = settingsRef.current?.chatAliases || {};
    const nextAliases: Record<string, string> = { ...prevAliases };
    if (trimmed) {
      nextAliases[key] = trimmed;
    } else {
      delete nextAliases[key];
    }
    setSettings((prev) => (prev ? { ...prev, chatAliases: nextAliases } : prev));
    window.termdesk
      .updateSettings({ chatAliases: nextAliases })
      .then(setSettings)
      .catch(() => {});
  }, []);

  const handleTogglePinChat = useCallback((item: HistoryItem) => {
    const key = `${item.tool}:${item.id}`;
    const prevPinned = settingsRef.current?.pinnedChats || [];
    const nextPinned = prevPinned.includes(key)
      ? prevPinned.filter((k) => k !== key)
      : [key, ...prevPinned];
    setSettings((prev) => (prev ? { ...prev, pinnedChats: nextPinned } : prev));
    window.termdesk
      .updateSettings({ pinnedChats: nextPinned })
      .then(setSettings)
      .catch(() => {});
  }, []);

  // Soft-delete chat -> moves into Trash for 14 days before permanent disk removal
  const handleTrashChat = useCallback((item: HistoryItem) => {
    const key = `${item.tool}:${item.profileId || 'default'}:${item.id}`;
    const aliasKey = `${item.tool}:${item.id}`;
    const now = Date.now();
    const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000;
    const displayTitle = settingsRef.current?.chatAliases?.[aliasKey] || item.title;

    const entry: TrashedChatEntry = {
      key,
      id: item.id,
      tool: item.tool,
      profileId: item.profileId,
      profileName: item.profileName,
      profileColor: item.profileColor,
      title: displayTitle,
      cwd: item.cwd,
      trashedAt: now,
      expiresAt: now + FOURTEEN_DAYS_MS,
    };

    const prevTrashed = settingsRef.current?.trashedChats || [];
    const nextTrashed = [entry, ...prevTrashed.filter((t) => t.key !== key)];
    const prevPinned = settingsRef.current?.pinnedChats || [];
    const nextPinned = prevPinned.filter((k) => k !== aliasKey);

    setHistoryItems((prev) =>
      prev.filter(
        (h) => !(h.tool === item.tool && h.id === item.id && (h.profileId || 'default') === (item.profileId || 'default'))
      )
    );
    setSettings((prev) =>
      prev ? { ...prev, trashedChats: nextTrashed, pinnedChats: nextPinned } : prev
    );
    window.termdesk
      .updateSettings({ trashedChats: nextTrashed, pinnedChats: nextPinned })
      .then(setSettings)
      .catch(() => {});
  }, []);

  const handleRestoreChat = useCallback(
    async (entry: TrashedChatEntry) => {
      const prevTrashed = settingsRef.current?.trashedChats || [];
      const nextTrashed = prevTrashed.filter((t) => t.key !== entry.key);
      setSettings((prev) => (prev ? { ...prev, trashedChats: nextTrashed } : prev));
      const updated = await window.termdesk.updateSettings({ trashedChats: nextTrashed });
      setSettings(updated);
      await refreshHistory();
    },
    [refreshHistory]
  );

  const handlePermanentDeleteChat = useCallback(async (entry: TrashedChatEntry) => {
    await window.termdesk.permanentlyDeleteHistoryItem({
      id: entry.id,
      tool: entry.tool,
      profileId: entry.profileId,
    });
    const prevTrashed = settingsRef.current?.trashedChats || [];
    const nextTrashed = prevTrashed.filter((t) => t.key !== entry.key);
    const nextAliases = { ...(settingsRef.current?.chatAliases || {}) };
    delete nextAliases[`${entry.tool}:${entry.id}`];
    setSettings((prev) =>
      prev ? { ...prev, trashedChats: nextTrashed, chatAliases: nextAliases } : prev
    );
    window.termdesk
      .updateSettings({ trashedChats: nextTrashed, chatAliases: nextAliases })
      .then(setSettings)
      .catch(() => {});
  }, []);

  const handleEmptyTrash = useCallback(async () => {
    const items = settingsRef.current?.trashedChats || [];
    if (items.length === 0) return;
    const nextAliases = { ...(settingsRef.current?.chatAliases || {}) };
    for (const entry of items) {
      await window.termdesk
        .permanentlyDeleteHistoryItem({
          id: entry.id,
          tool: entry.tool,
          profileId: entry.profileId,
        })
        .catch(() => {});
      delete nextAliases[`${entry.tool}:${entry.id}`];
    }
    setSettings((prev) => (prev ? { ...prev, trashedChats: [], chatAliases: nextAliases } : prev));
    window.termdesk
      .updateSettings({ trashedChats: [], chatAliases: nextAliases })
      .then(setSettings)
      .catch(() => {});
  }, []);

  const handleRestartSession = useCallback(
    async (sessionId: string) => {
      let restarted: TerminalSession | null = null;
      try {
        restarted = await window.termdesk.restartSession(sessionId);
      } catch (err) {
        pushToast(
          'Could not restart session',
          err instanceof Error ? err.message : String(err || 'Unknown error')
        );
        return;
      }
      if (!restarted) return;
      const next = restarted;
      setSessions((prev) => prev.map((s) => (s.id === sessionId ? next : s)));
    },
    [pushToast]
  );

  const handleCommitRename = useCallback(async () => {
    if (!renamingSessionId) return;
    const nextTitle = renameDraft.trim();
    const targetId = renamingSessionId;
    setRenamingSessionId(null);
    if (!nextTitle) return;
    const updated = await window.termdesk.renameSession(targetId, nextTitle);
    if (updated) {
      setSessions((prev) => prev.map((s) => (s.id === targetId ? updated : s)));
    }
  }, [renameDraft, renamingSessionId]);

  const toggleZoomFocusedPane = useCallback(() => {
    const allLeaves = collectLeaves(dockTreeRef.current);
    if (allLeaves.length <= 1) return;
    setZoomedLeafId((prev) => (prev === null ? focusedLeafIdRef.current : null));
  }, []);

  const waitingSessions = useMemo(
    () => sessions.filter((s) => s.status === 'waiting'),
    [sessions]
  );

  const runningCount = useMemo(
    () => sessions.filter((s) => s.status === 'running').length,
    [sessions]
  );

  const jumpToNextWaiting = useCallback(() => {
    if (waitingSessions.length === 0) return;
    const curId = focusedSessionIdRef.current;
    const idx = waitingSessions.findIndex((s) => s.id === curId);
    const next = waitingSessions[(idx + 1) % waitingSessions.length];
    showSessionInDock(next.id);
  }, [waitingSessions, showSessionInDock]);

  const broadcastTargets = useMemo(() => {
    if (broadcastScope === 'visible') {
      return sessions.filter((s) => visibleSessionSet.has(s.id) && s.status !== 'exited');
    }
    return sessions.filter((s) => s.status !== 'exited');
  }, [broadcastScope, visibleSessionSet, sessions]);

  const handleSendBroadcast = useCallback(() => {
    const text = broadcastText;
    if (!text.trim() || broadcastTargets.length === 0) return;
    const isMultiline = text.includes('\n');
    const body = isMultiline ? `\x1b[200~${text}\x1b[201~` : text;
    for (const target of broadcastTargets) {
      window.termdesk.writeSession(target.id, body);
      if (broadcastAutoEnter) {
        setTimeout(() => {
          window.termdesk.writeSession(target.id, '\r');
        }, isMultiline ? 50 : 15);
      }
    }
    setBroadcastText('');
    broadcastInputRef.current?.focus();
  }, [broadcastAutoEnter, broadcastTargets, broadcastText]);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();

      if (modKey(e) && !e.shiftKey && key === 'k') {
        e.preventDefault();
        setPaletteMode('all');
        setPaletteOpen((v) => !v);
        return;
      }
      if (modKey(e) && e.shiftKey && key === 'p') {
        e.preventDefault();
        setPaletteMode('files');
        setPaletteOpen(true);
        return;
      }
      if (modKey(e) && e.shiftKey && key === 't') {
        e.preventDefault();
        setNewTabModalOpen(true);
        return;
      }
      if (modKey(e) && e.shiftKey && key === 'o') {
        e.preventDefault();
        handlePickAndOpenFile().catch(() => {});
        return;
      }
      if (modKey(e) && e.shiftKey && key === 'b') {
        e.preventDefault();
        setBroadcastOpen((v) => {
          const next = !v;
          if (next) setTimeout(() => broadcastInputRef.current?.focus(), 20);
          return next;
        });
        return;
      }
      if (modKey(e) && !e.shiftKey && key === '\\') {
        e.preventDefault();
        setSidebarOpen((v) => !v);
        return;
      }
      if (primaryKey(e) && e.shiftKey && key === 'z') {
        e.preventDefault();
        toggleZoomFocusedPane();
        return;
      }
      // Ctrl+Shift+W -> Close preview tab OR hide focused terminal from dock (keeps process running safely!)
      if (primaryKey(e) && e.shiftKey && key === 'w' && focusedSessionIdRef.current) {
        e.preventDefault();
        const curPreview = previewTabsRef.current.find(
          (t) => t.id === focusedSessionIdRef.current
        );
        if (curPreview) {
          handleClosePreviewTab(curPreview.id);
          return;
        }
        const curDiff = gitDiffTabsRef.current.find(
          (t) => t.id === focusedSessionIdRef.current
        );
        if (curDiff) {
          handleCloseGitDiffTab(curDiff.id);
          return;
        }
        if (focusedSessionIdRef.current === LIBRARY_TAB_ID) {
          handleCloseLibrary();
          return;
        }
        const curModule = moduleTabsRef.current.find((t) => t.id === focusedSessionIdRef.current);
        if (curModule) {
          handleCloseModuleTab(curModule.id);
          return;
        }
        const cur = sessionsRef.current.find((s) => s.id === focusedSessionIdRef.current);
        if (cur) {
          if (cur.status === 'running' || cur.status === 'waiting') {
            handleHideSessionFromDock(cur.id);
          } else {
            handleTerminateSession(cur.id);
          }
        }
        return;
      }
      // (macOS: Option+W types a character, so look at the key itself too)
      if (e.altKey && !e.ctrlKey && !e.metaKey && (key === 'w' || e.code === 'KeyW')) {
        e.preventDefault();
        jumpToNextWaiting();
        return;
      }
      // Ctrl+Tab / Ctrl+Shift+Tab: cycle the tabs of the focused group
      if (e.ctrlKey && key === 'tab') {
        const group = findLeafById(dockTreeRef.current, focusedLeafIdRef.current);
        const list = group?.tabs || [];
        if (list.length > 1) {
          e.preventDefault();
          const curIdx = list.indexOf(group?.sessionId || '');
          const delta = e.shiftKey ? -1 : 1;
          const nextIdx = (curIdx + delta + list.length) % list.length;
          handleActivateTab(list[nextIdx]);
        } else if (list.length === 1) {
          e.preventDefault();
        }
        return;
      }
      // Ctrl+PageUp / Ctrl+PageDown: previous / next workspace
      if (primaryKey(e) && !e.altKey && !e.shiftKey && (e.key === 'PageUp' || e.key === 'PageDown')) {
        if (cycleWorkspace(e.key === 'PageUp' ? -1 : 1)) e.preventDefault();
        return;
      }
      if (primaryKey(e) && (e.key === '=' || e.key === '+' || e.key === '-' || e.key === '0')) {
        e.preventDefault();
        handleAdjustFontSize(e.key === '0' ? 'reset' : e.key === '-' ? -1 : 1);
        return;
      }
      // Ctrl+1..8: Nth tab of the focused group, Ctrl+9: its last tab (VS Code / browser style)
      if (primaryKey(e) && !e.shiftKey && /^[1-9]$/.test(e.key)) {
        const group = findLeafById(dockTreeRef.current, focusedLeafIdRef.current);
        const list = group?.tabs || [];
        const n = Number(e.key);
        const target = n === 9 ? list[list.length - 1] : list[n - 1];
        if (target) {
          e.preventDefault();
          handleActivateTab(target);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleActivateTab,
    handleAdjustFontSize,
    cycleWorkspace,
    handleCloseGitDiffTab,
    handleCloseLibrary,
    handleCloseModuleTab,
    handleClosePreviewTab,
    handleHideSessionFromDock,
    handlePickAndOpenFile,
    handleTerminateSession,
    jumpToNextWaiting,
    showSessionInDock,
    toggleZoomFocusedPane,
  ]);

  const handleAddFolder = async () => {
    const picked = await window.termdesk.pickFolder();
    if (!picked) return;
    const updated = await window.termdesk.pinFolder(picked);
    setSettings(updated);
    await refreshHistory();
    setSelectedFolder(picked);
  };

  const handleTogglePin = async (folderPath: string, pinned: boolean) => {
    const updated = pinned
      ? await window.termdesk.unpinFolder(folderPath)
      : await window.termdesk.pinFolder(folderPath);
    setSettings(updated);
    await refreshHistory();
  };

  const handleSelectActiveProfile = async (id: string) => {
    const updated = await window.termdesk.setActiveProfile(id);
    setSettings(updated);
    setAccountDropdownOpen(false);
  };

  const handleLaunchProfileLogin = async (profile: ClaudeProfile) => {
    const cwd = selectedFolder || folders[0]?.path || '';
    await createAndShowSession({
      tool: 'claude',
      cwd,
      title: `Claude Login · ${profile.name}`,
      profileId: profile.id,
    });
  };

  const sessionMap = useMemo(() => {
    const m = new Map<string, TerminalSession>();
    for (const s of sessions) m.set(s.id, s);
    return m;
  }, [sessions]);

  // The history chat shown by the focused terminal tab, highlighted in the sidebar. Asked again
  // when the tab's status changes or history is rescanned: a brand-new Claude chat only gets its
  // id once Claude has written its transcript.
  const focusedTerminal = focusedSessionId ? sessionMap.get(focusedSessionId) : undefined;
  const focusedTerminalId = focusedTerminal?.id || null;
  const focusedTerminalStatus = focusedTerminal?.status;
  const [currentChatKey, setCurrentChatKey] = useState<string | null>(null);
  useEffect(() => {
    if (!focusedTerminalId) {
      setCurrentChatKey(null);
      return;
    }
    let cancelled = false;
    window.termdesk
      .getSessionChatId(focusedTerminalId)
      .then((r) => {
        if (!cancelled) setCurrentChatKey(r ? `${r.tool}:${r.chatId}` : null);
      })
      .catch(() => {
        if (!cancelled) setCurrentChatKey(null);
      });
    return () => {
      cancelled = true;
    };
  }, [focusedTerminalId, focusedTerminalStatus, historyItems]);

  const previewTabMap = useMemo(() => {
    const m = new Map<string, PreviewTab>();
    for (const t of previewTabs) m.set(t.id, t);
    return m;
  }, [previewTabs]);

  const gitDiffTabMap = useMemo(() => {
    const m = new Map<string, GitDiffTab>();
    for (const t of gitDiffTabs) m.set(t.id, t);
    return m;
  }, [gitDiffTabs]);

  // Keep the shared theme registry in step with settings.customThemes and the Theme Maker draft
  // (synchronous, so every getTerminalTheme() during this render sees them).
  setCustomThemes(settings?.customThemes);
  setThemeDraft(themeDraft);
  const themeVersion = themeRegistryVersion();
  const effectiveThemeId = themeDraft?.id ?? settings?.theme;
  const activeTheme = useMemo(
    () => getTerminalTheme(effectiveThemeId),
    // themeVersion: custom theme colors can change under the same id
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [effectiveThemeId, themeVersion]
  );
  const allThemes = useMemo(
    () => getAllThemes(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings?.customThemes]
  );

  const openThemeMaker = useCallback(
    (editingId?: string) => {
      setThemePopoverOpen(false);
      setSettingsModalOpen(false);
      setThemeMaker({ editingId, baseId: settings?.theme || 'obsidian', key: Date.now() });
    },
    [settings?.theme]
  );

  const saveCustomTheme = useCallback(async (def: CustomThemeDef) => {
    const prev = settingsRef.current;
    if (!prev) return;
    const list = (prev.customThemes || []).filter((t) => t.id !== def.id);
    const existing = (prev.customThemes || []).find((t) => t.id === def.id);
    const next = existing ? (prev.customThemes || []).map((t) => (t.id === def.id ? def : t)) : [...list, def];
    const saved = await window.termdesk.updateSettings({ customThemes: next, theme: def.id });
    setSettings(saved);
  }, []);

  const deleteCustomTheme = useCallback(async (id: string) => {
    const prev = settingsRef.current;
    if (!prev) return;
    const next = (prev.customThemes || []).filter((t) => t.id !== id);
    const patch: Partial<AppSettings> = { customThemes: next };
    if (prev.theme === id) patch.theme = 'obsidian';
    const saved = await window.termdesk.updateSettings(patch);
    setSettings(saved);
  }, []);

  const shellThemeVars = useMemo(
    () =>
      ({
        '--bg-root': activeTheme.ui.bgRoot,
        '--bg-titlebar': activeTheme.ui.bgTitlebar,
        '--bg-sidebar': activeTheme.ui.bgSidebar,
        '--bg-panel': activeTheme.ui.bgPanel,
        '--bg-elevated': activeTheme.ui.bgElevated,
        '--bg-hover': activeTheme.ui.bgHover,
        '--bg-active': activeTheme.ui.bgActive,
        '--bg-grid-gap': activeTheme.ui.bgGridGap,
        '--text-primary': activeTheme.ui.textPrimary,
        '--text-secondary': activeTheme.ui.textSecondary,
        '--text-muted': activeTheme.ui.textMuted,
        '--border-subtle': activeTheme.ui.borderSubtle,
        '--border-default': activeTheme.ui.borderDefault,
        '--border-strong': activeTheme.ui.borderStrong,
        '--accent-primary': activeTheme.ui.accentPrimary,
        '--accent-primary-soft': activeTheme.ui.accentPrimarySoft,
        '--accent-claude': activeTheme.ui.accentClaude,
        '--accent-agy': activeTheme.ui.accentAgy,
        '--accent-shell': activeTheme.ui.accentShell,
        '--accent-danger': activeTheme.ui.accentDanger,
        '--btn-primary-text': activeTheme.ui.btnPrimaryText,
      }) as React.CSSProperties,
    [activeTheme]
  );

  const moduleThemeCss = useMemo(
    () =>
      buildModuleThemeCss(
        {
          ...(shellThemeVars as Record<string, string>),
          '--accent-codex': '#2ec49c',
          '--font-ui':
            "'Segoe UI Variable Text', 'Segoe UI', -apple-system, BlinkMacSystemFont, Inter, sans-serif",
          '--font-mono': "'Cascadia Code', 'JetBrains Mono', Consolas, monospace",
          '--radius-sm': '6px',
          '--radius-md': '8px',
          '--radius-lg': '10px',
        },
        activeTheme.ui.isLight
      ),
    [shellThemeVars, activeTheme.ui.isLight]
  );
  const moduleThemeMode: 'light' | 'dark' = activeTheme.ui.isLight ? 'light' : 'dark';
  const moduleMap = useMemo(() => {
    const m = new Map<string, InstalledModule>();
    for (const mod of installedModules) m.set(mod.id, mod);
    return m;
  }, [installedModules]);
  const moduleTabMap = useMemo(() => {
    const m = new Map<string, ModuleTabState>();
    for (const t of moduleTabs) m.set(t.id, t);
    return m;
  }, [moduleTabs]);

  // Smart tab/pane close:
  // - If session is actively running or waiting for approval -> keep alive in background (Sidebar → Active)
  // - If session is idle / exited -> terminate process immediately to free RAM (chat stays in History!)
  const handleTabDismiss = useCallback(
    (sess: TerminalSession) => {
      if (sess.status === 'running' || sess.status === 'waiting') {
        handleHideSessionFromDock(sess.id);
        return;
      }
      handleTerminateSession(sess.id);
    },
    [handleHideSessionFromDock, handleTerminateSession]
  );

  const handleHideLeafFromDockSmart = useCallback(
    (leafId: string) => {
      const targetLeaf = findLeafById(dockTreeRef.current, leafId);
      if (targetLeaf?.sessionId) {
        const sess = sessionsRef.current.find((s) => s.id === targetLeaf.sessionId);
        if (sess) {
          handleTabDismiss(sess);
          return;
        }
      }
      handleHideLeafFromDock(leafId);
    },
    [handleHideLeafFromDock, handleTabDismiss]
  );

  // Plays the tab's collapse animation, then runs the real close/hide. The tab keeps its
  // "closing" look until it actually leaves the tab list (terminate is async), see prune below.
  const animateTabClose = useCallback((tabId: string, action: () => void) => {
    if (prefersReducedMotion()) {
      action();
      return;
    }
    const closing = closingTabIdsRef.current;
    if (closing.has(tabId)) return;
    closing.add(tabId);
    setClosingTabIds(new Set(closing));
    window.setTimeout(() => {
      action();
      // Safety net: if the tab is still around (e.g. close failed), restore it.
      window.setTimeout(() => {
        if (closingTabIdsRef.current.delete(tabId)) {
          setClosingTabIds(new Set(closingTabIdsRef.current));
        }
      }, 1500);
    }, 130);
  }, []);

  useEffect(() => {
    const closing = closingTabIdsRef.current;
    if (closing.size === 0) return;
    const present = new Set<string>([
      ...openTabSessions.map((s) => s.id),
      ...previewTabs.map((t) => t.id),
      ...gitDiffTabs.map((t) => t.id),
      ...moduleTabs.map((t) => t.id),
      ...(libraryOpen ? [LIBRARY_TAB_ID] : []),
    ]);
    let changed = false;
    for (const id of Array.from(closing)) {
      if (!present.has(id)) {
        closing.delete(id);
        changed = true;
      }
    }
    if (changed) setClosingTabIds(new Set(closing));
  }, [openTabSessions, previewTabs, gitDiffTabs, moduleTabs, libraryOpen]);

  // Keep every group's active tab scrolled into view in its tab strip.
  const activeTabsKey = visibleSessionIds.join('|');
  useEffect(() => {
    for (const id of activeTabsKey ? activeTabsKey.split('|') : []) {
      const el = document.querySelector<HTMLElement>(
        `.group-tabs-scroll [data-tab-id="${CSS.escape(id)}"]`
      );
      const host = el?.closest<HTMLElement>('.group-tabs-scroll');
      if (el && host) scrollTabIntoStrip(host, el);
    }
  }, [activeTabsKey]);

  // Unknown ids leave the groups; open tabs that sit in no group (remote / mobile-created
  // sessions, a layout rebuilt by a preset or the dual launch...) join the focused group as
  // inactive tabs. Closed-but-running (hidden) sessions stay out of every group.
  useEffect(() => {
    const known = new Set<string>();
    const order: string[] = [];
    for (const s of sessions) {
      if (!hiddenTabIds.has(s.id)) {
        known.add(s.id);
        order.push(s.id);
      }
    }
    for (const t of previewTabs) {
      known.add(t.id);
      order.push(t.id);
    }
    for (const t of gitDiffTabs) {
      known.add(t.id);
      order.push(t.id);
    }
    for (const t of moduleTabs) {
      known.add(t.id);
      order.push(t.id);
    }
    if (libraryOpen) {
      known.add(LIBRARY_TAB_ID);
      order.push(LIBRARY_TAB_ID);
    }
    // A newer layout / workspace change is already queued (a workspace op updated the refs in
    // the same tick): this run's dockTree is stale, the next render runs the effect again.
    if (dockTree !== dockTreeRef.current || workspaces !== workspacesRef.current) return;
    // Other workspaces: drop their closed tabs; their open tabs are never adopted here
    const st = workspacesRef.current;
    let wsChanged = false;
    const list = st.list.map((w) => {
      if (w.id === st.activeId) return w;
      const pruned = pruneWorkspace(w, known);
      if (pruned !== w) wsChanged = true;
      return pruned;
    });
    if (wsChanged) commitWorkspaces({ ...st, list });
    const elsewhere = tabsOfOtherWorkspaces({ ...st, list });
    for (const id of elsewhere) known.delete(id);
    const next = reconcileDockTabs(
      dockTree,
      known,
      order.filter((id) => !elsewhere.has(id)),
      focusedLeafIdRef.current
    );
    if (next !== dockTree) {
      dockTreeRef.current = next;
      setDockTree(next);
    }
  }, [sessions, hiddenTabIds, previewTabs, gitDiffTabs, moduleTabs, libraryOpen, dockTree, workspaces, commitWorkspaces]);

  // Remember this window's pane groups for a renderer reload (never before bootstrap read them).
  const activeLeafIdForStorage = activeLeaf?.id || '';
  useEffect(() => {
    if (!bootstrappedRef.current) return;
    writeSessionDockLayout(dockTree, activeLeafIdForStorage, hiddenTabIds);
    writeSessionWorkspaces(workspaces);
  }, [dockTree, activeLeafIdForStorage, hiddenTabIds, workspaces]);

  // A maximized group that no longer exists un-zooms the layout.
  useEffect(() => {
    if (zoomedLeafId && !findLeafById(dockTree, zoomedLeafId)) setZoomedLeafId(null);
  }, [dockTree, zoomedLeafId]);

  // Status bar density from its own width (sidebar width changes it too, not just the window).
  useEffect(() => {
    const el = statusBarRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      const next: StatusDensity = w >= 900 ? 'full' : w >= 700 ? 'compact' : w >= 520 ? 'tight' : 'min';
      setStatusDensity((prev) => (prev === next ? prev : next));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Folder the status bar describes: the focused tab's folder, else the sidebar's selection.
  const statusCwd = useMemo(() => {
    if (focusedSessionId) {
      const s = sessionMap.get(focusedSessionId);
      if (s?.cwd) return s.cwd;
      const g = gitDiffTabMap.get(focusedSessionId);
      if (g?.cwd) return g.cwd;
    }
    return selectedFolder || '';
  }, [focusedSessionId, sessionMap, gitDiffTabMap, selectedFolder]);
  const statusCwdIsSelected = sameFolder(statusCwd, selectedFolder);

  useEffect(() => {
    if (!statusCwd || statusCwdIsSelected) return;
    let cancelled = false;
    window.termdesk
      .getGitStatus(statusCwd, false)
      .then((git) => {
        if (!cancelled) setStatusGit({ cwd: statusCwd, git });
      })
      .catch(() => {
        if (!cancelled) setStatusGit({ cwd: statusCwd, git: null });
      });
    return () => {
      cancelled = true;
    };
    // selectedFolderGit: re-read after pane git actions refresh the selected folder's status
  }, [statusCwd, statusCwdIsSelected, selectedFolderGit]);

  const statusFolderGit: GitFolderStatus | null = statusCwdIsSelected
    ? selectedFolderGit
    : statusGit && statusGit.cwd === statusCwd
      ? statusGit.git
      : null;
  const statusDirtyCount =
    (statusFolderGit?.staged || 0) +
    (statusFolderGit?.modified || 0) +
    (statusFolderGit?.untracked || 0);

  // Stable, id-parameterised pane callbacks so memoised panes don't re-render on every App state
  // change (status ticks, toasts, sidebar / split drag mousemoves...).
  const handlePaneFocus = useCallback((leafId: string) => {
    if (leafId) setFocusedLeafId(leafId);
  }, []);
  const handlePaneToggleZoom = useCallback((leafId: string) => {
    if (!leafId) return;
    setZoomedLeafId((prev) => (prev === leafId ? null : leafId));
  }, []);
  const handlePaneTerminate = useCallback(
    (sessionId: string) => {
      void handleTerminateSession(sessionId);
    },
    [handleTerminateSession]
  );
  const handlePaneRestart = useCallback(
    (sessionId: string) => {
      void handleRestartSession(sessionId);
    },
    [handleRestartSession]
  );
  const handlePaneOpenFileInTab = useCallback(
    (rawPath: string, baseCwd?: string) => {
      void handleOpenFileInTab(rawPath, baseCwd);
    },
    [handleOpenFileInTab]
  );
  const refreshSelectedGitRef = useRef(refreshSelectedGit);
  refreshSelectedGitRef.current = refreshSelectedGit;
  const handlePaneGitChanged = useCallback(() => refreshSelectedGitRef.current(true), []);

  // Tabs show their chat's title (as in the sidebar) until the user names them
  const settingsChatAliases = settings?.chatAliases;
  const chatTitles = useMemo(
    () => buildChatTitleMap(historyItems, settingsChatAliases),
    [historyItems, settingsChatAliases]
  );

  const paneFontSize = settings?.fontSize || 13;
  const paneFontFamily =
    settings?.fontFamily || "'Cascadia Code', 'JetBrains Mono', Consolas, monospace";
  const paneThemeId = effectiveThemeId || 'obsidian';
  const paneSmoothCursor = settings?.smoothCursor !== false;
  const paneSnippets = settings?.snippets || EMPTY_SNIPPETS;
  const settingsProfiles = settings?.profiles;
  const paneProfiles = useMemo(
    () => (settingsProfiles && settingsProfiles.length > 0 ? settingsProfiles : [activeProfile]),
    [settingsProfiles, activeProfile]
  );

  const renderTerminalPane = (
    session: TerminalSession,
    leafId: string,
    hidden: boolean
  ) => (
    <TerminalPane
      key={session.id}
      session={session}
      displayTitle={sessionTabTitle(session, chatTitles)}
      leafId={leafId}
      hidden={hidden}
      headerMode="tabbar"
      tabbarSlotId={leafId ? groupSlotId(leafId) : undefined}
      focused={!hidden && leafId !== '' && leafId === activeLeaf?.id}
      canZoom={leaves.length > 1}
      isZoomed={leafId !== '' && zoomedLeafId === leafId}
      fontSize={paneFontSize}
      fontFamily={paneFontFamily}
      themeId={paneThemeId}
      themeVersion={themeVersion}
      smoothCursor={paneSmoothCursor}
      infoInStatusBar={settings?.paneInfoInStatusBar !== false}
      snippets={paneSnippets}
      profiles={paneProfiles}
      defaultProfileId={activeProfile.id}
      onFocus={handlePaneFocus}
      onHideFromDock={handleHideLeafFromDockSmart}
      onTerminate={handlePaneTerminate}
      onRestart={handlePaneRestart}
      onToggleZoom={handlePaneToggleZoom}
      onAdjustFontSize={handleAdjustFontSize}
      onDockDrop={handleDockDrop}
      onOpenFileInTab={handlePaneOpenFileInTab}
      onOpenGitDiffTab={handleOpenGitDiffTab}
      onHandoff={handleHandoffSession}
    />
  );

  // Open terminal sessions that are not the active tab of any group (inactive tabs and closed-but-
  // running sessions): kept mounted (hidden) so xterm keeps its full scrollback / TUI state instead
  // of being torn down and re-hydrated on tab switch.
  const backgroundSessionIds = useMemo(
    () => sessions.filter((s) => !visibleSessionSet.has(s.id)).map((s) => s.id),
    [sessions, visibleSessionSet]
  );

  const renderBackgroundSession = (sessionId: string) => {
    const session = sessionMap.get(sessionId);
    return session ? renderTerminalPane(session, '', true) : null;
  };

  // Module / Library tabs: their panes live in DockLayout's persistent layer (a <webview> must
  // never move in the DOM); the group slot under them only holds this backdrop.
  const persistentTabIds = useMemo(
    () => [...(libraryOpen ? [LIBRARY_TAB_ID] : []), ...moduleTabs.map((t) => t.id)],
    [libraryOpen, moduleTabs]
  );

  const renderPersistentPane = (id: string, placement: PersistentPlacement | null) => {
    const leafId = placement?.leafId || '';
    const hidden = !placement;
    const focused = !hidden && leafId === activeLeaf?.id;
    if (id === LIBRARY_TAB_ID) {
      return (
        <ModuleLibrary
          modules={installedModules}
          modulesLoaded={modulesLoaded}
          tabId={LIBRARY_TAB_ID}
          leafId={leafId}
          hidden={hidden}
          focused={focused}
          tabbarSlotId={leafId ? groupSlotId(leafId) : undefined}
          focusModuleId={libraryFocus.id}
          focusNonce={libraryFocus.nonce}
          onFocus={handlePaneFocus}
          onClose={handleCloseLibrary}
          onDockDrop={handleDockDrop}
          onOpenModule={openModuleTab}
          onRefresh={refreshModules}
          onModuleUpdated={handleModuleUpdated}
        />
      );
    }
    const tab = moduleTabMap.get(id);
    if (!tab) return null;
    return (
      <ModulePane
        tabId={tab.id}
        moduleId={tab.moduleId}
        context={tab.context}
        module={moduleMap.get(tab.moduleId)}
        modulesLoaded={modulesLoaded}
        leafId={leafId}
        hidden={hidden}
        focused={focused}
        canZoom={leaves.length > 1}
        isZoomed={leafId !== '' && zoomedLeafId === leafId}
        tabbarSlotId={leafId ? groupSlotId(leafId) : undefined}
        themeCss={moduleThemeCss}
        themeMode={moduleThemeMode}
        onFocus={handlePaneFocus}
        onClose={handleCloseModuleTab}
        onToggleZoom={handlePaneToggleZoom}
        onDockDrop={handleDockDrop}
        onOpenLibrary={openModuleLibrary}
        onViewInfo={handleModuleViewInfo}
      />
    );
  };

  const renderDockLeaf = (leaf: DockLeaf, hidden: boolean) => {
    if (leaf.sessionId && (leaf.sessionId === LIBRARY_TAB_ID || moduleTabMap.has(leaf.sessionId))) {
      return <div key={leaf.sessionId} className="terminal-pane module-slot-backdrop" aria-hidden />;
    }
    const session = leaf.sessionId ? sessionMap.get(leaf.sessionId) : undefined;
    const previewTab =
      !session && leaf.sessionId ? previewTabMap.get(leaf.sessionId) : undefined;
    const gitDiffTab =
      !session && !previewTab && leaf.sessionId ? gitDiffTabMap.get(leaf.sessionId) : undefined;
    const isFocusedLeaf = !hidden && leaf.id === activeLeaf?.id;
    // Every visible pane is headless: its actions live in its group's tab strip (hidden panes
    // never portal)
    const headerMode: 'full' | 'tabbar' = hidden ? 'full' : 'tabbar';
    const tabbarSlotId = groupSlotId(leaf.id);

    if (gitDiffTab) {
      return (
        <GitDiffPane
          key={gitDiffTab.id}
          tab={gitDiffTab}
          leafId={leaf.id}
          headerMode={headerMode}
          tabbarSlotId={tabbarSlotId}
          focused={isFocusedLeaf}
          canZoom={leaves.length > 1}
          isZoomed={zoomedLeafId === leaf.id}
          fontSize={paneFontSize}
          fontFamily={paneFontFamily}
          onFocus={handlePaneFocus}
          onClose={handleCloseGitDiffTab}
          onToggleZoom={handlePaneToggleZoom}
          onDockDrop={handleDockDrop}
          onReviewWithAgent={handleReviewGitWithAgent}
          onGitChanged={handlePaneGitChanged}
        />
      );
    }

    if (previewTab) {
      return (
        <PreviewPane
          key={previewTab.id}
          tab={previewTab}
          leafId={leaf.id}
          headerMode={headerMode}
          tabbarSlotId={tabbarSlotId}
          focused={isFocusedLeaf}
          canZoom={leaves.length > 1}
          isZoomed={zoomedLeafId === leaf.id}
          fontSize={paneFontSize}
          fontFamily={paneFontFamily}
          onFocus={handlePaneFocus}
          onClose={handleClosePreviewTab}
          onToggleZoom={handlePaneToggleZoom}
          onDockDrop={handleDockDrop}
        />
      );
    }

    if (!session) {
      const isStartPage = leaves.length === 1;
      return (
        <div
          key={leaf.id}
          className={`terminal-pane empty-leaf-pane ${isStartPage ? 'is-start' : ''} ${
            isFocusedLeaf ? 'focused' : ''
          } ${dragOverEmptyLeafId === leaf.id ? 'drag-over-session' : ''}`}
          onMouseDown={() => setFocusedLeafId(leaf.id)}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes('application/x-termdesk-session')) {
              e.preventDefault();
              setDragOverEmptyLeafId(leaf.id);
            }
          }}
          onDragLeave={() => {
            if (dragOverEmptyLeafId === leaf.id) setDragOverEmptyLeafId(null);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragOverEmptyLeafId(null);
            const draggedId = e.dataTransfer.getData('application/x-termdesk-session');
            if (draggedId) {
              handleDockDrop(draggedId, leaf.id, 'center');
            }
          }}
        >
          {isStartPage ? (
            <StartPage
              leafId={leaf.id}
              folders={folders}
              selectedFolder={selectedFolder}
              historyItems={historyItems}
              chatAliases={settings?.chatAliases || {}}
              trashedChats={settings?.trashedChats || []}
              backgroundSessions={sessions.filter((s) => !visibleSessionSet.has(s.id))}
              activeProfile={activeProfile}
              tools={tools}
              isScanning={isScanning}
              onLaunch={(tool, cwd, targetLeafId) => {
                handleLaunchNew({ tool, cwd, targetLeafId }).catch(() => {});
              }}
              onSelectFolder={setSelectedFolder}
              onAddFolder={() => {
                handleAddFolder().catch(() => {});
              }}
              onResume={(item) => {
                handleResumeHistory(item).catch(() => {});
              }}
              onFocusSession={(id) => showSessionInDock(id, { targetLeafId: leaf.id })}
              onOpenPalette={() => {
                setPaletteMode('all');
                setPaletteOpen(true);
              }}
              modules={launchableModules}
              onOpenModule={
                modulesApi ? (id, targetLeafId) => openModuleTab(id, { targetLeafId }) : undefined
              }
              onOpenLibrary={!isRemoteBrowser ? () => openModuleLibrary() : undefined}
              onRelocateFolder={(from, to) => {
                void handleRelocateFolder(from, to);
              }}
            />
          ) : (
            <div className="empty-pane empty-pane-compact">
              <div className="empty-pane-title">Empty pane</div>
              <p>Drop a tab here, or start something new.</p>
              <div className="empty-actions">
                {START_TOOLS.map((t) => (
                  <button
                    key={t.tool}
                    className={`launch-btn empty-launch tool-${t.tool}`}
                    onClick={() =>
                      handleLaunchNew({
                        tool: t.tool,
                        cwd: selectedFolder || '',
                        targetLeafId: leaf.id,
                      })
                    }
                    title={`Start ${t.hint} in this pane`}
                  >
                    <ToolLogo tool={t.tool} size={13} />
                    {t.label}
                  </button>
                ))}
              </div>
              <div className="empty-pane-hint">
                <span className="kbd">{hk('Ctrl')}</span>
                <span className="kbd">Shift</span>
                <span className="kbd">W</span>
                <span>closes the focused pane</span>
              </div>
            </div>
          )}
        </div>
      );
    }

    return renderTerminalPane(session, leaf.id, hidden);
  };

  // ---- Group tab strips (one per pane group) --------------------------------------------------

  const isTabDrag = (e: React.DragEvent) =>
    e.dataTransfer.types.includes('application/x-termdesk-session');

  const openTabMenu = (e: React.MouseEvent, tabId: string) => {
    e.preventDefault();
    e.stopPropagation();
    const x = Math.min(e.clientX, window.innerWidth - 230);
    const y = Math.min(e.clientY, window.innerHeight - 210);
    setTabMenu({ sessionId: tabId, x: Math.max(8, x), y: Math.max(8, y) });
  };

  // Shared drag/drop/click wiring of a tab inside group `leaf` at position `idx`.
  const tabDragProps = (leaf: DockLeaf, tabId: string, idx: number, draggable: boolean) => ({
    'data-tab-id': tabId,
    draggable,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.setData('application/x-termdesk-session', tabId);
      e.dataTransfer.effectAllowed = 'move';
    },
    onDragOver: (e: React.DragEvent) => {
      if (!isTabDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      const r = e.currentTarget.getBoundingClientRect();
      const index = e.clientX > r.left + r.width / 2 ? idx + 1 : idx;
      if (!stripDrop || stripDrop.leafId !== leaf.id || stripDrop.index !== index) {
        setStripDrop({ leafId: leaf.id, index });
      }
    },
    onDrop: (e: React.DragEvent) => {
      if (!isTabDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      const draggedId = e.dataTransfer.getData('application/x-termdesk-session');
      const r = e.currentTarget.getBoundingClientRect();
      const index = e.clientX > r.left + r.width / 2 ? idx + 1 : idx;
      setStripDrop(null);
      if (draggedId) handleTabStripDrop(draggedId, leaf.id, index);
    },
    onMouseDown: (e: React.MouseEvent) => {
      if (e.button === 1) e.preventDefault();
    },
    onClick: () => handleActivateTab(tabId),
  });

  const dropMarkClass = (leaf: DockLeaf, idx: number) =>
    stripDrop && stripDrop.leafId === leaf.id
      ? stripDrop.index === idx
        ? 'drag-over'
        : stripDrop.index === idx + 1 && idx === leaf.tabs.length - 1
          ? 'drag-over-after'
          : ''
      : '';

  const renderGroupTab = (leaf: DockLeaf, tabId: string, idx: number, groupFocused: boolean) => {
    const isActive = leaf.sessionId === tabId;
    const stateClass = isActive ? (groupFocused ? 'focused' : 'visible') : 'background';
    const isClosing = closingTabIds.has(tabId);
    const kbdHint = idx < 8 ? hk(`Ctrl+${idx + 1}`) : idx === leaf.tabs.length - 1 ? hk('Ctrl+9') : '';
    const mark = dropMarkClass(leaf, idx);

    const sess = sessionMap.get(tabId);
    if (sess) {
      const isRenaming = renamingSessionId === sess.id;
      const statusText = STATUS_LABEL[sess.status] || sess.status;
      const accountText =
        sess.tool === 'claude' && sess.profileName ? ` (${sess.profileName})` : '';
      return (
        <div
          key={sess.id}
          {...tabDragProps(leaf, sess.id, idx, !isRenaming && !isClosing)}
          onAuxClick={(e) => {
            if (e.button === 1) {
              e.preventDefault();
              e.stopPropagation();
              animateTabClose(sess.id, () => handleTabDismiss(sess));
            }
          }}
          onContextMenu={(e) => openTabMenu(e, sess.id)}
          className={`session-tab tool-${sess.tool} st-${sess.status} ${stateClass} ${mark} ${
            isClosing ? 'is-closing' : ''
          }`}
          onDoubleClick={(e) => {
            e.stopPropagation();
            setRenamingSessionId(sess.id);
            setRenameDraft(sess.title);
          }}
          title={[
            sess.title,
            `${TOOL_LABEL[sess.tool]}${accountText} · ${statusText}`,
            sess.cwd,
            '',
            `${kbdHint ? `${kbdHint} · ` : ''}Double-click to rename · Drag to another pane or onto a pane edge to split`,
            'Middle-click / ×: close (active sessions keep running in Sidebar → Active)',
          ].join('\n')}
        >
          <span
            className={`tab-tool-badge solid tool-${sess.tool} st-${sess.status}`}
            aria-label={statusText}
          >
            <ToolLogo tool={sess.tool} size={13} />
            <span className="tab-status-dot" />
          </span>
          {isRenaming ? (
            <input
              className="tab-rename-input"
              value={renameDraft}
              autoFocus
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setRenameDraft(e.target.value)}
              onBlur={handleCommitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleCommitRename();
                if (e.key === 'Escape') setRenamingSessionId(null);
              }}
            />
          ) : (
            <span className="session-tab-title">{sessionTabTitle(sess, chatTitles)}</span>
          )}
          {sess.status === 'waiting' && !isRenaming && (
            <span className="tab-waiting-pill">Input</span>
          )}
          <button
            className="tab-close"
            onClick={(e) => {
              e.stopPropagation();
              animateTabClose(sess.id, () => handleTabDismiss(sess));
            }}
            title={
              sess.status === 'running' || sess.status === 'waiting'
                ? 'Close tab (still active — keeps running in Sidebar → Active)'
                : 'Close tab & free RAM (chat stays saved in Chats)'
            }
          >
            <X size={12} />
          </button>
        </div>
      );
    }

    const ptab = previewTabMap.get(tabId);
    if (ptab) {
      return (
        <div
          key={ptab.id}
          {...tabDragProps(leaf, ptab.id, idx, !isClosing)}
          onAuxClick={(e) => {
            if (e.button === 1) {
              e.preventDefault();
              e.stopPropagation();
              animateTabClose(ptab.id, () => handleClosePreviewTab(ptab.id));
            }
          }}
          onContextMenu={(e) => openTabMenu(e, ptab.id)}
          className={`session-tab preview-tab ${stateClass} ${mark} ${isClosing ? 'is-closing' : ''}`}
          title={`${ptab.path}\nFile preview${kbdHint ? ` · ${kbdHint}` : ''} · Middle-click / ×: close · Drag onto a pane edge to split`}
        >
          <span className="tab-tool-badge">
            <PreviewFileIcon kind={ptab.kind} size={13} />
          </span>
          <span className="session-tab-title">{ptab.name}</span>
          <button
            className="tab-close"
            onClick={(e) => {
              e.stopPropagation();
              animateTabClose(ptab.id, () => handleClosePreviewTab(ptab.id));
            }}
            title="Close preview tab"
          >
            <X size={12} />
          </button>
        </div>
      );
    }

    const gtab = gitDiffTabMap.get(tabId);
    if (gtab) {
      return (
        <div
          key={gtab.id}
          {...tabDragProps(leaf, gtab.id, idx, !isClosing)}
          onAuxClick={(e) => {
            if (e.button === 1) {
              e.preventDefault();
              e.stopPropagation();
              animateTabClose(gtab.id, () => handleCloseGitDiffTab(gtab.id));
            }
          }}
          className={`session-tab preview-tab ${stateClass} ${mark} ${isClosing ? 'is-closing' : ''}`}
          title={`${gtab.cwd}\nGit diff & commit review${kbdHint ? ` · ${kbdHint}` : ''}`}
        >
          <span className="tab-tool-badge">
            <FileDiff size={13} color="var(--accent-primary)" />
          </span>
          <span className="session-tab-title">{gtab.name}</span>
          <button
            className="tab-close"
            onClick={(e) => {
              e.stopPropagation();
              animateTabClose(gtab.id, () => handleCloseGitDiffTab(gtab.id));
            }}
            title="Close Git Diff tab"
          >
            <X size={12} />
          </button>
        </div>
      );
    }

    const mtab = moduleTabMap.get(tabId);
    if (mtab) {
      const mod = moduleMap.get(mtab.moduleId);
      const title = mtab.title || (mod ? moduleTitle(mod) : mtab.moduleId);
      const stateKey = mod ? moduleStateKey(mod) : 'stopped';
      const stateText = mod ? moduleStateLabel(mod) : 'Not installed';
      return (
        <div
          key={mtab.id}
          {...tabDragProps(leaf, mtab.id, idx, !isClosing)}
          onAuxClick={(e) => {
            if (e.button === 1) {
              e.preventDefault();
              e.stopPropagation();
              animateTabClose(mtab.id, () => handleCloseModuleTab(mtab.id));
            }
          }}
          onContextMenu={(e) => openTabMenu(e, mtab.id)}
          className={`session-tab module-tab ${stateClass} ${mark} ${isClosing ? 'is-closing' : ''}`}
          title={[
            title,
            `Module · ${stateText}${mod ? ` · v${mod.manifest.version}` : ''}`,
            ...(mod?.state === 'crashed' && mod.error ? [mod.error.split('\n')[0]] : []),
            '',
            `${kbdHint ? `${kbdHint} · ` : ''}Middle-click / ×: close · Drag onto a pane edge to split`,
          ].join('\n')}
        >
          <ModuleIcon
            id={mtab.moduleId}
            iconUrl={mtab.iconUrl || mod?.iconUrl}
            size={18}
            className={`tab-tool-badge module-badge mod-st-${stateKey}`}
          >
            <span className="tab-status-dot" />
          </ModuleIcon>
          <span className="session-tab-title">{title}</span>
          <button
            className="tab-close"
            onClick={(e) => {
              e.stopPropagation();
              animateTabClose(mtab.id, () => handleCloseModuleTab(mtab.id));
            }}
            title="Close module tab"
          >
            <X size={12} />
          </button>
        </div>
      );
    }

    if (tabId === LIBRARY_TAB_ID && libraryOpen) {
      return (
        <div
          key={LIBRARY_TAB_ID}
          {...tabDragProps(leaf, LIBRARY_TAB_ID, idx, !isClosing)}
          onAuxClick={(e) => {
            if (e.button === 1) {
              e.preventDefault();
              e.stopPropagation();
              animateTabClose(LIBRARY_TAB_ID, handleCloseLibrary);
            }
          }}
          onContextMenu={(e) => openTabMenu(e, LIBRARY_TAB_ID)}
          className={`session-tab preview-tab ${stateClass} ${mark} ${isClosing ? 'is-closing' : ''}`}
          title={`Module Library${kbdHint ? ` · ${kbdHint}` : ''} · Middle-click / ×: close`}
        >
          <span className="tab-tool-badge library-badge">
            <Blocks size={14} />
          </span>
          <span className="session-tab-title">Modules</span>
          <button
            className="tab-close"
            onClick={(e) => {
              e.stopPropagation();
              animateTabClose(LIBRARY_TAB_ID, handleCloseLibrary);
            }}
            title="Close Module Library"
          >
            <X size={12} />
          </button>
        </div>
      );
    }
    return null;
  };

  // [group tabs][+] ........ [zoom pill][active pane's actions]
  const renderGroupStrip = (leaf: DockLeaf, hidden: boolean, groupFocused: boolean) => {
    const endDrop = stripDrop && stripDrop.leafId === leaf.id && stripDrop.index >= leaf.tabs.length;
    return (
      <div
        className={`tabs-bar group-strip ${groupFocused ? 'is-focused' : ''} ${
          endDrop && leaf.tabs.length === 0 ? 'drag-over-empty' : ''
        }`}
        onMouseDown={() => {
          if (!hidden) setFocusedLeafId(leaf.id);
        }}
        onDragOver={(e) => {
          if (isTabDrag(e)) {
            // Anywhere on the strip but a tab: append at the end of this group
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            if (!stripDrop || stripDrop.leafId !== leaf.id || stripDrop.index !== leaf.tabs.length) {
              setStripDrop({ leafId: leaf.id, index: leaf.tabs.length });
            }
          } else if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node) && stripDrop?.leafId === leaf.id) {
            setStripDrop(null);
          }
        }}
        onDrop={(e) => {
          if (isTabDrag(e)) {
            e.preventDefault();
            setStripDrop(null);
            const draggedId = e.dataTransfer.getData('application/x-termdesk-session');
            if (draggedId) handleTabStripDrop(draggedId, leaf.id, leaf.tabs.length);
            return;
          }
          if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            e.preventDefault();
            setFocusedLeafId(leaf.id);
            for (const file of Array.from(e.dataTransfer.files)) {
              const filePath = window.termdesk.getPathForFile(file);
              if (filePath) {
                handleOpenFileInTab(filePath).catch(() => {});
              }
            }
          }
        }}
      >
        <div
          className="tabs-scroll group-tabs-scroll"
          role="tablist"
          onWheel={(e) => {
            if (!e.ctrlKey && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
              e.currentTarget.scrollLeft += e.deltaY;
            }
          }}
        >
          {leaf.tabs.map((id, idx) => renderGroupTab(leaf, id, idx, groupFocused))}
        </div>

        <button
          className={`new-tab-icon-btn ${endDrop && leaf.tabs.length > 0 ? 'drag-over-end' : ''}`}
          title={hk('New tab in this pane (Ctrl+Shift+T)')}
          onClick={() => {
            setFocusedLeafId(leaf.id);
            focusedLeafIdRef.current = leaf.id;
            setNewTabModalOpen(true);
          }}
        >
          <Plus size={15} />
        </button>

        <div className="tabs-bar-spacer" />

        {zoomedLeafId === leaf.id && (
          <button
            className="zoom-indicator-pill"
            onClick={() => setZoomedLeafId(null)}
            title={hk('Restore split layout (Ctrl+Shift+Z)')}
          >
            <Maximize2 size={11} />
            <span className="zoom-pill-label">Maximized · Restore</span>
          </button>
        )}

        {/* The group's active pane portals its header actions here (headerMode="tabbar"). */}
        <div id={groupSlotId(leaf.id)} className="tabbar-actions-slot" />
      </div>
    );
  };

  // Clear the strip insertion marker when a drag ends anywhere (drop outside, Esc...)
  useEffect(() => {
    if (!stripDrop) return;
    const clear = () => setStripDrop(null);
    window.addEventListener('dragend', clear);
    window.addEventListener('drop', clear);
    return () => {
      window.removeEventListener('dragend', clear);
      window.removeEventListener('drop', clear);
    };
  }, [stripDrop]);

  const workspaceChips = useMemo(() => {
    const waiting = new Set(sessions.filter((x) => x.status === 'waiting').map((x) => x.id));
    return workspaces.list.map((w) => {
      const tabs = collectAllTabIds(w.id === workspaces.activeId ? dockTree : w.tree);
      return { id: w.id, name: w.name, tabCount: tabs.length, attention: tabs.some((t) => waiting.has(t)) };
    });
  }, [workspaces, dockTree, sessions]);

  // Tab menu: move the tab to a new / another workspace
  const renderWorkspaceMenuItems = (tabId: string) => (
    <>
      <div className="dropdown-sep" />
      <button
        className="ctx-item"
        onClick={() => {
          newWorkspace(tabId);
          setTabMenu(null);
        }}
        title="A new workspace with this tab: give it its own layout (e.g. a terminal + Board side by side)"
      >
        <span className="ctx-item-left">
          <SquarePlus size={13} /> Move to New Workspace
        </span>
      </button>
      {workspaces.list
        .filter((w) => w.id !== workspaces.activeId)
        .map((w) => (
          <button
            key={w.id}
            className="ctx-item"
            onClick={() => {
              moveTabToWorkspace(tabId, w.id);
              setTabMenu(null);
            }}
          >
            <span className="ctx-item-left">
              <ArrowRightToLine size={13} /> Move to {w.name}
            </span>
          </button>
        ))}
    </>
  );

  const tabMenuSession = tabMenu ? sessionMap.get(tabMenu.sessionId) : undefined;
  const tabMenuPreview = tabMenu ? previewTabMap.get(tabMenu.sessionId) : undefined;
  const tabMenuModule = tabMenu ? moduleTabMap.get(tabMenu.sessionId) : undefined;
  const tabMenuIsLibrary = Boolean(tabMenu && tabMenu.sessionId === LIBRARY_TAB_ID && libraryOpen);
  const tabMenuGroup = tabMenu ? findLeafByTab(dockTree, tabMenu.sessionId) : null;
  // Split Right / Down act on the tab's own group (falls back to the focused group)
  const tabMenuSplitTarget = tabMenuGroup?.id || activeLeaf?.id;

  return (
    <div
      className={`app-shell ${isResizingSidebar ? 'resizing-col' : ''}`}
      data-theme-mode={activeTheme.ui.isLight ? 'light' : 'dark'}
      style={shellThemeVars}
    >
      {/* Ultra-Calm Minimal Titlebar (Ghostty / Warp style) */}
      <header className={`titlebar ${hostPlatform() === 'darwin' ? 'is-mac' : ''}`}>
        <div className="titlebar-left">
          <div className="brand-menu-wrap" ref={brandMenuRef}>
            <button
              className={`brand ${brandMenuOpen ? 'active' : ''}`}
              onClick={() => setBrandMenuOpen((v) => !v)}
              title="Vice menu (New Terminal / New Window / Quit)"
            >
              <ViceLogo size={20} />
              <span>Vice</span>
              <ChevronDown size={11} color="var(--text-muted)" />
            </button>

            {brandMenuOpen && (
              <div className="dropdown-menu">
                <button
                  className="dropdown-item"
                  onClick={() => {
                    setBrandMenuOpen(false);
                    setNewTabModalOpen(true);
                  }}
                >
                  <span className="ctx-item-left">
                    <Plus size={13} /> New Terminal Tab...
                  </span>
                  <span className="ctx-kbd">{hk('Ctrl+Shift+T')}</span>
                </button>
                {!isRemoteBrowser && (
                  <button
                    className="dropdown-item"
                    onClick={() => {
                      setBrandMenuOpen(false);
                      window.termdesk.openNewWindow();
                    }}
                  >
                    <span className="ctx-item-left">
                      <ExternalLink size={13} /> New Window
                    </span>
                  </button>
                )}
                <div className="dropdown-sep" />
                <button
                  className="dropdown-item"
                  onClick={() => {
                    setBrandMenuOpen(false);
                    handleLaunchNew({ tool: 'claude', cwd: selectedFolder || '' });
                  }}
                >
                  <span className="ctx-item-left">
                    <ClaudeIcon size={13} className="tool-svg-claude" /> New Claude ({activeProfile.name})
                  </span>
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    setBrandMenuOpen(false);
                    handleLaunchNew({ tool: 'agy', cwd: selectedFolder || '' });
                  }}
                >
                  <span className="ctx-item-left">
                    <AgyIcon size={13} className="tool-svg-agy" /> New AGY
                  </span>
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    setBrandMenuOpen(false);
                    handleLaunchNew({ tool: 'codex', cwd: selectedFolder || '' });
                  }}
                >
                  <span className="ctx-item-left">
                    <CodexIcon size={13} className="tool-svg-codex" /> New Codex
                  </span>
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    setBrandMenuOpen(false);
                    handleLaunchNew({ tool: 'shell', cwd: selectedFolder || '' });
                  }}
                >
                  <span className="ctx-item-left">
                    <ShellIcon size={13} className="tool-svg-shell" /> New {shellLabel()}
                  </span>
                </button>
                <div className="dropdown-sep" />
                <button
                  className="dropdown-item"
                  onClick={() => {
                    setBrandMenuOpen(false);
                    handlePickAndOpenFile().catch(() => {});
                  }}
                >
                  <span className="ctx-item-left">
                    <FolderOpen size={13} /> Open File Preview...
                  </span>
                  <span className="ctx-kbd">{hk('Ctrl+Shift+O')}</span>
                </button>
                {!isRemoteBrowser && (
                  <button
                    className="dropdown-item"
                    onClick={() => {
                      setBrandMenuOpen(false);
                      openModuleLibrary();
                    }}
                  >
                    <span className="ctx-item-left">
                      <Blocks size={13} /> Modules...
                    </span>
                  </button>
                )}
                <button
                  className="dropdown-item"
                  onClick={() => {
                    setBrandMenuOpen(false);
                    setSettingsModalOpen(true);
                  }}
                >
                  <span className="ctx-item-left">
                    <Settings size={13} /> Settings
                  </span>
                </button>
                {!isRemoteBrowser && (
                  <>
                    <div className="dropdown-sep" />
                    <button
                      className="dropdown-item"
                      onClick={() => {
                        setBrandMenuOpen(false);
                        window.termdesk.closeWindow();
                      }}
                    >
                      <span className="ctx-item-left">
                        <EyeOff size={13} /> Hide to Tray
                      </span>
                    </button>
                    <button
                      className="dropdown-item danger"
                      style={{ color: 'var(--accent-danger)' }}
                      onClick={() => {
                        setBrandMenuOpen(false);
                        window.termdesk.quitApp();
                      }}
                    >
                      <span className="ctx-item-left">
                        <Power size={13} /> Quit Vice
                      </span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {/* Compact Claude Account Switcher */}
          {settings && (
            <div className="account-switcher" ref={accountMenuRef}>
              <button
                className="account-pill-btn"
                onClick={() => {
                  setAccountDropdownOpen((v) => {
                    const next = !v;
                    if (next) refreshSettings().catch(() => {});
                    return next;
                  });
                }}
                title="Default Claude account for new terminals"
              >
                <span className="color-dot" style={{ background: activeProfile.color }} />
                <span>{activeProfile.name}</span>
                <ChevronDown size={12} color="var(--text-muted)" />
              </button>

              {accountDropdownOpen && (
                <div className="dropdown-menu">
                  <div className="dropdown-header">Claude Accounts</div>
                  {settings.profiles.map((p) => (
                    <button
                      key={p.id}
                      className={`dropdown-item ${p.id === activeProfile.id ? 'selected' : ''}`}
                      onClick={() => handleSelectActiveProfile(p.id)}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                        <span className="color-dot" style={{ background: p.color }} />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 600 }}>{p.name}</div>
                          <div
                            style={{
                              fontSize: 11,
                              color: 'var(--text-muted)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              maxWidth: 170,
                            }}
                          >
                            {p.accountHint || (p.hasCredentials ? 'Signed in' : 'Login required')}
                          </div>
                        </div>
                      </div>
                      {p.id === activeProfile.id && (
                        <span style={{ fontSize: 10.5, color: 'var(--accent-primary)', fontWeight: 600 }}>
                          Active
                        </span>
                      )}
                    </button>
                  ))}
                  <div className="dropdown-sep" />
                  <button
                    className="dropdown-item"
                    onClick={() => {
                      setAccountDropdownOpen(false);
                      refreshSettings().catch(() => {});
                      setAccountsModalOpen(true);
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <KeyRound size={13} color="var(--accent-claude)" />
                      Manage Accounts...
                    </span>
                  </button>
                </div>
              )}
            </div>
          )}

          {waitingSessions.length > 0 && (
            <button
              className="waiting-pill-btn"
              onClick={jumpToNextWaiting}
              title={hk('Jump to terminal waiting for approval (Alt+W)')}
            >
              <BellRing size={12} />
              <span>{waitingSessions.length} waiting</span>
            </button>
          )}
        </div>

        <div className="titlebar-center">
          <button
            className="palette-trigger"
            onClick={() => {
              setPaletteMode('all');
              setPaletteOpen(true);
            }}
            title={hk('Command Palette (Ctrl+K) · Quick File Open (Ctrl+Shift+P)')}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Search size={12} /> Search...
            </span>
            <span className="kbd">{hk('Ctrl+K')}</span>
          </button>
        </div>

        <div className="titlebar-right">
          {/* Modules live in the sidebar (Modules tab, and the rail when it is collapsed). */}
          {/* Quiet Update Control (only expands when an update is available) */}
          {!isRemoteBrowser && (
            <div className="update-menu-wrap" ref={updateMenuRef}>
              <button
                className={
                  updateInfo?.updateAvailable
                    ? `update-trigger-btn has-update ${updatePopoverOpen ? 'active' : ''}`
                    : `icon-btn ${updatePopoverOpen ? 'active' : ''}`
                }
                title={
                  updateInfo?.updateAvailable
                    ? `Vice ${updateInfo.latestVersion} is available — click to update`
                    : 'Check for updates'
                }
                onClick={() => {
                  setUpdatePopoverOpen((v) => {
                    const next = !v;
                    if (next) handleCheckUpdates().catch(() => {});
                    return next;
                  });
                }}
              >
                {updateChecking ? (
                  <Loader2 size={14} className="spin" />
                ) : (
                  <ArrowUpCircle size={14} />
                )}
                {updateInfo?.updateAvailable && (
                  <>
                    <span>Update</span>
                    <span className="update-avail-dot" />
                  </>
                )}
              </button>

              {updatePopoverOpen && (
                <div className="dropdown-menu update-popover">
                  <div className="dropdown-header">Vice updates</div>
                  <div className="update-popover-body">
                    {updateChecking && !updateInfo ? (
                      <div className="update-row-muted">
                        <Loader2 size={13} className="spin" /> Checking for a new release...
                      </div>
                    ) : updateInfo && !updateInfo.ok ? (
                      <div className="update-error-msg">
                        Could not check updates: {updateInfo.error}
                      </div>
                    ) : updateInfo ? (
                      <>
                        <div className="update-sha-grid">
                          <span className="update-sha-label">Installed</span>
                          <code className="update-sha-val">{updateInfo.currentVersion}</code>
                          <span className="update-sha-label">Latest</span>
                          <code className="update-sha-val">{updateInfo.latestVersion}</code>
                        </div>

                        {updateInfo.updateAvailable && updateInfo.latestTitle && (
                          <div className="update-commit-msg" title={updateInfo.latestNotes || updateInfo.latestTitle}>
                            {updateInfo.latestTitle}
                          </div>
                        )}

                        {updateInfo.installKind !== 'installer' && (
                          <div className="update-row-muted">
                            {updateInfo.installKind === 'dev'
                              ? 'Development build: updating opens the release page.'
                              : 'Portable copy: updating opens the release page.'}
                          </div>
                        )}

                        {updateInfo.updateAvailable ? (
                          <button
                            className="btn sm primary"
                            style={{ width: '100%', justifyContent: 'center' }}
                            disabled={updateApplying}
                            onClick={handleApplyUpdate}
                          >
                            {updateApplying ? (
                              <>
                                <Loader2 size={12} className="spin" /> Downloading...
                              </>
                            ) : (
                              <>
                                <Download size={12} /> Update to {updateInfo.latestVersion}
                              </>
                            )}
                          </button>
                        ) : (
                          <div className="update-uptodate">
                            <Check size={13} /> You&apos;re up to date!
                          </div>
                        )}
                      </>
                    ) : null}

                    {updateApplyMessage && (
                      <div className="update-apply-note">{updateApplyMessage}</div>
                    )}

                    <div className="update-popover-footer">
                      <button
                        className="btn sm"
                        disabled={updateChecking}
                        onClick={() => handleCheckUpdates()}
                      >
                        <RefreshCw size={11} className={updateChecking ? 'spin' : ''} /> Re-check
                      </button>
                      {updateInfo?.ok && !updateInfo.updateAvailable && updateInfo.installKind === 'installer' && (
                        <button
                          className="btn sm"
                          disabled={updateApplying}
                          onClick={handleApplyUpdate}
                          title="Download and reinstall the latest release"
                        >
                          {updateApplying ? <Loader2 size={11} className="spin" /> : null} Reinstall
                        </button>
                      )}
                      {updateInfo?.ok && updateInfo.releaseUrl && (
                        <button
                          className="btn sm"
                          onClick={() => window.termdesk.openExternal(updateInfo.releaseUrl!)}
                          title={updateInfo.releaseUrl}
                        >
                          Release notes
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Quiet Remote Access Control */}
          {!isRemoteBrowser && (
            <button
              className={
                remoteStatus?.running || remoteStatus?.starting
                  ? `remote-access-btn ${remoteLive ? 'live' : 'starting'}`
                  : 'icon-btn'
              }
              onClick={() => {
                refreshSettings().catch(() => {});
                refreshRemoteStatus().catch(() => {});
                setRemoteModalOpen(true);
              }}
              title={
                remoteReconnecting
                  ? 'Remote Access: connection dropped, reconnecting automatically'
                  : remoteStatus?.running
                    ? `Remote Access Live (${remoteStatus.devices.length} connected)`
                    : 'Remote Access (Phone)'
              }
            >
              {remoteStatus?.running || remoteStatus?.starting ? (
                <>
                  <span className={`remote-btn-dot ${remoteLive ? 'live' : 'starting'}`} />
                  <Smartphone size={13} />
                  <span>
                    {remoteReconnecting
                      ? 'Reconnecting'
                      : remoteStatus.running
                        ? remoteStatus.devices.length > 0
                          ? `${remoteStatus.devices.length} live`
                          : 'Live'
                        : 'Starting'}
                  </span>
                </>
              ) : (
                <Smartphone size={14} />
              )}
            </button>
          )}

          {/* Live Theme Switcher */}
          <div className="theme-menu-wrap" ref={themeMenuRef}>
            <button
              className={`icon-btn ${themePopoverOpen ? 'active' : ''}`}
              title={`Theme: ${activeTheme.name}`}
              onClick={() => setThemePopoverOpen((v) => !v)}
            >
              <Palette size={14} color={themePopoverOpen ? 'var(--accent-primary)' : undefined} />
            </button>

            {themePopoverOpen && (
              <div className="dropdown-menu theme-popover">
                <div className="dropdown-header">
                  Themes ({allThemes.length}) · Live Apply
                </div>
                <div className="theme-popover-scroll">
                  {(
                    [
                      ['custom', 'Your Themes'],
                      ['modern', 'Modern Minimal'],
                      ['dark', 'Rich Dark'],
                      ['light', 'Clean Light'],
                    ] as const
                  ).map(([catKey, catLabel]) => {
                    const list = allThemes.filter((t) => t.category === catKey);
                    if (list.length === 0) return null;
                    return (
                      <div key={catKey} className="theme-popover-group">
                        <div className="theme-popover-group-title">{catLabel}</div>
                        <div className="theme-popover-grid">
                          {list.map((preset) => {
                            const selected = activeTheme.id === preset.id;
                            return (
                              <button
                                key={preset.id}
                                className={`theme-pop-item ${selected ? 'selected' : ''}`}
                                onClick={() => handleApplyTheme(preset.id)}
                              >
                                <span className="theme-pop-swatches">
                                  {preset.swatch.map((c, idx) => (
                                    <span
                                      key={idx}
                                      className="theme-pop-dot"
                                      style={{ background: c }}
                                    />
                                  ))}
                                </span>
                                <span className="theme-pop-name">{preset.name}</span>
                                {preset.category === 'custom' && (
                                  <span
                                    role="button"
                                    tabIndex={-1}
                                    className="theme-pop-edit"
                                    title="Edit in Theme Maker"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      openThemeMaker(preset.id);
                                    }}
                                  >
                                    <Pencil size={11} />
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="theme-pop-actions">
                  <button className="btn sm" onClick={() => openThemeMaker()}>
                    <Wand2 size={12} /> Create theme
                  </button>
                  {activeTheme.category === 'custom' && (
                    <button className="btn sm" onClick={() => openThemeMaker(activeTheme.id)}>
                      <Pencil size={12} /> Edit current
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          <button
            className="icon-btn"
            title="Settings"
            onClick={() => setSettingsModalOpen(true)}
          >
            <Settings size={14} />
          </button>

          {/* macOS draws its own window buttons (top left) */}
          {hostPlatform() !== 'darwin' && (
          <div className="window-controls">
            <button className="win-btn" onClick={() => window.termdesk.minimizeWindow()}>
              <Minus size={14} />
            </button>
            <button className="win-btn" onClick={() => window.termdesk.maximizeWindow()}>
              <Square size={11} />
            </button>
            <button className="win-btn close" onClick={() => window.termdesk.closeWindow()}>
              <X size={14} />
            </button>
          </div>
          )}
        </div>
      </header>

      {/* Main Content */}
      <div className="workspace-body">
        <SidebarRail
          modules={launchableModules}
          sidebarOpen={sidebarOpen}
          onToggleSidebar={() => setSidebarOpen((v) => !v)}
          onOpenModule={
            openModuleFromSidebar
              ? (id, opts) => {
                  // A module that pairs with a chat (Crew): the rail opens (or focuses) its one tab,
                  // where all its work is; starting a new pair stays in the New menu.
                  const mod = installedModules.find((m) => m.id === id);
                  if (mod?.manifest.ui?.companion) openModuleTab(id, { newTab: false });
                  else openModuleFromSidebar(id, { cwd: selectedFolder || '', newTab: opts?.newTab });
                }
              : undefined
          }
          onOpenModuleLibrary={!isRemoteBrowser ? () => openModuleLibrary() : undefined}
          layout={settings?.moduleRail}
          onLayoutChange={settings ? handleModuleRailChange : undefined}
        />
        {sidebarShown && (
          <>
            <div className={`sb-motion ${sidebarMotion ? `sb-${sidebarMotion}` : ''}`}>
            <Sidebar
              onCollapse={() => setSidebarOpen(false)}
              width={sidebarWidth}
              folders={folders}
              selectedFolder={selectedFolder}
              selectedFolderGit={selectedFolderGit}
              historyItems={historyItems}
              chatTitles={chatTitles}
              sessions={sessions}
              visibleSessionIds={visibleSessionSet}
              focusedSessionId={focusedTerminalId}
              currentChatKey={currentChatKey}
              closedSessionIds={hiddenTabIds}
              profiles={settings?.profiles || [activeProfile]}
              activeProfile={activeProfile}
              chatAliases={settings?.chatAliases || {}}
              pinnedChats={settings?.pinnedChats || []}
              trashedChats={settings?.trashedChats || []}
              isScanning={isScanning}
              onSelectFolder={setSelectedFolder}
              onAddFolder={handleAddFolder}
              onTogglePin={handleTogglePin}
              onOpenExplorer={(p) => window.termdesk.openInExplorer(p)}
              onOpenGitDiffTab={(cwd) => handleOpenGitDiffTab(cwd)}
              onRefreshHistory={refreshHistory}
              onLaunchNew={(opts) => handleLaunchNew(opts)}
              onLaunchDual={handleLaunchDual}
              onResumeHistory={handleResumeHistory}
              onSetChatAlias={handleSetChatAlias}
              onTogglePinChat={handleTogglePinChat}
              onTrashChat={handleTrashChat}
              onRestoreChat={handleRestoreChat}
              onPermanentDeleteChat={handlePermanentDeleteChat}
              onEmptyTrash={handleEmptyTrash}
              onFocusSession={(id) => showSessionInDock(id)}
              onTerminateSession={handleTerminateSession}
              onTerminateIdleSessions={handleTerminateIdleSessions}
              modules={launchableModules}
              onOpenModule={openModuleFromSidebar}
              onOpenModuleLibrary={!isRemoteBrowser ? () => openModuleLibrary() : undefined}
              onRelocateFolder={(from, to) => {
                void handleRelocateFolder(from, to);
              }}
            />
            </div>
            {sidebarOpen && (
            <div
              className="sidebar-resizer"
              onMouseDown={(e) => {
                e.preventDefault();
                setIsResizingSidebar(true);
              }}
              title="Drag to resize sidebar"
            />
            )}
          </>
        )}

        <main className="main-area">
          {pendingRestore && sessions.length === 0 && (
            <div className="restore-banner">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <History size={14} color="var(--accent-primary)" />
                <span>
                  <b>{pendingRestore.sessions.length} session(s)</b> saved from your previous workspace.
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <button
                  className="btn sm primary"
                  disabled={restoringWorkspace}
                  onClick={() => restoreWorkspaceState(pendingRestore)}
                >
                  {restoringWorkspace ? 'Restoring...' : 'Restore Sessions'}
                </button>
                <button
                  className="icon-btn"
                  title="Dismiss"
                  onClick={() => setPendingRestore(null)}
                >
                  <X size={13} />
                </button>
              </div>
            </div>
          )}

          {/* Workspaces: each holds its own split layout; always shown, Default is always there */}
          {(
            <WorkspaceBar
              workspaces={workspaceChips}
              activeId={workspaces.activeId}
              onSwitch={switchWorkspace}
              onNew={() => newWorkspace()}
              onClose={closeWorkspace}
              onRename={renameWorkspace}
              onReorder={reorderWorkspace}
              onDropTab={(tabId, wsId) => {
                if (wsId !== workspaces.activeId) moveTabToWorkspace(tabId, wsId);
                // dropped on the workspace it opened (hover) / a hidden session: bring it here
                else if (!findLeafByTab(dockTreeRef.current, tabId))
                  showSessionInDock(tabId, { targetLeafId: focusedLeafIdRef.current || undefined });
              }}
            />
          )}

          {/* Pane groups: every pane has its own tab strip on top (VS Code editor groups) */}
          <div className="dock-workspace">
            <DockLayout
              node={dockTree}
              zoomedLeafId={zoomedLeafId}
              renderLeaf={renderDockLeaf}
              renderLeafHeader={renderGroupStrip}
              focusedLeafId={activeLeaf?.id || null}
              backgroundIds={backgroundSessionIds}
              renderBackground={renderBackgroundSession}
              persistentIds={persistentTabIds}
              renderPersistent={renderPersistentPane}
              onResizeSplit={(splitId, nextSizes) =>
                setDockTree((prev) => {
                  const next = updateSplitSizes(prev, splitId, nextSizes);
                  dockTreeRef.current = next;
                  return next;
                })
              }
            />
          </div>

          {/* Broadcast Multi-Prompt Composer Bar */}
          {broadcastOpen && (
            <div className="broadcast-bar">
              <div className="broadcast-top">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Radio size={13} color="var(--accent-primary)" />
                  <span style={{ fontWeight: 600, fontSize: 12 }}>
                    Broadcast Prompt / Command ({broadcastTargets.length} targets)
                  </span>
                  <div className="broadcast-scope-pills">
                    <button
                      className={`pill ${broadcastScope === 'visible' ? 'active' : ''}`}
                      onClick={() => setBroadcastScope('visible')}
                    >
                      Visible Panes
                    </button>
                    <button
                      className={`pill ${broadcastScope === 'all' ? 'active' : ''}`}
                      onClick={() => setBroadcastScope('all')}
                    >
                      All Sessions
                    </button>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <label className="checkbox-row" style={{ fontSize: 11.5 }}>
                    <input
                      type="checkbox"
                      checked={broadcastAutoEnter}
                      onChange={(e) => setBroadcastAutoEnter(e.target.checked)}
                    />
                    Append Enter
                  </label>
                  <button
                    className="icon-btn"
                    title={hk('Close (Ctrl+Shift+B)')}
                    onClick={() => setBroadcastOpen(false)}
                  >
                    <X size={13} />
                  </button>
                </div>
              </div>

              <div className="broadcast-input-row">
                <textarea
                  ref={broadcastInputRef}
                  rows={2}
                  value={broadcastText}
                  onChange={(e) => setBroadcastText(e.target.value)}
                  placeholder="Write once, send to all targeted terminals simultaneously... (Enter: Send, Shift+Enter: Newline)"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      handleSendBroadcast();
                    }
                    if (e.key === 'Escape') setBroadcastOpen(false);
                  }}
                />
                <button
                  className="btn primary"
                  disabled={!broadcastText.trim() || broadcastTargets.length === 0}
                  onClick={handleSendBroadcast}
                >
                  <Send size={13} /> Send ({broadcastTargets.length})
                </button>
              </div>
            </div>
          )}

          {/* Bottom Status Bar */}
          <footer
            className={`status-bar density-${statusDensity}`}
            ref={statusBarRef}
          >
            <div className="status-bar-left">
              {statusCwd ? (
                <button
                  className="status-chip sb-folder"
                  onClick={() => {
                    const known = folders.find((f) => sameFolder(f.path, statusCwd));
                    if (known) setSelectedFolder(known.path);
                  }}
                  title={`${statusCwd}\nClick to select this folder in the sidebar`}
                >
                  <Folder size={11} />
                  <span className="sb-ellipsis">{folderBaseName(statusCwd)}</span>
                </button>
              ) : (
                <span className="status-chip muted">No folder selected</span>
              )}

              {/* The focused terminal portals its account / branch / context chips and Prompts / Find here */}
              <div id={STATUSBAR_PANE_SLOT_ID} className="status-pane-slot" />

              {statusFolderGit?.isRepo && statusFolderGit.branch && (
                <button
                  className="status-chip sb-branch"
                  onClick={() => handleOpenGitDiffTab(statusCwd)}
                  title={`Branch ${statusFolderGit.branch}${
                    statusDirtyCount > 0 ? ` · ${statusDirtyCount} changed file(s)` : ' · clean'
                  }\nOpen Git Diff & Commit Review tab`}
                >
                  <GitBranch size={11} />
                  <span className="sb-ellipsis">{statusFolderGit.branch}</span>
                  {statusDirtyCount > 0 && (
                    <span className="sb-dirty">{statusDirtyCount}</span>
                  )}
                  {(statusFolderGit.ahead || 0) > 0 && (
                    <span className="sb-ahead sb-p2">
                      <ArrowUp size={10} />
                      {statusFolderGit.ahead}
                    </span>
                  )}
                  {(statusFolderGit.behind || 0) > 0 && (
                    <span className="sb-ahead sb-p2">
                      <ArrowDown size={10} />
                      {statusFolderGit.behind}
                    </span>
                  )}
                </button>
              )}

              {waitingSessions.length > 0 && (
                <button
                  className="status-chip sb-count is-waiting"
                  onClick={jumpToNextWaiting}
                  title="Sessions waiting for your input — click to jump to the next one (Alt+W)"
                >
                  <span className="sb-dot waiting" />
                  {waitingSessions.length} waiting
                </button>
              )}
              {runningCount > 0 && (
                <span
                  className="status-chip sb-count is-working"
                  title={`${runningCount} session(s) currently working`}
                >
                  <span className="sb-dot running" />
                  {runningCount} working
                </span>
              )}
              {backgroundSessionIds.length > 0 && (
                <span
                  className="status-chip sb-count muted sb-p3"
                  title={(() => {
                    const closed = backgroundSessionIds.filter((id) => hiddenTabIds.has(id)).length;
                    const inactive = backgroundSessionIds.length - closed;
                    return `Open sessions not on screen: ${inactive} inactive tab(s), ${closed} closed tab(s) still running\nManage them in Sidebar → Active`;
                  })()}
                >
                  {backgroundSessionIds.length} in background
                </span>
              )}
            </div>

            <div className="status-bar-right">
              {dailyUsage && (() => {
                const activeUsage =
                  dailyUsage.profiles.find((p) => p.profileId === activeProfile.id) ||
                  dailyUsage.profiles[0];
                const hasOAuth5h = typeof activeUsage?.fiveHourPct === 'number';
                const hasOAuth7d = typeof activeUsage?.sevenDayPct === 'number';
                const pct5 = activeUsage?.fiveHourPct ?? 0;
                const pct7 = activeUsage?.sevenDayPct ?? 0;
                const reset5 = formatResetCountdown(activeUsage?.fiveHourResetsAt);
                const level5 = hasOAuth5h
                  ? pct5 >= 90
                    ? 'critical'
                    : pct5 >= 70
                      ? 'warning'
                      : ''
                  : '';
                const level7 = hasOAuth7d
                  ? pct7 >= 90
                    ? 'critical'
                    : pct7 >= 70
                      ? 'warning'
                      : ''
                  : '';

                return (
                  <div className="usage-menu-wrap" ref={usageMenuRef}>
                    <button
                      className={`status-chip status-quota-chip ${usagePopoverOpen ? 'active' : ''}`}
                      onClick={() => {
                        refreshDailyUsage(true);
                        setUsagePopoverOpen((v) => !v);
                      }}
                      title={
                        hasOAuth5h
                          ? `5-hour limit: ${pct5}% used${reset5 ? ` · resets in ${reset5}` : ''}${
                              hasOAuth7d ? `\nWeekly limit: ${pct7}% used` : ''
                            }\nClick for the full breakdown across accounts`
                          : '5-hour & 7-day Claude quota across accounts (click for full breakdown)'
                      }
                    >
                      {hasOAuth5h ? (
                        <>
                          <span className={`quota-seg ${level5}`}>
                            <span className="sb-quota-label">5h</span>
                            <span className="status-5h-bar">
                              <span
                                className="status-5h-fill"
                                style={{ width: `${Math.max(2, Math.min(100, pct5))}%` }}
                              />
                            </span>
                            <span className="sb-quota-pct">{pct5}%</span>
                            {reset5 && <span className="sb-reset sb-p2">{reset5}</span>}
                          </span>
                          {hasOAuth7d && (
                            <span className={`quota-seg sb-p3 ${level7}`}>
                              <span className="sb-quota-label">7d</span>
                              <span className="status-5h-bar">
                                <span
                                  className="status-5h-fill"
                                  style={{ width: `${Math.max(2, Math.min(100, pct7))}%` }}
                                />
                              </span>
                              <span className="sb-quota-pct">{pct7}%</span>
                            </span>
                          )}
                        </>
                      ) : activeUsage && activeUsage.window5hTokens > 0 ? (
                        <>
                          <Activity size={11} />
                          <span>5h {formatCompactTokens(activeUsage.window5hTokens)}</span>
                          {reset5 && <span className="sb-reset sb-p2">~{reset5}</span>}
                        </>
                      ) : (
                        <>
                          <Activity size={11} />
                          <span className="sb-p2">Limits</span>
                        </>
                      )}
                    </button>

                    {usagePopoverOpen && (
                      <div className="dropdown-menu usage-popover">
                        <div className="usage-popover-head">
                          <span className="dropdown-header" style={{ padding: 0 }}>
                            5-Hour &amp; Weekly Limits
                          </span>
                          <button
                            className="icon-btn sm"
                            title="Refresh limits now"
                            disabled={usageRefreshing}
                            onClick={(e) => {
                              e.stopPropagation();
                              refreshDailyUsage(true);
                            }}
                          >
                            <RefreshCw size={11} className={usageRefreshing ? 'spin' : ''} />
                          </button>
                        </div>

                        <div className="usage-popover-body">
                          {dailyUsage.profiles.map((p) => {
                            const pHas5 = typeof p.fiveHourPct === 'number';
                            const pHas7 = typeof p.sevenDayPct === 'number';
                            const pPct5 = p.fiveHourPct ?? 0;
                            const pPct7 = p.sevenDayPct ?? 0;
                            const pReset5 = formatResetCountdown(p.fiveHourResetsAt);
                            const pReset7 = formatResetCountdown(p.sevenDayResetsAt);
                            const pCls5 = pPct5 >= 90 ? 'critical' : pPct5 >= 70 ? 'warn' : '';
                            const pCls7 = pPct7 >= 90 ? 'critical' : pPct7 >= 70 ? 'warn' : '';
                            const pTodayTok =
                              p.inputTokens + p.cacheReadTokens + p.outputTokens;
                            return (
                              <div key={p.profileId} className="usage-profile-card">
                                <div className="usage-profile-row">
                                  <div className="usage-profile-left">
                                    <span className="color-dot" style={{ background: p.color }} />
                                    <span style={{ fontWeight: 600 }}>{p.profileName}</span>
                                  </div>
                                  <div className="usage-profile-right">
                                    <span className="usage-muted">
                                      Today {formatCompactTokens(pTodayTok)} · {p.messagesToday}m
                                    </span>
                                  </div>
                                </div>

                                {pHas5 ? (
                                  <div className="usage-limit-block">
                                    <div className="usage-limit-line">
                                      <span>5-hour limit</span>
                                      <span className={`usage-limit-val ${pCls5}`}>
                                        {pPct5}%
                                        {pReset5 ? ` · resets ${pReset5}` : ''}
                                      </span>
                                    </div>
                                    <div className="usage-limit-track">
                                      <div
                                        className={`usage-limit-fill ${pCls5}`}
                                        style={{ width: `${Math.max(2, Math.min(100, pPct5))}%` }}
                                      />
                                    </div>

                                    {pHas7 && (
                                      <>
                                        <div className="usage-limit-line" style={{ marginTop: 4 }}>
                                          <span>Weekly (7d)</span>
                                          <span className={`usage-limit-val ${pCls7}`}>
                                            {pPct7}%
                                            {pReset7 ? ` · resets ${pReset7}` : ''}
                                          </span>
                                        </div>
                                        <div className="usage-limit-track">
                                          <div
                                            className={`usage-limit-fill ${pCls7}`}
                                            style={{ width: `${Math.max(2, Math.min(100, pPct7))}%` }}
                                          />
                                        </div>
                                      </>
                                    )}
                                  </div>
                                ) : (
                                  <div className="usage-limit-block">
                                    <div className="usage-limit-sub">
                                      <span>5h local</span>
                                      <span>
                                        {p.window5hTokens > 0
                                          ? `${formatCompactTokens(p.window5hTokens)} tok (${p.window5hMessages}m)${
                                              pReset5 ? ` · ~${pReset5}` : ''
                                            }`
                                          : 'Idle in last 5h'}
                                      </span>
                                    </div>
                                    {p.oauthStatus && (
                                      <div className="usage-oauth-note">{p.oauthStatus}</div>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                          <div className="usage-foot-note">
                            0 extra LLM tokens · live 5h/7d quota + local logs
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}
              <button
                className={`status-chip sb-broadcast ${broadcastOpen ? 'active' : ''}`}
                onClick={() => {
                  setBroadcastOpen((v) => {
                    const next = !v;
                    if (next) setTimeout(() => broadcastInputRef.current?.focus(), 20);
                    return next;
                  });
                }}
                title={hk('Broadcast a prompt to several sessions (Ctrl+Shift+B)')}
              >
                <Radio size={11} />
                <span className="sb-p3">Broadcast</span>
              </button>
            </div>
          </footer>
        </main>
      </div>

      {/* Tab Right-Click Context Menu */}
      {tabMenu && tabMenuSession && (
        <div
          ref={tabMenuRef}
          className="term-context-menu"
          style={{ left: tabMenu.x, top: tabMenu.y, width: 224 }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            className="ctx-item"
            onClick={() => {
              const target = tabMenuSplitTarget;
              if (target) handleDockDrop(tabMenuSession.id, target, 'right');
              else showSessionInDock(tabMenuSession.id, { inNewPane: true });
              setTabMenu(null);
            }}
          >
            <span className="ctx-item-left">
              <Columns2 size={13} /> Split Right
            </span>
          </button>

          <button
            className="ctx-item"
            onClick={() => {
              const target = tabMenuSplitTarget;
              if (target) handleDockDrop(tabMenuSession.id, target, 'bottom');
              else showSessionInDock(tabMenuSession.id, { inNewPane: true });
              setTabMenu(null);
            }}
          >
            <span className="ctx-item-left">
              <Rows2 size={13} /> Split Down
            </span>
          </button>

          {renderWorkspaceMenuItems(tabMenu.sessionId)}

          <button
            className="ctx-item"
            onClick={() => {
              setRenamingSessionId(tabMenuSession.id);
              setRenameDraft(tabMenuSession.title);
              setTabMenu(null);
            }}
          >
            <span className="ctx-item-left">
              <Pencil size={13} /> Rename Tab
            </span>
          </button>

          <button
            className="ctx-item"
            onClick={() => {
              handleHideSessionFromDock(tabMenuSession.id);
              setTabMenu(null);
            }}
            title="Close the tab but keep the process running (Sidebar → Active)"
          >
            <span className="ctx-item-left">
              <EyeOff size={13} /> Close Tab, Keep Running
            </span>
          </button>

          <div className="dropdown-sep" />

          <button
            className="ctx-item danger"
            onClick={() => {
              handleTerminateSession(tabMenuSession.id);
              setTabMenu(null);
            }}
          >
            <span className="ctx-item-left">
              <Power size={13} /> Terminate Session
            </span>
          </button>
        </div>
      )}

      {/* Preview Tab Right-Click Context Menu */}
      {tabMenu && tabMenuPreview && (
        <div
          ref={tabMenuRef}
          className="term-context-menu"
          style={{ left: tabMenu.x, top: tabMenu.y, width: 224 }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            className="ctx-item"
            onClick={() => {
              const target = tabMenuSplitTarget;
              if (target) handleDockDrop(tabMenuPreview.id, target, 'right');
              else showSessionInDock(tabMenuPreview.id, { inNewPane: true });
              setTabMenu(null);
            }}
          >
            <span className="ctx-item-left">
              <Columns2 size={13} /> Split Right
            </span>
          </button>

          <button
            className="ctx-item"
            onClick={() => {
              const target = tabMenuSplitTarget;
              if (target) handleDockDrop(tabMenuPreview.id, target, 'bottom');
              else showSessionInDock(tabMenuPreview.id, { inNewPane: true });
              setTabMenu(null);
            }}
          >
            <span className="ctx-item-left">
              <Rows2 size={13} /> Split Down
            </span>
          </button>

          {renderWorkspaceMenuItems(tabMenu.sessionId)}

          <div className="dropdown-sep" />

          <button
            className="ctx-item"
            onClick={() => {
              window.termdesk.openLocalPath(tabMenuPreview.path, true).catch(() => {});
              setTabMenu(null);
            }}
          >
            <span className="ctx-item-left">
              <FolderOpen size={13} /> Reveal in {fileManagerName()}
            </span>
          </button>

          <button
            className="ctx-item"
            onClick={() => {
              window.termdesk.openLocalPath(tabMenuPreview.path, false).catch(() => {});
              setTabMenu(null);
            }}
          >
            <span className="ctx-item-left">
              <ExternalLink size={13} /> Open Externally
            </span>
          </button>

          <div className="dropdown-sep" />

          <button
            className="ctx-item danger"
            onClick={() => {
              handleClosePreviewTab(tabMenuPreview.id);
              setTabMenu(null);
            }}
          >
            <span className="ctx-item-left">
              <X size={13} /> Close Preview Tab
            </span>
          </button>
        </div>
      )}

      {/* Module / Library Tab Right-Click Context Menu */}
      {tabMenu && (tabMenuModule || tabMenuIsLibrary) && (
        <div
          ref={tabMenuRef}
          className="term-context-menu"
          style={{ left: tabMenu.x, top: tabMenu.y, width: 224 }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            className="ctx-item"
            onClick={() => {
              const target = tabMenuSplitTarget;
              if (target) handleDockDrop(tabMenu.sessionId, target, 'right');
              else showSessionInDock(tabMenu.sessionId, { inNewPane: true });
              setTabMenu(null);
            }}
          >
            <span className="ctx-item-left">
              <Columns2 size={13} /> Split Right
            </span>
          </button>
          <button
            className="ctx-item"
            onClick={() => {
              const target = tabMenuSplitTarget;
              if (target) handleDockDrop(tabMenu.sessionId, target, 'bottom');
              else showSessionInDock(tabMenu.sessionId, { inNewPane: true });
              setTabMenu(null);
            }}
          >
            <span className="ctx-item-left">
              <Rows2 size={13} /> Split Down
            </span>
          </button>

          {renderWorkspaceMenuItems(tabMenu.sessionId)}
          {tabMenuModule && (
            <>
              <div className="dropdown-sep" />
              <button
                className="ctx-item"
                onClick={() => {
                  const id = tabMenuModule.moduleId;
                  setTabMenu(null);
                  modulesApi?.reload(id).catch((err) =>
                    pushToast('Could not reload module', moduleErrorText(err))
                  );
                }}
              >
                <span className="ctx-item-left">
                  <RefreshCw size={13} /> Reload Module
                </span>
              </button>
              <button
                className="ctx-item"
                onClick={() => {
                  const id = tabMenuModule.moduleId;
                  setTabMenu(null);
                  modulesApi?.openFolder(id).catch(() => {});
                }}
              >
                <span className="ctx-item-left">
                  <FolderOpen size={13} /> Open Module Folder
                </span>
              </button>
              <button
                className="ctx-item"
                onClick={() => {
                  const id = tabMenuModule.moduleId;
                  setTabMenu(null);
                  openModuleLibrary(id);
                }}
              >
                <span className="ctx-item-left">
                  <Blocks size={13} /> Show in Library
                </span>
              </button>
            </>
          )}
          <div className="dropdown-sep" />
          <button
            className="ctx-item danger"
            onClick={() => {
              const id = tabMenu.sessionId;
              setTabMenu(null);
              if (id === LIBRARY_TAB_ID) handleCloseLibrary();
              else handleCloseModuleTab(id);
            }}
          >
            <span className="ctx-item-left">
              <X size={13} /> Close Tab
            </span>
          </button>
        </div>
      )}

      {/* Modals */}
      {accountsModalOpen && settings && (
        <AccountsModal
          profiles={settings.profiles}
          activeProfileId={settings.activeProfileId}
          onClose={() => setAccountsModalOpen(false)}
          onSelectActive={handleSelectActiveProfile}
          onAddProfile={async (input) => {
            const updated = await window.termdesk.addProfile(input);
            setSettings(updated);
            await refreshHistory();
          }}
          onUpdateProfile={async (id, patch) => {
            const updated = await window.termdesk.updateProfile(id, patch);
            setSettings(updated);
            await refreshHistory();
          }}
          onDeleteProfile={async (id) => {
            const updated = await window.termdesk.deleteProfile(id, false);
            setSettings(updated);
            await refreshHistory();
          }}
          onSyncProfile={(id) => window.termdesk.syncProfileConfig(id)}
          onRefreshProfiles={async () => {
            await refreshSettings();
          }}
          onLaunchProfileLogin={handleLaunchProfileLogin}
        />
      )}

      {themeMaker && settings && (
        <ThemeEditor
          key={themeMaker.key}
          editing={settings.customThemes?.find((t) => t.id === themeMaker.editingId)}
          base={getTerminalTheme(themeMaker.baseId as TerminalThemeId)}
          themes={allThemes}
          onPreview={setThemeDraftState}
          onSave={saveCustomTheme}
          onDelete={deleteCustomTheme}
          onClose={() => setThemeMaker(null)}
        />
      )}

      {settingsModalOpen && settings && (
        <SettingsModal
          settings={settings}
          tools={tools}
          onInstallTool={(tool) => {
            setSettingsModalOpen(false);
            ensureTool(tool).catch((err) => pushToast('Could not install it', String((err as Error)?.message || err)));
          }}
          onSetup={() => {
            setSettingsModalOpen(false);
            runSetup(true).catch((err) => pushToast('Could not check the programs', String((err as Error)?.message || err)));
          }}
          onClose={() => setSettingsModalOpen(false)}
          onApplyThemeLive={handleApplyTheme}
          onOpenThemeMaker={openThemeMaker}
          onUpdateSnippetsLive={(nextSnippets) => {
            setSettings((prev) => (prev ? { ...prev, snippets: nextSnippets } : prev));
            window.termdesk
              .updateSettings({ snippets: nextSnippets })
              .then(setSettings)
              .catch(() => {});
          }}
          onSave={async (patch) => {
            const updated = await window.termdesk.updateSettings(patch);
            setSettings(updated);
          }}
        />
      )}

      {setupPrompt && (
        <SetupDialog items={setupPrompt.items} preselected={setupPrompt.preselected} onAnswer={setupPrompt.answer} />
      )}
      {installPrompt && <ToolInstallDialog info={installPrompt.info} onAnswer={installPrompt.answer} />}

      {remoteModalOpen && remoteStatus && (
        <RemoteAccessModal
          status={remoteStatus}
          namedTunnelToken={settings?.remoteAccess?.namedTunnelToken || ''}
          namedPublicUrl={settings?.remoteAccess?.namedPublicUrl || ''}
          onClose={() => setRemoteModalOpen(false)}
          onRefreshStatus={async () => {
            await refreshRemoteStatus();
            await refreshSettings();
          }}
        />
      )}

      {newTabModalOpen && settings && (
        <NewTabModal
          folders={folders}
          defaultFolder={selectedFolder}
          profiles={settings.profiles}
          activeProfileId={settings.activeProfileId}
          onClose={() => setNewTabModalOpen(false)}
          onLaunchTool={(opts) => handleLaunchNew(opts)}
          onLaunchDual={handleLaunchDual}
        />
      )}

      {paletteOpen && settings && (
        <CommandPalette
          initialMode={paletteMode}
          folders={folders}
          selectedFolder={selectedFolder}
          sessions={sessions}
          historyItems={historyItems}
          profiles={settings.profiles}
          snippets={settings.snippets}
          presets={settings.workspacePresets || []}
          chatAliases={settings.chatAliases || {}}
          onClose={() => setPaletteOpen(false)}
          onSelectFolder={setSelectedFolder}
          onFocusSession={(id) => showSessionInDock(id)}
          onResumeHistory={handleResumeHistory}
          onSelectProfile={handleSelectActiveProfile}
          onLaunchNew={(tool, cwd, profileId) => handleLaunchNew({ tool, cwd, profileId })}
          onLaunchDual={handleLaunchDual}
          onLaunchPreset={handleLaunchPreset}
          onSaveCurrentAsPreset={handleSaveCurrentAsPreset}
          onOpenNewTab={() => setNewTabModalOpen(true)}
          onOpenFileInTab={() => {
            handlePickAndOpenFile().catch(() => {});
          }}
          onOpenSpecificFile={(p) => {
            handleOpenFileInTab(p, selectedFolder || undefined).catch(() => {});
          }}
          onOpenGitDiffTab={(cwd) => handleOpenGitDiffTab(cwd)}
          onToggleBroadcast={() => {
            setBroadcastOpen((v) => {
              const next = !v;
              if (next) setTimeout(() => broadcastInputRef.current?.focus(), 20);
              return next;
            });
          }}
          onToggleZoom={toggleZoomFocusedPane}
          onOpenAccounts={() => {
            refreshSettings().catch(() => {});
            setAccountsModalOpen(true);
          }}
          onOpenSettings={() => setSettingsModalOpen(true)}
          modules={launchableModules}
          onOpenModule={modulesApi ? (id) => openModuleTab(id) : undefined}
          onOpenModuleLibrary={!isRemoteBrowser ? () => openModuleLibrary() : undefined}
          workspaces={workspaces.list.map((w) => ({ id: w.id, name: w.name, active: w.id === workspaces.activeId }))}
          onNewWorkspace={() => newWorkspace()}
          onSwitchWorkspace={switchWorkspace}
          onCloseWorkspace={closeWorkspace}
          onRefreshHistory={refreshHistory}
          onSelectTheme={handleApplyTheme}
          onOpenThemeMaker={() => openThemeMaker()}
          onInjectSnippet={(snip) => {
            const targetId = focusedSessionIdRef.current;
            if (!targetId) return;
            const text = snip.content;
            const multi = text.includes('\n');
            window.termdesk.writeSession(targetId, multi ? `\x1b[200~${text}\x1b[201~` : text);
            // "Send right away": Enter as its own write after the paste (see TerminalPane)
            if (snip.autoSend) setTimeout(() => window.termdesk.writeSession(targetId, '\r'), multi ? 120 : 60);
          }}
        />
      )}

      {/* Module activity cards (vice.activity.*): pane corner / window corner, never take focus */}
      <ActivityCards
        sessions={sessions}
        layoutKey={activityLayoutKey}
        onFocusSession={focusSessionFromActivity}
      />

      {/* In-app Toast Notifications */}
      {toasts.length > 0 && (
        <div className="toast-stack">
          {toasts.map((t) => (
            <div
              key={t.id}
              className="toast"
              onClick={() => {
                if (t.sessionId) showSessionInDock(t.sessionId);
                setToasts((prev) => prev.filter((x) => x.id !== t.id));
              }}
            >
              <span
                className={`status-dot ${t.kind === 'waiting' ? 'waiting' : 'running'}`}
                style={{ marginTop: 4 }}
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="toast-title">{t.title}</div>
                <div className="toast-body">{t.body}</div>
                {t.action && (
                  <button
                    className="btn sm primary toast-action"
                    onClick={(e) => {
                      e.stopPropagation();
                      setToasts((prev) => prev.filter((x) => x.id !== t.id));
                      t.action?.run();
                    }}
                  >
                    {t.action.label}
                  </button>
                )}
              </div>
              <button
                className="icon-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  setToasts((prev) => prev.filter((x) => x.id !== t.id));
                }}
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
