import React, { useMemo, useRef, useState } from 'react';
import {
  computeDockGeometry,
  type DockLeaf,
  type DockNode,
  type SplitterRect,
} from '../shared/dockTree';

interface DockLayoutProps {
  node: DockNode;
  zoomedLeafId: string | null;
  /** `hidden` is true for leaves that are docked but covered by a zoomed (maximized) pane. */
  renderLeaf: (leaf: DockLeaf, hidden: boolean) => React.ReactNode;
  onResizeSplit: (splitId: string, nextSizes: number[]) => void;
  /**
   * Ids of open sessions that are not docked in any leaf. They are rendered in hidden slots with
   * the same `sess-<id>` key as a docked slot, so moving a session between "docked" and
   * "background" (tab switch, hide, zoom) never unmounts its xterm.
   */
  backgroundIds?: string[];
  renderBackground?: (id: string) => React.ReactNode;
}

export const DockLayout: React.FC<DockLayoutProps> = ({
  node,
  zoomedLeafId,
  renderLeaf,
  onResizeSplit,
  backgroundIds,
  renderBackground,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  // Splitter currently being dragged: keeps its highlight on and stops panes (xterm selection,
  // preview iframes) from swallowing the drag while the pointer crosses them.
  const [draggingKey, setDraggingKey] = useState<string | null>(null);

  // Always lay out the full tree; zoom only changes which slot is visible (and maximised), so the
  // other panes stay mounted with their previous size instead of being torn down.
  const { leaves, splitters } = useMemo(() => computeDockGeometry(node, null), [node]);
  const zoomActive =
    zoomedLeafId !== null && leaves.some(({ leaf }) => leaf.id === zoomedLeafId);

  const startResize = (splitter: SplitterRect, e: React.MouseEvent) => {
    e.preventDefault();
    const host = hostRef.current;
    if (!host) return;

    const rect = host.getBoundingClientRect();
    const isRow = splitter.direction === 'row';
    const rootPx = isRow ? rect.width : rect.height;
    const splitSpanPx = (rootPx * splitter.spanPct) / 100;
    if (splitSpanPx <= 0) return;

    const startPos = isRow ? e.clientX : e.clientY;
    const startSizes = [...splitter.sizes];
    const idx = splitter.dividerIdx;
    const pairTotal = startSizes[idx] + startSizes[idx + 1];
    const minPct = Math.min(12, pairTotal / 3);

    document.body.style.cursor = isRow ? 'col-resize' : 'row-resize';
    setDraggingKey(splitter.key);

    const onMove = (ev: MouseEvent) => {
      const curPos = isRow ? ev.clientX : ev.clientY;
      const deltaPct = ((curPos - startPos) / splitSpanPx) * 100;
      const nextA = Math.max(minPct, Math.min(pairTotal - minPct, startSizes[idx] + deltaPct));
      const nextB = pairTotal - nextA;
      const updated = [...startSizes];
      updated[idx] = nextA;
      updated[idx + 1] = nextB;
      onResizeSplit(splitter.splitId, updated);
    };

    const onUp = () => {
      document.body.style.cursor = '';
      setDraggingKey(null);
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };

  return (
    <div ref={hostRef} className={`dock-flat-host ${draggingKey ? 'is-resizing' : ''}`}>
      {/* Every leaf is a direct child keyed by sessionId -> ZERO xterm unmount & instant 0ms snap on split close */}
      {leaves.map(({ leaf, left, top, width, height }) => {
        const slotKey = leaf.sessionId ? `sess-${leaf.sessionId}` : leaf.id;
        const isZoomedLeaf = zoomActive && leaf.id === zoomedLeafId;
        const hidden = zoomActive && !isZoomedLeaf;
        const rect = isZoomedLeaf
          ? { left: 0, top: 0, width: 100, height: 100 }
          : { left, top, width, height };
        return (
          <div
            key={slotKey}
            className={`dock-leaf-slot ${hidden ? 'is-hidden' : ''} ${
              isZoomedLeaf ? 'is-zoomed' : ''
            }`}
            inert={hidden}
            aria-hidden={hidden || undefined}
            style={{
              left: `${rect.left}%`,
              top: `${rect.top}%`,
              width: `${rect.width}%`,
              height: `${rect.height}%`,
            }}
          >
            {renderLeaf(leaf, hidden)}
          </div>
        );
      })}

      {/* Open-but-undocked sessions: mounted off-layout & invisible (never display:none) */}
      {renderBackground &&
        (backgroundIds || []).map((id) => (
          <div
            key={`sess-${id}`}
            className="dock-leaf-slot is-hidden is-background"
            inert
            aria-hidden
          >
            {renderBackground(id)}
          </div>
        ))}

      {/* Positioned interactive resize splitters */}
      {!zoomActive &&
        splitters.map((sp) => (
          <div
            key={sp.key}
            className={`dock-flat-splitter dock-flat-splitter-${sp.direction} ${
              draggingKey === sp.key ? 'is-dragging' : ''
            }`}
            style={
              sp.direction === 'row'
                ? { left: `${sp.left}%`, top: `${sp.top}%`, height: `${sp.height}%` }
                : { left: `${sp.left}%`, top: `${sp.top}%`, width: `${sp.width}%` }
            }
            onMouseDown={(e) => startResize(sp, e)}
            title="Resize panes"
          />
        ))}
    </div>
  );
};
