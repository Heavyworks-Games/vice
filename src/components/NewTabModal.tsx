import React, { useEffect, useState } from 'react';
import { Columns2, FolderOpen, Plus, Sparkles, Terminal, X, Zap } from 'lucide-react';
import type { ClaudeProfile, ToolKind, WorkspaceFolder } from '../shared/types';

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
            <h3>Yeni Terminal Sekmesi Aç</h3>
          </div>
          <button className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body" style={{ gap: 14 }}>
          {/* Folder selector */}
          <div className="field">
            <label>Çalışma Klasörü</label>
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
                  <option value="">Varsayılan Kullanıcı Klasörü</option>
                )}
              </select>
              <button
                type="button"
                className="btn sm"
                onClick={handlePickCustomFolder}
                title="Bilgisayardan başka bir klasör seç"
              >
                <FolderOpen size={13} /> Gözat
              </button>
            </div>
          </div>

          {/* Claude profile picker (shown when 2+ profiles exist) */}
          {profiles.length > 1 && (
            <div className="field">
              <label>Claude Hesabı</label>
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
                <Sparkles size={18} />
              </div>
              <div className="newtab-card-body">
                <div className="newtab-card-title">Claude Code</div>
                <div className="newtab-card-sub">
                  Hesap: {activeProf?.name || 'Default'} · Native CLI
                </div>
              </div>
            </button>

            <button
              type="button"
              className="newtab-card agy"
              onClick={() => launch('agy')}
            >
              <div className="newtab-card-icon agy">
                <Terminal size={18} />
              </div>
              <div className="newtab-card-body">
                <div className="newtab-card-title">AGY (Antigravity)</div>
                <div className="newtab-card-sub">Antigravity native CLI oturumu</div>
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
                <div className="newtab-card-title">Claude + AGY Yan Yana</div>
                <div className="newtab-card-sub">Tek tıkla 2 sütunlu split görünüm</div>
              </div>
            </button>

            <button
              type="button"
              className="newtab-card shell"
              onClick={() => launch('shell')}
            >
              <div className="newtab-card-icon shell">
                <Terminal size={18} />
              </div>
              <div className="newtab-card-body">
                <div className="newtab-card-title">PowerShell / Shell</div>
                <div className="newtab-card-sub">Düz terminal (git, npm, build)</div>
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
            <span>Mevcut panelin yanında yeni bölmede (Split) aç</span>
          </label>
        </div>
      </div>
    </div>
  );
};
