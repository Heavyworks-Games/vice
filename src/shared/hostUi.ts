/** Names of OS things, for the computer Vice runs on (not the phone or browser showing it). */
export function hostPlatform(): string {
  return typeof window !== 'undefined' && window.termdesk ? window.termdesk.platform : '';
}

export function isWindowsHost(): boolean {
  return hostPlatform() === 'win32';
}

export function fileManagerName(platform = hostPlatform()): string {
  return platform === 'win32' ? 'Explorer' : platform === 'darwin' ? 'Finder' : 'File Manager';
}

export function shellLabel(platform = hostPlatform()): string {
  return platform === 'win32' ? 'PowerShell' : 'Shell';
}
