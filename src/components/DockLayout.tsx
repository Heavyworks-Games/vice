import React, { useMemo, useRef } from 'react';
import {
  computeDockGeometry,
  type DockLeaf,
  type DockNode,
  type SplitterRect,
} from '../shared/dockTree';

interface DockLayoutProps {
  node: DockNode;
  zoomedLeafId: string | null;
  renderLeaf: (leaf: DockLeaf) => React.ReactNode;
  onResizeSplit: (splitId: string, nextSizes: number[]) => void;
}

export const DockLayout: React.FC<DockLayoutProps> = ({
  node,
  zoomedLeafId,
  renderLeaf,
  onResizeSplit,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);

  const { leaves, splitters } = useMemo(
    () => computeDockGeometry(node, zoomedLeafId),
    [node, zoomedLeafId]
  );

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
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };

  return (
    <div ref={hostRef} className="dock-flat-host">
      {/* Every leaf is a direct child keyed by sessionId -> ZERO xterm unmount & instant 0ms snap on split close */}
      {leaves.map(({ leaf, left, top, width, height }) => {
        const slotKey = leaf.sessionId ? `sess-${leaf.sessionId}` : leaf.id;
        return (
          <div
            key={slotKey}
            className="dock-leaf-slot"
            style={{
              left: `${left}%`,
              top: `${top}%`,
              width: `${width}%`,
              height: `${height}%`,
            }}
          >
            {renderLeaf(leaf)}
          </div>
        );
      })}

      {/* Positioned interactive resize splitters */}
      {splitters.map((sp) => (
        <div
          key={sp.key}
          className={`dock-flat-splitter dock-flat-splitter-${sp.direction}`}
          style={
            sp.direction === 'row'
              ? { left: `${sp.left}%`, top: `${sp.top}%`, height: `${sp.height}%` }
              : { left: `${sp.left}%`, top: `${sp.top}%`, width: `${sp.width}%` }
          }
          onMouseDown={(e) => startResize(sp, e)}
          title="Bölmeleri yeniden boyutlandır"
        />
      ))}
    </div>
  );
};
