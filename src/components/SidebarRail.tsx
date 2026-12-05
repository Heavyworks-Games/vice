import React from 'react';
import { Blocks, PanelLeftOpen } from 'lucide-react';
import type { InstalledModule } from '../shared/types';
import { ModuleIcon } from './ModulePane';

interface SidebarRailProps {
  modules: InstalledModule[];
  onExpand: () => void;
  onOpenModule?: (moduleId: string) => void;
  onOpenModuleLibrary?: () => void;
}

/**
 * The collapsed sidebar: a thin rail with the expand button and one icon per module
 * (its name shows on hover). Opening a module here uses the sidebar's selected project.
 */
export const SidebarRail: React.FC<SidebarRailProps> = ({ modules, onExpand, onOpenModule, onOpenModuleLibrary }) => (
  <nav className="sb-rail" aria-label="Sidebar (collapsed)">
    <button className="sb-rail-btn" data-tip="Expand sidebar (Ctrl+\)" aria-label="Expand sidebar" onClick={onExpand}>
      <PanelLeftOpen size={16} />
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
            onClick={() => onOpenModule(m.id)}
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
