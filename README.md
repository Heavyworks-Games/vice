# Vice Terminal

Windows desktop terminal for running Claude Code (`claude`), Antigravity (`agy`), and OpenAI Codex (`codex`) together in one window.

Spawns the real native CLI binaries inside Windows ConPTY (`node-pty` + `@xterm/xterm`) — zero proxy, zero extra token usage.

## Features

- **Ghostty / Warp-inspired minimal workspace** — calm single-column sidebar (`Chats`, `Active`, `Trash`, inline folder switcher), streamlined `36px` titlebar with Vice app menu, tabbed Settings, and **23 full-UI & terminal themes** (Modern Minimal, Rich Dark, Clean Light) with live switching
- **Native ConPTY terminals** for `claude`, `agy`, `codex`, and PowerShell — with native Claude shortcuts (`Ctrl+O`, `Ctrl+T`, `Ctrl+B`) passed straight through
- **Drag-and-drop docking & Saved Workspace Presets** — drag any tab or pane header onto any edge to arrange 2, 3, 4+ resizable splits with instant snap on close, or save and relaunch multi-pane workspace presets via `Ctrl+K`
- **On-demand Git Diff Review Tab** — click any branch badge or run via `Ctrl+K` to open a color-coded diff viewer with stage, unstage, commit, push, and 1-click **Review with Claude / AGY / Codex** (zero IDE sidebar clutter)
- **Live Context Usage & 5-Hour Limit Tracker (0 extra LLM tokens)** — reads local `.jsonl` & account config to show real context usage in the pane header and per-account 5-hour rolling quota + reset countdown in the bottom status bar
- **1-Click Agent Handoff** — transfer a session's clean recent transcript into a split pane running AGY, Codex, or another Claude account with zero extra API calls
- **Quick File Open (`Ctrl+Shift+P`) & In-App Preview Tabs** — open any project file or hover terminal paths to preview images (zoom/pan), video, audio, PDF, Markdown, and code (`:line` highlight) side-by-side inside dockable tabs
- **Unified History, Pin, Aliases, Full-Text Search & 14-Day Trash** — browse `Any` or per-folder Claude + AGY + Codex chats, pin important chats to top, assign searchable custom aliases, search inside past transcripts, resume any Claude chat under a different account, and move unwanted chats to **Trash** (14-day retention with 1-click Restore or Permanent Disk Delete)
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
