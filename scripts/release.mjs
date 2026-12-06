// Cut a Vice release:  npm run release -- [patch|minor|major|<x.y.z>]   (default: patch)
//
// Bumps the version in package.json / package-lock.json, commits "Release vX.Y.Z", tags vX.Y.Z and
// pushes both. The tag starts .github/workflows/release.yml, which builds the installer on GitHub
// and publishes it as a release; installed copies then offer the update.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const bump = process.argv[2] || 'patch';
if (!/^(patch|minor|major|\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?)$/.test(bump)) {
  console.error(`Usage: npm run release -- [patch|minor|major|<x.y.z>]  (got "${bump}")`);
  process.exit(1);
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
// npm is npm.cmd on Windows, which needs a shell.
const npm = (...args) => execFileSync('npm', args, { stdio: 'inherit', shell: process.platform === 'win32' });

const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
if (branch !== 'main') {
  console.error(`Releases are cut from main (you are on ${branch}).`);
  process.exit(1);
}
if (git('status', '--porcelain', '--untracked-files=no')) {
  console.error('Commit or stash your changes first: the release commit must contain only the version bump.');
  process.exit(1);
}
git('fetch', 'origin', 'main', '--quiet');
if (git('rev-list', '--count', 'HEAD..origin/main') !== '0') {
  console.error('origin/main has commits you do not have: pull first.');
  process.exit(1);
}

npm('version', bump, '--no-git-tag-version');
const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version;
const tag = `v${version}`;
git('add', 'package.json', 'package-lock.json');
git('commit', '-m', `Release ${tag}`);
git('tag', '-a', tag, '-m', `Vice ${version}`);
execFileSync('git', ['push', 'origin', 'main', tag], { stdio: 'inherit' });
console.log(`\nPushed ${tag}. GitHub Actions is building the release:`);
console.log('  https://github.com/Heavyworks-Games/vice/actions/workflows/release.yml');
