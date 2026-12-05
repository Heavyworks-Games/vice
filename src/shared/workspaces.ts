import {
  collectAllTabIds,
  collectLeaves,
  createEmptyDock,
  findLeafById,
  reconcileDockTabs,
  removeTab,
  sanitizeDockTree,
  type DockNode,
} from './dockTree';

/**
 * Workspaces: top-level tabs of a window, each with its own pane-group layout (split tree).
 * Switching workspaces swaps the whole layout at once (e.g. "Game": terminal + Board side by side,
 * "Web": two terminals). A tab lives in exactly one workspace. The ACTIVE workspace's layout is the
 * live dock tree in App; its entry here is a snapshot that is refreshed when switching away.
 */
export interface DockWorkspace {
  id: string;
  name: string;
  tree: DockNode;
  focusedLeafId: string;
  zoomedLeafId: string | null;
}

export interface WorkspacesState {
  list: DockWorkspace[];
  activeId: string;
}

/**
 * Ctrl+PageUp / PageDown switch workspaces only while there are two or more; otherwise the
 * terminal keeps them (vim / tmux / mc use them). Set by App on every render.
 */
export const workspaceShortcuts = { enabled: false };

let seq = 0;
export function genWorkspaceId(): string {
  seq += 1;
  return `ws-${Date.now().toString(36)}-${seq}-${Math.random().toString(36).slice(2, 6)}`;
}

/** "Workspace N" with the lowest N not used yet. */
export function nextWorkspaceName(list: DockWorkspace[]): string {
  const used = new Set(list.map((w) => w.name.trim().toLowerCase()));
  for (let n = 1; ; n++) if (!used.has(`workspace ${n}`)) return `Workspace ${n}`;
}

export function createWorkspace(name: string, tree: DockNode = createEmptyDock()): DockWorkspace {
  return {
    id: genWorkspaceId(),
    name,
    tree,
    focusedLeafId: collectLeaves(tree)[0]?.id || '',
    zoomedLeafId: null,
  };
}

/**
 * The first workspace is the Default one: always there, always first, never closed (the
 * workspace row is always shown, so there is always somewhere for tabs to live).
 */
export const DEFAULT_WORKSPACE_NAME = 'Default';

export function initialWorkspaces(): WorkspacesState {
  const first = createWorkspace(DEFAULT_WORKSPACE_NAME);
  return { list: [first], activeId: first.id };
}

/** Older saves called the first workspace "Workspace 1": it becomes "Default" (a name the user gave stays). */
export function withDefaultWorkspace(state: WorkspacesState): WorkspacesState {
  const first = state.list[0];
  if (!first || !/^workspace \d+$/i.test(first.name.trim())) return state;
  return { ...state, list: [{ ...first, name: DEFAULT_WORKSPACE_NAME }, ...state.list.slice(1)] };
}

/** Tab ids held by every workspace except `exceptId` (the active one, whose tree is live). */
export function tabsOfOtherWorkspaces(state: WorkspacesState, exceptId = state.activeId): Set<string> {
  const out = new Set<string>();
  for (const ws of state.list) {
    if (ws.id === exceptId) continue;
    for (const id of collectAllTabIds(ws.tree)) out.add(id);
  }
  return out;
}

/** The inactive workspace holding `tabId`, or null (the active workspace is not searched). */
export function inactiveWorkspaceOfTab(state: WorkspacesState, tabId: string): DockWorkspace | null {
  for (const ws of state.list) {
    if (ws.id !== state.activeId && collectAllTabIds(ws.tree).includes(tabId)) return ws;
  }
  return null;
}

/** Drops tabs that no longer exist from an inactive workspace's layout (same rules as the live dock). */
export function pruneWorkspace(ws: DockWorkspace, open: Set<string>): DockWorkspace {
  const own = new Set(collectAllTabIds(ws.tree).filter((id) => open.has(id)));
  const tree = reconcileDockTabs(ws.tree, own, [], ws.focusedLeafId);
  if (tree === ws.tree) return ws;
  return withTree(ws, tree);
}

/** Removes a tab from an (inactive) workspace's layout. */
export function removeTabFromWorkspace(ws: DockWorkspace, tabId: string): DockWorkspace {
  if (!collectAllTabIds(ws.tree).includes(tabId)) return ws;
  return withTree(ws, removeTab(ws.tree, tabId));
}

/** Adds tabs to a workspace's focused group as inactive tabs (the group's active tab stays). */
export function adoptTabs(ws: DockWorkspace, tabIds: string[]): DockWorkspace {
  if (tabIds.length === 0) return ws;
  const known = new Set([...collectAllTabIds(ws.tree), ...tabIds]);
  return withTree(ws, reconcileDockTabs(ws.tree, known, tabIds, ws.focusedLeafId));
}

function withTree(ws: DockWorkspace, tree: DockNode): DockWorkspace {
  const focusedLeafId = findLeafById(tree, ws.focusedLeafId) ? ws.focusedLeafId : collectLeaves(tree)[0]?.id || '';
  const zoomedLeafId = ws.zoomedLeafId && findLeafById(tree, ws.zoomedLeafId) ? ws.zoomedLeafId : null;
  return { ...ws, tree, focusedLeafId, zoomedLeafId };
}

/** Validates workspaces read back from storage; null when unusable. */
export function sanitizeWorkspaces(raw: unknown): WorkspacesState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { list?: unknown; activeId?: unknown };
  if (!Array.isArray(r.list) || r.list.length === 0 || r.list.length > 64) return null;
  const list: DockWorkspace[] = [];
  const seen = new Set<string>();
  for (const item of r.list) {
    if (!item || typeof item !== 'object') continue;
    const w = item as Record<string, unknown>;
    const tree = sanitizeDockTree(w.tree);
    if (!tree || typeof w.id !== 'string' || !w.id || seen.has(w.id)) continue;
    seen.add(w.id);
    const name = typeof w.name === 'string' && w.name.trim() ? w.name.trim().slice(0, 40) : nextWorkspaceName(list);
    list.push(
      withTree(
        {
          id: w.id,
          name,
          tree,
          focusedLeafId: typeof w.focusedLeafId === 'string' ? w.focusedLeafId : '',
          zoomedLeafId: typeof w.zoomedLeafId === 'string' ? w.zoomedLeafId : null,
        },
        tree
      )
    );
  }
  if (list.length === 0) return null;
  const activeId = typeof r.activeId === 'string' && list.some((w) => w.id === r.activeId) ? r.activeId : list[0].id;
  return withDefaultWorkspace({ list, activeId });
}
