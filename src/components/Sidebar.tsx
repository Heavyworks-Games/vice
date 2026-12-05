import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Blocks,
  PanelLeftClose,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronsUpDown,
  Columns2,
  FileSearch,
  FolderOpen,
  FolderPlus,
  GitBranch,
  GitFork,
  Globe,
  History,
  KeyRound,
  Layers,
  ListFilter,
  Loader2,
  MessageSquarePlus,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  RefreshCw,
  RotateCcw,
  Search,
  SearchX,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ClaudeProfile,
  FullTextSearchHit,
  GitFolderStatus,
  HistoryItem,
  InstalledModule,
  SessionStatus,
  TerminalSession,
  ToolKind,
  TrashedChatEntry,
  WorkspaceFolder,
} from '../shared/types';
import { AgyIcon, ClaudeIcon, CodexIcon, ShellIcon, ToolLogo } from './ToolIcons';
import './sidebar.css';
import { resolveChatTitle as resolveTitle, sessionDisplayTitle } from '../shared/chatTitle';
import { ModuleIcon } from './ModulePane';

interface SidebarProps {
  width: number;
  folders: WorkspaceFolder[];
  selectedFolder: string | null;
  selectedFolderGit: GitFolderStatus | null;
  historyItems: HistoryItem[];
  sessions: TerminalSession[];
  /** Sessions shown right now (the active tab of some pane group). */
  visibleSessionIds: Set<string>;
  /** Sessions whose tab was closed while they kept running (in no pane group). */
  closedSessionIds?: Set<string>;
  /** The terminal tab the user is on (highlighted in the Active list). */
  focusedSessionId?: string | null;
  /** `tool:chatId` of the chat that tab shows (highlighted in History when it is listed). */
  currentChatKey?: string | null;
  profiles: ClaudeProfile[];
  activeProfile: ClaudeProfile;
  chatAliases: Record<string, string>;
  pinnedChats: string[];
  trashedChats: TrashedChatEntry[];
  isScanning: boolean;
  onSelectFolder: (folderPath: string | null) => void;
  onAddFolder: () => void;
  onTogglePin: (folderPath: string, currentlyPinned: boolean) => void;
  onOpenExplorer: (folderPath: string) => void;
  onOpenGitDiffTab: (cwd: string) => void;
  onRefreshHistory: () => void;
  onLaunchNew: (opts: {
    tool: ToolKind;
    cwd: string;
    extraArgs?: string[];
    continueLatest?: boolean;
    profileId?: string;
    inNewPane?: boolean;
  }) => void;
  onLaunchDual: (cwd: string) => void;
  onResumeHistory: (
    item: HistoryItem,
    opts?: { fork?: boolean; inNewPane?: boolean; profileId?: string }
  ) => void;
  onSetChatAlias: (item: HistoryItem, alias: string) => void;
  onTogglePinChat: (item: HistoryItem) => void;
  onTrashChat: (item: HistoryItem) => void;
  onRestoreChat: (entry: TrashedChatEntry) => void;
  onPermanentDeleteChat: (entry: TrashedChatEntry) => void;
  onEmptyTrash: () => void;
  onFocusSession: (sessionId: string) => void;
  onTerminateSession: (sessionId: string) => void;
  onTerminateIdleSessions: () => void;
  /** Enabled modules that have a tab UI (New -> Modules). */
  modules?: InstalledModule[];
  /** `cwd`: the folder the New menu launches in (the module gets vice.on('launch', { cwd })). */
  onOpenModule?: (moduleId: string, opts?: { inNewPane?: boolean; cwd?: string }) => void;
  onOpenModuleLibrary?: () => void;
  /** Collapse the sidebar to its thin rail (the button sits at the header's right). */
  onCollapse?: () => void;
  /** Selected folder no longer exists: switch to `to` (moving the pin when the old one was pinned). */
  onRelocateFolder?: (fromPath: string, to: WorkspaceFolder) => void;
}

type SidebarView = 'history' | 'sessions' | 'trash' | 'folders' | 'modules';
type ToolFilter = 'all' | 'claude' | 'agy' | 'codex';
type RecencyBucket = 'pinned' | 'today' | 'yesterday' | 'week' | 'earlier';

const PRIMARY_TOOL_KEY = 'vice.sidebar.primaryTool';
const HISTORY_PAGE = 150;
const SKELETON_WIDTHS = [78, 62, 86, 54, 70, 82, 58];

const TOOL_META: Record<
  ToolKind,
  { label: string; Icon: React.FC<{ size?: number; className?: string }>; cls: string; color: string }
> = {
  claude: { label: 'Claude', Icon: ClaudeIcon, cls: 'tool-svg-claude', color: 'var(--accent-claude)' },
  agy: { label: 'AGY', Icon: AgyIcon, cls: 'tool-svg-agy', color: 'var(--accent-agy)' },
  codex: { label: 'Codex', Icon: CodexIcon, cls: 'tool-svg-codex', color: 'var(--accent-codex)' },
  shell: { label: 'Shell', Icon: ShellIcon, cls: 'tool-svg-shell', color: 'var(--accent-shell)' },
};
const LAUNCH_TOOLS: ToolKind[] = ['claude', 'agy', 'codex', 'shell'];

const BUCKET_LABEL: Record<RecencyBucket, string> = {
  pinned: 'Pinned',
  today: 'Today',
  yesterday: 'Yesterday',
  week: 'This week',
  earlier: 'Earlier',
};

const SESSION_STATUS_LABEL: Record<SessionStatus, string> = {
  starting: 'Starting',
  running: 'Working',
  waiting: 'Needs input',
  idle: 'Idle',
  exited: 'Exited',
};

/** Active list groups, in order (like the Chats list's Today / Yesterday heads). */
const ACTIVE_GROUPS: Array<{ key: string; label: string; statuses: SessionStatus[] }> = [
  { key: 'waiting', label: 'Needs input', statuses: ['waiting'] },
  { key: 'working', label: 'Working', statuses: ['running', 'starting'] },
  { key: 'idle', label: 'Idle', statuses: ['idle'] },
  { key: 'exited', label: 'Exited', statuses: ['exited'] },
];

function readPrimaryTool(): ToolKind {
  try {
    const v = window.localStorage.getItem(PRIMARY_TOOL_KEY);
    if (v === 'claude' || v === 'agy' || v === 'codex' || v === 'shell') return v;
  } catch {
    /* storage unavailable */
  }
  return 'claude';
}

function writePrimaryTool(tool: ToolKind) {
  try {
    window.localStorage.setItem(PRIMARY_TOOL_KEY, tool);
  } catch {
    /* storage unavailable */
  }
}

function parseShellArgs(input: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (ch === '\\' && quote === '"' && i + 1 < input.length && input[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        args.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current) args.push(current);
  return args;
}

function formatRelativeTime(ts: number, now: number): string {
  if (!ts) return '';
  const diffSec = Math.max(0, Math.floor((now - ts) / 1000));
  if (diffSec < 60) return 'now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d`;
  const months = Math.floor(days / 30);
  return `${months}mo`;
}

function formatDaysLeft(expiresAt: number, now: number): string {
  const diffMs = expiresAt - now;
  if (diffMs <= 0) return 'expiring';
  const days = Math.ceil(diffMs / 86_400_000);
  if (days <= 1) return '<1d left';
  return `${days}d left`;
}

function formatParentPath(fullPath: string): string {
  if (!fullPath) return '';
  const parts = fullPath.replace(/[\\/]+$/, '').split(/[\\/]/);
  if (parts.length <= 2) return fullPath;
  return parts.slice(Math.max(0, parts.length - 3), parts.length - 1).join(' / ');
}

function baseName(p: string): string {
  if (!p) return '';
  const parts = p.replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

function parentPath(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, '');
  const idx = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  return idx > 0 ? trimmed.slice(0, idx) : trimmed;
}

/**
 * A missing (moved / deleted) folder's likely new home: an existing folder with the same name
 * (case-insensitive), preferring the most recently active one. null when there is none.
 */
export function findRelocationCandidate(
  missing: Pick<WorkspaceFolder, 'path'>,
  folders: WorkspaceFolder[]
): WorkspaceFolder | null {
  const name = baseName(missing.path).toLowerCase();
  if (!name) return null;
  const self = missing.path.replace(/[\\/]+$/, '').toLowerCase();
  let best: WorkspaceFolder | null = null;
  for (const f of folders) {
    if (f.missing) continue;
    if (f.path.replace(/[\\/]+$/, '').toLowerCase() === self) continue;
    if (baseName(f.path).toLowerCase() !== name) continue;
    if (!best || (f.lastActivityAt || 0) > (best.lastActivityAt || 0)) best = f;
  }
  return best;
}

function recencyBucket(ts: number, now: number): RecencyBucket {
  const d = new Date(now);
  const startToday = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  if (ts >= startToday) return 'today';
  if (ts >= startToday - 86_400_000) return 'yesterday';
  if (ts >= startToday - 6 * 86_400_000) return 'week';
  return 'earlier';
}

/** "Food Cart Simulator" -> "FC", "zort" -> "Z" (letters/digits only). */
function folderMonogram(name: string): string {
  const words = name
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return '?';
  const a = words[0][0];
  const b = words.length > 1 ? words[1][0] : '';
  return (a + b).toLocaleUpperCase();
}

/** Well-separated hues (red, orange, amber, lime, green, teal, cyan, blue, indigo, violet, pink, rose). */
const MONO_HUES = [2, 24, 40, 88, 140, 168, 190, 212, 236, 268, 300, 330];

/** Stable per-project hue, so a project keeps its color everywhere. */
function folderHue(folderPath: string): number {
  let h = 2166136261;
  for (const ch of folderPath.toLowerCase()) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return MONO_HUES[h % MONO_HUES.length];
}

function monoStyle(folderPath: string): React.CSSProperties {
  return { '--sb-hue': folderHue(folderPath) } as React.CSSProperties;
}

function toolColor(tool: ToolKind): string {
  return TOOL_META[tool]?.color || 'var(--text-muted)';
}

const EmptyState: React.FC<{
  icon: React.ReactNode;
  title: string;
  hint?: React.ReactNode;
  children?: React.ReactNode;
}> = ({ icon, title, hint, children }) => (
  <div className="sidebar-empty-state sb-empty">
    <span className="sb-empty-icon">{icon}</span>
    <div className="sb-empty-title">{title}</div>
    {hint && <div className="sb-empty-hint">{hint}</div>}
    {children && <div className="sb-empty-actions">{children}</div>}
  </div>
);

export const Sidebar: React.FC<SidebarProps> = ({
  width,
  folders,
  selectedFolder,
  selectedFolderGit,
  historyItems,
  sessions,
  visibleSessionIds,
  closedSessionIds,
  focusedSessionId = null,
  currentChatKey = null,
  profiles,
  activeProfile,
  chatAliases,
  pinnedChats,
  trashedChats,
  isScanning,
  onSelectFolder,
  onAddFolder,
  onTogglePin,
  onOpenExplorer,
  onOpenGitDiffTab,
  onRefreshHistory,
  onLaunchNew,
  onLaunchDual,
  onResumeHistory,
  onSetChatAlias,
  onTogglePinChat,
  onTrashChat,
  onRestoreChat,
  onPermanentDeleteChat,
  onEmptyTrash,
  onFocusSession,
  onTerminateSession,
  onTerminateIdleSessions,
  modules,
  onOpenModule,
  onOpenModuleLibrary,
  onCollapse,
  onRelocateFolder,
}) => {
  const [activeView, setActiveView] = useState<SidebarView>('history');
  const [folderQuery, setFolderQuery] = useState('');
  const [historyQuery, setHistoryQuery] = useState('');
  const [fullTextMode, setFullTextMode] = useState(false);
  const [fullTextHits, setFullTextHits] = useState<FullTextSearchHit[]>([]);
  const [fullTextSearching, setFullTextSearching] = useState(false);
  const [renamingKey, setRenamingKey] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [historyLimit, setHistoryLimit] = useState(HISTORY_PAGE);

  // 2-click inline confirmations for permanent deletion
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [confirmEmptyTrash, setConfirmEmptyTrash] = useState(false);

  const [toolFilter, setToolFilter] = useState<ToolFilter>('all');
  const [showAllFoldersHistory, setShowAllFoldersHistory] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const [primaryTool, setPrimaryTool] = useState<ToolKind>(readPrimaryTool);
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const newMenuRef = useRef<HTMLDivElement | null>(null);
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const filterMenuRef = useRef<HTMLDivElement | null>(null);
  const [historyAcctMenu, setHistoryAcctMenu] = useState<{
    item: HistoryItem;
    x: number;
    y: number;
  } | null>(null);
  const historyAcctMenuRef = useRef<HTMLDivElement | null>(null);
  /** Per-chat actions ("..." button or right-click on a history row). */
  const [historyRowMenu, setHistoryRowMenu] = useState<{
    item: HistoryItem;
    shownTitle: string;
    x: number;
    y: number;
  } | null>(null);
  const historyRowMenuRef = useRef<HTMLDivElement | null>(null);
  const shellRef = useRef<HTMLElement | null>(null);

  // Switching to a tab brings its chat (or its Active row) into view once; the user's own
  // scrolling is left alone until the focused chat changes again.
  useEffect(() => {
    if (!currentChatKey && !focusedSessionId) return;
    const raf = requestAnimationFrame(() => {
      const row = shellRef.current?.querySelector<HTMLElement>('.hist-row.current, .sb-sess-row.current');
      row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
    return () => cancelAnimationFrame(raf);
  }, [currentChatKey, focusedSessionId]);

  const [flagsOpen, setFlagsOpen] = useState(false);
  const [claudePermMode, setClaudePermMode] = useState('');
  const [claudeEffort, setClaudeEffort] = useState('');
  const [agyMode, setAgyMode] = useState('');
  const [codexMode, setCodexMode] = useState('');
  const [customArgs, setCustomArgs] = useState('');

  // Skeletons cover the gap before/while the first history scan lands
  const [bootPending, setBootPending] = useState(true);
  const prevScanningRef = useRef(isScanning);

  useEffect(() => {
    const t = setInterval(() => setNowTick(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (prevScanningRef.current && !isScanning) setBootPending(false);
    prevScanningRef.current = isScanning;
  }, [isScanning]);

  useEffect(() => {
    if (!bootPending) return;
    if (historyItems.length > 0) {
      setBootPending(false);
      return;
    }
    const t = window.setTimeout(() => setBootPending(false), 2500);
    return () => window.clearTimeout(t);
  }, [bootPending, historyItems.length]);

  useEffect(() => {
    if (!newMenuOpen && !filterMenuOpen && !historyAcctMenu && !historyRowMenu) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (newMenuRef.current && !newMenuRef.current.contains(target)) setNewMenuOpen(false);
      if (filterMenuRef.current && !filterMenuRef.current.contains(target)) setFilterMenuOpen(false);
      if (historyAcctMenuRef.current && !historyAcctMenuRef.current.contains(target)) {
        setHistoryAcctMenu(null);
      }
      if (historyRowMenuRef.current && !historyRowMenuRef.current.contains(target)) {
        setHistoryRowMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setNewMenuOpen(false);
        setFilterMenuOpen(false);
        setHistoryAcctMenu(null);
        setHistoryRowMenu(null);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [newMenuOpen, filterMenuOpen, historyAcctMenu, historyRowMenu]);

  const showingAllFolders = selectedFolder === null || showAllFoldersHistory;

  useEffect(() => {
    setHistoryLimit(HISTORY_PAGE);
  }, [historyQuery, toolFilter, selectedFolder, showAllFoldersHistory]);

  useEffect(() => {
    if (!fullTextMode || historyQuery.trim().length < 2) {
      setFullTextHits([]);
      setFullTextSearching(false);
      return;
    }
    let alive = true;
    setFullTextSearching(true);
    const timer = window.setTimeout(() => {
      window.termdesk
        .searchHistoryFullText(historyQuery.trim(), showingAllFolders ? null : selectedFolder)
        .then((hits) => {
          if (alive) setFullTextHits(hits);
        })
        .catch(() => {
          if (alive) setFullTextHits([]);
        })
        .finally(() => {
          if (alive) setFullTextSearching(false);
        });
    }, 220);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [fullTextMode, historyQuery, showingAllFolders, selectedFolder]);

  const openHistoryAccountPicker = (item: HistoryItem, clientX: number, clientY: number) => {
    const x = Math.max(8, Math.min(clientX, window.innerWidth - 250));
    const y = Math.max(46, Math.min(clientY, window.innerHeight - 260));
    setHistoryAcctMenu({ item, x, y });
  };

  const openHistoryRowMenu = (item: HistoryItem, shownTitle: string, clientX: number, clientY: number) => {
    const x = Math.max(8, Math.min(clientX, window.innerWidth - 230));
    const y = Math.max(46, Math.min(clientY, window.innerHeight - 250));
    setHistoryAcctMenu(null);
    setHistoryRowMenu({ item, shownTitle, x, y });
  };

  const pinnedChatSet = useMemo(() => new Set(pinnedChats), [pinnedChats]);

  const filteredFolders = useMemo(() => {
    const q = folderQuery.trim().toLowerCase();
    if (!q) return folders;
    return folders.filter(
      (f) => f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q)
    );
  }, [folders, folderQuery]);

  const activeSessionsByFolder = useMemo(() => {
    const map = new Map<string, TerminalSession[]>();
    for (const s of sessions) {
      const key = s.cwd.toLowerCase();
      const arr = map.get(key) || [];
      arr.push(s);
      map.set(key, arr);
    }
    return map;
  }, [sessions]);

  const selectedFolderObj = useMemo(
    () => folders.find((f) => f.path.toLowerCase() === selectedFolder?.toLowerCase()) || null,
    [folders, selectedFolder]
  );

  const selectedMissing = Boolean(selectedFolder && selectedFolderObj?.missing);
  const relocation = useMemo(
    () => (selectedMissing && selectedFolder ? findRelocationCandidate({ path: selectedFolder }, folders) : null),
    [selectedMissing, selectedFolder, folders]
  );

  const getAlias = (item: { tool: string; id: string }) => chatAliases[`${item.tool}:${item.id}`] || '';

  // Items in the current folder scope, before tool/text filters (drives filter-menu counts)
  const scopedHistory = useMemo(() => {
    if (showingAllFolders || !selectedFolder) return historyItems;
    const sel = selectedFolder.toLowerCase();
    return historyItems.filter((item) => item.cwd.toLowerCase() === sel);
  }, [historyItems, showingAllFolders, selectedFolder]);

  const filteredHistory = useMemo(() => {
    const q = historyQuery.trim().toLowerCase();
    const list = scopedHistory.filter((item) => {
      if (toolFilter !== 'all' && item.tool !== toolFilter) return false;
      if (q) {
        const alias = chatAliases[`${item.tool}:${item.id}`] || '';
        const hay = `${alias} ${item.title} ${item.preview || ''} ${item.cwd} ${item.profileName || ''} ${item.gitBranch || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    // Pinned chats always stay cleanly at the top, preserving recency order inside each group
    return list.sort((a, b) => {
      const aPin = pinnedChatSet.has(`${a.tool}:${a.id}`);
      const bPin = pinnedChatSet.has(`${b.tool}:${b.id}`);
      if (aPin !== bPin) return aPin ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    });
  }, [scopedHistory, chatAliases, pinnedChatSet, toolFilter, historyQuery]);

  const groupedHistory = useMemo(() => {
    const groups: { key: RecencyBucket; items: HistoryItem[] }[] = [];
    for (const item of filteredHistory.slice(0, historyLimit)) {
      const key: RecencyBucket = pinnedChatSet.has(`${item.tool}:${item.id}`)
        ? 'pinned'
        : recencyBucket(item.updatedAt, nowTick);
      const last = groups[groups.length - 1];
      if (last && last.key === key) last.items.push(item);
      else groups.push({ key, items: [item] });
    }
    return groups;
  }, [filteredHistory, historyLimit, pinnedChatSet, nowTick]);

  const startRenameChat = (item: HistoryItem, shownTitle: string) => {
    const key = `${item.tool}:${item.id}`;
    setRenamingKey(key);
    setRenameDraft(chatAliases[key] || shownTitle);
  };

  const commitRenameChat = (item: HistoryItem, shownTitle: string) => {
    const clean = renameDraft.trim();
    const hadAlias = Boolean(getAlias(item));
    const unchangedDerived = !hadAlias && clean === shownTitle;
    onSetChatAlias(item, clean === item.title || unchangedDerived ? '' : clean);
    setRenamingKey(null);
  };

  const filteredFullTextHits = useMemo(() => {
    if (toolFilter === 'all') return fullTextHits;
    return fullTextHits.filter((h) => h.item.tool === toolFilter);
  }, [fullTextHits, toolFilter]);

  const totalCounts = useMemo(() => {
    let claude = 0;
    let agy = 0;
    let codex = 0;
    for (const item of historyItems) {
      if (item.tool === 'claude') claude++;
      else if (item.tool === 'agy') agy++;
      else codex++;
    }
    return { claude, agy, codex };
  }, [historyItems]);

  const scopedCounts = useMemo(() => {
    const c = { all: scopedHistory.length, claude: 0, agy: 0, codex: 0 };
    for (const item of scopedHistory) c[item.tool]++;
    return c;
  }, [scopedHistory]);

  const buildExtraArgs = (tool: ToolKind): string[] => {
    const args: string[] = [];
    if (tool === 'claude') {
      if (claudePermMode) args.push('--permission-mode', claudePermMode);
      if (claudeEffort) args.push('--effort', claudeEffort);
    } else if (tool === 'agy') {
      if (agyMode) args.push('--mode', agyMode);
    } else if (tool === 'codex') {
      if (codexMode === 'full-auto') args.push('--full-auto');
      else if (codexMode) args.push('--ask-for-approval', codexMode);
    }
    if (customArgs.trim()) {
      args.push(...parseShellArgs(customArgs.trim()));
    }
    return args;
  };

  const flagSummary = (tool: ToolKind): string => {
    if (tool === 'shell') return '';
    return buildExtraArgs(tool).join(' ');
  };

  const activeFlagCount = [claudePermMode, claudeEffort, agyMode, codexMode, customArgs.trim()].filter(
    Boolean
  ).length;

  const resetFlags = () => {
    setClaudePermMode('');
    setClaudeEffort('');
    setAgyMode('');
    setCodexMode('');
    setCustomArgs('');
  };

  const gitDirtyCount =
    (selectedFolderGit?.staged || 0) +
    (selectedFolderGit?.modified || 0) +
    (selectedFolderGit?.untracked || 0);

  const waitingCount = sessions.filter((s) => s.status === 'waiting').length;
  const launchCwd = selectedFolder || '';
  const folderLabel = selectedFolder ? selectedFolderObj?.name || baseName(selectedFolder) : 'Any folder';
  const showAnyInFolderList =
    !folderQuery.trim() || 'any all folders'.includes(folderQuery.trim().toLowerCase());
  const isDeepSearchActive = fullTextMode && historyQuery.trim().length >= 2;
  const scopeWidened = Boolean(selectedFolder) && showAllFoldersHistory;
  const filterActive = toolFilter !== 'all' || scopeWidened;
  const showSkeleton =
    activeView === 'history' &&
    !isDeepSearchActive &&
    historyItems.length === 0 &&
    (isScanning || bootPending);

  const launchTool = (
    tool: ToolKind,
    opts: { profileId?: string; inNewPane?: boolean; continueLatest?: boolean } = {}
  ) => {
    setNewMenuOpen(false);
    setPrimaryTool(tool);
    writePrimaryTool(tool);
    onLaunchNew({
      tool,
      cwd: launchCwd,
      extraArgs: tool === 'shell' ? undefined : buildExtraArgs(tool),
      ...opts,
    });
  };

  const primaryMeta = TOOL_META[primaryTool];
  const PrimaryIcon = primaryMeta.Icon;
  const primarySummary = flagSummary(primaryTool);
  const primaryTitle = [
    `New ${primaryTool === 'shell' ? 'PowerShell terminal' : `${primaryMeta.label} session`}${
      primaryTool === 'claude' ? ` (${activeProfile.name})` : ''
    }`,
    `in ${selectedFolder || 'default folder'}`,
    primarySummary ? `Flags: ${primarySummary}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const clearHistoryFilters = () => {
    setHistoryQuery('');
    setToolFilter('all');
    setShowAllFoldersHistory(false);
  };

  // ---------------------------------------------------------------- row renderers

  const renderHistoryRow = (item: HistoryItem) => {
    const chatKey = `${item.tool}:${item.id}`;
    const alias = getAlias(item);
    const shown = resolveTitle(item.title, item.cwd, alias, item.preview);
    const isPinned = pinnedChatSet.has(chatKey);
    const isRenaming = renamingKey === chatKey;
    const folderName = item.cwd ? baseName(item.cwd) : '';
    const tooltip = `${
      alias || shown.derived ? `${shown.text}\nOriginal: ${item.title}` : item.title
    }${item.preview && item.preview !== shown.text ? `\n\n${item.preview}` : ''}\n${item.cwd || ''}${
      item.gitBranch ? `\nBranch: ${item.gitBranch}` : ''
    }${item.messageCount ? `\n${item.messageCount} messages` : ''}`;
    // main/master is the default for nearly every chat: only a feature branch is worth a chip.
    const branch = item.gitBranch && !/^(main|master)$/i.test(item.gitBranch) ? item.gitBranch : '';
    const isMenuOpen =
      historyRowMenu?.item.id === item.id && historyRowMenu.item.tool === item.tool;
    const isCurrent = currentChatKey === chatKey;
    // Only worth a chip when the chat belongs to an account other than the default one.
    const foreignProfile =
      item.tool === 'claude' && !!item.profileName && profiles.length > 1 &&
      !!item.profileId && item.profileId !== activeProfile.id;
    const hasMeta = foreignProfile || (showingAllFolders && !!folderName && folderName !== shown.text) || !!branch;

    return (
      <div
        key={`${item.tool}-${item.profileId || 'default'}-${item.id}`}
        className={`hist-row has-actions ${isPinned ? 'pinned' : ''} ${isMenuOpen ? 'menu-open' : ''} ${
          isCurrent ? 'current' : ''
        } ${hasMeta ? '' : 'single'}`}
        aria-current={isCurrent ? 'true' : undefined}
        role="button"
        tabIndex={0}
        onClick={() => {
          if (!isRenaming) onResumeHistory(item);
        }}
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && e.key === 'Enter' && !isRenaming) {
            e.preventDefault();
            onResumeHistory(item);
          }
        }}
        onContextMenu={(e) => {
          if (isRenaming) return;
          e.preventDefault();
          e.stopPropagation();
          openHistoryRowMenu(item, shown.text, e.clientX, e.clientY);
        }}
        title={tooltip}
      >
        <div className="hist-row-body">
        <div className="hist-row-top">
          {item.tool !== primaryTool && (
            <span className="hist-tool-mark" title={TOOL_META[item.tool as ToolKind]?.label}>
              <ToolLogo tool={item.tool} size={12} />
            </span>
          )}
          {isRenaming ? (
            <input
              className="hist-rename-input"
              autoFocus
              value={renameDraft}
              placeholder="Custom chat alias (empty = reset)"
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setRenameDraft(e.target.value)}
              onBlur={() => commitRenameChat(item, shown.text)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitRenameChat(item, shown.text);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setRenamingKey(null);
                }
              }}
            />
          ) : (
            <span className={`hist-row-title ${alias ? 'aliased' : ''}`}>{shown.text}</span>
          )}
          {!isRenaming && (
            <span className="hist-row-time">
              {isPinned && <Pin size={10} className="hist-pin-mark" aria-label="Pinned" />}
              {formatRelativeTime(item.updatedAt, nowTick)}
            </span>
          )}
          {!isRenaming && (
            <div className="hist-row-actions" onClick={(e) => e.stopPropagation()}>
              <button
                className={`mini-action-btn ${isPinned ? 'active' : ''}`}
                title={isPinned ? 'Unpin chat' : 'Pin chat to top'}
                aria-label={isPinned ? 'Unpin chat' : 'Pin chat to top'}
                onClick={() => onTogglePinChat(item)}
              >
                {isPinned ? <PinOff size={12} /> : <Pin size={12} />}
              </button>
              <button
                className={`mini-action-btn ${isMenuOpen ? 'active' : ''}`}
                title="More actions"
                aria-label="More actions"
                aria-haspopup="menu"
                aria-expanded={isMenuOpen}
                onClick={(e) => {
                  if (isMenuOpen) {
                    setHistoryRowMenu(null);
                    return;
                  }
                  const r = e.currentTarget.getBoundingClientRect();
                  openHistoryRowMenu(item, shown.text, r.right - 220, r.bottom + 4);
                }}
                onMouseDown={(e) => e.stopPropagation()}
              >
                <MoreHorizontal size={13} />
              </button>
            </div>
          )}
        </div>

        {hasMeta && (
        <div className="hist-row-bottom">
          <div className="hist-row-meta">
            {foreignProfile && (
              <button
                type="button"
                className="inline-acct-btn"
                title="Switch Claude account to resume with"
                onClick={(e) => {
                  e.stopPropagation();
                  const r = e.currentTarget.getBoundingClientRect();
                  openHistoryAccountPicker(item, r.left, r.bottom + 4);
                }}
              >
                <span className="color-dot" style={{ background: item.profileColor || '#d49a6a' }} />
                {item.profileName}
              </button>
            )}
            {showingAllFolders && folderName && folderName !== shown.text && (
              <span className="meta-folder">{folderName}</span>
            )}
            {branch && (
              <span className="meta-branch">
                <GitBranch size={10} /> {branch}
              </span>
            )}
          </div>
        </div>
        )}
        </div>
      </div>
    );
  };

  const renderHistoryBody = () => {
    if (isDeepSearchActive) {
      if (filteredFullTextHits.length === 0) {
        if (fullTextSearching) {
          return (
            <div className="sb-skeleton" aria-hidden>
              {SKELETON_WIDTHS.slice(0, 4).map((w, i) => (
                <div key={i} className="sb-skel-row" style={{ '--sb-skel-w': `${w}%` } as React.CSSProperties}>
                  <span className="sb-skel-dot" />
                  <span className="sb-skel-line" />
                  <span className="sb-skel-line short" />
                </div>
              ))}
            </div>
          );
        }
        return (
          <EmptyState
            icon={<FileSearch size={16} />}
            title="No messages match"
            hint={<>Nothing inside past transcripts contains “{historyQuery.trim()}”.</>}
          >
            <button className="btn sm" onClick={() => setFullTextMode(false)}>
              Search titles instead
            </button>
          </EmptyState>
        );
      }
      return filteredFullTextHits.map((hit) => {
        const item = hit.item;
        const alias = getAlias(item);
        const shown = resolveTitle(item.title, item.cwd, alias, item.preview);
        return (
          <div
            key={`ft-${item.tool}-${item.profileId || 'default'}-${item.id}`}
            className="hist-row"
            role="button"
            tabIndex={0}
            onClick={() => onResumeHistory(item)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onResumeHistory(item);
            }}
            title={`${alias || shown.derived ? `${shown.text}\nOriginal: ${item.title}` : item.title}\n${item.cwd}`}
          >
            <div className="hist-row-body">
            <div className="hist-row-top">
              {item.tool !== primaryTool && (
                <span className="hist-tool-mark">
                  <ToolLogo tool={item.tool} size={12} />
                </span>
              )}
              <span className={`hist-row-title ${alias ? 'aliased' : ''}`}>{shown.text}</span>
              <span className="hist-row-time">{formatRelativeTime(item.updatedAt, nowTick)}</span>
            </div>
            <div className="hist-row-snippet">{hit.snippet}</div>
            <div className="hist-row-meta">
              {item.cwd && <span>{baseName(item.cwd)}</span>}
              {item.profileName && profiles.length > 1 && item.profileId !== activeProfile.id && (
                <span className="inline-dot-meta">
                  <span className="color-dot" style={{ background: item.profileColor || '#d49a6a' }} />
                  {item.profileName}
                </span>
              )}
            </div>
            </div>
          </div>
        );
      });
    }

    if (showSkeleton) {
      return (
        <div className="sb-skeleton" aria-busy="true" aria-label="Loading chats">
          {SKELETON_WIDTHS.map((w, i) => (
            <div key={i} className="sb-skel-row" style={{ '--sb-skel-w': `${w}%` } as React.CSSProperties}>
              <span className="sb-skel-dot" />
              <span className="sb-skel-line" />
              <span className="sb-skel-line short" />
            </div>
          ))}
        </div>
      );
    }

    if (filteredHistory.length === 0) {
      const hasQuery = historyQuery.trim().length > 0;
      if (historyItems.length === 0) {
        return (
          <EmptyState
            icon={<MessageSquarePlus size={16} />}
            title="No chats yet"
            hint="Start a session and it will show up here, ready to resume."
          >
            <button className="btn sm primary" onClick={() => launchTool(primaryTool)}>
              <PrimaryIcon size={12} /> New {primaryMeta.label}
            </button>
            <button className="btn sm" onClick={onRefreshHistory} disabled={isScanning}>
              <RefreshCw size={12} className={isScanning ? 'spin' : ''} /> Rescan
            </button>
          </EmptyState>
        );
      }
      if (hasQuery || toolFilter !== 'all') {
        return (
          <EmptyState
            icon={<SearchX size={16} />}
            title="No matching chats"
            hint={
              hasQuery ? (
                <>Nothing in titles or prompts matches “{historyQuery.trim()}”.</>
              ) : (
                <>No {TOOL_META[toolFilter as ToolKind]?.label} chats {showingAllFolders ? 'yet' : 'in this folder'}.</>
              )
            }
          >
            {hasQuery && historyQuery.trim().length >= 2 && (
              <button className="btn sm" onClick={() => setFullTextMode(true)}>
                <FileSearch size={12} /> Search message text
              </button>
            )}
            <button className="btn sm" onClick={clearHistoryFilters}>
              Clear filters
            </button>
          </EmptyState>
        );
      }
      return (
        <EmptyState
          icon={<History size={16} />}
          title={`No chats in ${folderLabel} yet`}
          hint="Start one here, or browse chats from every folder."
        >
          <button className="btn sm primary" onClick={() => launchTool(primaryTool)}>
            <PrimaryIcon size={12} /> New {primaryMeta.label}
          </button>
          <button className="btn sm" onClick={() => setShowAllFoldersHistory(true)}>
            All folders ({historyItems.length})
          </button>
        </EmptyState>
      );
    }

    return (
      <>
        {groupedHistory.map((group, idx) => (
          <div className="sb-group" key={`${group.key}-${idx}`}>
            <div className="sb-group-head">
              {group.key === 'pinned' && <Pin size={9} />}
              <span>{BUCKET_LABEL[group.key]}</span>
            </div>
            {group.items.map(renderHistoryRow)}
          </div>
        ))}
        {filteredHistory.length > historyLimit && (
          <button className="sb-show-more" onClick={() => setHistoryLimit((n) => n + HISTORY_PAGE)}>
            Show {Math.min(HISTORY_PAGE, filteredHistory.length - historyLimit)} more
            <span>· {filteredHistory.length - historyLimit} hidden</span>
          </button>
        )}
        {trashedChats.length > 0 && (
          <button
            className="sb-trash-link"
            onClick={() => {
              setConfirmDeleteKey(null);
              setConfirmEmptyTrash(false);
              setActiveView('trash');
            }}
            title="Deleted chats (kept 14 days before permanent disk deletion)"
          >
            <Trash2 size={11} />
            <span>Trash</span>
            <span className="sb-trash-count">{trashedChats.length}</span>
          </button>
        )}
      </>
    );
  };

  // ---------------------------------------------------------------- render

  return (
    <aside ref={shellRef} className="sidebar-shell pure-terminal sb-v2" style={{ width }}>
      {/* Header: folder picker + New split button, then the view switcher */}
      <div className="workspace-bar sb-header">
        <div className="sb-header-row sb-proj-row">
          <div
            className={`sb-proj ${activeView === 'folders' ? 'open' : ''} ${selectedMissing ? 'missing' : ''}`}
            role="button"
            tabIndex={0}
            onClick={() => setActiveView((v) => (v === 'folders' ? 'history' : 'folders'))}
            onKeyDown={(e) => {
              if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                setActiveView((v) => (v === 'folders' ? 'history' : 'folders'));
              }
            }}
            title={
              selectedFolder
                ? `${selectedFolder}${selectedMissing ? '\nThis folder no longer exists' : ''}\nClick to switch project`
                : 'All projects · Click to pick one'
            }
            aria-expanded={activeView === 'folders'}
          >
            <span
              className={`sb-mono lg ${selectedFolder ? '' : 'any'}`}
              style={selectedFolder ? monoStyle(selectedFolder) : undefined}
            >
              {selectedMissing ? (
                <AlertTriangle size={15} />
              ) : selectedFolder ? (
                folderMonogram(selectedFolderObj?.name || baseName(selectedFolder))
              ) : (
                <Globe size={16} />
              )}
            </span>
            <span className="sb-proj-text">
              <span className="sb-proj-name">
                {selectedFolder ? selectedFolderObj?.name || baseName(selectedFolder) : 'All projects'}
              </span>
              <span className="sb-proj-sub">
                {selectedFolder && selectedFolderGit?.isRepo && (
                  <button
                    className={`sb-proj-branch ${selectedFolderGit.dirty ? 'dirty' : ''}`}
                    title={`Branch: ${selectedFolderGit.branch}${
                      gitDirtyCount > 0 ? ` · ${gitDirtyCount} changed` : ''
                    } (Click for diff)`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenGitDiffTab(selectedFolder);
                    }}
                  >
                    <GitBranch size={10} />
                    <span>{selectedFolderGit.branch}</span>
                    {gitDirtyCount > 0 && <span className="sb-proj-dirty">+{gitDirtyCount}</span>}
                  </button>
                )}
                <span className="sb-proj-path">
                  {selectedFolder
                    ? formatParentPath(selectedFolder) || selectedFolder
                    : `${folders.length} project${folders.length === 1 ? '' : 's'} · ${historyItems.length} chats`}
                </span>
              </span>
            </span>
            <span className="sb-proj-actions" onClick={(e) => e.stopPropagation()}>
              {selectedFolder ? (
                <button className="icon-btn sm" title="Open in Explorer" onClick={() => onOpenExplorer(selectedFolder)}>
                  <FolderOpen size={13} />
                </button>
              ) : (
                <button className="icon-btn sm" title="Pin a Folder" onClick={onAddFolder}>
                  <FolderPlus size={13} />
                </button>
              )}
            </span>
            <ChevronsUpDown size={14} className="sb-proj-caret" />
          </div>
          {onCollapse && (
            <button className="icon-btn sm sb-collapse-btn" title="Collapse sidebar (Ctrl+\)" onClick={onCollapse}>
              <PanelLeftClose size={14} />
            </button>
          )}
        </div>

        <div className="sb-header-row sb-new-row">
          <div
            className="sb-new-split"
            ref={newMenuRef}
            style={{ '--sb-tool': primaryMeta.color } as React.CSSProperties}
          >
            <button
              className="sb-new-main"
              title={primaryTitle}
              onClick={() => launchTool(primaryTool)}
            >
              <span className="sb-new-glyph">
                <PrimaryIcon size={13} className={primaryMeta.cls} />
              </span>
              <span className="sb-new-label">
                {primaryTool === 'shell' ? 'New terminal' : `New ${primaryMeta.label} chat`}
              </span>
            </button>
            <button
              className={`sb-new-caret ${newMenuOpen ? 'open' : ''}`}
              title={`Choose tool, account & launch flags${
                activeFlagCount > 0 ? ` (${activeFlagCount} flag${activeFlagCount > 1 ? 's' : ''} active)` : ''
              }`}
              aria-haspopup="menu"
              aria-expanded={newMenuOpen}
              onClick={() => setNewMenuOpen((v) => !v)}
            >
              <ChevronDown size={11} />
              {activeFlagCount > 0 && <span className="sb-flag-dot" />}
            </button>

            {newMenuOpen && (
              <div className="dropdown-menu sb-new-menu" role="menu">
                <div className="dropdown-header sb-menu-header">
                  <span>New session</span>
                  <span className="sb-menu-header-sub" title={selectedFolder || ''}>
                    {folderLabel}
                  </span>
                </div>
                {LAUNCH_TOOLS.map((tool) => {
                  const meta = TOOL_META[tool];
                  const Icon = meta.Icon;
                  const summary = flagSummary(tool);
                  const hint =
                    tool === 'claude'
                      ? activeProfile.name
                      : tool === 'shell'
                        ? 'PowerShell'
                        : '';
                  return (
                    <React.Fragment key={tool}>
                      <div className="sb-new-item-row">
                        <button
                          className="dropdown-item sb-new-item"
                          role="menuitem"
                          onClick={() => launchTool(tool)}
                          title={summary ? `Flags: ${summary}` : undefined}
                        >
                          <span className="sb-new-item-left">
                            <span className="sb-tool-tile sm" style={{ '--sb-tool': meta.color } as React.CSSProperties}>
                              <Icon size={12} className={meta.cls} />
                            </span>
                            <span className="sb-new-item-label">{meta.label}</span>
                            {tool === primaryTool && <span className="sb-default-tag">default</span>}
                          </span>
                          <span className="sb-new-item-hint">
                            {summary ? <span className="sb-flag-summary">{summary}</span> : hint}
                          </span>
                        </button>
                        <button
                          className="mini-action-btn"
                          title={`New ${meta.label} in split pane`}
                          onClick={() => launchTool(tool, { inNewPane: true })}
                        >
                          <Columns2 size={11} />
                        </button>
                      </div>
                      {tool === 'claude' && profiles.length > 1 && (
                        <div className="sb-new-accounts">
                          {profiles.map((p) => (
                            <button
                              key={p.id}
                              className="dropdown-item sb-new-account"
                              role="menuitem"
                              onClick={() => launchTool('claude', { profileId: p.id })}
                            >
                              <span className="sb-new-item-left">
                                <span className="color-dot" style={{ background: p.color }} />
                                <span className="sb-new-item-label">{p.name}</span>
                              </span>
                              <span className="sb-new-item-hint">
                                {p.id === activeProfile.id ? 'Active' : p.hasCredentials ? 'Ready' : 'Login'}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </React.Fragment>
                  );
                })}

                {onOpenModuleLibrary && (
                  <>
                    <div className="sb-menu-sep" />
                    <div className="dropdown-header sb-menu-header">
                      <span>Modules</span>
                    </div>
                    {(modules || []).map((m) => (
                      <div key={m.id} className="sb-new-item-row">
                        <button
                          className="dropdown-item sb-new-item sb-module-item"
                          role="menuitem"
                          title={m.manifest.description || m.manifest.name}
                          onClick={() => {
                            setNewMenuOpen(false);
                            onOpenModule?.(m.id, { cwd: launchCwd });
                          }}
                        >
                          <span className="sb-new-item-left">
                            <ModuleIcon id={m.id} iconUrl={m.iconUrl} size={26} />
                            <span className="sb-new-item-label">{m.manifest.ui?.title || m.manifest.name}</span>
                          </span>
                          {m.state === 'crashed' && <span className="sb-new-item-hint">crashed</span>}
                        </button>
                        <button
                          className="mini-action-btn"
                          title={`Open ${m.manifest.name} in split pane`}
                          onClick={() => {
                            setNewMenuOpen(false);
                            onOpenModule?.(m.id, { inNewPane: true, cwd: launchCwd });
                          }}
                        >
                          <Columns2 size={11} />
                        </button>
                      </div>
                    ))}
                    <button
                      className="dropdown-item"
                      role="menuitem"
                      onClick={() => {
                        setNewMenuOpen(false);
                        onOpenModuleLibrary();
                      }}
                    >
                      <span className="sb-new-item-left">
                        <Blocks size={12} className="sb-menu-glyph" />
                        <span>Browse modules…</span>
                      </span>
                    </button>
                  </>
                )}

                <div className="sb-menu-sep" />
                <button
                  className="dropdown-item"
                  role="menuitem"
                  title="claude --continue in this folder"
                  onClick={() => launchTool('claude', { continueLatest: true })}
                >
                  <span className="sb-new-item-left">
                    <RotateCcw size={12} className="sb-menu-glyph" />
                    <span>Continue last Claude chat</span>
                  </span>
                </button>
                <button
                  className="dropdown-item"
                  role="menuitem"
                  onClick={() => {
                    setNewMenuOpen(false);
                    onLaunchDual(launchCwd);
                  }}
                >
                  <span className="sb-new-item-left">
                    <Columns2 size={12} className="sb-menu-glyph" />
                    <span>Claude + AGY side by side</span>
                  </span>
                </button>

                <div className="sb-menu-sep" />
                <button
                  className={`dropdown-item sb-flags-toggle ${flagsOpen ? 'open' : ''}`}
                  aria-expanded={flagsOpen}
                  onClick={() => setFlagsOpen((v) => !v)}
                >
                  <span className="sb-new-item-left">
                    <SlidersHorizontal size={12} className="sb-menu-glyph" />
                    <span>Launch flags</span>
                    {activeFlagCount > 0 && <span className="sb-count-badge">{activeFlagCount}</span>}
                  </span>
                  <ChevronDown size={12} className="sb-flags-caret" />
                </button>
                {flagsOpen && (
                  <div className="launch-flags-drawer sb-flags">
                    <div className="flag-row">
                      <span>Claude Mode</span>
                      <select value={claudePermMode} onChange={(e) => setClaudePermMode(e.target.value)}>
                        <option value="">Default</option>
                        <option value="plan">plan</option>
                        <option value="acceptEdits">acceptEdits</option>
                        <option value="auto">auto</option>
                      </select>
                    </div>
                    <div className="flag-row">
                      <span>Claude Effort</span>
                      <select value={claudeEffort} onChange={(e) => setClaudeEffort(e.target.value)}>
                        <option value="">Default</option>
                        <option value="low">low</option>
                        <option value="medium">medium</option>
                        <option value="high">high</option>
                        <option value="max">max</option>
                      </select>
                    </div>
                    <div className="flag-row">
                      <span>AGY Mode</span>
                      <select value={agyMode} onChange={(e) => setAgyMode(e.target.value)}>
                        <option value="">Default</option>
                        <option value="plan">plan</option>
                        <option value="accept-edits">accept-edits</option>
                        <option value="auto">auto</option>
                      </select>
                    </div>
                    <div className="flag-row">
                      <span>Codex Approval</span>
                      <select value={codexMode} onChange={(e) => setCodexMode(e.target.value)}>
                        <option value="">Default</option>
                        <option value="full-auto">full-auto</option>
                        <option value="on-request">on-request</option>
                        <option value="untrusted">untrusted</option>
                        <option value="never">never</option>
                      </select>
                    </div>
                    <div className="flag-row">
                      <span>Extra Args</span>
                      <input
                        value={customArgs}
                        onChange={(e) => setCustomArgs(e.target.value)}
                        placeholder="--model ..."
                        style={{ width: 120 }}
                      />
                    </div>
                    {activeFlagCount > 0 && (
                      <div className="sb-flags-foot">
                        <span>Applied to every launch from here</span>
                        <button className="mini-action-btn" onClick={resetFlags}>
                          Reset
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {selectedMissing && selectedFolder && (
          <div className="sb-missing-notice" role="alert">
            <div className="sb-missing-head">
              <AlertTriangle size={13} />
              <span>This folder no longer exists.</span>
            </div>
            <div className="sb-missing-path" title={selectedFolder}>
              <bdi>{selectedFolder}</bdi>
            </div>
            {relocation && (
              <button
                className="btn sm primary sb-missing-switch"
                title={`Switch to ${relocation.path}${selectedFolderObj?.pinned ? '\n(moves the pin there)' : ''}`}
                onClick={() => {
                  if (onRelocateFolder) onRelocateFolder(selectedFolder, relocation);
                  else onSelectFolder(relocation.path);
                }}
              >
                <span className="sb-missing-switch-label">
                  Switch to {relocation.name || baseName(relocation.path)}
                </span>
                <span className="sb-missing-switch-sub">({parentPath(relocation.path)})</span>
              </button>
            )}
            <div className="sb-missing-actions">
              {selectedFolderObj?.pinned && (
                <button className="btn sm" onClick={() => onTogglePin(selectedFolder, true)}>
                  <PinOff size={12} /> Unpin
                </button>
              )}
              <button className="btn sm" onClick={onAddFolder}>
                <FolderPlus size={12} /> Pick folder…
              </button>
            </div>
          </div>
        )}

        {/* Segmented view switcher: Chats | Active (Trash lives at the foot of the chat list) */}
        <div className="sb-seg" role="tablist" aria-label="Sidebar view">
          <button
            role="tab"
            aria-selected={activeView === 'history'}
            className={`sb-seg-btn ${activeView === 'history' ? 'active' : ''}`}
            onClick={() => setActiveView('history')}
          >
            <History size={12} />
            <span className="sb-seg-label">Chats</span>
          </button>
          <button
            role="tab"
            aria-selected={activeView === 'sessions'}
            className={`sb-seg-btn ${activeView === 'sessions' ? 'active' : ''}`}
            onClick={() => setActiveView('sessions')}
            title={waitingCount > 0 ? `${waitingCount} session${waitingCount > 1 ? 's' : ''} waiting for input` : undefined}
          >
            <Layers size={12} />
            <span className="sb-seg-label">Active</span>
            {sessions.length > 0 && (
              <span className={`sb-seg-count ${waitingCount > 0 ? 'attention' : ''}`}>
                {sessions.length}
              </span>
            )}
          </button>
          {onOpenModule && (
            <button
              role="tab"
              aria-selected={activeView === 'modules'}
              className={`sb-seg-btn ${activeView === 'modules' ? 'active' : ''}`}
              onClick={() => setActiveView('modules')}
            >
              <Blocks size={12} />
              <span className="sb-seg-label">Modules</span>
              {(modules || []).length > 0 && <span className="sb-seg-count">{(modules || []).length}</span>}
            </button>
          )}
        </div>
      </div>

      {/* VIEW: Chat History + Pin + Rename + Full-Text Search + Soft Delete */}
      {activeView === 'history' && (
        <div className="sidebar-panel-body">
          <div className="sidebar-toolbar sb-toolbar">
            <div className="search-box sb-search">
              {fullTextSearching ? (
                <Loader2 size={12} className="spin" color="var(--accent-primary)" />
              ) : fullTextMode ? (
                <FileSearch size={12} color="var(--accent-primary)" />
              ) : (
                <Search size={12} color="var(--text-muted)" />
              )}
              <input
                value={historyQuery}
                onChange={(e) => setHistoryQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && historyQuery) {
                    e.stopPropagation();
                    setHistoryQuery('');
                  }
                }}
                placeholder={fullTextMode ? 'Search message text…' : 'Search chats…'}
                aria-label={fullTextMode ? 'Search message text' : 'Search chats'}
              />
              {historyQuery && (
                <button className="inline-clear-btn" title="Clear search" onClick={() => setHistoryQuery('')}>
                  <X size={12} />
                </button>
              )}
              <span className="sb-search-sep" />
              <button
                className={`sb-field-btn ${fullTextMode ? 'active' : ''}`}
                title={
                  fullTextMode
                    ? 'Full-text message search ON (click for title search)'
                    : 'Search inside past message transcripts (0 extra tokens)'
                }
                aria-pressed={fullTextMode}
                onClick={() => setFullTextMode((v) => !v)}
              >
                <FileSearch size={12} />
              </button>
              <div className="sb-filter-wrap" ref={filterMenuRef}>
                <button
                  className={`sb-field-btn ${filterActive ? 'active' : ''} ${filterMenuOpen ? 'open' : ''}`}
                  title="Filter by tool / folder scope"
                  aria-haspopup="menu"
                  aria-expanded={filterMenuOpen}
                  onClick={() => setFilterMenuOpen((v) => !v)}
                >
                  {toolFilter !== 'all' ? (
                    <ToolLogo tool={toolFilter} size={11} />
                  ) : (
                    <ListFilter size={12} />
                  )}
                </button>
                {filterMenuOpen && (
                  <div className="dropdown-menu sb-filter-menu" role="menu">
                    <div className="dropdown-header">Tool</div>
                    {(['all', 'claude', 'agy', 'codex'] as ToolFilter[]).map((f) => (
                      <button
                        key={f}
                        role="menuitemradio"
                        aria-checked={toolFilter === f}
                        className={`dropdown-item ${toolFilter === f ? 'selected' : ''}`}
                        onClick={() => {
                          setToolFilter(f);
                          setFilterMenuOpen(false);
                        }}
                      >
                        <span className="sb-new-item-left">
                          {f === 'all' ? (
                            <Layers size={12} className="sb-menu-glyph" />
                          ) : (
                            <span className="sb-menu-glyph sb-menu-logo">
                              <ToolLogo tool={f} size={12} />
                            </span>
                          )}
                          <span>{f === 'all' ? 'All tools' : TOOL_META[f].label}</span>
                        </span>
                        <span className="sb-new-item-hint">
                          {toolFilter === f ? <Check size={12} /> : scopedCounts[f]}
                        </span>
                      </button>
                    ))}
                    {selectedFolder && (
                      <>
                        <div className="sb-menu-sep" />
                        <div className="dropdown-header">Scope</div>
                        <button
                          role="menuitemradio"
                          aria-checked={!showAllFoldersHistory}
                          className={`dropdown-item ${!showAllFoldersHistory ? 'selected' : ''}`}
                          onClick={() => {
                            setShowAllFoldersHistory(false);
                            setFilterMenuOpen(false);
                          }}
                        >
                          <span className="sb-new-item-left">
                            <FolderOpen size={12} className="sb-menu-glyph" />
                            <span className="sb-new-item-label">{folderLabel}</span>
                          </span>
                          {!showAllFoldersHistory && <Check size={12} />}
                        </button>
                        <button
                          role="menuitemradio"
                          aria-checked={showAllFoldersHistory}
                          className={`dropdown-item ${showAllFoldersHistory ? 'selected' : ''}`}
                          onClick={() => {
                            setShowAllFoldersHistory(true);
                            setFilterMenuOpen(false);
                          }}
                        >
                          <span className="sb-new-item-left">
                            <Globe size={12} className="sb-menu-glyph" />
                            <span>All folders</span>
                          </span>
                          {showAllFoldersHistory ? <Check size={12} /> : <span className="sb-new-item-hint">{historyItems.length}</span>}
                        </button>
                      </>
                    )}
                    <div className="sb-menu-sep" />
                    <button
                      role="menuitem"
                      className="dropdown-item"
                      disabled={isScanning}
                      onClick={() => {
                        onRefreshHistory();
                        setFilterMenuOpen(false);
                      }}
                    >
                      <span className="sb-new-item-left">
                        <RefreshCw size={12} className={`sb-menu-glyph ${isScanning ? 'spin' : ''}`} />
                        <span>Rescan history</span>
                      </span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          {(filterActive || fullTextMode) && (
            <div className="sb-chip-row">
              {fullTextMode && (
                <button className="sb-chip" title="Back to title search" onClick={() => setFullTextMode(false)}>
                  <FileSearch size={10} />
                  <span>In messages</span>
                  <X size={10} className="sb-chip-x" />
                </button>
              )}
              {toolFilter !== 'all' && (
                <button className="sb-chip" title="Remove tool filter" onClick={() => setToolFilter('all')}>
                  <ToolLogo tool={toolFilter} size={10} />
                  <span>{TOOL_META[toolFilter].label}</span>
                  <X size={10} className="sb-chip-x" />
                </button>
              )}
              {scopeWidened && (
                <button
                  className="sb-chip"
                  title={`Back to ${folderLabel} only`}
                  onClick={() => setShowAllFoldersHistory(false)}
                >
                  <Globe size={10} />
                  <span>All folders</span>
                  <X size={10} className="sb-chip-x" />
                </button>
              )}
            </div>
          )}

          <div className="scroll-list flat-list sb-list">{renderHistoryBody()}</div>
        </div>
      )}

      {/* VIEW: Inline Workspace Folder Picker */}
      {activeView === 'folders' && (
        <div className="sidebar-panel-body">
          <div className="sidebar-toolbar sb-toolbar">
            <div className="search-box sb-search">
              <Search size={12} color="var(--text-muted)" />
              <input
                autoFocus
                value={folderQuery}
                onChange={(e) => setFolderQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    if (folderQuery) setFolderQuery('');
                    else setActiveView('history');
                  }
                }}
                placeholder="Switch folder…"
                aria-label="Filter folders"
              />
              {folderQuery && (
                <button className="inline-clear-btn" title="Clear" onClick={() => setFolderQuery('')}>
                  <X size={12} />
                </button>
              )}
            </div>
            <button className="btn sm" title="Pin a folder" onClick={onAddFolder}>
              <FolderPlus size={12} /> Add
            </button>
          </div>

          <div className="scroll-list flat-list sb-list">
            {showAnyInFolderList && (
              <div
                className={`folder-row sb-folder-row ${selectedFolder === null ? 'selected' : ''}`}
                role="button"
                tabIndex={0}
                onClick={() => {
                  setShowAllFoldersHistory(false);
                  onSelectFolder(null);
                  setActiveView('history');
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    setShowAllFoldersHistory(false);
                    onSelectFolder(null);
                    setActiveView('history');
                  }
                }}
              >
                <span className="sb-mono any">
                  <Globe size={14} />
                </span>
                <div className="folder-row-info">
                  <div className="folder-row-name">
                    <span>Any</span>
                  </div>
                  <div className="folder-row-meta">
                    <span>All folders</span>
                    <span className="sb-tool-counts">
                      {totalCounts.claude > 0 && (
                        <span><ToolLogo tool="claude" size={9} />{totalCounts.claude}</span>
                      )}
                      {totalCounts.agy > 0 && (
                        <span><ToolLogo tool="agy" size={9} />{totalCounts.agy}</span>
                      )}
                      {totalCounts.codex > 0 && (
                        <span><ToolLogo tool="codex" size={9} />{totalCounts.codex}</span>
                      )}
                    </span>
                  </div>
                </div>
                {selectedFolder === null && <Check size={13} className="sb-row-check" />}
              </div>
            )}

            {filteredFolders.length === 0 && !showAnyInFolderList && (
              <EmptyState
                icon={<SearchX size={16} />}
                title="No folders match"
                hint={<>No pinned or recent folder contains “{folderQuery.trim()}”.</>}
              >
                <button className="btn sm" onClick={onAddFolder}>
                  <FolderPlus size={12} /> Add folder
                </button>
                <button className="btn sm" onClick={() => setFolderQuery('')}>
                  Clear
                </button>
              </EmptyState>
            )}

            {filteredFolders.map((folder) => {
              const isSelected = selectedFolder?.toLowerCase() === folder.path.toLowerCase();
              const liveInFolder = activeSessionsByFolder.get(folder.path.toLowerCase()) || [];
              const waitingSess = liveInFolder.find((s) => s.status === 'waiting');
              const runningSess = liveInFolder.find((s) => s.status === 'running' || s.status === 'starting');
              const leadSess = waitingSess || runningSess || liveInFolder[0];
              const leadStatus = waitingSess ? 'waiting' : runningSess ? 'running' : 'idle';

              const pick = () => {
                setShowAllFoldersHistory(false);
                onSelectFolder(folder.path);
                setActiveView('history');
              };

              return (
                <div
                  key={folder.path}
                  className={`folder-row sb-folder-row ${isSelected ? 'selected' : ''} ${
                    waitingSess ? 'attention' : ''
                  } ${folder.missing ? 'missing' : ''}`}
                  role="button"
                  tabIndex={0}
                  onClick={pick}
                  onKeyDown={(e) => {
                    if (e.target === e.currentTarget && e.key === 'Enter') pick();
                  }}
                  title={folder.missing ? `${folder.path}\nFolder not found (moved or deleted)` : folder.path}
                >
                  <span className="sb-mono" style={monoStyle(folder.path)}>
                    {folderMonogram(folder.name)}
                    {leadSess && (
                      <span
                        className={`sb-dot ${leadStatus}`}
                        style={{ '--sb-tool': toolColor(leadSess.tool) } as React.CSSProperties}
                        title={`${liveInFolder.length} live session${liveInFolder.length > 1 ? 's' : ''}${
                          waitingSess ? ' · needs input' : ''
                        }`}
                      />
                    )}
                  </span>
                  <div className="folder-row-info">
                    <div className="folder-row-name">
                      {folder.pinned && <Pin size={10} color="var(--accent-primary)" />}
                      <span>{folder.name}</span>
                      {folder.missing && <span className="sb-missing-tag">not found</span>}
                      {liveInFolder.length > 1 && (
                        <span className="sb-live-count">{liveInFolder.length} live</span>
                      )}
                    </div>
                    <div className="folder-row-meta">
                      <span className="sb-folder-path">{formatParentPath(folder.path) || folder.path}</span>
                      <span className="sb-tool-counts">
                        {folder.claudeCount > 0 && (
                          <span><ToolLogo tool="claude" size={9} />{folder.claudeCount}</span>
                        )}
                        {folder.agyCount > 0 && (
                          <span><ToolLogo tool="agy" size={9} />{folder.agyCount}</span>
                        )}
                        {(folder.codexCount || 0) > 0 && (
                          <span><ToolLogo tool="codex" size={9} />{folder.codexCount}</span>
                        )}
                      </span>
                    </div>
                  </div>
                  <div className="folder-row-actions sb-row-overlay" onClick={(e) => e.stopPropagation()}>
                    <button
                      className="icon-btn sm"
                      title={folder.pinned ? 'Unpin' : 'Pin folder'}
                      onClick={() => onTogglePin(folder.path, folder.pinned)}
                    >
                      {folder.pinned ? <PinOff size={12} /> : <Pin size={12} />}
                    </button>
                    <button
                      className="icon-btn sm"
                      title="Open in Explorer"
                      onClick={() => onOpenExplorer(folder.path)}
                    >
                      <FolderOpen size={12} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* VIEW: Modules (open one in the selected project; the split icon opens it beside) */}
      {activeView === 'modules' && onOpenModule && (
        <div className="sidebar-panel-body">
          <div className="sb-modules">
            {(modules || []).length === 0 && (
              <div className="sb-modules-empty">No modules with a tab yet.</div>
            )}
            {(modules || []).map((m) => (
              <div key={m.id} className="sb-module-row">
                <button
                  className="sb-module-open"
                  title={m.manifest.description || m.manifest.name}
                  onClick={() => onOpenModule(m.id, { cwd: launchCwd })}
                >
                  <ModuleIcon id={m.id} iconUrl={m.iconUrl} size={30} />
                  <span className="sb-module-text">
                    <span className="sb-module-name">{m.manifest.ui?.title || m.manifest.name}</span>
                    <span className="sb-module-desc">
                      {m.state === 'crashed' ? 'Crashed · click to restart' : m.manifest.description || ''}
                    </span>
                  </span>
                </button>
                <button
                  className="mini-action-btn"
                  title={`Open ${m.manifest.name} in split pane`}
                  onClick={() => onOpenModule(m.id, { inNewPane: true, cwd: launchCwd })}
                >
                  <Columns2 size={12} />
                </button>
              </div>
            ))}
            {onOpenModuleLibrary && (
              <button className="sb-module-browse" onClick={onOpenModuleLibrary}>
                <Blocks size={13} /> Browse modules…
              </button>
            )}
          </div>
        </div>
      )}

      {/* VIEW: Active Open Sessions */}
      {activeView === 'sessions' && (() => {
        const idleCount = sessions.filter(
          (s) => s.status === 'idle' || s.status === 'exited'
        ).length;
        const activeCount = sessions.length - idleCount - waitingCount;
        return (
          <div className="sidebar-panel-body">
            {sessions.length > 0 && (
              <div className="sidebar-section-bar sb-section-bar">
                <span className="sb-section-summary">
                  {waitingCount > 0 && <span className="sb-attn-pill">{waitingCount} need input</span>}
                  <span>
                    {activeCount} working · {idleCount} idle
                  </span>
                </span>
                {idleCount > 0 && (
                  <button
                    className="mini-action-btn danger"
                    title="Terminate all idle sessions to free RAM (chat history stays saved)"
                    onClick={onTerminateIdleSessions}
                  >
                    Clean idle ({idleCount})
                  </button>
                )}
              </div>
            )}
            <div className="scroll-list flat-list sb-list">
              {sessions.length === 0 ? (
                <EmptyState
                  icon={<Layers size={16} />}
                  title="Nothing running"
                  hint="Live terminals appear here. Drag one onto a pane to dock it."
                >
                  <button className="btn sm primary" onClick={() => launchTool(primaryTool)}>
                    <PrimaryIcon size={12} /> New {primaryMeta.label}
                  </button>
                  {historyItems.length > 0 && (
                    <button className="btn sm" onClick={() => setActiveView('history')}>
                      Resume a chat
                    </button>
                  )}
                </EmptyState>
              ) : (
                // Same rows as the Chats list, grouped by what the session is doing
                ACTIVE_GROUPS.map((group) => {
                  const rows = sessions.filter((s) => group.statuses.includes(s.status));
                  if (!rows.length) return null;
                  return (
                    <div className="sb-group" key={group.key}>
                      <div className="sb-group-head">
                        <span>{group.label}</span>
                      </div>
                      {rows.map((sess) => {
                        const isOnScreen = visibleSessionIds.has(sess.id);
                        const isClosedTab = Boolean(closedSessionIds?.has(sess.id));
                        const placeLabel = isOnScreen ? 'Visible' : isClosedTab ? 'Tab closed' : 'Background tab';
                        const statusLabel =
                          sess.status === 'exited' && sess.exitCode != null
                            ? `Exited (${sess.exitCode})`
                            : SESSION_STATUS_LABEL[sess.status] || sess.status;
                        const folder = baseName(sess.cwd);
                        const title = sessionDisplayTitle(sess);
                        const isCurrent = sess.id === focusedSessionId;
                        return (
                          <div
                            key={sess.id}
                            draggable
                            onDragStart={(e) => {
                              e.dataTransfer.setData('application/x-termdesk-session', sess.id);
                              e.dataTransfer.effectAllowed = 'move';
                            }}
                            className={`hist-row has-actions single sb-active-row status-${sess.status} ${
                              isOnScreen ? 'on-screen' : ''
                            } ${isCurrent ? 'current' : ''}`}
                            aria-current={isCurrent ? 'true' : undefined}
                            role="button"
                            tabIndex={0}
                            onClick={() => onFocusSession(sess.id)}
                            onKeyDown={(e) => {
                              if (e.target === e.currentTarget && e.key === 'Enter') onFocusSession(sess.id);
                            }}
                            title={`${title}\n${sess.cwd}\n${statusLabel} · ${placeLabel}\nClick: focus · Drag: dock to pane`}
                          >
                            <div className="hist-row-body">
                              <div className="hist-row-top">
                                <span className={`sb-active-dot ${sess.status}`} aria-label={statusLabel} />
                                {sess.tool !== primaryTool && (
                                  <span className="hist-tool-mark" title={TOOL_META[sess.tool]?.label}>
                                    <ToolLogo tool={sess.tool} size={12} />
                                  </span>
                                )}
                                {sess.profileColor && (
                                  <span className="color-dot" style={{ background: sess.profileColor }} title={sess.profileName} />
                                )}
                                <span className="hist-row-title">{title}</span>
                                {folder && folder !== title && <span className="sb-active-folder">{folder}</span>}
                                <span className="hist-row-time">
                                  {isClosedTab ? 'closed' : sess.lastActivityAt ? formatRelativeTime(sess.lastActivityAt, nowTick) : ''}
                                </span>
                                <div className="hist-row-actions" onClick={(e) => e.stopPropagation()}>
                                  <button
                                    className="mini-action-btn danger"
                                    title="Terminate session & free RAM"
                                    aria-label="Terminate session"
                                    onClick={() => onTerminateSession(sess.id)}
                                  >
                                    <X size={12} />
                                  </button>
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        );
      })()}

      {/* VIEW: Trash (14-Day Soft Delete Queue -> Restore or Delete Forever) */}
      {activeView === 'trash' && (
        <div className="sidebar-panel-body">
          <div className="sidebar-section-bar sb-section-bar">
            <button className="sb-back-btn" onClick={() => setActiveView('history')} title="Back to chats">
              <ChevronLeft size={13} />
              <span>Trash</span>
            </button>
            <span className="sb-section-summary">Auto-deletes in 14 days</span>
            {trashedChats.length > 0 && (
              confirmEmptyTrash ? (
                <div style={{ display: 'inline-flex', gap: 4 }}>
                  <button
                    className="mini-action-btn danger active"
                    onClick={() => {
                      setConfirmEmptyTrash(false);
                      onEmptyTrash();
                    }}
                  >
                    Confirm?
                  </button>
                  <button className="mini-action-btn" onClick={() => setConfirmEmptyTrash(false)}>
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  className="mini-action-btn danger"
                  onClick={() => setConfirmEmptyTrash(true)}
                  title="Permanently delete all trashed chats from disk"
                >
                  Empty
                </button>
              )
            )}
          </div>

          <div className="scroll-list flat-list sb-list">
            {trashedChats.length === 0 ? (
              <EmptyState
                icon={<Trash2 size={16} />}
                title="Trash is empty"
                hint="Deleted chats wait here for 14 days before they are removed from disk."
              >
                <button className="btn sm" onClick={() => setActiveView('history')}>
                  Back to chats
                </button>
              </EmptyState>
            ) : (
              trashedChats.map((entry) => {
                const isConfirming = confirmDeleteKey === entry.key;
                const alias = getAlias(entry);
                const shown = resolveTitle(entry.title, entry.cwd, alias);
                return (
                  <div
                    key={entry.key}
                    className="hist-row trash-row"
                    title={`${alias || shown.derived ? `${shown.text}\nOriginal: ${entry.title}` : entry.title}\n${
                      entry.cwd
                    }\nExpires: ${new Date(entry.expiresAt).toLocaleDateString()}`}
                  >
                    <span className="hist-tile" style={{ '--sb-tool': toolColor(entry.tool) } as React.CSSProperties}>
                      <ToolLogo tool={entry.tool} size={20} />
                    </span>
                    <div className="hist-row-body">
                    <div className="hist-row-top">
                      <span className={`hist-row-title ${alias ? 'aliased' : ''}`}>{shown.text}</span>
                      <span className="trash-expiry-pill">{formatDaysLeft(entry.expiresAt, nowTick)}</span>
                    </div>
                    <div className="hist-row-bottom">
                      <div className="hist-row-meta">
                        {entry.cwd && baseName(entry.cwd) !== shown.text && (
                          <span className="meta-folder">{baseName(entry.cwd)}</span>
                        )}
                        {entry.profileName && profiles.length > 1 && (
                          <span className="inline-dot-meta">
                            <span
                              className="color-dot"
                              style={{ background: entry.profileColor || '#d49a6a' }}
                            />
                            {entry.profileName}
                          </span>
                        )}
                      </div>
                      <div className="trash-row-actions">
                        <button
                          className="mini-action-btn"
                          title="Restore back to Chats"
                          onClick={() => onRestoreChat(entry)}
                        >
                          <RotateCcw size={11} /> Restore
                        </button>
                        {isConfirming ? (
                          <button
                            className="mini-action-btn danger active"
                            title="Click again to permanently delete local files from disk"
                            onClick={() => {
                              setConfirmDeleteKey(null);
                              onPermanentDeleteChat(entry);
                            }}
                          >
                            Delete?
                          </button>
                        ) : (
                          <button
                            className="mini-action-btn danger"
                            title="Delete permanently from disk right now"
                            onClick={() => setConfirmDeleteKey(entry.key)}
                          >
                            <Trash2 size={11} />
                          </button>
                        )}
                      </div>
                    </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Floating Cross-Account Claude History Resume Menu */}
      {historyRowMenu && (
        <div
          ref={historyRowMenuRef}
          className="term-context-menu hist-row-menu"
          role="menu"
          style={{ left: historyRowMenu.x, top: historyRowMenu.y, width: 220 }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {(() => {
            const it = historyRowMenu.item;
            const pinned = pinnedChatSet.has(`${it.tool}:${it.id}`);
            const close = () => setHistoryRowMenu(null);
            return (
              <>
                <button className="ctx-item" role="menuitem" onClick={() => { close(); onResumeHistory(it); }}>
                  <span className="ctx-item-left"><History size={13} /> Resume</span>
                </button>
                <button
                  className="ctx-item"
                  role="menuitem"
                  onClick={() => { close(); onResumeHistory(it, { inNewPane: true }); }}
                >
                  <span className="ctx-item-left"><Columns2 size={13} /> Open in split pane</span>
                </button>
                {it.tool === 'claude' && (
                  <button
                    className="ctx-item"
                    role="menuitem"
                    onClick={() => { close(); onResumeHistory(it, { fork: true }); }}
                  >
                    <span className="ctx-item-left"><GitFork size={13} /> Fork session</span>
                  </button>
                )}
                {it.tool === 'claude' && profiles.length > 1 && (
                  <button
                    className="ctx-item"
                    role="menuitem"
                    onClick={() => { close(); openHistoryAccountPicker(it, historyRowMenu.x, historyRowMenu.y); }}
                  >
                    <span className="ctx-item-left"><KeyRound size={13} /> Resume with account…</span>
                  </button>
                )}
                <div className="dropdown-sep" />
                <button className="ctx-item" role="menuitem" onClick={() => { close(); onTogglePinChat(it); }}>
                  <span className="ctx-item-left">
                    {pinned ? <PinOff size={13} /> : <Pin size={13} />} {pinned ? 'Unpin' : 'Pin to top'}
                  </span>
                </button>
                <button
                  className="ctx-item"
                  role="menuitem"
                  onClick={() => { close(); startRenameChat(it, historyRowMenu.shownTitle); }}
                >
                  <span className="ctx-item-left"><Pencil size={13} /> Rename</span>
                </button>
                <div className="dropdown-sep" />
                <button className="ctx-item danger" role="menuitem" onClick={() => { close(); onTrashChat(it); }}>
                  <span className="ctx-item-left"><Trash2 size={13} /> Move to Trash</span>
                  <span className="ctx-kbd">14 days</span>
                </button>
              </>
            );
          })()}
        </div>
      )}
      {historyAcctMenu && (
        <div
          ref={historyAcctMenuRef}
          className="term-context-menu history-account-menu"
          style={{ left: historyAcctMenu.x, top: historyAcctMenu.y, width: 240 }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="dropdown-header">Resume Chat With Account</div>
          {profiles.map((p) => {
            const isOrig = p.id === historyAcctMenu.item.profileId;
            return (
              <div key={p.id} className="history-acct-row">
                <button
                  className="ctx-item"
                  style={{ flex: 1 }}
                  onClick={() => {
                    onResumeHistory(historyAcctMenu.item, { profileId: p.id });
                    setHistoryAcctMenu(null);
                  }}
                >
                  <span className="ctx-item-left">
                    <span className="color-dot" style={{ background: p.color }} />
                    <span>{p.name}</span>
                  </span>
                  {isOrig && <span className="ctx-kbd">Original</span>}
                </button>
                <button
                  className="mini-action-btn"
                  title={`Split pane with ${p.name}`}
                  onClick={() => {
                    onResumeHistory(historyAcctMenu.item, { profileId: p.id, inNewPane: true });
                    setHistoryAcctMenu(null);
                  }}
                >
                  <Columns2 size={11} />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </aside>
  );
};
