# Developing Vice

## Setup

Needs **Node.js 20+** on Windows 10/11, macOS or Linux. On Windows and macOS nothing is compiled:
`node-pty` ships prebuilt binaries that work in Electron as they are (N-API). On Linux `npm install`
compiles it, which needs `python3`, `make` and `g++`.

```powershell
npm install
npm start            # build electron + renderer, then run
npm run dev          # Vite dev server + Electron (renderer hot reload)
npm run typecheck    # TypeScript
npm test             # unit tests
npm run test:smoke   # starts the built app with a throwaway profile (Node 22+)
```

`Start-Vice.cmd` starts the last build from this folder.

## Operating systems

- `electron/services/platform.ts` holds what differs per OS: finding programs, PATH, the shell.
  Ask it (or `pathKey` in `fsUtil.ts` to compare paths) instead of testing `process.platform`.
- `electron/services/cliInstaller.ts` has the vendors' install commands for missing CLIs.
- `src/shared/keys.ts` maps shortcuts (Cmd on a Mac).
- [`build.yml`](../.github/workflows/build.yml) tests all three systems, builds the macOS and Linux
  downloads, and starts the Linux archive on Debian, Ubuntu, Fedora, Rocky, Arch, openSUSE and Void.
- The Linux build runs in Debian 11 so `node-pty` needs no newer glibc than 2.28.

`npm run dist:mac` and `npm run dist:linux` build those downloads locally, each on its own OS.

## Installing your build (Windows)

```powershell
npm run install:dev    # = .\scripts\install-dev.ps1 [-SkipWin11Menu] [-NoLaunch]
```

This builds the NSIS installer (`npm run dist` → `release\Vice-Setup-<version>.exe`), closes a
running Vice and installs it silently to `%LOCALAPPDATA%\Programs\Vice`: the same layout,
shortcuts and `vice` command as a release. It is the way to try a change in the real app between
releases.

## Project layout

| Path | What |
| --- | --- |
| `electron/` | Main process: terminals (`ptyManager`), history, git, remote bridge, modules, updater. |
| `electron/services/modules/` | Module host: install (GitHub tarballs, bundled npm), registry, runtimes, the Electron compatibility layer. |
| `src/` | Renderer (React): the window, panes and tabs, sidebar, history, settings. |
| `src/remote/` | The phone app served by the remote bridge. |
| `sdk/`, `examples/modules/`, `docs/modules.md` | Module SDK, examples and guide (MIT). |
| `modules/registry.json` | Trusted modules shown in the Module Library. |
| `build/` | Installer hooks (`installer.nsh`, `setup-hooks.ps1`) and the `vice` command shims. |
| `native/explorer-command/` | Windows 11 Explorer menu handler (Rust), optional. |
| `scripts/` | Build helpers, `install-dev.ps1`, `release.mjs`, the Explorer menu packager. |

## Releases

Installed copies update from GitHub Releases, which
[`.github/workflows/release.yml`](../.github/workflows/release.yml) builds on a GitHub Windows
runner. To cut one, from a clean, up-to-date `main`:

```powershell
npm run release -- patch     # or minor, major, or an exact version like 0.3.0
```

That bumps `package.json`, commits `Release vX.Y.Z`, tags `vX.Y.Z` and pushes both. The workflow
then checks that the tag matches `package.json`, runs `npm ci`, the typecheck and `npm run dist`,
and publishes:

- `Vice-Setup-X.Y.Z.exe`: the installer (per user, no admin rights);
- `Vice-X.Y.Z-x64.zip`: the portable build;
- `Vice-X.Y.Z-mac-*.dmg` / `.zip` and `Vice-X.Y.Z-linux-*` (`install.sh` uses the `.zip` and `.tar.gz`);
- `SHA256SUMS.txt`.

The release notes list the commits since the previous tag. **Actions → Release → Run workflow**
builds without publishing (the files are attached to the run), which is useful to test the CI
build.

The in-app updater (`electron/services/updater.ts`) reads `releases/latest`, downloads the
installer, checks its SHA-256 against GitHub's asset digest (or `SHA256SUMS.txt`) and runs it with
`/S --updated` from a small updater window once Vice has quit, then starts Vice through
`explorer.exe`. `install.ps1` does the same for new installs. Neither passes `--force-run`: the
installer would start Vice through an NSIS plugin that crashes (0xC0000005) when it runs elevated. Portable and development copies open the release page instead.

The installer is not code-signed yet, so browsers and SmartScreen warn about it. Signing (for
example with Azure Trusted Signing) only needs `CSC_LINK` / `CSC_KEY_PASSWORD` or a `sign` hook in
the electron-builder config and the matching secrets in the workflow.

## Windows 11 Explorer menu (optional)

Windows 11 shows only packaged extensions in its new right-click menu. Release builds use the
classic menu (*Show more options*). A source install can add the packaged one: `install:dev`
runs `scripts\win11-explorer-menu.ps1`, which builds `native\explorer-command` and signs a sparse
MSIX with a per-user certificate. It needs [Rust](https://rustup.rs) and the Windows SDK
(`winget install Microsoft.WindowsSDK.10.0.26100`), and Windows asks once (UAC) to trust the
local certificate. Installing a release over it removes the package again; Vice then falls back to
the classic menu.

## Screenshots

Arrange Vice the way the picture should look, then run `npm run screenshot -- <name>`: it saves
the Vice window (even when covered) as `docs/images/<name>.png`, 1920 px wide. The repository is
public, so check every capture for private chats, paths and account details before committing it.

## Modules

Module Library → **Load local folder** runs a module from its folder with live reload; **New
module…** scaffolds one. See [modules.md](modules.md) and
[`sdk/vice-module.d.ts`](../sdk/vice-module.d.ts).
