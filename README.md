# Vice Terminal

Windows desktop terminal for running Claude Code (`claude`) and Antigravity (`agy`) together in one window.

Spawns the real native CLI binaries inside Windows ConPTY (`node-pty` + `@xterm/xterm`) — zero proxy, zero extra token usage.

## Features

- **Native ConPTY terminals** for `claude`, `agy`, and PowerShell — with native Claude shortcuts (`Ctrl+O`, `Ctrl+T`, `Ctrl+B`) passed straight through
- **Drag-and-drop docking** — drag any tab or pane header (including the active main pane) onto any edge to arrange 2, 3, 4+ resizable splits, with instant snap on close
- **In-app file preview tabs** — hover any local file path in terminal output for 1-click **Tab**, **Open**, **Reveal in Explorer**, or **Copy**; preview images (zoom/pan/transparency grid), video, audio, PDF, Markdown, and code (`:line` highlighting) side-by-side in dockable tabs, or drop files onto the tab bar (`Ctrl+Shift+O`)
- **Clipboard screenshot paste (`Ctrl+V`)** — pasting a screenshot saves it to `%TEMP%\vice-screenshots` and inserts `[Image: <path>]` directly so Claude and AGY can inspect it immediately
- **Remote Access & Mobile PWA** — optional 100% self-hosted local HTTP/WS bridge with Cloudflare Tunnel (1-click Quick Tunnel, permanent custom Cloudflare Domain, or Wi-Fi/Tailscale), QR code pairing, 256-bit token auth, read-only mode, connected device kick/revoke, and a mobile PWA with both **Chat / Reader** view (Markdown, diff cards, inline image previews, approval bar) and raw **Terminal** view
- **Unified history (`Any` & per-folder)** — reads local `~/.claude/projects` and `~/.gemini/antigravity-cli` history across all folders or a selected workspace, with 1-click resume, split, and `--fork-session`
- **Claude multi-account profiles & cross-account resume** — per-terminal `CLAUDE_CONFIG_DIR` isolation, optional config junction sharing (`skills`, `hooks`, `agents`, `CLAUDE.md`), and resuming any past Claude chat directly under a different Claude account
- **23 full-UI & terminal themes** — Modern Minimal, Rich Dark, and Clean Light presets with instant live switching from the titlebar palette, Settings, or `Ctrl+K`
- **Background sessions & System Tray** — closing a tab hides it cleanly to Sidebar → **Active** while keeping agents running; closing the window minimizes to the Windows System Tray; `vice` supports multiple independent windows
- **Built-in utilities** — Quick Prompts (`Prompts` button & `Ctrl+K`), Broadcast multi-prompt bar (`Ctrl+Shift+B`), live Git branch/dirty status, `Ctrl+Scroll` font zoom, smooth cursor, and 1-click in-app **Check Update** from GitHub

## Install (Windows)

Requirements: Windows 10/11, Node.js 20+, Git.

```powershell
irm https://raw.githubusercontent.com/OxygenButBeta/vice/main/install.ps1 | iex
```

This builds and installs `Vice.exe` to `%LOCALAPPDATA%\Programs\Vice`, creates **Vice Terminal** Start Menu & Desktop shortcuts, and registers the `vice` command in your user `PATH`.

After install:
- Search **Vice Terminal** in the Windows Start Menu
- Run `vice` or `vice .` from any terminal
- Update anytime via the top-right **Check Update → Update Now** button inside the app

## Local Development

```powershell
npm install
npm start
```

Build a standalone Windows NSIS installer (`release/Vice Setup 0.1.0.exe`):

```powershell
npm run dist
```

## Uninstall

Remove **Vice Terminal** from Windows **Apps & Features**, or run:

```powershell
& "$env:LOCALAPPDATA\Programs\Vice\uninstall.ps1"
```

User data in `~/.vice` and `~/.claude` is left untouched.
