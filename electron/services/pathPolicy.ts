import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathKey } from './fsUtil';

/**
 * Shared filesystem access policy for everything that hands file contents or file
 * metadata to a less-trusted consumer (remote bridge clients, renderer IPC, vice-file://).
 *
 * A path is allowed only when:
 *  - it is an absolute, local (non-UNC, non `\\?\` / `\\.\`) path,
 *  - it resolves inside one of the allowed roots (active session cwds, pinned folders,
 *    folders the user explicitly picked this run, the screenshot/upload temp dir, ...),
 *  - it is not a known secret file (Vice settings, Claude credentials, ssh keys, ...).
 *
 * Roots come from "providers" registered at startup (main.ts) so the policy never holds
 * stale copies of session/pinned state.
 */

export type RootProvider = () => Array<string | undefined | null>;

const SECRET_BASENAMES = new Set(
  [
    '.credentials.json',
    'credentials.json',
    '.claude.json',
    'vice-settings.json',
    'termdesk-settings.json',
    'window-bounds.json',
    '.npmrc',
    '.netrc',
    '_netrc',
    '.git-credentials',
    'id_rsa',
    'id_ed25519',
    'id_ecdsa',
    'id_dsa',
    'auth.json', // codex
  ].map((s) => s.toLowerCase())
);

const SECRET_DIR_SEGMENTS = new Set(['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker']);

function norm(p: string): string {
  return pathKey(path.resolve(p).replace(/[\\/]+$/, ''));
}

export function isUncOrDevicePath(p: string): boolean {
  const s = String(p || '');
  return s.startsWith('\\\\') || s.startsWith('//') || /^\\\\[?.]\\/.test(s);
}

export function isInsideRoot(target: string, root: string): boolean {
  const rel = path.relative(norm(root), norm(target));
  if (rel === '') return true;
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** Strict "child of root" check (root itself is NOT accepted). */
export function isStrictChildOf(target: string, root: string): boolean {
  const rel = path.relative(norm(root), norm(target));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function isSecretPath(p: string): boolean {
  const resolved = path.resolve(p);
  const base = path.basename(resolved).toLowerCase();
  if (SECRET_BASENAMES.has(base)) return true;
  if (/^id_[a-z0-9]+(\.pub)?$/i.test(base) && !base.endsWith('.pub')) return true;
  const segments = resolved.toLowerCase().split(/[\\/]+/);
  return segments.some((seg) => SECRET_DIR_SEGMENTS.has(seg));
}

/**
 * A picture Claude Code made or sent from its own scratch folder (%TEMP%\claude, /tmp/claude-<uid>): the phone chat
 * may show it. Images only (png/jpg/gif/webp), never other files of that folder.
 */
export function resolveClaudeScratchImage(raw: string | undefined | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('\0') || isUncOrDevicePath(trimmed) || !path.isAbsolute(trimmed)) return null;
  if (!/\.(png|jpe?g|gif|webp)$/i.test(trimmed)) return null;
  try {
    const real = fs.realpathSync.native(path.resolve(trimmed));
    if (isUncOrDevicePath(real) || isSecretPath(real)) return null;
    if (!/\.(png|jpe?g|gif|webp)$/i.test(real)) return null;
    const uid = typeof process.getuid === 'function' ? process.getuid() : null;
    const roots = [path.join(os.tmpdir(), 'claude')];
    // Only this user's folder: /tmp is shared, others could plant files in it
    if (uid !== null) roots.push(path.join(os.tmpdir(), `claude-${uid}`), `/tmp/claude-${uid}`);
    const inside = roots.some((root) => {
      try {
        const st = fs.statSync(root);
        if (uid !== null && st.uid !== uid) return false;
        return isStrictChildOf(real, fs.realpathSync.native(root));
      } catch {
        return false;
      }
    });
    return inside && fs.statSync(real).isFile() ? real : null;
  } catch {
    return null;
  }
}

export function getScreenshotDir(): string {
  return path.join(os.tmpdir(), 'vice-screenshots');
}

export class PathPolicy {
  private providers: RootProvider[] = [];
  private extraRoots = new Set<string>();
  private extraSecretFiles = new Set<string>();

  addProvider(provider: RootProvider): void {
    this.providers.push(provider);
  }

  /** Register a folder the user explicitly chose (folder picker, CLI arg, drag-drop...). */
  addRoot(p: string | undefined | null): void {
    if (!p || typeof p !== 'string') return;
    if (!path.isAbsolute(p) || isUncOrDevicePath(p)) return;
    this.extraRoots.add(path.resolve(p));
  }

  /** Mark an absolute file path as never-servable (e.g. the settings file location). */
  addSecretFile(p: string): void {
    if (p) this.extraSecretFiles.add(norm(p));
  }

  getRoots(): string[] {
    const out = new Map<string, string>();
    const push = (p: string | undefined | null) => {
      if (!p || typeof p !== 'string') return;
      if (!path.isAbsolute(p) || isUncOrDevicePath(p)) return;
      const resolved = path.resolve(p);
      // Never treat a drive root or the bare home directory as an allowed root.
      if (path.dirname(resolved) === resolved) return;
      if (norm(resolved) === norm(os.homedir())) return;
      out.set(norm(resolved), resolved);
    };
    push(getScreenshotDir());
    for (const r of this.extraRoots) push(r);
    for (const provider of this.providers) {
      try {
        for (const r of provider()) push(r || undefined);
      } catch {
        /* provider failures must never open access */
      }
    }
    return Array.from(out.values());
  }

  /**
   * Returns the resolved absolute path if access is allowed, otherwise null.
   * Symlinks/junctions are resolved with realpath when the target exists so a link inside
   * a root cannot point outside it.
   */
  resolveAllowed(raw: string | undefined | null): string | null {
    if (!raw || typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.includes('\0')) return null;
    if (isUncOrDevicePath(trimmed) || !path.isAbsolute(trimmed)) return null;
    let resolved = path.resolve(trimmed);
    if (isUncOrDevicePath(resolved)) return null;
    try {
      if (fs.existsSync(resolved)) {
        const real = fs.realpathSync.native(resolved);
        if (isUncOrDevicePath(real)) return null;
        resolved = real;
      }
    } catch {
      return null;
    }
    if (isSecretPath(resolved)) return null;
    if (this.extraSecretFiles.has(norm(resolved))) return null;
    const roots = this.getRoots();
    if (!roots.some((root) => isInsideRoot(resolved, root))) return null;
    return resolved;
  }

  /**
   * Local-desktop variant used by the trusted renderer (file preview, file tree, git panel,
   * vice-file://). The renderer can already spawn shells, so root-scoping it buys nothing and
   * breaks clicking arbitrary paths printed in the terminal. It still rejects UNC/device paths
   * (NTLM hash leaks), symlinks that escape to UNC, and known secret files.
   * Remote (phone) access must keep using resolveAllowed().
   */
  resolveLocal(raw: string | undefined | null): string | null {
    if (!raw || typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.includes('\0')) return null;
    if (isUncOrDevicePath(trimmed) || !path.isAbsolute(trimmed)) return null;
    let resolved = path.resolve(trimmed);
    if (isUncOrDevicePath(resolved)) return null;
    try {
      if (fs.existsSync(resolved)) {
        const real = fs.realpathSync.native(resolved);
        if (isUncOrDevicePath(real)) return null;
        resolved = real;
      }
    } catch {
      return null;
    }
    if (isSecretPath(resolved)) return null;
    if (this.extraSecretFiles.has(norm(resolved))) return null;
    return resolved;
  }

  isAllowed(raw: string | undefined | null): boolean {
    return this.resolveAllowed(raw) !== null;
  }
}

/** Process-wide singleton; main.ts registers providers at startup. */
export const pathPolicy = new PathPolicy();
