import React, { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  FolderOpen,
  KeyRound,
  Link2,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import type { ClaudeProfile } from '../shared/types';

const SWATCH_COLORS = [
  '#d49a6a',
  '#78aed3',
  '#b494cf',
  '#6db892',
  '#cf7f8f',
  '#d6a674',
  '#74b8b0',
  '#c795c2',
];

interface AccountsModalProps {
  profiles: ClaudeProfile[];
  activeProfileId: string;
  onClose: () => void;
  onSelectActive: (id: string) => void;
  onAddProfile: (input: {
    name: string;
    color: string;
    customDir?: string;
    shareConfigFromDefault: boolean;
  }) => Promise<void>;
  onUpdateProfile: (
    id: string,
    patch: Partial<Pick<ClaudeProfile, 'name' | 'color'>>
  ) => Promise<void>;
  onDeleteProfile: (id: string) => Promise<void>;
  onSyncProfile: (id: string) => Promise<{ ok: boolean; synced: string[]; errors: string[] }>;
  onRefreshProfiles: () => Promise<void>;
  onLaunchProfileLogin: (profile: ClaudeProfile) => void;
}

export const AccountsModal: React.FC<AccountsModalProps> = ({
  profiles,
  activeProfileId,
  onClose,
  onSelectActive,
  onAddProfile,
  onUpdateProfile,
  onDeleteProfile,
  onSyncProfile,
  onRefreshProfiles,
  onLaunchProfileLogin,
}) => {
  const [name, setName] = useState('');
  const [color, setColor] = useState(SWATCH_COLORS[profiles.length % SWATCH_COLORS.length]);
  const [customDir, setCustomDir] = useState('');
  const [shareConfig, setShareConfig] = useState(true);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editColor, setEditColor] = useState(SWATCH_COLORS[0]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      await onAddProfile({
        name: name.trim(),
        color,
        customDir: customDir.trim() || undefined,
        shareConfigFromDefault: shareConfig,
      });
      setName('');
      setCustomDir('');
      setColor(SWATCH_COLORS[(profiles.length + 1) % SWATCH_COLORS.length]);
      setStatusMsg('Profile created! Click "Login / Open" to sign into this Claude account.');
    } catch (err) {
      setStatusMsg(`Could not create profile: ${err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleSync = async (id: string) => {
    setStatusMsg(null);
    const res = await onSyncProfile(id);
    if (res.synced.length > 0) {
      setStatusMsg(`Synced: ${res.synced.join(', ')}`);
    } else if (res.errors.length > 0) {
      setStatusMsg(`Error: ${res.errors.join(' | ')}`);
    } else {
      setStatusMsg('Already up to date (no new shared config found).');
    }
  };

  const startEdit = (p: ClaudeProfile) => {
    setEditingId(p.id);
    setEditName(p.name);
    setEditColor(p.color);
  };

  const commitEdit = async () => {
    if (!editingId || !editName.trim()) {
      setEditingId(null);
      return;
    }
    await onUpdateProfile(editingId, { name: editName.trim(), color: editColor });
    setEditingId(null);
    setStatusMsg('Profile updated.');
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal-card" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <KeyRound size={16} color="var(--accent-claude)" />
            <h3>Claude Multi-Account Profiles</h3>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button
              className="icon-btn"
              title="Refresh login status"
              onClick={async () => {
                await onRefreshProfiles();
                setStatusMsg('Profile statuses refreshed.');
              }}
            >
              <RefreshCw size={14} />
            </button>
            <button className="icon-btn" onClick={onClose}>
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="modal-body">
          <div
            style={{
              fontSize: 12,
              color: 'var(--text-secondary)',
              lineHeight: 1.5,
              background: 'rgba(212, 154, 106, 0.08)',
              border: '1px solid rgba(212, 154, 106, 0.22)',
              padding: '9px 11px',
              borderRadius: 8,
            }}
          >
            Each profile uses an isolated <code>CLAUDE_CONFIG_DIR</code> so you can run multiple
            Claude accounts side-by-side and resume any past session under its owning account.{' '}
            <b>0 extra tokens.</b>
          </div>

          {statusMsg && (
            <div
              style={{
                fontSize: 12,
                padding: '8px 10px',
                borderRadius: 6,
                background: 'rgba(104, 179, 137, 0.12)',
                border: '1px solid rgba(104, 179, 137, 0.3)',
                color: '#a7dfc0',
              }}
            >
              {statusMsg}
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {profiles.map((profile) => {
              const isActive = profile.id === activeProfileId;
              const isEditing = editingId === profile.id;

              return (
                <div
                  key={profile.id}
                  className="card-box"
                  style={{
                    borderColor: isActive ? 'var(--accent-primary)' : undefined,
                  }}
                >
                  {isEditing ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <input
                          type="text"
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') commitEdit();
                            if (e.key === 'Escape') setEditingId(null);
                          }}
                          style={{
                            flex: 1,
                            background: 'var(--bg-elevated)',
                            border: '1px solid var(--accent-primary)',
                            borderRadius: 6,
                            padding: '5px 8px',
                            color: 'var(--text-primary)',
                            fontSize: 12.5,
                            outline: 'none',
                          }}
                          autoFocus
                        />
                        <button className="btn sm primary" onClick={commitEdit}>
                          <Check size={12} /> Save
                        </button>
                        <button className="btn sm" onClick={() => setEditingId(null)}>
                          Cancel
                        </button>
                      </div>
                      <div className="color-swatches">
                        {SWATCH_COLORS.map((c) => (
                          <button
                            type="button"
                            key={c}
                            className={`swatch ${editColor === c ? 'selected' : ''}`}
                            style={{ background: c }}
                            onClick={() => setEditColor(c)}
                          />
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                        <span
                          className="color-dot"
                          style={{ width: 11, height: 11, background: profile.color }}
                        />
                        <div style={{ minWidth: 0 }}>
                          <div
                            style={{
                              fontWeight: 600,
                              fontSize: 13,
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6,
                              flexWrap: 'wrap',
                            }}
                          >
                            {profile.name}
                            {isActive && (
                              <span className="mini-badge shell" style={{ fontSize: 10 }}>
                                Active
                              </span>
                            )}
                            {profile.planHint && (
                              <span className="mini-badge claude" style={{ fontSize: 10 }}>
                                {profile.planHint}
                              </span>
                            )}
                            {profile.hasCredentials ? (
                              <span
                                style={{
                                  fontSize: 11,
                                  color: 'var(--accent-shell)',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 3,
                                }}
                              >
                                <CheckCircle2 size={11} />
                                {profile.accountHint || 'Signed in'}
                              </span>
                            ) : (
                              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                                Login required
                              </span>
                            )}
                          </div>
                          <div
                            style={{
                              fontSize: 11,
                              color: 'var(--text-muted)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                            title={profile.configDir}
                          >
                            {profile.configDir}
                          </div>
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                        {!isActive && (
                          <button
                            className="btn sm"
                            onClick={() => onSelectActive(profile.id)}
                            title="Set as default account for new Claude tabs"
                          >
                            <UserCheck size={12} /> Select
                          </button>
                        )}
                        <button
                          className="btn sm primary"
                          onClick={() => {
                            onLaunchProfileLogin(profile);
                            onClose();
                          }}
                          title="Open a Claude terminal using this profile (ideal for /login)"
                        >
                          Login / Open
                        </button>
                        <button
                          className="icon-btn"
                          title="Rename or change color"
                          onClick={() => startEdit(profile)}
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          className="icon-btn"
                          title="Open config folder in Explorer"
                          onClick={() => window.termdesk.openInExplorer(profile.configDir)}
                        >
                          <FolderOpen size={13} />
                        </button>
                        {!profile.isDefault && (
                          <>
                            <button
                              className="icon-btn"
                              title="Sync skills, agents, hooks, and CLAUDE.md from default ~/.claude"
                              onClick={() => handleSync(profile.id)}
                            >
                              <Link2 size={14} />
                            </button>
                            <button
                              className="icon-btn danger"
                              title="Remove profile from list"
                              onClick={() => onDeleteProfile(profile.id)}
                            >
                              <Trash2 size={14} />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <form className="card-box" onSubmit={handleAdd}>
            <div style={{ fontWeight: 600, fontSize: 13 }}>Add Claude Account Profile</div>
            <div className="form-grid">
              <div className="field">
                <label>Profile Name</label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Work, Max #2, Personal"
                  required
                />
              </div>

              <div className="field">
                <label>Color Tag</label>
                <div className="color-swatches" style={{ paddingTop: 4 }}>
                  {SWATCH_COLORS.map((c) => (
                    <button
                      type="button"
                      key={c}
                      className={`swatch ${color === c ? 'selected' : ''}`}
                      style={{ background: c }}
                      onClick={() => setColor(c)}
                    />
                  ))}
                </div>
              </div>
            </div>

            <div className="field">
              <label>Custom Config Folder (optional — auto-created if empty)</label>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type="text"
                  value={customDir}
                  onChange={(e) => setCustomDir(e.target.value)}
                  placeholder="Auto: ~/.vice/claude-profiles/<profile>"
                  style={{ flex: 1 }}
                />
                <button
                  type="button"
                  className="btn sm"
                  onClick={async () => {
                    const picked = await window.termdesk.pickFolder();
                    if (picked) setCustomDir(picked);
                  }}
                >
                  <FolderOpen size={13} /> Browse
                </button>
              </div>
            </div>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={shareConfig}
                onChange={(e) => setShareConfig(e.target.checked)}
              />
              Share skills, hooks, agents, and CLAUDE.md from default profile (auth stays isolated)
            </label>

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="submit" className="btn primary" disabled={busy || !name.trim()}>
                <Plus size={14} /> Add Profile
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
