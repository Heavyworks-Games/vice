import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ClipboardCopy, Copy, FileDown, RotateCcw, Trash2, Wand2, X } from 'lucide-react';
import type { TerminalThemePreset, ThemeUiTokens } from '../shared/themes';
import {
  alphaOf,
  completeXterm,
  contrastRatio,
  customThemeToPreset,
  exportThemeJson,
  generateFromSeeds,
  importThemeJson,
  MAX_THEME_NAME,
  newCustomThemeId,
  parseColor,
  formatColor,
  seedsFromPreset,
  toHex6,
  withAlpha,
} from '../shared/customThemes';
import type { CustomThemeDef, ThemeSeeds, UiColorKey, XtermColorKey } from '../shared/customThemes';
import type { CustomThemeId } from '../shared/types';
import './theme-editor.css';

export interface ThemeEditorProps {
  /** Existing custom theme to edit; omitted = a new theme started from `base`. */
  editing?: CustomThemeDef;
  base: TerminalThemePreset;
  themes: TerminalThemePreset[];
  /** Live preview of the draft across the whole app (null = stop previewing). */
  onPreview: (preset: TerminalThemePreset | null) => void;
  onSave: (theme: CustomThemeDef) => Promise<void> | void;
  onDelete?: (id: CustomThemeId) => Promise<void> | void;
  onClose: () => void;
}

type Mode = 'simple' | 'advanced';

const SEED_FIELDS: Array<{ key: Exclude<keyof ThemeSeeds, 'isLight'>; label: string; help: string }> = [
  { key: 'background', label: 'Background', help: 'Window, sidebar and terminal surfaces are built from it.' },
  { key: 'text', label: 'Text', help: 'Primary text; secondary text, muted text and borders follow.' },
  { key: 'accent', label: 'Accent', help: 'Selection, focus rings, primary buttons, the cursor.' },
  { key: 'claude', label: 'Claude', help: 'Claude tabs and badges.' },
  { key: 'success', label: 'Success / shell', help: 'Shell tabs, “done” states, terminal green.' },
  { key: 'danger', label: 'Danger', help: 'Errors, close buttons, terminal red.' },
];

const UI_GROUPS: Array<{ title: string; keys: Array<[UiColorKey, string]> }> = [
  {
    title: 'Surfaces',
    keys: [
      ['bgRoot', 'Window'],
      ['bgTitlebar', 'Title bar'],
      ['bgSidebar', 'Sidebar'],
      ['bgPanel', 'Panels'],
      ['bgElevated', 'Menus & cards'],
      ['bgHover', 'Hover'],
      ['bgActive', 'Selected'],
      ['bgGridGap', 'Pane gaps'],
    ],
  },
  {
    title: 'Text & borders',
    keys: [
      ['textPrimary', 'Text'],
      ['textSecondary', 'Secondary text'],
      ['textMuted', 'Muted text'],
      ['borderSubtle', 'Subtle border'],
      ['borderDefault', 'Border'],
      ['borderStrong', 'Strong border'],
    ],
  },
  {
    title: 'Accents',
    keys: [
      ['accentPrimary', 'Accent'],
      ['accentPrimarySoft', 'Accent (soft)'],
      ['btnPrimaryText', 'Text on accent'],
      ['accentClaude', 'Claude'],
      ['accentAgy', 'AGY'],
      ['accentShell', 'Shell / success'],
      ['accentDanger', 'Danger'],
    ],
  },
];

const XTERM_BASE: Array<[XtermColorKey, string]> = [
  ['background', 'Background'],
  ['foreground', 'Foreground'],
  ['cursor', 'Cursor'],
  ['cursorAccent', 'Cursor text'],
  ['selectionBackground', 'Selection'],
];
const ANSI: Array<[XtermColorKey, XtermColorKey, string]> = [
  ['black', 'brightBlack', 'Black'],
  ['red', 'brightRed', 'Red'],
  ['green', 'brightGreen', 'Green'],
  ['yellow', 'brightYellow', 'Yellow'],
  ['blue', 'brightBlue', 'Blue'],
  ['magenta', 'brightMagenta', 'Magenta'],
  ['cyan', 'brightCyan', 'Cyan'],
  ['white', 'brightWhite', 'White'],
];

/** One color: native picker + optional opacity + editable text value. */
const ColorField: React.FC<{
  label: string;
  value: string;
  onChange: (v: string) => void;
  help?: string;
  alpha?: boolean;
  compact?: boolean;
}> = ({ label, value, onChange, help, alpha, compact }) => {
  const [text, setText] = useState(value);
  const editingText = useRef(false);
  useEffect(() => {
    if (!editingText.current) setText(value);
  }, [value]);
  const a = alphaOf(value);
  const valid = parseColor(text) !== null;
  return (
    <div className={`tm-color ${compact ? 'compact' : ''}`} title={help}>
      <label className="tm-swatch" style={{ ['--sw' as string]: value }}>
        <input
          type="color"
          value={toHex6(value)}
          aria-label={label}
          onChange={(e) => {
            const c = parseColor(e.target.value)!;
            onChange(formatColor({ ...c, a }));
          }}
        />
      </label>
      {!compact && (
        <div className="tm-color-main">
          <span className="tm-color-label">{label}</span>
          {help && <span className="tm-color-help">{help}</span>}
        </div>
      )}
      {alpha && !compact && (
        <input
          className="tm-alpha"
          type="range"
          min={0}
          max={100}
          value={Math.round(a * 100)}
          title={`Opacity ${Math.round(a * 100)}%`}
          aria-label={`${label} opacity`}
          onChange={(e) => onChange(withAlpha(value, Number(e.target.value) / 100))}
        />
      )}
      {!compact && (
        <input
          className={`tm-hex ${valid ? '' : 'invalid'}`}
          value={text}
          spellCheck={false}
          aria-label={`${label} value`}
          onFocus={() => (editingText.current = true)}
          onBlur={() => {
            editingText.current = false;
            setText(value);
          }}
          onChange={(e) => {
            setText(e.target.value);
            const c = parseColor(e.target.value);
            if (c) onChange(formatColor(c));
          }}
        />
      )}
    </div>
  );
};

function grade(ratio: number, min: number): 'good' | 'ok' | 'bad' {
  if (ratio >= Math.max(min, 4.5) + 2) return 'good';
  if (ratio >= min) return 'ok';
  return 'bad';
}

export const ThemeEditor: React.FC<ThemeEditorProps> = ({
  editing,
  base,
  themes,
  onPreview,
  onSave,
  onDelete,
  onClose,
}) => {
  const idRef = useRef<CustomThemeId>(editing?.id || newCustomThemeId());
  const [name, setName] = useState(editing?.name || `${base.name.replace(/\s*\(.*\)\s*$/, '')} (custom)`.slice(0, MAX_THEME_NAME));
  const [baseId, setBaseId] = useState<string>(editing?.baseId || base.id);
  const [ui, setUi] = useState<ThemeUiTokens>(() => ({ ...(editing?.ui || base.ui) }));
  const [xterm, setXterm] = useState<CustomThemeDef['xterm']>(() => editing?.xterm || completeXterm(base));
  const [seeds, setSeeds] = useState<ThemeSeeds>(() => seedsFromPreset(editing ? customThemeToPreset(editing) : base));
  const [mode, setMode] = useState<Mode>('simple');
  const [manualEdits, setManualEdits] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'delete' | 'discard' | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');

  const draft: CustomThemeDef = useMemo(
    () => ({
      id: idRef.current,
      name: name.trim() || 'Custom theme',
      baseId,
      ui,
      xterm,
      createdAt: editing?.createdAt || Date.now(),
      updatedAt: Date.now(),
    }),
    [name, baseId, ui, xterm, editing?.createdAt]
  );

  // Live preview (coalesced to one update per frame while dragging a color picker).
  const previewRaf = useRef(0);
  useEffect(() => {
    cancelAnimationFrame(previewRaf.current);
    previewRaf.current = requestAnimationFrame(() => onPreview(customThemeToPreset(draft)));
    return () => cancelAnimationFrame(previewRaf.current);
  }, [draft, onPreview]);
  useEffect(() => () => onPreview(null), [onPreview]);

  const flash = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((n) => (n === msg ? null : n)), 2200);
  };

  const applySeeds = useCallback(
    (next: ThemeSeeds) => {
      setSeeds(next);
      const gen = generateFromSeeds(next, { ui, xterm });
      setUi(gen.ui);
      setXterm(gen.xterm);
      setManualEdits(false);
      setDirty(true);
    },
    [ui, xterm]
  );

  const setSeed = (key: Exclude<keyof ThemeSeeds, 'isLight'>, v: string) => applySeeds({ ...seeds, [key]: v });

  const toggleLight = (light: boolean) => {
    if (light === seeds.isLight) return;
    // Flip the surfaces: the old text color family becomes the background and vice versa.
    const bgDark = contrastRatio('#ffffff', seeds.background) > contrastRatio('#000000', seeds.background);
    const needsSwap = light ? bgDark : !bgDark;
    applySeeds({
      ...seeds,
      isLight: light,
      background: needsSwap ? (light ? '#f7f7f5' : '#121318') : seeds.background,
      text: needsSwap ? (light ? '#1b1d24' : '#e9ecf2') : seeds.text,
    });
  };

  const startFrom = (id: string) => {
    const p = themes.find((t) => t.id === id);
    if (!p) return;
    setBaseId(p.id);
    setUi({ ...p.ui });
    setXterm(completeXterm(p));
    setSeeds(seedsFromPreset(p));
    setManualEdits(false);
    setDirty(true);
  };

  const setUiKey = (k: UiColorKey, v: string) => {
    setUi((prev) => ({ ...prev, [k]: v }));
    setManualEdits(true);
    setDirty(true);
  };
  const setXtermKey = (k: XtermColorKey, v: string) => {
    setXterm((prev) => ({ ...prev, [k]: v }));
    setManualEdits(true);
    setDirty(true);
  };

  const contrast = useMemo(
    () => [
      { label: 'Text on background', ratio: contrastRatio(ui.textPrimary, ui.bgRoot), min: 4.5 },
      { label: 'Muted text on panels', ratio: contrastRatio(ui.textMuted, ui.bgPanel), min: 3 },
      { label: 'Accent on background', ratio: contrastRatio(ui.accentPrimary, ui.bgRoot), min: 3 },
      { label: 'Button text on accent', ratio: contrastRatio(ui.btnPrimaryText, ui.accentPrimary), min: 4.5 },
      { label: 'Terminal text', ratio: contrastRatio(xterm.foreground, xterm.background), min: 4.5 },
    ],
    [ui, xterm]
  );

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await onSave({ ...draft, updatedAt: Date.now() });
      setDirty(false);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const requestClose = () => {
    if (dirty) setConfirm('discard');
    else onClose();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const target = e.target as HTMLElement | null;
      if (target && target.closest('.tm-drawer') === null) return;
      e.stopPropagation();
      if (confirm) setConfirm(null);
      else if (importOpen) setImportOpen(false);
      else requestClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const copyJson = async () => {
    try {
      await navigator.clipboard.writeText(exportThemeJson(draft));
      flash('Theme JSON copied');
    } catch {
      setError('Could not write to the clipboard.');
    }
  };

  const doImport = () => {
    try {
      const t = importThemeJson(importText);
      setName(t.name);
      setBaseId(t.baseId || baseId);
      setUi(t.ui);
      setXterm(t.xterm);
      setSeeds(seedsFromPreset(customThemeToPreset(t)));
      setManualEdits(true);
      setDirty(true);
      setImportOpen(false);
      setImportText('');
      setError(null);
      flash('Theme imported — save to keep it');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const ansiSample = (
    <div className="tm-term" style={{ background: xterm.background, color: xterm.foreground }}>
      <div>
        <span style={{ color: xterm.green }}>~/game</span> <span style={{ color: xterm.cyan }}>(main)</span>{' '}
        <span style={{ color: xterm.yellow }}>❯</span> npm run build
      </div>
      <div>
        <span style={{ color: xterm.blue }}>info</span> compiling <span style={{ color: xterm.magenta }}>42</span> files
      </div>
      <div>
        <span style={{ color: xterm.red }}>error</span> Assets/Player.cs(12,5):{' '}
        <span style={{ color: xterm.brightBlack }}>CS0103</span>
      </div>
      <div>
        <span style={{ background: xterm.selectionBackground }}>selected text</span>{' '}
        <span className="tm-term-cursor" style={{ background: xterm.cursor }} />
      </div>
      <div className="tm-term-ansi">
        {ANSI.map(([n, b]) => (
          <span key={n}>
            <i style={{ background: xterm[n] }} />
            <i style={{ background: xterm[b] }} />
          </span>
        ))}
      </div>
    </div>
  );

  return (
    <aside className="tm-drawer" role="dialog" aria-label="Theme Maker">
      <header className="tm-head">
        <Wand2 size={15} className="tm-head-icon" />
        <div className="tm-head-title">
          <span>{editing ? 'Edit theme' : 'Theme Maker'}</span>
          <small>Changes preview live across Vice</small>
        </div>
        <button className="icon-btn" title="Close (Esc)" onClick={requestClose}>
          <X size={14} />
        </button>
      </header>

      <div className="tm-body">
        <div className="tm-section">
          <label className="tm-field">
            <span>Name</span>
            <input
              className="sx-input grow"
              value={name}
              maxLength={MAX_THEME_NAME}
              onChange={(e) => {
                setName(e.target.value);
                setDirty(true);
              }}
            />
          </label>
          <label className="tm-field">
            <span>Start from</span>
            <select className="sx-input grow" value={baseId} onChange={(e) => startFrom(e.target.value)}>
              {themes
                .filter((t) => t.id !== idRef.current)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.category === 'custom' ? '★ ' : ''}
                    {t.name}
                  </option>
                ))}
            </select>
          </label>
          <div className="tm-row-split">
            <div className="sx-seg" role="radiogroup" aria-label="Editor mode">
              {(['simple', 'advanced'] as Mode[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={mode === m}
                  className={`sx-seg-item ${mode === m ? 'on' : ''}`}
                  onClick={() => setMode(m)}
                >
                  {m === 'simple' ? 'Simple' : 'All colors'}
                </button>
              ))}
            </div>
            <div className="sx-seg" role="radiogroup" aria-label="Light or dark">
              {[false, true].map((light) => (
                <button
                  key={String(light)}
                  type="button"
                  role="radio"
                  aria-checked={ui.isLight === light}
                  className={`sx-seg-item ${ui.isLight === light ? 'on' : ''}`}
                  onClick={() => (mode === 'simple' ? toggleLight(light) : (setUi((p) => ({ ...p, isLight: light })), setDirty(true)))}
                >
                  {light ? 'Light' : 'Dark'}
                </button>
              ))}
            </div>
          </div>
        </div>

        {mode === 'simple' ? (
          <div className="tm-section">
            <div className="tm-section-title">
              Key colors
              {manualEdits && (
                <span className="tm-warn" title="Changing a key color regenerates all interface colors.">
                  replaces your fine-tuning
                </span>
              )}
            </div>
            {SEED_FIELDS.map((f) => (
              <ColorField key={f.key} label={f.label} help={f.help} value={seeds[f.key]} onChange={(v) => setSeed(f.key, v)} />
            ))}
            <button
              type="button"
              className="btn sm tm-regen"
              title="Generate every color again from the key colors"
              onClick={() => applySeeds({ ...seeds })}
            >
              <RotateCcw size={12} /> Regenerate from key colors
            </button>
          </div>
        ) : (
          <>
            {UI_GROUPS.map((g) => (
              <div key={g.title} className="tm-section">
                <div className="tm-section-title">{g.title}</div>
                {g.keys.map(([k, label]) => (
                  <ColorField
                    key={k}
                    label={label}
                    value={ui[k] as string}
                    alpha={alphaOf(ui[k] as string) < 1 || k.startsWith('border') || k === 'accentPrimarySoft'}
                    onChange={(v) => setUiKey(k, v)}
                  />
                ))}
              </div>
            ))}
            <div className="tm-section">
              <div className="tm-section-title">Terminal</div>
              {XTERM_BASE.map(([k, label]) => (
                <ColorField
                  key={k}
                  label={label}
                  value={xterm[k]}
                  alpha={k === 'selectionBackground'}
                  onChange={(v) => setXtermKey(k, v)}
                />
              ))}
              <div className="tm-ansi-grid">
                <span />
                <span className="tm-ansi-h">Normal</span>
                <span className="tm-ansi-h">Bright</span>
                {ANSI.map(([n, b, label]) => (
                  <React.Fragment key={n}>
                    <span className="tm-ansi-label">{label}</span>
                    <ColorField compact label={label} value={xterm[n]} onChange={(v) => setXtermKey(n, v)} />
                    <ColorField compact label={`Bright ${label.toLowerCase()}`} value={xterm[b]} onChange={(v) => setXtermKey(b, v)} />
                  </React.Fragment>
                ))}
              </div>
            </div>
          </>
        )}

        <div className="tm-section">
          <div className="tm-section-title">Terminal preview</div>
          {ansiSample}
        </div>

        <div className="tm-section">
          <div className="tm-section-title">Readability</div>
          {contrast.map((c) => {
            const g = grade(c.ratio, c.min);
            return (
              <div key={c.label} className="tm-contrast">
                <span>{c.label}</span>
                <span className={`tm-badge ${g}`} title={`Needs at least ${c.min}:1`}>
                  {g === 'bad' ? 'low' : g === 'ok' ? 'ok' : 'good'} · {c.ratio.toFixed(1)}:1
                </span>
              </div>
            );
          })}
        </div>

        <div className="tm-section">
          <div className="tm-section-title">Share</div>
          <div className="tm-share">
            <button type="button" className="btn sm" onClick={copyJson}>
              <ClipboardCopy size={12} /> Copy as JSON
            </button>
            <button type="button" className="btn sm" onClick={() => setImportOpen((v) => !v)}>
              <FileDown size={12} /> Import JSON…
            </button>
          </div>
          {importOpen && (
            <div className="tm-import">
              <textarea
                className="sx-input mono"
                rows={6}
                placeholder='Paste a theme ({"kind": "vice-theme", "ui": {…}, "xterm": {…}})'
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
              />
              <button type="button" className="btn sm primary" disabled={!importText.trim()} onClick={doImport}>
                Load into editor
              </button>
            </div>
          )}
        </div>
      </div>

      {(error || notice) && <div className={`tm-msg ${error ? 'error' : ''}`}>{error || notice}</div>}

      {confirm ? (
        <footer className="tm-foot confirm">
          <span>{confirm === 'delete' ? `Delete “${draft.name}”?` : 'Discard your changes?'}</span>
          <button className="btn sm" onClick={() => setConfirm(null)}>
            Keep
          </button>
          <button
            className="btn sm danger"
            onClick={async () => {
              if (confirm === 'delete' && editing && onDelete) {
                try {
                  await onDelete(editing.id);
                } catch (e) {
                  setError(e instanceof Error ? e.message : String(e));
                  setConfirm(null);
                  return;
                }
              }
              onClose();
            }}
          >
            {confirm === 'delete' ? 'Delete' : 'Discard'}
          </button>
        </footer>
      ) : (
        <footer className="tm-foot">
          {editing && onDelete && (
            <button className="btn sm danger tm-icon-btn" title="Delete theme" onClick={() => setConfirm('delete')}>
              <Trash2 size={13} />
            </button>
          )}
          {editing && (
            <button
              className="btn sm tm-icon-btn"
              title="Save as a new theme (keeps the original)"
              onClick={() => {
                idRef.current = newCustomThemeId();
                setName((n) => `${n} copy`.slice(0, MAX_THEME_NAME));
                void onSave({ ...draft, id: idRef.current, name: `${draft.name} copy`.slice(0, MAX_THEME_NAME), createdAt: Date.now(), updatedAt: Date.now() });
                flash('Saved a copy');
                setDirty(false);
                onClose();
              }}
            >
              <Copy size={13} />
            </button>
          )}
          <span className="tm-foot-spacer" />
          <button className="btn sm" onClick={requestClose}>
            Cancel
          </button>
          <button className="btn sm primary" onClick={save} disabled={saving}>
            <Check size={13} /> {editing ? 'Save' : 'Save & apply'}
          </button>
        </footer>
      )}
    </aside>
  );
};

export default ThemeEditor;
