import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { app } from 'electron';
import { WebSocket, WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import { createDefaultRemoteSettings, type SettingsStore } from './settingsStore';
import type { PtyManager } from './ptyManager';
import type { ModuleManager, RemoteViewerMessage } from './modules/moduleManager';
import { MOBILE_MODULE_CSP, MOBILE_SHIM_FILE, injectMobileShim, mobileShimSource } from './modules/mobileShim';
import { buildSessionFeed } from './sessionFeed';
import { scanAllHistory, searchHistoryFullText } from './historyScanner';
import {
  getGitDiffSummary,
  getGitFileDiff,
  getGitStatus,
  gitListWorktrees,
} from './gitService';
import { getDailyUsageSummary, getSessionContextUsage } from './usageStats';
import { listProjectDir, searchProjectFiles } from './fileExplorer';
import { isSecretPath, pathPolicy, resolveClaudeScratchImage } from './pathPolicy';
import { systemExe } from './fsUtil';
import { findProgram } from './platform';
import {
  disableServe,
  enableServe,
  findTailscaleBinary,
  getServePortState,
  probeTailscale,
  tailscaleServeUrl,
} from './tailscale';
import {
  classifyFileKind,
  getFileExtension,
  parsePathAndLine,
} from '../../src/shared/filePreview';
import {
  isMaskedSecret,
  maskSecret,
  type AppSettings,
  type CreateSessionRequest,
  type FileInspectResult,
  type RemoteModuleInfo,
  type RemoteAccessSettings,
  type RemoteAccessStatus,
  type RemoteDeviceSession,
  type RemoteTunnelState,
  type TailscaleInfo,
} from '../../src/shared/types';

interface ClientSocketMeta {
  id: string;
  ws: WebSocket;
  userAgent: string;
  ip: string;
  connectedAt: number;
  lastSeenAt: number;
  alive: boolean;
  /** sha256 of the device session cookie this socket authenticated with ('' = loopback master token). */
  sessionHash: string;
  tailnetUser?: string;
  /** Module tabs this socket has open: viewer id -> module id. */
  moduleViews: Map<number, string>;
  /** Sessions whose terminal output this socket wants (pty:subscribe); null = all of them (the
   *  desktop layout and older phone pages never subscribe). */
  ptySubs: Set<string> | null;
}

/** The part of Vice's module manager the phone uses (modules with "mobile" in their manifest). */
type RemoteModuleHost = Pick<
  ModuleManager,
  | 'listMobile'
  | 'mobileFile'
  | 'mobileIcon'
  | 'attachRemoteViewer'
  | 'remoteViewerLoaded'
  | 'detachRemoteViewer'
  | 'remoteInvoke'
  | 'remoteSend'
  | 'currentTheme'
  | 'onModulesChanged'
>;

/** A module's own view token stays usable this long after its last request. */
const MODULE_TOKEN_IDLE_MS = 24 * 60 * 60 * 1000;
const MAX_MODULE_VIEWS_PER_SOCKET = 8;

/** Read-only devices may call only what the module lists in mobile.readOnly. */
export function readOnlyAllows(list: string[], channel: string, args: unknown[]): boolean {
  if (list.includes(channel)) return true;
  return typeof args[0] === 'string' && list.includes(`${channel}:${args[0]}`);
}

/** Local network interface offered to the LAN bind picker. */
export interface RemoteLanInterface {
  name: string;
  address: string;
  tailscale: boolean;
}

/**
 * Extra status fields not (yet) declared in the shared RemoteAccessStatus type.
 * They travel over IPC structurally; RemoteAccessModal reads them defensively.
 */
export type RemoteAccessStatusExt = RemoteAccessStatus & {
  lanInterfaces?: RemoteLanInterface[];
  lanBindAddress?: string;
};

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.pdf': 'application/pdf',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

/**
 * /api/media must never serve active content in the bridge origin: markup types are
 * downgraded to text/plain, everything else gets `CSP: sandbox` + nosniff.
 */
const MEDIA_TEXT_EXTS = new Set(['.html', '.htm', '.xhtml', '.xml', '.xht', '.shtml', '.mht', '.mhtml']);

const MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024;
const MAX_WS_PAYLOAD = 1 * 1024 * 1024;
const MAX_WS_BUFFERED = 4 * 1024 * 1024;
const MAX_FAILED_ATTEMPT_ENTRIES = 1000;
const DEVICE_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_DEVICE_SESSIONS = 50;
const DEVICE_TOUCH_PERSIST_MS = 60 * 1000;
const PAIRING_CODE_TTL_MS = 5 * 60 * 1000;
/** Unambiguous alphabet (no 0/O/1/I/L) so the code can also be typed into the login form. */
const PAIRING_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const PAIRING_CODE_LEN = 12;

/** Tunnel supervisor: retry delays after cloudflared dies / Tailscale drops while live. */
const TUNNEL_RETRY_DELAYS_MS = [2000, 5000, 10000, 20000, 30000, 60000];
/** A tunnel that stayed up this long resets the retry backoff. */
const TUNNEL_STABLE_MS = 2 * 60 * 1000;
/** Tailscale mode: how often the serve mapping / client state is re-checked while live. */
const TAILSCALE_HEALTH_MS = 30 * 1000;
/** Cached Tailscale probe is refreshed in the background when older than this. */
const TAILSCALE_PROBE_TTL_MS = 15 * 1000;
/** Device cookies are re-issued (sliding expiry) at most this often per request path. */
const COOKIE_REFRESH_MIN_AGE_MS = 24 * 60 * 60 * 1000;

// cloudflared is pinned to a specific release and verified (size, SHA-256, on Windows its signer)
// before it is ever placed where findCloudflaredBinary() will pick it up.
const CLOUDFLARED_VERSION = '2026.11.0';
/** Release file per `process.platform-process.arch` and its SHA-256 (macOS: a .tgz with the program). */
const CLOUDFLARED_FILES: Record<string, { file: string; sha256: string }> = {
  'win32-x64': {
    file: 'cloudflared-windows-amd64.exe',
    sha256: 'd5c1d82031da6253dcdcff64c944cd0fe063016edeb2e4fd088075fc9bd52d0a',
  },
  'linux-x64': {
    file: 'cloudflared-linux-amd64',
    sha256: '51f7c68b57ed7269164075d7e789efce5b59355982f06392deeb037d982a51fd',
  },
  'linux-arm64': {
    file: 'cloudflared-linux-arm64',
    sha256: 'abe54a006acf9faf2d19ee9d953cb0d0804e92f59c5382a162e57b84d086f56f',
  },
  'darwin-x64': {
    file: 'cloudflared-darwin-amd64.tgz',
    sha256: '8a59d51120cebbe902f0a8d6e1b7a7fd4f9a5bb4dcb3e0f05872483e75e7db6b',
  },
  'darwin-arm64': {
    file: 'cloudflared-darwin-arm64.tgz',
    sha256: '8c2f90277ef06a6080bb40b964d33f09f1188102f8798f2e344174b6cf41accf',
  },
};
const CLOUDFLARED_MAX_BYTES = 100 * 1024 * 1024;

function parseCookies(cookieHeader?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function generatePairingCode(): string {
  const bytes = crypto.randomBytes(PAIRING_CODE_LEN);
  let out = '';
  for (let i = 0; i < PAIRING_CODE_LEN; i += 1) {
    out += PAIRING_ALPHABET[bytes[i] % PAIRING_ALPHABET.length];
  }
  return out;
}

function normalizePairingInput(raw: string): string {
  return raw.trim().toUpperCase().replace(/[\s-]+/g, '');
}

/** Headers a local reverse proxy (cloudflared, tailscale serve) adds; a direct request has none. */
const PROXY_MARKER_HEADERS = [
  'cf-connecting-ip',
  'cf-ray',
  'cdn-loop',
  'cf-warp-tag-id',
  'x-forwarded-for',
  'x-forwarded-proto',
  'x-forwarded-host',
  'forwarded',
  'tailscale-user-login',
  'tailscale-user-name',
  'tailscale-headers-info',
];

function isLoopbackAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function isTailscaleIp(ip: string): boolean {
  // Tailscale CGNAT range 100.64.0.0/10 (100.64.x.x - 100.127.x.x)
  const m = ip.match(/^100\.(\d{1,3})\./);
  if (!m) return false;
  const second = Number(m[1]);
  return second >= 64 && second <= 127;
}

function isPrivateLanIp(ip: string): boolean {
  return (
    ip.startsWith('192.168.') || ip.startsWith('10.') || /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
  );
}

function listLanInterfaces(): RemoteLanInterface[] {
  const nets = os.networkInterfaces();
  const out: RemoteLanInterface[] = [];
  for (const [name, list] of Object.entries(nets)) {
    if (!list) continue;
    for (const addr of list) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      const tailscale = isTailscaleIp(addr.address) || /tailscale/i.test(name);
      if (!tailscale && !isPrivateLanIp(addr.address)) continue;
      out.push({ name, address: addr.address, tailscale });
    }
  }
  // Tailscale first (encrypted WireGuard overlay), then plain private LAN
  out.sort((a, b) => Number(b.tailscale) - Number(a.tailscale));
  return out;
}

/**
 * LAN mode bind address: the configured interface IP if it is a real local interface,
 * otherwise auto-detect (Tailscale 100.64.0.0/10 preferred, then private LAN). Never 0.0.0.0.
 */
function resolveLanBindIp(preferred?: string): string | undefined {
  const ifaces = listLanInterfaces();
  const want = (preferred || '').trim();
  if (want) {
    return ifaces.find((i) => i.address === want)?.address;
  }
  return ifaces[0]?.address;
}

/** Pipe a file to the response; a stream error (EBUSY, EACCES, vanished file) just drops the response. */
function pipeFile(res: http.ServerResponse, filePath: string, opts?: { start: number; end: number }): void {
  const stream = fs.createReadStream(filePath, opts);
  stream.on('error', () => {
    try {
      res.destroy();
    } catch {
      // ignore
    }
  });
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

function shortUserAgent(ua: string): string {
  if (!ua) return 'Unknown Device';
  const osLabel = /Android/i.test(ua)
    ? 'Android'
    : /iPhone|iPad|iOS/i.test(ua)
      ? 'iOS'
      : /Windows/i.test(ua)
        ? 'Windows'
        : /Mac OS/i.test(ua)
          ? 'macOS'
          : /Linux/i.test(ua)
            ? 'Linux'
            : 'Browser';
  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /Chrome\//i.test(ua)
      ? 'Chrome'
      : /Safari\//i.test(ua) && !/Chrome\//i.test(ua)
        ? 'Safari'
        : /Firefox\//i.test(ua)
          ? 'Firefox'
          : 'Web';
  return `${osLabel} · ${browser}`;
}

function getManagedCloudflaredPath(): string {
  if (process.platform !== 'win32') return path.join(app.getPath('userData'), 'bin', 'cloudflared');
  const base = process.env.LOCALAPPDATA || app.getPath('userData');
  return path.join(base, 'Vice', 'bin', 'cloudflared.exe');
}

function findCloudflaredBinary(): string | undefined {
  const managed = getManagedCloudflaredPath();
  if (fs.existsSync(managed)) return managed;

  if (process.platform === 'win32') {
    const commonPaths = [
      'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
      'C:\\Program Files\\cloudflared\\cloudflared.exe',
    ];
    for (const p of commonPaths) {
      if (fs.existsSync(p)) return p;
    }
    try {
      const out = execFileSync(systemExe('where.exe'), ['cloudflared'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 2500,
      });
      const first = out
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l && fs.existsSync(l));
      if (first) return first;
    } catch {
      // not in PATH
    }
  } else {
    return findProgram('cloudflared');
  }
  return undefined;
}

function renderLoginHtml(errorMsg = ''): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
  <meta name="theme-color" content="#0d0e11" />
  <link rel="manifest" href="/manifest.json" />
  <link rel="icon" href="/icon.png" />
  <title>Vice Remote — Pair Device</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100dvh;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #0d0e11;
      color: #e6e9f0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      padding: 20px;
    }
    .card {
      width: 100%;
      max-width: 380px;
      background: #14161c;
      border: 1px solid #262934;
      border-radius: 14px;
      padding: 26px 22px;
      box-shadow: 0 20px 60px rgba(0, 0, 0, 0.55);
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-bottom: 14px;
    }
    h1 { font-size: 18px; margin: 0; font-weight: 700; }
    p { font-size: 13px; color: #949ba8; line-height: 1.5; margin: 0 0 18px 0; }
    label { display: block; font-size: 12px; color: #b7becb; margin-bottom: 6px; font-weight: 600; }
    input {
      width: 100%;
      padding: 11px 12px;
      border-radius: 9px;
      border: 1px solid #2e3240;
      background: #0d0e11;
      color: #e6e9f0;
      font-family: Consolas, monospace;
      font-size: 13px;
      outline: none;
    }
    input:focus { border-color: #548af7; }
    button {
      margin-top: 12px;
      width: 100%;
      padding: 11px 14px;
      border-radius: 9px;
      border: none;
      background: #548af7;
      color: #0d0e11;
      font-weight: 700;
      font-size: 14px;
      cursor: pointer;
    }
    button:disabled { opacity: 0.6; }
    .err {
      margin-top: 10px;
      padding: 9px 11px;
      border-radius: 8px;
      background: rgba(226, 102, 102, 0.14);
      border: 1px solid rgba(226, 102, 102, 0.35);
      color: #f3a2a2;
      font-size: 12.5px;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="brand">
      <img src="/icon.png" alt="Vice" width="28" height="28" style="border-radius:7px;" />
      <h1>Vice Remote Access</h1>
    </div>
    <p>Scan the QR code in Vice on your PC, or type the one-time Pairing Code shown under the QR (valid for 5 minutes) to connect to your live terminals.</p>
    <form id="pairForm">
      <label for="token">Pairing Code</label>
      <input id="token" name="token" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="e.g. ABCD-EFGH-JKMN" required />
      <button id="submitBtn" type="submit">Connect to PC</button>
      <div id="err" class="err" style="display:${errorMsg ? 'block' : 'none'}">${errorMsg}</div>
    </form>
  </div>
  <script>
    const form = document.getElementById('pairForm');
    const errEl = document.getElementById('err');
    const btn = document.getElementById('submitBtn');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errEl.style.display = 'none';
      btn.disabled = true;
      btn.textContent = 'Connecting...';
      try {
        const token = document.getElementById('token').value.trim();
        const res = await fetch('/api/pair', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
        });
        const data = await res.json();
        if (res.ok && data.ok) {
          location.replace('/');
        } else {
          errEl.textContent = data.error || 'Invalid or expired pairing code.';
          errEl.style.display = 'block';
        }
      } catch (err) {
        errEl.textContent = 'Connection error. Please try again.';
        errEl.style.display = 'block';
      } finally {
        btn.disabled = false;
        btn.textContent = 'Connect to PC';
      }
    });
  </script>
</body>
</html>`;
}

export class RemoteBridge extends EventEmitter {
  private settingsStore: SettingsStore;
  private ptyManager: PtyManager;

  private server: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private tunnelProc: ChildProcess | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private flushTimer: NodeJS.Timeout | null = null;

  private clients = new Map<string, ClientSocketMeta>();
  /** Ids of phone prompts already typed into a session (newest 500), see 'pty:prompt'. */
  private seenPromptIds = new Set<string>();
  private ptyBatch = new Map<string, { data: string; seq: number }>();
  private failedAttempts = new Map<string, { count: number; resetAt: number }>();

  /** One-time pairing code embedded in the QR / typed into the login form (memory only). */
  private pairing: { code: string; expiresAt: number } | null = null;
  private pairingTimer: NodeJS.Timeout | null = null;
  /** Throttled lastSeenAt updates for device sessions (hash -> last activity). */
  private pendingTouches = new Map<string, { at: number; ip: string }>();
  private lastTouchPersistAt = 0;
  /** Interface IP the LAN-mode server is bound to while running. */
  private boundHost: string | undefined;

  /** Last time each device's cookie was re-issued (sliding expiry), memory only. */
  private cookieRefreshedAt = new Map<string, number>();

  // Tunnel supervisor (cloudflared restarts / Tailscale health) -------------------------
  /** Bumped on every start/stop so callbacks of an older run can tell they are stale. */
  private runId = 0;
  private tunnelState: RemoteTunnelState = 'down';
  private tunnelRestarts = 0;
  private tunnelRetryIdx = 0;
  private tunnelUpSince = 0;
  private tunnelRetryTimer: NodeJS.Timeout | null = null;
  private nextRetryAt: number | undefined;
  private reconnecting = false;
  /** Aborted on stop: cancels a pending start / reconnect (e.g. one waiting for Tailscale approval). */
  private runAbort: AbortController | null = null;
  private startPromise: Promise<RemoteAccessStatus> | null = null;

  // Tailscale ------------------------------------------------------------------------
  private tsInfo: TailscaleInfo | undefined;
  private tsProbe: Promise<TailscaleInfo> | null = null;
  private tsHealthTimer: NodeJS.Timeout | null = null;
  /** The serve mapping Vice installed (removed again on stop). */
  private tsServe: { bin: string; httpsPort: number } | null = null;
  private tsActionUrl: string | undefined;

  private running = false;
  private starting = false;
  private publicUrl: string | undefined;
  private qrDataUrl: string | undefined;
  private lastError: string | undefined;
  private logs: string[] = [];

  /** Vice Modules the phone can open; null until the module manager is up. */
  private moduleHost: RemoteModuleHost | null = null;
  /** /m/<token>/... view tokens: one per paired device and module (memory only). */
  private moduleTokens = new Map<string, { moduleId: string; sessionHash: string; lastUsedAt: number }>();

  constructor(settingsStore: SettingsStore, ptyManager: PtyManager) {
    super();
    this.settingsStore = settingsStore;
    this.ptyManager = ptyManager;

    this.ptyManager.on('data', (payload: { sessionId: string; data: string; seq: number }) => {
      if (!this.running || this.clients.size === 0) return;
      const existing = this.ptyBatch.get(payload.sessionId);
      if (existing) {
        existing.data += payload.data;
        existing.seq = payload.seq;
      } else {
        this.ptyBatch.set(payload.sessionId, { data: payload.data, seq: payload.seq });
      }
      if (!this.flushTimer) {
        this.flushTimer = setTimeout(() => {
          this.flushTimer = null;
          this.flushPtyBatch();
        }, 24);
      }
    });

    this.ptyManager.on('status', (session) => {
      this.broadcastJson({ type: 'pty:status', session });
    });

    this.ptyManager.on('exit', (payload) => {
      this.broadcastJson({ type: 'pty:exit', payload });
    });

    // A tab closed on the PC (or from another device): drop it from the phones' lists.
    this.ptyManager.on('removed', (payload) => {
      this.broadcastJson({ type: 'pty:removed', payload });
    });

    this.ptyManager.on('notification', (payload) => {
      this.broadcastJson({ type: 'pty:notification', payload });
    });
  }

  private getRemoteSettings(): RemoteAccessSettings {
    const s = this.settingsStore.get();
    if (s.remoteAccess && s.remoteAccess.authToken && s.remoteAccess.authToken.length >= 24) {
      return s.remoteAccess;
    }
    const defaults = createDefaultRemoteSettings();
    this.settingsStore.update({ remoteAccess: defaults });
    return defaults;
  }

  private pushLog(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    const stamp = new Date().toLocaleTimeString();
    this.logs.push(`[${stamp}] ${trimmed}`);
    if (this.logs.length > 40) this.logs.shift();
  }

  private emitStatus(): void {
    this.getStatus()
      .then((st) => this.emit('status', st))
      .catch(() => {});
  }

  private getPairingUrl(baseUrl: string | undefined): string | undefined {
    if (!baseUrl || !this.pairing) return undefined;
    return `${baseUrl.replace(/\/+$/, '')}/?pair=${encodeURIComponent(this.pairing.code)}`;
  }

  private async refreshQr(): Promise<void> {
    const cfg = this.getRemoteSettings();
    const baseUrl = this.publicUrl || (cfg.mode === 'lan' ? this.getLanUrl() : undefined);
    if (this.running || this.starting) {
      if (!this.pairing || Date.now() >= this.pairing.expiresAt) this.rotatePairingCode();
    }
    const pairingUrl = this.getPairingUrl(baseUrl);
    if (!pairingUrl) {
      this.qrDataUrl = undefined;
      return;
    }
    try {
      this.qrDataUrl = await QRCode.toDataURL(pairingUrl, {
        width: 220,
        margin: 2,
        color: { dark: '#0d0e11', light: '#ffffff' },
      });
    } catch {
      this.qrDataUrl = undefined;
    }
  }

  // ---------------------------------------------------------------------------
  // One-time pairing codes (QR / login form). Memory only, ~5 min TTL, single use.
  // ---------------------------------------------------------------------------

  private rotatePairingCode(): void {
    this.pairing = { code: generatePairingCode(), expiresAt: Date.now() + PAIRING_CODE_TTL_MS };
    if (this.pairingTimer) clearTimeout(this.pairingTimer);
    // Auto-refresh the QR shortly after expiry so the modal always shows a usable code.
    this.pairingTimer = setTimeout(() => {
      this.pairingTimer = null;
      if (!this.running) return;
      this.rotatePairingCode();
      this.refreshQr()
        .catch(() => {})
        .finally(() => this.emitStatus());
    }, PAIRING_CODE_TTL_MS + 250);
  }

  private clearPairingCode(): void {
    this.pairing = null;
    if (this.pairingTimer) {
      clearTimeout(this.pairingTimer);
      this.pairingTimer = null;
    }
  }

  /** Burn the current code and show a fresh one (public so main.ts can wire a "New code" IPC). */
  async refreshPairingCode(): Promise<RemoteAccessStatus> {
    if (this.running) {
      this.rotatePairingCode();
      await this.refreshQr();
    }
    const st = await this.getStatus();
    this.emit('status', st);
    return st;
  }

  /** Validates and consumes (one-time) the current pairing code. */
  private consumePairingCode(input: string): boolean {
    const cur = this.pairing;
    if (!cur || Date.now() >= cur.expiresAt) return false;
    const normalized = normalizePairingInput(input);
    if (!normalized || !safeEqual(normalized, cur.code)) return false;
    this.rotatePairingCode();
    this.refreshQr()
      .catch(() => {})
      .finally(() => this.emitStatus());
    return true;
  }

  // ---------------------------------------------------------------------------
  // Per-device sessions. Cookie = random 256-bit id; settings only hold sha256(id).
  // ---------------------------------------------------------------------------

  private getDeviceSessions(): RemoteDeviceSession[] {
    const list = this.getRemoteSettings().deviceSessions;
    return Array.isArray(list) ? list.filter((s) => s && typeof s.id === 'string') : [];
  }

  private saveDeviceSessions(list: RemoteDeviceSession[]): void {
    const cur = this.getRemoteSettings();
    this.settingsStore.update({ remoteAccess: { ...cur, deviceSessions: list } });
  }

  /** Applies unsaved activity: lastSeenAt/ip, and the sliding 30-day expiry it earns. */
  private withPendingTouches(list: RemoteDeviceSession[]): RemoteDeviceSession[] {
    if (this.pendingTouches.size === 0) return list;
    return list.map((s) => {
      const t = this.pendingTouches.get(s.id);
      if (!t || t.at <= s.lastSeenAt) return s;
      // Only a session that is still valid can be extended; a lapsed one stays lapsed.
      const expiresAt = s.expiresAt > t.at ? Math.max(s.expiresAt, t.at + DEVICE_SESSION_TTL_MS) : s.expiresAt;
      return { ...s, lastSeenAt: t.at, ip: t.ip || s.ip, expiresAt };
    });
  }

  private flushDeviceTouches(): void {
    if (this.pendingTouches.size === 0) return;
    const now = Date.now();
    const list = this.withPendingTouches(this.getDeviceSessions()).filter((s) => s.expiresAt > now);
    this.pendingTouches.clear();
    this.lastTouchPersistAt = now;
    this.saveDeviceSessions(list);
  }

  private touchDeviceSession(hash: string, ip: string): void {
    const now = Date.now();
    this.pendingTouches.set(hash, { at: now, ip });
    // Settings are written at most about once a minute for lastSeenAt bookkeeping.
    if (now - this.lastTouchPersistAt >= DEVICE_TOUCH_PERSIST_MS) {
      this.flushDeviceTouches();
    }
  }

  /** Creates a new paired device session and returns the raw id for the cookie. */
  private createDeviceSession(req: http.IncomingMessage): { rawId: string; maxAgeSec: number } {
    const rawId = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    const tailnetUser = this.getTailnetUser(req);
    const entry: RemoteDeviceSession = {
      id: sha256Hex(rawId),
      userAgent: shortUserAgent(String(req.headers['user-agent'] || '')),
      ip: this.getClientIp(req),
      createdAt: now,
      lastSeenAt: now,
      expiresAt: now + DEVICE_SESSION_TTL_MS,
      ...(tailnetUser ? { tailnetUser } : {}),
    };
    const list = this.withPendingTouches(this.getDeviceSessions()).filter((s) => s.expiresAt > now);
    list.push(entry);
    list.sort((a, b) => a.lastSeenAt - b.lastSeenAt);
    while (list.length > MAX_DEVICE_SESSIONS) list.shift();
    this.pendingTouches.clear();
    this.lastTouchPersistAt = now;
    this.saveDeviceSessions(list);
    this.cookieRefreshedAt.set(entry.id, now);
    this.pushLog(
      `Paired new device: ${entry.userAgent} (${entry.ip}${tailnetUser ? `, ${tailnetUser}` : ''})`
    );
    this.emitStatus();
    return { rawId, maxAgeSec: Math.floor(DEVICE_SESSION_TTL_MS / 1000) };
  }

  /** Returns the session hash for a valid, unexpired device cookie, else null. */
  private validateDeviceCookie(req: http.IncomingMessage): string | null {
    const raw = parseCookies(req.headers.cookie).vice_session;
    if (!raw || !/^[0-9a-f]{64}$/.test(raw)) return null;
    const hash = sha256Hex(raw);
    const now = Date.now();
    const stored = this.getDeviceSessions().find((s) => s.id === hash);
    const found = stored ? this.withPendingTouches([stored])[0] : undefined;
    if (!found || found.expiresAt <= now) return null;
    this.touchDeviceSession(hash, this.getClientIp(req));
    return hash;
  }

  /**
   * Sliding expiry needs the browser's cookie to slide too: re-issue the same session id with a
   * fresh Max-Age on page loads / auth checks, at most once a day per device and app run.
   */
  private maybeRefreshDeviceCookie(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    hash: string | null
  ): void {
    if (!hash) return;
    const raw = parseCookies(req.headers.cookie).vice_session;
    if (!raw || sha256Hex(raw) !== hash) return;
    const now = Date.now();
    const last = this.cookieRefreshedAt.get(hash) || 0;
    if (now - last < COOKIE_REFRESH_MIN_AGE_MS) return;
    this.cookieRefreshedAt.set(hash, now);
    res.setHeader(
      'Set-Cookie',
      this.makeSetCookieHeader(req, raw, Math.floor(DEVICE_SESSION_TTL_MS / 1000))
    );
  }

  /** Close (and shortly after hard-terminate) sockets of one session, or all when hash is null. */
  private closeSocketsForSession(hash: string | null, code: number, reason: string): void {
    for (const [id, c] of this.clients.entries()) {
      if (hash !== null && c.sessionHash !== hash) continue;
      try {
        c.ws.close(code, reason);
      } catch {
        // ignore
      }
      const t = setTimeout(() => {
        try {
          c.ws.terminate();
        } catch {
          // ignore
        }
      }, 1500);
      t.unref?.();
      this.clients.delete(id);
    }
  }

  private revokeDeviceSession(hash: string): RemoteDeviceSession | undefined {
    const list = this.getDeviceSessions();
    const target = list.find((s) => s.id === hash);
    this.pendingTouches.delete(hash);
    this.cookieRefreshedAt.delete(hash);
    if (target) this.saveDeviceSessions(list.filter((s) => s.id !== hash));
    this.closeSocketsForSession(hash, 4002, 'Disconnected by host');
    return target;
  }

  private revokeAllDeviceSessions(code: number, reason: string): void {
    this.pendingTouches.clear();
    this.cookieRefreshedAt.clear();
    if (this.getDeviceSessions().length > 0) this.saveDeviceSessions([]);
    this.closeSocketsForSession(null, code, reason);
    this.clients.clear();
  }

  private pairedDeviceId(hash: string): string {
    return `ps-${hash.slice(0, 16)}`;
  }

  private getTailscaleHttpsPort(cfg = this.getRemoteSettings()): number {
    const p = Number(cfg.tailscaleHttpsPort);
    return Number.isInteger(p) && p >= 1 && p <= 65535 ? p : 443;
  }

  /** Cached Tailscale probe; refreshes in the background (or now, with force) when stale. */
  private refreshTailscaleInfo(force = false): Promise<TailscaleInfo> {
    const fresh = this.tsInfo && Date.now() - this.tsInfo.checkedAt < TAILSCALE_PROBE_TTL_MS;
    if (fresh && !force) return Promise.resolve(this.tsInfo as TailscaleInfo);
    if (this.tsProbe) return this.tsProbe;
    const prevKey = JSON.stringify({ ...(this.tsInfo || {}), checkedAt: 0 });
    this.tsProbe = probeTailscale()
      .then((info) => {
        this.tsInfo = info;
        if (JSON.stringify({ ...info, checkedAt: 0 }) !== prevKey) this.emitStatus();
        return info;
      })
      .finally(() => {
        this.tsProbe = null;
      });
    return this.tsProbe;
  }

  private getLanUrl(): string | undefined {
    const cfg = this.getRemoteSettings();
    const ip =
      this.running && cfg.mode === 'lan' && this.boundHost
        ? this.boundHost
        : resolveLanBindIp(cfg.lanBindAddress);
    return ip ? `http://${ip}:${cfg.port}` : undefined;
  }

  async getStatus(): Promise<RemoteAccessStatus> {
    const cfg = this.getRemoteSettings();
    const cfPath = findCloudflaredBinary();
    const lanUrl = this.getLanUrl();
    // Probe Tailscale in the background so the mode card can show install/login/HTTPS state;
    // the result arrives with the next status push.
    if (cfg.mode === 'tailscale' || !this.tsInfo) this.refreshTailscaleInfo().catch(() => {});
    const activeUrl =
      this.publicUrl || (this.running && cfg.mode === 'lan' ? lanUrl : undefined);
    // Expired one-time code -> issue a fresh one (and QR) on the next status read.
    if (this.running && (!this.pairing || Date.now() >= this.pairing.expiresAt)) {
      await this.refreshQr();
    }
    const pairingUrl = this.running ? this.getPairingUrl(activeUrl) : undefined;
    const now = Date.now();
    const paired = this.withPendingTouches(this.getDeviceSessions())
      .filter((s) => s.expiresAt > now)
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt);

    const status: RemoteAccessStatusExt = {
      running: this.running,
      starting: this.starting,
      mode: cfg.mode,
      port: cfg.port,
      localUrl: `http://127.0.0.1:${cfg.port}`,
      lanUrl,
      publicUrl: activeUrl,
      pairingUrl,
      pairingExpiresAt: pairingUrl && this.pairing ? this.pairing.expiresAt : undefined,
      qrDataUrl: pairingUrl ? this.qrDataUrl : undefined,
      // The master token never leaves the main process; pairing uses one-time codes.
      authToken: undefined,
      readOnly: cfg.readOnly,
      autoStart: cfg.autoStart,
      cloudflaredInstalled: Boolean(cfPath),
      cloudflaredPath: cfPath,
      devices: Array.from(this.clients.values()).map((c) => ({
        id: c.id,
        userAgent: c.userAgent,
        ip: c.ip,
        connectedAt: c.connectedAt,
        lastSeenAt: c.lastSeenAt,
        tailnetUser: c.tailnetUser,
      })),
      pairedDevices: paired.map((s) => ({
        id: this.pairedDeviceId(s.id),
        userAgent: s.userAgent,
        ip: s.ip,
        createdAt: s.createdAt,
        lastSeenAt: s.lastSeenAt,
        expiresAt: s.expiresAt,
        tailnetUser: s.tailnetUser,
      })),
      insecureTransport: cfg.mode === 'lan',
      lanInterfaces: listLanInterfaces(),
      lanBindAddress: cfg.lanBindAddress || '',
      tunnelState: this.running ? this.tunnelState : 'down',
      tunnelRestarts: this.tunnelRestarts,
      nextRetryAt: this.tunnelState === 'reconnecting' ? this.nextRetryAt : undefined,
      tailscaleHttpsPort: this.getTailscaleHttpsPort(cfg),
      tailscale: this.tsInfo ? { ...this.tsInfo, actionUrl: this.tsActionUrl } : undefined,
      error: this.lastError,
      logs: [...this.logs],
    };
    return status;
  }

  async updateSettings(patch: Partial<RemoteAccessSettings>): Promise<RemoteAccessStatus> {
    const cur = this.getRemoteSettings();
    const p = (patch || {}) as Partial<RemoteAccessSettings>;
    // Explicit allow-list: authToken / deviceSessions are owned by rotateToken() and pairing,
    // masked secrets ("••••••••1234") mean "unchanged".
    const next: RemoteAccessSettings = { ...cur };
    if (p.mode === 'quick' || p.mode === 'named' || p.mode === 'lan' || p.mode === 'tailscale') {
      next.mode = p.mode;
    }
    if (p.tailscaleHttpsPort !== undefined) {
      const tp = Math.round(Number(p.tailscaleHttpsPort));
      if (Number.isInteger(tp) && tp >= 1 && tp <= 65535) next.tailscaleHttpsPort = tp;
    }
    if (p.port !== undefined) {
      next.port = Math.max(1024, Math.min(65535, Number(p.port) || 4789));
    }
    if (typeof p.namedTunnelToken === 'string' && !isMaskedSecret(p.namedTunnelToken)) {
      next.namedTunnelToken = p.namedTunnelToken.trim();
    }
    if (typeof p.namedPublicUrl === 'string') next.namedPublicUrl = p.namedPublicUrl.trim();
    if (typeof p.readOnly === 'boolean') next.readOnly = p.readOnly;
    if (typeof p.autoStart === 'boolean') next.autoStart = p.autoStart;
    if (typeof p.lanBindAddress === 'string') {
      const addr = p.lanBindAddress.trim();
      if (!addr || (/^\d{1,3}(\.\d{1,3}){3}$/.test(addr) && addr !== '0.0.0.0')) {
        next.lanBindAddress = addr;
      }
    }
    this.settingsStore.update({ remoteAccess: next });
    if (this.running && next.mode === 'named' && next.namedPublicUrl) {
      this.publicUrl = /^https?:\/\//i.test(next.namedPublicUrl)
        ? next.namedPublicUrl
        : `https://${next.namedPublicUrl}`;
      await this.refreshQr();
    }
    this.broadcastJson({ type: 'remote:meta', readOnly: next.readOnly });
    const st = await this.getStatus();
    this.emit('status', st);
    return st;
  }

  async rotateToken(): Promise<RemoteAccessStatus> {
    const cur = this.getRemoteSettings();
    const nextToken = crypto.randomBytes(32).toString('hex');
    this.pendingTouches.clear();
    this.cookieRefreshedAt.clear();
    this.settingsStore.update({
      remoteAccess: { ...cur, authToken: nextToken, deviceSessions: [] },
    });
    // Disconnect every currently connected device immediately
    this.closeSocketsForSession(null, 4001, 'Token rotated');
    this.clients.clear();
    this.moduleTokens.clear();
    if (this.running) this.rotatePairingCode();
    await this.refreshQr();
    this.pushLog('Pairing token rotated; all paired devices revoked.');
    const st = await this.getStatus();
    this.emit('status', st);
    return st;
  }

  /**
   * deviceId:
   *  - undefined      -> revoke every paired device session and close all sockets
   *  - "ps-<hash16>"  -> revoke that paired device session (status.pairedDevices[].id)
   *  - "dev-..."      -> live socket id (status.devices[].id): revokes the session it uses
   */
  async disconnectDevice(deviceId?: string): Promise<RemoteAccessStatus> {
    if (!deviceId) {
      this.revokeAllDeviceSessions(4002, 'Disconnected by host');
      this.pushLog('All remote devices disconnected and their pairings revoked.');
    } else if (deviceId.startsWith('ps-')) {
      const prefix = deviceId.slice(3);
      const hit =
        prefix.length >= 16
          ? this.getDeviceSessions().find((s) => s.id.startsWith(prefix))
          : undefined;
      if (hit) {
        this.revokeDeviceSession(hit.id);
        this.pushLog(`Revoked paired device ${hit.userAgent} (${hit.ip}).`);
      }
    } else {
      const target = this.clients.get(deviceId);
      if (target) {
        if (target.sessionHash) {
          this.revokeDeviceSession(target.sessionHash);
        } else {
          try {
            target.ws.close(4002, 'Disconnected by host');
          } catch {
            // ignore
          }
        }
        this.clients.delete(deviceId);
        this.pushLog(`Disconnected and revoked device ${target.userAgent} (${target.ip}).`);
      }
    }
    const st = await this.getStatus();
    this.emit('status', st);
    return st;
  }

  /** Get-AuthenticodeSignature must report Valid with a Cloudflare, Inc. signer. */
  private verifyAuthenticode(filePath: string): Promise<void> {
    const psExe = systemExe(path.join('WindowsPowerShell', 'v1.0', 'powershell.exe'));
    const script =
      "$ErrorActionPreference='Stop'; " +
      '$s = Get-AuthenticodeSignature -LiteralPath $env:VICE_VERIFY_PATH; ' +
      "[Console]::Out.Write(([string]$s.Status) + '|' + [string]$s.SignerCertificate.Subject)";
    return new Promise((resolve, reject) => {
      execFile(
        psExe,
        ['-NoProfile', '-NonInteractive', '-Command', script],
        {
          env: { ...process.env, VICE_VERIFY_PATH: filePath },
          windowsHide: true,
          timeout: 30000,
          encoding: 'utf8',
        },
        (err, stdout) => {
          if (err) {
            reject(new Error(`Authenticode check failed: ${err.message}`));
            return;
          }
          const out = String(stdout || '').trim();
          const sep = out.indexOf('|');
          const status = sep >= 0 ? out.slice(0, sep) : out;
          const subject = sep >= 0 ? out.slice(sep + 1) : '';
          if (status !== 'Valid') {
            reject(new Error(`cloudflared signature is not valid (${status || 'unknown'}).`));
            return;
          }
          if (!/(^|,\s*)(CN|O)="?Cloudflare, Inc\.?"?(,|$)/i.test(subject)) {
            reject(new Error(`cloudflared is not signed by Cloudflare (signer: ${subject || 'none'}).`));
            return;
          }
          resolve();
        }
      );
    });
  }

  async installCloudflared(): Promise<{ ok: boolean; path?: string; error?: string }> {
    const targetPath = getManagedCloudflaredPath();
    const tmpPath = `${targetPath}.${crypto.randomBytes(4).toString('hex')}.download`;
    try {
      const release = CLOUDFLARED_FILES[`${process.platform === 'win32' ? 'win32-x64' : `${process.platform}-${process.arch}`}`];
      if (!release) throw new Error(`There is no cloudflared download for ${process.platform} ${process.arch}.`);
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      this.pushLog(`Downloading cloudflared ${CLOUDFLARED_VERSION} from GitHub Releases...`);
      this.emitStatus();

      const res = await fetch(`https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED_VERSION}/${release.file}`, { redirect: 'follow' });
      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status} downloading cloudflared`);
      }
      const declared = Number(res.headers.get('content-length') || 0);
      if (declared > CLOUDFLARED_MAX_BYTES) {
        throw new Error('cloudflared download is larger than expected; aborting.');
      }

      // Stream to a temp file with a hard size cap; nothing lands at targetPath until verified.
      const hash = crypto.createHash('sha256');
      let total = 0;
      const fd = fs.openSync(tmpPath, 'wx');
      try {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          total += value.byteLength;
          if (total > CLOUDFLARED_MAX_BYTES) {
            await reader.cancel().catch(() => {});
            throw new Error('cloudflared download exceeded the size limit; aborting.');
          }
          hash.update(value);
          fs.writeSync(fd, value);
        }
      } finally {
        fs.closeSync(fd);
      }

      const digest = hash.digest('hex');
      if (digest !== release.sha256) {
        throw new Error(
          `SHA-256 mismatch for cloudflared ${CLOUDFLARED_VERSION} (got ${digest.slice(0, 16)}...).`
        );
      }
      if (process.platform === 'win32') {
        await this.verifyAuthenticode(tmpPath);
        fs.renameSync(tmpPath, targetPath);
      } else {
        if (release.file.endsWith('.tgz')) {
          execFileSync('/usr/bin/tar', ['-xzf', tmpPath, '-C', path.dirname(targetPath), 'cloudflared'], { timeout: 60000 });
          fs.rmSync(tmpPath, { force: true });
        } else {
          fs.renameSync(tmpPath, targetPath);
        }
        fs.chmodSync(targetPath, 0o755);
      }

      this.pushLog(
        `cloudflared ${CLOUDFLARED_VERSION} verified (SHA-256${process.platform === 'win32' ? ' + Cloudflare signature' : ''}), installed at ${targetPath}`
      );
      this.lastError = undefined;
      this.emitStatus();
      return { ok: true, path: targetPath };
    } catch (err) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore
      }
      const msg = (err as Error).message;
      this.lastError = `cloudflared download failed: ${msg}`;
      this.pushLog(this.lastError);
      this.emitStatus();
      return { ok: false, error: msg };
    }
  }

  async start(): Promise<RemoteAccessStatus> {
    if (this.running || this.starting) {
      return this.getStatus();
    }
    this.startPromise = this.startImpl();
    try {
      return await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  private async startImpl(): Promise<RemoteAccessStatus> {
    this.starting = true;
    // Defensive: a previous run that died half-way (e.g. cloudflared crash) must not leave a
    // listening server behind, otherwise the new listen() fails with EADDRINUSE.
    if (this.server || this.wss || this.tunnelProc || this.heartbeatTimer || this.tsServe) {
      await this.stopInternal();
      this.starting = true;
    }
    const runId = ++this.runId;
    const abort = new AbortController();
    this.runAbort = abort;
    // Cancelling a Cloudflare start kills cloudflared; startCloudflaredTunnel then rejects.
    abort.signal.addEventListener('abort', () => {
      try {
        this.tunnelProc?.kill();
      } catch {
        // ignore
      }
    });
    const checkCancelled = () => {
      if (abort.signal.aborted) throw new Error('cancelled');
    };
    const cfg = this.getRemoteSettings();
    this.lastError = undefined;
    this.publicUrl = undefined;
    this.qrDataUrl = undefined;
    this.tsActionUrl = undefined;
    this.tunnelRestarts = 0;
    this.tunnelRetryIdx = 0;
    this.logs = [];
    this.emitStatus();

    try {
      let tsReady: { bin: string; dnsName: string } | undefined;
      if (cfg.mode === 'tailscale') {
        tsReady = await this.checkTailscaleReady();
        checkCancelled();
      } else if (cfg.mode !== 'lan') {
        const cfBin = findCloudflaredBinary();
        if (!cfBin) {
          throw new Error(
            'cloudflared is not installed. Click "Download cloudflared" below to install it automatically.'
          );
        }
        if (cfg.mode === 'named' && !cfg.namedTunnelToken) {
          throw new Error('Please paste your Cloudflare Tunnel Token before starting Named Tunnel.');
        }
      }

      await this.startHttpServer(cfg);
      checkCancelled();

      if (cfg.mode === 'tailscale' && tsReady) {
        await this.startTailscaleServe(cfg, tsReady.bin, tsReady.dnsName, runId, abort.signal);
        checkCancelled();
        this.rotatePairingCode();
        await this.refreshQr();
        this.running = true;
        this.starting = false;
        this.markTunnelUp();
        this.startTailscaleHealthMonitor(runId);
      } else if (cfg.mode === 'lan') {
        this.publicUrl = this.boundHost
          ? `http://${this.boundHost}:${cfg.port}`
          : `http://127.0.0.1:${cfg.port}`;
        this.rotatePairingCode();
        await this.refreshQr();
        this.running = true;
        this.starting = false;
        this.pushLog(`Local LAN/Tailscale bridge ready at ${this.publicUrl} (plain HTTP, unencrypted)`);
      } else {
        await this.startCloudflaredTunnel(cfg, runId);
        checkCancelled();
        if (!this.tunnelProc || !this.server) {
          throw new Error('cloudflared exited during startup.');
        }
        this.rotatePairingCode();
        await this.refreshQr();
        this.running = true;
        this.starting = false;
        this.markTunnelUp();
      }
    } catch (err) {
      if (abort.signal.aborted) {
        this.lastError = undefined;
        this.pushLog('Start cancelled.');
      } else {
        this.lastError = (err as Error).message;
        this.pushLog(`Start failed: ${this.lastError}`);
      }
      this.tsActionUrl = undefined;
      await this.stopInternal();
      this.starting = false;
    }

    const st = await this.getStatus();
    this.emit('status', st);
    return st;
  }

  async stop(): Promise<RemoteAccessStatus> {
    // A start in flight (e.g. waiting for Tailscale HTTPS approval) cleans up after itself
    // once cancelled; tearing down underneath it would race with its remaining steps.
    if (this.startPromise) {
      this.runAbort?.abort();
      await this.startPromise.catch(() => undefined);
    }
    this.pushLog('Stopping Remote Access...');
    await this.stopInternal();
    this.lastError = undefined;
    const st = await this.getStatus();
    this.emit('status', st);
    return st;
  }

  private async stopInternal(): Promise<void> {
    this.runId += 1;
    this.runAbort?.abort();
    this.runAbort = null;
    // First, before any await: on app quit the process may exit right after this call, and
    // the detached `tailscale serve off` child must already have been spawned by then.
    const serveOff = this.tsServe ? disableServe(this.tsServe.bin, this.tsServe.httpsPort) : null;
    if (this.tsServe) this.pushLog('Removed the Tailscale Serve mapping.');
    this.tsServe = null;
    this.running = false;
    this.starting = false;
    this.publicUrl = undefined;
    this.qrDataUrl = undefined;
    this.boundHost = undefined;
    this.tunnelState = 'down';
    this.reconnecting = false;
    this.nextRetryAt = undefined;
    if (this.tunnelRetryTimer) {
      clearTimeout(this.tunnelRetryTimer);
      this.tunnelRetryTimer = null;
    }
    if (this.tsHealthTimer) {
      clearInterval(this.tsHealthTimer);
      this.tsHealthTimer = null;
    }
    this.clearPairingCode();
    try {
      this.flushDeviceTouches();
    } catch {
      // ignore
    }

    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.ptyBatch.clear();

    this.closeSocketsForSession(null, 1001, 'Remote access stopped');
    this.clients.clear();
    this.moduleTokens.clear();

    if (this.tunnelProc) {
      const proc = this.tunnelProc;
      this.tunnelProc = null;
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }

    if (this.wss) {
      const wss = this.wss;
      this.wss = null;
      try {
        for (const ws of wss.clients) {
          try {
            ws.terminate();
          } catch {
            // ignore
          }
        }
        wss.close();
      } catch {
        // ignore
      }
    }

    if (this.server) {
      const srv = this.server;
      this.server = null;
      await new Promise<void>((resolve) => {
        // close() stops listening immediately; the callback waits for open connections,
        // so cap the wait and force-close lingering keep-alive sockets.
        const cap = setTimeout(resolve, 3000);
        try {
          srv.close(() => {
            clearTimeout(cap);
            resolve();
          });
          srv.closeAllConnections?.();
        } catch {
          clearTimeout(cap);
          resolve();
        }
      });
    }
    if (serveOff) await serveOff;
  }

  // ---------------------------------------------------------------------------
  // Tunnel supervisor: the HTTP/WS bridge stays up while the public leg is restored.
  // ---------------------------------------------------------------------------

  private markTunnelUp(): void {
    this.tunnelState = 'up';
    this.tunnelUpSince = Date.now();
    this.nextRetryAt = undefined;
  }

  /**
   * The public leg (cloudflared / Tailscale) went away while live. Keep the local bridge,
   * mark the tunnel as reconnecting and retry with backoff until it is back or the user stops.
   */
  private scheduleTunnelRecovery(reason: string): void {
    if (!this.running || this.tunnelRetryTimer || this.reconnecting) return;
    if (this.tunnelUpSince && Date.now() - this.tunnelUpSince >= TUNNEL_STABLE_MS) {
      this.tunnelRetryIdx = 0;
    }
    const delay =
      TUNNEL_RETRY_DELAYS_MS[Math.min(this.tunnelRetryIdx, TUNNEL_RETRY_DELAYS_MS.length - 1)];
    this.tunnelRetryIdx += 1;
    this.tunnelState = 'reconnecting';
    this.nextRetryAt = Date.now() + delay;
    this.lastError = `${reason} Reconnecting automatically…`;
    this.pushLog(`${reason} Retrying in ${Math.round(delay / 1000)}s.`);
    const runId = this.runId;
    this.tunnelRetryTimer = setTimeout(() => {
      this.tunnelRetryTimer = null;
      if (runId !== this.runId || !this.running) return;
      this.recoverTunnel(runId).catch(() => {});
    }, delay);
    this.emitStatus();
  }

  /** Retry now (e.g. after the PC wakes up or the network comes back). */
  retryTunnelNow(): void {
    if (!this.running) return;
    if (this.tunnelRetryTimer) {
      clearTimeout(this.tunnelRetryTimer);
      this.tunnelRetryTimer = null;
      this.recoverTunnel(this.runId).catch(() => {});
      return;
    }
    if (this.getRemoteSettings().mode === 'tailscale') {
      this.checkTailscaleHealth(this.runId).catch(() => {});
    }
  }

  private async recoverTunnel(runId: number): Promise<void> {
    if (this.reconnecting || runId !== this.runId || !this.running) return;
    this.reconnecting = true;
    this.nextRetryAt = undefined;
    const cfg = this.getRemoteSettings();
    const prevUrl = this.publicUrl;
    try {
      if (cfg.mode === 'tailscale') {
        const ts = await this.checkTailscaleReady();
        if (runId !== this.runId) return;
        await this.startTailscaleServe(cfg, ts.bin, ts.dnsName, runId, this.runAbort?.signal);
      } else if (cfg.mode === 'quick' || cfg.mode === 'named') {
        await this.startCloudflaredTunnel(cfg, runId);
      } else {
        return;
      }
      if (runId !== this.runId || !this.running) return;
      this.tunnelRestarts += 1;
      this.markTunnelUp();
      this.lastError = undefined;
      if (this.publicUrl !== prevUrl) {
        // Quick tunnels get a new hostname: phones paired to the old one have to pair again.
        this.pushLog(`Tunnel URL changed to ${this.publicUrl}. Phones must pair again.`);
        this.rotatePairingCode();
        await this.refreshQr();
      }
      this.pushLog('Tunnel restored.');
      this.reconnecting = false;
      this.emitStatus();
    } catch (err) {
      if (runId !== this.runId || !this.running) return;
      this.reconnecting = false;
      this.scheduleTunnelRecovery(`Reconnect failed: ${(err as Error).message}`);
    } finally {
      if (runId === this.runId) this.reconnecting = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Tailscale mode
  // ---------------------------------------------------------------------------

  /** Throws a user-facing error unless Tailscale is installed, signed in and has MagicDNS. */
  private async checkTailscaleReady(): Promise<{ bin: string; dnsName: string }> {
    const bin = findTailscaleBinary();
    if (!bin) {
      this.tsInfo = { installed: false, checkedAt: Date.now() };
      throw new Error(
        'Tailscale is not installed. Install it from tailscale.com/download, sign in, then press Start.'
      );
    }
    const info = await this.refreshTailscaleInfo(true);
    if (info.error) throw new Error(info.error);
    if (!info.dnsName) throw new Error('Tailscale did not report a MagicDNS name for this PC.');
    return { bin, dnsName: info.dnsName };
  }

  private async startTailscaleServe(
    cfg: RemoteAccessSettings,
    bin: string,
    dnsName: string,
    runId: number,
    signal?: AbortSignal
  ): Promise<void> {
    const httpsPort = this.getTailscaleHttpsPort(cfg);
    const target = `http://127.0.0.1:${cfg.port}`;
    const current = await getServePortState(bin, dnsName, httpsPort, target);
    if (current.funnel) {
      throw new Error(
        `Tailscale Funnel is on for port ${httpsPort}, which would put Vice on the public internet. Turn Funnel off (tailscale funnel --https=${httpsPort} off) or pick another HTTPS port.`
      );
    }
    if (current.inUse && !current.ours) {
      throw new Error(
        `Tailscale Serve already uses HTTPS port ${httpsPort}${
          current.describe ? ` (${current.describe})` : ''
        }. Pick another HTTPS port for Vice.`
      );
    }
    if (!current.ours) {
      this.pushLog(`Publishing ${target} on the tailnet with tailscale serve (HTTPS ${httpsPort})...`);
      this.emitStatus();
      await enableServe(
        bin,
        httpsPort,
        target,
        (url) => {
          this.tsActionUrl = url;
          this.pushLog('Tailscale asks you to enable HTTPS / Serve for this tailnet once. Approve it in the browser.');
          this.emitStatus();
        },
        (line) => {
          if (/error|fail|denied|https:\/\/|available|enable/i.test(line)) this.pushLog(line);
        },
        signal
      );
    } else {
      this.pushLog('Tailscale Serve mapping already in place.');
    }
    if (runId !== this.runId) {
      // Stopped meanwhile: do not leave our mapping behind.
      await disableServe(bin, httpsPort);
      return;
    }
    this.tsServe = { bin, httpsPort };
    this.tsActionUrl = undefined;
    this.publicUrl = tailscaleServeUrl(dnsName, httpsPort);
    // A fresh probe now reports the HTTPS cert domain.
    this.refreshTailscaleInfo(true).catch(() => {});
    this.pushLog(`Tailscale HTTPS ready at ${this.publicUrl} (private to your tailnet).`);
  }

  private startTailscaleHealthMonitor(runId: number): void {
    if (this.tsHealthTimer) clearInterval(this.tsHealthTimer);
    this.tsHealthTimer = setInterval(() => {
      this.checkTailscaleHealth(runId).catch(() => {});
    }, TAILSCALE_HEALTH_MS);
  }

  /**
   * Tailscale reconnects on its own after sleep / network changes; this only notices when the
   * client is down (status → reconnecting) and puts Vice's serve mapping back if it vanished
   * (e.g. `tailscale serve reset`, or another tool replaced it).
   */
  private async checkTailscaleHealth(runId: number): Promise<void> {
    if (runId !== this.runId || !this.running || this.reconnecting || this.tunnelRetryTimer) return;
    const cfg = this.getRemoteSettings();
    if (cfg.mode !== 'tailscale') return;
    const info = await this.refreshTailscaleInfo(true);
    if (runId !== this.runId || !this.running) return;
    if (info.error || !info.dnsName || !info.path) {
      this.scheduleTunnelRecovery(info.error || 'Tailscale is not connected.');
      return;
    }
    const target = `http://127.0.0.1:${cfg.port}`;
    const httpsPort = this.getTailscaleHttpsPort(cfg);
    const state = await getServePortState(info.path, info.dnsName, httpsPort, target);
    if (runId !== this.runId || !this.running) return;
    if (state.funnel) {
      // Funnel would expose the bridge to the whole internet: never keep serving like that.
      await this.stopInternal();
      this.lastError = `Remote Access stopped: Tailscale Funnel was switched on for HTTPS port ${httpsPort}, which made Vice public. Turn Funnel off for that port before starting again.`;
      this.pushLog(this.lastError);
      this.emitStatus();
      return;
    }
    const url = tailscaleServeUrl(info.dnsName, httpsPort);
    if (!state.ours || url !== this.publicUrl) {
      this.scheduleTunnelRecovery(
        url !== this.publicUrl
          ? 'This PC’s Tailscale name changed.'
          : 'The Tailscale Serve mapping for Vice disappeared.'
      );
      return;
    }
    if (this.tunnelState !== 'up') {
      this.markTunnelUp();
      this.lastError = undefined;
      this.emitStatus();
    }
  }

  private getRendererDistDir(): string {
    const candidates = [
      path.join(app.getAppPath(), 'dist'),
      path.join(__dirname, '..', 'dist'),
      path.join(process.cwd(), 'dist'),
    ];
    for (const c of candidates) {
      if (fs.existsSync(path.join(c, 'index.html'))) return c;
    }
    return candidates[0];
  }

  private getIconPngPath(): string | undefined {
    const candidates = [
      path.join(app.getAppPath(), 'assets', 'icon.png'),
      path.join(__dirname, '..', 'assets', 'icon.png'),
      path.join(process.cwd(), 'assets', 'icon.png'),
    ];
    return candidates.find((p) => fs.existsSync(p));
  }

  /**
   * A request made directly on this PC (loopback socket) and NOT relayed by cloudflared.
   * Cloudflare's edge always adds these headers and a remote client cannot strip them.
   */
  private isDirectLoopback(req: http.IncomingMessage): boolean {
    if (!isLoopbackAddress(req.socket.remoteAddress)) return false;
    return !PROXY_MARKER_HEADERS.some((h) => req.headers[h] !== undefined);
  }

  /**
   * Tailscale login of the tailnet user behind a request, as set by tailscaled's serve proxy
   * (it strips client-supplied Tailscale-User-* headers). Only trusted in tailscale mode from
   * loopback; used for display, never for authentication.
   */
  private getTailnetUser(req: http.IncomingMessage): string | undefined {
    if (this.getRemoteSettings().mode !== 'tailscale') return undefined;
    if (!isLoopbackAddress(req.socket.remoteAddress)) return undefined;
    const login = req.headers['tailscale-user-login'];
    if (typeof login !== 'string' || !login.trim()) return undefined;
    return login.trim().slice(0, 120);
  }

  /**
   * Returns the device-session hash for an authenticated request, '' for the loopback-only
   * master-token Bearer, or null when unauthenticated.
   */
  private authenticate(req: http.IncomingMessage): string | null {
    const hash = this.validateDeviceCookie(req);
    if (hash) return hash;
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ') && this.isDirectLoopback(req)) {
      const token = authHeader.slice(7).trim();
      const cfg = this.getRemoteSettings();
      if (token && safeEqual(token, cfg.authToken)) return '';
    }
    return null;
  }

  /**
   * Proxy headers are only trusted in tunnel modes when the socket comes from the local
   * cloudflared (loopback). LAN mode always uses the real socket address.
   */
  private getClientIp(req: http.IncomingMessage): string {
    const remote = req.socket.remoteAddress || 'unknown';
    const cfg = this.getRemoteSettings();
    if (cfg.mode !== 'lan' && isLoopbackAddress(remote)) {
      // tailscaled overwrites X-Forwarded-For but passes a client's CF-* headers through, so
      // CF-Connecting-IP is only meaningful behind cloudflared (rate limiting is keyed on this).
      const cfIp = cfg.mode === 'tailscale' ? undefined : req.headers['cf-connecting-ip'];
      if (typeof cfIp === 'string' && cfIp.trim()) return cfIp.trim().slice(0, 64);
      const xff = req.headers['x-forwarded-for'];
      if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim().slice(0, 64);
    }
    return remote;
  }

  private isRateLimited(ip: string): boolean {
    const now = Date.now();
    const rec = this.failedAttempts.get(ip);
    if (!rec) return false;
    if (now > rec.resetAt) {
      this.failedAttempts.delete(ip);
      return false;
    }
    return rec.count >= 10;
  }

  private recordFailure(ip: string): void {
    const now = Date.now();
    const rec = this.failedAttempts.get(ip);
    if (!rec || now > rec.resetAt) {
      this.failedAttempts.delete(ip);
      this.failedAttempts.set(ip, { count: 1, resetAt: now + 5 * 60 * 1000 });
      // Bounded map: evict oldest entries (insertion order) beyond the cap.
      while (this.failedAttempts.size > MAX_FAILED_ATTEMPT_ENTRIES) {
        const oldest = this.failedAttempts.keys().next().value;
        if (oldest === undefined) break;
        this.failedAttempts.delete(oldest);
      }
    } else {
      rec.count += 1;
    }
  }

  /**
   * CSRF / cross-site WebSocket hijacking guard. Origin must match the request's own Host
   * or a known bridge URL (public tunnel URL, LAN URL, loopback). 'null' origins (sandboxed
   * documents such as /api/media responses) are always rejected.
   */
  private isAllowedOrigin(req: http.IncomingMessage, requireOrigin: boolean): boolean {
    const origin = req.headers.origin;
    if (origin === undefined || origin === '') return !requireOrigin;
    if (typeof origin !== 'string' || origin === 'null') return false;
    let originHost: string;
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch {
      return false;
    }
    if (!originHost) return false;
    const reqHost = String(req.headers.host || '').toLowerCase();
    if (reqHost && originHost === reqHost) return true;
    const cfg = this.getRemoteSettings();
    const known = [
      this.publicUrl,
      this.getLanUrl(),
      `http://127.0.0.1:${cfg.port}`,
      `http://localhost:${cfg.port}`,
    ];
    for (const u of known) {
      if (!u) continue;
      try {
        if (new URL(u).host.toLowerCase() === originHost) return true;
      } catch {
        // ignore
      }
    }
    return false;
  }

  private async startHttpServer(cfg: RemoteAccessSettings): Promise<void> {
    let host = '127.0.0.1';
    if (cfg.mode === 'lan') {
      const ip = resolveLanBindIp(cfg.lanBindAddress);
      if (!ip) {
        const available = listLanInterfaces()
          .map((i) => `${i.address} (${i.name})`)
          .join(', ');
        throw new Error(
          cfg.lanBindAddress
            ? `LAN bind address ${cfg.lanBindAddress} is not a local Wi-Fi/LAN/Tailscale interface. Available: ${available || 'none'}.`
            : 'No Wi-Fi/LAN or Tailscale IPv4 interface found to bind to.'
        );
      }
      host = ip;
    }
    this.boundHost = cfg.mode === 'lan' ? host : undefined;
    const distDir = this.getRendererDistDir();

    const server = http.createServer((req, res) => {
      this.handleHttpRequest(req, res, distDir).catch((err) => {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: (err as Error).message }));
        } else {
          try {
            res.destroy();
          } catch {
            // ignore
          }
        }
      });
    });

    // Malformed HTTP from a client must never surface as an uncaught error.
    server.on('clientError', (_err, sock) => {
      try {
        sock.destroy();
      } catch {
        // ignore
      }
    });

    const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD });
    wss.on('error', (err) => {
      this.pushLog(`WebSocket server error: ${(err as Error).message}`);
    });

    server.on('upgrade', (req, socket, head) => {
      socket.on('error', () => {
        try {
          socket.destroy();
        } catch {
          // ignore
        }
      });
      try {
        const u = new URL(req.url || '/', 'http://127.0.0.1');
        if (u.pathname !== '/ws') {
          socket.destroy();
          return;
        }
        // Browsers always send Origin on WebSocket handshakes; missing/foreign -> reject.
        if (!this.isAllowedOrigin(req, true)) {
          socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
        const ip = this.getClientIp(req);
        if (this.isRateLimited(ip)) {
          socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
        const sessionHash = this.authenticate(req);
        if (sessionHash === null) {
          this.recordFailure(ip);
          socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          this.handleWsConnection(ws, req, sessionHash);
        });
      } catch {
        socket.destroy();
      }
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(cfg.port, host, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    server.on('error', (err) => {
      this.pushLog(`HTTP server error: ${(err as Error).message}`);
    });

    this.server = server;
    this.wss = wss;
    this.pushLog(`HTTP/WS bridge listening on ${host}:${cfg.port}`);

    // 25s heartbeat keeps Cloudflare Tunnel WebSockets alive indefinitely
    this.heartbeatTimer = setInterval(() => {
      const now = Date.now();
      const validSessions = new Set(
        this.getDeviceSessions()
          .filter((s) => s.expiresAt > now)
          .map((s) => s.id)
      );
      for (const [id, client] of this.clients.entries()) {
        // Expired/revoked pairing -> kick to the login page
        if (client.sessionHash && !validSessions.has(client.sessionHash)) {
          try {
            client.ws.close(4002, 'Pairing expired');
          } catch {
            // ignore
          }
          this.clients.delete(id);
          this.emitStatus();
          continue;
        }
        if (!client.alive) {
          try {
            client.ws.terminate();
          } catch {
            // ignore
          }
          this.clients.delete(id);
          this.emitStatus();
          continue;
        }
        client.alive = false;
        try {
          client.ws.ping();
        } catch {
          // ignore
        }
      }
    }, 25000);
  }

  private async startCloudflaredTunnel(cfg: RemoteAccessSettings, runId: number): Promise<void> {
    const cfBin = findCloudflaredBinary();
    if (!cfBin) throw new Error('cloudflared binary not found.');

    // Use HTTP/2 over TCP 443 instead of UDP QUIC (port 7844) which many ISPs/firewalls block,
    // causing Cloudflare Error 1033.
    // Named tunnel token goes through the TUNNEL_TOKEN env var, never argv (visible to
    // every local process via the command line).
    const args =
      cfg.mode === 'named'
        ? ['tunnel', '--no-autoupdate', '--protocol', 'http2', 'run']
        : [
            'tunnel',
            '--no-autoupdate',
            '--protocol',
            'http2',
            '--url',
            `http://127.0.0.1:${cfg.port}`,
          ];
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.TUNNEL_TOKEN;
    if (cfg.mode === 'named') env.TUNNEL_TOKEN = cfg.namedTunnelToken;

    this.pushLog(
      cfg.mode === 'named'
        ? 'Starting Cloudflare Named Tunnel (HTTP/2)...'
        : 'Starting Cloudflare Quick Tunnel (HTTP/2)...'
    );

    const proc = spawn(cfBin, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    });
    this.tunnelProc = proc;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let foundUrl: string | undefined;
      let registered = false;

      const tryFinishQuick = () => {
        if (settled || !foundUrl || !registered) return;
        settled = true;
        clearTimeout(timer);
        this.publicUrl = foundUrl;
        this.pushLog(`Quick Tunnel registered & ready: ${this.publicUrl}`);
        // Short grace so Cloudflare edge DNS/routing propagates before user scans QR
        setTimeout(resolve, 900);
      };

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          if (cfg.mode === 'named') {
            const url = cfg.namedPublicUrl
              ? /^https?:\/\//i.test(cfg.namedPublicUrl)
                ? cfg.namedPublicUrl
                : `https://${cfg.namedPublicUrl}`
              : undefined;
            this.publicUrl = url;
            resolve();
          } else if (foundUrl && !registered) {
            reject(
              new Error(
                'Cloudflare assigned a URL but tunnel registration did not complete (35s). Check firewall/internet and retry.'
              )
            );
          } else {
            reject(new Error('Timed out waiting for Cloudflare Quick Tunnel (35s).'));
          }
        }
      }, 35000);

      const onOutput = (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        for (const line of text.split(/\r?\n/)) {
          const clean = line.trim();
          if (!clean) continue;
          if (
            /trycloudflare\.com|Registered tunnel connection|ERR|error|failed|connected|protocol/i.test(
              clean
            )
          ) {
            this.pushLog(clean.slice(0, 200));
            this.emitStatus();
          }
          if (cfg.mode === 'quick') {
            const match = clean.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
            if (match && !foundUrl) {
              foundUrl = match[0];
              this.pushLog(`Assigned URL ${foundUrl} — waiting for edge registration...`);
              tryFinishQuick();
            }
            if (/Registered tunnel connection/i.test(clean) && !registered) {
              registered = true;
              tryFinishQuick();
            }
          } else if (cfg.mode === 'named') {
            if (/Registered tunnel connection/i.test(clean) && !settled) {
              settled = true;
              clearTimeout(timer);
              this.publicUrl = cfg.namedPublicUrl
                ? /^https?:\/\//i.test(cfg.namedPublicUrl)
                  ? cfg.namedPublicUrl
                  : `https://${cfg.namedPublicUrl}`
                : undefined;
              this.pushLog('Cloudflare Named Tunnel registered and connected.');
              setTimeout(resolve, 500);
            }
          }
        }
      };

      proc.stdout?.on('data', onOutput);
      proc.stderr?.on('data', onOutput);

      proc.once('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });

      proc.once('exit', (code) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`cloudflared exited unexpectedly (code ${code ?? -1}).`));
        } else if (this.tunnelProc === proc) {
          // Tunnel died while live: keep the local bridge (and its port) and let the
          // supervisor restart cloudflared with backoff.
          this.tunnelProc = null;
          if (runId === this.runId && this.running) {
            this.scheduleTunnelRecovery(`cloudflared exited (code ${code ?? -1}).`);
          }
        }
      });
    });
  }

  private handleWsConnection(ws: WebSocket, req: http.IncomingMessage, sessionHash: string): void {
    const id = `dev-${crypto.randomBytes(6).toString('hex')}`;
    const ip = this.getClientIp(req);
    const userAgent = shortUserAgent(String(req.headers['user-agent'] || ''));
    const now = Date.now();

    // Protocol errors (invalid UTF-8, bad opcode, oversize frame) must never crash main.
    ws.on('error', () => {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    });

    const meta: ClientSocketMeta = {
      id,
      ws,
      userAgent,
      ip,
      connectedAt: now,
      lastSeenAt: now,
      alive: true,
      sessionHash,
      tailnetUser: this.getTailnetUser(req),
      moduleViews: new Map(),
      ptySubs: null,
    };
    this.clients.set(id, meta);
    this.pushLog(`Device connected: ${userAgent} (${ip}${meta.tailnetUser ? `, ${meta.tailnetUser}` : ''})`);
    this.emitStatus();

    const safeSend = (payload: unknown) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      try {
        ws.send(JSON.stringify(payload));
      } catch {
        // ignore
      }
    };

    const cfg = this.getRemoteSettings();
    safeSend({
      type: 'remote:meta',
      readOnly: cfg.readOnly,
      deviceId: id,
    });

    ws.on('pong', () => {
      meta.alive = true;
      meta.lastSeenAt = Date.now();
    });

    ws.on('message', (raw) => {
      meta.alive = true;
      meta.lastSeenAt = Date.now();
      if (sessionHash) this.touchDeviceSession(sessionHash, ip);
      try {
        const msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
        const curCfg = this.getRemoteSettings();
        if (msg.type === 'ping') {
          safeSend({ type: 'pong', ts: Date.now() });
          return;
        }
        if (typeof msg.type === 'string' && msg.type.startsWith('mod:')) {
          this.handleModuleMessage(meta, msg, safeSend);
          return;
        }
        if (msg.type === 'pty:write') {
          if (curCfg.readOnly) return;
          if (typeof msg.sessionId === 'string' && typeof msg.data === 'string') {
            this.ptyManager.write(msg.sessionId, msg.data);
          }
          return;
        }
        if (msg.type === 'pty:subscribe') {
          // The phone shows one session at a time: send only its terminal output (battery, data).
          meta.ptySubs = Array.isArray(msg.sessionIds)
            ? new Set(msg.sessionIds.filter((s): s is string => typeof s === 'string').slice(0, 16))
            : null;
          return;
        }
        if (msg.type === 'pty:prompt') {
          // A prompt from the phone: paste it (bracketed when multi-line), then Enter a moment
          // later from here, so the agent CLI never sees "text\r" as one chunk (it would take it
          // for a paste and add a newline instead of sending). Same timing as modules' prompts.
          if (curCfg.readOnly) return;
          // A prompt with an id is acknowledged; the phone re-sends unacknowledged prompts after a
          // reconnect, so one that did arrive before the socket died must not be typed twice.
          const promptId = typeof msg.id === 'string' ? msg.id.slice(0, 64) : '';
          if (promptId) {
            safeSend({ type: 'pty:ack', id: promptId });
            if (this.seenPromptIds.has(promptId)) return;
            this.seenPromptIds.add(promptId);
            if (this.seenPromptIds.size > 500) {
              const oldest = this.seenPromptIds.values().next().value;
              if (oldest !== undefined) this.seenPromptIds.delete(oldest);
            }
          }
          if (typeof msg.sessionId === 'string' && typeof msg.text === 'string') {
            const sid = msg.sessionId;
            const text = msg.text.replace(/\r\n?/g, '\n').slice(0, 100_000);
            if (!text.trim()) return;
            const multi = text.includes('\n');
            this.ptyManager.write(sid, multi ? `\x1b[200~${text}\x1b[201~` : text);
            setTimeout(() => {
              try {
                this.ptyManager.write(sid, '\r');
              } catch {
                /* session gone */
              }
            }, multi ? 120 : 60);
          }
          return;
        }
        if (msg.type === 'pty:resize') {
          if (curCfg.readOnly || msg.force !== true) return;
          if (
            typeof msg.sessionId === 'string' &&
            typeof msg.cols === 'number' &&
            typeof msg.rows === 'number'
          ) {
            this.ptyManager.resize(msg.sessionId, msg.cols, msg.rows);
          }
        }
      } catch {
        // ignore malformed frames
      }
    });

    ws.on('close', () => {
      if (this.clients.get(id) === meta) this.clients.delete(id);
      for (const [view, moduleId] of meta.moduleViews) this.moduleHost?.detachRemoteViewer(moduleId, view);
      meta.moduleViews.clear();
      this.pushLog(`Device disconnected: ${userAgent} (${ip})`);
      this.emitStatus();
    });
  }

  private flushPtyBatch(): void {
    if (this.clients.size === 0 || this.ptyBatch.size === 0) {
      this.ptyBatch.clear();
      return;
    }
    const entries = Array.from(this.ptyBatch.entries());
    this.ptyBatch.clear();
    for (const [sessionId, chunk] of entries) {
      const raw = JSON.stringify({ type: 'pty:data', sessionId, data: chunk.data, seq: chunk.seq });
      for (const c of this.clients.values()) {
        if (c.ptySubs && !c.ptySubs.has(sessionId)) continue;
        this.sendRaw(c, raw);
      }
    }
  }

  // ---------------------------------------------------------------------------------------
  // Vice Modules on the phone (only modules with "mobile" in vice-module.json)
  // ---------------------------------------------------------------------------------------

  setModuleHost(host: RemoteModuleHost): void {
    this.moduleHost = host;
    host.onModulesChanged(() => this.broadcastJson({ type: 'mod:changed' }));
  }

  private listMobileModules(readOnly: boolean): RemoteModuleInfo[] {
    if (!this.moduleHost) return [];
    return this.moduleHost.listMobile().map((m) => ({
      id: m.id,
      name: m.name,
      title: m.title,
      description: m.description,
      iconUrl: m.hasIcon ? `/api/module-icon?id=${encodeURIComponent(m.id)}` : undefined,
      usable: !readOnly || m.readOnly.length > 0,
    }));
  }

  private moduleTokenFor(sessionHash: string, moduleId: string): string {
    for (const [token, rec] of this.moduleTokens) {
      if (rec.sessionHash === sessionHash && rec.moduleId === moduleId) {
        rec.lastUsedAt = Date.now();
        return token;
      }
    }
    const token = crypto.randomBytes(24).toString('hex');
    this.moduleTokens.set(token, { moduleId, sessionHash, lastUsedAt: Date.now() });
    return token;
  }

  /** Module id a view token opens, or null (unknown, idle too long, or its pairing is gone). */
  private moduleForToken(token: string): string | null {
    const rec = this.moduleTokens.get(token);
    if (!rec) return null;
    const now = Date.now();
    let live = now - rec.lastUsedAt < MODULE_TOKEN_IDLE_MS;
    if (live && rec.sessionHash) {
      const s = this.getDeviceSessions().find((d) => d.id === rec.sessionHash);
      live = Boolean(s && s.expiresAt > now);
    }
    if (!live) {
      this.moduleTokens.delete(token);
      return null;
    }
    rec.lastUsedAt = now;
    return rec.moduleId;
  }

  /** GET /m/<token>/<path>: a mobile module's files, sandboxed (see mobileShim.ts). */
  private serveModuleFile(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): void {
    const notFound = () => {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('Not found');
    };
    const method = req.method || 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405);
      res.end();
      return;
    }
    const m = /^\/m\/([0-9a-f]{48})\/(.*)$/.exec(pathname);
    const host = this.moduleHost;
    const moduleId = m && host ? this.moduleForToken(m[1]) : null;
    if (!m || !host || !moduleId) return notFound();
    let rel: string;
    try {
      rel = decodeURIComponent(m[2]);
    } catch {
      return notFound();
    }
    const base: Record<string, string> = {
      'Cache-Control': 'no-cache',
      // The page runs with an opaque origin: its scripts/fetches to its own files are cross-origin.
      'Access-Control-Allow-Origin': '*',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    };
    if (rel === MOBILE_SHIM_FILE) {
      const body = mobileShimSource({ moduleId, theme: host.currentTheme() });
      res.writeHead(200, { ...base, 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(method === 'HEAD' ? undefined : body);
      return;
    }
    const file = rel && !rel.endsWith('/') ? host.mobileFile(moduleId, rel) : null;
    let stat: fs.Stats | undefined;
    try {
      stat = file ? fs.statSync(file) : undefined;
    } catch {
      stat = undefined;
    }
    if (!file || !stat || !stat.isFile()) return notFound();
    const ext = path.extname(file).toLowerCase();
    const type = MIME_TYPES[ext] || 'application/octet-stream';
    if (ext === '.html' || ext === '.htm') {
      const html = injectMobileShim(fs.readFileSync(file, 'utf8'), `/m/${m[1]}/${MOBILE_SHIM_FILE}`);
      res.writeHead(200, {
        ...base,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': MOBILE_MODULE_CSP,
      });
      res.end(method === 'HEAD' ? undefined : html);
      return;
    }
    const headers: Record<string, string> = { ...base, 'Content-Type': type, 'Content-Length': String(stat.size) };
    // Never let a module file run as a page in the bridge origin.
    if (ext === '.svg' || type === 'application/octet-stream') headers['Content-Security-Policy'] = 'sandbox';
    res.writeHead(200, headers);
    if (method === 'HEAD') res.end();
    else pipeFile(res, file);
  }

  /** Module messages from the phone app ("mod:*" over its authenticated socket). */
  private handleModuleMessage(meta: ClientSocketMeta, msg: Record<string, unknown>, send: (p: unknown) => void): void {
    const req = typeof msg.req === 'number' ? msg.req : 0;
    const reply = (ok: boolean, valueOrError: unknown) =>
      send(ok ? { type: 'mod:result', req, ok, value: valueOrError } : { type: 'mod:result', req, ok, error: String(valueOrError) });
    const host = this.moduleHost;
    if (!host) {
      if (req) reply(false, 'Modules are not available.');
      return;
    }
    const readOnly = this.getRemoteSettings().readOnly;
    const view = typeof msg.view === 'number' ? msg.view : NaN;
    const viewModule = meta.moduleViews.get(view);

    switch (msg.type) {
      case 'mod:open': {
        const id = typeof msg.id === 'string' ? msg.id : '';
        const info = host.listMobile().find((x) => x.id === id);
        if (!info) return reply(false, 'This module is not available on the phone.');
        if (readOnly && !info.readOnly.length) {
          return reply(false, 'Remote Access is in Read-Only mode, and this module needs full control.');
        }
        if (meta.moduleViews.size >= MAX_MODULE_VIEWS_PER_SOCKET) return reply(false, 'Too many module views are open.');
        let viewerId: number | null = null;
        viewerId = host.attachRemoteViewer(id, (m) => this.forwardToViewer(meta, viewerId, m));
        if (viewerId === null) return reply(false, 'This module is not available on the phone.');
        meta.moduleViews.set(viewerId, id);
        const token = this.moduleTokenFor(meta.sessionHash, id);
        const entry = info.entry.split('/').map(encodeURIComponent).join('/');
        return reply(true, { view: viewerId, url: `/m/${token}/${entry}`, title: info.title });
      }
      case 'mod:loaded':
        if (viewModule) host.remoteViewerLoaded(viewModule, view);
        return;
      case 'mod:close':
        if (viewModule) {
          meta.moduleViews.delete(view);
          host.detachRemoteViewer(viewModule, view);
        }
        return;
      case 'mod:invoke':
      case 'mod:send': {
        const channel = typeof msg.channel === 'string' ? msg.channel : '';
        const args = Array.isArray(msg.args) ? msg.args : [];
        const isInvoke = msg.type === 'mod:invoke';
        if (!viewModule) return isInvoke ? reply(false, 'This module view is closed.') : undefined;
        if (!channel || channel.length > 256) return isInvoke ? reply(false, 'Invalid channel.') : undefined;
        if (readOnly) {
          const info = host.listMobile().find((x) => x.id === viewModule);
          if (!info || !readOnlyAllows(info.readOnly, channel, args)) {
            return isInvoke ? reply(false, 'Remote Access is in Read-Only mode.') : undefined;
          }
        }
        if (!isInvoke) {
          host.remoteSend(viewModule, view, channel, args);
          return;
        }
        host.remoteInvoke(viewModule, view, channel, args).then(
          (value) => reply(true, value === undefined ? null : value),
          (err) => reply(false, (err as Error)?.message || String(err))
        );
        return;
      }
      default:
        return;
    }
  }

  private forwardToViewer(meta: ClientSocketMeta, view: number | null, m: RemoteViewerMessage): void {
    if (view === null) return;
    if (m.t === 'closed') meta.moduleViews.delete(view);
    const ws = meta.ws;
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > MAX_WS_BUFFERED) {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
      return;
    }
    let raw: string;
    try {
      raw = JSON.stringify({ type: 'mod:msg', view, msg: m });
    } catch {
      return; // not JSON-serialisable: the PC tab gets it, the phone can't
    }
    try {
      ws.send(raw);
    } catch {
      // ignore
    }
  }

  private broadcastJson(payload: unknown): void {
    if (this.clients.size === 0) return;
    const raw = JSON.stringify(payload);
    for (const c of this.clients.values()) this.sendRaw(c, raw);
  }

  private sendRaw(c: ClientSocketMeta, raw: string): void {
    if (c.ws.readyState !== WebSocket.OPEN) return;
    // Backpressure: a phone that can't keep up must not grow main-process memory forever.
    if (c.ws.bufferedAmount > MAX_WS_BUFFERED) {
      try {
        c.ws.terminate();
      } catch {
        // ignore
      }
      return;
    }
    try {
      c.ws.send(raw);
    } catch {
      // ignore send errors
    }
  }

  private readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      req.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > 2 * 1024 * 1024) {
          reject(new Error('Request body too large'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        try {
          const text = Buffer.concat(chunks).toString('utf8');
          const parsed = text ? (JSON.parse(text) as unknown) : {};
          resolve(
            parsed && typeof parsed === 'object' && !Array.isArray(parsed)
              ? (parsed as Record<string, unknown>)
              : {}
          );
        } catch {
          reject(new Error('Invalid JSON body'));
        }
      });
      req.on('error', reject);
    });
  }

  private makeSetCookieHeader(req: http.IncomingMessage, sessionId: string, maxAgeSec: number): string {
    // Forwarded-proto headers only count when the request really came through local cloudflared.
    const cfg = this.getRemoteSettings();
    const viaTunnel = cfg.mode !== 'lan' && isLoopbackAddress(req.socket.remoteAddress);
    const isHttps =
      viaTunnel && (req.headers['x-forwarded-proto'] === 'https' || Boolean(req.headers['cf-ray']));
    return `vice_session=${sessionId}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}${
      isHttps ? '; Secure' : ''
    }`;
  }

  private isJsonRequest(req: http.IncomingMessage): boolean {
    const ct = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    return ct === 'application/json';
  }

  private sendJson(res: http.ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  }

  private async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    distDir: string
  ): Promise<void> {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;
    const ip = this.getClientIp(req);
    const cfg = this.getRemoteSettings();
    const method = req.method || 'GET';

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');

    // CSRF guard for every state-changing request (rpc, upload, pairing/login).
    if (method !== 'GET' && method !== 'HEAD' && !this.isAllowedOrigin(req, false)) {
      this.sendJson(res, 403, { ok: false, error: 'Cross-origin request rejected.' });
      return;
    }

    // Public PWA assets (non-sensitive icons/manifest)
    if (pathname === '/manifest.json') {
      res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8' });
      res.end(
        JSON.stringify({
          name: 'Vice',
          short_name: 'Vice',
          start_url: '/',
          display: 'standalone',
          background_color: '#0d0e11',
          theme_color: '#0d0e11',
          icons: [{ src: '/icon.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }],
        })
      );
      return;
    }

    if (pathname === '/icon.png') {
      const iconPath = this.getIconPngPath();
      if (iconPath) {
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
        pipeFile(res, iconPath);
        return;
      }
      res.writeHead(404);
      res.end();
      return;
    }

    if (pathname === '/api/health') {
      this.sendJson(res, 200, { ok: true, app: 'vice' });
      return;
    }

    // Mobile module pages: authorised by their view token (the sandboxed page sends no cookie).
    if (pathname.startsWith('/m/')) {
      this.serveModuleFile(req, res, pathname);
      return;
    }

    // Pairing via QR code query param: GET /?pair=<one-time code>.
    // The permanent master token is only accepted here from a direct loopback request.
    const pairParam = urlObj.searchParams.get('pair');
    if (pathname === '/' && pairParam) {
      if (this.isRateLimited(ip)) {
        res.writeHead(429, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(renderLoginHtml('Too many attempts. Wait 5 minutes and try again.'));
        return;
      }
      const ok =
        this.consumePairingCode(pairParam) ||
        (this.isDirectLoopback(req) && safeEqual(pairParam.trim(), cfg.authToken));
      if (ok) {
        const { rawId, maxAgeSec } = this.createDeviceSession(req);
        res.writeHead(302, {
          'Set-Cookie': this.makeSetCookieHeader(req, rawId, maxAgeSec),
          'Cache-Control': 'no-store',
          Location: '/',
        });
        res.end();
        return;
      }
      this.recordFailure(ip);
      res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(renderLoginHtml('This pairing QR code was already used or has expired. Show a fresh QR in Vice on your PC.'));
      return;
    }

    // Manual pairing from the login form: POST /api/pair { token: <one-time code> }.
    // (Master token only from a direct loopback request.) Rate-limited per client IP.
    if (pathname === '/api/pair' && method === 'POST') {
      if (this.isRateLimited(ip)) {
        this.sendJson(res, 429, { ok: false, error: 'Too many failed attempts. Wait 5 minutes.' });
        return;
      }
      if (!this.isJsonRequest(req)) {
        this.sendJson(res, 415, { ok: false, error: 'Expected application/json.' });
        return;
      }
      const body = await this.readJsonBody(req);
      const token = typeof body.token === 'string' ? body.token.trim() : '';
      const ok =
        Boolean(token) &&
        (this.consumePairingCode(token) ||
          (this.isDirectLoopback(req) && safeEqual(token, cfg.authToken)));
      if (ok) {
        const { rawId, maxAgeSec } = this.createDeviceSession(req);
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          'Set-Cookie': this.makeSetCookieHeader(req, rawId, maxAgeSec),
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      this.recordFailure(ip);
      this.sendJson(res, 401, { ok: false, error: 'Invalid or expired pairing code.' });
      return;
    }

    if (pathname === '/api/auth/status') {
      const hash = this.authenticate(req);
      this.maybeRefreshDeviceCookie(req, res, hash);
      res.setHeader('Cache-Control', 'no-store');
      this.sendJson(res, 200, {
        authenticated: hash !== null,
        readOnly: cfg.readOnly,
      });
      return;
    }

    // Everything below requires authentication!
    const authHash = this.authenticate(req);
    if (authHash === null) {
      if (req.headers.authorization) {
        // Count Bearer guesses like pairing failures
        if (this.isRateLimited(ip)) {
          this.sendJson(res, 429, { ok: false, error: 'Too many failed attempts. Wait 5 minutes.' });
          return;
        }
        this.recordFailure(ip);
      }
      if (pathname.startsWith('/api/')) {
        this.sendJson(res, 401, { ok: false, error: 'Unauthorized' });
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(renderLoginHtml());
      return;
    }

    // Authenticated media streaming for mobile Preview Tabs (images, video, audio, PDF).
    // Only paths inside the shared roots (session cwds, pinned folders, screenshot dir).
    if (pathname === '/api/media') {
      const wanted = urlObj.searchParams.get('path') || '';
      // shared folders, or a picture Claude made in its scratch folder (shown in the chat)
      const target = pathPolicy.resolveAllowed(wanted) || resolveClaudeScratchImage(wanted);
      let stat: fs.Stats | undefined;
      try {
        stat = target ? fs.statSync(target) : undefined;
      } catch {
        stat = undefined;
      }
      if (!target || !stat) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('File not found');
        return;
      }
      if (!stat.isFile()) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not a file');
        return;
      }
      const ext = path.extname(target).toLowerCase();
      // Markup is never rendered in the bridge origin; everything else runs sandboxed
      // (opaque origin, no scripts) if navigated to directly. <img>/<video>/<audio> still work.
      const contentType = MEDIA_TEXT_EXTS.has(ext)
        ? 'text/plain; charset=utf-8'
        : MIME_TYPES[ext] || 'application/octet-stream';
      const mediaHeaders: Record<string, string> = {
        'Content-Type': contentType,
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Cache-Control': 'no-store',
        'Accept-Ranges': 'bytes',
      };
      // PDF viewers refuse to render inside a CSP-sandboxed document; PDFs can't script the origin.
      if (ext !== '.pdf') mediaHeaders['Content-Security-Policy'] = 'sandbox';
      if (contentType === 'application/octet-stream') {
        mediaHeaders['Content-Disposition'] = 'attachment';
      }
      const size = stat.size;
      const rangeHeader = req.headers.range;
      if (rangeHeader) {
        const m = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHeader).trim());
        if (m && (m[1] || m[2])) {
          let start: number;
          let end: number;
          if (!m[1]) {
            // suffix range: last N bytes
            const suffix = Number(m[2]);
            start = Math.max(0, size - suffix);
            end = size - 1;
            if (!suffix) start = size; // force 416
          } else {
            start = Number(m[1]);
            end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
          }
          if (
            !Number.isSafeInteger(start) ||
            !Number.isSafeInteger(end) ||
            start >= size ||
            start > end
          ) {
            res.writeHead(416, { ...mediaHeaders, 'Content-Range': `bytes */${size}` });
            res.end();
            return;
          }
          res.writeHead(206, {
            ...mediaHeaders,
            'Content-Range': `bytes ${start}-${end}/${size}`,
            'Content-Length': String(end - start + 1),
          });
          pipeFile(res, target, { start, end });
          return;
        }
      }
      res.writeHead(200, { ...mediaHeaders, 'Content-Length': String(size) });
      pipeFile(res, target);
      return;
    }

    // Icons of mobile modules for the phone's module list.
    if (pathname === '/api/module-icon') {
      const icon = this.moduleHost?.mobileIcon(urlObj.searchParams.get('id') || '') || null;
      const ext = icon ? path.extname(icon).toLowerCase() : '';
      if (!icon || !/^\.(png|svg|ico|jpe?g|webp|gif)$/.test(ext) || !fs.existsSync(icon)) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Content-Security-Policy': 'sandbox',
        'Cache-Control': 'private, max-age=300',
      });
      pipeFile(res, icon);
      return;
    }

    // Authenticated mobile image upload -> saves into %TEMP%\vice-screenshots so agent can read it
    if (pathname === '/api/upload' && method === 'POST') {
      if (cfg.readOnly) {
        this.sendJson(res, 403, { ok: false, error: 'Remote Access is in Read-Only mode.' });
        return;
      }
      const uploadType = String(req.headers['content-type'] || '').toLowerCase();
      if (!/^image\//.test(uploadType) && !uploadType.startsWith('application/octet-stream')) {
        this.sendJson(res, 415, { ok: false, error: 'Only image uploads are accepted.' });
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      const MAX_UPLOAD = 15 * 1024 * 1024;
      let tooBig = false;
      await new Promise<void>((resolve, reject) => {
        req.on('data', (c: Buffer) => {
          total += c.length;
          if (total > MAX_UPLOAD) {
            tooBig = true;
            req.destroy();
            resolve();
            return;
          }
          chunks.push(c);
        });
        req.on('end', () => resolve());
        req.on('error', reject);
      });
      if (tooBig) {
        this.sendJson(res, 413, { ok: false, error: 'Image too large (max 15 MB).' });
        return;
      }
      let rawName = String(req.headers['x-file-name'] || 'mobile-upload.png');
      try {
        rawName = decodeURIComponent(rawName);
      } catch {
        // keep raw header
      }
      const extMatch = rawName.toLowerCase().match(/\.(png|jpg|jpeg|webp|gif|bmp)$/);
      const ext = extMatch ? extMatch[0] : '.png';
      const dir = path.join(os.tmpdir(), 'vice-screenshots');
      fs.mkdirSync(dir, { recursive: true });
      const d = new Date();
      const pad = (n: number, len = 2) => String(n).padStart(len, '0');
      const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(
        d.getHours()
      )}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
      const fileName = `mobile-${stamp}-${crypto.randomBytes(4).toString('hex')}${ext}`;
      const filePath = path.join(dir, fileName);
      // 'wx' = never overwrite an existing file (or follow a planted link at that name)
      fs.writeFileSync(filePath, Buffer.concat(chunks), { flag: 'wx' });
      this.sendJson(res, 200, {
        ok: true,
        path: filePath,
        name: fileName,
        mediaUrl: `/api/media?path=${encodeURIComponent(filePath)}`,
      });
      return;
    }

    // Authenticated RPC endpoint mirroring TermDeskAPI
    if (pathname === '/api/rpc' && method === 'POST') {
      if (!this.isJsonRequest(req)) {
        this.sendJson(res, 415, { ok: false, error: 'Expected application/json.' });
        return;
      }
      const body = await this.readJsonBody(req);
      const rpcMethod = String(body.method || '');
      const args = Array.isArray(body.args) ? body.args : [];
      try {
        const result = await this.handleRpc(rpcMethod, args, cfg.readOnly);
        this.sendJson(res, 200, { ok: true, result });
      } catch (err) {
        const msg = (err as Error).message || 'RPC error';
        const status = /read-only|access denied/i.test(msg) ? 403 : 400;
        this.sendJson(res, status, { ok: false, error: msg });
      }
      return;
    }

    // Serve compiled Vite renderer static files (dist/)
    const safeRel = path.normalize(pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, ''));
    let filePath = path.join(distDir, safeRel);
    if (!filePath.startsWith(distDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(distDir, 'index.html');
    }
    if (!fs.existsSync(filePath)) {
      res.writeHead(503, { 'Content-Type': 'text/plain' });
      res.end('Vice renderer bundle not built yet. Run npm run build on PC.');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.html') this.maybeRefreshDeviceCookie(req, res, authHash);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    });
    pipeFile(res, filePath);
  }

  private sanitizeSettingsForRemote(s: AppSettings): AppSettings {
    const { remoteAccess: _stripped, ...safe } = s;
    return { ...safe, webhookUrl: maskSecret(safe.webhookUrl), hostPlatform: process.platform };
  }

  /** Path argument of a remote RPC must resolve inside the shared roots (see pathPolicy). */
  private requireAllowedPath(raw: unknown): string {
    const p = typeof raw === 'string' ? raw : '';
    if (!pathPolicy.resolveAllowed(p)) {
      throw new Error('Access denied: path is outside the folders shared with Remote Access.');
    }
    return p;
  }

  private requireSafeRepoRelPath(cwd: string, raw: unknown): string {
    const rel = typeof raw === 'string' ? raw : '';
    const normalized = path.normalize(rel);
    if (
      !rel ||
      rel.includes('\0') ||
      path.isAbsolute(rel) ||
      /^[\\/]/.test(rel) ||
      normalized === '..' ||
      normalized.startsWith(`..${path.sep}`) ||
      isSecretPath(path.join(cwd, normalized))
    ) {
      throw new Error('Access denied: invalid file path.');
    }
    return rel;
  }

  private async handleRpc(method: string, args: unknown[], readOnly: boolean): Promise<unknown> {
    const requireWrite = () => {
      if (readOnly) throw new Error('Remote Access is in Read-Only mode.');
    };

    switch (method) {
      case 'getSettings':
        return this.sanitizeSettingsForRemote(this.settingsStore.get());
      case 'updateSettings': {
        requireWrite();
        const patch = (args[0] || {}) as Partial<AppSettings>;
        // Never allow remote client to touch remoteAccess, shellPath, or CLI binary paths
        const safePatch: Partial<AppSettings> = {};
        if (typeof patch.fontSize === 'number') safePatch.fontSize = patch.fontSize;
        if (typeof patch.theme === 'string') safePatch.theme = patch.theme;
        if (typeof patch.smoothCursor === 'boolean') safePatch.smoothCursor = patch.smoothCursor;
        return this.sanitizeSettingsForRemote(this.settingsStore.update(safePatch));
      }
      case 'setActiveProfile':
        requireWrite();
        return this.sanitizeSettingsForRemote(
          this.settingsStore.setActiveProfile(String(args[0] || ''))
        );
      case 'scanHistory':
        return scanAllHistory(this.settingsStore.get());
      case 'getGitStatus': {
        const cwd = String(args[0] || '');
        if (!pathPolicy.resolveAllowed(cwd)) return { isRepo: false };
        return getGitStatus(cwd, Boolean(args[1]));
      }
      case 'checkTools':
        return this.ptyManager.checkTools();
      case 'listSessions':
        return this.ptyManager.listSessions();
      case 'createSession':
        requireWrite();
        // Installing programs is decided at the PC, not from a phone
        return this.ptyManager.createSession({ ...(args[0] as CreateSessionRequest), installTool: undefined });
      case 'renameSession':
        requireWrite();
        return this.ptyManager.renameSession(String(args[0] || ''), String(args[1] || ''));
      case 'killSession':
        requireWrite();
        this.ptyManager.kill(String(args[0] || ''));
        return null;
      case 'restartSession':
        requireWrite();
        return this.ptyManager.restart(String(args[0] || ''));
      case 'getSessionBuffer':
        return this.ptyManager.getBuffer(String(args[0] || ''));
      case 'getCleanTranscript':
        return this.ptyManager.getCleanTranscript(String(args[0] || ''));
      case 'getSessionFeed':
        return buildSessionFeed(String(args[0] || ''), this.ptyManager, this.settingsStore, true);
      case 'inspectLocalFile':
        return this.inspectFileForRemote(
          String(args[0] || ''),
          typeof args[1] === 'string' ? args[1] : undefined
        );
      case 'getGitDiffSummary':
        return getGitDiffSummary(this.requireAllowedPath(String(args[0] || '')));
      case 'getGitFileDiff': {
        const cwd = this.requireAllowedPath(String(args[0] || ''));
        const rel = this.requireSafeRepoRelPath(cwd, String(args[1] || ''));
        return getGitFileDiff(cwd, rel, Boolean(args[2]));
      }
      case 'gitListWorktrees':
        return gitListWorktrees(this.requireAllowedPath(String(args[0] || '')));
      case 'getSessionChatId':
        return this.ptyManager.getSessionChatId(String(args[0] || ''));
      case 'getSessionContextUsage':
        return getSessionContextUsage(String(args[0] || ''), this.ptyManager, this.settingsStore);
      case 'getDailyUsageSummary':
        return getDailyUsageSummary(this.settingsStore, Boolean(args[0]));
      case 'listProjectDir': {
        const dir = String(args[0] || '');
        if (!pathPolicy.resolveAllowed(dir)) return [];
        const root =
          typeof args[1] === 'string' && pathPolicy.resolveAllowed(args[1]) ? args[1] : undefined;
        return listProjectDir(dir, root);
      }
      case 'searchProjectFiles': {
        const root = String(args[0] || '');
        if (!pathPolicy.resolveAllowed(root)) return [];
        return searchProjectFiles(root, String(args[1] || ''));
      }
      case 'listMobileModules':
        return this.listMobileModules(readOnly);
      case 'searchHistoryFullText':
        return searchHistoryFullText(
          this.settingsStore.get(),
          String(args[0] || ''),
          typeof args[1] === 'string' ? args[1] : null
        );
      default:
        throw new Error(`Unsupported remote RPC method: ${method}`);
    }
  }

  private inspectFileForRemote(rawPath: string, baseCwd?: string): FileInspectResult {
    const { cleanPath, line } = parsePathAndLine(rawPath);
    let resolved = cleanPath;
    if (resolved && !path.isAbsolute(resolved) && baseCwd && path.isAbsolute(baseCwd)) {
      resolved = path.resolve(baseCwd, resolved);
    } else if (resolved) {
      resolved = path.normalize(resolved);
    }

    // Only files inside the shared roots (session cwds, pinned folders, screenshot dir);
    // secrets (credentials, Vice settings, ssh keys) and UNC/device paths are refused.
    const allowed = resolved ? pathPolicy.resolveAllowed(resolved) : null;
    if (resolved && !allowed && fs.existsSync(resolved)) {
      return {
        ok: false,
        error: `Access denied: ${resolved} is outside the folders shared with Remote Access.`,
        path: resolved,
        name: path.basename(resolved),
        ext: getFileExtension(resolved),
        kind: 'unsupported',
        size: 0,
        mtimeMs: 0,
        line,
      };
    }
    if (!resolved || !allowed || !fs.existsSync(allowed)) {
      return {
        ok: false,
        error: `File not found: ${resolved || rawPath}`,
        path: resolved || rawPath,
        name: path.basename(resolved || rawPath),
        ext: getFileExtension(resolved || rawPath),
        kind: 'unsupported',
        size: 0,
        mtimeMs: 0,
        line,
      };
    }

    const stat = fs.statSync(allowed);
    const name = path.basename(resolved);
    const ext = getFileExtension(resolved);
    const kind = classifyFileKind(resolved, stat.isDirectory());

    const result: FileInspectResult = {
      ok: true,
      path: resolved,
      name,
      ext,
      kind,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      line,
    };

    if (kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'pdf') {
      result.mediaUrl = `/api/media?path=${encodeURIComponent(resolved)}&v=${Math.round(stat.mtimeMs)}`;
    } else if (kind === 'markdown' || kind === 'code' || kind === 'text') {
      if (stat.size <= MAX_TEXT_PREVIEW_BYTES) {
        result.textContent = fs.readFileSync(allowed, 'utf8');
        result.truncated = false;
      } else {
        const fd = fs.openSync(allowed, 'r');
        try {
          const buf = Buffer.alloc(MAX_TEXT_PREVIEW_BYTES);
          const bytesRead = fs.readSync(fd, buf, 0, MAX_TEXT_PREVIEW_BYTES, 0);
          result.textContent = buf.subarray(0, bytesRead).toString('utf8');
          result.truncated = true;
        } finally {
          fs.closeSync(fd);
        }
      }
    }
    return result;
  }
}
