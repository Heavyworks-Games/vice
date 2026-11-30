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
  protocol,
  screen,
  shell,
  Tray,
} from 'electron';
import { SettingsStore } from './services/settingsStore';
import {
  permanentlyDeleteHistoryItem,
  purgeExpiredTrashedChats,
  scanAllHistory,
  searchHistoryFullText,
} from './services/historyScanner';
import { PtyManager } from './services/ptyManager';
import { RemoteBridge } from './services/remoteBridge';
import { buildSessionFeed } from './services/sessionFeed';
import { applyUpdate, checkForUpdates } from './services/updater';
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
import {
  classifyFileKind,
  getFileExtension,
  parsePathAndLine,
} from '../src/shared/filePreview';
import type {
  AppSettings,
  CreateSessionRequest,
  FileInspectResult,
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
      bypassCSP: true,
    },
  },
]);

// Ensure Windows taskbar, shortcuts, and notifications brand as Vice Terminal (never default Electron)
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
  tray.setToolTip('Vice Terminal');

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
    { label: 'Open Vice Terminal', click: showWindow },
    { label: 'New Window', click: () => spawnNewViceInstance() },
    { type: 'separator' },
    {
      label: 'Quit Vice Terminal',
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

let registeredQuakeShortcut = '';
const launchedMinimized = process.argv.includes('--minimized');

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

function applySystemIntegrationSettings(s: AppSettings): void {
  // 1) Start with Windows (packaged app only so dev electron.exe isn't registered)
  if (process.platform === 'win32' && app.isPackaged) {
    try {
      app.setLoginItemSettings({
        openAtLogin: Boolean(s.startWithWindows),
        path: process.execPath,
        args: s.startMinimizedToTray ? ['--minimized'] : [],
      });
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

function registerIpc(): void {
  // Settings & Profiles
  ipcMain.handle('settings:get', () => settingsStore.get());
  ipcMain.handle('settings:update', (_e, patch: Partial<AppSettings>) => {
    const updated = settingsStore.update(patch);
    applySystemIntegrationSettings(updated);
    return updated;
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
    return res.filePaths[0];
  });
  ipcMain.handle('workspace:pinFolder', (_e, folderPath: string) => settingsStore.pinFolder(folderPath));
  ipcMain.handle('workspace:unpinFolder', (_e, folderPath: string) =>
    settingsStore.unpinFolder(folderPath)
  );
  ipcMain.handle('workspace:openInExplorer', async (_e, folderPath: string) => {
    if (folderPath) await shell.openPath(folderPath);
  });
  ipcMain.handle(
    'workspace:openLocalPath',
    async (_e, targetPath: string, reveal?: boolean, baseCwd?: string) => {
      const { cleanPath: cleaned } = resolveLocalPathTarget(targetPath, baseCwd);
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
    }
  );
  ipcMain.handle(
    'workspace:inspectFile',
    async (_e, targetPath: string, baseCwd?: string): Promise<FileInspectResult> => {
      const { cleanPath, line } = resolveLocalPathTarget(targetPath, baseCwd);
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
  ipcMain.handle('git:status', (_e, cwd: string, force?: boolean) => getGitStatus(cwd, Boolean(force)));
  ipcMain.handle('history:scan', () => {
    purgeExpiredTrashedChats(settingsStore);
    return scanAllHistory(settingsStore.get());
  });
  ipcMain.handle(
    'history:deletePermanent',
    (_e, target: { id: string; tool: 'claude' | 'agy' | 'codex'; profileId?: string }) =>
      permanentlyDeleteHistoryItem(settingsStore.get(), target)
  );
  ipcMain.handle('history:purgeTrash', () => purgeExpiredTrashedChats(settingsStore));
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
  ipcMain.on('window:newInstance', () => {
    const args = app.isPackaged ? ['--new-window'] : [app.getAppPath(), '--new-window'];
    const child = spawn(process.execPath, args, {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
  });
  ipcMain.on('window:quitApp', () => {
    isQuitting = true;
    app.quit();
  });

  // Remote Access (Cloudflare Tunnel + Local HTTP/WS Bridge)
  ipcMain.handle('remote:status', () => remoteBridge.getStatus());
  ipcMain.handle('remote:updateSettings', (_e, patch: Partial<RemoteAccessSettings>) =>
    remoteBridge.updateSettings(patch)
  );
  ipcMain.handle('remote:start', () => remoteBridge.start());
  ipcMain.handle('remote:stop', () => remoteBridge.stop());
  ipcMain.handle('remote:rotateToken', () => remoteBridge.rotateToken());
  ipcMain.handle('remote:disconnectDevice', (_e, deviceId?: string) =>
    remoteBridge.disconnectDevice(deviceId)
  );
  ipcMain.handle('remote:installCloudflared', () => remoteBridge.installCloudflared());
  remoteBridge.on('status', (status) => {
    sendToRenderer('remote:status', status);
  });

  // Self-Updater (GitHub main branch)
  ipcMain.handle('updater:check', () => checkForUpdates());
  ipcMain.handle('updater:apply', (_e, targetSha?: string) => applyUpdate(targetSha));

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
  ipcMain.handle('git:diffSummary', (_e, cwd: string) => getGitDiffSummary(cwd));
  ipcMain.handle('git:fileDiff', (_e, cwd: string, filePath: string, staged?: boolean) =>
    getGitFileDiff(cwd, filePath, Boolean(staged))
  );
  ipcMain.handle('git:stage', (_e, cwd: string, filePath: string) => gitStageFile(cwd, filePath));
  ipcMain.handle('git:unstage', (_e, cwd: string, filePath: string) =>
    gitUnstageFile(cwd, filePath)
  );
  ipcMain.handle('git:discard', (_e, cwd: string, filePath: string) =>
    gitDiscardFile(cwd, filePath)
  );
  ipcMain.handle('git:commit', (_e, cwd: string, message: string) => gitCommit(cwd, message));
  ipcMain.handle('git:push', (_e, cwd: string) => gitPush(cwd));
  ipcMain.handle('git:listWorktrees', (_e, cwd: string) => gitListWorktrees(cwd));
  ipcMain.handle('git:createWorktree', (_e, cwd: string, branchName: string) =>
    gitCreateWorktree(cwd, branchName)
  );
  ipcMain.handle('git:removeWorktree', (_e, cwd: string, worktreePath: string, force?: boolean) =>
    gitRemoveWorktree(cwd, worktreePath, Boolean(force))
  );

  // Live Context Meter & Daily Usage (0 extra tokens — local JSONL)
  ipcMain.handle('usage:sessionContext', (_e, sessionId: string) =>
    getSessionContextUsage(sessionId, ptyManager, settingsStore)
  );
  ipcMain.handle('usage:dailySummary', (_e, force?: boolean) =>
    getDailyUsageSummary(settingsStore, Boolean(force))
  );

  // Project File Explorer & Quick Open (Ctrl+P)
  ipcMain.handle('files:listDir', (_e, dirPath: string, rootPath?: string) =>
    listProjectDir(dirPath, rootPath)
  );
  ipcMain.handle('files:search', (_e, rootPath: string, query: string) =>
    searchProjectFiles(rootPath, query)
  );

  // Full-Text History Search
  ipcMain.handle('history:searchFullText', (_e, query: string, folderFilter?: string | null) =>
    searchHistoryFullText(settingsStore.get(), query, folderFilter)
  );

  // Webhook Notifications Test
  ipcMain.handle('notify:testWebhook', (_e, url: string) =>
    sendWebhookNotification(url, {
      kind: 'test',
      title: 'Vice Terminal — Test Notification',
      body: 'Webhook notifications are connected and ready.',
    })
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
    if (folderArg && settingsStore) {
      settingsStore.pinFolder(folderArg);
    }
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow();
    } else {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
    if (folderArg) {
      sendToRenderer('workspace:openFolder', folderArg);
    }
  });

  app.whenReady().then(() => {
  protocol.handle('vice-file', (request) => {
    try {
      const u = new URL(request.url);
      const rawPath = u.searchParams.get('path') || '';
      if (!rawPath || !path.isAbsolute(rawPath) || !fs.existsSync(rawPath)) {
        return new Response('File not found', { status: 404 });
      }
      const fileUrl = pathToFileURL(rawPath).toString();
      return net.fetch(fileUrl, { headers: request.headers });
    } catch {
      return new Response('Invalid file request', { status: 400 });
    }
  });

  settingsStore = new SettingsStore();
  ptyManager = new PtyManager(settingsStore);
  remoteBridge = new RemoteBridge(settingsStore, ptyManager);
  pendingLaunchFolder = extractFolderArg(process.argv);
  if (pendingLaunchFolder) {
    settingsStore.pinFolder(pendingLaunchFolder);
  }
  registerIpc();
  createTray();
  createWindow();
  applySystemIntegrationSettings(settingsStore.get());

  if (settingsStore.get().remoteAccess?.autoStart) {
    remoteBridge.start().catch(() => {});
  }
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
    globalShortcut.unregisterAll();
    remoteBridge?.stop().catch(() => {});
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
}
