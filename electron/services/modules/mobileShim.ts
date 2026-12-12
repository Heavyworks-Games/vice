/**
 * Module UIs in Vice's phone app (Remote Access).
 *
 * A mobile module's page runs in a sandboxed iframe of the phone app (opaque origin: it can't
 * read the app's cookies or call the Remote Access API). Its files come from
 * /m/<view token>/<path>, and window.vice is this shim: it talks to the phone app with
 * postMessage, and the app forwards to the module's backend over its own authenticated socket.
 */
import type { ViceThemeInfo } from './hostProtocol';

/** CSP for module HTML on the phone. The sandbox also holds when the page is opened directly. */
export const MOBILE_MODULE_CSP = [
  'sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads',
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data: https://fonts.gstatic.com",
  "media-src 'self' data: blob: https:",
  "connect-src 'self' https: wss:",
  "frame-src 'self' https:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'self'",
].join('; ');

export const MOBILE_SHIM_FILE = '__vice/shim.js';

/** Inserts the shim as the first script of the page, so window.vice exists before module code. */
export function injectMobileShim(html: string, shimUrl: string): string {
  const tag = `<script src="${shimUrl}"></script>`;
  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + tag + html.slice(head.index + head[0].length);
  const htmlTag = /<html(\s[^>]*)?>/i.exec(html);
  if (htmlTag) return html.slice(0, htmlTag.index + htmlTag[0].length) + tag + html.slice(htmlTag.index + htmlTag[0].length);
  return tag + html;
}

/** JSON that is safe inside a <script> file (no "</script>", no U+2028/2029 surprises). */
function scriptJson(v: unknown): string {
  const ls = String.fromCharCode(0x2028);
  const ps = String.fromCharCode(0x2029);
  return JSON.stringify(v)
    .replace(/</g, '\\u003c')
    .split(ls).join('\\u2028')
    .split(ps).join('\\u2029');
}

export function mobileShimSource(boot: { moduleId: string; theme: ViceThemeInfo }): string {
  return `/* Vice phone shim for module UIs */
(function () {
  'use strict';
  var boot = ${scriptJson(boot)};
  var host = window.parent;
  if (!host || host === window) return;
  var theme = boot.theme;
  var seq = 0;
  var pending = {};
  var listeners = {};
  var themeListeners = [];

  function post(msg) {
    msg.__vice = 1;
    try { host.postMessage(msg, '*'); } catch (e) { /* app gone */ }
  }

  function applyTheme() {
    var root = document.documentElement;
    if (!root || !theme) return;
    root.setAttribute('data-vice', '1');
    root.setAttribute('data-vice-remote', '1');
    root.classList.add('in-vice', 'vice-mobile');
    root.setAttribute('data-vice-theme', theme.dark ? 'dark' : 'light');
    var c = theme.colors || {};
    var vars = {
      '--vice-bg': c.bg, '--vice-panel': c.panel, '--vice-elevated': c.elevated, '--vice-hover': c.hover,
      '--vice-text': c.text, '--vice-text-secondary': c.textSecondary, '--vice-text-muted': c.textMuted,
      '--vice-border': c.border, '--vice-border-strong': c.borderStrong, '--vice-accent': c.accent,
      '--vice-accent-soft': c.accentSoft, '--vice-danger': c.danger, '--vice-success': c.success
    };
    for (var k in vars) if (vars[k]) root.style.setProperty(k, vars[k]);
    root.style.setProperty('color-scheme', theme.dark ? 'dark' : 'light');
  }
  applyTheme();
  window.addEventListener('DOMContentLoaded', applyTheme, { once: true });

  window.addEventListener('message', function (ev) {
    if (ev.source !== host) return;
    var m = ev.data;
    if (!m || m.__vice !== 1) return;
    if (m.t === 'result') {
      var p = pending[m.id];
      if (!p) return;
      delete pending[m.id];
      if (m.ok) p.resolve(m.value);
      else p.reject(new Error("Error invoking remote method '" + p.channel + "': Error: " + (m.error || 'unknown error')));
    } else if (m.t === 'event') {
      var list = (listeners[m.channel] || []).slice();
      var args = Array.isArray(m.args) ? m.args : [];
      for (var i = 0; i < list.length; i++) {
        try { list[i].apply(null, args); } catch (err) { console.error("[vice] vice.on('" + m.channel + "') listener threw:", err); }
      }
    } else if (m.t === 'theme') {
      theme = m.theme;
      applyTheme();
      var tl = themeListeners.slice();
      for (var j = 0; j < tl.length; j++) {
        try { tl[j](theme); } catch (err2) { console.error('[vice] theme listener threw:', err2); }
      }
    } else if (m.t === 'closed') {
      for (var id in pending) pending[id].reject(new Error('The connection to your PC was lost.'));
      pending = {};
    }
  });

  // Sandboxed pages have no storage of their own; give modules a working (per-load) stand-in.
  function memoryStorage() {
    var data = {};
    return {
      get length() { return Object.keys(data).length; },
      key: function (i) { return Object.keys(data)[i] || null; },
      getItem: function (k) { k = String(k); return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
      setItem: function (k, v) { data[String(k)] = String(v); },
      removeItem: function (k) { delete data[String(k)]; },
      clear: function () { data = {}; }
    };
  }
  ['localStorage', 'sessionStorage'].forEach(function (name) {
    try { void window[name]; } catch (e) {
      try { Object.defineProperty(window, name, { value: memoryStorage(), configurable: true }); } catch (e2) { /* ignore */ }
    }
  });

  var vice = {
    moduleId: boot.moduleId,
    inVice: true,
    remote: true,
    theme: boot.theme,
    getTheme: function () { return theme; },
    onTheme: function (cb) {
      themeListeners.push(cb);
      return function () { themeListeners = themeListeners.filter(function (x) { return x !== cb; }); };
    },
    invoke: function (channel) {
      var args = Array.prototype.slice.call(arguments, 1);
      var ch = String(channel);
      return new Promise(function (resolve, reject) {
        var id = ++seq;
        pending[id] = { resolve: resolve, reject: reject, channel: ch };
        post({ t: 'invoke', id: id, channel: ch, args: args });
      });
    },
    send: function (channel) {
      post({ t: 'send', channel: String(channel), args: Array.prototype.slice.call(arguments, 1) });
    },
    on: function (channel, cb) {
      var key = String(channel);
      (listeners[key] = listeners[key] || []).push(cb);
      return function () { listeners[key] = (listeners[key] || []).filter(function (x) { return x !== cb; }); };
    },
    openExternal: function (url) {
      post({ t: 'open-external', url: String(url) });
      return Promise.resolve();
    }
  };
  Object.defineProperty(window, 'vice', { value: Object.freeze(vice), configurable: false, writable: false });

  // A web link would load inside this frame, which the app does not allow (blank page, module
  // state gone): open it in the phone's browser instead.
  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0) return;
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    var href = a.href || '';
    if (!/^https?:/i.test(href)) return;
    try {
      if (new URL(href).origin === location.origin && a.target !== '_blank') return;
    } catch (err) { /* not a URL: let it be */ return; }
    e.preventDefault();
    post({ t: 'open-external', url: href });
  }, true);

  function ready() { post({ t: 'ready' }); }
  if (document.readyState === 'complete') ready();
  else window.addEventListener('load', ready, { once: true });
})();
`;
}
