// npm run test:smoke [-- <path of a packaged Vice>]: starts the real app with a throwaway profile,
// opens a shell tab, runs a command in it and looks for a missing CLI. Needs Node 22+ and, without a path, `npm run build`.
// Uses nothing from node_modules when testing a packaged Vice, so it can run on a bare machine.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const packaged = process.argv[2];
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'vice-smoke-'));
const userData = path.join(profile, 'data');
fs.mkdirSync(userData);
// Never touch this machine's Explorer menu, login items or global hotkey
fs.writeFileSync(
  path.join(userData, 'vice-settings.json'),
  JSON.stringify({ explorerContextMenu: false, startWithWindows: false, quakeShortcut: '', codexCommand: 'vice-smoke-no-such-cli' })
);
const env = { ...process.env, VICE_SMOKE: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const args = [`--user-data-dir=${userData}`, '--remote-debugging-port=0'];
if (process.platform === 'linux') args.push('--no-sandbox');
// Stays out of the way; a window that never shows cannot be captured
if (!process.env.VICE_SMOKE_SHOT) args.push('--minimized');
const file = packaged || createRequire(import.meta.url)('electron');
if (!packaged) args.unshift(path.resolve('.'));
const child = spawn(file, args, { env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });

let log = '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, ms, fn) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (child.exitCode !== null) throw new Error(`Vice exited (code ${child.exitCode}) while waiting for ${what}`);
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(200);
  }
}
child.stdout.on('data', (d) => (log += d));
child.stderr.on('data', (d) => (log += d));

let ws;
try {
  const port = await until('the debugging port', 30000, () => /DevTools listening on ws:\/\/[^:]+:(\d+)/.exec(log)?.[1]);
  const page = await until('the window', 30000, async () => {
    const list = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).catch(() => []);
    return list.find((t) => t.type === 'page' && t.url.includes('index.html'));
  });
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('debugger connection failed'));
  });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (m) => {
    const r = JSON.parse(m.data);
    waiting.get(r.id)?.(r);
    waiting.delete(r.id);
  };
  const send = (method, params) =>
    new Promise((resolve) => {
      waiting.set(++id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.error || r.result.exceptionDetails) {
      throw new Error(r.error?.message || r.result.exceptionDetails.exception?.description || 'evaluate failed');
    }
    return r.result.result.value;
  };

  await until('the UI', 20000, () => evaluate(`Boolean(document.querySelector('.start-page'))`));
  const os_ = await evaluate('window.termdesk.platform');
  if (os_ !== process.platform) throw new Error(`platform is ${os_}`);
  const winButtons = await evaluate(`Boolean(document.querySelector('.window-controls'))`);
  if (winButtons !== (process.platform !== 'darwin')) throw new Error('wrong window buttons for this OS');

  const tools = await evaluate('window.termdesk.checkTools()');
  console.log('shell:', tools.shell.path);
  // Codex points at a program that does not exist: a custom command is explained, not installed
  const info = await evaluate(`window.termdesk.getToolInstallInfo('codex')`);
  if (info.found || !info.customCommand || !info.url.startsWith('https://')) throw new Error(`install info: ${JSON.stringify(info)}`);

  // The question itself (answered "Not now")
  await evaluate(`window.termdesk.updateSettings({ codexCommand: 'codex' })`);
  const codex = await evaluate(`window.termdesk.getToolInstallInfo('codex')`);
  if (!codex.found) {
    await evaluate(`document.querySelector('.start-launch-card.tool-codex').click()`);
    await until('the install question', 15000, () => evaluate(`Boolean(document.querySelector('#tool-install-title'))`));
    if (process.env.VICE_SMOKE_SHOT) {
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(process.env.VICE_SMOKE_SHOT, Buffer.from(shot.result.data, 'base64'));
    }
    await evaluate(`[...document.querySelectorAll('.modal-footer .btn')].find((b) => b.textContent === 'Not now').click()`);
    await until('the question to close', 5000, () => evaluate(`!document.querySelector('#tool-install-title')`));
    if ((await evaluate('window.termdesk.listSessions()')).length) throw new Error('"Not now" still opened a tab');
    console.log('install question: ok');
    if (process.env.VICE_SMOKE_INSTALL) {
      // For real: download Codex with OpenAI's installer, then its session must start by itself
      await evaluate(`document.querySelector('.start-launch-card.tool-codex').click()`);
      await until('the install question', 15000, () => evaluate(`Boolean(document.querySelector('#tool-install-title'))`));
      await evaluate(`document.querySelector('.modal-footer .btn.primary').click()`);
      try {
        await until('Codex to start after the install', 180000, async () => {
          const list = await evaluate('window.termdesk.listSessions()');
          return list.length === 1 && list[0].tool === 'codex';
        });
      } catch (err) {
        for (const s of await evaluate('window.termdesk.listSessions()')) {
          console.error(s.title, s.status, s.exitCode, await evaluate(`window.termdesk.getCleanTranscript(${JSON.stringify(s.id)})`));
        }
        throw err;
      }
      if (!(await evaluate(`window.termdesk.getToolInstallInfo('codex')`)).found) throw new Error('codex is still not found');
      console.log('install: ok');
    }
  } else console.log('install question: skipped (codex is installed)');
  // A real shell in a real terminal
  const session = await evaluate(`window.termdesk.createSession({ tool: 'shell', cwd: '' })`);
  await sleep(1500);
  await evaluate(`window.termdesk.writeSession(${JSON.stringify(session.id)}, 'echo "vice-$((40+2))"\\r')`);
  await until('the shell to answer', 20000, async () =>
    (await evaluate(`window.termdesk.getCleanTranscript(${JSON.stringify(session.id)})`)).includes('vice-42')
  );
  await evaluate(`window.termdesk.killSession(${JSON.stringify(session.id)})`);
  console.log('shell session: ok');
  console.log('Smoke test passed.');
} catch (err) {
  console.error(String(err?.stack || err));
  console.error('--- Vice output ---\n' + log.slice(-4000));
  process.exitCode = 1;
} finally {
  ws?.close();
  // Only the instance started above
  if (child.exitCode === null) {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {}
  }
  await sleep(500);
  try {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  } catch {}
}
