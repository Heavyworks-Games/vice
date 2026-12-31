import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Requirement, ToolInstallInfo } from '../../src/shared/types';
import { findProgram, getPathDirs, IS_WINDOWS, psQuote, resetPathCache, WINDOWS_POWERSHELL } from './platform';

/**
 * Programs Vice or its modules use that are not agent CLIs: Node.js, Git, .NET, Python. As with the
 * CLIs, Vice installs one only after the user agreed, in a visible tab, with fixed commands:
 * winget on Windows, the distribution's package manager on Linux, the vendor's download otherwise.
 */
interface RequirementSource {
  label: string;
  vendor: string;
  /** Why Vice asks for it. */
  why: string;
  docs: string;
  winget: string;
}

const SOURCES: Record<Requirement, RequirementSource> = {
  node: {
    label: 'Node.js',
    vendor: 'the Node.js project',
    why: 'Agents use it for many tools and MCP servers, and Vice Agent runs on it.',
    docs: 'https://nodejs.org/en/download',
    winget: 'OpenJS.NodeJS.LTS',
  },
  git: {
    label: 'Git',
    vendor: 'the Git project',
    why: 'The Git tab, several modules and the agents use it to track changes to your code.',
    docs: 'https://git-scm.com/downloads',
    winget: 'Git.Git',
  },
  dotnet: {
    label: '.NET 10 SDK',
    vendor: 'Microsoft',
    why: 'The Roslyn C# module reads C# code with it.',
    docs: 'https://dotnet.microsoft.com/download/dotnet/10.0',
    winget: 'Microsoft.DotNet.SDK.10',
  },
  python: {
    label: 'Python 3',
    vendor: 'the Python project',
    why: 'Artboard uses it to cut out and trace images.',
    docs: 'https://www.python.org/downloads/',
    winget: 'Python.Python.3.13',
  },
};

export function isRequirement(v: unknown): v is Requirement {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(SOURCES, v);
}

function run(file: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 8000, windowsHide: true, encoding: 'utf8', cwd: os.homedir() }, (err, stdout) =>
      resolve({ ok: !err, out: String(stdout || '') })
    );
  });
}

/** The highest SDK major version in `dotnet --list-sdks` output (0 = none). */
export function newestSdk(listSdks: string): number {
  return Math.max(0, ...listSdks.split(/\r?\n/).map((l) => parseInt(l, 10) || 0));
}

async function isInstalled(req: Requirement): Promise<boolean> {
  const names = { node: ['node'], git: ['git'], dotnet: ['dotnet'], python: IS_WINDOWS ? ['python', 'py'] : ['python3', 'python'] }[req];
  for (const name of names) {
    const file = findProgram(IS_WINDOWS ? `${name}.exe` : name);
    if (!file) continue;
    // macOS ships stand-ins in /usr/bin that only offer to install the developer tools
    if (process.platform === 'darwin' && path.dirname(file) === '/usr/bin' && (req === 'git' || req === 'python')) {
      if (!(await run('/usr/bin/xcode-select', ['-p'])).ok) continue;
    }
    if (req === 'dotnet' && newestSdk((await run(file, ['--list-sdks'])).out) < 10) continue;
    return true;
  }
  return false;
}

/** winget.exe is an "app execution alias": it can be started and listed, but not stat'ed. */
function findWinget(): string | undefined {
  if (!IS_WINDOWS) return undefined;
  const file = path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    'Microsoft',
    'WindowsApps',
    'winget.exe'
  );
  try {
    fs.lstatSync(file);
    return file;
  } catch {
    return undefined;
  }
}

// ------------------------------------------------------------------------------ install scripts

const DOWNLOAD = `fetch() { # url file
  if command -v curl >/dev/null 2>&1; then curl -fsSL "$1" -o "$2"
  elif command -v wget >/dev/null 2>&1; then wget -qO "$2" "$1"
  else echo 'curl or wget is needed to download it.' >&2; exit 1; fi
}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT`;

/** Node.js for this user only: distributions often carry an old version, and this needs no password. */
const NODE_SCRIPT = `${DOWNLOAD}
case $(uname -s) in Darwin) os=darwin ;; *) os=linux ;; esac
case $(uname -m) in
  x86_64 | amd64) arch=x64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) echo "Node.js has no download for $(uname -m)." >&2; exit 1 ;;
esac
base=https://nodejs.org/dist/latest-v24.x
echo "Downloading Node.js from $base"
fetch "$base/SHASUMS256.txt" "$tmp/sums"
line=$(grep -E "node-v[0-9.]+-$os-$arch\\.tar\\.gz$" "$tmp/sums" | head -n 1)
want=\${line%% *}
name=\${line##* }
[ -n "$name" ] || { echo 'No download found.' >&2; exit 1; }
fetch "$base/$name" "$tmp/$name"
if command -v sha256sum >/dev/null 2>&1; then got=$(sha256sum "$tmp/$name"); else got=$(shasum -a 256 "$tmp/$name"); fi
[ "\${got%% *}" = "$want" ] || { echo 'The download is damaged (checksum mismatch).' >&2; exit 1; }
dest=$HOME/.local/share/vice-node
rm -rf "$dest"
mkdir -p "$dest" "$HOME/.local/bin"
tar -xzf "$tmp/$name" -C "$dest" --strip-components=1
for p in node npm npx; do ln -sf "$dest/bin/$p" "$HOME/.local/bin/$p"; done
echo "Installed $("$dest/bin/node" --version) in $dest"`;

const DOTNET_SCRIPT = `${DOWNLOAD}
command -v bash >/dev/null 2>&1 || { echo "Microsoft's installer needs bash." >&2; exit 1; }
echo 'Installing the .NET 10 SDK from https://dot.net/v1/dotnet-install.sh'
fetch https://dot.net/v1/dotnet-install.sh "$tmp/dotnet-install.sh"
bash "$tmp/dotnet-install.sh" --channel 10.0 --install-dir "$HOME/.dotnet" --no-path
mkdir -p "$HOME/.local/bin"
ln -sf "$HOME/.dotnet/dotnet" "$HOME/.local/bin/dotnet"
"$HOME/.dotnet/dotnet" --list-sdks`;

const XCODE_SCRIPT = `echo "macOS asks whether to install Apple's command line developer tools (Git and Python 3)."
echo 'Confirm in the window that opens. This tab continues when they are installed; close it to cancel.'
xcode-select --install || true
until xcode-select -p >/dev/null 2>&1; do sleep 3; done`;

/** Installs a package with whatever package manager the distribution has. */
function linuxPackageScript(pkg: 'git' | 'python'): string {
  const names =
    pkg === 'git'
      ? { deb: 'git', rpm: 'git', arch: 'git', suse: 'git', void: 'git', alpine: 'git', gentoo: 'dev-vcs/git', solus: 'git' }
      : {
          deb: 'python3 python3-pip python3-venv', rpm: 'python3 python3-pip', arch: 'python python-pip', suse: 'python3 python3-pip',
          void: 'python3 python3-pip', alpine: 'python3 py3-pip', gentoo: 'dev-lang/python', solus: 'python3',
        };
  return `root() {
  if [ "$(id -u)" = 0 ]; then "$@"
  elif command -v sudo >/dev/null 2>&1; then echo "sudo $*"; sudo "$@"
  elif command -v doas >/dev/null 2>&1; then echo "doas $*"; doas "$@"
  else echo "Run this as root: $*" >&2; exit 1; fi
}
has() { command -v "$1" >/dev/null 2>&1; }
if has apt-get; then root apt-get update; root apt-get install -y ${names.deb}
elif has dnf; then root dnf install -y ${names.rpm}
elif has yum; then root yum install -y ${names.rpm}
elif has pacman; then root pacman -S --needed --noconfirm ${names.arch}
elif has zypper; then root zypper --non-interactive install ${names.suse}
elif has xbps-install; then root xbps-install -Sy ${names.void}
elif has apk; then root apk add ${names.alpine}
elif has emerge; then root emerge --ask=n ${names.gentoo}
elif has eopkg; then root eopkg install -y ${names.solus}
else echo 'Vice does not know the package manager of this distribution: install it yourself.' >&2; exit 1; fi`;
}

/**
 * How to install `req` here: the program to run and what to show the user first. null = only the
 * vendor's page helps (Windows without winget, Python on a Mac without the developer tools...).
 */
export function requirementInstall(
  req: Requirement,
  platform: NodeJS.Platform,
  winget?: string
): { file: string; args: string[]; source: string } | null {
  const src = SOURCES[req];
  if (platform === 'win32') {
    if (!winget) return null;
    const args = ['install', '--id', src.winget, '-e', '--source', 'winget', '--accept-source-agreements', '--accept-package-agreements'];
    const line = `& ${psQuote(winget)} ${args.join(' ')}; exit $LASTEXITCODE`;
    return {
      file: WINDOWS_POWERSHELL,
      args: ['-NoLogo', '-NoProfile', '-Command', line],
      source: `winget install --id ${src.winget}`,
    };
  }
  const sh = (script: string, source: string) => ({ file: '/bin/sh', args: ['-c', `set -e\n${script}`], source });
  if (req === 'node') return sh(NODE_SCRIPT, 'https://nodejs.org/dist/latest-v24.x');
  if (req === 'dotnet') return sh(DOTNET_SCRIPT, 'https://dot.net/v1/dotnet-install.sh');
  if (platform === 'darwin') return sh(XCODE_SCRIPT, 'xcode-select --install');
  return sh(linuxPackageScript(req), "Your distribution's package manager (asks for your password)");
}

/** A fresh look for one program and how it would be installed. */
export async function requirementInfo(req: Requirement): Promise<ToolInstallInfo> {
  resetPathCache();
  const src = SOURCES[req];
  const found = await isInstalled(req);
  const how = requirementInstall(req, process.platform, findWinget());
  if (found && IS_WINDOWS) {
    // Installed while Vice runs: terminals and modules started from here on should find it too
    process.env.PATH = getPathDirs().join(path.delimiter);
  }
  return {
    tool: req,
    found,
    label: src.label,
    vendor: src.vendor,
    why: src.why,
    url: how?.source ?? src.docs,
    docs: src.docs,
    manual: !how,
  };
}

export function requirementSpawn(req: Requirement): { file: string; args: string[] } {
  const how = requirementInstall(req, process.platform, findWinget());
  if (!how) throw new Error(`Install ${SOURCES[req].label} from ${SOURCES[req].docs}.`);
  return { file: how.file, args: how.args };
}
