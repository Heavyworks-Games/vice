import React, { useEffect, useMemo, useRef, useState } from 'react';
import { hk, modKey } from '../shared/keys';
import { isWindowsHost } from '../shared/hostUi';
import {
  Bell,
  Check,
  CheckCircle2,
  Cpu,
  Keyboard,
  Loader2,
  Minus,
  Palette,
  Pencil,
  Plus,
  Search,
  Send,
  Settings,
  Sparkles,
  Trash2,
  Wand2,
  X,
  XCircle,
  Wrench,
} from 'lucide-react';
import type {
  AppSettings,
  PromptSnippet,
  TerminalThemeId,
  AgentTool,
  ToolAvailability,
  ToolKind,
} from '../shared/types';
import { isMaskedSecret } from '../shared/types';
import { getAllThemes, getTerminalTheme } from '../shared/themes';
import type { TerminalThemePreset } from '../shared/themes';
import './settings.css';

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

const SNIPPET_SCOPES: Array<{ value: ToolKind | 'all'; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'claude', label: 'Claude' },
  { value: 'agy', label: 'AGY' },
  { value: 'codex', label: 'Codex' },
  { value: 'shell', label: 'Shell' },
];

const THEME_CATEGORIES = [
  ['custom', 'Your Themes'],
  ['modern', 'Modern Minimal'],
  ['dark', 'Rich Dark'],
  ['light', 'Clean Light'],
] as const;

type SettingsTab = 'appearance' | 'system' | 'notifications' | 'snippets' | 'diagnostics';

interface SettingsModalProps {
  settings: AppSettings;
  tools: ToolAvailability | null;
  /** Offers to download a missing CLI (closes the settings). */
  onInstallTool: (tool: AgentTool) => void;
  /** Shows which other programs (Node.js, Git...) are missing (closes the settings). */
  onSetup: () => void;
  onClose: () => void;
  onSave: (patch: Partial<AppSettings>) => Promise<void>;
  onApplyThemeLive?: (themeId: TerminalThemeId) => void;
  /** Opens the Theme Maker drawer (closes Settings): a new theme, or `editingId` to edit one. */
  onOpenThemeMaker?: (editingId?: string) => void;
  onUpdateSnippetsLive?: (snippets: PromptSnippet[]) => void;
}

/** One setting row: label + helper text on the left, control on the right. */
interface RowDef {
  id: string;
  label: string;
  help?: string;
  /** Render the helper text in the mono face (paths, commands). */
  helpMono?: boolean;
  /** Extra words that should find this row in search. */
  keywords?: string;
  /** Control spans the full width below the label. */
  stacked?: boolean;
  /** Control only, no label column (previews, grids, lists). */
  bare?: boolean;
  disabled?: boolean;
  badge?: string;
  icon?: React.ReactNode;
  control: React.ReactNode;
}

interface SectionDef {
  id: string;
  tab: SettingsTab;
  title: string;
  description?: React.ReactNode;
  /** Render rows without the surrounding card (e.g. the theme gallery). */
  plain?: boolean;
  rows: RowDef[];
}

const controlId = (rowId: string) => `sx-${rowId}`;

/** First family in a CSS font stack, unquoted + lower-cased. */
const firstFamily = (stack: string) =>
  (stack.split(',')[0] || '').replace(/['"]/g, '').trim().toLowerCase();

const tokenize = (q: string) => q.toLowerCase().split(/\s+/).filter(Boolean);

const matchesTokens = (haystack: string, tokens: string[]) => {
  const h = haystack.toLowerCase();
  return tokens.every((t) => h.includes(t));
};

/** Accessible switch: role="switch" + aria-checked; Space / Enter toggle (native button). */
const Toggle: React.FC<{
  id?: string;
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: (next: boolean) => void;
}> = ({ id, checked, disabled, label, onChange }) => (
  <button
    type="button"
    id={id}
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    className={`sx-switch ${checked ? 'on' : ''}`}
    onClick={() => onChange(!checked)}
  />
);

function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  mono,
}: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (next: T) => void;
  label: string;
  mono?: boolean;
}) {
  return (
    <div className="sx-seg" role="radiogroup" aria-label={label}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            type="button"
            key={o.value || '__none'}
            role="radio"
            aria-checked={on}
            className={`sx-seg-item ${on ? 'on' : ''} ${mono && o.value ? 'mono' : ''}`}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

const SettingRow: React.FC<{ row: RowDef }> = ({ row }) => {
  if (row.bare) {
    return <div className="sx-row bare">{row.control}</div>;
  }
  return (
    <div
      className={`sx-row ${row.stacked ? 'stacked' : ''} ${row.disabled ? 'is-disabled' : ''}`}
    >
      <div className="sx-row-text">
        {row.icon && <span className="sx-row-icon">{row.icon}</span>}
        <div className="sx-row-copy">
          <label className="sx-row-label" htmlFor={controlId(row.id)}>
            {row.label}
            {row.badge && <span className="sx-badge">{row.badge}</span>}
          </label>
          {row.help && (
            <div className={`sx-row-help ${row.helpMono ? 'mono' : ''}`}>{row.help}</div>
          )}
        </div>
      </div>
      <div className="sx-row-control">{row.control}</div>
    </div>
  );
};

/** Miniature app mock (titlebar + sidebar + terminal) drawn from the theme's own colors. */
const ThemeCard: React.FC<{
  preset: TerminalThemePreset;
  selected: boolean;
  onSelect: () => void;
  /** Custom themes: pencil button that opens the Theme Maker. */
  onEdit?: () => void;
}> = ({ preset, selected, onSelect, onEdit }) => {
  const { ui, xterm: x } = preset;
  const fg = x.foreground || ui.textPrimary;
  const lines: Array<Array<[string | undefined, number]>> = [
    [
      [x.green, 24],
      [x.cyan, 14],
      [fg, 34],
    ],
    [
      [x.magenta, 12],
      [x.blue, 26],
      [fg, 20],
    ],
    [
      [x.yellow, 30],
      [x.brightBlack, 22],
    ],
    [
      [x.red, 10],
      [fg, 28],
    ],
  ];
  const card = (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      className={`sx-theme ${selected ? 'selected' : ''}`}
      onClick={onSelect}
      title={preset.name}
    >
      <span
        className="sx-theme-preview"
        style={{ background: ui.bgRoot, borderColor: ui.borderDefault }}
      >
        <span
          className="sx-tp-titlebar"
          style={{ background: ui.bgTitlebar, borderColor: ui.borderSubtle }}
        >
          <i style={{ background: ui.textMuted }} />
          <i style={{ background: ui.textMuted }} />
          <i style={{ background: ui.textMuted }} />
          <span className="sx-tp-tab" style={{ background: x.background || ui.bgPanel }}>
            <i style={{ background: ui.accentClaude }} />
          </span>
        </span>
        <span className="sx-tp-body">
          <span
            className="sx-tp-sidebar"
            style={{ background: ui.bgSidebar, borderColor: ui.borderSubtle }}
          >
            <span className="sx-tp-side active" style={{ background: ui.bgActive }}>
              <i style={{ background: ui.accentPrimary }} />
            </span>
            <span className="sx-tp-side" style={{ background: ui.textMuted }} />
            <span className="sx-tp-side short" style={{ background: ui.textMuted }} />
            <span className="sx-tp-side" style={{ background: ui.textMuted }} />
          </span>
          <span className="sx-tp-term" style={{ background: x.background || ui.bgPanel }}>
            {lines.map((line, i) => (
              <span key={i} className="sx-tp-line">
                {line.map(([color, w], j) => (
                  <i key={j} style={{ background: color || fg, width: `${w}%` }} />
                ))}
                {i === lines.length - 1 && (
                  <i
                    className="sx-tp-cursor"
                    style={{ background: x.cursor || ui.accentPrimary }}
                  />
                )}
              </span>
            ))}
          </span>
        </span>
      </span>
      <span className="sx-theme-meta">
        <span className="sx-theme-name">{preset.name}</span>
        <span className="sx-theme-dots" aria-hidden>
          {[ui.accentPrimary, ui.accentClaude, ui.accentShell].map((c, i) => (
            <i key={i} style={{ background: c }} />
          ))}
        </span>
      </span>
      {selected && (
        <span className="sx-theme-check" aria-hidden>
          <Check size={11} strokeWidth={3} />
        </span>
      )}
    </button>
  );
  if (!onEdit) return card;
  return (
    <div className="sx-theme-wrap">
      {card}
      <button type="button" className="sx-theme-edit" title="Edit in Theme Maker" onClick={onEdit}>
        <Pencil size={11} />
      </button>
    </div>
  );
};

export const SettingsModal: React.FC<SettingsModalProps> = ({
  settings,
  tools,
  onInstallTool,
  onSetup,
  onClose,
  onSave,
  onApplyThemeLive,
  onOpenThemeMaker,
  onUpdateSnippetsLive,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>('appearance');
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  // The main process never sends secrets in clear text: a stored webhook arrives as
  // SECRET_MASK + last 4 chars. Keep the input empty (mask shown as placeholder); leaving it empty
  // means "keep the stored URL", typing replaces it, "Clear" removes it.
  const storedWebhookMask = isMaskedSecret(settings.webhookUrl) ? settings.webhookUrl : '';

  // Snapshot of the draft as it was when the modal opened; drives "Unsaved changes".
  const [initial] = useState(() => ({
    fontSize: settings.fontSize,
    fontFamily: settings.fontFamily,
    smoothCursor: settings.smoothCursor !== false,
    paneInfoInStatusBar: settings.paneInfoInStatusBar !== false,
    claudeCommand: settings.claudeCommand,
    agyCommand: settings.agyCommand,
    codexCommand: settings.codexCommand || 'codex',
    shellPath: settings.shellPath,
    autoRestoreWorkspace: Boolean(settings.autoRestoreWorkspace),
    startWithWindows: Boolean(settings.startWithWindows),
    startMinimizedToTray: settings.startMinimizedToTray !== false,
    quakeShortcut: settings.quakeShortcut !== undefined ? settings.quakeShortcut : 'Alt+Space',
    autoReapIdleSessions: Boolean(settings.autoReapIdleSessions),
    idleReapMinutes: Math.max(1, Math.min(1440, Number(settings.idleReapMinutes) || 5)),
    uiScale: String(Number(settings.uiScale) > 0 ? Number(settings.uiScale) : 0),
    explorerContextMenu: settings.explorerContextMenu !== false,
    notifyOnWaiting: settings.notifyOnWaiting,
    notifyOnDone: settings.notifyOnDone,
    soundAlerts: Boolean(settings.soundAlerts),
    webhookUrl: storedWebhookMask ? '' : settings.webhookUrl || '',
    webhookOnWaiting: settings.webhookOnWaiting !== false,
    webhookOnDone: settings.webhookOnDone !== false,
  }));

  const [fontSize, setFontSize] = useState(initial.fontSize);
  const [fontFamily, setFontFamily] = useState(initial.fontFamily);
  const [theme, setTheme] = useState<TerminalThemeId>(settings.theme || 'obsidian');
  const [smoothCursor, setSmoothCursor] = useState(initial.smoothCursor);
  const [paneInfoInStatusBar, setPaneInfoInStatusBar] = useState(initial.paneInfoInStatusBar);

  const [claudeCommand, setClaudeCommand] = useState(initial.claudeCommand);
  const [agyCommand, setAgyCommand] = useState(initial.agyCommand);
  const [codexCommand, setCodexCommand] = useState(initial.codexCommand);
  const [shellPath, setShellPath] = useState(initial.shellPath);
  const [autoRestoreWorkspace, setAutoRestoreWorkspace] = useState(initial.autoRestoreWorkspace);
  const [startWithWindows, setStartWithWindows] = useState(initial.startWithWindows);
  const [startMinimizedToTray, setStartMinimizedToTray] = useState(initial.startMinimizedToTray);
  const [quakeShortcut, setQuakeShortcut] = useState(initial.quakeShortcut);
  const [autoReapIdleSessions, setAutoReapIdleSessions] = useState(initial.autoReapIdleSessions);
  const [idleReapMinutes, setIdleReapMinutes] = useState<number>(initial.idleReapMinutes);
  const [uiScale, setUiScale] = useState<string>(initial.uiScale);
  const [explorerContextMenu, setExplorerContextMenu] = useState(initial.explorerContextMenu);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [notifyOnWaiting, setNotifyOnWaiting] = useState(initial.notifyOnWaiting);
  const [notifyOnDone, setNotifyOnDone] = useState(initial.notifyOnDone);
  const [soundAlerts, setSoundAlerts] = useState(initial.soundAlerts);
  const [webhookUrl, setWebhookUrl] = useState(initial.webhookUrl);
  const [webhookCleared, setWebhookCleared] = useState(false);
  const hasStoredWebhook = Boolean(storedWebhookMask) && !webhookCleared;
  const [webhookOnWaiting, setWebhookOnWaiting] = useState(initial.webhookOnWaiting);
  const [webhookOnDone, setWebhookOnDone] = useState(initial.webhookOnDone);
  const [testingWebhook, setTestingWebhook] = useState(false);
  const [webhookTestResult, setWebhookTestResult] = useState<{ ok: boolean; msg: string } | null>(
    null
  );

  const [snippets, setSnippets] = useState<PromptSnippet[]>(settings.snippets);
  const [newSnipTitle, setNewSnipTitle] = useState('');
  const [newSnipContent, setNewSnipContent] = useState('');
  const [newSnipTool, setNewSnipTool] = useState<ToolKind | 'all'>('all');
  const [newSnipAutoSend, setNewSnipAutoSend] = useState(false);

  // Theme and snippets are applied + persisted live, so they never count as unsaved.
  const draft = {
    fontSize,
    fontFamily,
    smoothCursor,
    paneInfoInStatusBar,
    claudeCommand,
    agyCommand,
    codexCommand,
    shellPath,
    autoRestoreWorkspace,
    startWithWindows,
    startMinimizedToTray,
    quakeShortcut,
    autoReapIdleSessions,
    idleReapMinutes,
    uiScale,
    explorerContextMenu,
    notifyOnWaiting,
    notifyOnDone,
    soundAlerts,
    webhookUrl,
    webhookOnWaiting,
    webhookOnDone,
  };
  const isDirty =
    (Object.keys(initial) as Array<keyof typeof initial>).some((k) => draft[k] !== initial[k]) ||
    webhookCleared ||
    Boolean(newSnipTitle.trim() && newSnipContent.trim());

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
          ...(newSnipAutoSend ? { autoSend: true } : {}),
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
        uiScale: Number(uiScale) || 0,
        explorerContextMenu,
        fontFamily,
        theme,
        smoothCursor,
        paneInfoInStatusBar,
        claudeCommand: claudeCommand.trim() || 'claude',
        agyCommand: agyCommand.trim() || 'agy',
        codexCommand: codexCommand.trim() || 'codex',
        shellPath: shellPath.trim() || (isWindowsHost() ? 'powershell.exe' : ''),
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

  // Keyboard: Ctrl+S saves, Ctrl+F focuses search, Esc clears search first, then closes.
  const saveRef = useRef(handleSave);
  saveRef.current = handleSave;
  const queryRef = useRef(query);
  queryRef.current = query;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = modKey(e);
      if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void saveRef.current();
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
        return;
      }
      if (e.key === 'Escape') {
        if (queryRef.current) {
          e.preventDefault();
          setQuery('');
          return;
        }
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    searchRef.current?.focus();
  }, []);

  const isSearching = query.trim().length > 0;

  useEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [activeTab, isSearching]);

  const handleAddSnippet = () => {
    if (!newSnipTitle.trim() || !newSnipContent.trim()) return;
    const next: PromptSnippet[] = [
      ...snippets,
      {
        id: `snip-${Date.now()}`,
        title: newSnipTitle.trim(),
        content: newSnipContent.trim(),
        tool: newSnipTool,
        ...(newSnipAutoSend ? { autoSend: true } : {}),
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

  const handleSnippetAutoSend = (id: string, autoSend: boolean) => {
    const next = snippets.map((x) => {
      if (x.id !== id) return x;
      const { autoSend: _old, ...rest } = x;
      return autoSend ? { ...rest, autoSend: true } : rest;
    });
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
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const allThemes = useMemo(() => getAllThemes(), [settings.customThemes]);
  const tokens = tokenize(query);

  const navItems: Array<{ id: SettingsTab; label: string; icon: React.ReactNode }> = [
    { id: 'appearance', label: 'Appearance', icon: <Palette size={14} /> },
    { id: 'system', label: 'System & Hotkeys', icon: <Keyboard size={14} /> },
    { id: 'notifications', label: 'Alerts & Webhooks', icon: <Bell size={14} /> },
    { id: 'snippets', label: 'Quick Prompts', icon: <Sparkles size={14} /> },
    { id: 'diagnostics', label: 'CLI Diagnostics', icon: <Cpu size={14} /> },
  ];
  const tabLabel = (tab: SettingsTab) => navItems.find((n) => n.id === tab)?.label || '';

  /* ------------------------------ Controls ------------------------------ */

  const fontPct = ((fontSize - 10) / (24 - 10)) * 100;
  const fontSizeControl = (
    <div className="sx-stepper">
      <button
        type="button"
        className="sx-step-btn"
        aria-label="Decrease font size"
        disabled={fontSize <= 10}
        onClick={() => setFontSize((v) => Math.max(10, v - 1))}
      >
        <Minus size={12} />
      </button>
      <input
        id={controlId('font-size')}
        type="range"
        className="sx-range"
        min={10}
        max={24}
        step={1}
        value={fontSize}
        aria-valuetext={`${fontSize} pixels`}
        onChange={(e) => setFontSize(Number(e.target.value))}
        style={{ ['--sx-pct' as string]: `${fontPct}%` } as React.CSSProperties}
      />
      <button
        type="button"
        className="sx-step-btn"
        aria-label="Increase font size"
        disabled={fontSize >= 24}
        onClick={() => setFontSize((v) => Math.min(24, v + 1))}
      >
        <Plus size={12} />
      </button>
      <span className="sx-value">{fontSize}px</span>
    </div>
  );

  const activeFamily = firstFamily(fontFamily);
  const fontPicker = (
    <div className="sx-font-grid" role="radiogroup" aria-label="Font family presets">
      {FONT_PRESETS.map((preset) => {
        const on = fontFamily === preset.value || activeFamily === firstFamily(preset.value);
        return (
          <button
            type="button"
            key={preset.label}
            role="radio"
            aria-checked={on}
            className={`sx-font-opt ${on ? 'on' : ''}`}
            onClick={() => setFontFamily(preset.value)}
          >
            <span className="sx-font-name" style={{ fontFamily: preset.value }}>
              {preset.label}
            </span>
            <span className="sx-font-sample" style={{ fontFamily: preset.value }}>
              {'=> 0O 1lI {} != ~/'}
            </span>
            {on && (
              <span className="sx-check" aria-hidden>
                <Check size={10} strokeWidth={3} />
              </span>
            )}
          </button>
        );
      })}
    </div>
  );

  const terminalPreview = (
    <div
      className="sx-term-preview"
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
          className="preview-caret sx-caret-blink"
          style={{ background: previewTheme.cursor || '#548af7' }}
        />
      </div>
    </div>
  );

  const themeNameMatches = isSearching
    ? allThemes.filter((t) => matchesTokens(t.name, tokens))
    : [];
  const visibleThemes = themeNameMatches.length > 0 ? themeNameMatches : allThemes;
  const themeGallery = (
    <div className="sx-theme-groups">
      {THEME_CATEGORIES.map(([catKey, catLabel]) => {
        const items = visibleThemes.filter((t) => t.category === catKey);
        const isCustom = catKey === 'custom';
        if (items.length === 0 && !(isCustom && onOpenThemeMaker && !isSearching)) return null;
        return (
          <div key={catKey} className="sx-theme-group">
            <div className="sx-theme-group-head">
              <span>{catLabel}</span>
              <span className="sx-theme-count">{items.length}</span>
            </div>
            <div className="sx-theme-grid" role="radiogroup" aria-label={`${catLabel} themes`}>
              {isCustom && onOpenThemeMaker && (
                <button type="button" className="sx-theme sx-theme-create" onClick={() => onOpenThemeMaker()}>
                  <span className="sx-theme-create-art">
                    <Wand2 size={20} />
                  </span>
                  <span className="sx-theme-meta">
                    <span className="sx-theme-name">Create theme</span>
                  </span>
                </button>
              )}
              {items.map((preset) => (
                <ThemeCard
                  key={preset.id}
                  preset={preset}
                  selected={theme === preset.id}
                  onSelect={() => {
                    setTheme(preset.id);
                    onApplyThemeLive?.(preset.id);
                  }}
                  onEdit={isCustom && onOpenThemeMaker ? () => onOpenThemeMaker(preset.id) : undefined}
                />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );

  const textInput = (
    rowId: string,
    value: string,
    onChange: (v: string) => void,
    opts: { placeholder?: string; mono?: boolean; disabled?: boolean } = {}
  ) => (
    <input
      id={controlId(rowId)}
      type="text"
      className={`sx-input ${opts.mono ? 'mono' : ''}`}
      value={value}
      placeholder={opts.placeholder}
      disabled={opts.disabled}
      spellCheck={false}
      onChange={(e) => onChange(e.target.value)}
    />
  );

  const toggle = (
    rowId: string,
    label: string,
    checked: boolean,
    onChange: (v: boolean) => void,
    disabled?: boolean
  ) => (
    <Toggle
      id={controlId(rowId)}
      label={label}
      checked={checked}
      disabled={disabled}
      onChange={onChange}
    />
  );

  const webhookControl = (
    <>
      <div className="sx-inline-group">
        <input
          id={controlId('webhook-url')}
          type="text"
          className="sx-input mono grow"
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
          {testingWebhook ? <Loader2 size={12} className="spin" /> : <Send size={12} />}
          Test
        </button>
      </div>
      {webhookTestResult && (
        <div className={`inline-feedback ${webhookTestResult.ok ? 'ok' : 'err'}`}>
          {webhookTestResult.msg}
        </div>
      )}
    </>
  );

  const diagTools: Array<{ id: string; name: string; found: boolean; detail: string; install?: AgentTool }> = tools
    ? [
        {
          id: 'diag-claude',
          name: 'Claude Code',
          install: 'claude',
          found: tools.claude.found,
          detail: tools.claude.found
            ? `${tools.claude.version || 'Found'} · ${tools.claude.path}`
            : 'Not found in PATH',
        },
        {
          id: 'diag-agy',
          name: 'AGY (Antigravity)',
          install: 'agy',
          found: tools.agy.found,
          detail: tools.agy.found
            ? `${tools.agy.version ? `v${tools.agy.version} · ` : ''}${tools.agy.path}`
            : 'Not found in PATH',
        },
        ...(tools.codex
          ? [
              {
                id: 'diag-codex',
                name: 'OpenAI Codex CLI',
                install: 'codex' as const,
                found: tools.codex.found,
                detail: tools.codex.found
                  ? `${tools.codex.version || 'Found'} · ${tools.codex.path}`
                  : 'Not found in PATH',
              },
            ]
          : []),
        { id: 'diag-shell', name: 'Shell', found: true, detail: tools.shell.path },
      ]
    : [];

  /* ------------------------------ Sections ------------------------------ */

  const sections: SectionDef[] = [
    {
      id: 'typography',
      tab: 'appearance',
      title: 'Typography',
      description: 'Terminal font, size and cursor feel.',
      rows: [
        {
          id: 'ui-scale',
          label: 'Interface scale',
          help: 'Zooms the whole app: sidebar, tabs, menus and dialogs. Auto enlarges it on 4K / high-resolution displays. Terminal text follows Font size.',
          keywords: 'ui zoom scale 4k hidpi dpi bigger smaller text size interface readability',
          control: (
            <Segmented
              label="Interface scale"
              value={uiScale}
              onChange={setUiScale}
              options={[
                { value: '0', label: 'Auto' },
                { value: '0.9', label: '90%' },
                { value: '1', label: '100%' },
                { value: '1.1', label: '110%' },
                { value: '1.25', label: '125%' },
                { value: '1.4', label: '140%' },
                { value: '1.5', label: '150%' },
              ]}
            />
          ),
        },
        {
          id: 'font-size',
          label: 'Font size',
          help: 'Applies to every terminal pane (10–24 px).',
          keywords: 'text zoom scale px bigger smaller',
          control: fontSizeControl,
        },
        {
          id: 'font-family',
          label: 'Font family',
          help: 'Each preset is rendered in its own face. Nerd Fonts include prompt glyphs.',
          keywords:
            'typeface mono monospace nerd preset cascadia jetbrains fira consolas meslo caskaydia',
          stacked: true,
          control: fontPicker,
        },
        {
          id: 'font-stack',
          label: 'Custom font stack',
          help: 'Any CSS font-family list; the first installed font wins.',
          keywords: 'css family fallback custom font',
          control: textInput('font-stack', fontFamily, setFontFamily, { mono: true }),
        },
        {
          id: 'font-preview',
          label: 'Preview',
          keywords: 'sample preview font size',
          bare: true,
          control: terminalPreview,
        },
        {
          id: 'smooth-cursor',
          label: 'Smooth cursor & scrolling',
          help: 'Animate the caret and smooth-scroll the terminal buffer.',
          keywords: 'animation caret blink scroll',
          control: toggle(
            'smooth-cursor',
            'Smooth cursor and scrolling',
            smoothCursor,
            setSmoothCursor
          ),
        },
        {
          id: 'pane-info-statusbar',
          label: 'Pane details in the status bar',
          help: "The focused tab's account, git branch, context meter, Prompts and Find sit in the bottom status bar, so the tab bar keeps its room for tabs. Off: they sit next to the tabs.",
          keywords: 'tab bar tabs status bar context meter prompts branch chips space crowded',
          control: toggle('pane-info-statusbar', 'Pane details in the status bar', paneInfoInStatusBar, setPaneInfoInStatusBar),
        },
      ],
    },
    {
      id: 'theme',
      tab: 'appearance',
      title: 'Theme',
      description: `${allThemes.length} interface + terminal themes. Selecting one applies it instantly.`,
      plain: true,
      rows: [
        {
          id: 'theme-gallery',
          label: 'Theme',
          keywords: `color colour scheme palette dark light mode appearance ${allThemes
            .map((t) => t.name)
            .join(' ')}`,
          bare: true,
          control: themeGallery,
        },
      ],
    },
    {
      id: 'hotkey',
      tab: 'system',
      title: 'Global hotkey',
      description: 'Summon or hide Vice instantly from any app.',
      rows: [
        {
          id: 'quake-shortcut',
          label: 'Quake toggle shortcut',
          help: 'Electron accelerator, e.g. Alt+Space. Leave blank to disable.',
          keywords: 'hotkey keyboard summon hide accelerator quake global',
          control: textInput('quake-shortcut', quakeShortcut, setQuakeShortcut, {
            mono: true,
            placeholder: 'Disabled',
          }),
        },
        {
          id: 'quake-presets',
          label: 'Presets',
          help: 'Common choices that rarely clash with other apps.',
          keywords: 'hotkey shortcut alt space ctrl backtick disable',
          control: (
            <Segmented
              label="Hotkey presets"
              value={QUAKE_PRESETS.includes(quakeShortcut) ? quakeShortcut : '__custom'}
              options={QUAKE_PRESETS.map((p) => ({ value: p, label: p || 'Off' }))}
              onChange={(v) => setQuakeShortcut(v)}
              mono
            />
          ),
        },
      ],
    },
    {
      id: 'startup',
      tab: 'system',
      title: 'Startup & workspace',
      description: 'What happens when you sign in and when Vice launches.',
      rows: [
        {
          id: 'start-with-windows',
          label: isWindowsHost() ? 'Start with Windows' : 'Start at login',
          help: 'Launch Vice automatically when you sign in.',
          keywords: 'boot login autostart launch startup',
          control: toggle(
            'start-with-windows',
            isWindowsHost() ? 'Start with Windows' : 'Start at login',
            startWithWindows,
            setStartWithWindows
          ),
        },
        {
          id: 'start-minimized',
          label: 'Start minimized to tray',
          help: startWithWindows
            ? 'Stay in the system tray at sign-in until summoned.'
            : `Requires “${isWindowsHost() ? 'Start with Windows' : 'Start at login'}”.`,
          keywords: 'tray hidden background minimized startup',
          disabled: !startWithWindows,
          control: toggle(
            'start-minimized',
            'Start minimized to tray',
            startMinimizedToTray,
            setStartMinimizedToTray,
            !startWithWindows
          ),
        },
        ...(isWindowsHost() ? [{
          id: 'explorer-menu',
          label: 'Explorer right-click menu',
          help: 'Right-click a folder → Vice ▸ Claude / Codex / AGY / Shell. Brings the running (tray) Vice to front, or starts it, and opens that CLI in the folder. Windows 11: shown in the new menu when the installer set up the Explorer package, otherwise under “Show more options”.',
          keywords: 'explorer context menu right click folder open here shell integration windows',
          control: toggle(
            'explorer-menu',
            'Explorer right-click menu',
            explorerContextMenu,
            setExplorerContextMenu
          ),
        }] : []),
        {
          id: 'auto-restore',
          label: 'Restore open sessions',
          help: 'Reopen the tabs and panes you had open on the last launch.',
          keywords: 'workspace restore sessions tabs reopen launch',
          control: toggle(
            'auto-restore',
            'Restore open sessions',
            autoRestoreWorkspace,
            setAutoRestoreWorkspace
          ),
        },
      ],
    },
    {
      id: 'ram',
      tab: 'system',
      title: 'Memory guard',
      description:
        'Sessions you close while they are still running keep living in the background (Sidebar → Active). Optionally terminate them once idle. Open tabs are never touched; chat history stays saved.',
      rows: [
        {
          id: 'auto-reap',
          label: 'Auto-terminate idle background sessions',
          help: 'Only affects closed sessions that are still running.',
          keywords: 'ram memory reaper kill idle background terminate',
          control: toggle(
            'auto-reap',
            'Auto-terminate idle background sessions',
            autoReapIdleSessions,
            setAutoReapIdleSessions
          ),
        },
        {
          id: 'idle-minutes',
          label: 'Idle time before terminating',
          help: 'Between 1 and 1440 minutes.',
          keywords: 'ram memory reaper idle minutes timeout',
          disabled: !autoReapIdleSessions,
          control: (
            <span className="sx-affix">
              <input
                id={controlId('idle-minutes')}
                type="number"
                className="sx-input"
                min={1}
                max={1440}
                step={1}
                value={idleReapMinutes}
                disabled={!autoReapIdleSessions}
                onChange={(e) => setIdleReapMinutes(Number(e.target.value))}
              />
              <span className="sx-affix-suffix">min</span>
            </span>
          ),
        },
      ],
    },
    {
      id: 'cli',
      tab: 'system',
      title: 'CLI commands',
      description: 'Executables used when launching new sessions — a name on PATH or a full path.',
      rows: [
        {
          id: 'cmd-claude',
          label: 'Claude command',
          keywords: 'cli binary executable path claude code',
          control: textInput('cmd-claude', claudeCommand, setClaudeCommand, {
            mono: true,
            placeholder: 'claude',
          }),
        },
        {
          id: 'cmd-agy',
          label: 'AGY command',
          keywords: 'cli binary executable path antigravity',
          control: textInput('cmd-agy', agyCommand, setAgyCommand, {
            mono: true,
            placeholder: 'agy',
          }),
        },
        {
          id: 'cmd-codex',
          label: 'Codex command',
          keywords: 'cli binary executable path openai',
          control: textInput('cmd-codex', codexCommand, setCodexCommand, {
            mono: true,
            placeholder: 'codex',
          }),
        },
        {
          id: 'cmd-shell',
          label: 'Default shell',
          keywords: 'cli powershell pwsh cmd bash shell path terminal',
          control: textInput('cmd-shell', shellPath, setShellPath, {
            mono: true,
            placeholder: isWindowsHost() ? 'powershell.exe' : 'Your login shell',
          }),
        },
      ],
    },
    {
      id: 'desktop-alerts',
      tab: 'notifications',
      title: 'Desktop & audio alerts',
      description: 'Get pinged when an agent needs you, without watching the terminal.',
      rows: [
        {
          id: 'notify-waiting',
          label: 'Notify when an agent waits',
          help: 'Desktop notification when approval or input is needed.',
          keywords: 'notification toast approval input waiting alert',
          control: toggle(
            'notify-waiting',
            'Notify when an agent waits',
            notifyOnWaiting,
            setNotifyOnWaiting
          ),
        },
        {
          id: 'notify-done',
          label: 'Notify when a run finishes',
          help: 'Desktop notification when a long background run completes.',
          keywords: 'notification toast done finished complete alert',
          control: toggle(
            'notify-done',
            'Notify when a run finishes',
            notifyOnDone,
            setNotifyOnDone
          ),
        },
        {
          id: 'sound-alerts',
          label: 'Sound alerts',
          help: 'Play a soft chime when an agent needs input or completes.',
          keywords: 'audio chime sound beep alert',
          control: toggle('sound-alerts', 'Sound alerts', soundAlerts, setSoundAlerts),
        },
      ],
    },
    {
      id: 'webhook',
      tab: 'notifications',
      title: 'Webhook alerts',
      description: (
        <>
          Discord Webhook, Slack Incoming Webhook, or Telegram Bot API URL (
          <code>https://api.telegram.org/bot&lt;TOKEN&gt;/sendMessage?chat_id=&lt;ID&gt;</code>).
          The payload format is detected automatically.
        </>
      ),
      rows: [
        {
          id: 'webhook-url',
          label: 'Webhook URL',
          help: hasStoredWebhook
            ? 'A webhook is saved. Leave empty to keep it, or type to replace it.'
            : webhookCleared
              ? 'The saved webhook will be removed when you save.'
              : 'Stored encrypted on this PC.',
          keywords: 'discord slack telegram url webhook test bot',
          stacked: true,
          control: webhookControl,
        },
        {
          id: 'webhook-waiting',
          label: 'Send when waiting for approval',
          keywords: 'webhook discord slack telegram waiting approval',
          control: toggle(
            'webhook-waiting',
            'Send webhook when waiting for approval',
            webhookOnWaiting,
            setWebhookOnWaiting
          ),
        },
        {
          id: 'webhook-done',
          label: 'Send when a run finishes',
          keywords: 'webhook discord slack telegram done finished',
          control: toggle(
            'webhook-done',
            'Send webhook when a run finishes',
            webhookOnDone,
            setWebhookOnDone
          ),
        },
      ],
    },
    {
      id: 'snippets-saved',
      tab: 'snippets',
      title: 'Saved prompts',
      description:
        hk('Saved immediately — use them from any terminal header\'s Prompts menu or Ctrl+K. 0 extra tokens.'),
      rows:
        snippets.length === 0
          ? [
              {
                id: 'snippets-empty',
                label: 'No snippets',
                keywords: 'snippet prompt command',
                bare: true,
                control: <div className="sx-empty-inline">No snippets saved yet.</div>,
              },
            ]
          : snippets.map((s) => ({
              id: `snip-${s.id}`,
              label: s.title,
              help: s.content,
              helpMono: true,
              badge: s.tool,
              keywords: `snippet prompt command ${s.tool} send auto enter`,
              control: (
                <div className="sx-inline-group sx-snip-actions">
                  <span className="sx-snip-send-label">Send</span>
                  {toggle(`snip-send-${s.id}`, `Send ${s.title} right away`, Boolean(s.autoSend), (v) =>
                    handleSnippetAutoSend(s.id, v)
                  )}
                  <button
                    type="button"
                    className="icon-btn danger"
                    onClick={() => handleDeleteSnippet(s.id)}
                    title="Delete snippet"
                    aria-label={`Delete snippet ${s.title}`}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ),
            })),
    },
    {
      id: 'snippets-new',
      tab: 'snippets',
      title: 'New prompt',
      description: 'Press Enter in the text field to add it.',
      rows: [
        {
          id: 'snip-title',
          label: 'Title',
          keywords: 'snippet prompt new add name',
          control: textInput('snip-title', newSnipTitle, setNewSnipTitle, {
            placeholder: 'e.g. Run Tests',
          }),
        },
        {
          id: 'snip-scope',
          label: 'Tool scope',
          help: 'Which terminals list this prompt.',
          keywords: 'snippet prompt scope tool claude agy codex shell',
          control: (
            <Segmented
              label="Tool scope"
              value={newSnipTool}
              options={SNIPPET_SCOPES}
              onChange={setNewSnipTool}
            />
          ),
        },
        {
          id: 'snip-autosend',
          label: 'Send right away',
          help: 'Press Enter after pasting, so the agent starts at once. Off: it is only typed into the prompt for you to edit. Shift+click a prompt in the menu does the other one.',
          keywords: 'snippet prompt send submit enter auto immediately right away',
          control: toggle('snip-autosend', 'Send right away', newSnipAutoSend, setNewSnipAutoSend),
        },
        {
          id: 'snip-content',
          label: 'Text or /command',
          keywords: 'snippet prompt content text command add',
          stacked: true,
          control: (
            <div className="sx-inline-group">
              <input
                id={controlId('snip-content')}
                type="text"
                className="sx-input mono grow"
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
              <button
                type="button"
                className="btn sm primary"
                onClick={handleAddSnippet}
                disabled={!newSnipTitle.trim() || !newSnipContent.trim()}
              >
                <Plus size={13} /> Add
              </button>
            </div>
          ),
        },
      ],
    },
    {
      id: 'diag',
      tab: 'diagnostics',
      title: 'Detected CLI binaries',
      description: 'Tools found on this PC. Fix paths under System & Hotkeys → CLI commands.',
      rows: tools
        ? diagTools.map((t) => ({
            id: t.id,
            label: t.name,
            help: t.detail,
            helpMono: true,
            keywords: 'diagnostics path version installed binary cli',
            icon: t.found ? (
              <CheckCircle2 size={15} color="var(--accent-shell)" />
            ) : (
              <XCircle size={15} color="var(--accent-danger)" />
            ),
            control: !t.found && t.install ? (
              <button className="btn" onClick={() => onInstallTool(t.install as AgentTool)}>
                Install
              </button>
            ) : (
              <span className={`sx-pill ${t.found ? 'ok' : 'err'}`}>
                {t.found ? 'Found' : 'Missing'}
              </span>
            ),
          })).concat({
            id: 'diag-setup',
            label: 'Other programs',
            help: 'Node.js, Git, .NET and Python, which agents and modules use.',
            helpMono: false,
            keywords: 'diagnostics node git dotnet python install setup requirements',
            icon: <Wrench size={15} />,
            control: (
              <button className="btn" onClick={onSetup}>
                Check
              </button>
            ),
          })
        : [
            {
              id: 'diag-loading',
              label: 'Checking environment',
              keywords: 'diagnostics',
              bare: true,
              control: (
                <div className="sx-empty-inline">
                  <Loader2 size={13} className="spin" /> Checking environment...
                </div>
              ),
            },
          ],
    },
  ];

  const rowMatches = (s: SectionDef, r: RowDef) =>
    matchesTokens(
      [tabLabel(s.tab), s.title, r.label, r.help || '', r.keywords || '', r.badge || ''].join(' '),
      tokens
    );

  const visibleSections: SectionDef[] = isSearching
    ? sections
        .map((s) => ({ ...s, rows: s.rows.filter((r) => rowMatches(s, r)) }))
        .filter((s) => s.rows.length > 0)
    : sections.filter((s) => s.tab === activeTab);

  const matchCountByTab = (tab: SettingsTab) =>
    visibleSections.filter((s) => s.tab === tab).reduce((n, s) => n + s.rows.length, 0);

  const renderSection = (s: SectionDef) => (
    <section key={s.id} className="sx-section" aria-labelledby={`sx-sec-${s.id}`}>
      <header className="sx-section-head">
        {isSearching && <div className="sx-crumb">{tabLabel(s.tab)}</div>}
        <h4 id={`sx-sec-${s.id}`}>{s.title}</h4>
        {s.description && <p>{s.description}</p>}
      </header>
      {s.plain ? (
        s.rows.map((r) => <React.Fragment key={r.id}>{r.control}</React.Fragment>)
      ) : (
        <div className="sx-card">
          {s.rows.map((r) => (
            <SettingRow key={r.id} row={r} />
          ))}
        </div>
      )}
    </section>
  );

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="modal-card settings-modal sx-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-header sx-header">
          <div className="sx-header-title">
            <span className="sx-header-icon">
              <Settings size={14} />
            </span>
            <h3>Settings</h3>
          </div>
          <div className="sx-search">
            <Search size={13} className="sx-search-icon" />
            <input
              ref={searchRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search settings"
              aria-label="Search settings"
              spellCheck={false}
            />
            {query ? (
              <button
                type="button"
                className="sx-search-clear"
                aria-label="Clear search"
                onClick={() => {
                  setQuery('');
                  searchRef.current?.focus();
                }}
              >
                <X size={12} />
              </button>
            ) : (
              <kbd className="sx-kbd">{hk('Ctrl F')}</kbd>
            )}
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close settings">
            <X size={15} />
          </button>
        </div>

        <div className="settings-layout">
          <nav className="settings-nav" aria-label="Settings sections">
            {navItems.map((t) => {
              const count = isSearching ? matchCountByTab(t.id) : 0;
              const current = !isSearching && activeTab === t.id;
              return (
                <button
                  key={t.id}
                  className={`settings-nav-item ${current ? 'active' : ''} ${
                    isSearching && count === 0 ? 'sx-nav-dim' : ''
                  }`}
                  aria-current={current ? 'page' : undefined}
                  onClick={() => {
                    setQuery('');
                    setActiveTab(t.id);
                  }}
                >
                  {t.icon}
                  <span>{t.label}</span>
                  {isSearching && count > 0 && <span className="sx-nav-count">{count}</span>}
                </button>
              );
            })}
            <div className="sx-nav-foot">Vice · Zero-Token Native Wrapper</div>
          </nav>

          <div className="settings-content" ref={contentRef}>
            {isSearching ? (
              <div className="sx-page-head">
                <h2>Search results</h2>
                <p>
                  {visibleSections.length > 0
                    ? `${visibleSections.reduce((n, s) => n + s.rows.length, 0)} matching settings`
                    : ''}
                </p>
              </div>
            ) : (
              <div className="sx-page-head">
                <h2>{tabLabel(activeTab)}</h2>
              </div>
            )}

            {visibleSections.length > 0 ? (
              visibleSections.map(renderSection)
            ) : (
              <div className="sx-empty">
                <Search size={20} />
                <div className="sx-empty-title">No settings match “{query.trim()}”</div>
                <div className="sx-empty-sub">
                  Try another word, or press <kbd className="sx-kbd">Esc</kbd> to clear.
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="modal-footer sx-footer">
          {saveError ? (
            <span className="inline-feedback err" style={{ margin: 0 }}>
              {saveError}
            </span>
          ) : isDirty ? (
            <span className="sx-footer-status" role="status">
              <span className="sx-dirty-dot" /> Unsaved changes
            </span>
          ) : (
            <span className="sx-footer-hint">
              <span>
                <kbd className="sx-kbd">{hk('Ctrl S')}</kbd> save
              </span>
              <span>
                <kbd className="sx-kbd">Esc</kbd> close
              </span>
            </span>
          )}
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn" onClick={onClose}>
              Cancel
            </button>
            <button className="btn primary" onClick={handleSave} disabled={saving}>
              {saving ? (
                <>
                  <Loader2 size={13} className="spin" /> Saving...
                </>
              ) : (
                'Save Changes'
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
