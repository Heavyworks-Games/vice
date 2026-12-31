import { workspaceShortcuts } from '../shared/workspaces';
import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { hk, IS_MAC_CLIENT, modKey, primaryKey } from '../shared/keys';
import { fileManagerName, isWindowsHost } from '../shared/hostUi';
import { findPosixPaths } from '../shared/pathText';
import { createPortal } from 'react-dom';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { SearchAddon } from '@xterm/addon-search';
import {
  ArrowDown,
  ArrowRightLeft,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  ClipboardPaste,
  Copy,
  Download,
  Ellipsis,
  Eraser,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  GitBranch,
  GripVertical,
  Maximize2,
  Minimize2,
  Power,
  RotateCw,
  Search,
  SendHorizontal,
  Sparkles,
  Terminal as TerminalIcon,
  Type,
  X,
} from 'lucide-react';
import type {
  ClaudeProfile,
  GitFolderStatus,
  PromptSnippet,
  SessionContextUsage,
  TerminalSession,
  TerminalThemeId,
  ToolKind,
} from '../shared/types';
import type { DockDropZone } from '../shared/dockTree';
import { isPathPreviewableByName } from '../shared/filePreview';
import { getTerminalTheme } from '../shared/themes';
import { sessionDisplayTitle } from '../shared/chatTitle';
import { AgyIcon, ClaudeIcon, CodexIcon, ToolLogo } from './ToolIcons';
import './pane-chrome.css';

/* ============================================================================
   Shared pane chrome (used by TerminalPane, PreviewPane and GitDiffPane)
   ============================================================================ */

/**
 * 'full'   — the pane renders its own header row (title, path, chips, actions).
 * 'tabbar' — the pane is the active tab of a pane group: no header row; its action cluster is
 *            portaled into that group's tab strip slot (`tabbarSlotId`, default
 *            #vice-tabbar-actions). Falls back to 'full' while the slot is absent.
 */
export type PaneHeaderMode = 'full' | 'tabbar';

export const TABBAR_ACTIONS_ID = 'vice-tabbar-actions';
/** Slot in the bottom status bar for the focused pane's details (paneInfoInStatusBar). */
export const STATUSBAR_PANE_SLOT_ID = 'vice-statusbar-pane';

/**
 * Resolves the tab bar action slot (default #vice-tabbar-actions; each pane group renders its own
 * `vice-tabbar-actions-<leafId>` slot) while `enabled`. The slot may mount after the pane or be
 * re-created by App, so it is re-checked when its parent's children change (MutationObserver on
 * the parent only — never the whole document, xterm mutates the DOM constantly), with a short rAF
 * retry burst on mount and a cheap low-frequency safety poll. Returns null when disabled/absent.
 */
export function useTabbarActionsSlot(
  enabled: boolean,
  slotId: string = TABBAR_ACTIONS_ID
): HTMLElement | null {
  const [slot, setSlot] = useState<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (!enabled) {
      setSlot(null);
      return;
    }
    let disposed = false;
    let raf = 0;
    let retries = 0;
    let observer: MutationObserver | null = null;
    let observedParent: Node | null = null;

    const schedule = () => {
      if (!raf && !disposed) raf = requestAnimationFrame(check);
    };
    function check() {
      raf = 0;
      if (disposed) return;
      const el = document.getElementById(slotId);
      setSlot((prev) => (prev === el ? prev : el));
      const parent = el?.parentNode ?? null;
      if (parent !== observedParent) {
        observer?.disconnect();
        observer = null;
        observedParent = parent;
        if (parent) {
          observer = new MutationObserver(schedule);
          observer.observe(parent, { childList: true });
        }
      }
      if (!el && retries < 30) {
        retries += 1;
        schedule();
      }
    }

    check();
    const poll = window.setInterval(check, 500);
    return () => {
      disposed = true;
      observer?.disconnect();
      if (raf) cancelAnimationFrame(raf);
      window.clearInterval(poll);
    };
  }, [enabled, slotId]);

  if (!enabled) return null;
  // Never portal into the previous group's slot for the one render before the effect re-resolves
  // (a tab moved to another group): resolve the new slot directly instead.
  if (slot && slot.id === slotId && slot.isConnected) return slot;
  return document.getElementById(slotId);
}

/** Replaces the Windows/Unix user home prefix with `~` for compact display. */
export function tildifyPath(p: string): string {
  if (!p) return '';
  return p.replace(/^[A-Za-z]:[\\/]Users[\\/][^\\/]+(?=[\\/]|$)/i, '~').replace(/^\/(?:home|Users)\/[^/]+(?=\/|$)/, '~');
}

/**
 * Muted mono path that truncates from the LEFT so the folder / file name stays visible.
 * (rtl container + ltr-isolated inner text; the ellipsis lands at the start.)
 */
export const PanePath: React.FC<{
  path: string;
  title?: string;
  onClick?: (e: React.MouseEvent) => void;
  className?: string;
}> = ({ path, title, onClick, className = '' }) => (
  <span
    className={`pane-path ${onClick ? 'clickable' : ''} ${className}`}
    title={title ?? path}
    onClick={onClick}
  >
    <bdi>{tildifyPath(path)}</bdi>
  </span>
);

export interface PaneMenuItem {
  id: string;
  label: string;
  icon?: React.ReactNode;
  /** Right-aligned hint: keyboard shortcut or short secondary text */
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  /** Draw a separator above this item */
  separatorBefore?: boolean;
  onSelect: () => void;
}

interface PaneMenuButtonProps {
  items: PaneMenuItem[];
  /** Tooltip + accessible name for the trigger */
  title: string;
  /** Optional muted header line (e.g. the pane's full path) */
  header?: string;
  className?: string;
  children: React.ReactNode;
  minWidth?: number;
}

/**
 * Trigger button + dropdown menu (`.dropdown-menu` / `.dropdown-item`). The menu is portaled into
 * `.app-shell` (theme variables live there) with position: fixed computed from the trigger rect,
 * so it never clips inside a pane or the tab bar and never overflows the window.
 * Keyboard: Enter/Space/ArrowDown open + focus first item, ArrowUp/Down/Home/End move, Esc closes
 * (focus returns to the trigger), Tab closes. Click outside / window resize / blur close it.
 */
export const PaneMenuButton: React.FC<PaneMenuButtonProps> = ({
  items,
  title,
  header,
  className = 'icon-btn sm',
  children,
  minWidth = 224,
}) => {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; maxHeight: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuId = useId();

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    setPos(null);
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
  }, []);

  // Position from the trigger rect, measured after the (invisible) first render of the menu
  useLayoutEffect(() => {
    if (!open) return;
    const btn = triggerRef.current;
    const menu = menuRef.current;
    if (!btn || !menu) return;
    const margin = 8;
    const r = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = menu.offsetWidth || minWidth;
    const h = menu.scrollHeight || menu.offsetHeight;
    const left = Math.max(margin, Math.min(r.right - w, vw - w - margin));
    const spaceBelow = vh - r.bottom - 4 - margin;
    const spaceAbove = r.top - 4 - margin;
    let top: number;
    let maxHeight: number;
    if (h <= spaceBelow || spaceBelow >= spaceAbove) {
      top = r.bottom + 4;
      maxHeight = Math.max(120, spaceBelow);
    } else {
      maxHeight = Math.max(120, spaceAbove);
      top = Math.max(margin, r.top - 4 - Math.min(h, maxHeight));
    }
    setPos((prev) =>
      prev && prev.top === top && prev.left === left && prev.maxHeight === maxHeight
        ? prev
        : { top, left, maxHeight }
    );
  }, [open, minWidth, items.length, header]);

  // Focus the first enabled item once positioned (only on open, not on every reposition)
  const positioned = pos !== null;
  useEffect(() => {
    if (!open || !positioned) return;
    const first = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)');
    first?.focus({ preventScroll: true });
  }, [open, positioned]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (menuRef.current?.contains(t) || triggerRef.current?.contains(t)) return;
      close(false);
    };
    const onKey = (e: KeyboardEvent) => {
      // Focus left the menu (e.g. back in xterm): close, but let Esc still reach the terminal
      if (e.key === 'Escape' && !menuRef.current?.contains(document.activeElement)) close(false);
    };
    const onDismiss = () => close(false);
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onDismiss);
    window.addEventListener('blur', onDismiss);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onDismiss);
      window.removeEventListener('blur', onDismiss);
    };
  }, [open, close]);

  const onMenuKeyDown = (e: React.KeyboardEvent) => {
    const nodes = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []
    );
    const idx = nodes.indexOf(document.activeElement as HTMLButtonElement);
    const move = (next: number) => {
      e.preventDefault();
      e.stopPropagation();
      if (nodes.length) nodes[(next + nodes.length) % nodes.length]?.focus({ preventScroll: true });
    };
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === 'ArrowDown') move(idx + 1);
    else if (e.key === 'ArrowUp') move(idx <= 0 ? nodes.length - 1 : idx - 1);
    else if (e.key === 'Home') move(0);
    else if (e.key === 'End') move(nodes.length - 1);
    else if (e.key === 'Tab') close(false);
  };

  const portalHost =
    open && triggerRef.current
      ? ((triggerRef.current.closest('.app-shell') as HTMLElement | null) ?? document.body)
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`${className} ${open ? 'active' : ''}`}
        title={title}
        aria-label={title}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          if (open) close(false);
          else setOpen(true);
        }}
        onKeyDown={(e) => {
          if (!open && e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        {children}
      </button>
      {portalHost &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            role="menu"
            aria-label={title}
            className="dropdown-menu pane-menu"
            style={{
              top: pos?.top ?? 0,
              left: pos?.left ?? 0,
              minWidth,
              maxHeight: pos?.maxHeight,
              visibility: pos ? 'visible' : 'hidden',
            }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
            onKeyDown={onMenuKeyDown}
          >
            {header && (
              <div className="dropdown-header pane-menu-header" title={header}>
                <bdi>{header}</bdi>
              </div>
            )}
            {items.map((item) => (
              <React.Fragment key={item.id}>
                {item.separatorBefore && <div className="dropdown-sep" role="separator" />}
                <button
                  type="button"
                  role="menuitem"
                  className={`dropdown-item pane-menu-item ${item.danger ? 'danger' : ''}`}
                  disabled={item.disabled}
                  onClick={() => {
                    close(false);
                    item.onSelect();
                  }}
                >
                  <span className="pane-menu-item-left">
                    <span className="pane-menu-icon">{item.icon}</span>
                    <span className="pane-menu-label">{item.label}</span>
                  </span>
                  {item.hint && <span className="ctx-kbd">{item.hint}</span>}
                </button>
              </React.Fragment>
            ))}
          </div>,
          portalHost
        )}
    </>
  );
};

/**
 * The pane's action cluster portaled into the tab bar slot (tabbar header mode). `info` (compact
 * chips: git branch, context meter, file meta) leads the cluster, followed by the actions.
 */
export const PaneTabbarCluster: React.FC<{
  slot: HTMLElement;
  info?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}> = ({ slot, info, children, className = '' }) =>
  createPortal(
    <div
      className={`pane-tabbar-cluster ${className}`}
      onMouseDown={(e) => e.stopPropagation()}
      onDragStart={(e) => e.stopPropagation()}
    >
      {info && <div className="pane-tabbar-info">{info}</div>}
      {info && <span className="pane-tabbar-sep" aria-hidden="true" />}
      <div className="pane-tabbar-actions">{children}</div>
    </div>,
    slot
  );

interface TerminalPaneProps {
  session: TerminalSession;
  /** Title to show (the chat's title while the tab has its default name); defaults to the session's. */
  displayTitle?: string;
  leafId: string;
  focused: boolean;
  canZoom: boolean;
  isZoomed: boolean;
  fontSize: number;
  fontFamily: string;
  themeId: TerminalThemeId;
  /** Bumps when custom theme colors change under the same id (Theme Maker live preview / edits). */
  themeVersion?: number;
  smoothCursor: boolean;
  /** The pane's chips and Prompts / Find go to the status bar while it is the focused pane. */
  infoInStatusBar?: boolean;
  snippets: PromptSnippet[];
  profiles?: ClaudeProfile[];
  /** The default account: its tag is implied and not shown on the pane. */
  defaultProfileId?: string;
  /**
   * Mounted but not visible (zoom-covered or undocked background session). While hidden the pane
   * never fits / resizes the pty, never takes focus and pauses its polling; it refits on reveal.
   */
  hidden?: boolean;
  /**
   * 'full' (default): own header row. 'tabbar': the active pane of a tab group — no header row,
   * the action cluster is portaled into its group strip's slot `tabbarSlotId` (hidden panes never
   * portal).
   */
  headerMode?: PaneHeaderMode;
  /** Id of the tab-strip slot this pane portals into in 'tabbar' mode (its group's strip). */
  tabbarSlotId?: string;
  // Id-parameterised callbacks so the parent can pass stable references (React.memo friendly)
  onFocus: (leafId: string) => void;
  onHideFromDock: (leafId: string) => void;
  onTerminate: (sessionId: string) => void;
  onRestart: (sessionId: string) => void;
  onToggleZoom: (leafId: string) => void;
  onAdjustFontSize: (delta: number | 'reset') => void;
  onDockDrop: (draggedSessionId: string, targetLeafId: string, zone: DockDropZone) => void;
  onOpenFileInTab?: (rawPath: string, baseCwd?: string) => void;
  onOpenGitDiffTab?: (cwd: string) => void;
  onHandoff?: (sourceSession: TerminalSession, targetTool: ToolKind, targetProfileId?: string) => void;
}

function quotePathForTerminal(filePath: string): string {
  if (!filePath) return '';
  if (/\s/.test(filePath)) {
    return `"${filePath.replace(/"/g, '\\"')}"`;
  }
  // Characters a macOS / Linux shell would act on
  if (!isWindowsHost() && /[^\w@%+=:,./~-]/.test(filePath)) return `'${filePath.replace(/'/g, `'\\''`)}'`;
  return filePath;
}

function isAppLevelShortcut(ev: KeyboardEvent): boolean {
  const key = ev.key.toLowerCase();
  if (ev.ctrlKey && key === 'tab') return true;
  if (modKey(ev) && !ev.altKey) {
    // Keep Ctrl+O, Ctrl+T, Ctrl+B free so Claude Code receives its native sub-agent/task/transcript shortcuts!
    if (!ev.shiftKey && (key === 'k' || key === '\\')) return true;
    if (ev.shiftKey && (key === 'd' || key === 'w' || key === 'z' || key === 'b' || key === 't' || key === 'o' || key === 'p')) {
      return true;
    }
    if (key === 'tab') return true;
    // Ctrl+PageUp / PageDown: previous / next workspace
    if (!ev.shiftKey && (ev.key === 'PageUp' || ev.key === 'PageDown')) return workspaceShortcuts.enabled;
    if (!ev.shiftKey && /^[1-9]$/.test(key)) return true;
    if (ev.key === '=' || ev.key === '+' || ev.key === '-' || ev.key === '0') return true;
  }
  if (ev.altKey && !ev.ctrlKey && !ev.metaKey && (key === 'w' || ev.code === 'KeyW')) return true;
  return false;
}

function computeDropZone(e: React.DragEvent, el: HTMLElement): DockDropZone {
  const rect = el.getBoundingClientRect();
  const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
  const relY = (e.clientY - rect.top) / Math.max(1, rect.height);
  const edge = 0.26;

  // Check distance to each edge; pick the closest edge if within threshold
  const dLeft = relX;
  const dRight = 1 - relX;
  const dTop = relY;
  const dBottom = 1 - relY;
  const minEdge = Math.min(dLeft, dRight, dTop, dBottom);

  if (minEdge > edge) return 'center';
  if (minEdge === dLeft) return 'left';
  if (minEdge === dRight) return 'right';
  if (minEdge === dTop) return 'top';
  return 'bottom';
}

const ZONE_LABELS: Record<DockDropZone, string> = {
  left: 'Dock Left',
  right: 'Dock Right',
  top: 'Dock Top',
  bottom: 'Dock Bottom',
  center: 'Swap Pane',
};

interface DetectedWinPath {
  startIndex: number; // 0-based inclusive
  endIndex: number;   // 0-based exclusive
  text: string;
}

/**
 * Finds file/folder paths on a terminal line (Windows ones, and /… on macOS / Linux), including paths with spaces
 * (e.g. "E:\Unity Projects\Quorum\unity\Builds\Mono\Crosshaven.exe").
 */
function findPathsInLine(lineText: string): DetectedWinPath[] {
  const results: DetectedWinPath[] = [];
  const used: Array<[number, number]> = [];

  const overlaps = (s: number, e: number) =>
    used.some(([us, ue]) => s < ue && e > us);

  const addMatch = (s: number, e: number, raw: string) => {
    const trimmed = raw.replace(/[.,;)\]]+$/, '');
    const end = s + trimmed.length;
    if (trimmed.length < 4 || overlaps(s, end)) return;
    used.push([s, end]);
    results.push({ startIndex: s, endIndex: end, text: trimmed });
  };

  // 1) Quoted paths (preserves spaces inside quotes cleanly, supports both \ and /)
  const quotedRe = /["']([A-Za-z]:[\\/][^"'\r\n<>|*?\t]{2,})["']/g;
  let m: RegExpExecArray | null;
  while ((m = quotedRe.exec(lineText)) !== null) {
    const inner = m[1].trim();
    const innerOffset = m[0].indexOf(inner);
    addMatch(m.index + innerOffset, m.index + innerOffset + inner.length, inner);
  }

  // 2) Unquoted paths ending in a file extension (supports spaces inside folder names & \ or /)
  const extPathRe =
    /(?:^|[\s([{'"])([A-Za-z]:[\\/](?:[^\\/:*?"<>|\r\n]+[\\/])*[^\\/:*?"<>|\r\n]+\.[A-Za-z0-9]{1,8}(?::\d+(?::\d+)?)?)/g;
  while ((m = extPathRe.exec(lineText)) !== null) {
    const candidate = m[1].trim();
    const offset = m.index + m[0].indexOf(candidate);
    addMatch(offset, offset + candidate.length, candidate);
  }

  // 3) Unquoted spaceless folder/file paths (e.g. C:\Users\name\project or E:/Projects/foo.png)
  const plainRe = /([A-Za-z]:[\\/][^\s"'`<>|*?()[\]{}]+)/g;
  while ((m = plainRe.exec(lineText)) !== null) {
    addMatch(m.index, m.index + m[1].length, m[1]);
  }

  if (!isWindowsHost()) for (const h of findPosixPaths(lineText)) addMatch(h.index, h.index + h.text.length, h.text);

  return results;
}

/** Minimal view of an xterm buffer (for the multi-line path finder below). */
interface LinkBufferLike {
  getLine(y: number): { isWrapped: boolean; translateToString(trimRight?: boolean): string } | undefined;
}

/** A piece of a logical line: buffer row `y` (0-based), from cell `col`, at `at` in the joined text. */
interface LogicalSegment {
  y: number;
  col: number;
  at: number;
  len: number;
}

/**
 * How row y+1 continues row y: '' when the terminal wrapped it, ' ' when the program word-wrapped
 * it (Claude Code breaks a long line at a space and indents the rest: row y is too full for the
 * next row's first word), null when it is a new line.
 */
function rowJoin(buf: LinkBufferLike, y: number, cols: number): '' | ' ' | null {
  const next = buf.getLine(y + 1);
  const cur = buf.getLine(y);
  if (!next || !cur) return null;
  if (next.isWrapped) return '';
  const a = cur.translateToString(true);
  const b = next.translateToString(true);
  if (!a.trim() || !/^\s+\S/.test(b)) return null;
  const firstWord = b.trim().split(/\s/)[0];
  return a.length + 1 + firstWord.length > cols - 4 ? ' ' : null;
}

/**
 * The logical line around buffer row `y` (0-based), up to `span` rows either way, joined back
 * into one string, with where each piece sits so matches can be mapped to cells.
 */
function logicalLineAt(buf: LinkBufferLike, y: number, cols: number, span = 4): { text: string; segs: LogicalSegment[] } {
  let top = y;
  while (top > 0 && y - top < span && rowJoin(buf, top - 1, cols) !== null) top -= 1;
  let bottom = y;
  while (bottom - y < span && rowJoin(buf, bottom, cols) !== null) bottom += 1;
  let text = '';
  const segs: LogicalSegment[] = [];
  for (let r = top; r <= bottom; r++) {
    const raw = buf.getLine(r)?.translateToString(true) ?? '';
    let col = 0;
    let piece = raw;
    if (r > top) {
      const join = rowJoin(buf, r - 1, cols);
      if (join === ' ') {
        col = raw.length - raw.trimStart().length;
        piece = raw.trimStart();
        text = text.replace(/\s+$/, '') + ' ';
      }
    }
    segs.push({ y: r, col, at: text.length, len: piece.length });
    text += piece;
  }
  return { text, segs };
}

/** Joined-text index -> buffer cell (1-based x, 1-based y), for xterm link ranges. */
function cellAt(segs: LogicalSegment[], index: number, isEnd: boolean): { x: number; y: number } {
  let seg = segs[0];
  for (const s of segs) {
    if (isEnd ? s.at < index : s.at <= index) seg = s;
  }
  // an end that falls on a joining space belongs to the end of the row before it
  const off = Math.min(index - seg.at, seg.len);
  return { x: seg.col + off + (isEnd ? 0 : 1), y: seg.y + 1 };
}

/**
 * The main process keeps only the last MAX_BUFFER_CHARS of pty output, cut at an arbitrary char.
 * Replaying from that point can start inside an ANSI escape sequence (garbling colours / cursor
 * state). When the snapshot looks truncated, start replay at a safe boundary instead.
 */
const PTY_REPLAY_CAP_CHARS = 260_000;

function alignReplayBuffer(buffer: string): string {
  if (buffer.length < PTY_REPLAY_CAP_CHARS - 2048) return buffer;
  const SCAN = 16_384;
  let start = -1;
  const nlIdx = buffer.indexOf('\n');
  if (nlIdx !== -1 && nlIdx < SCAN) {
    start = nlIdx + 1;
  } else {
    // No newline near the cut: skip a partial escape sequence by starting at the next ESC.
    const escIdx = buffer.indexOf('\x1b');
    if (escIdx !== -1 && escIdx < SCAN) start = escIdx;
  }
  if (start <= 0) return buffer;
  // Never start on the second half of a surrogate pair
  const code = buffer.charCodeAt(start);
  if (code >= 0xdc00 && code <= 0xdfff) start += 1;
  // Reset SGR attributes that were set before the cut
  return `\x1b[0m${buffer.slice(start)}`;
}

type XtermCoreAccess = {
  _core?: {
    coreService?: { isCursorHidden?: boolean };
    /** xterm 5's DOM scroll area: re-applies the buffer's scroll position to the element. */
    viewport?: {
      syncScrollArea?: (immediate?: boolean) => void;
      /** Where xterm believes the scroll element is; syncScrollArea skips the sync when it matches. */
      _lastScrollTop?: number;
    };
    _renderService?: {
      dimensions?: {
        css?: { cell?: { width: number; height: number } };
      };
    };
  };
};

const TerminalPaneInner: React.FC<TerminalPaneProps> = ({
  session,
  displayTitle,
  leafId,
  hidden = false,
  headerMode = 'full',
  tabbarSlotId = TABBAR_ACTIONS_ID,
  focused,
  canZoom,
  isZoomed,
  fontSize,
  fontFamily,
  themeId,
  themeVersion = 0,
  smoothCursor,
  infoInStatusBar = true,
  snippets,
  profiles = [],
  defaultProfileId,
  onFocus,
  onHideFromDock,
  onTerminate,
  onRestart,
  onToggleZoom,
  onAdjustFontSize,
  onDockDrop,
  onOpenFileInTab,
  onOpenGitDiffTab,
  onHandoff,
}) => {
  const paneRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const caretRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const snippetPopoverRef = useRef<HTMLDivElement | null>(null);
  const handoffPopoverRef = useRef<HTMLDivElement | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);

  const smoothCursorRef = useRef(smoothCursor);
  const hiddenRef = useRef(hidden);
  // Last cols/rows sent to the pty (only send resizeSession when it actually changes)
  const lastSentSizeRef = useRef<{ cols: number; rows: number } | null>(null);
  const syncFitRef = useRef<((forceRedrawNudge?: boolean) => void) | null>(null);
  const focusedRef = useRef(focused);
  const statusRef = useRef(session.status);
  const adjustFontRef = useRef(onAdjustFontSize);
  const openFileInTabRef = useRef(onOpenFileInTab);
  const sessionCwdRef = useRef(session.cwd);
  const prevCaretPosRef = useRef<{ x: number; y: number; initialized: boolean }>({
    x: 0,
    y: 0,
    initialized: false,
  });
  const typingTimerRef = useRef<number | null>(null);

  smoothCursorRef.current = smoothCursor;
  hiddenRef.current = hidden;
  focusedRef.current = focused;
  statusRef.current = session.status;
  adjustFontRef.current = onAdjustFontSize;
  openFileInTabRef.current = onOpenFileInTab;
  sessionCwdRef.current = session.cwd;

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [snippetsOpen, setSnippetsOpen] = useState(false);
  /** Where the Prompts list opens when its button is in the status bar (fixed, above the button). */
  const [promptsAnchor, setPromptsAnchor] = useState<{ left: number; bottom: number } | null>(null);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [ctxUsage, setCtxUsage] = useState<SessionContextUsage | null>(null);
  const [scrolledUp, setScrolledUp] = useState(false);
  /** Scroll position the last time the pane was visible (restored when it shows again). */
  const visibleScrollRef = useRef<{ atBottom: boolean; y: number }>({ atBottom: true, y: 0 });
  // Activity cards share this corner; let them move above the "Jump to Bottom" button.
  useEffect(() => {
    window.dispatchEvent(new Event('vice:jump-bottom-visibility'));
  }, [scrolledUp]);
  const [copiedFeedback, setCopiedFeedback] = useState(false);
  const [dropZone, setDropZone] = useState<DockDropZone | null>(null);
  const [fileDragOver, setFileDragOver] = useState(false);
  const [gitStatus, setGitStatus] = useState<GitFolderStatus | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    hasSelection: boolean;
  } | null>(null);
  const [hoveredPath, setHoveredPath] = useState<{
    path: string;
    x: number;
    y: number;
  } | null>(null);
  const pathHideTimerRef = useRef<number | null>(null);
  const [pastedShot, setPastedShot] = useState<{
    path: string;
    width?: number;
    height?: number;
    previewUrl?: string;
  } | null>(null);
  const pastedShotTimerRef = useRef<number | null>(null);

  const pasteFromClipboard = useCallback(async () => {
    const term = termRef.current;
    if (!term) return;
    try {
      const shot = await window.termdesk.saveClipboardImage();
      if (shot.hasImage && shot.path) {
        const token = `[Image: ${quotePathForTerminal(shot.path)}] `;
        term.paste(token);
        setPastedShot({
          path: shot.path,
          width: shot.width,
          height: shot.height,
          previewUrl: shot.previewUrl,
        });
        if (pastedShotTimerRef.current) window.clearTimeout(pastedShotTimerRef.current);
        pastedShotTimerRef.current = window.setTimeout(() => setPastedShot(null), 3500);
        return;
      }
    } catch {
      // fall back to text paste
    }
    try {
      const text = await navigator.clipboard.readText();
      if (text) term.paste(text);
    } catch {
      // ignore
    }
  }, []);

  const pasteFromClipboardRef = useRef(pasteFromClipboard);
  pasteFromClipboardRef.current = pasteFromClipboard;

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const themePreset = getTerminalTheme(themeId);

  const updateSmoothCaret = useCallback((fromTyping = false) => {
    const caret = caretRef.current;
    const container = hostRef.current;
    const term = termRef.current;
    if (!caret || !container || !term) return;
    if (hiddenRef.current) return;

    if (!smoothCursorRef.current || statusRef.current === 'exited') {
      caret.style.opacity = '0';
      return;
    }

    const screenEl = container.querySelector('.xterm-screen') as HTMLElement | null;
    if (!screenEl) {
      caret.style.opacity = '0';
      return;
    }

    const core = (term as unknown as XtermCoreAccess)._core;
    const isHiddenByPty = Boolean(core?.coreService?.isCursorHidden);
    const buf = term.buffer.active;
    const visibleRow = buf.cursorY + (buf.baseY - buf.viewportY);

    if (isHiddenByPty || visibleRow < 0 || visibleRow >= term.rows) {
      caret.style.opacity = '0';
      return;
    }

    const hostRect = container.getBoundingClientRect();
    const screenRect = screenEl.getBoundingClientRect();
    const cssCell = core?._renderService?.dimensions?.css?.cell;
    const cellW = cssCell?.width || screenRect.width / Math.max(1, term.cols);
    const cellH = cssCell?.height || screenRect.height / Math.max(1, term.rows);

    if (!cellW || !cellH) return;

    const offsetX = screenRect.left - hostRect.left;
    const offsetY = screenRect.top - hostRect.top;
    const nextX = offsetX + buf.cursorX * cellW;
    const nextY = offsetY + visibleRow * cellH;

    const prev = prevCaretPosRef.current;
    const rowJump = Math.abs(nextY - prev.y) / Math.max(1, cellH);

    if (!prev.initialized) {
      caret.style.transition = 'opacity 100ms ease';
      prev.initialized = true;
    } else if (rowJump > 6) {
      caret.style.transition = 'transform 45ms cubic-bezier(0.22, 1, 0.36, 1), opacity 100ms ease';
    } else {
      caret.style.transition = 'transform 72ms cubic-bezier(0.22, 1, 0.36, 1), opacity 100ms ease';
    }

    prev.x = nextX;
    prev.y = nextY;

    const caretHeight = Math.max(12, Math.round(cellH * 0.86));
    const verticalPad = Math.round((cellH - caretHeight) / 2);

    caret.style.height = `${caretHeight}px`;
    caret.style.transform = `translate3d(${nextX.toFixed(1)}px, ${(nextY + verticalPad).toFixed(1)}px, 0)`;
    caret.style.opacity = focusedRef.current ? '1' : '0.32';

    if (fromTyping || focusedRef.current) {
      caret.classList.add('typing');
      if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current);
      typingTimerRef.current = window.setTimeout(() => {
        caretRef.current?.classList.remove('typing');
      }, 480);
    }
  }, []);

  const refreshGit = useCallback(
    (force = false) => {
      if (!session.cwd) return;
      window.termdesk
        .getGitStatus(session.cwd, force)
        .then(setGitStatus)
        .catch(() => {});
    },
    [session.cwd]
  );

  const refreshContextUsage = useCallback(() => {
    if (session.tool !== 'claude') return;
    window.termdesk
      .getSessionContextUsage(session.id)
      .then((u) => {
        if (u && u.available) setCtxUsage(u);
      })
      .catch(() => {});
  }, [session.id, session.tool]);

  // Hidden (background / zoom-covered) panes pause git + context polling; they refresh on reveal.
  useEffect(() => {
    if (hidden) return;
    refreshGit(false);
    refreshContextUsage();
  }, [hidden, refreshGit, refreshContextUsage]);

  useEffect(() => {
    if (hidden || session.tool !== 'claude' || session.status === 'exited') return;
    const t = window.setInterval(refreshContextUsage, 18_000);
    return () => window.clearInterval(t);
  }, [hidden, session.tool, session.status, refreshContextUsage]);

  useEffect(() => {
    if (hiddenRef.current) return;
    if (session.status === 'idle' || session.status === 'waiting' || session.status === 'exited') {
      refreshGit(true);
      refreshContextUsage();
    }
    updateSmoothCaret(false);
  }, [session.status, refreshGit, refreshContextUsage, updateSmoothCaret]);

  // Ctrl + Mouse Wheel Zoom In / Out (capture phase so xterm doesn't scroll)
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    let lastWheelAt = 0;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !modKey(e)) return;
      e.preventDefault();
      e.stopPropagation();
      const now = Date.now();
      if (now - lastWheelAt < 55) return;
      lastWheelAt = now;
      if (e.deltaY < 0) adjustFontRef.current(1);
      else if (e.deltaY > 0) adjustFontRef.current(-1);
    };
    el.addEventListener('wheel', onWheel, { passive: false, capture: true });
    return () => {
      el.removeEventListener('wheel', onWheel, { capture: true } as EventListenerOptions);
    };
  }, []);

  // Close context menu on outside click, Escape, or window resize
  useEffect(() => {
    if (!contextMenu) return;
    const onMouseDown = (e: MouseEvent) => {
      if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
        setContextMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    const onResize = () => setContextMenu(null);
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
    };
  }, [contextMenu]);

  // Close snippet / handoff popovers on outside click or Escape
  useEffect(() => {
    if (!snippetsOpen && !handoffOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (snippetPopoverRef.current && !snippetPopoverRef.current.contains(e.target as Node)) {
        setSnippetsOpen(false);
      }
      if (handoffPopoverRef.current && !handoffPopoverRef.current.contains(e.target as Node)) {
        setHandoffOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSnippetsOpen(false);
        setHandoffOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [snippetsOpen, handoffOpen]);

  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;

    prevCaretPosRef.current = { x: 0, y: 0, initialized: false };

    const initialPreset = getTerminalTheme(themeId);
    const term = new Terminal({
      cursorBlink: !smoothCursorRef.current,
      cursorStyle: 'bar',
      fontSize,
      fontFamily,
      lineHeight: 1.16,
      scrollback: 12000,
      smoothScrollDuration: smoothCursorRef.current ? 110 : 0,
      allowProposedApi: true,
      // Direct 1-click OSC 8 hyperlinks with zero warnings
      linkHandler: {
        activate: (_event, uri) => {
          window.termdesk.openExternal(uri).catch(() => {});
        },
      },
      theme: smoothCursorRef.current
        ? { ...initialPreset.xterm, cursor: 'rgba(0,0,0,0)', cursorAccent: 'rgba(0,0,0,0)' }
        : initialPreset.xterm,
      windowsPty: {
        backend: 'conpty',
        buildNumber: 22621,
      },
    });

    const fit = new FitAddon();
    const search = new SearchAddon();
    // Direct 1-click plain URLs (only skipped if user actively dragged a text selection)
    const links = new WebLinksAddon((event, uri) => {
      if (term.hasSelection()) return;
      event.preventDefault();
      window.termdesk.openExternal(uri).catch(() => {});
    });

    term.loadAddon(fit);
    term.loadAddon(search);
    term.loadAddon(links);
    term.open(container);

    // Custom link provider for Windows file/folder paths (with 1-click Open + Reveal/Copy hover pill)
    const pathLinkDisposable = term.registerLinkProvider({
      provideLinks: (bufferLineNumber, callback) => {
        const buf = term.buffer.active;
        if (!buf.getLine(bufferLineNumber - 1)) {
          callback(undefined);
          return;
        }
        // A path the program wrapped over several rows is found on its joined logical line
        const { text, segs } = logicalLineAt(buf, bufferLineNumber - 1, term.cols);
        const matches = findPathsInLine(text)
          .map((hit) => ({ hit, start: cellAt(segs, hit.startIndex, false), end: cellAt(segs, hit.endIndex, true) }))
          .filter(({ start, end }) => start.y <= bufferLineNumber && end.y >= bufferLineNumber);
        if (matches.length === 0) {
          callback(undefined);
          return;
        }
        callback(
          matches.map(({ hit, start, end }) => ({
            text: hit.text,
            range: { start, end },
            activate: (event, uri) => {
              if (term.hasSelection()) return;
              event.preventDefault();
              if (isPathPreviewableByName(uri) && openFileInTabRef.current) {
                openFileInTabRef.current(uri, sessionCwdRef.current);
              } else {
                window.termdesk.openLocalPath(uri, false, sessionCwdRef.current).catch(() => {});
              }
            },
            hover: (event, uri) => {
              if (pathHideTimerRef.current) {
                window.clearTimeout(pathHideTimerRef.current);
                pathHideTimerRef.current = null;
              }
              const pillW = isPathPreviewableByName(uri) ? 292 : 224;
              const x = Math.max(10, Math.min(event.clientX - 40, window.innerWidth - pillW - 12));
              const y = Math.max(46, event.clientY - 40);
              setHoveredPath({ path: uri, x, y });
            },
            leave: () => {
              if (pathHideTimerRef.current) window.clearTimeout(pathHideTimerRef.current);
              pathHideTimerRef.current = window.setTimeout(() => {
                setHoveredPath(null);
              }, 320);
            },
          }))
        );
      },
    });

    termRef.current = term;
    fitRef.current = fit;
    searchRef.current = search;

    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== 'keydown') return true;

      if (isAppLevelShortcut(ev)) {
        return false;
      }

      if (modKey(ev) && !ev.shiftKey && ev.key.toLowerCase() === 'f') {
        ev.preventDefault();
        setSearchOpen(true);
        setTimeout(() => searchInputRef.current?.focus(), 20);
        return false;
      }

      if (primaryKey(ev) && ev.key.toLowerCase() === 'c' && (ev.shiftKey || term.hasSelection())) {
        const selected = term.getSelection();
        if (selected) {
          navigator.clipboard.writeText(selected).catch(() => {});
          term.clearSelection();
          return false;
        }
      }

      if (primaryKey(ev) && ev.key.toLowerCase() === 'v') {
        ev.preventDefault();
        pasteFromClipboardRef.current().catch(() => {});
        return false;
      }

      return true;
    });

    const inputDisposable = term.onData((data) => {
      window.termdesk.writeSession(session.id, data);
      requestAnimationFrame(() => updateSmoothCaret(true));
    });

    let caretRaf = 0;
    const scheduleCaret = (typing = false) => {
      cancelAnimationFrame(caretRaf);
      caretRaf = requestAnimationFrame(() => updateSmoothCaret(typing));
    };

    // While hidden (a background tab), the pane's scroll element can be reset to the top by the
    // browser (re-layout of the hidden slot) and xterm follows it. Only a visible pane's position
    // counts: it is remembered here and put back when the pane shows again.
    const updateScrollState = () => {
      if (hiddenRef.current) return;
      const buf = term.buffer.active;
      const distanceFromBottom = buf.baseY - buf.viewportY;
      visibleScrollRef.current = { atBottom: distanceFromBottom <= 4, y: buf.viewportY };
      setScrolledUp(distanceFromBottom > 4);
      scheduleCaret(false);
    };

    const cursorDisposable = term.onCursorMove(() => scheduleCaret(true));
    const scrollDisposable = term.onScroll(updateScrollState);
    const writeParsedDisposable = term.onWriteParsed(updateScrollState);
    const resizeDisposable = term.onResize(() => scheduleCaret(false));

    let active = true;
    lastSentSizeRef.current = null;
    // A pane mounted while hidden gets one local-only fit so replay isn't stuck at 80x24
    let localFitDone = false;

    const sendResize = (cols: number, rows: number) => {
      const last = lastSentSizeRef.current;
      if (last && last.cols === cols && last.rows === rows) return;
      lastSentSizeRef.current = { cols, rows };
      window.termdesk.resizeSession(session.id, cols, rows);
    };

    const syncFit = (forceRedrawNudge = false) => {
      if (!active) return;
      const isHidden = hiddenRef.current;
      if (isHidden && localFitDone) return;
      try {
        const core = (term as unknown as XtermCoreAccess)._core;
        const cell = core?._renderService?.dimensions?.css?.cell;
        const rect = container.getBoundingClientRect();
        if (cell && cell.width > 0 && cell.height > 0 && rect.width > 40 && rect.height > 40) {
          // Reserve scrollbar width + 6px vertical safety margin so bottom TUI status/sub-agent bars
          // NEVER get clipped at 4K / high-DPI Windows scaling (125% / 150% / 200%).
          const availW = Math.max(0, rect.width - 12);
          const availH = Math.max(0, rect.height - 6);
          const cols = Math.max(20, Math.floor(availW / cell.width));
          const rows = Math.max(8, Math.floor(availH / cell.height));
          if (term.cols !== cols || term.rows !== rows) {
            term.resize(cols, rows);
          }
          if (isHidden) {
            localFitDone = true;
          } else if (forceRedrawNudge && rows > 9) {
            // Intentional rows-1 -> rows nudge so full-screen TUIs repaint after replay
            window.termdesk.resizeSession(session.id, cols, rows - 1);
            lastSentSizeRef.current = { cols, rows: rows - 1 };
            window.setTimeout(() => {
              if (active) sendResize(cols, rows);
            }, 50);
          } else {
            sendResize(cols, rows);
          }
        } else {
          fit.fit();
          if (isHidden) {
            localFitDone = true;
          } else if (term.cols > 0 && term.rows > 0) {
            sendResize(term.cols, term.rows);
          }
        }
        scheduleCaret(false);
      } catch {
        // ignore layout race
      }
    };
    syncFitRef.current = syncFit;

    // Fit immediately BEFORE buffer hydration so fullscreen TUIs replay at true pane dimensions
    syncFit(false);

    // Lossless, zero-duplication hydration using monotonic buffer sequence numbers
    let hydrated = false;
    let pendingChunks: Array<{ data: string; seq: number }> = [];

    const unsubData = window.termdesk.onSessionData(({ sessionId, data, seq }) => {
      if (sessionId !== session.id) return;
      if (!hydrated) {
        pendingChunks.push({ data, seq });
      } else {
        term.write(data);
      }
    });

    window.termdesk.getSessionBuffer(session.id).then((snap) => {
      if (!active) return;
      syncFit(false);
      if (snap.buffer) {
        term.write(alignReplayBuffer(snap.buffer));
      }
      for (const chunk of pendingChunks) {
        if (chunk.seq > snap.seq) {
          term.write(chunk.data);
        }
      }
      pendingChunks = [];
      hydrated = true;
      requestAnimationFrame(() => syncFit(true));
    }).catch(() => {
      // Buffer unavailable: still flush live chunks so the pane isn't stuck un-hydrated
      if (!active) return;
      for (const chunk of pendingChunks) term.write(chunk.data);
      pendingChunks = [];
      hydrated = true;
    });

    // Re-fit once web/system fonts finish loading so cell metrics match 100% accurately
    let fontSettleTimer = window.setTimeout(() => syncFit(false), 180);
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        if (active) requestAnimationFrame(() => syncFit(false));
      });
    }

    // One rAF-coalesced fit per frame (ResizeObserver can fire several times per layout pass)
    let resizeRaf = 0;
    const resizeObserver = new ResizeObserver(() => {
      if (resizeRaf) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        syncFit();
      });
    });
    resizeObserver.observe(container);

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const menuWidth = 240;
      const menuHeight = 390;
      const x = Math.min(e.clientX, window.innerWidth - menuWidth - 10);
      const y = Math.min(e.clientY, window.innerHeight - menuHeight - 10);
      setContextMenu({
        x: Math.max(8, x),
        y: Math.max(8, y),
        hasSelection: term.hasSelection(),
      });
    };
    container.addEventListener('contextmenu', onContextMenu);

    return () => {
      active = false;
      syncFitRef.current = null;
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      window.clearTimeout(fontSettleTimer);
      if (pathHideTimerRef.current) window.clearTimeout(pathHideTimerRef.current);
      if (pastedShotTimerRef.current) window.clearTimeout(pastedShotTimerRef.current);
      cancelAnimationFrame(caretRaf);
      if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current);
      container.removeEventListener('contextmenu', onContextMenu);
      resizeObserver.disconnect();
      unsubData();
      pathLinkDisposable.dispose();
      cursorDisposable.dispose();
      scrollDisposable.dispose();
      writeParsedDisposable.dispose();
      resizeDisposable.dispose();
      inputDisposable.dispose();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      searchRef.current = null;
    };
  }, [session.id, updateSmoothCaret]);

  const fitTerminalSafe = useCallback(() => {
    syncFitRef.current?.(false);
  }, []);

  const prevCreatedAtRef = useRef(session.createdAt);
  useEffect(() => {
    if (prevCreatedAtRef.current !== session.createdAt) {
      // New pty (e.g. Restart Session reuses the id): it doesn't know our size yet -> force a send
      prevCreatedAtRef.current = session.createdAt;
      lastSentSizeRef.current = null;
    }
    requestAnimationFrame(fitTerminalSafe);
  }, [session.createdAt, fitTerminalSafe]);

  // Becoming visible again (tab switch / unzoom / un-hide): refit + resize the pty if needed
  useEffect(() => {
    if (hidden) return;
    // Put the scroll position back where it was when the pane was last visible (at the bottom, it
    // follows the output that came meanwhile), and make the scroll element match the buffer again.
    // Read it now: the refit below can fire scroll events that would overwrite it.
    const pos = { ...visibleScrollRef.current };
    const restoreScroll = () => {
      const term = termRef.current;
      if (!term) return;
      const buf = term.buffer.active;
      if (pos.atBottom) term.scrollToBottom();
      else term.scrollToLine(Math.min(pos.y, buf.baseY));
      visibleScrollRef.current = { atBottom: pos.atBottom, y: term.buffer.active.viewportY };
      try {
        // While hidden, the browser can reset the scroll element to the top without xterm noticing;
        // xterm then thinks they still match, skips the sync, and the next wheel scroll jumps from
        // the stale top. Forget the recorded position so the sync always re-applies it.
        const viewport = (term as unknown as XtermCoreAccess)._core?.viewport;
        if (viewport) {
          viewport._lastScrollTop = -1;
          viewport.syncScrollArea?.(true);
        }
      } catch {
        /* internal API moved: the scrollToLine above still placed the buffer */
      }
      const now = term.buffer.active;
      setScrolledUp(now.baseY - now.viewportY > 4);
    };
    let raf2 = 0;
    const raf = requestAnimationFrame(() => {
      // Never sent a size (mounted hidden & replayed) -> nudge so full-screen TUIs repaint
      syncFitRef.current?.(lastSentSizeRef.current === null);
      restoreScroll();
      updateSmoothCaret(false);
      // once more after the revealed slot's layout settles
      raf2 = requestAnimationFrame(restoreScroll);
    });
    return () => {
      cancelAnimationFrame(raf);
      cancelAnimationFrame(raf2);
    };
  }, [hidden, updateSmoothCaret]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    const preset = getTerminalTheme(themeId);
    term.options.fontSize = fontSize;
    term.options.fontFamily = fontFamily;
    term.options.cursorBlink = !smoothCursor;
    term.options.smoothScrollDuration = smoothCursor ? 110 : 0;
    term.options.theme = smoothCursor
      ? { ...preset.xterm, cursor: 'rgba(0,0,0,0)', cursorAccent: 'rgba(0,0,0,0)' }
      : preset.xterm;
    requestAnimationFrame(fitTerminalSafe);
  }, [fontSize, fontFamily, themeId, themeVersion, smoothCursor, fitTerminalSafe]);

  useEffect(() => {
    if (focused && !hidden) {
      termRef.current?.focus();
    }
    requestAnimationFrame(() => updateSmoothCaret(false));
  }, [focused, hidden, updateSmoothCaret]);

  const handleSearchNext = (dir: 'next' | 'prev') => {
    if (!searchQuery || !searchRef.current) return;
    if (dir === 'next') searchRef.current.findNext(searchQuery);
    else searchRef.current.findPrevious(searchQuery);
  };

  /** `send`: press Enter too (the snippet's own setting; Shift+click flips it). */
  const handleInjectSnippet = (snippet: PromptSnippet, send = Boolean(snippet.autoSend)) => {
    if (termRef.current) {
      termRef.current.paste(snippet.content);
      termRef.current.focus();
    } else {
      window.termdesk.writeSession(session.id, snippet.content);
    }
    if (send) {
      // Enter as its own write after the paste (same timing as handoff / phone prompts): sent in
      // one chunk with the text, agents read it as part of the paste, a newline, not a submit.
      const sid = session.id;
      setTimeout(() => window.termdesk.writeSession(sid, '\r'), snippet.content.includes('\n') ? 120 : 60);
    }
    setSnippetsOpen(false);
  };

  const handleCopyTranscript = async () => {
    const clean = await window.termdesk.getCleanTranscript(session.id);
    if (!clean) return;
    await navigator.clipboard.writeText(clean).catch(() => {});
    setCopiedFeedback(true);
    setTimeout(() => setCopiedFeedback(false), 1600);
  };

  const handleSaveTranscript = async () => {
    const clean = await window.termdesk.getCleanTranscript(session.id);
    if (!clean) return;
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    await window.termdesk.saveTranscript(`${session.title}-${stamp}.txt`, clean);
  };

  // 5-Zone Docking Drag-Over + OS File Drop
  const handleDragOver = (e: React.DragEvent) => {
    const types = Array.from(e.dataTransfer.types);
    if (types.includes('application/x-termdesk-session')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const el = paneRef.current;
      if (el) {
        const zone = computeDropZone(e, el);
        if (dropZone !== zone) setDropZone(zone);
      }
      if (fileDragOver) setFileDragOver(false);
    } else if (types.includes('Files') || types.includes('text/plain')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      if (!fileDragOver) setFileDragOver(true);
      if (dropZone !== null) setDropZone(null);
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setDropZone(null);
      setFileDragOver(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const activeZone = dropZone || 'center';
    setDropZone(null);
    setFileDragOver(false);

    const draggedSessionId = e.dataTransfer.getData('application/x-termdesk-session');
    if (draggedSessionId) {
      onDockDrop(draggedSessionId, leafId, activeZone);
      return;
    }

    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const paths: string[] = [];
      for (const file of Array.from(e.dataTransfer.files)) {
        const p = window.termdesk.getPathForFile(file);
        if (p) paths.push(quotePathForTerminal(p));
      }
      if (paths.length > 0) {
        const joined = paths.join(' ') + ' ';
        if (termRef.current) {
          termRef.current.paste(joined);
          termRef.current.focus();
        } else {
          window.termdesk.writeSession(session.id, joined);
        }
        onFocus(leafId);
      }
      return;
    }

    const droppedText = e.dataTransfer.getData('text/plain');
    if (droppedText && /^([A-Za-z]:[\\/]|\/[^/\r\n]+[^\r\n]*$)/.test(droppedText.trim())) {
      const token = `${quotePathForTerminal(droppedText.trim())} `;
      if (termRef.current) {
        termRef.current.paste(token);
        termRef.current.focus();
      } else {
        window.termdesk.writeSession(session.id, token);
      }
      onFocus(leafId);
    }
  };

  const compatibleSnippets = snippets.filter(
    (s) => s.tool === 'all' || s.tool === session.tool
  );

  const dirtyTotal =
    (gitStatus?.staged || 0) + (gitStatus?.modified || 0) + (gitStatus?.untracked || 0);

  const cursorColor = themePreset.xterm.cursor || '#548af7';

  // Header mode: the only visible pane portals its actions into the tab bar (hidden panes never do).
  // If the slot is missing the pane falls back to its normal header.
  const tabbarSlot = useTabbarActionsSlot(headerMode === 'tabbar' && !hidden, tabbarSlotId);
  const headless = headerMode === 'tabbar' && (hidden || tabbarSlot !== null);
  // Status bar placement: only the focused, visible pane shows its details there; the tab bar then
  // keeps just the ⋯ menu (Find and Prompts are in it too).
  const statusSlot = useTabbarActionsSlot(!!infoInStatusBar && headless && !hidden && focused, STATUSBAR_PANE_SLOT_ID);
  const detailsInStatus = !!infoInStatusBar && headless;

  const isLive = session.status === 'running' || session.status === 'waiting';
  const closeTitle = isLive
    ? hk('Hide pane — keeps running in Sidebar → Active (Ctrl+Shift+W)')
    : hk('Close & free RAM — chat history stays in Chats (Ctrl+Shift+W)');
  const handleClosePane = () => {
    if (isLive) onHideFromDock(leafId);
    else onTerminate(session.id);
  };

  const profileTag =
    session.tool === 'claude' &&
    session.profileName &&
    profiles.length > 1 &&
    (!defaultProfileId || session.profileId !== defaultProfileId) ? (
      <span className="profile-tag pane-chip" title={`Claude account: ${session.profileName}`}>
        <span className="color-dot" style={{ background: session.profileColor || '#d49a6a' }} />
        {session.profileName}
      </span>
    ) : null;

  const gitChip = gitStatus?.isRepo ? (
    <button
      type="button"
      className={`git-pill pane-chip ${gitStatus.dirty ? 'dirty' : ''}`}
      title={`Git branch: ${gitStatus.branch}\nStaged: ${gitStatus.staged || 0}, Modified: ${gitStatus.modified || 0}, Untracked: ${gitStatus.untracked || 0}\n(Click to open Git Diff tab)`}
      onClick={(e) => {
        e.stopPropagation();
        if (onOpenGitDiffTab) onOpenGitDiffTab(session.cwd);
        else refreshGit(true);
      }}
    >
      <GitBranch size={11} />
      <span>{gitStatus.branch}</span>
      {dirtyTotal > 0 && <span className="git-dirty-count">*{dirtyTotal}</span>}
      {(gitStatus.ahead || 0) > 0 && <span>↑{gitStatus.ahead}</span>}
      {(gitStatus.behind || 0) > 0 && <span>↓{gitStatus.behind}</span>}
    </button>
  ) : null;

  const ctxChip = ctxUsage?.available
    ? (() => {
        const effectiveMax = ctxUsage.maxContextTokens || 200_000;
        const effectivePct = Math.min(
          100,
          Math.round((ctxUsage.contextTokens / effectiveMax) * 100)
        );
        const ctxLabel =
          ctxUsage.contextTokens >= 1_000_000
            ? `${(ctxUsage.contextTokens / 1_000_000).toFixed(2)}M`
            : ctxUsage.contextTokens >= 1_000
              ? `${Math.round(ctxUsage.contextTokens / 1_000)}k`
              : String(ctxUsage.contextTokens);
        const limitLabel =
          effectiveMax >= 1_000_000
            ? `${effectiveMax / 1_000_000}M`
            : `${Math.round(effectiveMax / 1_000)}k`;
        const model = `Model: ${ctxUsage.model || 'Claude'}`;
        const output = `Output: ${Math.round(ctxUsage.outputTokens / 1000)}k · ${ctxUsage.turns} turns`;
        // Window size unknown: show what is used, never a guessed limit
        if (ctxUsage.limitEstimated) {
          return (
            <span
              className="ctx-usage-pill pane-chip"
              title={`Context: ${ctxUsage.contextTokens.toLocaleString()} tokens (window size unknown)\n${model}\n${output}`}
            >
              <span>{ctxLabel} context</span>
            </span>
          );
        }
        const levelClass = effectivePct >= 85 ? 'critical' : effectivePct >= 65 ? 'warn' : '';
        return (
          <span
            className={`ctx-usage-pill pane-chip ${levelClass}`}
            title={`Context: ${ctxUsage.contextTokens.toLocaleString()} / ${effectiveMax.toLocaleString()} tokens (${effectivePct}%)\n${model}\n${output}`}
          >
            <span className="ctx-usage-bar">
              <span
                className="ctx-usage-fill"
                style={{ width: `${Math.max(2, Math.min(100, effectivePct))}%` }}
              />
            </span>
            <span>
              {effectivePct}% · {ctxLabel}/{limitLabel}
            </span>
          </span>
        );
      })()
    : null;

  // Secondary actions live in the ⋯ overflow menu (nothing removed, only moved)
  const overflowItems: PaneMenuItem[] = [];
  if (onHandoff && session.tool !== 'shell') {
    overflowItems.push({
      id: 'handoff',
      label: 'Hand off to another agent…',
      icon: <ArrowRightLeft size={13} />,
      hint: '0 tokens',
      onSelect: () => {
        setSnippetsOpen(false);
        setHandoffOpen(true);
      },
    });
  }
  overflowItems.push(
    {
      id: 'copy-transcript',
      label: 'Copy clean transcript',
      icon: <Copy size={13} />,
      separatorBefore: overflowItems.length > 0,
      onSelect: () => {
        void handleCopyTranscript();
      },
    },
    {
      id: 'save-transcript',
      label: 'Save transcript (.txt)',
      icon: <Download size={13} />,
      onSelect: () => {
        void handleSaveTranscript();
      },
    },
    {
      id: 'clear',
      label: 'Clear screen',
      icon: <Eraser size={13} />,
      onSelect: () => {
        termRef.current?.clear();
        termRef.current?.focus();
      },
    },
    {
      id: 'copy-cwd',
      label: 'Copy working directory',
      icon: <ClipboardCopy size={13} />,
      separatorBefore: true,
      onSelect: () => {
        navigator.clipboard.writeText(session.cwd).catch(() => {});
      },
    },
    {
      id: 'open-folder',
      label: `Open folder in ${fileManagerName()}`,
      icon: <FolderOpen size={13} />,
      onSelect: () => {
        window.termdesk.openInExplorer(session.cwd);
      },
    }
  );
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
  overflowItems.push({
    id: 'restart',
    label: 'Restart session',
    icon: <RotateCw size={13} />,
    separatorBefore: !canZoom,
    onSelect: () => {
      termRef.current?.reset();
      onRestart(session.id);
    },
  });
  if (headless) {
    // The tab carries its own close button, so the pane's hide/close lives in the menu here
    overflowItems.push({
      id: 'close',
      label: isLive ? 'Close tab (keeps running)' : 'Close tab & free RAM',
      icon: isLive ? <EyeOff size={13} /> : <X size={13} />,
      hint: hk('Ctrl+Shift+W'),
      onSelect: handleClosePane,
    });
  }
  if (isLive) {
    overflowItems.push({
      id: 'terminate',
      label: 'Terminate session',
      icon: <Power size={13} />,
      danger: true,
      onSelect: () => onTerminate(session.id),
    });
  }

  // Quick, non-navigating actions hand keyboard focus back to the terminal afterwards
  const REFOCUS_AFTER = new Set(['copy-transcript', 'save-transcript', 'copy-cwd', 'restart', 'zoom']);
  const menuItems = overflowItems.map((item) =>
    REFOCUS_AFTER.has(item.id)
      ? {
          ...item,
          onSelect: () => {
            item.onSelect();
            termRef.current?.focus();
          },
        }
      : item
  );

  const renderFindPrompts = () => (
    <>
      <button
        type="button"
        className={`icon-btn sm ${searchOpen ? 'active' : ''}`}
        title={hk('Find in terminal (Ctrl+F)')}
        aria-label="Find in terminal"
        onClick={(e) => {
          e.stopPropagation();
          setSearchOpen((v) => !v);
          setTimeout(() => searchInputRef.current?.focus(), 20);
        }}
      >
        <Search size={13} />
      </button>

      <button
        type="button"
        className={`icon-btn sm pane-prompts-btn ${snippetsOpen ? 'active' : ''}`}
        title="Quick prompts / snippets (0 extra tokens)"
        onClick={(e) => {
          e.stopPropagation();
          setHandoffOpen(false);
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          setPromptsAnchor((e.currentTarget as HTMLElement).closest('.status-bar') ? { left: Math.max(8, Math.min(r.left, window.innerWidth - 290)), bottom: window.innerHeight - r.top + 6 } : null);
          setSnippetsOpen((v) => !v);
        }}
      >
        <Sparkles size={12} />
        <span>Prompts</span>
        {compatibleSnippets.length > 0 && (
          <span className="pane-prompts-count">{compatibleSnippets.length}</span>
        )}
      </button>
    </>
  );

  const renderActions = (inTabbar: boolean) => (
    <>
      {!(inTabbar && detailsInStatus) && renderFindPrompts()}

      <PaneMenuButton
        items={menuItems}
        title={copiedFeedback ? 'Transcript copied' : 'More actions'}
        header={session.cwd}
        className={`icon-btn sm pane-more-btn ${handoffOpen ? 'active' : ''}`}
      >
        {copiedFeedback ? <Check size={13} color="var(--accent-shell)" /> : <Ellipsis size={15} />}
      </PaneMenuButton>

      {!inTabbar && (
        <button
          type="button"
          className="icon-btn sm pane-close-btn"
          title={closeTitle}
          aria-label={isLive ? 'Hide pane' : 'Close pane'}
          onClick={(e) => {
            e.stopPropagation();
            handleClosePane();
          }}
        >
          <X size={13} />
        </button>
      )}
    </>
  );

  const metaChips = gitChip || ctxChip ? (
    <>
      {gitChip}
      {ctxChip}
    </>
  ) : null;

  return (
    <div
      ref={paneRef}
      className={`terminal-pane ${focused ? 'focused' : ''} ${
        fileDragOver ? 'drag-over-file' : ''
      } ${headless ? 'pane-headless' : ''}`}
      style={{ background: themePreset.xterm.background }}
      onMouseDown={() => onFocus(leafId)}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Draggable pane header (drag onto any other pane edge to dock 2/3/4+ panels) */}
      {!headless && (
        <div
          className="pane-header pane-chrome"
          draggable
          onDragStart={(e) => {
            e.dataTransfer.setData('application/x-termdesk-session', session.id);
            e.dataTransfer.effectAllowed = 'move';
          }}
          title="Drag onto any pane edge to dock or split"
        >
          <div className="pane-header-left">
            <GripVertical size={13} className="pane-drag-grip" />
            <span className={`status-dot ${session.status}`} title={`Status: ${session.status}`} />
            <ToolLogo tool={session.tool} size={13} />
            <span className="pane-title" title={session.title}>
              {displayTitle || sessionDisplayTitle(session)}
            </span>
            {profileTag}
            {session.cwd && (
              <PanePath
                path={session.cwd}
                title={`${session.cwd}\n(Click to copy full path)`}
                onClick={(e) => {
                  e.stopPropagation();
                  navigator.clipboard.writeText(session.cwd).catch(() => {});
                }}
              />
            )}
          </div>

          {metaChips && <div className="pane-header-meta">{metaChips}</div>}

          <div className="pane-header-right" onMouseDown={(e) => e.stopPropagation()}>
            {renderActions(false)}
          </div>
        </div>
      )}

      {statusSlot && (
        <PaneTabbarCluster slot={statusSlot} className="in-statusbar" info={profileTag || metaChips ? <>{profileTag}{metaChips}</> : null}>
          {renderFindPrompts()}
        </PaneTabbarCluster>
      )}

      {tabbarSlot && (
        <PaneTabbarCluster
          slot={tabbarSlot}
          className={detailsInStatus ? 'compact' : ''}
          info={
            !detailsInStatus && (profileTag || metaChips) ? (
              <>
                {profileTag}
                {metaChips}
              </>
            ) : null
          }
        >
          {renderActions(true)}
        </PaneTabbarCluster>
      )}

      {handoffOpen && onHandoff && (
        <div
          ref={handoffPopoverRef}
          className="snippet-popover handoff-popover"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="dropdown-header">1-Click Agent Handoff (0 extra tokens)</div>
          {session.tool !== 'agy' && (
            <button
              className="dropdown-item"
              onClick={() => {
                setHandoffOpen(false);
                onHandoff(session, 'agy');
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <AgyIcon size={13} className="tool-svg-agy" />
                <span>Hand off to AGY</span>
              </span>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Split</span>
            </button>
          )}
          {session.tool !== 'codex' && (
            <button
              className="dropdown-item"
              onClick={() => {
                setHandoffOpen(false);
                onHandoff(session, 'codex');
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <CodexIcon size={13} className="tool-svg-codex" />
                <span>Hand off to Codex</span>
              </span>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Split</span>
            </button>
          )}
          {(profiles.length > 0 ? profiles : [{ id: 'default', name: 'Claude', color: '#d49a6a', configDir: '' }]).map(
            (p) => (
              <button
                key={p.id}
                className="dropdown-item"
                onClick={() => {
                  setHandoffOpen(false);
                  onHandoff(session, 'claude', p.id);
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <ClaudeIcon size={13} className="tool-svg-claude" />
                  <span className="color-dot" style={{ background: p.color }} />
                  <span>Hand off to Claude ({p.name})</span>
                </span>
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Split</span>
              </button>
            )
          )}
        </div>
      )}

      {searchOpen && (
        <div className="pane-search-bar" onMouseDown={(e) => e.stopPropagation()}>
          <Search size={13} color="var(--text-muted)" />
          <input
            ref={searchInputRef}
            value={searchQuery}
            placeholder="Find in terminal output..."
            onChange={(e) => {
              setSearchQuery(e.target.value);
              if (e.target.value) searchRef.current?.findNext(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSearchNext(e.shiftKey ? 'prev' : 'next');
              if (e.key === 'Escape') {
                setSearchOpen(false);
                termRef.current?.focus();
              }
            }}
          />
          <button className="icon-btn" onClick={() => handleSearchNext('prev')} title="Previous">
            <ChevronUp size={13} />
          </button>
          <button className="icon-btn" onClick={() => handleSearchNext('next')} title="Next">
            <ChevronDown size={13} />
          </button>
          <button
            className="icon-btn"
            onClick={() => {
              setSearchOpen(false);
              termRef.current?.focus();
            }}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {snippetsOpen &&
        (() => {
          // opened from the status bar: rendered at the page root, right above the button
          const popover = (
            <div
              ref={snippetPopoverRef}
              className={`snippet-popover ${statusSlot && promptsAnchor ? 'from-statusbar' : ''}`}
              style={statusSlot && promptsAnchor ? { left: promptsAnchor.left, bottom: promptsAnchor.bottom } : undefined}
              onMouseDown={(e) => e.stopPropagation()}
            >
              <div className="dropdown-header">Quick Prompt / Command Snippets</div>
              {compatibleSnippets.length === 0 ? (
                <div style={{ padding: '10px', color: 'var(--text-muted)', fontSize: 12.5 }}>
                  No snippets saved. You can add snippets in Settings.
                </div>
              ) : (
                compatibleSnippets.map((snip) => (
                  <button
                    key={snip.id}
                    className="dropdown-item"
                    onClick={(e) => handleInjectSnippet(snip, Boolean(snip.autoSend) !== e.shiftKey)}
                    title={
                      snip.autoSend
                        ? 'Sends right away · Shift+click: only type it'
                        : 'Types it into the prompt · Shift+click: send right away'
                    }
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 600 }}>{snip.title}</div>
                      <div
                        style={{
                          fontSize: 11.5,
                          color: 'var(--text-muted)',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          maxWidth: 230,
                        }}
                      >
                        {snip.content}
                      </div>
                    </div>
                    {snip.autoSend ? (
                      <SendHorizontal size={13} color="var(--text-muted)" />
                    ) : (
                      <TerminalIcon size={13} color="var(--text-muted)" />
                    )}
                  </button>
                ))
              )}
            </div>
          );
          return statusSlot && promptsAnchor ? createPortal(popover, document.body) : popover;
        })()}

      <div className="pane-xterm-frame">
        <div className="pane-xterm-host" ref={hostRef}>
          <div
            ref={caretRef}
            className={`smooth-caret ${focused ? 'focused' : ''}`}
            style={{
              backgroundColor: cursorColor,
              boxShadow: focused ? `0 0 8px ${cursorColor}66` : 'none',
            }}
          />
        </div>
      </div>

      {/* Floating 1-click Tab / Open / Reveal / Copy pill for hovered local file paths */}
      {hoveredPath && (() => {
        const canPreview = isPathPreviewableByName(hoveredPath.path) && Boolean(onOpenFileInTab);
        return (
          <div
            className="path-hover-pill"
            style={{ left: hoveredPath.x, top: hoveredPath.y }}
            onMouseEnter={() => {
              if (pathHideTimerRef.current) {
                window.clearTimeout(pathHideTimerRef.current);
                pathHideTimerRef.current = null;
              }
            }}
            onMouseLeave={() => {
              if (pathHideTimerRef.current) window.clearTimeout(pathHideTimerRef.current);
              pathHideTimerRef.current = window.setTimeout(() => setHoveredPath(null), 160);
            }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            {canPreview && (
              <button
                className="path-pill-btn primary"
                title={`Preview inside a Vice tab: ${hoveredPath.path}`}
                onClick={() => {
                  onOpenFileInTab?.(hoveredPath.path, session.cwd);
                  setHoveredPath(null);
                }}
              >
                <Eye size={12} /> Tab
              </button>
            )}
            <button
              className={`path-pill-btn ${!canPreview ? 'primary' : ''}`}
              title={`Open directly with default OS app: ${hoveredPath.path}`}
              onClick={() => {
                window.termdesk.openLocalPath(hoveredPath.path, false, session.cwd).catch(() => {});
                setHoveredPath(null);
              }}
            >
              <ExternalLink size={12} /> Open
            </button>
            <button
              className="path-pill-btn"
              title={`Show in ${fileManagerName()}`}
              onClick={() => {
                window.termdesk.openLocalPath(hoveredPath.path, true, session.cwd).catch(() => {});
                setHoveredPath(null);
              }}
            >
              <FolderOpen size={12} /> Reveal
            </button>
            <button
              className="path-pill-btn"
              title="Copy path"
              onClick={() => {
                navigator.clipboard.writeText(hoveredPath.path).catch(() => {});
                setHoveredPath(null);
              }}
            >
              <Copy size={11} />
            </button>
          </div>
        );
      })()}

      {pastedShot && (
        <button
          className="pasted-shot-pill"
          title={`Screenshot saved to ${pastedShot.path}\nClick to preview in a Vice tab`}
          onClick={(e) => {
            e.stopPropagation();
            onOpenFileInTab?.(pastedShot.path, session.cwd);
            setPastedShot(null);
          }}
        >
          {pastedShot.previewUrl && (
            <img src={pastedShot.previewUrl} alt="Pasted screenshot" className="pasted-shot-thumb" />
          )}
          <div className="pasted-shot-text">
            <div className="pasted-shot-title">Screenshot attached</div>
            <div className="pasted-shot-sub">
              {pastedShot.width && pastedShot.height
                ? `${pastedShot.width} × ${pastedShot.height} · Click to preview`
                : 'Saved to temp · Click to preview'}
            </div>
          </div>
        </button>
      )}

      {scrolledUp && (
        <button
          className="jump-bottom-btn"
          title="Jump to Bottom"
          onClick={(e) => {
            e.stopPropagation();
            termRef.current?.scrollToBottom();
            setScrolledUp(false);
            termRef.current?.focus();
          }}
        >
          <ArrowDown size={13} /> Jump to Bottom
        </button>
      )}

      {/* Rider-style 5-Zone Docking Preview Overlay */}
      {dropZone && (
        <div className={`dock-zone-preview zone-${dropZone}`}>
          <span className="dock-zone-label">{ZONE_LABELS[dropZone]}</span>
        </div>
      )}

      {fileDragOver && (
        <div className="pane-drop-overlay">Drop to paste file path</div>
      )}

      {session.status === 'exited' && (
        <div className="pane-exited-banner">
          <span>Session exited (exit code: {session.exitCode ?? 0})</span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              className="btn sm"
              onClick={() => {
                termRef.current?.reset();
                onRestart(session.id);
              }}
            >
              <RotateCw size={12} /> Restart
            </button>
            <button className="btn sm" onClick={() => onTerminate(session.id)}>
              Dismiss
            </button>
          </div>
        </div>
      )}

      {contextMenu && (
        <div
          ref={contextMenuRef}
          className="term-context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            className="ctx-item"
            disabled={!contextMenu.hasSelection}
            onClick={() => {
              const sel = termRef.current?.getSelection();
              if (sel) {
                navigator.clipboard.writeText(sel).catch(() => {});
                termRef.current?.clearSelection();
              }
              setContextMenu(null);
              termRef.current?.focus();
            }}
          >
            <span className="ctx-item-left">
              <Copy size={13} /> Copy
            </span>
            <span className="ctx-kbd">{hk('Ctrl+Shift+C')}</span>
          </button>

          <button
            className="ctx-item"
            onClick={() => {
              pasteFromClipboard().catch(() => {});
              setContextMenu(null);
              termRef.current?.focus();
            }}
          >
            <span className="ctx-item-left">
              <ClipboardPaste size={13} /> Paste (Text / Image)
            </span>
            <span className="ctx-kbd">{hk('Ctrl+V')}</span>
          </button>

          <button
            className="ctx-item"
            onClick={() => {
              termRef.current?.selectAll();
              setContextMenu(null);
              termRef.current?.focus();
            }}
          >
            <span className="ctx-item-left">
              <Type size={13} /> Select All
            </span>
          </button>

          <div className="dropdown-sep" />

          <button
            className="ctx-item"
            onClick={() => {
              setContextMenu(null);
              setSearchOpen(true);
              setTimeout(() => searchInputRef.current?.focus(), 20);
            }}
          >
            <span className="ctx-item-left">
              <Search size={13} /> Find in Terminal
            </span>
            <span className="ctx-kbd">{hk('Ctrl+F')}</span>
          </button>

          <button
            className="ctx-item"
            onClick={() => {
              termRef.current?.clear();
              setContextMenu(null);
              termRef.current?.focus();
            }}
          >
            <span className="ctx-item-left">
              <Eraser size={13} /> Clear Screen
            </span>
          </button>

          <button
            className="ctx-item"
            onClick={() => {
              setContextMenu(null);
              handleCopyTranscript();
            }}
          >
            <span className="ctx-item-left">
              <Copy size={13} /> Copy Clean Transcript
            </span>
          </button>

          <button
            className="ctx-item"
            onClick={() => {
              setContextMenu(null);
              handleSaveTranscript();
            }}
          >
            <span className="ctx-item-left">
              <Download size={13} /> Save Transcript (.txt)
            </span>
          </button>

          <div className="dropdown-sep" />

          <div className="ctx-font-row">
            <span className="ctx-item-left" style={{ color: 'var(--text-secondary)', fontSize: 12 }}>
              <Type size={13} /> Font Size
            </span>
            <div className="ctx-font-btns">
              <button
                className="mini-action-btn"
                title={hk('Decrease (Ctrl+Scroll / Ctrl+-)')}
                onClick={() => onAdjustFontSize(-1)}
              >
                A−
              </button>
              <button
                className="mini-action-btn"
                title={hk('Reset (Ctrl+0)')}
                onClick={() => onAdjustFontSize('reset')}
              >
                {fontSize}px
              </button>
              <button
                className="mini-action-btn"
                title={hk('Increase (Ctrl+Scroll / Ctrl++)')}
                onClick={() => onAdjustFontSize(1)}
              >
                A+
              </button>
            </div>
          </div>

          <div className="dropdown-sep" />

          <button
            className="ctx-item"
            onClick={() => {
              setContextMenu(null);
              window.termdesk.openInExplorer(session.cwd);
            }}
          >
            <span className="ctx-item-left">
              <FolderOpen size={13} /> Open Folder in {fileManagerName()}
            </span>
          </button>

          <button
            className="ctx-item"
            onClick={() => {
              setContextMenu(null);
              termRef.current?.reset();
              onRestart(session.id);
            }}
          >
            <span className="ctx-item-left">
              <RotateCw size={13} /> Restart Session
            </span>
          </button>

          <button
            className="ctx-item danger"
            onClick={() => {
              setContextMenu(null);
              onTerminate(session.id);
            }}
          >
            <span className="ctx-item-left">
              <Power size={13} /> Terminate Session
            </span>
          </button>
        </div>
      )}
    </div>
  );
};

// Memoised: App re-renders on every status tick / toast / sidebar drag; panes only re-render when
// their own props change (callbacks from App are stable).
export const TerminalPane = React.memo(TerminalPaneInner);
