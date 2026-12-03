import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Circle, CornerDownLeft, Hourglass, Pin, Plus, RefreshCw, Square, X } from 'lucide-react';
import type {
  ActivityActionPayload,
  ActivityCardView,
  ActivityEvent,
  ActivityItemEdit,
  ActivityItemView,
  ActivityStatus,
  TerminalSession,
  ToolKind,
} from '../shared/types';
import { getModulesApi, ModuleIcon } from './ModulePane';
import './activity-cards.css';

/*
 * vice.activity.* cards (see electron/services/modules/activity.ts). A card with a sessionId
 * belongs to that chat: it sits in the bottom-right corner of the pane that shows that tab and is
 * not drawn at all while the tab is not visible (it is back when the tab is). Split panes each show
 * their own cards. Only two things use the window's bottom-right corner: cards without a sessionId,
 * and a pill for a hidden chat whose card asks the user a question (clicking it shows that tab).
 * Cards never take keyboard focus (mousedown is swallowed, except on the answer text box) and never
 * switch tabs on their own.
 */

/** Pane anchoring: a pane smaller than this shows no cards. */
const MIN_PANE_W = 240;
const MIN_PANE_H = 140;
/** Bottom / right inset inside a pane (right also clears xterm's scrollbar). */
const INSET_BOTTOM = 12;
const INSET_RIGHT = 18;
const CARD_W = 340;
const MAX_EXPANDED = 3;
/** TerminalPane fires this when its "Jump to Bottom" button appears or disappears. */
const JUMP_BUTTON_EVENT = 'vice:jump-bottom-visibility';
/** Height of that button (28px) + its 14px inset - our inset, plus a small gap. */
const JUMP_BUTTON_CLEARANCE = 42;
/** A card the module closed fades out for this long before it leaves the DOM. */
const LEAVE_MS = 320;
/** Items shown per card (newest last); older ones become "+N earlier". */
const VISIBLE_ITEMS = 8;
/** Steps a checklist card shows at once. */
const CHECKLIST_ITEMS = 12;

/** The steps to show: all of them, or a window that starts just above the first unfinished one. */
function checklistWindow(items: ActivityItemView[]): ActivityItemView[] {
  if (items.length <= CHECKLIST_ITEMS) return items;
  const open = items.findIndex((i) => i.status === 'running' || i.status === 'waiting' || i.status === 'error');
  const start = Math.max(0, Math.min((open < 0 ? items.length : open) - 2, items.length - CHECKLIST_ITEMS));
  return items.slice(start, start + CHECKLIST_ITEMS);
}

const TERMINAL_STATUSES = new Set<ActivityStatus>(['done', 'error', 'stopped']);

/**
 * A card with nothing going on (finished, or idle, with no open question) is hidden after it has
 * been on screen this long; errors stay longer. It comes back as soon as the module reports new
 * activity on it (main keeps the card, so the module's updates keep working).
 */
const QUIET_HIDE_MS = 6000;
const ERROR_HIDE_MS = 20000;

function isQuiet(c: ActivityCardView): boolean {
  if (c.pinned) return false; // the user pinned it to keep it in view
  if (c.question || c.items.some((i) => i.status === 'running' || (i.status === 'waiting' && !c.checklist))) return false;
  if (TERMINAL_STATUSES.has(c.status)) return true;
  // an idle step list is a plan the user may still be reading / editing: keep it
  return c.status === 'idle' && !c.checklist;
}

/** What a hidden card looked like: any change here is new activity and shows it again. */
function activitySig(c: ActivityCardView): string {
  const last = c.items[c.items.length - 1];
  return `${c.status}|${c.items.length + c.droppedItems}|${last?.id ?? ''}|${last?.status ?? ''}|${c.question?.id ?? ''}`;
}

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
  /** Window-corner stack (cards without a session, question pills of hidden chats). */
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

const ItemGlyph: React.FC<{ status: ActivityItemView['status']; checklist?: boolean }> = ({ status, checklist }) => {
  // checklist: a step still to do is an empty circle, a skipped one a dash
  if (checklist && status === 'waiting') return <Circle size={10} className="act-glyph is-todo" aria-label="to do" />;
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
  leaving?: boolean;
  onCollapse: () => void;
  onClose: () => void;
  onAction: (actionId: string) => void;
  onAnswer: (questionId: string, answer: string) => void;
  onItem: (item: ActivityItemEdit) => void;
  onPin: (pinned: boolean) => void;
  onRefresh: () => void;
}

/** Remember who had focus (the terminal) when a card's text box takes it, to hand it back. */
function rememberFocus(e: React.FocusEvent<HTMLInputElement>, ref: React.MutableRefObject<HTMLElement | null>): void {
  const prev = e.relatedTarget as HTMLElement | null;
  if (prev && !e.currentTarget.closest('.act-card')?.contains(prev)) ref.current = prev;
}

const ActivityCard: React.FC<CardProps> = ({ card, now, leaving, onCollapse, onClose, onAction, onAnswer, onItem, onPin, onRefresh }) => {
  const [spin, setSpin] = useState(false);
  const [draft, setDraft] = useState('');
  const editable = Boolean(card.checklist && card.editable);
  // editable checklist: the step being reworded, and the "add a step" box
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [adding, setAdding] = useState('');
  // a long checklist: the arrow under it shows every step (a scrolling list), and back
  const [showAll, setShowAll] = useState(false);
  // set once an edit is sent or cancelled, so the blur that follows does not send it again
  const editDone = useRef(false);
  const startEdit = (id: string, text: string) => {
    editDone.current = false;
    setEditing({ id, text });
  };
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const q = card.question;
  useEffect(() => setDraft(''), [q?.id]);

  const restoreFocus = () => {
    const prev = prevFocusRef.current;
    prevFocusRef.current = null;
    if (prev && prev.isConnected) prev.focus({ preventScroll: true });
  };

  const commitEdit = (keepFocus = false) => {
    if (!editing || editDone.current) return;
    editDone.current = true;
    const before = card.items.find((i) => i.id === editing.id)?.label;
    const text = editing.text.trim();
    if (text && text !== before) onItem({ op: 'edit', id: editing.id, text });
    setEditing(null);
    if (!keepFocus) restoreFocus();
  };

  const addStep = () => {
    const text = adding.trim();
    if (!text) return;
    onItem({ op: 'add', text });
    setAdding('');
  };

  /** Enter / Escape in a card text box; every other key stays in the box (not the terminal). */
  const boxKeys = (e: React.KeyboardEvent<HTMLInputElement>, enter: () => void, escape: () => void) => {
    e.stopPropagation();
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      enter();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      escape();
    }
  };

  const sendText = () => {
    if (!q || !draft.trim()) return;
    onAnswer(q.id, draft);
    setDraft('');
    restoreFocus();
  };

  // a checklist shows its steps from the top (a window around the current step when long)
  const long = card.checklist && card.items.length > CHECKLIST_ITEMS;
  const shown = card.checklist ? (long && showAll ? card.items : checklistWindow(card.items)) : card.items.slice(-VISIBLE_ITEMS);
  const earlier = card.items.length - shown.length + card.droppedItems;
  const elapsed = (card.endedAt ?? now) - card.createdAt;
  // No "0s" on cards that were shown already finished
  const showElapsed = card.status !== 'idle' && !(card.endedAt !== undefined && elapsed < 1000);

  return (
    <section className={`act-card is-${card.status}${card.checklist ? ' is-checklist' : ''}${editable ? ' is-editable' : ''}${leaving ? ' is-leaving' : ''}`} aria-label={card.title} onMouseDown={keepFocus}>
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
        {card.refreshable && (
          <button
            type="button"
            className={`act-icon-btn act-refresh${spin ? ' is-spinning' : ''}`}
            tabIndex={-1}
            title="Update"
            onClick={() => {
              setSpin(true);
              window.setTimeout(() => setSpin(false), 700);
              onRefresh();
            }}
          >
            <RefreshCw size={12} />
          </button>
        )}
        {card.pinnable && (
          <button
            type="button"
            className={`act-icon-btn act-pin${card.pinned ? ' is-on' : ''}`}
            tabIndex={-1}
            title={card.pinned ? 'Unpin' : 'Pin: keep it in view in every chat'}
            aria-pressed={Boolean(card.pinned)}
            onClick={() => onPin(!card.pinned)}
          >
            <Pin size={12} fill={card.pinned ? 'currentColor' : 'none'} />
          </button>
        )}
        <button type="button" className="act-icon-btn" tabIndex={-1} title="Collapse" onClick={onCollapse}>
          <ChevronDown size={13} />
        </button>
        <button type="button" className="act-icon-btn" tabIndex={-1} title="Close" onClick={onClose}>
          <X size={13} />
        </button>
      </header>

      {(shown.length > 0 || earlier > 0) && (
        <ol className={`act-items${long && showAll ? ' is-all' : ''}`}>
          {earlier > 0 && !card.checklist && <li className="act-earlier">+{earlier} earlier</li>}
          {card.checklist && shown.length > 0 && card.items.indexOf(shown[0]) > 0 && (
            <li className="act-earlier">
              <button type="button" className="act-more" tabIndex={-1} title="Show all steps" onClick={() => setShowAll(true)}>
                {card.items.indexOf(shown[0])} done above
                <ChevronUp size={12} aria-hidden />
              </button>
            </li>
          )}
          {shown.map((it, i) => {
            const time =
              it.durationMs !== undefined
                ? fmtDuration(it.durationMs)
                : it.status === 'running' && it.startedAt
                  ? fmtElapsed(now - it.startedAt)
                  : '';
            return (
              <li key={`${it.id}-${i}`} className={`act-item is-${it.status}`}>
                {editable ? (
                  <button
                    type="button"
                    tabIndex={-1}
                    className="act-item-glyph act-item-check"
                    title={it.status === 'done' ? 'Mark as not done' : 'Mark as done'}
                    aria-label={it.status === 'done' ? `Uncheck ${it.label}` : `Check ${it.label}`}
                    onClick={() => onItem({ op: 'toggle', id: it.id })}
                  >
                    <ItemGlyph status={it.status} checklist />
                  </button>
                ) : (
                  <span className="act-item-glyph">
                    <ItemGlyph status={it.status} checklist={card.checklist} />
                  </span>
                )}
                {editable && editing?.id === it.id ? (
                  <input
                    className="act-item-edit"
                    autoFocus
                    value={editing.text}
                    maxLength={200}
                    spellCheck={false}
                    onFocus={(e) => rememberFocus(e, prevFocusRef)}
                    onChange={(e) => setEditing({ id: it.id, text: e.target.value })}
                    onKeyDown={(e) => boxKeys(e, () => commitEdit(), () => {
                      editDone.current = true;
                      setEditing(null);
                      restoreFocus();
                    })}
                    onBlur={() => commitEdit(true)}
                  />
                ) : (
                  <span
                    className="act-item-label"
                    title={editable ? `${it.label}
(double-click to edit)` : it.label}
                    onDoubleClick={editable ? () => startEdit(it.id, it.label) : undefined}
                  >
                    {it.label}
                  </span>
                )}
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
          {card.checklist && shown.length > 0 && card.items.indexOf(shown[shown.length - 1]) < card.items.length - 1 && (
            <li className="act-earlier">
              <button type="button" className="act-more" tabIndex={-1} title="Show all steps" onClick={() => setShowAll(true)}>
                +{card.items.length - 1 - card.items.indexOf(shown[shown.length - 1])} more
                <ChevronDown size={12} aria-hidden />
              </button>
            </li>
          )}
          {long && showAll && (
            <li className="act-earlier">
              <button type="button" className="act-more" tabIndex={-1} title="Show fewer steps" onClick={() => setShowAll(false)}>
                Show less
                <ChevronUp size={12} aria-hidden />
              </button>
            </li>
          )}
        </ol>
      )}

      {editable && (
        <div className="act-add-step">
          <Plus size={11} className="act-add-icon" />
          <input
            type="text"
            value={adding}
            maxLength={200}
            placeholder="Add a step…"
            spellCheck={false}
            onFocus={(e) => rememberFocus(e, prevFocusRef)}
            onChange={(e) => setAdding(e.target.value)}
            onKeyDown={(e) => boxKeys(e, addStep, () => (setAdding(''), e.currentTarget.blur(), restoreFocus()))}
          />
        </div>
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
                onFocus={(e) => rememberFocus(e, prevFocusRef)}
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

/** `tab`: the card belongs to a chat that is not visible; the pill names it and opens that tab. */
const ActivityPill: React.FC<{ card: ActivityCardView; leaving?: boolean; tab?: string; onExpand: () => void }> = ({ card, leaving, tab, onExpand }) => (
  <button
    type="button"
    tabIndex={-1}
    className={`act-pill is-${card.status}${card.question ? ' has-question' : ''}${leaving ? ' is-leaving' : ''}`}
    onMouseDown={keepFocus}
    onClick={onExpand}
    title={
      card.question
        ? `${card.title} asks: ${card.question.text} — click to ${tab ? `show ${tab}` : 'answer'}`
        : `${card.title}${card.subtitle ? ` · ${card.subtitle}` : ''} — ${STATUS_TEXT[card.status]}`
    }
  >
    <ModuleIcon id={card.moduleId} iconUrl={card.iconUrl} size={14} className="act-icon" />
    <span className="act-pill-title">{tab ? `${card.title} · ${tab}` : card.title}</span>
    {card.question ? <span className="act-pill-question">Question</span> : <StatusPill status={card.status} />}
    {card.items.length > 0 && (
      <span className="act-pill-count">
        {card.checklist
          ? `${card.items.filter((i) => i.status === 'done' || i.status === 'stopped').length}/${card.items.length}`
          : card.items.length + card.droppedItems}
      </span>
    )}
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
  /** Cards the module closed: still rendered (fading out) until LEAVE_MS passes. */
  const [leaving, setLeaving] = useState<Set<string>>(() => new Set());
  const leaveTimers = useRef(new Map<string, number>());
  /**
   * Cards start minimized (a pill); only cards the user expanded are open, keyed to the time they
   * were expanded (the most recently expanded win among the MAX_EXPANDED open cards).
   */
  const [openAt, setOpenAt] = useState<Map<string, number>>(() => new Map());
  const autoDoneRef = useRef(new Map<string, number>());
  const [now, setNow] = useState(() => Date.now());
  const [anchors, setAnchors] = useState<Map<string, Rect>>(() => new Map());
  /** Sessions whose pane shows the terminal's "Jump to Bottom" button (the stack moves above it). */
  const [lifted, setLifted] = useState<Set<string>>(() => new Set());
  const [workspace, setWorkspace] = useState<Rect | undefined>(undefined);

  // ---- data: main keeps the cards; list() on mount (renderer reload), then live events ----
  useEffect(() => {
    if (!api?.onActivity || !api.activityList) return;
    const removedEarly = new Set<string>();
    let loaded = false;
    const apply = (ev: ActivityEvent) => {
      if (ev.type !== 'upsert' && loaded) {
        for (const k of ev.keys) fadeOut(k);
        return;
      }
      setCards((prev) => {
        const next = new Map(prev);
        if (ev.type === 'upsert') {
          if (leaveTimers.current.has(ev.card.key)) {
            window.clearTimeout(leaveTimers.current.get(ev.card.key));
            leaveTimers.current.delete(ev.card.key);
            setLeaving((prev) => {
              const n = new Set(prev);
              n.delete(ev.card.key);
              return n;
            });
          }
          const old = next.get(ev.card.key);
          if (!old || old.rev <= ev.card.rev) next.set(ev.card.key, ev.card);
          removedEarly.delete(ev.card.key);
        } else {
          for (const k of ev.keys) {
            next.delete(k);
            removedEarly.add(k);
          }
        }
        return next;
      });
    };
    // Fade, then drop the card (a new upsert with the same key cancels the fade)
    const fadeOut = (k: string) => {
      setLeaving((prev) => new Set(prev).add(k));
      window.clearTimeout(leaveTimers.current.get(k));
      leaveTimers.current.set(
        k,
        window.setTimeout(() => {
          leaveTimers.current.delete(k);
          setLeaving((prev) => {
            const n = new Set(prev);
            n.delete(k);
            return n;
          });
          setCards((prev) => {
            if (!prev.has(k)) return prev;
            const n = new Map(prev);
            n.delete(k);
            return n;
          });
        }, LEAVE_MS)
      );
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
    const timers = leaveTimers.current;
    return () => {
      off();
      for (const t of timers.values()) window.clearTimeout(t);
      timers.clear();
    };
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
    setOpenAt(prune);
    for (const k of Array.from(autoDoneRef.current.keys())) if (!cards.has(k)) autoDoneRef.current.delete(k);
  }, [cards]);

  // A checklist (a module's step list) starts expanded, so its steps are visible while the agent
  // works; once the user collapses it, it stays a pill.
  const openedChecklists = useRef(new Set<string>());
  useEffect(() => {
    const fresh = list.filter((c) => c.checklist && !openedChecklists.current.has(c.key));
    for (const k of Array.from(openedChecklists.current)) if (!cards.has(k)) openedChecklists.current.delete(k);
    if (!fresh.length) return;
    for (const c of fresh) openedChecklists.current.add(c.key);
    setOpenAt((prev) => {
      const next = new Map(prev);
      for (const c of fresh) next.set(c.key, Date.now());
      return next;
    });
  }, [list, cards]);

  // autoCollapseMs: collapse once per final status (a later manual expand sticks)
  useEffect(() => {
    const timers: number[] = [];
    for (const c of list) {
      if (c.autoCollapseMs === undefined || c.endedAt === undefined || !TERMINAL_STATUSES.has(c.status)) continue;
      if (autoDoneRef.current.get(c.key) === c.endedAt) continue;
      const fire = () => {
        autoDoneRef.current.set(c.key, c.endedAt!);
        setOpenAt((prev) => {
          if (!prev.has(c.key)) return prev;
          const next = new Map(prev);
          next.delete(c.key);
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
    const nextLifted = new Set<string>();
    for (const sid of sessionKey ? sessionKey.split('\n') : []) {
      const el = slotFor(sid);
      if (!el) continue;
      const r = toRect(el.getBoundingClientRect());
      if (r.width >= MIN_PANE_W && r.height >= MIN_PANE_H) next.set(sid, r);
      if (el.querySelector('.jump-bottom-btn')) nextLifted.add(sid);
    }
    setLifted((prev) =>
      prev.size === nextLifted.size && Array.from(nextLifted).every((k) => prev.has(k)) ? prev : nextLifted
    );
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
    window.addEventListener(JUMP_BUTTON_EVENT, scheduleMeasure);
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
      window.removeEventListener(JUMP_BUTTON_EVENT, scheduleMeasure);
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

  // ---- quiet cards hide themselves (see QUIET_HIDE_MS) ----
  /** key -> activitySig when it was hidden, and when (it fades out for LEAVE_MS) */
  const [hidden, setHidden] = useState<Map<string, { sig: string; at: number }>>(() => new Map());
  /** key -> when the card was first seen quiet *and on screen* */
  const quietSince = useRef(new Map<string, number>());

  useEffect(() => {
    // New activity on a hidden card: show it again
    setHidden((prev) => {
      let next: typeof prev | null = null;
      for (const [k, h] of prev) {
        const c = cards.get(k);
        if (!c || activitySig(c) !== h.sig) (next ??= new Map(prev)).delete(k);
      }
      return next ?? prev;
    });
  }, [cards]);

  useEffect(() => {
    const t = Date.now();
    let wake = Infinity;
    for (const k of Array.from(quietSince.current.keys())) if (!cards.has(k)) quietSince.current.delete(k);
    for (const c of list) {
      const onScreen = !c.sessionId || anchors.has(c.sessionId);
      const h = hidden.get(c.key);
      if (h) {
        // still fading: re-render once the fade is over so it leaves the DOM
        if (t - h.at < LEAVE_MS) wake = Math.min(wake, h.at + LEAVE_MS);
        quietSince.current.delete(c.key);
        continue;
      }
      if (!isQuiet(c)) {
        quietSince.current.delete(c.key);
        continue;
      }
      if (!onScreen) continue; // the countdown only runs while the user can see the card
      let since = quietSince.current.get(c.key);
      if (since === undefined) quietSince.current.set(c.key, (since = t));
      // the user opened it after it went quiet: they want to read it, leave it alone
      if ((openAt.get(c.key) ?? 0) > since) continue;
      const due = since + (c.status === 'error' ? ERROR_HIDE_MS : QUIET_HIDE_MS);
      if (due <= t) {
        const sig = activitySig(c);
        setHidden((prev) => (prev.has(c.key) ? prev : new Map(prev).set(c.key, { sig, at: t })));
      } else {
        wake = Math.min(wake, due);
      }
    }
    if (wake === Infinity) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(50, wake - t));
    return () => window.clearTimeout(timer);
  }, [list, cards, anchors, openAt, hidden, now]);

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
      const h = hidden.get(c.key);
      if (h && Date.now() - h.at >= LEAVE_MS) continue;
      if (!c.sessionId) {
        corner.cards.push(c);
        continue;
      }
      const r = anchors.get(c.sessionId);
      const lift = lifted.has(c.sessionId) ? JUMP_BUTTON_CLEARANCE : 0;
      if (!r) {
        // The chat is not on screen: its cards are not drawn. A question still waiting for the
        // user gets a pill in the window corner, so the agent is not left blocked unnoticed.
        if (c.question && sessionById.has(c.sessionId)) corner.cards.push(c);
        continue;
      }
      const gk = `pane:${c.sessionId}`;
      let g = groups.get(gk);
      if (!g) {
        g = {
          key: gk,
          right: vw - r.right + INSET_RIGHT,
          bottom: vh - r.bottom + INSET_BOTTOM + lift,
          maxHeight: Math.round(r.height * 0.45),
          width: Math.max(200, Math.min(CARD_W, r.width - INSET_RIGHT - 12)),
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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `now` re-runs it when a fade ends
  }, [list, anchors, workspace, lifted, sessionById, hidden, now]);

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
    setOpenAt((prev) => {
      const next = new Map(prev);
      if (value) next.delete(key);
      else next.set(key, Date.now());
      return next;
    });
  };

  if (placements.length === 0) return null;

  return (
    <>
      {placements.map((g) => {
        // Newest on top. Cards are pills until the user expands them; at most MAX_EXPANDED open
        // (the most recently expanded win).
        const newestFirst = [...g.cards].sort((a, b) => b.createdAt - a.createdAt);
        // A hidden chat's question: always a pill, which shows that tab instead of expanding
        const away = (c: ActivityCardView) => Boolean(c.sessionId && !anchors.has(c.sessionId));
        const open = newestFirst
          .filter((c) => openAt.has(c.key) && !away(c))
          .sort((a, b) => (openAt.get(b.key) ?? 0) - (openAt.get(a.key) ?? 0))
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
              return (
                <ActivityCard
                  key={c.key}
                  card={c}
                  now={now}
                  leaving={leaving.has(c.key) || hidden.has(c.key)}
                  onCollapse={() => setCollapse(c.key, true)}
                  onClose={() => {
                    removeLocal(c.key);
                    send(c.key, { dismiss: true });
                  }}
                  onAction={(actionId) => send(c.key, { actionId })}
                  onItem={(item) => send(c.key, { item })}
                  onPin={(pin) => send(c.key, { pin })}
                  onRefresh={() => send(c.key, { refresh: true })}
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
                {pills.map((c) => {
                  const s = away(c) ? sessionById.get(c.sessionId!) : undefined;
                  return (
                    <ActivityPill
                      key={c.key}
                      card={c}
                      leaving={leaving.has(c.key) || hidden.has(c.key)}
                      tab={s ? sessionLabel(s) : undefined}
                      onExpand={() => (s ? onFocusSession(s.id) : setCollapse(c.key, false))}
                    />
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
};
