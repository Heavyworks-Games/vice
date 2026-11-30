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
  /**
   * Renders the tab strip of a group (leaf). It sits on top of the group's rect; the pane slot
   * starts below it (height: --group-strip-h). Keyed by leaf id, so a strip never remounts
   * when the group's active tab changes.
   */
  renderLeafHeader?: (leaf: DockLeaf, hidden: boolean, focused: boolean) => React.ReactNode;
  focusedLeafId?: string | null;
  onResizeSplit: (splitId: string, nextSizes: number[]) => void;
  /**
   * Ids of open sessions that are not the active tab of any group (inactive tabs, closed-but-
   * running sessions). They are rendered in hidden slots with the same `sess-<id>` key as a
   * docked slot, so switching tabs / moving them between groups never unmounts their xterm.
   */
  backgroundIds?: string[];
  renderBackground?: (id: string) => React.ReactNode;
  /**
   * Tabs whose pane must NEVER move in the DOM (module <webview>s reload when re-parented or
   * re-ordered). They render in a separate layer, keyed and ordered by this list (keep it stable:
   * append new ids), positioned over the group they are the active tab of. `placement` is null
   * while the tab is not on screen (inactive tab / covered by a maximized group).
   */
  persistentIds?: string[];
  renderPersistent?: (id: string, placement: PersistentPlacement | null) => React.ReactNode;
}

export interface PersistentPlacement {
  leafId: string;
  /** Group is maximized */
  zoomed: boolean;
}

const STRIP_H = 'var(--group-strip-h)';

export const DockLayout: React.FC<DockLayoutProps> = ({
  node,
  zoomedLeafId,
  renderLeaf,
  renderLeafHeader,
  focusedLeafId,
  onResizeSplit,
  backgroundIds,
  renderBackground,
  persistentIds,
  renderPersistent,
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

  const multi = leaves.length > 1 && !zoomActive;

  return (
    <div
      ref={hostRef}
      className={`dock-flat-host ${draggingKey ? 'is-resizing' : ''} ${
        renderLeafHeader ? 'has-group-strips' : ''
      } ${multi ? 'is-multi' : 'is-single'}`}
    >
      {/* Group tab strips: one per leaf, keyed by leaf id */}
      {renderLeafHeader &&
        leaves.map(({ leaf, left, top, width, height }) => {
          const isZoomedLeaf = zoomActive && leaf.id === zoomedLeafId;
          const hidden = zoomActive && !isZoomedLeaf;
          const rect = isZoomedLeaf ? { left: 0, top: 0, width: 100 } : { left, top, width };
          // Edges of the workspace: lets CSS square off / separate strips between groups
          const atLeft = rect.left < 0.01;
          const atTop = rect.top < 0.01;
          return (
            <div
              key={`strip-${leaf.id}`}
              className={`dock-group-strip-slot ${hidden ? 'is-hidden' : ''} ${
                atLeft ? 'at-left' : ''
              } ${atTop ? 'at-top' : ''} ${
                !hidden && leaf.id === focusedLeafId ? 'is-focused-group' : ''
              }`}
              inert={hidden}
              aria-hidden={hidden || undefined}
              style={{
                left: `${rect.left}%`,
                top: `${rect.top}%`,
                width: `${rect.width}%`,
                height: STRIP_H,
                // keep the strip inside its leaf even for very short leaves
                maxHeight: `${isZoomedLeaf ? 100 : height}%`,
              }}
            >
              {renderLeafHeader(leaf, hidden, !hidden && leaf.id === focusedLeafId)}
            </div>
          );
        })}

      {/* Every leaf is a direct child keyed by sessionId -> ZERO xterm unmount & instant 0ms snap on
          split close. Docked and background slots MUST live in one keyed array: React only matches
          keys within the same array, so a tab switch (background <-> docked) keeps its xterm. */}
      {[
        ...leaves.map(({ leaf, left, top, width, height }) => {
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
            } ${renderLeafHeader ? 'has-strip' : ''}`}
            inert={hidden}
            aria-hidden={hidden || undefined}
            data-session-id={leaf.sessionId || undefined}
            style={
              renderLeafHeader
                ? {
                    left: `${rect.left}%`,
                    top: `calc(${rect.top}% + ${STRIP_H})`,
                    width: `${rect.width}%`,
                    height: `calc(${rect.height}% - ${STRIP_H})`,
                  }
                : {
                    left: `${rect.left}%`,
                    top: `${rect.top}%`,
                    width: `${rect.width}%`,
                    height: `${rect.height}%`,
                  }
            }
          >
            {renderLeaf(leaf, hidden)}
          </div>
        );
        }),
        // Inactive tabs / closed-but-running sessions: mounted off-layout & invisible (never display:none)
        ...(renderBackground
          ? (backgroundIds || []).map((id) => (
              <div
                key={`sess-${id}`}
                className="dock-leaf-slot is-hidden is-background"
                inert
                aria-hidden
              >
                {renderBackground(id)}
              </div>
            ))
          : []),
      ]}

      {/* Persistent panes (module webviews, Library): own stable layer, never reordered */}
      {renderPersistent && (persistentIds || []).length > 0 && (
        <div className="dock-persist-layer">
          {(persistentIds || []).map((id) => {
            const hit = leaves.find(({ leaf }) => leaf.sessionId === id);
            const isZoomedLeaf = Boolean(hit && zoomActive && hit.leaf.id === zoomedLeafId);
            const visible = Boolean(hit) && (!zoomActive || isZoomedLeaf);
            const rect = !hit || !visible
              ? null
              : isZoomedLeaf
                ? { left: 0, top: 0, width: 100, height: 100 }
                : { left: hit.left, top: hit.top, width: hit.width, height: hit.height };
            return (
              <div
                key={`persist-${id}`}
                className={`dock-leaf-slot dock-persist-slot ${rect ? '' : 'is-hidden is-background'} ${
                  isZoomedLeaf ? 'is-zoomed' : ''
                }`}
                inert={!rect}
                aria-hidden={!rect || undefined}
                style={
                  rect
                    ? renderLeafHeader
                      ? {
                          left: `${rect.left}%`,
                          top: `calc(${rect.top}% + ${STRIP_H})`,
                          width: `${rect.width}%`,
                          height: `calc(${rect.height}% - ${STRIP_H})`,
                        }
                      : {
                          left: `${rect.left}%`,
                          top: `${rect.top}%`,
                          width: `${rect.width}%`,
                          height: `${rect.height}%`,
                        }
                    : undefined
                }
              >
                {renderPersistent(
                  id,
                  hit && visible ? { leafId: hit.leaf.id, zoomed: isZoomedLeaf } : null
                )}
              </div>
            );
          })}
        </div>
      )}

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
