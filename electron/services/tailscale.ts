import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { systemExe } from './fsUtil';
import { compareVersions, parseVersion } from '../../src/shared/semver';
import type { TailscaleInfo } from '../../src/shared/types';

/**
 * Tailscale integration for Remote Access: the bridge stays bound to 127.0.0.1 and
 * `tailscale serve` publishes it as https://<machine>.<tailnet>.ts.net, reachable only from
 * devices signed in to the same tailnet, with a real Let's Encrypt certificate.
 *
 * Everything here shells out to the official `tailscale` CLI; Vice never talks to the
 * Tailscale coordination server itself.
 */

/** `tailscale serve --bg --https=<port> <target>` syntax appeared in 1.52. */
export const TAILSCALE_MIN_VERSION = '1.52.0';

const STATUS_TIMEOUT_MS = 6000;
/** First-time serve may wait while the user approves HTTPS / Serve in the admin console. */
const SERVE_ENABLE_TIMEOUT_MS = 3 * 60 * 1000;
const SERVE_OFF_TIMEOUT_MS = 8000;

export function findTailscaleBinary(): string | undefined {
  if (process.platform === 'win32') {
    const candidates = [
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe'),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Tailscale', 'tailscale.exe'),
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) return p;
    }
    try {
      const out = execFileSync(systemExe('where.exe'), ['tailscale'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 2500,
      });
      const first = out
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l && /\.exe$/i.test(l) && fs.existsSync(l));
      if (first) return first;
    } catch {
      // not in PATH
    }
    return undefined;
  }
  if (process.platform === 'darwin') {
    const app = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
    if (fs.existsSync(app)) return app;
  }
  try {
    const out = execFileSync('which', ['tailscale'], { encoding: 'utf8', timeout: 2500 }).trim();
    if (out && fs.existsSync(out)) return out;
  } catch {
    // not in PATH
  }
  return undefined;
}

function run(bin: string, args: string[], timeoutMs = STATUS_TIMEOUT_MS): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      { windowsHide: true, timeout: timeoutMs, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const detail = String(stderr || stdout || '').trim().split(/\r?\n/).slice(0, 4).join(' ');
          reject(new Error(detail || err.message));
          return;
        }
        resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
      }
    );
  });
}

function stripDot(name: unknown): string {
  return typeof name === 'string' ? name.replace(/\.$/, '').toLowerCase() : '';
}

/** One probe of the local Tailscale client: install, login, MagicDNS name, HTTPS certs. */
export async function probeTailscale(bin = findTailscaleBinary()): Promise<TailscaleInfo> {
  const info: TailscaleInfo = { installed: Boolean(bin), path: bin, checkedAt: Date.now() };
  if (!bin) return info;

  try {
    const { stdout } = await run(bin, ['version']);
    info.version = stdout.split(/\r?\n/)[0]?.trim() || undefined;
  } catch {
    // old clients without `version` still answer `status`
  }

  let raw: Record<string, unknown>;
  try {
    const { stdout } = await run(bin, ['status', '--json']);
    raw = JSON.parse(stdout) as Record<string, unknown>;
  } catch (err) {
    const msg = (err as Error).message || '';
    info.backendState = 'Stopped';
    info.error = /refused|pipe|connect|not running|failed to connect/i.test(msg)
      ? 'The Tailscale service is not running. Open Tailscale on this PC.'
      : `tailscale status failed: ${msg.slice(0, 200)}`;
    return info;
  }

  info.backendState = typeof raw.BackendState === 'string' ? raw.BackendState : undefined;
  const self = (raw.Self || {}) as Record<string, unknown>;
  info.dnsName = stripDot(self.DNSName) || undefined;
  info.ips = Array.isArray(self.TailscaleIPs)
    ? (self.TailscaleIPs as unknown[]).filter((x): x is string => typeof x === 'string')
    : [];
  const tailnet = (raw.CurrentTailnet || {}) as Record<string, unknown>;
  info.tailnet = typeof tailnet.Name === 'string' ? tailnet.Name : undefined;
  info.magicDns = tailnet.MagicDNSEnabled !== false && Boolean(info.dnsName);
  const certDomains = Array.isArray(raw.CertDomains)
    ? (raw.CertDomains as unknown[]).map(stripDot).filter(Boolean)
    : [];
  info.httpsEnabled = Boolean(info.dnsName && certDomains.includes(info.dnsName));

  const v = parseVersion((info.version || '').split('-')[0]);
  const min = parseVersion(TAILSCALE_MIN_VERSION);
  info.versionOk = !v || !min ? true : compareVersions(v, min) >= 0;

  if (info.backendState === 'NeedsLogin' || info.backendState === 'NoState') {
    info.error = 'Tailscale is signed out. Open Tailscale on this PC and log in.';
  } else if (info.backendState === 'NeedsMachineAuth') {
    info.error = 'This PC is waiting for approval in the Tailscale admin console.';
  } else if (info.backendState && info.backendState !== 'Running') {
    info.error = `Tailscale is not connected (${info.backendState}). Open Tailscale and connect.`;
  } else if (!info.dnsName) {
    info.error = 'MagicDNS is off for this tailnet. Turn it on in the Tailscale admin console (DNS).';
  } else if (!info.versionOk) {
    info.error = `Tailscale ${info.version} is too old for Vice. Update to ${TAILSCALE_MIN_VERSION} or newer.`;
  }
  return info;
}

/** What `tailscale serve` currently does on one HTTPS port of this machine. */
export interface ServePortState {
  /** Port has any serve/funnel config at all. */
  inUse: boolean;
  /** Root handler proxies to exactly `target` (= Vice's own bridge). */
  ours: boolean;
  /** Funnel (public internet) is switched on for this port. */
  funnel: boolean;
  /** Human-readable description of whatever else is configured there. */
  describe?: string;
}

function normTarget(t: unknown): string {
  return typeof t === 'string' ? t.trim().replace(/\/+$/, '').toLowerCase() : '';
}

export async function getServePortState(
  bin: string,
  dnsName: string,
  httpsPort: number,
  target: string
): Promise<ServePortState> {
  const state: ServePortState = { inUse: false, ours: false, funnel: false };
  let raw: Record<string, unknown>;
  try {
    const { stdout } = await run(bin, ['serve', 'status', '--json']);
    const text = stdout.trim();
    raw = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    return state;
  }
  const portKey = String(httpsPort);
  const hostPort = `${dnsName}:${httpsPort}`.toLowerCase();

  const tcp = (raw.TCP || {}) as Record<string, Record<string, unknown>>;
  const tcpEntry = tcp[portKey];
  if (tcpEntry) {
    state.inUse = true;
    if (tcpEntry.TCPForward) state.describe = `TCP forward to ${String(tcpEntry.TCPForward)}`;
  }

  const web = (raw.Web || {}) as Record<string, Record<string, unknown>>;
  for (const [key, cfg] of Object.entries(web)) {
    if (key.toLowerCase() !== hostPort) continue;
    state.inUse = true;
    const handlers = (cfg?.Handlers || {}) as Record<string, Record<string, unknown>>;
    const paths = Object.keys(handlers);
    const root = handlers['/'];
    state.ours = paths.length === 1 && Boolean(root) && normTarget(root.Proxy) === normTarget(target);
    if (!state.ours) {
      state.describe = paths
        .map((p) => {
          const h = handlers[p] || {};
          const what = h.Proxy ? `proxy ${String(h.Proxy)}` : h.Path ? `files ${String(h.Path)}` : 'text';
          return `${p} → ${what}`;
        })
        .join(', ');
    }
  }

  const funnel = (raw.AllowFunnel || {}) as Record<string, unknown>;
  for (const [key, on] of Object.entries(funnel)) {
    if (key.toLowerCase() === hostPort && on === true) state.funnel = true;
  }
  return state;
}

/**
 * Publishes `target` on https://<dnsName>:<httpsPort> (tailnet only, persists in tailscaled).
 * If HTTPS certificates / Serve are not enabled for the tailnet yet, the CLI prints an
 * admin-console link and waits for approval: `onActionUrl` surfaces it so the UI can open it.
 */
export function enableServe(
  bin: string,
  httpsPort: number,
  target: string,
  onActionUrl: (url: string) => void,
  onLine: (line: string) => void,
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('cancelled'));
      return;
    }
    const proc = spawn(bin, ['serve', '--bg', '--yes', `--https=${httpsPort}`, target], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let settled = false;
    let sawUrl = false;
    const onAbort = () => {
      try {
        proc.kill();
      } catch {
        // ignore
      }
      finish(new Error('cancelled'));
    };
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve();
    };
    signal?.addEventListener('abort', onAbort);
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        // ignore
      }
      finish(
        new Error(
          sawUrl
            ? 'Tailscale is waiting for you to enable HTTPS / Serve for this tailnet. Approve it in the browser, then press Start again.'
            : 'Timed out waiting for `tailscale serve`.'
        )
      );
    }, SERVE_ENABLE_TIMEOUT_MS);

    const onData = (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      out += text;
      if (out.length > 16000) out = out.slice(-16000);
      for (const line of text.split(/\r?\n/)) {
        const clean = line.trim();
        if (!clean) continue;
        onLine(clean.slice(0, 200));
        const m = clean.match(/https:\/\/login\.tailscale\.com\/[^\s"'<>]+/i);
        if (m && !sawUrl) {
          sawUrl = true;
          onActionUrl(m[0]);
        }
      }
    };
    proc.stdout?.on('data', onData);
    proc.stderr?.on('data', onData);
    proc.once('error', (err) => finish(err));
    proc.once('exit', (code) => {
      if (code === 0) {
        finish();
        return;
      }
      const lines = out
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const hint = lines.slice(-3).join(' ');
      // `--yes` is unknown to some older 1.5x clients: retry once without it.
      if (/flag provided but not defined: -yes/i.test(out)) {
        enableServeLegacy(bin, httpsPort, target).then(() => finish(), (e) => finish(e as Error));
        return;
      }
      if (/access denied|permission|operator/i.test(out)) {
        finish(
          new Error(
            'Tailscale refused the serve command for this Windows user. Run Vice as the user signed in to Tailscale, or allow it with `tailscale set --operator=<user>`.'
          )
        );
        return;
      }
      finish(new Error(`tailscale serve failed (exit ${code ?? -1}): ${hint || 'no output'}`));
    });
  });
}

async function enableServeLegacy(bin: string, httpsPort: number, target: string): Promise<void> {
  await run(bin, ['serve', '--bg', `--https=${httpsPort}`, target], SERVE_ENABLE_TIMEOUT_MS);
}

/**
 * Removes Vice's handler from tailscaled. The child is detached and unref'd so it still runs
 * when this is called on app quit; the promise resolves when it exits (or after a timeout).
 */
export function disableServe(bin: string, httpsPort: number): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, SERVE_OFF_TIMEOUT_MS);
    try {
      const proc = spawn(bin, ['serve', `--https=${httpsPort}`, 'off'], {
        windowsHide: true,
        stdio: 'ignore',
        detached: true,
      });
      proc.once('error', finish);
      proc.once('exit', finish);
      proc.unref();
    } catch {
      finish();
    }
  });
}

/** https://<dnsName> (port omitted for 443). */
export function tailscaleServeUrl(dnsName: string, httpsPort: number): string {
  return httpsPort === 443 ? `https://${dnsName}` : `https://${dnsName}:${httpsPort}`;
}
