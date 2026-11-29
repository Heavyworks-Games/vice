import React, { useState } from 'react';
import { LayoutGrid, Play, Plus, Trash2 } from 'lucide-react';
import type { WorkspacePreset } from '../shared/types';
import { ToolLogo } from './ToolIcons';

interface PresetsPanelProps {
  presets: WorkspacePreset[];
  visiblePaneCount: number;
  selectedFolder: string | null;
  onSaveCurrentAsPreset: (name: string) => void;
  onLaunchPreset: (preset: WorkspacePreset) => void;
  onDeletePreset: (id: string) => void;
}

export const PresetsPanel: React.FC<PresetsPanelProps> = ({
  presets,
  visiblePaneCount,
  selectedFolder,
  onSaveCurrentAsPreset,
  onLaunchPreset,
  onDeletePreset,
}) => {
  const [name, setName] = useState('');

  const builtInPresets: WorkspacePreset[] = [
    {
      id: 'builtin-dual',
      name: 'Claude + AGY Side-by-Side',
      layout: 'split-h',
      panes: [
        { tool: 'claude', cwd: selectedFolder || '' },
        { tool: 'agy', cwd: selectedFolder || '' },
      ],
    },
    {
      id: 'builtin-trio',
      name: 'Claude + AGY + Shell Trio',
      layout: 'grid',
      panes: [
        { tool: 'claude', cwd: selectedFolder || '' },
        { tool: 'agy', cwd: selectedFolder || '' },
        { tool: 'shell', cwd: selectedFolder || '' },
      ],
    },
  ];

  const handleSave = () => {
    const clean = name.trim();
    if (!clean) return;
    onSaveCurrentAsPreset(clean);
    setName('');
  };

  return (
    <div className="sidebar-panel-body">
      <div className="sidebar-section-bar">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
          <LayoutGrid size={13} color="var(--accent-primary)" /> Workspace Presets
        </span>
      </div>

      <div className="scroll-list gitpanel-scroll">
        <div className="gitpanel-section">
          <div className="gitpanel-label">Save Current Open Layout ({visiblePaneCount} panes)</div>
          <div className="worktree-create-box">
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                style={{ flex: 1 }}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Preset name (e.g. Unity Dev)..."
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSave();
                }}
              />
              <button
                className="btn sm primary"
                disabled={!name.trim() || visiblePaneCount === 0}
                onClick={handleSave}
              >
                <Plus size={12} /> Save
              </button>
            </div>
          </div>
        </div>

        <div className="gitpanel-section">
          <div className="gitpanel-label">Quick Presets</div>
          {builtInPresets.map((p) => (
            <div key={p.id} className="preset-row" onClick={() => onLaunchPreset(p)}>
              <div className="preset-info">
                <div className="preset-name">{p.name}</div>
                <div className="preset-panes">
                  {p.panes.map((pn, i) => (
                    <span key={i} className="preset-tool-chip">
                      <ToolLogo tool={pn.tool} size={11} /> {pn.tool}
                    </span>
                  ))}
                </div>
              </div>
              <Play size={13} color="var(--accent-primary)" />
            </div>
          ))}
        </div>

        {presets.length > 0 && (
          <div className="gitpanel-section">
            <div className="gitpanel-label">Saved Presets ({presets.length})</div>
            {presets.map((p) => (
              <div key={p.id} className="preset-row" onClick={() => onLaunchPreset(p)}>
                <div className="preset-info">
                  <div className="preset-name">{p.name}</div>
                  <div className="preset-panes">
                    {p.panes.map((pn, i) => (
                      <span key={i} className="preset-tool-chip">
                        <ToolLogo tool={pn.tool} size={11} /> {pn.tool}
                      </span>
                    ))}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <Play size={13} color="var(--accent-primary)" />
                  <button
                    className="mini-action-btn"
                    title="Delete preset"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeletePreset(p.id);
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
