import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fileManagerName } from '../shared/hostUi';
import { hk } from '../shared/keys';
import {
  Check,
  ChevronDown,
  ClipboardCopy,
  Copy,
  Ellipsis,
  FolderOpen,
  GitBranch,
  GripVertical,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
  RotateCcw,
  RotateCw,
  Upload,
  X,
} from 'lucide-react';
import type { GitChangedFile, GitDiffSummary, GitDiffTab, ToolKind } from '../shared/types';
import type { DockDropZone } from '../shared/dockTree';
import { AgyIcon, ClaudeIcon, CodexIcon } from './ToolIcons';
import {
  PaneMenuButton,
  PanePath,
  PaneTabbarCluster,
  useTabbarActionsSlot,
  type PaneHeaderMode,
  type PaneMenuItem,
} from './TerminalPane';

interface GitDiffPaneProps {
  tab: GitDiffTab;
  leafId: string;
  focused: boolean;
  canZoom: boolean;
  isZoomed: boolean;
  fontSize: number;
  fontFamily: string;
  /** 'full' (default) own header row; 'tabbar' actions portaled into #vice-tabbar-actions */
  headerMode?: PaneHeaderMode;
  /** Id of the group tab-strip slot this pane portals its actions into ('tabbar' mode). */
  tabbarSlotId?: string;
  // Id-parameterised callbacks so the parent can pass stable references (React.memo friendly)
  onFocus: (leafId: string) => void;
  onClose: (tabId: string) => void;
  onToggleZoom: (leafId: string) => void;
  onDockDrop: (draggedId: string, targetLeafId: string, zone: DockDropZone) => void;
  onReviewWithAgent: (tool: ToolKind, cwd: string, prompt: string) => void;
  onGitChanged: () => void;
}

const ZONE_LABELS: Record<DockDropZone, string> = {
  left: 'Dock Left',
  right: 'Dock Right',
  top: 'Dock Top',
  bottom: 'Dock Bottom',
  center: 'Swap Pane',
};

/** Destructive actions need a second click within this window ("Sure?" state). */
const CONFIRM_WINDOW_MS = 3000;

function errText(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

function computeDropZone(e: React.DragEvent, el: HTMLElement): DockDropZone {
  const rect = el.getBoundingClientRect();
  const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
  const relY = (e.clientY - rect.top) / Math.max(1, rect.height);
  const edge = 0.26;
  const minEdge = Math.min(relX, 1 - relX, relY, 1 - relY);
  if (minEdge > edge) return 'center';
  if (minEdge === relX) return 'left';
  if (minEdge === 1 - relX) return 'right';
  if (minEdge === relY) return 'top';
  return 'bottom';
}

const GitDiffPaneInner: React.FC<GitDiffPaneProps> = ({
  tab,
  leafId,
  focused,
  canZoom,
  isZoomed,
  fontSize,
  fontFamily,
  headerMode = 'full',
  tabbarSlotId,
  onFocus,
  onClose,
  onToggleZoom,
  onDockDrop,
  onReviewWithAgent,
  onGitChanged,
}) => {
  const paneRef = useRef<HTMLDivElement | null>(null);
  const [summary, setSummary] = useState<GitDiffSummary | null>(null);
  const [selectedFile, setSelectedFile] = useState<{ path: string; staged: boolean } | null>(
    tab.initialFile ? { path: tab.initialFile, staged: false } : null
  );
  const [diffText, setDiffText] = useState('');
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [commitMsg, setCommitMsg] = useState('');
  const [actionMsg, setActionMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [copiedDiff, setCopiedDiff] = useState(false);
  const [dropZone, setDropZone] = useState<DockDropZone | null>(null);
  // Path whose Discard button is armed (awaiting the confirming second click)
  const [confirmDiscardPath, setConfirmDiscardPath] = useState<string | null>(null);
  const confirmTimerRef = useRef<number | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (confirmTimerRef.current) window.clearTimeout(confirmTimerRef.current);
      if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    },
    []
  );

  const loadSummary = useCallback(async () => {
    let res: GitDiffSummary;
    try {
      res = await window.termdesk.getGitDiffSummary(tab.cwd);
    } catch (err) {
      // Main may reject paths outside the allowed roots
      setActionMsg({ ok: false, text: errText(err, 'Could not read git status.') });
      return;
    }
    setSummary(res);
    setSelectedFile((prev) => {
      if (prev && res.files.some((f) => f.path === prev.path)) return prev;
      const first = res.files[0];
      return first ? { path: first.path, staged: first.staged && !first.unstaged } : null;
    });
  }, [tab.cwd]);

  useEffect(() => {
    loadSummary().catch(() => {});
  }, [loadSummary]);

  useEffect(() => {
    if (!selectedFile) {
      setDiffText('');
      return;
    }
    let alive = true;
    setLoadingDiff(true);
    window.termdesk
      .getGitFileDiff(tab.cwd, selectedFile.path, selectedFile.staged)
      .then((txt) => {
        if (alive) setDiffText(txt);
      })
      .catch((err) => {
        if (alive) setDiffText(`Could not load diff: ${errText(err, 'unknown error')}`);
      })
      .finally(() => {
        if (alive) setLoadingDiff(false);
      });
    return () => {
      alive = false;
    };
  }, [tab.cwd, selectedFile, summary]);

  const stagedFiles = useMemo(
    () => (summary?.files || []).filter((f) => f.staged),
    [summary]
  );
  const unstagedFiles = useMemo(
    () => (summary?.files || []).filter((f) => f.unstaged),
    [summary]
  );

  const showNotice = (ok: boolean, text: string) => {
    setActionMsg({ ok, text });
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setActionMsg(null), 3500);
  };

  const handleStage = async (filePath: string) => {
    try {
      const res = await window.termdesk.gitStageFile(tab.cwd, filePath);
      if (!res.ok) showNotice(false, res.error || 'Stage failed');
    } catch (err) {
      showNotice(false, errText(err, 'Stage failed'));
    }
    await loadSummary();
    onGitChanged();
  };

  const handleUnstage = async (filePath: string) => {
    try {
      const res = await window.termdesk.gitUnstageFile(tab.cwd, filePath);
      if (!res.ok) showNotice(false, res.error || 'Unstage failed');
    } catch (err) {
      showNotice(false, errText(err, 'Unstage failed'));
    }
    await loadSummary();
    onGitChanged();
  };

  const disarmDiscard = () => {
    if (confirmTimerRef.current) window.clearTimeout(confirmTimerRef.current);
    confirmTimerRef.current = null;
    setConfirmDiscardPath(null);
  };

  // Discard is irreversible: first click arms the button ("Sure?"), a second click within
  // CONFIRM_WINDOW_MS actually discards.
  const handleDiscard = async (filePath: string) => {
    if (confirmDiscardPath !== filePath) {
      if (confirmTimerRef.current) window.clearTimeout(confirmTimerRef.current);
      setConfirmDiscardPath(filePath);
      confirmTimerRef.current = window.setTimeout(() => {
        confirmTimerRef.current = null;
        setConfirmDiscardPath(null);
      }, CONFIRM_WINDOW_MS);
      return;
    }
    disarmDiscard();
    try {
      const res = await window.termdesk.gitDiscardFile(tab.cwd, filePath);
      if (!res.ok) showNotice(false, res.error || 'Discard failed');
      else showNotice(true, `Discarded changes in ${filePath.split('/').pop() || filePath}.`);
    } catch (err) {
      showNotice(false, errText(err, 'Discard failed'));
    }
    await loadSummary();
    onGitChanged();
  };

  const handleCommit = async () => {
    if (!commitMsg.trim() || busy) return;
    setBusy(true);
    try {
      if (stagedFiles.length === 0 && unstagedFiles.length > 0) {
        await window.termdesk.gitStageFile(tab.cwd, 'ALL');
      }
      const res = await window.termdesk.gitCommit(tab.cwd, commitMsg);
      if (res.ok) {
        setCommitMsg('');
        showNotice(true, 'Committed changes.');
        await loadSummary();
        onGitChanged();
      } else {
        showNotice(false, res.error || 'Commit failed');
      }
    } catch (err) {
      showNotice(false, errText(err, 'Commit failed'));
    } finally {
      setBusy(false);
    }
  };

  const handlePush = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await window.termdesk.gitPush(tab.cwd);
      if (res.ok) {
        showNotice(true, res.output || 'Pushed to remote.');
        await loadSummary();
        onGitChanged();
      } else {
        showNotice(false, res.error || 'Push failed');
      }
    } catch (err) {
      showNotice(false, errText(err, 'Push failed'));
    } finally {
      setBusy(false);
    }
  };

  const handleSendForReview = (tool: 'claude' | 'agy' | 'codex') => {
    const targetList = selectedFile
      ? selectedFile.path
      : (summary?.files || [])
          .slice(0, 12)
          .map((f) => f.path)
          .join(', ');
    const prompt = selectedFile
      ? `Review my current git diff in "${selectedFile.path}" for bugs, regressions, edge cases, and cleanliness.`
      : `Review my current uncommitted git diff (${targetList}) for bugs, edge cases, and potential improvements.`;
    onReviewWithAgent(tool, tab.cwd, prompt);
  };

  const parsedLines = useMemo(() => {
    if (!diffText) return [];
    const raw = diffText.replace(/\r\n/g, '\n').split('\n');
    let oldNo = 0;
    let newNo = 0;
    return raw.map((text, idx) => {
      let kind: 'meta' | 'hunk' | 'add' | 'del' | 'ctx' = 'ctx';
      let leftNo = '';
      let rightNo = '';
      let sign = ' ';
      let code = text;
      if (text.startsWith('@@')) {
        kind = 'hunk';
        const m = text.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
        if (m) {
          oldNo = Number(m[1]);
          newNo = Number(m[2]);
        }
      } else if (
        text.startsWith('diff --git') ||
        text.startsWith('index ') ||
        text.startsWith('--- ') ||
        text.startsWith('+++ ')
      ) {
        kind = 'meta';
      } else if (text.startsWith('+')) {
        kind = 'add';
        sign = '+';
        code = text.slice(1);
        rightNo = String(newNo++);
      } else if (text.startsWith('-')) {
        kind = 'del';
        sign = '−';
        code = text.slice(1);
        leftNo = String(oldNo++);
      } else {
        code = text.startsWith(' ') ? text.slice(1) : text;
        leftNo = oldNo ? String(oldNo++) : '';
        rightNo = newNo ? String(newNo++) : '';
      }
      return { idx, text, code, sign, kind, leftNo, rightNo };
    });
  }, [diffText]);

  const diffStats = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const ln of parsedLines) {
      if (ln.kind === 'add') added++;
      else if (ln.kind === 'del') removed++;
    }
    return { added, removed };
  }, [parsedLines]);

  const STATUS_META: Record<GitChangedFile['status'], { code: string; cls: string; label: string }> = {
    M: { code: 'M', cls: 'st-M', label: 'Modified' },
    A: { code: 'A', cls: 'st-A', label: 'Added' },
    D: { code: 'D', cls: 'st-D', label: 'Deleted' },
    R: { code: 'R', cls: 'st-R', label: 'Renamed' },
    '?': { code: 'N', cls: 'st-U', label: 'New (Untracked)' },
  };

  const renderFileRow = (f: GitChangedFile, isStaged: boolean) => {
    const isSel = selectedFile?.path === f.path && selectedFile?.staged === isStaged;
    const base = f.path.split('/').pop() || f.path;
    const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '';
    const meta = STATUS_META[f.status] || STATUS_META.M;
    return (
      <div
        key={`${isStaged ? 's' : 'u'}-${f.path}`}
        className={`gitdiff-file-row ${isSel ? 'selected' : ''}`}
        onClick={() => setSelectedFile({ path: f.path, staged: isStaged })}
        title={`${meta.label}: ${f.path}`}
      >
        <span className={`git-badge ${meta.cls}`} title={meta.label}>
          {meta.code}
        </span>
        <div className="gitdiff-file-text">
          <span className="gitdiff-file-base">{base}</span>
          {dir && <span className="gitdiff-file-dir">{dir}</span>}
        </div>
        <div className="gitdiff-file-acts" onClick={(e) => e.stopPropagation()}>
          {isStaged ? (
            <button
              className="mini-action-btn"
              title="Unstage file"
              onClick={() => handleUnstage(f.path)}
            >
              <Minus size={11} />
            </button>
          ) : (
            <>
              <button
                className="mini-action-btn"
                title="Stage file"
                onClick={() => handleStage(f.path)}
              >
                <Plus size={11} />
              </button>
              <button
                className={`mini-action-btn ${
                  confirmDiscardPath === f.path ? 'danger confirm-armed' : ''
                }`}
                title={
                  confirmDiscardPath === f.path
                    ? 'Click again to permanently discard changes (cannot be undone)'
                    : 'Discard changes (asks for confirmation)'
                }
                onClick={() => handleDiscard(f.path)}
              >
                <RotateCcw size={11} />
                {confirmDiscardPath === f.path && <span>Sure?</span>}
              </button>
            </>
          )}
        </div>
      </div>
    );
  };

  // Header mode: the only visible pane portals its actions into the tab bar (falls back to header)
  const tabbarSlot = useTabbarActionsSlot(headerMode === 'tabbar', tabbarSlotId);
  const headless = tabbarSlot !== null;

  const infoChips = summary ? (
    <>
      {summary.branch && (
        <span className="git-pill pane-chip is-static" title={`Branch: ${summary.branch}`}>
          <GitBranch size={11} />
          <span>{summary.branch}</span>
        </span>
      )}
      <span className="preview-meta-chip pane-chip">
        {summary.files.length} changed
      </span>
    </>
  ) : null;

  const reviewItems: PaneMenuItem[] = [
    {
      id: 'review-claude',
      label: 'Review with Claude',
      icon: <ClaudeIcon size={13} className="tool-svg-claude" />,
      onSelect: () => handleSendForReview('claude'),
    },
    {
      id: 'review-agy',
      label: 'Review with AGY',
      icon: <AgyIcon size={13} className="tool-svg-agy" />,
      onSelect: () => handleSendForReview('agy'),
    },
    {
      id: 'review-codex',
      label: 'Review with Codex',
      icon: <CodexIcon size={13} className="tool-svg-codex" />,
      onSelect: () => handleSendForReview('codex'),
    },
  ];

  const overflowItems: PaneMenuItem[] = [
    {
      id: 'refresh',
      label: 'Refresh diff',
      icon: <RotateCw size={13} />,
      onSelect: () => {
        void loadSummary();
      },
    },
    {
      id: 'copy-path',
      label: 'Copy repository path',
      icon: <ClipboardCopy size={13} />,
      onSelect: () => {
        navigator.clipboard.writeText(tab.cwd).catch(() => {});
      },
    },
    {
      id: 'open-folder',
      label: `Open folder in ${fileManagerName()}`,
      icon: <FolderOpen size={13} />,
      onSelect: () => {
        window.termdesk.openInExplorer(tab.cwd);
      },
    },
  ];
  if (canZoom) {
    overflowItems.push({
      id: 'zoom',
      label: isZoomed ? 'Restore split layout' : 'Maximize pane',
      icon: isZoomed ? <Minimize2 size={13} /> : <Maximize2 size={13} />,
      hint: hk('Ctrl+Shift+Z'),
      separatorBefore: true,
      onSelect: () => onToggleZoom(leafId),
    });
  }
  if (headless) {
    // The tab carries its own close button; keep the pane's close reachable from the menu too
    overflowItems.push({
      id: 'close',
      label: 'Close tab',
      icon: <X size={13} />,
      hint: hk('Ctrl+Shift+W'),
      separatorBefore: !canZoom,
      onSelect: () => onClose(tab.id),
    });
  }

  const renderActions = (inTabbar: boolean) => (
    <>
      <PaneMenuButton
        items={reviewItems}
        title="Send this diff to an agent for review"
        className="mini-action-btn pane-review-btn"
        minWidth={196}
      >
        <span>Review</span>
        <ChevronDown size={12} />
      </PaneMenuButton>
      <PaneMenuButton
        items={overflowItems}
        title="More actions"
        header={tab.cwd}
        className="icon-btn sm pane-more-btn"
      >
        <Ellipsis size={15} />
      </PaneMenuButton>
      {!inTabbar && (
        <button
          type="button"
          className="icon-btn sm pane-close-btn"
          title={hk('Close tab (Ctrl+Shift+W)')}
          aria-label="Close tab"
          onClick={() => onClose(tab.id)}
        >
          <X size={13} />
        </button>
      )}
    </>
  );

  return (
    <div
      ref={paneRef}
      className={`terminal-pane gitdiff-pane ${focused ? 'focused' : ''} ${
        headless ? 'pane-headless' : ''
      }`}
      onMouseDown={() => onFocus(leafId)}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('application/x-termdesk-session')) {
          e.preventDefault();
          if (paneRef.current) setDropZone(computeDropZone(e, paneRef.current));
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropZone(null);
      }}
      onDrop={(e) => {
        const dragged = e.dataTransfer.getData('application/x-termdesk-session');
        if (dragged) {
          e.preventDefault();
          const zone = paneRef.current ? computeDropZone(e, paneRef.current) : 'center';
          setDropZone(null);
          if (dragged !== tab.id) onDockDrop(dragged, leafId, zone);
        }
      }}
    >
      {!headless && (
        <div
          className="pane-header pane-chrome"
          draggable
          onDragStart={(e) => {
            e.dataTransfer.setData('application/x-termdesk-session', tab.id);
            e.dataTransfer.effectAllowed = 'move';
          }}
          title="Drag onto any pane edge to dock or split"
        >
          <div className="pane-header-left">
            <GripVertical size={13} className="pane-drag-grip" />
            <GitBranch size={13} color="var(--accent-primary)" />
            <span className="pane-title" title={`Git Review · ${tab.name}`}>
              Git Review · {tab.name}
            </span>
            <PanePath
              path={tab.cwd}
              title={`${tab.cwd}\n(Click to copy full path)`}
              onClick={(e) => {
                e.stopPropagation();
                navigator.clipboard.writeText(tab.cwd).catch(() => {});
              }}
            />
          </div>

          {infoChips && <div className="pane-header-meta">{infoChips}</div>}

          <div className="pane-header-right" onMouseDown={(e) => e.stopPropagation()}>
            {renderActions(false)}
          </div>
        </div>
      )}

      {tabbarSlot && (
        <PaneTabbarCluster slot={tabbarSlot} info={infoChips}>
          {renderActions(true)}
        </PaneTabbarCluster>
      )}

      <div className="gitdiff-body">
        {/* Left File & Commit Column */}
        <div className="gitdiff-sidebar">
          <div className="gitdiff-commit-box">
            <textarea
              rows={2}
              value={commitMsg}
              onChange={(e) => setCommitMsg(e.target.value)}
              placeholder={hk('Commit message... (Ctrl+Enter to commit)')}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault();
                  handleCommit();
                }
              }}
            />
            <div className="gitdiff-commit-actions">
              <button
                className="btn sm primary"
                style={{ flex: 1, justifyContent: 'center' }}
                disabled={busy || !commitMsg.trim() || (summary?.files.length || 0) === 0}
                onClick={handleCommit}
              >
                Commit {stagedFiles.length > 0 ? `(${stagedFiles.length})` : '(All)'}
              </button>
              <button
                className="btn sm"
                disabled={busy}
                onClick={handlePush}
                title="Git Push"
              >
                <Upload size={12} /> Push
                {(summary?.ahead || 0) > 0 ? ` (${summary?.ahead})` : ''}
              </button>
            </div>
            {actionMsg && (
              <div className={`gitdiff-notice ${actionMsg.ok ? 'ok' : 'err'}`}>
                {actionMsg.text}
              </div>
            )}
          </div>

          <div className="gitdiff-file-list">
            {stagedFiles.length > 0 && (
              <div className="gitdiff-group">
                <div className="gitdiff-group-head">
                  <span>Staged ({stagedFiles.length})</span>
                  <button
                    className="mini-action-btn"
                    onClick={() => handleUnstage('ALL')}
                    title="Unstage all"
                  >
                    Unstage all
                  </button>
                </div>
                {stagedFiles.map((f) => renderFileRow(f, true))}
              </div>
            )}

            <div className="gitdiff-group">
              <div className="gitdiff-group-head">
                <span>Changes ({unstagedFiles.length})</span>
                {unstagedFiles.length > 0 && (
                  <button
                    className="mini-action-btn"
                    onClick={() => handleStage('ALL')}
                    title="Stage all"
                  >
                    Stage all
                  </button>
                )}
              </div>
              {unstagedFiles.length === 0 && stagedFiles.length === 0 ? (
                <div className="gitdiff-clean">Working tree is clean.</div>
              ) : (
                unstagedFiles.map((f) => renderFileRow(f, false))
              )}
            </div>
          </div>
        </div>

        {/* Right Unified Diff Viewer */}
        <div className="gitdiff-viewer">
          <div className="preview-subtoolbar">
            <div className="preview-subtoolbar-left">
              <span className="gitdiff-cur-path">
                {selectedFile ? selectedFile.path : 'Select a file to inspect diff'}
              </span>
              {selectedFile?.staged && <span className="gitdiff-staged-chip">Staged</span>}
              {selectedFile && (diffStats.added > 0 || diffStats.removed > 0) && (
                <span className="gitdiff-stat-chips">
                  {diffStats.added > 0 && (
                    <span className="gitdiff-stat-add">+{diffStats.added}</span>
                  )}
                  {diffStats.removed > 0 && (
                    <span className="gitdiff-stat-del">−{diffStats.removed}</span>
                  )}
                </span>
              )}
            </div>
            <div className="preview-subtoolbar-right">
              {selectedFile && (
                <button
                  className="preview-sub-btn"
                  onClick={() =>
                    selectedFile.staged
                      ? handleUnstage(selectedFile.path)
                      : handleStage(selectedFile.path)
                  }
                >
                  {selectedFile.staged ? <Minus size={11} /> : <Plus size={11} />}
                  {selectedFile.staged ? 'Unstage' : 'Stage'}
                </button>
              )}
              {diffText && (
                <button
                  className="preview-sub-btn"
                  onClick={() => {
                    navigator.clipboard.writeText(diffText).catch(() => {});
                    setCopiedDiff(true);
                    setTimeout(() => setCopiedDiff(false), 1400);
                  }}
                >
                  {copiedDiff ? <Check size={12} /> : <Copy size={12} />}
                  {copiedDiff ? 'Copied' : 'Copy Diff'}
                </button>
              )}
            </div>
          </div>

          <div className="gitdiff-code-scroll" style={{ fontFamily, fontSize }}>
            {loadingDiff ? (
              <div className="gitdiff-empty">Loading diff...</div>
            ) : !selectedFile ? (
              <div className="gitdiff-empty">No changed file selected.</div>
            ) : parsedLines.length === 0 ? (
              <div className="gitdiff-empty">No diff lines for this file.</div>
            ) : (
              parsedLines.map((ln) => (
                <div key={ln.idx} className={`gitdiff-line kind-${ln.kind}`}>
                  <span className="gitdiff-ln">{ln.leftNo}</span>
                  <span className="gitdiff-ln">{ln.rightNo}</span>
                  <span className="gitdiff-sign">
                    {ln.kind === 'add' || ln.kind === 'del' ? ln.sign : ''}
                  </span>
                  <span className="gitdiff-txt">
                    {ln.kind === 'meta' || ln.kind === 'hunk' ? ln.text : ln.code || ' '}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {dropZone && (
        <div className={`dock-zone-preview zone-${dropZone}`}>
          <span className="dock-zone-label">{ZONE_LABELS[dropZone]}</span>
        </div>
      )}
    </div>
  );
};

export const GitDiffPane = React.memo(GitDiffPaneInner);
