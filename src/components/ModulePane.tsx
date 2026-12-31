import React, { createElement, useCallback, useEffect, useRef, useState } from 'react';
import { hk } from '../shared/keys';
import {
  Blocks,
  Bug,
  CircleAlert,
  Ellipsis,
  FolderOpen,
  Loader2,
  Maximize2,
  Minimize2,
  Power,
  Puzzle,
  RotateCw,
  X,
} from 'lucide-react';
import type {
  InstalledModule,
  ModulesAPI,
  ModuleViewInfo,
  TermDeskAPI,
  ViceModuleRuntimeState,
} from '../shared/types';
import type { DockDropZone } from '../shared/dockTree';
import { stripModuleOpErrorTag } from '../shared/moduleErrors';
import {
  PaneMenuButton,
  PaneTabbarCluster,
  useTabbarActionsSlot,
  type PaneMenuItem,
} from './TerminalPane';
import './modules.css';

/* ----------------------------------------------------------------------------
   Shared helpers (used by App, Sidebar, CommandPalette and the Library)
   ---------------------------------------------------------------------------- */

/** The modules API, or null when this build / client (remote phone stub...) does not have it. */
export function getModulesApi(): ModulesAPI | null {
  try {
    const api = (window.termdesk as Partial<TermDeskAPI> | undefined)?.modules;
    return api && typeof api.list === 'function' ? api : null;
  } catch {
    return null;
  }
}

/** Strips Electron's "Error invoking remote method 'x': Error: " prefix (and the error-code tag) from IPC errors. */
export function moduleErrorText(err: unknown, fallback = 'Something went wrong'): string {
  const raw = stripModuleOpErrorTag(err instanceof Error ? err.message : typeof err === 'string' ? err : '');
  const clean = raw.replace(/^Error invoking remote method '[^']+':\s*/, '').replace(/^Error:\s*/, '');
  return clean.trim() || fallback;
}

export function moduleHasUi(m: InstalledModule | undefined | null): boolean {
  return Boolean(m?.manifest?.ui?.entry);
}

export function moduleTitle(m: InstalledModule | undefined | null, fallbackId = ''): string {
  return m?.manifest?.ui?.title || m?.manifest?.name || m?.id || fallbackId;
}

export const MODULE_STATE_LABEL: Record<ViceModuleRuntimeState, string> = {
  stopped: 'Stopped',
  starting: 'Starting…',
  running: 'Running',
  crashed: 'Crashed',
};

/** Runtime state as shown to people (a disabled module is "Off", a UI-only module never "runs"). */
export function moduleStateKey(m: InstalledModule): ViceModuleRuntimeState | 'off' | 'idle' {
  if (!m.enabled) return 'off';
  if (m.state === 'stopped' && !m.manifest.backend) return 'idle';
  return m.state;
}

export function moduleStateLabel(m: InstalledModule): string {
  const k = moduleStateKey(m);
  if (k === 'off') return 'Off';
  if (k === 'idle') return 'Ready';
  return MODULE_STATE_LABEL[k];
}

const MODULE_TINTS = [
  'var(--accent-primary)',
  'var(--accent-agy)',
  'var(--accent-codex)',
  'var(--accent-claude)',
  'var(--accent-shell)',
];

/** Stable per-module accent (theme token) for the fallback puzzle badge. */
export function moduleTint(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return MODULE_TINTS[Math.abs(h) % MODULE_TINTS.length];
}

/**
 * Module icon tile: the module's own icon (vice-module://…) or, when it has none / fails to load,
 * a puzzle-piece glyph on a solid badge (same style as the tool badges). `children` is rendered
 * inside the tile (e.g. a tab status dot).
 */
export const ModuleIcon: React.FC<{
  id: string;
  iconUrl?: string;
  size?: number;
  className?: string;
  title?: string;
  children?: React.ReactNode;
}> = ({ id, iconUrl, size = 18, className = '', title, children }) => {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [iconUrl]);
  const showImg = Boolean(iconUrl) && !broken;
  return (
    <span
      className={`module-icon ${showImg ? 'has-img' : 'is-glyph'} ${className}`}
      style={{ '--mod-tint': moduleTint(id), '--mod-size': `${size}px` } as React.CSSProperties}
      title={title}
      aria-hidden={title ? undefined : true}
    >
      {showImg ? (
        <img src={iconUrl} alt="" draggable={false} onError={() => setBroken(true)} />
      ) : (
        <Puzzle />
      )}
      {children}
    </span>
  );
};

/** Small dot + label for a module's runtime state. */
export const ModuleStateBadge: React.FC<{ module: InstalledModule; compact?: boolean }> = ({
  module,
  compact,
}) => {
  const key = moduleStateKey(module);
  const label = moduleStateLabel(module);
  return (
    <span className={`mod-state mod-st-${key}`} title={module.error || label}>
      <span className="mod-state-dot" />
      {!compact && <span className="mod-state-label">{label}</span>}
    </span>
  );
};

/* ----------------------------------------------------------------------------
   Module pane (<webview> tab)
   ---------------------------------------------------------------------------- */

interface WebviewElement extends HTMLElement {
  reload(): void;
  openDevTools(): void;
  insertCSS(css: string): Promise<string>;
  removeInsertedCSS(key: string): Promise<void>;
  executeJavaScript(code: string): Promise<unknown>;
}

const ZONE_LABELS: Record<DockDropZone, string> = {
  left: 'Dock Left',
  right: 'Dock Right',
  top: 'Dock Top',
  bottom: 'Dock Bottom',
  center: 'Move Here',
};

function computeDropZone(e: React.DragEvent, el: HTMLElement): DockDropZone {
  const rect = el.getBoundingClientRect();
  const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
  const relY = (e.clientY - rect.top) / Math.max(1, rect.height);
  const dLeft = relX;
  const dRight = 1 - relX;
  const dTop = relY;
  const dBottom = 1 - relY;
  const minEdge = Math.min(dLeft, dRight, dTop, dBottom);
  if (minEdge > 0.26) return 'center';
  if (minEdge === dLeft) return 'left';
  if (minEdge === dRight) return 'right';
  if (minEdge === dTop) return 'top';
  return 'bottom';
}

const TAB_DRAG_TYPE = 'application/x-termdesk-session';

/** Centered state card shown instead of / over the module UI. */
export const ModuleNotice: React.FC<{
  icon?: React.ReactNode;
  tone?: 'neutral' | 'danger' | 'warning';
  title: string;
  body?: React.ReactNode;
  detail?: string;
  overlay?: boolean;
  children?: React.ReactNode;
}> = ({ icon, tone = 'neutral', title, body, detail, overlay, children }) => (
  <div className={`module-notice-wrap ${overlay ? 'is-overlay' : ''}`}>
    <div className={`module-notice tone-${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>
      {icon && <div className="module-notice-icon">{icon}</div>}
      <div className="module-notice-title">{title}</div>
      {body && <div className="module-notice-body">{body}</div>}
      {detail && <pre className="module-notice-detail">{detail}</pre>}
      {children && <div className="module-notice-actions">{children}</div>}
    </div>
  </div>
);

interface ModulePaneProps {
  tabId: string;
  moduleId: string;
  /** Companion context, passed to the page as ?cwd=…&session=… */
  context?: { cwd?: string; sessionId?: string };
  module: InstalledModule | undefined;
  /** False until the first modules.list() answered. */
  modulesLoaded: boolean;
  /** Group this tab is the active tab of ('' while it sits in the background). */
  leafId: string;
  hidden: boolean;
  focused: boolean;
  canZoom: boolean;
  isZoomed: boolean;
  /** Group strip slot the actions portal into (visible panes only). */
  tabbarSlotId?: string;
  /** `:root{--bg-root:…}` block injected into the guest so modules can look native. */
  themeCss: string;
  themeMode: 'light' | 'dark';
  onFocus: (leafId: string) => void;
  onClose: (tabId: string) => void;
  onToggleZoom: (leafId: string) => void;
  onDockDrop: (draggedId: string, targetLeafId: string, zone: DockDropZone) => void;
  onOpenLibrary: (moduleId?: string) => void;
  onViewInfo?: (tabId: string, info: ModuleViewInfo | null) => void;
}

const ModulePaneInner: React.FC<ModulePaneProps> = ({
  tabId,
  moduleId,
  context,
  module,
  modulesLoaded,
  leafId,
  hidden,
  focused,
  canZoom,
  isZoomed,
  tabbarSlotId,
  themeCss,
  themeMode,
  onFocus,
  onClose,
  onToggleZoom,
  onDockDrop,
  onOpenLibrary,
  onViewInfo,
}) => {
  const api = getModulesApi();
  const paneRef = useRef<HTMLDivElement | null>(null);
  const webviewRef = useRef<WebviewElement | null>(null);
  const detachRef = useRef<(() => void) | null>(null);
  const readyRef = useRef(false);
  const cssKeyRef = useRef<string | null>(null);
  const themeChainRef = useRef<Promise<void>>(Promise.resolve());

  // undefined = not fetched yet, null = the module has no tab UI
  const [viewInfo, setViewInfo] = useState<ModuleViewInfo | null | undefined>(undefined);
  const [viewError, setViewError] = useState<string | null>(null);
  const [fetchNonce, setFetchNonce] = useState(0);
  const [mountNonce, setMountNonce] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [guestGone, setGuestGone] = useState<string | null>(null);
  const [crashDismissed, setCrashDismissed] = useState(false);
  const [busy, setBusy] = useState<'reload' | 'enable' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [dropZone, setDropZone] = useState<DockDropZone | null>(null);

  // Latest values for the (once-attached) webview listeners
  const latest = useRef({ leafId, onFocus, themeCss, themeMode });
  latest.current = { leafId, onFocus, themeCss, themeMode };
  const onViewInfoRef = useRef(onViewInfo);
  onViewInfoRef.current = onViewInfo;

  const exists = Boolean(module);
  const enabled = Boolean(module?.enabled);
  const name = moduleTitle(module, moduleId);
  const ctxCwd = context?.cwd || '';
  const ctxSession = context?.sessionId || '';
  const withContext = (src: string): string => {
    if (!ctxCwd && !ctxSession) return src;
    const q = new URLSearchParams();
    if (ctxCwd) q.set('cwd', ctxCwd);
    if (ctxSession) q.set('session', ctxSession);
    return `${src}${src.includes('?') ? '&' : '?'}${q.toString()}`;
  };

  // Resolve the <webview> src/partition (only main knows them)
  useEffect(() => {
    if (!api || !exists || !enabled) return;
    let alive = true;
    setViewError(null);
    api
      .getViewInfo(moduleId)
      .then((info) => {
        if (!alive) return;
        setViewInfo(info);
        onViewInfoRef.current?.(tabId, info);
      })
      .catch((err) => {
        if (!alive) return;
        setViewInfo(null);
        setViewError(moduleErrorText(err, 'Could not resolve the module UI.'));
      });
    return () => {
      alive = false;
    };
  }, [api, moduleId, tabId, exists, enabled, fetchNonce]);

  // A crash that happens again after a restart shows the overlay again
  useEffect(() => {
    if (module?.state !== 'crashed') setCrashDismissed(false);
  }, [module?.state]);

  const applyTheme = useCallback(() => {
    const wv = webviewRef.current;
    if (!wv || !readyRef.current) return;
    const { themeCss: css, themeMode: mode } = latest.current;
    themeChainRef.current = themeChainRef.current.then(async () => {
      if (webviewRef.current !== wv || !readyRef.current) return;
      try {
        const prev = cssKeyRef.current;
        cssKeyRef.current = null;
        if (prev) await wv.removeInsertedCSS(prev).catch(() => {});
        cssKeyRef.current = await wv.insertCSS(css);
        await wv
          .executeJavaScript(
            `(()=>{try{document.documentElement.dataset.viceTheme=${JSON.stringify(mode)};` +
              `window.dispatchEvent(new CustomEvent('vice-theme-change',{detail:{mode:${JSON.stringify(mode)}}}));}catch(e){}})()`
          )
          .catch(() => {});
      } catch {
        // guest navigating / gone: the next dom-ready re-applies
      }
    });
  }, []);

  useEffect(() => {
    applyTheme();
  }, [themeCss, themeMode, applyTheme]);

  const attachWebview = useCallback(
    (el: HTMLElement | null) => {
      if (webviewRef.current === el) return;
      detachRef.current?.();
      detachRef.current = null;
      webviewRef.current = el as WebviewElement | null;
      readyRef.current = false;
      cssKeyRef.current = null;
      if (!el) return;

      const onReady = () => {
        // dom-ready fires after every navigation / reload: inserted CSS is gone by then
        readyRef.current = true;
        cssKeyRef.current = null;
        setLoadError(null);
        setGuestGone(null);
        applyTheme();
      };
      const onStart = () => setLoading(true);
      const onStop = () => setLoading(false);
      const onFail = (e: Event) => {
        const ev = e as Event & { errorCode?: number; errorDescription?: string; isMainFrame?: boolean };
        if (ev.isMainFrame === false || ev.errorCode === -3) return; // -3: aborted (navigation)
        setLoading(false);
        setLoadError(`${ev.errorDescription || 'The page failed to load'}${ev.errorCode ? ` (${ev.errorCode})` : ''}`);
      };
      const onGone = (e: Event) => {
        const ev = e as Event & { details?: { reason?: string } };
        readyRef.current = false;
        setLoading(false);
        setGuestGone(ev.details?.reason || 'crashed');
      };
      const onGuestFocus = () => {
        const cur = latest.current;
        if (cur.leafId) cur.onFocus(cur.leafId);
      };
      el.addEventListener('dom-ready', onReady);
      el.addEventListener('did-start-loading', onStart);
      el.addEventListener('did-stop-loading', onStop);
      el.addEventListener('did-fail-load', onFail);
      el.addEventListener('render-process-gone', onGone);
      el.addEventListener('focus', onGuestFocus);
      detachRef.current = () => {
        el.removeEventListener('dom-ready', onReady);
        el.removeEventListener('did-start-loading', onStart);
        el.removeEventListener('did-stop-loading', onStop);
        el.removeEventListener('did-fail-load', onFail);
        el.removeEventListener('render-process-gone', onGone);
        el.removeEventListener('focus', onGuestFocus);
      };
    },
    [applyTheme]
  );

  useEffect(() => () => detachRef.current?.(), []);

  // Becoming the focused, visible tab moves keyboard focus into the module
  const wasFocusedRef = useRef(false);
  useEffect(() => {
    const now = focused && !hidden;
    if (now && !wasFocusedRef.current) {
      const raf = requestAnimationFrame(() => {
        const active = document.activeElement;
        // never steal focus from an input / menu the user is in
        if (active && active !== document.body && !paneRef.current?.contains(active)) {
          const tag = active.tagName;
          if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
          if (active.closest('[role="menu"], [role="dialog"], .modal-backdrop')) return;
        }
        webviewRef.current?.focus();
      });
      wasFocusedRef.current = now;
      return () => cancelAnimationFrame(raf);
    }
    wasFocusedRef.current = now;
  }, [focused, hidden]);

  // A <webview> swallows drag events: while a tab is being dragged, a transparent shield covers it
  // so the pane still works as a dock drop target. A pane that becomes visible mid-drag (another
  // workspace opened while a tab hovers its chip) picks the drag up from the shared tracker.
  useEffect(() => {
    if (hidden) {
      setDragActive(false);
      setDropZone(null);
      return;
    }
    installDragTracker();
    setDragActive(dragInProgress);
    const sub = (on: boolean) => {
      setDragActive(on);
      if (!on) setDropZone(null);
    };
    dragSubscribers.add(sub);
    return () => {
      dragSubscribers.delete(sub);
    };
  }, [hidden]);

  const handleReload = async () => {
    if (!api || busy) return;
    setBusy('reload');
    setActionError(null);
    setCrashDismissed(false);
    try {
      await api.reload(moduleId);
    } catch (err) {
      setActionError(moduleErrorText(err, 'Could not restart the module.'));
    } finally {
      setBusy(null);
    }
    setLoadError(null);
    const wv = webviewRef.current;
    if (wv && readyRef.current && !guestGone) {
      try {
        wv.reload();
      } catch {
        setMountNonce((n) => n + 1);
      }
    } else {
      setGuestGone(null);
      setFetchNonce((n) => n + 1);
      setMountNonce((n) => n + 1);
    }
  };

  const handleEnable = async () => {
    if (!api || busy) return;
    setBusy('enable');
    setActionError(null);
    try {
      await api.setEnabled(moduleId, true);
    } catch (err) {
      setActionError(moduleErrorText(err, 'Could not turn the module on.'));
    } finally {
      setBusy(null);
    }
  };

  const openDevTools = () => {
    try {
      webviewRef.current?.openDevTools();
    } catch {
      // not attached yet
    }
  };

  const openFolder = () => {
    api?.openFolder(moduleId).catch((err) => setActionError(moduleErrorText(err)));
  };

  // ---- Actions (portaled into the group's tab strip) ----
  const tabbarSlot = useTabbarActionsSlot(!hidden && Boolean(tabbarSlotId), tabbarSlotId);
  const webviewMounted = Boolean(api && module && enabled && viewInfo);

  const menuItems: PaneMenuItem[] = [
    {
      id: 'folder',
      label: 'Open module folder',
      icon: <FolderOpen size={13} />,
      disabled: !api || !module,
      onSelect: openFolder,
    },
    {
      id: 'library',
      label: 'Show in Module Library',
      icon: <Blocks size={13} />,
      onSelect: () => onOpenLibrary(moduleId),
    },
  ];
  if (canZoom && leafId) {
    menuItems.push({
      id: 'zoom',
      label: isZoomed ? 'Restore split layout' : 'Maximize pane',
      icon: isZoomed ? <Minimize2 size={13} /> : <Maximize2 size={13} />,
      hint: hk('Ctrl+Shift+Z'),
      separatorBefore: true,
      onSelect: () => onToggleZoom(leafId),
    });
  }
  menuItems.push({
    id: 'close',
    label: 'Close tab',
    icon: <X size={13} />,
    hint: hk('Ctrl+Shift+W'),
    separatorBefore: !(canZoom && leafId),
    onSelect: () => onClose(tabId),
  });

  const metaChip = module ? (
    <span className="pane-chip module-meta-chip" title={`${module.id} · ${module.source}`}>
      v{module.manifest.version}
      {module.source === 'local' ? ' · local' : ''}
    </span>
  ) : null;

  const actions = (
    <>
      <button
        type="button"
        className="icon-btn sm"
        title="Reload module (restarts its backend)"
        aria-label="Reload module"
        disabled={!api || !module || busy !== null}
        onClick={() => {
          void handleReload();
        }}
      >
        <RotateCw size={13} className={busy === 'reload' ? 'spin' : ''} />
      </button>
      <button
        type="button"
        className="icon-btn sm"
        title="Open DevTools for this module"
        aria-label="Open DevTools"
        disabled={!webviewMounted}
        onClick={openDevTools}
      >
        <Bug size={13} />
      </button>
      <PaneMenuButton items={menuItems} title="More module actions" header={name} className="icon-btn sm pane-more-btn">
        <Ellipsis size={15} />
      </PaneMenuButton>
    </>
  );

  // ---- Body ----
  let body: React.ReactNode = null;
  if (!api) {
    body = (
      <ModuleNotice
        icon={<Blocks size={22} />}
        title="Modules aren't available here"
        body="This build of Vice doesn't include the module runtime yet. Update Vice to use modules."
      >
        <button type="button" className="btn sm" onClick={() => onClose(tabId)}>
          Close tab
        </button>
      </ModuleNotice>
    );
  } else if (!modulesLoaded) {
    body = <ModuleNotice icon={<Loader2 size={20} className="spin" />} title="Loading module…" />;
  } else if (!module) {
    body = (
      <ModuleNotice
        icon={<Puzzle size={22} />}
        title="Module not installed"
        body={
          <>
            <code>{moduleId}</code> was uninstalled or can't be found anymore.
          </>
        }
      >
        <button type="button" className="btn sm primary" onClick={() => onOpenLibrary()}>
          <Blocks size={12} /> Open Library
        </button>
        <button type="button" className="btn sm" onClick={() => onClose(tabId)}>
          Close tab
        </button>
      </ModuleNotice>
    );
  } else if (!module.enabled) {
    body = (
      <ModuleNotice
        icon={<ModuleIcon id={module.id} iconUrl={module.iconUrl} size={40} />}
        title={`${module.manifest.name} is turned off`}
        body="Turn it on to start its backend and show its window here."
        detail={actionError || undefined}
      >
        <button type="button" className="btn sm primary" disabled={busy !== null} onClick={() => void handleEnable()}>
          {busy === 'enable' ? <Loader2 size={12} className="spin" /> : <Power size={12} />} Turn on
        </button>
        <button type="button" className="btn sm" onClick={() => onOpenLibrary(module.id)}>
          <Blocks size={12} /> Open Library
        </button>
      </ModuleNotice>
    );
  } else if (viewInfo === undefined && !viewError) {
    body = <ModuleNotice icon={<Loader2 size={20} className="spin" />} title={`Opening ${name}…`} />;
  } else if (!viewInfo) {
    body = (
      <ModuleNotice
        icon={<ModuleIcon id={module.id} iconUrl={module.iconUrl} size={40} />}
        title={`${module.manifest.name} has no window`}
        body={
          viewError
            ? 'Vice could not resolve the module UI.'
            : "This module runs in the background and doesn't provide a tab."
        }
        detail={viewError || undefined}
      >
        <button type="button" className="btn sm primary" onClick={() => onOpenLibrary(module.id)}>
          <Blocks size={12} /> Open Library
        </button>
        {viewError && (
          <button type="button" className="btn sm" onClick={() => setFetchNonce((n) => n + 1)}>
            <RotateCw size={12} /> Retry
          </button>
        )}
        <button type="button" className="btn sm" onClick={() => onClose(tabId)}>
          Close tab
        </button>
      </ModuleNotice>
    );
  }

  let overlay: React.ReactNode = null;
  if (webviewMounted && module) {
    if (module.state === 'crashed' && !crashDismissed) {
      overlay = (
        <ModuleNotice
          overlay
          tone="danger"
          icon={<CircleAlert size={22} />}
          title={`${module.manifest.name} stopped unexpectedly`}
          body="Its backend crashed. Restart it, or check the module's DevTools / folder for details."
          detail={actionError || module.error || undefined}
        >
          <button type="button" className="btn sm primary" disabled={busy !== null} onClick={() => void handleReload()}>
            {busy === 'reload' ? <Loader2 size={12} className="spin" /> : <RotateCw size={12} />} Restart
          </button>
          <button type="button" className="btn sm" onClick={() => onOpenLibrary(module.id)}>
            <Blocks size={12} /> Open Library
          </button>
          <button type="button" className="btn sm ghost" onClick={() => setCrashDismissed(true)}>
            Dismiss
          </button>
        </ModuleNotice>
      );
    } else if (guestGone) {
      overlay = (
        <ModuleNotice
          overlay
          tone="danger"
          icon={<CircleAlert size={22} />}
          title="The module's page crashed"
          body={`Reason: ${guestGone}`}
        >
          <button type="button" className="btn sm primary" onClick={() => void handleReload()}>
            <RotateCw size={12} /> Reload
          </button>
        </ModuleNotice>
      );
    } else if (loadError) {
      overlay = (
        <ModuleNotice
          overlay
          tone="warning"
          icon={<CircleAlert size={22} />}
          title={`Couldn't load ${name}`}
          detail={loadError}
        >
          <button type="button" className="btn sm primary" onClick={() => void handleReload()}>
            <RotateCw size={12} /> Retry
          </button>
          <button type="button" className="btn sm" onClick={openDevTools}>
            <Bug size={12} /> DevTools
          </button>
        </ModuleNotice>
      );
    }
  }

  const showProgress = webviewMounted && (loading || module?.state === 'starting');

  return (
    <div
      ref={paneRef}
      className={`terminal-pane module-pane ${focused ? 'focused' : ''} pane-headless`}
      onMouseDown={() => {
        if (leafId) onFocus(leafId);
      }}
    >
      {tabbarSlot && (
        <PaneTabbarCluster slot={tabbarSlot} info={metaChip}>
          {actions}
        </PaneTabbarCluster>
      )}

      <div className="module-pane-body">
        {showProgress && <div className="module-progress" aria-hidden />}
        {webviewMounted &&
          viewInfo &&
          createElement('webview', {
            // partition can't change after attach: a new src/partition is a new element
            key: `${viewInfo.partition}|${withContext(viewInfo.src)}|${mountNonce}`,
            ref: attachWebview,
            src: withContext(viewInfo.src),
            partition: viewInfo.partition,
            className: 'module-webview',
            tabIndex: 0,
          })}
        {body}
        {overlay}
        {actionError && webviewMounted && !overlay && (
          <div className="module-action-error" role="alert">
            <CircleAlert size={12} /> {actionError}
            <button type="button" className="icon-btn sm" aria-label="Dismiss" onClick={() => setActionError(null)}>
              <X size={11} />
            </button>
          </div>
        )}
      </div>

      {dragActive && (
        <div
          className="module-drag-shield"
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes(TAB_DRAG_TYPE) || !leafId) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            if (paneRef.current) {
              const z = computeDropZone(e, paneRef.current);
              if (z !== dropZone) setDropZone(z);
            }
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropZone(null);
          }}
          onDrop={(e) => {
            const dragged = e.dataTransfer.getData(TAB_DRAG_TYPE);
            setDragActive(false);
            setDropZone(null);
            if (!dragged || !leafId) return;
            e.preventDefault();
            const zone = paneRef.current ? computeDropZone(e, paneRef.current) : 'center';
            if (dragged !== tabId) onDockDrop(dragged, leafId, zone);
          }}
        />
      )}
      {dropZone && (
        <div className={`dock-zone-preview zone-${dropZone}`}>
          <span className="dock-zone-label">{ZONE_LABELS[dropZone]}</span>
        </div>
      )}
    </div>
  );
};


// Whether an HTML drag is in progress, shared by every module pane (window-level, installed once).
// `dragend` never reaches window when the dragged tab left the DOM (its workspace was switched
// away), so the next pointer press also ends it.
let dragInProgress = false;
let dragTrackerInstalled = false;
const dragSubscribers = new Set<(on: boolean) => void>();
function setDragInProgress(on: boolean): void {
  if (dragInProgress === on) return;
  dragInProgress = on;
  for (const fn of dragSubscribers) fn(on);
}
function installDragTracker(): void {
  if (dragTrackerInstalled || typeof window === 'undefined') return;
  dragTrackerInstalled = true;
  window.addEventListener('dragstart', () => setDragInProgress(true), true);
  const off = () => setDragInProgress(false);
  window.addEventListener('dragend', off);
  window.addEventListener('drop', off);
  window.addEventListener('pointerdown', off, true);
}

export const ModulePane = React.memo(ModulePaneInner);
