import React, { useEffect, useRef, useState } from 'react';
import { hk } from '../shared/keys';
import { Pencil, Plus, X } from 'lucide-react';

/** MIME of a dragged dock tab (same as the tab strips). */
const TAB_MIME = 'application/x-termdesk-session';
const WS_MIME = 'application/x-vice-workspace';

export interface WorkspaceChip {
  id: string;
  name: string;
  tabCount: number;
  /** An agent in this workspace is waiting for input (shown on inactive workspaces). */
  attention: boolean;
}

interface WorkspaceBarProps {
  workspaces: WorkspaceChip[];
  activeId: string;
  onSwitch: (id: string) => void;
  onNew: () => void;
  onClose: (id: string) => void;
  onRename: (id: string, name: string) => void;
  onReorder: (id: string, toIndex: number) => void;
  /** A tab dragged from a group strip was dropped on a workspace. */
  onDropTab: (tabId: string, workspaceId: string) => void;
}

/**
 * Workspaces row above the panes: one chip per workspace (each holds its own split layout).
 * Click to switch, double-click to rename, drop a tab on a chip to move it there, drag chips to
 * reorder; × on hover, a middle click or the context menu closes one (its tabs move to its
 * neighbor, nothing is stopped).
 */
export const WorkspaceBar: React.FC<WorkspaceBarProps> = ({
  workspaces,
  activeId,
  onSwitch,
  onNew,
  onClose,
  onRename,
  onReorder,
  onDropTab,
}) => {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [dropOn, setDropOn] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const hoverTimer = useRef<number | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => {
      if (menuRef.current && menuRef.current.contains(e.target as Node)) return;
      setMenu(null);
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setMenu(null);
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', key);
    };
  }, [menu]);

  useEffect(() => () => {
    if (hoverTimer.current) window.clearTimeout(hoverTimer.current);
  }, []);

  const startRename = (id: string) => {
    const ws = workspaces.find((w) => w.id === id);
    if (!ws) return;
    setDraft(ws.name);
    setEditing(id);
  };
  const finishRename = (save: boolean) => {
    if (save && editing && draft.trim()) onRename(editing, draft);
    setEditing(null);
  };
  const clearHover = () => {
    if (hoverTimer.current) window.clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  };

  const menuWs = menu ? workspaces.find((w) => w.id === menu.id) : undefined;
  const menuIdx = menu ? workspaces.findIndex((w) => w.id === menu.id) : -1;
  const heir = menuIdx >= 0 ? workspaces[menuIdx > 0 ? menuIdx - 1 : 1] : undefined;

  return (
    <div className="ws-bar" role="tablist" aria-label="Workspaces">
      {workspaces.map((ws, index) => {
        const active = ws.id === activeId;
        const isDefault = index === 0; // never closed, never moved
        return (
          <div
            key={ws.id}
            role="tab"
            aria-selected={active}
            tabIndex={0}
            className={`ws-chip ${active ? 'active' : ''} ${dropOn === ws.id ? 'drop-on' : ''}`}
            title={`${ws.name} · ${ws.tabCount} tab${ws.tabCount === 1 ? '' : 's'}${
              active ? '' : hk(' (Ctrl+PageUp / PageDown)')
            }`}
            draggable={editing !== ws.id && !isDefault}
            onClick={() => onSwitch(ws.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSwitch(ws.id);
              } else if (e.key === 'F2') {
                e.preventDefault();
                startRename(ws.id);
              }
            }}
            onDoubleClick={() => startRename(ws.id)}
            onAuxClick={(e) => {
              if (e.button !== 1) return;
              e.preventDefault();
              if (!isDefault) onClose(ws.id);
            }}
            onMouseDown={(e) => {
              if (e.button === 1) e.preventDefault(); // no autoscroll on middle click
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ id: ws.id, x: e.clientX, y: e.clientY });
            }}
            onDragStart={(e) => {
              e.dataTransfer.setData(WS_MIME, ws.id);
              e.dataTransfer.effectAllowed = 'move';
            }}
            onDragOver={(e) => {
              const types = e.dataTransfer.types;
              if (!types.includes(TAB_MIME) && !types.includes(WS_MIME)) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if (dropOn !== ws.id) setDropOn(ws.id);
              // Hovering a tab over another workspace for a moment opens it (drop it into a pane there)
              if (types.includes(TAB_MIME) && !active && !hoverTimer.current) {
                hoverTimer.current = window.setTimeout(() => {
                  hoverTimer.current = null;
                  onSwitch(ws.id);
                }, 700);
              }
            }}
            onDragLeave={() => {
              clearHover();
              if (dropOn === ws.id) setDropOn(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              clearHover();
              setDropOn(null);
              const tabId = e.dataTransfer.getData(TAB_MIME);
              if (tabId) {
                onDropTab(tabId, ws.id);
                return;
              }
              const wsId = e.dataTransfer.getData(WS_MIME);
              if (wsId && wsId !== ws.id) onReorder(wsId, Math.max(1, index));
            }}
          >
            {ws.attention && !active && <span className="ws-attention" aria-label="An agent is waiting" />}
            {editing === ws.id ? (
              <input
                className="ws-rename"
                value={draft}
                autoFocus
                maxLength={40}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => setDraft(e.target.value)}
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                onBlur={() => finishRename(true)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') finishRename(true);
                  if (e.key === 'Escape') finishRename(false);
                }}
              />
            ) : (
              <span className="ws-name">{ws.name}</span>
            )}
            <span className="ws-end">
              <span className="ws-count">{ws.tabCount}</span>
              {editing !== ws.id && !isDefault && (
                <button
                  type="button"
                  className="ws-close"
                  tabIndex={-1}
                  draggable={false}
                  aria-label={`Close workspace ${ws.name}`}
                  title={
                    ws.tabCount > 0
                      ? `Close workspace — its ${ws.tabCount} tab${ws.tabCount === 1 ? '' : 's'} move to ${
                          workspaces[index > 0 ? index - 1 : 1]?.name ?? 'the next workspace'
                        } (middle click works too)`
                      : 'Close workspace (middle click works too)'
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    onClose(ws.id);
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  <X size={11} />
                </button>
              )}
            </span>
          </div>
        );
      })}
      <button className="icon-btn ws-add" title="New workspace" onClick={onNew}>
        <Plus size={13} />
      </button>

      {menu && menuWs && (
        <div
          ref={menuRef}
          className="term-context-menu"
          style={{ left: menu.x, top: menu.y, width: 236, position: 'fixed' }}
        >
          <button
            className="ctx-item"
            onClick={() => {
              setMenu(null);
              startRename(menuWs.id);
            }}
          >
            <span className="ctx-item-left">
              <Pencil size={13} /> Rename
            </span>
            <span className="ctx-kbd">F2</span>
          </button>
          {menuIdx > 0 && (
            <button
              className="ctx-item"
              onClick={() => {
                setMenu(null);
                onClose(menuWs.id);
              }}
            >
              <span className="ctx-item-left">
                <X size={13} /> Close workspace
              </span>
            </button>
          )}
          {menuIdx === 0 && <div className="ws-menu-note">The Default workspace is always here; it cannot be closed.</div>}
          {menuIdx > 0 && heir && menuWs.tabCount > 0 && (
            <div className="ws-menu-note">
              Its {menuWs.tabCount} tab{menuWs.tabCount === 1 ? '' : 's'} move to {heir.name}. Nothing is stopped.
            </div>
          )}
        </div>
      )}
    </div>
  );
};
