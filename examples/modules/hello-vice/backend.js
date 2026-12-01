// Backend of the "Hello Vice" module. It runs in its own Node.js process (an Electron
// utilityProcess). `require('electron')` is Vice's compatibility layer, so this file looks like
// the main.js of a normal Electron app; `require('vice')` adds Vice-only features.
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const vice = require('vice');

let win = null;
let ticks = 0;

function createWindow() {
  // In Vice this does not open a window: the UI comes from vice-module.json ("ui"). The object
  // still works for webContents.send(), show() (= open/focus the module tab) and events.
  win = new BrowserWindow({
    width: 900,
    height: 600,
    show: false,
    webPreferences: { preload: path.join(__dirname, 'ui', 'preload.js') },
  });
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.webContents.on('did-finish-load', () => {
    win.webContents.send('hello:tick', { ticks, time: new Date().toISOString() });
  });
}

app.whenReady().then(() => {
  createWindow();

  // Request/response: window.hello.greet(name) in the UI -> ipcRenderer.invoke('hello:greet')
  ipcMain.handle('hello:greet', (_event, name) => {
    return `Hello ${name || 'world'}, greetings from the backend (pid ${process.pid})!`;
  });

  ipcMain.handle('hello:info', () => ({
    module: vice.moduleId,
    node: process.versions.node,
    electron: process.versions.electron,
    userData: app.getPath('userData'),
    theme: vice.theme.get().name,
    visits: vice.storage.get('visits', 0),
  }));

  ipcMain.handle('hello:visit', () => {
    const visits = vice.storage.get('visits', 0) + 1;
    vice.storage.set('visits', visits);
    return visits;
  });

  ipcMain.handle('hello:openTerminal', async (_event, tool) => {
    // Needs "terminal" in vice-module.json "permissions".
    await vice.terminal.open({ tool: tool || 'shell', cwd: os.homedir() });
    return true;
  });

  ipcMain.handle('hello:notify', async () => {
    await vice.notify('Hello Vice', 'This notification came from a module backend.');
    return true;
  });

  ipcMain.handle('hello:openDocs', () => shell.openExternal('https://github.com/Heavyworks-Games/vice/blob/main/docs/modules.md'));

  // Fire-and-forget: ipcRenderer.send('hello:ping', n) -> event.reply('hello:pong', n + 1)
  ipcMain.on('hello:ping', (event, n) => {
    event.reply('hello:pong', Number(n) + 1);
  });

  // Push events to the UI every second (delivered to every open tab of this module).
  setInterval(() => {
    ticks += 1;
    win.webContents.send('hello:tick', { ticks, time: new Date().toISOString() });
  }, 1000);

  vice.on('theme', (theme) => console.log(`Vice theme changed to ${theme.name}`));
  console.log('Hello Vice backend started');
});
