/** Keyboard differences between macOS and the rest, for the machine the keyboard is on. */
export const IS_MAC_CLIENT =
  typeof navigator !== 'undefined' && /^(Mac|iPhone|iPad)/.test(navigator.platform || '');

interface KeyLike {
  ctrlKey: boolean;
  metaKey: boolean;
}

/** Cmd on macOS, Ctrl elsewhere. On a Mac, Ctrl+letter belongs to the program in the terminal. */
export function primaryKey(e: KeyLike, mac = IS_MAC_CLIENT): boolean {
  return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey;
}

/** Like primaryKey, but the Windows / Super key counts too outside macOS. */
export function modKey(e: KeyLike, mac = IS_MAC_CLIENT): boolean {
  return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey || e.metaKey;
}

/** A shortcut label as this keyboard shows it. Ctrl+Tab stays: Cmd+Tab is the macOS app switcher. */
export function hk(label: string, mac = IS_MAC_CLIENT): string {
  if (!mac) return label;
  return label.replace(/\bCtrl\b(?!\+(?:Shift\+)?Tab)/g, 'Cmd').replace(/\bAlt\b/g, 'Option');
}
