import React, { useEffect, useMemo, useState } from 'react';
import { ChevronRight, Lock, MoreVertical, Plus, Search, X } from 'lucide-react';
import type { HistoryItem, RemoteModuleInfo, TerminalSession, WorkspaceFolder } from '../../shared/types';
import { ToolLogo } from '../ToolIcons';
import { ViceLogo } from '../ViceLogo';
import { ModuleIcon } from './ModuleView';
import { folderName, relativeTime, sessionRank, sessionStatus } from './mobileUtils';
import type { RemoteConnState } from '../../remote/webTransport';

interface HomeScreenProps {
  sessions: TerminalSession[];
  history: HistoryItem[];
  folders: WorkspaceFolder[];
  /** Modules that opted in to the phone ("mobile" in vice-module.json). */
  modules: RemoteModuleInfo[];
  connState: RemoteConnState;
  readOnly: boolean;
  onOpenSession: (id: string) => void;
  onOpenModule: (id: string) => void;
  onResume: (item: HistoryItem) => void;
  /** A recent chat being reopened on the PC (its row says so and ignores taps). */
  resumingId?: string | null;
  onNew: () => void;
  onMenu: () => void;
}

export const ConnDot: React.FC<{ state: RemoteConnState }> = ({ state }) => (
  <span className={`mx-conn ${state}`} title={state === 'connected' ? 'Connected to your PC' : 'Reconnecting'}>
    <i />
    {state === 'connected' ? 'PC' : state === 'connecting' ? 'Connecting' : 'Reconnecting'}
  </span>
);

const SessionRow: React.FC<{ s: TerminalSession; onOpen: () => void }> = ({ s, onOpen }) => {
  const st = sessionStatus(s);
  return (
    <button type="button" className={`mx-row tone-${st.tone}`} onClick={onOpen}>
      <span className={`mx-avatar tool-${s.tool}`}>
        <ToolLogo tool={s.tool} size={20} />
        <span className={`mx-avatar-dot ${st.tone}`} />
      </span>
      <span className="mx-row-main">
        <span className="mx-row-title">{s.title}</span>
        <span className="mx-row-sub">
          <span className={`mx-status ${st.tone}`}>{st.label}</span>
          {s.cwd && <span> · {folderName(s.cwd)}</span>}
        </span>
      </span>
      <span className="mx-row-side">
        <span className="mx-row-time">{relativeTime(s.lastActivityAt)}</span>
        <ChevronRight size={16} />
      </span>
    </button>
  );
};

export const HomeScreen: React.FC<HomeScreenProps> = ({
  sessions,
  history,
  folders,
  modules,
  connState,
  readOnly,
  onOpenSession,
  onOpenModule,
  onResume,
  resumingId,
  onNew,
  onMenu,
}) => {
  const [query, setQuery] = useState('');
  const [folder, setFolder] = useState<string | null>(null);
  // "3m" labels are computed at render: re-render once a minute while the page is visible.
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => {
      if (document.visibilityState === 'visible') setTick((n) => n + 1);
    }, 60_000);
    return () => window.clearInterval(t);
  }, []);

  const live = useMemo(
    () =>
      [...sessions].sort((a, b) => sessionRank(a) - sessionRank(b) || (b.lastActivityAt || 0) - (a.lastActivityAt || 0)),
    [sessions]
  );
  const q = query.trim().toLowerCase();
  const liveFiltered = q
    ? live.filter((s) => `${s.title} ${s.cwd} ${s.tool}`.toLowerCase().includes(q))
    : live;
  const recent = useMemo(() => {
    // Hide chats that are already open as live sessions.
    // chatId: the chat a Claude session is on now (fresh chats, /clear, /resume); resumeId: where it started
    const openIds = new Set(sessions.flatMap((s) => [s.chatId, s.resumeId]).filter(Boolean));
    return history
      .filter((h) => !openIds.has(h.id))
      .filter((h) => !folder || h.cwd.toLowerCase() === folder.toLowerCase())
      .filter((h) => !q || `${h.title} ${h.preview || ''} ${h.cwd}`.toLowerCase().includes(q))
      .slice(0, 80);
  }, [history, sessions, folder, q]);
  const folderChips = folders.slice(0, 12);

  return (
    <div className="mx-screen">
      <header className="mx-appbar">
        <div className="mx-appbar-brand">
          <ViceLogo size={24} />
          <span className="mx-appbar-title">Vice</span>
          <ConnDot state={connState} />
          {readOnly && (
            <span className="mx-ro">
              <Lock size={11} /> Read-only
            </span>
          )}
        </div>
        <button type="button" className="mx-iconbtn" aria-label="More" onClick={onMenu}>
          <MoreVertical size={20} />
        </button>
      </header>

      <div className="mx-scroll">
        <label className="mx-search">
          <Search size={16} />
          <input
            type="search"
            placeholder="Search sessions and chats"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button type="button" aria-label="Clear" onClick={() => setQuery('')}>
              <X size={15} />
            </button>
          )}
        </label>

        <section className="mx-section">
          <h2 className="mx-section-title">On your PC</h2>
          {liveFiltered.length === 0 ? (
            <div className="mx-empty-card">
              {q ? 'No open session matches.' : 'Nothing running right now.'}
              {!readOnly && !q && (
                <button type="button" className="mx-btn primary" onClick={onNew}>
                  <Plus size={15} /> Start a session
                </button>
              )}
            </div>
          ) : (
            <div className="mx-list-card">
              {liveFiltered.map((s) => (
                <SessionRow key={s.id} s={s} onOpen={() => onOpenSession(s.id)} />
              ))}
            </div>
          )}
        </section>

        {modules.length > 0 && !q && (
          <section className="mx-section">
            <h2 className="mx-section-title">Modules</h2>
            <div className="mx-list-card">
              {modules.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className="mx-row"
                  disabled={!m.usable}
                  onClick={() => onOpenModule(m.id)}
                >
                  <span className="mx-avatar small mx-module-avatar">
                    <ModuleIcon module={m} size={18} />
                  </span>
                  <span className="mx-row-main">
                    <span className="mx-row-title">{m.title}</span>
                    <span className="mx-row-sub">
                      {m.usable ? m.description || 'Vice module' : 'Needs full control (this device is read-only)'}
                    </span>
                  </span>
                  <span className="mx-row-side">
                    <ChevronRight size={16} />
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}

        <section className="mx-section">
          <h2 className="mx-section-title">Recent chats</h2>
          {folderChips.length > 1 && (
            <div className="mx-chips" role="tablist">
              <button type="button" className={`mx-chip ${folder === null ? 'active' : ''}`} onClick={() => setFolder(null)}>
                All
              </button>
              {folderChips.map((f) => (
                <button
                  key={f.path}
                  type="button"
                  className={`mx-chip ${folder === f.path ? 'active' : ''}`}
                  onClick={() => setFolder(folder === f.path ? null : f.path)}
                >
                  {f.name || folderName(f.path)}
                </button>
              ))}
            </div>
          )}
          {recent.length === 0 ? (
            <div className="mx-empty-card">{q || folder ? 'No chats match.' : 'No past chats found on the PC.'}</div>
          ) : (
            <div className="mx-list-card">
              {recent.map((h) => (
                <button
                  key={`${h.tool}-${h.id}`}
                  type="button"
                  className="mx-row"
                  disabled={readOnly || resumingId === h.id}
                  onClick={() => onResume(h)}
                >
                  <span className={`mx-avatar small tool-${h.tool}`}>
                    <ToolLogo tool={h.tool} size={16} />
                  </span>
                  <span className="mx-row-main">
                    <span className="mx-row-title">{h.title || 'Untitled chat'}</span>
                    <span className="mx-row-sub">
                      {resumingId === h.id ? (
                        'Opening on your PC…'
                      ) : (
                        <>
                          {folderName(h.cwd)}
                          {h.messageCount ? ` · ${h.messageCount} messages` : ''}
                        </>
                      )}
                    </span>
                  </span>
                  <span className="mx-row-side">
                    <span className="mx-row-time">{relativeTime(h.updatedAt)}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>
        <div className="mx-fab-pad" />
      </div>

      {!readOnly && (
        <button type="button" className="mx-fab" onClick={onNew}>
          <Plus size={20} strokeWidth={2.5} /> New
        </button>
      )}
    </div>
  );
};
