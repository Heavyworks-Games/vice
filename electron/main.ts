import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  screen,
  shell,
  Tray,
} from 'electron';
import { SettingsStore } from './services/settingsStore';
import { scanAllHistory } from './services/historyScanner';
import { PtyManager } from './services/ptyManager';
import { getGitStatus } from './services/gitService';
import type { AppSettings, CreateSessionRequest } from '../src/shared/types';

// Ensure Windows taskbar, shortcuts, and notifications brand as Vice (never default Electron)
app.setName('Vice');
if (process.platform === 'win32') {
  app.setAppUserModelId('com.vice.terminal');
}

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let settingsStore: SettingsStore;
let ptyManager: PtyManager;
let pendingLaunchFolder: string | null = null;

const isDev = !app.isPackaged && Boolean(process.env.VITE_DEV_SERVER_URL || process.argv.includes('--dev'));

interface WindowBoundsState {
  width: number;
  height: number;
  x?: number;
  y?: number;
  maximized?: boolean;
}

function extractFolderArg(argv: string[], workingDir?: string): string | null {
  const startIdx = app.isPackaged ? 1 : 2;
  for (let i = startIdx; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg || arg.startsWith('-')) continue;
    const candidate = path.isAbsolute(arg)
      ? arg
      : path.resolve(workingDir || process.cwd(), arg);
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
        return candidate;
      }
    } catch {
      // ignore invalid path arg
    }
  }
  return null;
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
    fs.writeFileSync(getBoundsPath(), JSON.stringify(state, null, 2), 'utf8');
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
  const args = app.isPackaged ? [] : [app.getAppPath()];
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: 'ignore',
    env,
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
    frame: false,
    titleBarStyle: 'hidden',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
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

  mainWindow.once('ready-to-show', revealWindow);
  setTimeout(revealWindow, 1500);

  let saveTimer: NodeJS.Timeout | null = null;
  const scheduleBoundsSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (mainWindow) saveWindowBounds(mainWindow);
    }, 350);
  };
  mainWindow.on('resize', scheduleBoundsSave);
  mainWindow.on('move', scheduleBoundsSave);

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
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function cleanLocalPathTarget(raw: string): string {
  let cleaned = (raw || '').trim().replace(/^["']|["']$/g, '').trim();
  // Strip trailing :line or :line:col suffix (e.g., Foo.cs:42:10)
  cleaned = cleaned.replace(/:\d+(?::\d+)?$/, '');
  // Strip trailing punctuation like .,;)]
  cleaned = cleaned.replace(/[.,;)\]]+$/, '');
  return cleaned;
}

function registerIpc(): void {
  // Settings & Profiles
  ipcMain.handle('settings:get', () => settingsStore.get());
  ipcMain.handle('settings:update', (_e, patch: Partial<AppSettings>) => settingsStore.update(patch));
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
    ) => settingsStore.addProfile(input)
  );
  ipcMain.handle('profiles:update', (_e, id: string, patch) => settingsStore.updateProfile(id, patch));
  ipcMain.handle('profiles:delete', (_e, id: string, removeFiles?: boolean) =>
    settingsStore.deleteProfile(id, removeFiles)
  );
  ipcMain.handle('profiles:sync', (_e, id: string) => settingsStore.syncProfileConfig(id));
  ipcMain.handle('profiles:setActive', (_e, id: string) => settingsStore.setActiveProfile(id));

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
    return res.filePaths[0];
  });
  ipcMain.handle('workspace:pinFolder', (_e, folderPath: string) => settingsStore.pinFolder(folderPath));
  ipcMain.handle('workspace:unpinFolder', (_e, folderPath: string) =>
    settingsStore.unpinFolder(folderPath)
  );
  ipcMain.handle('workspace:openInExplorer', async (_e, folderPath: string) => {
    if (folderPath) await shell.openPath(folderPath);
  });
  ipcMain.handle('workspace:openLocalPath', async (_e, targetPath: string, reveal?: boolean) => {
    const cleaned = cleanLocalPathTarget(targetPath);
    if (!cleaned || !fs.existsSync(cleaned)) {
      return { ok: false, error: `Path not found: ${cleaned}` };
    }
    try {
      if (reveal) {
        shell.showItemInFolder(cleaned);
        return { ok: true };
      }
      const errMsg = await shell.openPath(cleaned);
      return errMsg ? { ok: false, error: errMsg } : { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });
  ipcMain.handle('workspace:openExternal', async (_e, url: string) => {
    if (typeof url === 'string' && /^(https?:\/\/|mailto:)/i.test(url.trim())) {
      await shell.openExternal(url.trim());
    }
  });
  ipcMain.handle('git:status', (_e, cwd: string, force?: boolean) => getGitStatus(cwd, Boolean(force)));
  ipcMain.handle('history:scan', () => scanAllHistory(settingsStore.get()));
  ipcMain.handle('tools:check', () => ptyManager.checkTools());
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
    }
  );
}

// Multi-instance enabled: launching `vice` again spawns an independent window!
app.whenReady().then(() => {
  settingsStore = new SettingsStore();
  ptyManager = new PtyManager(settingsStore);
  pendingLaunchFolder = extractFolderArg(process.argv);
  if (pendingLaunchFolder) {
    settingsStore.pinFolder(pendingLaunchFolder);
  }
  registerIpc();
  createTray();
  createWindow();
  if (pendingLaunchFolder) {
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

app.on('before-quit', () => {
  isQuitting = true;
  ptyManager?.killAll();
  if (tray) {
    tray.destroy();
    tray = null;
  }
});

app.on('window-all-closed', () => {
  if (isQuitting && process.platform !== 'darwin') {
    app.quit();
  }
});
