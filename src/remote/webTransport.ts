import type { RemoteAccessStatus, RemoteModuleInfo, TermDeskAPI, TerminalSession } from '../shared/types';

export type RemoteConnState = 'connecting' | 'connected' | 'reconnecting' | 'offline';

export interface RemoteClientState {
  connState: RemoteConnState;
  readOnly: boolean;
  fitToPhone: boolean;
  reconnectCount: number;
}

type StateListener = (state: RemoteClientState) => void;

const clientState: RemoteClientState = {
  connState: 'connecting',
  readOnly: false,
  fitToPhone: false,
  reconnectCount: 0,
};

const stateListeners = new Set<StateListener>();
let remoteFlag = false;

function notifyState(): void {
  const snap = { ...clientState };
  for (const fn of stateListeners) fn(snap);
}

export function isRemoteBrowserMode(): boolean {
  return remoteFlag;
}

export function getRemoteClientState(): RemoteClientState {
  return { ...clientState };
}

export function setRemoteFitToPhone(enabled: boolean): void {
  clientState.fitToPhone = enabled;
  notifyState();
}

export function subscribeRemoteClientState(cb: StateListener): () => void {
  stateListeners.add(cb);
  cb({ ...clientState });
  return () => {
    stateListeners.delete(cb);
  };
}

// --- Vice Modules on the phone ("mobile" in vice-module.json) ------------------------------

/** What a module view on the phone receives from the PC. */
export type RemoteViewerMessage =
  | { t: 'event'; channel: string; args: unknown[] }
  | { t: 'theme'; theme: unknown }
  | { t: 'reload' }
  | { t: 'closed'; lost?: boolean };

let wsSend: ((payload: unknown) => boolean) | null = null;
let modReqSeq = 0;
const modPending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: number }>();
const modViewListeners = new Map<number, Set<(m: RemoteViewerMessage) => void>>();
const modListListeners = new Set<() => void>();

/** mod:open requests that timed out here: if the PC opens the view after all, close it again. */
const lateOpens = new Set<number>();

function modRequest<T>(payload: Record<string, unknown>, timeoutMs = 120000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const req = ++modReqSeq;
    const timer = window.setTimeout(() => {
      modPending.delete(req);
      if (payload.type === 'mod:open') lateOpens.add(req);
      reject(new Error('Your PC did not answer in time.'));
    }, timeoutMs);
    modPending.set(req, { resolve: resolve as (v: unknown) => void, reject, timer });
    if (!wsSend || !wsSend({ ...payload, req })) {
      window.clearTimeout(timer);
      modPending.delete(req);
      reject(new Error('Not connected to your PC.'));
    }
  });
}

/** The socket dropped: every open module view is gone on the PC side. */
function dropModuleState(): void {
  for (const [req, p] of modPending) {
    window.clearTimeout(p.timer);
    p.reject(new Error('The connection to your PC was lost.'));
    modPending.delete(req);
  }
  for (const set of modViewListeners.values()) for (const fn of Array.from(set)) fn({ t: 'closed', lost: true });
  modViewListeners.clear();
}

export const remoteModules = {
  list: () => callRpc<RemoteModuleInfo[]>('listMobileModules'),
  open: (id: string) => modRequest<{ view: number; url: string; title: string }>({ type: 'mod:open', id }, 30000),
  close: (view: number) => {
    modViewListeners.delete(view);
    wsSend?.({ type: 'mod:close', view });
  },
  loaded: (view: number) => void wsSend?.({ type: 'mod:loaded', view }),
  invoke: (view: number, channel: string, args: unknown[]) => modRequest<unknown>({ type: 'mod:invoke', view, channel, args }),
  send: (view: number, channel: string, args: unknown[]) => void wsSend?.({ type: 'mod:send', view, channel, args }),
  onMessage: (view: number, cb: (m: RemoteViewerMessage) => void) => {
    let set = modViewListeners.get(view);
    if (!set) {
      set = new Set();
      modViewListeners.set(view, set);
    }
    set.add(cb);
    return () => {
      modViewListeners.get(view)?.delete(cb);
    };
  },
  onListChanged: (cb: () => void) => {
    modListListeners.add(cb);
    return () => {
      modListListeners.delete(cb);
    };
  },
};

// --- Prompts from the phone ---------------------------------------------------------------
// A prompt waits in this outbox until the PC acknowledges it (pty:ack). A socket can look open
// for seconds after the phone switched networks, and a send into it is lost: unacknowledged
// prompts are sent again on the next socket (the PC types each id only once).

export type PromptDelivery = 'sending' | 'delivered' | 'failed';
interface OutboxEntry {
  id: string;
  sessionId: string;
  text: string;
  queuedAt: number;
}
const OUTBOX_MAX_AGE_MS = 10 * 60 * 1000;
const outbox = new Map<string, OutboxEntry>();
const promptListeners = new Set<(id: string, state: PromptDelivery) => void>();
/** Sends waiting prompts: one (just queued) or, after a reconnect, all of them. */
let flushOutbox: (onlyId?: string) => void = () => {};
let outboxTimer: number | null = null;

function notifyPrompt(id: string, state: PromptDelivery): void {
  for (const fn of Array.from(promptListeners)) fn(id, state);
}

export const remotePrompts = {
  /** Queues a prompt for a session; returns its id (see onChange). */
  send(sessionId: string, text: string): string {
    const id = `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    outbox.set(id, { id, sessionId, text, queuedAt: Date.now() });
    flushOutbox(id);
    return id;
  },
  onChange(cb: (id: string, state: PromptDelivery) => void): () => void {
    promptListeners.add(cb);
    return () => {
      promptListeners.delete(cb);
    };
  },
};

// --- Sessions removed on the PC, and which session's output the phone wants ------------------
const removedListeners = new Set<(sessionId: string) => void>();
export function onRemoteSessionRemoved(cb: (sessionId: string) => void): () => void {
  removedListeners.add(cb);
  return () => {
    removedListeners.delete(cb);
  };
}
let ptySubscription: string[] | null = null;
let sendPtySubscription: () => void = () => {};
/** Only these sessions' terminal output is streamed to this device (null: all, the default). */
export function setRemotePtySubscription(sessionIds: string[] | null): void {
  ptySubscription = sessionIds ? [...sessionIds] : null;
  sendPtySubscription();
}

const RPC_TIMEOUT_MS = 20000;

async function callRpc<T>(method: string, ...args: unknown[]): Promise<T> {
  // A request caught in a network switch can hang for minutes: give up and say so.
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctl ? window.setTimeout(() => ctl.abort(), RPC_TIMEOUT_MS) : null;
  let res: Response;
  try {
    res = await fetch('/api/rpc', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method, args }),
      signal: ctl?.signal,
    });
  } catch {
    throw new Error('Your PC did not answer. Check the connection and try again.');
  } finally {
    if (timer) window.clearTimeout(timer);
  }
  if (res.status === 401) {
    window.location.reload();
    throw new Error('Unauthorized');
  }
  // A proxy (Tailscale, Cloudflare) answers an unreachable PC with an HTML error page.
  const data = (await res.json().catch(() => null)) as { ok: boolean; result?: T; error?: string } | null;
  if (!data) throw new Error('Your PC did not answer. Check the connection and try again.');
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `RPC ${method} failed (${res.status})`);
  }
  return data.result as T;
}

/** true/false = server answered; null = network error (keep retrying). */
async function checkStillAuthenticated(): Promise<boolean | null> {
  try {
    const res = await fetch('/api/auth/status', { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) return null;
    const data = (await res.json()) as { authenticated?: boolean };
    return Boolean(data.authenticated);
  } catch {
    return null;
  }
}

export function installRemoteBrowserTransport(): void {
  if (typeof window.termdesk !== 'undefined') return;
  remoteFlag = true;

  const dataListeners = new Set<
    (payload: { sessionId: string; data: string; seq: number }) => void
  >();
  const statusListeners = new Set<(session: TerminalSession) => void>();
  const exitListeners = new Set<
    (payload: { sessionId: string; exitCode: number; signal?: number }) => void
  >();
  const notifListeners = new Set<
    (payload: { sessionId: string; kind: 'waiting' | 'done'; title: string; body: string }) => void
  >();

  let ws: WebSocket | null = null;
  let reconnectTimer: number | null = null;
  let pingTimer: number | null = null;
  let backoffMs = 1000;
  let everConnected = false;
  /** Last frame (any type) received on the current socket. */
  let lastRxAt = 0;
  let livenessTimer: number | null = null;

  /**
   * Mobile browsers keep a dead socket "OPEN" for minutes after the phone sleeps or switches
   * Wi-Fi <-> cellular. Ping and drop the socket if nothing comes back within a few seconds.
   */
  const probeLiveness = (timeoutMs: number) => {
    const socket = ws;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    const sentAt = Date.now();
    try {
      socket.send(JSON.stringify({ type: 'ping' }));
    } catch {
      // the close handler reconnects
    }
    // A probe already in flight keeps its (earlier) deadline; never push it back.
    if (livenessTimer) return;
    livenessTimer = window.setTimeout(() => {
      livenessTimer = null;
      if (ws === socket && lastRxAt < sentAt) abandonAndReconnect(socket);
    }, timeoutMs);
  };

  /**
   * close() on a half-dead socket only fires onclose after the closing handshake times out,
   * which can take a minute. Detach it and dial a fresh socket right away instead.
   */
  const abandonAndReconnect = (socket: WebSocket) => {
    if (ws !== socket) return;
    ws = null;
    wsSend = null;
    dropModuleState();
    if (pingTimer) {
      window.clearInterval(pingTimer);
      pingTimer = null;
    }
    if (livenessTimer) {
      window.clearTimeout(livenessTimer);
      livenessTimer = null;
    }
    try {
      socket.close(4000, 'Liveness timeout');
    } catch {
      // ignore
    }
    backoffMs = 1000;
    connectWs();
  };

  /** Back in the foreground / back online: reconnect now, or verify the socket still works. */
  const onWake = () => {
    if (document.visibilityState === 'hidden') return;
    if (ws && ws.readyState === WebSocket.OPEN) {
      if (Date.now() - lastRxAt > 15000) probeLiveness(4000);
      return;
    }
    if (ws && ws.readyState === WebSocket.CONNECTING) return;
    backoffMs = 1000;
    connectWs();
  };

  const connectWs = () => {
    if (reconnectTimer) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    // A wake-up reconnect and a queued backoff retry can race: never run two sockets.
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws`;

    clientState.connState = everConnected ? 'reconnecting' : 'connecting';
    notifyState();

    try {
      const socket = new WebSocket(wsUrl);
      ws = socket;
      let opened = false;

      socket.onopen = () => {
        opened = true;
        lastRxAt = Date.now();
        const wasReconnect = everConnected;
        everConnected = true;
        backoffMs = 1000;
        clientState.connState = 'connected';
        wsSend = (payload) => {
          if (ws !== socket || socket.readyState !== WebSocket.OPEN) return false;
          try {
            socket.send(JSON.stringify(payload));
            return true;
          } catch {
            return false;
          }
        };
        if (wasReconnect) clientState.reconnectCount += 1;
        notifyState();
        sendPtySubscription();
        flushOutbox();

        if (pingTimer) window.clearInterval(pingTimer);
        pingTimer = window.setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) probeLiveness(10000);
        }, 20000);
      };

      socket.onmessage = (ev) => {
        if (ws === socket) lastRxAt = Date.now();
        try {
          const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
          if (msg.type === 'remote:meta') {
            const was = clientState.readOnly;
            clientState.readOnly = Boolean(msg.readOnly);
            notifyState();
            // which modules are usable depends on read-only: refresh the list when it flips
            if (was !== clientState.readOnly) for (const fn of Array.from(modListListeners)) fn();
            return;
          }
          if (msg.type === 'pty:ack') {
            const id = String(msg.id || '');
            if (outbox.delete(id)) notifyPrompt(id, 'delivered');
            return;
          }
          if (msg.type === 'pty:removed' && msg.payload) {
            const sid = String((msg.payload as { sessionId?: unknown }).sessionId || '');
            if (sid) for (const fn of Array.from(removedListeners)) fn(sid);
            return;
          }
          if (msg.type === 'mod:result') {
            const reqId = Number(msg.req);
            const p = modPending.get(reqId);
            if (!p) {
              // the open timed out here but the PC opened the view after all: close it again
              if (lateOpens.delete(reqId) && msg.ok) {
                const view = Number((msg.value as { view?: unknown } | undefined)?.view);
                if (Number.isFinite(view)) wsSend?.({ type: 'mod:close', view });
              }
              return;
            }
            modPending.delete(Number(msg.req));
            window.clearTimeout(p.timer);
            if (msg.ok) p.resolve(msg.value);
            else p.reject(new Error(String(msg.error || 'Module error')));
            return;
          }
          if (msg.type === 'mod:msg') {
            const view = Number(msg.view);
            const m = msg.msg as RemoteViewerMessage;
            for (const fn of Array.from(modViewListeners.get(view) || [])) fn(m);
            if (m && m.t === 'closed') modViewListeners.delete(view);
            return;
          }
          if (msg.type === 'mod:changed') {
            for (const fn of Array.from(modListListeners)) fn();
            return;
          }
          if (msg.type === 'pty:data') {
            const payload = {
              sessionId: String(msg.sessionId || ''),
              data: String(msg.data || ''),
              seq: Number(msg.seq || 0),
            };
            for (const fn of dataListeners) fn(payload);
            return;
          }
          if (msg.type === 'pty:status' && msg.session) {
            const sess = msg.session as TerminalSession;
            for (const fn of statusListeners) fn(sess);
            return;
          }
          if (msg.type === 'pty:exit' && msg.payload) {
            const p = msg.payload as { sessionId: string; exitCode: number; signal?: number };
            for (const fn of exitListeners) fn(p);
            return;
          }
          if (msg.type === 'pty:notification' && msg.payload) {
            const p = msg.payload as {
              sessionId: string;
              kind: 'waiting' | 'done';
              title: string;
              body: string;
            };
            for (const fn of notifListeners) fn(p);
          }
        } catch {
          // ignore malformed messages
        }
      };

      socket.onclose = (ev) => {
        // A socket abandoned by the watchdog closes late: its timers already belong to the
        // replacement, so leave them alone.
        if (ws !== socket) return;
        ws = null;
        wsSend = null;
        dropModuleState();
        if (pingTimer) {
          window.clearInterval(pingTimer);
          pingTimer = null;
        }
        if (livenessTimer) {
          window.clearTimeout(livenessTimer);
          livenessTimer = null;
        }

        // 4001/4002 = explicitly revoked/kicked by host -> reload to login page
        if (ev.code === 4001 || ev.code === 4002) {
          window.location.reload();
          return;
        }

        clientState.connState = everConnected ? 'reconnecting' : 'offline';
        notifyState();
        const delay = backoffMs;
        backoffMs = Math.min(5000, Math.round(backoffMs * 1.5));

        // A handshake that never opened may mean the pairing was revoked/expired while we
        // were offline (the server rejects the upgrade with 401 and counts it as a failed
        // auth attempt). Ask once before retrying so we go back to the pairing page instead
        // of hammering the WS endpoint and getting rate-limited.
        if (!opened) {
          checkStillAuthenticated().then((authed) => {
            if (authed === false) {
              window.location.reload();
              return;
            }
            reconnectTimer = window.setTimeout(connectWs, delay);
          });
          return;
        }
        reconnectTimer = window.setTimeout(connectWs, delay);
      };

      socket.onerror = () => {
        try {
          socket.close();
        } catch {
          // ignore
        }
      };
    } catch {
      clientState.connState = 'offline';
      notifyState();
      reconnectTimer = window.setTimeout(connectWs, 3000);
    }
  };

  flushOutbox = (onlyId) => {
    const now = Date.now();
    for (const e of Array.from(outbox.values())) {
      if (onlyId && e.id !== onlyId) continue;
      // too old to type now, or this phone may only watch: it will not go
      if (now - e.queuedAt > OUTBOX_MAX_AGE_MS || clientState.readOnly) {
        outbox.delete(e.id);
        notifyPrompt(e.id, 'failed');
        continue;
      }
      wsSend?.({ type: 'pty:prompt', id: e.id, sessionId: e.sessionId, text: e.text });
    }
    // An open-looking socket may be dead (phone just woke): check it now, not at the next ping.
    if (outbox.size && Date.now() - lastRxAt > 3000) probeLiveness(4000);
    // No answer yet (a message lost on the way, an ack lost on the way back): send again a bit
    // later; the PC types each id only once. Only while something waits, so idle costs nothing.
    if (outbox.size && !outboxTimer) {
      outboxTimer = window.setTimeout(() => {
        outboxTimer = null;
        flushOutbox();
      }, 8000);
    }
  };
  sendPtySubscription = () => {
    wsSend?.({ type: 'pty:subscribe', sessionIds: ptySubscription });
  };

  connectWs();
  document.addEventListener('visibilitychange', onWake);
  window.addEventListener('online', onWake);
  window.addEventListener('pageshow', onWake);
  window.addEventListener('focus', onWake);

  const emptyRemoteStatus: RemoteAccessStatus = {
    running: false,
    starting: false,
    mode: 'quick',
    port: 4789,
    localUrl: '',
    readOnly: false,
    autoStart: false,
    cloudflaredInstalled: false,
    devices: [],
    logs: [],
  };

  const api: TermDeskAPI = {
    getSettings: () => callRpc('getSettings'),
    updateSettings: (patch) => callRpc('updateSettings', patch),
    addProfile: () => Promise.reject(new Error('Manage Claude profiles on PC')),
    updateProfile: () => Promise.reject(new Error('Manage Claude profiles on PC')),
    deleteProfile: () => Promise.reject(new Error('Manage Claude profiles on PC')),
    syncProfileConfig: () => Promise.resolve({ ok: false, synced: [], errors: ['PC only'] }),
    setActiveProfile: (id) => callRpc('setActiveProfile', id),

    pickFolder: () => Promise.resolve(null),
    pickFile: () => Promise.resolve(null),
    pinFolder: () => callRpc('getSettings'),
    unpinFolder: () => callRpc('getSettings'),
    scanHistory: () => callRpc('scanHistory'),
    openInExplorer: () => Promise.resolve(),
    openLocalPath: () => Promise.resolve({ ok: false, error: 'Use Preview Tab on mobile' }),
    inspectLocalFile: (targetPath, baseCwd) => callRpc('inspectLocalFile', targetPath, baseCwd),
    openExternal: async (url) => {
      if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener,noreferrer');
    },
    getGitStatus: (cwd, force) => callRpc('getGitStatus', cwd, force),
    checkTools: () => callRpc('checkTools'),
    getToolInstallInfo: () => Promise.reject(new Error('Install CLIs on the PC')),
    platform: 'web',
    saveTranscript: () => Promise.resolve({ saved: false }),

    createSession: (req) => callRpc('createSession', req),
    listSessions: () => callRpc('listSessions'),
    submitPrompt: (sessionId, text) => {
      if (clientState.readOnly) return;
      remotePrompts.send(sessionId, text);
    },
    writeSession: (sessionId, data) => {
      if (clientState.readOnly) return;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'pty:write', sessionId, data }));
      }
    },
    resizeSession: (sessionId, cols, rows) => {
      if (clientState.readOnly || !clientState.fitToPhone) return;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'pty:resize', sessionId, cols, rows, force: true }));
      }
    },
    renameSession: (sessionId, title) => callRpc('renameSession', sessionId, title),
    killSession: (sessionId) => callRpc('killSession', sessionId),
    restartSession: (sessionId) => callRpc('restartSession', sessionId),
    getSessionBuffer: (sessionId) => callRpc('getSessionBuffer', sessionId),
    getCleanTranscript: (sessionId) => callRpc('getCleanTranscript', sessionId),
    getSessionFeed: (sessionId) => callRpc('getSessionFeed', sessionId),

    minimizeWindow: () => {},
    maximizeWindow: () => {},
    closeWindow: () => {},
    openNewWindow: () => {},
    quitApp: () => {},
    getPathForFile: () => '',

    getRemoteStatus: () => Promise.resolve(emptyRemoteStatus),
    updateRemoteSettings: () => Promise.resolve(emptyRemoteStatus),
    startRemoteAccess: () => Promise.resolve(emptyRemoteStatus),
    stopRemoteAccess: () => Promise.resolve(emptyRemoteStatus),
    rotateRemoteToken: () => Promise.resolve(emptyRemoteStatus),
    refreshRemotePairingCode: () => Promise.resolve(emptyRemoteStatus),
    disconnectRemoteDevice: () => Promise.resolve(emptyRemoteStatus),
    installCloudflared: () => Promise.resolve({ ok: false, error: 'PC only' }),
    retryRemoteTunnel: () => Promise.resolve(emptyRemoteStatus),
    onRemoteStatus: () => () => {},

    checkForUpdates: () =>
      Promise.resolve({
        ok: false,
        currentVersion: '',
        latestVersion: '',
        updateAvailable: false,
        installKind: 'dev',
        error: 'PC only',
      }),
    applyUpdate: () => Promise.resolve({ ok: false, error: 'PC only' }),
    saveClipboardImage: () => Promise.resolve({ hasImage: false }),

    getGitDiffSummary: (cwd) => callRpc('getGitDiffSummary', cwd),
    getGitFileDiff: (cwd, filePath, staged) => callRpc('getGitFileDiff', cwd, filePath, staged),
    gitStageFile: () => Promise.resolve({ ok: false, error: 'PC only' }),
    gitUnstageFile: () => Promise.resolve({ ok: false, error: 'PC only' }),
    gitDiscardFile: () => Promise.resolve({ ok: false, error: 'PC only' }),
    gitCommit: () => Promise.resolve({ ok: false, error: 'PC only' }),
    gitPush: () => Promise.resolve({ ok: false, error: 'PC only' }),
    gitListWorktrees: (cwd) => callRpc('gitListWorktrees', cwd),
    gitCreateWorktree: () => Promise.resolve({ ok: false, error: 'PC only' }),
    gitRemoveWorktree: () => Promise.resolve({ ok: false, error: 'PC only' }),

    getSessionContextUsage: (sessionId) => callRpc('getSessionContextUsage', sessionId),
    getSessionChatId: (sessionId) => callRpc('getSessionChatId', sessionId),
    getDailyUsageSummary: (force) => callRpc('getDailyUsageSummary', Boolean(force)),

    listProjectDir: (dirPath, rootPath) => callRpc('listProjectDir', dirPath, rootPath),
    searchProjectFiles: (rootPath, query) => callRpc('searchProjectFiles', rootPath, query),

    searchHistoryFullText: (query, folderFilter) =>
      callRpc('searchHistoryFullText', query, folderFilter ?? null),
    permanentlyDeleteHistoryItem: () =>
      Promise.resolve({ ok: false, deletedFiles: 0, error: 'PC only' }),
    purgeExpiredTrash: () => Promise.resolve({ purged: 0 }),

    testWebhook: () => Promise.resolve({ ok: false, error: 'PC only' }),

    onSessionData: (cb) => {
      dataListeners.add(cb);
      return () => dataListeners.delete(cb);
    },
    onSessionStatus: (cb) => {
      statusListeners.add(cb);
      return () => statusListeners.delete(cb);
    },
    onSessionExit: (cb) => {
      exitListeners.add(cb);
      return () => exitListeners.delete(cb);
    },
    onSessionNotification: (cb) => {
      notifListeners.add(cb);
      return () => notifListeners.delete(cb);
    },
    onOpenFolder: () => () => {},
    consumeLaunchRequests: () => Promise.resolve([]),
    onLaunchRequest: () => () => {},

    // Vice Modules run only on the PC (webview tabs + local backends): inert on the phone client.
    modules: {
      list: () => Promise.resolve([]),
      registry: () => Promise.resolve({ modules: [], source: 'remote', fetchedAt: Date.now(), error: 'PC only' }),
      planInstall: () => Promise.reject(new Error('Modules can only be managed on the PC.')),
      installFromGit: () => Promise.reject(new Error('Modules can only be managed on the PC.')),
      addLocal: () => Promise.resolve(null),
      create: () => Promise.resolve(null),
      uninstall: () => Promise.reject(new Error('Modules can only be managed on the PC.')),
      setEnabled: () => Promise.reject(new Error('Modules can only be managed on the PC.')),
      dependents: () => Promise.reject(new Error('Modules can only be managed on the PC.')),
      setTitlebarHidden: () => Promise.reject(new Error('Modules can only be managed on the PC.')),
      checkUpdates: () => Promise.resolve([]),
      update: () => Promise.reject(new Error('Modules can only be managed on the PC.')),
      reload: () => Promise.resolve(),
      getViewInfo: () => Promise.resolve(null),
      openFolder: () => Promise.resolve(),
      onChanged: () => () => {},
      onOpenRequest: () => () => {},
      onWorkspaceRequest: () => () => {},
      activityList: () => Promise.resolve([]),
      onActivity: () => () => {},
      activityAction: () => Promise.resolve(),
    },
  };

  window.termdesk = api;
}
