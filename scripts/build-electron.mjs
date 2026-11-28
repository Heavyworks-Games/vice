import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

fs.mkdirSync(path.resolve('dist-electron'), { recursive: true });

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
]);

console.log('Electron main & preload built successfully.');
