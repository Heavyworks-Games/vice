import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BellRing,
  Folder,
  History,
  KeyRound,
  Maximize2,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Settings,
  Terminal,
  Zap,
} from 'lucide-react';
import type {
  ClaudeProfile,
  HistoryItem,
  TerminalSession,
  WorkspaceFolder,
} from '../shared/types';

interface PaletteAction {
  id: string;
  group: string;
  label: string;
  sublabel?: string;
  icon: React.ReactNode;
  run: () => void;
}

interface CommandPaletteProps {
  folders: WorkspaceFolder[];
  selectedFolder: string | null;
  sessions: TerminalSession[];
  historyItems: HistoryItem[];
  profiles: ClaudeProfile[];
  onClose: () => void;
  onSelectFolder: (folderPath: string) => void;
  onFocusSession: (sessionId: string) => void;
  onResumeHistory: (item: HistoryItem) => void;
  onSelectProfile: (profileId: string) => void;
  onLaunchNew: (tool: 'claude' | 'agy' | 'shell', cwd: string, profileId?: string) => void;
  onLaunchDual: (cwd: string) => void;
  onOpenNewTab: () => void;
  onToggleBroadcast: () => void;
  onToggleZoom: () => void;
  onOpenAccounts: () => void;
  onOpenSettings: () => void;
  onRefreshHistory: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  folders,
  selectedFolder,
  sessions,
  historyItems,
  profiles,
  onClose,
  onSelectFolder,
  onFocusSession,
  onResumeHistory,
  onSelectProfile,
  onLaunchNew,
  onLaunchDual,
  onOpenNewTab,
  onToggleBroadcast,
  onToggleZoom,
  onOpenAccounts,
  onOpenSettings,
  onRefreshHistory,
}) => {
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const actions = useMemo<PaletteAction[]>(() => {
    const list: PaletteAction[] = [];

    // Waiting sessions at the very top for instant jump
    const waiting = sessions.filter((s) => s.status === 'waiting');
    for (const w of waiting) {
      list.push({
        id: `wait-${w.id}`,
        group: 'Onay Bekleyen',
        label: `Onay Bekliyor: ${w.title}`,
        sublabel: `${w.tool.toUpperCase()} · ${w.cwd}`,
        icon: <BellRing size={14} color="#f59e0b" />,
        run: () => onFocusSession(w.id),
      });
    }

    if (selectedFolder) {
      list.push(
        {
          id: 'new-claude',
          group: 'Hızlı Başlat',
          label: 'Yeni Claude Code Oturumu Aç',
          sublabel: selectedFolder,
          icon: <Terminal size={14} color="var(--accent-claude)" />,
          run: () => onLaunchNew('claude', selectedFolder),
        },
        {
          id: 'new-agy',
          group: 'Hızlı Başlat',
          label: 'Yeni AGY Oturumu Aç',
          sublabel: selectedFolder,
          icon: <Terminal size={14} color="var(--accent-agy)" />,
          run: () => onLaunchNew('agy', selectedFolder),
        },
        {
          id: 'new-dual',
          group: 'Hızlı Başlat',
          label: 'Claude + AGY Yan Yana Aç',
          sublabel: selectedFolder,
          icon: <Zap size={14} color="#c084fc" />,
          run: () => onLaunchDual(selectedFolder),
        },
        {
          id: 'new-shell',
          group: 'Hızlı Başlat',
          label: 'Yeni PowerShell Terminali Aç',
          sublabel: selectedFolder,
          icon: <Terminal size={14} color="var(--accent-shell)" />,
          run: () => onLaunchNew('shell', selectedFolder),
        }
      );

      // Direct launch per Claude profile when multiple exist
      if (profiles.length > 1) {
        for (const p of profiles) {
          list.push({
            id: `launch-prof-${p.id}`,
            group: 'Hesapla Başlat',
            label: `Claude Başlat (${p.name})`,
            sublabel: selectedFolder,
            icon: <span className="color-dot" style={{ background: p.color }} />,
            run: () => onLaunchNew('claude', selectedFolder, p.id),
          });
        }
      }
    }

    // Productivity tools
    list.push(
      {
        id: 'open-new-tab',
        group: 'Araçlar',
        label: 'Yeni Sekme Seçim Penceresini Aç',
        sublabel: 'Ctrl+T',
        icon: <Plus size={14} color="var(--accent-primary)" />,
        run: onOpenNewTab,
      },
      {
        id: 'toggle-broadcast',
        group: 'Araçlar',
        label: 'Çoklu Prompt Yayın Çubuğunu Aç / Kapat (Broadcast)',
        sublabel: 'Ctrl+Shift+B — Tüm görünür panellere tek seferde prompt/komut gönder',
        icon: <Radio size={14} color="var(--accent-primary)" />,
        run: onToggleBroadcast,
      },
      {
        id: 'toggle-zoom',
        group: 'Araçlar',
        label: 'Aktif Paneli Büyüt / Eski Haline Getir (Zoom)',
        sublabel: 'Ctrl+Shift+Z',
        icon: <Maximize2 size={14} color="var(--text-secondary)" />,
        run: onToggleZoom,
      },
      {
        id: 'refresh-history',
        group: 'Araçlar',
        label: 'Sohbet Geçmişini Yeniden Tara',
        icon: <RefreshCw size={14} color="var(--text-secondary)" />,
        run: onRefreshHistory,
      },
      {
        id: 'open-accounts',
        group: 'Araçlar',
        label: 'Claude Çoklu Hesap Yönetimi',
        icon: <KeyRound size={14} color="var(--accent-claude)" />,
        run: onOpenAccounts,
      },
      {
        id: 'open-settings',
        group: 'Araçlar',
        label: 'Ayarlar & Temalar',
        icon: <Settings size={14} color="var(--accent-agy)" />,
        run: onOpenSettings,
      }
    );

    // Open sessions
    for (const s of sessions) {
      list.push({
        id: `sess-${s.id}`,
        group: 'Açık Oturumlar',
        label: s.title,
        sublabel: `${s.tool.toUpperCase()} · ${s.cwd}`,
        icon: <span className={`status-dot ${s.status}`} />,
        run: () => onFocusSession(s.id),
      });
    }

    // Profiles
    for (const p of profiles) {
      list.push({
        id: `prof-${p.id}`,
        group: 'Claude Hesapları',
        label: `Aktif Hesap Yap: ${p.name}`,
        sublabel: p.accountHint || p.configDir,
        icon: <KeyRound size={14} color={p.color} />,
        run: () => onSelectProfile(p.id),
      });
    }

    // Folders
    for (const f of folders) {
      list.push({
        id: `folder-${f.path}`,
        group: 'Klasörler',
        label: f.name,
        sublabel: f.path,
        icon: <Folder size={14} color="var(--accent-primary)" />,
        run: () => onSelectFolder(f.path),
      });
    }

    // Recent History (top 60)
    for (const h of historyItems.slice(0, 60)) {
      list.push({
        id: `hist-${h.tool}-${h.id}`,
        group: 'Geçmiş Sohbetler',
        label: h.title,
        sublabel: `${h.tool.toUpperCase()}${h.profileName ? ` (${h.profileName})` : ''} · ${h.cwd}`,
        icon: (
          <History
            size={14}
            color={h.tool === 'claude' ? 'var(--accent-claude)' : 'var(--accent-agy)'}
          />
        ),
        run: () => onResumeHistory(h),
      });
    }

    return list;
  }, [
    selectedFolder,
    sessions,
    profiles,
    folders,
    historyItems,
    onLaunchNew,
    onLaunchDual,
    onFocusSession,
    onSelectProfile,
    onSelectFolder,
    onResumeHistory,
    onOpenNewTab,
    onToggleBroadcast,
    onToggleZoom,
    onOpenAccounts,
    onOpenSettings,
    onRefreshHistory,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions.slice(0, 35);
    return actions
      .filter(
        (a) =>
          a.label.toLowerCase().includes(q) ||
          (a.sublabel || '').toLowerCase().includes(q) ||
          a.group.toLowerCase().includes(q)
      )
      .slice(0, 40);
  }, [actions, query]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  const execute = (action?: PaletteAction) => {
    if (!action) return;
    action.run();
    onClose();
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="palette-card" onMouseDown={(e) => e.stopPropagation()}>
        <div className="palette-input-row">
          <Search size={16} color="var(--text-muted)" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Klasör, geçmiş sohbet, hesap veya komut ara..."
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIdx((i) => Math.min(filtered.length - 1, i + 1));
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIdx((i) => Math.max(0, i - 1));
              }
              if (e.key === 'Enter') {
                e.preventDefault();
                execute(filtered[selectedIdx]);
              }
            }}
          />
          <span className="kbd">ESC</span>
        </div>

        <div className="palette-list">
          {filtered.length === 0 ? (
            <div style={{ padding: 16, textAlign: 'center', color: 'var(--text-muted)' }}>
              Sonuç bulunamadı.
            </div>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={item.id}
                className={`palette-row ${idx === selectedIdx ? 'active' : ''}`}
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={() => execute(item)}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                  {item.icon}
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 12.5,
                        fontWeight: 500,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {item.label}
                    </div>
                    {item.sublabel && (
                      <div
                        style={{
                          fontSize: 11,
                          color: 'var(--text-muted)',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {item.sublabel}
                      </div>
                    )}
                  </div>
                </div>
                <span style={{ fontSize: 10.5, color: 'var(--text-muted)', flexShrink: 0 }}>
                  {item.group}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
