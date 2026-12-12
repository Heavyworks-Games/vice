import React, { useEffect, useRef, useState } from 'react';
import { ChevronLeft, LayoutGrid, RotateCcw } from 'lucide-react';
import type { RemoteModuleInfo } from '../../shared/types';
import { remoteModules, type RemoteViewerMessage } from '../../remote/webTransport';

interface ModuleViewProps {
  module: RemoteModuleInfo;
  connected: boolean;
  reconnectCount: number;
  onBack: () => void;
  onToast: (msg: string) => void;
}

/** Messages the module page (its window.vice shim) posts to the phone app. */
type FromPage =
  | { __vice: 1; t: 'ready' }
  | { __vice: 1; t: 'invoke'; id: number; channel: string; args: unknown[] }
  | { __vice: 1; t: 'send'; channel: string; args: unknown[] }
  | { __vice: 1; t: 'open-external'; url: string };

/** Events that arrive before the page is ready wait here (a backend can push on attach). */
const MAX_BUFFERED = 500;

export const ModuleIcon: React.FC<{ module: RemoteModuleInfo; size?: number }> = ({ module, size = 20 }) =>
  module.iconUrl ? (
    <img src={module.iconUrl} alt="" width={size} height={size} style={{ objectFit: 'contain' }} />
  ) : (
    <LayoutGrid size={size} />
  );

/**
 * A Vice module's UI, full screen on the phone. The page runs in a sandboxed iframe (no access
 * to the app's origin); its window.vice talks to this component, which forwards to the module's
 * backend on the PC over the app's socket.
 */
export const ModuleView: React.FC<ModuleViewProps> = ({ module, connected, reconnectCount, onBack, onToast }) => {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const viewRef = useRef<number | null>(null);
  const readyRef = useRef(false);
  const bufferRef = useRef<RemoteViewerMessage[]>([]);
  const [src, setSrc] = useState<string | null>(null);
  const [frameKey, setFrameKey] = useState(0);
  /** Bumped by Reload after an error: opens the view on the PC again. */
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const toPage = (msg: Record<string, unknown>) => {
    try {
      frameRef.current?.contentWindow?.postMessage({ ...msg, __vice: 1 }, '*');
    } catch {
      // page gone
    }
  };

  const deliver = (m: RemoteViewerMessage) => {
    if (m.t === 'event' || m.t === 'theme') {
      if (!readyRef.current) {
        if (bufferRef.current.length < MAX_BUFFERED) bufferRef.current.push(m);
        return;
      }
      toPage(m as unknown as Record<string, unknown>);
    }
  };

  // Open (and after a reconnect, re-open) the view on the PC.
  useEffect(() => {
    if (!connected) return;
    let cancelled = false;
    let view: number | null = null;
    let off: (() => void) | null = null;
    setError(null);
    remoteModules
      .open(module.id)
      .then((res) => {
        if (cancelled) {
          remoteModules.close(res.view);
          return;
        }
        view = res.view;
        viewRef.current = res.view;
        readyRef.current = false;
        bufferRef.current = [];
        off = remoteModules.onMessage(res.view, (m) => {
          if (m.t === 'reload') {
            readyRef.current = false;
            bufferRef.current = [];
            setFrameKey((k) => k + 1);
          } else if (m.t === 'closed') {
            if (viewRef.current === res.view) viewRef.current = null;
            if (cancelled) return;
            toPage({ t: 'closed' });
            // A dropped socket also closes views: the reconnect re-opens them.
            if (!m.lost) setError('This module was turned off or removed on the PC.');
          } else {
            deliver(m);
          }
        });
        setSrc(res.url);
        // A fresh view needs a fresh page: the old one may have missed events while offline.
        setFrameKey((k) => k + 1);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message || 'Could not open the module.');
      });
    return () => {
      cancelled = true;
      off?.();
      if (view !== null) remoteModules.close(view);
      if (viewRef.current === view) viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [module.id, connected, reconnectCount, attempt]);

  // Calls from the page.
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      const frame = frameRef.current;
      if (!frame || ev.source !== frame.contentWindow) return;
      const msg = ev.data as FromPage;
      if (!msg || msg.__vice !== 1) return;
      const view = viewRef.current;
      switch (msg.t) {
        case 'ready': {
          readyRef.current = true;
          const queued = bufferRef.current.splice(0);
          for (const m of queued) toPage(m as unknown as Record<string, unknown>);
          if (view !== null) remoteModules.loaded(view);
          return;
        }
        case 'invoke': {
          const id = Number(msg.id);
          if (view === null) {
            toPage({ t: 'result', id, ok: false, error: 'Not connected to your PC.' });
            return;
          }
          remoteModules
            .invoke(view, String(msg.channel), Array.isArray(msg.args) ? msg.args : [])
            .then((value) => toPage({ t: 'result', id, ok: true, value }))
            .catch((err: Error) => toPage({ t: 'result', id, ok: false, error: err.message || String(err) }));
          return;
        }
        case 'send':
          if (view !== null) remoteModules.send(view, String(msg.channel), Array.isArray(msg.args) ? msg.args : []);
          return;
        case 'open-external':
          if (/^https?:\/\//i.test(String(msg.url))) window.open(String(msg.url), '_blank', 'noopener,noreferrer');
          else onToast('That link only opens on the PC.');
          return;
        default:
          return;
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [onToast]);

  return (
    <div className="mx-screen">
      <header className="mx-appbar session">
        <button type="button" className="mx-iconbtn" aria-label="Back" onClick={onBack}>
          <ChevronLeft size={24} />
        </button>
        <div className="mx-appbar-session">
          <span className="mx-appbar-session-title">
            <ModuleIcon module={module} size={16} />
            <span>{module.title}</span>
          </span>
          <span className="mx-appbar-session-sub">Module · on your PC</span>
        </div>
        <button
          type="button"
          className="mx-iconbtn"
          aria-label="Reload"
          onClick={() => {
            readyRef.current = false;
            bufferRef.current = [];
            // after an error there is no page to reload: open the view on the PC again
            if (error) setAttempt((a) => a + 1);
            else setFrameKey((k) => k + 1);
          }}
        >
          <RotateCcw size={19} />
        </button>
      </header>
      {error ? (
        <div className="mx-module-msg">
          <p>{error}</p>
          <button type="button" className="mx-btn" onClick={onBack}>
            Back
          </button>
        </div>
      ) : src ? (
        <iframe
          key={frameKey}
          ref={frameRef}
          className="mx-module-frame"
          title={module.title}
          src={src}
          sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"
          referrerPolicy="no-referrer"
        />
      ) : (
        <div className="mx-module-msg">{connected ? 'Opening…' : 'Waiting for your PC…'}</div>
      )}
    </div>
  );
};
