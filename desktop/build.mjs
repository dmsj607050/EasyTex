import { build } from 'esbuild';

await build({
  entryPoints: ['desktop/main.ts'],
  outfile: 'desktop-dist/main.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  sourcemap: true,
});
