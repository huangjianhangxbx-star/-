import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

await build({
  absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
  entryPoints: ['src/app.ts'], outfile: 'dist/app.js',
  bundle: true, platform: 'browser', format: 'iife', target: 'es2022',
});
