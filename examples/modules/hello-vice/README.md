# Hello Vice

A Vice module. It runs inside Vice Terminal as a tab.

| File | Role |
| --- | --- |
| `vice-module.json` | Manifest (id, name, backend, ui, permissions) |
| `backend.js` | Node.js backend (Electron-style: `ipcMain`, `BrowserWindow`, `app`, ...) |
| `ui/index.html` | Tab UI (served from `vice-module://<id>/`) |
| `ui/preload.js` | Electron-style preload (`contextBridge` + `ipcRenderer`) |
| `vice-module.d.ts` | Type definitions for `require('vice')`, the `electron` subset and `window.vice` |

## Develop

1. In Vice: **Modules → Load unpacked** and pick this folder (local modules run live from here).
2. Edit files, then press **Reload** on the module (restarts the backend and reloads its tabs).
3. Backend `console.log` output shows up in the module tab's DevTools console.

## Publish

Push the folder to a public GitHub repository and open a pull request adding it to
[`modules/registry.json`](https://github.com/Heavyworks-Games/vice/blob/main/modules/registry.json).
Full guide: [docs/modules.md](https://github.com/Heavyworks-Games/vice/blob/main/docs/modules.md).
