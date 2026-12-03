/**
 * vice.activity.*: compact, non-modal "activity" cards a module backend shows in the Vice window
 * (rendered by src/components/ActivityCards.tsx). Main owns the cards: it validates / sanitizes
 * what the module sends, namespaces ids by module (`<moduleId>:<id>`), keeps them across renderer
 * reloads, coalesces updates (<= 10 renders/s per card) and routes the user's clicks / answers back
 * to the owning module.
 */
import type {
  ActivityActionPayload,
  ActivityCardView,
  ActivityEvent,
  ActivityItemEdit,
  ActivityItemStatus,
  ActivityItemView,
  ActivityStatus,
} from '../../../src/shared/types';

const CARD_STATUSES: readonly ActivityStatus[] = ['running', 'waiting', 'done', 'error', 'stopped', 'idle'];
const ITEM_STATUSES: readonly ActivityItemStatus[] = ['running', 'done', 'error', 'waiting', 'stopped'];
const TERMINAL: ReadonlySet<ActivityStatus> = new Set(['done', 'error', 'stopped']);
const ACTION_KINDS = ['primary', 'danger', 'default'] as const;

const MAX_ITEMS = 50;
const MAX_ACTIONS = 4;
const MAX_OPTIONS = 8;
const MAX_CARDS_PER_MODULE = 16;
const MAX_CARDS_TOTAL = 64;
const ICON_MAX_CHARS = 64 * 1024;
const ANSWER_MAX = 4000;
/** Minimum time between two renderer pushes of the same card (10 renders/s). */
const PUSH_INTERVAL_MS = 100;
/** Sent to the module when the user closes a card with its × button. */
export const ACTIVITY_DISMISS_ACTION = 'vice:dismiss';
/** The user clicked the header pin of a pinnable card. */
export const ACTIVITY_PIN_ACTION = 'vice:pin';
export const ACTIVITY_UNPIN_ACTION = 'vice:unpin';
/** The user clicked the header update icon of a refreshable card. */
export const ACTIVITY_REFRESH_ACTION = 'vice:refresh';

const ICON_RE = /^data:image\/(png|jpeg|jpg|gif|webp|bmp|svg\+xml|x-icon|vnd\.microsoft\.icon)(;base64)?,/i;

export interface ActivityDelivery {
  cardId: string;
  actionId?: string;
  questionId?: string;
  answer?: string;
  item?: ActivityItemEdit;
}

export interface ActivityStoreDeps {
  /** Push a change to the renderer. */
  push: (ev: ActivityEvent) => void;
  /** Icon of an installed module as a data: URL (the existing icon cache), or undefined. */
  moduleIcon: (moduleId: string) => string | undefined;
  /** Deliver a user action to the owning module's backend. */
  deliver: (moduleId: string, ev: ActivityDelivery) => void;
}

interface CardRecord {
  view: ActivityCardView;
  iconModuleId?: string;
  iconDataUrl?: string;
}

function fail(msg: string): never {
  throw new TypeError(msg);
}

function isObj(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/** Single-line-ish text: strips control characters (keeps \n / \t for details), caps the length. */
function text(v: unknown, max: number, field: string, required = false): string {
  if (v === undefined || v === null) {
    if (required) fail(`vice.activity: "${field}" is required.`);
    return '';
  }
  if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') fail(`vice.activity: "${field}" must be a string.`);
  // eslint-disable-next-line no-control-regex
  const s = String(v).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').slice(0, max);
  if (required && !s.trim()) fail(`vice.activity: "${field}" must be a non-empty string.`);
  return s;
}

function id(v: unknown, field: string): string {
  if (typeof v !== 'string' || !v.trim()) fail(`vice.activity: "${field}" must be a non-empty string.`);
  if (v.length > 128) fail(`vice.activity: "${field}" is longer than 128 characters.`);
  return v;
}

function epoch(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : undefined;
}

function status<T extends string>(v: unknown, allowed: readonly T[], field: string): T {
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) {
    fail(`vice.activity: "${field}" must be one of ${allowed.join(', ')}.`);
  }
  return v as T;
}

function items(v: unknown): { items: ActivityItemView[]; dropped: number } {
  if (v === undefined || v === null) return { items: [], dropped: 0 };
  if (!Array.isArray(v)) fail('vice.activity: "items" must be an array.');
  const dropped = Math.max(0, v.length - MAX_ITEMS);
  const out = v.slice(dropped).map((raw, i): ActivityItemView => {
    if (!isObj(raw)) fail(`vice.activity: items[${i + dropped}] must be an object.`);
    const item: ActivityItemView = {
      id: id(raw.id, `items[${i + dropped}].id`),
      label: text(raw.label, 200, `items[${i + dropped}].label`, true),
      status: status(raw.status, ITEM_STATUSES, `items[${i + dropped}].status`),
    };
    const detail = text(raw.detail, 2000, 'detail');
    if (detail) item.detail = detail;
    const durationMs = epoch(raw.durationMs);
    if (durationMs !== undefined) item.durationMs = durationMs;
    const startedAt = epoch(raw.startedAt);
    if (startedAt !== undefined) item.startedAt = startedAt;
    return item;
  });
  return { items: out, dropped };
}

function question(v: unknown): ActivityCardView['question'] {
  if (v === undefined || v === null) return undefined;
  if (!isObj(v)) fail('vice.activity: "question" must be an object.');
  const options = v.options === undefined || v.options === null ? [] : v.options;
  if (!Array.isArray(options)) fail('vice.activity: "question.options" must be an array of strings.');
  const opts = options.slice(0, MAX_OPTIONS).map((o, i) => text(o, 120, `question.options[${i}]`, true));
  const allowText = v.allowText === true;
  if (!opts.length && !allowText) fail('vice.activity: a question needs "options" and/or "allowText: true".');
  const q: NonNullable<ActivityCardView['question']> = {
    id: id(v.id, 'question.id'),
    text: text(v.text, 1000, 'question.text', true),
    options: opts,
    allowText,
  };
  const placeholder = text(v.placeholder, 200, 'question.placeholder');
  if (placeholder) q.placeholder = placeholder;
  return q;
}

function actions(v: unknown): ActivityCardView['actions'] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) fail('vice.activity: "actions" must be an array.');
  if (v.length > MAX_ACTIONS) fail(`vice.activity: at most ${MAX_ACTIONS} actions.`);
  return v.map((raw, i) => {
    if (!isObj(raw)) fail(`vice.activity: actions[${i}] must be an object.`);
    const kind = (ACTION_KINDS as readonly unknown[]).includes(raw.kind) ? (raw.kind as (typeof ACTION_KINDS)[number]) : 'default';
    const actionId = id(raw.id, `actions[${i}].id`);
    if ([ACTIVITY_DISMISS_ACTION, ACTIVITY_PIN_ACTION, ACTIVITY_UNPIN_ACTION, ACTIVITY_REFRESH_ACTION].includes(actionId)) {
      fail(`vice.activity: action id "${actionId}" is reserved.`);
    }
    return { id: actionId, label: text(raw.label, 40, `actions[${i}].label`, true), kind };
  });
}

/** A step edit from the renderer, checked against the card: editable checklists only, known steps,
 *  short single-line text. */
function editItem(view: ActivityCardView, raw: Record<string, unknown>): ActivityItemEdit | undefined {
  if (!view.checklist || !view.editable) return undefined;
  const op = raw.op;
  if (op !== 'toggle' && op !== 'edit' && op !== 'add') return undefined;
  const itemId = typeof raw.id === 'string' ? raw.id : undefined;
  if (itemId !== undefined && !view.items.some((i) => i.id === itemId)) return undefined;
  if (op !== 'add' && itemId === undefined) return undefined;
  const out: ActivityItemEdit = { op };
  if (itemId !== undefined) out.id = itemId;
  if (op !== 'toggle') {
    // eslint-disable-next-line no-control-regex
    const t = typeof raw.text === 'string' ? raw.text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 200) : '';
    if (!t) return undefined;
    out.text = t;
  }
  return out;
}

function iconDataUrl(v: unknown): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string' || !ICON_RE.test(v) || v.length > ICON_MAX_CHARS) {
    fail('vice.activity: "iconDataUrl" must be a data:image/... URL of at most 64 KB.');
  }
  return v;
}

export class ActivityStore {
  private readonly cards = new Map<string, CardRecord>();
  private readonly lastPush = new Map<string, number>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private rev = 1;

  constructor(private readonly deps: ActivityStoreDeps) {}

  list(): ActivityCardView[] {
    return Array.from(this.cards.values(), (r) => r.view);
  }

  /** vice.activity.show(card): create or replace (same id). Returns the module's card id. */
  show(moduleId: string, raw: unknown): string {
    if (!isObj(raw)) fail('vice.activity.show(card): card must be an object.');
    const cardId = id(raw.id, 'id');
    const key = `${moduleId}:${cardId}`;
    const prev = this.cards.get(key);
    if (!prev) {
      let mine = 0;
      for (const r of this.cards.values()) if (r.view.moduleId === moduleId) mine++;
      if (mine >= MAX_CARDS_PER_MODULE) fail(`vice.activity: at most ${MAX_CARDS_PER_MODULE} cards per module (close finished ones).`);
      if (this.cards.size >= MAX_CARDS_TOTAL) fail('vice.activity: too many activity cards are open.');
    }
    const st = status(raw.status, CARD_STATUSES, 'status');
    const it = items(raw.items);
    const view: ActivityCardView = {
      key,
      moduleId,
      id: cardId,
      title: text(raw.title, 120, 'title', true),
      status: st,
      items: it.items,
      droppedItems: it.dropped,
      actions: actions(raw.actions),
      createdAt: prev?.view.createdAt ?? Date.now(),
      rev: this.rev++,
    };
    const sessionId = text(raw.sessionId, 200, 'sessionId');
    if (sessionId) view.sessionId = sessionId;
    const subtitle = text(raw.subtitle, 200, 'subtitle');
    if (subtitle) view.subtitle = subtitle;
    const q = question(raw.question);
    if (q) view.question = q;
    const ac = epoch(raw.autoCollapseMs);
    if (ac !== undefined) view.autoCollapseMs = Math.min(ac, 24 * 3600_000);
    if (raw.checklist === true) view.checklist = true;
    if (raw.editable === true) view.editable = true;
    if (raw.pinnable === true) view.pinnable = true;
    if (raw.pinned === true) view.pinned = true;
    if (raw.refreshable === true) view.refreshable = true;
    if (TERMINAL.has(st)) view.endedAt = prev && TERMINAL.has(prev.view.status) && prev.view.endedAt ? prev.view.endedAt : Date.now();
    const rec: CardRecord = { view };
    const iconModuleId = text(raw.iconModuleId, 100, 'iconModuleId');
    if (iconModuleId) rec.iconModuleId = iconModuleId;
    rec.iconDataUrl = iconDataUrl(raw.iconDataUrl);
    this.resolveIcon(rec);
    this.cards.set(key, rec);
    this.schedulePush(key);
    return cardId;
  }

  /** vice.activity.update(id, patch): shallow merge. A card that no longer exists (closed by the
   *  user, never shown) is ignored. */
  update(moduleId: string, cardIdRaw: unknown, patch: unknown): void {
    const cardId = id(cardIdRaw, 'id');
    if (patch !== undefined && !isObj(patch)) fail('vice.activity.update(id, patch): patch must be an object.');
    const rec = this.cards.get(`${moduleId}:${cardId}`);
    if (!rec || !patch) return;
    const p = patch as Record<string, unknown>;
    const has = (k: string) => Object.prototype.hasOwnProperty.call(p, k);
    // Validate everything first so a bad field leaves the card untouched.
    const next: ActivityCardView = { ...rec.view };
    let iconModuleId = rec.iconModuleId;
    let iconUrl = rec.iconDataUrl;
    if (has('title')) next.title = text(p.title, 120, 'title', true);
    if (has('status')) next.status = status(p.status, CARD_STATUSES, 'status');
    if (has('subtitle')) {
      const v = text(p.subtitle, 200, 'subtitle');
      if (v) next.subtitle = v;
      else delete next.subtitle;
    }
    if (has('sessionId')) {
      const v = text(p.sessionId, 200, 'sessionId');
      if (v) next.sessionId = v;
      else delete next.sessionId;
    }
    if (has('items')) {
      const it = items(p.items);
      next.items = it.items;
      next.droppedItems = it.dropped;
    }
    if (has('question')) {
      const q = question(p.question);
      if (q) next.question = q;
      else delete next.question;
    }
    if (has('actions')) next.actions = actions(p.actions);
    if (has('autoCollapseMs')) {
      const ac = epoch(p.autoCollapseMs);
      if (ac !== undefined) next.autoCollapseMs = Math.min(ac, 24 * 3600_000);
      else delete next.autoCollapseMs;
    }
    if (has('checklist')) {
      if (p.checklist === true) next.checklist = true;
      else delete next.checklist;
    }
    if (has('editable')) {
      if (p.editable === true) next.editable = true;
      else delete next.editable;
    }
    for (const k of ['pinnable', 'pinned', 'refreshable'] as const) {
      if (!has(k)) continue;
      if (p[k] === true) next[k] = true;
      else delete next[k];
    }
    if (has('iconModuleId')) iconModuleId = text(p.iconModuleId, 100, 'iconModuleId') || undefined;
    if (has('iconDataUrl')) iconUrl = iconDataUrl(p.iconDataUrl);

    if (TERMINAL.has(next.status)) {
      if (!TERMINAL.has(rec.view.status) || !next.endedAt) next.endedAt = Date.now();
    } else {
      delete next.endedAt;
    }
    next.rev = this.rev++;
    const iconChanged = iconModuleId !== rec.iconModuleId || iconUrl !== rec.iconDataUrl;
    rec.view = next;
    rec.iconModuleId = iconModuleId;
    rec.iconDataUrl = iconUrl;
    if (iconChanged) this.resolveIcon(rec);
    this.schedulePush(next.key);
  }

  close(moduleId: string, cardIdRaw: unknown): void {
    const cardId = id(cardIdRaw, 'id');
    this.remove([`${moduleId}:${cardId}`]);
  }

  /** The module's backend stopped / crashed / was disabled or uninstalled. */
  clearModule(moduleId: string): void {
    const keys: string[] = [];
    for (const [key, r] of this.cards) if (r.view.moduleId === moduleId) keys.push(key);
    this.remove(keys);
  }

  /** The renderer reported a click / answer / close on card `cardKey`. */
  action(cardKeyRaw: unknown, payloadRaw: unknown): void {
    if (typeof cardKeyRaw !== 'string') return;
    const rec = this.cards.get(cardKeyRaw);
    if (!rec) return;
    const payload = (isObj(payloadRaw) ? payloadRaw : {}) as ActivityActionPayload;
    const { view } = rec;
    if (payload.dismiss === true) {
      this.remove([view.key]);
      this.deps.deliver(view.moduleId, { cardId: view.id, actionId: ACTIVITY_DISMISS_ACTION });
      return;
    }
    if (typeof payload.questionId === 'string') {
      const q = view.question;
      if (!q || q.id !== payload.questionId || typeof payload.answer !== 'string') return;
      const answer = payload.answer.slice(0, ANSWER_MAX);
      if (!q.allowText && !q.options.includes(answer)) return;
      if (q.allowText && !q.options.includes(answer) && !answer.trim()) return;
      // Answered: the question leaves the card (the module may ask again with a new one).
      const next = { ...view, rev: this.rev++ };
      delete next.question;
      rec.view = next;
      this.schedulePush(view.key);
      this.deps.deliver(view.moduleId, { cardId: view.id, questionId: q.id, answer });
      return;
    }
    if (typeof payload.pin === 'boolean') {
      if (!view.pinnable) return;
      // Optimistic, like answers: the card shows the new state; the module confirms or changes it
      const next = { ...view, rev: this.rev++ };
      if (payload.pin) next.pinned = true;
      else delete next.pinned;
      rec.view = next;
      this.schedulePush(view.key);
      this.deps.deliver(view.moduleId, { cardId: view.id, actionId: payload.pin ? ACTIVITY_PIN_ACTION : ACTIVITY_UNPIN_ACTION });
      return;
    }
    if (payload.refresh === true) {
      if (view.refreshable) this.deps.deliver(view.moduleId, { cardId: view.id, actionId: ACTIVITY_REFRESH_ACTION });
      return;
    }
    if (isObj(payload.item)) {
      const item = editItem(view, payload.item);
      if (item) this.deps.deliver(view.moduleId, { cardId: view.id, item });
      return;
    }
    if (typeof payload.actionId === 'string' && view.actions.some((a) => a.id === payload.actionId)) {
      this.deps.deliver(view.moduleId, { cardId: view.id, actionId: payload.actionId });
    }
  }

  /** Modules list changed (installed / icon updated): refresh icons taken from other modules. */
  refreshIcons(): void {
    for (const rec of this.cards.values()) {
      if (!rec.iconModuleId || rec.iconDataUrl) continue;
      const before = rec.view.iconUrl;
      this.resolveIcon(rec);
      if (rec.view.iconUrl !== before) {
        rec.view = { ...rec.view, rev: this.rev++ };
        this.schedulePush(rec.view.key);
      }
    }
  }

  dispose(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  private resolveIcon(rec: CardRecord): void {
    let url = rec.iconDataUrl;
    if (!url && rec.iconModuleId) {
      try {
        url = this.deps.moduleIcon(rec.iconModuleId);
      } catch {
        url = undefined;
      }
    }
    const view = { ...rec.view };
    if (url) view.iconUrl = url;
    else delete view.iconUrl;
    rec.view = view;
  }

  private remove(keys: string[]): void {
    const gone: string[] = [];
    for (const key of keys) {
      const t = this.timers.get(key);
      if (t) clearTimeout(t);
      this.timers.delete(key);
      this.lastPush.delete(key);
      if (this.cards.delete(key)) gone.push(key);
    }
    if (gone.length) this.deps.push({ type: 'remove', keys: gone });
  }

  private schedulePush(key: string): void {
    if (this.timers.has(key)) return; // already scheduled: it sends the latest state
    const wait = PUSH_INTERVAL_MS - (Date.now() - (this.lastPush.get(key) ?? 0));
    if (wait <= 0) {
      this.flush(key);
      return;
    }
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        this.flush(key);
      }, wait)
    );
  }

  private flush(key: string): void {
    const rec = this.cards.get(key);
    if (!rec) return;
    this.lastPush.set(key, Date.now());
    this.deps.push({ type: 'upsert', card: rec.view });
  }
}
