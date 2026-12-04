import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  Power,
  RefreshCw,
  Shield,
  Smartphone,
  Terminal,
  Wifi,
  X,
} from 'lucide-react';
import {
  isMaskedSecret,
  type RemoteAccessStatus,
  type RemoteTunnelMode,
  type TailscaleInfo,
} from '../shared/types';
import './settings.css';

const TAILSCALE_DOWNLOAD_URL = 'https://tailscale.com/download';
const TAILSCALE_DNS_ADMIN_URL = 'https://login.tailscale.com/admin/dns';

/** One line of the Tailscale readiness checklist. */
const CheckRow: React.FC<{ ok: boolean | undefined; label: React.ReactNode; detail?: React.ReactNode }> = ({
  ok,
  label,
  detail,
}) => (
  <div className="remote-ts-check">
    {ok ? (
      <Check size={13} color="var(--accent-shell)" />
    ) : ok === false ? (
      <X size={13} color="var(--accent-danger)" />
    ) : (
      <Circle size={11} color="var(--text-muted)" />
    )}
    <span className="remote-ts-check-label">{label}</span>
    {detail && <span className="remote-ts-check-detail">{detail}</span>}
  </div>
);

function TailscalePanel({
  info,
  httpsPort,
  setHttpsPort,
  onPersist,
  running,
}: {
  info: TailscaleInfo | undefined;
  httpsPort: string;
  setHttpsPort: (v: string) => void;
  onPersist: () => void;
  running: boolean;
}) {
  const open = (url: string) => window.termdesk.openExternal(url).catch(() => {});
  if (!info) {
    return (
      <div className="remote-named-box remote-ts-box">
        <div className="remote-ts-check">
          <Loader2 size={13} className="spin" /> Checking Tailscale on this PC…
        </div>
      </div>
    );
  }
  const signedIn = info.installed ? info.backendState === 'Running' : undefined;
  return (
    <div className="remote-named-box remote-ts-box">
      <CheckRow
        ok={info.installed}
        label="Tailscale installed"
        detail={
          info.installed ? (
            info.version
          ) : (
            <button type="button" className="btn sm primary" onClick={() => open(TAILSCALE_DOWNLOAD_URL)}>
              <Download size={12} /> Get Tailscale
            </button>
          )
        }
      />
      <CheckRow
        ok={signedIn}
        label="Signed in and connected"
        detail={signedIn ? info.tailnet : info.installed ? info.backendState || 'unknown' : undefined}
      />
      <CheckRow
        ok={info.installed && signedIn ? Boolean(info.dnsName) : undefined}
        label="MagicDNS name"
        detail={
          info.dnsName ? (
            <code>{info.dnsName}</code>
          ) : signedIn ? (
            <button type="button" className="link-btn sx-link" onClick={() => open(TAILSCALE_DNS_ADMIN_URL)}>
              Turn on MagicDNS
            </button>
          ) : undefined
        }
      />
      <CheckRow
        ok={info.dnsName ? (info.httpsEnabled ? true : undefined) : undefined}
        label="HTTPS certificates"
        detail={
          info.httpsEnabled
            ? 'enabled'
            : info.dnsName
              ? 'Tailscale asks you to enable them on first Start'
              : undefined
        }
      />
      {info.actionUrl && (
        <div className="remote-ts-action">
          <span>Tailscale needs a one-time approval to serve HTTPS on your tailnet.</span>
          <button type="button" className="btn sm primary" onClick={() => open(info.actionUrl || '')}>
            <ExternalLink size={12} /> Approve in browser
          </button>
        </div>
      )}
      {info.error && info.installed && <div className="remote-ts-error">{info.error}</div>}
      <div className="remote-ts-foot">
        <span>
          <Lock size={11} style={{ verticalAlign: '-1px' }} /> Only devices signed in to your tailnet can
          reach the URL. Install the Tailscale app on your phone and sign in with the same account.
        </span>
        <label className="remote-ts-port">
          HTTPS port
          <input
            value={httpsPort}
            disabled={running}
            onChange={(e) => setHttpsPort(e.target.value.replace(/[^\d]/g, '').slice(0, 5))}
            onBlur={onPersist}
          />
        </label>
      </div>
    </div>
  );
}

interface RemoteAccessModalProps {
  status: RemoteAccessStatus;
  namedTunnelToken: string;
  namedPublicUrl: string;
  onClose: () => void;
  onRefreshStatus: () => Promise<void>;
}

function formatConnectedAgo(ts: number): string {
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hours = Math.floor(min / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/** One-time pairing code from the pairing URL (?pair=...), shown as XXXX-XXXX-XXXX. */
function extractPairingCode(pairingUrl?: string): string {
  if (!pairingUrl) return '';
  try {
    return new URL(pairingUrl).searchParams.get('pair') || '';
  } catch {
    return '';
  }
}

function formatPairingCode(code: string): string {
  return code.replace(/(.{4})(?=.)/g, '$1-');
}

function formatCountdown(ms: number): string {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

export const RemoteAccessModal: React.FC<RemoteAccessModalProps> = ({
  status,
  namedTunnelToken,
  namedPublicUrl,
  onClose,
  onRefreshStatus,
}) => {
  const [mode, setMode] = useState<RemoteTunnelMode>(status.mode);
  const [port, setPort] = useState<string>(String(status.port || 4789));
  // The renderer only ever receives the tunnel token masked ("••••••••abcd"); keep the input
  // empty in that case and only send a token when the user pastes a new one.
  const cfTokenSaved = isMaskedSecret(namedTunnelToken);
  const [cfToken, setCfToken] = useState<string>(cfTokenSaved ? '' : namedTunnelToken);
  const [cfUrl, setCfUrl] = useState<string>(namedPublicUrl);
  const [readOnly, setReadOnly] = useState<boolean>(status.readOnly);
  const [autoStart, setAutoStart] = useState<boolean>(status.autoStart);

  const [showPairCode, setShowPairCode] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [showCfToken, setShowCfToken] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [installingCf, setInstallingCf] = useState(false);
  const [busy, setBusy] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);

  const lanInterfaces = status.lanInterfaces || [];
  const [lanBind, setLanBind] = useState<string>(status.lanBindAddress || '');
  useEffect(() => {
    setLanBind(status.lanBindAddress || '');
  }, [status.lanBindAddress]);
  const [tsPort, setTsPort] = useState<string>(String(status.tailscaleHttpsPort || 443));
  useEffect(() => {
    setTsPort(String(status.tailscaleHttpsPort || 443));
  }, [status.tailscaleHttpsPort]);
  const reconnecting = status.running && status.tunnelState === 'reconnecting';

  // Tick once a second while a pairing code is shown so the expiry countdown stays live.
  useEffect(() => {
    if (!status.pairingExpiresAt && !status.nextRetryAt) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [status.pairingExpiresAt, status.nextRetryAt]);

  const pairingCode = extractPairingCode(status.pairingUrl);
  const pairingMsLeft = status.pairingExpiresAt ? status.pairingExpiresAt - now : 0;
  const pairedDevices = status.pairedDevices || [];

  useEffect(() => {
    setMode(status.mode);
    setPort(String(status.port || 4789));
    setReadOnly(status.readOnly);
    setAutoStart(status.autoStart);
  }, [status.mode, status.port, status.readOnly, status.autoStart]);

  const copyText = (key: string, value: string) => {
    if (!value) return;
    navigator.clipboard.writeText(value).catch(() => {});
    setCopiedField(key);
    setTimeout(() => setCopiedField(null), 1500);
  };

  const persistConfig = async (overrides?: {
    mode?: RemoteTunnelMode;
    readOnly?: boolean;
    autoStart?: boolean;
    lanBindAddress?: string;
  }) => {
    const tokenInput = cfToken.trim();
    await window.termdesk.updateRemoteSettings({
      mode: overrides?.mode ?? mode,
      port: Number(port) || 4789,
      // Empty input + saved (masked) token = keep the stored token.
      ...(tokenInput || !cfTokenSaved ? { namedTunnelToken: tokenInput } : {}),
      namedPublicUrl: cfUrl.trim(),
      readOnly: overrides?.readOnly ?? readOnly,
      autoStart: overrides?.autoStart ?? autoStart,
      lanBindAddress: overrides?.lanBindAddress ?? lanBind,
      tailscaleHttpsPort: Number(tsPort) || 443,
    });
  };

  const handleRetryTunnel = async () => {
    setBusy(true);
    try {
      await window.termdesk.retryRemoteTunnel();
      await onRefreshStatus();
    } finally {
      setBusy(false);
    }
  };

  const [cancelling, setCancelling] = useState(false);
  /** A start can wait minutes for Tailscale's HTTPS approval: let the user call it off. */
  const handleCancelStart = async () => {
    setCancelling(true);
    try {
      await window.termdesk.stopRemoteAccess();
      await onRefreshStatus();
    } finally {
      setCancelling(false);
    }
  };

  const handleToggleStartStop = async () => {
    setBusy(true);
    try {
      if (status.running) {
        await window.termdesk.stopRemoteAccess();
      } else {
        await persistConfig();
        await window.termdesk.startRemoteAccess();
      }
      await onRefreshStatus();
    } finally {
      setBusy(false);
    }
  };

  const handleInstallCloudflared = async () => {
    setInstallingCf(true);
    try {
      await window.termdesk.installCloudflared();
      await onRefreshStatus();
    } finally {
      setInstallingCf(false);
    }
  };

  const handleRotateToken = async () => {
    setBusy(true);
    try {
      await window.termdesk.rotateRemoteToken();
      await onRefreshStatus();
    } finally {
      setBusy(false);
    }
  };

  const handleRefreshPairingCode = async () => {
    setBusy(true);
    try {
      await window.termdesk.refreshRemotePairingCode();
      await onRefreshStatus();
    } catch {
      /* status poll will recover */
    } finally {
      setBusy(false);
    }
  };

  const needsCloudflared = (mode === 'quick' || mode === 'named') && !status.cloudflaredInstalled;
  const needsTailscale = mode === 'tailscale' && status.tailscale?.installed === false;
  const startingLabel =
    mode === 'tailscale'
      ? 'Starting Tailscale HTTPS...'
      : mode === 'lan'
        ? 'Starting local bridge...'
        : 'Starting Cloudflare Tunnel...';
  const retryInSec =
    reconnecting && status.nextRetryAt ? Math.max(0, Math.ceil((status.nextRetryAt - now) / 1000)) : 0;

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="modal-card remote-modal-card"
        onMouseDown={(e) => e.stopPropagation()}
        style={{ width: 620, maxWidth: '94vw' }}
      >
        <div className="modal-header">
          <div className="sx-header-title">
            <span className="sx-header-icon accent">
              <Smartphone size={14} />
            </span>
            <h3>Remote Access</h3>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={15} />
          </button>
        </div>

        <div className="modal-body remote-modal-body">
          {/* Status Hero Bar */}
          <div className={`remote-hero ${status.running && !reconnecting ? 'live' : ''}`}>
            <div className="remote-hero-left">
              <span
                className={`remote-status-dot ${
                  status.running && !reconnecting
                    ? 'live'
                    : status.starting || reconnecting
                      ? 'starting'
                      : 'off'
                }`}
              />
              <div>
                <div className="remote-hero-title">
                  {reconnecting
                    ? 'Reconnecting…'
                    : status.running
                      ? 'Remote Access is Live'
                      : status.starting
                        ? startingLabel
                        : 'Remote Access is Off'}
                </div>
                <div className="remote-hero-sub">
                  {reconnecting
                    ? `The ${status.mode === 'tailscale' ? 'Tailscale' : 'tunnel'} connection dropped. ${
                        retryInSec > 0 ? `Next try in ${retryInSec}s.` : 'Trying now…'
                      } Terminals keep running.`
                    : status.running
                      ? `${status.devices.length} connected device(s) · ${
                          status.readOnly ? 'Read-Only' : 'Full Control'
                        }${
                          status.tunnelRestarts
                            ? ` · reconnected ${status.tunnelRestarts}×`
                            : ''
                        }`
                      : 'Runs locally on your PC. No Vice servers in between.'}
                </div>
              </div>
            </div>

            {reconnecting && (
              <button className="btn sm" disabled={busy} onClick={handleRetryTunnel}>
                <RefreshCw size={12} /> Retry now
              </button>
            )}

            <button
              className={`btn ${status.running || status.starting ? 'danger' : 'primary'}`}
              disabled={
                status.starting
                  ? cancelling
                  : busy || (!status.running && (needsCloudflared || needsTailscale))
              }
              onClick={status.starting ? handleCancelStart : handleToggleStartStop}
              title={status.starting ? 'Cancel starting Remote Access' : undefined}
            >
              {status.starting ? (
                cancelling ? (
                  <>
                    <Loader2 size={13} className="spin" /> Cancelling...
                  </>
                ) : (
                  <>
                    <X size={13} /> Cancel
                  </>
                )
              ) : busy ? (
                <>
                  <Loader2 size={13} className="spin" />
                  {status.running ? 'Stopping...' : 'Starting...'}
                </>
              ) : status.running ? (
                <>
                  <Power size={13} /> Stop Remote
                </>
              ) : (
                <>
                  {mode === 'tailscale' ? <Lock size={13} /> : <Cloud size={13} />} Start Remote
                </>
              )}
            </button>
          </div>

          {status.error && <div className="remote-error-box">{status.error}</div>}

          {/* QR Code & Pairing Panel (when running) */}
          {status.running && (
            <div className="remote-qr-card">
              {status.qrDataUrl ? (
                <div className="remote-qr-box">
                  <img src={status.qrDataUrl} alt="Vice Remote QR Code" width={168} height={168} />
                </div>
              ) : (
                <div className="remote-qr-placeholder">
                  <Globe size={28} color="var(--text-muted)" />
                  <span>Set Public URL to generate QR</span>
                </div>
              )}

              <div className="remote-qr-info">
                <div className="remote-qr-heading">Scan with Phone Camera</div>
                <p className="remote-qr-hint">
                  Opens Vice Mobile in Chrome or Safari. Tap <b>Add to Home Screen</b> on Android/iOS
                  to install it as a full-screen app.
                  {status.mode === 'tailscale' &&
                    ' The phone must be connected to Tailscale. The URL never changes, so the phone stays paired across restarts.'}
                </p>

                {status.publicUrl && (
                  <div className="remote-copy-row">
                    <span className="remote-copy-label">URL</span>
                    <code className="remote-copy-val">{status.publicUrl}</code>
                    <button
                      className="mini-action-btn"
                      title="Copy URL"
                      onClick={() => copyText('url', status.publicUrl || '')}
                    >
                      {copiedField === 'url' ? <Check size={12} /> : <Copy size={12} />}
                    </button>
                  </div>
                )}

                {status.pairingUrl && (
                  <div className="remote-copy-row">
                    <span className="remote-copy-label">Pair Link</span>
                    <code className="remote-copy-val">{status.pairingUrl}</code>
                    <button
                      className="mini-action-btn"
                      title="Copy one-time pairing link (single use, expires in ~5 min)"
                      onClick={() => copyText('pair', status.pairingUrl || '')}
                    >
                      {copiedField === 'pair' ? <Check size={12} /> : <Copy size={12} />}
                    </button>
                  </div>
                )}

                {pairingCode && (
                  <div className="remote-copy-row">
                    <span className="remote-copy-label">
                      <KeyRound size={11} style={{ verticalAlign: '-1px' }} /> Code
                    </span>
                    <code className="remote-copy-val">
                      {showPairCode ? formatPairingCode(pairingCode) : '••••-••••-••••'}
                    </code>
                    <button
                      className="mini-action-btn"
                      title={showPairCode ? 'Hide pairing code' : 'Show pairing code'}
                      onClick={() => setShowPairCode((v) => !v)}
                    >
                      {showPairCode ? <EyeOff size={12} /> : <Eye size={12} />}
                    </button>
                    <button
                      className="mini-action-btn"
                      title="Copy one-time pairing code"
                      onClick={() => copyText('code', formatPairingCode(pairingCode))}
                    >
                      {copiedField === 'code' ? <Check size={12} /> : <Copy size={12} />}
                    </button>
                  </div>
                )}
                {pairingCode && (
                  <div className="remote-qr-footnote">
                    One-time code for a single device,{' '}
                    {pairingMsLeft > 0
                      ? `expires in ${formatCountdown(pairingMsLeft)}`
                      : 'renewing...'}
                    . A fresh QR appears automatically after each pairing or expiry.{' '}
                    <button
                      type="button"
                      className="link-btn sx-link"
                      onClick={handleRefreshPairingCode}
                      disabled={busy}
                    >
                      New code
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Tunnel Mode Selector */}
          <div className="field">
            <label>Tunnel Mode</label>
            <div className="remote-mode-grid remote-mode-grid-4">
              <button
                className={`remote-mode-card ${mode === 'tailscale' ? 'active' : ''}`}
                disabled={status.running}
                onClick={() => {
                  setMode('tailscale');
                  persistConfig({ mode: 'tailscale' }).catch(() => {});
                }}
              >
                <Lock size={15} />
                <div className="remote-mode-title">
                  Tailscale HTTPS <span className="remote-mode-badge">Recommended</span>
                </div>
                <div className="remote-mode-desc">
                  Private to your tailnet. Permanent HTTPS URL, no domain, no open ports.
                </div>
              </button>

              <button
                className={`remote-mode-card ${mode === 'quick' ? 'active' : ''}`}
                disabled={status.running}
                onClick={() => {
                  setMode('quick');
                  persistConfig({ mode: 'quick' }).catch(() => {});
                }}
              >
                <Cloud size={15} />
                <div className="remote-mode-title">Quick Tunnel</div>
                <div className="remote-mode-desc">
                  Zero account. Instant QR. URL changes after PC/app restart.
                </div>
              </button>

              <button
                className={`remote-mode-card ${mode === 'named' ? 'active' : ''}`}
                disabled={status.running}
                onClick={() => {
                  setMode('named');
                  persistConfig({ mode: 'named' }).catch(() => {});
                }}
              >
                <Globe size={15} />
                <div className="remote-mode-title">Cloudflare Domain</div>
                <div className="remote-mode-desc">
                  Permanent URL. Phone PWA reconnects automatically after reboot.
                </div>
              </button>

              <button
                className={`remote-mode-card ${mode === 'lan' ? 'active' : ''}`}
                disabled={status.running}
                onClick={() => {
                  setMode('lan');
                  persistConfig({ mode: 'lan' }).catch(() => {});
                }}
              >
                <Wifi size={15} />
                <div className="remote-mode-title">Wi-Fi / LAN (HTTP)</div>
                <div className="remote-mode-desc">
                  Same network only. Unencrypted: trusted networks only.
                </div>
              </button>
            </div>
          </div>

          {/* LAN mode: plain HTTP warning + interface picker */}
          {mode === 'lan' && (
            <div
              className="remote-install-banner"
              style={{
                flexDirection: 'column',
                alignItems: 'stretch',
                border: '1px solid color-mix(in srgb, var(--accent-danger) 40%, transparent)',
                background: 'color-mix(in srgb, var(--accent-danger) 8%, transparent)',
              }}
            >
              <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                <AlertTriangle
                  size={15}
                  color="var(--accent-danger)"
                  style={{ flexShrink: 0, marginTop: 1 }}
                />
                <div style={{ fontSize: 12, lineHeight: 1.45 }}>
                  <b>Unencrypted HTTP.</b> Terminal output, keystrokes and the session cookie travel
                  in clear text on this network. Use only on a trusted network. With Tailscale,
                  prefer <b>Tailscale HTTPS</b> mode: same privacy, plus TLS and a fixed URL.
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 12, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                  Bind to:
                </span>
                <select
                  style={{ flex: 1, padding: '4px 8px', fontSize: 12 }}
                  value={lanBind}
                  disabled={status.running}
                  onChange={(e) => {
                    const next = e.target.value;
                    setLanBind(next);
                    persistConfig({ lanBindAddress: next }).catch(() => {});
                  }}
                >
                  <option value="">Auto (Tailscale preferred)</option>
                  {lanInterfaces.map((i) => (
                    <option key={`${i.name}-${i.address}`} value={i.address}>
                      {i.address} ({i.name}){i.tailscale ? ' · Tailscale, encrypted' : ''}
                    </option>
                  ))}
                  {lanBind && !lanInterfaces.some((i) => i.address === lanBind) && (
                    <option value={lanBind}>{lanBind} (not available)</option>
                  )}
                </select>
              </div>
            </div>
          )}

          {mode === 'tailscale' && (
            <TailscalePanel
              info={status.tailscale}
              httpsPort={tsPort}
              setHttpsPort={setTsPort}
              onPersist={() => persistConfig().catch(() => {})}
              running={status.running}
            />
          )}

          {/* cloudflared Auto-Download Helper */}
          {needsCloudflared && (
            <div className="remote-install-banner">
              <div>
                <div style={{ fontWeight: 600, fontSize: 12.5 }}>
                  <code>cloudflared</code> binary not found
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>
                  Download Cloudflare&apos;s official Windows tunnel binary into{' '}
                  <code>%LOCALAPPDATA%\Vice\bin</code> with 1 click.
                </div>
              </div>
              <button
                className="btn sm primary"
                disabled={installingCf}
                onClick={handleInstallCloudflared}
              >
                {installingCf ? (
                  <>
                    <Loader2 size={12} className="spin" /> Downloading...
                  </>
                ) : (
                  <>
                    <Download size={12} /> Download cloudflared
                  </>
                )}
              </button>
            </div>
          )}

          {/* Named Tunnel Fields */}
          {mode === 'named' && (
            <div className="remote-named-box">
              <div className="field" style={{ marginBottom: 10 }}>
                <label>Public Hostname URL (e.g. https://vice.yourdomain.com)</label>
                <input
                  value={cfUrl}
                  disabled={status.running}
                  onChange={(e) => setCfUrl(e.target.value)}
                  onBlur={() => persistConfig().catch(() => {})}
                  placeholder="https://vice.yourdomain.com"
                />
              </div>
              <div className="field" style={{ marginBottom: 6 }}>
                <label>Cloudflare Tunnel Token (stored locally on this PC only)</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    style={{ flex: 1 }}
                    type={showCfToken ? 'text' : 'password'}
                    value={cfToken}
                    disabled={status.running}
                    onChange={(e) => setCfToken(e.target.value)}
                    onBlur={() => persistConfig().catch(() => {})}
                    placeholder={
                      cfTokenSaved
                        ? `Saved (${namedTunnelToken}). Paste a new token to replace it`
                        : 'eyJhIjoi...'
                    }
                  />
                  <button
                    className="btn sm"
                    type="button"
                    onClick={() => setShowCfToken((v) => !v)}
                  >
                    {showCfToken ? <EyeOff size={12} /> : <Eye size={12} />}
                  </button>
                </div>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.45 }}>
                In Cloudflare Zero Trust → Networks → Tunnels, point your hostname to{' '}
                <code>http://127.0.0.1:{port || 4789}</code>.
              </div>
            </div>
          )}

          {/* Security & Behavior Settings */}
          <div className="remote-options-card">
            <label className="remote-options-row">
              <span className="remote-opt-text">
                <span className="remote-opt-title">Read-Only Mode</span>
                <span className="remote-opt-help">
                  Phone can view terminals &amp; files, cannot type or spawn.
                </span>
              </span>
              <input
                type="checkbox"
                role="switch"
                aria-checked={readOnly}
                className="sx-switch"
                checked={readOnly}
                onChange={(e) => {
                  const next = e.target.checked;
                  setReadOnly(next);
                  persistConfig({ readOnly: next }).catch(() => {});
                }}
              />
            </label>

            <label className="remote-options-row">
              <span className="remote-opt-text">
                <span className="remote-opt-title">Auto-Start on Launch</span>
                <span className="remote-opt-help">
                  Paired phones reconnect on their own whenever Vice starts.
                </span>
              </span>
              <input
                type="checkbox"
                role="switch"
                aria-checked={autoStart}
                className="sx-switch"
                checked={autoStart}
                onChange={(e) => {
                  const next = e.target.checked;
                  setAutoStart(next);
                  persistConfig({ autoStart: next }).catch(() => {});
                }}
              />
            </label>

            <div className="remote-options-footer">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Local Port:</span>
                <input
                  style={{ width: 82, padding: '4px 8px', fontSize: 12 }}
                  value={port}
                  disabled={status.running}
                  onChange={(e) => setPort(e.target.value.replace(/[^\d]/g, ''))}
                  onBlur={() => persistConfig().catch(() => {})}
                />
              </div>

              <button
                className="btn sm"
                disabled={busy}
                onClick={handleRotateToken}
                title="Generate a brand-new 256-bit master secret, revoke every paired device and issue a new pairing code"
              >
                <RefreshCw size={12} /> Rotate Token &amp; Revoke All
              </button>
            </div>
          </div>

          {/* Connected Devices */}
          <div className="remote-devices-box">
            <div className="remote-section-head">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Shield size={13} color="var(--accent-shell)" />
                Connected Devices ({status.devices.length})
              </span>
              {status.devices.length > 0 && (
                <button
                  className="btn sm danger"
                  title="Disconnect every device and revoke all pairings (they must scan a new QR)"
                  onClick={() => window.termdesk.disconnectRemoteDevice()}
                >
                  Revoke All
                </button>
              )}
            </div>

            {status.devices.length === 0 ? (
              <div className="remote-empty-devices">No remote devices connected right now.</div>
            ) : (
              <div className="remote-device-list">
                {status.devices.map((d) => (
                  <div key={d.id} className="remote-device-row">
                    <div>
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>{d.userAgent}</div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {d.tailnetUser ? `${d.tailnetUser} · ` : ''}
                        {d.ip} · connected {formatConnectedAgo(d.connectedAt)}
                      </div>
                    </div>
                    <button
                      className="btn sm"
                      title="Disconnect and revoke this device's pairing"
                      onClick={() => window.termdesk.disconnectRemoteDevice(d.id)}
                    >
                      Revoke
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Paired Devices (persisted pairings, connected or not) */}
          <div className="remote-devices-box">
            <div className="remote-section-head">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <KeyRound size={13} color="var(--accent-shell)" />
                Paired Devices ({pairedDevices.length})
              </span>
              {pairedDevices.length > 0 && status.devices.length === 0 && (
                <button
                  className="btn sm danger"
                  title="Revoke every paired device (they must scan a new QR)"
                  onClick={() => window.termdesk.disconnectRemoteDevice()}
                >
                  Revoke All
                </button>
              )}
            </div>

            {pairedDevices.length === 0 ? (
              <div className="remote-empty-devices">
                No paired devices. A pairing lapses after 30 days without use and can be revoked
                here anytime.
              </div>
            ) : (
              <div className="remote-device-list">
                {pairedDevices.map((d) => (
                  <div key={d.id} className="remote-device-row">
                    <div>
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>{d.userAgent}</div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {d.tailnetUser ? `${d.tailnetUser} · ` : ''}
                        {d.ip} · paired {formatConnectedAgo(d.createdAt)} · last seen{' '}
                        {formatConnectedAgo(d.lastSeenAt)}
                      </div>
                    </div>
                    <button
                      className="btn sm"
                      title="Revoke this pairing and disconnect the device"
                      onClick={() => window.termdesk.disconnectRemoteDevice(d.id)}
                    >
                      Revoke
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Collapsible Logs */}
          {status.logs.length > 0 && (
            <div className="remote-logs-wrap">
              <button className="remote-logs-toggle" onClick={() => setLogsOpen((v) => !v)}>
                {logsOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                <Terminal size={12} />
                <span>Connection Logs ({status.logs.length})</span>
              </button>
              {logsOpen && (
                <pre className="remote-logs-pre">{status.logs.join('\n')}</pre>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
