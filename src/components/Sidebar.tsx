import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  Columns2,
  Copy,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  GitFork,
  Globe,
  History,
  KeyRound,
  Layers,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Terminal,
  X,
  Zap,
} from 'lucide-react';
import type {
  ClaudeProfile,
  GitFolderStatus,
  HistoryItem,
  TerminalSession,
  ToolKind,
  WorkspaceFolder,
} from '../shared/types';
import { AgyIcon, ClaudeIcon, ShellIcon, ToolLogo } from './ToolIcons';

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
  isScanning: boolean;
  onSelectFolder: (folderPath: string | null) => void;
  onAddFolder: () => void;
  onTogglePin: (folderPath: string, currentlyPinned: boolean) => void;
  onOpenExplorer: (folderPath: string) => void;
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
}

type SidebarView = 'history' | 'folders' | 'sessions';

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
  if (diffSec < 60) return 'just now';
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
  folders,
  selectedFolder,
  selectedFolderGit,
  historyItems,
  sessions,
  visibleSessionIds,
  profiles,
  activeProfile,
  isScanning,
  onSelectFolder,
  onAddFolder,
  onTogglePin,
  onOpenExplorer,
  onRefreshHistory,
  onRefreshGit,
  onLaunchNew,
  onLaunchDual,
  onResumeHistory,
  onFocusSession,
  onTerminateSession,
}) => {
  const [activeView, setActiveView] = useState<SidebarView>('history');
  const [folderQuery, setFolderQuery] = useState('');
  const [historyQuery, setHistoryQuery] = useState('');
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

  const showingAllFolders = selectedFolder === null || showAllFoldersHistory;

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
    !folderQuery.trim() ||
    'any all folders'.includes(folderQuery.trim().toLowerCase());

  return (
    <aside className="sidebar" style={{ width }}>
      {/* Pinned Active Workspace Card */}
      <div className="workspace-hero">
        <div className="workspace-hero-top">
          <button
            className="workspace-picker-btn"
            onClick={() => setActiveView((v) => (v === 'folders' ? 'history' : 'folders'))}
            title={
              selectedFolder
                ? `${selectedFolder}\n(Click to switch folder)`
                : 'Showing history across all folders\n(Click to pick a specific folder)'
            }
          >
            <div className="workspace-icon-box">
              {selectedFolder ? (
                <FolderOpen size={16} color="var(--text-secondary)" />
              ) : (
                <Globe size={16} color="var(--text-secondary)" />
              )}
            </div>
            <div className="workspace-hero-text">
              <div className="workspace-hero-name">
                <span>{selectedFolder ? selectedFolderObj?.name || selectedFolder : 'Any'}</span>
                <ChevronDown
                  size={14}
                  color="var(--text-muted)"
                  style={{
                    transform: activeView === 'folders' ? 'rotate(180deg)' : 'none',
                    transition: 'transform 0.15s',
                    flexShrink: 0,
                  }}
                />
              </div>
              <div className="workspace-hero-sub">
                {selectedFolder
                  ? formatParentPath(selectedFolder) || selectedFolder
                  : `All folders · ${historyItems.length} chats`}
              </div>
            </div>
          </button>

          <div className="workspace-hero-tools">
            {selectedFolder ? (
              <button
                className="icon-btn"
                title="Open in Explorer"
                onClick={() => onOpenExplorer(selectedFolder)}
              >
                <FolderOpen size={14} />
              </button>
            ) : (
              <button
                className="icon-btn"
                title="Pin a Folder"
                onClick={onAddFolder}
              >
                <FolderPlus size={14} />
              </button>
            )}
            <button
              className={`icon-btn ${flagsOpen ? 'active' : ''}`}
              title="Launch CLI Flags (Optional)"
              onClick={() => setFlagsOpen((v) => !v)}
            >
              <SlidersHorizontal size={14} />
            </button>
          </div>
        </div>

        {selectedFolder && selectedFolderGit?.isRepo && (
          <div className="workspace-git-row">
            <button
              className={`git-pill ${selectedFolderGit.dirty ? 'dirty' : ''}`}
              title={`Git branch: ${selectedFolderGit.branch} (Click to refresh)`}
              onClick={onRefreshGit}
            >
              <GitBranch size={11} />
              <span>{selectedFolderGit.branch}</span>
              {gitDirtyCount > 0 && <span className="git-dirty-count">*{gitDirtyCount}</span>}
              {(selectedFolderGit.ahead || 0) > 0 && <span>↑{selectedFolderGit.ahead}</span>}
              {(selectedFolderGit.behind || 0) > 0 && <span>↓{selectedFolderGit.behind}</span>}
            </button>
          </div>
        )}

        {/* Launch Grid (sleek monochrome buttons + crisp tool icons) */}
        <div className="launch-buttons">
          <div className="split-launch-wrap" ref={claudeMenuRef}>
            <button
              className="launch-btn mono-claude"
              style={{ flex: 1 }}
              title={`Start Claude Code with active account (${activeProfile.name})`}
              onClick={() =>
                onLaunchNew({
                  tool: 'claude',
                  cwd: launchCwd,
                  extraArgs: buildExtraArgs('claude'),
                })
              }
            >
              <ClaudeIcon size={13} className="tool-svg-claude" />
              <span>Claude</span>
            </button>
            {profiles.length > 1 && (
              <button
                className="launch-btn mono-claude split-caret"
                title="Launch with a specific Claude account"
                onClick={() => setClaudeMenuOpen((v) => !v)}
              >
                <ChevronDown size={13} />
              </button>
            )}
            {claudeMenuOpen && (
              <div className="dropdown-menu" style={{ top: 'calc(100% + 5px)', minWidth: 215 }}>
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
            className="launch-btn mono-agy"
            title="Start a new AGY session"
            onClick={() =>
              onLaunchNew({
                tool: 'agy',
                cwd: launchCwd,
                extraArgs: buildExtraArgs('agy'),
              })
            }
          >
            <AgyIcon size={13} className="tool-svg-agy" />
            <span>AGY</span>
          </button>

          <button
            className="launch-btn mono-dual"
            title="Launch Claude + AGY side-by-side"
            onClick={() => onLaunchDual(launchCwd)}
          >
            <Zap size={13} color="var(--text-secondary)" />
            <span>Side-by-Side</span>
          </button>

          <button
            className="launch-btn"
            title="Open a plain PowerShell terminal"
            onClick={() => onLaunchNew({ tool: 'shell', cwd: launchCwd })}
          >
            <ShellIcon size={13} className="tool-svg-shell" />
            <span>Shell</span>
          </button>
        </div>

        {flagsOpen && (
          <div className="launch-flags-drawer">
            <div className="flag-row">
              <span>Claude Mode</span>
              <select
                value={claudePermMode}
                onChange={(e) => setClaudePermMode(e.target.value)}
              >
                <option value="">Default</option>
                <option value="plan">plan</option>
                <option value="acceptEdits">acceptEdits</option>
                <option value="auto">auto</option>
              </select>
            </div>
            <div className="flag-row">
              <span>Claude Effort</span>
              <select
                value={claudeEffort}
                onChange={(e) => setClaudeEffort(e.target.value)}
              >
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
              <span>Extra CLI Args</span>
              <input
                value={customArgs}
                onChange={(e) => setCustomArgs(e.target.value)}
                placeholder="e.g. --model opus"
                style={{ width: 145 }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Segmented Navigation Bar */}
      <div className="sidebar-nav-tabs">
        <button
          className={`sidebar-nav-tab ${activeView === 'history' ? 'active' : ''}`}
          onClick={() => setActiveView('history')}
        >
          <History size={13} />
          <span>History</span>
          <span className="nav-count">{filteredHistory.length}</span>
        </button>
        <button
          className={`sidebar-nav-tab ${activeView === 'folders' ? 'active' : ''}`}
          onClick={() => setActiveView('folders')}
        >
          <Folder size={13} />
          <span>Folders</span>
          <span className="nav-count">{folders.length}</span>
        </button>
        <button
          className={`sidebar-nav-tab ${activeView === 'sessions' ? 'active' : ''}`}
          onClick={() => setActiveView('sessions')}
        >
          <Layers size={13} />
          <span>Active</span>
          <span className={`nav-count ${waitingCount > 0 ? 'attention' : ''}`}>
            {sessions.length}
          </span>
        </button>
      </div>

      {/* VIEW 1: Unified Chat History */}
      {activeView === 'history' && (
        <div className="sidebar-panel-body">
          <div className="sidebar-toolbar">
            <div className="search-box" style={{ flex: 1, margin: 0 }}>
              <Search size={13} color="var(--text-muted)" />
              <input
                value={historyQuery}
                onChange={(e) => setHistoryQuery(e.target.value)}
                placeholder="Search chats..."
              />
              {historyQuery && (
                <button className="inline-clear-btn" onClick={() => setHistoryQuery('')}>
                  <X size={12} />
                </button>
              )}
            </div>
            <button
              className="icon-btn"
              title="Refresh History"
              onClick={onRefreshHistory}
              disabled={isScanning}
            >
              <RefreshCw size={14} className={isScanning ? 'spin' : ''} />
            </button>
          </div>

          <div className="sidebar-filter-row">
            <div className="filter-pills" style={{ padding: 0, flex: 1 }}>
              <button
                className={`pill ${toolFilter === 'all' ? 'active' : ''}`}
                onClick={() => setToolFilter('all')}
              >
                All
              </button>
              <button
                className={`pill ${toolFilter === 'claude' ? 'active' : ''}`}
                onClick={() => setToolFilter('claude')}
              >
                Claude
              </button>
              <button
                className={`pill ${toolFilter === 'agy' ? 'active' : ''}`}
                onClick={() => setToolFilter('agy')}
              >
                AGY
              </button>
            </div>

            {selectedFolder && (
              <button
                className={`scope-toggle-btn ${showAllFoldersHistory ? 'active' : ''}`}
                onClick={() => setShowAllFoldersHistory((v) => !v)}
                title="Toggle between selected folder and all folders"
              >
                {showAllFoldersHistory ? 'Any' : 'This Folder'}
              </button>
            )}
          </div>

          <div className="scroll-list spacious">
            {filteredHistory.length === 0 ? (
              <div className="sidebar-empty-state">
                <History size={22} color="var(--text-muted)" style={{ opacity: 0.6 }} />
                <div>
                  {selectedFolder && !showingAllFolders
                    ? 'No past chats found in this folder.'
                    : 'No matching chats found.'}
                </div>
                {!showingAllFolders && historyItems.length > 0 && (
                  <button
                    className="btn sm"
                    onClick={() => onSelectFolder(null)}
                  >
                    Switch to Any ({historyItems.length})
                  </button>
                )}
              </div>
            ) : (
              filteredHistory.slice(0, 150).map((item) => (
                <div
                  key={`${item.tool}-${item.profileId || 'agy'}-${item.id}`}
                  className="history-card"
                  onClick={() => onResumeHistory(item)}
                  onContextMenu={(e) => {
                    if (item.tool === 'claude' && profiles.length > 1) {
                      e.preventDefault();
                      e.stopPropagation();
                      openHistoryAccountPicker(item, e.clientX, e.clientY);
                    }
                  }}
                  title={`${item.title}${item.preview ? `\n\n${item.preview}` : ''}\n${item.cwd || ''}\nID: ${item.id}${
                    item.tool === 'claude' && profiles.length > 1
                      ? '\n(Right-click or click account pill to resume with another Claude account)'
                      : ''
                  }`}
                >
                  <div className="history-card-header">
                    <div className="history-badges">
                      <span className="tool-chip-mono">
                        <ToolLogo tool={item.tool} size={12} />
                        <span>{item.tool === 'claude' ? 'Claude' : 'AGY'}</span>
                      </span>
                      {item.tool === 'claude' && item.profileName && profiles.length > 1 && (
                        <button
                          type="button"
                          className="profile-tag clickable"
                          title="Switch Claude account to resume this chat with"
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
                          <ChevronDown size={10} />
                        </button>
                      )}
                      {showingAllFolders && item.cwd && (
                        <span className="history-folder-chip">{item.cwd.split('\\').pop()}</span>
                      )}
                    </div>
                    <span className="history-time">{formatRelativeTime(item.updatedAt, nowTick)}</span>
                  </div>

                  <div className="history-card-title">{item.title}</div>

                  <div className="history-card-footer">
                    <div className="history-card-stats">
                      {item.gitBranch && (
                        <span className="history-stat-item">
                          <GitBranch size={11} /> {item.gitBranch}
                        </span>
                      )}
                      {item.messageCount ? (
                        <span className="history-stat-item">{item.messageCount} msgs</span>
                      ) : null}
                    </div>

                    <div
                      className="history-card-actions"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        className="mini-action-btn"
                        title="Resume in a new split pane"
                        onClick={() => onResumeHistory(item, { inNewPane: true })}
                      >
                        <Columns2 size={12} /> Split
                      </button>
                      {item.tool === 'claude' && profiles.length > 1 && (
                        <button
                          className="mini-action-btn"
                          title="Choose Claude account to open this chat with"
                          onClick={(e) => {
                            const r = e.currentTarget.getBoundingClientRect();
                            openHistoryAccountPicker(item, r.left - 80, r.bottom + 4);
                          }}
                        >
                          <KeyRound size={11} /> Account
                        </button>
                      )}
                      {item.tool === 'claude' && (
                        <button
                          className="mini-action-btn"
                          title="Fork this session (--fork-session)"
                          onClick={() => onResumeHistory(item, { fork: true })}
                        >
                          <GitFork size={12} /> Fork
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
            <div className="search-box" style={{ flex: 1, margin: 0 }}>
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
            <button className="btn sm" title="Pin a new folder" onClick={onAddFolder}>
              <FolderPlus size={13} /> Add
            </button>
          </div>

          <div className="scroll-list spacious">
            {/* Top-most "Any" option: shows unified history across all folders */}
            {showAnyInFolderList && (
              <div
                className={`folder-card ${selectedFolder === null ? 'selected' : ''}`}
                onClick={() => {
                  setShowAllFoldersHistory(false);
                  onSelectFolder(null);
                  setActiveView('history');
                }}
                title="Show chat history across all folders"
              >
                <div className="folder-card-main">
                  <Globe
                    size={16}
                    color={selectedFolder === null ? 'var(--accent-primary)' : 'var(--text-muted)'}
                    style={{ flexShrink: 0 }}
                  />
                  <div className="folder-info">
                    <div className="folder-card-name">
                      <span>Any</span>
                    </div>
                    <div className="folder-card-meta">
                      <span>All folders</span>
                      {(totalCounts.claude > 0 || totalCounts.agy > 0) && (
                        <span className="folder-count-summary">
                          · {[
                            totalCounts.claude > 0 ? `${totalCounts.claude} Claude` : '',
                            totalCounts.agy > 0 ? `${totalCounts.agy} AGY` : '',
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {filteredFolders.length === 0 && !showAnyInFolderList ? (
              <div className="sidebar-empty-state">
                <Folder size={22} color="var(--text-muted)" style={{ opacity: 0.6 }} />
                <div>No folders found.</div>
                <button className="btn sm" onClick={onAddFolder}>
                  <FolderPlus size={13} /> Add Folder
                </button>
              </div>
            ) : (
              filteredFolders.map((folder) => {
                const isSelected = selectedFolder?.toLowerCase() === folder.path.toLowerCase();
                const liveInFolder = activeSessionsByFolder.get(folder.path.toLowerCase()) || [];
                const hasWaiting = liveInFolder.some((s) => s.status === 'waiting');
                const hasRunning = liveInFolder.some((s) => s.status === 'running');

                const countParts: string[] = [];
                if (folder.claudeCount > 0) countParts.push(`${folder.claudeCount} Claude`);
                if (folder.agyCount > 0) countParts.push(`${folder.agyCount} AGY`);

                return (
                  <div
                    key={folder.path}
                    className={`folder-card ${isSelected ? 'selected' : ''}`}
                    onClick={() => {
                      setShowAllFoldersHistory(false);
                      onSelectFolder(folder.path);
                      setActiveView('history');
                    }}
                    title={folder.path}
                  >
                    <div className="folder-card-main">
                      {isSelected ? (
                        <FolderOpen size={16} color="var(--accent-primary)" style={{ flexShrink: 0 }} />
                      ) : (
                        <Folder size={16} color="var(--text-muted)" style={{ flexShrink: 0 }} />
                      )}

                      <div className="folder-info">
                        <div className="folder-card-name">
                          {folder.pinned && (
                            <Pin size={11} color="var(--accent-primary)" style={{ flexShrink: 0 }} />
                          )}
                          <span>{folder.name}</span>
                          {liveInFolder.length > 0 && (
                            <span
                              className={`status-dot ${
                                hasWaiting ? 'waiting' : hasRunning ? 'running' : 'idle'
                              }`}
                              title={`${liveInFolder.length} active session(s)`}
                            />
                          )}
                        </div>
                        <div className="folder-card-meta">
                          <span>{formatParentPath(folder.path) || folder.path}</span>
                          {countParts.length > 0 && (
                            <span className="folder-count-summary">· {countParts.join(' · ')}</span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div
                      className="folder-card-actions"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        className="icon-btn"
                        title={folder.pinned ? 'Unpin' : 'Pin folder'}
                        onClick={() => onTogglePin(folder.path, folder.pinned)}
                      >
                        {folder.pinned ? <PinOff size={13} /> : <Pin size={13} />}
                      </button>
                      <button
                        className="icon-btn"
                        title="Open in Explorer"
                        onClick={() => onOpenExplorer(folder.path)}
                      >
                        <FolderOpen size={13} />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* VIEW 3: Active Open Sessions */}
      {activeView === 'sessions' && (
        <div className="sidebar-panel-body">
          <div className="scroll-list spacious" style={{ paddingTop: 10 }}>
            {sessions.length === 0 ? (
              <div className="sidebar-empty-state">
                <Layers size={22} color="var(--text-muted)" style={{ opacity: 0.6 }} />
                <div>No active terminal sessions yet.</div>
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
                    className="folder-card"
                    onClick={() => onFocusSession(sess.id)}
                    title={`${sess.title}\n${sess.cwd}\n(Click: focus · Drag: dock to pane · ×: terminate)`}
                  >
                    <div className="folder-card-main">
                      <span className={`status-dot ${sess.status}`} />
                      <div className="folder-info">
                        <div className="folder-card-name">
                          <ToolLogo tool={sess.tool} size={13} />
                          {sess.profileColor && (
                            <span
                              className="color-dot"
                              style={{ background: sess.profileColor }}
                              title={sess.profileName}
                            />
                          )}
                          <span>{sess.title}</span>
                        </div>
                        <div className="folder-card-meta">
                          <span>{sess.cwd.split('\\').pop()}</span>
                          <span>· {isOnScreen ? 'Visible' : 'Background'}</span>
                        </div>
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
                      <X size={12} /> End
                    </button>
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
          style={{ left: historyAcctMenu.x, top: historyAcctMenu.y, width: 244 }}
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
                  <Columns2 size={12} />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </aside>
  );
};
