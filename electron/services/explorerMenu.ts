import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { app, BrowserWindow, nativeImage } from 'electron';
import { systemExe, writeFileAtomicSync } from './fsUtil';

/**
 * Windows Explorer right-click integration:
 *   folder / folder background / drive  ->  Vice ▸  Open Vice here | Claude | Codex | AGY | Shell
 *
 * Registered per-user under HKCU\Software\Classes (no admin rights). Each item launches
 *   "<Vice.exe>" --open-tool=<tool> "<folder>\."
 * which either starts Vice or (single-instance lock) hands the request to the running/tray
 * instance. On Windows 11 the classic cascading menu lives under "Show more options"
 * (Shift+F10 / Shift+right-click); the modern menu only accepts packaged IExplorerCommand handlers.
 */

export type ExplorerLaunchTool = 'here' | 'claude' | 'codex' | 'agy' | 'shell';

const ROOTS = [
  'HKEY_CURRENT_USER\\Software\\Classes\\Directory\\shell\\Vice',
  'HKEY_CURRENT_USER\\Software\\Classes\\Directory\\Background\\shell\\Vice',
  'HKEY_CURRENT_USER\\Software\\Classes\\Drive\\shell\\Vice',
];

const ITEMS: Array<{ key: string; tool: ExplorerLaunchTool; label: string; color?: string }> = [
  { key: 'a_here', tool: 'here', label: 'Open Vice here' },
  { key: 'b_claude', tool: 'claude', label: 'Claude', color: '#d99b66' },
  { key: 'c_codex', tool: 'codex', label: 'Codex', color: '#2ec49c' },
  { key: 'd_agy', tool: 'agy', label: 'AGY', color: '#7aa2f7' },
  { key: 'e_shell', tool: 'shell', label: 'Shell', color: '#5eb886' },
];

// Same glyphs as src/components/ToolIcons.tsx (white on a solid tool-colored badge).
const GLYPHS: Record<Exclude<ExplorerLaunchTool, 'here'>, string> = {
  claude:
    '<path d="M12 2.2L13.75 8.65L19.4 5.15L15.65 10.6L21.9 12.2L15.55 13.75L19.15 19.3L13.6 15.65L12 21.8L10.4 15.65L4.85 19.3L8.45 13.75L2.1 12.2L8.35 10.6L4.6 5.15L10.25 8.65L12 2.2Z" fill="#fff"/>',
  agy:
    '<path fill-rule="evenodd" clip-rule="evenodd" d="M10.2 3.2H13.8L20.6 21H16.5L15.05 17H8.95L7.5 21H3.4L10.2 3.2ZM10.2 13.6H13.8L12 8.5L10.2 13.6Z" fill="#fff"/><circle cx="19.6" cy="4.4" r="2.1" fill="#fff"/>',
  codex:
    '<defs><mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="white"/><path d="M10 8.4L6.9 12L10 15.6M14 8.4L17.1 12L14 15.6" stroke="black" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" fill="none"/></mask></defs><path d="M10.6 2.55C11.47 2.05 12.53 2.05 13.4 2.55L19.6 6.13C20.47 6.63 21 7.55 21 8.55V15.45C21 16.45 20.47 17.37 19.6 17.87L13.4 21.45C12.53 21.95 11.47 21.95 10.6 21.45L4.4 17.87C3.53 17.37 3 16.45 3 15.45V8.55C3 7.55 3.53 6.63 4.4 6.13L10.6 2.55Z" fill="#fff" mask="url(#m)"/>',
  shell:
    '<path d="M4.5 6.5L10.5 12L4.5 17.5" stroke="#fff" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" fill="none"/><path d="M12.5 18H19.5" stroke="#fff" stroke-width="2.8" stroke-linecap="round"/>',
};

function regExe(): string {
  return systemExe('reg.exe');
}

function runReg(args: string[]): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    execFile(
      regExe(),
      args,
      { windowsHide: true, cwd: os.homedir(), timeout: 15000 },
      (err, stdout) => {
        const code = err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0;
        resolve({ code, stdout: String(stdout || '') });
      }
    );
  });
}

/** Command prefix that starts this Vice build (packaged exe, or electron.exe + app path in dev). */
function launcherPrefix(): string {
  const exe = process.execPath;
  if (app.isPackaged) return `"${exe}"`;
  return `"${exe}" "${app.getAppPath()}"`;
}

function regString(v: string): string {
  return `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function stateFile(): string {
  return path.join(app.getPath('userData'), 'explorer-menu.json');
}

function iconDir(): string {
  return path.join(app.getPath('userData'), 'explorer-icons');
}

/** Wrap PNG buffers (Vista+ ICO supports embedded PNG) into one .ico file. */
function buildIco(pngs: Array<{ size: number; data: Buffer }>): Buffer {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  const entries: Buffer[] = [];
  let offset = 6 + 16 * pngs.length;
  for (const p of pngs) {
    const e = Buffer.alloc(16);
    e.writeUInt8(p.size >= 256 ? 0 : p.size, 0);
    e.writeUInt8(p.size >= 256 ? 0 : p.size, 1);
    e.writeUInt8(0, 2);
    e.writeUInt8(0, 3);
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(p.data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += p.data.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)]);
}

function badgeHtml(color: string, glyph: string): string {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">` +
    // Same look as the in-app .sb-tool-tile: solid tool color, light top sheen, darker edge
    `<defs><linearGradient id="sheen" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" stop-color="#ffffff" stop-opacity="0.16"/>` +
    `<stop offset="1" stop-color="#000000" stop-opacity="0.18"/></linearGradient></defs>` +
    `<rect x="2" y="2" width="60" height="60" rx="15" fill="${color}"/>` +
    `<rect x="2" y="2" width="60" height="60" rx="15" fill="url(#sheen)"/>` +
    `<rect x="2.5" y="2.5" width="59" height="59" rx="14.5" fill="none" stroke="rgba(0,0,0,0.28)"/>` +
    `<g transform="translate(12.2 12.2) scale(1.65)">${glyph}</g></svg>`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:transparent;overflow:hidden}</style></head><body>${svg}</body></html>`;
}

/** Render the tool badges to .ico files once (cached by content hash). */
async function ensureIcons(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const dir = iconDir();
  fs.mkdirSync(dir, { recursive: true });
  const todo = ITEMS.filter((i) => i.tool !== 'here' && i.color);
  const missing = todo.filter((i) => {
    const file = path.join(dir, `${i.tool}.ico`);
    out[i.tool] = file;
    return !fs.existsSync(file);
  });
  if (missing.length === 0) return out;

  const win = new BrowserWindow({
    width: 64,
    height: 64,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, javascript: false },
  });
  try {
    for (const item of missing) {
      const glyph = GLYPHS[item.tool as Exclude<ExplorerLaunchTool, 'here'>];
      await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(badgeHtml(item.color!, glyph))}`);
      await new Promise((r) => setTimeout(r, 120));
      const img = await win.webContents.capturePage({ x: 0, y: 0, width: 64, height: 64 });
      if (img.isEmpty()) continue;
      const base = img.getSize().width === 64 ? img : img.resize({ width: 64, height: 64, quality: 'best' });
      const pngs = [16, 20, 24, 32, 48, 64].map((size) => ({
        size,
        data: (size === 64 ? base : base.resize({ width: size, height: size, quality: 'best' })).toPNG(),
      }));
      fs.writeFileSync(out[item.tool], buildIco(pngs));
    }
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
  return out;
}

function buildRegFile(icons: Record<string, string>): string {
  const prefix = launcherPrefix();
  const exeIcon = `${process.execPath},0`;
  const lines: string[] = ['Windows Registry Editor Version 5.00', ''];
  for (const root of ROOTS) {
    lines.push(`[${root}]`);
    lines.push(`"MUIVerb"="Vice"`);
    lines.push(`"Icon"=${regString(exeIcon)}`);
    lines.push(`"SubCommands"=""`);
    lines.push('');
    for (const item of ITEMS) {
      const key = `${root}\\shell\\${item.key}`;
      lines.push(`[${key}]`);
      lines.push(`"MUIVerb"=${regString(item.label)}`);
      const icon = item.tool === 'here' ? exeIcon : icons[item.tool] && fs.existsSync(icons[item.tool]) ? icons[item.tool] : exeIcon;
      lines.push(`"Icon"=${regString(icon)}`);
      if (item.tool === 'here') lines.push('"CommandFlags"=dword:00000040'); // separator after
      lines.push('');
      lines.push(`[${key}\\command]`);
      // "%V\." keeps drive roots (C:\) from escaping the closing quote; main normalizes the path.
      lines.push(`@=${regString(`${prefix} --open-tool=${item.tool} "%V\\."`)}`);
      lines.push('');
    }
  }
  return lines.join('\r\n');
}

async function removeKeys(): Promise<void> {
  for (const root of ROOTS) {
    await runReg(['delete', root, '/f']);
  }
}

async function keysPresent(): Promise<boolean> {
  const r = await runReg(['query', ROOTS[0], '/v', 'MUIVerb']);
  return r.code === 0;
}

// ---------------------------------------------------------------- Windows 11 packaged menu
// scripts/install-dev.ps1 (scripts/win11-explorer-menu.ps1) builds + signs a sparse MSIX whose IExplorerCommand
// DLL puts "Vice" into the Windows 11 menu. When it is present the classic verbs are removed
// (otherwise "Show more options" would list Vice twice); the toggle registers/unregisters it
// without admin rights once its certificate is trusted.

const WIN11_PACKAGE = 'ViceTerminal.ExplorerMenu';

function powershellExe(): string {
  return systemExe('WindowsPowerShell\\v1.0\\powershell.exe');
}

function runPowerShell(command: string): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    execFile(
      powershellExe(),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
      { windowsHide: true, cwd: os.homedir(), timeout: 60000 },
      (err, stdout) => {
        const code = err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0;
        resolve({ code, stdout: String(stdout || '') });
      }
    );
  });
}

function psQuote(v: string): string {
  return `'${v.replace(/'/g, "''")}'`;
}

/**
 * <InstallRoot> and its packaged-menu MSIX, which only a source install builds (it needs Rust and
 * the Windows SDK): <InstallRoot>\Vice.exe (installer layout) or <InstallRoot>\app\Vice.exe (before 0.2).
 */
function win11PackageInfo(): { root: string; msix: string } | null {
  if (!app.isPackaged) return null;
  const exeDir = path.dirname(process.execPath);
  const roots = [exeDir];
  if (path.basename(exeDir).toLowerCase() === 'app') roots.push(path.dirname(exeDir));
  for (const root of roots) {
    const msix = path.join(root, 'shell', 'ViceExplorerMenu.msix');
    if (fs.existsSync(msix)) return { root, msix };
  }
  return null;
}

async function win11PackageRegistered(): Promise<boolean> {
  const r = await runPowerShell(`@(Get-AppxPackage -Name ${psQuote(WIN11_PACKAGE)}).Count`);
  return r.code === 0 && Number(r.stdout.trim()) > 0;
}

async function registerWin11Package(info: { root: string; msix: string }): Promise<boolean> {
  const r = await runPowerShell(
    `Add-AppxPackage -Path ${psQuote(info.msix)} -ExternalLocation ${psQuote(info.root)}`
  );
  return r.code === 0 && (await win11PackageRegistered());
}

async function unregisterWin11Package(): Promise<void> {
  await runPowerShell(
    `Get-AppxPackage -Name ${psQuote(WIN11_PACKAGE)} | Remove-AppxPackage -ErrorAction SilentlyContinue`
  );
}

let syncing: Promise<void> | null = null;

/** Make the registry match the setting. Cheap no-op when already in sync. */
export function syncExplorerContextMenu(enabled: boolean): Promise<void> {
  if (process.platform !== 'win32') return Promise.resolve();
  const run = async () => {
    let state: { hash?: string; win11?: boolean } = {};
    try {
      state = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    } catch {
      state = {};
    }
    const win11 = win11PackageInfo();
    if (state.win11 && !win11) {
      // The package's DLL lived in the install folder and an update replaced that folder: drop the
      // dangling package once (the classic verbs below take over). No PowerShell on normal starts.
      await unregisterWin11Package();
      state = { hash: state.hash };
      writeFileAtomicSync(stateFile(), JSON.stringify(state));
    }
    if (!enabled) {
      if (state.hash || (await keysPresent())) {
        await removeKeys();
        writeFileAtomicSync(stateFile(), JSON.stringify({}));
      }
      if (win11 && (await win11PackageRegistered())) await unregisterWin11Package();
      return;
    }
    // Icons are used by both the classic verbs and the Windows 11 DLL (it reads them from userData)
    const icons = await ensureIcons().catch(() => ({} as Record<string, string>));
    if (win11) {
      const registered = (await win11PackageRegistered()) || (await registerWin11Package(win11));
      if (registered) {
        if (state.hash || (await keysPresent())) await removeKeys();
        if (state.hash || !state.win11) writeFileAtomicSync(stateFile(), JSON.stringify({ win11: true }));
        return;
      }
      // Package could not be registered (e.g. certificate not trusted): fall back to classic verbs
    }
    const content = buildRegFile(icons);
    const hash = crypto.createHash('sha256').update(content).digest('hex');
    if (state.hash === hash && (await keysPresent())) return;
    const tmp = path.join(os.tmpdir(), `vice-explorer-menu-${process.pid}.reg`);
    // .reg files are UTF-16LE with BOM so non-ASCII install paths survive
    fs.writeFileSync(tmp, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(content, 'utf16le')]));
    try {
      await removeKeys(); // drop stale items from older versions
      const r = await runReg(['import', tmp]);
      if (r.code === 0) writeFileAtomicSync(stateFile(), JSON.stringify({ hash }));
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  };
  const chained = (syncing || Promise.resolve()).then(run, run).catch(() => {});
  syncing = chained;
  return chained;
}

const TOOL_RE = /^--open-tool=(here|claude|codex|agy|shell)$/i;

export function extractOpenTool(argv: string[]): ExplorerLaunchTool | null {
  for (const arg of argv) {
    const m = typeof arg === 'string' ? TOOL_RE.exec(arg.trim()) : null;
    if (m) return m[1].toLowerCase() as ExplorerLaunchTool;
  }
  return null;
}
