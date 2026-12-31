import { app } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Desktop integration that differs per OS: start at login, and what "open" would run. */

// Files the OS would *run* rather than open as a document.
const PROGRAM_EXTENSIONS = new Set([
  '.exe', '.com', '.bat', '.cmd', '.lnk', '.hta', '.msi', '.msp', '.scr', '.url', '.pif',
  '.ps1', '.psm1', '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh', '.reg', '.cpl', '.msc',
  '.jar', '.appref-ms', '.settingcontent-ms', '.application', '.gadget', '.inf', '.scf',
  // macOS / Linux
  '.app', '.command', '.tool', '.workflow', '.scpt', '.pkg', '.mpkg', '.dmg', '.terminal',
  '.sh', '.desktop', '.appimage', '.run', '.deb', '.rpm',
]);

/** Would opening this file (or macOS app folder) start a program? */
export function opensAsProgram(file: string): boolean {
  const ext = path.extname(file).toLowerCase();
  const st = fs.statSync(file);
  if (st.isDirectory()) return process.platform === 'darwin' && (ext === '.app' || ext === '.workflow');
  if (PROGRAM_EXTENSIONS.has(ext)) return true;
  if (process.platform !== 'win32') return !ext && (st.mode & 0o111) !== 0;
  const pathExt = (process.env.PATHEXT || '').split(';').map((x) => x.trim().toLowerCase());
  return Boolean(ext) && pathExt.includes(ext);
}

/** Contents of the Linux autostart entry. */
export function autostartEntry(executable: string, minimized: boolean): string {
  // Exec quoting of the Desktop Entry spec, inside double quotes; % starts a field code
  const exec = executable.replace(/[\\"`$]/g, '\\$&').replace(/\\/g, '\\\\').replace(/%/g, '%%');
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Vice',
    `Exec="${exec}"${minimized ? ' --minimized' : ''}`,
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n');
}

/** Packaged app only. */
export function setStartAtLogin(enabled: boolean, minimized: boolean): void {
  if (process.platform !== 'linux') {
    app.setLoginItemSettings({
      openAtLogin: enabled,
      ...(process.platform === 'win32' ? { path: process.execPath, args: minimized ? ['--minimized'] : [] } : {}),
    });
    return;
  }
  const dir = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'autostart');
  const file = path.join(dir, 'vice.desktop');
  if (!enabled) {
    fs.rmSync(file, { force: true });
    return;
  }
  fs.mkdirSync(dir, { recursive: true });
  // An AppImage runs from a temporary mount: start the file itself
  fs.writeFileSync(file, autostartEntry(process.env.APPIMAGE || process.execPath, minimized), 'utf8');
}
