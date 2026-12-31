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

/** One installed module as seen by other modules (vice.modules.list()). */
export interface HostModuleInfo {
  id: string;
  name: string;
  version: string;
  /** Installed AND enabled with a valid manifest (= vice.modules.isAvailable(id)). */
  enabled: boolean;
  uses?: string[];
  /** Ids of the module's hard dependencies (manifest "requires"). ALWAYS present (`[]` when none):
   *  provider modules detect Vice support for `requires` by the presence of this field. */
  requires: string[];
  /** The module icon as a data: URL (<= 64 KB), so other modules' tabs can show it. */
  iconDataUrl?: string;
}

/** vice.sessions.get(): read-only metadata of a live Vice terminal session. */
export interface HostSessionInfo {
  id: string;
  title: string;
  tool: string;
  cwd: string;
  status: string;
}

/** Error codes of vice.modules.call (set as `err.code` in the calling backend). */
export type ModuleCallErrorCode = 'MODULE_UNAVAILABLE' | 'NO_EXPORT' | 'TIMEOUT' | 'NO_UI';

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
  /** Installed modules at start (updated with { t: 'modules' }). */
  modules: HostModuleInfo[];
  /** process.execPath of Vice's main process (vice.agents.viceExecutable). */
  viceExecutable: string;
  /** macOS / Linux: key of this module's safeStorage (base64), '' when the OS has no key store. */
  secretKey: string;
}

/** main -> host */
export type MainToHost =
  | { t: 'init'; payload: HostInitPayload }
  | { t: 'invoke'; id: number; channel: string; args: unknown[]; guestId: number; url: string }
  | { t: 'send'; channel: string; args: unknown[]; guestId: number; url: string }
  | { t: 'host-result'; id: number; ok: boolean; result?: unknown; error?: string; code?: string }
  | { t: 'theme'; theme: ViceThemeInfo }
  | { t: 'ui-attached'; guestId: number; url: string }
  | { t: 'ui-loaded'; guestId: number; url: string }
  | { t: 'ui-detached'; guestId: number }
  | { t: 'notification-click'; nid: number }
  | { t: 'shortcut'; accelerator: string }
  /** Another module (`from`) calls this module's vice.exports handler `name`. */
  | { t: 'export-call'; id: number; name: string; args: unknown[]; from: string }
  /** The installed-modules list changed. */
  | { t: 'modules'; list: HostModuleInfo[] }
  /** The module is about to be uninstalled: run vice.on('uninstall') handlers, then reply. */
  | { t: 'uninstall'; id: number }
  /** The user clicked a button on one of this module's activity cards / answered its question.
   *  `cardId` is the module's own id (not namespaced). */
  | {
      t: 'activity-action';
      cardId: string;
      actionId?: string;
      questionId?: string;
      answer?: string;
      item?: { op: 'toggle' | 'edit' | 'add'; id?: string; text?: string };
    }
  /** The user opened the module from a launcher (New menu) for a folder ('' = none). */
  | { t: 'launch'; cwd: string; sessionId: string }
  | { t: 'shutdown' };

/** host -> main */
export type HostToMain =
  | { t: 'ready' }
  | { t: 'invoke-result'; id: number; ok: boolean; result?: unknown; error?: string }
  | { t: 'export-result'; id: number; ok: boolean; result?: unknown; error?: string; code?: string }
  | { t: 'uninstall-done'; id: number; handled: boolean }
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
  | 'shortcut.unregister'
  | 'modules.call'
  | 'modules.open'
  | 'sessions.get'
  | 'sessions.focus'
  | 'sessions.sendPrompt'
  | 'workspace.openPreview'
  | 'workspace.openDiff'
  | 'workspace.openBeside'
  | 'agents.claudeConfigDirs'
  | 'agents.claudeSdk'
  | 'activity.show'
  | 'activity.update'
  | 'activity.close';
