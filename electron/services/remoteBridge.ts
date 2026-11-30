import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { app } from 'electron';
import { WebSocket, WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import { createDefaultRemoteSettings, type SettingsStore } from './settingsStore';
import type { PtyManager } from './ptyManager';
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
import {
  classifyFileKind,
  getFileExtension,
  parsePathAndLine,
} from '../../src/shared/filePreview';
import type {
  AppSettings,
  CreateSessionRequest,
  FileInspectResult,
  RemoteAccessSettings,
  RemoteAccessStatus,
  RemoteDeviceInfo,
} from '../../src/shared/types';

interface ClientSocketMeta {
  id: string;
  ws: WebSocket;
  userAgent: string;
  ip: string;
  connectedAt: number;
  lastSeenAt: number;
  alive: boolean;
}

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

const MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024;
const CLOUDFLARED_WIN_URL =
  'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe';

function parseCookies(cookieHeader?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function computeSessionCookie(authToken: string): string {
  return crypto.createHmac('sha256', authToken).update('vice-remote-session-v1').digest('hex');
}

function detectLanIp(): string | undefined {
  const nets = os.networkInterfaces();
  let tailscaleIp: string | undefined;
  let privateIp: string | undefined;

  for (const [name, list] of Object.entries(nets)) {
    if (!list) continue;
    for (const addr of list) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (addr.address.startsWith('100.') || /tailscale/i.test(name)) {
        tailscaleIp = tailscaleIp || addr.address;
      } else if (
        addr.address.startsWith('192.168.') ||
        addr.address.startsWith('10.') ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(addr.address)
      ) {
        privateIp = privateIp || addr.address;
      }
    }
  }
  return privateIp || tailscaleIp;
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
      const out = execFileSync('where.exe', ['cloudflared'], {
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
    try {
      const out = execFileSync('which', ['cloudflared'], { encoding: 'utf8', timeout: 2500 }).trim();
      if (out && fs.existsSync(out)) return out;
    } catch {
      // not in PATH
    }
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
    <p>Scan the QR code in Vice on your PC, or paste the Pairing Token below to connect to your live terminals.</p>
    <form id="pairForm">
      <label for="token">Pairing Token</label>
      <input id="token" name="token" type="password" autocomplete="off" placeholder="Paste pairing token..." required />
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
          errEl.textContent = data.error || 'Invalid pairing token.';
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
  private ptyBatch = new Map<string, { data: string; seq: number }>();
  private failedAttempts = new Map<string, { count: number; resetAt: number }>();

  private running = false;
  private starting = false;
  private publicUrl: string | undefined;
  private qrDataUrl: string | undefined;
  private lastError: string | undefined;
  private logs: string[] = [];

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

  private async refreshQr(): Promise<void> {
    const cfg = this.getRemoteSettings();
    const baseUrl = this.publicUrl || (cfg.mode === 'lan' ? this.getLanUrl() : undefined);
    if (!baseUrl) {
      this.qrDataUrl = undefined;
      return;
    }
    const pairingUrl = `${baseUrl.replace(/\/+$/, '')}/?pair=${encodeURIComponent(cfg.authToken)}`;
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

  private getLanUrl(): string | undefined {
    const cfg = this.getRemoteSettings();
    const ip = detectLanIp();
    return ip ? `http://${ip}:${cfg.port}` : undefined;
  }

  async getStatus(): Promise<RemoteAccessStatus> {
    const cfg = this.getRemoteSettings();
    const cfPath = findCloudflaredBinary();
    const lanUrl = this.getLanUrl();
    const activeUrl =
      this.publicUrl || (this.running && cfg.mode === 'lan' ? lanUrl : undefined);
    const pairingUrl = activeUrl
      ? `${activeUrl.replace(/\/+$/, '')}/?pair=${encodeURIComponent(cfg.authToken)}`
      : undefined;

    return {
      running: this.running,
      starting: this.starting,
      mode: cfg.mode,
      port: cfg.port,
      localUrl: `http://127.0.0.1:${cfg.port}`,
      lanUrl,
      publicUrl: activeUrl,
      pairingUrl,
      qrDataUrl: this.qrDataUrl,
      authToken: cfg.authToken,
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
      })),
      error: this.lastError,
      logs: [...this.logs],
    };
  }

  async updateSettings(patch: Partial<RemoteAccessSettings>): Promise<RemoteAccessStatus> {
    const cur = this.getRemoteSettings();
    const next: RemoteAccessSettings = {
      ...cur,
      ...patch,
      port: Math.max(1024, Math.min(65535, Number(patch.port ?? cur.port) || 4789)),
      namedTunnelToken: (patch.namedTunnelToken ?? cur.namedTunnelToken).trim(),
      namedPublicUrl: (patch.namedPublicUrl ?? cur.namedPublicUrl).trim(),
    };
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
    this.settingsStore.update({
      remoteAccess: { ...cur, authToken: nextToken },
    });
    // Disconnect every currently connected device immediately
    for (const c of this.clients.values()) {
      try {
        c.ws.close(4001, 'Token rotated');
      } catch {
        // ignore
      }
    }
    this.clients.clear();
    await this.refreshQr();
    this.pushLog('Pairing token rotated; all active remote sessions revoked.');
    const st = await this.getStatus();
    this.emit('status', st);
    return st;
  }

  async disconnectDevice(deviceId?: string): Promise<RemoteAccessStatus> {
    if (!deviceId) {
      for (const c of this.clients.values()) {
        try {
          c.ws.close(4002, 'Disconnected by host');
        } catch {
          // ignore
        }
      }
      this.clients.clear();
      this.pushLog('All remote devices disconnected.');
    } else {
      const target = this.clients.get(deviceId);
      if (target) {
        try {
          target.ws.close(4002, 'Disconnected by host');
        } catch {
          // ignore
        }
        this.clients.delete(deviceId);
        this.pushLog(`Disconnected device ${target.userAgent} (${target.ip}).`);
      }
    }
    const st = await this.getStatus();
    this.emit('status', st);
    return st;
  }

  async installCloudflared(): Promise<{ ok: boolean; path?: string; error?: string }> {
    const targetPath = getManagedCloudflaredPath();
    try {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      this.pushLog('Downloading official cloudflared binary from GitHub Releases...');
      this.emitStatus();

      const res = await fetch(CLOUDFLARED_WIN_URL, { redirect: 'follow' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} downloading cloudflared`);
      }
      const arrBuf = await res.arrayBuffer();
      const tmpPath = `${targetPath}.download`;
      fs.writeFileSync(tmpPath, Buffer.from(arrBuf));
      fs.renameSync(tmpPath, targetPath);

      this.pushLog(`cloudflared installed at ${targetPath}`);
      this.lastError = undefined;
      this.emitStatus();
      return { ok: true, path: targetPath };
    } catch (err) {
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
    const cfg = this.getRemoteSettings();
    this.starting = true;
    this.lastError = undefined;
    this.publicUrl = undefined;
    this.qrDataUrl = undefined;
    this.logs = [];
    this.emitStatus();

    try {
      if (cfg.mode !== 'lan') {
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

      if (cfg.mode === 'lan') {
        this.publicUrl = this.getLanUrl() || `http://127.0.0.1:${cfg.port}`;
        await this.refreshQr();
        this.running = true;
        this.starting = false;
        this.pushLog(`Local LAN/Tailscale bridge ready at ${this.publicUrl}`);
      } else {
        await this.startCloudflaredTunnel(cfg);
        await this.refreshQr();
        this.running = true;
        this.starting = false;
      }
    } catch (err) {
      this.lastError = (err as Error).message;
      this.pushLog(`Start failed: ${this.lastError}`);
      await this.stopInternal();
      this.starting = false;
    }

    const st = await this.getStatus();
    this.emit('status', st);
    return st;
  }

  async stop(): Promise<RemoteAccessStatus> {
    this.pushLog('Stopping Remote Access...');
    await this.stopInternal();
    this.lastError = undefined;
    const st = await this.getStatus();
    this.emit('status', st);
    return st;
  }

  private async stopInternal(): Promise<void> {
    this.running = false;
    this.starting = false;
    this.publicUrl = undefined;
    this.qrDataUrl = undefined;

    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.ptyBatch.clear();

    for (const c of this.clients.values()) {
      try {
        c.ws.close(1001, 'Remote access stopped');
      } catch {
        // ignore
      }
    }
    this.clients.clear();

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
      try {
        this.wss.close();
      } catch {
        // ignore
      }
      this.wss = null;
    }

    if (this.server) {
      const srv = this.server;
      this.server = null;
      await new Promise<void>((resolve) => {
        try {
          srv.close(() => resolve());
        } catch {
          resolve();
        }
      });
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

  private isAuthenticatedRequest(req: http.IncomingMessage): boolean {
    const cfg = this.getRemoteSettings();
    const expectedCookie = computeSessionCookie(cfg.authToken);
    const cookies = parseCookies(req.headers.cookie);
    if (cookies.vice_session && safeEqual(cookies.vice_session, expectedCookie)) {
      return true;
    }
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim();
      if (token && safeEqual(token, cfg.authToken)) return true;
    }
    return false;
  }

  private getClientIp(req: http.IncomingMessage): string {
    const cfIp = req.headers['cf-connecting-ip'];
    if (typeof cfIp === 'string' && cfIp.trim()) return cfIp.trim();
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
    return req.socket.remoteAddress || 'unknown';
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
      this.failedAttempts.set(ip, { count: 1, resetAt: now + 5 * 60 * 1000 });
    } else {
      rec.count += 1;
    }
  }

  private async startHttpServer(cfg: RemoteAccessSettings): Promise<void> {
    const host = cfg.mode === 'lan' ? '0.0.0.0' : '127.0.0.1';
    const distDir = this.getRendererDistDir();

    const server = http.createServer((req, res) => {
      this.handleHttpRequest(req, res, distDir).catch((err) => {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: (err as Error).message }));
        }
      });
    });

    const wss = new WebSocketServer({ noServer: true });

    server.on('upgrade', (req, socket, head) => {
      try {
        const u = new URL(req.url || '/', 'http://127.0.0.1');
        if (u.pathname !== '/ws') {
          socket.destroy();
          return;
        }
        if (!this.isAuthenticatedRequest(req)) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          this.handleWsConnection(ws, req);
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

    this.server = server;
    this.wss = wss;
    this.pushLog(`HTTP/WS bridge listening on ${host}:${cfg.port}`);

    // 25s heartbeat keeps Cloudflare Tunnel WebSockets alive indefinitely
    this.heartbeatTimer = setInterval(() => {
      for (const [id, client] of this.clients.entries()) {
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

  private async startCloudflaredTunnel(cfg: RemoteAccessSettings): Promise<void> {
    const cfBin = findCloudflaredBinary();
    if (!cfBin) throw new Error('cloudflared binary not found.');

    // Use HTTP/2 over TCP 443 instead of UDP QUIC (port 7844) which many ISPs/firewalls block,
    // causing Cloudflare Error 1033.
    const args =
      cfg.mode === 'named'
        ? ['tunnel', '--no-autoupdate', '--protocol', 'http2', 'run', '--token', cfg.namedTunnelToken]
        : [
            'tunnel',
            '--no-autoupdate',
            '--protocol',
            'http2',
            '--url',
            `http://127.0.0.1:${cfg.port}`,
          ];

    this.pushLog(
      cfg.mode === 'named'
        ? 'Starting Cloudflare Named Tunnel (HTTP/2)...'
        : 'Starting Cloudflare Quick Tunnel (HTTP/2)...'
    );

    const proc = spawn(cfBin, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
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
        } else if (this.running) {
          this.pushLog(`cloudflared exited (code ${code ?? -1}).`);
          this.lastError = `Cloudflare tunnel disconnected (exit ${code ?? -1}).`;
          this.running = false;
          this.publicUrl = undefined;
          this.emitStatus();
        }
      });
    });
  }

  private handleWsConnection(ws: WebSocket, req: http.IncomingMessage): void {
    const id = `dev-${crypto.randomBytes(6).toString('hex')}`;
    const ip = this.getClientIp(req);
    const userAgent = shortUserAgent(String(req.headers['user-agent'] || ''));
    const now = Date.now();

    const meta: ClientSocketMeta = {
      id,
      ws,
      userAgent,
      ip,
      connectedAt: now,
      lastSeenAt: now,
      alive: true,
    };
    this.clients.set(id, meta);
    this.pushLog(`Device connected: ${userAgent} (${ip})`);
    this.emitStatus();

    const cfg = this.getRemoteSettings();
    ws.send(
      JSON.stringify({
        type: 'remote:meta',
        readOnly: cfg.readOnly,
        deviceId: id,
      })
    );

    ws.on('pong', () => {
      meta.alive = true;
      meta.lastSeenAt = Date.now();
    });

    ws.on('message', (raw) => {
      meta.alive = true;
      meta.lastSeenAt = Date.now();
      try {
        const msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
        const curCfg = this.getRemoteSettings();
        if (msg.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
          return;
        }
        if (msg.type === 'pty:write') {
          if (curCfg.readOnly) return;
          if (typeof msg.sessionId === 'string' && typeof msg.data === 'string') {
            this.ptyManager.write(msg.sessionId, msg.data);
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
      this.clients.delete(id);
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
      this.broadcastJson({
        type: 'pty:data',
        sessionId,
        data: chunk.data,
        seq: chunk.seq,
      });
    }
  }

  private broadcastJson(payload: unknown): void {
    if (this.clients.size === 0) return;
    const raw = JSON.stringify(payload);
    for (const c of this.clients.values()) {
      if (c.ws.readyState === WebSocket.OPEN) {
        try {
          c.ws.send(raw);
        } catch {
          // ignore send errors
        }
      }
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
          resolve(text ? (JSON.parse(text) as Record<string, unknown>) : {});
        } catch {
          reject(new Error('Invalid JSON body'));
        }
      });
      req.on('error', reject);
    });
  }

  private makeSetCookieHeader(req: http.IncomingMessage, authToken: string): string {
    const val = computeSessionCookie(authToken);
    const isHttps =
      req.headers['x-forwarded-proto'] === 'https' ||
      Boolean(req.headers['cf-ray']);
    return `vice_session=${val}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${
      isHttps ? '; Secure' : ''
    }`;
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

    // Public PWA assets (non-sensitive icons/manifest)
    if (pathname === '/manifest.json') {
      res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8' });
      res.end(
        JSON.stringify({
          name: 'Vice Terminal',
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
        fs.createReadStream(iconPath).pipe(res);
        return;
      }
      res.writeHead(404);
      res.end();
      return;
    }

    if (pathname === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, app: 'vice' }));
      return;
    }

    // Pairing via QR code query param: GET /?pair=<token>
    const pairParam = urlObj.searchParams.get('pair');
    if (pathname === '/' && pairParam) {
      if (this.isRateLimited(ip)) {
        res.writeHead(429, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(renderLoginHtml('Too many attempts. Wait 5 minutes and try again.'));
        return;
      }
      if (safeEqual(pairParam.trim(), cfg.authToken)) {
        res.writeHead(302, {
          'Set-Cookie': this.makeSetCookieHeader(req, cfg.authToken),
          Location: '/',
        });
        res.end();
        return;
      }
      this.recordFailure(ip);
      res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(renderLoginHtml('Invalid or expired pairing QR code.'));
      return;
    }

    // Manual token pairing: POST /api/pair
    if (pathname === '/api/pair' && req.method === 'POST') {
      if (this.isRateLimited(ip)) {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Too many failed attempts. Wait 5 minutes.' }));
        return;
      }
      const body = await this.readJsonBody(req);
      const token = typeof body.token === 'string' ? body.token.trim() : '';
      if (token && safeEqual(token, cfg.authToken)) {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': this.makeSetCookieHeader(req, cfg.authToken),
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      this.recordFailure(ip);
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Invalid pairing token.' }));
      return;
    }

    if (pathname === '/api/auth/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          authenticated: this.isAuthenticatedRequest(req),
          readOnly: cfg.readOnly,
        })
      );
      return;
    }

    // Everything below requires authentication!
    if (!this.isAuthenticatedRequest(req)) {
      if (pathname.startsWith('/api/')) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(renderLoginHtml());
      return;
    }

    // Authenticated media streaming for mobile Preview Tabs (images, video, audio, PDF)
    if (pathname === '/api/media') {
      const target = urlObj.searchParams.get('path') || '';
      if (!target || !path.isAbsolute(target) || !fs.existsSync(target)) {
        res.writeHead(404);
        res.end('File not found');
        return;
      }
      const stat = fs.statSync(target);
      if (!stat.isFile()) {
        res.writeHead(400);
        res.end('Not a file');
        return;
      }
      const ext = path.extname(target).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const rangeHeader = req.headers.range;
      if (rangeHeader) {
        const m = rangeHeader.match(/bytes=(\d+)-(\d*)/);
        if (m) {
          const start = Number(m[1]);
          const end = m[2] ? Math.min(Number(m[2]), stat.size - 1) : stat.size - 1;
          res.writeHead(206, {
            'Content-Type': contentType,
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Content-Length': String(end - start + 1),
          });
          fs.createReadStream(target, { start, end }).pipe(res);
          return;
        }
      }
      res.writeHead(200, {
        'Content-Type': contentType,
        'Accept-Ranges': 'bytes',
        'Content-Length': String(stat.size),
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(target).pipe(res);
      return;
    }

    // Authenticated mobile image upload -> saves into %TEMP%\vice-screenshots so agent can read it
    if (pathname === '/api/upload' && req.method === 'POST') {
      if (cfg.readOnly) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Remote Access is in Read-Only mode.' }));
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
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Image too large (max 15 MB).' }));
        return;
      }
      const rawName = String(req.headers['x-file-name'] || 'mobile-upload.png');
      const extMatch = rawName.toLowerCase().match(/\.(png|jpg|jpeg|webp|gif|bmp)$/);
      const ext = extMatch ? extMatch[0] : '.png';
      const dir = path.join(os.tmpdir(), 'vice-screenshots');
      fs.mkdirSync(dir, { recursive: true });
      const d = new Date();
      const pad = (n: number, len = 2) => String(n).padStart(len, '0');
      const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(
        d.getHours()
      )}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
      const fileName = `mobile-${stamp}${ext}`;
      const filePath = path.join(dir, fileName);
      fs.writeFileSync(filePath, Buffer.concat(chunks));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          path: filePath,
          name: fileName,
          mediaUrl: `/api/media?path=${encodeURIComponent(filePath)}`,
        })
      );
      return;
    }

    // Authenticated RPC endpoint mirroring TermDeskAPI
    if (pathname === '/api/rpc' && req.method === 'POST') {
      const body = await this.readJsonBody(req);
      const method = String(body.method || '');
      const args = Array.isArray(body.args) ? body.args : [];
      try {
        const result = await this.handleRpc(method, args, cfg.readOnly);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, result }));
      } catch (err) {
        const msg = (err as Error).message || 'RPC error';
        const status = /read-only/i.test(msg) ? 403 : 400;
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: msg }));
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
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    });
    fs.createReadStream(filePath).pipe(res);
  }

  private sanitizeSettingsForRemote(s: AppSettings): AppSettings {
    const { remoteAccess: _stripped, ...safe } = s;
    return safe;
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
      case 'getGitStatus':
        return getGitStatus(String(args[0] || ''), Boolean(args[1]));
      case 'checkTools':
        return this.ptyManager.checkTools();
      case 'listSessions':
        return this.ptyManager.listSessions();
      case 'createSession':
        requireWrite();
        return this.ptyManager.createSession(args[0] as CreateSessionRequest);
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
        return getGitDiffSummary(String(args[0] || ''));
      case 'getGitFileDiff':
        return getGitFileDiff(String(args[0] || ''), String(args[1] || ''), Boolean(args[2]));
      case 'gitListWorktrees':
        return gitListWorktrees(String(args[0] || ''));
      case 'getSessionContextUsage':
        return getSessionContextUsage(String(args[0] || ''), this.ptyManager, this.settingsStore);
      case 'getDailyUsageSummary':
        return getDailyUsageSummary(this.settingsStore, Boolean(args[0]));
      case 'listProjectDir':
        return listProjectDir(
          String(args[0] || ''),
          typeof args[1] === 'string' ? args[1] : undefined
        );
      case 'searchProjectFiles':
        return searchProjectFiles(String(args[0] || ''), String(args[1] || ''));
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

    if (!resolved || !fs.existsSync(resolved)) {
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

    const stat = fs.statSync(resolved);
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
        result.textContent = fs.readFileSync(resolved, 'utf8');
        result.truncated = false;
      } else {
        const fd = fs.openSync(resolved, 'r');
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
