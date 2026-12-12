import React, { useEffect, useMemo, useState } from 'react';
import { Check, Folder } from 'lucide-react';
import type { ToolAvailability, ToolKind, WorkspaceFolder } from '../../shared/types';
import { ToolLogo } from '../ToolIcons';
import { TOOL_LABEL, folderName } from './mobileUtils';

/** Bottom sheet with a scrim; closes on scrim tap. */
export const Sheet: React.FC<{ title?: string; onClose: () => void; children: React.ReactNode }> = ({
  title,
  onClose,
  children,
}) => (
  <div className="mx-sheet-scrim" onClick={onClose}>
    <div className="mx-sheet" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
      <div className="mx-sheet-grip" />
      {title && <div className="mx-sheet-title">{title}</div>}
      {children}
    </div>
  </div>
);

export const SheetAction: React.FC<{
  icon?: React.ReactNode;
  label: string;
  sub?: string;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
}> = ({ icon, label, sub, danger, disabled, onClick }) => (
  <button type="button" className={`mx-sheet-action ${danger ? 'danger' : ''}`} disabled={disabled} onClick={onClick}>
    {icon && <span className="mx-sheet-action-icon">{icon}</span>}
    <span className="mx-sheet-action-text">
      <span>{label}</span>
      {sub && <span className="mx-sheet-action-sub">{sub}</span>}
    </span>
  </button>
);

const TOOLS: ToolKind[] = ['claude', 'codex', 'agy', 'shell'];

export const NewSessionSheet: React.FC<{
  folders: WorkspaceFolder[];
  extraFolders: string[];
  onClose: () => void;
  onStart: (tool: ToolKind, cwd: string) => Promise<void>;
}> = ({ folders, extraFolders, onClose, onStart }) => {
  const [tools, setTools] = useState<ToolAvailability | null>(null);
  const [tool, setTool] = useState<ToolKind>('claude');
  const allFolders = useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{ path: string; name: string }> = [];
    for (const p of [...extraFolders, ...folders.map((f) => f.path)]) {
      const k = p.toLowerCase();
      if (!p || seen.has(k)) continue;
      seen.add(k);
      out.push({ path: p, name: folders.find((f) => f.path === p)?.name || folderName(p) });
    }
    return out.slice(0, 20);
  }, [folders, extraFolders]);
  const [cwd, setCwd] = useState<string>(allFolders[0]?.path || '');
  const [busy, setBusy] = useState(false);
  // Folders come from the history scan, which may finish after the sheet opened: pick the first
  // one then, instead of silently starting in the home folder.
  useEffect(() => {
    if (!cwd && allFolders.length) setCwd(allFolders[0].path);
  }, [cwd, allFolders]);

  useEffect(() => {
    window.termdesk
      .checkTools()
      .then(setTools)
      .catch(() => {});
  }, []);

  const available = (t: ToolKind) => {
    if (!tools) return true;
    const v = (tools as unknown as Record<string, { found?: boolean } | undefined>)[t];
    return v?.found !== false;
  };

  return (
    <Sheet title="New session" onClose={onClose}>
      <div className="mx-tool-grid">
        {TOOLS.map((t) => (
          <button
            key={t}
            type="button"
            className={`mx-tool-pick tool-${t} ${tool === t ? 'active' : ''}`}
            disabled={!available(t)}
            onClick={() => setTool(t)}
          >
            <ToolLogo tool={t} size={22} />
            <span>{TOOL_LABEL[t]}</span>
            {!available(t) && <span className="mx-tool-pick-na">Not installed</span>}
          </button>
        ))}
      </div>
      <div className="mx-sheet-label">Folder</div>
      <div className="mx-folder-list">
        {allFolders.length === 0 && <div className="mx-sheet-note">No known folders yet: the session starts in your home folder.</div>}
        {allFolders.map((f) => (
          <button
            key={f.path}
            type="button"
            className={`mx-folder ${cwd === f.path ? 'active' : ''}`}
            onClick={() => setCwd(f.path)}
          >
            <Folder size={16} />
            <span className="mx-folder-text">
              <span>{f.name}</span>
              <span className="mx-folder-path">{f.path}</span>
            </span>
            {cwd === f.path && <Check size={16} className="mx-folder-check" />}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="mx-btn primary block"
        disabled={busy || !available(tool)}
        onClick={async () => {
          setBusy(true);
          try {
            await onStart(tool, cwd);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? 'Starting…' : `Start ${TOOL_LABEL[tool]}${cwd ? ` in ${folderName(cwd)}` : ''}`}
      </button>
    </Sheet>
  );
};
