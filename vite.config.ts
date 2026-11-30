import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

/**
 * Strict Content-Security-Policy for the production renderer (dist/index.html, loaded via
 * file:// in Electron and served by the remote bridge over http(s) for the mobile client).
 * Only injected at build time: the Vite dev server needs inline/eval'd HMR + React Refresh
 * preamble scripts, which this policy (correctly) forbids.
 *  - style-src 'unsafe-inline': React style props + xterm's injected <style> elements
 *  - vice-file: local media/PDF preview protocol (main.ts, path-policy restricted)
 *  - ws:/wss: remote web client WebSocket to its own bridge origin
 */
const PROD_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: vice-file: https://raw.githubusercontent.com https://avatars.githubusercontent.com",
  "media-src 'self' blob: vice-file:",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss: vice-file:",
  "frame-src 'self' vice-file:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

function injectProdCsp(): Plugin {
  return {
    name: 'vice-inject-csp',
    apply: 'build',
    transformIndexHtml() {
      return [
        {
          tag: 'meta',
          attrs: { 'http-equiv': 'Content-Security-Policy', content: PROD_CSP },
          injectTo: 'head-prepend',
        },
      ];
    },
  };
}

export default defineConfig({
  plugins: [react(), injectProdCsp()],
  base: './',
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, 'src/shared'),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
