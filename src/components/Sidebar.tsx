import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  Columns2,
  Copy,
  FileSearch,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderTree,
  GitBranch,
  GitFork,
  Globe,
  History,
  KeyRound,
  Layers,
  LayoutGrid,
  Loader2,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  SlidersHorizontal,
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
  WorkspaceFolder,
  WorkspacePreset,
} from '../shared/types';
import { AgyIcon, ClaudeIcon, ShellIcon, ToolLogo } from './ToolIcons';
import { FileTreePanel } from './FileTreePanel';
import { GitPanel } from './GitPanel';
import { PresetsPanel } from './PresetsPanel';

export type SidebarView = 'history' | 'folders' | 'files' | 'git' | 'sessions' | 'presets';

interface SidebarProps {
  width: number;
  activeView: SidebarView;
  onChangeView: (view: SidebarView) => void;
  folders: WorkspaceFolder[];
  selectedFolder: string | null;
  selectedFolderGit: GitFolderStatus | null;
  historyItems: HistoryItem[];
  sessions: TerminalSession[];
  visibleSessionIds: Set<string>;
  profiles: ClaudeProfile[];
  activeProfile: ClaudeProfile;
  presets: WorkspacePreset[];
  isScanning: boolean;
  onSelectFolder: (folderPath: string | null) => void;
  onAddFolder: () => void;
  onTogglePin: (folderPath: string, currentlyPinned: boolean) => void;
  onOpenExplorer: (folderPath: string) => void;
  onOpenFileInTab: (filePath: string) => void;
  onPastePathToTerminal: (filePath: string) => void;
  onOpenGitDiffTab: (cwd: string, initialFile?: string) => void;
  onRefreshHistory: () => void;
  onRefreshGit: () => void;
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
  onFocusSession: (sessionId: string) => void;
  onTerminateSession: (sessionId: string) => void;
  onSaveCurrentAsPreset: (name: string) => void;
  onLaunchPreset: (preset: WorkspacePreset) => void;
  onDeletePreset: (id: string) => void;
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

function formatParentPath(fullPath: string): string {
  if (!fullPath) return '';
  const parts = fullPath.replace(/[\\/]+$/, '').split(/[\\/]/);
  if (parts.length <= 2) return fullPath;
  return parts.slice(Math.max(0, parts.length - 3), parts.length - 1).join(' / ');
}

export const Sidebar: React.FC<SidebarProps> = ({
  width,
  activeView,
  onChangeView,
  folders,
  selectedFolder,
  selectedFolderGit,
  historyItems,
  sessions,
  visibleSessionIds,
  profiles,
  activeProfile,
  presets,
  isScanning,
  onSelectFolder,
  onAddFolder,
  onTogglePin,
  onOpenExplorer,
  onOpenFileInTab,
  onPastePathToTerminal,
  onOpenGitDiffTab,
  onRefreshHistory,
  onRefreshGit,
  onLaunchNew,
  onLaunchDual,
  onResumeHistory,
  onFocusSession,
  onTerminateSession,
  onSaveCurrentAsPreset,
  onLaunchPreset,
  onDeletePreset,
}) => {
  const [folderQuery, setFolderQuery] = useState('');
  const [historyQuery, setHistoryQuery] = useState('');
  const [fullTextMode, setFullTextMode] = useState(false);
  const [fullTextHits, setFullTextHits] = useState<FullTextSearchHit[]>([]);
  const [fullTextSearching, setFullTextSearching] = useState(false);

  const [toolFilter, setToolFilter] = useState<'all' | 'claude' | 'agy'>('all');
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

  // Full-text deep search inside local Claude .jsonl transcripts & AGY summaries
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
    }, 240);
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

  const filteredHistory = useMemo(() => {
    const q = historyQuery.trim().toLowerCase();
    return historyItems.filter((item) => {
      if (!showingAllFolders && selectedFolder) {
        if (item.cwd.toLowerCase() !== selectedFolder.toLowerCase()) return false;
      }
      if (toolFilter !== 'all' && item.tool !== toolFilter) return false;
      if (q) {
        const hay = `${item.title} ${item.preview || ''} ${item.cwd} ${item.profileName || ''} ${item.gitBranch || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [historyItems, selectedFolder, showingAllFolders, toolFilter, historyQuery]);

  const filteredFullTextHits = useMemo(() => {
    if (toolFilter === 'all') return fullTextHits;
    return fullTextHits.filter((h) => h.item.tool === toolFilter);
  }, [fullTextHits, toolFilter]);

  const totalCounts = useMemo(() => {
    let claude = 0;
    let agy = 0;
    for (const item of historyItems) {
      if (item.tool === 'claude') claude++;
      else agy++;
    }
    return { claude, agy };
  }, [historyItems]);

  const buildExtraArgs = (tool: ToolKind): string[] => {
    const args: string[] = [];
    if (tool === 'claude') {
      if (claudePermMode) args.push('--permission-mode', claudePermMode);
      if (claudeEffort) args.push('--effort', claudeEffort);
    } else if (tool === 'agy') {
      if (agyMode) args.push('--mode', agyMode);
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

  const railItems: Array<{
    id: SidebarView;
    label: string;
    icon: React.ReactNode;
    badge?: number;
    attention?: boolean;
  }> = [
    { id: 'history', label: 'Chat History', icon: <History size={16} /> },
    { id: 'folders', label: 'Folders', icon: <Folder size={16} /> },
    { id: 'files', label: 'Project Files', icon: <FolderTree size={16} /> },
    {
      id: 'git',
      label: 'Git & Worktrees',
      icon: <GitBranch size={16} />,
      badge: gitDirtyCount > 0 ? gitDirtyCount : undefined,
    },
    {
      id: 'sessions',
      label: 'Active Sessions',
      icon: <Layers size={16} />,
      badge: sessions.length > 0 ? sessions.length : undefined,
      attention: waitingCount > 0,
    },
    { id: 'presets', label: 'Workspace Presets', icon: <LayoutGrid size={16} /> },
  ];

  const isDeepSearchActive = fullTextMode && historyQuery.trim().length >= 2;

  return (
    <aside className="sidebar-shell" style={{ width }}>
      {/* Far-Left Architectural Activity Rail (44px) */}
      <nav className="activity-rail" aria-label="Sidebar views">
        {railItems.map((nav) => (
          <button
            key={nav.id}
            className={`rail-btn ${activeView === nav.id ? 'active' : ''}`}
            onClick={() => onChangeView(nav.id)}
            title={nav.label}
          >
            {nav.icon}
            {nav.badge !== undefined && (
              <span className={`rail-badge ${nav.attention ? 'attention' : ''}`}>
                {nav.badge > 99 ? '99' : nav.badge}
              </span>
            )}
          </button>
        ))}
      </nav>

      {/* Main Minimalist Inspector Column */}
      <div className="sidebar-inspector">
        {/* Compact Workspace Header + 1-Row Launch Strip */}
        <div className="workspace-bar">
          <div className="workspace-bar-top">
            <button
              className="workspace-picker-btn"
              onClick={() => onChangeView(activeView === 'folders' ? 'history' : 'folders')}
              title={
                selectedFolder
                  ? `${selectedFolder}\nClick to switch folder`
                  : 'All folders · Click to select a workspace folder'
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
                  title={`Branch: ${selectedFolderGit.branch} — Click to open Git Diff tab`}
                  onClick={() => onOpenGitDiffTab(selectedFolder)}
                >
                  <GitBranch size={11} />
                  <span>{selectedFolderGit.branch}</span>
                  {gitDirtyCount > 0 && <span className="git-dirty-count">{gitDirtyCount}</span>}
                </button>
              )}
              {selectedFolder ? (
                <button
                  className="icon-btn sm"
                  title="Open Folder in Explorer"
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

          {/* Slim Single-Row Launch Strip */}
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
              className="launch-btn icon-compact"
              title="Launch Claude + AGY Side-by-Side"
              onClick={() => onLaunchDual(launchCwd)}
            >
              <Zap size={12} />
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
                <span>Extra Args</span>
                <input
                  value={customArgs}
                  onChange={(e) => setCustomArgs(e.target.value)}
                  placeholder="--model opus"
                  style={{ width: 120 }}
                />
              </div>
            </div>
          )}
        </div>

        {/* VIEW 1: Unified Chat History + Full-Text Search */}
        {activeView === 'history' && (
          <div className="sidebar-panel-body">
            <div className="sidebar-toolbar">
              <div className="search-box" style={{ flex: 1 }}>
                {fullTextSearching ? (
                  <Loader2 size={13} className="spin" color="var(--accent-primary)" />
                ) : (
                  <Search size={13} color="var(--text-muted)" />
                )}
                <input
                  value={historyQuery}
                  onChange={(e) => setHistoryQuery(e.target.value)}
                  placeholder={fullTextMode ? 'Search inside all messages...' : 'Filter chats...'}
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
                    ? 'Full-Text Message Search ON (searches inside .jsonl transcripts)'
                    : 'Toggle Full-Text Message Search (0 extra tokens)'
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
                <RefreshCw size={13} className={isScanning ? 'spin' : ''} />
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
                    <FileSearch size={20} color="var(--text-muted)" />
                    <div>No message matches for "{historyQuery.trim()}".</div>
                  </div>
                ) : (
                  filteredFullTextHits.map((hit) => {
                    const item = hit.item;
                    return (
                      <div
                        key={`ft-${item.tool}-${item.profileId || 'agy'}-${item.id}`}
                        className="hist-row"
                        onClick={() => onResumeHistory(item)}
                        title={`${item.title}\n${item.cwd}`}
                      >
                        <div className="hist-row-top">
                          <ToolLogo tool={item.tool} size={12} />
                          <span className="hist-row-title">{item.title}</span>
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
                  <History size={20} color="var(--text-muted)" />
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
                filteredHistory.slice(0, 150).map((item) => (
                  <div
                    key={`${item.tool}-${item.profileId || 'agy'}-${item.id}`}
                    className="hist-row"
                    onClick={() => onResumeHistory(item)}
                    onContextMenu={(e) => {
                      if (item.tool === 'claude' && profiles.length > 1) {
                        e.preventDefault();
                        e.stopPropagation();
                        openHistoryAccountPicker(item, e.clientX, e.clientY);
                      }
                    }}
                    title={`${item.title}${item.preview ? `\n\n${item.preview}` : ''}\n${item.cwd || ''}`}
                  >
                    <div className="hist-row-top">
                      <ToolLogo tool={item.tool} size={12} />
                      <span className="hist-row-title">{item.title}</span>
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
                          className="mini-action-btn"
                          title="Copy Session ID"
                          onClick={() => navigator.clipboard.writeText(item.id).catch(() => {})}
                        >
                          <Copy size={11} />
                        </button>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* VIEW 2: Folders Directory */}
        {activeView === 'folders' && (
          <div className="sidebar-panel-body">
            <div className="sidebar-toolbar">
              <div className="search-box" style={{ flex: 1 }}>
                <Search size={13} color="var(--text-muted)" />
                <input
                  value={folderQuery}
                  onChange={(e) => setFolderQuery(e.target.value)}
                  placeholder="Filter folders..."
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
                    onChangeView('history');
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

                return (
                  <div
                    key={folder.path}
                    className={`folder-row ${isSelected ? 'selected' : ''}`}
                    onClick={() => {
                      setShowAllFoldersHistory(false);
                      onSelectFolder(folder.path);
                      onChangeView('history');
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

        {/* VIEW 3: Project File Tree */}
        {activeView === 'files' && (
          <FileTreePanel
            rootPath={selectedFolder}
            onOpenFileInTab={onOpenFileInTab}
            onPastePathToTerminal={onPastePathToTerminal}
            onOpenExplorer={onOpenExplorer}
          />
        )}

        {/* VIEW 4: Git Changes & Worktrees */}
        {activeView === 'git' && (
          <GitPanel
            cwd={selectedFolder}
            onOpenGitDiffTab={onOpenGitDiffTab}
            onLaunchInPath={(tool, targetPath) =>
              onLaunchNew({ tool, cwd: targetPath, inNewPane: true })
            }
            onSelectFolder={(p) => {
              onSelectFolder(p);
              onChangeView('history');
            }}
            onRefreshGitStatus={onRefreshGit}
          />
        )}

        {/* VIEW 5: Active Open Sessions */}
        {activeView === 'sessions' && (
          <div className="sidebar-panel-body">
            <div className="sidebar-section-bar">
              <span>Active Sessions ({sessions.length})</span>
            </div>
            <div className="scroll-list flat-list">
              {sessions.length === 0 ? (
                <div className="sidebar-empty-state">
                  <Layers size={20} color="var(--text-muted)" />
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
                        title="Terminate Session"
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
        )}

        {/* VIEW 6: Saved Workspace Presets */}
        {activeView === 'presets' && (
          <PresetsPanel
            presets={presets}
            visiblePaneCount={visibleSessionIds.size}
            selectedFolder={selectedFolder}
            onSaveCurrentAsPreset={onSaveCurrentAsPreset}
            onLaunchPreset={onLaunchPreset}
            onDeletePreset={onDeletePreset}
          />
        )}
      </div>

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
