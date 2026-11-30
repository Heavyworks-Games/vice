/**
 * Tiny semver subset for module dependency ranges (shared by main and renderer, no deps).
 *
 * Versions: "x.y.z" with an optional "-prerelease" / "+build" (a leading "v" and missing minor /
 * patch are tolerated for installed versions: "1.2" = 1.2.0).
 * Ranges (manifest "requires"): "*", "x.y.z" (exact), ">=x.y.z", "^x.y.z", "~x.y.z".
 */

export interface SemVer {
  major: number;
  minor: number;
  patch: number;
  pre: string[];
}

const STRICT_RE = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})(?:-([0-9A-Za-z.-]{1,40}))?(?:\+[0-9A-Za-z.-]{1,40})?$/;
const LOOSE_RE = /^v?(\d{1,9})(?:\.(\d{1,9}))?(?:\.(\d{1,9}))?(?:-([0-9A-Za-z.-]{1,40}))?(?:\+[0-9A-Za-z.-]{1,40})?$/;

function build(m: RegExpExecArray): SemVer {
  return {
    major: Number(m[1]),
    minor: Number(m[2] || 0),
    patch: Number(m[3] || 0),
    pre: m[4] ? m[4].split('.') : [],
  };
}

/** Lenient parse of an installed / published version ("1.2.3", "v1.2", "1.0.0-beta.1"); null if unparsable. */
export function parseVersion(v: unknown): SemVer | null {
  if (typeof v !== 'string') return null;
  const m = LOOSE_RE.exec(v.trim());
  return m ? build(m) : null;
}

function cmpPre(a: string[], b: string[]): number {
  if (!a.length && !b.length) return 0;
  if (!a.length) return 1; // release > prerelease
  if (!b.length) return -1;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] === undefined) return -1;
    if (b[i] === undefined) return 1;
    const na = /^\d+$/.test(a[i]);
    const nb = /^\d+$/.test(b[i]);
    if (na && nb) {
      const d = Number(a[i]) - Number(b[i]);
      if (d) return d < 0 ? -1 : 1;
    } else if (na !== nb) {
      return na ? -1 : 1;
    } else if (a[i] !== b[i]) {
      return a[i] < b[i] ? -1 : 1;
    }
  }
  return 0;
}

export function compareVersions(a: SemVer, b: SemVer): number {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  return cmpPre(a.pre, b.pre);
}

type ParsedRange = { op: '*' } | { op: '=' | '>=' | '^' | '~'; v: SemVer };

/** Parse a "requires" range; null when it is not one of the supported forms. */
export function parseRange(range: unknown): ParsedRange | null {
  if (typeof range !== 'string') return null;
  const r = range.trim();
  if (r === '*' || r === '') return r === '*' ? { op: '*' } : null;
  const m = /^(>=|\^|~|=)?\s*(.+)$/.exec(r);
  if (!m) return null;
  const vm = STRICT_RE.exec(m[2].trim());
  if (!vm) return null;
  const op = (m[1] || '=') as '=' | '>=' | '^' | '~';
  return { op, v: build(vm) };
}

export function isValidRange(range: unknown): boolean {
  return parseRange(range) !== null;
}

/** True when `version` (lenient) is inside `range`. Unparsable versions only satisfy "*". */
export function satisfies(version: unknown, range: unknown): boolean {
  const r = parseRange(range);
  if (!r) return false;
  if (r.op === '*') return true;
  const v = parseVersion(version);
  if (!v) return false;
  const lo = r.v;
  const c = compareVersions(v, lo);
  switch (r.op) {
    case '=':
      return c === 0;
    case '>=':
      return c >= 0;
    case '~':
      return c >= 0 && v.major === lo.major && v.minor === lo.minor;
    case '^':
      if (c < 0) return false;
      if (lo.major > 0) return v.major === lo.major;
      if (lo.minor > 0) return v.major === 0 && v.minor === lo.minor;
      return v.major === 0 && v.minor === 0 && v.patch === lo.patch;
    default:
      return false;
  }
}

/** "^1.2.0" -> "1.2.0 or newer (1.x)", for UI text. */
export function describeRange(range: string): string {
  const r = parseRange(range);
  if (!r) return range;
  if (r.op === '*') return 'any version';
  const s = `${r.v.major}.${r.v.minor}.${r.v.patch}${r.v.pre.length ? `-${r.v.pre.join('.')}` : ''}`;
  switch (r.op) {
    case '=':
      return `exactly ${s}`;
    case '>=':
      return `${s} or newer`;
    case '~':
      return `${s} or newer (${r.v.major}.${r.v.minor}.x)`;
    case '^':
      return r.v.major > 0 ? `${s} or newer (${r.v.major}.x)` : `${s} or newer (0.${r.v.minor}.x)`;
    default:
      return range;
  }
}
