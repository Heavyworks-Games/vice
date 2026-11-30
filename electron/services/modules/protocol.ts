import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { session, type Session } from 'electron';
import { resolveInsideModule } from './manifest';

export const MODULE_SCHEME = 'vice-module';

export function modulePartition(id: string): string {
  return `persist:vicemod-${id}`;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.wasm': 'application/wasm',
  '.xml': 'application/xml',
};

export function mimeFor(file: string): string {
  return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

/** CSP for module HTML. Modules often talk to web APIs or a local server, so network stays open. */
export const MODULE_CSP = [
  `default-src 'self' ${MODULE_SCHEME}:`,
  `script-src 'self' 'unsafe-inline' ${MODULE_SCHEME}:`,
  `style-src 'self' 'unsafe-inline' ${MODULE_SCHEME}: https://fonts.googleapis.com`,
  `img-src 'self' data: blob: ${MODULE_SCHEME}: https:`,
  `font-src 'self' data: ${MODULE_SCHEME}: https://fonts.gstatic.com`,
  `media-src 'self' data: blob: ${MODULE_SCHEME}: https:`,
  `connect-src 'self' ${MODULE_SCHEME}: https: wss: http://localhost:* ws://localhost:* http://127.0.0.1:* ws://127.0.0.1:*`,
  `frame-src 'self' ${MODULE_SCHEME}: https:`,
  `worker-src 'self' blob: ${MODULE_SCHEME}:`,
  "object-src 'none'",
  "base-uri 'self'",
].join('; ');

export interface ModuleSessionHooks {
  /** Folder to serve for `id`, or null when the module is not installed / disabled / has no UI. */
  getServeDir: (id: string) => string | null;
  /** Permission check for the module's session (e.g. notifications). */
  allowPermission: (id: string, permission: string) => boolean;
}

const configured = new Map<string, Session>();
const sessionToId = new WeakMap<Session, string>();

export function moduleIdForSession(ses: Session | null | undefined): string | null {
  if (!ses) return null;
  return sessionToId.get(ses) ?? null;
}

function notFound(status = 404, text = 'Not found'): Response {
  return new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}

/**
 * Configure (once) the isolated session `persist:vicemod-<id>`: a vice-module:// handler that
 * only serves files from that module's folder, and deny-by-default permissions.
 */
export function ensureModuleSession(id: string, hooks: ModuleSessionHooks): Session {
  const existing = configured.get(id);
  if (existing) return existing;
  const ses = session.fromPartition(modulePartition(id));
  sessionToId.set(ses, id);
  configured.set(id, ses);

  ses.protocol.handle(MODULE_SCHEME, async (request) => {
    try {
      if (request.method !== 'GET' && request.method !== 'HEAD') return notFound(405, 'Method not allowed');
      const u = new URL(request.url);
      if (u.host !== id) return notFound(403, 'Forbidden');
      const dir = hooks.getServeDir(id);
      if (!dir) return notFound(404, 'Module not available');
      let rel: string;
      try {
        rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
      } catch {
        return notFound(400, 'Bad path');
      }
      if (!rel || rel.endsWith('/')) rel += 'index.html';
      const file = resolveInsideModule(dir, rel);
      if (!file) return notFound(403, 'Forbidden');
      let st: fs.Stats;
      try {
        st = await fs.promises.stat(file);
      } catch {
        return notFound();
      }
      if (!st.isFile()) return notFound();
      const type = mimeFor(file);
      const headers: Record<string, string> = {
        'Content-Type': type,
        'Content-Length': String(st.size),
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      };
      if (type.startsWith('text/html')) headers['Content-Security-Policy'] = MODULE_CSP;
      if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
      const body = Readable.toWeb(fs.createReadStream(file)) as unknown as ReadableStream;
      return new Response(body, { status: 200, headers });
    } catch {
      return notFound(500, 'Internal error');
    }
  });

  const allow = (permission: string): boolean => {
    if (permission === 'clipboard-sanitized-write') return true;
    if (permission === 'notifications') return hooks.allowPermission(id, 'notifications');
    return false;
  };
  ses.setPermissionRequestHandler((_wc, permission, callback) => callback(allow(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => allow(permission));
  ses.setDevicePermissionHandler(() => false);
  try {
    ses.setDisplayMediaRequestHandler((_req, callback) => callback({}));
  } catch {
    /* older API surface */
  }
  return ses;
}

export function forgetModuleSession(id: string): void {
  // Handlers stay registered on the Session object (Electron has no "dispose"); getServeDir()
  // returns null for removed modules, so nothing is served anymore.
  const ses = configured.get(id);
  if (!ses) return;
  ses.clearStorageData().catch(() => {});
  ses.clearCache().catch(() => {});
}
