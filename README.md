# Vice

**A Windows desktop terminal for AI coding agents.** Run Claude Code (`claude`), OpenAI Codex
(`codex`), Antigravity (`agy`) and PowerShell side by side, with per-pane tabs, your full chat
history, git review, phone remote access, and installable modules — all local, with zero extra
tokens.

Vice spawns the real CLI binaries inside Windows ConPTY (`node-pty` + `xterm.js`). There is no
proxy between you and the agent, and nothing is sent anywhere except what the CLIs themselves send.

## Features

### Terminals and agents
- **Native terminals** for `claude`, `codex`, `agy` and your shell. The CLIs' own shortcuts
  (`Ctrl+O`, `Ctrl+T`, `Ctrl+B`, …) pass straight through.
- **Multiple Claude accounts:** each profile has its own config folder. Resume any chat under
  another account, and see per-account 5-hour / weekly usage in the status bar.
- **Status-aware tabs:** every tab shows its tool and whether it is working, idle or **waiting for
  you**. `Alt+W` jumps to the next session that needs input.
- **1-click handoff:** send a session's recent transcript to Claude, Codex or AGY in a new pane.

### Workspace
- **Per-pane tab groups (VS Code-style):** every pane has its own tab strip. Drag a tab onto
  another strip to move it, onto an edge to split, onto the centre to join. Terminals keep their
  scrollback when you switch, zoom or move them.
- **Workspaces:** top-level tabs, each with its own split layout, e.g. *Game* (a terminal with the
  Board beside it) and *Web* (two terminals). Switching swaps the whole layout; everything in the
  others keeps running. Right-click a tab → *Move to New Workspace* (or drop it on a workspace),
  `Ctrl+PageUp` / `Ctrl+PageDown` to switch.
- **Start page:** tool cards, recent projects, recent chats and a shortcut cheat-sheet.
- **Workspace restore and presets:** reopen your last panes and tabs, or save multi-pane layouts.
- **Previews in tabs:** images (zoom/pan), video, audio, PDF, Markdown and code with `:line`
  highlighting. Click a path printed in the terminal to open it.
- **Git review tab:** colour-coded diffs with stage, unstage, discard (with confirmation), commit,
  push, and "Review with Claude / Codex / AGY".

### History
- **One history for all agents:** Claude, Codex and AGY chats grouped by Today / Yesterday /
  This week, with pins, custom names, full-text search and a 14-day Trash.
- **Moved projects:** folders that no longer exist are marked, and Vice offers to switch to the
  folder's new location.

### Modules
- **Install apps into Vice as tabs.** A module is a public GitHub repo with a `vice-module.json`.
  It can ship a UI (shown as a tab), a Node.js backend (its own process), and an optional
  title-bar button.
- **Existing Electron apps run almost unchanged:** `require('electron')` maps to a compatibility
  layer (`ipcMain`, dialogs, notifications, `safeStorage`, …).
- **Module Library** (🧩 in the title bar): browse, install, update, enable/disable, or load a
  local folder while developing.
  - **Trusted** modules come from [`modules/registry.json`](modules/registry.json).
  - **Community** modules are found automatically through the GitHub topic `vice-module`.
- Examples: [SteamPipe Uploader](https://github.com/TaskStudios/vice-steampipe-uploader) (upload builds
  to Steam), which requires [Steam Core](https://github.com/TaskStudios/vice-steam-core), and
  [Agent Tools](https://github.com/Heavyworks-Games/vice-agent-tools), which gives Claude Code, Codex and
  AGY tools from Vice and its modules.
- See the [module guide](docs/modules.md) to build or publish one.

### Windows integration
- **Explorer right-click menu:** right-click a folder → **Vice ▸** Open here / Claude / Codex /
  AGY / Shell. It shows in the Windows 11 menu (see Install) and brings the running tray instance
  to the front.
- **Interface scale for 4K:** Auto picks a larger UI on high-resolution screens; you can also set
  it from 90% to 150%. Terminal font size is set separately.
- **Tray, quake hotkey and autostart:** `Alt+Space` summons or hides Vice from anywhere; it can
  start with Windows minimized to the tray.
- **Notifications and webhooks:** desktop alerts, sounds, and Discord / Slack / Telegram / custom
  webhooks when an agent needs approval or finishes.

### Phone remote access
- Use Vice from your phone. Four ways in:
  - **Tailscale HTTPS (recommended):** Vice publishes itself with `tailscale serve` at
    `https://<your-pc>.<tailnet>.ts.net`. It is reachable only from devices signed in to your
    tailnet, with a real TLS certificate, no domain and no open ports. The URL never changes,
    so a paired phone (or its home-screen app) reconnects on its own after restarts.
  - **Cloudflare Quick Tunnel:** no account needed; the URL changes every time it starts.
  - **Cloudflare domain (named tunnel):** a permanent URL on your own Cloudflare domain.
  - **Wi-Fi / LAN:** plain HTTP on your local network, for trusted networks only.
- What you can do from the phone:
  - Mobile chat reader and raw terminal.
  - Photo upload straight into the prompt as `[Image: <path>]`.
- **Self-healing connection:** if `cloudflared` exits or Tailscale drops while Remote Access is
  on, Vice keeps your terminals and the local bridge running and restores the tunnel with
  backoff (and right after the PC wakes from sleep). The phone detects dead connections after
  sleep or a Wi-Fi/cellular switch and reconnects within seconds, replaying the terminal output
  it missed.
- Pairing uses **one-time QR codes** (5-minute expiry). Each phone gets its own session that you
  can revoke. A pairing lapses after 30 days without use.
- Read-only mode is available. Phones can only open files inside your project folders.

**Tailscale setup:** install [Tailscale](https://tailscale.com/download) on the PC and the phone
and sign in to both with the same account. Then choose *Tailscale HTTPS* in Remote Access and
press Start. The first time, Tailscale may ask you to enable HTTPS certificates for your tailnet;
Vice shows an *Approve in browser* button for that. If something else already uses HTTPS port 443
in `tailscale serve`, Vice leaves it alone and asks you to pick another port. Vice refuses to run
on a port where Tailscale Funnel (public internet) is on.

### Looks
- **31 themes** (modern, dark and light) for both the UI and the terminal, switched live.
- Terminal font picker and size.

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+K` | Command palette |
| `Ctrl+Shift+T` | New tab |
| `Ctrl+Shift+P` | Find file |
| `Ctrl+Tab` / `Ctrl+1…9` | Next tab / jump to tab in the focused pane |
| `Ctrl+PageUp` / `Ctrl+PageDown` | Previous / next workspace |
| `Alt+W` | Next session waiting for input |
| `Ctrl+Shift+Z` | Maximize pane |
| `Ctrl+Shift+B` | Broadcast a prompt to several sessions |
| `Ctrl+\` | Toggle sidebar |
| `Ctrl` `+` / `−` | Terminal font size |
| `Alt+Space` | Show / hide Vice (global, configurable) |

## Install (Windows 10/11)

Requirements: **Node.js 20+** and **Git**.

```powershell
irm https://raw.githubusercontent.com/Heavyworks-Games/vice/main/install.ps1 | iex
```

The installer:
- builds `Vice.exe` into `%LOCALAPPDATA%\Programs\Vice`;
- adds **Vice Terminal** to the Start Menu and Desktop;
- registers the `vice` command (`vice`, `vice .`, `vice <folder>`).

**Windows 11 right-click menu (optional).** Vice appears in the new Windows 11 context menu only
when [Rust](https://rustup.rs) and the Windows SDK are installed (`winget install
Microsoft.WindowsSDK.10.0.26100`).
- The installer then builds a small signed shell extension. The first time, Windows asks once for
  permission (UAC) to trust its local certificate.
- Without these, Vice still appears under *Show more options* (Shift + right-click).

**Updating:** use the **Update** button in the title bar. Vice installs the exact commit it
checked and asks before closing running sessions. Modules update from the Module Library.

## Development

```powershell
npm install
npm start          # build + run
npm run typecheck  # TypeScript
npm run build      # electron + renderer bundles
npm run dist       # NSIS installer in release/
```

Module development: Module Library → **Load local folder** (live), or **New module…** to scaffold
one. See [docs/modules.md](docs/modules.md) and [`sdk/vice-module.d.ts`](sdk/vice-module.d.ts).

## Privacy and security

- Everything runs locally. Chats, usage numbers and history are read from the CLIs' own files on
  disk; Vice adds no telemetry.
- Webhook URLs and remote-access tokens are encrypted with Windows DPAPI (`safeStorage`).
- Remote Access listens on `127.0.0.1` only, except in Wi-Fi/LAN mode. Tailscale and Cloudflare
  reach it through their own local client; Vice runs no relay servers.
- The UI runs sandboxed with a strict Content Security Policy.
- Modules run with your Windows user's permissions. Install only modules from people you trust;
  community modules are marked "not reviewed".

## License

Vice is **source-available, not open source**. Copyright (c) 2026 HeavyWorks Games. You may read
the code and build, install and use Vice for yourself or inside your organization, but you may not
redistribute it, publish forks or copies, sell it, or reuse its code in other products. See
[LICENSE](LICENSE) for the full terms.

The module SDK ([`sdk/`](sdk)), the example modules ([`examples/modules/`](examples/modules)) and
the module guide ([docs/modules.md](docs/modules.md)) are MIT-licensed, so anyone can build, share
and sell Vice modules under any license they like.

## Uninstall

Remove **Vice Terminal** from *Apps & Features*, or run:

```powershell
& "$env:LOCALAPPDATA\Programs\Vice\uninstall.ps1"
```

This also removes the Explorer menu entries. Settings and installed modules in
`%APPDATA%\Vice Terminal`, Claude profiles in `~/.vice` and your `~/.claude` data are left
untouched.
