import React, { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { ArrowDown } from 'lucide-react';
import type { AppSettings, TerminalSession } from '../../shared/types';
import { getTerminalTheme, setCustomThemes } from '../../shared/themes';
import { isPathPreviewableByName } from '../../shared/filePreview';
import { findPosixPaths } from '../../shared/pathText';

function findPathsInLine(lineText: string, windowsHost: boolean): Array<{ start: number; end: number; text: string }> {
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
  if (!windowsHost) for (const h of findPosixPaths(lineText)) add(h.index, h.text);
  return results;
}

interface TerminalViewProps {
  session: TerminalSession;
  settings: AppSettings | null;
  fontSize: number;
  /** Resize the PC's PTY to the phone (otherwise the PC's width wins and lines wrap here). */
  fitToPhone: boolean;
  reconnectCount: number;
  onOpenFile: (rawPath: string, baseCwd?: string) => void;
}

export const TerminalView: React.FC<TerminalViewProps> = ({
  session,
  settings,
  fontSize,
  fitToPhone,
  reconnectCount,
  onOpenFile,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const openFileRef = useRef(onOpenFile);
  openFileRef.current = onOpenFile;
  const [scrolledUp, setScrolledUp] = useState(false);

  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;
    setCustomThemes(settings?.customThemes);
    const preset = getTerminalTheme(settings?.theme || 'obsidian');
    const term = new Terminal({
      // a blinking cursor redraws the terminal twice a second for as long as it is open
      cursorBlink: false,
      cursorStyle: 'bar',
      fontSize,
      fontFamily: settings?.fontFamily || "'Cascadia Code', 'JetBrains Mono', ui-monospace, Menlo, monospace",
      lineHeight: 1.2,
      scrollback: 8000,
      allowProposedApi: true,
      theme: preset.xterm,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon((_e, uri) => window.termdesk.openExternal(uri).catch(() => {})));
    term.open(container);
    const pathLinks = term.registerLinkProvider({
      provideLinks: (lineNo, cb) => {
        const line = term.buffer.active.getLine(lineNo - 1);
        if (!line) return cb(undefined);
        const hits = findPathsInLine(line.translateToString(true), settings?.hostPlatform === 'win32').filter((h) => isPathPreviewableByName(h.text));
        if (!hits.length) return cb(undefined);
        cb(
          hits.map((h) => ({
            text: h.text,
            range: { start: { x: h.start + 1, y: lineNo }, end: { x: h.end, y: lineNo } },
            activate: (_ev, uri) => openFileRef.current(uri, session.cwd),
          }))
        );
      },
    });
    termRef.current = term;
    fitRef.current = fit;

    const input = term.onData((d) => window.termdesk.writeSession(session.id, d));
    const scroll = term.onScroll(() => {
      const b = term.buffer.active;
      setScrolledUp(b.baseY - b.viewportY > 4);
    });
    // Fit to the box on every size change, but tell the PC only once the size has settled and
    // only when it changed: the keyboard animation alone would resize the PC terminal many times
    // (each one a full redraw of the agent's screen).
    let sentSize = '';
    let resizeTimer: number | null = null;
    const syncFit = () => {
      try {
        fit.fit();
      } catch {
        return;
      }
      if (resizeTimer) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        const size = `${term.cols}x${term.rows}`;
        if (term.cols > 0 && term.rows > 0 && size !== sentSize) {
          sentSize = size;
          window.termdesk.resizeSession(session.id, term.cols, term.rows);
        }
      }, 150);
    };

    let alive = true;
    let hydrated = false;
    let pending: Array<{ data: string; seq: number }> = [];
    let pendingChars = 0;
    const unsub = window.termdesk.onSessionData(({ sessionId, data, seq }) => {
      if (sessionId !== session.id) return;
      if (hydrated) {
        term.write(data);
        return;
      }
      pending.push({ data, seq });
      pendingChars += data.length;
      // waiting for the snapshot (or retrying it): keep only the newest output
      while (pendingChars > 2_000_000 && pending.length > 1) pendingChars -= pending.shift()!.data.length;
    });
    // The first snapshot can fail (a proxy hiccup while the socket stays up): retry, or the
    // terminal would stay blank for good.
    let retryTimer: number | null = null;
    let retryDelay = 1500;
    const hydrate = () => {
      window.termdesk
        .getSessionBuffer(session.id)
        .then((snap) => {
          if (!alive) return;
          if (snap.buffer) term.write(snap.buffer);
          for (const c of pending) if (c.seq > snap.seq) term.write(c.data);
          pending = [];
          pendingChars = 0;
          hydrated = true;
          requestAnimationFrame(syncFit);
        })
        .catch(() => {
          if (!alive) return;
          retryTimer = window.setTimeout(hydrate, retryDelay);
          retryDelay = Math.min(10000, retryDelay * 2);
        });
    };
    hydrate();
    const ro = new ResizeObserver(syncFit);
    ro.observe(container);

    return () => {
      alive = false;
      if (retryTimer) window.clearTimeout(retryTimer);
      if (resizeTimer) window.clearTimeout(resizeTimer);
      ro.disconnect();
      unsub();
      input.dispose();
      scroll.dispose();
      pathLinks.dispose();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id, settings?.theme, reconnectCount]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontSize = fontSize;
    try {
      fitRef.current?.fit();
      // a new text size or "fit to phone" switched on: send the size now (the first-mount effect
      // sends it too, so this is only for later changes)
      if (term.cols > 0 && term.rows > 0) window.termdesk.resizeSession(session.id, term.cols, term.rows);
    } catch {
      // ignore
    }
  }, [fontSize, fitToPhone, session.id]);

  return (
    <div className="mx-term">
      <div className="mx-term-host" ref={hostRef} />
      {scrolledUp && (
        <button
          type="button"
          className="mx-jump"
          aria-label="Jump to bottom"
          onClick={() => {
            termRef.current?.scrollToBottom();
            setScrolledUp(false);
          }}
        >
          <ArrowDown size={18} />
        </button>
      )}
    </div>
  );
};
