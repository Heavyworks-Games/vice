import fs from 'node:fs';
import path from 'node:path';
import type { Requirement } from '../../../src/shared/types';
import { REQUIREMENTS } from '../../../src/shared/requirements';
import { pathKey } from '../fsUtil';
import { isUncOrDevicePath } from '../pathPolicy';
import { isValidRange } from '../../../src/shared/semver';
import type { ViceModuleManifest, ViceModulePermission } from '../../../src/shared/types';

export const MANIFEST_FILE = 'vice-module.json';
export const MODULE_ID_RE = /^[a-z0-9][a-z0-9.-]{1,63}$/;

export const MODULE_PERMISSIONS: readonly ViceModulePermission[] = [
  'terminal',
  'notifications',
  'network',
  'filesystem',
  'shell',
];

/** Max entries of the informational "uses" list. */
const MAX_USES = 16;
/** Max hard dependencies ("requires"). */
export const MAX_REQUIRES = 16;

const WINDOWS_RESERVED =/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i;

export function isValidModuleId(id: unknown): id is string {
  if (typeof id !== 'string' || !MODULE_ID_RE.test(id)) return false;
  // Windows silently strips trailing dots; '..' could read like a parent segment.
  if (id.endsWith('.') || id.includes('..')) return false;
  if (WINDOWS_RESERVED.test(id)) return false;
  // Reserved for Vice's own files next to the module folders (state.json, caches).
  if (id.endsWith('.json')) return false;
  return true;
}

function norm(p: string): string {
  return pathKey(path.resolve(p).replace(/[\\/]+$/, ''));
}

/** true when `target` is `root` itself or inside it (ignoring case where the OS does). */
export function isInsideDir(target: string, root: string): boolean {
  const rel = path.relative(norm(root), norm(target));
  if (rel === '') return true;
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Resolve a manifest-relative path inside `dir`. Rejects absolute / UNC / drive-qualified paths,
 * NUL bytes, ADS (`file:stream`) and anything that escapes the folder (lexically and, when the
 * file exists, after resolving symlinks/junctions). Returns the absolute path or null.
 */
export function resolveInsideModule(dir: string, rel: unknown): string | null {
  if (typeof rel !== 'string') return null;
  const trimmed = rel.trim();
  if (!trimmed || trimmed.length > 512 || trimmed.includes('\0') || trimmed.includes(':')) return null;
  if (path.isAbsolute(trimmed) || path.win32.isAbsolute(trimmed) || isUncOrDevicePath(trimmed)) return null;
  if (trimmed.startsWith('/') || trimmed.startsWith('\\')) return null;
  const base = path.resolve(dir);
  const resolved = path.resolve(base, trimmed);
  const lexical = path.relative(base, resolved);
  if (!lexical || lexical.startsWith('..') || path.isAbsolute(lexical)) return null;
  try {
    if (fs.existsSync(resolved)) {
      const realBase = fs.realpathSync.native(base);
      const real = fs.realpathSync.native(resolved);
      if (isUncOrDevicePath(real) || !isInsideDir(real, realBase) || norm(real) === norm(realBase)) return null;
    }
  } catch {
    return null;
  }
  return resolved;
}

function str(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  if (!t) return undefined;
  return t.length > max ? t.slice(0, max) : t;
}

export class ManifestError extends Error {}

/**
 * Strictly validate a parsed vice-module.json for the module folder `dir` and return a clean
 * copy containing only known keys. Throws ManifestError listing every problem found.
 */
/**
 * `checkFiles=false` validates a manifest fetched remotely (registry listing): paths are checked
 * lexically only; the cloned tree is always re-validated with `checkFiles=true` before install.
 */
export function validateManifest(raw: unknown, dir: string, checkFiles = true): ViceModuleManifest {
  const problems: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ManifestError(`${MANIFEST_FILE} must contain a JSON object.`);
  }
  const m = raw as Record<string, unknown>;
  const id = m.id;
  if (!isValidModuleId(id)) {
    problems.push(
      `"id" must match ${MODULE_ID_RE} (lowercase letters, digits, "." and "-", 2-64 chars, no trailing dot).`
    );
  }
  const name = str(m.name, 80);
  if (!name) problems.push('"name" is required.');
  const version = str(m.version, 40);
  if (!version) problems.push('"version" is required (e.g. "1.0.0").');

  const out: ViceModuleManifest = {
    id: String(id),
    name: name || String(id),
    version: version || '0.0.0',
  };
  const description = str(m.description, 500);
  if (description) out.description = description;
  const author = str(m.author, 120);
  if (author) out.author = author;
  const repository = str(m.repository, 300);
  if (repository) out.repository = repository;
  if (m.engines && typeof m.engines === 'object') {
    const vice = str((m.engines as Record<string, unknown>).vice, 40);
    if (vice) out.engines = { vice };
  }

  if (m.icon !== undefined) {
    const icon = resolveInsideModule(dir, m.icon);
    if (!icon) problems.push('"icon" must be a relative path inside the module folder.');
    else if (!/\.(png|svg|ico|jpe?g|webp|gif)$/i.test(icon)) problems.push('"icon" must be a png/svg/ico/jpg/webp/gif file.');
    else out.icon = String(m.icon).trim();
  }

  if (m.backend !== undefined) {
    const backend = resolveInsideModule(dir, m.backend);
    if (!backend) problems.push('"backend" must be a relative path inside the module folder.');
    else if (!/\.(c?js|mjs)$/i.test(backend)) problems.push('"backend" must be a .js / .cjs / .mjs file.');
    else if (checkFiles && !isFile(backend)) problems.push(`"backend" file not found: ${m.backend}`);
    else out.backend = String(m.backend).trim();
  }

  if (m.ui !== undefined) {
    if (!m.ui || typeof m.ui !== 'object' || Array.isArray(m.ui)) {
      problems.push('"ui" must be an object ({ "entry": "ui/index.html" }).');
    } else {
      const ui = m.ui as Record<string, unknown>;
      const entry = resolveInsideModule(dir, ui.entry);
      if (!entry) problems.push('"ui.entry" must be a relative path inside the module folder.');
      else if (!/\.html?$/i.test(entry)) problems.push('"ui.entry" must be an .html file.');
      else if (checkFiles && !isFile(entry)) problems.push(`"ui.entry" file not found: ${ui.entry}`);
      const uiOut: NonNullable<ViceModuleManifest['ui']> = { entry: String(ui.entry ?? '').trim().replace(/\\/g, '/') };
      if (ui.preload !== undefined) {
        const preload = resolveInsideModule(dir, ui.preload);
        if (!preload) problems.push('"ui.preload" must be a relative path inside the module folder.');
        else if (!/\.c?js$/i.test(preload)) problems.push('"ui.preload" must be a .js file.');
        else if (checkFiles && !isFile(preload)) problems.push(`"ui.preload" file not found: ${ui.preload}`);
        else uiOut.preload = String(ui.preload).trim();
      }
      const title = str(ui.title, 80);
      if (title) uiOut.title = title;
      if (ui.multiInstance === true) uiOut.multiInstance = true;
      if (ui.companion !== undefined) {
        const c = ui.companion as Record<string, unknown> | null;
        const tools = ['claude', 'codex', 'agy', 'shell'] as const;
        if (!c || typeof c !== 'object' || Array.isArray(c) || !tools.includes(c.tool as (typeof tools)[number])) {
          problems.push('"ui.companion" must be { "tool": "claude" | "codex" | "agy" | "shell", "args": [ ... ] }.');
        } else {
          const args = c.args === undefined ? [] : c.args;
          if (
            !Array.isArray(args) ||
            args.length > 8 ||
            args.some((a) => typeof a !== 'string' || !a || a.length > 2000 || /[\r\n\0]/.test(a))
          ) {
            problems.push('"ui.companion.args" must be at most 8 single-line strings of up to 2000 characters.');
          } else {
            uiOut.companion = { tool: c.tool as (typeof tools)[number], ...(args.length ? { args: [...(args as string[])] } : {}) };
          }
        }
      }
      out.ui = uiOut;
    }
  }

  if (!out.backend && !out.ui && !problems.some((p) => p.startsWith('"backend"') || p.startsWith('"ui'))) {
    problems.push('A module needs a "backend", a "ui", or both.');
  }

  if (m.permissions !== undefined) {
    if (!Array.isArray(m.permissions)) {
      problems.push('"permissions" must be an array.');
    } else {
      const perms: ViceModulePermission[] = [];
      for (const p of m.permissions) {
        if (typeof p === 'string' && (MODULE_PERMISSIONS as readonly string[]).includes(p)) {
          if (!perms.includes(p as ViceModulePermission)) perms.push(p as ViceModulePermission);
        } else {
          problems.push(`Unknown permission "${String(p)}" (allowed: ${MODULE_PERMISSIONS.join(', ')}).`);
        }
      }
      out.permissions = perms;
    }
  }

  if (m.needs !== undefined) {
    if (!Array.isArray(m.needs) || m.needs.some((n) => !(REQUIREMENTS as readonly unknown[]).includes(n))) {
      problems.push(`"needs" must be an array of: ${REQUIREMENTS.join(', ')}.`);
    } else {
      out.needs = [...new Set(m.needs as Requirement[])];
    }
  }

  if (m.uses !== undefined) {
    if (!Array.isArray(m.uses)) {
      problems.push('"uses" must be an array of module ids (e.g. ["agent-tools"]).');
    } else if (m.uses.length > MAX_USES) {
      problems.push(`"uses" can list at most ${MAX_USES} modules.`);
    } else {
      const uses: string[] = [];
      for (const u of m.uses) {
        if (!isValidModuleId(u)) problems.push(`"uses" contains an invalid module id: ${JSON.stringify(u)}.`);
        else if (!uses.includes(u)) uses.push(u);
      }
      out.uses = uses;
    }
  }

  if (m.requires !== undefined) {
    if (!m.requires || typeof m.requires !== 'object' || Array.isArray(m.requires)) {
      problems.push('"requires" must be an object of module id -> version range (e.g. { "steam-core": "^1.0.0" }).');
    } else {
      const entries = Object.entries(m.requires as Record<string, unknown>);
      if (entries.length > MAX_REQUIRES) {
        problems.push(`"requires" can list at most ${MAX_REQUIRES} modules.`);
      } else {
        const requires: Record<string, string> = {};
        for (const [depId, range] of entries) {
          if (!isValidModuleId(depId)) {
            problems.push(`"requires" contains an invalid module id: ${JSON.stringify(depId)}.`);
          } else if (depId === id) {
            problems.push('"requires" must not list the module itself.');
          } else if (typeof range !== 'string' || !isValidRange(range)) {
            problems.push(
              `"requires.${depId}" must be a version range: "*", "1.2.3", ">=1.2.3", "^1.2.3" or "~1.2.3" (got ${JSON.stringify(range)}).`
            );
          } else {
            requires[depId] = range.trim();
          }
        }
        if (Object.keys(requires).length) out.requires = requires;
      }
    }
  }

  if (m.backgroundStart !== undefined) {
    if (typeof m.backgroundStart !== 'boolean') problems.push('"backgroundStart" must be true or false.');
    else if (m.backgroundStart) {
      if (!m.backend) problems.push('"backgroundStart" needs a "backend".');
      else out.backgroundStart = true;
    }
  }

  if (m.titlebar !== undefined) {
    if (!m.titlebar || typeof m.titlebar !== 'object' || Array.isArray(m.titlebar)) {
      problems.push('"titlebar" must be an object ({ "icon": "titlebar.svg", "title": "Open My Module" }).');
    } else {
      const tb = m.titlebar as Record<string, unknown>;
      const tbOut: NonNullable<ViceModuleManifest['titlebar']> = {};
      if (tb.icon !== undefined) {
        const icon = resolveInsideModule(dir, tb.icon);
        if (!icon) problems.push('"titlebar.icon" must be a relative path inside the module folder.');
        else if (!/\.(png|svg|ico|jpe?g|webp|gif)$/i.test(icon)) problems.push('"titlebar.icon" must be a png/svg/ico/jpg/webp/gif file.');
        else tbOut.icon = String(tb.icon).trim();
      }
      const title = str(tb.title, 80);
      if (title) tbOut.title = title;
      if (tb.pinned === false) tbOut.pinned = false;
      else if (tb.pinned !== undefined && tb.pinned !== true) problems.push('"titlebar.pinned" must be true or false.');
      out.titlebar = tbOut;
    }
  }

  if (m.mobile !== undefined && m.mobile !== false) {
    if (m.mobile === true) {
      if (!out.ui) problems.push('"mobile" needs a "ui".');
      else out.mobile = {};
    } else if (!m.mobile || typeof m.mobile !== 'object' || Array.isArray(m.mobile)) {
      problems.push('"mobile" must be true or an object ({ "readOnly": ["api:list"] }).');
    } else {
      const mob = m.mobile as Record<string, unknown>;
      const mobOut: NonNullable<ViceModuleManifest['mobile']> = {};
      if (mob.readOnly !== undefined) {
        const ro = mob.readOnly;
        if (
          !Array.isArray(ro) ||
          ro.length > 64 ||
          ro.some((c) => typeof c !== 'string' || !c.trim() || c.length > 256 || /[\r\n\0]/.test(c))
        ) {
          problems.push('"mobile.readOnly" must be at most 64 channel names ("channel" or "channel:method").');
        } else if (ro.length) {
          mobOut.readOnly = Array.from(new Set((ro as string[]).map((c) => c.trim())));
        }
      }
      if (!out.ui) problems.push('"mobile" needs a "ui".');
      else out.mobile = mobOut;
    }
  }

  if (problems.length > 0) {
    throw new ManifestError(`Invalid ${MANIFEST_FILE}:\n- ${problems.join('\n- ')}`);
  }
  return out;
}

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Read + validate `<dir>/vice-module.json`. Throws ManifestError with a readable message. */
export function readManifest(dir: string): ViceModuleManifest {
  const file = path.join(dir, MANIFEST_FILE);
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    throw new ManifestError(`No ${MANIFEST_FILE} found in ${dir}`);
  }
  if (text.length > 256 * 1024) throw new ManifestError(`${MANIFEST_FILE} is too large.`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^﻿/, ''));
  } catch (err) {
    throw new ManifestError(`${MANIFEST_FILE} is not valid JSON: ${(err as Error).message}`);
  }
  return validateManifest(parsed, dir);
}
