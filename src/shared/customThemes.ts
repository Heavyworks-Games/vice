/**
 * Custom themes (Theme Maker): color math, the "simple" seed → full theme generator, and the
 * validator used for settings.customThemes in both the main process and the renderer.
 *
 * Custom theme colors end up in CSS custom properties, xterm options and module tabs, so only
 * plain #hex / rgb() / rgba() values are accepted (no url(), var(), expressions, ...).
 */
import type { ITheme } from '@xterm/xterm';
import type { CustomThemeId } from './types';
import type { ThemeUiTokens, TerminalThemePreset } from './themes';

export const MAX_CUSTOM_THEMES = 60;
export const MAX_THEME_NAME = 48;

export interface CustomThemeDef {
  id: CustomThemeId;
  name: string;
  /** Theme it was started from (informational). */
  baseId?: string;
  ui: ThemeUiTokens;
  xterm: Required<Pick<ITheme, XtermColorKey>>;
  createdAt: number;
  updatedAt: number;
}

/** The six colors the simple editor works with; everything else is generated from them. */
export interface ThemeSeeds {
  background: string;
  text: string;
  accent: string;
  claude: string;
  success: string;
  danger: string;
  isLight: boolean;
}

export const UI_COLOR_KEYS = [
  'bgRoot',
  'bgTitlebar',
  'bgSidebar',
  'bgPanel',
  'bgElevated',
  'bgHover',
  'bgActive',
  'bgGridGap',
  'textPrimary',
  'textSecondary',
  'textMuted',
  'borderSubtle',
  'borderDefault',
  'borderStrong',
  'accentPrimary',
  'accentPrimarySoft',
  'accentClaude',
  'accentAgy',
  'accentShell',
  'accentDanger',
  'btnPrimaryText',
] as const;
export type UiColorKey = (typeof UI_COLOR_KEYS)[number];

export const XTERM_COLOR_KEYS = [
  'background',
  'foreground',
  'cursor',
  'cursorAccent',
  'selectionBackground',
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite',
] as const;
export type XtermColorKey = (typeof XTERM_COLOR_KEYS)[number];

// ---------------------------------------------------------------------------
// Color math
// ---------------------------------------------------------------------------

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FN_RE = /^rgba?\(\s*([\d.]+%?)\s*[, ]\s*([\d.]+%?)\s*[, ]\s*([\d.]+%?)\s*(?:[,/]\s*([\d.]+%?)\s*)?\)$/i;

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

function channel(raw: string, max: number): number {
  const n = parseFloat(raw);
  if (!Number.isFinite(n)) return NaN;
  return raw.endsWith('%') ? (n / 100) * max : n;
}

/** Parses #rgb, #rgba, #rrggbb, #rrggbbaa, rgb() and rgba(); null for anything else. */
export function parseColor(input: unknown): Rgba | null {
  if (typeof input !== 'string') return null;
  const s = input.trim();
  if (s.length > 64) return null;
  const hex = HEX_RE.exec(s);
  if (hex) {
    let h = hex[1];
    if (h.length <= 4) h = h.split('').map((c) => c + c).join('');
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? Math.round((n(6) / 255) * 1000) / 1000 : 1 };
  }
  const fn = FN_RE.exec(s);
  if (fn) {
    const r = channel(fn[1], 255);
    const g = channel(fn[2], 255);
    const b = channel(fn[3], 255);
    const a = fn[4] === undefined ? 1 : channel(fn[4], 1);
    if (![r, g, b, a].every(Number.isFinite)) return null;
    return { r: clamp(Math.round(r), 0, 255), g: clamp(Math.round(g), 0, 255), b: clamp(Math.round(b), 0, 255), a: clamp(a, 0, 1) };
  }
  return null;
}

const hex2 = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');

/** #rrggbb when opaque, otherwise rgba(r, g, b, a). */
export function formatColor(c: Rgba): string {
  if (c.a >= 0.999) return `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}`;
  const a = Math.round(clamp(c.a, 0, 1) * 1000) / 1000;
  return `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${a})`;
}

/** Opaque #rrggbb (alpha dropped) — for <input type="color">. */
export function toHex6(input: string, fallback = '#000000'): string {
  const c = parseColor(input);
  return c ? `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}` : fallback;
}

export function alphaOf(input: string): number {
  return parseColor(input)?.a ?? 1;
}

export function withAlpha(input: string, a: number): string {
  const c = parseColor(input) || { r: 0, g: 0, b: 0, a: 1 };
  return formatColor({ ...c, a: clamp(a, 0, 1) });
}

/** Linear mix of two colors (t = 0 → a, 1 → b), alpha of `a`. */
export function mix(a: string, b: string, t: number): string {
  const x = parseColor(a) || { r: 0, g: 0, b: 0, a: 1 };
  const y = parseColor(b) || { r: 0, g: 0, b: 0, a: 1 };
  return formatColor({
    r: x.r + (y.r - x.r) * t,
    g: x.g + (y.g - x.g) * t,
    b: x.b + (y.b - x.b) * t,
    a: x.a,
  });
}

/** Composites a (possibly translucent) color over an opaque background. */
export function flatten(input: string, over: string): string {
  const c = parseColor(input);
  const bg = parseColor(over) || { r: 0, g: 0, b: 0, a: 1 };
  if (!c) return formatColor({ ...bg, a: 1 });
  return formatColor({
    r: bg.r + (c.r - bg.r) * c.a,
    g: bg.g + (c.g - bg.g) * c.a,
    b: bg.b + (c.b - bg.b) * c.a,
    a: 1,
  });
}

export function luminance(input: string): number {
  const c = parseColor(input);
  if (!c) return 0;
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

/** WCAG contrast ratio (1-21) of `fg` over `bg` (translucent fg is composited first). */
export function contrastRatio(fg: string, bg: string): number {
  const solidBg = flatten(bg, '#000000');
  const solidFg = flatten(fg, solidBg);
  const l1 = luminance(solidFg);
  const l2 = luminance(solidBg);
  const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

export const isValidColor = (v: unknown): v is string => parseColor(v) !== null;

// ---------------------------------------------------------------------------
// Seeds <-> full theme
// ---------------------------------------------------------------------------

export function seedsFromPreset(p: TerminalThemePreset): ThemeSeeds {
  return {
    background: toHex6(p.ui.bgRoot),
    text: toHex6(p.ui.textPrimary),
    accent: toHex6(p.ui.accentPrimary),
    claude: toHex6(p.ui.accentClaude),
    success: toHex6(p.ui.accentShell),
    danger: toHex6(p.ui.accentDanger),
    isLight: p.ui.isLight,
  };
}

/**
 * Generates every interface + terminal color from the six seeds. The ANSI palette and the AGY
 * accent come from `base` (the theme being edited), tinted toward the seeds where it matters.
 */
export function generateFromSeeds(
  seeds: ThemeSeeds,
  base: Pick<TerminalThemePreset, 'ui' | 'xterm'>
): { ui: ThemeUiTokens; xterm: CustomThemeDef['xterm'] } {
  const bg = toHex6(seeds.background);
  const text = toHex6(seeds.text);
  const light = seeds.isLight;
  // Surfaces step from the background toward the text color (lighter on dark, darker on light).
  const step = (t: number) => mix(bg, text, t);
  const black = '#000000';
  const accent = toHex6(seeds.accent);
  const btnText =
    contrastRatio('#ffffff', accent) >= contrastRatio('#0b0c10', accent) ? '#ffffff' : '#0b0c10';

  const ui: ThemeUiTokens = {
    bgRoot: bg,
    bgTitlebar: step(light ? 0.035 : 0.025),
    bgSidebar: step(light ? 0.025 : 0.015),
    bgPanel: light ? mix(bg, '#ffffff', 0.5) : step(0.045),
    bgElevated: light ? mix(bg, '#ffffff', 0.8) : step(0.075),
    bgHover: step(light ? 0.06 : 0.1),
    bgActive: step(light ? 0.1 : 0.14),
    bgGridGap: mix(bg, black, light ? 0.07 : 0.4),
    textPrimary: text,
    textSecondary: mix(text, bg, 0.25),
    textMuted: mix(text, bg, 0.45),
    borderSubtle: withAlpha(text, light ? 0.08 : 0.07),
    borderDefault: withAlpha(text, light ? 0.14 : 0.12),
    borderStrong: withAlpha(text, light ? 0.24 : 0.2),
    accentPrimary: accent,
    accentPrimarySoft: withAlpha(accent, light ? 0.13 : 0.16),
    accentClaude: toHex6(seeds.claude),
    accentAgy: base.ui.accentAgy,
    accentShell: toHex6(seeds.success),
    accentDanger: toHex6(seeds.danger),
    btnPrimaryText: btnText,
    isLight: light,
  };

  const bx = base.xterm as Partial<Record<XtermColorKey, string>>;
  const pick = (k: XtermColorKey, fallback: string) => (isValidColor(bx[k]) ? (bx[k] as string) : fallback);
  const xterm: CustomThemeDef['xterm'] = {
    background: bg,
    foreground: mix(text, bg, 0.06),
    cursor: accent,
    cursorAccent: bg,
    selectionBackground: withAlpha(accent, light ? 0.22 : 0.28),
    black: light ? mix(text, bg, 0.1) : step(0.06),
    red: toHex6(seeds.danger),
    green: toHex6(seeds.success),
    yellow: pick('yellow', '#e0ad68'),
    blue: pick('blue', '#6295eb'),
    magenta: pick('magenta', '#b692d8'),
    cyan: pick('cyan', '#68b7cf'),
    white: light ? mix(bg, text, 0.35) : mix(text, bg, 0.12),
    brightBlack: mix(text, bg, 0.55),
    brightRed: mix(toHex6(seeds.danger), light ? black : '#ffffff', 0.18),
    brightGreen: mix(toHex6(seeds.success), light ? black : '#ffffff', 0.18),
    brightYellow: pick('brightYellow', '#ecc286'),
    brightBlue: pick('brightBlue', '#84b0f6'),
    brightMagenta: pick('brightMagenta', '#caaee6'),
    brightCyan: pick('brightCyan', '#88cbe0'),
    brightWhite: light ? text : mix(text, '#ffffff', 0.4),
  };
  return { ui, xterm };
}

/** Full xterm color set of a preset (missing keys filled from the UI colors). */
export function completeXterm(p: Pick<TerminalThemePreset, 'ui' | 'xterm'>): CustomThemeDef['xterm'] {
  const x = p.xterm as Partial<Record<XtermColorKey, string>>;
  const fallback: Record<XtermColorKey, string> = {
    background: p.ui.bgRoot,
    foreground: p.ui.textPrimary,
    cursor: p.ui.accentPrimary,
    cursorAccent: p.ui.bgRoot,
    selectionBackground: withAlpha(p.ui.accentPrimary, 0.28),
    black: '#1a1d26',
    red: p.ui.accentDanger,
    green: p.ui.accentShell,
    yellow: '#e0ad68',
    blue: '#6295eb',
    magenta: '#b692d8',
    cyan: '#68b7cf',
    white: '#ccd1dc',
    brightBlack: p.ui.textMuted,
    brightRed: p.ui.accentDanger,
    brightGreen: p.ui.accentShell,
    brightYellow: '#ecc286',
    brightBlue: '#84b0f6',
    brightMagenta: '#caaee6',
    brightCyan: '#88cbe0',
    brightWhite: p.ui.textPrimary,
  };
  const out = {} as CustomThemeDef['xterm'];
  for (const k of XTERM_COLOR_KEYS) out[k] = isValidColor(x[k]) ? (x[k] as string) : fallback[k];
  return out;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export const isCustomThemeId = (v: unknown): v is CustomThemeId =>
  typeof v === 'string' && /^custom-[a-z0-9-]{1,40}$/.test(v);

export function newCustomThemeId(): CustomThemeId {
  const rnd = Math.random().toString(36).slice(2, 10);
  return `custom-${Date.now().toString(36)}-${rnd}` as CustomThemeId;
}

/** Normalizes one color: valid → canonical string, otherwise null. */
function normColor(v: unknown): string | null {
  const c = parseColor(v);
  return c ? formatColor(c) : null;
}

/** Returns a clean theme or null when it is not a usable custom theme. */
export function sanitizeCustomTheme(input: unknown): CustomThemeDef | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const t = input as Record<string, unknown>;
  if (!isCustomThemeId(t.id)) return null;
  const rawUi = (t.ui && typeof t.ui === 'object' ? t.ui : {}) as Record<string, unknown>;
  const rawX = (t.xterm && typeof t.xterm === 'object' ? t.xterm : {}) as Record<string, unknown>;
  const ui = { isLight: rawUi.isLight === true } as ThemeUiTokens;
  for (const k of UI_COLOR_KEYS) {
    const c = normColor(rawUi[k]);
    if (!c) return null;
    (ui as unknown as Record<string, string>)[k] = c;
  }
  const xterm = {} as CustomThemeDef['xterm'];
  for (const k of XTERM_COLOR_KEYS) {
    const c = normColor(rawX[k]);
    if (!c) return null;
    xterm[k] = c;
  }
  const name =
    typeof t.name === 'string' && t.name.trim() ? t.name.trim().slice(0, MAX_THEME_NAME) : 'Custom theme';
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
  const out: CustomThemeDef = {
    id: t.id,
    name,
    ui,
    xterm,
    createdAt: num(t.createdAt),
    updatedAt: num(t.updatedAt),
  };
  if (typeof t.baseId === 'string' && /^[a-z0-9-]{1,60}$/.test(t.baseId)) out.baseId = t.baseId;
  return out;
}

/** Valid, de-duplicated (by id, last wins) and capped list. */
export function sanitizeCustomThemes(input: unknown): CustomThemeDef[] {
  if (!Array.isArray(input)) return [];
  const byId = new Map<string, CustomThemeDef>();
  for (const raw of input) {
    const t = sanitizeCustomTheme(raw);
    if (t) {
      byId.delete(t.id);
      byId.set(t.id, t);
    }
  }
  return [...byId.values()].slice(-MAX_CUSTOM_THEMES);
}

export function customThemeToPreset(t: CustomThemeDef): TerminalThemePreset {
  return {
    id: t.id,
    name: t.name,
    category: 'custom',
    swatch: [t.ui.bgRoot, t.ui.accentPrimary, t.ui.accentClaude],
    ui: t.ui,
    xterm: t.xterm,
  };
}

// ---------------------------------------------------------------------------
// Share format
// ---------------------------------------------------------------------------

export const THEME_FILE_KIND = 'vice-theme';

export function exportThemeJson(t: CustomThemeDef): string {
  const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = t;
  return JSON.stringify({ kind: THEME_FILE_KIND, version: 1, ...rest }, null, 2);
}

/**
 * Parses a shared theme (our export, or any object with ui + xterm colors). Missing terminal colors
 * are filled in; the result gets a fresh id. Throws a readable error.
 */
export function importThemeJson(text: string): CustomThemeDef {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('That is not valid JSON.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Expected a theme object.');
  const d = data as Record<string, unknown>;
  if (!d.ui || typeof d.ui !== 'object') throw new Error('The theme has no "ui" colors.');
  const ui = d.ui as Record<string, unknown>;
  const missing = UI_COLOR_KEYS.filter((k) => !isValidColor(ui[k]));
  if (missing.length) throw new Error(`Missing or invalid colors: ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? '…' : ''}`);
  const partial = { ui: { ...(ui as object), isLight: ui.isLight === true } as ThemeUiTokens, xterm: (d.xterm || {}) as ITheme };
  const now = Date.now();
  const t = sanitizeCustomTheme({
    id: newCustomThemeId(),
    name: typeof d.name === 'string' ? d.name : 'Imported theme',
    baseId: d.baseId,
    ui: partial.ui,
    xterm: completeXterm(partial),
    createdAt: now,
    updatedAt: now,
  });
  if (!t) throw new Error('The theme could not be read.');
  return t;
}
