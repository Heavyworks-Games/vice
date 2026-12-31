import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  net,
  Notification,
  powerMonitor,
  protocol,
  screen,
  shell,
  Tray,
} from 'electron';
import { SettingsStore, sanitizeRendererSettingsPatch } from './services/settingsStore';
import { pathPolicy } from './services/pathPolicy';
import { writeFileAtomicSync } from './services/fsUtil';
import {
  permanentlyDeleteHistoryItem,
  purgeExpiredTrashedChats,
  scanAllHistory,
  searchHistoryFullText,
} from './services/historyScanner';
import { PtyManager } from './services/ptyManager';
import { RemoteBridge } from './services/remoteBridge';
import { buildSessionFeed } from './services/sessionFeed';
import { checkForUpdates, installKind, prepareUpdate } from './services/updater';
import {
  getGitDiffSummary,
  getGitFileDiff,
  getGitStatus,
  gitCommit,
  gitCreateWorktree,
  gitDiscardFile,
  gitListWorktrees,
  gitPush,
  gitRemoveWorktree,
  gitStageFile,
  gitUnstageFile,
} from './services/gitService';
import { getDailyUsageSummary, getSessionContextUsage } from './services/usageStats';
import { listProjectDir, searchProjectFiles } from './services/fileExplorer';
import { sendWebhookNotification } from './services/notifier';
import { extractOpenTool, syncExplorerContextMenu } from './services/explorerMenu';
import type { ExplorerLaunchTool } from './services/explorerMenu';
import { ModuleManager } from './services/modules/moduleManager';
import {
  classifyFileKind,
  getFileExtension,
  parsePathAndLine,
} from '../src/shared/filePreview';
import { opensAsProgram, setStartAtLogin } from './services/desktop';
import { adoptLoginShellPath, IS_MAC } from './services/platform';
import { isMaskedSecret, maskSecret } from '../src/shared/types';
import type {
  InstallTarget,
  AppSettings,
  CreateSessionRequest,
  FileInspectResult,
  HistoryScanResult,
  RemoteAccessSettings,
} from '../src/shared/types';

// Register custom local-media protocol before app.ready for fast, range-capable preview tabs
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'vice-file',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      // no bypassCSP: the renderer CSP explicitly allows vice-file: for img/media/frame
    },
  },
  {
    // Vice module UIs (<webview> tabs). Each module's isolated session serves only its own folder.
    scheme: 'vice-module',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

// The app is shown as "Vice". app.setName stays 'Vice Terminal' on purpose: it names the
// userData folder (%APPDATA%\Vice Terminal) that holds settings, modules and module data, and
// the Explorer menu DLL reads its icons from there. Renaming it would orphan all of that.
app.setName('Vice Terminal');
if (process.platform === 'win32') {
  app.setAppUserModelId('com.vice.terminal');
}

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let settingsStore: SettingsStore;
let ptyManager: PtyManager;
let remoteBridge: RemoteBridge;
let moduleManager: ModuleManager | null = null;
let pendingLaunchFolder: string | null = null;

const isDev = !app.isPackaged && Boolean(process.env.VITE_DEV_SERVER_URL || process.argv.includes('--dev'));

interface WindowBoundsState {
  width: number;
  height: number;
  x?: number;
  y?: number;
  maximized?: boolean;
}

/**
 * Launchers (vice.cmd / vice.ps1 / Start-Vice.cmd) start Vice with the user's home folder as the
 * process cwd and pass the shell's current folder as `--launch-cwd=<dir>`, so relative folder
 * args (`vice .`) still resolve while executables are never looked up from a project folder.
 */
function extractLaunchCwd(argv: string[]): string | undefined {
  for (const arg of argv) {
    if (typeof arg !== 'string' || !arg.toLowerCase().startsWith('--launch-cwd=')) continue;
    const value = arg.slice('--launch-cwd='.length).replace(/^"+|"+$/g, '').trim();
    if (value && path.isAbsolute(value) && !value.startsWith('\\\\')) return path.resolve(value);
  }
  return undefined;
}

function extractFolderArg(argv: string[], workingDir?: string): string | null {
  // argv[0] is the exe. In dev the app path is also a positional arg, and for second-instance
  // command lines Chromium reorders switches before positionals — so skip it by value, not index.
  const appPath = app.isPackaged ? '' : path.resolve(app.getAppPath()).toLowerCase();
  const baseDir = extractLaunchCwd(argv) || workingDir || process.cwd();
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg || arg.startsWith('-')) continue;
    if (appPath && path.resolve(baseDir, arg).toLowerCase() === appPath) continue;
    const candidate = path.isAbsolute(arg)
      ? arg
      : path.resolve(baseDir, arg);
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
        return path.resolve(candidate);
      }
    } catch {
      // ignore invalid path arg
    }
  }
  return null;
}

// Resolve the launch folder before leaving the launch cwd, then never run with a project folder
// as the process cwd (Windows resolves bare executable names from the cwd first).
const initialLaunchFolder = extractFolderArg(process.argv);
const initialLaunchTool = extractOpenTool(process.argv);

/**
 * "Open <tool> here" requests from the Explorer context menu. Queued in main and pulled by the
 * renderer once it has bootstrapped (first launch) or when notified (running / tray instance).
 */
type LaunchRequest = {
  folder: string;
  tool: Exclude<ExplorerLaunchTool, 'here'>;
  run?: { command: string; args: string[] };
  title?: string;
};
const pendingLaunchRequests: LaunchRequest[] = [];
function queueLaunchRequest(
  folder: string | null,
  tool: ExplorerLaunchTool | null,
  extra?: { run?: LaunchRequest['run']; title?: string }
): boolean {
  if (!folder || !tool || tool === 'here') return false;
  pendingLaunchRequests.push({ folder, tool, ...(extra?.run ? { run: extra.run } : {}), ...(extra?.title ? { title: extra.title } : {}) });
  return true;
}
try {
  process.chdir(os.homedir());
} catch {
  // non-fatal
}

function resolveAppIcon(): Electron.NativeImage | undefined {
  const candidates = [
    path.join(app.getAppPath(), 'assets', 'icon.ico'),
    path.join(app.getAppPath(), 'assets', 'icon.png'),
    path.join(__dirname, '..', 'assets', 'icon.ico'),
    path.join(__dirname, '..', 'assets', 'icon.png'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      const img = nativeImage.createFromPath(candidate);
      if (!img.isEmpty()) return img;
    }
  }
  return undefined;
}

function getBoundsPath(): string {
  return path.join(app.getPath('userData'), 'vice-window.json');
}

function loadWindowBounds(): WindowBoundsState {
  try {
    const raw = fs.readFileSync(getBoundsPath(), 'utf8');
    const parsed = JSON.parse(raw) as Partial<WindowBoundsState>;
    return {
      width: Math.max(960, Number(parsed.width) || 1480),
      height: Math.max(620, Number(parsed.height) || 920),
      x: typeof parsed.x === 'number' ? parsed.x : undefined,
      y: typeof parsed.y === 'number' ? parsed.y : undefined,
      maximized: Boolean(parsed.maximized),
    };
  } catch {
    return { width: 1480, height: 920 };
  }
}

function saveWindowBounds(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  try {
    const maximized = win.isMaximized();
    const bounds = maximized ? win.getNormalBounds() : win.getBounds();
    const state: WindowBoundsState = {
      width: bounds.width,
      height: bounds.height,
      x: bounds.x,
      y: bounds.y,
      maximized,
    };
    writeFileAtomicSync(getBoundsPath(), JSON.stringify(state, null, 2));
  } catch {
    // non-fatal
  }
}

function sendToRenderer(channel: string, payload: unknown): void {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  mainWindow.webContents.send(channel, payload);
}

function isPositionVisible(x: number, y: number, width: number, height: number): boolean {
  try {
    const displays = screen.getAllDisplays();
    return displays.some((d) => {
      const b = d.workArea;
      return x + width > b.x + 80 && x < b.x + b.width - 80 && y + height > b.y + 80 && y < b.y + b.height - 80;
    });
  } catch {
    return false;
  }
}

function spawnNewViceInstance(): void {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  // --new-window bypasses the single-instance lock (otherwise the child just focuses us and exits)
  const args = app.isPackaged ? ['--new-window'] : [app.getAppPath(), '--new-window'];
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: 'ignore',
    env,
    cwd: os.homedir(),
  });
  child.unref();
}

function createTray(): void {
  if (tray) return;
  const icon = resolveAppIcon();
  if (!icon) return;

  tray = new Tray(icon.resize({ width: 16, height: 16 }));
  tray.setToolTip('Vice');

  const showWindow = () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow();
      return;
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  };

  const contextMenu = Menu.buildFromTemplate([
    { label: 'Open Vice', click: showWindow },
    { label: 'New Window', click: () => spawnNewViceInstance() },
    { type: 'separator' },
    {
      label: 'Quit Vice',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
}

// Asked early, awaited before anything is looked up on PATH (no-op on Windows)
const loginShellPath = adoptLoginShellPath().catch(() => {});

let registeredQuakeShortcut = '';
let launchedMinimized = process.argv.includes('--minimized');

function toggleQuakeWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isVisible() && mainWindow.isFocused()) {
    mainWindow.hide();
  } else {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
}

/**
 * Whole-UI zoom. uiScale 0 = auto: large DIP work areas (4K at 100-150% Windows scaling)
 * get a bigger UI so 12px labels stay readable; explicit values are used as-is.
 */
export function resolveUiScale(s: AppSettings | undefined, win: BrowserWindow | null): number {
  const explicit = Number(s?.uiScale);
  if (Number.isFinite(explicit) && explicit > 0) return Math.max(0.8, Math.min(1.6, explicit));
  try {
    const display = win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay();
    const w = display.workAreaSize.width;
    if (w >= 3200) return 1.25;
    if (w >= 2400) return 1.15;
  } catch {
    // screen not ready
  }
  return 1;
}

function applyUiScale(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const factor = resolveUiScale(settingsStore?.get(), mainWindow);
    if (Math.abs(mainWindow.webContents.getZoomFactor() - factor) > 0.001) {
      mainWindow.webContents.setZoomFactor(factor);
    }
  } catch {
    // non-fatal
  }
}

let lastExplorerMenuEnabled: boolean | null = null;

function applySystemIntegrationSettings(s: AppSettings): void {
  applyUiScale();
  // Test instance (scripts/smoke.mjs): leave the machine's menus, login items and hotkeys alone
  if (process.env.VICE_SMOKE) return;
  const explorerMenu = s.explorerContextMenu !== false;
  if (explorerMenu !== lastExplorerMenuEnabled) {
    lastExplorerMenuEnabled = explorerMenu;
    syncExplorerContextMenu(explorerMenu).catch(() => {});
  }
  // 1) Start at login (packaged app only so dev electron isn't registered)
  if (app.isPackaged) {
    try {
      setStartAtLogin(Boolean(s.startWithWindows), Boolean(s.startMinimizedToTray));
    } catch {
      // non-fatal
    }
  }

  // 2) Global Quake Hotkey (e.g. Alt+Space)
  const nextShortcut = (s.quakeShortcut || '').trim();
  if (registeredQuakeShortcut && registeredQuakeShortcut !== nextShortcut) {
    try {
      globalShortcut.unregister(registeredQuakeShortcut);
    } catch {
      // ignore
    }
    registeredQuakeShortcut = '';
  }
  if (nextShortcut && nextShortcut !== registeredQuakeShortcut) {
    try {
      if (globalShortcut.register(nextShortcut, toggleQuakeWindow)) {
        registeredQuakeShortcut = nextShortcut;
      }
    } catch {
      // invalid or busy accelerator
    }
  }
}

/** The standard macOS menu: without it Cmd+Q, Cmd+H and copy / paste in text fields do nothing. */
function setMacMenu(): void {
  if (!IS_MAC) return;
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { role: 'appMenu' },
      { role: 'editMenu' },
      { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }] },
    ])
  );
}

function createWindow(): void {
  const bounds = loadWindowBounds();
  const useSavedPos =
    typeof bounds.x === 'number' &&
    typeof bounds.y === 'number' &&
    isPositionVisible(bounds.x, bounds.y, bounds.width, bounds.height);

  const appIcon = resolveAppIcon();

  mainWindow = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    ...(useSavedPos ? { x: bounds.x, y: bounds.y } : {}),
    minWidth: 960,
    minHeight: 620,
    backgroundColor: '#0d0e11',
    ...(appIcon ? { icon: appIcon } : {}),
    // macOS keeps its own window buttons (the title bar leaves room for them)
    ...(IS_MAC ? { trafficLightPosition: { x: 13, y: 11 } } : { frame: false }),
    titleBarStyle: 'hidden',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // preload only uses contextBridge / ipcRenderer / webUtils -> works sandboxed
      sandbox: true,
      // Only for Vice module tabs; every attach is validated in will-attach-webview below.
      webviewTag: true,
    },
  });

  const revealWindow = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (!mainWindow.isVisible()) {
      mainWindow.show();
    }
    if (bounds.maximized && !mainWindow.isMaximized()) {
      mainWindow.maximize();
    }
    mainWindow.focus();
  };

  if (!launchedMinimized) {
    mainWindow.once('ready-to-show', revealWindow);
    setTimeout(revealWindow, 1500);
  }

  let saveTimer: NodeJS.Timeout | null = null;
  const scheduleBoundsSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (mainWindow) saveWindowBounds(mainWindow);
    }, 350);
  };
  mainWindow.on('resize', scheduleBoundsSave);
  mainWindow.on('move', scheduleBoundsSave);

  // Interface scale: apply on every load and re-evaluate "Auto" when the window lands on
  // another monitor (4K vs 1080p) or display scaling changes.
  mainWindow.webContents.on('did-finish-load', applyUiScale);
  mainWindow.on('moved', applyUiScale);
  const onDisplayMetrics = () => applyUiScale();
  screen.on('display-metrics-changed', onDisplayMetrics);
  mainWindow.on('closed', () => screen.removeListener('display-metrics-changed', onDisplayMetrics));

  // Minimize to System Tray on close unless explicitly quitting from Tray
  mainWindow.on('close', (e) => {
    if (saveTimer) clearTimeout(saveTimer);
    if (mainWindow) saveWindowBounds(mainWindow);
    if (!isQuitting && tray) {
      e.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?:\/\/|mailto:)/i.test(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL || (isDev ? 'http://localhost:5173' : '');

  // Never let the app window navigate away (e.g. a file dropped outside a drop zone would load
  // it with the same preload/IPC bridge). Only the Vite dev server origin is allowed in dev.
  const isAllowedNavigation = (url: string): boolean => {
    if (!devUrl) return false;
    try {
      return new URL(url).origin === new URL(devUrl).origin;
    } catch {
      return false;
    }
  };
  const blockNavigation = (e: Electron.Event, url: string) => {
    if (!isAllowedNavigation(url)) e.preventDefault();
  };
  mainWindow.webContents.on('will-navigate', blockNavigation);
  mainWindow.webContents.on('will-redirect', blockNavigation);
  // <webview> is allowed ONLY for enabled modules (vice-module://<id>/ in persist:vicemod-<id>),
  // with forced sandboxed webPreferences and the Vice module preload.
  mainWindow.webContents.on('will-attach-webview', (e, webPreferences, params) => {
    if (!moduleManager) {
      e.preventDefault();
      return;
    }
    moduleManager.handleWillAttachWebview(e, webPreferences, params);
  });
  mainWindow.webContents.on('did-attach-webview', (_e, guest) => {
    moduleManager?.handleDidAttachWebview(guest);
  });

  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function resolveLocalPathTarget(raw: string, baseCwd?: string): { cleanPath: string; line?: number } {
  const { cleanPath, line } = parsePathAndLine(raw);
  if (!cleanPath) return { cleanPath: '', line };
  if (path.isAbsolute(cleanPath)) {
    return { cleanPath: path.normalize(cleanPath), line };
  }
  if (baseCwd && path.isAbsolute(baseCwd)) {
    return { cleanPath: path.resolve(baseCwd, cleanPath), line };
  }
  return { cleanPath, line };
}

const MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024; // 2 MB cap for snappy in-app rendering

/** Secrets never reach the renderer in clear text (see SECRET_MASK in shared/types). */
function maskSettingsForRenderer(s: AppSettings): AppSettings {
  return {
    ...s,
    // settingsStore.get() already drops apiKey; strip again so no path can leak it
    profiles: s.profiles.map(({ apiKey: _k, ...p }) => p),
    webhookUrl: maskSecret(s.webhookUrl),
    remoteAccess: s.remoteAccess
      ? {
          ...s.remoteAccess,
          authToken: maskSecret(s.remoteAccess.authToken),
          namedTunnelToken: maskSecret(s.remoteAccess.namedTunnelToken),
          // per-device cookie ids are bearer secrets too; the renderer uses status.pairedDevices
          deviceSessions: undefined,
        }
      : s.remoteAccess,
  };
}

const ACCESS_DENIED_MSG = 'Access denied: network (UNC) paths and credential/settings files cannot be opened.';

/** Resolve a renderer-supplied directory (git/file explorer) through the shared path policy. */
function allowedDir(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  return pathPolicy.resolveLocal(raw);
}

// Folders from the last history scan (sidebar) are valid workspace roots for file/git IPC.
let lastHistoryRoots: string[] = [];
function captureHistoryRoots(result: HistoryScanResult | null | undefined): void {
  if (!result) return;
  const set = new Set<string>();
  for (const f of result.folders || []) if (f?.path) set.add(f.path);
  for (const it of result.items || []) if (it?.cwd) set.add(it.cwd);
  lastHistoryRoots = Array.from(set);
}

function registerPathPolicyProviders(): void {
  pathPolicy.addProvider(() => (ptyManager ? ptyManager.listSessions().map((s) => s.cwd) : []));
  pathPolicy.addProvider(() => {
    if (!settingsStore) return [];
    const s = settingsStore.peek();
    const out: string[] = [...(s.pinnedFolders || [])];
    const ws = s.savedWorkspace;
    if (ws) {
      if (ws.selectedFolder) out.push(ws.selectedFolder);
      for (const sess of ws.sessions || []) if (sess?.cwd) out.push(sess.cwd);
    }
    for (const preset of s.workspacePresets || []) {
      for (const pane of preset?.panes || []) if (pane?.cwd) out.push(pane.cwd);
    }
    return out;
  });
  pathPolicy.addProvider(() => lastHistoryRoots);
  pathPolicy.addProvider(() => (pendingLaunchFolder ? [pendingLaunchFolder] : []));
  pathPolicy.addSecretFile(settingsStore.getFilePath());
  pathPolicy.addSecretFile(getBoundsPath());
}

function isUncPath(p: string): boolean {
  return p.startsWith('\\\\') || p.startsWith('//');
}

async function showDialog(opts: Electron.MessageBoxOptions): Promise<Electron.MessageBoxReturnValue> {
  return mainWindow && !mainWindow.isDestroyed()
    ? dialog.showMessageBox(mainWindow, opts)
    : dialog.showMessageBox(opts);
}

function registerIpc(): void {
  // Settings & Profiles
  ipcMain.handle('settings:get', () => maskSettingsForRenderer(settingsStore.get()));
  ipcMain.handle('settings:update', (_e, rawPatch: Partial<AppSettings>) => {
    // Whitelisted keys only; launch commands must be bare names or existing absolute files.
    const { patch, rejected } = sanitizeRendererSettingsPatch(rawPatch);
    if (rejected.length > 0) {
      console.warn('[settings:update] ignored keys:', rejected.join(', '));
    }
    const updated = settingsStore.update(patch);
    applySystemIntegrationSettings(updated);
    moduleManager?.onSettingsChanged(updated);
    return maskSettingsForRenderer(updated);
  });
  ipcMain.handle(
    'profiles:add',
    (
      _e,
      input: {
        name: string;
        color: string;
        customDir?: string;
        shareConfigFromDefault: boolean;
      }
    ) => maskSettingsForRenderer(settingsStore.addProfile(input))
  );
  ipcMain.handle('profiles:update', (_e, id: string, patch) =>
    maskSettingsForRenderer(settingsStore.updateProfile(id, patch))
  );
  ipcMain.handle('profiles:delete', (_e, id: string, removeFiles?: boolean) =>
    maskSettingsForRenderer(settingsStore.deleteProfile(id, Boolean(removeFiles)))
  );
  ipcMain.handle('profiles:sync', (_e, id: string) => settingsStore.syncProfileConfig(id));
  ipcMain.handle('profiles:setActive', (_e, id: string) =>
    maskSettingsForRenderer(settingsStore.setActiveProfile(id))
  );

  // Workspaces, Git & History
  ipcMain.handle('workspace:pickFolder', async () => {
    const opts: Electron.OpenDialogOptions = {
      properties: ['openDirectory'],
      title: 'Select Folder',
    };
    const res = mainWindow
      ? await dialog.showOpenDialog(mainWindow, opts)
      : await dialog.showOpenDialog(opts);
    if (res.canceled || res.filePaths.length === 0) return null;
    pathPolicy.addRoot(res.filePaths[0]);
    return res.filePaths[0];
  });
  ipcMain.handle('workspace:pickFile', async () => {
    const opts: Electron.OpenDialogOptions = {
      properties: ['openFile'],
      title: 'Open File in Vice Tab',
      filters: [
        {
          name: 'Visual & Media Files',
          extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif', 'mp4', 'webm', 'mov', 'mp3', 'wav', 'pdf'],
        },
        {
          name: 'Code & Text Files',
          extensions: ['md', 'txt', 'log', 'json', 'ts', 'tsx', 'js', 'jsx', 'cs', 'py', 'rs', 'go', 'html', 'css', 'yaml', 'yml', 'xml', 'sql'],
        },
        { name: 'All Files', extensions: ['*'] },
      ],
    };
    const res = mainWindow
      ? await dialog.showOpenDialog(mainWindow, opts)
      : await dialog.showOpenDialog(opts);
    if (res.canceled || res.filePaths.length === 0) return null;
    pathPolicy.addRoot(path.dirname(res.filePaths[0]));
    return res.filePaths[0];
  });
  // Paths of files the user dragged in (resolved by preload via webUtils.getPathForFile)
  ipcMain.on('workspace:registerDroppedPath', (_e, droppedPath: unknown) => {
    if (typeof droppedPath !== 'string' || !path.isAbsolute(droppedPath) || isUncPath(droppedPath)) return;
    try {
      if (fs.existsSync(droppedPath)) pathPolicy.addRoot(droppedPath);
    } catch {
      // ignore
    }
  });
  ipcMain.handle('workspace:pinFolder', (_e, folderPath: string) =>
    maskSettingsForRenderer(settingsStore.pinFolder(folderPath))
  );
  ipcMain.handle('workspace:unpinFolder', (_e, folderPath: string) =>
    maskSettingsForRenderer(settingsStore.unpinFolder(folderPath))
  );
  ipcMain.handle('workspace:openInExplorer', async (_e, folderPath: string) => {
    if (typeof folderPath !== 'string' || !folderPath || !path.isAbsolute(folderPath)) return;
    if (isUncPath(folderPath)) return;
    try {
      const st = fs.statSync(folderPath);
      // Only folders are opened (Explorer); a file is revealed, never executed.
      if (st.isDirectory()) await shell.openPath(folderPath);
      else shell.showItemInFolder(folderPath);
    } catch {
      // missing path: ignore
    }
  });
  ipcMain.handle(
    'workspace:openLocalPath',
    async (_e, targetPath: string, reveal?: boolean, baseCwd?: string) => {
      const { cleanPath: cleaned } = resolveLocalPathTarget(targetPath, baseCwd);
      if (!cleaned || isUncPath(cleaned) || !path.isAbsolute(cleaned)) {
        return { ok: false, error: `Unsupported path: ${cleaned || targetPath}` };
      }
      if (!fs.existsSync(cleaned)) {
        return { ok: false, error: `Path not found: ${cleaned}` };
      }
      try {
        if (reveal) {
          shell.showItemInFolder(cleaned);
          return { ok: true };
        }
        if (opensAsProgram(cleaned)) {
          // ShellExecute would *run* this file: ask first, default to just revealing it.
          const choice = await showDialog({
            type: 'warning',
            title: 'Run file?',
            message: `"${path.basename(cleaned)}" is a program or script.`,
            detail: `Opening it will run it on your computer:\n${cleaned}\n\nOnly run files you trust.`,
            buttons: ['Run', 'Show in folder', 'Cancel'],
            defaultId: 1,
            cancelId: 2,
            noLink: true,
          });
          if (choice.response === 1) {
            shell.showItemInFolder(cleaned);
            return { ok: true };
          }
          if (choice.response !== 0) return { ok: true };
        }
        const errMsg = await shell.openPath(cleaned);
        return errMsg ? { ok: false, error: errMsg } : { ok: true };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    }
  );
  ipcMain.handle(
    'workspace:inspectFile',
    async (_e, targetPath: string, baseCwd?: string): Promise<FileInspectResult> => {
      const resolvedTarget = resolveLocalPathTarget(targetPath, baseCwd);
      const line = resolvedTarget.line;
      let cleanPath = resolvedTarget.cleanPath;
      if (cleanPath && fs.existsSync(cleanPath)) {
        const allowed = pathPolicy.resolveLocal(cleanPath);
        if (!allowed) {
          return {
            ok: false,
            error: `${ACCESS_DENIED_MSG} (${cleanPath})`,
            path: cleanPath,
            name: path.basename(cleanPath),
            ext: getFileExtension(cleanPath),
            kind: 'unsupported',
            size: 0,
            mtimeMs: 0,
            line,
          };
        }
        cleanPath = allowed;
      }
      if (!cleanPath || !fs.existsSync(cleanPath)) {
        return {
          ok: false,
          error: `File not found: ${cleanPath || targetPath}`,
          path: cleanPath || targetPath,
          name: path.basename(cleanPath || targetPath),
          ext: getFileExtension(cleanPath || targetPath),
          kind: 'unsupported',
          size: 0,
          mtimeMs: 0,
          line,
        };
      }
      try {
        const stat = fs.statSync(cleanPath);
        const name = path.basename(cleanPath);
        const ext = getFileExtension(cleanPath);
        const kind = classifyFileKind(cleanPath, stat.isDirectory());

        const base: FileInspectResult = {
          ok: true,
          path: cleanPath,
          name,
          ext,
          kind,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
          line,
        };

        if (kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'pdf') {
          base.mediaUrl = `vice-file://local/${encodeURIComponent(name)}?path=${encodeURIComponent(cleanPath)}&v=${Math.round(stat.mtimeMs)}`;
        } else if (kind === 'markdown' || kind === 'code' || kind === 'text') {
          if (stat.size <= MAX_TEXT_PREVIEW_BYTES) {
            base.textContent = fs.readFileSync(cleanPath, 'utf8');
            base.truncated = false;
          } else {
            const fd = fs.openSync(cleanPath, 'r');
            try {
              const buf = Buffer.alloc(MAX_TEXT_PREVIEW_BYTES);
              const bytesRead = fs.readSync(fd, buf, 0, MAX_TEXT_PREVIEW_BYTES, 0);
              base.textContent = buf.subarray(0, bytesRead).toString('utf8');
              base.truncated = true;
            } finally {
              fs.closeSync(fd);
            }
          }
        }
        return base;
      } catch (err) {
        return {
          ok: false,
          error: (err as Error).message,
          path: cleanPath,
          name: path.basename(cleanPath),
          ext: getFileExtension(cleanPath),
          kind: 'unsupported',
          size: 0,
          mtimeMs: 0,
          line,
        };
      }
    }
  );
  ipcMain.handle('workspace:openExternal', async (_e, url: string) => {
    if (typeof url === 'string' && /^(https?:\/\/|mailto:)/i.test(url.trim())) {
      await shell.openExternal(url.trim());
    }
  });
  ipcMain.handle('git:status', async (_e, cwd: string, force?: boolean) => {
    const dir = allowedDir(cwd);
    if (!dir) return { isRepo: false };
    return getGitStatus(dir, Boolean(force));
  });
  ipcMain.handle('history:scan', async () => {
    await purgeExpiredTrashedChats(settingsStore);
    // scanAllHistory may be sync or async depending on the history backend
    const result = (await scanAllHistory(settingsStore.get())) as HistoryScanResult;
    captureHistoryRoots(result);
    for (const f of result.folders || []) {
      try {
        f.missing = !fs.statSync(f.path).isDirectory();
      } catch {
        f.missing = true;
      }
    }
    return result;
  });
  ipcMain.handle(
    'history:deletePermanent',
    (_e, target: { id: string; tool: 'claude' | 'agy' | 'codex'; profileId?: string }) =>
      permanentlyDeleteHistoryItem(settingsStore.get(), target)
  );
  ipcMain.handle('workspace:consumeLaunchRequests', () => pendingLaunchRequests.splice(0));
  ipcMain.handle('history:purgeTrash', () => purgeExpiredTrashedChats(settingsStore));
  ipcMain.handle('tools:check', () => ptyManager.checkTools());
  ipcMain.handle('tools:installInfo', (_e, tool: InstallTarget) => ptyManager.toolInstallInfo(tool));
  ipcMain.handle('transcript:save', async (_e, defaultFilename: string, content: string) => {
    const safeName = (defaultFilename || 'terminal-log.txt').replace(/[<>:"/\\|?*]+/g, '_');
    const opts: Electron.SaveDialogOptions = {
      title: 'Save Terminal Transcript',
      defaultPath: safeName,
      filters: [
        { name: 'Text File', extensions: ['txt', 'log', 'md'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    };
    const res = mainWindow
      ? await dialog.showSaveDialog(mainWindow, opts)
      : await dialog.showSaveDialog(opts);
    if (res.canceled || !res.filePath) return { saved: false };
    fs.writeFileSync(res.filePath, content, 'utf8');
    return { saved: true, path: res.filePath };
  });

  // PTY Sessions
  ipcMain.handle('pty:create', (_e, req: CreateSessionRequest) => ptyManager.createSession(req));
  ipcMain.handle('pty:list', () => ptyManager.listSessions());
  ipcMain.on('pty:write', (_e, payload: { sessionId: string; data: string }) => {
    ptyManager.write(payload.sessionId, payload.data);
  });
  ipcMain.on('pty:resize', (_e, payload: { sessionId: string; cols: number; rows: number }) => {
    ptyManager.resize(payload.sessionId, payload.cols, payload.rows);
  });
  ipcMain.handle('pty:rename', (_e, sessionId: string, title: string) =>
    ptyManager.renameSession(sessionId, title)
  );
  ipcMain.handle('pty:kill', (_e, sessionId: string) => {
    ptyManager.kill(sessionId);
  });
  ipcMain.handle('pty:restart', (_e, sessionId: string) => ptyManager.restart(sessionId));
  ipcMain.handle('pty:getBuffer', (_e, sessionId: string) => ptyManager.getBuffer(sessionId));
  ipcMain.handle('pty:getCleanTranscript', (_e, sessionId: string) =>
    ptyManager.getCleanTranscript(sessionId)
  );
  ipcMain.handle('pty:getFeed', (_e, sessionId: string) =>
    buildSessionFeed(sessionId, ptyManager, settingsStore, false)
  );

  // Window controls (Close hides to System Tray; Quit from Tray exits fully)
  ipcMain.on('window:minimize', () => mainWindow?.minimize());
  ipcMain.on('window:maximize', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.on('window:close', () => {
    if (tray && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.hide();
    } else {
      mainWindow?.close();
    }
  });
  ipcMain.on('window:newInstance', () => spawnNewViceInstance());
  ipcMain.on('window:quitApp', () => {
    isQuitting = true;
    app.quit();
  });

  // Remote Access (Cloudflare Tunnel + Local HTTP/WS Bridge)
  ipcMain.handle('remote:status', () => remoteBridge.getStatus());
  ipcMain.handle('remote:updateSettings', (_e, patch: Partial<RemoteAccessSettings>) => {
    const p: Partial<RemoteAccessSettings> = { ...(patch || {}) };
    if (isMaskedSecret(p.namedTunnelToken)) delete p.namedTunnelToken;
    // authToken / deviceSessions are owned by rotateToken() and pairing, never set from the UI
    delete p.authToken;
    delete p.deviceSessions;
    return remoteBridge.updateSettings(p);
  });
  ipcMain.handle('remote:start', () => remoteBridge.start());
  ipcMain.handle('remote:stop', () => remoteBridge.stop());
  ipcMain.handle('remote:rotateToken', () => remoteBridge.rotateToken());
  ipcMain.handle('remote:refreshPairingCode', () => remoteBridge.refreshPairingCode());
  ipcMain.handle('remote:disconnectDevice', (_e, deviceId?: string) =>
    remoteBridge.disconnectDevice(deviceId)
  );
  ipcMain.handle('remote:installCloudflared', () => remoteBridge.installCloudflared());
  ipcMain.handle('remote:retryTunnel', async () => {
    remoteBridge.retryTunnelNow();
    return remoteBridge.getStatus();
  });
  remoteBridge.on('status', (status) => {
    sendToRenderer('remote:status', status);
  });

  // Self-updater (GitHub Releases; see services/updater.ts)
  ipcMain.handle('updater:check', () => checkForUpdates());
  ipcMain.handle('updater:apply', async (_e, version?: string) => {
    const expected = typeof version === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version) ? version : undefined;
    if (installKind() !== 'installer') {
      // Portable / development copies: the release page has the download.
      const r = await prepareUpdate(expected);
      return r.ok ? { ok: true, opened: true } : { ok: false, error: r.error };
    }
    const running = ptyManager.listSessions().filter((s) => s.status !== 'exited').length;
    const choice = await showDialog({
      type: 'warning',
      title: 'Update Vice',
      message: expected ? `Update Vice to ${expected}?` : 'Update Vice?',
      detail:
        'Vice downloads the installer, then CLOSES and restarts. ALL running terminal sessions end' +
        (running > 0 ? ` (${running} open)` : '') +
        ': Claude / Codex / Antigravity / shell processes in those tabs are terminated and any ' +
        'unsaved work in them is lost. Chats themselves stay in your history.',
      buttons: ['Update and restart', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (choice.response !== 0) return { ok: false, error: 'Update cancelled.' };
    const prepared = await prepareUpdate(expected);
    if (!prepared.ok) return { ok: false, error: prepared.error };
    if (!prepared.update) return { ok: true, opened: true };
    try {
      await prepared.update.launch();
    } catch (err) {
      return { ok: false, error: `Could not start the updater: ${(err as Error).message}` };
    }
    // The updater window waits for this process to exit, then installs and restarts Vice.
    setTimeout(() => {
      isQuitting = true;
      app.quit();
    }, 300);
    return { ok: true };
  });

  // Clipboard screenshot saver (%TEMP%\vice-screenshots\screenshot-YYYYMMDD-HHMMSS.png)
  ipcMain.handle('clipboard:saveImage', () => {
    try {
      const plainText = clipboard.readText().trim();
      const img = clipboard.readImage();
      if (img.isEmpty()) {
        return { hasImage: false };
      }
      // If clipboard has substantial plain text alongside image (e.g. copied rich text/HTML),
      // prefer normal text paste unless the text is empty.
      if (plainText.length > 0) {
        return { hasImage: false };
      }

      const dir = path.join(os.tmpdir(), 'vice-screenshots');
      fs.mkdirSync(dir, { recursive: true });

      // Best-effort cleanup of screenshots older than 7 days
      try {
        const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
        for (const f of fs.readdirSync(dir)) {
          if (!f.endsWith('.png')) continue;
          const full = path.join(dir, f);
          if (fs.statSync(full).mtimeMs < cutoff) {
            fs.unlinkSync(full);
          }
        }
      } catch {
        // ignore cleanup errors
      }

      const d = new Date();
      const pad = (n: number, len = 2) => String(n).padStart(len, '0');
      const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(
        d.getHours()
      )}${pad(d.getMinutes())}${pad(d.getSeconds())}-${pad(d.getMilliseconds(), 3)}`;
      const fileName = `screenshot-${stamp}.png`;
      const filePath = path.join(dir, fileName);

      const pngBuf = img.toPNG();
      fs.writeFileSync(filePath, pngBuf);
      const size = img.getSize();

      return {
        hasImage: true,
        path: filePath,
        name: fileName,
        width: size.width,
        height: size.height,
        previewUrl: `vice-file://local/${encodeURIComponent(fileName)}?path=${encodeURIComponent(filePath)}`,
      };
    } catch (err) {
      return { hasImage: false, error: (err as Error).message };
    }
  });

  // Git Diff & Worktree Manager
  // Every git IPC is limited to folders from the shared path policy (sessions, pinned, history...)
  const denied = { ok: false, error: ACCESS_DENIED_MSG };
  ipcMain.handle('git:diffSummary', async (_e, cwd: string) => {
    const dir = allowedDir(cwd);
    return dir ? getGitDiffSummary(dir) : { isRepo: false, files: [], error: ACCESS_DENIED_MSG };
  });
  ipcMain.handle('git:fileDiff', async (_e, cwd: string, filePath: string, staged?: boolean) => {
    const dir = allowedDir(cwd);
    return dir ? getGitFileDiff(dir, filePath, Boolean(staged)) : `Error reading diff: ${ACCESS_DENIED_MSG}`;
  });
  ipcMain.handle('git:stage', async (_e, cwd: string, filePath: string) => {
    const dir = allowedDir(cwd);
    return dir ? gitStageFile(dir, filePath) : denied;
  });
  ipcMain.handle('git:unstage', async (_e, cwd: string, filePath: string) => {
    const dir = allowedDir(cwd);
    return dir ? gitUnstageFile(dir, filePath) : denied;
  });
  ipcMain.handle('git:discard', async (_e, cwd: string, filePath: string) => {
    const dir = allowedDir(cwd);
    return dir ? gitDiscardFile(dir, filePath) : denied;
  });
  ipcMain.handle('git:commit', async (_e, cwd: string, message: string) => {
    const dir = allowedDir(cwd);
    return dir ? gitCommit(dir, String(message ?? '')) : denied;
  });
  ipcMain.handle('git:push', async (_e, cwd: string) => {
    const dir = allowedDir(cwd);
    return dir ? gitPush(dir) : denied;
  });
  ipcMain.handle('git:listWorktrees', async (_e, cwd: string) => {
    const dir = allowedDir(cwd);
    return dir ? gitListWorktrees(dir) : [];
  });
  ipcMain.handle('git:createWorktree', async (_e, cwd: string, branchName: string) => {
    const dir = allowedDir(cwd);
    if (!dir) return denied;
    const res = await gitCreateWorktree(dir, String(branchName ?? ''));
    if (res.ok && res.path) pathPolicy.addRoot(res.path);
    return res;
  });
  ipcMain.handle('git:removeWorktree', async (_e, cwd: string, worktreePath: string, force?: boolean) => {
    const dir = allowedDir(cwd);
    return dir ? gitRemoveWorktree(dir, worktreePath, Boolean(force)) : denied;
  });

  // Live Context Meter & Daily Usage (0 extra tokens — local JSONL)
  ipcMain.handle('usage:sessionContext', (_e, sessionId: string) =>
    getSessionContextUsage(sessionId, ptyManager, settingsStore)
  );
  ipcMain.handle('session:chatId', (_e, sessionId: string) =>
    ptyManager.getSessionChatId(String(sessionId || ''))
  );
  ipcMain.handle('usage:dailySummary', (_e, force?: boolean) =>
    getDailyUsageSummary(settingsStore, Boolean(force))
  );

  // Project File Explorer & Quick Open (Ctrl+P)
  ipcMain.handle('files:listDir', (_e, dirPath: string, rootPath?: string) => {
    const dir = allowedDir(dirPath);
    const root = rootPath ? allowedDir(rootPath) : dir;
    if (!dir || !root) {
      console.warn(`[files:listDir] ${ACCESS_DENIED_MSG} (${dirPath})`);
      return [];
    }
    return listProjectDir(dir, root);
  });
  ipcMain.handle('files:search', (_e, rootPath: string, query: string) => {
    const root = allowedDir(rootPath);
    if (!root) {
      console.warn(`[files:search] ${ACCESS_DENIED_MSG} (${rootPath})`);
      return [];
    }
    return searchProjectFiles(root, String(query ?? ''));
  });

  // Full-Text History Search
  ipcMain.handle('history:searchFullText', (_e, query: string, folderFilter?: string | null) =>
    searchHistoryFullText(settingsStore.get(), query, folderFilter)
  );

  // Webhook Notifications Test
  ipcMain.handle('notify:testWebhook', (_e, url: string) =>
    // The renderer only has the masked URL: masked/empty means "test the stored one"
    sendWebhookNotification(
      typeof url === 'string' && url.trim() && !isMaskedSecret(url.trim())
        ? url
        : settingsStore.get().webhookUrl,
      {
      kind: 'test',
      title: 'Vice — Test Notification',
      body: 'Webhook notifications are connected and ready.',
      }
    )
  );

  // Forward PTY events to renderer
  ptyManager.on('data', (payload) => {
    sendToRenderer('pty:data', payload);
  });
  ptyManager.on('status', (session) => {
    sendToRenderer('pty:status', session);
  });
  ptyManager.on('exit', (payload) => {
    sendToRenderer('pty:exit', payload);
  });
  ptyManager.on(
    'notification',
    (payload: { sessionId: string; kind: 'waiting' | 'done'; title: string; body: string }) => {
      sendToRenderer('pty:notification', payload);

      const settings = settingsStore.get();
      const shouldNotify =
        (payload.kind === 'waiting' && settings.notifyOnWaiting) ||
        (payload.kind === 'done' && settings.notifyOnDone);

      if (
        shouldNotify &&
        mainWindow &&
        !mainWindow.isDestroyed() &&
        !mainWindow.isFocused() &&
        Notification.isSupported()
      ) {
        const notif = new Notification({
          title: payload.title,
          body: payload.body,
          silent: payload.kind === 'done',
        });
        notif.on('click', () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.show();
            mainWindow.focus();
          }
        });
        notif.show();
      }

      // Optional Webhook (Discord / Telegram / Slack / custom) for away-from-PC mobile alerts
      const shouldWebhook =
        Boolean(settings.webhookUrl?.trim()) &&
        ((payload.kind === 'waiting' && settings.webhookOnWaiting) ||
          (payload.kind === 'done' && settings.webhookOnDone));
      if (shouldWebhook) {
        sendWebhookNotification(settings.webhookUrl, payload).catch(() => {});
      }
    }
  );
}

// Single-instance by default so launching from Start Menu / shortcut restores the existing tray window
// instead of spawning duplicate instances. Pass `--new-window` if an explicit extra instance is ever wanted.
const forceNewWindow = process.argv.includes('--new-window');
const gotSingleInstanceLock = forceNewWindow ? true : app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine, workingDirectory) => {
    const folderArg = extractFolderArg(commandLine, workingDirectory);
    if (folderArg) pathPolicy.addRoot(folderArg);
    // Explorer "Vice ▸ Claude/Codex/..." -> open that CLI in the folder (no pinning)
    const toolRequest = queueLaunchRequest(folderArg, extractOpenTool(commandLine));
    if (folderArg && settingsStore && !toolRequest) {
      settingsStore.pinFolder(folderArg);
    }
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow();
    } else {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
    if (toolRequest) {
      sendToRenderer('workspace:launchRequest', null);
    } else if (folderArg) {
      sendToRenderer('workspace:openFolder', folderArg);
    }
  });

  app.whenReady().then(async () => {
  setMacMenu();
  await loginShellPath;
  protocol.handle('vice-file', (request) => {
    try {
      const u = new URL(request.url);
      const rawPath = u.searchParams.get('path') || '';
      if (!rawPath || !path.isAbsolute(rawPath) || !fs.existsSync(rawPath)) {
        return new Response('File not found', { status: 404 });
      }
      // Only files inside allowed workspace roots (never secrets / UNC paths)
      const allowed = pathPolicy.resolveLocal(rawPath);
      if (!allowed || !fs.statSync(allowed).isFile()) {
        return new Response('Forbidden', { status: 403 });
      }
      const fileUrl = pathToFileURL(allowed).toString();
      return net.fetch(fileUrl, { headers: request.headers });
    } catch {
      return new Response('Invalid file request', { status: 400 });
    }
  });

  settingsStore = new SettingsStore();
  // macOS passes no arguments to login items
  if (IS_MAC && app.getLoginItemSettings().wasOpenedAtLogin && settingsStore.get().startMinimizedToTray) {
    launchedMinimized = true;
  }
  ptyManager = new PtyManager(settingsStore);
  remoteBridge = new RemoteBridge(settingsStore, ptyManager);
  pendingLaunchFolder = initialLaunchFolder;
  registerPathPolicyProviders();
  const initialToolRequest = queueLaunchRequest(initialLaunchFolder, initialLaunchTool);
  if (pendingLaunchFolder) {
    pathPolicy.addRoot(pendingLaunchFolder);
    if (!initialToolRequest) settingsStore.pinFolder(pendingLaunchFolder);
  }
  registerIpc();
  moduleManager = new ModuleManager({
    getMainWindow: () => mainWindow,
    getSettings: () => settingsStore.peek(),
    openTerminal: (folder, tool, extra) => {
      pathPolicy.addRoot(folder);
      if (!queueLaunchRequest(folder, tool, extra)) return;
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
      sendToRenderer('workspace:launchRequest', null);
    },
    getSessions: () => (ptyManager ? ptyManager.listSessions() : []),
    writeSession: (sessionId, data) => ptyManager?.write(sessionId, data),
    hostScriptPath: path.join(__dirname, 'moduleHost.js'),
    preloadScriptPath: path.join(__dirname, 'modulePreload.js'),
    appRoot: app.getAppPath(),
    devMode: !app.isPackaged,
  });
  moduleManager.init();
  // Modules with "mobile" in their manifest can be opened from the phone app.
  remoteBridge.setModuleHost(moduleManager);
  createTray();
  createWindow();
  applySystemIntegrationSettings(settingsStore.get());

  // C4: the settings file was unreadable at startup -> it was moved aside; tell the user once.
  const corruptBackup = settingsStore.consumeCorruptionNotice();
  if (corruptBackup) {
    const notify = () => {
      showDialog({
        type: 'warning',
        title: 'Vice settings were reset',
        message: 'Your Vice settings file could not be read, so default settings were loaded.',
        detail: `The unreadable file was kept as:\n${corruptBackup}\n\nYou can inspect or restore it manually while Vice is closed.`,
        buttons: ['OK'],
        noLink: true,
      }).catch(() => {});
    };
    if (mainWindow && !mainWindow.webContents.isLoading()) notify();
    else mainWindow?.webContents.once('did-finish-load', notify);
  }

  if (settingsStore.get().remoteAccess?.autoStart) {
    remoteBridge.start().catch(() => {});
  }
  // After sleep the tunnel has usually dropped: retry right away instead of waiting for backoff.
  powerMonitor.on('resume', () => {
    setTimeout(() => remoteBridge?.retryTunnelNow(), 3000);
  });
  if (pendingLaunchFolder && !initialToolRequest) {
    mainWindow?.webContents.once('did-finish-load', () => {
      if (pendingLaunchFolder) {
        sendToRenderer('workspace:openFolder', pendingLaunchFolder);
      }
    });
  }

  app.on('activate', () => {
    if (!mainWindow || mainWindow.isDestroyed()) createWindow();
    else {
      mainWindow.show();
      mainWindow.focus();
    }
  });
});

  let modulesStopped = false;
  app.on('before-quit', (e) => {
    // Let module backends run their own before-quit/will-quit handlers (max ~2 s), then quit.
    if (moduleManager && !modulesStopped && moduleManager.hasRunningBackends()) {
      e.preventDefault();
      isQuitting = true;
      modulesStopped = true;
      moduleManager.stopAll(2000).finally(() => app.quit());
      return;
    }
    modulesStopped = true;
    isQuitting = true;
    globalShortcut.unregisterAll();
    remoteBridge?.stop().catch(() => {});
    ptyManager?.killAll();
    moduleManager?.shutdown();
    if (tray) {
      tray.destroy();
      tray = null;
    }
  });

  // Defense in depth: no webContents other than the main window may attach <webview>s.
  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-attach-webview', (ev) => {
      if (!mainWindow || mainWindow.isDestroyed() || contents !== mainWindow.webContents) ev.preventDefault();
    });
  });

  app.on('window-all-closed', () => {
    if (isQuitting && process.platform !== 'darwin') {
      app.quit();
    }
  });
}
