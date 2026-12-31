# Vice Modules

> This guide, the SDK in `sdk/` and the examples in `examples/modules/` are MIT-licensed (see
> `sdk/LICENSE`). Your modules are yours: publish them under any license you like.

Vice modules are small apps that run **inside Vice as a tab**. A module is a folder (usually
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
  "uses": ["agent-tools"],
  "requires": { "steam-core": "^1.2.0" },
  "titlebar": { "icon": "titlebar.svg", "title": "Open Steam Pipe" },
  "mobile": { "readOnly": ["api:status"] },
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
| `ui.multiInstance` | no | `true`: each click on the module icon opens a new tab, like a new chat (use it when every tab keeps its own project / item). Default: a click focuses the existing tab. Ctrl / middle click always opens a new tab; a module asking to show itself (`vice.ui.open()`, `win.show()`) focuses an existing tab either way. |
| `permissions` | no | `terminal`, `notifications`, `network`, `filesystem`, `shell` (see below). |
| `uses` | no | **Optional** (soft) dependencies: other module ids this module can work with (max 16), e.g. `["agent-tools"]`. Offered as opt-in add-ons (unchecked) when the user installs the module and shown as "Works with" in the Module Library. The module must keep working when they are not installed — check with `vice.modules.isAvailable()` (see [Module to module](#module-to-module) and [Dependencies](#dependencies)). |
| `needs` | no | Programs your module runs: any of `"node"`, `"git"`, `"dotnet"` (the .NET 10 SDK), `"python"`. When one is missing, Vice offers to install it when the module is installed or opened. The user can decline, so still handle its absence. |
| `requires` | no | **Hard** dependencies: `{ "<module id>": "<range>" }` (max 16), e.g. `{ "steam-core": "^1.2.0" }`. Ranges: `*`, `1.2.3` (exact), `>=1.2.3`, `^1.2.3`, `~1.2.3`. Installed automatically with the module; see [Dependencies](#dependencies). |
| `backgroundStart` | no | `true`: start the backend with Vice (and when the module is enabled / installed) even when no tab is open — for hubs / services other modules call. Costs memory, use only when needed. Needs `backend`; shown as "Runs in background". |
| `titlebar` | no | Opt-in button in Vice's title bar, left of Vice's own icons (after a divider). Clicking it opens / focuses the module's tab; a dot shows when the backend runs or crashed. `titlebar.icon` (relative png/svg/ico, drawn at 16px) defaults to `icon`; `titlebar.title` is the tooltip. Needs `ui`. Users can unpin it (right-click the button, or Module Library → the module → "Pinned to the title bar") and pin it again from the Modules menu. `"pinned": false` lists it in the Modules menu without pinning it until the user does. |
| `mobile` | no | Opt-in: show the module's UI in Vice's phone app ([Remote Access](remote-access.md)). `true` or `{ "readOnly": [...] }`. Modules without it never appear on the phone. Needs `ui`. See [On the phone](#on-the-phone). |

All paths are relative and must stay inside the module folder (no absolute, `..`, drive or UNC
paths). Invalid manifests are rejected with a list of problems.

### Permissions

| Permission | Effect |
| --- | --- |
| `terminal` | Required for `vice.terminal.open()` / `run()` (open Claude / Codex / AGY / shell tabs) and `vice.sessions.sendPrompt()` (type a prompt into an agent tab and press Enter). |
| `notifications` | Required for `vice.notify()` (also with `{ webhook: true }`), `new Notification(...)` and web notifications in the UI. |
| `filesystem` | Required for `vice.agents.claudeConfigDirs()`. Otherwise informational. |
| `network`, `shell` | Informational: shown to the user at install. The backend has your user's rights anyway. |

## 3. The backend

The backend runs in an Electron *utility process* (Node.js 20, Electron's ABI) with the module
folder as its working directory. `console.log` / `console.error` output appears in the **DevTools
console of the module tab** (prefixed with `[<id> backend]`), including lines logged before the
tab was opened.

Lifecycle:

- A module **with a UI** starts its backend when its tab is opened (and keeps running until Vice
  quits, the module is disabled/uninstalled, or the backend calls `app.quit()`).
- A **backend-only** module starts with Vice. So does a module with a UI and
  `"backgroundStart": true`.
- Another module's `vice.modules.call()` starts the backend too (if it isn't running).
- On a crash the module is marked *crashed* (the error shows the exit code and the last stderr
  lines) and restarted automatically up to 3 times (1 s, 3 s, 9 s). **Reload** restarts it manually.
- When the backend is stopped (disable, uninstall, quit, reload) `app` emits `before-quit`,
  `will-quit` and `quit` first, with ~2 s to finish.
- **Before an uninstall** Vice starts the backend if needed (even when disabled) and runs your
  `vice.on('uninstall', cb)` handlers, waiting up to 5 s for their promises: undo anything you
  wrote *outside* `dataDir` there (config entries in other tools, registry keys, ...). The data
  folder itself is deleted by Vice.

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
| `safeStorage.isEncryptionAvailable / encryptString / decryptString` | Encrypted for the current user (Windows DPAPI; a key in the macOS Keychain or Linux key ring), synchronous. Check `isEncryptionAvailable()`: it is false on Linux without a key ring. |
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
await vice.notify('Build done', 'v1.2 uploaded', { webhook: true }); // also to the user's webhook (phone)
vice.storage.set('key', { any: 'json' }); vice.storage.get('key', fallback); vice.storage.delete('key');
await vice.terminal.open({ tool: 'claude', cwd: 'C:\\code\\game' }); // 'claude' | 'codex' | 'agy' | 'shell', needs "terminal"
vice.theme.get();                       // { id, name, isLight, dark, colors: { bg, panel, text, accent, ... } }
vice.on('theme', (theme) => {});
vice.on('ui-open' | 'ui-close', ({ guestId }) => {});
vice.on('launch', ({ cwd }) => {});      // opened from Vice's New menu for a folder ('' = none)
vice.on('uninstall', async () => {});   // clean up outside dataDir (max 5 s)
vice.on('modules-change', () => {});    // a module was installed / removed / enabled / disabled

// Vice UI
await vice.activity.show({ id: 'job', sessionId, title: 'Steam Pipe', status: 'running' }); // see "Activity cards"
await vice.workspace.openPreview('C:\\code\\game\\README.md', 12); // preview tab (line highlighted)
await vice.workspace.openPreview(file, undefined, { sessionId: meta.sessionId }); // beside the agent's chat
await vice.workspace.openDiff('C:\\code\\game');                     // git diff / review tab
await vice.workspace.openBeside(sessionId);  // this module's tab split to the right of that chat, where it is

// Agent CLIs
vice.agents.viceExecutable;             // Vice's exe (with ELECTRON_RUN_AS_NODE=1 it is a plain Node)
await vice.agents.claudeConfigDirs();   // ['', 'C:\\Users\\me\\.vice\\claude-profiles\\work'], needs "filesystem"
```

- `vice.notify(title, body, { webhook: true })` additionally sends the message to the webhook the
  user configured in Vice's settings (Discord / Slack / Telegram / custom). Nothing is sent when
  none is configured; webhook errors are only logged (the promise still resolves).
- `vice.workspace.*` paths must be absolute, local (no network paths), and exist. Vice brings its
  window to the front and opens / focuses the tab.
  `openDiff(folder)` rejects with `Not a git repository: <folder>` when the folder is not inside a
  git work tree (any subfolder of a repository works).
- `vice.agents.claudeConfigDirs()` lists the Claude Code config folders Vice manages: `''` is the
  default account (`~/.claude`, `CLAUDE_CONFIG_DIR` unset), followed by the config folder of every
  extra Claude account profile (existing folders, no duplicates).

### Module to module

A module can offer functions to other modules and call theirs. Arguments and results must be
JSON-serializable (they are copied, like `JSON.parse(JSON.stringify(x))`).

```js
// Module "agent-tools" (the provider)
vice.exports.handle('registerTools', (ctx, specs) => {
  // ctx.from = id of the calling module (use it to authorize / namespace)
  return { registered: specs.length };
});

// Any other module (the consumer) — agent-tools is OPTIONAL
if (vice.modules.isAvailable('agent-tools')) {
  try {
    await vice.modules.call('agent-tools', 'registerTools', [specs]);
  } catch (err) {
    vice.log('agent-tools unavailable:', err.code, err.message); // keep working without it
  }
}
vice.modules.on('change', () => { /* re-check isAvailable(), e.g. register again */ });
await vice.modules.open('agent-tools'); // open / focus another module's tab
```

- `vice.exports.handle(name, fn)` registers (or replaces) an export; `fn(ctx, ...args)` may be
  async. `vice.exports.remove(name)` removes it. Register exports at the top level of your backend
  (or within ~2 s of startup) so calls that started your backend find them.
- `vice.modules.call(id, name, args?, { timeoutMs? })` starts the target's backend if needed,
  waits until it has loaded, and resolves with the handler's return value. Failures reject with an
  `Error` whose `code` is `'MODULE_UNAVAILABLE'` (not installed, disabled, could not start, or
  crashed / stopped during the call), `'NO_EXPORT'` (no such export, or no backend) or `'TIMEOUT'`
  (default 60 s, `timeoutMs` up to 30 min). An error thrown by the handler is rethrown with its
  message (and its `code`, if it is a string).
- `vice.modules.isAvailable(id)` (installed **and** enabled) and `vice.modules.list()`
  (`{ id, name, version, enabled, uses, requires, iconDataUrl }` of every installed module) are synchronous
  and kept up to date by Vice; `vice.modules.on('change')` / `vice.on('modules-change')` fire when
  they change. `iconDataUrl` is the module's icon as a `data:` URL (icons up to 64 KB), so your
  tab can show other modules' icons (module tabs can't load other modules' files).
- `vice.modules.open(id)` opens / focuses another module's tab; it rejects with `code`
  `'MODULE_UNAVAILABLE'` (not installed / disabled) or `'NO_UI'` (no tab).
- List optional partners in the manifest's `uses` so users see "Works with ..." in the Module
  Library and can add them at install time. A module must work on its own without them; if it
  truly can't, use `requires` instead (see [Dependencies](#dependencies)).

### Dependencies

Two kinds, both by **module id** (the `id` in the other module's `vice-module.json`):

| | `requires` (hard) | `uses` (optional) |
| --- | --- | --- |
| Meaning | Your module can't work without it (e.g. a shared "Steam Core" package with the Steam API / steamcmd that "SteamPipe Uploader" builds on). | Extra features when it is there (e.g. AI tools through "Agent Tools"). |
| Install | Installed **automatically** together with your module, after one confirmation that lists them (name, version, Trusted / not reviewed, permissions). Already-installed ones in range are reused; a turned-off one is turned on; an installed git module outside the range is updated when the module list has a version in range. | Offered as **opt-in checkboxes** (unchecked) in the install dialog, with the module's description. |
| Missing at runtime | Your module can't be turned on (and its backend doesn't start). | Your module runs; keep those features off (`vice.modules.isAvailable(id)`). |
| Versions | Range checked against the dependency's `version` (`x.y.z`, prerelease allowed). | Not checked. |

**Version ranges:** `*` any version · `1.2.3` exactly · `>=1.2.3` that or newer · `^1.2.3`
`>=1.2.3 <2.0.0` (`^0.2.3` = `<0.3.0`, `^0.0.3` = only `0.0.3`) · `~1.2.3` `>=1.2.3 <1.3.0`.

**Where dependencies come from:** Vice looks the id up in the module list — the reviewed (Trusted)
list first, then Community modules (GitHub topic `vice-module`) — and installs the repository that
publishes that id. Required modules must therefore be published (see [Publishing](#6-publishing));
for a private one, install it first with *Add from Git URL*. Dependencies of dependencies are
resolved too (up to 4 levels; cycles are rejected). If a required module can't be found or no
published version is in range, the install is blocked with the reason.

**Install flow:** *Install* (Browse, *Add from Git URL*) first clones the module and shows a review
dialog: the module, **Will also install (required)**, **Optional add-ons** and the combined
permissions. Confirming installs the required modules first (each one is cloned and validated
again: same id, version still in range), then your module, then the add-ons the user ticked (an
add-on that fails doesn't undo the install).

**Disable / uninstall:** turning off or uninstalling a module that others require asks
"Steam Core is required by SteamPipe Uploader — turn it off / uninstall it too?"; confirming does
that to the dependents first. Uninstalling a module never removes its dependencies (other modules
may use them).

**Updates:** when a new version adds or changes `requires`, *Update* shows the same review dialog
for the new dependencies. Updating a dependency to a version outside another installed module's
range is refused (or, for the module itself, shown as a warning).

**Startup:** the backends of required modules (if they have one) start before yours, so a
`vice.modules.call('steam-core', ...)` from your top-level code finds them running.

**Providers** (a "core" module others build on) can restrict exports to dependents: check that the
caller's `vice.modules.list()` entry has your id in `requires`. Every entry always carries
`requires` (an array of required module ids, `[]` when the module has none), so the field's presence
also tells a provider that this Vice version supports `requires`:

```js
vice.exports.handle('upload', (ctx, args) => {
  const caller = vice.modules.list().find((m) => m.id === ctx.from);
  if (!caller || !Array.isArray(caller.requires) || !caller.requires.includes(vice.moduleId)) {
    throw new Error('Declare "requires": { "steam-core": "^1.0.0" } in your vice-module.json');
  }
  // ...
});
```

### Terminal sessions

Every terminal Vice starts (Claude, Codex, AGY, shell) gets the environment variable
`VICE_SESSION_ID=<session id>`, inherited by everything started in it — e.g. an MCP server that
Claude Code launches. Such a program can pass the id to your module, which can then look it up:

```js
const s = await vice.sessions.get(sessionId); // { id, title, tool, cwd, status } | null (no permission needed)
await vice.sessions.focus(sessionId);         // bring that tab to the front ("jump to the agent")
```

### Activity cards

**Pin** (`pinnable: true`, Vice with `vice.activity.supports` containing `'pinnable'`): a pin in the
card header next to collapse / close. The click arrives as `activity-action` with `actionId`
`'vice:pin'` / `'vice:unpin'` and Vice already shows the new state (`pinned`); a pinned card never
hides itself when quiet. What pinning means is up to the module (Tasks moves the card to the window
corner by dropping its `sessionId`, so it stays in view in every chat).

**Update icon** (`refreshable: true`, `vice.activity.supports` contains `'refreshable'`): a refresh
icon left of the pin. The click arrives as `activity-action` with `actionId` `'vice:refresh'`; what
it updates is up to the module.

`vice.activity` shows a small, **non-modal card that Vice draws itself** (theme-native, no webview):
the module's icon and name, a live list of what is happening, an optional inline question and a few
buttons. It is meant for "an AI agent is using my tools right now" moments.

- **Placement.** With `sessionId` (a `VICE_SESSION_ID`) the card sits in the bottom-right corner of
  the pane that shows that terminal tab, above the terminal, and belongs to that chat: while the tab
  is not the visible tab of a pane the card is not drawn (it is back when the tab is), so split
  panes each show their own cards. The one exception is a card with an open `question` — it shows
  as a pill in the window's bottom-right corner, named after its tab, and clicking it shows that
  tab. A card without `sessionId` goes to the window's bottom-right corner. Several cards stack
  (newest on top, at most 3 expanded; the others become pills).
- **Never in the way.** Cards never take keyboard focus (the agent's terminal keeps it — only the
  answer text box focuses when the user clicks it), never switch tabs and never open anything.
- **Prefer an activity card over opening your tab.** Opening your tab covers the user's chat and
  lands in whatever pane was focused last. Show a card while an agent uses your tools; open your tab
  only when the user asks for it.

```js
const vice = require('vice');
const cards = new Map(); // sessionId -> { id, items }

// An agent called one of our tools (sessionId came from the MCP server's VICE_SESSION_ID).
async function onToolCall(sessionId, tool, argsSummary) {
  let card = cards.get(sessionId);
  if (!card) {
    const s = await vice.sessions.get(sessionId);
    card = { id: `agent-${sessionId}`, items: [] };
    cards.set(sessionId, card);
    await vice.activity.show({
      id: card.id,
      sessionId,
      title: 'Steam Pipe',
      subtitle: s ? `Claude Code · ${s.title}` : undefined,
      iconModuleId: vice.moduleId,            // or iconDataUrl: 'data:image/png;base64,...'
      status: 'running',
      actions: [{ id: 'stop', label: 'Stop', kind: 'danger' }],
      autoCollapseMs: 8000,                    // collapse to a pill 8 s after done / error / stopped
    });
  }
  const item = { id: String(Date.now()), label: tool, detail: argsSummary, status: 'running', startedAt: Date.now() };
  card.items.push(item);
  await vice.activity.update(card.id, { status: 'running', items: card.items });
  return { card, item };
}

async function onToolDone({ card, item }, ok, summary) {
  Object.assign(item, { status: ok ? 'done' : 'error', detail: summary, durationMs: Date.now() - item.startedAt });
  await vice.activity.update(card.id, { status: ok ? 'done' : 'error', items: card.items });
}

// Ask the user inline (answer by button or text box)
await vice.activity.update(card.id, {
  status: 'waiting',
  question: { id: 'branch', text: 'Upload to which branch?', options: ['beta', 'default'], allowText: true, placeholder: 'other branch…' },
});

vice.on('activity-action', ({ cardId, actionId, questionId, answer }) => {
  if (questionId === 'branch') startUpload(cardId, answer);   // the question is removed from the card
  else if (actionId === 'stop') cancelRunningJob(cardId);
  else if (actionId === 'vice:dismiss') forgetCard(cardId);   // the user closed the card (×)
});

await vice.activity.close(card.id); // remove it
```

- `show(card)` creates the card or replaces it (same `id`); `update(id, patch)` shallow-merges
  (`items`, `actions`, `question` replace as a whole; `null` clears an optional field). `update()` on
  a card that no longer exists (closed by the user) is ignored — call `show()` to bring it back.
- Statuses: `running` (pulsing), `waiting` (attention colour, e.g. a question), `done`, `error`,
  `stopped`, `idle`. Items: `running` (spinner + live timer from `startedAt`), `done`, `error`,
  `waiting`, `stopped`; `durationMs` is shown when set.
- Limits: titles / labels / details are length-capped (details show on one line, the full text in a
  tooltip), Vice keeps the last 50 items and shows the last ~8 ("+N earlier"), at most 4 actions and
  8 question options, `iconDataUrl` must be a `data:image/...` URL of at most 64 KB, at most 16 cards
  per module. Updates are coalesced (at most 10 renders per second per card), so updating on every
  event is fine.
- Answering a question removes it from the card and sends `{ cardId, questionId, answer }`; a button
  sends `{ cardId, actionId }`; closing the card with × removes it and sends
  `{ cardId, actionId: 'vice:dismiss' }` (`vice:dismiss` is reserved).
- `checklist: true` shows the items as a step list: all of them in order (a window around the current
  step when long), `waiting` items as empty circles, `done` / `stopped` ones struck through, done/total
  on the pill. Add `editable: true` and the user can check / uncheck a step (click its circle),
  reword it (double-click) and add steps (box at the bottom) on the card. Each change arrives as
  `{ cardId, item: { op: 'toggle' | 'edit' | 'add', id?, text? } }`; the card does not change
  until the module updates it.
- Cards belong to the running backend: they disappear when it stops, crashes, or the module is
  disabled / uninstalled. They survive a reload of the Vice window.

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

### On the phone

A module with `"mobile"` in its manifest is listed under **Modules** in Vice's phone app, and
opens there full screen. Modules without it are never shown on the phone, so existing modules stay
PC-only until their author adds the flag.

- The page is the same `ui.entry`, loaded from the PC through the Remote Access connection. Make it
  work at phone width (about 360–430 px): e.g. a `@media (max-width: 640px)` layout.
- `window.vice` works as on the PC (`invoke`, `send`, `on`, theme variables, `openExternal`) and
  `window.vice.remote` is `true`; the document also gets `data-vice-remote="1"` and the class
  `vice-mobile`. Hide things that only make sense at the PC (folder pickers, "open in Explorer",
  opening terminals) when `window.vice.remote` is set: they would run on the PC, out of sight.
- For the backend a phone viewer is one more open tab: `vice.ui.isOpen()` is true, `vice.ui.send()`
  reaches it, and `event.sender.send()` answers just that phone. Its URL ends in `?remote=1`.
- `ui.preload` does **not** run on the phone: use `window.vice` there.
- The page runs sandboxed with an opaque origin: it can't read the phone app's cookies or call
  Vice's Remote Access API, `localStorage` only lasts until the page is reloaded, and `fetch` to
  your own files is cross-origin (allowed). Values sent to and from the backend go over JSON
  (no `Date`, `Map`, `undefined` in arrays, ...).
- **Read-only devices** (Remote Access in Read-Only mode) may only call what `mobile.readOnly`
  lists: `"channel"` allows a whole channel, `"channel:method"` one method of a dispatcher channel
  (`invoke('api', 'status', ...)` matches `"api:status"`). Everything else is refused with
  "Remote Access is in Read-Only mode". A module with no `readOnly` entries is shown as needing full
  control on read-only devices.
- Disabling, uninstalling or reloading the module on the PC closes or reloads it on the phone.

```json
"mobile": { "readOnly": ["api:list", "api:get"] }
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
   `npm_config_runtime=electron` and Vice's Electron version, so **native modules are
   downloaded for Electron's ABI**. Vice ships its own npm and runs it (and your install scripts)
   on its own Node.js, so users need neither Node.js nor build tools: depend on packages with
   prebuilt binaries, since nothing is compiled from source. Commit your `package-lock.json`. Remove `electron` itself and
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
installs, Vice downloads the repository at that commit (a GitHub tarball over HTTPS, so users
don't need Git; links in the archive are skipped), **re-validates the manifest from the
downloaded files** (its `id` must match the listed one), resolves its `requires` / `uses`, shows a
review with the name, author, version, repository, permissions and dependencies, installs the
required modules, npm dependencies and starts the module.

**Updates:** push to the branch. Vice compares the installed commit with the branch's latest commit
(read from GitHub's git endpoint, like `git ls-remote`) and offers
an update; updating reinstalls at the latest commit and keeps the enabled state. New permissions
require confirmation again. Bump `version` so users see what changed.

**Private repositories** can be installed with *Add from Git URL*: that needs
[Git for Windows](https://git-scm.com) and uses your git credentials. Repositories on other hosts
than GitHub also go through Git. Neither can appear in the registry.

## 7. Where things live

| What | Where |
| --- | --- |
| Installed (git) modules | `%APPDATA%\Vice Terminal\modules\<id>\` |
| Module state (enabled, source, commit, local folders) | `%APPDATA%\Vice Terminal\modules\state.json` |
| Module data (`app.getPath('userData')`, `vice.storage`) | `%APPDATA%\Vice Terminal\module-data\<id>\` |
| Local ("Load unpacked") modules | Your own folder, used live (never copied or deleted) |

Uninstalling a git module deletes its folder, its data folder and its browser storage. Removing a
local module only forgets it (your folder is kept) and deletes its data.
