# Vice Terminal

Windows desktop terminal for running Claude Code (`claude`) and Antigravity (`agy`) together in one window.

Spawns the real native CLI binaries inside Windows ConPTY (`node-pty` + `@xterm/xterm`) — zero proxy, zero extra token usage.

## Features

- **Minimalist architectural workspace** — 44px Activity Rail + quiet flat-row Inspector (`History`, `Folders`, `Files`, `Git`, `Active`, `Presets`), tabbed Settings, and **23 full-UI & terminal themes** (Modern Minimal, Rich Dark, Clean Light) with live switching
- **Native ConPTY terminals** for `claude`, `agy`, and PowerShell — with native Claude shortcuts (`Ctrl+O`, `Ctrl+T`, `Ctrl+B`) passed straight through
- **Drag-and-drop docking & Saved Workspace Presets** — drag any tab or pane header onto any edge to arrange 2, 3, 4+ resizable splits with instant snap on close, or save and relaunch multi-pane workspace presets in 1 click
- **Git Diff Review Tab & Worktree Manager** — dockable diff viewer with stage, unstage, discard, commit, push, and 1-click **Review with Claude / AGY**; create isolated sibling Git worktrees and spawn agents directly in parallel branches
- **Live Context Usage Meter & Daily Usage Summary (0 extra tokens)** — reads local Claude `.jsonl` logs to show per-session context window percentage right in the pane header and today's per-account token breakdown in the bottom status bar
- **1-Click Agent Handoff** — transfer a session's clean recent transcript into a split pane running AGY or another Claude account with zero extra API calls
- **Project File Tree & Quick File Open (`Ctrl+Shift+P`)** — browse workspace files in the sidebar, click to open inside dockable **Preview Tabs** (images with zoom/pan, video, audio, PDF, Markdown, code with `:line` highlight), or drag/paste paths straight into terminals
- **Unified History & Full-Text Search** — browse `Any` or per-folder Claude + AGY chats, toggle deep full-text search across past `.jsonl` transcripts, fork sessions, and resume any Claude chat under a different Claude account profile
- **Clipboard Screenshot Paste (`Ctrl+V`) & Mobile Photo Upload** — paste screenshots on PC or upload photos from your phone to `%TEMP%\vice-screenshots` and insert `[Image: <path>]` directly for Claude/AGY
- **Remote Access & Mobile PWA** — self-hosted local HTTP/WS bridge with Cloudflare Tunnel (Quick Tunnel, permanent Named Tunnel, or LAN/Tailscale), QR pairing, 256-bit auth, read-only mode, device management, and Mobile Chat Reader + raw Terminal views
- **Global Quake Hotkey (`Alt+Space`), Windows Autostart & Webhooks** — summon or hide Vice from anywhere on Windows, optionally launch minimized to System Tray at sign-in, play subtle audio chimes, and send Discord / Telegram / Slack / custom webhook alerts when agents need approval or finish

## Install (Windows)

Requirements: Windows 10/11, Node.js 20+, Git.

```powershell
irm https://raw.githubusercontent.com/OxygenButBeta/vice/main/install.ps1 | iex
```

This builds and installs `Vice.exe` to `%LOCALAPPDATA%\Programs\Vice`, creates **Vice Terminal** Start Menu & Desktop shortcuts, and registers the `vice` command in your user `PATH`.

After install:
- Search **Vice Terminal** in the Windows Start Menu
- Press `Alt+Space` anytime to summon or hide Vice Terminal (configurable in Settings)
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
