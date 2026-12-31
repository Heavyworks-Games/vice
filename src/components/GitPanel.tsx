import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  FileDiff,
  FolderGit2,
  GitBranch,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type { GitDiffSummary, GitWorktreeInfo, ToolKind } from '../shared/types';
import { AgyIcon, ClaudeIcon, ShellIcon } from './ToolIcons';

interface GitPanelProps {
  cwd: string | null;
  onOpenGitDiffTab: (cwd: string, initialFile?: string) => void;
  onLaunchInPath: (tool: ToolKind, path: string) => void;
  onSelectFolder: (path: string) => void;
  onRefreshGitStatus: () => void;
}

export const GitPanel: React.FC<GitPanelProps> = ({
  cwd,
  onOpenGitDiffTab,
  onLaunchInPath,
  onSelectFolder,
  onRefreshGitStatus,
}) => {
  const [summary, setSummary] = useState<GitDiffSummary | null>(null);
  const [worktrees, setWorktrees] = useState<GitWorktreeInfo[]>([]);
  const [newBranch, setNewBranch] = useState('');
  const [launchTool, setLaunchTool] = useState<ToolKind>('claude');
  const [creating, setCreating] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  // Worktree path whose (force) Remove button is armed, awaiting the confirming second click
  const [confirmRemovePath, setConfirmRemovePath] = useState<string | null>(null);
  const confirmTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (confirmTimerRef.current) window.clearTimeout(confirmTimerRef.current);
    },
    []
  );

  const load = useCallback(async () => {
    if (!cwd) {
      setSummary(null);
      setWorktrees([]);
      return;
    }
    const [diff, wts] = await Promise.all([
      window.termdesk.getGitDiffSummary(cwd),
      window.termdesk.gitListWorktrees(cwd),
    ]);
    setSummary(diff);
    setWorktrees(wts);
  }, [cwd]);

  useEffect(() => {
    load().catch((err) => {
      // Main may reject paths outside the allowed roots
      setFeedback(err instanceof Error ? err.message : 'Could not read git status.');
    });
  }, [load]);

  const handleCreateWorktree = async () => {
    if (!cwd || !newBranch.trim() || creating) return;
    setCreating(true);
    setFeedback(null);
    try {
      const res = await window.termdesk.gitCreateWorktree(cwd, newBranch.trim());
      if (res.ok && res.path) {
        setNewBranch('');
        await window.termdesk.pinFolder(res.path).catch(() => {});
        await load();
        onRefreshGitStatus();
        onLaunchInPath(launchTool, res.path);
      } else {
        setFeedback(res.error || 'Could not create worktree.');
      }
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Could not create worktree.');
    } finally {
      setCreating(false);
    }
  };

  // Force-removing a worktree deletes its uncommitted work: require a second click within 3s.
  const handleRemoveWorktree = async (wtPath: string) => {
    if (!cwd) return;
    if (confirmRemovePath !== wtPath) {
      if (confirmTimerRef.current) window.clearTimeout(confirmTimerRef.current);
      setConfirmRemovePath(wtPath);
      confirmTimerRef.current = window.setTimeout(() => {
        confirmTimerRef.current = null;
        setConfirmRemovePath(null);
      }, 3000);
      return;
    }
    if (confirmTimerRef.current) window.clearTimeout(confirmTimerRef.current);
    confirmTimerRef.current = null;
    setConfirmRemovePath(null);
    try {
      const res = await window.termdesk.gitRemoveWorktree(cwd, wtPath, true);
      if (!res.ok) {
        setFeedback(res.error || 'Failed to remove worktree.');
      } else {
        await load();
        onRefreshGitStatus();
      }
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Failed to remove worktree.');
    }
  };

  if (!cwd) {
    return (
      <div className="sidebar-empty-state">
        <GitBranch size={22} color="var(--text-muted)" />
        <div>Select a Git repository folder to view changes and worktrees.</div>
      </div>
    );
  }

  if (summary && !summary.isRepo) {
    return (
      <div className="sidebar-empty-state">
        <GitBranch size={22} color="var(--text-muted)" />
        <div>Selected folder is not a Git repository.</div>
      </div>
    );
  }

  return (
    <div className="sidebar-panel-body">
      <div className="sidebar-section-bar">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
          <GitBranch size={13} color="var(--accent-primary)" />
          {summary?.branch || 'Git'}
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            className="btn sm"
            onClick={() => onOpenGitDiffTab(cwd)}
            title="Open full Git Diff & Commit tab"
          >
            <FileDiff size={12} /> Full Diff
          </button>
          <button
            className="icon-btn"
            onClick={() => {
              load().catch(() => {});
            }}
            title="Refresh"
          >
            <RefreshCw size={12} />
          </button>
        </div>
      </div>

      <div className="scroll-list gitpanel-scroll">
        {/* Changed Files */}
        <div className="gitpanel-section">
          <div className="gitpanel-label">
            Changed Files ({summary?.files.length || 0})
          </div>
          {!summary || summary.files.length === 0 ? (
            <div className="gitpanel-muted">Working tree clean.</div>
          ) : (
            summary.files.slice(0, 40).map((f) => (
              <button
                key={f.path}
                className="gitpanel-file-row"
                onClick={() => onOpenGitDiffTab(cwd, f.path)}
                title={f.path}
              >
                <span className={`git-badge st-${f.status === '?' ? 'U' : f.status}`}>
                  {f.status}
                </span>
                <span className="gitpanel-file-path">{f.path}</span>
              </button>
            ))
          )}
        </div>

        {/* Git Worktrees for Parallel Agents */}
        <div className="gitpanel-section">
          <div className="gitpanel-label">
            <FolderGit2 size={12} /> Parallel Worktrees ({worktrees.length})
          </div>

          <div className="worktree-create-box">
            <input
              value={newBranch}
              onChange={(e) => setNewBranch(e.target.value)}
              placeholder="New branch (e.g. feat/ui)..."
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleCreateWorktree();
              }}
            />
            <div className="worktree-create-row">
              <div className="worktree-tool-pills">
                <button
                  className={launchTool === 'claude' ? 'active' : ''}
                  onClick={() => setLaunchTool('claude')}
                >
                  <ClaudeIcon size={11} className="tool-svg-claude" /> Claude
                </button>
                <button
                  className={launchTool === 'agy' ? 'active' : ''}
                  onClick={() => setLaunchTool('agy')}
                >
                  <AgyIcon size={11} className="tool-svg-agy" /> AGY
                </button>
                <button
                  className={launchTool === 'shell' ? 'active' : ''}
                  onClick={() => setLaunchTool('shell')}
                >
                  <ShellIcon size={11} className="tool-svg-shell" /> Shell
                </button>
              </div>
              <button
                className="btn sm primary"
                disabled={!newBranch.trim() || creating}
                onClick={handleCreateWorktree}
              >
                <Plus size={12} /> {creating ? '...' : 'Spawn'}
              </button>
            </div>
            {feedback && <div className="gitdiff-notice err">{feedback}</div>}
          </div>

          <div className="worktree-list">
            {worktrees.map((wt) => (
              <div key={wt.path} className="worktree-row">
                <div
                  className="worktree-main"
                  onClick={() => onSelectFolder(wt.path)}
                  title={`${wt.path}\nClick to focus folder`}
                >
                  <div className="worktree-branch">
                    <GitBranch size={11} />
                    <span>{wt.branch}</span>
                    {wt.isMain && <span className="worktree-main-tag">main</span>}
                  </div>
                  <div className="worktree-path">{wt.path.split(/[\\/]/).pop()}</div>
                </div>

                <div className="worktree-acts">
                  <button
                    className="mini-action-btn"
                    title="Launch Claude in worktree"
                    onClick={() => onLaunchInPath('claude', wt.path)}
                  >
                    <ClaudeIcon size={11} className="tool-svg-claude" />
                  </button>
                  <button
                    className="mini-action-btn"
                    title="Launch AGY in worktree"
                    onClick={() => onLaunchInPath('agy', wt.path)}
                  >
                    <AgyIcon size={11} className="tool-svg-agy" />
                  </button>
                  <button
                    className="mini-action-btn"
                    title="Open Git Diff"
                    onClick={() => onOpenGitDiffTab(wt.path)}
                  >
                    <FileDiff size={11} />
                  </button>
                  {!wt.isMain && (
                    <button
                      className={`mini-action-btn ${
                        confirmRemovePath === wt.path ? 'danger confirm-armed' : ''
                      }`}
                      title={
                        confirmRemovePath === wt.path
                          ? 'Click again to force-remove this worktree (uncommitted changes are lost)'
                          : 'Remove worktree (asks for confirmation)'
                      }
                      onClick={() => handleRemoveWorktree(wt.path)}
                    >
                      <Trash2 size={11} />
                      {confirmRemovePath === wt.path && <span>Sure?</span>}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
