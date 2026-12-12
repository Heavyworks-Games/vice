import React, { useEffect, useRef, useState } from 'react';
import { ArrowUp, Keyboard, Loader2, Plus, Square } from 'lucide-react';
import type { TerminalSession } from '../../shared/types';
import { KEYS, TOOL_LABEL } from './mobileUtils';

// Unsent text per session. Kept outside the component (it unmounts when you go back to the list)
// and in localStorage, so a draft survives switching chats and reloading the page.
const DRAFTS_KEY = 'vice.mobile.drafts.v1';
const drafts: Map<string, string> = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(DRAFTS_KEY) || '{}') as Record<string, unknown>;
    return new Map(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === 'string'));
  } catch {
    return new Map<string, string>();
  }
})();
let saveTimer: number | null = null;
function saveDraft(id: string, text: string): void {
  if (text) drafts.set(id, text);
  else drafts.delete(id);
  if (saveTimer) window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    saveTimer = null;
    try {
      // newest 30 only
      const entries = [...drafts.entries()].slice(-30);
      localStorage.setItem(DRAFTS_KEY, JSON.stringify(Object.fromEntries(entries)));
    } catch {
      /* storage full or off */
    }
  }, 300);
}

interface ComposerProps {
  session: TerminalSession;
  /** Terminal view: the key row is always shown. */
  terminalMode: boolean;
  /** The socket to the PC is up (keys typed while it is down would be lost). */
  connected: boolean;
  /** false: the message cannot go now and the draft is kept. */
  onSend: (text: string) => boolean;
  onToast: (msg: string) => void;
}

const KEY_ROW: Array<{ label: string; seq: string; aria?: string }> = [
  { label: 'Esc', seq: KEYS.esc },
  { label: 'Tab', seq: KEYS.tab },
  { label: '⇧Tab', seq: KEYS.shiftTab, aria: 'Shift Tab' },
  { label: '↑', seq: KEYS.up, aria: 'Up' },
  { label: '↓', seq: KEYS.down, aria: 'Down' },
  { label: '←', seq: KEYS.left, aria: 'Left' },
  { label: '→', seq: KEYS.right, aria: 'Right' },
  { label: '⏎', seq: KEYS.enter, aria: 'Enter' },
  { label: '^C', seq: KEYS.ctrlC, aria: 'Control C' },
];

export const Composer: React.FC<ComposerProps> = ({ session, terminalMode, connected, onSend, onToast }) => {
  const [keysOpen, setKeysOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  // Right after Send the button would turn into Stop under the finger: a double tap (or a
  // second tap because nothing seemed to happen) must not interrupt the agent.
  const [justSent, setJustSent] = useState(false);
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const working = session.status === 'running' && session.tool !== 'shell';
  useEffect(() => {
    if (!justSent) return;
    const t = window.setTimeout(() => setJustSent(false), 1500);
    return () => window.clearTimeout(t);
  }, [justSent]);

  /** Keys go straight to the terminal: there is no queue for them, so say when they cannot. */
  const sendKeys = (seq: string) => {
    if (!connected) {
      onToast('Not connected to your PC');
      return;
    }
    window.termdesk.writeSession(session.id, seq);
  };

  // Drafts are kept per session; the state remembers which session its text belongs to.
  const [draftState, setDraftState] = useState(() => ({ id: session.id, text: drafts.get(session.id) || '' }));
  const draft = draftState.id === session.id ? draftState.text : drafts.get(session.id) || '';
  const setDraft = (next: string | ((prev: string) => string)) => {
    const id = session.id;
    setDraftState((prev) => {
      const base = prev.id === id ? prev.text : drafts.get(id) || '';
      const text = typeof next === 'function' ? next(base) : next;
      saveDraft(id, text);
      return { id, text };
    });
  };
  useEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`;
  }, [draft]);

  const send = () => {
    const text = draft.trim();
    if (!text) return;
    if (!onSend(text)) return;
    setDraft('');
    setJustSent(true);
  };

  const upload = async (file: File) => {
    setUploading(true);
    try {
      const resp = await fetch('/api/upload', {
        method: 'POST',
        headers: {
          'Content-Type': file.type || 'image/png',
          'X-File-Name': encodeURIComponent(file.name || 'photo.png'),
        },
        body: file,
      });
      const json = (await resp.json().catch(() => ({}))) as { ok?: boolean; path?: string; error?: string };
      if (!resp.ok || !json.ok || !json.path) {
        onToast(json.error || 'Upload failed');
        return;
      }
      const quoted = /\s/.test(json.path) ? `"${json.path}"` : json.path;
      setDraft((d) => `${d}${d && !d.endsWith(' ') ? ' ' : ''}[Image: ${quoted}] `);
      taRef.current?.focus();
    } catch {
      onToast('Could not upload the image');
    } finally {
      setUploading(false);
    }
  };

  const showKeys = terminalMode || keysOpen;

  return (
    <div className="mx-composer">
      {showKeys && (
        <div className="mx-keys" role="toolbar" aria-label="Terminal keys">
          {KEY_ROW.map((k) => (
            <button
              key={k.label}
              type="button"
              aria-label={k.aria || k.label}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => sendKeys(k.seq)}
            >
              {k.label}
            </button>
          ))}
        </div>
      )}
      <div className="mx-composer-card">
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) upload(f).catch(() => {});
          }}
        />
        <textarea
          ref={taRef}
          rows={1}
          value={draft}
          // Return on an on-screen keyboard adds a line (the send button sends): label it so
          enterKeyHint="enter"
          placeholder={session.tool === 'shell' ? 'Run a command' : `Reply to ${TOOL_LABEL[session.tool]}…`}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            // Hardware keyboards: Enter sends, Shift+Enter adds a line. On-screen keyboards
            // insert a newline with Return; the send button sends.
            if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) {
              e.preventDefault();
              send();
            }
          }}
        />
        <div className="mx-composer-actions">
          <button
            type="button"
            className="mx-composer-icon"
            aria-label="Attach a photo"
            disabled={uploading}
            onClick={() => fileRef.current?.click()}
          >
            {uploading ? <Loader2 size={19} className="spin" /> : <Plus size={20} />}
          </button>
          {!terminalMode && (
            <button
              type="button"
              className={`mx-composer-icon ${keysOpen ? 'active' : ''}`}
              aria-label="Terminal keys"
              aria-pressed={keysOpen}
              onClick={() => setKeysOpen((v) => !v)}
            >
              <Keyboard size={19} />
            </button>
          )}
          <span className="mx-composer-spacer" />
          {draft.trim() || !working || justSent ? (
            <button
              type="button"
              className="mx-send"
              aria-label="Send"
              disabled={!draft.trim()}
              // keep the keyboard up: the next message is often typed right away
              onPointerDown={(e) => e.preventDefault()}
              onClick={send}
            >
              <ArrowUp size={18} strokeWidth={2.5} />
            </button>
          ) : (
            <button
              type="button"
              className="mx-send stop"
              aria-label={`Interrupt ${TOOL_LABEL[session.tool]}`}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => sendKeys(KEYS.esc)}
            >
              <Square size={12} fill="currentColor" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
