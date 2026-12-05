import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Blocks,
  BookOpen,
  Check,
  ChevronDown,
  CircleAlert,
  Download,
  FolderOpen,
  GitBranch,
  Info,
  Link2,
  Loader2,
  PackagePlus,
  Play,
  RefreshCw,
  RotateCw,
  Search,
  ShieldAlert,
  Star,
  Trash2,
  WandSparkles,
  X,
} from 'lucide-react';
import type {
  InstalledModule,
  ModuleDependent,
  ModuleRegistryResult,
  RegistryModule,
  ViceModulePermission,
} from '../shared/types';
import { parseModuleOpError } from '../shared/moduleErrors';
import { describeRange } from '../shared/semver';
import {
  localDependents,
  ModuleInstallModal,
  PERMISSION_INFO,
  PermissionIcons,
  PermissionList,
  requireStatus,
  TRUST_NOTE,
  type InstallModalState,
} from './ModuleInstallModal';
import type { DockDropZone } from '../shared/dockTree';
import { PaneTabbarCluster, useTabbarActionsSlot } from './TerminalPane';
import {
  getModulesApi,
  ModuleIcon,
  moduleErrorText,
  moduleHasUi,
  ModuleNotice,
  ModuleStateBadge,
} from './ModulePane';
import './modules.css';

type LibraryView = 'installed' | 'browse' | 'updates';
type Selection = { kind: 'installed'; id: string } | { kind: 'registry'; id: string } | null;

export { PERMISSION_INFO };

const PUBLISH_DOCS_URL = 'https://github.com/Heavyworks-Games/vice/blob/main/docs/modules.md';

/** Optional field main may add to InstalledModule (newer manifest version on the remote). */
function latestVersionOf(m: InstalledModule): string | undefined {
  const v = (m as InstalledModule & { latestVersion?: unknown }).latestVersion;
  return typeof v === 'string' && v ? v : undefined;
}

function registryPermissions(r: RegistryModule): ViceModulePermission[] {
  return r.permissions || r.manifest?.permissions || [];
}

/** Optional discovery fields main may add (listed in registry.json vs. GitHub topic `vice-module`). */
type RegistryExtras = { origin?: 'listed' | 'community'; stars?: number; updatedAt?: number };
type OriginFilter = 'all' | 'listed' | 'community';

function registryOrigin(r: RegistryModule): 'listed' | 'community' {
  return (r as RegistryModule & RegistryExtras).origin === 'community' ? 'community' : 'listed';
}
function registryStars(r: RegistryModule): number | undefined {
  const v = (r as RegistryModule & RegistryExtras).stars;
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}
function registryUpdatedAt(r: RegistryModule): number {
  const v = (r as RegistryModule & RegistryExtras).updatedAt;
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}
function compactCount(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n);
}

const OriginBadge: React.FC<{ entry: RegistryModule }> = ({ entry }) =>
  registryOrigin(entry) === 'community' ? (
    <span
      className="mod-chip origin-community"
      title="Found via the GitHub topic “vice-module”. Anyone can publish this way — not reviewed by Vice."
    >
      Community
    </span>
  ) : (
    <span className="mod-chip origin-listed" title="Reviewed and on the trusted Vice module list (modules/registry.json)">
      ✓ Trusted
    </span>
  );

function registryValid(r: RegistryModule): boolean {
  return r.valid !== false;
}

function normRepo(url: string | undefined): string {
  return (url || '')
    .trim()
    .toLowerCase()
    .replace(/\.git$/, '')
    .replace(/\/+$/, '');
}

function isWebUrl(url: string | undefined): url is string {
  return typeof url === 'string' && /^https?:\/\//i.test(url.trim());
}

/** "https://github.com/ali/steampipe.git" -> "github.com/ali/steampipe" */
function prettyRepo(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/^git@([^:]+):/, '$1/').replace(/\.git$/, '');
}

function shortSha(sha?: string): string {
  return sha ? sha.slice(0, 7) : '';
}

function matches(q: string, ...fields: Array<string | undefined>): boolean {
  if (!q) return true;
  return fields.some((f) => (f || '').toLowerCase().includes(q));
}

function openExternal(url: string): void {
  if (!isWebUrl(url)) return;
  try {
    window.termdesk.openExternal(url).catch(() => {});
  } catch {
    // remote client without openExternal
  }
}

/* ---------------------------------------------------------------------------- */

const Switch: React.FC<{
  checked: boolean;
  busy?: boolean;
  disabled?: boolean;
  label: string;
  onChange: (next: boolean) => void;
}> = ({ checked, busy, disabled, label, onChange }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    title={label}
    className={`mod-switch ${checked ? 'on' : ''} ${busy ? 'busy' : ''}`}
    disabled={disabled || busy}
    onClick={(e) => {
      e.stopPropagation();
      onChange(!checked);
    }}
  >
    <span className="mod-switch-knob">{busy && <Loader2 size={9} className="spin" />}</span>
  </button>
);

const SourceBadge: React.FC<{ module: InstalledModule }> = ({ module }) =>
  module.source === 'git' ? (
    <span className="mod-chip src-git" title={module.repo || 'Installed from git'}>
      <GitBranch size={10} /> git
    </span>
  ) : (
    <span className="mod-chip src-local" title={`Local folder (live): ${module.dir}`}>
      <FolderOpen size={10} /> local
    </span>
  );

/** Manifest "uses": other modules this one works with, marked installed / not installed. */
const WorksWith: React.FC<{ uses?: string[]; installed: InstalledModule[] }> = ({ uses, installed }) => {
  if (!uses?.length) return null;
  return (
    <span className="modlib-uses">
      {uses.map((id) => {
        const inst = installed.find((m) => m.id === id);
        const state = !inst ? 'missing' : inst.enabled ? 'on' : 'off';
        const label = inst?.manifest.name || id;
        const hint = !inst ? 'not installed' : inst.enabled ? 'installed' : 'installed, disabled';
        return (
          <span key={id} className={`modlib-uses-item is-${state}`} title={`${id} — ${hint}`}>
            <span className="modlib-uses-dot" aria-hidden="true" />
            {label}
            <span className="modlib-uses-state">{hint}</span>
          </span>
        );
      })}
    </span>
  );
};

/** Manifest "requires": hard dependencies with their installed status. */
const RequiresList: React.FC<{
  requires?: Record<string, string>;
  installed: InstalledModule[];
  /** Registry: names for modules that aren't installed. */
  nameFor?: (id: string) => string | undefined;
  /** Browse detail: a missing dependency "will be installed" instead of being a problem. */
  planning?: boolean;
}> = ({ requires, installed, nameFor, planning }) => {
  const entries = Object.entries(requires || {});
  if (!entries.length) return null;
  return (
    <ul className="modlib-requires">
      {entries.map(([id, range]) => {
        const inst = installed.find((m) => m.id === id);
        const { status, label } = requireStatus(inst, range);
        const name = inst?.manifest.name || nameFor?.(id) || id;
        const text =
          status === 'missing' && planning
            ? 'will be installed'
            : status === 'disabled' && planning
              ? `v${inst?.manifest.version} — will be turned on`
              : label;
        return (
          <li key={id} className={`modlib-require is-${status === 'missing' && planning ? 'planned' : status}`} title={`${id} ${range}`}>
            <span className="modlib-require-icon" aria-hidden>
              {status === 'ok' ? <Check size={10} /> : status === 'missing' && planning ? <Download size={10} /> : <CircleAlert size={10} />}
            </span>
            <span className="modlib-require-name">{name}</span>
            <span className="modlib-require-range">{describeRange(range)}</span>
            <span className="modlib-require-state">{text}</span>
          </li>
        );
      })}
    </ul>
  );
};

/* ---------------------------------------------------------------------------- */

export interface ModuleLibraryProps {
  modules: InstalledModule[];
  modulesLoaded: boolean;
  tabId: string;
  leafId: string;
  hidden: boolean;
  focused: boolean;
  tabbarSlotId?: string;
  /** Show this installed module's details (bumped `focusNonce` re-applies it). */
  focusModuleId?: string | null;
  focusNonce?: number;
  onFocus: (leafId: string) => void;
  onClose: (tabId: string) => void;
  onDockDrop: (draggedId: string, targetLeafId: string, zone: DockDropZone) => void;
  onOpenModule: (moduleId: string) => void;
  onRefresh: () => Promise<void>;
  onModuleUpdated: (mod: InstalledModule) => void;
}

const ModuleLibraryInner: React.FC<ModuleLibraryProps> = ({
  modules,
  modulesLoaded,
  tabId,
  leafId,
  hidden,
  focused,
  tabbarSlotId,
  focusModuleId,
  focusNonce,
  onFocus,
  onClose,
  onDockDrop,
  onOpenModule,
  onRefresh,
  onModuleUpdated,
}) => {
  const api = getModulesApi();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const gitUrlRef = useRef<HTMLInputElement | null>(null);

  // Opens on Browse (find something new); a link to one module (focusModuleId) opens Installed.
  const [view, setView] = useState<LibraryView>(() => (focusModuleId ? 'installed' : 'browse'));
  const [query, setQuery] = useState('');
  const [selection, setSelection] = useState<Selection>(null);

  const [registry, setRegistry] = useState<ModuleRegistryResult | null>(null);
  const [registryLoading, setRegistryLoading] = useState(false);
  const [registryError, setRegistryError] = useState<string | null>(null);

  const [gitOpen, setGitOpen] = useState(false);
  const [gitUrl, setGitUrl] = useState('');
  const [gitRef, setGitRef] = useState('');
  const [gitError, setGitError] = useState<string | null>(null);

  const [topBusy, setTopBusy] = useState<'local' | 'create' | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // id -> running action; id -> last error
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [confirmUninstall, setConfirmUninstall] = useState<string | null>(null);
  const confirmTimerRef = useRef<number | null>(null);
  /** "X is required by A, B — turn them off / uninstall them too?" */
  const [cascade, setCascade] = useState<{ id: string; action: 'disable' | 'uninstall'; names: string[] } | null>(null);
  const [installModal, setInstallModal] = useState<InstallModalState | null>(null);
  /** The Git URL form is locked while its install runs in the review modal. */
  const gitBusy = Boolean(installModal && installModal.status === 'installing' && installModal.mode === 'install');
  const planSeq = useRef(0);

  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [updatesError, setUpdatesError] = useState<string | null>(null);
  const [updatesCheckedAt, setUpdatesCheckedAt] = useState<number | null>(null);

  const [dropZone, setDropZone] = useState<DockDropZone | null>(null);
  const [showInvalid, setShowInvalid] = useState(false);
  const [originFilter, setOriginFilter] = useState<OriginFilter>('all');
  const [publishOpen, setPublishOpen] = useState(false);

  const q = query.trim().toLowerCase();
  const updateCount = modules.filter((m) => m.updateAvailable).length;
  const hasGitModules = modules.some((m) => m.source === 'git');

  const showNotice = useCallback((ok: boolean, text: string) => {
    setNotice({ ok, text });
    window.setTimeout(() => setNotice((cur) => (cur && cur.text === text ? null : cur)), 5000);
  }, []);

  const setRowBusy = (id: string, action: string | null) =>
    setBusy((prev) => {
      const next = { ...prev };
      if (action) next[id] = action;
      else delete next[id];
      return next;
    });
  const setRowError = (id: string, err: string | null) =>
    setRowErrors((prev) => {
      const next = { ...prev };
      if (err) next[id] = err;
      else delete next[id];
      return next;
    });

  const loadRegistry = useCallback(
    async (force: boolean) => {
      if (!api) return;
      setRegistryLoading(true);
      setRegistryError(null);
      try {
        const res = await api.registry(force);
        setRegistry(res);
        if (res.error) setRegistryError(res.error);
      } catch (err) {
        setRegistryError(moduleErrorText(err, 'Could not load the module list.'));
      } finally {
        setRegistryLoading(false);
      }
    },
    [api]
  );

  const checkUpdates = useCallback(async () => {
    if (!api) return;
    setCheckingUpdates(true);
    setUpdatesError(null);
    try {
      await api.checkUpdates();
      setUpdatesCheckedAt(Date.now());
      await onRefresh();
    } catch (err) {
      setUpdatesError(moduleErrorText(err, 'Could not check for updates.'));
    } finally {
      setCheckingUpdates(false);
    }
  }, [api, onRefresh]);

  useEffect(() => {
    if (view === 'browse' && !registry && !registryLoading && !registryError) void loadRegistry(false);
  }, [view, registry, registryLoading, registryError, loadRegistry]);

  /** The visible Refresh: installed modules, the community list and updates, in one go. */
  const refreshAll = useCallback(async () => {
    await Promise.all([onRefresh(), loadRegistry(true), checkUpdates()]);
  }, [onRefresh, loadRegistry, checkUpdates]);

  // Updates: once per Library session for git modules (feeds the Updates count)
  const autoCheckedRef = useRef(false);
  useEffect(() => {
    if (autoCheckedRef.current || !api || !modulesLoaded || !hasGitModules) return;
    autoCheckedRef.current = true;
    void checkUpdates();
  }, [api, modulesLoaded, hasGitModules, checkUpdates]);

  // "Show in Library" from a module tab
  useEffect(() => {
    if (!focusModuleId) return;
    setView('installed');
    setQuery('');
    setSelection({ kind: 'installed', id: focusModuleId });
  }, [focusModuleId, focusNonce]);

  // Focus search when the Library becomes the focused tab
  const wasFocused = useRef(false);
  useEffect(() => {
    const now = focused && !hidden;
    if (now && !wasFocused.current) {
      const active = document.activeElement;
      if (!active || active === document.body) searchRef.current?.focus({ preventScroll: true });
    }
    wasFocused.current = now;
  }, [focused, hidden]);

  useEffect(
    () => () => {
      if (confirmTimerRef.current) window.clearTimeout(confirmTimerRef.current);
    },
    []
  );

  // ---- actions --------------------------------------------------------------

  const runRow = async (id: string, action: string, fn: () => Promise<unknown>, ok?: string) => {
    if (!api || busy[id]) return;
    setRowBusy(id, action);
    setRowError(id, null);
    try {
      const res = await fn();
      if (res && typeof res === 'object' && 'manifest' in (res as object)) {
        onModuleUpdated(res as InstalledModule);
      }
      if (ok) showNotice(true, ok);
      await onRefresh();
    } catch (err) {
      const parsed = parseModuleOpError<{ action?: 'disable' | 'uninstall'; dependents?: ModuleDependent[] }>(err);
      if (parsed.code === 'HAS_DEPENDENTS' && parsed.data?.dependents?.length) {
        setCascade({
          id,
          action: parsed.data.action === 'uninstall' ? 'uninstall' : 'disable',
          names: parsed.data.dependents.map((d) => d.name),
        });
      } else {
        setRowError(id, moduleErrorText(err, `Could not ${action}.`));
      }
    } finally {
      setRowBusy(id, null);
    }
  };

  const toggleEnabled = (m: InstalledModule, next: boolean) => {
    if (!next) {
      const active = localDependents(m.id, modules).filter((d) => d.enabled);
      if (active.length) {
        setRowError(m.id, null);
        setCascade({ id: m.id, action: 'disable', names: active.map((d) => d.name) });
        return;
      }
    }
    setCascade((c) => (c?.id === m.id ? null : c));
    return runRow(m.id, next ? 'turn on' : 'turn off', () => api!.setEnabled(m.id, next));
  };

  const confirmCascade = () => {
    const c = cascade;
    if (!c || !api) return;
    setCascade(null);
    const m = modules.find((x) => x.id === c.id);
    const name = m?.manifest.name || c.id;
    if (c.action === 'disable') {
      void runRow(c.id, 'turn off', () => api.setEnabled(c.id, false, { cascade: true }), `${name} and ${c.names.length} dependent module${c.names.length > 1 ? 's' : ''} turned off.`);
    } else {
      void runRow(c.id, 'uninstall', () => api.uninstall(c.id, { cascade: true }), `${name} and ${c.names.join(', ')} uninstalled.`).then(() => {
        setSelection((sel) => (sel && sel.kind === 'installed' && sel.id === c.id ? null : sel));
      });
    }
  };

  // ---- install review (plan) modal ------------------------------------------------

  const openInstall = useCallback(
    async (opts: { repo: string; ref?: string; title: string; iconUrl?: string; mode: 'install' | 'update'; updateId?: string }) => {
      if (!api) return;
      const seq = ++planSeq.current;
      setInstallModal({ status: 'loading', optional: [], ...opts });
      try {
        const plan = await api.planInstall(opts.repo, opts.ref);
        if (planSeq.current !== seq) return;
        setInstallModal((cur) => (cur ? { ...cur, status: 'ready', plan, error: undefined, errorCode: null, optional: [] } : cur));
      } catch (err) {
        if (planSeq.current !== seq) return;
        setInstallModal((cur) =>
          cur ? { ...cur, status: 'ready', plan: undefined, error: moduleErrorText(err, 'Could not read the module.'), errorCode: parseModuleOpError(err).code } : cur
        );
      }
    },
    [api]
  );

  const runInstallPlan = async () => {
    const st = installModal;
    if (!api || !st?.plan || st.plan.blocked || st.status !== 'ready') return;
    const options = { planId: st.plan.planId, withOptional: st.optional };
    setInstallModal({ ...st, status: 'installing', error: undefined });
    try {
      const mod =
        st.mode === 'update' && st.updateId
          ? await api.update(st.updateId, options)
          : await api.installFromGit(st.repo, st.ref, options);
      setInstallModal(null);
      onModuleUpdated(mod);
      await onRefresh();
      if (st.mode === 'install') {
        setGitOpen(false);
        setGitUrl('');
        setGitRef('');
      }
      setSelection({ kind: 'installed', id: mod.id });
      const notes = mod.installNotes?.length ? ` ${mod.installNotes.join(' ')}` : '';
      const failedAddon = mod.installNotes?.some((n) => /was not installed/.test(n));
      showNotice(!failedAddon, `${mod.manifest.name} ${st.mode === 'update' ? 'updated' : 'installed'}.${notes}`);
    } catch (err) {
      const parsed = parseModuleOpError(err);
      setInstallModal((cur) =>
        cur ? { ...cur, status: 'ready', error: moduleErrorText(err, 'Install failed.'), errorCode: parsed.code } : cur
      );
    }
  };

  const updateModule = async (m: InstalledModule) => {
    if (!api || busy[m.id]) return;
    setRowBusy(m.id, 'update');
    setRowError(m.id, null);
    try {
      const mod = await api.update(m.id);
      onModuleUpdated(mod);
      showNotice(true, `${m.manifest.name} updated.`);
      await onRefresh();
    } catch (err) {
      const parsed = parseModuleOpError<{ repo?: string; ref?: string }>(err);
      if (parsed.code === 'NEEDS_PLAN' && (parsed.data?.repo || m.repo)) {
        void openInstall({
          repo: parsed.data?.repo || m.repo!,
          ref: parsed.data?.ref ?? m.ref,
          title: m.manifest.name,
          iconUrl: m.iconUrl,
          mode: 'update',
          updateId: m.id,
        });
      } else {
        setRowError(m.id, moduleErrorText(err, 'Could not update.'));
      }
    } finally {
      setRowBusy(m.id, null);
    }
  };
  const reloadModule = (m: InstalledModule) =>
    runRow(m.id, 'reload', () => api!.reload(m.id), `${m.manifest.name} reloaded.`);
  const openFolder = (m: InstalledModule) => {
    api?.openFolder(m.id).catch((err) => setRowError(m.id, moduleErrorText(err)));
  };

  const uninstall = (m: InstalledModule) => {
    const deps = localDependents(m.id, modules);
    if (deps.length) {
      setRowError(m.id, null);
      setConfirmUninstall(null);
      setCascade({ id: m.id, action: 'uninstall', names: deps.map((d) => d.name) });
      return;
    }
    if (confirmUninstall !== m.id) {
      if (confirmTimerRef.current) window.clearTimeout(confirmTimerRef.current);
      setConfirmUninstall(m.id);
      confirmTimerRef.current = window.setTimeout(() => setConfirmUninstall(null), 3500);
      return;
    }
    if (confirmTimerRef.current) window.clearTimeout(confirmTimerRef.current);
    setConfirmUninstall(null);
    void runRow(m.id, 'uninstall', () => api!.uninstall(m.id), `${m.manifest.name} uninstalled.`).then(() => {
      setSelection((sel) => (sel && sel.kind === 'installed' && sel.id === m.id ? null : sel));
    });
  };

  const submitGit = async () => {
    const url = gitUrl.trim();
    if (!url || gitBusy) return;
    if (!/^(https?:\/\/|git@|ssh:\/\/|file:\/\/)/i.test(url)) {
      setGitError('Enter a git clone URL, e.g. https://github.com/name/my-module.git');
      return;
    }
    setGitError(null);
    void openInstall({ repo: url, ref: gitRef.trim() || undefined, title: prettyRepo(url).split('/').pop() || url, mode: 'install' });
  };

  const addLocal = async (kind: 'local' | 'create') => {
    if (!api || topBusy) return;
    setTopBusy(kind);
    try {
      const mod = kind === 'local' ? await api.addLocal() : await api.create();
      if (mod) {
        onModuleUpdated(mod);
        await onRefresh();
        setView('installed');
        setQuery('');
        setSelection({ kind: 'installed', id: mod.id });
        showNotice(
          true,
          kind === 'local'
            ? `${mod.manifest.name} loaded from its folder (changes are live).`
            : `${mod.manifest.name} created — open its folder to start building.`
        );
      }
    } catch (err) {
      showNotice(false, moduleErrorText(err, kind === 'local' ? 'Could not load the folder.' : 'Could not create the module.'));
    } finally {
      setTopBusy(null);
    }
  };

  // ---- derived lists ----------------------------------------------------------

  const installedList = useMemo(
    () =>
      modules
        .filter((m) =>
          matches(q, m.manifest.name, m.id, m.manifest.author, m.manifest.description, m.source)
        )
        .sort((a, b) => a.manifest.name.localeCompare(b.manifest.name)),
    [modules, q]
  );
  const updatesList = useMemo(() => installedList.filter((m) => m.updateAvailable), [installedList]);

  const installedFor = useCallback(
    (entry: RegistryModule): InstalledModule | undefined =>
      modules.find((m) => m.id === entry.id) ||
      modules.find((m) => m.repo && normRepo(m.repo) === normRepo(entry.repo)),
    [modules]
  );

  const originCounts = useMemo(() => {
    const all = registry?.modules || [];
    const community = all.filter((r) => registryOrigin(r) === 'community').length;
    return { all: all.length, listed: all.length - community, community };
  }, [registry]);
  // Listed first (registry order), then community by most recently updated
  const registryMatches = useMemo(() => {
    const list = (registry?.modules || [])
      .map((r, idx) => ({ r, idx }))
      .filter(
        ({ r }) =>
          (originFilter === 'all' || registryOrigin(r) === originFilter) &&
          matches(q, r.name, r.id, r.author, r.description, r.repo, ...(r.tags || []))
      );
    list.sort((a, b) => {
      const oa = registryOrigin(a.r) === 'listed' ? 0 : 1;
      const ob = registryOrigin(b.r) === 'listed' ? 0 : 1;
      if (oa !== ob) return oa - ob;
      if (oa === 1) return registryUpdatedAt(b.r) - registryUpdatedAt(a.r) || a.idx - b.idx;
      return a.idx - b.idx;
    });
    return list.map(({ r }) => r);
  }, [registry, q, originFilter]);
  const invalidCount = registryMatches.filter((r) => !registryValid(r)).length;
  const registryList = useMemo(
    () => registryMatches.filter((r) => showInvalid || registryValid(r)),
    [registryMatches, showInvalid]
  );

  const selectedInstalled =
    selection?.kind === 'installed' ? modules.find((m) => m.id === selection.id) : undefined;
  const selectedRegistry =
    selection?.kind === 'registry' ? registry?.modules.find((r) => r.id === selection.id) : undefined;
  const hasDetail = Boolean(selectedInstalled || selectedRegistry);

  // ---- rendering ----------------------------------------------------------------

  const rowKeyProps = (sel: Selection) => ({
    role: 'button' as const,
    tabIndex: 0,
    'aria-pressed':
      selection && sel && selection.kind === sel.kind && selection.id === sel.id ? true : false,
    onClick: () => setSelection(sel),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setSelection(sel);
      }
    },
  });

  /** Registry name for a module id (for "Requires Steam Core" hints of modules not installed). */
  const registryNameFor = useCallback(
    (id: string): string | undefined =>
      modules.find((m) => m.id === id)?.manifest.name ||
      registry?.modules.find((r) => r.id === id && registryValid(r))?.name,
    [modules, registry]
  );

  const renderCascade = (m: InstalledModule) => {
    if (cascade?.id !== m.id) return null;
    const off = cascade.action === 'disable';
    const them = cascade.names.length > 1 ? 'them' : 'it';
    return (
      <div className="modlib-cascade" role="alertdialog" aria-label="Dependent modules" onClick={(e) => e.stopPropagation()}>
        <CircleAlert size={12} />
        <span className="modlib-cascade-text">
          <b>{m.manifest.name}</b> is required by <b>{cascade.names.join(', ')}</b> — {off ? `turn ${them} off` : `uninstall ${them}`} too?
        </span>
        <span className="modlib-cascade-btns">
          <button type="button" className={`btn sm ${off ? 'primary' : 'danger'}`} onClick={confirmCascade}>
            {off ? 'Turn all off' : 'Uninstall all'}
          </button>
          <button type="button" className="btn sm" onClick={() => setCascade(null)}>
            Cancel
          </button>
        </span>
      </div>
    );
  };

  /** Short "Needs Steam Core (not installed)" for an installed module whose hard deps are unmet. */
  const unmetHint = (m: InstalledModule): string | null => {
    const bad = Object.entries(m.manifest.requires || {})
      .map(([id, range]) => ({ id, range, st: requireStatus(modules.find((x) => x.id === id), range) }))
      .filter((x) => x.st.status !== 'ok');
    if (!bad.length) return null;
    return `Needs ${bad.map((b) => `${registryNameFor(b.id) || b.id} (${b.st.label})`).join(', ')}`;
  };

  const renderInstalledActions = (m: InstalledModule, inDetail: boolean) => {
    const rowBusy = busy[m.id];
    const armed = confirmUninstall === m.id;
    return (
      <div className={`modlib-actions ${inDetail ? 'in-detail' : ''}`} onClick={(e) => e.stopPropagation()}>
        {moduleHasUi(m) && (
          <button
            type="button"
            className="btn sm modlib-open-btn"
            disabled={!m.enabled}
            title={m.enabled ? `Open ${m.manifest.name} in a tab` : 'Turn the module on to open it'}
            onClick={() => onOpenModule(m.id)}
          >
            <Play size={11} /> Open
          </button>
        )}
        {m.updateAvailable && (
          <button
            type="button"
            className="btn sm primary"
            disabled={Boolean(rowBusy)}
            title={
              latestVersionOf(m)
                ? `Update to v${latestVersionOf(m)}${m.latestCommit ? ` (${shortSha(m.latestCommit)})` : ''}`
                : m.latestCommit
                  ? `Update to ${shortSha(m.latestCommit)}`
                  : 'Update'
            }
            onClick={() => void updateModule(m)}
          >
            {rowBusy === 'update' ? <Loader2 size={11} className="spin" /> : <Download size={11} />} Update
          </button>
        )}
        <Switch
          checked={m.enabled}
          busy={rowBusy === 'turn on' || rowBusy === 'turn off'}
          disabled={Boolean(rowBusy)}
          label={m.enabled ? `Turn ${m.manifest.name} off` : `Turn ${m.manifest.name} on`}
          onChange={(next) => void toggleEnabled(m, next)}
        />
        <span className="modlib-actions-sep" aria-hidden />
        <button
          type="button"
          className="mini-action-btn"
          title="Reload (restart its backend and open tabs)"
          aria-label="Reload module"
          disabled={Boolean(rowBusy) || !m.enabled}
          onClick={() => void reloadModule(m)}
        >
          <RotateCw size={11} className={rowBusy === 'reload' ? 'spin' : ''} />
        </button>
        <button
          type="button"
          className="mini-action-btn"
          title="Open module folder"
          aria-label="Open module folder"
          onClick={() => openFolder(m)}
        >
          <FolderOpen size={11} />
        </button>
        <button
          type="button"
          className={`mini-action-btn modlib-uninstall ${armed ? 'danger confirm-armed' : ''}`}
          title={armed ? 'Click again to uninstall' : m.source === 'local' ? 'Remove from Vice (your folder is kept)' : 'Uninstall (asks for confirmation)'}
          aria-label={armed ? 'Confirm uninstall' : 'Uninstall'}
          disabled={Boolean(rowBusy) && rowBusy !== 'uninstall'}
          onClick={() => uninstall(m)}
        >
          {rowBusy === 'uninstall' ? <Loader2 size={11} className="spin" /> : <Trash2 size={11} />}
          {armed ? <span>Sure?</span> : inDetail && <span>{m.source === 'local' ? 'Remove from Vice' : 'Uninstall'}</span>}
        </button>
      </div>
    );
  };

  // The cascade prompt shows in the detail panel when that module is open there, else in its row.
  const inDetailOnly = (m: InstalledModule) => selection?.kind === 'installed' && selection.id === m.id;

  const renderInstalledRow = (m: InstalledModule) => {
    const sel: Selection = { kind: 'installed', id: m.id };
    const isSel = selection?.kind === 'installed' && selection.id === m.id;
    const err = rowErrors[m.id];
    return (
      <div key={m.id} className={`modlib-row ${isSel ? 'is-selected' : ''} ${!m.enabled ? 'is-off' : ''}`} {...rowKeyProps(sel)}>
        <ModuleIcon id={m.id} iconUrl={m.iconUrl} size={34} />
        <div className="modlib-row-main">
          <div className="modlib-row-title">
            <span className="modlib-name">{m.manifest.name}</span>
            <span className="modlib-version">v{m.manifest.version}</span>
            <SourceBadge module={m} />
            {m.updateAvailable && (
              <span className="mod-chip is-update" title={m.latestCommit ? `New commit ${shortSha(m.latestCommit)}` : undefined}>
                {latestVersionOf(m) ? `v${latestVersionOf(m)} available` : 'update'}
              </span>
            )}
          </div>
          <div className="modlib-row-sub">
            <ModuleStateBadge module={m} />
            {m.manifest.author && <span className="modlib-author">{m.manifest.author}</span>}
            {m.manifest.description && <span className="modlib-desc">{m.manifest.description}</span>}
          </div>
          {!inDetailOnly(m) && renderCascade(m)}
          {err && (
            <div className="modlib-row-error" role="alert">
              <CircleAlert size={11} /> {err}
            </div>
          )}
          {!err && unmetHint(m) && (
            <div className="modlib-requires-hint is-unmet">
              <Link2 size={10} /> {unmetHint(m)}
            </div>
          )}
          {!err && !unmetHint(m) && m.state === 'crashed' && m.error && (
            <div className="modlib-row-error" title={m.error}>
              <CircleAlert size={11} /> {m.error.split('\n')[0]}
            </div>
          )}
        </div>
        {renderInstalledActions(m, false)}
      </div>
    );
  };

  const renderRegistryInstall = (r: RegistryModule, inDetail: boolean) => {
    const inst = installedFor(r);
    const key = `reg:${r.id}`;
    const rowBusy = busy[key];
    if (!registryValid(r) && !inst) {
      return (
        <div className={`modlib-actions ${inDetail ? 'in-detail' : ''}`} onClick={(e) => e.stopPropagation()}>
          <span className="mod-chip is-invalid" title={r.invalidReason || 'Not installable'}>
            <CircleAlert size={10} /> Not installable
          </span>
        </div>
      );
    }
    if (inst) {
      return (
        <div className={`modlib-actions ${inDetail ? 'in-detail' : ''}`} onClick={(e) => e.stopPropagation()}>
          <span className="mod-chip is-installed">
            <Check size={10} /> Installed
          </span>
          {moduleHasUi(inst) && inst.enabled && (
            <button type="button" className="btn sm" onClick={() => onOpenModule(inst.id)}>
              <Play size={11} /> Open
            </button>
          )}
        </div>
      );
    }
    return (
      <div className={`modlib-actions ${inDetail ? 'in-detail' : ''}`} onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          className="btn sm primary"
          disabled={Boolean(rowBusy) || !api}
          title={`Install from ${prettyRepo(r.repo)}${r.ref ? ` (${r.ref})` : ''}`}
          onClick={() =>
            void openInstall({
              repo: r.repo,
              ref: r.ref,
              title: r.name,
              iconUrl: isWebUrl(r.icon) ? r.icon : undefined,
              mode: 'install',
            })
          }
        >
          {rowBusy || (installModal && installModal.repo === r.repo) ? <Loader2 size={11} className="spin" /> : <Download size={11} />}
          {rowBusy ? 'Installing…' : 'Install'}
        </button>
      </div>
    );
  };

  const renderRegistryRow = (r: RegistryModule) => {
    const sel: Selection = { kind: 'registry', id: r.id };
    const isSel = selection?.kind === 'registry' && selection.id === r.id;
    const err = rowErrors[`reg:${r.id}`];
    const valid = registryValid(r);
    return (
      <div
        key={`${r.id}|${r.repo}`}
        className={`modlib-row ${isSel ? 'is-selected' : ''} ${valid ? '' : 'is-invalid'}`}
        {...rowKeyProps(sel)}
      >
        <ModuleIcon id={r.id} iconUrl={isWebUrl(r.icon) ? r.icon : undefined} size={34} />
        <div className="modlib-row-main">
          <div className="modlib-row-title">
            <span className="modlib-name">{r.name}</span>
            {r.version && <span className="modlib-version">v{r.version}</span>}
            {r.author && <span className="modlib-author">by {r.author}</span>}
            <OriginBadge entry={r} />
            {registryStars(r) !== undefined && (
              <span className="modlib-stars" title={`${registryStars(r)} GitHub stars`}>
                <Star size={10} /> {compactCount(registryStars(r)!)}
              </span>
            )}
            {valid && <PermissionIcons permissions={registryPermissions(r)} />}
          </div>
          <div className="modlib-row-sub">
            {valid ? (
              r.description && <span className="modlib-desc">{r.description}</span>
            ) : (
              <span className="modlib-invalid-reason" title={r.invalidReason}>
                <CircleAlert size={11} /> {r.invalidReason || "The repository's vice-module.json is missing or invalid."}
              </span>
            )}
          </div>
          {valid && Object.keys(r.manifest?.requires || {}).length > 0 && (
            <div className="modlib-requires-hint" title="Installed automatically with this module">
              <Link2 size={10} /> Requires{' '}
              {Object.keys(r.manifest!.requires!)
                .map((id) => registryNameFor(id) || id)
                .join(', ')}
            </div>
          )}
          {(r.tags?.length || 0) > 0 && (
            <div className="modlib-tags">
              {r.tags!.slice(0, 5).map((t) => (
                <button
                  key={t}
                  type="button"
                  className="mod-tag"
                  title={`Filter by “${t}”`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setQuery(t);
                  }}
                >
                  {t}
                </button>
              ))}
            </div>
          )}
          {busy[`reg:${r.id}`] && (
            <div className="modlib-row-progress">
              <Loader2 size={11} className="spin" /> Cloning and installing dependencies — this can take a minute…
            </div>
          )}
          {err && (
            <div className="modlib-row-error" role="alert">
              <CircleAlert size={11} /> {err}
            </div>
          )}
        </div>
        {renderRegistryInstall(r, false)}
      </div>
    );
  };

  const renderDetail = () => {
    if (selectedInstalled) {
      const m = selectedInstalled;
      const man = m.manifest;
      const repoUrl = m.repo || man.repository;
      return (
        <>
          <div className="modlib-detail-head">
            <ModuleIcon id={m.id} iconUrl={m.iconUrl} size={44} />
            <div className="modlib-detail-titles">
              <div className="modlib-detail-name">{man.name}</div>
              <div className="modlib-detail-meta">
                <span>v{man.version}</span>
                {man.author && <span>{man.author}</span>}
                <SourceBadge module={m} />
              </div>
            </div>
          </div>
          {renderInstalledActions(m, true)}
          {renderCascade(m)}
          {rowErrors[m.id] && (
            <div className="modlib-inline-error" role="alert">
              <CircleAlert size={12} /> {rowErrors[m.id]}
            </div>
          )}
          {m.error && (
            <div className="modlib-detail-section">
              <div className="modlib-detail-label">Last error</div>
              <pre className="modlib-error-pre">{m.error}</pre>
            </div>
          )}
          <div className="modlib-detail-section">
            <div className="modlib-detail-label">About</div>
            <p className="modlib-detail-desc">{man.description || 'No description.'}</p>
          </div>
          <div className="modlib-detail-section">
            <div className="modlib-detail-label">Details</div>
            <dl className="modlib-kv">
              <dt>Status</dt>
              <dd>
                <ModuleStateBadge module={m} />
              </dd>
              <dt>ID</dt>
              <dd>
                <code>{m.id}</code>
              </dd>
              {repoUrl && (
                <>
                  <dt>Repository</dt>
                  <dd>
                    {isWebUrl(repoUrl) ? (
                      <button type="button" className="modlib-link" onClick={() => openExternal(repoUrl)} title={repoUrl}>
                        {prettyRepo(repoUrl)} <ArrowUpRight size={11} />
                      </button>
                    ) : (
                      <code>{repoUrl}</code>
                    )}
                  </dd>
                </>
              )}
              {m.commit && (
                <>
                  <dt>Commit</dt>
                  <dd>
                    <code>{shortSha(m.commit)}</code>
                    {m.updateAvailable && (m.latestCommit || latestVersionOf(m)) && (
                      <span className="modlib-muted">
                        {' '}
                        → {latestVersionOf(m) ? `v${latestVersionOf(m)} ` : ''}
                        {m.latestCommit ? shortSha(m.latestCommit) : ''} available
                      </span>
                    )}
                  </dd>
                </>
              )}
              <dt>Folder</dt>
              <dd>
                <button type="button" className="modlib-link mono" onClick={() => openFolder(m)} title="Open folder">
                  {m.dir}
                </button>
              </dd>
              <dt>Provides</dt>
              <dd>
                {[man.ui ? 'Tab UI' : null, man.backend ? 'Background process' : null].filter(Boolean).join(' · ') ||
                  'Nothing to run'}
              </dd>
              {man.backgroundStart && man.backend && (
                <>
                  <dt>Background</dt>
                  <dd>Runs in background (starts with Vice)</dd>
                </>
              )}
              {Object.keys(man.requires || {}).length > 0 && (
                <>
                  <dt>Requires</dt>
                  <dd>
                    <RequiresList requires={man.requires} installed={modules} nameFor={registryNameFor} />
                  </dd>
                </>
              )}
              {localDependents(m.id, modules).length > 0 && (
                <>
                  <dt>Required by</dt>
                  <dd>{localDependents(m.id, modules).map((d) => `${d.name}${d.enabled ? '' : ' (off)'}`).join(', ')}</dd>
                </>
              )}
              {(man.uses?.length || 0) > 0 && (
                <>
                  <dt>Works with</dt>
                  <dd>
                    <WorksWith uses={man.uses} installed={modules} />
                  </dd>
                </>
              )}
              {man.engines?.vice && (
                <>
                  <dt>Vice</dt>
                  <dd>Vice {man.engines.vice}</dd>
                </>
              )}
              <dt>Installed</dt>
              <dd>{m.installedAt ? new Date(m.installedAt).toLocaleString() : '—'}</dd>
            </dl>
          </div>
          {m.titlebar && (
            <div className="modlib-detail-section">
              <div className="modlib-detail-label">Title bar</div>
              <div className="modlib-titlebar-row">
                {m.titlebar.iconUrl && <img src={m.titlebar.iconUrl} alt="" className="modlib-titlebar-icon" />}
                <span>Pinned to the title bar</span>
                <Switch
                  checked={!m.titlebar.hidden}
                  label="Pinned to the title bar"
                  onChange={(next) =>
                    runRow(m.id, next ? 'pin it to the title bar' : 'unpin it from the title bar', () =>
                      api!.setTitlebarHidden(m.id, !next)
                    )
                  }
                />
              </div>
            </div>
          )}
          <div className="modlib-detail-section">
            <div className="modlib-detail-label">Permissions</div>
            <PermissionList permissions={man.permissions} />
          </div>
          <div className="modlib-trust">
            <ShieldAlert size={13} />
            <span>{TRUST_NOTE}</span>
          </div>
        </>
      );
    }
    if (selectedRegistry) {
      const r = selectedRegistry;
      const inst = installedFor(r);
      const key = `reg:${r.id}`;
      return (
        <>
          <div className="modlib-detail-head">
            <ModuleIcon id={r.id} iconUrl={isWebUrl(r.icon) ? r.icon : undefined} size={44} />
            <div className="modlib-detail-titles">
              <div className="modlib-detail-name">{r.name}</div>
              <div className="modlib-detail-meta">
                {r.version && <span>v{r.version}</span>}
                <OriginBadge entry={r} />
                {registryStars(r) !== undefined && (
                  <span className="modlib-stars">
                    <Star size={10} /> {compactCount(registryStars(r)!)}
                  </span>
                )}
                {registryUpdatedAt(r) > 0 && (
                  <span>Updated {new Date(registryUpdatedAt(r)).toLocaleDateString()}</span>
                )}
                {r.ref && <span className="mod-chip">{r.ref}</span>}
              </div>
            </div>
          </div>
          <div className="modlib-published">
            Published by <b>{r.author || 'an unknown author'}</b> ·{' '}
            {isWebUrl(r.repo) ? (
              <button type="button" className="modlib-link" onClick={() => openExternal(r.repo)} title={r.repo}>
                {prettyRepo(r.repo)} <ArrowUpRight size={11} />
              </button>
            ) : (
              <code>{r.repo}</code>
            )}
            <div className="modlib-muted">
              Details below come from the author's repository (vice-module.json).
              {registryOrigin(r) === 'community' &&
                ' Found via the GitHub topic “vice-module” — not reviewed by the Vice maintainers.'}
            </div>
          </div>
          {!registryValid(r) && (
            <div className="modlib-inline-error" role="alert">
              <CircleAlert size={12} />{' '}
              {r.invalidReason || "The repository's vice-module.json is missing or invalid."} This module can't be
              installed until the author fixes it.
            </div>
          )}
          {renderRegistryInstall(r, true)}
          {busy[key] && (
            <div className="modlib-row-progress">
              <Loader2 size={11} className="spin" /> Cloning and installing dependencies — this can take a minute…
            </div>
          )}
          {rowErrors[key] && (
            <div className="modlib-inline-error" role="alert">
              <CircleAlert size={12} /> {rowErrors[key]}
            </div>
          )}
          <div className="modlib-detail-section">
            <div className="modlib-detail-label">About</div>
            <p className="modlib-detail-desc">{r.description || 'No description.'}</p>
          </div>
          {(r.tags?.length || 0) > 0 && (
            <div className="modlib-detail-section">
              <div className="modlib-detail-label">Tags</div>
              <div className="modlib-tags">
                {r.tags!.map((t) => (
                  <button key={t} type="button" className="mod-tag" onClick={() => setQuery(t)}>
                    {t}
                  </button>
                ))}
              </div>
            </div>
          )}
          {((r.manifest?.uses?.length || 0) > 0 || r.manifest?.backgroundStart || Object.keys(r.manifest?.requires || {}).length > 0) && (
            <div className="modlib-detail-section">
              <div className="modlib-detail-label">Details</div>
              <dl className="modlib-kv">
                {Object.keys(r.manifest?.requires || {}).length > 0 && (
                  <>
                    <dt>Requires</dt>
                    <dd>
                      <RequiresList requires={r.manifest?.requires} installed={modules} nameFor={registryNameFor} planning={!inst} />
                    </dd>
                  </>
                )}
                {r.manifest?.backgroundStart && (
                  <>
                    <dt>Background</dt>
                    <dd>Runs in background (starts with Vice)</dd>
                  </>
                )}
                {(r.manifest?.uses?.length || 0) > 0 && (
                  <>
                    <dt>Works with</dt>
                    <dd>
                      <WorksWith uses={r.manifest?.uses} installed={modules} />
                    </dd>
                  </>
                )}
              </dl>
            </div>
          )}
          <div className="modlib-detail-section">
            <div className="modlib-detail-label">Permissions</div>
            {inst ? (
              <PermissionList permissions={inst.manifest.permissions} />
            ) : registryValid(r) ? (
              <>
                <PermissionList permissions={registryPermissions(r)} />
                <div className="modlib-muted">Vice shows these again and asks you to confirm when you install.</div>
              </>
            ) : (
              <div className="modlib-muted">Unknown — the manifest couldn't be read.</div>
            )}
          </div>
          <div className="modlib-trust">
            <ShieldAlert size={13} />
            <span>{TRUST_NOTE}</span>
          </div>
        </>
      );
    }
    return null;
  };

  const renderSkeleton = () => (
    <div className="modlib-list" aria-busy>
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="modlib-row is-skeleton">
          <span className="modlib-skel-icon" />
          <div className="modlib-row-main">
            <span className="modlib-skel-line" style={{ width: `${38 + i * 9}%` }} />
            <span className="modlib-skel-line sm" style={{ width: `${62 - i * 7}%` }} />
          </div>
        </div>
      ))}
    </div>
  );

  const originChips = (
    <div className="modlib-origin-chips" role="radiogroup" aria-label="Filter by source">
      {(
        [
          ['all', 'All', originCounts.all],
          ['listed', 'Trusted', originCounts.listed],
          ['community', 'Community', originCounts.community],
        ] as Array<[OriginFilter, string, number]>
      ).map(([key, label, count]) => (
        <button
          key={key}
          type="button"
          role="radio"
          aria-checked={originFilter === key}
          className={`mod-filter-chip ${originFilter === key ? 'active' : ''}`}
          onClick={() => setOriginFilter(key)}
        >
          {label}
          <span className="mod-filter-count">{count}</span>
        </button>
      ))}
    </div>
  );

  let list: React.ReactNode;
  if (!api) {
    list = (
      <ModuleNotice
        icon={<Blocks size={22} />}
        title="Modules aren't available in this build"
        body="Update Vice to the latest version to install and run modules."
      />
    );
  } else if (view === 'installed') {
    if (!modulesLoaded) list = renderSkeleton();
    else if (modules.length === 0)
      list = (
        <ModuleNotice
          icon={<Blocks size={22} />}
          title="No modules yet"
          body="Modules add new tabs and tools to Vice — built by the community or by you."
        >
          <button type="button" className="btn sm primary" onClick={() => setView('browse')}>
            <Search size={12} /> Browse modules
          </button>
          <button type="button" className="btn sm" onClick={() => void addLocal('local')}>
            <FolderOpen size={12} /> Load local folder
          </button>
          <button type="button" className="btn sm" onClick={() => void addLocal('create')}>
            <WandSparkles size={12} /> New module…
          </button>
        </ModuleNotice>
      );
    else if (installedList.length === 0)
      list = <ModuleNotice icon={<Search size={20} />} title={`No installed modules match “${query.trim()}”`} />;
    else list = <div className="modlib-list">{installedList.map(renderInstalledRow)}</div>;
  } else if (view === 'browse') {
    if (registryLoading && !registry) list = renderSkeleton();
    else if (registryError && !(registry?.modules.length))
      list = (
        <ModuleNotice
          tone="warning"
          icon={<CircleAlert size={22} />}
          title="Couldn't load the module list"
          detail={registryError}
        >
          <button type="button" className="btn sm primary" onClick={() => void loadRegistry(true)}>
            <RefreshCw size={12} /> Retry
          </button>
          <button type="button" className="btn sm" onClick={() => setGitOpen(true)}>
            <GitBranch size={12} /> Add from Git URL…
          </button>
        </ModuleNotice>
      );
    else if (!registry || registry.modules.length === 0)
      list = (
        <ModuleNotice
          icon={<Blocks size={22} />}
          title="The community list is empty"
          body="Know a module? Install it directly from its git URL."
        >
          <button type="button" className="btn sm" onClick={() => void loadRegistry(true)}>
            <RefreshCw size={12} /> Refresh
          </button>
          <button type="button" className="btn sm primary" onClick={() => setGitOpen(true)}>
            <GitBranch size={12} /> Add from Git URL…
          </button>
        </ModuleNotice>
      );
    else if (registryList.length === 0)
      list = (
        <>
          {originChips}
          <ModuleNotice
            icon={<Search size={20} />}
            title={
              q
                ? `No modules match “${query.trim()}”`
                : originFilter === 'community'
                  ? 'No community modules yet'
                  : 'No modules here yet'
            }
          />
        </>
      );
    else
      list = (
        <>
          {originChips}
          {registryError && (
            <div className="modlib-inline-error">
              <CircleAlert size={12} /> {registryError}
            </div>
          )}
          <div className="modlib-list">{registryList.map(renderRegistryRow)}</div>
          {invalidCount > 0 && (
            <button
              type="button"
              className="modlib-link modlib-invalid-toggle"
              aria-pressed={showInvalid}
              onClick={() => setShowInvalid((v) => !v)}
            >
              {showInvalid ? 'Hide' : 'Show'} invalid ({invalidCount})
            </button>
          )}
        </>
      );
  } else {
    // updates
    list = (
      <>
        <div className="modlib-updates-bar">
          <span>
            {checkingUpdates
              ? 'Checking repositories for new commits…'
              : updatesError
                ? updatesError
                : updatesCheckedAt
                  ? `Checked ${new Date(updatesCheckedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                  : hasGitModules
                    ? 'Not checked yet'
                    : 'Only modules installed from git can be updated.'}
          </span>
          <button type="button" className="btn sm" disabled={checkingUpdates || !hasGitModules} onClick={() => void checkUpdates()}>
            <RefreshCw size={12} className={checkingUpdates ? 'spin' : ''} /> Check now
          </button>
        </div>
        {updatesList.length === 0 ? (
          <ModuleNotice
            icon={checkingUpdates ? <Loader2 size={20} className="spin" /> : <Check size={22} />}
            title={checkingUpdates ? 'Checking…' : "Everything's up to date"}
          />
        ) : (
          <div className="modlib-list">{updatesList.map(renderInstalledRow)}</div>
        )}
      </>
    );
  }

  // ---- strip actions ----
  const tabbarSlot = useTabbarActionsSlot(!hidden && Boolean(tabbarSlotId), tabbarSlotId);

  return (
    <div
      ref={rootRef}
      className={`terminal-pane modlib ${focused ? 'focused' : ''} pane-headless ${hasDetail ? 'has-detail' : ''}`}
      onMouseDown={() => {
        if (leafId) onFocus(leafId);
      }}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
          e.preventDefault();
          searchRef.current?.focus();
          searchRef.current?.select();
        } else if (e.key === 'Escape' && hasDetail && !gitOpen && !installModal) {
          setSelection(null);
        }
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('application/x-termdesk-session') || !leafId) return;
        e.preventDefault();
        const el = rootRef.current;
        if (!el) return;
        const r = el.getBoundingClientRect();
        const relX = (e.clientX - r.left) / Math.max(1, r.width);
        const relY = (e.clientY - r.top) / Math.max(1, r.height);
        const d = { left: relX, right: 1 - relX, top: relY, bottom: 1 - relY };
        const min = Math.min(d.left, d.right, d.top, d.bottom);
        const zone: DockDropZone =
          min > 0.26 ? 'center' : ((Object.keys(d) as Array<keyof typeof d>).find((k) => d[k] === min) as DockDropZone);
        if (zone !== dropZone) setDropZone(zone);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropZone(null);
      }}
      onDrop={(e) => {
        const dragged = e.dataTransfer.getData('application/x-termdesk-session');
        const zone = dropZone;
        setDropZone(null);
        if (!dragged || !leafId || !zone) return;
        e.preventDefault();
        if (dragged !== tabId) onDockDrop(dragged, leafId, zone);
      }}
    >
      {tabbarSlot && (
        <PaneTabbarCluster slot={tabbarSlot}>
          <button
            type="button"
            className="icon-btn sm"
            title="Refresh module list"
            aria-label="Refresh module list"
            disabled={!api}
            onClick={() => void refreshAll()}
          >
            <RefreshCw size={13} />
          </button>
          <button
            type="button"
            className="icon-btn sm"
            title="Close Module Library"
            aria-label="Close Module Library"
            onClick={() => onClose(tabId)}
          >
            <X size={13} />
          </button>
        </PaneTabbarCluster>
      )}

      <header className="modlib-top">
        <div className="modlib-top-row">
          <div className="modlib-heading">
            <span className="modlib-heading-icon">
              <Blocks size={16} />
            </span>
            <div>
              <h2>Modules</h2>
              <p>
                {modulesLoaded && api
                  ? `${modules.length} installed${updateCount ? ` · ${updateCount} update${updateCount > 1 ? 's' : ''}` : ''}`
                  : 'Extend Vice with tabs and tools'}
              </p>
            </div>
          </div>
          <div className="modlib-top-actions">
            <button
              type="button"
              className={`btn sm ${gitOpen ? 'active' : ''}`}
              disabled={!api}
              aria-expanded={gitOpen}
              onClick={() => {
                setGitOpen((v) => !v);
                setGitError(null);
                window.setTimeout(() => gitUrlRef.current?.focus(), 20);
              }}
            >
              <GitBranch size={12} /> <span className="modlib-btn-label">Add from Git URL…</span>
            </button>
            <button type="button" className="btn sm" disabled={!api || topBusy !== null} onClick={() => void addLocal('local')}>
              {topBusy === 'local' ? <Loader2 size={12} className="spin" /> : <FolderOpen size={12} />}
              <span className="modlib-btn-label">Load local folder</span>
            </button>
            <button type="button" className="btn sm" disabled={!api || topBusy !== null} onClick={() => void addLocal('create')}>
              {topBusy === 'create' ? <Loader2 size={12} className="spin" /> : <PackagePlus size={12} />}
              <span className="modlib-btn-label">New module…</span>
            </button>
          </div>
        </div>

        {gitOpen && (
          <form
            className="modlib-git-form"
            onSubmit={(e) => {
              e.preventDefault();
              void submitGit();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !gitBusy) {
                e.stopPropagation();
                setGitOpen(false);
              }
            }}
          >
            <div className="modlib-git-inputs">
              <label className="modlib-field grow">
                <span>Repository URL</span>
                <input
                  ref={gitUrlRef}
                  value={gitUrl}
                  disabled={gitBusy}
                  spellCheck={false}
                  placeholder="https://github.com/name/my-module.git"
                  onChange={(e) => setGitUrl(e.target.value)}
                />
              </label>
              <label className="modlib-field ref">
                <span>Branch / tag (optional)</span>
                <input
                  value={gitRef}
                  disabled={gitBusy}
                  spellCheck={false}
                  placeholder="main"
                  onChange={(e) => setGitRef(e.target.value)}
                />
              </label>
              <div className="modlib-git-btns">
                <button type="submit" className="btn sm primary" disabled={gitBusy || !gitUrl.trim() || Boolean(installModal)}>
                  {gitBusy ? <Loader2 size={12} className="spin" /> : <Download size={12} />}
                  {gitBusy ? 'Installing…' : 'Review & install'}
                </button>
                <button type="button" className="btn sm" disabled={gitBusy} onClick={() => setGitOpen(false)}>
                  Cancel
                </button>
              </div>
            </div>
            {gitBusy ? (
              <div className="modlib-row-progress">
                <Loader2 size={11} className="spin" /> Cloning and installing dependencies — this can take a minute.
              </div>
            ) : gitError ? (
              <div className="modlib-inline-error" role="alert">
                <CircleAlert size={12} /> {gitError}
              </div>
            ) : (
              <div className="modlib-git-note">
                <ShieldAlert size={12} /> {TRUST_NOTE}
              </div>
            )}
          </form>
        )}

        <div className="modlib-top-row">
          <label className="modlib-search">
            <Search size={13} />
            <input
              ref={searchRef}
              value={query}
              placeholder={view === 'browse' ? 'Search the community list…' : 'Search modules…'}
              aria-label="Search modules"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && query) {
                  e.stopPropagation();
                  setQuery('');
                }
              }}
            />
            {query && (
              <button type="button" className="modlib-search-clear" aria-label="Clear search" onClick={() => setQuery('')}>
                <X size={11} />
              </button>
            )}
          </label>
          <div className="modlib-seg" role="tablist" aria-label="Module views">
            {(
              [
                ['installed', 'Installed', modulesLoaded ? modules.length : null],
                ['browse', 'Browse', null],
                ['updates', 'Updates', updateCount || null],
              ] as Array<[LibraryView, string, number | null]>
            ).map(([key, label, count]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={view === key}
                className={`modlib-seg-btn ${view === key ? 'active' : ''}`}
                onClick={() => setView(key)}
                onKeyDown={(e) => {
                  const order: LibraryView[] = ['installed', 'browse', 'updates'];
                  const i = order.indexOf(key);
                  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                    e.preventDefault();
                    const next = order[(i + (e.key === 'ArrowRight' ? 1 : 2)) % 3];
                    setView(next);
                    (e.currentTarget.parentElement?.children[order.indexOf(next)] as HTMLElement | undefined)?.focus();
                  }
                }}
              >
                {label}
                {count !== null && (
                  <span className={`modlib-seg-count ${key === 'updates' ? 'is-accent' : ''}`}>{count}</span>
                )}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="btn sm modlib-refresh"
            title="Reload installed modules, the module list and check for updates"
            disabled={!api || checkingUpdates || registryLoading}
            onClick={() => void refreshAll()}
          >
            <RefreshCw size={12} className={checkingUpdates || registryLoading ? 'spin' : ''} />
            {checkingUpdates || registryLoading ? 'Checking…' : 'Refresh'}
          </button>
        </div>
      </header>

      {notice && (
        <div className={`modlib-notice ${notice.ok ? 'ok' : 'err'}`} role="status">
          {notice.ok ? <Check size={12} /> : <CircleAlert size={12} />}
          <span>{notice.text}</span>
          <button type="button" className="icon-btn sm" aria-label="Dismiss" onClick={() => setNotice(null)}>
            <X size={11} />
          </button>
        </div>
      )}

      <div className="modlib-body">
        <div className="modlib-main">
          {list}
          {view === 'browse' && api && (
            <div className={`modlib-publish ${publishOpen ? 'open' : ''}`}>
              <button
                type="button"
                className="modlib-publish-head"
                aria-expanded={publishOpen}
                onClick={() => setPublishOpen((v) => !v)}
              >
                <BookOpen size={12} /> How to publish a module
                <ChevronDown size={12} className="modlib-publish-caret" />
              </button>
              {publishOpen && (
                <div className="modlib-publish-body">
                  <p>Create a public GitHub repo with <code>vice-module.json</code> at the root, then:</p>
                  <ul>
                    <li>
                      <b>Publish</b> — add the <code>vice-module</code> topic to the repo (GitHub → repo → ⚙ next to
                      About → Topics). It shows up here under <b>Community</b> within the hour. No approval needed.
                    </li>
                    <li>
                      <b>Get the ✓ Trusted badge</b> (optional) — open a PR adding{' '}
                      <code>{'{ "repo": "https://github.com/you/your-module" }'}</code> to{' '}
                      <code>modules/registry.json</code> in the Vice repo. Trusted modules are reviewed by the
                      Vice maintainers.
                    </li>
                  </ul>
                  <button type="button" className="modlib-link" onClick={() => openExternal(PUBLISH_DOCS_URL)}>
                    Read the module guide <ArrowUpRight size={11} />
                  </button>
                </div>
              )}
            </div>
          )}
          {view === 'browse' && registry?.source && (
            <div className="modlib-source" title={registry.source}>
              <Info size={11} /> List from{' '}
              {isWebUrl(registry.source) ? (
                <button type="button" className="modlib-link" onClick={() => openExternal(registry.source)}>
                  {prettyRepo(registry.source)}
                </button>
              ) : (
                <span>{registry.source}</span>
              )}
              {registry.fetchedAt ? ` · ${new Date(registry.fetchedAt).toLocaleString()}` : ''}
              <button
                type="button"
                className="modlib-link"
                disabled={registryLoading}
                onClick={() => void loadRegistry(true)}
              >
                <RefreshCw size={10} className={registryLoading ? 'spin' : ''} /> Refresh
              </button>
            </div>
          )}
        </div>
        {hasDetail && (
          <aside className="modlib-detail" aria-label="Module details">
            <button
              type="button"
              className="icon-btn sm modlib-detail-close"
              title="Close details (Esc)"
              aria-label="Close details"
              onClick={() => setSelection(null)}
            >
              <X size={13} />
            </button>
            {renderDetail()}
          </aside>
        )}
      </div>

      {installModal && (
        <ModuleInstallModal
          state={installModal}
          onToggleOptional={(id) =>
            setInstallModal((cur) =>
              cur
                ? {
                    ...cur,
                    optional: cur.optional.includes(id) ? cur.optional.filter((x) => x !== id) : [...cur.optional, id],
                  }
                : cur
            )
          }
          onInstall={() => void runInstallPlan()}
          onCancel={() => {
            planSeq.current++;
            setInstallModal(null);
          }}
          onRetry={() => {
            const st = installModal;
            void openInstall({ repo: st.repo, ref: st.ref, title: st.title, iconUrl: st.iconUrl, mode: st.mode, updateId: st.updateId });
          }}
        />
      )}

      {dropZone && (
        <div className={`dock-zone-preview zone-${dropZone}`}>
          <span className="dock-zone-label">{dropZone === 'center' ? 'Move Here' : `Dock ${dropZone[0].toUpperCase()}${dropZone.slice(1)}`}</span>
        </div>
      )}
    </div>
  );
};

export const ModuleLibrary = React.memo(ModuleLibraryInner);

