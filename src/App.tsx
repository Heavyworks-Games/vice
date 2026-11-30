import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './app-shell.css';
import {
  Activity,
  ArrowUpCircle,
  ArrowDown,
  ArrowUp,
  BellRing,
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
  PanelLeftClose,
  PanelLeftOpen,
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
  X,
  Zap,
} from 'lucide-react';
import type {
  AppSettings,
  ClaudeProfile,
  CreateSessionRequest,
  DailyUsageSummary,
  GitDiffTab,
  GitFolderStatus,
  HistoryItem,
  PreviewTab,
  PromptSnippet,
  SessionStatus,
  RemoteAccessStatus,
  SavedWorkspaceState,
  TerminalSession,
  TerminalThemeId,
  ToolAvailability,
  ToolKind,
  TrashedChatEntry,
  UpdateCheckResult,
  WorkspaceFolder,
  WorkspacePreset,
} from './shared/types';
import {
  collectLeaves,
  collectVisibleSessionIds,
  createDualDock,
  createEmptyDock,
  dockSessionAt,
  findLeafById,
  findLeafBySession,
  placeSessionInDock,
  undockLeaf,
  undockSession,
  updateSplitSizes,
  type DockDropZone,
  type DockLeaf,
  type DockNode,
} from './shared/dockTree';
import { Sidebar } from './components/Sidebar';
import { TerminalPane } from './components/TerminalPane';
import { PreviewFileIcon, PreviewPane } from './components/PreviewPane';
import { GitDiffPane } from './components/GitDiffPane';
import { DockLayout } from './components/DockLayout';
import { AccountsModal } from './components/AccountsModal';
import { SettingsModal } from './components/SettingsModal';
import { RemoteAccessModal } from './components/RemoteAccessModal';
import { CommandPalette } from './components/CommandPalette';
import { NewTabModal } from './components/NewTabModal';
import { ViceLogo } from './components/ViceLogo';
import { AgyIcon, ClaudeIcon, CodexIcon, ShellIcon, ToolLogo } from './components/ToolIcons';
import { getTerminalTheme, TERMINAL_THEMES } from './shared/themes';
import { isRemoteBrowserMode } from './remote/webTransport';
import { resolveChatTitle } from './shared/chatTitle';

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

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

type StatusDensity = 'full' | 'compact' | 'tight' | 'min';

const START_TOOLS: Array<{ tool: ToolKind; label: string; hint: string; key: string }> = [
  { tool: 'claude', label: 'Claude', hint: 'Claude Code', key: '1' },
  { tool: 'agy', label: 'AGY', hint: 'Antigravity', key: '2' },
  { tool: 'codex', label: 'Codex', hint: 'OpenAI Codex', key: '3' },
  { tool: 'shell', label: 'Shell', hint: 'Plain terminal', key: '4' },
];

const START_SHORTCUTS: Array<{ keys: string[]; label: string }> = [
  { keys: ['Ctrl', 'K'], label: 'Command palette' },
  { keys: ['Ctrl', 'Shift', 'T'], label: 'New tab' },
  { keys: ['Ctrl', 'Shift', 'P'], label: 'Find file' },
  { keys: ['Ctrl', 'Tab'], label: 'Next tab' },
  { keys: ['Ctrl', '1–9'], label: 'Jump to tab' },
  { keys: ['Alt', 'W'], label: 'Next waiting session' },
  { keys: ['Ctrl', 'Shift', 'Z'], label: 'Maximize pane' },
  { keys: ['Ctrl', 'Shift', 'B'], label: 'Broadcast prompt' },
  { keys: ['Ctrl', '\\'], label: 'Toggle sidebar' },
  { keys: ['Ctrl', '+ / −'], label: 'Font size' },
];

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
}: StartPageProps) {
  const launchCwd = selectedFolder || '';

  const recentProjects = useMemo(() => {
    const sorted = [...folders].sort((a, b) => {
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
                <span className="start-cwd-pill" title={launchCwd}>
                  <Folder size={11} />
                  {folderBaseName(launchCwd)}
                </span>
              ) : (
                <span className="start-cwd-pill muted">home folder</span>
              )}
              <span className="start-hero-sub"> · pick a project below to change</span>
            </p>
          </div>
          <button className="start-palette-btn" onClick={onOpenPalette} title="Command palette">
            <Search size={12} />
            <span>Search everything</span>
            <span className="kbd">Ctrl K</span>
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
                    ? `${t.hint} was not found on PATH — launching may fail`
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
                      ? 'Not installed'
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
                  <span className={`tab-tool-badge st-${s.status}`}>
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
                      <span className="start-row-icon tool">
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
}

export default function App() {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [tools, setTools] = useState<ToolAvailability | null>(null);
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
  const previewSeqRef = useRef(0);
  const gitDiffSeqRef = useRef(0);
  const [focusedLeafId, setFocusedLeafId] = useState<string>('');
  const [zoomedLeafId, setZoomedLeafId] = useState<string | null>(null);

  const [sidebarOpen, setSidebarOpen] = useState(true);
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
  const [accountsModalOpen, setAccountsModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [remoteModalOpen, setRemoteModalOpen] = useState(false);
  const [remoteStatus, setRemoteStatus] = useState<RemoteAccessStatus | null>(null);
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
  const [dragOverTabId, setDragOverTabId] = useState<string | null>(null);
  const [dragOverEmptyLeafId, setDragOverEmptyLeafId] = useState<string | null>(null);

  // Tabs playing their close animation (the real close/hide runs once it finishes).
  const [closingTabIds, setClosingTabIds] = useState<Set<string>>(() => new Set());
  const closingTabIdsRef = useRef<Set<string>>(new Set());
  const tabsScrollRef = useRef<HTMLDivElement | null>(null);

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
  const openTabSessionsRef = useRef(openTabSessions);
  const hiddenTabIdsRef = useRef(hiddenTabIds);
  const previewTabsRef = useRef(previewTabs);
  const gitDiffTabsRef = useRef(gitDiffTabs);
  const dockTreeRef = useRef(dockTree);
  const focusedLeafIdRef = useRef(activeLeaf?.id || '');
  const focusedSessionIdRef = useRef(focusedSessionId);
  const settingsRef = useRef(settings);
  const zoomedLeafIdRef = useRef(zoomedLeafId);
  // Session ids the user (or the idle reaper) terminated. Late pty status events for these ids
  // must never resurrect them as "exited" ghost tabs.
  const terminatedIdsRef = useRef<Set<string>>(new Set());

  sessionsRef.current = sessions;
  openTabSessionsRef.current = openTabSessions;
  hiddenTabIdsRef.current = hiddenTabIds;
  previewTabsRef.current = previewTabs;
  gitDiffTabsRef.current = gitDiffTabs;
  dockTreeRef.current = dockTree;
  focusedLeafIdRef.current = activeLeaf?.id || '';
  focusedSessionIdRef.current = focusedSessionId;
  settingsRef.current = settings;
  zoomedLeafIdRef.current = zoomedLeafId;

  const pushToast = useCallback((title: string, body: string, ttlMs = 4200) => {
    const toastId = `app-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [
      ...prev.slice(-2),
      { id: toastId, sessionId: '', kind: 'waiting', title, body },
    ]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== toastId));
    }, ttlMs);
  }, []);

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

  const handleCheckUpdates = useCallback(async () => {
    if (isRemoteBrowser) return;
    setUpdateChecking(true);
    setUpdateApplyMessage(null);
    try {
      const res = await window.termdesk.checkForUpdates();
      setUpdateInfo(res);
    } finally {
      setUpdateChecking(false);
    }
  }, [isRemoteBrowser]);

  const handleApplyUpdate = useCallback(async () => {
    if (isRemoteBrowser || updateApplying) return;
    setUpdateApplying(true);
    setUpdateApplyMessage(null);
    try {
      const res = await window.termdesk.applyUpdate(updateInfo?.latestSha || undefined);
      if (res.ok) {
        setUpdateApplyMessage(
          'Updater launched in a separate window. Vice will restart automatically once built.'
        );
      } else {
        setUpdateApplyMessage(res.error || 'Failed to launch updater.');
      }
    } finally {
      setUpdateApplying(false);
    }
  }, [isRemoteBrowser, updateApplying, updateInfo?.latestSha]);

  // Silent background update check 4s after startup + close update popover on outside click
  useEffect(() => {
    if (isRemoteBrowser) return;
    const t = window.setTimeout(() => {
      handleCheckUpdates().catch(() => {});
    }, 4000);
    return () => window.clearTimeout(t);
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

  const refreshHistory = useCallback(async () => {
    setIsScanning(true);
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
    } finally {
      setIsScanning(false);
    }
  }, []);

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
      // paneIndices[i] = index into saved.sessions (== createdList) of the i-th docked pane
      // (null for non-terminal panes like previews). Dock exactly those sessions, in pane order.
      const dockIdx: number[] = [];
      for (const idx of saved.paneIndices || [0]) {
        if (
          typeof idx === 'number' &&
          idx >= 0 &&
          idx < createdList.length &&
          !dockIdx.includes(idx)
        ) {
          dockIdx.push(idx);
        }
      }
      if (dockIdx.length === 0 && createdList.length > 0) dockIdx.push(0);

      let tree: DockNode = createEmptyDock();
      let focusId = tree.id;
      dockIdx.forEach((idx, i) => {
        const res = placeSessionInDock(
          tree,
          createdList[idx].id,
          i === 0 ? undefined : { focusedLeafId: focusId, inNewPane: true }
        );
        tree = res.tree;
        focusId = res.focusedLeafId;
      });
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

      if (existing.length > 0) {
        const initial = placeSessionInDock(createEmptyDock(), existing[0].id);
        setDockTree(initial.tree);
        setFocusedLeafId(initial.focusedLeafId);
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
  }, [refreshHistory, refreshRemoteStatus, restoreWorkspaceState]);

  // Debounced persistence of workspace & open sessions
  useEffect(() => {
    if (!bootstrappedRef.current || !settings || pendingRestore || restoringWorkspace) return;
    const timer = setTimeout(() => {
      const persistSessions = sessions.filter((s) => !hiddenTabIds.has(s.id));
      const idToIdx = new Map<string, number>();
      persistSessions.forEach((s, idx) => idToIdx.set(s.id, idx));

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
          resumeId: s.resumeId,
          extraArgs: s.extraArgs,
        })),
        paneIndices: visibleSessionIds.map((id) => (idToIdx.has(id) ? idToIdx.get(id)! : null)),
      };
      window.termdesk.updateSettings({ savedWorkspace: snapshot }).catch(() => {});
    }, 600);

    return () => clearTimeout(timer);
  }, [
    sidebarOpen,
    sidebarWidth,
    selectedFolder,
    sessions,
    visibleSessionIds,
    settings,
    pendingRestore,
    restoringWorkspace,
  ]);

  // Subscribe to live PTY & Remote Access events
  useEffect(() => {
    const unsubStatus = window.termdesk.onSessionStatus((updated) => {
      // Late events from a killed pty must not resurrect the session as an "exited" ghost.
      if (terminatedIdsRef.current.has(updated.id)) return;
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
  }, [refreshHistory, refreshSettings]);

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
      const next = Math.max(236, Math.min(440, e.clientX));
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
      if (!e.ctrlKey && !e.metaKey) return;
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

  // Dock / focus a session into the split tree (also unhides its tab if it was dismissed to background)
  const showSessionInDock = useCallback(
    (sessionId: string, opts?: { inNewPane?: boolean; targetLeafId?: string }) => {
      if (hiddenTabIdsRef.current.has(sessionId)) {
        setHiddenTabIds((prev) => {
          const next = new Set(prev);
          next.delete(sessionId);
          return next;
        });
      }
      const res = placeSessionInDock(dockTreeRef.current, sessionId, {
        targetLeafId: opts?.targetLeafId,
        focusedLeafId: focusedLeafIdRef.current,
        inNewPane: opts?.inNewPane,
      });
      setDockTree(res.tree);
      setFocusedLeafId(res.focusedLeafId);
      const curZoom = zoomedLeafIdRef.current;
      if (opts?.inNewPane) {
        setZoomedLeafId(null);
      } else if (curZoom && curZoom !== res.focusedLeafId) {
        setZoomedLeafId(res.focusedLeafId);
      }
    },
    []
  );

  const handleApplyTheme = useCallback((themeId: TerminalThemeId) => {
    setSettings((prev) => (prev ? { ...prev, theme: themeId } : prev));
    window.termdesk
      .updateSettings({ theme: themeId })
      .then(setSettings)
      .catch(() => {});
  }, []);

  // Drag-and-drop docking onto any pane edge (left / right / top / bottom / center swap).
  // Also supports docking the currently open main panel itself:
  // - With 1 visible pane + other open tabs: splits main panel to chosen edge & opens next tab in opposite half!
  // - With 2+ visible panes: docks main panel to the outer workspace edge!
  const handleDockDrop = useCallback(
    (draggedSessionId: string, targetLeafId: string, zone: DockDropZone) => {
      if (hiddenTabIdsRef.current.has(draggedSessionId)) {
        setHiddenTabIds((prev) => {
          const next = new Set(prev);
          next.delete(draggedSessionId);
          return next;
        });
      }

      const curTree = dockTreeRef.current;
      const curLeaves = collectLeaves(curTree);
      const targetLeaf = findLeafById(curTree, targetLeafId);

      if (
        zone !== 'center' &&
        curLeaves.length === 1 &&
        targetLeaf &&
        targetLeaf.sessionId === draggedSessionId
      ) {
        const otherId =
          openTabSessionsRef.current.find((s) => s.id !== draggedSessionId)?.id ||
          previewTabsRef.current.find((p) => p.id !== draggedSessionId)?.id;
        if (otherId) {
          const placedOther = dockSessionAt(curTree, otherId, targetLeafId, 'center');
          const res = dockSessionAt(placedOther.tree, draggedSessionId, placedOther.focusedLeafId, zone);
          setDockTree(res.tree);
          setFocusedLeafId(res.focusedLeafId);
          setZoomedLeafId(null);
          return;
        }
      }

      const res = dockSessionAt(curTree, draggedSessionId, targetLeafId, zone);
      setDockTree(res.tree);
      setFocusedLeafId(res.focusedLeafId);
      setZoomedLeafId(null);
    },
    []
  );

  // Tier 1: Dismiss tab & undock panel to background WITHOUT killing the running agent process!
  // It stays visible & controllable (Focus / Terminate) in Sidebar -> Active.
  const handleHideSessionFromDock = useCallback((sessionId: string) => {
    const nextHidden = new Set(hiddenTabIdsRef.current);
    nextHidden.add(sessionId);
    setHiddenTabIds(nextHidden);

    let nextTree = undockSession(dockTreeRef.current, sessionId);
    const nextLeaves = collectLeaves(nextTree);
    if (nextLeaves.length === 1 && nextLeaves[0].sessionId === null) {
      const nextVisibleTab = sessionsRef.current.find((s) => !nextHidden.has(s.id));
      const fallbackId = nextVisibleTab?.id || previewTabsRef.current[0]?.id;
      if (fallbackId) {
        nextTree = placeSessionInDock(nextTree, fallbackId).tree;
      }
    }
    setDockTree(nextTree);
    setFocusedLeafId(collectLeaves(nextTree)[0]?.id || '');
    setZoomedLeafId(null);
  }, []);

  const handleHideLeafFromDock = useCallback(
    (leafId: string) => {
      const targetLeaf = findLeafById(dockTreeRef.current, leafId);
      if (targetLeaf?.sessionId) {
        handleHideSessionFromDock(targetLeaf.sessionId);
        return;
      }
      const nextTree = undockLeaf(dockTreeRef.current, leafId);
      setDockTree(nextTree);
      setFocusedLeafId(collectLeaves(nextTree)[0]?.id || '');
      setZoomedLeafId(null);
    },
    [handleHideSessionFromDock]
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

      const wasZoomedPane =
        zoomedLeafIdRef.current !== null &&
        findLeafById(dockTreeRef.current, zoomedLeafIdRef.current)?.sessionId === sessionId;

      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      setHiddenTabIds((prev) => {
        if (!prev.has(sessionId)) return prev;
        const next = new Set(prev);
        next.delete(sessionId);
        return next;
      });
      setDockTree((prevTree) => {
        if (!findLeafBySession(prevTree, sessionId)) return prevTree;
        let nextTree = undockSession(prevTree, sessionId);
        const nextLeaves = collectLeaves(nextTree);
        if (nextLeaves.length === 1 && nextLeaves[0].sessionId === null) {
          const hidden = hiddenTabIdsRef.current;
          const nextVisibleTab = sessionsRef.current.find(
            (s) => s.id !== sessionId && !killed.has(s.id) && !hidden.has(s.id)
          );
          const fallbackId = nextVisibleTab?.id || previewTabsRef.current[0]?.id;
          if (fallbackId) {
            nextTree = placeSessionInDock(nextTree, fallbackId).tree;
          }
        }
        return nextTree;
      });
      // If the focused leaf disappeared, activeLeaf falls back to the first remaining leaf.
      if (wasZoomedPane) setZoomedLeafId(null);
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
    async (rawPath: string, baseCwd?: string) => {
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

      const normLower = inspected.path.toLowerCase();
      const existing = previewTabsRef.current.find((t) => t.path.toLowerCase() === normLower);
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
      // 1) Reuse an already visible preview leaf if one is docked (keeps workspace tidy)
      // 2) Otherwise open side-by-side next to the active terminal pane!
      const currentLeaves = collectLeaves(dockTreeRef.current);
      const previewIdSet = new Set(previewTabsRef.current.map((t) => t.id));
      const visiblePreviewLeaf = currentLeaves.find(
        (l) => l.sessionId && previewIdSet.has(l.sessionId)
      );
      if (visiblePreviewLeaf) {
        showSessionInDock(newTab.id, { targetLeafId: visiblePreviewLeaf.id });
      } else {
        const hasVisibleContent = currentLeaves.some((l) => l.sessionId !== null);
        showSessionInDock(newTab.id, { inNewPane: hasVisibleContent });
      }
    },
    [showSessionInDock, pushToast]
  );

  const handleClosePreviewTab = useCallback((tabId: string) => {
    const remainingPreviews = previewTabsRef.current.filter((t) => t.id !== tabId);
    let nextTree = undockSession(dockTreeRef.current, tabId);
    const nextLeaves = collectLeaves(nextTree);
    if (nextLeaves.length === 1 && nextLeaves[0].sessionId === null) {
      const fallbackId = remainingPreviews[0]?.id || sessionsRef.current[0]?.id;
      if (fallbackId) {
        nextTree = placeSessionInDock(nextTree, fallbackId).tree;
      }
    }
    setPreviewTabs(remainingPreviews);
    setDockTree(nextTree);
    setFocusedLeafId(collectLeaves(nextTree)[0]?.id || '');
    setZoomedLeafId(null);
  }, []);

  const handlePickAndOpenFile = useCallback(async () => {
    const picked = await window.termdesk.pickFile();
    if (picked) {
      await handleOpenFileInTab(picked);
    }
  }, [handleOpenFileInTab]);

  // Open a dockable Git Diff & Commit Review tab
  const handleOpenGitDiffTab = useCallback(
    (cwd: string, initialFile?: string) => {
      if (!cwd) return;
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

  const handleCloseGitDiffTab = useCallback((tabId: string) => {
    const remaining = gitDiffTabsRef.current.filter((t) => t.id !== tabId);
    let nextTree = undockSession(dockTreeRef.current, tabId);
    const nextLeaves = collectLeaves(nextTree);
    if (nextLeaves.length === 1 && nextLeaves[0].sessionId === null) {
      const fallbackId =
        remaining[0]?.id || previewTabsRef.current[0]?.id || sessionsRef.current[0]?.id;
      if (fallbackId) {
        nextTree = placeSessionInDock(nextTree, fallbackId).tree;
      }
    }
    setGitDiffTabs(remaining);
    setDockTree(nextTree);
    setFocusedLeafId(collectLeaves(nextTree)[0]?.id || '');
    setZoomedLeafId(null);
  }, []);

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

  const createAndShowSession = useCallback(
    async (
      req: CreateSessionRequest,
      opts?: { inNewPane?: boolean; targetLeafId?: string }
    ) => {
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
    [showSessionInDock]
  );

  const activeProfile = useMemo<ClaudeProfile>(() => {
    if (!settings) {
      return { id: 'default', name: 'Default', configDir: '', color: '#d49a6a', isDefault: true };
    }
    return (
      settings.profiles.find((p) => p.id === settings.activeProfileId) || settings.profiles[0]
    );
  }, [settings]);

  const handleLaunchNew = useCallback(
    async (opts: {
      tool: ToolKind;
      cwd: string;
      extraArgs?: string[];
      continueLatest?: boolean;
      profileId?: string;
      inNewPane?: boolean;
      targetLeafId?: string;
    }) => {
      await createAndShowSession(
        {
          tool: opts.tool,
          cwd: opts.cwd,
          profileId: opts.tool === 'claude' ? opts.profileId || activeProfile.id : undefined,
          extraArgs: opts.extraArgs,
          continueLatest: opts.continueLatest,
        },
        { inNewPane: opts.inNewPane, targetLeafId: opts.targetLeafId }
      );
    },
    [activeProfile.id, createAndShowSession]
  );

  const handleLaunchDual = useCallback(
    async (cwd: string) => {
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
    [activeProfile.id]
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
        const placed = placeSessionInDock(tree, created.id, {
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
    [activeProfile.id, selectedFolder]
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

  const handleReorderTabs = useCallback((draggedId: string, targetId: string) => {
    if (draggedId === targetId) return;
    setSessions((prev) => {
      const fromIdx = prev.findIndex((s) => s.id === draggedId);
      const toIdx = prev.findIndex((s) => s.id === targetId);
      if (fromIdx === -1 || toIdx === -1) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(fromIdx, 1);
      copy.splice(toIdx, 0, moved);
      return copy;
    });
  }, []);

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

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && key === 'k') {
        e.preventDefault();
        setPaletteMode('all');
        setPaletteOpen((v) => !v);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && key === 'p') {
        e.preventDefault();
        setPaletteMode('files');
        setPaletteOpen(true);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && key === 't') {
        e.preventDefault();
        setNewTabModalOpen(true);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && key === 'o') {
        e.preventDefault();
        handlePickAndOpenFile().catch(() => {});
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && key === 'b') {
        e.preventDefault();
        setBroadcastOpen((v) => {
          const next = !v;
          if (next) setTimeout(() => broadcastInputRef.current?.focus(), 20);
          return next;
        });
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && key === '\\') {
        e.preventDefault();
        setSidebarOpen((v) => !v);
        return;
      }
      if (e.ctrlKey && e.shiftKey && key === 'z') {
        e.preventDefault();
        toggleZoomFocusedPane();
        return;
      }
      // Ctrl+Shift+W -> Close preview tab OR hide focused terminal from dock (keeps process running safely!)
      if (e.ctrlKey && e.shiftKey && key === 'w' && focusedSessionIdRef.current) {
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
      if (e.altKey && !e.ctrlKey && !e.metaKey && key === 'w') {
        e.preventDefault();
        jumpToNextWaiting();
        return;
      }
      if (e.ctrlKey && key === 'tab' && openTabSessionsRef.current.length > 1) {
        e.preventDefault();
        const list = openTabSessionsRef.current;
        const curIdx = list.findIndex((s) => s.id === focusedSessionIdRef.current);
        const delta = e.shiftKey ? -1 : 1;
        const nextIdx = (curIdx + delta + list.length) % list.length;
        showSessionInDock(list[nextIdx].id);
        return;
      }
      if (e.ctrlKey && (e.key === '=' || e.key === '+' || e.key === '-' || e.key === '0')) {
        e.preventDefault();
        handleAdjustFontSize(e.key === '0' ? 'reset' : e.key === '-' ? -1 : 1);
        return;
      }
      if (e.ctrlKey && !e.shiftKey && /^[1-9]$/.test(e.key)) {
        const idx = Number(e.key) - 1;
        if (openTabSessionsRef.current[idx]) {
          e.preventDefault();
          showSessionInDock(openTabSessionsRef.current[idx].id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleAdjustFontSize,
    handleCloseGitDiffTab,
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

  const activeTheme = useMemo(
    () => getTerminalTheme(settings?.theme),
    [settings?.theme]
  );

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
    ]);
    let changed = false;
    for (const id of Array.from(closing)) {
      if (!present.has(id)) {
        closing.delete(id);
        changed = true;
      }
    }
    if (changed) setClosingTabIds(new Set(closing));
  }, [openTabSessions, previewTabs, gitDiffTabs]);

  // Keep the focused tab scrolled into view in the tab strip.
  useEffect(() => {
    if (!focusedSessionId) return;
    const host = tabsScrollRef.current;
    if (!host) return;
    const el = host.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(focusedSessionId)}"]`);
    if (!el) return;
    // Scroll only the tab strip itself (scrollIntoView could also nudge overflow:hidden ancestors).
    const hostRect = host.getBoundingClientRect();
    const tabRect = el.getBoundingClientRect();
    if (tabRect.left < hostRect.left) {
      host.scrollLeft -= hostRect.left - tabRect.left + 8;
    } else if (tabRect.right > hostRect.right) {
      host.scrollLeft += tabRect.right - hostRect.right + 8;
    }
  }, [focusedSessionId]);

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

  // Exactly one visible pane (single leaf, or a maximized one) -> its actions move into the tab bar.
  const zoomActiveInTree =
    zoomedLeafId !== null && leaves.some((l) => l.id === zoomedLeafId);
  const singleVisibleLeafId: string | null = zoomActiveInTree
    ? zoomedLeafId
    : leaves.length === 1
      ? leaves[0].id
      : null;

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

  const paneFontSize = settings?.fontSize || 13;
  const paneFontFamily =
    settings?.fontFamily || "'Cascadia Code', 'JetBrains Mono', Consolas, monospace";
  const paneThemeId = settings?.theme || 'obsidian';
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
    hidden: boolean,
    headerMode: 'full' | 'tabbar' = 'full'
  ) => (
    <TerminalPane
      key={session.id}
      session={session}
      leafId={leafId}
      hidden={hidden}
      headerMode={headerMode}
      focused={!hidden && leafId !== '' && leafId === activeLeaf?.id}
      canZoom={leaves.length > 1}
      isZoomed={leafId !== '' && zoomedLeafId === leafId}
      fontSize={paneFontSize}
      fontFamily={paneFontFamily}
      themeId={paneThemeId}
      smoothCursor={paneSmoothCursor}
      snippets={paneSnippets}
      profiles={paneProfiles}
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

  // Open terminal sessions that are not docked in any leaf: kept mounted (hidden) so xterm keeps
  // its full scrollback / TUI state instead of being torn down and re-hydrated.
  const backgroundSessionIds = useMemo(
    () => sessions.filter((s) => !visibleSessionSet.has(s.id)).map((s) => s.id),
    [sessions, visibleSessionSet]
  );

  const renderBackgroundSession = (sessionId: string) => {
    const session = sessionMap.get(sessionId);
    return session ? renderTerminalPane(session, '', true) : null;
  };

  const renderDockLeaf = (leaf: DockLeaf, hidden: boolean) => {
    const session = leaf.sessionId ? sessionMap.get(leaf.sessionId) : undefined;
    const previewTab =
      !session && leaf.sessionId ? previewTabMap.get(leaf.sessionId) : undefined;
    const gitDiffTab =
      !session && !previewTab && leaf.sessionId ? gitDiffTabMap.get(leaf.sessionId) : undefined;
    const isFocusedLeaf = !hidden && leaf.id === activeLeaf?.id;
    const headerMode: 'full' | 'tabbar' =
      !hidden && leaf.id === singleVisibleLeafId ? 'tabbar' : 'full';

    if (gitDiffTab) {
      return (
        <GitDiffPane
          key={gitDiffTab.id}
          tab={gitDiffTab}
          leafId={leaf.id}
          headerMode={headerMode}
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
                <span className="kbd">Ctrl</span>
                <span className="kbd">Shift</span>
                <span className="kbd">W</span>
                <span>closes the focused pane</span>
              </div>
            </div>
          )}
        </div>
      );
    }

    return renderTerminalPane(session, leaf.id, hidden, headerMode);
  };

  const tabMenuSession = tabMenu ? sessionMap.get(tabMenu.sessionId) : undefined;
  const tabMenuPreview = tabMenu ? previewTabMap.get(tabMenu.sessionId) : undefined;
  const tabMenuVisible = tabMenu ? visibleSessionSet.has(tabMenu.sessionId) : false;

  return (
    <div
      className={`app-shell ${isResizingSidebar ? 'resizing-col' : ''}`}
      data-theme-mode={activeTheme.ui.isLight ? 'light' : 'dark'}
      style={shellThemeVars}
    >
      {/* Ultra-Calm Minimal Titlebar (Ghostty / Warp style) */}
      <header className="titlebar">
        <div className="titlebar-left">
          <div className="brand-menu-wrap" ref={brandMenuRef}>
            <button
              className={`brand ${brandMenuOpen ? 'active' : ''}`}
              onClick={() => setBrandMenuOpen((v) => !v)}
              title="Vice Terminal Menu (New Terminal / New Window / Quit)"
            >
              <ViceLogo size={20} />
              <span>Vice Terminal</span>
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
                  <span className="ctx-kbd">Ctrl+Shift+T</span>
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
                    <ShellIcon size={13} className="tool-svg-shell" /> New PowerShell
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
                  <span className="ctx-kbd">Ctrl+Shift+O</span>
                </button>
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
                        <Power size={13} /> Quit Vice Terminal
                      </span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          <button
            className="icon-btn"
            title="Toggle Sidebar (Ctrl+\)"
            onClick={() => setSidebarOpen((v) => !v)}
          >
            {sidebarOpen ? <PanelLeftClose size={14} /> : <PanelLeftOpen size={14} />}
          </button>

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
              title="Jump to terminal waiting for approval (Alt+W)"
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
            title="Command Palette (Ctrl+K) · Quick File Open (Ctrl+Shift+P)"
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Search size={12} /> Search...
            </span>
            <span className="kbd">Ctrl+K</span>
          </button>
        </div>

        <div className="titlebar-right">
          {/* Quiet Remote Access Control */}
          {!isRemoteBrowser && (
            <button
              className={
                remoteStatus?.running || remoteStatus?.starting
                  ? `remote-access-btn ${remoteStatus.running ? 'live' : 'starting'}`
                  : 'icon-btn'
              }
              onClick={() => {
                refreshSettings().catch(() => {});
                refreshRemoteStatus().catch(() => {});
                setRemoteModalOpen(true);
              }}
              title={
                remoteStatus?.running
                  ? `Remote Access Live (${remoteStatus.devices.length} connected)`
                  : 'Remote Access (Phone / Cloudflare Tunnel)'
              }
            >
              {remoteStatus?.running || remoteStatus?.starting ? (
                <>
                  <span
                    className={`remote-btn-dot ${remoteStatus.running ? 'live' : 'starting'}`}
                  />
                  <Smartphone size={13} />
                  <span>
                    {remoteStatus.running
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
                    ? `Update available (${updateInfo.latestShortSha}) — Click to update`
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
                  <div className="dropdown-header">Vice Updater (GitHub)</div>
                  <div className="update-popover-body">
                    {updateChecking && !updateInfo ? (
                      <div className="update-row-muted">
                        <Loader2 size={13} className="spin" /> Checking GitHub for latest commit...
                      </div>
                    ) : updateInfo && !updateInfo.ok ? (
                      <div className="update-error-msg">
                        Could not check updates: {updateInfo.error}
                      </div>
                    ) : updateInfo ? (
                      <>
                        <div className="update-sha-grid">
                          <span className="update-sha-label">Installed</span>
                          <code className="update-sha-val">{updateInfo.currentShortSha}</code>
                          <span className="update-sha-label">Latest</span>
                          <code className="update-sha-val">{updateInfo.latestShortSha}</code>
                        </div>

                        {updateInfo.latestMessage && (
                          <div className="update-commit-msg" title={updateInfo.latestMessage}>
                            {updateInfo.latestMessage}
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
                                <Loader2 size={12} className="spin" /> Launching Updater...
                              </>
                            ) : (
                              <>
                                <Download size={12} /> Update Now ({updateInfo.latestShortSha})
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
                      {updateInfo?.ok && !updateInfo.updateAvailable && (
                        <button
                          className="btn sm"
                          disabled={updateApplying}
                          onClick={handleApplyUpdate}
                          title="Force reinstall latest build from GitHub"
                        >
                          Reinstall
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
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
                  Themes ({Object.keys(TERMINAL_THEMES).length}) · Live Apply
                </div>
                <div className="theme-popover-scroll">
                  {(
                    [
                      ['modern', 'Modern Minimal'],
                      ['dark', 'Rich Dark'],
                      ['light', 'Clean Light'],
                    ] as const
                  ).map(([catKey, catLabel]) => {
                    const list = Object.values(TERMINAL_THEMES).filter((t) => t.category === catKey);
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
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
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
        </div>
      </header>

      {/* Main Content */}
      <div className="workspace-body">
        {sidebarOpen && (
          <>
            <Sidebar
              width={sidebarWidth}
              folders={folders}
              selectedFolder={selectedFolder}
              selectedFolderGit={selectedFolderGit}
              historyItems={historyItems}
              sessions={sessions}
              visibleSessionIds={visibleSessionSet}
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
            />
            <div
              className="sidebar-resizer"
              onMouseDown={(e) => {
                e.preventDefault();
                setIsResizingSidebar(true);
              }}
              title="Drag to resize sidebar"
            />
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

          {/* Open Session & File Preview Tabs Bar (drop OS files here to preview inside a tab!) */}
          <div
            className="tabs-bar"
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes('Files')) {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
              }
            }}
            onDrop={(e) => {
              if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                e.preventDefault();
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
              className="tabs-scroll"
              ref={tabsScrollRef}
              onWheel={(e) => {
                if (!e.ctrlKey && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                  e.currentTarget.scrollLeft += e.deltaY;
                }
              }}
            >
              {openTabSessions.map((sess, idx) => {
                const isVisible = visibleSessionSet.has(sess.id);
                const isFocused = focusedSessionId === sess.id;
                const isRenaming = renamingSessionId === sess.id;
                const isClosing = closingTabIds.has(sess.id);
                const statusText = STATUS_LABEL[sess.status] || sess.status;
                const accountText =
                  sess.tool === 'claude' && sess.profileName ? ` (${sess.profileName})` : '';

                return (
                  <div
                    key={sess.id}
                    data-tab-id={sess.id}
                    draggable={!isRenaming && !isClosing}
                    onDragStart={(e) => {
                      e.dataTransfer.setData('application/x-termdesk-session', sess.id);
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragOver={(e) => {
                      if (e.dataTransfer.types.includes('application/x-termdesk-session')) {
                        e.preventDefault();
                        setDragOverTabId(sess.id);
                      }
                    }}
                    onDragLeave={() => {
                      if (dragOverTabId === sess.id) setDragOverTabId(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragOverTabId(null);
                      const draggedId = e.dataTransfer.getData('application/x-termdesk-session');
                      if (draggedId && draggedId !== sess.id) {
                        handleReorderTabs(draggedId, sess.id);
                      }
                    }}
                    onMouseDown={(e) => {
                      if (e.button === 1) e.preventDefault();
                    }}
                    onAuxClick={(e) => {
                      if (e.button === 1) {
                        e.preventDefault();
                        e.stopPropagation();
                        animateTabClose(sess.id, () => handleTabDismiss(sess));
                      }
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      const x = Math.min(e.clientX, window.innerWidth - 230);
                      const y = Math.min(e.clientY, window.innerHeight - 210);
                      setTabMenu({ sessionId: sess.id, x: Math.max(8, x), y: Math.max(8, y) });
                    }}
                    className={`session-tab tool-${sess.tool} st-${sess.status} ${
                      isFocused ? 'focused' : isVisible ? 'visible' : 'background'
                    } ${dragOverTabId === sess.id ? 'drag-over' : ''} ${isClosing ? 'is-closing' : ''}`}
                    onClick={() => showSessionInDock(sess.id)}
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
                      `Ctrl+${idx + 1} · Double-click to rename · Drag onto a pane edge to split`,
                      'Middle-click / ×: close (active sessions keep running in Sidebar → Active)',
                    ].join('\n')}
                  >
                    <span className={`tab-tool-badge st-${sess.status}`} aria-label={statusText}>
                      <ToolLogo tool={sess.tool} size={13} />
                      <span className="tab-status-dot" />
                    </span>
                    {sess.tool === 'claude' && sess.profileColor && (
                      <span
                        className="color-dot tab-profile-dot"
                        style={{ background: sess.profileColor }}
                        title={`Account: ${sess.profileName}`}
                      />
                    )}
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
                      <span className="session-tab-title">{sess.title}</span>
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
              })}

              {previewTabs.map((ptab) => {
                const isVisible = visibleSessionSet.has(ptab.id);
                const isFocused = focusedSessionId === ptab.id;
                const isClosing = closingTabIds.has(ptab.id);

                return (
                  <div
                    key={ptab.id}
                    data-tab-id={ptab.id}
                    draggable={!isClosing}
                    onDragStart={(e) => {
                      e.dataTransfer.setData('application/x-termdesk-session', ptab.id);
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    onMouseDown={(e) => {
                      if (e.button === 1) e.preventDefault();
                    }}
                    onAuxClick={(e) => {
                      if (e.button === 1) {
                        e.preventDefault();
                        e.stopPropagation();
                        animateTabClose(ptab.id, () => handleClosePreviewTab(ptab.id));
                      }
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      const x = Math.min(e.clientX, window.innerWidth - 230);
                      const y = Math.min(e.clientY, window.innerHeight - 210);
                      setTabMenu({ sessionId: ptab.id, x: Math.max(8, x), y: Math.max(8, y) });
                    }}
                    className={`session-tab preview-tab ${
                      isFocused ? 'focused' : isVisible ? 'visible' : 'background'
                    } ${isClosing ? 'is-closing' : ''}`}
                    onClick={() => showSessionInDock(ptab.id)}
                    title={`${ptab.path}\nFile preview · Middle-click / ×: close · Drag onto a pane edge to split`}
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
              })}

              {gitDiffTabs.map((gtab) => {
                const isVisible = visibleSessionSet.has(gtab.id);
                const isFocused = focusedSessionId === gtab.id;
                const isClosing = closingTabIds.has(gtab.id);
                return (
                  <div
                    key={gtab.id}
                    data-tab-id={gtab.id}
                    draggable={!isClosing}
                    onDragStart={(e) => {
                      e.dataTransfer.setData('application/x-termdesk-session', gtab.id);
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    onMouseDown={(e) => {
                      if (e.button === 1) e.preventDefault();
                    }}
                    onAuxClick={(e) => {
                      if (e.button === 1) {
                        e.preventDefault();
                        e.stopPropagation();
                        animateTabClose(gtab.id, () => handleCloseGitDiffTab(gtab.id));
                      }
                    }}
                    className={`session-tab preview-tab ${
                      isFocused ? 'focused' : isVisible ? 'visible' : 'background'
                    } ${isClosing ? 'is-closing' : ''}`}
                    onClick={() => showSessionInDock(gtab.id)}
                    title={`${gtab.cwd}\nGit diff & commit review`}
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
              })}
            </div>

            <button
              className="new-tab-icon-btn"
              title="New Tab (Ctrl+Shift+T)"
              onClick={() => setNewTabModalOpen(true)}
            >
              <Plus size={15} />
            </button>

            <div className="tabs-bar-spacer" />

            {zoomedLeafId !== null && (
              <button
                className="zoom-indicator-pill"
                onClick={() => setZoomedLeafId(null)}
                title="Restore split layout (Ctrl+Shift+Z)"
              >
                <Maximize2 size={11} />
                <span className="zoom-pill-label">Maximized · Restore</span>
              </button>
            )}

            {/* The single visible pane portals its header actions here (headerMode="tabbar"). */}
            <div id="vice-tabbar-actions" className="tabbar-actions-slot" />
          </div>

          {/* Recursive Drag-and-Drop Docking Workspace */}
          <div className="dock-workspace">
            <DockLayout
              node={dockTree}
              zoomedLeafId={zoomedLeafId}
              renderLeaf={renderDockLeaf}
              backgroundIds={backgroundSessionIds}
              renderBackground={renderBackgroundSession}
              onResizeSplit={(splitId, nextSizes) =>
                setDockTree((prev) => updateSplitSizes(prev, splitId, nextSizes))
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
                    title="Close (Ctrl+Shift+B)"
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
                  title="Open sessions not shown in any pane — manage them in Sidebar → Active"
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
                title="Broadcast a prompt to several sessions (Ctrl+Shift+B)"
              >
                <Radio size={11} />
                <span className="sb-p3">Broadcast</span>
              </button>
              <button
                className="status-chip sb-account sb-p1"
                onClick={() => {
                  refreshSettings().catch(() => {});
                  setAccountsModalOpen(true);
                }}
                title={`Active Claude account: ${activeProfile.name}\nClick to manage accounts`}
              >
                <span className="color-dot" style={{ width: 6, height: 6, background: activeProfile.color }} />
                <span className="sb-ellipsis sb-p2">{activeProfile.name}</span>
              </button>
              <div className="status-font-control" role="group" aria-label="Terminal font size">
                <button
                  className="status-chip"
                  title="Decrease font size (Ctrl+- / Ctrl+Scroll)"
                  onClick={() => handleAdjustFontSize(-1)}
                >
                  A−
                </button>
                <button
                  className="status-chip sb-font-size"
                  title="Font & theme settings (Ctrl+0 resets size)"
                  onClick={() => setSettingsModalOpen(true)}
                >
                  {settings?.fontSize || 13}
                </button>
                <button
                  className="status-chip"
                  title="Increase font size (Ctrl++ / Ctrl+Scroll)"
                  onClick={() => handleAdjustFontSize(1)}
                >
                  A+
                </button>
              </div>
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
              const target = activeLeaf?.id;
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
              const target = activeLeaf?.id;
              if (target) handleDockDrop(tabMenuSession.id, target, 'bottom');
              else showSessionInDock(tabMenuSession.id, { inNewPane: true });
              setTabMenu(null);
            }}
          >
            <span className="ctx-item-left">
              <Rows2 size={13} /> Split Down
            </span>
          </button>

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

          {tabMenuVisible && (
            <button
              className="ctx-item"
              onClick={() => {
                handleHideSessionFromDock(tabMenuSession.id);
                setTabMenu(null);
              }}
            >
              <span className="ctx-item-left">
                <EyeOff size={13} /> Hide to Background
              </span>
            </button>
          )}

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
              const target = activeLeaf?.id;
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
              const target = activeLeaf?.id;
              if (target) handleDockDrop(tabMenuPreview.id, target, 'bottom');
              else showSessionInDock(tabMenuPreview.id, { inNewPane: true });
              setTabMenu(null);
            }}
          >
            <span className="ctx-item-left">
              <Rows2 size={13} /> Split Down
            </span>
          </button>

          <div className="dropdown-sep" />

          <button
            className="ctx-item"
            onClick={() => {
              window.termdesk.openLocalPath(tabMenuPreview.path, true).catch(() => {});
              setTabMenu(null);
            }}
          >
            <span className="ctx-item-left">
              <FolderOpen size={13} /> Reveal in Explorer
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

      {settingsModalOpen && settings && (
        <SettingsModal
          settings={settings}
          tools={tools}
          onClose={() => setSettingsModalOpen(false)}
          onApplyThemeLive={handleApplyTheme}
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
          onRefreshHistory={refreshHistory}
          onSelectTheme={handleApplyTheme}
          onInjectSnippet={(snip) => {
            const targetId = focusedSessionIdRef.current;
            if (!targetId) return;
            const text = snip.content;
            const body = text.includes('\n') ? `\x1b[200~${text}\x1b[201~` : text;
            window.termdesk.writeSession(targetId, body);
          }}
        />
      )}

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
              <div style={{ flex: 1 }}>
                <div className="toast-title">{t.title}</div>
                <div className="toast-body">{t.body}</div>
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
