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
  remoteModules,
  setRemoteFitToPhone,
  subscribeRemoteClientState,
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
import { TOOL_LABEL, folderName, sendPrompt, sessionStatus } from './mobile/mobileUtils';
import './mobile/mobile.css';

interface MobileRemoteAppProps {
  onSwitchToDesktop: () => void;
}

type Route =
  | { screen: 'home' }
  | { screen: 'session'; id: string; view: 'chat' | 'terminal' }
  | { screen: 'module'; id: string };
type SheetKind = null | 'new' | 'home-menu' | 'session-menu';

const MONO = "'Cascadia Code', 'JetBrains Mono', ui-monospace, Menlo, monospace";

/** Keeps --mx-vh equal to the visible viewport, so the composer rides above the iOS keyboard. */
function useVisualViewportHeight(): void {
  useEffect(() => {
    const vv = window.visualViewport;
    const apply = () => {
      const h = vv ? vv.height : window.innerHeight;
      document.documentElement.style.setProperty('--mx-vh', `${Math.round(h)}px`);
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
  const [pending, setPending] = useState<Record<string, string[]>>({});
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
  const refreshAll = useCallback(async () => {
    const [s, list] = await Promise.all([
      window.termdesk.getSettings().catch(() => null),
      window.termdesk.listSessions().catch(() => null),
    ]);
    if (s) setSettings(s);
    if (list) setSessions(list);
    remoteModules
      .list()
      .then(setModules)
      .catch(() => {});
    // History scans can be slow on big machines; never block the session list on them.
    window.termdesk
      .scanHistory()
      .then((h) => {
        setHistory(h.items);
        setFolders(h.folders);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    refreshAll();
  }, [refreshAll, conn.reconnectCount]);

  // Modules turned on / off / updated on the PC.
  useEffect(
    () =>
      remoteModules.onListChanged(() => {
        remoteModules
          .list()
          .then(setModules)
          .catch(() => {});
      }),
    []
  );

  useEffect(() => {
    const offStatus = window.termdesk.onSessionStatus((u) =>
      setSessions((prev) => (prev.some((s) => s.id === u.id) ? prev.map((s) => (s.id === u.id ? { ...s, ...u } : s)) : [...prev, u]))
    );
    const offExit = window.termdesk.onSessionExit(({ sessionId, exitCode }) =>
      setSessions((prev) => prev.map((s) => (s.id === sessionId ? { ...s, status: 'exited', exitCode } : s)))
    );
    return () => {
      offStatus();
      offExit();
    };
  }, []);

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

  const openSession = useCallback((id: string, view: 'chat' | 'terminal' = 'chat') => {
    setSheet(null);
    setRoute((cur) => {
      if (cur.screen === 'home') pushNav();
      return { screen: 'session', id, view };
    });
  }, []);

  const openModule = useCallback((id: string) => {
    setSheet(null);
    setRoute((cur) => {
      if (cur.screen === 'home') pushNav();
      return { screen: 'module', id };
    });
  }, []);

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
      // Replace the sheet's history entry with the session screen.
      setSheet(null);
      setRoute({ screen: 'session', id: created.id, view: tool === 'shell' ? 'terminal' : 'chat' });
    } catch (err) {
      showToast((err as Error).message || 'Could not start the session');
    }
  };

  const resume = async (item: HistoryItem) => {
    if (conn.readOnly) return;
    const existing = sessions.find((s) => s.tool === item.tool && s.resumeId === item.id && s.status !== 'exited');
    if (existing) {
      openSession(existing.id);
      return;
    }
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
    }
  };

  const active = route.screen === 'session' ? sessions.find((s) => s.id === route.id) || null : null;
  const activeModule = route.screen === 'module' ? modules.find((m) => m.id === route.id) || null : null;

  const send = useCallback(
    (text: string) => {
      if (!active) return;
      sendPrompt(active.id, text);
      if (active.tool !== 'shell') {
        setPending((p) => ({ ...p, [active.id]: [...(p[active.id] || []), text] }));
      }
    },
    [active]
  );
  const promptsSeen = useCallback(
    (texts: string[]) => {
      if (!active) return;
      setPending((p) => ({ ...p, [active.id]: (p[active.id] || []).filter((t) => !texts.includes(t)) }));
    },
    [active]
  );
  // A prompt the transcript never shows (e.g. a slash command) should not linger forever.
  useEffect(() => {
    if (!active || !(pending[active.id] || []).length) return;
    const t = window.setTimeout(() => setPending((p) => ({ ...p, [active.id]: [] })), 20000);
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
  const offline = conn.connState !== 'connected';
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
              pendingPrompts={pending[active.id] || []}
              onPromptsSeen={promptsSeen}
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
            <Composer session={active} terminalMode={route.view === 'terminal'} onSend={send} onToast={showToast} />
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
              setSheet(null);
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
                  // Unwind the sheet's and the session's history entries; popstate returns home.
                  setSheet(null);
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
