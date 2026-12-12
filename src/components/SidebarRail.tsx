import React from 'react';
import { Blocks, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import type { InstalledModule } from '../shared/types';
import { ModuleIcon } from './ModulePane';

interface SidebarRailProps {
  modules: InstalledModule[];
  /** Whether the chat panel next to the rail is open. */
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  /** `newTab`: Ctrl / middle click asks for another tab even when the module already has one. */
  onOpenModule?: (moduleId: string, opts?: { newTab?: boolean }) => void;
  onOpenModuleLibrary?: () => void;
}

/**
 * The module rail, always at the far left: the chat panel toggle and one icon per module (its
 * name shows on hover). Collapsing the sidebar hides only the chat panel; the rail stays.
 * Opening a module here uses the sidebar's selected project.
 */
export const SidebarRail: React.FC<SidebarRailProps> = ({ modules, sidebarOpen, onToggleSidebar, onOpenModule, onOpenModuleLibrary }) => (
  <nav className="sb-rail" aria-label="Modules">
    <button
      className={`sb-rail-btn ${sidebarOpen ? 'on' : ''}`}
      data-tip={sidebarOpen ? 'Hide chats (Ctrl+\\)' : 'Show chats (Ctrl+\\)'}
      aria-label={sidebarOpen ? 'Hide the chat panel' : 'Show the chat panel'}
      aria-expanded={sidebarOpen}
      onClick={onToggleSidebar}
    >
      {sidebarOpen ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
    </button>
    {onOpenModule && modules.length > 0 && <div className="sb-rail-sep" />}
    {onOpenModule &&
      modules.map((m) => {
        const name = m.manifest.ui?.title || m.manifest.name;
        return (
          <button
            key={m.id}
            className={`sb-rail-btn module ${m.state === 'crashed' ? 'crashed' : ''}`}
            data-tip={m.state === 'crashed' ? `${name} (crashed)` : name}
            aria-label={`Open ${name}`}
            onClick={(e) => onOpenModule(m.id, e.ctrlKey || e.metaKey ? { newTab: true } : undefined)}
            onMouseDown={(e) => {
              if (e.button === 1) e.preventDefault(); // no autoscroll on middle click
            }}
            onAuxClick={(e) => {
              if (e.button === 1) onOpenModule(m.id, { newTab: true });
            }}
          >
            <ModuleIcon id={m.id} iconUrl={m.iconUrl} size={26} />
          </button>
        );
      })}
    <div className="sb-rail-fill" />
    {onOpenModuleLibrary && (
      <button className="sb-rail-btn" data-tip="Browse modules" aria-label="Browse modules" onClick={onOpenModuleLibrary}>
        <Blocks size={15} />
      </button>
    )}
  </nav>
);
