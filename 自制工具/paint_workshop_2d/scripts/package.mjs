import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import './build.mjs';

if (process.platform !== 'win32') throw Error('请在 Windows 生成本版便携工坊。');
const require = createRequire(import.meta.url);
const base = fileURLToPath(new URL('..', import.meta.url));
const metadata = require('../package.json');
const runtime = path.dirname(require('electron'));
const release = path.join(base, 'release');
const portable = path.join(release, `OSSASTRA-Paint-Workshop-2D-${metadata.version}-win-${process.arch}`);

async function copyWorkshop(directory) {
  const app = path.join(directory, 'resources', 'app');
  for (const folder of ['dist', 'src']) await fs.mkdir(path.join(app, folder), { recursive: true });
  for (const filename of ['package.json', 'index.html', 'dist/app.js', 'src/style.css'])
    await fs.copyFile(path.join(base, filename), path.join(app, filename));
  for (const folder of ['desktop', 'examples', 'protocol'])
    await fs.cp(path.join(base, folder), path.join(app, folder), { recursive: true });
  await fs.copyFile(path.join(base, 'README.md'), path.join(directory, 'README.md'));
}

await fs.mkdir(release, { recursive: true });
const existing = await fs.lstat(portable).catch(cause => {
  if (cause.code === 'ENOENT') return null;
  throw cause;
});
if (existing) {
  const packagedApp = path.join(portable, 'resources', 'app', 'package.json');
  if (!existing.isDirectory()) throw Error('请检查便携版输出目录。');
  const installed = JSON.parse(await fs.readFile(packagedApp, 'utf8'));
  if (installed.name !== metadata.name || installed.version !== metadata.version ||
      installed.devDependencies?.electron !== metadata.devDependencies.electron)
    throw Error('便携目录版本不同。请更新工坊版本后重新打包。');
  await copyWorkshop(portable);
} else {
  const staged = await fs.mkdtemp(path.join(release, 'build-'));
  await fs.cp(runtime, staged, {
    recursive: true,
    filter: source => path.basename(source) !== 'default_app.asar',
  });
  await fs.rename(path.join(staged, 'electron.exe'), path.join(staged, 'PaintWorkshop2D.exe'));
  await copyWorkshop(staged);
  await fs.rename(staged, portable);
}
process.stdout.write(path.join(portable, 'PaintWorkshop2D.exe') + '\n');
