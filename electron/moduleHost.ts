/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Vice module host — the entry point of every module backend's utilityProcess.
 *
 * Receives an 'init' message from main, then installs require/import hooks so that inside the
 * module code:
 *   require('electron')         -> an Electron *compatibility shim* (ipcMain, app, BrowserWindow
 *                                  stub, dialog, shell, Notification, ... mediated by Vice main)
 *   require('vice')             -> the Vice module API
 *   require('electron-updater') -> an inert stub (Vice updates modules via git)
 * and finally loads the manifest's `backend` file.
 *
 * Must not import Vice main-process code (it is bundled standalone by esbuild).
 */
import Module from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import type {
  HostInitPayload,
  HostModuleInfo,
  HostRequestMethod,
  HostToMain,
  MainToHost,
  ViceThemeInfo,
} from './services/modules/hostProtocol';

const parentPort: any = (process as any).parentPort;
if (!parentPort) {
  console.error('[vice] moduleHost must run inside an Electron utilityProcess.');
  process.exit(1);
}

function post(msg: HostToMain): void {
  try {
    parentPort.postMessage(msg);
  } catch (err) {
    console.error('[vice] could not post message to Vice:', (err as Error)?.message || err);
  }
}

// ---------------------------------------------------------------------------
// Requests to main
// ---------------------------------------------------------------------------

let reqSeq = 1;
const pendingReq = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

function request<T = unknown>(method: HostRequestMethod, params: Record<string, unknown> = {}): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = reqSeq++;
    pendingReq.set(id, { resolve, reject });
    post({ t: 'request', id, method, params });
  });
}

function fireAndForget(method: HostRequestMethod, params: Record<string, unknown> = {}): void {
  request(method, params).catch((err) => console.log(`[vice] ${method} failed: ${err?.message || err}`));
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const warned = new Set<string>();
function warnOnce(key: string, msg: string): void {
  if (warned.has(key)) return;
  warned.add(key);
  console.log(`[vice] ${msg}`);
}

function notAvailable(name: string): never {
  throw new Error(`electron.${name} is not available in Vice modules.`);
}

/** Object whose unknown methods are harmless no-ops (logged once). Known members win. */
function inert<T extends object>(label: string, target: T): T {
  return new Proxy(target, {
    get(t, prop, receiver) {
      if (prop in t || typeof prop === 'symbol') return Reflect.get(t, prop, receiver);
      if (prop === 'then' || prop === 'toJSON' || prop === 'inspect' || prop === 'constructor') return undefined;
      return (..._args: unknown[]) => {
        warnOnce(`${label}.${prop}`, `${label}.${String(prop)}() is ignored in Vice modules.`);
        return undefined;
      };
    },
  });
}

/** Anything touched on it throws a clear "not available" error (but merely importing it is fine). */
function unsupported(name: string): any {
  const fn = function () {
    notAvailable(name);
  };
  return new Proxy(fn, {
    get(_t, prop) {
      if (typeof prop === 'symbol' || prop === 'then' || prop === 'toJSON' || prop === 'inspect') return undefined;
      if (prop === 'name') return name;
      return notAvailable(`${name}.${String(prop)}`);
    },
    apply() {
      return notAvailable(name);
    },
    construct() {
      return notAvailable(name);
    },
  });
}

const POWERSHELL = path.join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

function runPowerShell(script: string, input: string, timeout = 20_000): string {
  return execFileSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    input,
    encoding: 'utf8',
    windowsHide: true,
    timeout,
    cwd: path.dirname(POWERSHELL),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

// ---------------------------------------------------------------------------
// State from main
// ---------------------------------------------------------------------------

let init!: HostInitPayload;
let theme!: ViceThemeInfo;
const guests = new Map<number, { url: string; loaded: boolean }>();
let firstLoaded = false;

// ---------------------------------------------------------------------------
// ipcMain shim
// ---------------------------------------------------------------------------

type Handler = (event: any, ...args: any[]) => any;

class IpcMainShim extends EventEmitter {
  private handlers = new Map<string, Handler>();
  private waiters = new Map<string, Array<(h: Handler | undefined) => void>>();

  handle(channel: string, handler: Handler): void {
    if (this.handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`);
    if (typeof handler !== 'function') throw new Error('Expected handler to be a function');
    this.handlers.set(channel, handler);
    const w = this.waiters.get(channel);
    if (w) {
      this.waiters.delete(channel);
      for (const fn of w) fn(handler);
    }
  }

  handleOnce(channel: string, handler: Handler): void {
    this.handle(channel, (e, ...args) => {
      this.handlers.delete(channel);
      return handler(e, ...args);
    });
  }

  removeHandler(channel: string): void {
    this.handlers.delete(channel);
  }

  /** Handler for `channel`, waiting briefly for late registration (async app init). */
  getHandler(channel: string, waitMs: number): Promise<Handler | undefined> {
    const h = this.handlers.get(channel);
    if (h || waitMs <= 0) return Promise.resolve(h);
    return new Promise((resolve) => {
      const list = this.waiters.get(channel) || [];
      const done = (v: Handler | undefined) => {
        clearTimeout(timer);
        resolve(v);
      };
      const timer = setTimeout(() => {
        const cur = this.waiters.get(channel) || [];
        this.waiters.set(channel, cur.filter((f) => f !== done));
        resolve(this.handlers.get(channel));
      }, waitMs);
      list.push(done);
      this.waiters.set(channel, list);
    });
  }
}

const ipcMain = new IpcMainShim();
ipcMain.setMaxListeners(100);

// ---------------------------------------------------------------------------
// webContents / BrowserWindow stubs
// ---------------------------------------------------------------------------

/** A module tab (webview guest) as seen by IPC handlers: event.sender. */
const guestProxies = new Map<number, any>();
function guestSender(guestId: number): any {
  let p = guestProxies.get(guestId);
  if (p) return p;
  const ee = new EventEmitter();
  const base = Object.assign(ee, {
    id: guestId,
    send: (channel: string, ...args: unknown[]) => {
      if (!guests.has(guestId)) return;
      post({ t: 'ui-send', channel: String(channel), args, target: guestId });
    },
    isDestroyed: () => !guests.has(guestId),
    isLoading: () => !(guests.get(guestId)?.loaded ?? false),
    getURL: () => guests.get(guestId)?.url || init.uiUrl,
    getTitle: () => init.manifest.name,
    getType: () => 'webview',
    reload: () => fireAndForget('ui.reload'),
    executeJavaScript: () => Promise.reject(new Error('webContents.executeJavaScript is not available in Vice modules.')),
  });
  p = inert('webContents', base);
  guestProxies.set(guestId, p);
  return p;
}

let nextWinId = 1;
const windows = new Set<any>();

function makeEvent(): any {
  const ev: any = {
    defaultPrevented: false,
    preventDefault() {
      ev.defaultPrevented = true;
    },
  };
  return ev;
}

class WebContentsStub extends EventEmitter {
  readonly id: number;
  constructor(private readonly win: BrowserWindowStub) {
    super();
    this.id = win.id;
    this.setMaxListeners(100);
  }
  send(channel: string, ...args: unknown[]): void {
    if (this.win.destroyed) return;
    post({ t: 'ui-send', channel: String(channel), args });
  }
  isDestroyed(): boolean {
    return this.win.destroyed;
  }
  isLoading(): boolean {
    return !firstLoaded;
  }
  isLoadingMainFrame(): boolean {
    return !firstLoaded;
  }
  getURL(): string {
    return init.uiUrl;
  }
  getTitle(): string {
    return init.manifest.name;
  }
  reload(): void {
    fireAndForget('ui.reload');
  }
  reloadIgnoringCache(): void {
    fireAndForget('ui.reload');
  }
  focus(): void {
    fireAndForget('ui.open');
  }
  getZoomFactor(): number {
    return 1;
  }
  getZoomLevel(): number {
    return 0;
  }
  isDevToolsOpened(): boolean {
    return false;
  }
  setWindowOpenHandler(): void {
    /* Vice enforces the module navigation / window.open policy */
  }
  executeJavaScript(): Promise<never> {
    return Promise.reject(new Error('webContents.executeJavaScript is not available in Vice modules.'));
  }
  get session(): any {
    return unsupported('webContents.session');
  }
}

class BrowserWindowStub extends EventEmitter {
  readonly id: number;
  destroyed = false;
  webContents: any;
  private title: string;
  private shownReady = false;

  constructor(options: any = {}) {
    super();
    this.setMaxListeners(100);
    this.id = nextWinId++;
    this.title = typeof options?.title === 'string' ? options.title : init.manifest.name;
    this.webContents = inert('webContents', new WebContentsStub(this));
    const proxy = inert('BrowserWindow', this);
    windows.add(proxy);
    if (options?.show !== false) {
      setTimeout(() => {
        if (!this.destroyed) fireAndForget('ui.open', { auto: true });
      }, 0);
    }
    if (firstLoaded) setTimeout(() => (proxy as any)._emitLoaded(), 0);
    return proxy;
  }

  /** @internal a module tab finished loading */
  _emitLoaded(): void {
    if (this.destroyed) return;
    this.webContents.emit('dom-ready', makeEvent());
    this.webContents.emit('did-finish-load', makeEvent());
    if (!this.shownReady) {
      this.shownReady = true;
      this.emit('ready-to-show', makeEvent());
    }
  }

  static getAllWindows(): any[] {
    return Array.from(windows);
  }
  static getFocusedWindow(): any {
    return guests.size > 0 ? Array.from(windows)[0] ?? null : null;
  }
  static fromWebContents(_wc: unknown): any {
    return Array.from(windows)[0] ?? null;
  }
  static fromId(id: number): any {
    return Array.from(windows).find((w) => w.id === id) ?? null;
  }

  loadFile(): Promise<void> {
    return Promise.resolve();
  }
  loadURL(): Promise<void> {
    return Promise.resolve();
  }
  show(): void {
    fireAndForget('ui.open');
  }
  showInactive(): void {
    fireAndForget('ui.open', { auto: true });
  }
  focus(): void {
    fireAndForget('ui.open');
  }
  restore(): void {
    fireAndForget('ui.open');
  }
  hide(): void {
    /* the tab stays where the user put it */
  }
  blur(): void {}
  minimize(): void {}
  maximize(): void {}
  unmaximize(): void {}
  setFullScreen(): void {}
  isVisible(): boolean {
    return !this.destroyed && guests.size > 0;
  }
  isFocused(): boolean {
    return !this.destroyed && guests.size > 0;
  }
  isMinimized(): boolean {
    return false;
  }
  isMaximized(): boolean {
    return false;
  }
  isFullScreen(): boolean {
    return false;
  }
  isDestroyed(): boolean {
    return this.destroyed;
  }
  isNormal(): boolean {
    return true;
  }
  isResizable(): boolean {
    return true;
  }
  isAlwaysOnTop(): boolean {
    return false;
  }
  getBounds(): { x: number; y: number; width: number; height: number } {
    return { x: 0, y: 0, width: 1200, height: 800 };
  }
  getContentBounds(): { x: number; y: number; width: number; height: number } {
    return this.getBounds();
  }
  getNormalBounds(): { x: number; y: number; width: number; height: number } {
    return this.getBounds();
  }
  getSize(): [number, number] {
    return [1200, 800];
  }
  getContentSize(): [number, number] {
    return [1200, 800];
  }
  getPosition(): [number, number] {
    return [0, 0];
  }
  getTitle(): string {
    return this.title;
  }
  setTitle(t: string): void {
    this.title = String(t);
  }
  getNativeWindowHandle(): Buffer {
    return Buffer.alloc(8);
  }
  close(): void {
    if (this.destroyed) return;
    const ev = makeEvent();
    this.emit('close', ev);
    if (ev.defaultPrevented) return;
    this.destroy();
    fireAndForget('ui.close');
  }
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const w of windows) if ((w as any).id === this.id) windows.delete(w);
    this.webContents.emit('destroyed');
    this.emit('closed');
  }
}

// ---------------------------------------------------------------------------
// app shim
// ---------------------------------------------------------------------------

class AppShim extends EventEmitter {
  isQuitting = false;
  private name = '';
  commandLine = {
    appendSwitch: () => undefined,
    appendArgument: () => undefined,
    hasSwitch: () => false,
    getSwitchValue: () => '',
    removeSwitch: () => undefined,
  };
  constructor() {
    super();
    this.setMaxListeners(100);
  }
  get isPackaged(): boolean {
    return true;
  }
  getName(): string {
    return this.name || init.manifest.name;
  }
  setName(n: string): void {
    this.name = String(n);
  }
  getVersion(): string {
    return init.manifest.version;
  }
  getAppPath(): string {
    return init.moduleDir;
  }
  getLocale(): string {
    return init.locale;
  }
  getSystemLocale(): string {
    return init.locale;
  }
  getPreferredSystemLanguages(): string[] {
    return [init.locale];
  }
  getLocaleCountryCode(): string {
    return (init.locale.split('-')[1] || '').toUpperCase();
  }
  getPath(name: string): string {
    const ensure = (p: string) => {
      try {
        fs.mkdirSync(p, { recursive: true });
      } catch {
        /* ignore */
      }
      return p;
    };
    switch (name) {
      case 'userData':
      case 'appData':
      case 'sessionData':
        return ensure(init.dataDir);
      case 'temp':
        return ensure(path.join(init.dataDir, 'tmp'));
      case 'cache':
        return ensure(path.join(init.dataDir, 'cache'));
      case 'logs':
        return ensure(path.join(init.dataDir, 'logs'));
      case 'crashDumps':
        return ensure(path.join(init.dataDir, 'crashDumps'));
      case 'exe':
        return process.execPath;
      case 'module':
        return init.backendPath;
      default:
        if (init.userPaths[name]) return init.userPaths[name];
        throw new Error(`Failed to get '${name}' path`);
    }
  }
  setPath(): void {
    warnOnce('app.setPath', 'app.setPath() is ignored in Vice modules (paths are module-scoped).');
  }
  isReady(): boolean {
    return true;
  }
  whenReady(): Promise<void> {
    return Promise.resolve();
  }
  requestSingleInstanceLock(): boolean {
    return true;
  }
  hasSingleInstanceLock(): boolean {
    return true;
  }
  releaseSingleInstanceLock(): void {}
  setAppUserModelId(): void {}
  setLoginItemSettings(): void {
    warnOnce('app.setLoginItemSettings', 'app.setLoginItemSettings() is ignored in Vice modules.');
  }
  getLoginItemSettings(): { openAtLogin: boolean } {
    return { openAtLogin: false };
  }
  disableHardwareAcceleration(): void {}
  setAsDefaultProtocolClient(): boolean {
    return false;
  }
  isDefaultProtocolClient(): boolean {
    return false;
  }
  focus(): void {
    fireAndForget('ui.open');
  }
  quit(): void {
    const ev = makeEvent();
    this.emit('before-quit', ev);
    if (ev.defaultPrevented) return;
    const ev2 = makeEvent();
    this.emit('will-quit', ev2);
    if (ev2.defaultPrevented) return;
    this.emit('quit', makeEvent(), 0);
    fireAndForget('app.quit');
  }
  exit(): void {
    fireAndForget('app.quit');
  }
  relaunch(): void {
    fireAndForget('app.relaunch');
  }
  get dock(): undefined {
    return undefined;
  }
}

const app = inert('app', new AppShim());

// ---------------------------------------------------------------------------
// Other electron members
// ---------------------------------------------------------------------------

function pickWindowArgs(a: unknown, b: unknown): any {
  // dialog.showXxx(win, options) or dialog.showXxx(options)
  if (b !== undefined && b !== null && typeof b === 'object') return b;
  if (a && typeof a === 'object' && !(a instanceof BrowserWindowStub) && !windows.has(a)) return a;
  return b && typeof b === 'object' ? b : {};
}

function plain(opts: any): Record<string, unknown> {
  try {
    return JSON.parse(JSON.stringify(opts ?? {}));
  } catch {
    return {};
  }
}

const dialog = inert('dialog', {
  showOpenDialog: (a?: unknown, b?: unknown) =>
    request('dialog.open', { options: plain(pickWindowArgs(a, b)) }),
  showSaveDialog: (a?: unknown, b?: unknown) =>
    request('dialog.save', { options: plain(pickWindowArgs(a, b)) }),
  showMessageBox: (a?: unknown, b?: unknown) =>
    request('dialog.message', { options: plain(pickWindowArgs(a, b)) }),
  showErrorBox: (title: string, content: string) => {
    fireAndForget('dialog.error', { options: { title: String(title ?? ''), message: String(title ?? ''), detail: String(content ?? '') } });
  },
  showCertificateTrustDialog: () => Promise.reject(new Error('dialog.showCertificateTrustDialog is not available in Vice modules.')),
  showOpenDialogSync: () => notAvailable('dialog.showOpenDialogSync (use the async showOpenDialog)'),
  showSaveDialogSync: () => notAvailable('dialog.showSaveDialogSync (use the async showSaveDialog)'),
  showMessageBoxSync: () => notAvailable('dialog.showMessageBoxSync (use the async showMessageBox)'),
});

const shell = inert('shell', {
  openExternal: (url: string) => request<void>('shell.openExternal', { url: String(url ?? '') }).then(() => undefined),
  openPath: (p: string) => request<string>('shell.openPath', { path: String(p ?? '') }).then((r) => (typeof r === 'string' ? r : '')),
  showItemInFolder: (p: string) => fireAndForget('shell.showItemInFolder', { path: String(p ?? '') }),
  beep: () => fireAndForget('shell.beep'),
  trashItem: () => Promise.reject(new Error('shell.trashItem is not available in Vice modules.')),
});

let nextNid = 1;
const notifications = new Map<number, NotificationShim>();
class NotificationShim extends EventEmitter {
  static isSupported(): boolean {
    return true;
  }
  readonly nid = nextNid++;
  title: string;
  body: string;
  silent: boolean;
  constructor(opts: any = {}) {
    super();
    this.title = String(opts?.title ?? '');
    this.body = String(opts?.body ?? '');
    this.silent = Boolean(opts?.silent);
  }
  show(): void {
    notifications.set(this.nid, this);
    setTimeout(() => notifications.delete(this.nid), 10 * 60_000).unref?.();
    request('notify', { title: this.title, body: this.body, silent: this.silent, nid: this.nid })
      .then(() => this.emit('show', makeEvent()))
      .catch((err) => {
        console.log(`[vice] Notification failed: ${err?.message || err}`);
        this.emit('failed', makeEvent(), String(err?.message || err));
      });
  }
  close(): void {
    notifications.delete(this.nid);
  }
}

class NativeThemeShim extends EventEmitter {
  themeSource: 'system' | 'light' | 'dark' = 'system';
  get shouldUseDarkColors(): boolean {
    return theme.dark;
  }
  get shouldUseHighContrastColors(): boolean {
    return false;
  }
  get shouldUseInvertedColorScheme(): boolean {
    return false;
  }
  get inForcedColorsMode(): boolean {
    return false;
  }
  get prefersReducedTransparency(): boolean {
    return false;
  }
}
const nativeTheme = new NativeThemeShim();

/** macOS / Linux clipboard, with whichever tool the desktop has. */
function readClipboardText(): string {
  const tools: Array<[string, string[]]> =
    process.platform === 'darwin'
      ? [['/usr/bin/pbpaste', []]]
      : [
          ['wl-paste', ['--no-newline']],
          ['xclip', ['-selection', 'clipboard', '-o']],
          ['xsel', ['--clipboard', '--output']],
        ];
  for (const [file, args] of tools) {
    try {
      return execFileSync(file, args, { encoding: 'utf8', timeout: 3000, cwd: '/', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      // not installed, or no text there
    }
  }
  return '';
}

const clipboard = inert('clipboard', {
  writeText: (text: string) => fireAndForget('clipboard.writeText', { text: String(text ?? '') }),
  readText: (): string => {
    try {
      if (process.platform !== 'win32') return readClipboardText();
      return runPowerShell(
        '[Console]::OutputEncoding=[Text.Encoding]::UTF8; $t = Get-Clipboard -Raw; if ($t) { [Console]::Out.Write($t) }',
        ''
      );
    } catch {
      return '';
    }
  },
  clear: () => fireAndForget('clipboard.writeText', { text: '' }),
  availableFormats: () => ['text/plain'],
  has: () => false,
});

// DPAPI (CurrentUser) via System32 PowerShell; data always via stdin, never the command line.
let encryptionAvailable: boolean | null = null;
function dpapi(op: 'Protect' | 'Unprotect', data: Buffer): Buffer {
  const script =
    "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; " +
    '$b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); ' +
    `$r=[System.Security.Cryptography.ProtectedData]::${op}($b,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser); ` +
    '[Console]::Out.Write([Convert]::ToBase64String($r))';
  const out = runPowerShell(script, data.toString('base64'));
  return Buffer.from(out.trim(), 'base64');
}
/** macOS / Linux: AES-256-GCM with the module's key, which main keeps in the OS key store. */
const AES_PREFIX = Buffer.from('vae1', 'utf8');
function aesSeal(text: string): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', Buffer.from(init.secretKey, 'base64'), iv);
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([AES_PREFIX, iv, c.getAuthTag(), body]);
}
function aesOpen(b: Buffer): string {
  const d = createDecipheriv('aes-256-gcm', Buffer.from(init.secretKey, 'base64'), b.subarray(4, 16));
  d.setAuthTag(b.subarray(16, 32));
  return Buffer.concat([d.update(b.subarray(32)), d.final()]).toString('utf8');
}
const DPAPI_PREFIX = Buffer.from('vdp1', 'utf8');
const safeStorage = inert('safeStorage', {
  isEncryptionAvailable(): boolean {
    if (encryptionAvailable !== null) return encryptionAvailable;
    if (process.platform !== 'win32') return (encryptionAvailable = Boolean(init.secretKey));
    try {
      const probe = Buffer.from('vice-probe', 'utf8');
      encryptionAvailable = dpapi('Unprotect', dpapi('Protect', probe)).equals(probe);
    } catch {
      encryptionAvailable = false;
    }
    return encryptionAvailable;
  },
  isAsyncEncryptionAvailable(): Promise<boolean> {
    return Promise.resolve(this.isEncryptionAvailable());
  },
  encryptString(text: string): Buffer {
    if (typeof text !== 'string') throw new Error('safeStorage.encryptString expects a string');
    if (process.platform !== 'win32') {
      if (!init.secretKey) throw new Error('Encryption is not available.');
      return aesSeal(text);
    }
    return Buffer.concat([DPAPI_PREFIX, dpapi('Protect', Buffer.from(text, 'utf8'))]);
  },
  decryptString(buf: Buffer): string {
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf as any);
    if (process.platform !== 'win32') {
      try {
        if (!init.secretKey || !b.subarray(0, 4).equals(AES_PREFIX)) throw new Error('unknown format');
        return aesOpen(b);
      } catch {
        throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.');
      }
    }
    const body = b.subarray(0, DPAPI_PREFIX.length).equals(DPAPI_PREFIX) ? b.subarray(DPAPI_PREFIX.length) : b;
    try {
      return dpapi('Unprotect', body).toString('utf8');
    } catch {
      throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.');
    }
  },
  setUsePlainTextEncryption(): void {},
  getSelectedStorageBackend(): string {
    return process.platform === 'win32' ? 'dpapi' : 'vice';
  },
});

function nativeImageStub(p = ''): any {
  return inert('NativeImage', {
    path: p,
    isEmpty: () => !p,
    getSize: () => ({ width: 16, height: 16 }),
    getAspectRatio: () => 1,
    toPNG: () => Buffer.alloc(0),
    toJPEG: () => Buffer.alloc(0),
    toBitmap: () => Buffer.alloc(0),
    toDataURL: () => '',
    resize() {
      return this;
    },
    crop() {
      return this;
    },
    setTemplateImage: () => undefined,
    isTemplateImage: () => false,
  });
}
const nativeImage = inert('nativeImage', {
  createFromPath: (p: string) => nativeImageStub(String(p ?? '')),
  createEmpty: () => nativeImageStub(),
  createFromDataURL: () => nativeImageStub('data'),
  createFromBuffer: () => nativeImageStub('buffer'),
  createFromBitmap: () => nativeImageStub('bitmap'),
  createThumbnailFromPath: (p: string) => Promise.resolve(nativeImageStub(String(p ?? ''))),
});

class TrayStub extends EventEmitter {
  constructor(_image?: unknown) {
    super();
    warnOnce('Tray', 'Tray is not shown in Vice modules (the module lives in a Vice tab).');
    return inert('Tray', this);
  }
  setToolTip(): void {}
  setTitle(): void {}
  setImage(): void {}
  setContextMenu(): void {}
  popUpContextMenu(): void {}
  closeContextMenu(): void {}
  displayBalloon(): void {}
  destroy(): void {}
  isDestroyed(): boolean {
    return false;
  }
}

function menuStub(template: unknown[] = []): any {
  return inert('Menu', {
    items: Array.isArray(template) ? template : [],
    popup: () => undefined,
    closePopup: () => undefined,
    append: () => undefined,
    insert: () => undefined,
    getMenuItemById: () => null,
  });
}
class MenuShim {
  constructor() {
    return menuStub();
  }
  static setApplicationMenu(): void {}
  static getApplicationMenu(): null {
    return null;
  }
  static buildFromTemplate(t: unknown[]): any {
    return menuStub(t);
  }
  static sendActionToFirstResponder(): void {}
}
class MenuItemShim {
  constructor(opts: Record<string, unknown> = {}) {
    Object.assign(this, opts);
  }
}

// Global shortcuts are registered by Vice on the module's behalf (system-wide, like Electron).
// register() is optimistic (Electron's is synchronous); if Vice can't take the accelerator
// (used by Vice itself or another app) the failure is logged and the callback never fires.
const shortcutCallbacks = new Map<string, () => void>();
const normAccel = (a: unknown) => String(a || '').replace(/\s+/g, '').toLowerCase();
const globalShortcut = inert('globalShortcut', {
  register: (accelerator: unknown, cb: unknown) => {
    const accel = String(accelerator || '').trim();
    if (!accel || typeof cb !== 'function') return false;
    shortcutCallbacks.set(normAccel(accel), cb as () => void);
    request('shortcut.register', { accelerator: accel }).catch((err) => {
      shortcutCallbacks.delete(normAccel(accel));
      console.log(`[vice] globalShortcut "${accel}" could not be registered: ${err?.message || err}`);
    });
    return true;
  },
  registerAll: (accelerators: unknown, cb: unknown) => {
    for (const a of Array.isArray(accelerators) ? accelerators : []) globalShortcut.register(a, cb);
  },
  isRegistered: (accelerator: unknown) => shortcutCallbacks.has(normAccel(accelerator)),
  unregister: (accelerator: unknown) => {
    const accel = String(accelerator || '').trim();
    if (!shortcutCallbacks.delete(normAccel(accel))) return;
    fireAndForget('shortcut.unregister', { accelerator: accel });
  },
  unregisterAll: () => {
    shortcutCallbacks.clear();
    fireAndForget('shortcut.unregister', { all: true });
  },
});

const display = {
  id: 1,
  label: 'Vice',
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 0, width: 1920, height: 1040 },
  size: { width: 1920, height: 1080 },
  workAreaSize: { width: 1920, height: 1040 },
  scaleFactor: 1,
  rotation: 0,
  internal: false,
  touchSupport: 'unknown',
  monochrome: false,
  colorDepth: 24,
  colorSpace: '',
  depthPerComponent: 8,
  displayFrequency: 60,
  accelerometerSupport: 'unknown',
  detected: true,
};
const screen = inert(
  'screen',
  Object.assign(new EventEmitter(), {
    getAllDisplays: () => [display],
    getPrimaryDisplay: () => display,
    getDisplayNearestPoint: () => display,
    getDisplayMatching: () => display,
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    screenToDipPoint: (p: unknown) => p,
    dipToScreenPoint: (p: unknown) => p,
  })
);

const powerSaveBlocker = inert('powerSaveBlocker', {
  start: () => 0,
  stop: () => undefined,
  isStarted: () => false,
});

// ---------------------------------------------------------------------------
// Vice API (require('vice'))
// ---------------------------------------------------------------------------

const viceEvents = new EventEmitter();
type LaunchEvent = { cwd: string; sessionId: string };
let pendingLaunch: LaunchEvent | null = null;
function emitLaunch(ev: LaunchEvent): void {
  for (const cb of viceEvents.listeners('launch') as Array<(e: LaunchEvent) => unknown>) {
    try {
      const r = cb({ ...ev });
      if (r && typeof (r as Promise<unknown>).catch === 'function') {
        (r as Promise<unknown>).catch((err) => console.error("[vice] vice.on('launch') handler failed:", err));
      }
    } catch (err) {
      console.error("[vice] vice.on('launch') listener threw:", err);
    }
  }
}
viceEvents.setMaxListeners(100);

/** JSON round-trip (structured-clone safe; undefined stays undefined). Throws on cycles/BigInt. */
function plainValue(v: unknown): unknown {
  if (v === undefined) return undefined;
  const json = JSON.stringify(v);
  return json === undefined ? undefined : JSON.parse(json);
}

// ---- module <-> module (vice.exports / vice.modules) ----

type ExportFn = (ctx: { from: string }, ...args: any[]) => unknown;
const exportHandlers = new Map<string, ExportFn>();
let modulesList: HostModuleInfo[] = [];
let modulesListJson = '[]';
let readyAt = 0;

function setModulesList(list: HostModuleInfo[], emit: boolean): void {
  const next = Array.isArray(list) ? list : [];
  const json = JSON.stringify(next);
  if (json === modulesListJson) return;
  modulesList = next;
  modulesListJson = json;
  if (emit) {
    try {
      viceEvents.emit('modules-change');
    } catch (err) {
      console.error("[vice] vice.on('modules-change') listener threw:", err);
    }
  }
}

function exportName(name: unknown): string {
  if (typeof name !== 'string' || !name || name.length > 128) {
    throw new TypeError('Export name must be a non-empty string (max 128 chars).');
  }
  return name;
}

async function handleExportCall(msg: Extract<MainToHost, { t: 'export-call' }>): Promise<void> {
  const reply = (r: { ok: boolean; result?: unknown; error?: string; code?: string }) =>
    post({ t: 'export-result', id: msg.id, ...r });
  let fn = exportHandlers.get(msg.name);
  // Handlers registered a moment after startup (async init) still get early calls.
  for (let waited = 0; !fn && Date.now() - readyAt < 10_000 && waited < 2_000; waited += 100) {
    await new Promise((r) => setTimeout(r, 100));
    fn = exportHandlers.get(msg.name);
  }
  if (!fn) {
    reply({ ok: false, code: 'NO_EXPORT', error: `Module "${init.moduleId}" has no export "${msg.name}".` });
    return;
  }
  let result: unknown;
  try {
    result = await fn({ from: String(msg.from || '') }, ...(Array.isArray(msg.args) ? msg.args : []));
  } catch (err: any) {
    reply({
      ok: false,
      error: err?.message ?? String(err),
      code: typeof err?.code === 'string' ? err.code : undefined,
    });
    return;
  }
  try {
    reply({ ok: true, result: plainValue(result) });
  } catch (err) {
    reply({ ok: false, error: `Result of export "${msg.name}" is not JSON-serializable: ${(err as Error)?.message || err}` });
  }
}

async function handleUninstall(id: number): Promise<void> {
  const listeners = viceEvents.listeners('uninstall') as Array<() => unknown>;
  if (listeners.length === 0) {
    post({ t: 'uninstall-done', id, handled: false });
    return;
  }
  await Promise.allSettled(
    listeners.map((cb) =>
      Promise.resolve()
        .then(() => cb())
        .catch((err) => console.error("[vice] vice.on('uninstall') handler failed:", err))
    )
  );
  post({ t: 'uninstall-done', id, handled: true });
}
let storageCache: Record<string, unknown> | null = null;
function storageFile(): string {
  return path.join(init.dataDir, 'vice-storage.json');
}
function loadStorage(): Record<string, unknown> {
  if (storageCache) return storageCache;
  const file = storageFile();
  let text: string | null = null;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    storageCache = {}; // no storage yet
    return storageCache;
  }
  try {
    // Tolerate a UTF-8 BOM (files written by e.g. PowerShell's Set-Content -Encoding UTF8)
    const raw = JSON.parse(text.replace(/^﻿/, ''));
    storageCache = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch (err) {
    // Never silently overwrite an unreadable store on the next save: keep it aside and say so.
    const aside = `${file}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(file, aside);
    } catch {
      /* ignore */
    }
    console.log(`[vice] storage file was unreadable (${(err as Error).message}); moved to ${aside}`);
    storageCache = {};
  }
  return storageCache!;
}
function saveStorage(): void {
  const file = storageFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(storageCache ?? {}, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function buildViceApi(): any {
  return {
    get moduleId() {
      return init.moduleId;
    },
    get moduleDir() {
      return init.moduleDir;
    },
    get dataDir() {
      return init.dataDir;
    },
    get viceVersion() {
      return init.viceVersion;
    },
    ui: {
      send: (channel: string, ...args: unknown[]) => post({ t: 'ui-send', channel: String(channel), args }),
      open: () => request<void>('ui.open').then(() => undefined),
      isOpen: () => guests.size > 0,
    },
    notify: (title: string, body?: string, options?: { webhook?: boolean }) =>
      request<void>('notify', {
        title: String(title ?? ''),
        body: String(body ?? ''),
        webhook: options?.webhook === true,
      }).then(() => undefined),
    storage: {
      get: (key: string, fallback?: unknown) => {
        const s = loadStorage();
        return Object.prototype.hasOwnProperty.call(s, key) ? s[key] : fallback;
      },
      set: (key: string, value: unknown) => {
        const s = loadStorage();
        s[String(key)] = value === undefined ? null : JSON.parse(JSON.stringify(value));
        saveStorage();
      },
      delete: (key: string) => {
        const s = loadStorage();
        delete s[String(key)];
        saveStorage();
      },
      all: () => ({ ...loadStorage() }),
    },
    terminal: {
      open: (opts: { tool?: string; cwd?: string } = {}) =>
        request<void>('terminal.open', { tool: String(opts?.tool ?? 'shell'), cwd: String(opts?.cwd ?? '') }).then(() => undefined),
      run: (opts: { command?: string; args?: unknown[]; cwd?: string; title?: string } = {}) =>
        request<void>('terminal.run', {
          command: String(opts?.command ?? ''),
          args: Array.isArray(opts?.args) ? opts.args.map((a) => String(a)) : [],
          cwd: opts?.cwd ? String(opts.cwd) : '',
          title: opts?.title ? String(opts.title) : '',
        }).then(() => undefined),
    },
    theme: {
      get: () => JSON.parse(JSON.stringify(theme)),
    },
    exports: {
      handle: (name: string, fn: ExportFn) => {
        const n = exportName(name);
        if (typeof fn !== 'function') throw new TypeError('vice.exports.handle(name, fn): fn must be a function.');
        exportHandlers.set(n, fn);
      },
      remove: (name: string) => {
        exportHandlers.delete(String(name));
      },
    },
    modules: {
      isAvailable: (id: string) => modulesList.some((m) => m.id === id && m.enabled),
      list: () =>
        modulesList.map((m) => ({ ...m, uses: m.uses ? [...m.uses] : undefined, requires: Array.isArray(m.requires) ? [...m.requires] : [] })),
      open: (id: string) => request<void>('modules.open', { id: String(id ?? '') }).then(() => undefined),
      call: (id: string, name: string, args?: unknown[], options?: { timeoutMs?: number }) => {
        let plainArgs: unknown;
        try {
          if (args !== undefined && !Array.isArray(args)) throw new TypeError('args must be an array.');
          plainArgs = plainValue(args ?? []);
        } catch (err) {
          return Promise.reject(err instanceof Error ? err : new Error(String(err)));
        }
        return request('modules.call', {
          id: String(id ?? ''),
          name: String(name ?? ''),
          args: plainArgs,
          timeoutMs: typeof options?.timeoutMs === 'number' ? options.timeoutMs : undefined,
        });
      },
      on: (event: 'change', cb: () => void) => {
        if (event !== 'change') throw new Error(`Unknown vice.modules event "${String(event)}".`);
        viceEvents.on('modules-change', cb);
        return () => viceEvents.off('modules-change', cb);
      },
    },
    workspace: {
      openPreview: (filePath: string, line?: number, opts?: { sessionId?: string }) =>
        request<void>('workspace.openPreview', {
          path: String(filePath ?? ''),
          line: typeof line === 'number' && Number.isFinite(line) ? Math.floor(line) : undefined,
          sessionId: opts && typeof opts.sessionId === 'string' ? opts.sessionId : undefined,
        }).then(() => undefined),
      openDiff: (folder: string) =>
        request<void>('workspace.openDiff', { folder: String(folder ?? '') }).then(() => undefined),
      openBeside: (sessionId: string) =>
        request<void>('workspace.openBeside', { sessionId: String(sessionId ?? '') }).then(() => undefined),
    },
    activity: {
      /** Card features this Vice draws (modules feature-detect, e.g. the header pin). */
      supports: Object.freeze(['pinnable', 'refreshable']),
      show: (card: unknown) => {
        let plain: unknown;
        try {
          if (!card || typeof card !== 'object' || Array.isArray(card)) throw new TypeError('vice.activity.show(card): card must be an object.');
          plain = plainValue(card);
        } catch (err) {
          return Promise.reject(err instanceof Error ? err : new Error(String(err)));
        }
        return request<string>('activity.show', { card: plain });
      },
      update: (id: string, patch: unknown) => {
        let plain: unknown;
        try {
          if (patch !== undefined && (!patch || typeof patch !== 'object' || Array.isArray(patch))) {
            throw new TypeError('vice.activity.update(id, patch): patch must be an object.');
          }
          plain = plainValue(patch ?? {});
        } catch (err) {
          return Promise.reject(err instanceof Error ? err : new Error(String(err)));
        }
        return request<void>('activity.update', { id: String(id ?? ''), patch: plain }).then(() => undefined);
      },
      close: (id: string) => request<void>('activity.close', { id: String(id ?? '') }).then(() => undefined),
    },
    sessions: {
      get: (id: string) => request<unknown>('sessions.get', { id: String(id ?? '') }),
      /** Type a prompt into an agent session and press Enter. Needs the "terminal" permission. */
      sendPrompt: (id: string, text: string, options?: { submit?: boolean }) =>
        request<void>('sessions.sendPrompt', {
          id: String(id ?? ''),
          text: String(text ?? ''),
          submit: options?.submit !== false,
        }).then(() => undefined),
      focus: (id: string) => request<void>('sessions.focus', { id: String(id ?? '') }).then(() => undefined),
    },
    agents: {
      claudeConfigDirs: () => request<string[]>('agents.claudeConfigDirs'),
      claudeSdk: (options?: { profileId?: string }) =>
        request<{ command: string; args: string[]; env: Record<string, string>; profile: { id: string; name: string } }>(
          'agents.claudeSdk',
          { profileId: String(options?.profileId ?? '') }
        ),
      get viceExecutable() {
        return init.viceExecutable;
      },
    },
    on: (
      event: 'theme' | 'ui-open' | 'ui-close' | 'uninstall' | 'modules-change' | 'activity-action' | 'launch',
      cb: (...args: any[]) => void
    ) => {
      viceEvents.on(event, cb);
      // A launch that arrived before the module listened (its backend was just started for it)
      if (event === 'launch' && pendingLaunch) {
        const ev = pendingLaunch;
        pendingLaunch = null;
        setImmediate(() => emitLaunch(ev));
      }
      return () => viceEvents.off(event, cb);
    },
    off: (event: string, cb: (...args: any[]) => void) => viceEvents.off(event, cb),
    log: (...args: unknown[]) => console.log(...args),
  };
}

// ---------------------------------------------------------------------------
// electron shim assembly + require/import hooks
// ---------------------------------------------------------------------------

function buildElectronShim(): any {
  let real: any = {};
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    real = require('electron');
  } catch {
    /* ignore */
  }
  const known: Record<string, unknown> = {
    app,
    ipcMain,
    BrowserWindow: BrowserWindowStub,
    BrowserView: unsupported('BrowserView'),
    WebContentsView: unsupported('WebContentsView'),
    BaseWindow: unsupported('BaseWindow'),
    dialog,
    shell,
    Notification: NotificationShim,
    nativeTheme,
    clipboard,
    safeStorage,
    nativeImage,
    Tray: TrayStub,
    Menu: MenuShim,
    MenuItem: MenuItemShim,
    globalShortcut,
    screen,
    powerSaveBlocker,
    powerMonitor: inert('powerMonitor', Object.assign(new EventEmitter(), { getSystemIdleTime: () => 0, getSystemIdleState: () => 'active', isOnBatteryPower: () => false })),
    crashReporter: inert('crashReporter', { start: () => undefined, getParameters: () => ({}) }),
    autoUpdater: inert('autoUpdater', new EventEmitter()),
    net: real.net ?? unsupported('net'),
    systemPreferences: real.systemPreferences ?? unsupported('systemPreferences'),
    session: unsupported('session'),
    protocol: unsupported('protocol'),
    webContents: unsupported('webContents'),
    desktopCapturer: unsupported('desktopCapturer'),
    contextBridge: unsupported('contextBridge (renderer-only)'),
    ipcRenderer: unsupported('ipcRenderer (renderer-only)'),
    webFrame: unsupported('webFrame (renderer-only)'),
    utilityProcess: unsupported('utilityProcess'),
    MessageChannelMain: real.MessageChannelMain ?? unsupported('MessageChannelMain'),
    inAppPurchase: unsupported('inAppPurchase'),
    TouchBar: unsupported('TouchBar'),
    pushNotifications: unsupported('pushNotifications'),
  };
  return new Proxy(known, {
    get(t, prop) {
      if (typeof prop === 'symbol') return undefined;
      if (prop in t) return t[prop];
      if (prop === '__esModule' || prop === 'default' || prop === 'then') return prop === 'default' ? t : undefined;
      return unsupported(String(prop));
    },
  });
}

function buildUpdaterStub(): any {
  const autoUpdater = inert(
    'autoUpdater',
    Object.assign(new EventEmitter(), {
      autoDownload: false,
      autoInstallOnAppQuit: false,
      allowPrerelease: false,
      logger: null,
      checkForUpdates: () => Promise.resolve(null),
      checkForUpdatesAndNotify: () => Promise.resolve(null),
      downloadUpdate: () => Promise.resolve([]),
      quitAndInstall: () => undefined,
      setFeedURL: () => undefined,
    })
  );
  return { autoUpdater, default: { autoUpdater }, NsisUpdater: class {}, AppImageUpdater: class {}, MacUpdater: class {}, CancellationToken: class {} };
}

const SHIM_KEY = Symbol.for('vice.module.shims');

function installHooks(): void {
  const shims: Record<string, any> = {
    electron: buildElectronShim(),
    vice: buildViceApi(),
    'electron-updater': buildUpdaterStub(),
  };
  shims['electron/main'] = shims.electron;
  shims['electron/common'] = shims.electron;
  (globalThis as any)[SHIM_KEY] = shims;

  // CommonJS
  const M = Module as any;
  const origLoad = M._load;
  M._load = function (requestName: string, parent: unknown, isMain: boolean) {
    if (typeof requestName === 'string' && Object.prototype.hasOwnProperty.call(shims, requestName)) {
      return shims[requestName];
    }
    return origLoad.call(this, requestName, parent, isMain);
  };

  // ES modules (import { app } from 'electron')
  const register = (Module as any).register as undefined | ((spec: string, parentURL?: string) => void);
  if (typeof register === 'function') {
    const exportsOf: Record<string, string[]> = {};
    for (const [name, value] of Object.entries(shims)) {
      exportsOf[name] = Object.keys(value).filter((k) => /^[A-Za-z_$][\w$]*$/.test(k) && k !== 'default');
    }
    const hooks = `
const names = ${JSON.stringify(Object.keys(shims))};
const exportsOf = ${JSON.stringify(exportsOf)};
export async function resolve(specifier, context, next) {
  if (names.includes(specifier)) return { url: 'vice-shim:' + specifier, shortCircuit: true };
  return next(specifier, context);
}
export async function load(url, context, next) {
  if (url.startsWith('vice-shim:')) {
    const name = url.slice('vice-shim:'.length);
    const lines = ['const m = globalThis[Symbol.for("vice.module.shims")][' + JSON.stringify(name) + '];', 'export default m;'];
    for (const k of exportsOf[name] || []) lines.push('export const ' + k + ' = m[' + JSON.stringify(k) + '];');
    return { format: 'module', source: lines.join('\\n'), shortCircuit: true };
  }
  return next(url, context);
}`;
    try {
      register(`data:text/javascript,${encodeURIComponent(hooks)}`, pathToFileURL(init.moduleDir + path.sep).href);
    } catch (err) {
      console.log(`[vice] ESM hooks unavailable: ${(err as Error)?.message || err}`);
    }
  }
}

function isEsmEntry(file: string): boolean {
  if (/\.mjs$/i.test(file)) return true;
  if (/\.cjs$/i.test(file)) return false;
  let dir = path.dirname(file);
  for (;;) {
    const pkg = path.join(dir, 'package.json');
    if (fs.existsSync(pkg)) {
      try {
        return JSON.parse(fs.readFileSync(pkg, 'utf8')).type === 'module';
      } catch {
        return false;
      }
    }
    if (path.resolve(dir).toLowerCase() === path.resolve(init.moduleDir).toLowerCase()) return false;
    const up = path.dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
}

// ---------------------------------------------------------------------------
// Message loop
// ---------------------------------------------------------------------------

let started = false;
let shuttingDown = false;

function emitUiLoaded(): void {
  firstLoaded = true;
  for (const w of windows) (w as any)._emitLoaded?.();
}

async function handleInvoke(msg: Extract<MainToHost, { t: 'invoke' }>): Promise<void> {
  const fail = (error: string) => post({ t: 'invoke-result', id: msg.id, ok: false, error });
  const handler = await ipcMain.getHandler(msg.channel, 5000);
  if (!handler) {
    fail(`No handler registered for '${msg.channel}'`);
    return;
  }
  const sender = guestSender(msg.guestId);
  const event = {
    sender,
    senderFrame: { url: msg.url, frameTreeNodeId: 0, processId: 0, routingId: 0, send: sender.send },
    frameId: 0,
    processId: 0,
    type: 'frame',
  };
  try {
    const result = await handler(event, ...(msg.args || []));
    try {
      parentPort.postMessage({ t: 'invoke-result', id: msg.id, ok: true, result } satisfies HostToMain);
    } catch (err) {
      fail(`Handler result for '${msg.channel}' could not be cloned: ${(err as Error)?.message || err}`);
    }
  } catch (err) {
    fail((err as Error)?.message ?? String(err));
  }
}

function handleSend(msg: Extract<MainToHost, { t: 'send' }>): void {
  const sender = guestSender(msg.guestId);
  const event: any = {
    sender,
    senderFrame: { url: msg.url, send: sender.send },
    frameId: 0,
    processId: 0,
    returnValue: undefined,
    ports: [],
    reply: (channel: string, ...args: unknown[]) => sender.send(channel, ...args),
  };
  try {
    ipcMain.emit(msg.channel, event, ...(msg.args || []));
  } catch (err) {
    console.error(`[vice] ipcMain.on('${msg.channel}') listener threw:`, err);
  }
}

async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    app.isQuitting = true;
    app.emit('before-quit', makeEvent());
    app.emit('will-quit', makeEvent());
    for (const w of Array.from(windows)) {
      try {
        (w as any).destroy();
      } catch {
        /* ignore */
      }
    }
    app.emit('quit', makeEvent(), 0);
  } catch (err) {
    console.error('[vice] error during shutdown:', err);
  }
  setTimeout(() => process.exit(0), 150);
}

async function start(payload: HostInitPayload): Promise<void> {
  init = payload;
  theme = payload.theme;
  setModulesList(payload.modules || [], false);
  for (const g of payload.guests || []) guests.set(g.guestId, { url: g.url, loaded: g.loaded });
  firstLoaded = payload.guests?.some((g) => g.loaded) ?? false;
  // The module sees a plain "electron <backend>" command line, not Vice's.
  process.argv = [process.execPath, payload.backendPath];
  try {
    Object.defineProperty(process, 'parentPort', { value: undefined, configurable: true, writable: true });
  } catch {
    /* ignore */
  }
  process.on('unhandledRejection', (reason) => {
    console.error('[vice] Unhandled promise rejection in module backend:', reason);
  });
  installHooks();
  try {
    if (isEsmEntry(payload.backendPath)) {
      await import(pathToFileURL(payload.backendPath).href);
    } else {
      // isMain=true: the backend becomes require.main, like Electron's "main" script.
      (Module as any)._load(payload.backendPath, null, true);
    }
  } catch (err) {
    console.error('[vice] Module backend failed to load:', err);
    process.exit(1);
    return;
  }
  // Electron lifecycle: will-finish-launching -> ready (handlers registered with app.on('ready')).
  setImmediate(() => {
    app.emit('will-finish-launching');
    app.emit('ready', makeEvent(), {});
    setImmediate(() => {
      readyAt = Date.now();
      post({ t: 'ready' });
      if (firstLoaded) emitUiLoaded();
    });
  });
}

parentPort.on('message', (e: { data: MainToHost }) => {
  const msg = e?.data;
  if (!msg || typeof msg !== 'object') return;
  switch (msg.t) {
    case 'init':
      if (started) return;
      started = true;
      start(msg.payload).catch((err) => {
        console.error('[vice] host start failed:', err);
        process.exit(1);
      });
      break;
    case 'invoke':
      handleInvoke(msg).catch((err) => post({ t: 'invoke-result', id: msg.id, ok: false, error: String(err?.message || err) }));
      break;
    case 'send':
      handleSend(msg);
      break;
    case 'host-result': {
      const p = pendingReq.get(msg.id);
      if (!p) return;
      pendingReq.delete(msg.id);
      if (msg.ok) p.resolve(msg.result);
      else {
        const err = new Error(msg.error || 'Vice request failed') as Error & { code?: string };
        if (msg.code) err.code = msg.code;
        p.reject(err);
      }
      break;
    }
    case 'theme': {
      theme = msg.theme;
      viceEvents.emit('theme', JSON.parse(JSON.stringify(theme)));
      nativeTheme.emit('updated');
      break;
    }
    case 'ui-attached':
      guests.set(msg.guestId, { url: msg.url, loaded: false });
      viceEvents.emit('ui-open', { guestId: msg.guestId });
      break;
    case 'ui-loaded':
      guests.set(msg.guestId, { url: msg.url, loaded: true });
      emitUiLoaded();
      break;
    case 'ui-detached':
      guests.delete(msg.guestId);
      guestProxies.get(msg.guestId)?.emit?.('destroyed');
      guestProxies.delete(msg.guestId);
      viceEvents.emit('ui-close', { guestId: msg.guestId });
      break;
    case 'notification-click': {
      const n = notifications.get(msg.nid);
      if (n) n.emit('click', makeEvent());
      break;
    }
    case 'shortcut': {
      const cb = shortcutCallbacks.get(normAccel(msg.accelerator));
      try {
        cb?.();
      } catch (err: any) {
        console.log(`[vice] globalShortcut callback failed: ${err?.message || err}`);
      }
      break;
    }
    case 'export-call':
      handleExportCall(msg).catch((err) =>
        post({ t: 'export-result', id: msg.id, ok: false, error: String(err?.message || err) })
      );
      break;
    case 'modules':
      setModulesList(msg.list, true);
      break;
    case 'activity-action': {
      const ev: {
        cardId: string;
        actionId?: string;
        questionId?: string;
        answer?: string;
        item?: { op: 'toggle' | 'edit' | 'add'; id?: string; text?: string };
      } = { cardId: String(msg.cardId || '') };
      if (typeof msg.actionId === 'string') ev.actionId = msg.actionId;
      if (msg.item && typeof msg.item === 'object') ev.item = { ...msg.item };
      if (typeof msg.questionId === 'string') ev.questionId = msg.questionId;
      if (typeof msg.answer === 'string') ev.answer = msg.answer;
      for (const cb of viceEvents.listeners('activity-action') as Array<(e: typeof ev) => unknown>) {
        try {
          const r = cb({ ...ev });
          if (r && typeof (r as Promise<unknown>).catch === 'function') {
            (r as Promise<unknown>).catch((err) => console.error("[vice] vice.on('activity-action') handler failed:", err));
          }
        } catch (err) {
          console.error("[vice] vice.on('activity-action') listener threw:", err);
        }
      }
      break;
    }
    case 'launch': {
      const ev = { cwd: typeof msg.cwd === 'string' ? msg.cwd : '', sessionId: typeof msg.sessionId === 'string' ? msg.sessionId : '' };
      if (viceEvents.listenerCount('launch')) emitLaunch(ev);
      else pendingLaunch = ev;
      break;
    }
    case 'uninstall':
      handleUninstall(msg.id).catch(() => post({ t: 'uninstall-done', id: msg.id, handled: false }));
      break;
    case 'shutdown':
      shutdown().catch(() => process.exit(0));
      break;
    default:
      break;
  }
});
