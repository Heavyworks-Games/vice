import React, { useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Copy,
  Download,
  Eye,
  EyeOff,
  Globe,
  Loader2,
  Power,
  RefreshCw,
  Shield,
  Smartphone,
  Terminal,
  Wifi,
  X,
} from 'lucide-react';
import type { RemoteAccessStatus, RemoteTunnelMode } from '../shared/types';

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
  return `${Math.floor(min / 60)}h ago`;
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
  const [cfToken, setCfToken] = useState<string>(namedTunnelToken);
  const [cfUrl, setCfUrl] = useState<string>(namedPublicUrl);
  const [readOnly, setReadOnly] = useState<boolean>(status.readOnly);
  const [autoStart, setAutoStart] = useState<boolean>(status.autoStart);

  const [showAuthToken, setShowAuthToken] = useState(false);
  const [showCfToken, setShowCfToken] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [installingCf, setInstallingCf] = useState(false);
  const [busy, setBusy] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);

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
  }) => {
    await window.termdesk.updateRemoteSettings({
      mode: overrides?.mode ?? mode,
      port: Number(port) || 4789,
      namedTunnelToken: cfToken.trim(),
      namedPublicUrl: cfUrl.trim(),
      readOnly: overrides?.readOnly ?? readOnly,
      autoStart: overrides?.autoStart ?? autoStart,
    });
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

  const needsCloudflared = mode !== 'lan' && !status.cloudflaredInstalled;

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="modal-card remote-modal-card"
        onMouseDown={(e) => e.stopPropagation()}
        style={{ width: 620, maxWidth: '94vw' }}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
            <Smartphone size={16} color="var(--accent-primary)" />
            <span>Remote Access (Mobile &amp; Cloudflare Tunnel)</span>
          </div>
          <button className="icon-btn" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body remote-modal-body">
          {/* Status Hero Bar */}
          <div className={`remote-hero ${status.running ? 'live' : ''}`}>
            <div className="remote-hero-left">
              <span
                className={`remote-status-dot ${
                  status.running ? 'live' : status.starting ? 'starting' : 'off'
                }`}
              />
              <div>
                <div className="remote-hero-title">
                  {status.running
                    ? 'Remote Access is Live'
                    : status.starting
                      ? 'Starting Cloudflare Tunnel...'
                      : 'Remote Access is Off'}
                </div>
                <div className="remote-hero-sub">
                  {status.running
                    ? `${status.devices.length} connected device(s) · ${
                        status.readOnly ? 'Read-Only' : 'Full Control'
                      }`
                    : 'Runs locally on your PC. Zero shared servers — 100% private to you.'}
                </div>
              </div>
            </div>

            <button
              className={`btn ${status.running ? 'danger' : 'primary'}`}
              disabled={busy || status.starting || (!status.running && needsCloudflared)}
              onClick={handleToggleStartStop}
            >
              {busy || status.starting ? (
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
                  <Cloud size={13} /> Start Remote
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
                      title="Copy 1-tap pairing link (keep secret!)"
                      onClick={() => copyText('pair', status.pairingUrl || '')}
                    >
                      {copiedField === 'pair' ? <Check size={12} /> : <Copy size={12} />}
                    </button>
                  </div>
                )}

                <div className="remote-copy-row">
                  <span className="remote-copy-label">Token</span>
                  <code className="remote-copy-val">
                    {showAuthToken
                      ? status.authToken
                      : `${(status.authToken || '').slice(0, 8)}••••••••••••••••••••`}
                  </code>
                  <button
                    className="mini-action-btn"
                    title={showAuthToken ? 'Hide token' : 'Show token'}
                    onClick={() => setShowAuthToken((v) => !v)}
                  >
                    {showAuthToken ? <EyeOff size={12} /> : <Eye size={12} />}
                  </button>
                  <button
                    className="mini-action-btn"
                    title="Copy pairing token"
                    onClick={() => copyText('token', status.authToken || '')}
                  >
                    {copiedField === 'token' ? <Check size={12} /> : <Copy size={12} />}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Tunnel Mode Selector */}
          <div className="field">
            <label>Tunnel Mode</label>
            <div className="remote-mode-grid">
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
                <div className="remote-mode-title">Wi-Fi / Tailscale</div>
                <div className="remote-mode-desc">
                  Local network or Tailscale IP. No cloudflared needed.
                </div>
              </button>
            </div>
          </div>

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
                    placeholder="eyJhIjoi..."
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
            <div className="remote-options-row">
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={readOnly}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setReadOnly(next);
                    persistConfig({ readOnly: next }).catch(() => {});
                  }}
                />
                <span>
                  <b>Read-Only Mode</b> (phone can view terminals &amp; files, cannot type or spawn)
                </span>
              </label>
            </div>

            <div className="remote-options-row">
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={autoStart}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setAutoStart(next);
                    persistConfig({ autoStart: next }).catch(() => {});
                  }}
                />
                <span>
                  <b>Auto-Start on Launch</b> (keeps permanent domain ready whenever Vice starts)
                </span>
              </label>
            </div>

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
                title="Generate a brand-new 256-bit secret token and log out all previously paired devices"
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
                  onClick={() => window.termdesk.disconnectRemoteDevice()}
                >
                  Disconnect All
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
                        {d.ip} · connected {formatConnectedAgo(d.connectedAt)}
                      </div>
                    </div>
                    <button
                      className="btn sm"
                      onClick={() => window.termdesk.disconnectRemoteDevice(d.id)}
                    >
                      Kick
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
                <span>Tunnel Logs ({status.logs.length})</span>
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
