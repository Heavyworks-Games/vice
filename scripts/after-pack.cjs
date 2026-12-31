// electron-builder afterPack. The `vice` command must be executable (a Windows checkout loses that).
// macOS: terminals need the execute bit of node-pty's helper, and
// Apple Silicon only starts signed programs, so an unsigned build gets an ad-hoc signature.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName === 'linux') fs.chmodSync(path.join(context.appOutDir, 'resources', 'bin', 'vice'), 0o755);
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const prebuilds = path.join(app, 'Contents', 'Resources', 'app.asar.unpacked', 'node_modules', 'node-pty', 'prebuilds');
  for (const dir of fs.existsSync(prebuilds) ? fs.readdirSync(prebuilds) : []) {
    const helper = path.join(prebuilds, dir, 'spawn-helper');
    if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755);
  }
  fs.chmodSync(path.join(app, 'Contents', 'Resources', 'bin', 'vice'), 0o755);
  if (!process.env.CSC_LINK) execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
};
