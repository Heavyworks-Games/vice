/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Preload for module tabs (<webview> guests, sandboxed + contextIsolation). Only `electron`,
 * `events`, `timers` and `url` can be required here.
 *
 *  - exposes `window.vice` (invoke/send/on to the module backend, theme, moduleId)
 *  - runs the module's own Electron-style preload (manifest ui.preload) with a fake `require`
 *    whose `electron` is { contextBridge (real), ipcRenderer (routed to the module backend),
 *    webFrame (limited) } so existing preload.js files work unchanged.
 */
import { contextBridge, ipcRenderer, webFrame } from 'electron';
import type { ViceThemeInfo } from './services/modules/hostProtocol';

interface PreloadInit {
  moduleId: string;
  theme: ViceThemeInfo;
  preload: { source: string; filename: string } | null;
}

const init = ipcRenderer.sendSync('vice-module:preload-init') as PreloadInit | null;

type Listener = (...args: any[]) => void;

function errorFor(channel: string, err: unknown): Error {
  const raw = String((err as Error)?.message ?? err);
  const rest = raw.replace(/^Error invoking remote method 'vice-module:invoke': /, '');
  return new Error(`Error invoking remote method '${channel}': ${rest}`);
}

async function invokeBackend(channel: unknown, args: unknown[]): Promise<unknown> {
  const ch = String(channel);
  let res: { ok: boolean; value?: unknown; error?: string };
  try {
    res = await ipcRenderer.invoke('vice-module:invoke', ch, args);
  } catch (err) {
    throw errorFor(ch, err);
  }
  if (!res || !res.ok) throw new Error(`Error invoking remote method '${ch}': Error: ${res?.error ?? 'unknown error'}`);
  return res.value;
}

function sendBackend(channel: unknown, args: unknown[]): void {
  ipcRenderer.send('vice-module:send', String(channel), args);
}

if (init) {
  let theme: ViceThemeInfo = init.theme;
  const compatListeners = new Map<string, Set<Listener>>();
  const viceListeners = new Map<string, Set<Listener>>();
  const themeListeners = new Set<Listener>();

  // ---------------------------------------------------------------------------
  // Electron-compatible ipcRenderer (routed to this module's backend)
  // ---------------------------------------------------------------------------
  const compatIpc: any = {
    invoke: (channel: string, ...args: unknown[]) => invokeBackend(channel, args),
    send: (channel: string, ...args: unknown[]) => sendBackend(channel, args),
    sendSync: () => {
      throw new Error('ipcRenderer.sendSync is not supported in Vice modules; use ipcRenderer.invoke().');
    },
    sendToHost: () => {
      throw new Error('ipcRenderer.sendToHost is not supported in Vice modules.');
    },
    postMessage: () => {
      throw new Error('ipcRenderer.postMessage is not supported in Vice modules.');
    },
    on(channel: string, listener: Listener) {
      const key = String(channel);
      let set = compatListeners.get(key);
      if (!set) {
        set = new Set();
        compatListeners.set(key, set);
      }
      set.add(listener);
      return compatIpc;
    },
    once(channel: string, listener: Listener) {
      const wrapped: any = (...args: any[]) => {
        compatIpc.removeListener(channel, wrapped);
        listener(...args);
      };
      wrapped.__orig = listener;
      return compatIpc.on(channel, wrapped);
    },
    removeListener(channel: string, listener: Listener) {
      const set = compatListeners.get(String(channel));
      if (set) {
        for (const l of Array.from(set)) if (l === listener || (l as any).__orig === listener) set.delete(l);
      }
      return compatIpc;
    },
    removeAllListeners(channel?: string) {
      if (channel === undefined) compatListeners.clear();
      else compatListeners.delete(String(channel));
      return compatIpc;
    },
    listenerCount(channel: string) {
      return compatListeners.get(String(channel))?.size ?? 0;
    },
  };
  compatIpc.addListener = compatIpc.on;
  compatIpc.off = compatIpc.removeListener;

  const compatEvent = { sender: compatIpc, senderId: 0, ports: [] as unknown[] };

  ipcRenderer.on('vice-module:event', (_e, channel: string, args: unknown[]) => {
    const list = Array.isArray(args) ? args : [];
    for (const l of Array.from(compatListeners.get(channel) || [])) {
      try {
        l(compatEvent, ...list);
      } catch (err) {
        console.error(`[vice] ipcRenderer listener for '${channel}' threw:`, err);
      }
    }
    for (const l of Array.from(viceListeners.get(channel) || [])) {
      try {
        l(...list);
      } catch (err) {
        console.error(`[vice] vice.on('${channel}') listener threw:`, err);
      }
    }
  });

  ipcRenderer.on('vice-module:log', (_e, entry: { stream: 'stdout' | 'stderr'; line: string; replay?: boolean }) => {
    const prefix = `%c[${init.moduleId} backend${entry.replay ? ' (earlier)' : ''}]`;
    const style = 'color:#8a93a6';
    if (entry.stream === 'stderr') console.warn(prefix, style, entry.line);
    else console.log(prefix, style, entry.line);
  });

  // ---------------------------------------------------------------------------
  // Theme -> CSS variables + data attributes on <html>
  // ---------------------------------------------------------------------------
  const applyTheme = () => {
    const root = document.documentElement;
    if (!root) return;
    root.dataset.vice = '1';
    root.classList.add('in-vice');
    root.dataset.viceTheme = theme.dark ? 'dark' : 'light';
    const c = theme.colors;
    const vars: Record<string, string> = {
      '--vice-bg': c.bg,
      '--vice-panel': c.panel,
      '--vice-elevated': c.elevated,
      '--vice-hover': c.hover,
      '--vice-text': c.text,
      '--vice-text-secondary': c.textSecondary,
      '--vice-text-muted': c.textMuted,
      '--vice-border': c.border,
      '--vice-border-strong': c.borderStrong,
      '--vice-accent': c.accent,
      '--vice-accent-soft': c.accentSoft,
      '--vice-danger': c.danger,
      '--vice-success': c.success,
    };
    for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
    root.style.setProperty('color-scheme', theme.dark ? 'dark' : 'light');
  };
  if (document.documentElement) applyTheme();
  window.addEventListener('DOMContentLoaded', applyTheme, { once: true });

  ipcRenderer.on('vice-module:theme', (_e, next: ViceThemeInfo) => {
    theme = next;
    applyTheme();
    for (const l of Array.from(themeListeners)) {
      try {
        l(theme);
      } catch (err) {
        console.error('[vice] theme listener threw:', err);
      }
    }
  });

  // ---------------------------------------------------------------------------
  // window.vice
  // ---------------------------------------------------------------------------
  try {
    contextBridge.exposeInMainWorld('vice', {
      moduleId: init.moduleId,
      inVice: true,
      theme: init.theme,
      getTheme: () => theme,
      onTheme: (cb: Listener) => {
        themeListeners.add(cb);
        return () => themeListeners.delete(cb);
      },
      invoke: (channel: string, ...args: unknown[]) => invokeBackend(channel, args),
      send: (channel: string, ...args: unknown[]) => sendBackend(channel, args),
      on: (channel: string, cb: Listener) => {
        const key = String(channel);
        let set = viceListeners.get(key);
        if (!set) {
          set = new Set();
          viceListeners.set(key, set);
        }
        set.add(cb);
        return () => {
          viceListeners.get(key)?.delete(cb);
        };
      },
      openExternal: (url: string) => ipcRenderer.invoke('vice-module:open-external', String(url)),
    });
  } catch (err) {
    console.error('[vice] could not expose window.vice:', err);
  }

  // ---------------------------------------------------------------------------
  // The module's own Electron-style preload
  // ---------------------------------------------------------------------------
  if (init.preload) {
    const electronCompat: any = {
      contextBridge,
      ipcRenderer: compatIpc,
      webFrame: {
        setZoomFactor: (f: number) => webFrame.setZoomFactor(f),
        getZoomFactor: () => webFrame.getZoomFactor(),
        setZoomLevel: (l: number) => webFrame.setZoomLevel(l),
        getZoomLevel: () => webFrame.getZoomLevel(),
        setVisualZoomLevelLimits: (a: number, b: number) => webFrame.setVisualZoomLevelLimits(a, b),
      },
      shell: {
        openExternal: (url: string) => ipcRenderer.invoke('vice-module:open-external', String(url)),
      },
    };
    const builtins: Record<string, () => unknown> = {
      electron: () => electronCompat,
      'electron/renderer': () => electronCompat,
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      events: () => require('events'),
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      timers: () => require('timers'),
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      url: () => require('url'),
    };
    const fakeRequire = (name: string) => {
      const get = builtins[String(name)];
      if (get) return get();
      throw new Error(
        `require('${name}') is not available in a Vice module preload (it runs sandboxed). ` +
          'Bundle the dependency, or move that code to the backend and call it via ipcRenderer.invoke().'
      );
    };
    const filename = init.preload.filename;
    const dirname = filename.slice(0, filename.lastIndexOf('/'));
    const mod: { exports: unknown } = { exports: {} };
    try {
      // eslint-disable-next-line no-new-func
      const fn = new Function(
        'require',
        'module',
        'exports',
        '__filename',
        '__dirname',
        'process',
        'global',
        `${init.preload.source}\n//# sourceURL=${filename}`
      );
      fn(fakeRequire, mod, mod.exports, filename, dirname, process, globalThis);
    } catch (err) {
      console.error(`[vice] module preload ${filename} failed:`, err);
    }
  }
}
