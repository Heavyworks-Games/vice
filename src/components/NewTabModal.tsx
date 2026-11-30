import React, { useEffect, useState } from 'react';
import { Columns2, FolderOpen, Plus, X, Zap } from 'lucide-react';
import type { ClaudeProfile, ToolKind, WorkspaceFolder } from '../shared/types';
import { AgyIcon, ClaudeIcon, CodexIcon, ShellIcon } from './ToolIcons';

interface NewTabModalProps {
  folders: WorkspaceFolder[];
  defaultFolder: string | null;
  profiles: ClaudeProfile[];
  activeProfileId: string;
  onClose: () => void;
  onLaunchTool: (opts: {
    tool: ToolKind;
    cwd: string;
    profileId?: string;
    inNewPane?: boolean;
  }) => void;
  onLaunchDual: (cwd: string) => void;
}

export const NewTabModal: React.FC<NewTabModalProps> = ({
  folders,
  defaultFolder,
  profiles,
  activeProfileId,
  onClose,
  onLaunchTool,
  onLaunchDual,
}) => {
  const [selectedCwd, setSelectedCwd] = useState<string>(
    defaultFolder || folders[0]?.path || ''
  );
  const [selectedProfileId, setSelectedProfileId] = useState<string>(activeProfileId);
  const [openInSplit, setOpenInSplit] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handlePickCustomFolder = async () => {
    const picked = await window.termdesk.pickFolder();
    if (picked) setSelectedCwd(picked);
  };

  const launch = (tool: ToolKind) => {
    onLaunchTool({
      tool,
      cwd: selectedCwd,
      profileId: tool === 'claude' ? selectedProfileId : undefined,
      inNewPane: openInSplit,
    });
    onClose();
  };

  const launchDual = () => {
    onLaunchDual(selectedCwd);
    onClose();
  };

  const activeProf = profiles.find((p) => p.id === selectedProfileId) || profiles[0];

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="modal-card"
        style={{ maxWidth: 520 }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Plus size={16} color="var(--accent-primary)" />
            <h3>New Terminal Tab</h3>
          </div>
          <button className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body" style={{ gap: 14 }}>
          {/* Folder selector */}
          <div className="field">
            <label>Working Folder</label>
            <div style={{ display: 'flex', gap: 6 }}>
              <select
                value={selectedCwd}
                onChange={(e) => setSelectedCwd(e.target.value)}
                style={{ flex: 1 }}
              >
                {selectedCwd &&
                  !folders.some((f) => f.path.toLowerCase() === selectedCwd.toLowerCase()) && (
                    <option value={selectedCwd}>{selectedCwd}</option>
                  )}
                {folders.map((f) => (
                  <option key={f.path} value={f.path}>
                    {f.name} — {f.path}
                  </option>
                ))}
                {folders.length === 0 && !selectedCwd && (
                  <option value="">Default Home Directory</option>
                )}
              </select>
              <button
                type="button"
                className="btn sm"
                onClick={handlePickCustomFolder}
                title="Browse for another folder"
              >
                <FolderOpen size={13} /> Browse
              </button>
            </div>
          </div>

          {/* Claude profile picker */}
          {profiles.length > 1 && (
            <div className="field">
              <label>Claude Account</label>
              <div className="newtab-profile-chips">
                {profiles.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`font-chip ${p.id === selectedProfileId ? 'selected' : ''}`}
                    onClick={() => setSelectedProfileId(p.id)}
                  >
                    <span className="color-dot" style={{ background: p.color }} />
                    <span>{p.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Tool cards */}
          <div className="newtab-tool-grid">
            <button
              type="button"
              className="newtab-card claude"
              onClick={() => launch('claude')}
            >
              <div className="newtab-card-icon claude">
                <ClaudeIcon size={18} />
              </div>
              <div className="newtab-card-body">
                <div className="newtab-card-title">Claude Code</div>
                <div className="newtab-card-sub">
                  Account: {activeProf?.name || 'Default'} · Native CLI
                </div>
              </div>
            </button>

            <button
              type="button"
              className="newtab-card agy"
              onClick={() => launch('agy')}
            >
              <div className="newtab-card-icon agy">
                <AgyIcon size={18} />
              </div>
              <div className="newtab-card-body">
                <div className="newtab-card-title">AGY (Antigravity)</div>
                <div className="newtab-card-sub">Native Antigravity CLI session</div>
              </div>
            </button>

            <button
              type="button"
              className="newtab-card codex"
              onClick={() => launch('codex')}
            >
              <div className="newtab-card-icon codex">
                <CodexIcon size={18} className="tool-svg-codex" />
              </div>
              <div className="newtab-card-body">
                <div className="newtab-card-title">Codex CLI</div>
                <div className="newtab-card-sub">OpenAI Codex native CLI session</div>
              </div>
            </button>

            <button
              type="button"
              className="newtab-card dual"
              onClick={launchDual}
            >
              <div className="newtab-card-icon dual">
                <Zap size={18} />
              </div>
              <div className="newtab-card-body">
                <div className="newtab-card-title">Claude + AGY Side-by-Side</div>
                <div className="newtab-card-sub">Instant 2-column split layout</div>
              </div>
            </button>

            <button
              type="button"
              className="newtab-card shell"
              style={{ gridColumn: '1 / -1' }}
              onClick={() => launch('shell')}
            >
              <div className="newtab-card-icon shell">
                <ShellIcon size={18} />
              </div>
              <div className="newtab-card-body">
                <div className="newtab-card-title">PowerShell / Shell</div>
                <div className="newtab-card-sub">Plain terminal (git, npm, build)</div>
              </div>
            </button>
          </div>

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={openInSplit}
              onChange={(e) => setOpenInSplit(e.target.checked)}
            />
            <Columns2 size={13} color="var(--text-muted)" />
            <span>Open in a new split pane alongside the active panel</span>
          </label>
        </div>
      </div>
    </div>
  );
};
