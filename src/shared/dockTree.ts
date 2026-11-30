export type DockDropZone = 'left' | 'right' | 'top' | 'bottom' | 'center';

/**
 * A dock leaf is a pane *tab group* (the VS Code "editor group" model): it owns an ordered list
 * of tab ids (terminal sessions, file previews, git diff tabs) and shows exactly one of them.
 * `sessionId` is the ACTIVE tab (always one of `tabs`, or null when the group is empty — only the
 * lone root group may be empty: it then shows the start page).
 */
export interface DockLeaf {
  type: 'leaf';
  id: string;
  /** Active tab of this group (null = empty group). */
  sessionId: string | null;
  /** Ordered tab ids of this group. */
  tabs: string[];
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

export function createLeaf(tabs: string[] = [], active?: string | null): DockLeaf {
  const unique = Array.from(new Set(tabs));
  const act = active && unique.includes(active) ? active : unique[0] ?? null;
  return { type: 'leaf', id: genDockId('leaf'), sessionId: act, tabs: unique };
}

export function createEmptyDock(): DockLeaf {
  return createLeaf([]);
}

export function createDualDock(firstSessionId: string, secondSessionId: string): DockSplit {
  return {
    type: 'split',
    id: genDockId('split'),
    direction: 'row',
    sizes: [50, 50],
    children: [createLeaf([firstSessionId]), createLeaf([secondSessionId])],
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

/** Active (= on-screen) tab of every group, in leaf order. */
export function collectVisibleSessionIds(node: DockNode): string[] {
  return collectLeaves(node)
    .map((l) => l.sessionId)
    .filter((id): id is string => Boolean(id));
}

/** Every tab id of every group (leaf order, then tab order). */
export function collectAllTabIds(node: DockNode): string[] {
  const out: string[] = [];
  for (const l of collectLeaves(node)) out.push(...l.tabs);
  return out;
}

/** The group that holds `tabId` (active or not). */
export function findLeafByTab(node: DockNode, tabId: string): DockLeaf | null {
  if (node.type === 'leaf') {
    return node.tabs.includes(tabId) ? node : null;
  }
  for (const child of node.children) {
    const found = findLeafByTab(child, tabId);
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

/** Removes a whole group (and its tabs) from the tree; collapses the split around it. */
export function undockLeaf(root: DockNode, leafId: string): DockNode {
  const updated = removeLeafInternal(root, leafId);
  if (!updated) return createEmptyDock();
  return normalizeDockTree(updated);
}

function mapLeaf(node: DockNode, leafId: string, fn: (leaf: DockLeaf) => DockLeaf): DockNode {
  if (node.type === 'leaf') {
    return node.id === leafId ? fn(node) : node;
  }
  let changed = false;
  const children = node.children.map((c) => {
    const next = mapLeaf(c, leafId, fn);
    if (next !== c) changed = true;
    return next;
  });
  return changed ? { ...node, children } : node;
}

/* ----------------------------------------------------------------------------
   Tab-group operations (pure)
   ---------------------------------------------------------------------------- */

/** Makes `tabId` the active tab of the group that holds it. No-op if it is in no group. */
export function activateTab(root: DockNode, tabId: string): DockNode {
  const leaf = findLeafByTab(root, tabId);
  if (!leaf || leaf.sessionId === tabId) return root;
  return mapLeaf(root, leaf.id, (l) => ({ ...l, sessionId: tabId }));
}

/**
 * Removes `tabId` from its group. When it was the active tab, the neighbor becomes active
 * (VS Code: the tab to the right, else the one to the left). A group left empty is removed
 * (its split collapses) unless it is the only group — that one stays as an empty start page.
 */
export function removeTab(root: DockNode, tabId: string): DockNode {
  const leaf = findLeafByTab(root, tabId);
  if (!leaf) return root;
  const idx = leaf.tabs.indexOf(tabId);
  const tabs = leaf.tabs.filter((t) => t !== tabId);
  if (tabs.length === 0) {
    if (collectLeaves(root).length > 1) return undockLeaf(root, leaf.id);
    return mapLeaf(root, leaf.id, (l) => ({ ...l, tabs: [], sessionId: null }));
  }
  let active = leaf.sessionId;
  if (active === tabId || !active || !tabs.includes(active)) {
    active = tabs[Math.min(idx, tabs.length - 1)] ?? tabs[0];
  }
  return mapLeaf(root, leaf.id, (l) => ({ ...l, tabs, sessionId: active }));
}

/**
 * Inserts `tabId` into group `leafId` at `index` (default: after the active tab, like VS Code).
 * The tab must not be in another group (call removeTab first). An empty group always activates it.
 */
function insertTab(
  root: DockNode,
  leafId: string,
  tabId: string,
  opts?: { index?: number; activate?: boolean }
): DockNode {
  return mapLeaf(root, leafId, (l) => {
    const tabs = l.tabs.filter((t) => t !== tabId);
    let at: number;
    if (typeof opts?.index === 'number') {
      at = Math.max(0, Math.min(tabs.length, opts.index));
    } else {
      const activeIdx = l.sessionId ? tabs.indexOf(l.sessionId) : -1;
      at = activeIdx === -1 ? tabs.length : activeIdx + 1;
    }
    tabs.splice(at, 0, tabId);
    const activate = opts?.activate !== false || !l.sessionId;
    return { ...l, tabs, sessionId: activate ? tabId : l.sessionId };
  });
}

/**
 * Moves (or reorders) `tabId` into group `targetLeafId` at `index` (undefined: after the active
 * tab, or the end when reordering) and activates it. A source group left empty is removed.
 * Works for ids that are not in any group yet (they are simply added).
 */
export function moveTabToGroup(
  root: DockNode,
  tabId: string,
  targetLeafId: string,
  index?: number
): { tree: DockNode; focusedLeafId: string } {
  const target = findLeafById(root, targetLeafId);
  if (!target) {
    const first = collectLeaves(root)[0];
    return { tree: root, focusedLeafId: first?.id || '' };
  }
  const source = findLeafByTab(root, tabId);
  if (source && source.id === target.id) {
    // Reorder within the same strip. `index` refers to the list *with* the tab still in it.
    if (typeof index !== 'number') {
      return { tree: activateTab(root, tabId), focusedLeafId: target.id };
    }
    const from = source.tabs.indexOf(tabId);
    const at = index > from ? index - 1 : index;
    return {
      tree: insertTab(root, target.id, tabId, { index: at, activate: true }),
      focusedLeafId: target.id,
    };
  }
  let tree = root;
  if (source) {
    // Removing the dragged tab can collapse its (now empty) source group; target survives.
    const without = source.tabs.filter((t) => t !== tabId);
    if (without.length === 0) {
      tree = undockLeaf(tree, source.id);
    } else {
      tree = removeTab(tree, tabId);
    }
  }
  if (!findLeafById(tree, target.id)) {
    return { tree: root, focusedLeafId: target.id };
  }
  tree = insertTab(tree, target.id, tabId, { index, activate: true });
  return { tree: normalizeDockTree(tree), focusedLeafId: target.id };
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

/** Takes `tabId` out of its group and docks it as a new group on the outer workspace edge. */
export function dockTabAtRootEdge(
  root: DockNode,
  tabId: string,
  zone: Exclude<DockDropZone, 'center'>
): { tree: DockNode; focusedLeafId: string } {
  let workingTree = removeTab(root, tabId);
  const newLeaf = createLeaf([tabId]);

  // If the remaining tree is a single empty group, just occupy it
  if (workingTree.type === 'leaf' && workingTree.tabs.length === 0) {
    const filled: DockLeaf = { ...workingTree, tabs: [tabId], sessionId: tabId };
    return { tree: filled, focusedLeafId: filled.id };
  }

  const direction: 'row' | 'col' = zone === 'left' || zone === 'right' ? 'row' : 'col';
  const before = zone === 'left' || zone === 'top';
  workingTree = {
    type: 'split',
    id: genDockId('split'),
    direction,
    sizes: before ? [35, 65] : [65, 35],
    children: before ? [newLeaf, workingTree] : [workingTree, newLeaf],
  };
  return { tree: normalizeDockTree(workingTree), focusedLeafId: newLeaf.id };
}

/**
 * Drops `tabId` onto a pane edge of group `targetLeafId`: splits that group, creating a new group
 * that holds the tab. Center (or an empty target) moves the tab into the target group instead.
 */
export function dockTabAt(
  root: DockNode,
  tabId: string,
  targetLeafId: string,
  zone: DockDropZone
): { tree: DockNode; focusedLeafId: string } {
  const target = findLeafById(root, targetLeafId);
  if (!target) {
    return { tree: root, focusedLeafId: collectLeaves(root)[0]?.id || '' };
  }
  if (zone === 'center' || target.tabs.length === 0) {
    return moveTabToGroup(root, tabId, target.id);
  }

  const source = findLeafByTab(root, tabId);
  if (source && source.id === target.id && source.tabs.length === 1) {
    // The group's only tab dropped onto its own edge: with 2+ groups dock it to the outer
    // workspace edge, otherwise there is nothing to split.
    if (collectLeaves(root).length > 1) return dockTabAtRootEdge(root, tabId, zone);
    return { tree: root, focusedLeafId: target.id };
  }

  let workingTree = root;
  if (source) {
    workingTree =
      source.tabs.length === 1 ? undockLeaf(workingTree, source.id) : removeTab(workingTree, tabId);
  }
  if (!findLeafById(workingTree, target.id)) {
    return { tree: root, focusedLeafId: target.id };
  }

  const direction: 'row' | 'col' = zone === 'left' || zone === 'right' ? 'row' : 'col';
  const before = zone === 'left' || zone === 'top';
  const newLeaf = createLeaf([tabId]);
  const { node, inserted } = insertAdjacentToLeaf(
    workingTree,
    target.id,
    newLeaf,
    direction,
    before
  );
  if (!inserted) {
    return { tree: root, focusedLeafId: target.id };
  }
  return { tree: normalizeDockTree(node), focusedLeafId: newLeaf.id };
}

/**
 * Shows `tabId` somewhere sensible:
 * - `targetLeafId`: move it into that group (activated);
 * - already in a group (and not `inNewPane`): activate it there;
 * - `inNewPane`: a new group split to the right of the focused group (an empty group is reused);
 * - otherwise: a new tab in the focused group (or the first group).
 */
export function placeTabInDock(
  root: DockNode,
  tabId: string,
  opts?: {
    targetLeafId?: string;
    focusedLeafId?: string | null;
    inNewPane?: boolean;
  }
): { tree: DockNode; focusedLeafId: string } {
  const leaves = collectLeaves(root);

  if (opts?.targetLeafId && findLeafById(root, opts.targetLeafId)) {
    return moveTabToGroup(root, tabId, opts.targetLeafId);
  }

  const existing = findLeafByTab(root, tabId);
  if (existing && (!opts?.inNewPane || existing.tabs.length === 1)) {
    return { tree: activateTab(root, tabId), focusedLeafId: existing.id };
  }

  if (opts?.inNewPane) {
    const emptyLeaf = leaves.find((l) => l.tabs.length === 0);
    if (emptyLeaf) return moveTabToGroup(root, tabId, emptyLeaf.id);
    const anchor =
      (opts.focusedLeafId && findLeafById(root, opts.focusedLeafId)) || leaves[leaves.length - 1];
    if (anchor) return dockTabAt(root, tabId, anchor.id, 'right');
  }

  const target =
    (opts?.focusedLeafId && findLeafById(root, opts.focusedLeafId)) || leaves[0];
  if (!target) {
    const fresh = createLeaf([tabId]);
    return { tree: fresh, focusedLeafId: fresh.id };
  }
  return moveTabToGroup(root, tabId, target.id);
}

/**
 * Keeps the groups in sync with the set of open tab ids: tabs that no longer exist are dropped
 * (neighbor activation / group collapse as in removeTab), open ids that sit in no group are
 * adopted by `adoptLeafId` (or the first group) as inactive tabs, and every group's active tab is
 * guaranteed to be one of its tabs. Returns `root` itself when nothing changed.
 */
export function reconcileDockTabs(
  root: DockNode,
  known: Set<string>,
  adoptOrder: string[],
  adoptLeafId?: string | null
): DockNode {
  let tree = root;
  for (const id of collectAllTabIds(root)) {
    if (!known.has(id)) tree = removeTab(tree, id);
  }
  // Repair duplicates / dangling active ids
  const seen = new Set<string>();
  for (const leaf of collectLeaves(tree)) {
    const tabs = leaf.tabs.filter((t) => {
      if (seen.has(t)) return false;
      seen.add(t);
      return true;
    });
    const active = leaf.sessionId && tabs.includes(leaf.sessionId) ? leaf.sessionId : tabs[0] ?? null;
    if (tabs.length !== leaf.tabs.length || active !== leaf.sessionId) {
      tree = mapLeaf(tree, leaf.id, (l) => ({ ...l, tabs, sessionId: active }));
    }
  }
  // Only the lone root group may be empty
  for (const leaf of collectLeaves(tree)) {
    if (leaf.tabs.length === 0 && collectLeaves(tree).length > 1) tree = undockLeaf(tree, leaf.id);
  }
  const orphans = adoptOrder.filter((id) => known.has(id) && !seen.has(id));
  if (orphans.length > 0) {
    const target =
      (adoptLeafId && findLeafById(tree, adoptLeafId)) || collectLeaves(tree)[0] || null;
    if (target) {
      tree = mapLeaf(tree, target.id, (l) => {
        const tabs = [...l.tabs, ...orphans];
        return { ...l, tabs, sessionId: l.sessionId ?? tabs[0] ?? null };
      });
    }
  }
  return tree;
}

/** Validates an untrusted (e.g. JSON-parsed) dock tree; returns null when it is malformed. */
export function sanitizeDockTree(raw: unknown, depth = 0): DockNode | null {
  if (!raw || typeof raw !== 'object' || depth > 32) return null;
  const n = raw as Record<string, unknown>;
  if (typeof n.id !== 'string' || !n.id) return null;
  if (n.type === 'leaf') {
    const tabs = Array.isArray(n.tabs) ? n.tabs.filter((t): t is string => typeof t === 'string') : [];
    const active = typeof n.sessionId === 'string' ? n.sessionId : null;
    return {
      type: 'leaf',
      id: n.id,
      tabs: Array.from(new Set(tabs)),
      sessionId: active && tabs.includes(active) ? active : tabs[0] ?? null,
    };
  }
  if (n.type === 'split' && (n.direction === 'row' || n.direction === 'col') && Array.isArray(n.children)) {
    const children = n.children
      .map((c) => sanitizeDockTree(c, depth + 1))
      .filter((c): c is DockNode => Boolean(c));
    if (children.length === 0) return null;
    const sizes = Array.isArray(n.sizes) ? n.sizes.map((s) => Number(s)) : [];
    return normalizeDockTree({ type: 'split', id: n.id, direction: n.direction, sizes, children });
  }
  return null;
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
