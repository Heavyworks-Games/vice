# Phone access (Remote Access)

Use Vice from your phone: read and answer your agents in a chat view built for small screens,
open the raw terminal, send photos straight into the prompt (as `[Image: <path>]`), and get a
notice when an agent needs you. Add it to your home screen and it behaves like an app.

Open **Remote Access** in Vice, pick a connection, press **Start** and scan the QR code.

## Modules on the phone

Vice Modules whose authors opted in (`"mobile"` in `vice-module.json`) are listed under
**Modules** on the phone's home screen and open full screen, e.g. **Autopilot**: follow a chain
live, answer its questions, pause, stop or start one. Other modules stay on the PC. In Read-Only
mode a module only allows what it marks as safe to read; see
[On the phone](modules.md#on-the-phone).

## Connections

| Mode | URL | Reachable from | Notes |
| --- | --- | --- | --- |
| **Tailscale HTTPS** (recommended) | `https://<your-pc>.<tailnet>.ts.net` | Devices signed in to your tailnet | Real TLS certificate, no domain, no open ports. The URL never changes, so a paired phone reconnects on its own. |
| Cloudflare Quick Tunnel | random `trycloudflare.com` URL | Anyone with the URL (pairing still required) | No account needed; the URL changes every start. Vice downloads `cloudflared` if needed. |
| Cloudflare domain (named tunnel) | your own domain | Anyone with the URL (pairing still required) | Permanent URL on a domain in your Cloudflare account. |
| Wi-Fi / LAN | `http://<pc-ip>:<port>` | Your local network | Plain HTTP: trusted networks only. |

### Tailscale setup

1. Install [Tailscale](https://tailscale.com/download) on the PC and the phone and sign in to both
   with the same account.
2. In Vice, choose **Tailscale HTTPS** in Remote Access and press **Start**.
3. The first time, Tailscale may ask you to enable HTTPS certificates for your tailnet; Vice shows
   an **Approve in browser** button for that.

If something else already uses HTTPS port 443 in `tailscale serve`, Vice leaves it alone and asks
you to pick another port. Vice refuses to run on a port where Tailscale Funnel (public internet)
is on.

## Staying connected

- If `cloudflared` exits or Tailscale drops while Remote Access is on, Vice keeps your terminals
  and the local bridge running and restores the tunnel with backoff, also right after the PC wakes
  from sleep.
- The phone notices dead connections after sleep or a Wi-Fi / cellular switch, reconnects within
  seconds and replays the terminal output it missed.

## Security

- Pairing uses **one-time QR codes** that expire after 5 minutes. Each phone gets its own session
  that you can revoke from Vice; a pairing lapses after 30 days without use.
- The bridge listens on `127.0.0.1` only, except in Wi-Fi / LAN mode. Tailscale and Cloudflare
  reach it through their own local client; Vice runs no relay servers.
- **Read-only mode** lets a phone watch without typing.
- Module pages run sandboxed on the phone: they reach only their own module on the PC, never the
  phone's Vice session, and their files are served with a per-device link that ends with the
  pairing.
- Phones can only open files inside your project folders.
- Remote-access tokens are encrypted by the system (Windows DPAPI, macOS Keychain, Linux key ring).
