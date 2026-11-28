import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  Sparkles,
  Terminal,
  Wrench,
} from 'lucide-react';
import type {
  FeedFileRef,
  FeedMessage,
  FeedToolCall,
  SessionFeedSnapshot,
  TerminalSession,
} from '../shared/types';
import { PreviewFileIcon } from './PreviewPane';

interface MobileChatViewProps {
  session: TerminalSession;
  fontFamily: string;
  reconnectCount: number;
  onOpenFile: (rawPath: string, baseCwd?: string) => void;
  onSwitchToTerminal: () => void;
}

const CodeOrDiffBlock: React.FC<{
  code: string;
  lang?: string;
  fontFamily: string;
}> = ({ code, lang, fontFamily }) => {
  const [copied, setCopied] = useState(false);

  const lines = useMemo(() => code.split('\n'), [code]);
  const isDiff = useMemo(() => {
    if (lang && /^(diff|patch)$/i.test(lang)) return true;
    let diffHits = 0;
    for (const l of lines) {
      if (/^(\+|-|@@\s)/.test(l) && !/^(\+\+\+|---|\s*$)/.test(l)) diffHits++;
    }
    return diffHits >= 2;
  }, [lang, lines]);

  return (
    <div className="mchat-code-card">
      <div className="mchat-code-head">
        <span>{lang || (isDiff ? 'diff' : 'code')}</span>
        <button
          className="mchat-copy-btn"
          onClick={() => {
            navigator.clipboard.writeText(code).catch(() => {});
            setCopied(true);
            setTimeout(() => setCopied(false), 1400);
          }}
        >
          {copied ? <Check size={11} /> : <Copy size={11} />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="mchat-code-pre" style={{ fontFamily }}>
        {isDiff ? (
          lines.map((ln, idx) => {
            const cls = ln.startsWith('@@')
              ? 'diff-hunk'
              : ln.startsWith('+') && !ln.startsWith('+++')
                ? 'diff-add'
                : ln.startsWith('-') && !ln.startsWith('---')
                  ? 'diff-del'
                  : '';
            return (
              <div key={idx} className={`mchat-diff-line ${cls}`}>
                {ln || ' '}
              </div>
            );
          })
        ) : (
          <code>{code}</code>
        )}
      </pre>
    </div>
  );
};

const ToolPillItem: React.FC<{ tool: FeedToolCall; fontFamily: string }> = ({
  tool,
  fontFamily,
}) => {
  const [open, setOpen] = useState(false);
  return (
    <div className="mchat-tool-item">
      <button className="mchat-tool-btn" onClick={() => setOpen((v) => !v)}>
        {tool.detail ? (
          open ? (
            <ChevronDown size={12} />
          ) : (
            <ChevronRight size={12} />
          )
        ) : (
          <Wrench size={11} />
        )}
        <span className="mchat-tool-name">{tool.name}</span>
        {tool.summary && <span className="mchat-tool-summary">{tool.summary}</span>}
      </button>
      {open && tool.detail && (
        <div className="mchat-tool-detail">
          <CodeOrDiffBlock code={tool.detail} fontFamily={fontFamily} />
        </div>
      )}
    </div>
  );
};

const MobileRichMarkdown: React.FC<{
  text: string;
  fontFamily: string;
  isTerminalFallback?: boolean;
}> = ({ text, fontFamily, isTerminalFallback }) => {
  const blocks = useMemo(() => {
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    const out: React.ReactNode[] = [];
    let i = 0;

    const renderInline = (str: string, keyPrefix: string): React.ReactNode[] => {
      const parts: React.ReactNode[] = [];
      const re = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)|https?:\/\/[^\s)<>]+)/g;
      let last = 0;
      let m: RegExpExecArray | null;
      let idx = 0;
      while ((m = re.exec(str)) !== null) {
        if (m.index > last) parts.push(str.slice(last, m.index));
        const tok = m[0];
        if (tok.startsWith('`')) {
          parts.push(
            <code key={`${keyPrefix}-c-${idx}`} className="md-inline-code" style={{ fontFamily }}>
              {tok.slice(1, -1)}
            </code>
          );
        } else if (tok.startsWith('**')) {
          parts.push(<strong key={`${keyPrefix}-b-${idx}`}>{tok.slice(2, -2)}</strong>);
        } else if (tok.startsWith('[')) {
          const lm = tok.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
          if (lm) {
            const href = lm[2];
            parts.push(
              <a
                key={`${keyPrefix}-a-${idx}`}
                href={href}
                className="md-link"
                onClick={(e) => {
                  e.preventDefault();
                  if (/^https?:\/\//i.test(href)) {
                    window.termdesk.openExternal(href).catch(() => {});
                  }
                }}
              >
                {lm[1]}
              </a>
            );
          } else {
            parts.push(tok);
          }
        } else if (/^https?:\/\//i.test(tok)) {
          parts.push(
            <a
              key={`${keyPrefix}-u-${idx}`}
              href={tok}
              className="md-link"
              onClick={(e) => {
                e.preventDefault();
                window.termdesk.openExternal(tok).catch(() => {});
              }}
            >
              {tok}
            </a>
          );
        }
        last = m.index + tok.length;
        idx++;
      }
      if (last < str.length) parts.push(str.slice(last));
      return parts;
    };

    while (i < lines.length) {
      const line = lines[i];

      // Fenced code blocks
      if (line.trim().startsWith('```')) {
        const lang = line.trim().slice(3).trim();
        const codeLines: string[] = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith('```')) {
          codeLines.push(lines[i]);
          i++;
        }
        i++;
        out.push(
          <CodeOrDiffBlock
            key={`code-${i}`}
            code={codeLines.join('\n')}
            lang={lang}
            fontFamily={fontFamily}
          />
        );
        continue;
      }

      // Auto-detect contiguous diff blocks in terminal/reader output
      if (
        (line.startsWith('@@ ') ||
          ((line.startsWith('+ ') || line.startsWith('- ')) &&
            i + 1 < lines.length &&
            /^[+-]\s/.test(lines[i + 1])))
      ) {
        const diffLines: string[] = [];
        while (
          i < lines.length &&
          (lines[i].startsWith('@@') ||
            lines[i].startsWith('+') ||
            lines[i].startsWith('-') ||
            (diffLines.length > 0 && lines[i].startsWith(' ')))
        ) {
          diffLines.push(lines[i]);
          i++;
        }
        out.push(
          <CodeOrDiffBlock
            key={`diff-${i}`}
            code={diffLines.join('\n')}
            lang="diff"
            fontFamily={fontFamily}
          />
        );
        continue;
      }

      const hMatch = line.match(/^(#{1,4})\s+(.*)$/);
      if (hMatch) {
        const lvl = hMatch[1].length;
        const Tag = `h${lvl}` as 'h1' | 'h2' | 'h3' | 'h4';
        out.push(
          <Tag key={`h-${i}`} className={`mchat-h mchat-h${lvl}`}>
            {renderInline(hMatch[2], `h-${i}`)}
          </Tag>
        );
        i++;
        continue;
      }

      if (/^\s*[-*•]\s+/.test(line)) {
        const items: string[] = [];
        while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\s*[-*•]\s+/, ''));
          i++;
        }
        out.push(
          <ul key={`ul-${i}`} className="mchat-list">
            {items.map((it, li) => (
              <li key={`li-${i}-${li}`}>{renderInline(it, `li-${i}-${li}`)}</li>
            ))}
          </ul>
        );
        continue;
      }

      if (!line.trim()) {
        i++;
        continue;
      }

      const para: string[] = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !lines[i].trim().startsWith('```') &&
        !/^(#{1,4})\s+/.test(lines[i]) &&
        !/^\s*[-*•]\s+/.test(lines[i])
      ) {
        para.push(lines[i]);
        i++;
      }

      out.push(
        <p key={`p-${i}`} className={isTerminalFallback ? 'mchat-term-para' : 'mchat-p'}>
          {renderInline(para.join(isTerminalFallback ? '\n' : ' '), `p-${i}`)}
        </p>
      );
    }

    return out;
  }, [text, fontFamily, isTerminalFallback]);

  return <div className="mchat-rich">{blocks}</div>;
};

const InlineFileAttachments: React.FC<{
  files: FeedFileRef[];
  baseCwd: string;
  onOpenFile: (rawPath: string, baseCwd?: string) => void;
}> = ({ files, baseCwd, onOpenFile }) => {
  if (!files || files.length === 0) return null;
  const images = files.filter((f) => f.kind === 'image' && f.mediaUrl);
  const others = files.filter((f) => !(f.kind === 'image' && f.mediaUrl));

  return (
    <div className="mchat-attachments">
      {images.length > 0 && (
        <div className="mchat-img-grid">
          {images.map((img) => (
            <button
              key={img.path}
              className="mchat-img-card"
              onClick={() => onOpenFile(img.path, baseCwd)}
            >
              <img src={img.mediaUrl} alt={img.name} loading="lazy" />
              <span className="mchat-img-caption">{img.name}</span>
            </button>
          ))}
        </div>
      )}

      {others.length > 0 && (
        <div className="mchat-file-chips">
          {others.map((f) => (
            <button
              key={f.path}
              className="mchat-file-chip"
              onClick={() =>
                onOpenFile(f.line ? `${f.path}:${f.line}` : f.path, baseCwd)
              }
            >
              <PreviewFileIcon kind={f.kind} size={13} />
              <span>
                {f.name}
                {f.line ? `:${f.line}` : ''}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export const MobileChatView: React.FC<MobileChatViewProps> = ({
  session,
  fontFamily,
  reconnectCount,
  onOpenFile,
  onSwitchToTerminal,
}) => {
  const [feed, setFeed] = useState<SessionFeedSnapshot | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const atBottomRef = useRef(true);
  const fetchTimerRef = useRef<number | null>(null);

  const loadFeed = useCallback(async () => {
    try {
      const snap = await window.termdesk.getSessionFeed(session.id);
      setFeed(snap);
    } catch {
      // ignore transient offline error
    }
  }, [session.id]);

  // Initial load + immediate reload on status transitions or reconnect
  useEffect(() => {
    loadFeed();
  }, [loadFeed, session.status, reconnectCount]);

  // Debounced live refresh whenever new PTY output streams in
  useEffect(() => {
    const unsub = window.termdesk.onSessionData(({ sessionId }) => {
      if (sessionId !== session.id) return;
      if (fetchTimerRef.current) return;
      fetchTimerRef.current = window.setTimeout(() => {
        fetchTimerRef.current = null;
        loadFeed();
      }, 550);
    });
    return () => {
      unsub();
      if (fetchTimerRef.current) {
        window.clearTimeout(fetchTimerRef.current);
        fetchTimerRef.current = null;
      }
    };
  }, [session.id, loadFeed]);

  // Auto-scroll smoothly when user is already at the bottom
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !atBottomRef.current) return;
    requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
  }, [feed]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
    atBottomRef.current = nearBottom;
    setAtBottom(nearBottom);
  };

  const scrollToBottom = () => {
    const el = scrollRef.current;
    if (!el) return;
    atBottomRef.current = true;
    setAtBottom(true);
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  };

  const messages: FeedMessage[] = feed?.messages || [];

  return (
    <div className="mchat-wrap">
      <div className="mchat-meta-strip">
        <span className="mchat-source-badge">
          {feed?.source === 'claude-jsonl' ? (
            <>
              <Sparkles size={11} /> Structured Chat
            </>
          ) : (
            <>
              <FileCode2 size={11} /> Clean Reader
            </>
          )}
        </span>
        <span className="mchat-status-text">
          {session.status === 'running'
            ? 'Streaming live...'
            : session.status === 'waiting'
              ? 'Waiting for your approval'
              : session.status === 'exited'
                ? 'Exited'
                : 'Ready'}
        </span>
      </div>

      <div className="mchat-scroll" ref={scrollRef} onScroll={handleScroll}>
        {messages.length === 0 ? (
          <div className="mchat-empty">
            <div style={{ fontSize: 13.5, fontWeight: 600 }}>Waiting for output...</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              Send a prompt below or switch to raw Terminal view for interactive startup menus.
            </div>
            <button className="btn sm" onClick={onSwitchToTerminal}>
              <Terminal size={12} /> Open Raw Terminal
            </button>
          </div>
        ) : (
          messages.map((msg) => (
            <div key={msg.id} className={`mchat-bubble role-${msg.role}`}>
              {msg.tools && msg.tools.length > 0 && (
                <div className="mchat-tools-list">
                  {msg.tools.map((t, idx) => (
                    <ToolPillItem key={`${msg.id}-t-${idx}`} tool={t} fontFamily={fontFamily} />
                  ))}
                </div>
              )}

              {msg.text && (
                <MobileRichMarkdown
                  text={msg.text}
                  fontFamily={fontFamily}
                  isTerminalFallback={msg.role === 'terminal'}
                />
              )}

              {msg.files && msg.files.length > 0 && (
                <InlineFileAttachments
                  files={msg.files}
                  baseCwd={session.cwd}
                  onOpenFile={onOpenFile}
                />
              )}
            </div>
          ))
        )}

        {session.status === 'running' && (
          <div className="mchat-streaming-pill">
            <span className="status-dot running" /> Thinking / streaming...
          </div>
        )}
      </div>

      {!atBottom && (
        <button className="jump-bottom-btn" onClick={scrollToBottom}>
          <ArrowDown size={13} /> Latest
        </button>
      )}
    </div>
  );
};
