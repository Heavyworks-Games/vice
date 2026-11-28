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

  // Inline edit state for existing profiles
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
      setStatusMsg('Profil oluşturuldu! "Giriş Yap / Aç" ile ikinci Claude hesabını bağlayabilirsin.');
    } finally {
      setBusy(false);
    }
  };

  const handleSync = async (id: string) => {
    setStatusMsg(null);
    const res = await onSyncProfile(id);
    if (res.synced.length > 0) {
      setStatusMsg(`Senkronize edildi: ${res.synced.join(', ')}`);
    } else if (res.errors.length > 0) {
      setStatusMsg(`Hata: ${res.errors.join(' | ')}`);
    } else {
      setStatusMsg('Paylaşılacak yeni skill/config bulunamadı (zaten güncel).');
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
    setStatusMsg('Profil güncellendi.');
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal-card" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <KeyRound size={16} color="var(--accent-claude)" />
            <h3>Claude Çoklu Hesap Yönetimi</h3>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button
              className="icon-btn"
              title="Hesap giriş durumlarını yenile"
              onClick={async () => {
                await onRefreshProfiles();
                setStatusMsg('Profil durumları yenilendi.');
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
              background: 'rgba(245, 158, 11, 0.08)',
              border: '1px solid rgba(245, 158, 11, 0.22)',
              padding: '9px 11px',
              borderRadius: 8,
            }}
          >
            Her profil kendi izole <code>CLAUDE_CONFIG_DIR</code> klasörünü kullanır. Böylece aynı
            pencerede yan yana farklı Claude hesaplarıyla paralel çalışabilir, geçmiş sohbetlerini
            hangi hesapla açtıysan o hesapla tek tıkla devam ettirebilirsin. <b>0 ekstra token.</b>
          </div>

          {statusMsg && (
            <div
              style={{
                fontSize: 12,
                padding: '8px 10px',
                borderRadius: 6,
                background: 'rgba(52, 211, 153, 0.12)',
                border: '1px solid rgba(52, 211, 153, 0.3)',
                color: '#a7f3d0',
              }}
            >
              {statusMsg}
            </div>
          )}

          {/* Existing Profiles */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {profiles.map((profile) => {
              const isActive = profile.id === activeProfileId;
              const isEditing = editingId === profile.id;

              return (
                <div
                  key={profile.id}
                  className="card-box"
                  style={{
                    borderColor: isActive ? 'rgba(99, 102, 241, 0.55)' : undefined,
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
                          <Check size={12} /> Kaydet
                        </button>
                        <button className="btn sm" onClick={() => setEditingId(null)}>
                          İptal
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
                                Aktif Seçili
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
                                  color: '#34d399',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 3,
                                }}
                              >
                                <CheckCircle2 size={11} />
                                {profile.accountHint || 'Bağlı'}
                              </span>
                            ) : (
                              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                                Giriş bekleniyor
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
                            title="Yeni Claude sekmeleri için bu hesabı seç"
                          >
                            <UserCheck size={12} /> Seç
                          </button>
                        )}
                        <button
                          className="btn sm primary"
                          onClick={() => {
                            onLaunchProfileLogin(profile);
                            onClose();
                          }}
                          title="Bu profille Claude terminali aç (giriş / /login yapmak için ideal)"
                        >
                          Giriş Yap / Aç
                        </button>
                        <button
                          className="icon-btn"
                          title="Profil adını / rengini düzenle"
                          onClick={() => startEdit(profile)}
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          className="icon-btn"
                          title="Config klasörünü Explorer'da aç"
                          onClick={() => window.termdesk.openInExplorer(profile.configDir)}
                        >
                          <FolderOpen size={13} />
                        </button>
                        {!profile.isDefault && (
                          <>
                            <button
                              className="icon-btn"
                              title="Default ~/.claude içindeki skills, agents, hooks ve CLAUDE.md dosyalarını paylaş"
                              onClick={() => handleSync(profile.id)}
                            >
                              <Link2 size={14} />
                            </button>
                            <button
                              className="icon-btn danger"
                              title="Profili listeden kaldır"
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

          {/* Add New Profile Form */}
          <form className="card-box" onSubmit={handleAdd}>
            <div style={{ fontWeight: 600, fontSize: 13 }}>Yeni Claude Hesap Profili Ekle</div>
            <div className="form-grid">
              <div className="field">
                <label>Profil Adı</label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="ör. İş Hesabı, Max #2, Kişisel"
                  required
                />
              </div>

              <div className="field">
                <label>Renk Etiketi</label>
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
              <label>Özel Config Klasörü (opsiyonel — boş bırakılırsa otomatik oluşturulur)</label>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type="text"
                  value={customDir}
                  onChange={(e) => setCustomDir(e.target.value)}
                  placeholder="Otomatik: ~/.vice/claude-profiles/<profil>"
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
                  <FolderOpen size={13} /> Seç
                </button>
              </div>
            </div>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={shareConfig}
                onChange={(e) => setShareConfig(e.target.checked)}
              />
              Default profildeki skills, hooks, agents ve CLAUDE.md ayarlarını paylaş (hesap oturumu
              ayrı kalır)
            </label>

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="submit" className="btn primary" disabled={busy || !name.trim()}>
                <Plus size={14} /> Profil Ekle
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
