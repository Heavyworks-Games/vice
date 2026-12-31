import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CLI_SOURCES, installInfo, installSpawn } from '../electron/services/cliInstaller';
import { pathKey } from '../electron/services/fsUtil';
import {
  adoptLoginShellPath,
  cleanPathDirs,
  defaultShell,
  findProgram,
  parseMarkedPath,
  shQuote,
  standardCliDirs,
} from '../electron/services/platform';
import { hasDownloadFor } from '../electron/services/updater';
import { hk, modKey, primaryKey } from '../src/shared/keys';
import { findPosixPaths } from '../src/shared/pathText';

test('PATH folders: absolute only, no duplicates, case matters on Linux', () => {
  assert.deepEqual(cleanPathDirs(['/usr/bin', '.', '', 'bin', '/usr/bin', '/USR/bin'], 'linux'), ['/usr/bin', '/USR/bin']);
  assert.deepEqual(cleanPathDirs(['C:\\A', '"c:\\a"', 'rel'], 'win32'), ['C:\\A']);
});

test('standard CLI folders include where the vendor installers put things', () => {
  assert.ok(standardCliDirs('linux', '/home/u', {}).includes('/home/u/.local/bin'));
  assert.ok(standardCliDirs('darwin', '/Users/u', {}).includes('/opt/homebrew/bin'));
  const win = standardCliDirs('win32', 'C:\\Users\\u', {});
  assert.ok(win.includes('C:\\Users\\u\\AppData\\Local\\agy\\bin'));
  assert.ok(win.includes('C:\\Users\\u\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin'));
});

test('login shell PATH is read between the marks, whatever else the shell prints', () => {
  assert.equal(parseMarkedPath('Welcome!\n__VICE_PATH__/a:/b\n__VICE_PATH__bye'), '/a:/b');
  assert.equal(parseMarkedPath('nothing'), '');
});

test('path comparison follows the file system', () => {
  assert.equal(pathKey('/Home/A', 'linux'), '/Home/A');
  assert.equal(pathKey('/Users/A', 'darwin'), '/users/a');
  assert.equal(pathKey('C:\\A', 'win32'), 'c:\\a');
});

test('finds node on this machine; never a relative path', async () => {
  await adoptLoginShellPath();
  const node = findProgram(process.platform === 'win32' ? 'node.exe' : 'node');
  assert.ok(node && path.isAbsolute(node));
  assert.equal(findProgram('./node'), undefined);
  assert.equal(findProgram('surely-not-a-program-xyz'), undefined);
  assert.ok(defaultShell());
});

test('installers: official https sources, right script per OS, custom commands reported', () => {
  for (const tool of ['claude', 'codex', 'agy'] as const) {
    assert.match(CLI_SOURCES[tool].sh, /^https:\/\/.+\.sh$/);
    assert.match(CLI_SOURCES[tool].ps1, /^https:\/\/.+\.ps1$/);
    const win = installSpawn(tool, 'C:\\ps.exe', 'win32');
    assert.equal(win.file, 'C:\\ps.exe');
    assert.ok(win.args.at(-1)?.includes(CLI_SOURCES[tool].ps1));
    const mac = installSpawn(tool, '', 'darwin');
    assert.equal(mac.file, '/bin/sh');
    assert.ok(mac.args[1].includes(CLI_SOURCES[tool].sh));
  }
  assert.equal(installInfo('claude', false, 'claude', 'linux').customCommand, undefined);
  assert.equal(installInfo('claude', false, '/opt/claude', 'linux').customCommand, '/opt/claude');
});

test('the Unix install script runs what it downloads and reports failures', (t) => {
  // Git for Windows has sh too, so this also runs on Windows development machines
  const sh = process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\sh.exe' : '/bin/sh';
  if (!fs.existsSync(sh)) return t.skip('no sh');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vice-inst-'));
  try {
    const fake = path.join(dir, 'curl');
    const script = installSpawn('claude', '', 'linux').args[1];
    const run = () =>
      execFileSync(sh, ['-c', `PATH="$(cd "$FAKE" && pwd):$PATH"; ${script}`], {
        encoding: 'utf8',
        env: { ...process.env, FAKE: dir.replace(/\\/g, '/') },
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    // curl -fsSL <url> -o <file>
    fs.writeFileSync(fake, '#!/bin/sh\necho "echo installed-from $2" > "$4"\n', { mode: 0o755 });
    assert.match(run(), /installed-from https:\/\/claude\.ai\/install\.sh/);
    fs.writeFileSync(fake, '#!/bin/sh\necho "exit 7" > "$4"\n', { mode: 0o755 });
    assert.throws(run, (e: { status?: number }) => e.status === 7);
    fs.writeFileSync(fake, '#!/bin/sh\nexit 22\n', { mode: 0o755 });
    assert.throws(run, (e: { status?: number }) => e.status === 22);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sh quoting', () => assert.equal(shQuote("it's"), `'it'\\''s'`));

test('macOS / Linux paths in terminal text', () => {
  const texts = (s: string) => findPosixPaths(s).map((h) => h.text);
  assert.deepEqual(texts('Wrote /home/u/app/src/main.ts:12:3.'), ['/home/u/app/src/main.ts:12:3']);
  assert.deepEqual(texts('open "/Users/me/My Game/a b.png" now'), ['/Users/me/My Game/a b.png']);
  assert.deepEqual(texts('(~/dev/vice/README.md)'), ['~/dev/vice/README.md']);
  assert.deepEqual(texts('see https://example.com/a/b and use /clear or and/or'), []);
  const s = 'x /tmp/a/b.txt';
  assert.equal(s.slice(findPosixPaths(s)[0].index), '/tmp/a/b.txt');
});

test('shortcuts: Cmd on a Mac, where Ctrl belongs to the terminal', () => {
  const ctrl = { ctrlKey: true, metaKey: false };
  const cmd = { ctrlKey: false, metaKey: true };
  assert.equal(primaryKey(ctrl, true), false);
  assert.equal(primaryKey(cmd, true), true);
  assert.equal(modKey(ctrl, false), true);
  assert.equal(primaryKey(cmd, false), false);
  assert.equal(hk('New tab (Ctrl+Shift+T)', true), 'New tab (Cmd+Shift+T)');
  assert.equal(hk('Ctrl+Tab', true), 'Ctrl+Tab');
  assert.equal(hk('Alt+W', false), 'Alt+W');
});

test('an update is offered only when the release has a file for this computer', () => {
  const names = ['Vice-Setup-1.0.0.exe', 'Vice-1.0.0-mac-arm64.dmg', 'Vice-1.0.0-linux-x64.tar.gz', 'SHA256SUMS.txt'];
  assert.equal(hasDownloadFor(names, 'win32', 'x64'), true);
  assert.equal(hasDownloadFor(names, 'darwin', 'arm64'), true);
  assert.equal(hasDownloadFor(names, 'darwin', 'x64'), false);
  assert.equal(hasDownloadFor(names, 'linux', 'x64'), true);
  assert.equal(hasDownloadFor(names, 'linux', 'arm64'), false);
});
