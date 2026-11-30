// Electron-style preload: same code you would write for a BrowserWindow. In Vice it runs
// sandboxed inside the module tab; ipcRenderer talks to this module's backend only.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('hello', {
  greet: (name) => ipcRenderer.invoke('hello:greet', name),
  info: () => ipcRenderer.invoke('hello:info'),
  visit: () => ipcRenderer.invoke('hello:visit'),
  openTerminal: (tool) => ipcRenderer.invoke('hello:openTerminal', tool),
  notify: () => ipcRenderer.invoke('hello:notify'),
  openDocs: () => ipcRenderer.invoke('hello:openDocs'),
  ping: (n) => ipcRenderer.send('hello:ping', n),
  onPong: (cb) => {
    const handler = (_event, value) => cb(value);
    ipcRenderer.on('hello:pong', handler);
    return () => ipcRenderer.removeListener('hello:pong', handler);
  },
  onTick: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on('hello:tick', handler);
    return () => ipcRenderer.removeListener('hello:tick', handler);
  },
});
