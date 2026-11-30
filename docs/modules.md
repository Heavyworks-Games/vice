# Vice Modules

Vice modules are small apps that run **inside Vice Terminal as a tab**. A module is a folder (usually
a GitHub repository) with a `vice-module.json` manifest, an optional Node.js **backend** and an
optional HTML **UI**.

The backend is written like the `main.js` of an Electron app: `require('electron')` gives you
`ipcMain`, `app`, `BrowserWindow`, `dialog`, `shell`, `Notification`, ... through a compatibility
layer, so an existing small Electron app can usually be ported with few or no code changes.

> **Security model.** A module backend is a normal Node.js process running with **your Windows
> user's permissions** (it can read files, spawn programs, use the network). The UI runs sandboxed.
> Only install modules from people you trust. Vice shows the author, repository and requested
> permissions before installing.

---

## 1. Folder layout

```
my-module/
├─ vice-module.json      manifest (required)
├─ backend.js            Node.js backend (optional)
├─ ui/
│  ├─ index.html         tab UI (optional)
│  ├─ preload.js         Electron-style preload (optional)
│  ├─ app.js / style.css
├─ icon.svg              icon (optional)
├─ package.json          npm dependencies (optional)
└─ vice-module.d.ts      typings (from sdk/, optional)
```

The fastest start: **Modules → Create module** in Vice. It asks for an empty folder, copies the
`hello-vice` example there (the same code as [`examples/modules/hello-vice`](../examples/modules/hello-vice))
and loads it as a local module.

## 2. Manifest reference (`vice-module.json`)

```json
{
  "id": "steampipe",
  "name": "Steam Pipe",
  "version": "1.0.0",
  "description": "Upload builds to Steam.",
  "author": "ali",
  "icon": "icon.png",
  "repository": "https://github.com/ali/steampipe",
  "backend": "src/main/main.js",
  "ui": {
    "entry": "src/renderer/index.html",
    "preload": "src/preload.js",
    "title": "Steam Pipe",
    "multiInstance": false
  },
  "permissions": ["notifications", "network", "filesystem"],
  "titlebar": { "icon": "titlebar.svg", "title": "Open Steam Pipe" },
  "engines": { "vice": ">=0.1.0" }
}
```

| Key | Required | Meaning |
| --- | --- | --- |
| `id` | yes | Unique id, `^[a-z0-9][a-z0-9.-]{1,63}$` (e.g. `steampipe`, `dev.ali.steampipe`). Must not end with `.`. |
| `name`, `version` | yes | Display name and version string. |
| `description`, `author`, `repository` | no | Shown in the Module Library and the install dialog. |
| `icon` | no | Relative path to a png / svg / ico / jpg / webp / gif. |
| `backend` | one of backend/ui | Relative path to a `.js` / `.cjs` / `.mjs` file run in its own process. |
| `ui.entry` | one of backend/ui | Relative path to the tab's HTML page, served as `vice-module://<id>/<entry>`. |
| `ui.preload` | no | Electron-style preload (`contextBridge` + `ipcRenderer`) for the tab. |
| `ui.title` | no | Tab title (defaults to `name`). |
| `ui.multiInstance` | no | Allow several tabs of the module (default: focus the existing tab). |
| `permissions` | no | `terminal`, `notifications`, `network`, `filesystem`, `shell` (see below). |
| `titlebar` | no | Opt-in button in Vice's title bar, left of Vice's own icons (after a divider). Clicking it opens / focuses the module's tab; a dot shows when the backend runs or crashed. `titlebar.icon` (relative png/svg/ico, drawn at 16px) defaults to `icon`; `titlebar.title` is the tooltip. Needs `ui`. Users can hide it (right-click the button, or Module Library → the module → "Show in title bar"). |

All paths are relative and must stay inside the module folder (no absolute, `..`, drive or UNC
paths). Invalid manifests are rejected with a list of problems.

### Permissions

| Permission | Effect |
| --- | --- |
| `terminal` | Required for `vice.terminal.open()` (open Claude / Codex / AGY / shell tabs). |
| `notifications` | Required for `vice.notify()`, `new Notification(...)` and web notifications in the UI. |
| `network`, `filesystem`, `shell` | Informational: shown to the user at install. The backend has your user's rights anyway. |

## 3. The backend

The backend runs in an Electron *utility process* (Node.js 20, Electron's ABI) with the module
folder as its working directory. `console.log` / `console.error` output appears in the **DevTools
console of the module tab** (prefixed with `[<id> backend]`), including lines logged before the
tab was opened.

Lifecycle:

- A module **with a UI** starts its backend when its tab is opened (and keeps running until Vice
  quits, the module is disabled/uninstalled, or the backend calls `app.quit()`).
- A **backend-only** module starts with Vice.
- On a crash the module is marked *crashed* (the error shows the exit code and the last stderr
  lines) and restarted automatically up to 3 times (1 s, 3 s, 9 s). **Reload** restarts it manually.
- When the backend is stopped (disable, uninstall, quit, reload) `app` emits `before-quit`,
  `will-quit` and `quit` first, with ~2 s to finish.

### `require('electron')` — compatibility layer

| API | Behaviour in Vice |
| --- | --- |
| `ipcMain.handle / handleOnce / removeHandler / on / once / removeListener / removeAllListeners` | Same as Electron. Messages come from this module's tabs only. `event.sender.send()` and `event.reply()` answer the sending tab. Handlers registered a moment after startup still receive early calls (up to 5 s wait). |
| `app.whenReady()`, `app.on('ready')` | Resolve / fire immediately after the backend file is loaded. |
| `app.getPath('userData' \| 'appData' \| 'sessionData')` | The module's private data folder (`%APPDATA%\Vice Terminal\module-data\<id>`). `temp`, `cache`, `logs` are subfolders of it; `home`, `desktop`, `documents`, `downloads`, ... are the real folders. |
| `app.getName / getVersion / getAppPath / isPackaged` | Manifest name / version, module folder, `true`. |
| `app.requestSingleInstanceLock()` | `true`. `second-instance` never fires. |
| `app.quit() / exit()` | Stops the module backend (not Vice). `app.relaunch()` restarts it. |
| `app.isQuitting` | Plain assignable property (common tray-app pattern). |
| `app.setAppUserModelId`, `setLoginItemSettings`, `commandLine.*`, `disableHardwareAcceleration`, other unknown methods | Harmless no-ops (logged once). |
| `new BrowserWindow(opts)` | A stub: the real UI is `ui.entry`. `loadFile/loadURL` are no-ops; `show() / focus() / restore()` open or focus the module tab; `'ready-to-show'` and `webContents` `'did-finish-load'` fire when the tab has loaded; `webContents.send(channel, ...args)` delivers to the tab(s); `isVisible()` = a tab is open; `getBounds()` = 1200×800; `close()` emits `close` (preventable) / `closed` and asks Vice to close the tab; any other method (`setProgressBar`, `flashFrame`, `setMenuBarVisibility`, ...) is a logged no-op. |
| `dialog.showOpenDialog / showSaveDialog / showMessageBox / showErrorBox` | Native dialogs parented to the Vice window (with or without the window argument). Sync variants throw. |
| `shell.openExternal(url)` | `http(s)` and `mailto:` only. |
| `shell.openPath(path)` / `showItemInFolder(path)` | Any existing local (non-network) path. Programs/scripts outside the module's folders ask the user first. |
| `Notification` | Windows notification (needs `notifications`); `click` focuses the module tab, then fires your handler. |
| `nativeTheme.shouldUseDarkColors` | Follows the Vice theme; emits `updated` when it changes. |
| `clipboard.readText / writeText / clear` | Supported (`readText` is synchronous but slow-ish, ~0.3 s). |
| `safeStorage.isEncryptionAvailable / encryptString / decryptString` | Windows DPAPI (current user), synchronous. |
| `Tray`, `Menu`, `MenuItem`, `globalShortcut`, `nativeImage`, `screen`, `powerSaveBlocker`, `crashReporter` | Inert stubs (`globalShortcut.register()` returns `false`, `screen` reports one 1920×1080 display). |
| `net`, `systemPreferences`, `MessageChannelMain` | The real Electron APIs of the utility process. |
| `session`, `protocol`, `webContents`, `BrowserView`, `desktopCapturer`, ... | Throw `electron.<name> is not available in Vice modules.` when used. |
| `require('electron-updater')` | Inert stub — Vice updates modules from git. |

ES module backends (`.mjs` or `"type": "module"`) can `import { app, ipcMain } from 'electron'`
and `import vice from 'vice'`.

### `require('vice')` — Vice API

```js
const vice = require('vice');

vice.moduleId; vice.moduleDir; vice.dataDir;
vice.ui.send('channel', data);          // event to every open tab of this module
await vice.ui.open();                   // open / focus the module tab
await vice.notify('Title', 'Body');     // needs "notifications"
vice.storage.set('key', { any: 'json' }); vice.storage.get('key', fallback); vice.storage.delete('key');
await vice.terminal.open({ tool: 'claude', cwd: 'C:\\code\\game' }); // 'claude' | 'codex' | 'agy' | 'shell', needs "terminal"
vice.theme.get();                       // { id, name, isLight, dark, colors: { bg, panel, text, accent, ... } }
vice.on('theme', (theme) => {});
vice.on('ui-open' | 'ui-close', ({ guestId }) => {});
```

Types for all of this: [`sdk/vice-module.d.ts`](../sdk/vice-module.d.ts).

## 4. The UI (tab)

- The page is served from `vice-module://<id>/` — relative URLs (`style.css`, `app.js`,
  `../icon.svg`) just work and `'self'` in your CSP means your module folder.
- It runs in its own isolated browser session (`persist:vicemod-<id>`: own cookies / localStorage),
  sandboxed, without Node.js. Only files inside the module folder are served.
- Vice's response CSP: scripts and styles only from the module (inline allowed), images/media also
  from `https:`/`data:`/`blob:`, `fetch`/WebSocket to `https:`/`wss:` and `localhost`. A stricter
  `<meta>` CSP of your own is combined with it.
- Links: navigating to `http(s)` or `window.open` opens the system browser; the tab never navigates
  away from the module.
- Permissions requested by the page (camera, geolocation, ...) are denied; clipboard writes are
  allowed; notifications need the `notifications` permission.
- Vice marks the document: `<html data-vice="1" class="in-vice" data-vice-theme="dark|light">` and
  sets CSS variables `--vice-bg`, `--vice-panel`, `--vice-elevated`, `--vice-hover`, `--vice-text`,
  `--vice-text-secondary`, `--vice-text-muted`, `--vice-border`, `--vice-border-strong`,
  `--vice-accent`, `--vice-accent-soft`, `--vice-danger`, `--vice-success` (updated live). Use them
  to match the Vice theme, and e.g. `html[data-vice] .my-window-controls { display: none }` to hide
  frameless-window buttons.

### `ui.preload` (Electron-style)

Your existing preload works unchanged:

```js
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', {
  invoke: (method, body) => ipcRenderer.invoke('api', method, body),
  on: (event, cb) => {
    const h = (_e, payload) => cb(payload);
    ipcRenderer.on(event, h);
    return () => ipcRenderer.removeListener(event, h);
  },
});
```

Inside it, `require('electron')` provides the real `contextBridge`, an `ipcRenderer` routed to
**this module's backend** (`invoke`, `send`, `on`, `once`, `removeListener`, `removeAllListeners`;
`sendSync` is not supported) and a limited `webFrame` (zoom). `events`, `timers` and `url` can also
be required; anything else must be bundled into the preload. Errors thrown by `ipcMain.handle`
reject with Electron's usual `Error invoking remote method '<channel>': Error: <message>`.

### `window.vice` (always available)

Even without a preload, every module page gets:

```js
window.vice.moduleId
await window.vice.invoke('channel', ...args)   // -> ipcMain.handle('channel')
window.vice.send('channel', ...args)           // -> ipcMain.on('channel')
const off = window.vice.on('channel', (...args) => {}) // <- webContents.send / vice.ui.send
window.vice.theme / window.vice.getTheme() / window.vice.onTheme(cb)
await window.vice.openExternal('https://...')
```

## 5. Porting an existing Electron app (step by step)

1. **Copy the app folder** (or work in its repo) and add `vice-module.json`:
   `backend` = your `main.js`, `ui.entry` = the HTML file your window loads, `ui.preload` = your
   preload. List the `permissions` you need.
2. **Keep `main.js` as it is** in most cases. `app.whenReady()`, `new BrowserWindow(...)`,
   `win.loadFile(...)`, `ipcMain.handle(...)`, `win.webContents.send(...)`, tray / single-instance
   code all keep working (window and tray calls become no-ops or open the Vice tab). If you prefer a
   clean port, remove the `BrowserWindow` / `Tray` / `Menu` creation and use `vice.ui.send()` /
   `vice.ui.open()` instead of `win.webContents.send()` / `win.show()`.
3. **Keep the preload and the renderer** as they are. Remove references to Node.js in the renderer
   (it was already required with `contextIsolation`). Hide your custom title bar / window buttons
   with `html[data-vice] ...` CSS — Vice provides the frame.
4. **Paths:** use `app.getPath('userData')` for data (it is per-module); don't write next to your
   code (git modules are replaced on update).
5. **Dependencies:** keep runtime deps in `dependencies` (dev tools in `devDependencies`). On
   install Vice runs `npm ci --omit=dev` (or `npm install --omit=dev` without a lockfile) with
   `npm_config_runtime=electron` and Vice's Electron version, so **native modules are built /
   downloaded for Electron's ABI**. Commit your `package-lock.json`. Remove `electron` itself and
   Electron build tools (`electron-builder`, `electron-forge`) from `dependencies`.
6. **Test locally:** Vice → **Modules → Load unpacked** → pick the folder. Edit, then **Reload**
   (restarts the backend and reloads the tab). Open the tab's DevTools to see the UI console and
   the backend output.
7. Things that do **not** exist in a module: multiple real windows, `BrowserView`, custom
   protocols, `session` tweaks, global shortcuts, a tray icon, auto-updaters (Vice updates modules
   from git).

A complete regression fixture of a typical tray app (single-instance lock, Tray, hide-on-close
window, `safeStorage`, `electron-updater`, `ipcMain.handle('api')` dispatcher + `ipcMain.on('win')`)
lives in [`examples/modules/compat-fixture`](../examples/modules/compat-fixture).

## 6. Publishing

A module is installable by anyone once it is a **public GitHub repository with `vice-module.json`
at the repository root**. Publishing needs **no approval from anyone**:

1. **Publish (Community):** add the GitHub topic **`vice-module`** to your repository
   (repo page → ⚙ next to *About* → *Topics*). Vice discovers public, non-fork repositories with
   this topic and lists them in the Module Library under *Community* (sorted by last update; the
   GitHub search is cached for an hour, so it can take up to an hour to appear). Users see a
   "not reviewed" warning when installing community modules.
2. **Optional — the ✓ Trusted badge:** [`modules/registry.json`](../modules/registry.json) is the
   *trusted list*: modules the Vice maintainers reviewed. To request it, open a pull request
   against the Vice repository that appends your repo:

   ```json
   { "modules": [ { "repo": "https://github.com/<owner>/<name>", "ref": "main" } ] }
   ```

   Only `repo` (and optionally `ref`, a branch or tag) goes there — name, description, version,
   icon and permissions are read from your `vice-module.json`. Trusted entries are shown first,
   win over community ones for the same repository, and ids must be unique. Your module works the
   same either way; Trusted is only a review badge.

For both, Vice fetches `https://raw.githubusercontent.com/<owner>/<name>/<ref or HEAD>/vice-module.json`
and validates it; broken manifests are shown as not installable with the reason. When a user
installs, Vice clones the repository (`git clone --depth 1`), **re-validates the manifest from the
cloned files** (its `id` must match the listed one), shows a confirmation with the name, author,
version, repository and permissions, installs npm dependencies and starts the module.

**Updates:** push to the branch. Vice compares the installed commit with `git ls-remote` and offers
an update; updating reinstalls at the latest commit and keeps the enabled state. New permissions
require confirmation again. Bump `version` so users see what changed.

**Private repositories** can be installed with *Add from Git URL* (uses your git credentials); they
can't appear in the registry.

## 7. Where things live

| What | Where |
| --- | --- |
| Installed (git) modules | `%APPDATA%\Vice Terminal\modules\<id>\` |
| Module state (enabled, source, commit, local folders) | `%APPDATA%\Vice Terminal\modules\state.json` |
| Module data (`app.getPath('userData')`, `vice.storage`) | `%APPDATA%\Vice Terminal\module-data\<id>\` |
| Local ("Load unpacked") modules | Your own folder, used live (never copied or deleted) |

Uninstalling a git module deletes its folder, its data folder and its browser storage. Removing a
local module only forgets it (your folder is kept) and deletes its data.
