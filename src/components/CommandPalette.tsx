import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BellRing,
  Eye,
  Folder,
  History,
  KeyRound,
  Maximize2,
  Palette,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Terminal,
  Zap,
} from 'lucide-react';
import type {
  ClaudeProfile,
  HistoryItem,
  PromptSnippet,
  TerminalSession,
  TerminalThemeId,
  WorkspaceFolder,
} from '../shared/types';
import { TERMINAL_THEMES } from '../shared/themes';
import { ToolLogo } from './ToolIcons';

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
  snippets?: PromptSnippet[];
  onClose: () => void;
  onSelectFolder: (folderPath: string | null) => void;
  onFocusSession: (sessionId: string) => void;
  onResumeHistory: (item: HistoryItem) => void;
  onSelectProfile: (profileId: string) => void;
  onLaunchNew: (tool: 'claude' | 'agy' | 'shell', cwd: string, profileId?: string) => void;
  onLaunchDual: (cwd: string) => void;
  onOpenNewTab: () => void;
  onOpenFileInTab: () => void;
  onToggleBroadcast: () => void;
  onToggleZoom: () => void;
  onOpenAccounts: () => void;
  onOpenSettings: () => void;
  onRefreshHistory: () => void;
  onSelectTheme?: (themeId: TerminalThemeId) => void;
  onInjectSnippet?: (snippet: PromptSnippet) => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  folders,
  selectedFolder,
  sessions,
  historyItems,
  profiles,
  snippets = [],
  onClose,
  onSelectFolder,
  onFocusSession,
  onResumeHistory,
  onSelectProfile,
  onLaunchNew,
  onLaunchDual,
  onOpenNewTab,
  onOpenFileInTab,
  onToggleBroadcast,
  onToggleZoom,
  onOpenAccounts,
  onOpenSettings,
  onRefreshHistory,
  onSelectTheme,
  onInjectSnippet,
}) => {
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const actions = useMemo<PaletteAction[]>(() => {
    const list: PaletteAction[] = [];

    const waiting = sessions.filter((s) => s.status === 'waiting');
    for (const w of waiting) {
      list.push({
        id: `wait-${w.id}`,
        group: 'Needs Approval',
        label: `Waiting: ${w.title}`,
        sublabel: `${w.tool.toUpperCase()} · ${w.cwd}`,
        icon: <BellRing size={14} color="var(--accent-claude)" />,
        run: () => onFocusSession(w.id),
      });
    }

    if (selectedFolder) {
      list.push(
        {
          id: 'new-claude',
          group: 'Quick Launch',
          label: 'New Claude Code Session',
          sublabel: selectedFolder,
          icon: <ToolLogo tool="claude" size={14} />,
          run: () => onLaunchNew('claude', selectedFolder),
        },
        {
          id: 'new-agy',
          group: 'Quick Launch',
          label: 'New AGY Session',
          sublabel: selectedFolder,
          icon: <ToolLogo tool="agy" size={14} />,
          run: () => onLaunchNew('agy', selectedFolder),
        },
        {
          id: 'new-dual',
          group: 'Quick Launch',
          label: 'Launch Claude + AGY Side-by-Side',
          sublabel: selectedFolder,
          icon: <Zap size={14} color="var(--accent-primary)" />,
          run: () => onLaunchDual(selectedFolder),
        },
        {
          id: 'new-shell',
          group: 'Quick Launch',
          label: 'New PowerShell Terminal',
          sublabel: selectedFolder,
          icon: <ToolLogo tool="shell" size={14} />,
          run: () => onLaunchNew('shell', selectedFolder),
        }
      );

      if (profiles.length > 1) {
        for (const p of profiles) {
          list.push({
            id: `launch-prof-${p.id}`,
            group: 'Launch with Account',
            label: `Start Claude (${p.name})`,
            sublabel: selectedFolder,
            icon: <span className="color-dot" style={{ background: p.color }} />,
            run: () => onLaunchNew('claude', selectedFolder, p.id),
          });
        }
      }
    }

    list.push(
      {
        id: 'open-new-tab',
        group: 'Actions',
        label: 'Open New Tab Dialog',
        sublabel: 'Ctrl+T',
        icon: <Plus size={14} color="var(--accent-primary)" />,
        run: onOpenNewTab,
      },
      {
        id: 'open-file-preview',
        group: 'Actions',
        label: 'Open File in Preview Tab...',
        sublabel: 'Ctrl+Shift+O — Preview images, PDFs, code, markdown, video inside Vice',
        icon: <Eye size={14} color="var(--accent-primary)" />,
        run: onOpenFileInTab,
      },
      {
        id: 'toggle-broadcast',
        group: 'Actions',
        label: 'Toggle Multi-Prompt Broadcast Bar',
        sublabel: 'Ctrl+Shift+B — Send one prompt/command to multiple panes',
        icon: <Radio size={14} color="var(--accent-primary)" />,
        run: onToggleBroadcast,
      },
      {
        id: 'toggle-zoom',
        group: 'Actions',
        label: 'Maximize / Restore Active Pane',
        sublabel: 'Ctrl+Shift+Z',
        icon: <Maximize2 size={14} color="var(--text-secondary)" />,
        run: onToggleZoom,
      },
      {
        id: 'refresh-history',
        group: 'Actions',
        label: 'Rescan Chat History',
        icon: <RefreshCw size={14} color="var(--text-secondary)" />,
        run: onRefreshHistory,
      },
      {
        id: 'open-accounts',
        group: 'Actions',
        label: 'Manage Claude Accounts',
        icon: <KeyRound size={14} color="var(--accent-claude)" />,
        run: onOpenAccounts,
      },
      {
        id: 'open-settings',
        group: 'Actions',
        label: 'Settings, Fonts & Themes',
        icon: <Settings size={14} color="var(--accent-agy)" />,
        run: onOpenSettings,
      }
    );

    for (const s of sessions) {
      list.push({
        id: `sess-${s.id}`,
        group: 'Open Sessions',
        label: s.title,
        sublabel: `${s.tool.toUpperCase()} · ${s.cwd}`,
        icon: <span className={`status-dot ${s.status}`} />,
        run: () => onFocusSession(s.id),
      });
    }

    for (const p of profiles) {
      list.push({
        id: `prof-${p.id}`,
        group: 'Claude Accounts',
        label: `Switch Default Account: ${p.name}`,
        sublabel: p.accountHint || p.configDir,
        icon: <KeyRound size={14} color={p.color} />,
        run: () => onSelectProfile(p.id),
      });
    }

    list.push({
      id: 'folder-any',
      group: 'Folders',
      label: 'Any (All Folders)',
      sublabel: 'Show unified chat history across all folders',
      icon: <Folder size={14} color="var(--accent-primary)" />,
      run: () => onSelectFolder(null),
    });

    for (const f of folders) {
      list.push({
        id: `folder-${f.path}`,
        group: 'Folders',
        label: f.name,
        sublabel: f.path,
        icon: <Folder size={14} color="var(--accent-primary)" />,
        run: () => onSelectFolder(f.path),
      });
    }

    if (onInjectSnippet && snippets.length > 0) {
      for (const snip of snippets) {
        list.push({
          id: `snip-${snip.id}`,
          group: 'Quick Prompts',
          label: snip.title,
          sublabel: snip.content,
          icon: <Sparkles size={14} color="var(--accent-claude)" />,
          run: () => onInjectSnippet(snip),
        });
      }
    }

    if (onSelectTheme) {
      for (const preset of Object.values(TERMINAL_THEMES)) {
        list.push({
          id: `theme-${preset.id}`,
          group: 'Themes',
          label: `Theme: ${preset.name}`,
          sublabel: preset.id,
          icon: <Palette size={14} color={preset.swatch[1]} />,
          run: () => onSelectTheme(preset.id),
        });
      }
    }

    for (const h of historyItems.slice(0, 60)) {
      list.push({
        id: `hist-${h.tool}-${h.id}`,
        group: 'Chat History',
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
    onOpenFileInTab,
    onSelectTheme,
    snippets,
    onInjectSnippet,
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
            placeholder="Search folders, chat history, accounts, or commands..."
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
              No matching results.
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
