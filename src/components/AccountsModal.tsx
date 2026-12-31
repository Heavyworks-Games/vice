import React, { useEffect, useState } from 'react';
import { fileManagerName } from '../shared/hostUi';
import {
  Check,
  CheckCircle2,
  FolderOpen,
  Info,
  KeyRound,
  Link2,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import type { ClaudeProfile, ClaudeProfilePatch } from '../shared/types';
import './settings.css';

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
    apiKey?: string;
  }) => Promise<void>;
  onUpdateProfile: (id: string, patch: ClaudeProfilePatch) => Promise<void>;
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
  const [apiKey, setApiKey] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editColor, setEditColor] = useState(SWATCH_COLORS[0]);
  /** New key typed while editing; '' = keep the current one. */
  const [editApiKey, setEditApiKey] = useState('');

  const errText = (err: unknown) =>
    err instanceof Error
      ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
      : String(err);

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
        apiKey: apiKey.trim() || undefined,
      });
      const usedKey = Boolean(apiKey.trim());
      setName('');
      setCustomDir('');
      setApiKey('');
      setColor(SWATCH_COLORS[(profiles.length + 1) % SWATCH_COLORS.length]);
      setStatusMsg(
        usedKey
          ? 'Profile created! Click "Open" and answer "Yes" when Claude asks to use the API key.'
          : 'Profile created! Click "Login / Open" to sign into this Claude account.'
      );
    } catch (err) {
      setStatusMsg(`Could not create profile: ${errText(err)}`);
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
    setEditApiKey('');
  };

  const commitEdit = async () => {
    if (!editingId || !editName.trim()) {
      setEditingId(null);
      return;
    }
    const patch: ClaudeProfilePatch = { name: editName.trim(), color: editColor };
    if (editApiKey.trim()) patch.apiKey = editApiKey.trim();
    try {
      await onUpdateProfile(editingId, patch);
      setEditingId(null);
      setEditApiKey('');
      setStatusMsg('Profile updated.');
    } catch (err) {
      setStatusMsg(`Could not update profile: ${errText(err)}`);
    }
  };

  const removeApiKey = async (id: string) => {
    try {
      await onUpdateProfile(id, { apiKey: '' });
      setEditApiKey('');
      setStatusMsg('API key removed. New tabs of this profile use its normal login.');
    } catch (err) {
      setStatusMsg(`Could not remove the API key: ${errText(err)}`);
    }
  };

  const toggleAgentSdk = async (profile: ClaudeProfile, on: boolean) => {
    try {
      await onUpdateProfile(profile.id, { useAgentSdk: on });
      setStatusMsg(
        on
          ? `New Claude tabs of ${profile.name} run Vice Agent on the Agent SDK.`
          : `New Claude tabs of ${profile.name} run the claude CLI again.`
      );
    } catch (err) {
      setStatusMsg(`Could not change the Agent SDK setting: ${errText(err)}`);
    }
  };

  const statusIsError = Boolean(statusMsg && /^(could not|error)/i.test(statusMsg));

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal-card acct-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="sx-header-title">
            <span className="sx-header-icon claude">
              <KeyRound size={14} />
            </span>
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
            <button className="icon-btn" onClick={onClose} aria-label="Close">
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="modal-body">
          <div className="sx-callout claude">
            <Info size={14} />
            <div>
              Each profile uses an isolated <code>CLAUDE_CONFIG_DIR</code> so you can run multiple
              Claude accounts side-by-side and resume any past session under its owning account.{' '}
              <b>0 extra tokens.</b>
            </div>
          </div>

          {statusMsg && (
            <div className={`sx-callout ${statusIsError ? 'err' : 'ok'}`} role="status">
              {statusMsg}
            </div>
          )}

          <div className="acct-section-head">
            <h4>Profiles</h4>
            <span>{profiles.length} configured</span>
          </div>

          <div className="sx-card acct-list">
            {profiles.map((profile) => {
              const isActive = profile.id === activeProfileId;
              const isEditing = editingId === profile.id;

              return (
                <div
                  key={profile.id}
                  className={`acct-row ${isActive ? 'active' : ''} ${isEditing ? 'editing' : ''}`}
                >
                  {isEditing ? (
                    <>
                      <div className="acct-edit-line">
                        <input
                          type="text"
                          className="sx-input grow"
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') commitEdit();
                            if (e.key === 'Escape') setEditingId(null);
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
                            aria-label={`Color ${c}`}
                            onClick={() => setEditColor(c)}
                          />
                        ))}
                      </div>
                      <div className="acct-edit-line">
                        <input
                          type="password"
                          className="sx-input mono grow"
                          value={editApiKey}
                          onChange={(e) => setEditApiKey(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') commitEdit();
                            if (e.key === 'Escape') setEditingId(null);
                          }}
                          placeholder={
                            profile.hasApiKey
                              ? 'API key saved. Paste a new one to replace it'
                              : 'API key (optional): sk-ant-…'
                          }
                          autoComplete="off"
                          spellCheck={false}
                          aria-label="API key"
                        />
                        {profile.hasApiKey && (
                          <button className="btn sm" onClick={() => removeApiKey(profile.id)}>
                            Remove key
                          </button>
                        )}
                      </div>
                      {profile.hasApiKey && (
                        <label
                          className="sx-row"
                          htmlFor={`acct-sdk-${profile.id}`}
                          style={{ cursor: 'pointer' }}
                        >
                          <div className="sx-row-text">
                            <div className="sx-row-copy">
                              <div className="sx-row-label">Run through Agent SDK</div>
                              <div className="sx-row-help">
                                Claude tabs open Vice Agent, a Claude Code–style terminal on the Claude
                                Agent SDK. Usage bills as Agent SDK usage, which promotional API credits
                                can cover; the claude CLI with an API key does not qualify for them.
                              </div>
                            </div>
                          </div>
                          <div className="sx-row-control">
                            <input
                              id={`acct-sdk-${profile.id}`}
                              type="checkbox"
                              role="switch"
                              aria-checked={Boolean(profile.useAgentSdk)}
                              className="sx-switch"
                              checked={Boolean(profile.useAgentSdk)}
                              onChange={(e) => toggleAgentSdk(profile, e.target.checked)}
                            />
                          </div>
                        </label>
                      )}
                    </>
                  ) : (
                    <>
                      <div className="acct-ident">
                        <span
                          className="acct-avatar"
                          style={{
                            color: profile.color,
                            background: `color-mix(in srgb, ${profile.color} 16%, transparent)`,
                            boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${profile.color} 34%, transparent)`,
                          }}
                        >
                          {(profile.name.trim()[0] || '?').toUpperCase()}
                        </span>
                        <div style={{ minWidth: 0 }}>
                          <div className="acct-name">
                            {profile.name}
                            {isActive && <span className="mini-badge shell">Active</span>}
                            {profile.planHint && (
                              <span className="mini-badge claude">{profile.planHint}</span>
                            )}
                            {profile.hasApiKey && profile.useAgentSdk && (
                              <span
                                className="mini-badge claude"
                                title="Claude tabs run Vice Agent on the Claude Agent SDK"
                              >
                                Agent SDK
                              </span>
                            )}
                            {profile.hasCredentials ? (
                              <span className="acct-signed">
                                <CheckCircle2 size={11} />
                                {profile.accountHint || 'Signed in'}
                              </span>
                            ) : (
                              <span className="acct-signed off">Login required</span>
                            )}
                          </div>
                          <div className="acct-dir" title={profile.configDir}>
                            {profile.configDir}
                          </div>
                        </div>
                      </div>

                      <div className="acct-actions">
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
                          title={
                            profile.hasApiKey && profile.useAgentSdk
                              ? 'Open Vice Agent on this profile (Agent SDK, bills API credits)'
                              : profile.hasApiKey
                              ? 'Open a Claude terminal on this profile (bills API credits)'
                              : 'Open a Claude terminal using this profile (ideal for /login)'
                          }
                        >
                          {profile.hasApiKey ? 'Open' : 'Login / Open'}
                        </button>
                        <button
                          className="icon-btn"
                          title="Rename, change color or set an API key"
                          onClick={() => startEdit(profile)}
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          className="icon-btn"
                          title={`Open config folder in ${fileManagerName()}`}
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
                    </>
                  )}
                </div>
              );
            })}
          </div>

          <div className="acct-section-head">
            <h4>Add account profile</h4>
          </div>

          <form className="sx-card" onSubmit={handleAdd}>
            <div className="sx-row">
              <div className="sx-row-text">
                <div className="sx-row-copy">
                  <label className="sx-row-label" htmlFor="acct-new-name">
                    Profile name
                  </label>
                  <div className="sx-row-help">Shown on tabs and in the account picker.</div>
                </div>
              </div>
              <div className="sx-row-control">
                <input
                  id="acct-new-name"
                  type="text"
                  className="sx-input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Work, Max #2, Personal"
                  required
                />
              </div>
            </div>

            <div className="sx-row">
              <div className="sx-row-text">
                <div className="sx-row-copy">
                  <div className="sx-row-label">Color tag</div>
                  <div className="sx-row-help">Helps tell accounts apart at a glance.</div>
                </div>
              </div>
              <div className="sx-row-control">
                <div className="color-swatches">
                  {SWATCH_COLORS.map((c) => (
                    <button
                      type="button"
                      key={c}
                      className={`swatch ${color === c ? 'selected' : ''}`}
                      style={{ background: c }}
                      aria-label={`Color ${c}`}
                      onClick={() => setColor(c)}
                    />
                  ))}
                </div>
              </div>
            </div>

            <div className="sx-row stacked">
              <div className="sx-row-text">
                <div className="sx-row-copy">
                  <label className="sx-row-label" htmlFor="acct-new-dir">
                    Custom config folder
                  </label>
                  <div className="sx-row-help">Optional — auto-created if empty.</div>
                </div>
              </div>
              <div className="sx-row-control">
                <div className="sx-inline-group">
                  <input
                    id="acct-new-dir"
                    type="text"
                    className="sx-input mono grow"
                    value={customDir}
                    onChange={(e) => setCustomDir(e.target.value)}
                    placeholder="Auto: ~/.vice/claude-profiles/<profile>"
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
            </div>

            <div className="sx-row stacked">
              <div className="sx-row-text">
                <div className="sx-row-copy">
                  <label className="sx-row-label" htmlFor="acct-new-apikey">
                    API key
                  </label>
                  <div className="sx-row-help">
                    Optional. With a key, this profile's Claude tabs bill your Console API credits
                    instead of a subscription login. Stored encrypted on this PC.
                  </div>
                </div>
              </div>
              <div className="sx-row-control">
                <input
                  id="acct-new-apikey"
                  type="password"
                  className="sx-input mono grow"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="sk-ant-… (leave empty to sign in with /login)"
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
            </div>

            <label className="sx-row" htmlFor="acct-share-config" style={{ cursor: 'pointer' }}>
              <div className="sx-row-text">
                <div className="sx-row-copy">
                  <div className="sx-row-label">Share config from default profile</div>
                  <div className="sx-row-help">
                    Skills, hooks, agents and CLAUDE.md are shared; auth stays isolated.
                  </div>
                </div>
              </div>
              <div className="sx-row-control">
                <input
                  id="acct-share-config"
                  type="checkbox"
                  role="switch"
                  aria-checked={shareConfig}
                  className="sx-switch"
                  checked={shareConfig}
                  onChange={(e) => setShareConfig(e.target.checked)}
                />
              </div>
            </label>

            <div className="acct-form-foot">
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
