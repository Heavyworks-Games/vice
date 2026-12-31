// After npm install: node-pty's macOS helper is published without its execute bit (every terminal
// would fail with "posix_spawnp failed"), and Linux has no prebuilt binary.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve('node_modules', 'node-pty');
if (fs.existsSync(root) && process.platform !== 'win32') {
  for (const dir of ['darwin-arm64', 'darwin-x64']) {
    const helper = path.join(root, 'prebuilds', dir, 'spawn-helper');
    if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755);
  }
  if (process.platform === 'linux' && !fs.existsSync(path.join(root, 'build', 'Release', 'pty.node'))) {
    console.warn(
      'node-pty was not compiled: terminals will not start. Install python3, make and g++, then run\n' +
        '  npm rebuild node-pty'
    );
  }
}
