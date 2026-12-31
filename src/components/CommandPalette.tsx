import React, { useEffect, useMemo, useRef, useState } from 'react';
import { shellLabel } from '../shared/hostUi';
import { hk } from '../shared/keys';
import {
  BellRing,
  Blocks,
  Eye,
  FileDiff,
  Folder,
  History,
  KeyRound,
  LayoutGrid,
  Maximize2,
  Palette,
  Plus,
  Radio,
  RefreshCw,
  Save,
  Search,
  Settings,
  Sparkles,
  Zap,
} from 'lucide-react';
import type {
  ClaudeProfile,
  HistoryItem,
  InstalledModule,
  ProjectFileEntry,
  PromptSnippet,
  TerminalSession,
  TerminalThemeId,
  WorkspaceFolder,
  WorkspacePreset,
} from '../shared/types';
import { getAllThemes } from '../shared/themes';
import { ToolLogo } from './ToolIcons';
import { PreviewFileIcon } from './PreviewPane';
import { ModuleIcon } from './ModulePane';

interface PaletteAction {
  id: string;
  group: string;
  label: string;
  sublabel?: string;
  icon: React.ReactNode;
  run: () => void;
}

interface CommandPaletteProps {
  initialMode?: 'all' | 'files';
  folders: WorkspaceFolder[];
  selectedFolder: string | null;
  sessions: TerminalSession[];
  historyItems: HistoryItem[];
  profiles: ClaudeProfile[];
  snippets?: PromptSnippet[];
  presets?: WorkspacePreset[];
  chatAliases?: Record<string, string>;
  onClose: () => void;
  onSelectFolder: (folderPath: string | null) => void;
  onFocusSession: (sessionId: string) => void;
  onResumeHistory: (item: HistoryItem) => void;
  onSelectProfile: (profileId: string) => void;
  onLaunchNew: (tool: 'claude' | 'agy' | 'codex' | 'shell', cwd: string, profileId?: string) => void;
  onLaunchDual: (cwd: string) => void;
  onLaunchPreset?: (preset: WorkspacePreset) => void;
  onSaveCurrentAsPreset?: (name: string) => void;
  onOpenNewTab: () => void;
  onOpenFileInTab: () => void;
  onOpenSpecificFile?: (filePath: string) => void;
  onOpenGitDiffTab?: (cwd: string) => void;
  onToggleBroadcast: () => void;
  onToggleZoom: () => void;
  onOpenAccounts: () => void;
  onOpenSettings: () => void;
  onRefreshHistory: () => void;
  onSelectTheme?: (themeId: TerminalThemeId) => void;
  /** Opens the Theme Maker (new theme from the current one). */
  onOpenThemeMaker?: () => void;
  onInjectSnippet?: (snippet: PromptSnippet) => void;
  /** Enabled modules with a tab UI ("Open module: <name>"). */
  modules?: InstalledModule[];
  onOpenModule?: (moduleId: string) => void;
  onOpenModuleLibrary?: () => void;
  /** Workspaces (each with its own split layout). */
  workspaces?: Array<{ id: string; name: string; active: boolean }>;
  onNewWorkspace?: () => void;
  onSwitchWorkspace?: (id: string) => void;
  onCloseWorkspace?: (id: string) => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  initialMode = 'all',
  folders,
  selectedFolder,
  sessions,
  historyItems,
  profiles,
  snippets = [],
  presets = [],
  chatAliases = {},
  onClose,
  onSelectFolder,
  onFocusSession,
  onResumeHistory,
  onSelectProfile,
  onLaunchNew,
  onLaunchDual,
  onLaunchPreset,
  onSaveCurrentAsPreset,
  onOpenNewTab,
  onOpenFileInTab,
  onOpenSpecificFile,
  onOpenGitDiffTab,
  onToggleBroadcast,
  onToggleZoom,
  onOpenAccounts,
  onOpenSettings,
  onRefreshHistory,
  onSelectTheme,
  onOpenThemeMaker,
  onInjectSnippet,
  modules = [],
  onOpenModule,
  onOpenModuleLibrary,
  workspaces = [],
  onNewWorkspace,
  onSwitchWorkspace,
  onCloseWorkspace,
}) => {
  const [mode, setMode] = useState<'all' | 'files'>(initialMode);
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [fileHits, setFileHits] = useState<ProjectFileEntry[]>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, [mode]);

  // Live project file search when in files mode or when query is typed & a folder is selected
  useEffect(() => {
    if (!selectedFolder) {
      setFileHits([]);
      return;
    }
    const q = query.trim();
    if (mode !== 'files' && q.length < 2) {
      setFileHits([]);
      return;
    }
    let alive = true;
    const timer = window.setTimeout(() => {
      window.termdesk
        .searchProjectFiles(selectedFolder, q || '.')
        .then((hits) => {
          if (alive) setFileHits(hits.slice(0, mode === 'files' ? 40 : 10));
        })
        .catch(() => {
          if (alive) setFileHits([]);
        });
    }, 120);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [selectedFolder, query, mode]);

  const actions = useMemo<PaletteAction[]>(() => {
    const list: PaletteAction[] = [];

    if (mode === 'files') {
      for (const f of fileHits) {
        list.push({
          id: `file-${f.path}`,
          group: 'Project File',
          label: f.name,
          sublabel: f.relPath,
          icon: <PreviewFileIcon kind={f.kind} size={14} />,
          run: () => onOpenSpecificFile?.(f.path),
        });
      }
      return list;
    }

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
      if (onOpenGitDiffTab) {
        list.push({
          id: 'open-git-diff',
          group: 'Quick Launch',
          label: 'Open Git Diff & Commit Review Tab',
          sublabel: selectedFolder,
          icon: <FileDiff size={14} color="var(--accent-primary)" />,
          run: () => onOpenGitDiffTab(selectedFolder),
        });
      }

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
          id: 'new-codex',
          group: 'Quick Launch',
          label: 'New OpenAI Codex CLI Session',
          sublabel: selectedFolder,
          icon: <ToolLogo tool="codex" size={14} />,
          run: () => onLaunchNew('codex', selectedFolder),
        },
        {
          id: 'new-shell',
          group: 'Quick Launch',
          label: `New ${shellLabel()} Terminal`,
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

    // Matching project files surfaced inside global search
    if (fileHits.length > 0 && onOpenSpecificFile) {
      for (const f of fileHits) {
        list.push({
          id: `file-${f.path}`,
          group: 'Project Files',
          label: f.name,
          sublabel: f.relPath,
          icon: <PreviewFileIcon kind={f.kind} size={14} />,
          run: () => onOpenSpecificFile(f.path),
        });
      }
    }

    list.push(
      {
        id: 'open-new-tab',
        group: 'Actions',
        label: 'Open New Tab Dialog',
        sublabel: hk('Ctrl+Shift+T'),
        icon: <Plus size={14} color="var(--accent-primary)" />,
        run: onOpenNewTab,
      },
      {
        id: 'open-file-preview',
        group: 'Actions',
        label: 'Open File in Preview Tab...',
        sublabel: hk('Ctrl+Shift+O — Preview images, PDFs, code, markdown, video'),
        icon: <Eye size={14} color="var(--accent-primary)" />,
        run: onOpenFileInTab,
      },
      {
        id: 'toggle-broadcast',
        group: 'Actions',
        label: 'Toggle Multi-Prompt Broadcast Bar',
        sublabel: hk('Ctrl+Shift+B'),
        icon: <Radio size={14} color="var(--accent-primary)" />,
        run: onToggleBroadcast,
      },
      {
        id: 'toggle-zoom',
        group: 'Actions',
        label: 'Maximize / Restore Active Pane',
        sublabel: hk('Ctrl+Shift+Z'),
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
        label: 'Settings, Fonts, Themes & Webhooks',
        icon: <Settings size={14} color="var(--accent-agy)" />,
        run: onOpenSettings,
      }
    );

    if (onOpenModule) {
      for (const m of modules) {
        list.push({
          id: `module-${m.id}`,
          group: 'Modules',
          label: `Open module: ${m.manifest.ui?.title || m.manifest.name}`,
          sublabel: m.manifest.description || `${m.id} · v${m.manifest.version}`,
          icon: <ModuleIcon id={m.id} iconUrl={m.iconUrl} size={16} />,
          run: () => onOpenModule(m.id),
        });
      }
    }
    if (onOpenModuleLibrary) {
      list.push({
        id: 'modules-library',
        group: 'Modules',
        label: 'Modules: Open Library',
        sublabel: 'Browse, install, update and manage modules',
        icon: <Blocks size={14} color="var(--accent-primary)" />,
        run: onOpenModuleLibrary,
      });
    }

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

    if (onNewWorkspace) {
      list.push({
        id: 'workspace-new',
        group: 'Workspaces',
        label: 'New Workspace',
        sublabel: 'A new top-level tab with its own split layout',
        icon: <LayoutGrid size={14} color="var(--accent-primary)" />,
        run: onNewWorkspace,
      });
    }
    if (onSwitchWorkspace && workspaces.length > 1) {
      for (const w of workspaces) {
        if (w.active) continue;
        list.push({
          id: `workspace-switch-${w.id}`,
          group: 'Workspaces',
          label: `Switch to Workspace: ${w.name}`,
          sublabel: hk('Ctrl+PageUp / Ctrl+PageDown'),
          icon: <LayoutGrid size={14} color="var(--text-secondary)" />,
          run: () => onSwitchWorkspace(w.id),
        });
      }
    }
    if (onCloseWorkspace && workspaces.length > 1) {
      const cur = workspaces.find((w) => w.active);
      if (cur) {
        list.push({
          id: 'workspace-close',
          group: 'Workspaces',
          label: `Close Workspace: ${cur.name}`,
          sublabel: 'Its tabs move to the neighboring workspace; nothing is stopped',
          icon: <LayoutGrid size={14} color="var(--text-secondary)" />,
          run: () => onCloseWorkspace(cur.id),
        });
      }
    }

    if (onSaveCurrentAsPreset && sessions.length > 0) {
      list.push({
        id: 'save-preset-current',
        group: 'Workspace Presets',
        label: 'Save Current Split Layout as Preset',
        sublabel: `${sessions.length} open session(s) -> quick relaunch anytime`,
        icon: <Save size={14} color="var(--accent-primary)" />,
        run: () => {
          const folderName = selectedFolder
            ? selectedFolder.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || 'Workspace'
            : 'Workspace';
          onSaveCurrentAsPreset(`${folderName} (${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`);
        },
      });
    }

    if (onLaunchPreset) {
      for (const preset of presets) {
        list.push({
          id: `preset-${preset.id}`,
          group: 'Workspace Presets',
          label: `Launch Preset: ${preset.name}`,
          sublabel: preset.panes.map((p) => p.tool.toUpperCase()).join(' + '),
          icon: <LayoutGrid size={14} color="var(--accent-primary)" />,
          run: () => onLaunchPreset(preset),
        });
      }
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

    if (onOpenThemeMaker) {
      list.push({
        id: 'theme-maker',
        group: 'Themes',
        label: 'Create custom theme…',
        sublabel: 'Theme Maker',
        icon: <Palette size={14} color="var(--accent-primary)" />,
        run: () => onOpenThemeMaker(),
      });
    }
    if (onSelectTheme) {
      for (const preset of getAllThemes()) {
        list.push({
          id: `theme-${preset.id}`,
          group: 'Themes',
          label: `Theme: ${preset.name}`,
          sublabel: preset.category,
          icon: <Palette size={14} color={preset.swatch[1]} />,
          run: () => onSelectTheme(preset.id),
        });
      }
    }

    for (const h of historyItems.slice(0, 80)) {
      const alias = chatAliases[`${h.tool}:${h.id}`];
      list.push({
        id: `hist-${h.tool}-${h.id}`,
        group: 'Chat History',
        label: alias || h.title,
        sublabel: `${alias ? `${h.title} · ` : ''}${h.tool.toUpperCase()}${
          h.profileName ? ` (${h.profileName})` : ''
        } · ${h.cwd}`,
        icon: (
          <History
            size={14}
            color={
              h.tool === 'claude'
                ? 'var(--accent-claude)'
                : h.tool === 'agy'
                  ? 'var(--accent-agy)'
                  : 'var(--accent-codex)'
            }
          />
        ),
        run: () => onResumeHistory(h),
      });
    }

    return list;
  }, [
    mode,
    fileHits,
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
    onOpenSpecificFile,
    onOpenGitDiffTab,
    onSelectTheme,
    onOpenThemeMaker,
    snippets,
    presets,
    chatAliases,
    onLaunchPreset,
    onSaveCurrentAsPreset,
    onInjectSnippet,
    modules,
    onOpenModule,
    onOpenModuleLibrary,
    workspaces,
    onNewWorkspace,
    onSwitchWorkspace,
    onCloseWorkspace,
  ]);

  const filtered = useMemo(() => {
    if (mode === 'files') return actions;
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
  }, [actions, query, mode]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query, mode]);

  const execute = (action?: PaletteAction) => {
    if (!action) return;
    action.run();
    onClose();
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="palette-card" onMouseDown={(e) => e.stopPropagation()}>
        <div className="palette-input-row">
          <Search size={15} color="var(--text-muted)" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              mode === 'files'
                ? selectedFolder
                  ? `Open file in ${selectedFolder.split(/[\\/]/).pop()}...`
                  : 'Select a workspace folder first to browse files...'
                : 'Search commands, chats, files, themes...'
            }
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
          <div className="palette-mode-pills">
            <button
              className={`seg-pill ${mode === 'all' ? 'active' : ''}`}
              onClick={() => setMode('all')}
            >
              All
            </button>
            <button
              className={`seg-pill ${mode === 'files' ? 'active' : ''}`}
              onClick={() => setMode('files')}
              title={hk('Quick File Open (Ctrl+Shift+P)')}
            >
              Files
            </button>
          </div>
          <span className="kbd">ESC</span>
        </div>

        <div className="palette-list">
          {filtered.length === 0 ? (
            <div className="palette-empty">
              {mode === 'files' && !selectedFolder
                ? 'Pick a folder in the sidebar first to search project files.'
                : 'No matching results.'}
            </div>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={item.id}
                className={`palette-row ${idx === selectedIdx ? 'active' : ''}`}
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={() => execute(item)}
              >
                <div className="palette-row-main">
                  {item.icon}
                  <div className="palette-row-text">
                    <div className="palette-row-label">{item.label}</div>
                    {item.sublabel && <div className="palette-row-sub">{item.sublabel}</div>}
                  </div>
                </div>
                <span className="palette-row-group">{item.group}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
