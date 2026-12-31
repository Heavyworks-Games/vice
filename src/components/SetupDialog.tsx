import React, { useState } from 'react';
import { CheckCircle2, Download, X } from 'lucide-react';
import type { InstallTarget, ToolInstallInfo } from '../shared/types';

interface SetupDialogProps {
  items: ToolInstallInfo[];
  /** Ticked when the dialog opens. */
  preselected: InstallTarget[];
  /** The programs to install now, [] = not now. */
  onAnswer: (install: InstallTarget[]) => void;
}

/** First start: what Vice works with and what is missing on this computer. */
export const SetupDialog: React.FC<SetupDialogProps> = ({ items, preselected, onAnswer }) => {
  const [picked, setPicked] = useState<Set<InstallTarget>>(() => new Set(preselected));
  const toggle = (tool: InstallTarget) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (!next.delete(tool)) next.add(tool);
      return next;
    });

  return (
    <div className="modal-backdrop">
      <div className="modal-card" role="dialog" aria-modal="true" aria-labelledby="setup-title" style={{ maxWidth: 520 }}>
        <div className="modal-header">
          <h3 id="setup-title">Set up this computer?</h3>
          <button className="icon-btn" onClick={() => onAnswer([])} aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <div className="modal-body" style={{ gap: 12 }}>
          <p style={{ margin: 0, lineHeight: 1.5 }}>
            Some programs Vice works with are missing. Do you want to install them from here? Each one uses its
            official installer in a tab you can watch. You can also do this later: Vice asks when one is needed.
          </p>
          {items.map((i) => (
            <label key={i.tool} className="setup-row">
              {i.found ? (
                <CheckCircle2 size={16} color="var(--accent-shell)" aria-label="Installed" />
              ) : (
                <input
                  type="checkbox"
                  checked={picked.has(i.tool)}
                  disabled={i.manual}
                  onChange={() => toggle(i.tool)}
                />
              )}
              <span className="setup-text">
                <strong>{i.label}</strong>
                <span>
                  {i.found ? 'Installed' : i.why}
                  {!i.found && i.manual && (
                    <>
                      {' '}
                      <button className="setup-link" onClick={() => window.termdesk.openExternal(i.docs)}>
                        Get it from {i.vendor}
                      </button>
                    </>
                  )}
                </span>
              </span>
            </label>
          ))}
        </div>
        <div className="modal-footer">
          <button className="btn" onClick={() => onAnswer([])}>
            Not now
          </button>
          <button
            className="btn primary"
            disabled={!picked.size}
            onClick={() => onAnswer(items.filter((i) => picked.has(i.tool)).map((i) => i.tool))}
          >
            <Download size={13} /> Install {picked.size || ''}
          </button>
        </div>
      </div>
    </div>
  );
};
