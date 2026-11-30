/**
 * Message protocol between the Vice main process and a module backend running in its own
 * Electron utilityProcess (electron/moduleHost.ts). Everything here must stay structured-clone
 * friendly (plain objects, no functions). Imported by both sides; keep it free of runtime deps.
 */

export interface ViceThemeInfo {
  id: string;
  name: string;
  isLight: boolean;
  /** Convenience: !isLight. */
  dark: boolean;
  colors: {
    bg: string;
    panel: string;
    elevated: string;
    hover: string;
    text: string;
    textSecondary: string;
    textMuted: string;
    border: string;
    borderStrong: string;
    accent: string;
    accentSoft: string;
    danger: string;
    success: string;
  };
}

export interface HostInitPayload {
  moduleId: string;
  moduleDir: string;
  dataDir: string;
  /** Absolute backend entry (already validated to live inside moduleDir). */
  backendPath: string;
  manifest: { id: string; name: string; version: string; permissions: string[] };
  theme: ViceThemeInfo;
  locale: string;
  viceVersion: string;
  /** Real user folders for app.getPath('home' | 'desktop' | ...). */
  userPaths: Record<string, string>;
  /** Base URL of the module UI (vice-module://<id>/<entry>), or '' when the module has no UI. */
  uiUrl: string;
  /** Module tabs already open when the backend starts. */
  guests: Array<{ guestId: number; url: string; loaded: boolean }>;
}

/** main -> host */
export type MainToHost =
  | { t: 'init'; payload: HostInitPayload }
  | { t: 'invoke'; id: number; channel: string; args: unknown[]; guestId: number; url: string }
  | { t: 'send'; channel: string; args: unknown[]; guestId: number; url: string }
  | { t: 'host-result'; id: number; ok: boolean; result?: unknown; error?: string }
  | { t: 'theme'; theme: ViceThemeInfo }
  | { t: 'ui-attached'; guestId: number; url: string }
  | { t: 'ui-loaded'; guestId: number; url: string }
  | { t: 'ui-detached'; guestId: number }
  | { t: 'notification-click'; nid: number }
  | { t: 'shortcut'; accelerator: string }
  | { t: 'shutdown' };

/** host -> main */
export type HostToMain =
  | { t: 'ready' }
  | { t: 'invoke-result'; id: number; ok: boolean; result?: unknown; error?: string }
  | { t: 'ui-send'; channel: string; args: unknown[]; target?: number }
  | { t: 'request'; id: number; method: HostRequestMethod; params: Record<string, unknown> };

export type HostRequestMethod =
  | 'ui.open'
  | 'ui.close'
  | 'ui.reload'
  | 'notify'
  | 'shell.openExternal'
  | 'shell.openPath'
  | 'shell.showItemInFolder'
  | 'shell.beep'
  | 'dialog.open'
  | 'dialog.save'
  | 'dialog.message'
  | 'dialog.error'
  | 'clipboard.writeText'
  | 'terminal.open'
  | 'terminal.run'
  | 'app.quit'
  | 'app.relaunch'
  | 'shortcut.register'
  | 'shortcut.unregister';
