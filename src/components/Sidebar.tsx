import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  Columns2,
  FileSearch,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  GitFork,
  Globe,
  History,
  KeyRound,
  Layers,
  Loader2,
  Pencil,
  Pin,
  PinOff,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import type {
  ClaudeProfile,
  FullTextSearchHit,
  GitFolderStatus,
  HistoryItem,
  TerminalSession,
  ToolKind,
  TrashedChatEntry,
  WorkspaceFolder,
} from '../shared/types';
import { AgyIcon, ClaudeIcon, CodexIcon, ShellIcon, ToolLogo } from './ToolIcons';

interface SidebarProps {
  width: number;
  folders: WorkspaceFolder[];
  selectedFolder: string | null;
  selectedFolderGit: GitFolderStatus | null;
  historyItems: HistoryItem[];
  sessions: TerminalSession[];
  visibleSessionIds: Set<string>;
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
}

type SidebarView = 'history' | 'sessions' | 'trash' | 'folders';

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

export const Sidebar: React.FC<SidebarProps> = ({
  width,
  folders,
  selectedFolder,
  selectedFolderGit,
  historyItems,
  sessions,
  visibleSessionIds,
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
}) => {
  const [activeView, setActiveView] = useState<SidebarView>('history');
  const [folderQuery, setFolderQuery] = useState('');
  const [historyQuery, setHistoryQuery] = useState('');
  const [fullTextMode, setFullTextMode] = useState(false);
  const [fullTextHits, setFullTextHits] = useState<FullTextSearchHit[]>([]);
  const [fullTextSearching, setFullTextSearching] = useState(false);
  const [renamingKey, setRenamingKey] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  // 2-click inline confirmations for permanent deletion
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [confirmEmptyTrash, setConfirmEmptyTrash] = useState(false);

  const [toolFilter, setToolFilter] = useState<'all' | 'claude' | 'agy' | 'codex'>('all');
  const [showAllFoldersHistory, setShowAllFoldersHistory] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [claudeMenuOpen, setClaudeMenuOpen] = useState(false);
  const claudeMenuRef = useRef<HTMLDivElement | null>(null);
  const [historyAcctMenu, setHistoryAcctMenu] = useState<{
    item: HistoryItem;
    x: number;
    y: number;
  } | null>(null);
  const historyAcctMenuRef = useRef<HTMLDivElement | null>(null);

  const [flagsOpen, setFlagsOpen] = useState(false);
  const [claudePermMode, setClaudePermMode] = useState('');
  const [claudeEffort, setClaudeEffort] = useState('');
  const [agyMode, setAgyMode] = useState('');
  const [codexMode, setCodexMode] = useState('');
  const [customArgs, setCustomArgs] = useState('');

  useEffect(() => {
    const t = setInterval(() => setNowTick(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!claudeMenuOpen && !historyAcctMenu) return;
    const onDown = (e: MouseEvent) => {
      if (claudeMenuRef.current && !claudeMenuRef.current.contains(e.target as Node)) {
        setClaudeMenuOpen(false);
      }
      if (historyAcctMenuRef.current && !historyAcctMenuRef.current.contains(e.target as Node)) {
        setHistoryAcctMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setClaudeMenuOpen(false);
        setHistoryAcctMenu(null);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [claudeMenuOpen, historyAcctMenu]);

  const showingAllFolders = selectedFolder === null || showAllFoldersHistory;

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

  const getAlias = (item: HistoryItem) => chatAliases[`${item.tool}:${item.id}`] || '';

  const filteredHistory = useMemo(() => {
    const q = historyQuery.trim().toLowerCase();
    const list = historyItems.filter((item) => {
      if (!showingAllFolders && selectedFolder) {
        if (item.cwd.toLowerCase() !== selectedFolder.toLowerCase()) return false;
      }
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
  }, [historyItems, chatAliases, pinnedChatSet, selectedFolder, showingAllFolders, toolFilter, historyQuery]);

  const startRenameChat = (item: HistoryItem) => {
    const key = `${item.tool}:${item.id}`;
    setRenamingKey(key);
    setRenameDraft(chatAliases[key] || item.title);
  };

  const commitRenameChat = (item: HistoryItem) => {
    const clean = renameDraft.trim();
    onSetChatAlias(item, clean === item.title ? '' : clean);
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

  const gitDirtyCount =
    (selectedFolderGit?.staged || 0) +
    (selectedFolderGit?.modified || 0) +
    (selectedFolderGit?.untracked || 0);

  const waitingCount = sessions.filter((s) => s.status === 'waiting').length;
  const launchCwd = selectedFolder || '';
  const showAnyInFolderList =
    !folderQuery.trim() || 'any all folders'.includes(folderQuery.trim().toLowerCase());
  const isDeepSearchActive = fullTextMode && historyQuery.trim().length >= 2;

  return (
    <aside className="sidebar-shell pure-terminal" style={{ width }}>
      {/* Top Workspace Selector + Minimal Launch Row */}
      <div className="workspace-bar">
        <div className="workspace-bar-top">
          <button
            className="workspace-picker-btn"
            onClick={() => setActiveView((v) => (v === 'folders' ? 'history' : 'folders'))}
            title={
              selectedFolder
                ? `${selectedFolder}\nClick to switch folder`
                : 'All folders · Click to select a folder'
            }
          >
            {selectedFolder ? (
              <FolderOpen size={14} color="var(--text-secondary)" style={{ flexShrink: 0 }} />
            ) : (
              <Globe size={14} color="var(--text-secondary)" style={{ flexShrink: 0 }} />
            )}
            <span className="workspace-picker-name">
              {selectedFolder ? selectedFolderObj?.name || selectedFolder : 'Any'}
            </span>
            <ChevronDown
              size={12}
              color="var(--text-muted)"
              style={{
                transform: activeView === 'folders' ? 'rotate(180deg)' : 'none',
                transition: 'transform 0.14s ease',
                flexShrink: 0,
              }}
            />
          </button>

          <div className="workspace-bar-tools">
            {selectedFolder && selectedFolderGit?.isRepo && (
              <button
                className={`git-chip-mini ${selectedFolderGit.dirty ? 'dirty' : ''}`}
                title={`Branch: ${selectedFolderGit.branch} (Click for diff)`}
                onClick={() => onOpenGitDiffTab(selectedFolder)}
              >
                <GitBranch size={10} />
                <span>{selectedFolderGit.branch}</span>
                {gitDirtyCount > 0 && <span className="git-dirty-count">{gitDirtyCount}</span>}
              </button>
            )}
            {selectedFolder ? (
              <button
                className="icon-btn sm"
                title="Open in Explorer"
                onClick={() => onOpenExplorer(selectedFolder)}
              >
                <FolderOpen size={13} />
              </button>
            ) : (
              <button className="icon-btn sm" title="Pin a Folder" onClick={onAddFolder}>
                <FolderPlus size={13} />
              </button>
            )}
            <button
              className={`icon-btn sm ${flagsOpen ? 'active' : ''}`}
              title="Launch CLI Flags"
              onClick={() => setFlagsOpen((v) => !v)}
            >
              <SlidersHorizontal size={13} />
            </button>
          </div>
        </div>

        <div className="launch-strip">
          <div className="split-launch-wrap" ref={claudeMenuRef} style={{ flex: 1 }}>
            <button
              className="launch-btn"
              style={{ flex: 1 }}
              title={`Start Claude Code (${activeProfile.name})`}
              onClick={() =>
                onLaunchNew({
                  tool: 'claude',
                  cwd: launchCwd,
                  extraArgs: buildExtraArgs('claude'),
                })
              }
            >
              <ClaudeIcon size={12} className="tool-svg-claude" />
              <span>Claude</span>
            </button>
            {profiles.length > 1 && (
              <button
                className="launch-btn split-caret"
                title="Launch with specific Claude account"
                onClick={() => setClaudeMenuOpen((v) => !v)}
              >
                <ChevronDown size={11} />
              </button>
            )}
            {claudeMenuOpen && (
              <div className="dropdown-menu" style={{ top: 'calc(100% + 4px)', left: 0, minWidth: 210 }}>
                <div className="dropdown-header">Launch with Account</div>
                {profiles.map((p) => (
                  <button
                    key={p.id}
                    className="dropdown-item"
                    onClick={() => {
                      setClaudeMenuOpen(false);
                      onLaunchNew({
                        tool: 'claude',
                        cwd: launchCwd,
                        profileId: p.id,
                        extraArgs: buildExtraArgs('claude'),
                      });
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                      <span className="color-dot" style={{ background: p.color }} />
                      {p.name}
                    </span>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {p.hasCredentials ? 'Ready' : 'Login'}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            className="launch-btn"
            title="Start AGY session"
            onClick={() =>
              onLaunchNew({
                tool: 'agy',
                cwd: launchCwd,
                extraArgs: buildExtraArgs('agy'),
              })
            }
          >
            <AgyIcon size={12} className="tool-svg-agy" />
            <span>AGY</span>
          </button>

          <button
            className="launch-btn"
            title="Start OpenAI Codex CLI session"
            onClick={() =>
              onLaunchNew({
                tool: 'codex',
                cwd: launchCwd,
                extraArgs: buildExtraArgs('codex'),
              })
            }
          >
            <CodexIcon size={12} className="tool-svg-codex" />
            <span>Codex</span>
          </button>

          <button
            className="launch-btn icon-compact"
            title="New PowerShell Terminal"
            onClick={() => onLaunchNew({ tool: 'shell', cwd: launchCwd })}
          >
            <ShellIcon size={12} className="tool-svg-shell" />
          </button>
        </div>

        {flagsOpen && (
          <div className="launch-flags-drawer">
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
          </div>
        )}
      </div>

      {/* Ultra-Clean Terminal Switcher: Chats | Active | Trash */}
      <div className="sidebar-mode-tabs">
        <button
          className={`sidebar-mode-tab ${activeView === 'history' ? 'active' : ''}`}
          onClick={() => setActiveView('history')}
        >
          <History size={12} />
          <span>Chats</span>
          <span className="sidebar-mode-count">{filteredHistory.length}</span>
        </button>
        <button
          className={`sidebar-mode-tab ${activeView === 'sessions' ? 'active' : ''}`}
          onClick={() => setActiveView('sessions')}
        >
          <Layers size={12} />
          <span>Active</span>
          <span className={`sidebar-mode-count ${waitingCount > 0 ? 'attention' : ''}`}>
            {sessions.length}
          </span>
        </button>
        <button
          className={`sidebar-mode-tab ${activeView === 'trash' ? 'active' : ''}`}
          onClick={() => {
            setConfirmDeleteKey(null);
            setConfirmEmptyTrash(false);
            setActiveView('trash');
          }}
          title="Deleted chats (kept 14 days before permanent disk deletion)"
        >
          <Trash2 size={12} />
          <span>Trash</span>
          {trashedChats.length > 0 && (
            <span className="sidebar-mode-count">{trashedChats.length}</span>
          )}
        </button>
      </div>

      {/* VIEW: Chat History + Pin + Rename + Full-Text Search + Soft Delete */}
      {activeView === 'history' && (
        <div className="sidebar-panel-body">
          <div className="sidebar-toolbar">
            <div className="search-box" style={{ flex: 1 }}>
              {fullTextSearching ? (
                <Loader2 size={12} className="spin" color="var(--accent-primary)" />
              ) : (
                <Search size={12} color="var(--text-muted)" />
              )}
              <input
                value={historyQuery}
                onChange={(e) => setHistoryQuery(e.target.value)}
                placeholder={fullTextMode ? 'Search message text...' : 'Search chats...'}
              />
              {historyQuery && (
                <button className="inline-clear-btn" onClick={() => setHistoryQuery('')}>
                  <X size={12} />
                </button>
              )}
            </div>
            <button
              className={`icon-btn sm ${fullTextMode ? 'active' : ''}`}
              title={
                fullTextMode
                  ? 'Full-Text Message Search ON'
                  : 'Search inside past message transcripts (0 extra tokens)'
              }
              onClick={() => setFullTextMode((v) => !v)}
            >
              <FileSearch size={13} />
            </button>
            <button
              className="icon-btn sm"
              title="Refresh History"
              onClick={onRefreshHistory}
              disabled={isScanning}
            >
              <RefreshCw size={12} className={isScanning ? 'spin' : ''} />
            </button>
          </div>

          <div className="sidebar-filter-row">
            <div className="segmented-pills">
              <button
                className={`seg-pill ${toolFilter === 'all' ? 'active' : ''}`}
                onClick={() => setToolFilter('all')}
              >
                All
              </button>
              <button
                className={`seg-pill ${toolFilter === 'claude' ? 'active' : ''}`}
                onClick={() => setToolFilter('claude')}
              >
                Claude
              </button>
              <button
                className={`seg-pill ${toolFilter === 'agy' ? 'active' : ''}`}
                onClick={() => setToolFilter('agy')}
              >
                AGY
              </button>
              <button
                className={`seg-pill ${toolFilter === 'codex' ? 'active' : ''}`}
                onClick={() => setToolFilter('codex')}
              >
                Codex
              </button>
            </div>

            {selectedFolder && (
              <button
                className={`scope-toggle-btn ${showAllFoldersHistory ? 'active' : ''}`}
                onClick={() => setShowAllFoldersHistory((v) => !v)}
                title="Toggle between current folder and all folders"
              >
                {showAllFoldersHistory ? 'Any' : 'Folder'}
              </button>
            )}
          </div>

          <div className="scroll-list flat-list">
            {isDeepSearchActive ? (
              filteredFullTextHits.length === 0 && !fullTextSearching ? (
                <div className="sidebar-empty-state">
                  <FileSearch size={18} color="var(--text-muted)" />
                  <div>No message matches for "{historyQuery.trim()}".</div>
                </div>
              ) : (
                filteredFullTextHits.map((hit) => {
                  const item = hit.item;
                  const alias = getAlias(item);
                  return (
                    <div
                      key={`ft-${item.tool}-${item.profileId || 'default'}-${item.id}`}
                      className="hist-row"
                      onClick={() => onResumeHistory(item)}
                      title={`${alias ? `${alias}\nOriginal: ${item.title}` : item.title}\n${item.cwd}`}
                    >
                      <div className="hist-row-top">
                        <ToolLogo tool={item.tool} size={12} />
                        <span className={`hist-row-title ${alias ? 'aliased' : ''}`}>
                          {alias || item.title}
                        </span>
                        <span className="hist-row-time">
                          {formatRelativeTime(item.updatedAt, nowTick)}
                        </span>
                      </div>
                      <div className="hist-row-snippet">{hit.snippet}</div>
                      <div className="hist-row-meta">
                        {item.cwd && <span>{item.cwd.split('\\').pop()}</span>}
                        {item.profileName && profiles.length > 1 && (
                          <span className="inline-dot-meta">
                            <span
                              className="color-dot"
                              style={{ background: item.profileColor || '#d49a6a' }}
                            />
                            {item.profileName}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })
              )
            ) : filteredHistory.length === 0 ? (
              <div className="sidebar-empty-state">
                <History size={18} color="var(--text-muted)" />
                <div>
                  {selectedFolder && !showingAllFolders
                    ? 'No past chats in this folder.'
                    : 'No matching chats.'}
                </div>
                {!showingAllFolders && historyItems.length > 0 && (
                  <button className="btn sm" onClick={() => onSelectFolder(null)}>
                    Show All ({historyItems.length})
                  </button>
                )}
              </div>
            ) : (
              filteredHistory.slice(0, 150).map((item) => {
                const chatKey = `${item.tool}:${item.id}`;
                const alias = getAlias(item);
                const isPinned = pinnedChatSet.has(chatKey);
                const isRenaming = renamingKey === chatKey;
                return (
                  <div
                    key={`${item.tool}-${item.profileId || 'default'}-${item.id}`}
                    className={`hist-row ${isPinned ? 'pinned' : ''}`}
                    onClick={() => {
                      if (!isRenaming) onResumeHistory(item);
                    }}
                    onContextMenu={(e) => {
                      if (item.tool === 'claude' && profiles.length > 1) {
                        e.preventDefault();
                        e.stopPropagation();
                        openHistoryAccountPicker(item, e.clientX, e.clientY);
                      }
                    }}
                    title={`${alias ? `${alias}\nOriginal: ${item.title}` : item.title}${
                      item.preview ? `\n\n${item.preview}` : ''
                    }\n${item.cwd || ''}`}
                  >
                    <div className="hist-row-top">
                      <ToolLogo tool={item.tool} size={12} />
                      {isPinned && (
                        <Pin size={10} color="var(--accent-primary)" style={{ flexShrink: 0 }} />
                      )}
                      {isRenaming ? (
                        <input
                          className="hist-rename-input"
                          autoFocus
                          value={renameDraft}
                          placeholder="Custom chat alias (empty = reset)"
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          onBlur={() => commitRenameChat(item)}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              commitRenameChat(item);
                            } else if (e.key === 'Escape') {
                              e.preventDefault();
                              setRenamingKey(null);
                            }
                          }}
                        />
                      ) : (
                        <span className={`hist-row-title ${alias ? 'aliased' : ''}`}>
                          {alias || item.title}
                        </span>
                      )}
                      <span className="hist-row-time">
                        {formatRelativeTime(item.updatedAt, nowTick)}
                      </span>
                    </div>

                    <div className="hist-row-bottom">
                      <div className="hist-row-meta">
                        {item.tool === 'claude' && item.profileName && profiles.length > 1 && (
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
                            <span
                              className="color-dot"
                              style={{ background: item.profileColor || '#d49a6a' }}
                            />
                            {item.profileName}
                          </button>
                        )}
                        {showingAllFolders && item.cwd && (
                          <span className="meta-folder">{item.cwd.split('\\').pop()}</span>
                        )}
                        {item.gitBranch && (
                          <span className="meta-branch">
                            <GitBranch size={10} /> {item.gitBranch}
                          </span>
                        )}
                        {item.messageCount ? <span>{item.messageCount}m</span> : null}
                      </div>

                      <div className="hist-row-actions" onClick={(e) => e.stopPropagation()}>
                        <button
                          className={`mini-action-btn ${isPinned ? 'active' : ''}`}
                          title={isPinned ? 'Unpin chat' : 'Pin chat to top'}
                          onClick={() => onTogglePinChat(item)}
                        >
                          {isPinned ? <PinOff size={11} /> : <Pin size={11} />}
                        </button>
                        <button
                          className="mini-action-btn"
                          title={alias ? 'Edit / Clear custom alias' : 'Rename / Set alias'}
                          onClick={() => startRenameChat(item)}
                        >
                          <Pencil size={11} />
                        </button>
                        <button
                          className="mini-action-btn"
                          title="Open in split pane"
                          onClick={() => onResumeHistory(item, { inNewPane: true })}
                        >
                          <Columns2 size={11} />
                        </button>
                        {item.tool === 'claude' && profiles.length > 1 && (
                          <button
                            className="mini-action-btn"
                            title="Resume with another Claude account"
                            onClick={(e) => {
                              const r = e.currentTarget.getBoundingClientRect();
                              openHistoryAccountPicker(item, r.left - 80, r.bottom + 4);
                            }}
                          >
                            <KeyRound size={11} />
                          </button>
                        )}
                        {item.tool === 'claude' && (
                          <button
                            className="mini-action-btn"
                            title="Fork session"
                            onClick={() => onResumeHistory(item, { fork: true })}
                          >
                            <GitFork size={11} />
                          </button>
                        )}
                        <button
                          className="mini-action-btn danger"
                          title="Move to Trash (auto-deletes after 14 days)"
                          onClick={() => onTrashChat(item)}
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* VIEW: Inline Workspace Folder Picker */}
      {activeView === 'folders' && (
        <div className="sidebar-panel-body">
          <div className="sidebar-toolbar">
            <div className="search-box" style={{ flex: 1 }}>
              <Search size={12} color="var(--text-muted)" />
              <input
                autoFocus
                value={folderQuery}
                onChange={(e) => setFolderQuery(e.target.value)}
                placeholder="Switch folder..."
              />
              {folderQuery && (
                <button className="inline-clear-btn" onClick={() => setFolderQuery('')}>
                  <X size={12} />
                </button>
              )}
            </div>
            <button className="btn sm" title="Pin a folder" onClick={onAddFolder}>
              <FolderPlus size={12} /> Add
            </button>
          </div>

          <div className="scroll-list flat-list">
            {showAnyInFolderList && (
              <div
                className={`folder-row ${selectedFolder === null ? 'selected' : ''}`}
                onClick={() => {
                  setShowAllFoldersHistory(false);
                  onSelectFolder(null);
                  setActiveView('history');
                }}
              >
                <Globe
                  size={14}
                  color={selectedFolder === null ? 'var(--accent-primary)' : 'var(--text-muted)'}
                  style={{ flexShrink: 0 }}
                />
                <div className="folder-row-info">
                  <div className="folder-row-name">Any</div>
                  <div className="folder-row-meta">
                    All folders · {totalCounts.claude} Claude · {totalCounts.agy} AGY
                    {totalCounts.codex > 0 ? ` · ${totalCounts.codex} Codex` : ''}
                  </div>
                </div>
              </div>
            )}

            {filteredFolders.map((folder) => {
              const isSelected = selectedFolder?.toLowerCase() === folder.path.toLowerCase();
              const liveInFolder = activeSessionsByFolder.get(folder.path.toLowerCase()) || [];
              const hasWaiting = liveInFolder.some((s) => s.status === 'waiting');
              const hasRunning = liveInFolder.some((s) => s.status === 'running');
              const counts: string[] = [];
              if (folder.claudeCount > 0) counts.push(`${folder.claudeCount}C`);
              if (folder.agyCount > 0) counts.push(`${folder.agyCount}A`);
              if ((folder.codexCount || 0) > 0) counts.push(`${folder.codexCount}X`);

              return (
                <div
                  key={folder.path}
                  className={`folder-row ${isSelected ? 'selected' : ''}`}
                  onClick={() => {
                    setShowAllFoldersHistory(false);
                    onSelectFolder(folder.path);
                    setActiveView('history');
                  }}
                  title={folder.path}
                >
                  {isSelected ? (
                    <FolderOpen size={14} color="var(--accent-primary)" style={{ flexShrink: 0 }} />
                  ) : (
                    <Folder size={14} color="var(--text-muted)" style={{ flexShrink: 0 }} />
                  )}
                  <div className="folder-row-info">
                    <div className="folder-row-name">
                      {folder.pinned && <Pin size={10} color="var(--accent-primary)" />}
                      <span>{folder.name}</span>
                      {liveInFolder.length > 0 && (
                        <span
                          className={`status-dot ${
                            hasWaiting ? 'waiting' : hasRunning ? 'running' : 'idle'
                          }`}
                        />
                      )}
                    </div>
                    <div className="folder-row-meta">
                      <span>{formatParentPath(folder.path) || folder.path}</span>
                      {counts.length > 0 && <span>· {counts.join(' ')}</span>}
                    </div>
                  </div>
                  <div className="folder-row-actions" onClick={(e) => e.stopPropagation()}>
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

      {/* VIEW: Active Open Sessions */}
      {activeView === 'sessions' && (() => {
        const idleCount = sessions.filter(
          (s) => s.status === 'idle' || s.status === 'exited'
        ).length;
        const activeCount = sessions.length - idleCount;
        return (
          <div className="sidebar-panel-body">
            {sessions.length > 0 && (
              <div className="sidebar-section-bar">
                <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 500 }}>
                  {activeCount} running · {idleCount} idle
                </span>
                {idleCount > 0 && (
                  <button
                    className="mini-action-btn danger"
                    title="Terminate all idle sessions to free RAM (chat history stays saved)"
                    onClick={onTerminateIdleSessions}
                  >
                    Clean Idle ({idleCount})
                  </button>
                )}
              </div>
            )}
            <div className="scroll-list flat-list">
              {sessions.length === 0 ? (
                <div className="sidebar-empty-state">
                  <Layers size={18} color="var(--text-muted)" />
                  <div>No active terminal sessions.</div>
                </div>
              ) : (
                sessions.map((sess) => {
                  const isOnScreen = visibleSessionIds.has(sess.id);
                  return (
                    <div
                      key={sess.id}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData('application/x-termdesk-session', sess.id);
                        e.dataTransfer.effectAllowed = 'move';
                      }}
                      className="folder-row"
                      onClick={() => onFocusSession(sess.id)}
                      title={`${sess.title}\n${sess.cwd}\nClick: focus · Drag: dock to pane`}
                    >
                      <span className={`status-dot ${sess.status}`} />
                      <ToolLogo tool={sess.tool} size={13} />
                      <div className="folder-row-info">
                        <div className="folder-row-name">
                          {sess.profileColor && (
                            <span
                              className="color-dot"
                              style={{ background: sess.profileColor }}
                              title={sess.profileName}
                            />
                          )}
                          <span>{sess.title}</span>
                        </div>
                        <div className="folder-row-meta">
                          <span>{sess.cwd.split('\\').pop()}</span>
                          <span>· {isOnScreen ? 'Visible' : 'Background'}</span>
                        </div>
                      </div>
                      <button
                        className="btn sm danger"
                        style={{ flexShrink: 0 }}
                        title="Terminate Session & Free RAM"
                        onClick={(e) => {
                          e.stopPropagation();
                          onTerminateSession(sess.id);
                        }}
                      >
                        End
                      </button>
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
          <div className="sidebar-section-bar">
            <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 500 }}>
              Auto-deletes after 14 days
            </span>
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
                  <button
                    className="mini-action-btn"
                    onClick={() => setConfirmEmptyTrash(false)}
                  >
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

          <div className="scroll-list flat-list">
            {trashedChats.length === 0 ? (
              <div className="sidebar-empty-state">
                <Trash2 size={18} color="var(--text-muted)" />
                <div>Trash is empty.</div>
                <div style={{ fontSize: 11 }}>
                  Deleted chats wait here for 14 days before permanent removal from disk.
                </div>
              </div>
            ) : (
              trashedChats.map((entry) => {
                const isConfirming = confirmDeleteKey === entry.key;
                return (
                  <div
                    key={entry.key}
                    className="hist-row trash-row"
                    title={`${entry.title}\n${entry.cwd}\nExpires: ${new Date(entry.expiresAt).toLocaleDateString()}`}
                  >
                    <div className="hist-row-top">
                      <ToolLogo tool={entry.tool} size={12} />
                      <span className="hist-row-title">{entry.title}</span>
                      <span className="trash-expiry-pill">
                        {formatDaysLeft(entry.expiresAt, nowTick)}
                      </span>
                    </div>
                    <div className="hist-row-bottom">
                      <div className="hist-row-meta">
                        {entry.cwd && <span className="meta-folder">{entry.cwd.split('\\').pop()}</span>}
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
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Floating Cross-Account Claude History Resume Menu */}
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
