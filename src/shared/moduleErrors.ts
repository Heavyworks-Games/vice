import type { ModuleOpErrorCode } from './types';

/**
 * Coded errors of module operations (HAS_DEPENDENTS, NEEDS_PLAN, ...). Electron IPC (and the
 * contextBridge) only keep an Error's message, so main appends a machine-readable tag:
 *   "<human message>\n[[vice-code:HAS_DEPENDENTS:{"dependents":[...]}]]"
 * The renderer strips it for display (moduleErrorText) and parses it with parseModuleOpError().
 */

const TAG_RE = /\s*\[\[vice-code:([A-Z_]{2,40}):(\{[\s\S]*\})?\]\]\s*$/;

export function encodeModuleOpError(message: string, code: ModuleOpErrorCode, data?: unknown): string {
  let json = '';
  try {
    json = data === undefined ? '' : JSON.stringify(data);
  } catch {
    json = '';
  }
  return `${message}\n[[vice-code:${code}:${json}]]`;
}

export interface ParsedModuleOpError<T = Record<string, unknown>> {
  code: ModuleOpErrorCode | null;
  data: T | null;
  /** The message without the tag and without Electron's "Error invoking remote method" prefix. */
  message: string;
}

export function parseModuleOpError<T = Record<string, unknown>>(err: unknown): ParsedModuleOpError<T> {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const m = TAG_RE.exec(raw);
  let data: T | null = null;
  if (m?.[2]) {
    try {
      data = JSON.parse(m[2]) as T;
    } catch {
      data = null;
    }
  }
  const message = raw
    .replace(TAG_RE, '')
    .replace(/^Error invoking remote method '[^']+':\s*/, '')
    .replace(/^Error:\s*/, '')
    .trim();
  return { code: (m?.[1] as ModuleOpErrorCode | undefined) ?? null, data, message };
}

/** Strip the code tag from a message (display text). */
export function stripModuleOpErrorTag(message: string): string {
  return message.replace(TAG_RE, '');
}
