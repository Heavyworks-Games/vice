import React, { useCallback, useEffect, useRef, useState } from 'react';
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
  ClipboardPaste,
  Copy,
  Download,
  Eraser,
  ExternalLink,
  Eye,
  FolderOpen,
  GitBranch,
  GripVertical,
  Maximize2,
  Minimize2,
  Power,
  RotateCw,
  Search,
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
import { AgyIcon, ClaudeIcon, CodexIcon, ToolLogo } from './ToolIcons';

interface TerminalPaneProps {
  session: TerminalSession;
  leafId: string;
  focused: boolean;
  canZoom: boolean;
  isZoomed: boolean;
  fontSize: number;
  fontFamily: string;
  themeId: TerminalThemeId;
  smoothCursor: boolean;
  snippets: PromptSnippet[];
  profiles?: ClaudeProfile[];
  /**
   * Mounted but not visible (zoom-covered or undocked background session). While hidden the pane
   * never fits / resizes the pty, never takes focus and pauses its polling; it refits on reveal.
   */
  hidden?: boolean;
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
  return filePath;
}

function shortFolderLabel(cwd: string): string {
  if (!cwd) return '';
  const parts = cwd.replace(/[\\/]+$/, '').split(/[\\/]/);
  if (parts.length <= 2) return cwd;
  return `${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
}

function isAppLevelShortcut(ev: KeyboardEvent): boolean {
  const key = ev.key.toLowerCase();
  if ((ev.ctrlKey || ev.metaKey) && !ev.altKey) {
    // Keep Ctrl+O, Ctrl+T, Ctrl+B free so Claude Code receives its native sub-agent/task/transcript shortcuts!
    if (!ev.shiftKey && (key === 'k' || key === '\\')) return true;
    if (ev.shiftKey && (key === 'd' || key === 'w' || key === 'z' || key === 'b' || key === 't' || key === 'o' || key === 'p')) {
      return true;
    }
    if (key === 'tab') return true;
    if (!ev.shiftKey && /^[1-9]$/.test(key)) return true;
    if (ev.key === '=' || ev.key === '+' || ev.key === '-' || ev.key === '0') return true;
  }
  if (ev.altKey && !ev.ctrlKey && !ev.metaKey && key === 'w') return true;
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
 * Finds Windows file/folder paths on a terminal line, including paths with spaces
 * (e.g. "E:\Unity Projects\Quorum\unity\Builds\Mono\Crosshaven.exe").
 */
function findWindowsPathsInLine(lineText: string): DetectedWinPath[] {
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

  return results;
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
    _renderService?: {
      dimensions?: {
        css?: { cell?: { width: number; height: number } };
      };
    };
  };
};

const TerminalPaneInner: React.FC<TerminalPaneProps> = ({
  session,
  leafId,
  hidden = false,
  focused,
  canZoom,
  isZoomed,
  fontSize,
  fontFamily,
  themeId,
  smoothCursor,
  snippets,
  profiles = [],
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
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [ctxUsage, setCtxUsage] = useState<SessionContextUsage | null>(null);
  const [scrolledUp, setScrolledUp] = useState(false);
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
      if (!e.ctrlKey && !e.metaKey) return;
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
        const line = term.buffer.active.getLine(bufferLineNumber - 1);
        if (!line) {
          callback(undefined);
          return;
        }
        const text = line.translateToString(true);
        const matches = findWindowsPathsInLine(text);
        if (matches.length === 0) {
          callback(undefined);
          return;
        }
        callback(
          matches.map((hit) => ({
            text: hit.text,
            range: {
              start: { x: hit.startIndex + 1, y: bufferLineNumber },
              end: { x: hit.endIndex, y: bufferLineNumber },
            },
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

      if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && ev.key.toLowerCase() === 'f') {
        ev.preventDefault();
        setSearchOpen(true);
        setTimeout(() => searchInputRef.current?.focus(), 20);
        return false;
      }

      if (ev.ctrlKey && ev.key.toLowerCase() === 'c' && (ev.shiftKey || term.hasSelection())) {
        const selected = term.getSelection();
        if (selected) {
          navigator.clipboard.writeText(selected).catch(() => {});
          term.clearSelection();
          return false;
        }
      }

      if (ev.ctrlKey && ev.key.toLowerCase() === 'v') {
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

    const updateScrollState = () => {
      const buf = term.buffer.active;
      const distanceFromBottom = buf.baseY - buf.viewportY;
      setScrolledUp(distanceFromBottom > 4);
      scheduleCaret(false);
    };

    const cursorDisposable = term.onCursorMove(() => scheduleCaret(true));
    const scrollDisposable = term.onScroll(updateScrollState);
    const writeParsedDisposable = term.onWriteParsed(() => {
      const buf = term.buffer.active;
      setScrolledUp(buf.baseY - buf.viewportY > 4);
      scheduleCaret(false);
    });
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
    const raf = requestAnimationFrame(() => {
      // Never sent a size (mounted hidden & replayed) -> nudge so full-screen TUIs repaint
      syncFitRef.current?.(lastSentSizeRef.current === null);
      updateSmoothCaret(false);
    });
    return () => cancelAnimationFrame(raf);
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
  }, [fontSize, fontFamily, themeId, smoothCursor, fitTerminalSafe]);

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

  const handleInjectSnippet = (snippet: PromptSnippet) => {
    if (termRef.current) {
      termRef.current.paste(snippet.content);
      termRef.current.focus();
    } else {
      window.termdesk.writeSession(session.id, snippet.content);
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
    if (droppedText && /^[A-Za-z]:[\\/]/.test(droppedText.trim())) {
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

  return (
    <div
      ref={paneRef}
      className={`terminal-pane ${focused ? 'focused' : ''} ${
        fileDragOver ? 'drag-over-file' : ''
      }`}
      style={{ background: themePreset.xterm.background }}
      onMouseDown={() => onFocus(leafId)}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Draggable Pane Header (drag onto any other pane edge to dock 2/3/4+ panels!) */}
      <div
        className="pane-header"
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData('application/x-termdesk-session', session.id);
          e.dataTransfer.effectAllowed = 'move';
        }}
        title="Drag header onto any pane edge to dock or split"
      >
        <div className="pane-header-left">
          <GripVertical size={13} className="pane-drag-grip" />
          <span className={`status-dot ${session.status}`} title={`Status: ${session.status}`} />
          <ToolLogo tool={session.tool} size={13} />
          {session.tool === 'claude' && session.profileName && (
            <span className="profile-tag" title={`Claude Account: ${session.profileName}`}>
              <span
                className="color-dot"
                style={{ background: session.profileColor || '#d49a6a' }}
              />
              {session.profileName}
            </span>
          )}
          <span className="pane-title" title={session.title}>
            {session.title}
          </span>
          {gitStatus?.isRepo && (
            <button
              className={`git-pill ${gitStatus.dirty ? 'dirty' : ''}`}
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
          )}
          {ctxUsage?.available && (() => {
            const effectiveMax = ctxUsage.maxContextTokens || 200_000;
            const effectivePct = Math.min(100, Math.round((ctxUsage.contextTokens / effectiveMax) * 100));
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
            const levelClass =
              effectivePct >= 85 ? 'critical' : effectivePct >= 65 ? 'warn' : '';
            return (
              <span
                className={`ctx-usage-pill ${levelClass}`}
                title={`Context: ${ctxUsage.contextTokens.toLocaleString()} / ${effectiveMax.toLocaleString()} tokens (${effectivePct}%)\nModel: ${
                  ctxUsage.model || 'Claude'
                }\nOutput: ${Math.round(ctxUsage.outputTokens / 1000)}k · ${
                  ctxUsage.turns
                } turns · 0 extra tokens`}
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
          })()}
          <span
            className="pane-cwd"
            title={`${session.cwd}\n(Click to copy full path)`}
            onClick={(e) => {
              e.stopPropagation();
              navigator.clipboard.writeText(session.cwd).catch(() => {});
            }}
            style={{ cursor: 'pointer' }}
          >
            {shortFolderLabel(session.cwd)}
          </span>
        </div>

        <div className="pane-header-right" onMouseDown={(e) => e.stopPropagation()}>
          <button
            className={`icon-btn ${searchOpen ? 'active' : ''}`}
            title="Find in Terminal (Ctrl+F)"
            onClick={(e) => {
              e.stopPropagation();
              setSearchOpen((v) => !v);
              setTimeout(() => searchInputRef.current?.focus(), 20);
            }}
          >
            <Search size={13} />
          </button>

          <button
            className={`icon-btn pane-prompts-btn ${snippetsOpen ? 'active' : ''}`}
            title="Quick Prompts / Snippets (0 extra tokens)"
            onClick={(e) => {
              e.stopPropagation();
              setHandoffOpen(false);
              setSnippetsOpen((v) => !v);
            }}
          >
            <Sparkles size={12} />
            <span>Prompts</span>
            {compatibleSnippets.length > 0 && (
              <span className="pane-prompts-count">{compatibleSnippets.length}</span>
            )}
          </button>

          {onHandoff && session.tool !== 'shell' && (
            <button
              className={`icon-btn ${handoffOpen ? 'active' : ''}`}
              title="1-Click Agent Handoff — transfer clean transcript to another agent/account"
              onClick={(e) => {
                e.stopPropagation();
                setSnippetsOpen(false);
                setHandoffOpen((v) => !v);
              }}
            >
              <ArrowRightLeft size={13} />
            </button>
          )}

          <button
            className="icon-btn"
            title="Copy Clean Transcript"
            onClick={(e) => {
              e.stopPropagation();
              handleCopyTranscript();
            }}
          >
            {copiedFeedback ? <Check size={13} color="var(--accent-shell)" /> : <Copy size={13} />}
          </button>

          <button
            className="icon-btn"
            title="Save Transcript (.txt)"
            onClick={(e) => {
              e.stopPropagation();
              handleSaveTranscript();
            }}
          >
            <Download size={13} />
          </button>

          <button
            className="icon-btn"
            title="Clear Screen"
            onClick={(e) => {
              e.stopPropagation();
              termRef.current?.clear();
            }}
          >
            <Eraser size={13} />
          </button>

          {canZoom && (
            <button
              className={`icon-btn ${isZoomed ? 'active' : ''}`}
              title={
                isZoomed
                  ? 'Restore Split Layout (Ctrl+Shift+Z)'
                  : 'Maximize Pane (Ctrl+Shift+Z)'
              }
              onClick={(e) => {
                e.stopPropagation();
                onToggleZoom(leafId);
              }}
            >
              {isZoomed ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
            </button>
          )}

          <button
            className="icon-btn"
            title="Restart Session"
            onClick={(e) => {
              e.stopPropagation();
              termRef.current?.reset();
              onRestart(session.id);
            }}
          >
            <RotateCw size={13} />
          </button>

          <button
            className="icon-btn"
            title={
              session.status === 'running' || session.status === 'waiting'
                ? 'Hide Pane (still active — keeps running in Sidebar → Active)'
                : 'Close & Free RAM (chat history stays saved in Chats)'
            }
            onClick={(e) => {
              e.stopPropagation();
              if (session.status === 'running' || session.status === 'waiting') {
                onHideFromDock(leafId);
              } else {
                onTerminate(session.id);
              }
            }}
          >
            <X size={13} />
          </button>
        </div>
      </div>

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

      {snippetsOpen && (
        <div
          ref={snippetPopoverRef}
          className="snippet-popover"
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
                onClick={() => handleInjectSnippet(snip)}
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
                <TerminalIcon size={13} color="var(--text-muted)" />
              </button>
            ))
          )}
        </div>
      )}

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
              title="Show in Explorer"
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
            <span className="ctx-kbd">Ctrl+Shift+C</span>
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
            <span className="ctx-kbd">Ctrl+V</span>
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
            <span className="ctx-kbd">Ctrl+F</span>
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
                title="Decrease (Ctrl+Scroll / Ctrl+-)"
                onClick={() => onAdjustFontSize(-1)}
              >
                A−
              </button>
              <button
                className="mini-action-btn"
                title="Reset (Ctrl+0)"
                onClick={() => onAdjustFontSize('reset')}
              >
                {fontSize}px
              </button>
              <button
                className="mini-action-btn"
                title="Increase (Ctrl+Scroll / Ctrl++)"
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
              <FolderOpen size={13} /> Open Folder in Explorer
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
