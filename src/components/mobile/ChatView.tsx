import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ChevronDown, ChevronRight, Hand, Loader2, SquareTerminal } from 'lucide-react';
import type {
  FeedFileRef,
  FeedMessage,
  FeedPart,
  FeedToolCall,
  SessionFeedSnapshot,
  TerminalSession,
} from '../../shared/types';
import { PreviewFileIcon } from '../PreviewPane';
import { CodeBlock, Markdown } from './Markdown';
import { TOOL_LABEL, clockTime, describeToolCall, KEYS, isStartupBanner, parseTerminalReply, summarizeToolCalls } from './mobileUtils';
import {
  keysForOption,
  parseApprovalPrompt,
  readSessionScreen,
  screenTail,
  type ApprovalPrompt,
} from './screenReader';

interface ChatViewProps {
  session: TerminalSession;
  reconnectCount: number;
  readOnly: boolean;
  /** Prompts sent from this phone that the transcript does not show yet. */
  pendingPrompts: string[];
  onPromptsSeen: (texts: string[]) => void;
  onOpenFile: (rawPath: string, baseCwd?: string) => void;
  onOpenTerminal: () => void;
}

/** One activity row: "Edited InventoryGrid.cs", tap for the command / diff. */
const ToolRow: React.FC<{ tool: FeedToolCall }> = ({ tool }) => {
  const [open, setOpen] = useState(false);
  const { icon: Icon, verb, target } = describeToolCall(tool);
  const detail = tool.detail && tool.detail !== target ? tool.detail : undefined;
  return (
    <div className={`mx-tool ${open ? 'open' : ''}`}>
      <button type="button" className="mx-tool-row" onClick={() => detail && setOpen((v) => !v)} disabled={!detail}>
        <Icon size={14} className="mx-tool-icon" />
        <span className="mx-tool-verb">{verb}</span>
        {target && <span className="mx-tool-target">{target}</span>}
        {detail && (open ? <ChevronDown size={14} className="mx-tool-caret" /> : <ChevronRight size={14} className="mx-tool-caret" />)}
      </button>
      {open && detail && <CodeBlock code={detail} compact />}
    </div>
  );
};

/**
 * A run of tool calls folded into one line, as chat apps show it: "Edited 2 files, ran a
 * command". Tap to see each step. While the agent is on it, the line shows the latest step.
 */
const ActivityGroup: React.FC<{ tools: FeedToolCall[]; live: boolean }> = ({ tools, live }) => {
  const [open, setOpen] = useState(false);
  if (tools.length === 1 && !live) {
    return (
      <div className="mx-activity single">
        <ToolRow tool={tools[0]} />
      </div>
    );
  }
  const latest = describeToolCall(tools[tools.length - 1]);
  const LatestIcon = latest.icon;
  return (
    <div className={`mx-activity ${live ? 'live' : ''} ${open ? 'open' : ''}`}>
      <button type="button" className="mx-steps" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {live ? <Loader2 size={15} className="spin mx-steps-icon" /> : <LatestIcon size={15} className="mx-steps-icon" />}
        <span className="mx-steps-text">
          {live ? (
            <>
              {latest.verb} <span className="mx-steps-target">{latest.target}</span>
            </>
          ) : (
            summarizeToolCalls(tools)
          )}
        </span>
        {open ? <ChevronDown size={15} className="mx-tool-caret" /> : <ChevronRight size={15} className="mx-tool-caret" />}
      </button>
      {open && (
        <div className="mx-steps-list">
          {tools.map((t, i) => (
            <ToolRow key={i} tool={t} />
          ))}
        </div>
      )}
    </div>
  );
};

function partsOf(msg: FeedMessage): FeedPart[] {
  if (msg.parts && msg.parts.length) return msg.parts;
  const out: FeedPart[] = (msg.tools || []).map((tool) => ({ kind: 'tool', tool }));
  if (msg.text) out.push({ kind: 'text', text: msg.text });
  return out;
}

const Attachments: React.FC<{ files: FeedFileRef[]; cwd: string; onOpenFile: ChatViewProps['onOpenFile'] }> = ({
  files,
  cwd,
  onOpenFile,
}) => {
  const images = files.filter((f) => f.kind === 'image' && f.mediaUrl);
  const others = files.filter((f) => !(f.kind === 'image' && f.mediaUrl));
  return (
    <div className="mx-attach">
      {images.map((img) => (
        <button key={img.path} type="button" className="mx-attach-img" onClick={() => onOpenFile(img.path, cwd)}>
          <img src={img.mediaUrl} alt={img.name} loading="lazy" />
        </button>
      ))}
      {others.length > 0 && (
        <div className="mx-attach-files">
          {others.map((f) => (
            <button
              key={f.path}
              type="button"
              className="mx-file-chip"
              onClick={() => onOpenFile(f.line ? `${f.path}:${f.line}` : f.path, cwd)}
            >
              <PreviewFileIcon kind={f.kind} size={14} />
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

const UserBubble: React.FC<{ text: string; pending?: boolean }> = ({ text, pending }) => {
  const long = text.length > 600 || text.split('\n').length > 12;
  const [open, setOpen] = useState(false);
  return (
    <div className={`mx-user ${pending ? 'pending' : ''}`}>
      <div className={`mx-user-bubble ${long && !open ? 'clamped' : ''}`}>{text}</div>
      {long && (
        <button type="button" className="mx-user-more" onClick={() => setOpen((v) => !v)}>
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
      {pending && <div className="mx-user-status">Sent</div>}
    </div>
  );
};

/** The agent is waiting on the user: show the real menu from its screen as buttons. */
const ApprovalCard: React.FC<{ session: TerminalSession; readOnly: boolean; onOpenTerminal: () => void }> = ({
  session,
  readOnly,
  onOpenTerminal,
}) => {
  const [prompt, setPrompt] = useState<ApprovalPrompt | null>(null);
  const [tail, setTail] = useState<string[]>([]);
  const [sent, setSent] = useState<number | null>(null);

  const read = useCallback(async () => {
    try {
      const screen = await readSessionScreen(session.id);
      setPrompt(parseApprovalPrompt(screen));
      setTail(screenTail(screen));
      setSent(null);
    } catch {
      // offline: keep the last reading
    }
  }, [session.id]);

  useEffect(() => {
    read();
    let timer: number | null = null;
    const unsub = window.termdesk.onSessionData(({ sessionId }) => {
      if (sessionId !== session.id || timer) return;
      timer = window.setTimeout(() => {
        timer = null;
        read();
      }, 500);
    });
    return () => {
      unsub();
      if (timer) window.clearTimeout(timer);
    };
  }, [read, session.id]);

  const choose = (n: number) => {
    if (!prompt || readOnly) return;
    setSent(n);
    window.termdesk.writeSession(session.id, keysForOption(prompt, n));
  };

  return (
    <div className="mx-approval" role="group" aria-label="Needs your input">
      <div className="mx-approval-head">
        <Hand size={15} />
        <span>{TOOL_LABEL[session.tool]} needs your input</span>
      </div>
      {prompt ? (
        <>
          {prompt.context.length > 0 && <pre className="mx-approval-context">{prompt.context.join('\n')}</pre>}
          <div className="mx-approval-q">{prompt.question}</div>
          <div className="mx-approval-options">
            {prompt.options.map((o) => {
              const negative = /^no\b|deny|reject|cancel/i.test(o.label);
              return (
                <button
                  key={o.number}
                  type="button"
                  className={`mx-approval-opt ${o.number === 1 ? 'primary' : ''} ${negative ? 'negative' : ''}`}
                  disabled={readOnly || sent !== null}
                  onClick={() => choose(o.number)}
                >
                  <span className="mx-approval-num">{o.number}</span>
                  <span>{o.label}</span>
                </button>
              );
            })}
          </div>
        </>
      ) : (
        <>
          {tail.length > 0 && <pre className="mx-approval-context">{tail.join('\n')}</pre>}
          {!readOnly && (
            <div className="mx-approval-row">
              <button type="button" className="mx-approval-opt primary" onClick={() => window.termdesk.writeSession(session.id, KEYS.enter)}>
                Enter
              </button>
              <button type="button" className="mx-approval-opt" onClick={() => window.termdesk.writeSession(session.id, KEYS.esc)}>
                Esc
              </button>
            </div>
          )}
        </>
      )}
      <button type="button" className="mx-approval-term" onClick={onOpenTerminal}>
        <SquareTerminal size={13} /> Open terminal
      </button>
    </div>
  );
};

export const ChatView: React.FC<ChatViewProps> = ({
  session,
  reconnectCount,
  readOnly,
  pendingPrompts,
  onPromptsSeen,
  onOpenFile,
  onOpenTerminal,
}) => {
  const [feed, setFeed] = useState<SessionFeedSnapshot | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const atBottomRef = useRef(true);

  const loadFeed = useCallback(async () => {
    try {
      setFeed(await window.termdesk.getSessionFeed(session.id));
    } catch {
      // offline: keep what we have
    } finally {
      setLoaded(true);
    }
  }, [session.id]);

  useEffect(() => {
    setFeed(null);
    setLoaded(false);
    atBottomRef.current = true;
    setAtBottom(true);
  }, [session.id]);

  useEffect(() => {
    loadFeed();
  }, [loadFeed, session.status, reconnectCount]);

  useEffect(() => {
    let timer: number | null = null;
    const unsub = window.termdesk.onSessionData(({ sessionId }) => {
      if (sessionId !== session.id || timer) return;
      timer = window.setTimeout(() => {
        timer = null;
        loadFeed();
      }, 600);
    });
    return () => {
      unsub();
      if (timer) window.clearTimeout(timer);
    };
  }, [session.id, loadFeed]);

  const messages = feed?.messages || [];

  // Phone-sent prompts disappear once the transcript has them.
  useEffect(() => {
    if (!pendingPrompts.length) return;
    const userTexts = messages.filter((m) => m.role === 'user').slice(-6).map((m) => m.text.trim());
    const seen = pendingPrompts.filter((p) => userTexts.some((t) => t === p.trim() || t.includes(p.trim().slice(0, 80))));
    if (seen.length) onPromptsSeen(seen);
  }, [messages, pendingPrompts, onPromptsSeen]);

  const waiting = session.status === 'waiting';
  const working = session.status === 'running' || session.status === 'starting';

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !atBottomRef.current) return;
    requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
  }, [feed, pendingPrompts.length, waiting, working]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    atBottomRef.current = near;
    setAtBottom(near);
  };

  const rendered = useMemo(() => {
    const out: React.ReactNode[] = [];
    // The reply ends in a step that is running: its spinner already says "working".
    let liveTail = false;
    let lastTs = 0;
    messages.forEach((msg, idx) => {
      const isLast = idx === messages.length - 1;
      if (msg.timestamp && msg.timestamp - lastTs > 20 * 60 * 1000) {
        out.push(
          <div key={`t-${msg.id}`} className="mx-time">
            {clockTime(msg.timestamp)}
          </div>
        );
      }
      if (msg.timestamp) lastTs = msg.timestamp;

      if (msg.role === 'user') {
        // a pasted screenshot shows as the picture, not as an "[Image: path]" line
        const imgs = (msg.files || []).filter((f) => f.kind === 'image' && f.mediaUrl);
        const text = imgs.length ? msg.text.replace(/\[Image(?: #\d+)?:\s*[^\]]+\]/g, '').trim() : msg.text;
        if (text) out.push(<UserBubble key={msg.id} text={text} />);
        if (imgs.length)
          out.push(
            <div key={`${msg.id}-img`} className="mx-user-media">
              <Attachments files={imgs} cwd={session.cwd} onOpenFile={onOpenFile} />
            </div>
          );
        return;
      }
      if (msg.role === 'notice') {
        const bad = /(failed|error|killed|timed out)/i.test(msg.text) && !/exit code 0/.test(msg.text);
        out.push(
          <div key={msg.id} className={`mx-notice${bad ? ' bad' : ''}`}>
            <span className="mx-notice-dot" aria-hidden />
            {msg.text}
          </div>
        );
        return;
      }
      // Terminal-read replies (Codex…) are split into prose and steps; output with no
      // agent bullets (plain shell output) stays a monospace block.
      const termParts = msg.role === 'terminal' ? parseTerminalReply(msg.text) : null;
      // The CLI's startup banner (version, model, folder) is noise on a phone.
      if (termParts && idx === 0 && isStartupBanner(msg.text)) return;
      if (termParts && !termParts.some((p) => p.kind === 'tool' || !p.text.startsWith('```'))) {
        out.push(
          <pre key={msg.id} className="mx-termblock">
            {msg.text}
          </pre>
        );
        if (msg.files?.length) out.push(<Attachments key={`${msg.id}-f`} files={msg.files} cwd={session.cwd} onOpenFile={onOpenFile} />);
        return;
      }
      // Assistant: text and tool activity in their real order.
      const parts = termParts || partsOf(msg);
      const blocks: React.ReactNode[] = [];
      let run: FeedToolCall[] = [];
      const flush = (k: string, live: boolean) => {
        if (!run.length) return;
        blocks.push(<ActivityGroup key={k} tools={run} live={live} />);
        run = [];
      };
      parts.forEach((p, pi) => {
        if (p.kind === 'tool') {
          run.push(p.tool);
        } else {
          flush(`${msg.id}-a${pi}`, false);
          blocks.push(<Markdown key={`${msg.id}-m${pi}`} text={p.text} onOpenFile={(path) => onOpenFile(path, session.cwd)} />);
        }
      });
      if (isLast && working && run.length) liveTail = true;
      flush(`${msg.id}-end`, isLast && working);
      out.push(
        <div key={msg.id} className="mx-assistant">
          {blocks}
          {msg.files && msg.files.length > 0 && <Attachments files={msg.files} cwd={session.cwd} onOpenFile={onOpenFile} />}
        </div>
      );
    });
    return { out, liveTail };
  }, [messages, session.cwd, onOpenFile, working]);

  return (
    <div className="mx-chat">
      <div className="mx-chat-scroll" ref={scrollRef} onScroll={onScroll}>
        {!loaded ? (
          <div className="mx-chat-empty">
            <div className="mx-skeleton" />
            <div className="mx-skeleton short" />
            <div className="mx-skeleton" />
          </div>
        ) : messages.length === 0 && !pendingPrompts.length ? (
          <div className="mx-chat-empty">
            <div className="mx-chat-empty-title">No messages yet</div>
            <div className="mx-chat-empty-sub">
              {session.tool === 'shell'
                ? 'Shell output shows up here once there is some.'
                : `Send ${TOOL_LABEL[session.tool]} a message below. Startup screens (login, trust prompts) are in the terminal.`}
            </div>
            <button type="button" className="mx-btn" onClick={onOpenTerminal}>
              <SquareTerminal size={14} /> Open terminal
            </button>
          </div>
        ) : (
          rendered.out
        )}
        {pendingPrompts.map((p, i) => (
          <UserBubble key={`p-${i}`} text={p} pending />
        ))}
        {working && !waiting && !(rendered.liveTail && !pendingPrompts.length) && (
          <div className="mx-working">
            <span className="mx-dots">
              <i />
              <i />
              <i />
            </span>
            {TOOL_LABEL[session.tool]} is working
          </div>
        )}
        {waiting && <ApprovalCard session={session} readOnly={readOnly} onOpenTerminal={onOpenTerminal} />}
        <div className="mx-chat-endpad" />
      </div>
      {!atBottom && (
        <button
          type="button"
          className="mx-jump"
          aria-label="Jump to latest"
          onClick={() => {
            const el = scrollRef.current;
            if (!el) return;
            atBottomRef.current = true;
            setAtBottom(true);
            el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
          }}
        >
          <ArrowDown size={18} />
        </button>
      )}
    </div>
  );
};
