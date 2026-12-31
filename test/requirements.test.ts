import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isRequirement, newestSdk, requirementInstall } from '../electron/services/requirements';
import { moduleNeeds, REQUIREMENTS } from '../src/shared/requirements';
import type { InstalledModule } from '../src/shared/types';

const sh = process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\sh.exe' : '/bin/sh';

test('every requirement can be installed on Linux and macOS, with valid scripts', (t) => {
  for (const platform of ['linux', 'darwin'] as const) {
    for (const req of REQUIREMENTS) {
      const how = requirementInstall(req, platform);
      assert.ok(how, `${req} on ${platform}`);
      assert.equal(how.file, '/bin/sh');
      if (fs.existsSync(sh)) execFileSync(sh, ['-n', '-c', how.args[1]]);
      else t.diagnostic('no sh: syntax not checked');
    }
  }
});

test('Windows uses winget, and the vendor page without it', () => {
  for (const req of REQUIREMENTS) {
    assert.equal(requirementInstall(req, 'win32'), null);
    const how = requirementInstall(req, 'win32', "C:\\Users\\O'Neil\\winget.exe");
    assert.ok(how?.args.at(-1)?.startsWith("& 'C:\\Users\\O''Neil\\winget.exe' install --id "));
  }
});

test('the package manager of the distribution is used', (t) => {
  if (!fs.existsSync(sh)) return t.skip('no sh');
  const script = requirementInstall('git', 'linux')!.args[1];
  const cases: Array<[string, string]> = [
    ['apt-get', 'apt-get install -y git'],
    ['dnf', 'dnf install -y git'],
    ['pacman', 'pacman -S --needed --noconfirm git'],
    ['zypper', 'zypper --non-interactive install git'],
    ['xbps-install', 'xbps-install -Sy git'],
    ['emerge', 'emerge --ask=n dev-vcs/git'],
  ];
  for (const [manager, expected] of cases) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vice-pm-'));
    try {
      // Only this package manager and an "id" that says root
      fs.writeFileSync(path.join(dir, manager), `#!/bin/sh\necho "${manager} $*"\n`, { mode: 0o755 });
      fs.writeFileSync(path.join(dir, 'id'), '#!/bin/sh\necho 0\n', { mode: 0o755 });
      const out = execFileSync(sh, ['-c', `PATH=$(cd "$FAKE" && pwd)\n${script}`], {
        encoding: 'utf8',
        env: { ...process.env, FAKE: dir.replace(/\\/g, '/') },
      });
      assert.ok(out.includes(expected), out);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('.NET SDK versions', () => {
  assert.equal(newestSdk('8.0.404 [C:\\x]\r\n10.0.101 [C:\\x]\r\n'), 10);
  assert.equal(newestSdk(''), 0);
});

test('modules: "needs" from the manifest, else what is known about published ones', () => {
  const mod = (id: string, needs?: unknown) => ({ id, manifest: { id, name: id, version: '1.0.0', needs } }) as unknown as InstalledModule;
  assert.deepEqual(moduleNeeds(mod('roslyn')), ['dotnet', 'git']);
  assert.deepEqual(moduleNeeds(mod('roslyn', [])), []);
  assert.deepEqual(moduleNeeds(mod('anything')), []);
  assert.equal(isRequirement('git'), true);
  assert.equal(isRequirement('toString'), false);
});
