// npm run test:smoke [-- <path of a packaged Vice>]: starts the real app with a throwaway profile,
// opens a shell tab, runs a command in it and looks for a missing CLI. Needs Node 22+ and, without a path, `npm run build`.
// VICE_SMOKE_INSTALL=1: really install what the first-start setup offers, and Codex.
// VICE_SMOKE_MODULES=<dir>;<dir>: load these module folders and open each one (source builds only).
// VICE_SMOKE_SHOT=<file.png>: save a picture of the first question.
// Uses nothing from node_modules when testing a packaged Vice, so it can run on a bare machine.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const packaged = process.argv[2];
// GitHub Actions: what went wrong, shown on the run's page as well
const problems = [];
const printError = console.error;
console.error = (...parts) => {
  problems.push(parts.join(' '));
  printError(...parts);
};
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'vice-smoke-'));
const userData = path.join(profile, 'data');
fs.mkdirSync(userData);
// Never touch this machine's Explorer menu, login items or global hotkey
fs.writeFileSync(
  path.join(userData, 'vice-settings.json'),
  JSON.stringify({ explorerContextMenu: false, startWithWindows: false, quakeShortcut: '', codexCommand: 'vice-smoke-no-such-cli' })
);
const env = { ...process.env, VICE_SMOKE: '1' };
if (!process.env.CI) {
  // Modules and installers write to the home folder (agent configs, ~/.local): use a throwaway one
  const home = path.join(profile, 'home');
  const roaming = path.join(home, 'AppData', 'Roaming');
  const local = path.join(home, 'AppData', 'Local');
  for (const d of [roaming, local]) fs.mkdirSync(d, { recursive: true });
  Object.assign(env, { HOME: home, USERPROFILE: home, APPDATA: roaming, LOCALAPPDATA: local, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex') });
  delete env.XDG_CONFIG_HOME;
  delete env.XDG_DATA_HOME;
}
if (process.env.VICE_SMOKE_MODULES) {
  env.VICE_MODULES_DEV_LOAD = process.env.VICE_SMOKE_MODULES;
  env.VICE_MODULES_DEV_NOCONFIRM = '1';
}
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

/** A DevTools connection to one page. `errors`: uncaught exceptions in it. */
async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('debugger connection failed'));
  });
  let id = 0;
  const waiting = new Map();
  const errors = [];
  ws.onmessage = (m) => {
    const r = JSON.parse(m.data);
    if (r.method === 'Runtime.exceptionThrown') {
      const d = r.params.exceptionDetails;
      errors.push(d.exception?.description || d.text);
    }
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
  return { ws, send, evaluate, errors };
}

let ws;
try {
  const port = await until('the debugging port', 30000, () => /DevTools listening on ws:\/\/[^:]+:(\d+)/.exec(log)?.[1]);
  const page = await until('the window', 30000, async () => {
    const list = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).catch(() => []);
    return list.find((t) => t.type === 'page' && t.url.includes('index.html'));
  });
  const main = await connect(page.webSocketDebuggerUrl);
  ws = main.ws;
  const { send, evaluate } = main;

  await until('the UI', 20000, () => evaluate(`Boolean(document.querySelector('.start-page'))`));
  const os_ = await evaluate('window.termdesk.platform');
  if (os_ !== process.platform) throw new Error(`platform is ${os_}`);
  const winButtons = await evaluate(`Boolean(document.querySelector('.window-controls'))`);
  if (winButtons !== (process.platform !== 'darwin')) throw new Error('wrong window buttons for this OS');

  const tools = await evaluate('window.termdesk.checkTools()');
  console.log('shell:', tools.shell.path);
  const has = (sel) => evaluate(`Boolean(document.querySelector(${JSON.stringify(sel)}))`);
  const button = (text) =>
    evaluate(`[...document.querySelectorAll('.modal-footer .btn')].find((b) => b.textContent.trim() === ${JSON.stringify(text)}).click()`);
  const picture = async () => {
    if (!process.env.VICE_SMOKE_SHOT || fs.existsSync(process.env.VICE_SMOKE_SHOT)) return;
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(process.env.VICE_SMOKE_SHOT, Buffer.from(shot.result.data, 'base64'));
  };
  const showTabs = async () => {
    for (const t of await evaluate('window.termdesk.listSessions()')) {
      console.error(`--- ${t.title} (${t.status} ${t.exitCode ?? ''})\n` + (await evaluate(`window.termdesk.getCleanTranscript(${JSON.stringify(t.id)})`)));
    }
  };

  // First start: Vice asks about missing programs
  const state = {};
  for (const t of ['claude', 'codex', 'agy', 'node', 'git', 'dotnet', 'python']) {
    state[t] = await evaluate(`window.termdesk.getToolInstallInfo('${t}')`);
  }
  console.log('programs:', Object.values(state).map((i) => `${i.tool} ${i.found ? 'yes' : i.manual ? 'no (manual)' : 'no'}`).join(', '));
  if (!state.node.found || !state.git.found || !(state.claude.found || state.codex.found || state.agy.found)) {
    await until('the setup question', 15000, () => has('#setup-title'));
    await sleep(400);
    await picture();
    const wanted = ['node', 'git'].filter((t) => !state[t].found && !state[t].manual);
    if (process.env.VICE_SMOKE_INSTALL && wanted.length) {
      await evaluate(`document.querySelector('[aria-labelledby=setup-title] .btn.primary').click()`);
      try {
        for (const t of wanted) await until(`${t} to be installed`, 300000, () => evaluate(`window.termdesk.getToolInstallInfo('${t}').then((i) => i.found)`));
        await until('the install tabs to close', 20000, async () => !(await evaluate('window.termdesk.listSessions()')).length);
      } catch (err) {
        await showTabs();
        throw err;
      }
      console.log(`setup installed: ${wanted.join(', ')}`);
    } else await button('Not now');
    await until('the setup question to close', 5000, async () => !(await has('#setup-title')));
    console.log('setup question: ok');
  } else console.log('setup question: skipped (nothing important is missing)');
  if (!(await evaluate('window.termdesk.getSettings()')).setupShown) throw new Error('the setup question would come back');

  // Codex points at a program that does not exist: a custom command is explained, not installed
  const info = await evaluate(`window.termdesk.getToolInstallInfo('codex')`);
  if (info.found || !info.customCommand || !info.url.startsWith('https://')) throw new Error(`install info: ${JSON.stringify(info)}`);

  // The question itself (answered "Not now")
  await evaluate(`window.termdesk.updateSettings({ codexCommand: 'codex' })`);
  const codex = await evaluate(`window.termdesk.getToolInstallInfo('codex')`);
  if (!codex.found) {
    await evaluate(`document.querySelector('.start-launch-card.tool-codex').click()`);
    await until('the install question', 15000, () => evaluate(`Boolean(document.querySelector('#tool-install-title'))`));
    await picture();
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
        await showTabs();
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

  if (process.env.VICE_SMOKE_MODULES) {
    const count = process.env.VICE_SMOKE_MODULES.split(';').filter(Boolean).length;
    const mods = await until('the modules to load', 60000, async () => {
      const list = await evaluate('window.termdesk.modules.list()');
      return list.length >= count && list;
    });
    const failed = [];
    for (const m of mods) {
      const name = m.manifest.ui?.title || m.manifest.name;
      try {
        if (m.manifest.ui) {
          await until('its button', 10000, () =>
            evaluate(`(() => { const b = document.querySelector('[aria-label=' + CSS.escape(${JSON.stringify(`Open ${m.manifest.name}`)}) + '], [aria-label=' + CSS.escape(${JSON.stringify(`Open ${name}`)}) + ']'); b?.click(); return Boolean(b); })()`)
          );
        } else await evaluate(`window.termdesk.modules.launch(${JSON.stringify(m.id)}, {})`);
        let view;
        if (m.manifest.ui) {
          const target = await until('its page', 20000, async () => {
            const list = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).catch(() => []);
            return list.find((t) => t.url.startsWith(`vice-module://${m.id}/`));
          });
          view = await connect(target.webSocketDebuggerUrl);
          await view.send('Runtime.enable', {}); // also reports exceptions thrown before
          await until('its page to show something', 20000, () => view.evaluate(`document.readyState === 'complete' && document.body.innerText.trim().length > 0`));
        }
        if (m.manifest.backend) {
          await until('its backend', 30000, async () => {
            const now = (await evaluate('window.termdesk.modules.list()')).find((x) => x.id === m.id);
            if (now.state === 'crashed' || now.error) throw new Error(now.error || 'crashed');
            return now.state === 'running';
          });
        }
        await sleep(1500);
        const now = (await evaluate('window.termdesk.modules.list()')).find((x) => x.id === m.id);
        if (now.error || now.state === 'crashed') throw new Error(now.error || 'crashed');
        if (view?.errors.length) throw new Error(`page error: ${view.errors[0]}`);
        view?.ws.close();
        // Asked for a program it needs
        const asked = await evaluate(`document.querySelector('#tool-install-title')?.textContent || ''`);
        if (asked) await button('Not now');
        console.log(`module ${m.id}: ok${asked ? ` (asked: ${asked})` : ''}`);
      } catch (err) {
        failed.push(m.id);
        console.error(`module ${m.id}: FAILED ${err.message}`);
      }
    }
    if (failed.length) throw new Error(`modules failed: ${failed.join(', ')}`);
  }
  console.log('Smoke test passed.');
} catch (err) {
  console.error(String(err?.stack || err));
  console.error('--- Vice output ---\n' + log.slice(-4000));
  process.exitCode = 1;
  if (process.env.CI) {
    const text = problems.join('\n').slice(0, 3500);
    console.log('::error::' + text.replace(/%/g, '%25').replace(/\r/g, '').replace(/\n/g, '%0A'));
  }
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
