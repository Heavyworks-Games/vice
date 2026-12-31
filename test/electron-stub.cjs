// `electron` for unit tests: they import app code, but only call what works without Electron.
module.exports = { app: {}, safeStorage: {}, shell: {}, net: {}, dialog: {}, BrowserWindow: class {} };
