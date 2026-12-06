// Shared chat-title helpers (sidebar history list + start page "Recent chats").

function baseName(p: string): string {
  if (!p) return '';
  const parts = p.replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

function normalizePath(p: string): string {
  return p.trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

/** True when a chat title is really just a filesystem path (or the chat's own cwd). */
export function isPathLikeTitle(title: string, cwd: string): boolean {
  const t = title.trim().replace(/^["']|["']$/g, '');
  if (!t) return true;
  if (/^[a-zA-Z]:[\\/]/.test(t)) return true; // C:\... or C:/...
  if (/^\\\\[^\\]/.test(t)) return true; // \\server\share
  if (/^~[\\/]/.test(t)) return true;
  if (/^\/[^\s]*\/[^\s]*$/.test(t)) return true; // /unix/style/path without spaces
  if (cwd) {
    const nt = normalizePath(t);
    const nc = normalizePath(cwd);
    if (nt === nc) return true;
    if (nt.length > 3 && nc.endsWith(`\\${nt}`) && /[\\/]/.test(t)) return true;
  }
  return false;
}

/** Fallback titles the scanner invents when a session has no prompt ("Claude Session 1a2b3c4d"). */
export function isGenericTitle(title: string): boolean {
  return /^(claude session|codex|agy) [0-9a-f]{6,}$/i.test(title.trim());
}

function cleanLine(text: string): string {
  const line =
    text
      .split(/\r?\n/)
      .map((l) => l.trim())
      // skip decoration-only lines (──────, ====, ***) — need at least one letter or digit
      .find((l) => /[\p{L}\p{N}]/u.test(l)) || '';
  const collapsed = line.replace(/\s+/g, ' ');
  return collapsed.length > 140 ? `${collapsed.slice(0, 140)}…` : collapsed;
}

/** Human title for a chat. Alias always wins; raw-path titles fall back to the prompt or folder name. */
export function resolveChatTitle(
  title: string,
  cwd: string,
  alias: string,
  preview?: string
): { text: string; derived: boolean } {
  if (alias) return { text: alias, derived: false };
  const pathLike = isPathLikeTitle(title, cwd);
  if (!pathLike && !isGenericTitle(title)) return { text: title, derived: false };
  if (preview) {
    const p = cleanLine(preview);
    if (p && !isPathLikeTitle(p, cwd)) return { text: p, derived: true };
  }
  if (pathLike) {
    const folder = baseName(cwd) || baseName(title.trim());
    if (folder) return { text: folder, derived: true };
  }
  return { text: title, derived: false };
}

const TOOL_TITLE_PREFIX: Record<string, string> = { claude: 'Claude', agy: 'AGY', codex: 'Codex', shell: 'Shell' };

/**
 * A terminal tab's title without the "Claude · " / "Codex · " / "AGY · " / "Shell · " prefix that
 * older Vice versions put in front of every default title: the tab's tool icon already says it.
 * Only the session's own tool name is stripped, so a title the user typed stays as it is.
 */
export function sessionDisplayTitle(session: { tool: string; title: string }): string {
  const title = session.title || '';
  const prefix = TOOL_TITLE_PREFIX[session.tool];
  if (!prefix) return title;
  const head = `${prefix} · `;
  return title.startsWith(head) && title.length > head.length ? title.slice(head.length) : title;
}

interface SessionChatRef {
  tool: string;
  title: string;
  cwd: string;
  resumeId?: string;
  chatId?: string;
}

/** History key (`tool:id`) of the chat a terminal is on, when Vice knows it. */
export function sessionChatKey(session: SessionChatRef): string | null {
  if (session.tool === 'claude') {
    const id = session.chatId || session.resumeId;
    return id ? `claude:${id}` : null;
  }
  if ((session.tool === 'codex' || session.tool === 'agy') && session.resumeId) return `${session.tool}:${session.resumeId}`;
  return null;
}

/** Chat titles by history key, as the sidebar shows them (aliases first). */
export function buildChatTitleMap(
  items: Array<{ id: string; tool: string; title: string; cwd: string; preview?: string }>,
  aliases: Record<string, string> | undefined
): Map<string, string> {
  const map = new Map<string, string>();
  for (const h of items) {
    const key = `${h.tool}:${h.id}`;
    const text = resolveChatTitle(h.title || '', h.cwd || '', aliases?.[key] || '', h.preview).text;
    if (text) map.set(key, text);
  }
  return map;
}

/**
 * A terminal tab's title: the title of the chat it is on (as in the sidebar) while the tab still
 * has its default name (the folder), else the tab's own title (one the user typed wins).
 */
export function sessionTabTitle(session: SessionChatRef, chatTitles: Map<string, string> | undefined): string {
  const own = sessionDisplayTitle(session);
  const key = chatTitles && chatTitles.size > 0 ? sessionChatKey(session) : null;
  const chat = key ? chatTitles!.get(key) : undefined;
  if (!chat) return own;
  const isDefault = !own.trim() || own === baseName(session.cwd) || isPathLikeTitle(own, session.cwd);
  return isDefault ? chat : own;
}
