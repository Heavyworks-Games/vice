export type DockDropZone = 'left' | 'right' | 'top' | 'bottom' | 'center';

export interface DockLeaf {
  type: 'leaf';
  id: string;
  sessionId: string | null;
}

export interface DockSplit {
  type: 'split';
  id: string;
  direction: 'row' | 'col';
  sizes: number[];
  children: DockNode[];
}

export type DockNode = DockLeaf | DockSplit;

let nodeCounter = 1;
export function genDockId(prefix = 'dock'): string {
  nodeCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${nodeCounter}`;
}

export function createEmptyDock(): DockLeaf {
  return { type: 'leaf', id: genDockId('leaf'), sessionId: null };
}

export function createDualDock(firstSessionId: string, secondSessionId: string): DockSplit {
  return {
    type: 'split',
    id: genDockId('split'),
    direction: 'row',
    sizes: [50, 50],
    children: [
      { type: 'leaf', id: genDockId('leaf'), sessionId: firstSessionId },
      { type: 'leaf', id: genDockId('leaf'), sessionId: secondSessionId },
    ],
  };
}

export function collectLeaves(node: DockNode): DockLeaf[] {
  if (node.type === 'leaf') return [node];
  const out: DockLeaf[] = [];
  for (const child of node.children) {
    out.push(...collectLeaves(child));
  }
  return out;
}

export function collectVisibleSessionIds(node: DockNode): string[] {
  return collectLeaves(node)
    .map((l) => l.sessionId)
    .filter((id): id is string => Boolean(id));
}

export function findLeafBySession(node: DockNode, sessionId: string): DockLeaf | null {
  if (node.type === 'leaf') {
    return node.sessionId === sessionId ? node : null;
  }
  for (const child of node.children) {
    const found = findLeafBySession(child, sessionId);
    if (found) return found;
  }
  return null;
}

export function findLeafById(node: DockNode, leafId: string): DockLeaf | null {
  if (node.type === 'leaf') {
    return node.id === leafId ? node : null;
  }
  for (const child of node.children) {
    const found = findLeafById(child, leafId);
    if (found) return found;
  }
  return null;
}

function normalizeSizes(sizes: number[], count: number): number[] {
  if (count <= 0) return [];
  if (sizes.length !== count) {
    const eq = 100 / count;
    return Array.from({ length: count }, () => eq);
  }
  const safe = sizes.map((s) => (Number.isFinite(s) && s > 0 ? s : 100 / count));
  const sum = safe.reduce((a, b) => a + b, 0);
  if (sum <= 0) {
    const eq = 100 / count;
    return Array.from({ length: count }, () => eq);
  }
  return safe.map((s) => (s / sum) * 100);
}

export function normalizeDockTree(node: DockNode): DockNode {
  if (node.type === 'leaf') return node;

  const flatChildren: DockNode[] = [];
  const flatSizes: number[] = [];
  const baseSizes = normalizeSizes(node.sizes, node.children.length);

  for (let i = 0; i < node.children.length; i++) {
    const normalizedChild = normalizeDockTree(node.children[i]);
    const weight = baseSizes[i];

    // Flatten nested splits of identical direction so 3, 4, 5+ side-by-side panels stay flat and clean
    if (normalizedChild.type === 'split' && normalizedChild.direction === node.direction) {
      const subSizes = normalizeSizes(normalizedChild.sizes, normalizedChild.children.length);
      for (let j = 0; j < normalizedChild.children.length; j++) {
        flatChildren.push(normalizedChild.children[j]);
        flatSizes.push((weight * subSizes[j]) / 100);
      }
    } else {
      flatChildren.push(normalizedChild);
      flatSizes.push(weight);
    }
  }

  if (flatChildren.length === 0) {
    return createEmptyDock();
  }
  if (flatChildren.length === 1) {
    return flatChildren[0];
  }

  return {
    ...node,
    children: flatChildren,
    sizes: normalizeSizes(flatSizes, flatChildren.length),
  };
}

function removeLeafInternal(node: DockNode, leafId: string): DockNode | null {
  if (node.type === 'leaf') {
    return node.id === leafId ? null : node;
  }

  const nextChildren: DockNode[] = [];
  const nextSizes: number[] = [];
  const baseSizes = normalizeSizes(node.sizes, node.children.length);

  for (let i = 0; i < node.children.length; i++) {
    const updated = removeLeafInternal(node.children[i], leafId);
    if (updated) {
      nextChildren.push(updated);
      nextSizes.push(baseSizes[i]);
    }
  }

  if (nextChildren.length === 0) return null;
  if (nextChildren.length === 1) return nextChildren[0];

  return {
    ...node,
    children: nextChildren,
    sizes: normalizeSizes(nextSizes, nextChildren.length),
  };
}

export function undockLeaf(root: DockNode, leafId: string): DockNode {
  const updated = removeLeafInternal(root, leafId);
  if (!updated) return createEmptyDock();
  return normalizeDockTree(updated);
}

export function undockSession(root: DockNode, sessionId: string): DockNode {
  const existing = findLeafBySession(root, sessionId);
  if (!existing) return root;
  return undockLeaf(root, existing.id);
}

export function replaceLeafSession(
  node: DockNode,
  leafId: string,
  sessionId: string | null
): DockNode {
  if (node.type === 'leaf') {
    return node.id === leafId ? { ...node, sessionId } : node;
  }
  return {
    ...node,
    children: node.children.map((c) => replaceLeafSession(c, leafId, sessionId)),
  };
}

function insertAdjacentToLeaf(
  node: DockNode,
  targetLeafId: string,
  newLeaf: DockLeaf,
  direction: 'row' | 'col',
  before: boolean
): { node: DockNode; inserted: boolean } {
  if (node.type === 'leaf') {
    if (node.id !== targetLeafId) return { node, inserted: false };
    const children = before ? [newLeaf, node] : [node, newLeaf];
    return {
      inserted: true,
      node: {
        type: 'split',
        id: genDockId('split'),
        direction,
        sizes: [50, 50],
        children,
      },
    };
  }

  // Direct child match inside a split of the SAME direction -> insert into same row/col and rebalance smoothly!
  if (node.direction === direction) {
    const directIdx = node.children.findIndex(
      (c) => c.type === 'leaf' && c.id === targetLeafId
    );
    if (directIdx !== -1) {
      const insertIdx = before ? directIdx : directIdx + 1;
      const nextChildren = [...node.children];
      nextChildren.splice(insertIdx, 0, newLeaf);
      // Equalize columns/rows cleanly (e.g. 2 -> 3 -> 4 panels side-by-side)
      const eq = 100 / nextChildren.length;
      const nextSizes = Array.from({ length: nextChildren.length }, () => eq);
      return {
        inserted: true,
        node: {
          ...node,
          children: nextChildren,
          sizes: nextSizes,
        },
      };
    }
  }

  let inserted = false;
  const nextChildren = node.children.map((child) => {
    if (inserted) return child;
    const res = insertAdjacentToLeaf(child, targetLeafId, newLeaf, direction, before);
    if (res.inserted) inserted = true;
    return res.node;
  });

  if (!inserted) return { node, inserted: false };
  return {
    inserted: true,
    node: { ...node, children: nextChildren },
  };
}

export function dockSessionAtRootEdge(
  root: DockNode,
  draggedSessionId: string,
  zone: Exclude<DockDropZone, 'center'>
): { tree: DockNode; focusedLeafId: string } {
  const existing = findLeafBySession(root, draggedSessionId);
  let workingTree = root;
  if (existing) {
    workingTree = undockLeaf(workingTree, existing.id);
  }
  const direction: 'row' | 'col' = zone === 'left' || zone === 'right' ? 'row' : 'col';
  const before = zone === 'left' || zone === 'top';
  const newLeaf: DockLeaf = {
    type: 'leaf',
    id: genDockId('leaf'),
    sessionId: draggedSessionId,
  };

  // If workingTree became a single empty leaf, just occupy it
  if (workingTree.type === 'leaf' && workingTree.sessionId === null) {
    return { tree: newLeaf, focusedLeafId: newLeaf.id };
  }

  const nextRoot: DockSplit = {
    type: 'split',
    id: genDockId('split'),
    direction,
    sizes: before ? [35, 65] : [65, 35],
    children: before ? [newLeaf, workingTree] : [workingTree, newLeaf],
  };
  return { tree: normalizeDockTree(nextRoot), focusedLeafId: newLeaf.id };
}

export function dockSessionAt(
  root: DockNode,
  draggedSessionId: string,
  targetLeafId: string,
  zone: DockDropZone
): { tree: DockNode; focusedLeafId: string } {
  const targetLeaf = findLeafById(root, targetLeafId);
  if (!targetLeaf) {
    return { tree: root, focusedLeafId: collectLeaves(root)[0]?.id || '' };
  }

  // Dropping a panel onto its OWN edge when 2+ panels are visible -> dock it to the outer workspace edge!
  if (targetLeaf.sessionId === draggedSessionId) {
    if (zone !== 'center' && collectLeaves(root).length > 1) {
      return dockSessionAtRootEdge(root, draggedSessionId, zone);
    }
    return { tree: root, focusedLeafId: targetLeaf.id };
  }

  // Center drop OR dropping into an empty leaf -> swap or replace in place
  if (zone === 'center' || targetLeaf.sessionId === null) {
    const existingLeaf = findLeafBySession(root, draggedSessionId);
    let nextTree = root;
    if (existingLeaf && existingLeaf.id !== targetLeaf.id) {
      // Swap the two panels cleanly
      nextTree = replaceLeafSession(nextTree, existingLeaf.id, targetLeaf.sessionId);
      nextTree = replaceLeafSession(nextTree, targetLeaf.id, draggedSessionId);
    } else {
      nextTree = replaceLeafSession(nextTree, targetLeaf.id, draggedSessionId);
    }
    return { tree: normalizeDockTree(nextTree), focusedLeafId: targetLeaf.id };
  }

  // Edge drop: remove dragged session from its previous pane (if docked) then split targetLeaf
  let workingTree = root;
  const existingLeaf = findLeafBySession(workingTree, draggedSessionId);
  if (existingLeaf) {
    workingTree = undockLeaf(workingTree, existingLeaf.id);
  }

  const direction: 'row' | 'col' = zone === 'left' || zone === 'right' ? 'row' : 'col';
  const before = zone === 'left' || zone === 'top';
  const newLeaf: DockLeaf = {
    type: 'leaf',
    id: genDockId('leaf'),
    sessionId: draggedSessionId,
  };

  const { node, inserted } = insertAdjacentToLeaf(
    workingTree,
    targetLeafId,
    newLeaf,
    direction,
    before
  );

  if (!inserted) {
    return { tree: workingTree, focusedLeafId: collectLeaves(workingTree)[0]?.id || '' };
  }

  return { tree: normalizeDockTree(node), focusedLeafId: newLeaf.id };
}

export function placeSessionInDock(
  root: DockNode,
  sessionId: string,
  opts?: {
    targetLeafId?: string;
    focusedLeafId?: string | null;
    inNewPane?: boolean;
  }
): { tree: DockNode; focusedLeafId: string } {
  const leaves = collectLeaves(root);

  if (opts?.targetLeafId) {
    return dockSessionAt(root, sessionId, opts.targetLeafId, 'center');
  }

  const existing = findLeafBySession(root, sessionId);
  if (existing && !opts?.inNewPane) {
    return { tree: root, focusedLeafId: existing.id };
  }

  if (opts?.inNewPane) {
    const emptyLeaf = leaves.find((l) => l.sessionId === null);
    if (emptyLeaf) {
      return dockSessionAt(root, sessionId, emptyLeaf.id, 'center');
    }
    const anchor =
      (opts.focusedLeafId && findLeafById(root, opts.focusedLeafId)) || leaves[leaves.length - 1];
    if (anchor) {
      return dockSessionAt(root, sessionId, anchor.id, 'right');
    }
  }

  const emptyLeaf = leaves.find((l) => l.sessionId === null);
  if (emptyLeaf) {
    return {
      tree: replaceLeafSession(root, emptyLeaf.id, sessionId),
      focusedLeafId: emptyLeaf.id,
    };
  }

  const target =
    (opts?.focusedLeafId && findLeafById(root, opts.focusedLeafId)) || leaves[0];
  if (!target) {
    const fresh: DockLeaf = { type: 'leaf', id: genDockId('leaf'), sessionId };
    return { tree: fresh, focusedLeafId: fresh.id };
  }

  return {
    tree: replaceLeafSession(root, target.id, sessionId),
    focusedLeafId: target.id,
  };
}

export function updateSplitSizes(
  node: DockNode,
  splitId: string,
  sizes: number[]
): DockNode {
  if (node.type === 'leaf') return node;
  if (node.id === splitId) {
    return {
      ...node,
      sizes: normalizeSizes(sizes, node.children.length),
    };
  }
  return {
    ...node,
    children: node.children.map((c) => updateSplitSizes(c, splitId, sizes)),
  };
}


export interface LeafRect {
  leaf: DockLeaf;
  left: number;   // 0..100 %
  top: number;    // 0..100 %
  width: number;  // 0..100 %
  height: number; // 0..100 %
}

export interface SplitterRect {
  key: string;
  splitId: string;
  direction: 'row' | 'col';
  dividerIdx: number;
  sizes: number[];
  left: number;   // 0..100 %
  top: number;    // 0..100 %
  width: number;  // 0..100 %
  height: number; // 0..100 %
  spanPct: number; // parent split total span in % of root (for exact px->% drag math)
}

/**
 * Computes flat percentage rectangles for every visible leaf and splitter bar.
 * Keeping every leaf at the exact same React tree depth prevents xterm unmount/remount
 * when splits collapse (e.g. 2 tabs -> 1 tab snaps to 100% in 0ms!).
 */
export function computeDockGeometry(
  root: DockNode,
  zoomedLeafId: string | null
): { leaves: LeafRect[]; splitters: SplitterRect[] } {
  if (zoomedLeafId) {
    const zoomed = findLeafById(root, zoomedLeafId);
    if (zoomed) {
      return {
        leaves: [{ leaf: zoomed, left: 0, top: 0, width: 100, height: 100 }],
        splitters: [],
      };
    }
  }

  const leaves: LeafRect[] = [];
  const splitters: SplitterRect[] = [];

  const walk = (node: DockNode, left: number, top: number, width: number, height: number) => {
    if (node.type === 'leaf') {
      leaves.push({ leaf: node, left, top, width, height });
      return;
    }

    const sizes = normalizeSizes(node.sizes, node.children.length);
    let cursor = 0;

    for (let i = 0; i < node.children.length; i++) {
      const pct = sizes[i];
      if (node.direction === 'row') {
        const childW = (width * pct) / 100;
        const childLeft = left + (width * cursor) / 100;
        walk(node.children[i], childLeft, top, childW, height);
        if (i < node.children.length - 1) {
          splitters.push({
            key: `${node.id}-${i}`,
            splitId: node.id,
            direction: 'row',
            dividerIdx: i,
            sizes,
            left: childLeft + childW,
            top,
            width: 0,
            height,
            spanPct: width,
          });
        }
      } else {
        const childH = (height * pct) / 100;
        const childTop = top + (height * cursor) / 100;
        walk(node.children[i], left, childTop, width, childH);
        if (i < node.children.length - 1) {
          splitters.push({
            key: `${node.id}-${i}`,
            splitId: node.id,
            direction: 'col',
            dividerIdx: i,
            sizes,
            left,
            top: childTop + childH,
            width,
            height: 0,
            spanPct: height,
          });
        }
      }
      cursor += pct;
    }
  };

  walk(root, 0, 0, 100, 100);
  return { leaves, splitters };
}
