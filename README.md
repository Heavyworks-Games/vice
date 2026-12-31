# Vice

**A terminal built for AI coding agents, for Windows, macOS and Linux.** Run Claude Code, OpenAI Codex, Antigravity and
your shell side by side, see at a glance which session needs you, keep every chat in one history,
reach it all from your phone, and add tools like boards, notes and a git client as modules that
your agents can use too.

Vice runs the real `claude`, `codex` and `agy` CLIs in a real terminal. There is no proxy and no
extra token use: nothing leaves your computer except what the CLIs themselves send.

![Vice with a Claude Code chat and a Codex review side by side in one workspace](docs/images/vice.png)

**[Download](https://github.com/Heavyworks-Games/vice/releases/latest)** ·
[Install](#install) · [Features](#features) · [Modules](#modules) · [Shortcuts](#keyboard-shortcuts) ·
[Phone access](docs/remote-access.md) · [Build a module](docs/modules.md)

## Install

### Windows

Windows 10 or 11 (64-bit). Download **Vice-Setup-x.y.z.exe** from the
[latest release](https://github.com/Heavyworks-Games/vice/releases/latest) and run it, or paste
this into PowerShell:

```powershell
irm https://raw.githubusercontent.com/Heavyworks-Games/vice/main/install.ps1 | iex
```

That's all: Vice ships ready to run, so you don't need Node.js, Git, Python or build tools. It
installs for your user only (no admin rights) and adds **Vice Terminal** to the Start menu and
desktop, plus a `vice` command (`vice`, `vice .`, `vice <folder>`).

- **"Windows protected your PC"?** The installer isn't code-signed yet. Choose
  **More info → Run anyway**. The PowerShell command doesn't show this prompt.
- **Updates:** an **Update** button appears in the title bar when a new release is out. Vice
  downloads it, checks its SHA-256 and restarts (it asks first, because running terminals close).
- **Portable:** `Vice-x.y.z-x64.zip` on the release page runs from any folder.

### macOS and Linux

```sh
curl -fsSL https://raw.githubusercontent.com/Heavyworks-Games/vice/main/install.sh | sh
```

Run it again to update; add `-s -- --uninstall` after `sh` to remove Vice.

- **macOS:** Apple Silicon and Intel. Vice is not signed with an Apple certificate yet: if you
  download the `.dmg` in a browser instead, allow it once under
  **System Settings → Privacy & Security → Open Anyway**.
- **Linux:** made for every distribution with glibc 2.28 or newer (2018), on x64 and ARM64: Debian,
  Ubuntu, Mint, Fedora, RHEL / Rocky, Arch, Manjaro, openSUSE, Void, Gentoo, … The release page also
  has an AppImage and `.deb`, `.rpm` and `.pacman` packages.
  - **Alpine** and other musl distributions: Electron does not support musl, so run Vice in a glibc
    container such as [Distrobox](https://distrobox.it).
  - **NixOS:** set `programs.nix-ld.enable = true`, or use the AppImage with `appimage-run`.
  - Vice keeps tokens in your key ring (GNOME Keyring, KWallet). Without one they are not protected
    by a password.

### The agents

Click an agent in Vice: if its CLI is missing, Vice asks whether to download it with the vendor's own
installer and then starts your session. CLIs you already have
([Claude Code](https://docs.anthropic.com/en/docs/claude-code), [Codex](https://github.com/openai/codex),
Antigravity) are found on your PATH.

Vice asks the same way about other programs it needs: at the first start for Node.js and Git, and when
a module needs one (the .NET SDK for Roslyn C#, Python for Artboard). **Settings → CLI Diagnostics → Other
programs** checks them again.

Optional extras:
- [Git](https://git-scm.com) for the Git review tab.
- Node.js 22.5+ lets Vice read Antigravity and Codex chat titles from their databases.

## Features

### Terminals and agents
- **Real terminals** for `claude`, `codex`, `agy` and your shell. The CLIs' own shortcuts
  (`Ctrl+O`, `Ctrl+T`, `Ctrl+B`, …) pass straight through.
- **Status on every tab:** working, idle or **waiting for you**. `Alt+W` jumps to the next
  session that needs input; desktop notifications, sounds and Discord / Slack / Telegram webhooks
  tell you when an agent asks for approval or finishes.
- **Several Claude accounts:** each profile has its own config folder, with 5-hour and weekly
  usage in the status bar. Resume any chat under another account.
- **Context at a glance:** the status bar shows how much of the model's context a chat has used.
- **Handoff:** send a session's recent transcript to Claude, Codex or Antigravity in a new pane.
  `Ctrl+Shift+B` broadcasts one prompt to several sessions.
- **Quick prompts:** saved prompts in the status bar. Each one either types itself into the chat
  or sends right away.

  ![The quick prompts menu above a Claude Code chat](docs/images/quick-prompts.png)

### Workspace
- **Split panes with their own tabs** (like VS Code): drag a tab onto another strip, an edge or
  the centre. Terminals keep their scrollback and position when you switch, zoom or move them.
- **Workspaces:** top-level tabs, each with its own layout, e.g. *Game* (a chat with the Board
  beside it) and *Web* (two terminals). Everything keeps running in the background.
- **Previews in tabs:** images, video, audio, PDF, Markdown and code. Click a path printed in the
  terminal to open it; files an agent shows you open beside that agent.
- **Git review tab:** colour-coded diffs, stage / unstage / discard, commit, push, and
  "Review with Claude / Codex / Antigravity".
- **Start page and restore:** recent projects and chats, saved layouts, and your last session
  reopened as you left it.

### One history for every agent
- Claude, Codex and Antigravity chats in one list with the agents' own titles, grouped by day,
  with pins, renames, full-text search and a 14-day Trash.
- Chats show up while they're still open, and folders that moved are found again.

### Phone access
Use Vice from your phone: a chat view built for small screens, the raw terminal, photo upload
straight into the prompt, and notifications when an agent needs you. Connect through
**Tailscale** (recommended), a Cloudflare tunnel or your Wi-Fi, and pair with a one-time QR code.
See [docs/remote-access.md](docs/remote-access.md).

### Desktop integration
- **Explorer right-click menu (Windows):** right-click a folder → **Vice ▸** Open here / Claude / Codex /
  Antigravity / Shell (under *Show more options* on Windows 11).
- **Quake hotkey, tray and autostart:** `Alt+Space` shows or hides Vice from anywhere.
- **Sharp on 4K:** Auto picks a larger interface on high-resolution screens (90–150%).
- **31 themes** for the interface and the terminal, plus a Theme Maker for your own.

## Modules

Modules add apps to Vice as tabs. They live in the module rail at the left edge and can open
beside a chat. Many also give your agents tools: with **Agent Tools** installed, Claude Code,
Codex and Antigravity can add cards to your board, save notes, plan with a checklist or start a
build.

![The Module Library with the 14 trusted modules](docs/images/modules.png)

Open the **Module Library** in the sidebar to install, update or remove them. These are reviewed
by the Vice maintainers (*Trusted*):

| Module | What it does |
| --- | --- |
| [Agent Tools](https://github.com/Heavyworks-Games/vice-agent-tools) | Gives Claude Code, Codex and Antigravity tools from Vice and its modules (MCP). |
| [Board](https://github.com/Heavyworks-Games/vice-board) | Boards of cards for designs, bugs and tasks that you and your agents work on together. Plain JSON Canvas files in your project. |
| [Crew](https://github.com/Heavyworks-Games/vice-crew) | Claude hands work to Codex and Gemini as background helpers, each in its own git worktree, shown as a live graph. |
| [Autopilot](https://github.com/Heavyworks-Games/vice-autopilot) | Runs a long job as a chain of fresh agents, one per task, each checked and committed, instead of one ever-growing chat. Start it from a chat with /autopilot. |
| [Roslyn C#](https://github.com/Heavyworks-Games/vice-roslyn) | C# language service for your agents, from the compiler (Roslyn): find, references, callers, fences around a topic, change impact with the tests to run, diagnostics, safe rename. Unity-aware. Needs the .NET 10 SDK. |
| [Agent Memory Graph](https://github.com/Heavyworks-Games/vice-agent-memory) | Long-term memory of a code base for agents, as a graph of small notes tied to the code, flagged stale when that code changes. Stored in your project. |
| [Tasks](https://github.com/Heavyworks-Games/vice-tasks) | Your agent's plan as a live checklist you can edit while it works. |
| [Notes](https://github.com/Heavyworks-Games/vice-notes) | Markdown notes next to your terminals, which agents can search and add to. |
| [Git](https://github.com/Heavyworks-Games/vice-git) | A visual git client: stage lines, branch graph, merge, stash, resolve conflicts, undo. |
| [Sync](https://github.com/Heavyworks-Games/vice-sync-module) | Sign in with GitHub to share boards and edit them live with your team. |
| [Unity](https://github.com/Heavyworks-Games/vice-unity) | Background Unity builds, build reports, test runs and size checks. |
| [Unity Hub](https://github.com/Heavyworks-Games/vice-unity-hub) | Open projects with the right editor, create projects, install editors. |
| [Unity Logs](https://github.com/Heavyworks-Games/vice-unity-logs) | Editor and Player logs grouped like the Console, with clickable stacks. |
| [Build Pipeline](https://github.com/Heavyworks-Games/vice-build-pipeline) | Version, build, test, patch notes, Steam upload and a Discord post as one run. |
| [Crash Inbox](https://github.com/Heavyworks-Games/vice-crash-inbox) | Every crash of your Unity games in one triage inbox, grouped by signature. |
| [Steam Core](https://github.com/TaskStudios/vice-steam-core) | Shared Steam connection: login, Web API keys, wishlists, sales, reviews. |
| [SteamPipe Uploader](https://github.com/TaskStudios/vice-steampipe-uploader) | Upload builds to Steam and keep a version history (needs Steam Core). |

**Community** modules appear automatically: any public GitHub repo with a `vice-module.json` and
the topic `vice-module` shows up in the library, marked "not reviewed".

**Build your own:** a module is a folder with a manifest, an optional UI (shown as a tab) and an
optional Node.js backend. Existing Electron apps run almost unchanged. Start with **New module…**
in the library and read the [module guide](docs/modules.md).

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+K` | Command palette |
| `Ctrl+Shift+T` | New tab |
| `Ctrl+Shift+P` | Find file |
| `Ctrl+Tab` / `Ctrl+1…9` | Next tab / jump to a tab in the focused pane |
| `Ctrl+PageUp` / `Ctrl+PageDown` | Previous / next workspace |
| `Alt+W` | Next session waiting for input |
| `Ctrl+Shift+Z` | Maximize pane |
| `Ctrl+Shift+B` | Broadcast a prompt to several sessions |
| `Ctrl+\` | Toggle sidebar |
| `Ctrl` `+` / `−` | Terminal font size |
| `Alt+Space` | Show / hide Vice (global, configurable) |

On a Mac, use `Cmd` instead of `Ctrl` for Vice's own shortcuts; `Ctrl` goes to the terminal.

## Privacy and security

- Everything runs locally. Chats, usage numbers and history are read from the CLIs' own files;
  Vice has no telemetry and runs no servers of its own.
- Webhook URLs and remote-access tokens are encrypted by the system (Windows DPAPI, macOS Keychain, or
  your Linux key ring).
- Remote access listens on `127.0.0.1` only (except in Wi-Fi mode); phones pair with one-time
  codes and can be revoked one by one. Details in [docs/remote-access.md](docs/remote-access.md).
- The interface runs sandboxed with a strict Content Security Policy.
- Updates are downloaded from this repository's releases and checked against their SHA-256
  before they run.
- Modules run with your user's permissions. Install modules only from people you trust.

## Uninstall

**Windows: Settings → Apps → Installed apps → Vice → Uninstall.** This removes the app, the `vice`
command and the Explorer menu. Your settings and modules (`%APPDATA%\Vice Terminal`), Claude
profiles (`~/.vice`) and the agents' own data (`~/.claude`, …) stay.

## Development

```powershell
npm install
npm start               # build and run
npm run install:dev     # build the installer from this checkout and install it
```

Needs Node.js 20+ (`install:dev` is for Windows). See [docs/development.md](docs/development.md) for the project layout,
cutting a release and the optional Windows 11 Explorer menu.

## License

Vice is **source-available, not open source**. Copyright (c) 2026 HeavyWorks Games. You may read
the code and build, install and use Vice for yourself or inside your organization, but you may not
redistribute it, publish forks or copies, sell it, or reuse its code in other products. See
[LICENSE](LICENSE) for the full terms.

The module SDK ([`sdk/`](sdk)), the example modules ([`examples/modules/`](examples/modules)) and
the module guide ([docs/modules.md](docs/modules.md)) are MIT-licensed, so anyone can build, share
and sell Vice modules under any license they like.
