import React, { useEffect, useMemo, useRef, useState } from 'react';
import { hk } from '../shared/keys';
import { Blocks, Folder, FolderOpen, PanelLeftClose, PanelLeftOpen, Ungroup } from 'lucide-react';
import type { InstalledModule } from '../shared/types';
import {
  RAIL_FOLDER_COLORS,
  moveInModuleRail,
  resolveModuleRail,
  ungroupRailFolder,
  updateRailFolder,
  type ModuleRailDrop,
  type ModuleRailEntry,
  type ModuleRailFolder,
} from '../shared/moduleRail';
import { ModuleIcon } from './ModulePane';

interface SidebarRailProps {
  modules: InstalledModule[];
  /** Whether the chat panel next to the rail is open. */
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  /** `newTab`: Ctrl / middle click asks for another tab even when the module already has one. */
  onOpenModule?: (moduleId: string, opts?: { newTab?: boolean }) => void;
  onOpenModuleLibrary?: () => void;
  /** Stored order and folders of the module icons. */
  layout?: ModuleRailEntry[];
  /** Without it the icons cannot be dragged or grouped. */
  onLayoutChange?: (next: ModuleRailEntry[]) => void;
}

type DropZone = 'before' | 'after' | 'merge' | 'into';
interface DropHint {
  key: string;
  zone: DropZone;
}

const DRAG_TYPE = 'application/x-vice-rail';
const END_KEY = '\u0000end';

const moduleName = (m: InstalledModule) => m.manifest.ui?.title || m.manifest.name;

/**
 * The module rail, always at the far left: the chat panel toggle and one icon per module (its
 * name shows on hover). Collapsing the sidebar hides only the chat panel; the rail stays.
 * Opening a module here uses the sidebar's selected project.
 *
 * Icons can be dragged to reorder them and dropped on one another to make a folder, as in
 * Discord's server list: a click opens or closes a folder, a right-click renames, recolors or
 * ungroups it.
 */
export const SidebarRail: React.FC<SidebarRailProps> = ({
  modules,
  sidebarOpen,
  onToggleSidebar,
  onOpenModule,
  onOpenModuleLibrary,
  layout,
  onLayoutChange,
}) => {
  const byId = useMemo(() => new Map(modules.map((m) => [m.id, m])), [modules]);
  const ids = useMemo(() => modules.map((m) => m.id), [modules]);
  const items = useMemo(() => resolveModuleRail(layout, ids), [layout, ids]);
  const canArrange = Boolean(onLayoutChange);
  // The folder menu saves its name when it closes, after other changes: read the layout fresh.
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const [drag, setDrag] = useState<{ key: string; folder: boolean } | null>(null);
  const [hint, setHint] = useState<DropHint | null>(null);
  const dropRef = useRef<ModuleRailDrop | null>(null);
  const [menu, setMenu] = useState<{ folderId: string; x: number; y: number } | null>(null);

  const endDrag = () => {
    setDrag(null);
    setHint(null);
    dropRef.current = null;
  };

  const startDrag = (e: React.DragEvent, key: string, folder: boolean) => {
    if (!canArrange) return;
    e.dataTransfer.setData(DRAG_TYPE, key);
    e.dataTransfer.effectAllowed = 'move';
    setMenu(null);
    setDrag({ key, folder });
  };

  /** Accepts the drag over this spot and remembers where it would land. */
  const offer = (e: React.DragEvent, drop: ModuleRailDrop, next: DropHint) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    dropRef.current = drop;
    if (!hint || hint.key !== next.key || hint.zone !== next.zone) setHint(next);
  };

  /** 0 at the top edge of the hovered element, 1 at the bottom. */
  const yIn = (e: React.DragEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return r.height > 0 ? (e.clientY - r.top) / r.height : 0.5;
  };

  const overTopModule = (e: React.DragEvent, id: string) => {
    if (!drag || drag.key === id) return;
    const y = yIn(e);
    const edge = drag.folder ? 0.5 : 0.25;
    if (y < edge) offer(e, { type: 'top', key: id, side: 'before' }, { key: id, zone: 'before' });
    else if (y > 1 - edge) offer(e, { type: 'top', key: id, side: 'after' }, { key: id, zone: 'after' });
    else offer(e, { type: 'merge', targetId: id }, { key: id, zone: 'merge' });
  };

  const overFolderHead = (e: React.DragEvent, folder: ModuleRailFolder, first: string) => {
    if (!drag || drag.key === folder.id) return;
    const y = yIn(e);
    if (drag.folder) {
      const side = y < 0.5 ? 'before' : 'after';
      offer(e, { type: 'top', key: folder.id, side }, { key: folder.id, zone: side });
      return;
    }
    const top = folder.open ? 0.3 : 0.25;
    if (y < top) offer(e, { type: 'top', key: folder.id, side: 'before' }, { key: folder.id, zone: 'before' });
    else if (!folder.open && y > 1 - top)
      offer(e, { type: 'top', key: folder.id, side: 'after' }, { key: folder.id, zone: 'after' });
    else if (folder.open)
      offer(e, { type: 'folder', folderId: folder.id, key: first, side: 'before' }, { key: folder.id, zone: 'into' });
    else offer(e, { type: 'folder', folderId: folder.id, key: null, side: 'after' }, { key: folder.id, zone: 'into' });
  };

  const overFolderModule = (e: React.DragEvent, folderId: string, id: string) => {
    if (!drag || drag.folder || drag.key === id) return;
    const side = yIn(e) < 0.5 ? 'before' : 'after';
    offer(e, { type: 'folder', folderId, key: id, side }, { key: id, zone: side });
  };

  const overEnd = (e: React.DragEvent) => {
    if (!drag) return;
    offer(e, { type: 'top', key: null, side: 'after' }, { key: END_KEY, zone: 'before' });
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const drop = dropRef.current;
    if (drag && drop && onLayoutChange) {
      const next = moveInModuleRail(layout, ids, drag.key, drop);
      if (next) onLayoutChange(next);
    }
    endDrag();
  };

  const hintClass = (key: string) => (hint && hint.key === key ? ` rail-drop-${hint.zone}` : '');

  const setFolder = (folderId: string, patch: Partial<Pick<ModuleRailFolder, 'name' | 'color' | 'open'>>) =>
    onLayoutChange?.(updateRailFolder(layoutRef.current, folderId, patch));

  const moduleButton = (id: string, folderId?: string) => {
    const m = byId.get(id);
    if (!m || !onOpenModule) return null;
    const name = moduleName(m);
    return (
      <button
        key={id}
        className={`sb-rail-btn module ${m.state === 'crashed' ? 'crashed' : ''}${drag?.key === id ? ' rail-dragging' : ''}${hintClass(id)}`}
        data-tip={m.state === 'crashed' ? `${name} (crashed)` : name}
        aria-label={`Open ${name}`}
        draggable={canArrange}
        onDragStart={(e) => startDrag(e, id, false)}
        onDragEnd={endDrag}
        onDragOver={(e) => (folderId ? overFolderModule(e, folderId, id) : overTopModule(e, id))}
        onDrop={onDrop}
        onClick={(e) => onOpenModule(id, e.ctrlKey || e.metaKey ? { newTab: true } : undefined)}
        onMouseDown={(e) => {
          if (e.button === 1) e.preventDefault(); // no autoscroll on middle click
        }}
        onAuxClick={(e) => {
          if (e.button === 1) onOpenModule(id, { newTab: true });
        }}
      >
        <ModuleIcon id={m.id} iconUrl={m.iconUrl} size={26} />
      </button>
    );
  };

  const folderLabel = (folder: ModuleRailFolder, shown: string[]) =>
    folder.name.trim() ||
    shown
      .map((id) => byId.get(id))
      .filter((m): m is InstalledModule => Boolean(m))
      .map(moduleName)
      .join(', ');

  const folderView = (folder: ModuleRailFolder, shown: string[]) => {
    const label = folderLabel(folder, shown);
    return (
      <div
        key={folder.id}
        className={`rail-folder${folder.open ? ' open' : ''}${drag?.key === folder.id ? ' rail-dragging' : ''}${hintClass(folder.id)}`}
        style={{ '--folder': folder.color } as React.CSSProperties}
      >
        <button
          className="sb-rail-btn rail-folder-head"
          data-tip={label}
          aria-label={`${folder.open ? 'Close' : 'Open'} folder ${label}`}
          aria-expanded={Boolean(folder.open)}
          draggable={canArrange}
          onDragStart={(e) => startDrag(e, folder.id, true)}
          onDragEnd={endDrag}
          onDragOver={(e) => overFolderHead(e, folder, shown[0])}
          onDrop={onDrop}
          onClick={() => setFolder(folder.id, { open: !folder.open })}
          onContextMenu={(e) => {
            if (!canArrange) return;
            e.preventDefault();
            const r = e.currentTarget.getBoundingClientRect();
            setMenu({ folderId: folder.id, x: r.right + 8, y: r.top });
          }}
        >
          {folder.open ? (
            <FolderOpen size={18} className="rail-folder-glyph" />
          ) : (
            <span className="rail-folder-grid">
              {shown.slice(0, 4).map((id) => {
                const m = byId.get(id);
                return m ? <ModuleIcon key={id} id={m.id} iconUrl={m.iconUrl} size={12} /> : null;
              })}
            </span>
          )}
        </button>
        {folder.open && shown.map((id) => moduleButton(id, folder.id))}
      </div>
    );
  };

  const menuFolder = menu
    ? (layout || []).find((e): e is ModuleRailFolder => typeof e !== 'string' && e.id === menu.folderId)
    : undefined;

  return (
    <nav
      className={`sb-rail${drag ? ' rail-dragging-any' : ''}`}
      aria-label="Modules"
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setHint(null);
          dropRef.current = null;
        }
      }}
    >
      <button
        className={`sb-rail-btn ${sidebarOpen ? 'on' : ''}`}
        data-tip={sidebarOpen ? hk('Hide chats (Ctrl+\\)') : hk('Show chats (Ctrl+\\)')}
        aria-label={sidebarOpen ? 'Hide the chat panel' : 'Show the chat panel'}
        aria-expanded={sidebarOpen}
        onClick={onToggleSidebar}
      >
        {sidebarOpen ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
      </button>
      {onOpenModule && modules.length > 0 && <div className="sb-rail-sep" />}
      {onOpenModule &&
        items.map((item) => (item.kind === 'module' ? moduleButton(item.id) : folderView(item.folder, item.modules)))}
      <div className={`sb-rail-fill${hintClass(END_KEY)}`} onDragOver={overEnd} onDrop={onDrop} />
      {onOpenModuleLibrary && (
        <button className="sb-rail-btn" data-tip="Browse modules" aria-label="Browse modules" onClick={onOpenModuleLibrary}>
          <Blocks size={15} />
        </button>
      )}
      {menu && menuFolder && (
        <RailFolderMenu
          folder={menuFolder}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          onRename={(name) => setFolder(menuFolder.id, { name })}
          onColor={(color) => setFolder(menuFolder.id, { color })}
          onUngroup={() => {
            onLayoutChange?.(ungroupRailFolder(layoutRef.current, menuFolder.id));
            setMenu(null);
          }}
        />
      )}
    </nav>
  );
};

const RailFolderMenu: React.FC<{
  folder: ModuleRailFolder;
  x: number;
  y: number;
  onClose: () => void;
  onRename: (name: string) => void;
  onColor: (color: string) => void;
  onUngroup: () => void;
}> = ({ folder, x, y, onClose, onRename, onColor, onUngroup }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [name, setName] = useState(folder.name);
  const nameRef = useRef(name);
  nameRef.current = name;
  const ungrouped = useRef(false);

  // The name is saved when the menu closes (or on Enter), not on every key.
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose]);

  useEffect(
    () => () => {
      if (!ungrouped.current && nameRef.current.trim() !== folder.name) onRename(nameRef.current.trim());
    },
    // Runs once, when the menu goes away.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  return (
    <div
      ref={ref}
      className="term-context-menu rail-folder-menu"
      style={{ left: x, top: Math.min(y, window.innerHeight - 170) }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="rail-folder-menu-title">
        <Folder size={13} style={{ color: folder.color }} /> Folder
      </div>
      <input
        className="rail-folder-name"
        value={name}
        autoFocus
        maxLength={60}
        placeholder="Folder name"
        spellCheck={false}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onClose();
        }}
      />
      <div className="rail-folder-colors" role="radiogroup" aria-label="Folder color">
        {RAIL_FOLDER_COLORS.map((c) => (
          <button
            key={c}
            role="radio"
            aria-checked={c.toLowerCase() === folder.color.toLowerCase()}
            aria-label={c}
            className={`rail-folder-swatch${c.toLowerCase() === folder.color.toLowerCase() ? ' on' : ''}`}
            style={{ background: c }}
            onClick={() => onColor(c)}
          />
        ))}
      </div>
      <div className="rail-folder-menu-sep" />
      <button
        className="ctx-item"
        onClick={() => {
          ungrouped.current = true;
          onUngroup();
        }}
      >
        <span className="ctx-item-left">
          <Ungroup size={13} /> Ungroup
        </span>
      </button>
    </div>
  );
};
