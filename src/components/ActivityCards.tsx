import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronUp, CornerDownLeft, Hourglass, Square, X } from 'lucide-react';
import type {
  ActivityActionPayload,
  ActivityCardView,
  ActivityEvent,
  ActivityItemView,
  ActivityStatus,
  TerminalSession,
  ToolKind,
} from '../shared/types';
import { getModulesApi, ModuleIcon } from './ModulePane';
import './activity-cards.css';

/*
 * vice.activity.* cards (see electron/services/modules/activity.ts). A card whose sessionId is the
 * visible tab of a pane sits in that pane's bottom-right corner; every other card goes to a stack in
 * the window's bottom-right corner. Cards never take keyboard focus (mousedown is swallowed, except
 * on the answer text box) and never switch tabs on their own.
 */

/** Pane anchoring: smaller panes use the window-corner stack. */
const MIN_PANE_W = 360;
const MIN_PANE_H = 220;
/** Bottom / right inset inside a pane (right also clears xterm's scrollbar). */
const INSET_BOTTOM = 12;
const INSET_RIGHT = 18;
const CARD_W = 340;
const MAX_EXPANDED = 3;
/** Items shown per card (newest last); older ones become "+N earlier". */
const VISIBLE_ITEMS = 8;

const TERMINAL_STATUSES = new Set<ActivityStatus>(['done', 'error', 'stopped']);

const TOOL_NAME: Record<ToolKind, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  agy: 'AGY',
  shell: 'Shell',
};

const STATUS_TEXT: Record<ActivityStatus, string> = {
  running: 'Running',
  waiting: 'Waiting',
  done: 'Done',
  error: 'Error',
  stopped: 'Stopped',
  idle: 'Idle',
};

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

interface Placement {
  key: string;
  /** Distance from the viewport's right / bottom edge. */
  right: number;
  bottom: number;
  maxHeight: number;
  width: number;
  /** Window-corner stack: show "Claude Code · <tab>" labels. */
  corner: boolean;
  cards: ActivityCardView[];
}

function sameRect(a: Rect | undefined, b: Rect | undefined): boolean {
  if (!a || !b) return a === b;
  return a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
}

function toRect(r: DOMRect): Rect {
  const left = Math.round(r.left);
  const top = Math.round(r.top);
  const width = Math.round(r.width);
  const height = Math.round(r.height);
  return { left, top, width, height, right: left + width, bottom: top + height };
}

function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

function fmtDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  return fmtElapsed(ms);
}

/** "Claude Code · <tab title>" (titles like "Shell · suley" already name the tool). */
function sessionLabel(s: TerminalSession): string {
  const tool = TOOL_NAME[s.tool] || s.tool;
  const title = (s.title || '').trim();
  if (!title) return tool;
  const short = s.tool === 'claude' ? 'Claude' : tool;
  return title.toLowerCase().startsWith(tool.toLowerCase()) || title.toLowerCase().startsWith(`${short.toLowerCase()} `)
    ? title
    : `${tool} · ${title}`;
}

function slotFor(sessionId: string): HTMLElement | null {
  const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(sessionId) : sessionId.replace(/["\\]/g, '\\$&');
  return document.querySelector<HTMLElement>(
    `.dock-leaf-slot[data-session-id="${esc}"]:not(.is-hidden):not(.is-background)`
  );
}

/** Keep keyboard focus where it is (xterm): clicks on the card must not focus its buttons. */
function keepFocus(e: React.MouseEvent): void {
  const t = e.target as HTMLElement | null;
  if (t && t.closest('input, textarea')) return;
  e.preventDefault();
}

const ItemGlyph: React.FC<{ status: ActivityItemView['status'] }> = ({ status }) => {
  switch (status) {
    case 'running':
      return <span className="act-spinner" aria-label="running" />;
    case 'done':
      return <Check size={12} className="act-glyph is-done" aria-label="done" />;
    case 'error':
      return <X size={12} className="act-glyph is-error" aria-label="error" />;
    case 'waiting':
      return <Hourglass size={11} className="act-glyph is-waiting" aria-label="waiting" />;
    default:
      return <Square size={9} className="act-glyph is-stopped" aria-label="stopped" />;
  }
};

const StatusPill: React.FC<{ status: ActivityStatus }> = ({ status }) => (
  <span className={`act-status is-${status}`}>
    {status === 'running' && <span className="act-pulse" />}
    {status === 'done' && <Check size={10} strokeWidth={2.6} />}
    {status === 'error' && <X size={10} strokeWidth={2.6} />}
    {status === 'stopped' && <Square size={8} strokeWidth={2.6} />}
    {status === 'waiting' && <Hourglass size={9} strokeWidth={2.4} />}
    {STATUS_TEXT[status]}
  </span>
);

interface CardProps {
  card: ActivityCardView;
  now: number;
  label?: { text: string; sessionId: string };
  onFocusSession: (id: string) => void;
  onCollapse: () => void;
  onClose: () => void;
  onAction: (actionId: string) => void;
  onAnswer: (questionId: string, answer: string) => void;
}

const ActivityCard: React.FC<CardProps> = ({ card, now, label, onFocusSession, onCollapse, onClose, onAction, onAnswer }) => {
  const [draft, setDraft] = useState('');
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const q = card.question;
  useEffect(() => setDraft(''), [q?.id]);

  const restoreFocus = () => {
    const prev = prevFocusRef.current;
    prevFocusRef.current = null;
    if (prev && prev.isConnected) prev.focus({ preventScroll: true });
  };

  const sendText = () => {
    if (!q || !draft.trim()) return;
    onAnswer(q.id, draft);
    setDraft('');
    restoreFocus();
  };

  const shown = card.items.slice(-VISIBLE_ITEMS);
  const earlier = card.items.length - shown.length + card.droppedItems;
  const elapsed = (card.endedAt ?? now) - card.createdAt;
  // No "0s" on cards that were shown already finished
  const showElapsed = card.status !== 'idle' && !(card.endedAt !== undefined && elapsed < 1000);

  return (
    <section className={`act-card is-${card.status}`} aria-label={card.title} onMouseDown={keepFocus}>
      {label && (
        <button
          type="button"
          className="act-session-link"
          tabIndex={-1}
          title="Show this tab"
          onClick={() => onFocusSession(label.sessionId)}
        >
          {label.text}
        </button>
      )}
      <header className="act-head">
        <ModuleIcon id={card.moduleId} iconUrl={card.iconUrl} size={18} className="act-icon" />
        <div className="act-titles">
          <span className="act-title" title={card.title}>
            {card.title}
          </span>
          {card.subtitle && (
            <span className="act-subtitle" title={card.subtitle}>
              {card.subtitle}
            </span>
          )}
        </div>
        <StatusPill status={card.status} />
        {showElapsed && <span className="act-elapsed">{fmtElapsed(elapsed)}</span>}
        <button type="button" className="act-icon-btn" tabIndex={-1} title="Collapse" onClick={onCollapse}>
          <ChevronDown size={13} />
        </button>
        <button type="button" className="act-icon-btn" tabIndex={-1} title="Close" onClick={onClose}>
          <X size={13} />
        </button>
      </header>

      {(shown.length > 0 || earlier > 0) && (
        <ol className="act-items">
          {earlier > 0 && <li className="act-earlier">+{earlier} earlier</li>}
          {shown.map((it, i) => {
            const time =
              it.durationMs !== undefined
                ? fmtDuration(it.durationMs)
                : it.status === 'running' && it.startedAt
                  ? fmtElapsed(now - it.startedAt)
                  : '';
            return (
              <li key={`${it.id}-${i}`} className={`act-item is-${it.status}`}>
                <span className="act-item-glyph">
                  <ItemGlyph status={it.status} />
                </span>
                <span className="act-item-label" title={it.label}>
                  {it.label}
                </span>
                {it.detail ? (
                  <span className="act-item-detail" title={it.detail}>
                    {it.detail}
                  </span>
                ) : (
                  <span className="act-item-detail" />
                )}
                {time && <span className="act-item-time">{time}</span>}
              </li>
            );
          })}
        </ol>
      )}

      {q && (
        <div className="act-question">
          <div className="act-question-text">{q.text}</div>
          {q.options.length > 0 && (
            <div className="act-options">
              {q.options.map((opt, i) => (
                <button
                  key={`${i}-${opt}`}
                  type="button"
                  tabIndex={-1}
                  className="act-btn"
                  onClick={() => onAnswer(q.id, opt)}
                >
                  {opt}
                </button>
              ))}
            </div>
          )}
          {q.allowText && (
            <div className="act-answer">
              <input
                type="text"
                value={draft}
                maxLength={4000}
                placeholder={q.placeholder || 'Type an answer…'}
                spellCheck={false}
                onFocus={(e) => {
                  const prev = e.relatedTarget as HTMLElement | null;
                  if (prev && !e.currentTarget.closest('.act-card')?.contains(prev)) prevFocusRef.current = prev;
                }}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    sendText();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.currentTarget.blur();
                    restoreFocus();
                  }
                }}
              />
              <button
                type="button"
                tabIndex={-1}
                className="act-btn primary"
                disabled={!draft.trim()}
                onClick={sendText}
                title="Send (Enter)"
              >
                <CornerDownLeft size={11} />
                Send
              </button>
            </div>
          )}
        </div>
      )}

      {card.actions.length > 0 && (
        <footer className="act-actions">
          {card.actions.map((a) => (
            <button
              key={a.id}
              type="button"
              tabIndex={-1}
              className={`act-btn ${a.kind === 'default' ? '' : a.kind}`}
              onClick={() => onAction(a.id)}
            >
              {a.label}
            </button>
          ))}
        </footer>
      )}
    </section>
  );
};

const ActivityPill: React.FC<{ card: ActivityCardView; onExpand: () => void }> = ({ card, onExpand }) => (
  <button
    type="button"
    tabIndex={-1}
    className={`act-pill is-${card.status}`}
    onMouseDown={keepFocus}
    onClick={onExpand}
    title={`${card.title}${card.subtitle ? ` · ${card.subtitle}` : ''} — ${STATUS_TEXT[card.status]}`}
  >
    <ModuleIcon id={card.moduleId} iconUrl={card.iconUrl} size={14} className="act-icon" />
    <span className="act-pill-title">{card.title}</span>
    <StatusPill status={card.status} />
    {card.items.length > 0 && <span className="act-pill-count">{card.items.length + card.droppedItems}</span>}
    <ChevronUp size={12} className="act-pill-chevron" />
  </button>
);

export interface ActivityCardsProps {
  sessions: TerminalSession[];
  /** Changes whenever the dock layout changes (tab switch, split, resize, zoom). */
  layoutKey: unknown;
  /** Bring a terminal session's tab to the front (the user clicked a card's tab label). */
  onFocusSession: (sessionId: string) => void;
}

export const ActivityCards: React.FC<ActivityCardsProps> = ({ sessions, layoutKey, onFocusSession }) => {
  const api = useMemo(() => getModulesApi(), []);
  const [cards, setCards] = useState<Map<string, ActivityCardView>>(() => new Map());
  /** Collapsed cards: 'user' (chevron) or 'auto' (autoCollapseMs after a final status). */
  const [collapsed, setCollapsed] = useState<Map<string, 'user' | 'auto'>>(() => new Map());
  /** Expanding a pill gives it priority among the MAX_EXPANDED cards. */
  const [expandedAt, setExpandedAt] = useState<Map<string, number>>(() => new Map());
  const autoDoneRef = useRef(new Map<string, number>());
  const [now, setNow] = useState(() => Date.now());
  const [anchors, setAnchors] = useState<Map<string, Rect>>(() => new Map());
  const [workspace, setWorkspace] = useState<Rect | undefined>(undefined);

  // ---- data: main keeps the cards; list() on mount (renderer reload), then live events ----
  useEffect(() => {
    if (!api?.onActivity || !api.activityList) return;
    const removedEarly = new Set<string>();
    let loaded = false;
    const apply = (ev: ActivityEvent) => {
      setCards((prev) => {
        const next = new Map(prev);
        if (ev.type === 'upsert') {
          const old = next.get(ev.card.key);
          if (!old || old.rev <= ev.card.rev) next.set(ev.card.key, ev.card);
          removedEarly.delete(ev.card.key);
        } else {
          for (const k of ev.keys) {
            next.delete(k);
            if (!loaded) removedEarly.add(k);
          }
        }
        return next;
      });
    };
    const off = api.onActivity(apply);
    api
      .activityList()
      .then((list) => {
        loaded = true;
        setCards((prev) => {
          const next = new Map(prev);
          for (const c of list || []) {
            if (removedEarly.has(c.key)) continue;
            const old = next.get(c.key);
            if (!old || old.rev < c.rev) next.set(c.key, c);
          }
          return next;
        });
      })
      .catch(() => {
        loaded = true;
      });
    return off;
  }, [api]);

  const list = useMemo(() => Array.from(cards.values()).sort((a, b) => a.createdAt - b.createdAt), [cards]);

  // Forget local UI state of removed cards
  useEffect(() => {
    const prune = <T,>(m: Map<string, T>) => {
      let changed = false;
      const next = new Map(m);
      for (const k of m.keys()) {
        if (!cards.has(k)) {
          next.delete(k);
          changed = true;
        }
      }
      return changed ? next : m;
    };
    setCollapsed(prune);
    setExpandedAt(prune);
    for (const k of Array.from(autoDoneRef.current.keys())) if (!cards.has(k)) autoDoneRef.current.delete(k);
  }, [cards]);

  // Auto-collapsed cards come back when they become active again or ask something new.
  const lastQuestionRef = useRef(new Map<string, string | undefined>());
  useEffect(() => {
    const reopen: string[] = [];
    for (const c of list) {
      const prevQ = lastQuestionRef.current.get(c.key);
      const newQuestion = c.question && c.question.id !== prevQ;
      lastQuestionRef.current.set(c.key, c.question?.id);
      if (collapsed.get(c.key) === 'auto' && (!TERMINAL_STATUSES.has(c.status) || newQuestion)) reopen.push(c.key);
    }
    for (const k of Array.from(lastQuestionRef.current.keys())) if (!cards.has(k)) lastQuestionRef.current.delete(k);
    if (reopen.length) {
      setCollapsed((prev) => {
        const next = new Map(prev);
        for (const k of reopen) next.delete(k);
        return next;
      });
    }
  }, [list, cards, collapsed]);

  // autoCollapseMs: collapse once per final status (a later manual expand sticks)
  useEffect(() => {
    const timers: number[] = [];
    for (const c of list) {
      if (c.autoCollapseMs === undefined || c.endedAt === undefined || !TERMINAL_STATUSES.has(c.status)) continue;
      if (autoDoneRef.current.get(c.key) === c.endedAt) continue;
      const fire = () => {
        autoDoneRef.current.set(c.key, c.endedAt!);
        setCollapsed((prev) => {
          if (prev.has(c.key)) return prev;
          const next = new Map(prev);
          next.set(c.key, 'auto');
          return next;
        });
      };
      const wait = c.endedAt + c.autoCollapseMs - Date.now();
      if (wait <= 0) fire();
      else timers.push(window.setTimeout(fire, wait));
    }
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [list]);

  // Live timers: tick once a second while something is running
  const ticking = list.some(
    (c) => (!TERMINAL_STATUSES.has(c.status) && c.status !== 'idle') || c.items.some((i) => i.status === 'running' && i.startedAt)
  );
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [ticking]);

  // ---- placement: measure the panes that show a card's session ----
  const sessionIds = useMemo(
    () => Array.from(new Set(list.map((c) => c.sessionId).filter((s): s is string => Boolean(s)))).sort(),
    [list]
  );
  const sessionKey = sessionIds.join('\n');
  const measureRaf = useRef(0);

  const measure = useCallback(() => {
    const ws = document.querySelector<HTMLElement>('.dock-workspace');
    const wsRect = ws ? toRect(ws.getBoundingClientRect()) : undefined;
    setWorkspace((prev) => (sameRect(prev, wsRect) ? prev : wsRect));
    const next = new Map<string, Rect>();
    for (const sid of sessionKey ? sessionKey.split('\n') : []) {
      const el = slotFor(sid);
      if (!el) continue;
      const r = toRect(el.getBoundingClientRect());
      if (r.width >= MIN_PANE_W && r.height >= MIN_PANE_H) next.set(sid, r);
    }
    setAnchors((prev) => {
      if (prev.size === next.size && Array.from(next).every(([k, r]) => sameRect(prev.get(k), r))) return prev;
      return next;
    });
  }, [sessionKey]);

  const scheduleMeasure = useCallback(() => {
    if (measureRaf.current) return;
    measureRaf.current = requestAnimationFrame(() => {
      measureRaf.current = 0;
      measure();
    });
  }, [measure]);

  useLayoutEffect(() => {
    if (list.length === 0) return;
    measure();
    // Slot styles settle a frame later after some layout changes (zoom, sidebar animation)
    scheduleMeasure();
  }, [list.length, measure, scheduleMeasure, layoutKey]);

  useEffect(() => {
    if (list.length === 0) return;
    window.addEventListener('resize', scheduleMeasure);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(scheduleMeasure);
      const ws = document.querySelector('.dock-workspace');
      if (ws) ro.observe(ws);
      for (const sid of sessionKey ? sessionKey.split('\n') : []) {
        const el = slotFor(sid);
        if (el) ro.observe(el);
      }
    }
    return () => {
      window.removeEventListener('resize', scheduleMeasure);
      ro?.disconnect();
    };
  }, [list.length, sessionKey, scheduleMeasure, layoutKey]);

  useEffect(
    () => () => {
      if (measureRaf.current) cancelAnimationFrame(measureRaf.current);
    },
    []
  );

  // ---- groups ----
  const sessionById = useMemo(() => new Map(sessions.map((s) => [s.id, s])), [sessions]);

  const placements = useMemo((): Placement[] => {
    if (list.length === 0) return [];
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = document.documentElement.clientHeight || window.innerHeight;
    const ws: Rect =
      workspace ?? { left: 0, top: 0, right: vw, bottom: vh - 24, width: vw, height: vh - 24 };
    const groups = new Map<string, Placement>();
    const cornerRight = Math.max(8, vw - ws.right + INSET_RIGHT);
    const cornerBottom = Math.max(8, vh - ws.bottom + INSET_BOTTOM);
    const corner: Placement = {
      key: 'corner',
      right: cornerRight,
      bottom: cornerBottom,
      maxHeight: Math.max(160, Math.round(ws.height * 0.6)),
      width: Math.min(CARD_W, Math.max(220, ws.width - 2 * INSET_RIGHT)),
      corner: true,
      cards: [],
    };
    for (const c of list) {
      const r = c.sessionId ? anchors.get(c.sessionId) : undefined;
      if (!r) {
        corner.cards.push(c);
        continue;
      }
      const gk = `pane:${c.sessionId}`;
      let g = groups.get(gk);
      if (!g) {
        g = {
          key: gk,
          right: vw - r.right + INSET_RIGHT,
          bottom: vh - r.bottom + INSET_BOTTOM,
          maxHeight: Math.round(r.height * 0.45),
          width: Math.min(CARD_W, r.width - INSET_RIGHT - 12),
          corner: false,
          cards: [],
        };
        groups.set(gk, g);
      }
      g.cards.push(c);
    }
    const out = Array.from(groups.values());
    if (corner.cards.length) {
      // A pane stack that would overlap the corner stack (the pane in the workspace's bottom-right
      // corner, or its neighbour when that pane is too narrow) takes the corner cards instead.
      const overlaps = (g: Placement) =>
        vw - g.right - g.width < vw - cornerRight &&
        vw - cornerRight - corner.width < vw - g.right &&
        Math.abs(g.bottom - cornerBottom) < 200;
      const shared = out
        .filter(overlaps)
        .sort((a, b) => Math.abs(a.right - cornerRight) - Math.abs(b.right - cornerRight))[0];
      if (shared) {
        shared.cards = [...shared.cards, ...corner.cards].sort((a, b) => a.createdAt - b.createdAt);
        shared.corner = true;
        shared.maxHeight = Math.max(shared.maxHeight, Math.min(corner.maxHeight, shared.maxHeight * 1.4));
      } else {
        out.push(corner);
      }
    }
    return out;
  }, [list, anchors, workspace]);

  // ---- actions ----
  const removeLocal = (key: string) =>
    setCards((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Map(prev);
      next.delete(key);
      return next;
    });

  const send = (key: string, payload: ActivityActionPayload) => {
    api?.activityAction?.(key, payload).catch(() => {});
  };

  const setCollapse = (key: string, value: boolean) => {
    setCollapsed((prev) => {
      const next = new Map(prev);
      if (value) next.set(key, 'user');
      else next.delete(key);
      return next;
    });
    if (!value) setExpandedAt((prev) => new Map(prev).set(key, Date.now()));
  };

  if (placements.length === 0) return null;

  return (
    <>
      {placements.map((g) => {
        // Newest on top; at most MAX_EXPANDED expanded (recently expanded pills win), the rest are pills.
        const newestFirst = [...g.cards].sort((a, b) => b.createdAt - a.createdAt);
        const open = newestFirst
          .filter((c) => !collapsed.has(c.key))
          .sort(
            (a, b) =>
              // a pill the user just expanded, then active cards (running / waiting), then newest
              (expandedAt.get(b.key) ?? 0) - (expandedAt.get(a.key) ?? 0) ||
              Number(!TERMINAL_STATUSES.has(b.status)) - Number(!TERMINAL_STATUSES.has(a.status)) ||
              b.createdAt - a.createdAt
          )
          .slice(0, MAX_EXPANDED);
        const openSet = new Set(open.map((c) => c.key));
        const expanded = newestFirst.filter((c) => openSet.has(c.key));
        const pills = newestFirst.filter((c) => !openSet.has(c.key));
        return (
          <div
            key={g.key}
            className={`act-stack ${g.corner ? 'is-corner' : 'is-pane'}`}
            style={{ right: g.right, bottom: g.bottom, maxHeight: g.maxHeight, width: g.width }}
          >
            {expanded.map((c) => {
              // Cards not shown in their own pane say which tab they belong to
              const s = c.sessionId && !anchors.has(c.sessionId) ? sessionById.get(c.sessionId) : undefined;
              return (
                <ActivityCard
                  key={c.key}
                  card={c}
                  now={now}
                  label={s ? { text: sessionLabel(s), sessionId: s.id } : undefined}
                  onFocusSession={onFocusSession}
                  onCollapse={() => setCollapse(c.key, true)}
                  onClose={() => {
                    removeLocal(c.key);
                    send(c.key, { dismiss: true });
                  }}
                  onAction={(actionId) => send(c.key, { actionId })}
                  onAnswer={(questionId, answer) => {
                    // Optimistic: the question leaves the card (main does the same)
                    setCards((prev) => {
                      const cur = prev.get(c.key);
                      if (!cur || cur.question?.id !== questionId) return prev;
                      const next = new Map(prev);
                      const copy = { ...cur };
                      delete copy.question;
                      next.set(c.key, copy);
                      return next;
                    });
                    send(c.key, { questionId, answer });
                  }}
                />
              );
            })}
            {pills.length > 0 && (
              <div className="act-pills">
                {pills.map((c) => (
                  <ActivityPill key={c.key} card={c} onExpand={() => setCollapse(c.key, false)} />
                ))}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
};
