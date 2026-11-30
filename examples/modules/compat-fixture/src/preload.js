// Unmodified-style Electron preload: one generic invoke + an event subscription + window actions.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('app', {
  invoke: (method, body) => ipcRenderer.invoke('api', method, body),
  on: (event, cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on(event, handler);
    return () => ipcRenderer.removeListener(event, handler);
  },
  win: (action) => ipcRenderer.send('win', action),
});
