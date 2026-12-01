import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { net } from 'electron';
import { writeFileAtomicSync } from '../fsUtil';
import { gitShowFile } from './installer';
import { isValidModuleId, resolveInsideModule, validateManifest } from './manifest';
import type { ModuleRegistryResult, RegistryEntry, RegistryModule } from '../../../src/shared/types';

/**
 * Community module registry.
 *
 * modules/registry.json (in the Vice repo) lists ONLY repositories:
 *   { "modules": [ { "repo": "https://github.com/<owner>/<name>", "ref"?: "<branch|tag>" } ] }
 * Metadata comes from each repo's own vice-module.json, fetched from raw.githubusercontent.com
 * (no API rate limit) and validated with the same validator used for installs (lexical mode).
 */

export const REGISTRY_URL = 'https://raw.githubusercontent.com/Heavyworks-Games/vice/main/modules/registry.json';
/** Community discovery: public, non-fork repos tagged with the `vice-module` topic. */
export const COMMUNITY_SEARCH_URL =
  'https://api.github.com/search/repositories?q=topic:vice-module+fork:false&sort=updated&per_page=50';
const LIST_TTL_MS = 60 * 60 * 1000;
const MANIFEST_TTL_MS = 60 * 60 * 1000;
const LIST_TIMEOUT_MS = 10_000;
const MANIFEST_TIMEOUT_MS = 8_000;
const LIST_MAX_BYTES = 1024 * 1024;
const MANIFEST_MAX_BYTES = 64 * 1024;
const CONCURRENCY = 6;

export const GIT_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;
const GITHUB_REPO_RE = /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/;

/** https clone URL without credentials, whitespace or option-looking prefixes. */
export function isValidRepoUrl(url: unknown, allowLocal = false): url is string {
  if (typeof url !== 'string') return false;
  const u = url.trim();
  if (!u || u.length > 400 || /\s/.test(u) || u.startsWith('-')) return false;
  if (allowLocal && /^file:\/\//i.test(u)) return true;
  try {
    const parsed = new URL(u);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname) && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export function isValidGitRef(ref: unknown): ref is string {
  return typeof ref === 'string' && GIT_REF_RE.test(ref) && !ref.includes('..') && !ref.endsWith('.lock');
}

/** owner/name of a public GitHub repo URL accepted by the registry, or null. */
export function parseGithubRepo(url: string): { owner: string; name: string } | null {
  const m = GITHUB_REPO_RE.exec(String(url || '').trim());
  if (!m || m[2] === '.' || m[2] === '..') return null;
  return { owner: m[1], name: m[2] };
}

/**
 * Repos that moved from the OxygenButBeta account to the Heavyworks-Games organization. GitHub
 * redirects the old URLs, so modules installed from them keep updating; mapping them here keeps
 * those installs matched to their (new) registry entries and their Trusted badge.
 */
const MOVED_REPOS: Record<string, string> = {
  'https://github.com/oxygenbutbeta/vice': 'https://github.com/heavyworks-games/vice',
  'https://github.com/oxygenbutbeta/vice-agent-tools': 'https://github.com/heavyworks-games/vice-agent-tools',
  'https://github.com/oxygenbutbeta/vice-unity': 'https://github.com/heavyworks-games/vice-unity',
  'https://github.com/oxygenbutbeta/vice-board': 'https://github.com/heavyworks-games/vice-board',
};

/** Canonical form used to match an install request against registry entries. */
export function normalizeRepoUrl(url: string): string {
  const n = String(url || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .toLowerCase();
  return MOVED_REPOS[n] || n;
}

function rawUrl(owner: string, name: string, ref: string | undefined, file: string): string {
  const encodedPath = file.split('/').map(encodeURIComponent).join('/');
  return `https://raw.githubusercontent.com/${owner}/${name}/${encodeURIComponent(ref || 'HEAD').replace(/%2F/g, '/')}/${encodedPath}`;
}

/** Parse registry.json into entries (invalid / non-GitHub entries are kept so they can be shown). */
export function parseRegistryList(raw: unknown): RegistryEntry[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { modules?: unknown }).modules)
      ? (raw as { modules: unknown[] }).modules
      : null;
  if (!list) throw new Error('Registry must be { "modules": [ { "repo": "https://github.com/<owner>/<name>" } ] }.');
  const out: RegistryEntry[] = [];
  for (const item of list.slice(0, 1000)) {
    if (!item || typeof item !== 'object') continue;
    const e = item as Record<string, unknown>;
    if (typeof e.repo !== 'string' || !e.repo.trim()) continue;
    const entry: RegistryEntry = { repo: e.repo.trim().slice(0, 400) };
    if (typeof e.ref === 'string' && e.ref.trim()) entry.ref = e.ref.trim().slice(0, 128);
    out.push(entry);
  }
  return out;
}

async function fetchText(
  url: string,
  timeoutMs: number,
  maxBytes: number,
  accept = 'application/json, text/plain'
): Promise<{ status: number; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await net.fetch(url, {
      signal: controller.signal,
      cache: 'no-store',
      headers: { Accept: accept },
    } as RequestInit);
    if (!res.ok) return { status: res.status, text: '' };
    const len = Number(res.headers.get('content-length') || 0);
    if (len > maxBytes) throw new Error('response too large');
    const text = await res.text();
    if (text.length > maxBytes) throw new Error('response too large');
    return { status: res.status, text };
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw new Error('timed out');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

interface ManifestCacheEntry {
  fetchedAt: number;
  ok: boolean;
  /** Raw parsed vice-module.json (validated again on every use). */
  raw?: unknown;
  reason?: string;
}

interface CommunityItem {
  repo: string;
  stars: number;
  updatedAt: number;
}

interface CacheFile {
  list?: { fetchedAt: number; source: string; entries: RegistryEntry[] };
  community?: { fetchedAt: number; items: CommunityItem[] };
  manifests?: Record<string, ManifestCacheEntry>;
}

/** Validation base for remote manifests: a folder that does not exist, so only lexical checks run. */
const REMOTE_BASE = path.join(os.tmpdir(), 'vice-remote-manifest-check-nonexistent');

function cleanTags(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const tags = v
    .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
    .map((t) => t.trim().slice(0, 32))
    .slice(0, 10);
  return tags.length ? tags : undefined;
}

export class ModuleRegistry {
  private cache: CacheFile = {};
  private memo: ModuleRegistryResult | null = null;
  private inflight: Promise<ModuleRegistryResult> | null = null;

  /**
   * `devRegistryFile` (dev builds only, VICE_MODULES_DEV_REGISTRY): a local JSON file used instead
   * of the online registry + GitHub topic search: { "modules": [...listed], "community"?: [...] }.
   * Its entries may be file:// repositories (manifest read with `git show`).
   */
  constructor(
    private readonly cacheFile: string,
    private readonly bundledFile: string,
    private readonly devRegistryFile?: string
  ) {
    try {
      this.cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as CacheFile;
      if (!this.cache || typeof this.cache !== 'object') this.cache = {};
    } catch {
      this.cache = {};
    }
  }

  private saveCache(): void {
    try {
      writeFileAtomicSync(this.cacheFile, JSON.stringify(this.cache));
    } catch {
      /* best effort */
    }
  }

  /** Registry id for a repo (+ref) from the last listing, used to pin installs to the listed id. */
  expectedIdFor(repo: string, ref?: string): string | null {
    const key = normalizeRepoUrl(repo);
    const hit = this.memo?.modules.find(
      (m) => m.valid && normalizeRepoUrl(m.repo) === key && (m.ref || '') === (ref || m.ref || '')
    );
    return hit?.id ?? null;
  }

  /** True when the repo is in modules/registry.json (the reviewed "Trusted" list). */
  isTrusted(repo: string): boolean {
    const key = normalizeRepoUrl(repo);
    return Boolean(this.memo?.modules.some((m) => m.origin === 'listed' && normalizeRepoUrl(m.repo) === key));
  }

  /** Registry entry (valid, with manifest) for a module id: listed entries win over community ones. */
  async findById(id: string): Promise<RegistryModule | null> {
    const res = await this.get(false);
    const hits = res.modules.filter((m) => m.valid !== false && m.id === id && m.manifest);
    return hits.find((m) => m.origin === 'listed') || hits[0] || null;
  }

  async get(force = false): Promise<ModuleRegistryResult> {
    if (!force && this.memo && Date.now() - this.memo.fetchedAt < LIST_TTL_MS) return this.memo;
    if (this.inflight) return this.inflight;
    this.inflight = this.build(force).finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async loadList(force: boolean): Promise<{ entries: RegistryEntry[]; source: string; fetchedAt: number; error?: string }> {
    if (this.devRegistryFile) {
      try {
        const entries = parseRegistryList(JSON.parse(fs.readFileSync(this.devRegistryFile, 'utf8')));
        return { entries, source: `dev registry ${this.devRegistryFile}`, fetchedAt: Date.now() };
      } catch (err) {
        return { entries: [], source: 'dev registry', fetchedAt: Date.now(), error: `Dev registry: ${(err as Error).message}` };
      }
    }
    const cached = this.cache.list;
    if (!force && cached && Date.now() - cached.fetchedAt < LIST_TTL_MS) {
      return { entries: cached.entries, source: `${cached.source} (cached)`, fetchedAt: cached.fetchedAt };
    }
    try {
      const { status, text } = await fetchText(REGISTRY_URL, LIST_TIMEOUT_MS, LIST_MAX_BYTES);
      if (status !== 200) throw new Error(`HTTP ${status}`);
      const entries = parseRegistryList(JSON.parse(text));
      const fetchedAt = Date.now();
      this.cache.list = { fetchedAt, source: REGISTRY_URL, entries };
      this.saveCache();
      return { entries, source: REGISTRY_URL, fetchedAt };
    } catch (err) {
      const error = `Could not download the module registry: ${(err as Error).message || String(err)}`;
      if (cached) return { entries: cached.entries, source: `${cached.source} (cached)`, fetchedAt: cached.fetchedAt, error };
      try {
        const entries = parseRegistryList(JSON.parse(fs.readFileSync(this.bundledFile, 'utf8')));
        return { entries, source: 'bundled registry.json', fetchedAt: Date.now(), error };
      } catch (err2) {
        return { entries: [], source: 'none', fetchedAt: Date.now(), error: `${error}; bundled copy: ${(err2 as Error).message}` };
      }
    }
  }

  /** GitHub topic search (unauthenticated, 10 req/min): cached 1 h; failures never fail registry(). */
  private async loadCommunity(force: boolean): Promise<{ items: CommunityItem[]; error?: string }> {
    if (this.devRegistryFile) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.devRegistryFile, 'utf8')) as { community?: unknown };
        const list = Array.isArray(raw?.community) ? parseRegistryList(raw.community) : [];
        return { items: list.map((e) => ({ repo: e.repo, stars: 0, updatedAt: Date.now() })) };
      } catch {
        return { items: [] };
      }
    }
    const cached = this.cache.community;
    if (!force && cached && Date.now() - cached.fetchedAt < LIST_TTL_MS) return { items: cached.items };
    try {
      const { status, text } = await fetchText(COMMUNITY_SEARCH_URL, LIST_TIMEOUT_MS, 4 * 1024 * 1024, 'application/vnd.github+json');
      if (status === 403 || status === 429) throw new Error('GitHub search rate limit reached, try again in a minute');
      if (status !== 200) throw new Error(`HTTP ${status}`);
      const parsed = JSON.parse(text) as { items?: Array<Record<string, unknown>> };
      const items: CommunityItem[] = [];
      for (const it of parsed.items || []) {
        if (!it || it.private === true || it.fork === true || typeof it.html_url !== 'string') continue;
        if (!parseGithubRepo(it.html_url)) continue;
        items.push({
          repo: it.html_url,
          stars: Number(it.stargazers_count) || 0,
          updatedAt: Date.parse(String(it.pushed_at || it.updated_at || '')) || 0,
        });
      }
      this.cache.community = { fetchedAt: Date.now(), items };
      return { items };
    } catch (err) {
      const error = `Community modules (GitHub topic "vice-module") unavailable: ${(err as Error).message || err}`;
      return { items: cached?.items || [], error };
    }
  }

  private async fetchManifest(owner: string, name: string, ref: string | undefined, force: boolean): Promise<ManifestCacheEntry> {
    const key = `${owner}/${name}@${ref || 'HEAD'}`.toLowerCase();
    const manifests = (this.cache.manifests ||= {});
    const hit = manifests[key];
    if (!force && hit && Date.now() - hit.fetchedAt < MANIFEST_TTL_MS) return hit;
    let result: ManifestCacheEntry;
    try {
      const { status, text } = await fetchText(rawUrl(owner, name, ref, 'vice-module.json'), MANIFEST_TIMEOUT_MS, MANIFEST_MAX_BYTES);
      if (status === 404) result = { fetchedAt: Date.now(), ok: false, reason: 'vice-module.json not found (is the repository public, with the manifest at its root?)' };
      else if (status !== 200) result = { fetchedAt: Date.now(), ok: false, reason: `repository not reachable (HTTP ${status})` };
      else {
        try {
          result = { fetchedAt: Date.now(), ok: true, raw: JSON.parse(text.replace(/^﻿/, '')) };
        } catch (err) {
          result = { fetchedAt: Date.now(), ok: false, reason: `vice-module.json is not valid JSON: ${(err as Error).message}` };
        }
      }
    } catch (err) {
      // Network failure: keep a stale good copy rather than flagging the module invalid.
      if (hit?.ok) return hit;
      result = { fetchedAt: Date.now() - MANIFEST_TTL_MS + 5 * 60_000, ok: false, reason: `repository not reachable (${(err as Error).message || err})` };
    }
    manifests[key] = result;
    return result;
  }

  private async build(force: boolean): Promise<ModuleRegistryResult> {
    const [list, community] = await Promise.all([this.loadList(force), this.loadCommunity(force)]);
    // Listed entries first (they win), then community repos not already listed (dedupe by repo URL).
    type Job = { entry: RegistryEntry; origin: 'listed' | 'community'; stars?: number; updatedAt?: number };
    const jobs: Job[] = list.entries.map((entry) => ({ entry, origin: 'listed' as const }));
    const seenRepos = new Set(list.entries.map((e) => normalizeRepoUrl(e.repo)));
    for (const c of community.items) {
      const key = normalizeRepoUrl(c.repo);
      if (seenRepos.has(key)) continue;
      seenRepos.add(key);
      jobs.push({ entry: { repo: c.repo }, origin: 'community', stars: c.stars, updatedAt: c.updatedAt });
    }
    const modules: RegistryModule[] = new Array(jobs.length);
    let next = 0;
    const worker = async () => {
      while (next < jobs.length) {
        const i = next++;
        const job = jobs[i];
        const m = await this.resolveEntry(job.entry, force);
        m.origin = job.origin;
        if (job.origin === 'community') {
          m.stars = job.stars;
          m.updatedAt = job.updatedAt;
        }
        modules[i] = m;
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, worker));
    this.saveCache();
    // Duplicate ids: the first valid entry wins.
    const seen = new Set<string>();
    for (const m of modules) {
      if (!m.valid) continue;
      if (seen.has(m.id)) {
        m.valid = false;
        m.invalidReason = `duplicate id "${m.id}" (already listed by another repository)`;
      } else seen.add(m.id);
    }
    const result: ModuleRegistryResult = {
      modules,
      source: `${list.source} + GitHub topic "vice-module"`,
      fetchedAt: Date.now(),
    };
    const errors = [list.error, community.error].filter(Boolean);
    if (errors.length) result.error = errors.join(' | ');
    this.memo = result;
    return result;
  }

  /** Dev registry only: a file:// repository's manifest via `git show <ref>:vice-module.json`. */
  private async resolveLocalEntry(entry: RegistryEntry): Promise<RegistryModule> {
    const name = entry.repo.replace(/\/+$/, '').split('/').pop()?.replace(/\.git$/i, '') || 'module';
    const invalid = (reason: string): RegistryModule => ({ id: name.toLowerCase(), name, repo: entry.repo, ref: entry.ref, valid: false, invalidReason: reason });
    let raw: unknown;
    try {
      const text = await gitShowFile(fileURLToPath(entry.repo), entry.ref || 'HEAD', 'vice-module.json');
      raw = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch (err) {
      return invalid(`vice-module.json could not be read: ${(err as Error).message}`);
    }
    let manifest;
    try {
      manifest = validateManifest(raw, REMOTE_BASE, false);
    } catch (err) {
      return invalid(`invalid manifest: ${(err as Error).message.replace(/^Invalid vice-module\.json:\s*/, '').replace(/\n- /g, ' ')}`);
    }
    const out: RegistryModule = {
      id: manifest.id,
      name: manifest.name,
      repo: entry.repo,
      ref: entry.ref,
      version: manifest.version,
      permissions: manifest.permissions || [],
      manifest,
      valid: true,
    };
    if (manifest.description) out.description = manifest.description;
    if (manifest.author) out.author = manifest.author;
    const tags = cleanTags((raw as Record<string, unknown>)?.tags);
    if (tags) out.tags = tags;
    return out;
  }

  private async resolveEntry(entry: RegistryEntry, force: boolean): Promise<RegistryModule> {
    if (this.devRegistryFile && /^file:\/\//i.test(entry.repo)) return this.resolveLocalEntry(entry);
    const gh = parseGithubRepo(entry.repo);
    const fallbackName = gh?.name || entry.repo.replace(/\/+$/, '').split('/').pop() || 'module';
    const fallbackId = fallbackName.toLowerCase().replace(/[^a-z0-9.-]+/g, '-').replace(/^[^a-z0-9]+/, '') || 'module';
    const invalid = (reason: string): RegistryModule => ({
      id: fallbackId,
      name: fallbackName,
      repo: entry.repo,
      ref: entry.ref,
      valid: false,
      invalidReason: reason,
    });
    if (!gh) return invalid('only public https://github.com/<owner>/<repo> URLs are accepted in the registry');
    if (entry.ref !== undefined && !isValidGitRef(entry.ref)) return invalid('invalid ref');
    const fetched = await this.fetchManifest(gh.owner, gh.name, entry.ref, force);
    if (!fetched.ok) return invalid(fetched.reason || 'vice-module.json could not be read');
    let manifest;
    try {
      manifest = validateManifest(fetched.raw, REMOTE_BASE, false);
    } catch (err) {
      return invalid(`invalid manifest: ${(err as Error).message.replace(/^Invalid vice-module\.json:\s*/, '').replace(/\n- /g, ' ')}`);
    }
    if (!isValidModuleId(manifest.id)) return invalid('invalid manifest id');
    const out: RegistryModule = {
      id: manifest.id,
      name: manifest.name,
      repo: `https://github.com/${gh.owner}/${gh.name}`,
      ref: entry.ref,
      version: manifest.version,
      permissions: manifest.permissions || [],
      manifest,
      valid: true,
    };
    if (manifest.description) out.description = manifest.description;
    if (manifest.author) out.author = manifest.author;
    if (manifest.icon && resolveInsideModule(REMOTE_BASE, manifest.icon)) {
      out.icon = rawUrl(gh.owner, gh.name, entry.ref, manifest.icon.replace(/\\/g, '/').replace(/^\.\//, ''));
    }
    const tags = cleanTags((fetched.raw as Record<string, unknown>)?.tags);
    if (tags) out.tags = tags;
    return out;
  }

  /** Remote manifest version at an exact commit (for "update available: vX.Y"), GitHub only. */
  async remoteVersion(repo: string, commit: string): Promise<string | undefined> {
    const gh = parseGithubRepo(repo);
    if (!gh) return undefined;
    try {
      const fetched = await this.fetchManifest(gh.owner, gh.name, commit, false);
      if (!fetched.ok) return undefined;
      const v = (fetched.raw as Record<string, unknown>)?.version;
      return typeof v === 'string' ? v.slice(0, 40) : undefined;
    } catch {
      return undefined;
    }
  }
}
