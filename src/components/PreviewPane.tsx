import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fileManagerName } from '../shared/hostUi';
import { hk } from '../shared/keys';
import {
  Check,
  ClipboardCopy,
  Copy,
  Ellipsis,
  ExternalLink,
  Eye,
  FileCode2,
  FileText,
  Film,
  FolderOpen,
  Grid,
  GripVertical,
  Image as ImageIcon,
  Maximize2,
  Minimize2,
  Moon,
  Music,
  RotateCw,
  Sun,
  WrapText,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { FileInspectResult, PreviewFileKind, PreviewTab } from '../shared/types';
import type { DockDropZone } from '../shared/dockTree';
import { formatFileSize } from '../shared/filePreview';
import {
  PaneMenuButton,
  PanePath,
  PaneTabbarCluster,
  useTabbarActionsSlot,
  type PaneHeaderMode,
  type PaneMenuItem,
} from './TerminalPane';

interface PreviewPaneProps {
  tab: PreviewTab;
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
}

/** Above this many lines the plain-text/code view is windowed (only visible rows are rendered). */
const VIRTUALIZE_MIN_LINES = 1500;
const VIRTUAL_OVERSCAN_ROWS = 40;
const CODE_SCROLL_PAD_TOP = 8;

interface CodeLinesViewProps {
  lines: string[];
  targetLine?: number;
  wordWrap: boolean;
  fontSize: number;
  fontFamily: string;
}

/**
 * Line-numbered text view. Small files render every line (exact wrapping); large files use simple
 * fixed-row-height windowing (no wrap) so a 2 MB file doesn't create hundreds of thousands of nodes.
 */
const CodeLinesView: React.FC<CodeLinesViewProps> = ({
  lines,
  targetLine,
  wordWrap,
  fontSize,
  fontFamily,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const highlightedLineRef = useRef<HTMLDivElement | null>(null);
  const virtual = lines.length > VIRTUALIZE_MIN_LINES;
  // .preview-code-line uses line-height 1.55; pin it to whole pixels for exact windowing math
  const rowH = Math.max(12, Math.round(fontSize * 1.55));
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(600);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !virtual) return;
    setViewportH(el.clientHeight || 600);
    const ro = new ResizeObserver(() => setViewportH(el.clientHeight || 600));
    ro.observe(el);
    return () => ro.disconnect();
  }, [virtual]);

  // Scroll-to-line (e.g. opened from "file.ts:120")
  useEffect(() => {
    if (!targetLine) return;
    if (virtual) {
      const el = scrollRef.current;
      if (!el) return;
      const y =
        CODE_SCROLL_PAD_TOP + (targetLine - 1) * rowH - Math.max(0, el.clientHeight / 2 - rowH / 2);
      el.scrollTop = Math.max(0, y);
      setScrollTop(el.scrollTop);
    } else if (highlightedLineRef.current) {
      highlightedLineRef.current.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, [targetLine, lines, virtual, rowH]);

  const renderLine = (idx: number, style?: React.CSSProperties) => {
    const lineNo = idx + 1;
    const isTarget = targetLine === lineNo;
    return (
      <div
        key={lineNo}
        ref={isTarget ? highlightedLineRef : undefined}
        className={`preview-code-line ${isTarget ? 'highlighted' : ''}`}
        style={style}
      >
        <span className="preview-line-no">{lineNo}</span>
        <span className="preview-line-text">{lines[idx] || ' '}</span>
      </div>
    );
  };

  if (!virtual) {
    return (
      <div
        ref={scrollRef}
        className={`preview-code-scroll ${wordWrap ? 'wrap' : 'nowrap'}`}
        style={{ fontFamily, fontSize }}
      >
        {lines.map((_, idx) => renderLine(idx))}
      </div>
    );
  }

  const relTop = Math.max(0, scrollTop - CODE_SCROLL_PAD_TOP);
  const first = Math.max(0, Math.floor(relTop / rowH) - VIRTUAL_OVERSCAN_ROWS);
  const last = Math.min(
    lines.length,
    Math.ceil((relTop + viewportH) / rowH) + VIRTUAL_OVERSCAN_ROWS
  );
  const rowStyle: React.CSSProperties = { height: rowH, lineHeight: `${rowH}px` };
  const visibleRows: React.ReactNode[] = [];
  for (let i = first; i < last; i++) visibleRows.push(renderLine(i, rowStyle));

  return (
    <div
      ref={scrollRef}
      className="preview-code-scroll nowrap virtual"
      style={{ fontFamily, fontSize }}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
    >
      <div style={{ position: 'relative', height: lines.length * rowH, minWidth: '100%' }}>
        <div
          style={{
            position: 'absolute',
            top: first * rowH,
            left: 0,
            minWidth: '100%',
          }}
        >
          {visibleRows}
        </div>
      </div>
    </div>
  );
};

const ZONE_LABELS: Record<DockDropZone, string> = {
  left: 'Dock Left',
  right: 'Dock Right',
  top: 'Dock Top',
  bottom: 'Dock Bottom',
  center: 'Swap Pane',
};

function computeDropZone(e: React.DragEvent, el: HTMLElement): DockDropZone {
  const rect = el.getBoundingClientRect();
  const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
  const relY = (e.clientY - rect.top) / Math.max(1, rect.height);
  const edge = 0.26;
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

export const PreviewFileIcon: React.FC<{ kind: PreviewFileKind; size?: number }> = ({
  kind,
  size = 13,
}) => {
  switch (kind) {
    case 'image':
      return <ImageIcon size={size} className="preview-kind-icon image" />;
    case 'video':
      return <Film size={size} className="preview-kind-icon video" />;
    case 'audio':
      return <Music size={size} className="preview-kind-icon audio" />;
    case 'pdf':
      return <FileText size={size} className="preview-kind-icon pdf" />;
    case 'markdown':
      return <FileText size={size} className="preview-kind-icon markdown" />;
    case 'code':
      return <FileCode2 size={size} className="preview-kind-icon code" />;
    default:
      return <FileText size={size} className="preview-kind-icon text" />;
  }
};

/** Lightweight, zero-dependency, XSS-safe Markdown block renderer */
const SimpleMarkdownView: React.FC<{ content: string; fontFamily: string }> = ({
  content,
  fontFamily,
}) => {
  const blocks = useMemo(() => {
    const lines = content.replace(/\r\n/g, '\n').split('\n');
    const out: React.ReactNode[] = [];
    let i = 0;

    const renderInline = (text: string, keyPrefix: string): React.ReactNode[] => {
      const parts: React.ReactNode[] = [];
      const re = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g;
      let lastIdx = 0;
      let m: RegExpExecArray | null;
      let idx = 0;
      while ((m = re.exec(text)) !== null) {
        if (m.index > lastIdx) parts.push(text.slice(lastIdx, m.index));
        const token = m[0];
        if (token.startsWith('`')) {
          parts.push(
            <code key={`${keyPrefix}-c-${idx}`} className="md-inline-code" style={{ fontFamily }}>
              {token.slice(1, -1)}
            </code>
          );
        } else if (token.startsWith('**')) {
          parts.push(<strong key={`${keyPrefix}-b-${idx}`}>{token.slice(2, -2)}</strong>);
        } else if (token.startsWith('[')) {
          const lm = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
          if (lm) {
            const href = lm[2];
            const isWeb = /^https?:\/\//i.test(href);
            parts.push(
              <a
                key={`${keyPrefix}-a-${idx}`}
                href={href}
                className="md-link"
                onClick={(e) => {
                  e.preventDefault();
                  if (isWeb) window.termdesk.openExternal(href).catch(() => {});
                }}
              >
                {lm[1]}
              </a>
            );
          } else {
            parts.push(token);
          }
        }
        lastIdx = m.index + token.length;
        idx++;
      }
      if (lastIdx < text.length) parts.push(text.slice(lastIdx));
      return parts;
    };

    while (i < lines.length) {
      const line = lines[i];

      if (line.trim().startsWith('```')) {
        const lang = line.trim().slice(3).trim();
        const codeLines: string[] = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith('```')) {
          codeLines.push(lines[i]);
          i++;
        }
        i++;
        out.push(
          <pre key={`pre-${i}`} className="md-code-block" style={{ fontFamily }}>
            {lang && <div className="md-code-lang">{lang}</div>}
            <code>{codeLines.join('\n')}</code>
          </pre>
        );
        continue;
      }

      const hMatch = line.match(/^(#{1,4})\s+(.*)$/);
      if (hMatch) {
        const level = hMatch[1].length;
        const Tag = `h${level}` as 'h1' | 'h2' | 'h3' | 'h4';
        out.push(
          <Tag key={`h-${i}`} className={`md-h md-h${level}`}>
            {renderInline(hMatch[2], `h-${i}`)}
          </Tag>
        );
        i++;
        continue;
      }

      if (/^---+$|^\*\*\*+$/.test(line.trim())) {
        out.push(<hr key={`hr-${i}`} className="md-hr" />);
        i++;
        continue;
      }

      if (line.trim().startsWith('> ')) {
        const quoteLines: string[] = [];
        while (i < lines.length && lines[i].trim().startsWith('> ')) {
          quoteLines.push(lines[i].trim().slice(2));
          i++;
        }
        out.push(
          <blockquote key={`bq-${i}`} className="md-quote">
            {renderInline(quoteLines.join(' '), `bq-${i}`)}
          </blockquote>
        );
        continue;
      }

      if (/^\s*[-*+]\s+/.test(line)) {
        const listItems: string[] = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          listItems.push(lines[i].replace(/^\s*[-*+]\s+/, ''));
          i++;
        }
        out.push(
          <ul key={`ul-${i}`} className="md-list">
            {listItems.map((it, liIdx) => (
              <li key={`li-${i}-${liIdx}`}>{renderInline(it, `li-${i}-${liIdx}`)}</li>
            ))}
          </ul>
        );
        continue;
      }

      if (!line.trim()) {
        i++;
        continue;
      }

      const paraLines: string[] = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !lines[i].trim().startsWith('```') &&
        !/^(#{1,4})\s+/.test(lines[i]) &&
        !/^\s*[-*+]\s+/.test(lines[i]) &&
        !lines[i].trim().startsWith('> ')
      ) {
        paraLines.push(lines[i]);
        i++;
      }
      out.push(
        <p key={`p-${i}`} className="md-p">
          {renderInline(paraLines.join(' '), `p-${i}`)}
        </p>
      );
    }

    return out;
  }, [content, fontFamily]);

  return <div className="md-rendered">{blocks}</div>;
};

const PreviewPaneInner: React.FC<PreviewPaneProps> = ({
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
}) => {
  const paneRef = useRef<HTMLDivElement | null>(null);

  const [info, setInfo] = useState<FileInspectResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [localReloadNonce, setLocalReloadNonce] = useState(0);
  const [copiedPath, setCopiedPath] = useState(false);
  const [copiedText, setCopiedText] = useState(false);
  const [dropZone, setDropZone] = useState<DockDropZone | null>(null);

  // Image viewer state
  const [fitMode, setFitMode] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [imgBg, setImgBg] = useState<'checker' | 'dark' | 'light'>('checker');
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const panDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(
    null
  );
  const imgRef = useRef<HTMLImageElement | null>(null);
  // touch: two fingers pinch-zoom, one finger pans a zoomed image
  const touchRef = useRef<{ dist: number; zoom: number; x: number; y: number; panX: number; panY: number } | null>(null);

  // Code / text / markdown state
  const [wordWrap, setWordWrap] = useState(true);
  const [mdRendered, setMdRendered] = useState(true);

  const loadFile = useCallback(async () => {
    setLoading(true);
    try {
      const res = await window.termdesk.inspectLocalFile(tab.path);
      setInfo(res);
    } catch (err) {
      setInfo({
        ok: false,
        error: (err as Error).message,
        path: tab.path,
        name: tab.name,
        ext: '',
        kind: 'unsupported',
        size: 0,
        mtimeMs: 0,
      });
    } finally {
      setLoading(false);
    }
  }, [tab.path]);

  useEffect(() => {
    setNaturalSize(null);
    setFitMode(true);
    setZoom(1);
    setRotation(0);
    setPan({ x: 0, y: 0 });
    loadFile();
  }, [loadFile, tab.reloadNonce, localReloadNonce]);

  const textLines = useMemo(() => {
    if (!info?.textContent) return [];
    return info.textContent.replace(/\r\n/g, '\n').split('\n');
  }, [info?.textContent]);

  const activeKind = info?.ok ? info.kind : tab.kind;
  const mediaSrc = info?.mediaUrl
    ? `${info.mediaUrl}&r=${tab.reloadNonce}-${localReloadNonce}`
    : '';

  /** Scale the image is shown at in Fit mode (zooming from Fit starts there, not at 100%). */
  const fitScale = () => {
    const el = imgRef.current;
    if (!el || !el.naturalWidth) return 1;
    const r = el.getBoundingClientRect();
    return Math.max(r.width, r.height) / Math.max(el.naturalWidth, el.naturalHeight);
  };
  const clampZoom = (z: number) => Math.max(0.05, Math.min(8, Number(z.toFixed(3))));

  const adjustImageZoom = (factor: number) => {
    const from = fitMode ? fitScale() : null;
    setFitMode(false);
    setZoom((prev) => clampZoom((from ?? prev) * factor));
  };

  const touchDist = (t: React.TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  const handleImageTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      touchRef.current = { dist: touchDist(e.touches), zoom: fitMode ? fitScale() : zoom, x: 0, y: 0, panX: pan.x, panY: pan.y };
    } else if (e.touches.length === 1 && !fitMode) {
      const t = e.touches[0];
      touchRef.current = { dist: 0, zoom, x: t.clientX, y: t.clientY, panX: pan.x, panY: pan.y };
    }
  };
  const handleImageTouchMove = (e: React.TouchEvent) => {
    const st = touchRef.current;
    if (!st) return;
    if (e.touches.length === 2 && st.dist > 0) {
      setFitMode(false);
      setZoom(clampZoom((st.zoom * touchDist(e.touches)) / st.dist));
    } else if (e.touches.length === 1 && st.dist === 0) {
      const t = e.touches[0];
      setPan({ x: st.panX + (t.clientX - st.x), y: st.panY + (t.clientY - st.y) });
    }
  };
  const handleImageTouchEnd = (e: React.TouchEvent) => {
    if (e.touches.length === 0) touchRef.current = null;
    else if (e.touches.length === 1) {
      // lifted one finger of a pinch: keep panning with the other
      const t = e.touches[0];
      touchRef.current = { dist: 0, zoom, x: t.clientX, y: t.clientY, panX: pan.x, panY: pan.y };
    }
  };

  const resetImageView = (toFit: boolean) => {
    setFitMode(toFit);
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const handleImageWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    adjustImageZoom(factor);
  };

  const handleImageMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || fitMode) return;
    e.preventDefault();
    panDragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
    };
    const onMove = (ev: MouseEvent) => {
      const st = panDragRef.current;
      if (!st) return;
      setPan({ x: st.origX + (ev.clientX - st.startX), y: st.origY + (ev.clientY - st.startY) });
    };
    const onUp = () => {
      panDragRef.current = null;
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };

  const handleDragOver = (e: React.DragEvent) => {
    if (e.dataTransfer.types.includes('application/x-termdesk-session')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (paneRef.current) {
        setDropZone(computeDropZone(e, paneRef.current));
      }
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setDropZone(null);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    const draggedId = e.dataTransfer.getData('application/x-termdesk-session');
    if (draggedId) {
      e.preventDefault();
      const zone = paneRef.current ? computeDropZone(e, paneRef.current) : 'center';
      setDropZone(null);
      if (draggedId !== tab.id) {
        onDockDrop(draggedId, leafId, zone);
      }
    }
  };

  // Header mode: the only visible pane portals its actions into the tab bar (falls back to header)
  const tabbarSlot = useTabbarActionsSlot(headerMode === 'tabbar', tabbarSlotId);
  const headless = tabbarSlot !== null;

  const parentDir = tab.path.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]*$/, '');

  const copyPath = () => {
    navigator.clipboard.writeText(tab.path).catch(() => {});
    setCopiedPath(true);
    setTimeout(() => setCopiedPath(false), 1400);
  };

  const metaChip = info?.ok ? (
    <span className="preview-meta-chip pane-chip">
      {naturalSize ? `${naturalSize.w} × ${naturalSize.h} · ` : ''}
      {formatFileSize(info.size)}
      {tab.line ? ` · L${tab.line}` : ''}
    </span>
  ) : null;

  const overflowItems: PaneMenuItem[] = [
    {
      id: 'reload',
      label: 'Reload from disk',
      icon: <RotateCw size={13} />,
      onSelect: () => setLocalReloadNonce((n) => n + 1),
    },
    {
      id: 'reveal',
      label: `Reveal in ${fileManagerName()}`,
      icon: <FolderOpen size={13} />,
      onSelect: () => {
        window.termdesk.openLocalPath(tab.path, true).catch(() => {});
      },
    },
    {
      id: 'copy-path',
      label: 'Copy file path',
      icon: <ClipboardCopy size={13} />,
      onSelect: copyPath,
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
      label: 'Close preview tab',
      icon: <X size={13} />,
      hint: hk('Ctrl+Shift+W'),
      separatorBefore: !canZoom,
      onSelect: () => onClose(tab.id),
    });
  }

  const renderActions = (inTabbar: boolean) => (
    <>
      <button
        type="button"
        className="icon-btn sm"
        title="Open in default OS app"
        aria-label="Open in default OS app"
        onClick={() => window.termdesk.openLocalPath(tab.path, false).catch(() => {})}
      >
        <ExternalLink size={13} />
      </button>
      <PaneMenuButton
        items={overflowItems}
        title={copiedPath ? 'Path copied' : 'More actions'}
        header={tab.path}
        className="icon-btn sm pane-more-btn"
      >
        {copiedPath ? <Check size={13} color="var(--accent-shell)" /> : <Ellipsis size={15} />}
      </PaneMenuButton>
      {!inTabbar && (
        <button
          type="button"
          className="icon-btn sm pane-close-btn"
          title={hk('Close preview tab (Ctrl+Shift+W)')}
          aria-label="Close preview tab"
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
      className={`terminal-pane preview-pane ${focused ? 'focused' : ''} ${
        headless ? 'pane-headless' : ''
      }`}
      onMouseDown={() => onFocus(leafId)}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Draggable pane header (dockable onto any terminal or preview pane edge) */}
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
            <PreviewFileIcon kind={activeKind} size={13} />
            <span className="pane-title" title={info?.name || tab.name}>
              {info?.name || tab.name}
            </span>
            {parentDir && (
              <PanePath
                path={parentDir}
                title={`${tab.path}\n(Click to copy full path)`}
                onClick={(e) => {
                  e.stopPropagation();
                  copyPath();
                }}
              />
            )}
          </div>

          {metaChip && <div className="pane-header-meta">{metaChip}</div>}

          <div className="pane-header-actions" onMouseDown={(e) => e.stopPropagation()}>
            {renderActions(false)}
          </div>
        </div>
      )}

      {tabbarSlot && (
        <PaneTabbarCluster slot={tabbarSlot} info={metaChip}>
          {renderActions(true)}
        </PaneTabbarCluster>
      )}

      {/* Main Preview Body */}
      <div className="preview-body">
        {loading && !info ? (
          <div className="preview-center-state">Loading preview...</div>
        ) : !info || !info.ok ? (
          <div className="preview-center-state">
            <FileText size={32} color="var(--text-muted)" />
            <div className="preview-error-title">Could not preview file</div>
            <div className="preview-error-sub">{info?.error || tab.path}</div>
            <div className="preview-fallback-actions">
              <button
                className="btn sm primary"
                onClick={() => window.termdesk.openLocalPath(tab.path, false).catch(() => {})}
              >
                <ExternalLink size={12} /> Open Externally
              </button>
              <button
                className="btn sm"
                onClick={() => window.termdesk.openLocalPath(tab.path, true).catch(() => {})}
              >
                <FolderOpen size={12} /> Reveal in {fileManagerName()}
              </button>
            </div>
          </div>
        ) : activeKind === 'image' ? (
          <div className="preview-image-wrap">
            <div
              className={`preview-image-stage bg-${imgBg} ${!fitMode ? 'pannable' : ''}`}
              onWheel={handleImageWheel}
              onMouseDown={handleImageMouseDown}
              onTouchStart={handleImageTouchStart}
              onTouchMove={handleImageTouchMove}
              onTouchEnd={handleImageTouchEnd}
              onTouchCancel={handleImageTouchEnd}
              onDoubleClick={() => resetImageView(!fitMode)}
              title="Scroll to zoom · Double-click to toggle Fit / 100% · Drag to pan when zoomed"
            >
              <img
                ref={imgRef}
                src={mediaSrc}
                alt={info.name}
                draggable={false}
                className={fitMode ? 'preview-img-fit' : 'preview-img-free'}
                style={
                  fitMode
                    ? { transform: rotation ? `rotate(${rotation}deg)` : undefined }
                    : {
                        transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom}) rotate(${rotation}deg)`,
                      }
                }
                onLoad={(e) => {
                  const el = e.currentTarget;
                  setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight });
                }}
              />
            </div>

            {/* Floating Image Toolbar */}
            <div className="preview-floating-bar" onMouseDown={(e) => e.stopPropagation()}>
              <button
                className="preview-tool-btn"
                title="Zoom Out"
                onClick={() => adjustImageZoom(1 / 1.25)}
              >
                <ZoomOut size={13} />
              </button>
              <button
                className={`preview-tool-btn ${!fitMode && Math.abs(zoom - 1) < 0.02 ? 'active' : ''}`}
                title="Actual size (100%)"
                onClick={() => resetImageView(false)}
              >
                {fitMode ? 'Fit' : `${Math.round(zoom * 100)}%`}
              </button>
              <button
                className="preview-tool-btn"
                title="Zoom In"
                onClick={() => adjustImageZoom(1.25)}
              >
                <ZoomIn size={13} />
              </button>
              <button
                className={`preview-tool-btn ${fitMode ? 'active' : ''}`}
                title="Fit to pane"
                onClick={() => resetImageView(true)}
              >
                Fit
              </button>

              <span className="preview-tool-sep" />

              <button
                className="preview-tool-btn"
                title="Rotate 90°"
                onClick={() => setRotation((r) => (r + 90) % 360)}
              >
                <RotateCw size={12} />
              </button>

              <span className="preview-tool-sep" />

              <button
                className={`preview-tool-btn ${imgBg === 'checker' ? 'active' : ''}`}
                title="Transparency checkerboard"
                onClick={() => setImgBg('checker')}
              >
                <Grid size={12} />
              </button>
              <button
                className={`preview-tool-btn ${imgBg === 'dark' ? 'active' : ''}`}
                title="Dark background"
                onClick={() => setImgBg('dark')}
              >
                <Moon size={12} />
              </button>
              <button
                className={`preview-tool-btn ${imgBg === 'light' ? 'active' : ''}`}
                title="Light background"
                onClick={() => setImgBg('light')}
              >
                <Sun size={12} />
              </button>
            </div>
          </div>
        ) : activeKind === 'video' ? (
          <div className="preview-media-stage">
            <video src={mediaSrc} controls playsInline className="preview-video" />
          </div>
        ) : activeKind === 'audio' ? (
          <div className="preview-center-state">
            <div className="preview-audio-card">
              <Music size={28} color="var(--accent-primary)" />
              <div className="preview-audio-name">{info.name}</div>
              <div className="preview-audio-meta">{formatFileSize(info.size)}</div>
              <audio src={mediaSrc} controls className="preview-audio-player" />
            </div>
          </div>
        ) : activeKind === 'pdf' ? (
          <iframe src={mediaSrc} title={info.name} className="preview-pdf-frame" />
        ) : activeKind === 'markdown' || activeKind === 'code' || activeKind === 'text' ? (
          <div className="preview-code-wrap">
            <div className="preview-subtoolbar">
              <div className="preview-subtoolbar-left">
                <span>{textLines.length} lines</span>
                {info.truncated && (
                  <span className="preview-truncated-badge">Truncated at 2 MB</span>
                )}
              </div>
              <div className="preview-subtoolbar-right">
                {activeKind === 'markdown' && (
                  <button
                    className={`preview-sub-btn ${mdRendered ? 'active' : ''}`}
                    onClick={() => setMdRendered((v) => !v)}
                  >
                    <Eye size={12} /> {mdRendered ? 'Preview' : 'Source'}
                  </button>
                )}
                {(!mdRendered || activeKind !== 'markdown') && (
                  <button
                    className={`preview-sub-btn ${
                      wordWrap && textLines.length <= VIRTUALIZE_MIN_LINES ? 'active' : ''
                    }`}
                    onClick={() => setWordWrap((v) => !v)}
                    disabled={textLines.length > VIRTUALIZE_MIN_LINES}
                    title={
                      textLines.length > VIRTUALIZE_MIN_LINES
                        ? `Word wrap is disabled for large files (> ${VIRTUALIZE_MIN_LINES} lines)`
                        : 'Toggle word wrap'
                    }
                  >
                    <WrapText size={12} /> Wrap
                  </button>
                )}
                <button
                  className="preview-sub-btn"
                  onClick={() => {
                    navigator.clipboard.writeText(info.textContent || '').catch(() => {});
                    setCopiedText(true);
                    setTimeout(() => setCopiedText(false), 1400);
                  }}
                >
                  {copiedText ? <Check size={12} /> : <Copy size={12} />}
                  {copiedText ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>

            {activeKind === 'markdown' && mdRendered ? (
              <div className="preview-md-scroll">
                <SimpleMarkdownView content={info.textContent || ''} fontFamily={fontFamily} />
              </div>
            ) : (
              <CodeLinesView
                lines={textLines}
                targetLine={tab.line}
                wordWrap={wordWrap}
                fontSize={fontSize}
                fontFamily={fontFamily}
              />
            )}
          </div>
        ) : (
          <div className="preview-center-state">
            <FileText size={32} color="var(--text-muted)" />
            <div className="preview-error-title">{info.name}</div>
            <div className="preview-error-sub">
              Inline preview is not supported for this file type ({info.ext || 'binary'}).
            </div>
            <div className="preview-fallback-actions">
              <button
                className="btn sm primary"
                onClick={() => window.termdesk.openLocalPath(info.path, false).catch(() => {})}
              >
                <ExternalLink size={12} /> Open Directly
              </button>
              <button
                className="btn sm"
                onClick={() => window.termdesk.openLocalPath(info.path, true).catch(() => {})}
              >
                <FolderOpen size={12} /> Reveal in {fileManagerName()}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 5-Zone Docking Preview Overlay */}
      {dropZone && (
        <div className={`dock-zone-preview zone-${dropZone}`}>
          <span className="dock-zone-label">{ZONE_LABELS[dropZone]}</span>
        </div>
      )}
    </div>
  );
};

// Memoised so App-level state churn (status ticks, toasts, split/sidebar drags) doesn't re-render
// (and re-diff a potentially huge text view) unless this pane's own props change.
export const PreviewPane = React.memo(PreviewPaneInner);
