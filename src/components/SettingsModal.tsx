import React, { useEffect, useState } from 'react';
import { CheckCircle2, Palette, Plus, Settings, Trash2, Type, X, XCircle } from 'lucide-react';
import type {
  AppSettings,
  PromptSnippet,
  TerminalThemeId,
  ToolAvailability,
  ToolKind,
} from '../shared/types';
import { getTerminalTheme, TERMINAL_THEMES } from '../shared/themes';

const FONT_PRESETS = [
  {
    label: 'Cascadia Code',
    value: "'Cascadia Code', 'JetBrains Mono', Consolas, monospace",
  },
  {
    label: 'JetBrains Mono',
    value: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
  },
  {
    label: 'Fira Code',
    value: "'Fira Code', 'Cascadia Code', Consolas, monospace",
  },
  {
    label: 'Consolas',
    value: "Consolas, 'Cascadia Mono', monospace",
  },
  {
    label: 'CaskaydiaCove NF',
    value: "'CaskaydiaCove Nerd Font', 'Cascadia Code', Consolas, monospace",
  },
  {
    label: 'MesloLGS NF',
    value: "'MesloLGS NF', 'Cascadia Code', Consolas, monospace",
  },
];

interface SettingsModalProps {
  settings: AppSettings;
  tools: ToolAvailability | null;
  onClose: () => void;
  onSave: (patch: Partial<AppSettings>) => Promise<void>;
  onApplyThemeLive?: (themeId: TerminalThemeId) => void;
  onUpdateSnippetsLive?: (snippets: PromptSnippet[]) => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  settings,
  tools,
  onClose,
  onSave,
  onApplyThemeLive,
  onUpdateSnippetsLive,
}) => {
  const [fontSize, setFontSize] = useState(settings.fontSize);
  const [fontFamily, setFontFamily] = useState(settings.fontFamily);
  const [theme, setTheme] = useState<TerminalThemeId>(settings.theme || 'obsidian');
  const [smoothCursor, setSmoothCursor] = useState(settings.smoothCursor !== false);
  const [claudeCommand, setClaudeCommand] = useState(settings.claudeCommand);
  const [agyCommand, setAgyCommand] = useState(settings.agyCommand);
  const [shellPath, setShellPath] = useState(settings.shellPath);
  const [notifyOnWaiting, setNotifyOnWaiting] = useState(settings.notifyOnWaiting);
  const [notifyOnDone, setNotifyOnDone] = useState(settings.notifyOnDone);
  const [autoRestoreWorkspace, setAutoRestoreWorkspace] = useState(
    Boolean(settings.autoRestoreWorkspace)
  );
  const [snippets, setSnippets] = useState<PromptSnippet[]>(settings.snippets);

  const [newSnipTitle, setNewSnipTitle] = useState('');
  const [newSnipContent, setNewSnipContent] = useState('');
  const [newSnipTool, setNewSnipTool] = useState<ToolKind | 'all'>('all');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleSave = async () => {
    let finalSnippets = snippets;
    if (newSnipTitle.trim() && newSnipContent.trim()) {
      finalSnippets = [
        ...snippets,
        {
          id: `snip-${Date.now()}`,
          title: newSnipTitle.trim(),
          content: newSnipContent.trim(),
          tool: newSnipTool,
        },
      ];
    }
    await onSave({
      fontSize: Math.max(10, Math.min(24, Number(fontSize) || 13)),
      fontFamily,
      theme,
      smoothCursor,
      claudeCommand: claudeCommand.trim() || 'claude',
      agyCommand: agyCommand.trim() || 'agy',
      shellPath: shellPath.trim() || 'powershell.exe',
      notifyOnWaiting,
      notifyOnDone,
      autoRestoreWorkspace,
      snippets: finalSnippets,
    });
    onClose();
  };

  const handleAddSnippet = () => {
    if (!newSnipTitle.trim() || !newSnipContent.trim()) return;
    const next: PromptSnippet[] = [
      ...snippets,
      {
        id: `snip-${Date.now()}`,
        title: newSnipTitle.trim(),
        content: newSnipContent.trim(),
        tool: newSnipTool,
      },
    ];
    setSnippets(next);
    onUpdateSnippetsLive?.(next);
    setNewSnipTitle('');
    setNewSnipContent('');
  };

  const handleDeleteSnippet = (id: string) => {
    const next = snippets.filter((x) => x.id !== id);
    setSnippets(next);
    onUpdateSnippetsLive?.(next);
  };

  const previewTheme = getTerminalTheme(theme).xterm;

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal-card" style={{ maxWidth: 660 }} onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Settings size={16} color="var(--accent-agy)" />
            <h3>Settings, Fonts &amp; Themes</h3>
          </div>
          <button className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          {/* Font & Live Terminal Preview */}
          <div className="card-box">
            <div style={{ fontWeight: 600, fontSize: 13, display: 'flex', alignItems: 'center', gap: 7 }}>
              <Type size={14} color="var(--accent-claude)" /> Font &amp; Size
            </div>

            <div className="font-size-slider-row">
              <span style={{ fontSize: 12, color: 'var(--text-secondary)', minWidth: 82 }}>
                Font Size
              </span>
              <button
                type="button"
                className="btn sm"
                onClick={() => setFontSize((v) => Math.max(10, v - 1))}
              >
                A−
              </button>
              <input
                type="range"
                min={10}
                max={24}
                step={1}
                value={fontSize}
                onChange={(e) => setFontSize(Number(e.target.value))}
                style={{ flex: 1, accentColor: 'var(--accent-primary)' }}
              />
              <button
                type="button"
                className="btn sm"
                onClick={() => setFontSize((v) => Math.min(24, v + 1))}
              >
                A+
              </button>
              <span className="font-size-badge">{fontSize}px</span>
            </div>

            <div className="field">
              <label>Font Presets</label>
              <div className="font-preset-chips">
                {FONT_PRESETS.map((preset) => {
                  const active = fontFamily.toLowerCase().includes(preset.label.toLowerCase());
                  return (
                    <button
                      type="button"
                      key={preset.label}
                      className={`font-chip ${active ? 'selected' : ''}`}
                      style={{ fontFamily: preset.value }}
                      onClick={() => setFontFamily(preset.value)}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="field">
              <label>Custom Font Family (CSS font-family)</label>
              <input
                type="text"
                value={fontFamily}
                onChange={(e) => setFontFamily(e.target.value)}
              />
            </div>

            <div
              className="terminal-preview-box"
              style={{
                background: previewTheme.background,
                color: previewTheme.foreground,
                fontFamily,
                fontSize,
              }}
            >
              <div>
                <span style={{ color: previewTheme.green }}>~/vice</span>{' '}
                <span style={{ color: previewTheme.cyan }}>(main)</span>{' '}
                <span style={{ color: previewTheme.yellow }}>❯</span> claude --resume
              </div>
              <div style={{ marginTop: 4 }}>
                <span style={{ color: previewTheme.magenta }}>●</span>{' '}
                <span>Ready — 0 extra tokens, native ConPTY</span>
                <span
                  className="preview-caret"
                  style={{ background: previewTheme.cursor || '#548af7' }}
                />
              </div>
            </div>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={smoothCursor}
                onChange={(e) => setSmoothCursor(e.target.checked)}
              />
              Smooth cursor animation &amp; smooth scroll
            </label>
          </div>

          {/* Theme Picker (Full UI + Terminal Themes — Applies Live on Click!) */}
          <div className="card-box">
            <div style={{ fontWeight: 600, fontSize: 13.5, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 7 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <Palette size={14} color="var(--accent-primary)" /> Interface &amp; Terminal Theme
              </span>
              <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontWeight: 500 }}>
                {Object.keys(TERMINAL_THEMES).length} themes · instant live apply
              </span>
            </div>

            {(
              [
                ['modern', 'Modern Minimal'],
                ['dark', 'Rich Dark'],
                ['light', 'Clean Light'],
              ] as const
            ).map(([catKey, catLabel]) => {
              const items = Object.values(TERMINAL_THEMES).filter((t) => t.category === catKey);
              return (
                <div key={catKey} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    {catLabel}
                  </div>
                  <div className="theme-grid">
                    {items.map((preset) => (
                      <button
                        type="button"
                        key={preset.id}
                        className={`theme-card ${theme === preset.id ? 'selected' : ''}`}
                        onClick={() => {
                          setTheme(preset.id);
                          onApplyThemeLive?.(preset.id);
                        }}
                      >
                        <div className="theme-swatches">
                          {preset.swatch.map((c, idx) => (
                            <span
                              key={idx}
                              style={{
                                width: 15,
                                height: 15,
                                borderRadius: 4,
                                background: c,
                                border: '1px solid rgba(128,128,128,0.35)',
                              }}
                            />
                          ))}
                        </div>
                        <span style={{ fontSize: 12.5, fontWeight: 600 }}>{preset.name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Tool Diagnostics */}
          {tools && (
            <div className="card-box">
              <div style={{ fontWeight: 600, fontSize: 13 }}>Detected CLI Tools</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 7, fontSize: 12.5 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {tools.claude.found ? (
                    <CheckCircle2 size={14} color="var(--accent-shell)" />
                  ) : (
                    <XCircle size={14} color="var(--accent-danger)" />
                  )}
                  <b>Claude Code:</b>
                  <span style={{ color: 'var(--text-secondary)' }}>
                    {tools.claude.found
                      ? `${tools.claude.version || 'Found'} (${tools.claude.path})`
                      : 'Not found in PATH'}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {tools.agy.found ? (
                    <CheckCircle2 size={14} color="var(--accent-shell)" />
                  ) : (
                    <XCircle size={14} color="var(--accent-danger)" />
                  )}
                  <b>AGY (Antigravity):</b>
                  <span style={{ color: 'var(--text-secondary)' }}>
                    {tools.agy.found
                      ? `${tools.agy.version ? `v${tools.agy.version} ` : ''}(${tools.agy.path})`
                      : 'Not found in PATH'}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <CheckCircle2 size={14} color="var(--accent-shell)" />
                  <b>Shell:</b>
                  <span style={{ color: 'var(--text-secondary)' }}>{tools.shell.path}</span>
                </div>
              </div>
            </div>
          )}

          {/* CLI Commands & Notifications */}
          <div className="card-box">
            <div style={{ fontWeight: 600, fontSize: 13 }}>Commands &amp; Behavior</div>
            <div className="form-grid">
              <div className="field">
                <label>Claude Command</label>
                <input
                  type="text"
                  value={claudeCommand}
                  onChange={(e) => setClaudeCommand(e.target.value)}
                />
              </div>
              <div className="field">
                <label>AGY Command</label>
                <input
                  type="text"
                  value={agyCommand}
                  onChange={(e) => setAgyCommand(e.target.value)}
                />
              </div>
              <div className="field" style={{ gridColumn: '1 / -1' }}>
                <label>Shell Command</label>
                <input
                  type="text"
                  value={shellPath}
                  onChange={(e) => setShellPath(e.target.value)}
                />
              </div>
            </div>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={notifyOnWaiting}
                onChange={(e) => setNotifyOnWaiting(e.target.checked)}
              />
              Notify when a background session waits for approval / input
            </label>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={notifyOnDone}
                onChange={(e) => setNotifyOnDone(e.target.checked)}
              />
              Notify when a long background agent run completes
            </label>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={autoRestoreWorkspace}
                onChange={(e) => setAutoRestoreWorkspace(e.target.checked)}
              />
              Automatically restore open sessions on launch
            </label>
          </div>

          {/* Prompt Snippets */}
          <div className="card-box">
            <div style={{ fontWeight: 600, fontSize: 13 }}>
              Quick Prompt / Command Snippets (0 extra tokens)
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {snippets.map((s) => (
                <div
                  key={s.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '7px 10px',
                    background: 'var(--bg-elevated)',
                    borderRadius: 6,
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 12.5 }}>
                      {s.title}{' '}
                      <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>
                        ({s.tool})
                      </span>
                    </div>
                    <div
                      style={{
                        fontSize: 11.5,
                        color: 'var(--text-secondary)',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        maxWidth: 460,
                      }}
                    >
                      {s.content}
                    </div>
                  </div>
                  <button
                    className="icon-btn danger"
                    onClick={() => handleDeleteSnippet(s.id)}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>

            <div className="form-grid">
              <div className="field">
                <label>Title</label>
                <input
                  type="text"
                  value={newSnipTitle}
                  onChange={(e) => setNewSnipTitle(e.target.value)}
                  placeholder="e.g. Run Tests"
                />
              </div>
              <div className="field">
                <label>Tool</label>
                <select
                  value={newSnipTool}
                  onChange={(e) => setNewSnipTool(e.target.value as ToolKind | 'all')}
                >
                  <option value="all">All</option>
                  <option value="claude">Claude</option>
                  <option value="agy">AGY</option>
                  <option value="shell">Shell</option>
                </select>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                type="text"
                style={{
                  flex: 1,
                  background: 'var(--bg-elevated)',
                  border: '1px solid var(--border-default)',
                  borderRadius: 6,
                  padding: '7px 10px',
                  color: 'var(--text-primary)',
                  fontSize: 12.5,
                  outline: 'none',
                }}
                value={newSnipContent}
                onChange={(e) => setNewSnipContent(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddSnippet();
                  }
                }}
                placeholder="Text or /command to paste into terminal..."
              />
              <button type="button" className="btn sm" onClick={handleAddSnippet}>
                <Plus size={13} /> Add
              </button>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
              Vice v0.1.0
            </span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn" onClick={onClose}>
                Cancel
              </button>
              <button className="btn primary" onClick={handleSave}>
                Save
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
