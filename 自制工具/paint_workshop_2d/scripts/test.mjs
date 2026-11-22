import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const tests = new URL('../tests/', import.meta.url);
const files = readdirSync(tests).filter(name => /\.test\.(cjs|mjs|js|ts)$/.test(name));
const result = spawnSync(process.execPath, ['--experimental-strip-types', '--test',
  ...files.map(name => fileURLToPath(new URL(name, tests)))], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
