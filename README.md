# Vice

Windows desktop terminal for running Claude Code (`claude`) and Antigravity (`agy`) together in one window.

Spawns the real native CLI binaries inside Windows ConPTY (`node-pty` + `@xterm/xterm`) — zero proxy, zero extra token usage.

## Features

- **Native ConPTY terminals** for `claude`, `agy`, and PowerShell
- **Drag-and-drop docking** — drag any tab or pane header onto the left, right, top, bottom, or center of another pane to arrange 2, 3, 4+ splits with resizable dividers
- **Background sessions & System Tray** — hiding a panel or closing the window sends Vice to the Windows System Tray while keeping agents alive; terminate sessions from the **Active** sidebar tab or quit fully from the Tray menu
- **Multi-instance support** — run `vice` anytime to open additional independent windows
- **1-click local file & URL links** — click URLs or hover any Windows file path in terminal output (even with spaces) for 1-click **Open**, **Reveal in Explorer**, or **Copy**
- **Unified folder history** — reads local `~/.claude/projects` and `~/.gemini/antigravity-cli` history per folder with 1-click resume, split, and Claude `--fork-session`
- **Claude multi-account profiles** — per-terminal `CLAUDE_CONFIG_DIR` isolation with optional config junction sharing (`skills`, `hooks`, `agents`, `CLAUDE.md`)
- **Daily utilities** — Broadcast multi-prompt bar (`Ctrl+Shift+B`), live Git branch/dirty status, `Ctrl+Scroll` font zoom, 1-click links, smooth cursor, 6 dark themes (Rider Dark default), and file drag-and-drop path pasting

## Install (Windows)

Requirements: Windows 10/11, Node.js 20+, Git.

```powershell
irm https://raw.githubusercontent.com/OxygenButBeta/vice/main/install.ps1 | iex
```

This builds and installs `Vice.exe` to `%LOCALAPPDATA%\Programs\Vice`, creates Start Menu & Desktop shortcuts, and registers the `vice` command in your user `PATH`.

After install:
- Search **Vice** in the Windows Start Menu
- Run `vice` or `vice .` from any terminal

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

Remove **Vice** from Windows **Apps & Features**, or run:

```powershell
& "$env:LOCALAPPDATA\Programs\Vice\uninstall.ps1"
```

User data in `~/.vice` and `~/.claude` is left untouched.
