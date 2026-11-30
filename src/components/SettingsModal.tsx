import React, { useEffect, useState } from 'react';
import {
  Bell,
  CheckCircle2,
  Cpu,
  Keyboard,
  Loader2,
  Palette,
  Plus,
  Send,
  Settings,
  Sparkles,
  Trash2,
  Type,
  X,
  XCircle,
} from 'lucide-react';
import type {
  AppSettings,
  PromptSnippet,
  TerminalThemeId,
  ToolAvailability,
  ToolKind,
} from '../shared/types';
import { isMaskedSecret } from '../shared/types';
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

const QUAKE_PRESETS = ['Alt+Space', 'Ctrl+`', 'Alt+`', 'Ctrl+Shift+Space', ''];

type SettingsTab = 'appearance' | 'system' | 'notifications' | 'snippets' | 'diagnostics';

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
  const [activeTab, setActiveTab] = useState<SettingsTab>('appearance');

  const [fontSize, setFontSize] = useState(settings.fontSize);
  const [fontFamily, setFontFamily] = useState(settings.fontFamily);
  const [theme, setTheme] = useState<TerminalThemeId>(settings.theme || 'obsidian');
  const [smoothCursor, setSmoothCursor] = useState(settings.smoothCursor !== false);

  const [claudeCommand, setClaudeCommand] = useState(settings.claudeCommand);
  const [agyCommand, setAgyCommand] = useState(settings.agyCommand);
  const [codexCommand, setCodexCommand] = useState(settings.codexCommand || 'codex');
  const [shellPath, setShellPath] = useState(settings.shellPath);
  const [autoRestoreWorkspace, setAutoRestoreWorkspace] = useState(
    Boolean(settings.autoRestoreWorkspace)
  );
  const [startWithWindows, setStartWithWindows] = useState(Boolean(settings.startWithWindows));
  const [startMinimizedToTray, setStartMinimizedToTray] = useState(
    settings.startMinimizedToTray !== false
  );
  const [quakeShortcut, setQuakeShortcut] = useState(
    settings.quakeShortcut !== undefined ? settings.quakeShortcut : 'Alt+Space'
  );
  const [autoReapIdleSessions, setAutoReapIdleSessions] = useState(
    Boolean(settings.autoReapIdleSessions)
  );
  const [idleReapMinutes, setIdleReapMinutes] = useState<number>(
    Math.max(1, Math.min(1440, Number(settings.idleReapMinutes) || 5))
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [notifyOnWaiting, setNotifyOnWaiting] = useState(settings.notifyOnWaiting);
  const [notifyOnDone, setNotifyOnDone] = useState(settings.notifyOnDone);
  const [soundAlerts, setSoundAlerts] = useState(Boolean(settings.soundAlerts));
  // The main process never sends secrets in clear text: a stored webhook arrives as
  // SECRET_MASK + last 4 chars. Keep the input empty (mask shown as placeholder); leaving it empty
  // means "keep the stored URL", typing replaces it, "Clear" removes it.
  const storedWebhookMask = isMaskedSecret(settings.webhookUrl) ? settings.webhookUrl : '';
  const [webhookUrl, setWebhookUrl] = useState(storedWebhookMask ? '' : settings.webhookUrl || '');
  const [webhookCleared, setWebhookCleared] = useState(false);
  const hasStoredWebhook = Boolean(storedWebhookMask) && !webhookCleared;
  const [webhookOnWaiting, setWebhookOnWaiting] = useState(settings.webhookOnWaiting !== false);
  const [webhookOnDone, setWebhookOnDone] = useState(settings.webhookOnDone !== false);
  const [testingWebhook, setTestingWebhook] = useState(false);
  const [webhookTestResult, setWebhookTestResult] = useState<{ ok: boolean; msg: string } | null>(
    null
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
    if (saving) return;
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
    const typedWebhook = webhookUrl.trim();
    // Omit webhookUrl entirely when the stored (masked) secret is unchanged
    const webhookPatch: Partial<AppSettings> =
      typedWebhook && !isMaskedSecret(typedWebhook)
        ? { webhookUrl: typedWebhook }
        : hasStoredWebhook
          ? {}
          : { webhookUrl: '' };
    setSaving(true);
    setSaveError(null);
    try {
      await onSave({
        fontSize: Math.max(10, Math.min(24, Number(fontSize) || 13)),
        fontFamily,
        theme,
        smoothCursor,
        claudeCommand: claudeCommand.trim() || 'claude',
        agyCommand: agyCommand.trim() || 'agy',
        codexCommand: codexCommand.trim() || 'codex',
        shellPath: shellPath.trim() || 'powershell.exe',
        notifyOnWaiting,
        notifyOnDone,
        soundAlerts,
        autoRestoreWorkspace,
        startWithWindows,
        startMinimizedToTray,
        quakeShortcut: quakeShortcut.trim(),
        ...webhookPatch,
        webhookOnWaiting,
        webhookOnDone,
        autoReapIdleSessions,
        idleReapMinutes: Math.max(1, Math.min(1440, Math.round(Number(idleReapMinutes) || 5))),
        snippets: finalSnippets,
      });
    } catch (err) {
      // e.g. main rejected an invalid command path
      setSaveError(err instanceof Error ? err.message : 'Could not save settings.');
      setSaving(false);
      return;
    }
    setSaving(false);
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

  // Empty input + stored secret -> send the masked value; main substitutes the stored URL.
  const webhookTestTarget = webhookUrl.trim() || (hasStoredWebhook ? storedWebhookMask : '');

  const handleTestWebhook = async () => {
    if (!webhookTestTarget || testingWebhook) return;
    setTestingWebhook(true);
    setWebhookTestResult(null);
    try {
      const res = await window.termdesk.testWebhook(webhookTestTarget);
      setWebhookTestResult({
        ok: res.ok,
        msg: res.ok ? 'Webhook delivered successfully.' : res.error || 'Webhook test failed.',
      });
    } catch (err) {
      setWebhookTestResult({
        ok: false,
        msg: err instanceof Error ? err.message : 'Webhook test failed.',
      });
    } finally {
      setTestingWebhook(false);
    }
  };

  const previewTheme = getTerminalTheme(theme).xterm;

  const navItems: Array<{ id: SettingsTab; label: string; icon: React.ReactNode }> = [
    { id: 'appearance', label: 'Appearance', icon: <Palette size={14} /> },
    { id: 'system', label: 'System & Hotkeys', icon: <Keyboard size={14} /> },
    { id: 'notifications', label: 'Alerts & Webhooks', icon: <Bell size={14} /> },
    { id: 'snippets', label: 'Quick Prompts', icon: <Sparkles size={14} /> },
    { id: 'diagnostics', label: 'CLI Diagnostics', icon: <Cpu size={14} /> },
  ];

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="modal-card settings-modal"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Settings size={15} color="var(--text-secondary)" />
            <h3>Settings</h3>
          </div>
          <button className="icon-btn" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="settings-layout">
          {/* Left Tab Navigation */}
          <nav className="settings-nav">
            {navItems.map((t) => (
              <button
                key={t.id}
                className={`settings-nav-item ${activeTab === t.id ? 'active' : ''}`}
                onClick={() => setActiveTab(t.id)}
              >
                {t.icon}
                <span>{t.label}</span>
              </button>
            ))}
          </nav>

          {/* Right Tab Content */}
          <div className="settings-content">
            {activeTab === 'appearance' && (
              <>
                <div className="settings-section">
                  <div className="settings-section-title">
                    <Type size={13} /> Typography
                  </div>

                  <div className="font-size-slider-row">
                    <span className="settings-label">Terminal Size</span>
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
                    <label>Custom CSS Font Stack</label>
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
                    Smooth animated cursor &amp; smooth scroll
                  </label>
                </div>

                <div className="settings-section">
                  <div className="settings-section-title" style={{ justifyContent: 'space-between' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <Palette size={13} /> Interface &amp; Terminal Theme
                    </span>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 400 }}>
                      {Object.keys(TERMINAL_THEMES).length} themes · live apply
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
                      <div key={catKey} className="theme-cat-block">
                        <div className="theme-cat-label">{catLabel}</div>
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
                                    className="theme-swatch-dot"
                                    style={{ background: c }}
                                  />
                                ))}
                              </div>
                              <span className="theme-card-name">{preset.name}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {activeTab === 'system' && (
              <>
                <div className="settings-section">
                  <div className="settings-section-title">Global Quake Toggle Hotkey</div>
                  <div className="settings-help">
                    Summon or hide Vice Terminal instantly from any app on Windows.
                  </div>
                  <div className="field">
                    <label>Electron Shortcut Accelerator</label>
                    <input
                      type="text"
                      value={quakeShortcut}
                      onChange={(e) => setQuakeShortcut(e.target.value)}
                      placeholder="e.g. Alt+Space (leave blank to disable)"
                    />
                  </div>
                  <div className="font-preset-chips">
                    {QUAKE_PRESETS.map((preset) => (
                      <button
                        type="button"
                        key={preset || 'off'}
                        className={`font-chip ${quakeShortcut === preset ? 'selected' : ''}`}
                        onClick={() => setQuakeShortcut(preset)}
                      >
                        {preset || 'Disabled'}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="settings-section">
                  <div className="settings-section-title">Startup &amp; Workspace</div>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={startWithWindows}
                      onChange={(e) => setStartWithWindows(e.target.checked)}
                    />
                    Start Vice Terminal automatically when Windows signs in
                  </label>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={startMinimizedToTray}
                      disabled={!startWithWindows}
                      onChange={(e) => setStartMinimizedToTray(e.target.checked)}
                    />
                    Launch minimized in system tray on Windows startup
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

                <div className="settings-section">
                  <div className="settings-section-title">Memory / RAM Guard</div>
                  <div className="settings-help">
                    Sessions you close while they are still running keep living in the background
                    (Sidebar &rarr; Active). Optionally terminate them once they have been idle for a
                    while. Open tabs are never touched; chat history stays saved.
                  </div>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={autoReapIdleSessions}
                      onChange={(e) => setAutoReapIdleSessions(e.target.checked)}
                    />
                    Auto-terminate closed background sessions after idle time
                  </label>
                  <div className="field">
                    <label>Idle minutes before auto-terminate</label>
                    <input
                      type="number"
                      min={1}
                      max={1440}
                      step={1}
                      value={idleReapMinutes}
                      disabled={!autoReapIdleSessions}
                      onChange={(e) => setIdleReapMinutes(Number(e.target.value))}
                      style={{ width: 110 }}
                    />
                  </div>
                </div>

                <div className="settings-section">
                  <div className="settings-section-title">CLI Commands</div>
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
                    <div className="field">
                      <label>Codex Command</label>
                      <input
                        type="text"
                        value={codexCommand}
                        onChange={(e) => setCodexCommand(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label>Default Shell</label>
                      <input
                        type="text"
                        value={shellPath}
                        onChange={(e) => setShellPath(e.target.value)}
                      />
                    </div>
                  </div>
                </div>
              </>
            )}

            {activeTab === 'notifications' && (
              <>
                <div className="settings-section">
                  <div className="settings-section-title">Desktop &amp; Audio Alerts</div>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={notifyOnWaiting}
                      onChange={(e) => setNotifyOnWaiting(e.target.checked)}
                    />
                    Desktop notification when an agent waits for approval / input
                  </label>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={notifyOnDone}
                      onChange={(e) => setNotifyOnDone(e.target.checked)}
                    />
                    Desktop notification when a long background run finishes
                  </label>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={soundAlerts}
                      onChange={(e) => setSoundAlerts(e.target.checked)}
                    />
                    Play a soft chime when an agent needs input or completes
                  </label>
                </div>

                <div className="settings-section">
                  <div className="settings-section-title">
                    Webhook Alerts (Discord / Telegram / Slack / Custom)
                  </div>
                  <div className="settings-help">
                    Paste a Discord Webhook, Slack Incoming Webhook, or Telegram Bot API URL (
                    <code>https://api.telegram.org/bot&lt;TOKEN&gt;/sendMessage?chat_id=&lt;ID&gt;</code>
                    ). Payload format is detected automatically.
                  </div>
                  <div className="field">
                    <label>Webhook URL</label>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        type="text"
                        style={{ flex: 1 }}
                        value={webhookUrl}
                        onChange={(e) => setWebhookUrl(e.target.value)}
                        placeholder={
                          hasStoredWebhook
                            ? `${storedWebhookMask}  (saved, type to replace)`
                            : 'https://discord.com/api/webhooks/...'
                        }
                        autoComplete="off"
                        spellCheck={false}
                      />
                      {hasStoredWebhook && !webhookUrl && (
                        <button
                          type="button"
                          className="btn sm"
                          title="Remove the saved webhook URL (applies on Save)"
                          onClick={() => {
                            setWebhookCleared(true);
                            setWebhookTestResult(null);
                          }}
                        >
                          Clear
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn sm"
                        disabled={!webhookTestTarget || testingWebhook}
                        onClick={handleTestWebhook}
                      >
                        {testingWebhook ? (
                          <Loader2 size={12} className="spin" />
                        ) : (
                          <Send size={12} />
                        )}
                        Test
                      </button>
                    </div>
                  </div>
                  {webhookTestResult && (
                    <div
                      className={`inline-feedback ${webhookTestResult.ok ? 'ok' : 'err'}`}
                    >
                      {webhookTestResult.msg}
                    </div>
                  )}
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={webhookOnWaiting}
                      onChange={(e) => setWebhookOnWaiting(e.target.checked)}
                    />
                    Send webhook when waiting for approval
                  </label>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={webhookOnDone}
                      onChange={(e) => setWebhookOnDone(e.target.checked)}
                    />
                    Send webhook when a run finishes
                  </label>
                </div>
              </>
            )}

            {activeTab === 'snippets' && (
              <div className="settings-section">
                <div className="settings-section-title">
                  Quick Prompt / Command Snippets (0 extra tokens)
                </div>
                <div className="settings-help">
                  Saved immediately and accessible from any terminal header's Prompts menu or Ctrl+K.
                </div>

                <div className="snippet-manage-list">
                  {snippets.length === 0 ? (
                    <div className="settings-help">No snippets saved yet.</div>
                  ) : (
                    snippets.map((s) => (
                      <div key={s.id} className="snippet-manage-row">
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div className="snippet-manage-title">
                            {s.title}{' '}
                            <span className="snippet-manage-tool">{s.tool}</span>
                          </div>
                          <div className="snippet-manage-content">{s.content}</div>
                        </div>
                        <button
                          className="icon-btn danger"
                          onClick={() => handleDeleteSnippet(s.id)}
                          title="Delete snippet"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    ))
                  )}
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
                    <label>Tool Scope</label>
                    <select
                      value={newSnipTool}
                      onChange={(e) => setNewSnipTool(e.target.value as ToolKind | 'all')}
                    >
                      <option value="all">All</option>
                      <option value="claude">Claude</option>
                      <option value="agy">AGY</option>
                      <option value="codex">Codex</option>
                      <option value="shell">Shell</option>
                    </select>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    type="text"
                    className="std-input"
                    style={{ flex: 1 }}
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
                  <button type="button" className="btn sm primary" onClick={handleAddSnippet}>
                    <Plus size={13} /> Add
                  </button>
                </div>
              </div>
            )}

            {activeTab === 'diagnostics' && (
              <div className="settings-section">
                <div className="settings-section-title">Detected Local CLI Binaries</div>
                {tools ? (
                  <div className="diag-list">
                    <div className="diag-row">
                      {tools.claude.found ? (
                        <CheckCircle2 size={14} color="var(--accent-shell)" />
                      ) : (
                        <XCircle size={14} color="var(--accent-danger)" />
                      )}
                      <div>
                        <div className="diag-name">Claude Code</div>
                        <div className="diag-path">
                          {tools.claude.found
                            ? `${tools.claude.version || 'Found'} · ${tools.claude.path}`
                            : 'Not found in PATH'}
                        </div>
                      </div>
                    </div>

                    <div className="diag-row">
                      {tools.agy.found ? (
                        <CheckCircle2 size={14} color="var(--accent-shell)" />
                      ) : (
                        <XCircle size={14} color="var(--accent-danger)" />
                      )}
                      <div>
                        <div className="diag-name">AGY (Antigravity)</div>
                        <div className="diag-path">
                          {tools.agy.found
                            ? `${tools.agy.version ? `v${tools.agy.version} · ` : ''}${tools.agy.path}`
                            : 'Not found in PATH'}
                        </div>
                      </div>
                    </div>

                    {tools.codex && (
                      <div className="diag-row">
                        {tools.codex.found ? (
                          <CheckCircle2 size={14} color="var(--accent-shell)" />
                        ) : (
                          <XCircle size={14} color="var(--accent-danger)" />
                        )}
                        <div>
                          <div className="diag-name">OpenAI Codex CLI</div>
                          <div className="diag-path">
                            {tools.codex.found
                              ? `${tools.codex.version || 'Found'} · ${tools.codex.path}`
                              : 'Not found in PATH (install: npm i -g @openai/codex)'}
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="diag-row">
                      <CheckCircle2 size={14} color="var(--accent-shell)" />
                      <div>
                        <div className="diag-name">Windows Shell</div>
                        <div className="diag-path">{tools.shell.path}</div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="settings-help">Checking environment...</div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="modal-footer">
          {saveError ? (
            <span className="inline-feedback err" style={{ margin: 0 }}>
              {saveError}
            </span>
          ) : (
            <span className="modal-version-tag">Vice Terminal · Zero-Token Native Wrapper</span>
          )}
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn" onClick={onClose}>
              Cancel
            </button>
            <button className="btn primary" onClick={handleSave} disabled={saving}>
              {saving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
