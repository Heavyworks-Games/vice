import React, { useCallback, useEffect, useState } from 'react';
import { fileManagerName } from '../shared/hostUi';
import { hk } from '../shared/keys';
import {
  ChevronDown,
  ChevronRight,
  Clipboard,
  Folder,
  FolderOpen,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import type { ProjectFileEntry } from '../shared/types';
import { PreviewFileIcon } from './PreviewPane';

interface FileTreePanelProps {
  rootPath: string | null;
  onOpenFileInTab: (filePath: string) => void;
  onPastePathToTerminal: (filePath: string) => void;
  onOpenExplorer: (targetPath: string) => void;
}

export const FileTreePanel: React.FC<FileTreePanelProps> = ({
  rootPath,
  onOpenFileInTab,
  onPastePathToTerminal,
  onOpenExplorer,
}) => {
  const [dirMap, setDirMap] = useState<Record<string, ProjectFileEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState('');
  const [searchResults, setSearchResults] = useState<ProjectFileEntry[]>([]);
  const [loading, setLoading] = useState(false);

  const loadDir = useCallback(
    async (dirPath: string) => {
      if (!rootPath) return;
      const entries = await window.termdesk.listProjectDir(dirPath, rootPath);
      setDirMap((prev) => ({ ...prev, [dirPath]: entries }));
    },
    [rootPath]
  );

  useEffect(() => {
    setDirMap({});
    setExpanded(new Set());
    setQuery('');
    setSearchResults([]);
    if (rootPath) {
      setLoading(true);
      loadDir(rootPath).finally(() => setLoading(false));
    }
  }, [rootPath, loadDir]);

  useEffect(() => {
    if (!rootPath || !query.trim()) {
      setSearchResults([]);
      return;
    }
    const timer = window.setTimeout(() => {
      window.termdesk
        .searchProjectFiles(rootPath, query)
        .then(setSearchResults)
        .catch(() => setSearchResults([]));
    }, 160);
    return () => window.clearTimeout(timer);
  }, [rootPath, query]);

  const toggleDir = async (entry: ProjectFileEntry) => {
    const next = new Set(expanded);
    if (next.has(entry.path)) {
      next.delete(entry.path);
      setExpanded(next);
    } else {
      next.add(entry.path);
      setExpanded(next);
      if (!dirMap[entry.path]) {
        await loadDir(entry.path);
      }
    }
  };

  const renderTree = (dirPath: string, depth: number): React.ReactNode => {
    const entries = dirMap[dirPath] || [];
    return entries.map((entry) => {
      const isOpen = expanded.has(entry.path);
      return (
        <React.Fragment key={entry.path}>
          <div
            className="ftree-row"
            style={{ paddingLeft: 10 + depth * 14 }}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData('text/plain', entry.path);
            }}
            onClick={() => {
              if (entry.isDirectory) toggleDir(entry);
              else onOpenFileInTab(entry.path);
            }}
            title={entry.path}
          >
            {entry.isDirectory ? (
              <>
                {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                {isOpen ? (
                  <FolderOpen size={13} color="var(--accent-primary)" />
                ) : (
                  <Folder size={13} color="var(--text-muted)" />
                )}
              </>
            ) : (
              <>
                <span style={{ width: 12, flexShrink: 0 }} />
                <PreviewFileIcon kind={entry.kind} size={13} />
              </>
            )}
            <span className="ftree-name">{entry.name}</span>
            <div className="ftree-actions" onClick={(e) => e.stopPropagation()}>
              <button
                className="mini-action-btn"
                title="Paste path into active terminal"
                onClick={() => onPastePathToTerminal(entry.path)}
              >
                <Clipboard size={11} />
              </button>
              <button
                className="mini-action-btn"
                title={`Reveal in ${fileManagerName()}`}
                onClick={() => onOpenExplorer(entry.path)}
              >
                <FolderOpen size={11} />
              </button>
            </div>
          </div>
          {entry.isDirectory && isOpen && renderTree(entry.path, depth + 1)}
        </React.Fragment>
      );
    });
  };

  if (!rootPath) {
    return (
      <div className="sidebar-empty-state">
        <Folder size={22} color="var(--text-muted)" />
        <div>Select a folder (not Any) to browse project files.</div>
      </div>
    );
  }

  return (
    <div className="sidebar-panel-body">
      <div className="sidebar-toolbar">
        <div className="search-box" style={{ flex: 1, margin: 0 }}>
          <Search size={13} color="var(--text-muted)" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={hk('Filter files... (or Ctrl+P)')}
          />
          {query && (
            <button className="inline-clear-btn" onClick={() => setQuery('')}>
              <X size={12} />
            </button>
          )}
        </div>
        <button
          className="icon-btn"
          title="Refresh file tree"
          onClick={() => loadDir(rootPath)}
        >
          <RefreshCw size={13} className={loading ? 'spin' : ''} />
        </button>
      </div>

      <div className="scroll-list ftree-list">
        {query.trim() ? (
          searchResults.length === 0 ? (
            <div className="sidebar-empty-state">No matching files.</div>
          ) : (
            searchResults.map((entry) => (
              <div
                key={entry.path}
                className="ftree-row"
                style={{ paddingLeft: 10 }}
                onClick={() => onOpenFileInTab(entry.path)}
                title={entry.path}
              >
                <PreviewFileIcon kind={entry.kind} size={13} />
                <div className="ftree-search-info">
                  <span className="ftree-name">{entry.name}</span>
                  <span className="ftree-rel">{entry.relPath}</span>
                </div>
                <div className="ftree-actions" onClick={(e) => e.stopPropagation()}>
                  <button
                    className="mini-action-btn"
                    title="Paste path into active terminal"
                    onClick={() => onPastePathToTerminal(entry.path)}
                  >
                    <Clipboard size={11} />
                  </button>
                </div>
              </div>
            ))
          )
        ) : (
          renderTree(rootPath, 0)
        )}
      </div>
    </div>
  );
};
