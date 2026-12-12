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
import type { PendingPrompt } from '../MobileRemoteApp';

/** Same prompt? (the transcript keeps the text as typed; whitespace may differ) */
function sameText(a: string, b: string): boolean {
  const n = (s: string) => s.replace(/\s+/g, ' ').trim();
  const x = n(a);
  const y = n(b);
  if (x === y) return true;
  // very long prompts: the start is enough
  return x.length > 200 && y.length > 200 && x.slice(0, 200) === y.slice(0, 200);
}

/**
 * For each phone-sent prompt: the user messages the chat had when it was sent. Kept outside the
 * component so switching chats and back does not lose it.
 */
const PROMPT_BASELINES = new Map<string, { sid: string; ids: Set<string> }>();

/** A cheap fingerprint of a feed: an unchanged feed is not rendered again. */
function feedKey(f: SessionFeedSnapshot): string {
  const n = f.messages.length;
  // older messages by size; the newest ones by content (a terminal-read reply can change in place)
  return `${f.source}|${f.messages
    .map((m, i) => {
      const base = `${m.id}:${m.text.length}:${m.parts?.length || 0}:${m.files?.length || 0}`;
      return i < n - 2 ? base : `${base}:${hashText(m.text + JSON.stringify(m.parts || []))}`;
    })
    .join(',')}`;
}

function hashText(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return h;
}

interface ChatViewProps {
  session: TerminalSession;
  reconnectCount: number;
  readOnly: boolean;
  /** Prompts sent from this phone that the transcript does not show yet. */
  pendingPrompts: PendingPrompt[];
  /** Ids of pending prompts the transcript now shows. */
  onPromptsSeen: (ids: string[]) => void;
  onRetryPrompt: (id: string) => void;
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

/** A notice about something that went wrong (shown with a red dot): "failed", "killed"… */
export function noticeIsBad(text: string): boolean {
  const t = text.toLowerCase();
  if (t.includes('exit code 0')) return false;
  return ['failed', 'error', 'killed', 'timed out'].some((w) => t.includes(w));
}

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

const UserBubble: React.FC<{ text: string; pending?: PendingPrompt; onRetry?: () => void }> = ({
  text,
  pending,
  onRetry,
}) => {
  const long = text.length > 600 || text.split('\n').length > 12;
  const [open, setOpen] = useState(false);
  return (
    <div className={`mx-user ${pending ? `pending ${pending.state}` : ''}`}>
      <div className={`mx-user-bubble ${long && !open ? 'clamped' : ''}`}>{text}</div>
      {long && (
        <button type="button" className="mx-user-more" onClick={() => setOpen((v) => !v)}>
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
      {pending &&
        (pending.state === 'failed' ? (
          <button type="button" className="mx-user-status failed" onClick={onRetry}>
            Not sent · Tap to try again
          </button>
        ) : (
          <div className="mx-user-status">{pending.state === 'delivered' ? 'Sent' : 'Sending…'}</div>
        ))}
    </div>
  );
};

/** Identifies one question on the screen (with its context, e.g. the command it is about). */
const approvalSig = (p: ApprovalPrompt) => `${p.context.join('\n')}|${p.question}|${p.options.map((o) => o.label).join('|')}`;

/** The agent is waiting on the user: show the real menu from its screen as buttons. */
const ApprovalCard: React.FC<{ session: TerminalSession; readOnly: boolean; onOpenTerminal: () => void }> = ({
  session,
  readOnly,
  onOpenTerminal,
}) => {
  const [prompt, setPrompt] = useState<ApprovalPrompt | null>(null);
  const [tail, setTail] = useState<string[]>([]);
  const [sent, setSent] = useState<number | null>(null);
  /** What the screen asked when an option was tapped: buttons stay off until the question changes. */
  const answeredRef = useRef<string | null>(null);
  const readSeq = useRef(0);

  const read = useCallback(async () => {
    const seq = ++readSeq.current;
    try {
      const screen = await readSessionScreen(session.id);
      // an older read that finishes late must not undo a newer one (or re-enable the buttons)
      if (seq !== readSeq.current) return;
      const next = parseApprovalPrompt(screen);
      setPrompt(next);
      setTail(screenTail(screen));
      const sig = next ? approvalSig(next) : null;
      if (answeredRef.current === null || sig !== answeredRef.current) {
        answeredRef.current = null;
        setSent(null);
      }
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
    if (!prompt || readOnly || sent !== null) return;
    setSent(n);
    answeredRef.current = approvalSig(prompt);
    readSeq.current += 1; // a read already in flight saw the screen before this answer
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
  onRetryPrompt,
  onOpenFile,
  onOpenTerminal,
}) => {
  const [feed, setFeed] = useState<SessionFeedSnapshot | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const atBottomRef = useRef(true);
  /** A finger is on the chat: never yank the view while the user drags it. */
  const touchingRef = useRef(false);

  // Feed loading: one request at a time (a burst of output asks again once it is done), answers
  // for another session are dropped, and an unchanged feed is not rendered again.
  const sessionIdRef = useRef(session.id);
  sessionIdRef.current = session.id;
  const inflightRef = useRef(false);
  const againRef = useRef(false);
  const feedKeyRef = useRef('');
  const hasFeedRef = useRef(false);
  const retryTimerRef = useRef<number | null>(null);
  const loadRef = useRef<() => void>(() => {});
  loadRef.current = () => {
    if (inflightRef.current) {
      againRef.current = true;
      return;
    }
    inflightRef.current = true;
    const sid = session.id;
    window.termdesk
      .getSessionFeed(sid)
      .then((next) => {
        if (sid !== sessionIdRef.current) return;
        hasFeedRef.current = true;
        setLoadFailed(false);
        const k = feedKey(next);
        if (k !== feedKeyRef.current) {
          feedKeyRef.current = k;
          setFeed(next);
        }
      })
      .catch(() => {
        if (sid !== sessionIdRef.current) return;
        // nothing shown yet: say so and try again (an idle session sends no output to wake us)
        if (!hasFeedRef.current) {
          setLoadFailed(true);
          if (!retryTimerRef.current) {
            retryTimerRef.current = window.setTimeout(() => {
              retryTimerRef.current = null;
              loadRef.current();
            }, 3000);
          }
        }
      })
      .finally(() => {
        inflightRef.current = false;
        if (sid === sessionIdRef.current) setLoaded(true);
        if (againRef.current) {
          againRef.current = false;
          loadRef.current();
        }
      });
  };
  const loadFeed = useCallback(() => loadRef.current(), []);

  useEffect(() => {
    setFeed(null);
    setLoaded(false);
    setLoadFailed(false);
    feedKeyRef.current = '';
    hasFeedRef.current = false;
    atBottomRef.current = true;
    setAtBottom(true);
    return () => {
      if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    };
  }, [session.id]);

  useEffect(() => {
    loadFeed();
  }, [loadFeed, session.id, session.status, reconnectCount]);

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

  // Phone-sent prompts disappear once the transcript has them: a user message that was not in
  // the chat when the prompt was sent, with the same text (an older "continue" does not count).
  useEffect(() => {
    const base = PROMPT_BASELINES;
    for (const [id, b] of Array.from(base.entries()))
      if (b.sid === session.id && !pendingPrompts.some((p) => p.id === id)) base.delete(id);
    if (!pendingPrompts.length || !feed) return;
    const users = feed.messages.filter((m) => m.role === 'user');
    const seen: string[] = [];
    for (const p of pendingPrompts) {
      const before = base.get(p.id)?.ids;
      if (!before) {
        // Taken late (sent from the terminal view, or the chat was still loading): the
        // transcript may have it already, so recent messages do not count as "before".
        const late = Date.now() - p.at > 1500;
        const ids = new Set(users.filter((m) => !(late && m.timestamp && m.timestamp >= p.at - 60_000)).map((m) => m.id));
        base.set(p.id, { sid: session.id, ids });
        if (late && users.some((m) => !ids.has(m.id) && sameText(m.text, p.text))) seen.push(p.id);
        continue;
      }
      if (users.some((m) => !before.has(m.id) && sameText(m.text, p.text))) seen.push(p.id);
    }
    if (seen.length) onPromptsSeen(seen);
  }, [feed, pendingPrompts, onPromptsSeen, session.id]);

  const waiting = session.status === 'waiting';
  const working = session.status === 'running' || session.status === 'starting';

  const pinToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (el && atBottomRef.current && !touchingRef.current) el.scrollTop = el.scrollHeight;
  }, []);

  useEffect(() => {
    requestAnimationFrame(pinToBottom);
  }, [feed, pendingPrompts.length, waiting, working, pinToBottom]);

  // Content also grows without a new feed: images load, a tool row is opened, the approval card
  // fills in, the keyboard shrinks the view. Stay pinned to the latest message while the user
  // is at the bottom.
  useEffect(() => {
    const el = scrollRef.current;
    const inner = contentRef.current;
    if (!el || !inner || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(pinToBottom);
    ro.observe(inner);
    ro.observe(el);
    return () => ro.disconnect();
  }, [pinToBottom]);

  // Markdown memoizes on its onOpenFile: keep that function the same across renders.
  const openFileRef = useRef(onOpenFile);
  openFileRef.current = onOpenFile;
  const cwdRef = useRef(session.cwd);
  cwdRef.current = session.cwd;
  const openInCwd = useCallback((p: string) => openFileRef.current(p, cwdRef.current), []);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    atBottomRef.current = near;
    setAtBottom(near);
  };
  const onTouchStart = () => {
    touchingRef.current = true;
  };
  const onTouchEnd = () => {
    touchingRef.current = false;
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
        const bad = noticeIsBad(msg.text);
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
      // a group is keyed by its first step, so it keeps its open/closed state when text follows it
      let runStart = 0;
      const flush = (live: boolean) => {
        if (!run.length) return;
        blocks.push(<ActivityGroup key={`${msg.id}-g${runStart}`} tools={run} live={live} />);
        run = [];
      };
      parts.forEach((p, pi) => {
        if (p.kind === 'tool') {
          if (!run.length) runStart = pi;
          run.push(p.tool);
        } else {
          flush(false);
          blocks.push(<Markdown key={`${msg.id}-m${pi}`} text={p.text} onOpenFile={openInCwd} />);
        }
      });
      if (isLast && working && run.length) liveTail = true;
      flush(isLast && working);
      out.push(
        <div key={msg.id} className="mx-assistant">
          {blocks}
          {msg.files && msg.files.length > 0 && <Attachments files={msg.files} cwd={session.cwd} onOpenFile={onOpenFile} />}
        </div>
      );
    });
    return { out, liveTail };
  }, [messages, session.cwd, onOpenFile, openInCwd, working]);

  return (
    <div className="mx-chat">
      <div
        className="mx-chat-scroll"
        ref={scrollRef}
        onScroll={onScroll}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
      >
        <div ref={contentRef}>
        {!loaded ? (
          <div className="mx-chat-empty">
            <div className="mx-skeleton" />
            <div className="mx-skeleton short" />
            <div className="mx-skeleton" />
          </div>
        ) : loadFailed && messages.length === 0 ? (
          <div className="mx-chat-empty">
            <div className="mx-chat-empty-title">Could not load the chat</div>
            <div className="mx-chat-empty-sub">Your PC did not answer. Trying again…</div>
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
        {pendingPrompts.map((p) => (
          <UserBubble key={p.id} text={p.text} pending={p} onRetry={() => onRetryPrompt(p.id)} />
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
      </div>
      {!atBottom && (
        <button
          type="button"
          className="mx-jump"
          aria-label="Jump to latest"
          onClick={() => {
            const el = scrollRef.current;
            if (!el) return;
            // instant: a smooth scroll reports "not at the bottom" on its way down
            atBottomRef.current = true;
            setAtBottom(true);
            el.scrollTop = el.scrollHeight;
          }}
        >
          <ArrowDown size={18} />
        </button>
      )}
    </div>
  );
};
