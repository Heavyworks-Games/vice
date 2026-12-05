import type { RemoteAccessStatus, TermDeskAPI, TerminalSession } from '../shared/types';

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

async function callRpc<T>(method: string, ...args: unknown[]): Promise<T> {
  const res = await fetch('/api/rpc', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, args }),
  });
  if (res.status === 401) {
    window.location.reload();
    throw new Error('Unauthorized');
  }
  const data = (await res.json()) as { ok: boolean; result?: T; error?: string };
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
        if (wasReconnect) clientState.reconnectCount += 1;
        notifyState();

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
            clientState.readOnly = Boolean(msg.readOnly);
            notifyState();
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
    saveTranscript: () => Promise.resolve({ saved: false }),

    createSession: (req) => callRpc('createSession', req),
    listSessions: () => callRpc('listSessions'),
    submitPrompt: (sessionId, text) => {
      if (clientState.readOnly) return;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'pty:prompt', sessionId, text }));
      }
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
        currentSha: '',
        currentShortSha: '',
        latestSha: '',
        latestShortSha: '',
        updateAvailable: false,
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
