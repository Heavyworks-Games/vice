/**
 * Layout of the module rail (the icon bar at the far left): the order of the modules and the
 * folders they are grouped into, Discord-style. Stored in settings as `moduleRail`.
 *
 * An entry is a module id (a module at the top level) or a folder holding module ids. Modules the
 * layout does not mention (newly installed ones) follow at the end; ids of modules that are not
 * installed or not enabled stay in the layout (so a module comes back to its place when it is
 * enabled again) but are not shown, and a folder with nothing to show is hidden.
 */

export interface ModuleRailFolder {
  id: string;
  /** '' = unnamed (the tooltip lists its modules instead). */
  name: string;
  /** #rrggbb */
  color: string;
  /** Expanded in the rail. */
  open?: boolean;
  modules: string[];
}

export type ModuleRailEntry = string | ModuleRailFolder;

/** What the rail draws, in order. */
export type ModuleRailItem =
  | { kind: 'module'; id: string }
  | { kind: 'folder'; folder: ModuleRailFolder; modules: string[] };

/** Where a dragged module or folder lands. `key` is a module id or folder id; null = at the end. */
export type ModuleRailDrop =
  | { type: 'top'; key: string | null; side: 'before' | 'after' }
  | { type: 'folder'; folderId: string; key: string | null; side: 'before' | 'after' }
  | { type: 'merge'; targetId: string };

export const RAIL_FOLDER_COLORS = [
  '#5b7cfa',
  '#9b6bfa',
  '#e05a9a',
  '#e5534b',
  '#e8913a',
  '#d9b440',
  '#46b47a',
  '#3aa8c1',
];

const MAX_ENTRIES = 500;
const MAX_ID = 200;
const MAX_NAME = 60;
const HEX = /^#[0-9a-f]{6}$/i;

const isFolder = (e: ModuleRailEntry): e is ModuleRailFolder => typeof e !== 'string';

/** Validates a stored or renderer-sent layout; drops anything malformed. */
export function sanitizeModuleRail(input: unknown): ModuleRailEntry[] {
  if (!Array.isArray(input)) return [];
  const out: ModuleRailEntry[] = [];
  const seenModules = new Set<string>();
  const seenFolders = new Set<string>();
  const okId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_ID;
  for (const raw of input.slice(0, MAX_ENTRIES)) {
    if (okId(raw)) {
      if (seenModules.has(raw)) continue;
      seenModules.add(raw);
      out.push(raw);
      continue;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const r = raw as Record<string, unknown>;
    if (!okId(r.id) || seenFolders.has(r.id) || !Array.isArray(r.modules)) continue;
    const modules = r.modules.slice(0, MAX_ENTRIES).filter((m): m is string => okId(m) && !seenModules.has(m));
    modules.forEach((m) => seenModules.add(m));
    if (modules.length === 0) continue;
    seenFolders.add(r.id);
    out.push({
      id: r.id,
      name: typeof r.name === 'string' ? r.name.slice(0, MAX_NAME) : '',
      color: typeof r.color === 'string' && HEX.test(r.color) ? r.color : RAIL_FOLDER_COLORS[0],
      open: r.open === true,
      modules,
    });
  }
  return out;
}

/** The rail's items for the modules that are shown (`moduleIds`, in their default order). */
export function resolveModuleRail(layout: ModuleRailEntry[] | undefined, moduleIds: string[]): ModuleRailItem[] {
  const shown = new Set(moduleIds);
  const placed = new Set<string>();
  const items: ModuleRailItem[] = [];
  for (const entry of layout || []) {
    if (isFolder(entry)) {
      const modules = entry.modules.filter((m) => shown.has(m) && !placed.has(m));
      modules.forEach((m) => placed.add(m));
      if (modules.length > 0) items.push({ kind: 'folder', folder: entry, modules });
    } else if (shown.has(entry) && !placed.has(entry)) {
      placed.add(entry);
      items.push({ kind: 'module', id: entry });
    }
  }
  for (const id of moduleIds) if (!placed.has(id)) items.push({ kind: 'module', id });
  return items;
}

/** The layout with every shown module written into it (unlisted ones at the end), copied. */
function materialize(layout: ModuleRailEntry[] | undefined, moduleIds: string[]): ModuleRailEntry[] {
  const out: ModuleRailEntry[] = (layout || []).map((e) => (isFolder(e) ? { ...e, modules: [...e.modules] } : e));
  const listed = new Set<string>();
  for (const e of out) {
    if (isFolder(e)) e.modules.forEach((m) => listed.add(m));
    else listed.add(e);
  }
  for (const id of moduleIds) if (!listed.has(id)) out.push(id);
  return out;
}

const dropEmptyFolders = (layout: ModuleRailEntry[]) => layout.filter((e) => !isFolder(e) || e.modules.length > 0);

function newFolderId(): string {
  return `f-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function insertAt<T>(list: T[], keyOf: (item: T) => string, key: string | null, side: 'before' | 'after', item: T) {
  const idx = key === null ? -1 : list.findIndex((x) => keyOf(x) === key);
  if (idx < 0) list.push(item);
  else list.splice(side === 'before' ? idx : idx + 1, 0, item);
}

const entryKey = (e: ModuleRailEntry) => (isFolder(e) ? e.id : e);

/**
 * Moves a module or folder (`dragKey`) to `drop`. Folders move only at the top level; dropping a
 * module on another top-level module makes a folder of the two. Folders left empty are removed.
 * Returns null when nothing changes.
 */
export function moveInModuleRail(
  layout: ModuleRailEntry[] | undefined,
  moduleIds: string[],
  dragKey: string,
  drop: ModuleRailDrop
): ModuleRailEntry[] | null {
  if (drop.type === 'merge' && drop.targetId === dragKey) return null;
  if (drop.type !== 'merge' && drop.key === dragKey) return null;
  const next = materialize(layout, moduleIds);

  // Take the dragged item out.
  let dragged: ModuleRailEntry | null = null;
  const topIdx = next.findIndex((e) => entryKey(e) === dragKey);
  if (topIdx >= 0) {
    dragged = next.splice(topIdx, 1)[0];
  } else {
    for (const e of next) {
      if (!isFolder(e)) continue;
      const i = e.modules.indexOf(dragKey);
      if (i >= 0) {
        e.modules.splice(i, 1);
        dragged = dragKey;
        break;
      }
    }
  }
  if (dragged === null) return null;
  const draggingFolder = isFolder(dragged);
  if (draggingFolder && drop.type !== 'top') return null;

  if (drop.type === 'top') {
    insertAt(next, entryKey, drop.key, drop.side, dragged);
  } else if (drop.type === 'folder') {
    const folder = next.find((e): e is ModuleRailFolder => isFolder(e) && e.id === drop.folderId);
    if (!folder) return null;
    insertAt(folder.modules, (m) => m, drop.key, drop.side, dragged as string);
  } else {
    const idx = next.findIndex((e) => e === drop.targetId);
    if (idx < 0) return null;
    next[idx] = {
      id: newFolderId(),
      name: '',
      color: RAIL_FOLDER_COLORS[0],
      open: false,
      modules: [drop.targetId, dragged as string],
    };
  }
  return dropEmptyFolders(next);
}

/** Changes a folder's name, color or open state. */
export function updateRailFolder(
  layout: ModuleRailEntry[] | undefined,
  folderId: string,
  patch: Partial<Pick<ModuleRailFolder, 'name' | 'color' | 'open'>>
): ModuleRailEntry[] {
  return (layout || []).map((e) =>
    isFolder(e) && e.id === folderId
      ? {
          ...e,
          ...patch,
          name: (patch.name ?? e.name).slice(0, MAX_NAME),
          color: patch.color && HEX.test(patch.color) ? patch.color : e.color,
        }
      : e
  );
}

/** Dissolves a folder: its modules go back to the top level where it was. */
export function ungroupRailFolder(layout: ModuleRailEntry[] | undefined, folderId: string): ModuleRailEntry[] {
  return (layout || []).flatMap((e) => (isFolder(e) && e.id === folderId ? e.modules : [e]));
}
