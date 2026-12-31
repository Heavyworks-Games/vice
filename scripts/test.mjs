// npm test: bundles test/*.test.ts (they import the app's TypeScript) and runs them with node --test.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import esbuild from 'esbuild';

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'vice-test-'));
try {
  const tests = fs.readdirSync('test').filter((f) => f.endsWith('.test.ts'));
  await esbuild.build({
    entryPoints: tests.map((f) => path.join('test', f)),
    outdir: out,
    outExtension: { '.js': '.cjs' },
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    alias: { electron: path.resolve('test/electron-stub.cjs') },
    external: ['node-pty'],
  });
  const files = tests.map((f) => path.join(out, f.replace(/\.ts$/, '.cjs')));
  process.exitCode = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' }).status ?? 1;
} finally {
  fs.rmSync(out, { recursive: true, force: true });
}
