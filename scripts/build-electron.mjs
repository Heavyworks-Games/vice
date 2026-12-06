import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

fs.mkdirSync(path.resolve('dist-electron'), { recursive: true });

// Stamp current git commit SHA into dist-electron/build-info.json for 1-click self-updates
let sha = '';
let shortSha = '';
try {
  sha = execSync('git rev-parse HEAD', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  shortSha = sha.slice(0, 7);
} catch {
  // non-git build fallback
}
fs.writeFileSync(
  path.resolve('dist-electron', 'build-info.json'),
  JSON.stringify(
    {
      sha,
      shortSha,
      repo: 'Heavyworks-Games/vice',
      branch: 'main',
      builtAt: new Date().toISOString(),
    },
    null,
    2
  ),
  'utf8'
);

const shared = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  sourcemap: true,
  external: ['electron', 'node-pty', 'node:sqlite'],
};

await Promise.all([
  esbuild.build({
    ...shared,
    entryPoints: ['electron/main.ts'],
    outfile: 'dist-electron/main.js',
    format: 'cjs',
  }),
  esbuild.build({
    ...shared,
    entryPoints: ['electron/preload.ts'],
    outfile: 'dist-electron/preload.js',
    format: 'cjs',
  }),
  // History scan / full-text search worker (worker_threads). Loaded by historyScanner.ts via
  // fs.readFileSync + { eval: true } so it also works from inside a packaged app.asar.
  // Must not import 'electron' (not available in worker threads).
  esbuild.build({
    ...shared,
    entryPoints: ['electron/services/historyWorker.ts'],
    outfile: 'dist-electron/historyWorker.js',
    format: 'cjs',
    sourcemap: false,
  }),
  // Vice module backend host: forked per module with utilityProcess.fork (works from app.asar).
  // Must not import main-process code; `electron` here is the utility-process module.
  esbuild.build({
    ...shared,
    entryPoints: ['electron/moduleHost.ts'],
    outfile: 'dist-electron/moduleHost.js',
    format: 'cjs',
  }),
  // Sandboxed preload for module tabs (<webview>): only `electron` (+ events/timers/url) exist there.
  esbuild.build({
    ...shared,
    entryPoints: ['electron/modulePreload.ts'],
    outfile: 'dist-electron/modulePreload.js',
    format: 'cjs',
  }),
  // Vice Agent: terminal REPL on the Claude Agent SDK, run in a pty on the user's node.exe
  // for Claude tabs of API-key profiles with "Agent SDK" on. ESM because the SDK is ESM-only;
  // the SDK stays in node_modules (asarUnpack'd) so it can find its own files.
  esbuild.build({
    ...shared,
    entryPoints: ['electron/viceAgent.ts'],
    outfile: 'dist-electron/viceAgent.mjs',
    format: 'esm',
    external: [...shared.external, '@anthropic-ai/claude-agent-sdk'],
  }),
  // Vice Agent headless (one task, JSON lines out) for modules: vice.agents.claudeSdk()
  esbuild.build({
    ...shared,
    entryPoints: ['electron/viceAgentPrint.ts'],
    outfile: 'dist-electron/viceAgentPrint.mjs',
    format: 'esm',
    external: [...shared.external, '@anthropic-ai/claude-agent-sdk'],
  }),
]);

console.log('Electron main, preload, history worker & module host/preload built successfully.');
