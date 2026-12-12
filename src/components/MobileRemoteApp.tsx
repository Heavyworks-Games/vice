import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  Minus,
  Monitor,
  MoreVertical,
  Plus,
  Power,
  RotateCcw,
  Smartphone,
  SquareTerminal,
  MessageSquareText,
  WifiOff,
} from 'lucide-react';
import type {
  AppSettings,
  HistoryItem,
  PreviewTab,
  RemoteModuleInfo,
  TerminalSession,
  ToolKind,
  WorkspaceFolder,
} from '../shared/types';
import { getTerminalTheme, setCustomThemes } from '../shared/themes';
import {
  onRemoteSessionRemoved,
  remoteModules,
  remotePrompts,
  setRemoteFitToPhone,
  setRemotePtySubscription,
  subscribeRemoteClientState,
  type PromptDelivery,
  type RemoteClientState,
} from '../remote/webTransport';
import { ToolLogo } from './ToolIcons';
import { PreviewPane } from './PreviewPane';
import { ChatView } from './mobile/ChatView';
import { TerminalView } from './mobile/TerminalView';
import { Composer } from './mobile/Composer';
import { ConnDot, HomeScreen } from './mobile/HomeScreen';
import { ModuleView } from './mobile/ModuleView';
import { NewSessionSheet, Sheet, SheetAction } from './mobile/Sheets';
import { TOOL_LABEL, folderName, sessionStatus } from './mobile/mobileUtils';
import './mobile/mobile.css';

interface MobileRemoteAppProps {
  onSwitchToDesktop: () => void;
}

type Route =
  | { screen: 'home' }
  | { screen: 'session'; id: string; view: 'chat' | 'terminal' }
  | { screen: 'module'; id: string };
type SheetKind = null | 'new' | 'home-menu' | 'session-menu';

/** A prompt sent from this phone that the chat does not show yet. */
export interface PendingPrompt {
  id: string;
  text: string;
  state: PromptDelivery;
  at: number;
}

const MONO = "'Cascadia Code', 'JetBrains Mono', ui-monospace, Menlo, monospace";
const EMPTY_PENDING: PendingPrompt[] = [];

/** Keeps --mx-vh equal to the visible viewport, so the composer rides above the iOS keyboard. */
function useVisualViewportHeight(): void {
  useEffect(() => {
    const vv = window.visualViewport;
    const apply = () => {
      const h = vv ? vv.height : window.innerHeight;
      document.documentElement.style.setProperty('--mx-vh', `${Math.round(h)}px`);
      // keyboard up: the home-indicator gap under the composer is covered by it anyway
      document.documentElement.toggleAttribute('data-mx-kb', !!vv && window.innerHeight - vv.height > 120);
      // iOS scrolls the layout viewport when the keyboard opens; pin it back.
      if (vv && vv.offsetTop > 0) window.scrollTo(0, 0);
    };
    apply();
    vv?.addEventListener('resize', apply);
    vv?.addEventListener('scroll', apply);
    window.addEventListener('resize', apply);
    return () => {
      vv?.removeEventListener('resize', apply);
      vv?.removeEventListener('scroll', apply);
      window.removeEventListener('resize', apply);
    };
  }, []);
}

export const MobileRemoteApp: React.FC<MobileRemoteAppProps> = ({ onSwitchToDesktop }) => {
  const [conn, setConn] = useState<RemoteClientState>({
    connState: 'connecting',
    readOnly: false,
    fitToPhone: false,
    reconnectCount: 0,
  });
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [sessions, setSessions] = useState<TerminalSession[]>([]);
  const [folders, setFolders] = useState<WorkspaceFolder[]>([]);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [modules, setModules] = useState<RemoteModuleInfo[]>([]);
  const [route, setRoute] = useState<Route>({ screen: 'home' });
  const [preview, setPreview] = useState<PreviewTab | null>(null);
  const [sheet, setSheet] = useState<SheetKind>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [fontSize, setFontSize] = useState(12);
  const [pending, setPending] = useState<Record<string, PendingPrompt[]>>({});
  const [resumingId, setResumingId] = useState<string | null>(null);
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const [modulesLoaded, setModulesLoaded] = useState(false);
  const previewSeq = useRef(0);
  const toastTimer = useRef<number | null>(null);

  useVisualViewportHeight();
  useEffect(() => subscribeRemoteClientState(setConn), []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  // --- data ---------------------------------------------------------------------------
  const loadModules = useCallback(() => {
    remoteModules
      .list()
      .then((list) => {
        setModules(list);
        setModulesLoaded(true);
      })
      .catch(() => {});
  }, []);
  const lastHistoryScan = useRef(0);
  const historyBusy = useRef(false);
  const loadHistory = useCallback(() => {
    // The scan reads every transcript on the PC: never two at once, nor twice in a few seconds.
    if (historyBusy.current || Date.now() - lastHistoryScan.current < 5000) return;
    historyBusy.current = true;
    // History scans can be slow on big machines; never block the session list on them.
    window.termdesk
      .scanHistory()
      .then((h) => {
        lastHistoryScan.current = Date.now();
        setHistory(h.items);
        setFolders(h.folders);
      })
      .catch(() => {})
      .finally(() => {
        historyBusy.current = false;
      });
  }, []);

  /** true when the session list loaded (the screen is usable). */
  const refreshAll = useCallback(async () => {
    const [s, list] = await Promise.all([
      window.termdesk.getSettings().catch(() => null),
      window.termdesk.listSessions().catch(() => null),
    ]);
    if (s) setSettings(s);
    if (list) {
      setSessions(list);
      setSessionsLoaded(true);
    }
    loadModules();
    loadHistory();
    return Boolean(list);
  }, [loadModules, loadHistory]);

  // Load on start and after every (re)connect; a first load that fails (flaky network while the
  // page opened) is retried instead of leaving an empty home screen.
  const connected = conn.connState === 'connected';
  useEffect(() => {
    if (!connected && sessionsLoaded) return;
    let alive = true;
    let timer: number | null = null;
    let delay = 2000;
    const attempt = () => {
      refreshAll().then((ok) => {
        if (!alive || ok) return;
        timer = window.setTimeout(attempt, delay);
        delay = Math.min(15000, delay * 2);
      });
    };
    attempt();
    return () => {
      alive = false;
      if (timer) window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshAll, connected, conn.reconnectCount]);

  // Recent chats: rescan when the phone comes back to the page (at most every 30 s).
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastHistoryScan.current > 30_000) loadHistory();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [loadHistory]);

  // Modules turned on / off / updated on the PC.
  useEffect(() => remoteModules.onListChanged(loadModules), [loadModules]);

  useEffect(() => {
    // A turn that ends adds to the chat history: rescan a few seconds later (once per burst).
    let rescan: number | null = null;
    const scheduleRescan = () => {
      if (rescan) return;
      rescan = window.setTimeout(() => {
        rescan = null;
        loadHistory();
      }, 4000);
    };
    const offStatus = window.termdesk.onSessionStatus((u) =>
      setSessions((prev) => {
        const old = prev.find((s) => s.id === u.id);
        if (old && old.status === 'running' && u.status !== 'running') scheduleRescan();
        return old ? prev.map((s) => (s.id === u.id ? { ...s, ...u } : s)) : [...prev, u];
      })
    );
    const offExit = window.termdesk.onSessionExit(({ sessionId, exitCode }) => {
      scheduleRescan();
      setSessions((prev) => prev.map((s) => (s.id === sessionId ? { ...s, status: 'exited', exitCode } : s)));
    });
    return () => {
      offStatus();
      offExit();
      if (rescan) window.clearTimeout(rescan);
    };
  }, [loadHistory]);

  // --- navigation (wired to the phone's Back button / gesture) -------------------------
  const routeRef = useRef(route);
  routeRef.current = route;
  const previewRef = useRef(preview);
  previewRef.current = preview;
  const sheetRef = useRef(sheet);
  sheetRef.current = sheet;

  useEffect(() => {
    window.history.replaceState({ mx: 0 }, '');
    const onPop = () => {
      if (sheetRef.current) setSheet(null);
      else if (previewRef.current) setPreview(null);
      else if (routeRef.current.screen !== 'home') setRoute({ screen: 'home' });
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const pushNav = () => window.history.pushState({ mx: 1 }, '');
  const back = () => window.history.back();

  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const openSession = useCallback((id: string, view?: 'chat' | 'terminal') => {
    // a shell has no chat: it opens on its terminal, like a newly started one
    const shell = sessionsRef.current.find((s) => s.id === id)?.tool === 'shell';
    setSheet(null);
    setRoute((cur) => {
      if (cur.screen === 'home') pushNav();
      return { screen: 'session', id, view: view || (shell ? 'terminal' : 'chat') };
    });
  }, []);

  const openModule = useCallback((id: string) => {
    setSheet(null);
    setRoute((cur) => {
      if (cur.screen === 'home') pushNav();
      return { screen: 'module', id };
    });
  }, []);

  // A session closed on the PC (or from another device) leaves the list.
  useEffect(
    () =>
      onRemoteSessionRemoved((sid) => {
        const gone = sessionsRef.current.find((s) => s.id === sid);
        setSessions((prev) => prev.filter((s) => s.id !== sid));
        setPending((p) => {
          if (!p[sid]) return p;
          const next = { ...p };
          delete next[sid];
          return next;
        });
        // leaving the screen is done by the routeMissing effect below
        const r = routeRef.current;
        if (gone && r.screen === 'session' && r.id === sid) showToast(`“${gone.title}” was closed on your PC`);
      }),
    [showToast]
  );

  // The open session or module is gone (closed, module turned off): return to the list, so the
  // Back button and the screen agree again.
  const routeMissing =
    (route.screen === 'session' && sessionsLoaded && !sessions.some((s) => s.id === route.id)) ||
    (route.screen === 'module' && modulesLoaded && !modules.some((m) => m.id === route.id));
  useEffect(() => {
    if (!routeMissing) return;
    if (sheetRef.current || previewRef.current) {
      setSheet(null);
      setPreview(null);
      setRoute({ screen: 'home' });
    } else {
      window.history.back();
    }
  }, [routeMissing]);

  // Terminal output is streamed only for the session on screen (the list needs none of it).
  const watchedSession = route.screen === 'session' ? route.id : null;
  useEffect(() => {
    setRemotePtySubscription(watchedSession ? [watchedSession] : []);
  }, [watchedSession]);
  useEffect(() => () => setRemotePtySubscription(null), []);

  const openSheet = (k: Exclude<SheetKind, null>) => {
    pushNav();
    setSheet(k);
  };
  const closeSheet = () => {
    if (sheetRef.current) back();
  };

  const openFile = useCallback(
    async (rawPath: string, baseCwd?: string) => {
      const info = await window.termdesk.inspectLocalFile(rawPath, baseCwd).catch(() => null);
      if (!info || !info.ok) {
        showToast(info?.error || 'Could not open the file');
        return;
      }
      if (info.kind === 'folder' || info.kind === 'unsupported') {
        showToast(`${info.name} can't be previewed on the phone`);
        return;
      }
      previewSeq.current += 1;
      if (!previewRef.current) pushNav();
      setPreview({
        id: `preview-${previewSeq.current}`,
        path: info.path,
        name: info.name,
        kind: info.kind,
        line: info.line,
        reloadNonce: previewSeq.current,
      });
    },
    [showToast]
  );

  // --- actions ------------------------------------------------------------------------
  const startSession = async (tool: ToolKind, cwd: string) => {
    try {
      const created = await window.termdesk.createSession({ tool, cwd });
      setSessions((prev) => (prev.some((s) => s.id === created.id) ? prev : [...prev, created]));
      // Replace the sheet's history entry with the session screen; if the sheet was closed while
      // the PC was starting it, that entry is gone and the session needs its own.
      if (!sheetRef.current) pushNav();
      setSheet(null);
      setRoute({ screen: 'session', id: created.id, view: tool === 'shell' ? 'terminal' : 'chat' });
    } catch (err) {
      showToast((err as Error).message || 'Could not start the session');
    }
  };

  const resume = async (item: HistoryItem) => {
    // one at a time: a second tap on a slow link would start the same chat twice on the PC
    if (conn.readOnly || resumingId) return;
    const existing = sessions.find(
      (s) => s.tool === item.tool && (s.chatId === item.id || s.resumeId === item.id) && s.status !== 'exited'
    );
    if (existing) {
      openSession(existing.id);
      return;
    }
    setResumingId(item.id);
    try {
      const created = await window.termdesk.createSession({
        tool: item.tool,
        cwd: item.cwd,
        title: item.title,
        profileId: item.profileId,
        resumeId: item.id,
      });
      setSessions((prev) => (prev.some((s) => s.id === created.id) ? prev : [...prev, created]));
      openSession(created.id);
    } catch (err) {
      showToast((err as Error).message || 'Could not resume the chat');
    } finally {
      setResumingId(null);
    }
  };

  const active = route.screen === 'session' ? sessions.find((s) => s.id === route.id) || null : null;
  const activeModule = route.screen === 'module' ? modules.find((m) => m.id === route.id) || null : null;

  /** Sends a prompt to the open session; false (the draft is kept) when it cannot go now. */
  const send = useCallback(
    (text: string): boolean => {
      if (!active) return false;
      // While the agent shows a menu (permission, choice), the paste + Enter of a message would
      // press Enter on that menu and pick its highlighted option.
      if (active.status === 'waiting' && active.tool !== 'shell') {
        showToast(`${TOOL_LABEL[active.tool]} is waiting for a choice: pick an option above first`);
        return false;
      }
      const id = remotePrompts.send(active.id, text);
      if (!connected) showToast('Not connected right now: it is sent when your PC is back');
      if (active.tool !== 'shell') {
        const entry: PendingPrompt = { id, text, state: 'sending', at: Date.now() };
        setPending((p) => ({ ...p, [active.id]: [...(p[active.id] || []), entry] }));
      }
      return true;
    },
    [active, connected, showToast]
  );
  const retryPrompt = useCallback(
    (id: string) => {
      if (!active) return;
      const old = (pending[active.id] || []).find((p) => p.id === id);
      // the failed bubble goes only once the new try is under way (a refused retry keeps it)
      if (!old || !send(old.text)) return;
      setPending((p) => ({ ...p, [active.id]: (p[active.id] || []).filter((x) => x.id !== id) }));
    },
    [active, pending, send]
  );
  // Delivery reports from the PC.
  useEffect(
    () =>
      remotePrompts.onChange((id, state) => {
        if (state === 'failed') showToast('A message could not be sent to your PC');
        setPending((p) => {
          let hit = false;
          const next: Record<string, PendingPrompt[]> = {};
          for (const [sid, list] of Object.entries(p)) {
            next[sid] = list.map((x) => (x.id === id ? ((hit = true), { ...x, state }) : x));
          }
          return hit ? next : p;
        });
      }),
    [showToast]
  );
  const promptsSeen = useCallback(
    (ids: string[]) => {
      if (!active) return;
      setPending((p) => ({ ...p, [active.id]: (p[active.id] || []).filter((x) => !ids.includes(x.id)) }));
    },
    [active]
  );
  // A delivered prompt the chat never shows (a slash command, a reply typed into a menu) should
  // not linger: drop it a few minutes after delivery. A queued one (the agent was busy) shows up
  // in the chat only when the agent takes it, so this is not short.
  useEffect(() => {
    if (!active) return;
    const delivered = (pending[active.id] || []).filter((x) => x.state === 'delivered');
    if (!delivered.length) return;
    const oldest = Math.min(...delivered.map((x) => x.at));
    const wait = Math.max(1000, oldest + 3 * 60_000 - Date.now());
    const t = window.setTimeout(() => {
      const cutoff = Date.now() - 3 * 60_000;
      setPending((p) => ({ ...p, [active.id]: (p[active.id] || []).filter((x) => !(x.state === 'delivered' && x.at <= cutoff)) }));
    }, wait);
    return () => window.clearTimeout(t);
  }, [active, pending]);

  // --- theme --------------------------------------------------------------------------
  setCustomThemes(settings?.customThemes);
  const theme = getTerminalTheme(settings?.theme || 'obsidian');
  const themeVars = useMemo(
    () =>
      ({
        '--bg-root': theme.ui.bgRoot,
        '--bg-panel': theme.ui.bgPanel,
        '--bg-elevated': theme.ui.bgElevated,
        '--bg-hover': theme.ui.bgHover,
        '--bg-active': theme.ui.bgActive,
        '--text-primary': theme.ui.textPrimary,
        '--text-secondary': theme.ui.textSecondary,
        '--text-muted': theme.ui.textMuted,
        '--border-subtle': theme.ui.borderSubtle,
        '--border-default': theme.ui.borderDefault,
        '--accent-primary': theme.ui.accentPrimary,
        '--accent-primary-soft': theme.ui.accentPrimarySoft,
        '--accent-claude': theme.ui.accentClaude,
        '--accent-agy': theme.ui.accentAgy,
        '--accent-shell': theme.ui.accentShell,
        '--accent-codex': '#2ec49c',
        '--accent-danger': theme.ui.accentDanger,
        '--btn-primary-text': theme.ui.btnPrimaryText,
        colorScheme: theme.ui.isLight ? 'light' : 'dark',
      }) as React.CSSProperties,
    [theme]
  );
  useEffect(() => {
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme.ui.bgRoot);
    document.body.style.background = theme.ui.bgRoot;
  }, [theme]);

  // --- render -------------------------------------------------------------------------
  const offline = !connected;
  const st = active ? sessionStatus(active) : null;
  const extraFolders = Array.from(new Set(sessions.map((s) => s.cwd).filter(Boolean)));

  return (
    <div className={`mx-app ${theme.ui.isLight ? 'light' : ''}`} style={themeVars}>
      {offline && (
        <div className="mx-offline">
          <WifiOff size={14} />
          {conn.connState === 'connecting' ? 'Connecting to your PC…' : 'Connection lost. Reconnecting…'}
        </div>
      )}

      {activeModule ? (
        <ModuleView
          module={activeModule}
          connected={conn.connState === 'connected'}
          reconnectCount={conn.reconnectCount}
          onBack={back}
          onToast={showToast}
        />
      ) : route.screen !== 'session' || !active ? (
        <HomeScreen
          sessions={sessions}
          history={history}
          folders={folders}
          modules={modules}
          connState={conn.connState}
          readOnly={conn.readOnly}
          onOpenSession={(id) => openSession(id)}
          onOpenModule={openModule}
          onResume={resume}
          resumingId={resumingId}
          onNew={() => openSheet('new')}
          onMenu={() => openSheet('home-menu')}
        />
      ) : (
        <div className="mx-screen">
          <header className="mx-appbar session">
            <button type="button" className="mx-iconbtn" aria-label="Back" onClick={back}>
              <ChevronLeft size={24} />
            </button>
            <div className="mx-appbar-session">
              <span className="mx-appbar-session-title">
                <ToolLogo tool={active.tool} size={14} />
                <span>{active.title}</span>
              </span>
              <span className="mx-appbar-session-sub">
                <span className={`mx-status ${st?.tone}`}>{st?.label}</span>
                {active.cwd ? ` · ${folderName(active.cwd)}` : ''}
              </span>
            </div>
            <button
              type="button"
              className={`mx-iconbtn ${route.view === 'terminal' ? 'on' : ''}`}
              aria-label={route.view === 'chat' ? 'Show terminal' : 'Show chat'}
              onClick={() =>
                setRoute({ screen: 'session', id: active.id, view: route.view === 'chat' ? 'terminal' : 'chat' })
              }
            >
              {route.view === 'chat' ? <SquareTerminal size={20} /> : <MessageSquareText size={20} />}
            </button>
            <button type="button" className="mx-iconbtn" aria-label="Session options" onClick={() => openSheet('session-menu')}>
              <MoreVertical size={20} />
            </button>
          </header>

          {route.view === 'chat' ? (
            <ChatView
              session={active}
              reconnectCount={conn.reconnectCount}
              readOnly={conn.readOnly}
              pendingPrompts={pending[active.id] || EMPTY_PENDING}
              onPromptsSeen={promptsSeen}
              onRetryPrompt={retryPrompt}
              onOpenFile={openFile}
              onOpenTerminal={() => setRoute({ screen: 'session', id: active.id, view: 'terminal' })}
            />
          ) : (
            <TerminalView
              session={active}
              settings={settings}
              fontSize={fontSize}
              fitToPhone={conn.fitToPhone}
              reconnectCount={conn.reconnectCount}
              onOpenFile={openFile}
            />
          )}

          {active.status === 'exited' ? (
            <div className="mx-ended">
              This session has ended.
              {!conn.readOnly && (
                <button
                  type="button"
                  className="mx-btn"
                  onClick={() => window.termdesk.restartSession(active.id).catch((e) => showToast(String(e.message || e)))}
                >
                  <RotateCcw size={14} /> Restart
                </button>
              )}
            </div>
          ) : conn.readOnly ? (
            <div className="mx-ended">Read-only: you can watch, but not type.</div>
          ) : (
            <Composer
              session={active}
              terminalMode={route.view === 'terminal'}
              connected={connected}
              onSend={send}
              onToast={showToast}
            />
          )}
        </div>
      )}

      {preview && (
        <div className="mx-preview">
          <header className="mx-appbar">
            <button type="button" className="mx-iconbtn" aria-label="Back" onClick={back}>
              <ChevronLeft size={24} />
            </button>
            <span className="mx-appbar-title small">{preview.name}</span>
          </header>
          <div className="mx-preview-body">
            <PreviewPane
              tab={preview}
              leafId="mobile-preview"
              focused
              canZoom={false}
              isZoomed={false}
              fontSize={13}
              fontFamily={settings?.fontFamily || MONO}
              onFocus={() => {}}
              onClose={back}
              onToggleZoom={() => {}}
              onDockDrop={() => {}}
            />
          </div>
        </div>
      )}

      {sheet === 'new' && (
        <NewSessionSheet folders={folders} extraFolders={extraFolders} onClose={closeSheet} onStart={startSession} />
      )}
      {sheet === 'home-menu' && (
        <Sheet onClose={closeSheet}>
          <div className="mx-sheet-status">
            <ConnDot state={conn.connState} />
            <span>{conn.readOnly ? 'Read-only access' : 'Full control'}</span>
          </div>
          <SheetAction
            icon={<Monitor size={18} />}
            label="Desktop layout"
            sub="The full Vice window, for tablets and big screens"
            onClick={() => {
              // close the sheet through history (its entry must not stay behind), then switch;
              // the desktop layout shows every session's terminal, so it gets all their output
              closeSheet();
              setRemotePtySubscription(null);
              onSwitchToDesktop();
            }}
          />
        </Sheet>
      )}
      {sheet === 'session-menu' && active && (
        <Sheet title={active.title} onClose={closeSheet}>
          {route.screen === 'session' && route.view === 'terminal' && (
            <>
              <div className="mx-sheet-row">
                <span>Text size</span>
                <div className="mx-stepper">
                  <button type="button" aria-label="Smaller" onClick={() => setFontSize((f) => Math.max(8, f - 1))}>
                    <Minus size={16} />
                  </button>
                  <span>{fontSize}</span>
                  <button type="button" aria-label="Larger" onClick={() => setFontSize((f) => Math.min(20, f + 1))}>
                    <Plus size={16} />
                  </button>
                </div>
              </div>
              {!conn.readOnly && (
                <SheetAction
                  icon={<Smartphone size={18} />}
                  label={conn.fitToPhone ? 'Stop fitting to phone' : 'Fit terminal to phone'}
                  sub={
                    conn.fitToPhone
                      ? 'The PC terminal keeps the phone’s width until you turn this off'
                      : 'Resizes the PC terminal to the phone’s width (no wrapped lines)'
                  }
                  onClick={() => {
                    setRemoteFitToPhone(!conn.fitToPhone);
                    closeSheet();
                  }}
                />
              )}
            </>
          )}
          <SheetAction
            icon={<ToolLogo tool={active.tool} size={18} />}
            label={`${TOOL_LABEL[active.tool]} in ${folderName(active.cwd) || 'home folder'}`}
            sub={active.cwd}
            disabled
            onClick={() => {}}
          />
          {!conn.readOnly && (
            <>
              <SheetAction
                icon={<RotateCcw size={18} />}
                label="Restart session"
                onClick={() => {
                  closeSheet();
                  window.termdesk.restartSession(active.id).catch((e) => showToast(String(e.message || e)));
                }}
              />
              <SheetAction
                icon={<Power size={18} />}
                label="End session"
                sub="Closes it on the PC too"
                danger
                onClick={() => {
                  const id = active.id;
                  if (!window.confirm(`End “${active.title}” on your PC?`)) return;
                  // Unwind the sheet's and the session's history entries (one popstate for both,
                  // so the screen is set here rather than left to it).
                  setSheet(null);
                  setRoute({ screen: 'home' });
                  window.history.go(-2);
                  window.termdesk
                    .killSession(id)
                    .then(() => setSessions((prev) => prev.filter((s) => s.id !== id)))
                    .catch((e) => showToast(String(e.message || e)));
                }}
              />
            </>
          )}
        </Sheet>
      )}

      {toast && (
        <div className="mx-toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
};
