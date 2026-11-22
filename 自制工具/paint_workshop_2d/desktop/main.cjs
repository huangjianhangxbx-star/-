const { app, BrowserWindow, dialog, ipcMain, nativeImage, session, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { watch } = require('node:fs');
const { pathToFileURL } = require('node:url');
const { UnityConnection } = require('./unity.cjs');
const { ImageLimit, DocumentLimit, contained, error, fileRevision, listPngs, pathKey, pngInfo,
  sourcePath, readDocument, readPng, versionedWrite, writeDocument } = require('./storage.cjs');

const entry = path.join(__dirname, '..', 'index.html');
const entryUrl = pathToFileURL(entry).href;
const workspaceExtension = '.xhpaint.json';
const allowedWorkspaces = new Set();
const allowedOutputs = new Set();
const watched = new Map();
const ownWrites = new Map();
let window, preferencesFile, baseFolder;
let settings = { roots: [], recent: [], outputs: [] };
let preferenceWrites = Promise.resolve();
let shuttingDown = false;

app.setName('星骸 2D 绘图工坊');
const testingProfile = process.env.OSSASTRA_PAINT_TEST_PROFILE;
if (testingProfile && path.isAbsolute(testingProfile)) app.setPath('userData', testingProfile);
const unity = new UnityConnection(rememberWrite);

function rememberWrite(file, revision) {
  if (ownWrites.size > 90) ownWrites.clear();
  ownWrites.set(pathKey(file), revision);
}

function persistSettings() {
  const bytes = Buffer.from(JSON.stringify(settings));
  preferenceWrites = preferenceWrites.catch(() => {}).then(async () =>
    versionedWrite(preferencesFile, bytes, await fileRevision(preferencesFile, DocumentLimit), DocumentLimit));
  return preferenceWrites;
}

async function loadSettings() {
  await fs.mkdir(app.getPath('userData'), { recursive: true });
  preferencesFile = path.join(app.getPath('userData'), 'workshop-preferences.json');
  baseFolder = path.join(app.getPath('userData'), 'editable-bases');
  await fs.mkdir(baseFolder, { recursive: true });
  baseFolder = await fs.realpath(baseFolder);
  const old = await fs.readFile(preferencesFile, 'utf8').then(JSON.parse).catch(() => null);
  const absolutePaths = values => Array.isArray(values) ? values.filter(value => typeof value === 'string' && path.isAbsolute(value)) : [];
  if (!old) return;
  settings.roots = absolutePaths(old.roots);
  settings.outputs = absolutePaths(old.outputs);
  settings.recent = (Array.isArray(old.recent) ? old.recent : []).filter(item =>
    typeof item?.path === 'string' && path.isAbsolute(item.path) && typeof item.title === 'string').slice(0, 16);
  for (const item of settings.recent) allowedWorkspaces.add(pathKey(item.path));
  for (const file of settings.outputs) allowedOutputs.add(pathKey(file));
}

function startWatching(root) {
  const key = pathKey(root);
  if (watched.has(key)) return;
  const debounce = new Map();
  let watcher;
  try { watcher = watch(root, { recursive: true }); }
  catch (cause) { console.warn('素材目录监听未启用，仍可手动刷新。', cause.message); return; }
  watched.set(key, { watcher, debounce });
  watcher.on('change', (_event, filename) => {
    if (filename != null && /(^|[\\/])\.paint-[^\\/]+\.tmp$/i.test(filename)) return;
    const relative = typeof filename === 'string' && /\.png$/i.test(filename) ? filename.replace(/\\/g, '/') : null;
    clearTimeout(debounce.get(relative));
    debounce.set(relative, setTimeout(async () => {
      debounce.delete(relative);
      const candidate = relative == null ? null : path.resolve(root, relative);
      if (candidate && contained(root, candidate)) {
        const savedRevision = ownWrites.get(pathKey(candidate));
        if (savedRevision) {
          const current = await fileRevision(candidate).catch(() => null);
          if (current === savedRevision) return;
          ownWrites.delete(pathKey(candidate));
        }
      }
      if (!window?.isDestroyed()) window?.webContents.send('paint:asset-changed', { root, relative: relative ?? '' });
    }, 210));
  });
  watcher.on('error', cause => { console.warn('素材目录监听已断开。', cause.message); stopWatching(key); });
}

function stopWatching(key) {
  const entry = watched.get(key);
  if (!entry) return;
  entry.watcher.close();
  for (const timeout of entry.debounce.values()) clearTimeout(timeout);
  watched.delete(key);
}

async function grantedRoot(root) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw error('source', '先选择素材目录。');
  const resolved = await fs.realpath(root);
  const expected = settings.roots.find(item => pathKey(item) === pathKey(resolved));
  if (!expected) throw error('source', '请选择要重新关联的素材目录。');
  return expected;
}

async function scan(root) {
  const resolved = await grantedRoot(root);
  startWatching(resolved);
  return { root: resolved, records: await listPngs(resolved) };
}

async function chooseFolder() {
  const chosen = await dialog.showOpenDialog(window, { title: '关联素材目录', properties: ['openDirectory'] });
  if (chosen.canceled) return null;
  const root = await fs.realpath(chosen.filePaths[0]);
  if (grantRoot(root)) await persistSettings();
  return scan(root);
}

function grantRoot(root) {
  if (settings.roots.some(item => pathKey(item) === pathKey(root))) return false;
  settings.roots.push(root);
  return true;
}

async function readAsset(root, relative, options) {
  const file = await sourcePath(await grantedRoot(root), relative);
  const image = await readPng(file);
  const bound = 144;
  if (options?.thumbnail && (Math.max(image.width, image.height) > bound || image.bytes.length > 64 * 1024)) {
    const source = nativeImage.createFromBuffer(image.bytes);
    if (source.isEmpty()) throw error('png', 'PNG 无法解码，保留上次有效预览。');
    const resize = image.width >= image.height ? { width: Math.min(bound, image.width) } : { height: Math.min(bound, image.height) };
    image.bytes = source.resize(resize).toPNG();
  }
  return image;
}

async function readExternalPng(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || path.extname(file).toLowerCase() !== '.png')
    throw error('source', '请选择关联目录中的 PNG。');
  const resolved = await fs.realpath(file);
  if (!settings.roots.some(root => contained(root, resolved)) && !allowedOutputs.has(pathKey(resolved)) &&
      !(pathKey(path.dirname(resolved)) === pathKey(baseFolder) && /^[a-f0-9]{64}\.png$/.test(path.basename(resolved))))
    throw error('source', '素材位置未关联。请先选择它所在的目录。');
  return readPng(resolved);
}

async function pinAsset(root, relative) {
  const { bytes, revision, width, height } = await readAsset(root, relative);
  const file = path.join(baseFolder, `${revision}.png`);
  const present = await fileRevision(file);
  if (present === null) {
    try { await versionedWrite(file, bytes); }
    catch (cause) { if (cause.code !== 'conflict' || await fileRevision(file) !== revision) throw cause; }
  } else if (present !== revision) throw error('source', '编辑基底与记录不一致。');
  return { path: file, revision, width, height };
}

async function rememberWorkspace(result) {
  const file = result.path;
  allowedWorkspaces.add(pathKey(file));
  settings.recent = [{ path: file, title: result.document.name },
    ...settings.recent.filter(item => pathKey(item.path) !== pathKey(file))].slice(0, 16);
  await persistSettings();
  return result;
}

async function normalizeReferences(result) {
  const folder = path.dirname(result.path);
  const document = result.document;
  let changed = false;
  if (Array.isArray(document.libraryRoots)) {
    document.libraryRoots = (await Promise.all(document.libraryRoots.map(async root => {
      if (typeof root !== 'string' || !root || path.isAbsolute(root)) return root;
      const proposed = path.resolve(folder, root);
      if (!contained(folder, proposed)) return null;
      const local = await fs.realpath(proposed).catch(() => null);
      if (local != null) {
        if (!contained(folder, local)) return null;
        if (!(await fs.stat(local).catch(() => null))?.isDirectory()) return null;
        changed = grantRoot(local) || changed;
      }
      return local ?? proposed;
    }))).filter(root => typeof root === 'string' && root.length > 0);
  }
  for (const source of document.sources ?? []) {
    if (source == null) continue;
    for (const field of ['path', 'basePath']) {
      const name = source[field];
      if (typeof name === 'string' && name && !path.isAbsolute(name)) {
        const candidate = path.resolve(folder, name);
        if (contained(folder, candidate)) source[field] = candidate;
      }
    }
  }
  if (changed) await persistSettings();
  return result;
}

async function openWorkspace() {
  const chosen = await dialog.showOpenDialog(window, { title: '打开绘图工坊工程', properties: ['openFile'],
    filters: [{ name: '绘图工坊工程', extensions: ['json'] }] });
  if (chosen.canceled) return null;
  const file = await fs.realpath(chosen.filePaths[0]);
  return rememberWorkspace(await normalizeReferences(await readDocument(file)));
}

async function readWorkspace(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || !allowedWorkspaces.has(pathKey(file)))
    throw error('source', '请用打开工程选择该文件。');
  return rememberWorkspace(await normalizeReferences(await readDocument(await fs.realpath(file))));
}

async function openExample() {
  const file = path.join(__dirname, '..', 'examples', '冷灰岩洞组合.xhpaint.json');
  const result = await normalizeReferences(await readDocument(file));
  return { ...result, path: '', revision: '' };
}

function safeName(name, fallback, extension) {
  const clean = typeof name === 'string' ? name.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/[. ]+$/, '').slice(0, 90) : '';
  const stem = clean || fallback;
  return stem.toLowerCase().endsWith(extension) ? stem : stem + extension;
}

async function chooseOutput({ title, requested, suggestion, extension, filter }) {
  const chosen = await dialog.showSaveDialog(window, { title, defaultPath: requested && path.isAbsolute(requested) ? requested : suggestion,
    showOverwriteConfirmation: true, filters: [{ name: filter, extensions: [extension.split('.').at(-1)] }] });
  if (chosen.canceled || !chosen.filePath) return null;
  const file = chosen.filePath;
  if (!file.toLowerCase().endsWith(extension)) throw error('format', `文件名需以 ${extension} 结尾。`);
  const current = await fileRevision(file, DocumentLimit);
  return { file, current };
}

async function saveWorkspace({ path: requested, document, expectedRevision, suggestedName } = {}) {
  let file = requested;
  let current = expectedRevision;
  if (typeof file !== 'string' || !allowedWorkspaces.has(pathKey(file))) {
    const chosen = await chooseOutput({ title: '保存绘图工坊工程', requested,
      suggestion: safeName(suggestedName ?? document?.name, '未命名画板', workspaceExtension),
      extension: workspaceExtension, filter: '绘图工坊工程' });
    if (!chosen) return null;
    ({ file, current } = chosen);
  }
  return rememberWorkspace(await writeDocument(file, document, current));
}

async function exportPng({ path: requested, bytes, expectedRevision, sourcePaths = [], suggestedName } = {}) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > ImageLimit) throw error('png', '请先合成有效 PNG。');
  const png = Buffer.from(bytes);
  const size = pngInfo(png);
  let file = requested;
  let current = expectedRevision;
  if (typeof file !== 'string' || !allowedOutputs.has(pathKey(file))) {
    const chosen = await chooseOutput({ title: '导出透明 PNG', requested, suggestion: safeName(suggestedName, '绘图成品', '.png'),
      extension: '.png', filter: 'PNG' });
    if (!chosen) return null;
    ({ file, current } = chosen);
  }
  const canonical = await fs.realpath(file).catch(() => path.resolve(file));
  for (const input of sourcePaths) {
    if (typeof input !== 'string' || !path.isAbsolute(input)) throw error('source', '存在无法确认的素材路径。');
    const actual = await fs.realpath(input).catch(() => path.resolve(input));
    if (pathKey(actual) === pathKey(canonical)) throw error('self-input', '请选择另一张 PNG，或先锁定原图为编辑基底。');
  }
  const revision = await versionedWrite(canonical, png, current);
  rememberWrite(canonical, revision);
  allowedOutputs.add(pathKey(canonical));
  settings.outputs = [canonical, ...settings.outputs.filter(item => pathKey(item) !== pathKey(canonical))].slice(0, 30);
  await persistSettings();
  return { path: canonical, revision, ...size };
}

function action(name, invoke) {
  ipcMain.handle(`paint:${name}`, async (event, ...args) => {
    if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== entryUrl)
      return { ok: false, code: 'sender', message: '调用来源不是工坊窗口。' };
    try { return { ok: true, value: await invoke(...args) }; }
    catch (cause) { return { ok: false, code: cause.code ?? 'internal', message: cause.message ?? '操作失败。' }; }
  });
}

app.whenReady().then(async () => {
  await loadSettings();
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_request, done) => done({ cancel: true }));
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  window = new BrowserWindow({ width: 1280, height: 820, minWidth: 880, minHeight: 605, backgroundColor: '#1a1d21',
    show: process.env.OSSASTRA_PAINT_TEST_HIDDEN !== '1',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false } });
  window.setMenuBarVisibility(false);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (url !== entryUrl) event.preventDefault(); });
  action('chooseAssetFolder', chooseFolder);
  action('scanAssetFolder', scan);
  action('readAsset', readAsset);
  action('openAsset', async (root, relative) => {
    const file = await sourcePath(await grantedRoot(root), relative);
    const problem = await shell.openPath(file);
    if (problem) throw error('source', '系统未能打开 PNG。');
  });
  action('revealAsset', async (root, relative) => shell.showItemInFolder(await sourcePath(await grantedRoot(root), relative)));
  action('pinAsset', pinAsset);
  action('readExternalPng', readExternalPng);
  action('openWorkspace', openWorkspace);
  action('openExample', openExample);
  action('readWorkspace', readWorkspace);
  action('saveWorkspace', saveWorkspace);
  action('recentWorkspaces', () => settings.recent);
  action('exportPng', exportPng);
  action('unityConnect', async ({ projectPath } = {}) => {
    const chosen = await dialog.showOpenDialog(window, { title: '选择已打开的 Unity 工程根目录',
      defaultPath: typeof projectPath === 'string' ? projectPath : undefined, properties: ['openDirectory'] });
    return chosen.canceled ? null : unity.connect(chosen.filePaths[0]);
  });
  for (const method of ['state', 'targets', 'frame', 'preview', 'cancel', 'commit', 'disconnect'])
    action(`unity:${method}`, (...args) => unity[method](...args));
  await window.loadFile(entry);
}).catch(cause => { console.error(cause); app.exit(1); });

app.on('window-all-closed', () => app.quit());
app.on('before-quit', event => {
  if (shuttingDown) return;
  event.preventDefault();
  shuttingDown = true;
  for (const root of [...watched.keys()]) stopWatching(root);
  const guard = new Promise(resolve => setTimeout(resolve, 2500).unref());
  Promise.race([guard, Promise.allSettled([preferenceWrites, unity.disconnect()])]).then(() => app.quit());
});
