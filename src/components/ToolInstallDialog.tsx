import React, { useEffect, useRef } from 'react';
import { Download, X } from 'lucide-react';
import type { ToolInstallInfo } from '../shared/types';

interface ToolInstallDialogProps {
  info: ToolInstallInfo;
  /** true: download and install it; false: not now. */
  onAnswer: (install: boolean) => void;
}

/** Asked when the user starts an agent whose CLI is not on this computer. */
export const ToolInstallDialog: React.FC<ToolInstallDialogProps> = ({ info, onAnswer }) => {
  const installRef = useRef<HTMLButtonElement | null>(null);
  const answerRef = useRef(onAnswer);
  answerRef.current = onAnswer;

  useEffect(() => {
    installRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      answerRef.current(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  return (
    <div className="modal-backdrop" onMouseDown={() => onAnswer(false)}>
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tool-install-title"
        style={{ maxWidth: 460 }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h3 id="tool-install-title">Install {info.label}?</h3>
          <button className="icon-btn" onClick={() => onAnswer(false)} aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <div className="modal-body" style={{ gap: 12 }}>
          <p style={{ margin: 0, lineHeight: 1.5 }}>
            {info.label} is not installed on this computer. {info.why}{' '}
            {info.manual
              ? `Vice cannot install it here: get it from ${info.vendor}, then try again.`
              : info.why
                ? 'Do you want to install it from here? It runs in a tab where you can watch it.'
                : `Vice can download it with ${info.vendor}'s own installer. It runs in a tab where you can watch it, and your session starts when it is done.`}
          </p>
          <code style={{ overflowWrap: 'anywhere', color: 'var(--text-secondary)' }}>{info.url}</code>
        </div>
        <div className="modal-footer">
          <button className="btn" onClick={() => window.termdesk.openExternal(info.docs)}>
            Install guide
          </button>
          <button className="btn" onClick={() => onAnswer(false)}>
            Not now
          </button>
          {!info.manual && (
            <button ref={installRef} className="btn primary" onClick={() => onAnswer(true)}>
              <Download size={13} /> Download &amp; install
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
