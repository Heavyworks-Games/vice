import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import {
  ArrowDown,
  BellRing,
  Check,
  CornerDownLeft,
  Folder,
  Globe,
  History,
  ImagePlus,
  Layers,
  Loader2,
  Menu,
  MessageSquareText,
  Monitor,
  Plus,
  Power,
  RefreshCw,
  Send,
  Smartphone,
  Terminal as TerminalIcon,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  HistoryItem,
  PreviewTab,
  TerminalSession,
  ToolKind,
  WorkspaceFolder,
} from '../shared/types';
import { getTerminalTheme, setCustomThemes } from '../shared/themes';
import { isPathPreviewableByName } from '../shared/filePreview';
import {
  setRemoteFitToPhone,
  subscribeRemoteClientState,
  type RemoteClientState,
} from '../remote/webTransport';
import { AgyIcon, ClaudeIcon, CodexIcon, ShellIcon, ToolLogo } from './ToolIcons';
import { PreviewFileIcon, PreviewPane } from './PreviewPane';
import { MobileChatView } from './MobileChatView';
import { ViceLogo } from './ViceLogo';

interface MobileRemoteAppProps {
  onSwitchToDesktop: () => void;
}

function findPathsInLine(lineText: string): Array<{ start: number; end: number; text: string }> {
  const results: Array<{ start: number; end: number; text: string }> = [];
  const used: Array<[number, number]> = [];
  const overlaps = (s: number, e: number) => used.some(([us, ue]) => s < ue && e > us);
  const add = (s: number, raw: string) => {
    const trimmed = raw.replace(/[.,;)\]]+$/, '');
    const e = s + trimmed.length;
    if (trimmed.length < 4 || overlaps(s, e)) return;
    used.push([s, e]);
    results.push({ start: s, end: e, text: trimmed });
  };

  const quotedRe = /["']([A-Za-z]:[\\/][^"'\r\n<>|*?\t]{2,})["']/g;
  let m: RegExpExecArray | null;
  while ((m = quotedRe.exec(lineText)) !== null) {
    const inner = m[1].trim();
    add(m.index + m[0].indexOf(inner), inner);
  }
  const extRe =
    /(?:^|[\s([{'"])([A-Za-z]:[\\/](?:[^\\/:*?"<>|\r\n]+[\\/])*[^\\/:*?"<>|\r\n]+\.[A-Za-z0-9]{1,8}(?::\d+(?::\d+)?)?)/g;
  while ((m = extRe.exec(lineText)) !== null) {
    const cand = m[1].trim();
    add(m.index + m[0].indexOf(cand), cand);
  }
  return results;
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
  const [previewTabs, setPreviewTabs] = useState<PreviewTab[]>([]);
  const [folders, setFolders] = useState<WorkspaceFolder[]>([]);
  const [historyItems, setHistoryItems] = useState<HistoryItem[]>([]);
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);

  const [activeId, setActiveId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'chat' | 'terminal'>('chat');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<'history' | 'folders' | 'active'>('history');
  const [promptDraft, setPromptDraft] = useState('');
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [uploadBanner, setUploadBanner] = useState<string | null>(null);
  const [fontSize, setFontSize] = useState(11);
  const [scrolledUp, setScrolledUp] = useState(false);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const previewSeqRef = useRef(0);
  const openFileRef = useRef<(p: string, cwd?: string) => void>(() => {});

  useEffect(() => subscribeRemoteClientState(setConn), []);

  const refreshAll = useCallback(async () => {
    try {
      const [s, list, hist] = await Promise.all([
        window.termdesk.getSettings(),
        window.termdesk.listSessions(),
        window.termdesk.scanHistory(),
      ]);
      setSettings(s);
      setSessions(list);
      setFolders(hist.folders);
      setHistoryItems(hist.items);
      setActiveId((prev) => {
        if (prev && (list.some((x) => x.id === prev) || prev.startsWith('preview-'))) return prev;
        return list[0]?.id || null;
      });
    } catch {
      // ignore while offline
    }
  }, []);

  useEffect(() => {
    refreshAll();
  }, [refreshAll, conn.reconnectCount]);

  useEffect(() => {
    const unsubStatus = window.termdesk.onSessionStatus((updated) => {
      setSessions((prev) => {
        const exists = prev.some((s) => s.id === updated.id);
        return exists ? prev.map((s) => (s.id === updated.id ? { ...s, ...updated } : s)) : [...prev, updated];
      });
      setActiveId((prev) => prev || updated.id);
    });
    const unsubExit = window.termdesk.onSessionExit(({ sessionId, exitCode }) => {
      setSessions((prev) =>
        prev.map((s) => (s.id === sessionId ? { ...s, status: 'exited', exitCode } : s))
      );
    });
    return () => {
      unsubStatus();
      unsubExit();
    };
  }, []);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeId) || null,
    [sessions, activeId]
  );
  const activePreview = useMemo(
    () => previewTabs.find((p) => p.id === activeId) || null,
    [previewTabs, activeId]
  );

  const handleOpenFileInTab = useCallback(async (rawPath: string, baseCwd?: string) => {
    const inspected = await window.termdesk.inspectLocalFile(rawPath, baseCwd);
    if (!inspected.ok || inspected.kind === 'folder' || inspected.kind === 'unsupported') return;
    setPreviewTabs((prev) => {
      const existing = prev.find((t) => t.path.toLowerCase() === inspected.path.toLowerCase());
      if (existing) {
        setActiveId(existing.id);
        return prev.map((t) =>
          t.id === existing.id
            ? { ...t, line: inspected.line, reloadNonce: t.reloadNonce + 1 }
            : t
        );
      }
      previewSeqRef.current += 1;
      const next: PreviewTab = {
        id: `preview-${previewSeqRef.current}`,
        path: inspected.path,
        name: inspected.name,
        kind: inspected.kind,
        line: inspected.line,
        reloadNonce: 1,
      };
      setActiveId(next.id);
      return [...prev, next];
    });
  }, []);

  openFileRef.current = handleOpenFileInTab;

  // Mount / hydrate xterm for the currently selected session (only when in raw Terminal view)
  useEffect(() => {
    if (viewMode !== 'terminal' || !activeSession || !hostRef.current) return;
    const container = hostRef.current;
    setCustomThemes(settings?.customThemes);
    const preset = getTerminalTheme(settings?.theme || 'obsidian');

    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: 'bar',
      fontSize,
      fontFamily:
        settings?.fontFamily || "'Cascadia Code', 'JetBrains Mono', Consolas, monospace",
      lineHeight: 1.24,
      scrollback: 8000,
      allowProposedApi: true,
      theme: preset.xterm,
      windowsPty: { backend: 'conpty' },
    });

    const fit = new FitAddon();
    const links = new WebLinksAddon((_e, uri) => {
      window.termdesk.openExternal(uri).catch(() => {});
    });
    term.loadAddon(fit);
    term.loadAddon(links);
    term.open(container);

    const pathDisposable = term.registerLinkProvider({
      provideLinks: (lineNo, cb) => {
        const line = term.buffer.active.getLine(lineNo - 1);
        if (!line) return cb(undefined);
        const hits = findPathsInLine(line.translateToString(true)).filter((h) =>
          isPathPreviewableByName(h.text)
        );
        if (hits.length === 0) return cb(undefined);
        cb(
          hits.map((h) => ({
            text: h.text,
            range: { start: { x: h.start + 1, y: lineNo }, end: { x: h.end, y: lineNo } },
            activate: (_ev, uri) => openFileRef.current(uri, activeSession.cwd),
          }))
        );
      },
    });

    termRef.current = term;
    fitRef.current = fit;

    const inputDisp = term.onData((data) => {
      window.termdesk.writeSession(activeSession.id, data);
    });

    const scrollDisp = term.onScroll(() => {
      const buf = term.buffer.active;
      setScrolledUp(buf.baseY - buf.viewportY > 4);
    });

    const syncFit = () => {
      try {
        fit.fit();
        if (term.cols > 0 && term.rows > 0) {
          window.termdesk.resizeSession(activeSession.id, term.cols, term.rows);
        }
      } catch {
        // ignore
      }
    };

    let alive = true;
    let hydrated = false;
    let pending: Array<{ data: string; seq: number }> = [];

    const unsubData = window.termdesk.onSessionData(({ sessionId, data, seq }) => {
      if (sessionId !== activeSession.id) return;
      if (!hydrated) pending.push({ data, seq });
      else term.write(data);
    });

    window.termdesk
      .getSessionBuffer(activeSession.id)
      .then((snap) => {
        if (!alive) return;
        if (snap.buffer) term.write(snap.buffer);
        for (const chunk of pending) {
          if (chunk.seq > snap.seq) term.write(chunk.data);
        }
        pending = [];
        hydrated = true;
        requestAnimationFrame(syncFit);
      })
      .catch(() => {});

    const ro = new ResizeObserver(() => syncFit());
    ro.observe(container);

    return () => {
      alive = false;
      ro.disconnect();
      unsubData();
      inputDisp.dispose();
      scrollDisp.dispose();
      pathDisposable.dispose();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [viewMode, activeSession?.id, settings?.theme, conn.reconnectCount]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontSize = fontSize;
    try {
      fitRef.current?.fit();
      if (activeSession && term.cols > 0 && term.rows > 0) {
        window.termdesk.resizeSession(activeSession.id, term.cols, term.rows);
      }
    } catch {
      // ignore
    }
  }, [fontSize, conn.fitToPhone, activeSession]);

  const sendKey = (seq: string) => {
    if (!activeSession || conn.readOnly) return;
    window.termdesk.writeSession(activeSession.id, seq);
  };

  const handleSendPrompt = () => {
    if (!activeSession || conn.readOnly || !promptDraft.trim()) return;
    const text = promptDraft;
    const isMulti = text.includes('\n');
    const body = isMulti ? `\x1b[200~${text}\x1b[201~` : text;
    window.termdesk.writeSession(activeSession.id, body);
    setTimeout(() => {
      window.termdesk.writeSession(activeSession.id, '\r');
    }, isMulti ? 45 : 15);
    setPromptDraft('');
  };

  const handleUploadImage = async (file: File) => {
    if (!activeSession || conn.readOnly || uploadingPhoto) return;
    setUploadingPhoto(true);
    setUploadBanner(null);
    try {
      const resp = await fetch('/api/upload', {
        method: 'POST',
        headers: {
          'Content-Type': file.type || 'image/png',
          'X-File-Name': encodeURIComponent(file.name || 'photo.png'),
        },
        body: file,
      });
      const json = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        path?: string;
        error?: string;
      };
      if (!resp.ok || !json.ok || !json.path) {
        setUploadBanner(json.error || 'Upload failed');
      } else {
        const quoted = /\s/.test(json.path) ? `"${json.path}"` : json.path;
        const token = `[Image: ${quoted}] `;
        setPromptDraft((prev) => (prev ? `${prev} ${token}` : token));
        setUploadBanner('Image uploaded to PC — ready to send');
        window.setTimeout(() => setUploadBanner(null), 3200);
      }
    } catch {
      setUploadBanner('Network error uploading image');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleLaunchNew = async (tool: ToolKind) => {
    if (conn.readOnly) return;
    const created = await window.termdesk.createSession({
      tool,
      cwd: selectedFolder || '',
    });
    setSessions((prev) => (prev.some((s) => s.id === created.id) ? prev : [...prev, created]));
    setActiveId(created.id);
    setDrawerOpen(false);
  };

  const handleResumeHistory = async (item: HistoryItem) => {
    if (conn.readOnly) return;
    const existing = sessions.find(
      (s) => s.tool === item.tool && s.resumeId === item.id && s.status !== 'exited'
    );
    if (existing) {
      setActiveId(existing.id);
      setDrawerOpen(false);
      return;
    }
    const created = await window.termdesk.createSession({
      tool: item.tool,
      cwd: item.cwd || selectedFolder || '',
      title: item.title,
      profileId: item.profileId,
      resumeId: item.id,
    });
    setSessions((prev) => (prev.some((s) => s.id === created.id) ? prev : [...prev, created]));
    setActiveId(created.id);
    setDrawerOpen(false);
  };

  const filteredHistory = useMemo(() => {
    if (!selectedFolder) return historyItems.slice(0, 60);
    const norm = selectedFolder.toLowerCase();
    return historyItems.filter((h) => h.cwd.toLowerCase() === norm).slice(0, 60);
  }, [historyItems, selectedFolder]);

  setCustomThemes(settings?.customThemes);
  const activeTheme = getTerminalTheme(settings?.theme || 'obsidian');

  return (
    <div
      className="mobile-shell"
      style={
        {
          '--bg-root': activeTheme.ui.bgRoot,
          '--bg-titlebar': activeTheme.ui.bgTitlebar,
          '--bg-sidebar': activeTheme.ui.bgSidebar,
          '--bg-panel': activeTheme.ui.bgPanel,
          '--bg-elevated': activeTheme.ui.bgElevated,
          '--bg-hover': activeTheme.ui.bgHover,
          '--bg-active': activeTheme.ui.bgActive,
          '--accent-primary': activeTheme.ui.accentPrimary,
          '--accent-primary-soft': activeTheme.ui.accentPrimarySoft,
          '--accent-claude': activeTheme.ui.accentClaude,
          '--accent-agy': activeTheme.ui.accentAgy,
          '--accent-shell': activeTheme.ui.accentShell,
          '--accent-danger': activeTheme.ui.accentDanger,
        } as React.CSSProperties
      }
    >
      {/* Mobile Top Header */}
      <header className="mobile-header">
        <div className="mobile-header-left">
          <button className="icon-btn" onClick={() => setDrawerOpen(true)} title="Menu">
            <Menu size={18} />
          </button>
          <ViceLogo size={20} />
          <div className="mobile-conn-pill" data-state={conn.connState}>
            {conn.connState === 'connected' ? <Wifi size={11} /> : <WifiOff size={11} />}
            <span>
              {conn.connState === 'connected'
                ? 'Live'
                : conn.connState === 'reconnecting'
                  ? 'Reconnecting...'
                  : 'Offline'}
            </span>
          </div>
          {conn.readOnly && <span className="mobile-ro-badge">RO</span>}
        </div>

        <div className="mobile-header-right">
          {activeSession && !activePreview && (
            <div className="mobile-mode-switch" role="group" aria-label="View mode">
              <button
                className={viewMode === 'chat' ? 'active' : ''}
                onClick={() => setViewMode('chat')}
                title="Readable Chat / Reader View"
              >
                <MessageSquareText size={12} /> Chat
              </button>
              <button
                className={viewMode === 'terminal' ? 'active' : ''}
                onClick={() => setViewMode('terminal')}
                title="Raw xterm Terminal"
              >
                <TerminalIcon size={12} /> Term
              </button>
            </div>
          )}

          {viewMode === 'terminal' && (
            <>
              <button
                className="mini-action-btn"
                onClick={() => setFontSize((f) => Math.max(8, f - 1))}
                title="Smaller font"
              >
                A−
              </button>
              <button
                className="mini-action-btn"
                onClick={() => setFontSize((f) => Math.min(20, f + 1))}
                title="Larger font"
              >
                A+
              </button>
              <button
                className={`mini-action-btn ${conn.fitToPhone ? 'active' : ''}`}
                onClick={() => setRemoteFitToPhone(!conn.fitToPhone)}
                title={
                  conn.fitToPhone
                    ? 'Fit to Phone ON (resizes PC PTY to phone width)'
                    : 'PC Width Master (keeps PC layout untouched)'
                }
              >
                <Smartphone size={13} />
              </button>
            </>
          )}
          <button
            className="mini-action-btn"
            onClick={onSwitchToDesktop}
            title="Switch to Full Desktop Layout"
          >
            <Monitor size={13} />
          </button>
        </div>
      </header>

      {/* Reconnecting / PC Offline Banner */}
      {conn.connState !== 'connected' && (
        <div className="mobile-offline-banner">
          <RefreshCw size={12} className="spin" />
          <span>
            {conn.connState === 'connecting'
              ? 'Connecting to Vice on PC...'
              : 'PC offline or restarting — reconnecting automatically...'}
          </span>
        </div>
      )}

      {/* Horizontal Scrollable Session & Preview Tabs */}
      <div className="mobile-tabs-strip">
        {sessions.map((s) => (
          <button
            key={s.id}
            className={`mobile-tab-chip ${activeId === s.id ? 'active' : ''}`}
            onClick={() => setActiveId(s.id)}
          >
            <span className={`status-dot ${s.status}`} />
            <ToolLogo tool={s.tool} size={12} />
            <span>{s.title}</span>
          </button>
        ))}

        {previewTabs.map((p) => (
          <div
            key={p.id}
            className={`mobile-tab-chip ${activeId === p.id ? 'active' : ''}`}
            onClick={() => setActiveId(p.id)}
          >
            <PreviewFileIcon kind={p.kind} size={12} />
            <span>{p.name}</span>
            <button
              className="tab-close"
              onClick={(e) => {
                e.stopPropagation();
                setPreviewTabs((prev) => prev.filter((x) => x.id !== p.id));
                if (activeId === p.id) setActiveId(sessions[0]?.id || null);
              }}
            >
              <X size={11} />
            </button>
          </div>
        ))}

        {!conn.readOnly && (
          <button
            className="mobile-tab-chip add"
            onClick={() => {
              setDrawerTab('history');
              setDrawerOpen(true);
            }}
          >
            <Plus size={13} /> New
          </button>
        )}
      </div>

      {/* Main Terminal or Preview Viewport */}
      <main className="mobile-stage">
        {activePreview ? (
          <PreviewPane
            tab={activePreview}
            leafId="mobile-leaf"
            focused
            canZoom={false}
            isZoomed={false}
            fontSize={fontSize}
            fontFamily={
              settings?.fontFamily || "'Cascadia Code', 'JetBrains Mono', Consolas, monospace"
            }
            onFocus={() => {}}
            onClose={() => {
              setPreviewTabs((prev) => prev.filter((x) => x.id !== activePreview.id));
              setActiveId(sessions[0]?.id || null);
            }}
            onToggleZoom={() => {}}
            onDockDrop={() => {}}
          />
        ) : activeSession && viewMode === 'chat' ? (
          <MobileChatView
            session={activeSession}
            fontFamily={
              settings?.fontFamily || "'Cascadia Code', 'JetBrains Mono', Consolas, monospace"
            }
            reconnectCount={conn.reconnectCount}
            onOpenFile={handleOpenFileInTab}
            onSwitchToTerminal={() => setViewMode('terminal')}
          />
        ) : activeSession ? (
          <div className="mobile-term-wrap">
            <div className="mobile-term-host" ref={hostRef} />
            {scrolledUp && (
              <button
                className="jump-bottom-btn"
                onClick={() => {
                  termRef.current?.scrollToBottom();
                  setScrolledUp(false);
                }}
              >
                <ArrowDown size={13} /> Bottom
              </button>
            )}
          </div>
        ) : (
          <div className="mobile-empty">
            <ViceLogo size={42} />
            <div style={{ fontSize: 15, fontWeight: 700 }}>No Active Terminals on PC</div>
            <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
              Launch Claude, AGY, or Shell directly on your PC from here.
            </div>
            {!conn.readOnly && (
              <div className="mobile-launch-row">
                <button className="launch-btn mono-claude" onClick={() => handleLaunchNew('claude')}>
                  <ClaudeIcon size={13} className="tool-svg-claude" /> Claude
                </button>
                <button className="launch-btn mono-agy" onClick={() => handleLaunchNew('agy')}>
                  <AgyIcon size={13} className="tool-svg-agy" /> AGY
                </button>
                <button className="launch-btn" onClick={() => handleLaunchNew('codex')}>
                  <CodexIcon size={13} className="tool-svg-codex" /> Codex
                </button>
                <button className="launch-btn" onClick={() => handleLaunchNew('shell')}>
                  <ShellIcon size={13} className="tool-svg-shell" /> Shell
                </button>
              </div>
            )}
          </div>
        )}
      </main>

      {/* Mobile Smart Approval Bar + Touch Quick-Keys & Prompt Composer */}
      {activeSession && !conn.readOnly && (
        <div className="mobile-input-dock">
          {activeSession.status === 'waiting' && (
            <div className="mobile-approval-bar">
              <span className="mobile-approval-label">
                <BellRing size={13} /> Approval needed
              </span>
              <div className="mobile-approval-btns">
                <button className="approve-btn allow" onClick={() => sendKey('y\r')}>
                  <Check size={13} /> Allow
                </button>
                <button className="approve-btn confirm" onClick={() => sendKey('\r')}>
                  <CornerDownLeft size={12} /> Enter
                </button>
                <button className="approve-btn deny" onClick={() => sendKey('n\r')}>
                  <X size={13} /> Deny
                </button>
              </div>
            </div>
          )}

          <div className="mobile-quick-keys">
            <button onClick={() => sendKey('\x1b')}>Esc</button>
            <button onClick={() => sendKey('\t')}>Tab</button>
            <button onClick={() => sendKey('\x03')}>Ctrl+C</button>
            <button onClick={() => sendKey('\x1b[A')}>↑</button>
            <button onClick={() => sendKey('\x1b[B')}>↓</button>
            <button onClick={() => sendKey('y\r')}>y</button>
            <button onClick={() => sendKey('n\r')}>n</button>
            <button onClick={() => sendKey('\r')}>
              <CornerDownLeft size={12} />
            </button>
          </div>

          {uploadBanner && <div className="mobile-upload-toast">{uploadBanner}</div>}

          <div className="mobile-prompt-row">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) handleUploadImage(file).catch(() => {});
              }}
            />
            <button
              className="mobile-attach-btn"
              disabled={uploadingPhoto}
              title="Upload photo or screenshot from phone to PC"
              onClick={() => fileInputRef.current?.click()}
            >
              {uploadingPhoto ? <Loader2 size={15} className="spin" /> : <ImagePlus size={15} />}
            </button>
            <textarea
              rows={1}
              value={promptDraft}
              onChange={(e) => setPromptDraft(e.target.value)}
              placeholder={`Message ${activeSession.title}...`}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSendPrompt();
                }
              }}
            />
            <button
              className="mobile-send-btn"
              disabled={!promptDraft.trim()}
              onClick={handleSendPrompt}
            >
              <Send size={15} />
            </button>
          </div>
        </div>
      )}

      {/* Slide-Over Navigation Drawer */}
      {drawerOpen && (
        <div className="mobile-drawer-backdrop" onClick={() => setDrawerOpen(false)}>
          <aside className="mobile-drawer" onClick={(e) => e.stopPropagation()}>
            <div className="mobile-drawer-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <ViceLogo size={20} />
                <span style={{ fontWeight: 700 }}>Vice</span>
              </div>
              <button className="icon-btn" onClick={() => setDrawerOpen(false)}>
                <X size={16} />
              </button>
            </div>

            {!conn.readOnly && (
              <div className="mobile-drawer-launch">
                <button className="launch-btn mono-claude" onClick={() => handleLaunchNew('claude')}>
                  <ClaudeIcon size={13} className="tool-svg-claude" /> Claude
                </button>
                <button className="launch-btn mono-agy" onClick={() => handleLaunchNew('agy')}>
                  <AgyIcon size={13} className="tool-svg-agy" /> AGY
                </button>
                <button className="launch-btn" onClick={() => handleLaunchNew('codex')}>
                  <CodexIcon size={13} className="tool-svg-codex" /> Codex
                </button>
                <button className="launch-btn" onClick={() => handleLaunchNew('shell')}>
                  <ShellIcon size={13} className="tool-svg-shell" /> Shell
                </button>
              </div>
            )}

            <div className="sidebar-nav-tabs" style={{ margin: '8px 10px' }}>
              <button
                className={`sidebar-nav-tab ${drawerTab === 'history' ? 'active' : ''}`}
                onClick={() => setDrawerTab('history')}
              >
                <History size={12} /> History
              </button>
              <button
                className={`sidebar-nav-tab ${drawerTab === 'folders' ? 'active' : ''}`}
                onClick={() => setDrawerTab('folders')}
              >
                <Folder size={12} /> Folders
              </button>
              <button
                className={`sidebar-nav-tab ${drawerTab === 'active' ? 'active' : ''}`}
                onClick={() => setDrawerTab('active')}
              >
                <Layers size={12} /> Active ({sessions.length})
              </button>
            </div>

            <div className="mobile-drawer-list">
              {drawerTab === 'folders' && (
                <>
                  <button
                    className={`folder-card ${selectedFolder === null ? 'selected' : ''}`}
                    style={{ width: '100%', textAlign: 'left' }}
                    onClick={() => {
                      setSelectedFolder(null);
                      setDrawerTab('history');
                    }}
                  >
                    <div className="folder-card-main">
                      <Globe size={15} color="var(--accent-primary)" />
                      <div className="folder-info">
                        <div className="folder-card-name">Any</div>
                        <div className="folder-card-meta">All folders ({historyItems.length})</div>
                      </div>
                    </div>
                  </button>
                  {folders.map((f) => (
                    <button
                      key={f.path}
                      className={`folder-card ${selectedFolder === f.path ? 'selected' : ''}`}
                      style={{ width: '100%', textAlign: 'left' }}
                      onClick={() => {
                        setSelectedFolder(f.path);
                        setDrawerTab('history');
                      }}
                    >
                      <div className="folder-card-main">
                        <Folder size={15} color="var(--text-muted)" />
                        <div className="folder-info">
                          <div className="folder-card-name">{f.name}</div>
                          <div className="folder-card-meta">{f.path}</div>
                        </div>
                      </div>
                    </button>
                  ))}
                </>
              )}

              {drawerTab === 'history' &&
                filteredHistory.map((h) => (
                  <button
                    key={`${h.tool}-${h.id}`}
                    className="history-card"
                    style={{ width: '100%', textAlign: 'left' }}
                    onClick={() => handleResumeHistory(h)}
                  >
                    <div className="history-card-top">
                      <span className="tool-chip-mono">
                        <ToolLogo tool={h.tool} size={11} /> {h.tool.toUpperCase()}
                      </span>
                      {h.cwd && (
                        <span className="history-folder-chip">{h.cwd.split('\\').pop()}</span>
                      )}
                    </div>
                    <div className="history-card-title">{h.title}</div>
                  </button>
                ))}

              {drawerTab === 'active' &&
                sessions.map((s) => (
                  <div
                    key={s.id}
                    className={`folder-card ${activeId === s.id ? 'selected' : ''}`}
                    onClick={() => {
                      setActiveId(s.id);
                      setDrawerOpen(false);
                    }}
                  >
                    <div className="folder-card-main">
                      <span className={`status-dot ${s.status}`} />
                      <ToolLogo tool={s.tool} size={13} />
                      <div className="folder-info">
                        <div className="folder-card-name">{s.title}</div>
                        <div className="folder-card-meta">{s.cwd}</div>
                      </div>
                    </div>
                    {!conn.readOnly && (
                      <button
                        className="icon-btn danger"
                        onClick={(e) => {
                          e.stopPropagation();
                          window.termdesk.killSession(s.id).then(() => {
                            setSessions((prev) => prev.filter((x) => x.id !== s.id));
                          });
                        }}
                      >
                        <Power size={13} />
                      </button>
                    )}
                  </div>
                ))}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
};
