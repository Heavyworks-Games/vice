import React, { useEffect, useRef, useState } from 'react';
import { ArrowUp, Keyboard, Loader2, Plus, Square } from 'lucide-react';
import type { TerminalSession } from '../../shared/types';
import { KEYS, TOOL_LABEL } from './mobileUtils';

interface ComposerProps {
  session: TerminalSession;
  /** Terminal view: the key row is always shown. */
  terminalMode: boolean;
  onSend: (text: string) => void;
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

export const Composer: React.FC<ComposerProps> = ({ session, terminalMode, onSend, onToast }) => {
  const [keysOpen, setKeysOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const working = session.status === 'running' && session.tool !== 'shell';

  // Drafts are kept per session; the state remembers which session its text belongs to.
  const drafts = useRef(new Map<string, string>());
  const [draftState, setDraftState] = useState({ id: session.id, text: '' });
  const draft = draftState.id === session.id ? draftState.text : drafts.current.get(session.id) || '';
  const setDraft = (next: string | ((prev: string) => string)) => {
    const id = session.id;
    setDraftState((prev) => {
      const base = prev.id === id ? prev.text : drafts.current.get(id) || '';
      const text = typeof next === 'function' ? next(base) : next;
      drafts.current.set(id, text);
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
    onSend(text);
    setDraft('');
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
              onClick={() => window.termdesk.writeSession(session.id, k.seq)}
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
          enterKeyHint="send"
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
          {draft.trim() || !working ? (
            <button type="button" className="mx-send" aria-label="Send" disabled={!draft.trim()} onClick={send}>
              <ArrowUp size={18} strokeWidth={2.5} />
            </button>
          ) : (
            <button
              type="button"
              className="mx-send stop"
              aria-label={`Interrupt ${TOOL_LABEL[session.tool]}`}
              onClick={() => window.termdesk.writeSession(session.id, KEYS.esc)}
            >
              <Square size={12} fill="currentColor" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
