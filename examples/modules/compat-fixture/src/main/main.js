// Regression fixture for the Vice Electron compatibility layer. Written like a normal Electron
// tray app's main.js (single-instance lock, Tray, hidden-on-close window, safeStorage secrets,
// ipcMain.handle('api') dispatcher + ipcMain.on('win')) and run UNCHANGED as a Vice module.
const fs = require('node:fs');
const path = require('node:path');
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  ipcMain,
  dialog,
  shell,
  Notification,
  globalShortcut,
  nativeImage,
  safeStorage,
  screen,
} = require('electron');
const { initUpdater } = require('./updater');

let mainWindow = null;
let tray = null;
const events = [];
const log = (msg) => {
  events.push(msg);
  console.log(`[fixture] ${msg}`);
};

app.setAppUserModelId('com.example.fixture');

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

const dataFile = () => path.join(app.getPath('userData'), 'fixture-data.json');

function readData() {
  try {
    return JSON.parse(fs.readFileSync(dataFile(), 'utf8'));
  } catch {
    return {};
  }
}

function writeData(data) {
  fs.mkdirSync(path.dirname(dataFile()), { recursive: true });
  fs.writeFileSync(dataFile(), JSON.stringify(data, null, 2));
}

function createWindow() {
  const { width, height } = screen.getPrimaryDisplay().workArea;
  mainWindow = new BrowserWindow({
    width: Math.min(1200, width),
    height: Math.min(800, height),
    frame: false,
    show: false,
    backgroundColor: '#111',
    icon: nativeImage.createFromPath(path.join(__dirname, '..', 'icon.png')),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => {
    log('ready-to-show');
    mainWindow.show();
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (e) => e.preventDefault());
  mainWindow.webContents.setZoomFactor(1);
  mainWindow.on('close', (e) => {
    if (!app.isQuitting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });
  // Cosmetic window APIs that have no meaning in a tab must be harmless.
  mainWindow.setProgressBar(0.5, { mode: 'normal' });
  mainWindow.flashFrame(false);
  mainWindow.setAlwaysOnTop(false);
  mainWindow.someFutureElectronApi?.();
  mainWindow.setThumbarButtons([]);
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, '..', 'icon.png')));
  tray.setToolTip('Fixture');
  tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Quit', click: () => app.quit() }]));
  tray.on('click', () => mainWindow && mainWindow.show());
}

async function api(method, body) {
  switch (method) {
    case 'ping':
      return { pong: body ?? null, pid: process.pid };
    case 'env':
      return {
        version: app.getVersion(),
        name: app.getName(),
        isPackaged: app.isPackaged,
        appPath: app.getAppPath(),
        userData: app.getPath('userData'),
        argv: process.argv,
        visible: mainWindow.isVisible(),
        bounds: mainWindow.getBounds(),
        events,
        dark: require('electron').nativeTheme.shouldUseDarkColors,
      };
    case 'secret': {
      const available = safeStorage.isEncryptionAvailable();
      if (!available) return { available, plain: `plain:${body}` };
      const enc = safeStorage.encryptString(String(body));
      const data = readData();
      data.secret = enc.toString('base64');
      writeData(data);
      const dec = safeStorage.decryptString(Buffer.from(readData().secret, 'base64'));
      return { available, roundTrip: dec === String(body), cipherLength: enc.length };
    }
    case 'emit':
      // Push an event to the renderer (like progress updates during an upload).
      mainWindow.webContents.send('event', { type: 'progress', value: body });
      return true;
    case 'unsupported':
      try {
        require('electron').session.defaultSession.clearCache();
        return 'no error';
      } catch (err) {
        return err.message;
      }
    case 'crash':
      setTimeout(() => process.exit(3), 20);
      return 'crashing';
    case 'throw':
      throw new Error('boom from backend');
    default:
      throw new Error(`Unknown method ${method}`);
  }
}

app.whenReady().then(() => {
  app.setLoginItemSettings({ openAtLogin: false });
  Menu.setApplicationMenu(null);
  globalShortcut.register('CommandOrControl+Shift+F', () => mainWindow.show());
  createWindow();
  createTray();
  initUpdater(log).then((r) => log(`updater ${r}`));

  ipcMain.handle('api', async (_event, method, body) => api(method, body));
  ipcMain.on('win', (event, action) => {
    if (action === 'minimize') mainWindow.minimize();
    else if (action === 'maximize') mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize();
    else if (action === 'close') mainWindow.close();
    else if (action === 'hello') event.sender.send('event', { type: 'hello-back' });
  });
  log(`ready (Notification supported: ${Notification.isSupported()}, dialog: ${typeof dialog.showOpenDialog}, shell: ${typeof shell.openPath})`);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  app.isQuitting = true;
  try {
    const data = readData();
    data.beforeQuitAt = Date.now();
    writeData(data);
  } catch {
    /* ignore */
  }
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});
