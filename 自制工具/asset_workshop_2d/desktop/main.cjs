const { app, BrowserWindow, clipboard, dialog, ipcMain, session } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { runtimePaths, isTrustedSender } = require('./runtime.cjs');
const { createTaskSession, TaskSessionError } = require('./task-session.cjs');
const { readClipboardReference } = require('./clipboard-png.cjs');
const paths = runtimePaths(path.resolve(__dirname, '..'));
// Smoke tests use an isolated native profile; renderer code cannot select paths.
const testProfile = process.argv.find(argument => argument.startsWith('--test-profile='));
if (testProfile && process.argv.includes('--test-hidden')) {
  const selected = testProfile.slice('--test-profile='.length);
  if (!path.isAbsolute(selected)) throw Error('测试 profile 必须是绝对路径');
  paths.userData = selected;
}
const entryUrl = pathToFileURL(path.join(__dirname, 'index.html')).href;
app.setName('星骸 2D 素材任务工坊');
app.setPath('userData', paths.userData);
app.commandLine.appendSwitch('disable-background-networking');
let win;
let exporting = false;

app.whenReady().then(async () => {
  // The app only loads local files; deny remote protocols at the session boundary too.
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_request, done) => done({ cancel: true }),
  );
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  win = new BrowserWindow({
    title: '星骸 2D 素材任务工坊', width: 1080, height: 820,
    minWidth: 760, minHeight: 640, show: !process.argv.includes('--test-hidden'),
    backgroundColor: '#1a1d21',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, sandbox: true, nodeIntegration: false,
    },
  });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => { if (url !== entryUrl) event.preventDefault(); });
  const taskSession = createTaskSession({
    base: paths.base,
    styleConfigPath: path.join(paths.userData, 'project-style-contract.json'),
    readClipboardReference: () => readClipboardReference(clipboard),
    pickReferences: () => dialog.showOpenDialog(win, {
      title: '添加参考 PNG', properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'PNG 图像', extensions: ['png'] }],
    }),
    pickExportPath: ({ defaultFileName }) => dialog.showSaveDialog(win, {
      title: '保存任务 ZIP', defaultPath: defaultFileName,
      filters: [{ name: 'ZIP 任务包', extensions: ['zip'] }],
      showOverwriteConfirmation: false,
    }),
  });
  app.on('before-quit', () => taskSession.dispose());
  let tileReferencesTouched = false;
  const referenceMutation = async (operation) => {
    const result = await operation();
    if (!result?.cancelled) tileReferencesTouched = true;
    return result;
  };
  const guarded = (name, fn, safeErrors = false) => ipcMain.handle(name, async (event, ...args) => {
    if (!isTrustedSender(event, win.webContents, entryUrl)) throw Error('拒绝未知调用');
    try { return { ok: true, value: await fn(...args) }; }
    catch (error) {
      if (safeErrors) {
        if (error instanceof TaskSessionError) {
          return { ok: false, error: error.message, code: error.code, field: error.field };
        }
        return { ok: false, error: '操作失败，请检查输入后重试。', code: 'internal-error' };
      }
      return { ok: false, error: error.message };
    }
  });
  guarded('2dw:info', () => ({
    name: app.getName(), version: app.getVersion(), userData: app.getPath('userData'),
    outputDirectory: paths.outputDirectory, electron: process.versions.electron,
  }));
  const proof = () => import(pathToFileURL(path.join(paths.base, 'scripts', 'make-proof.mjs')).href);
  guarded('2dw:check', async () => (await proof()).checkProof(paths.base));
  guarded('2dw:export', async () => {
    if (exporting) throw Error('导出正在进行，请等待结果。');
    exporting = true;
    try { return await (await proof()).makeProof(paths.base); }
    finally { exporting = false; }
  });
  guarded('2dw:choices', () => taskSession.choices(), true);
  guarded('2dw:task-info', () => taskSession.taskInfo(), true);
  guarded('2dw:save-project-style-contract', contract => taskSession.saveProjectStyleContract(contract), true);
  guarded('2dw:begin-task', payload => referenceMutation(() => taskSession.beginTask(payload)), true);
  guarded('2dw:copy-task-id', () => clipboard.writeText(taskSession.taskInfo().taskId), true);
  guarded('2dw:save-environment-proposal', async text => {
    const proposal = require('./environment-proposal.cjs'); proposal.makeProposal(text);
    const chosen = await dialog.showSaveDialog(win, {title:'保存待审场景规则草稿',defaultPath:'environment-style-candidate.json',filters:[{name:'JSON 草稿',extensions:['json']}],showOverwriteConfirmation:false});
    return proposal.saveProposal(text, chosen.canceled ? null : chosen.filePath);
  });
  guarded('2dw:describe-form', payload => taskSession.describeForm(payload), true);
  guarded('2dw:choose-references', () => referenceMutation(() => taskSession.chooseReferences()), true);
  guarded('2dw:paste-reference', () => referenceMutation(() => taskSession.pasteReference()), true);
  guarded('2dw:update-reference', payload => referenceMutation(() => taskSession.updateReference(payload)), true);
  guarded('2dw:remove-reference', payload => referenceMutation(() => taskSession.removeReference(payload)), true);
  guarded('2dw:preview-task', payload => taskSession.previewTask(payload), true);
  guarded('2dw:export-task', payload => taskSession.exportTask(payload), true);
  const tileSession = require('./tile-session.cjs').createTileSession({
    pickInput: async () => { const chosen = await dialog.showOpenDialog(win, { title: '导入真实母版 PNG', properties: ['openFile'], filters: [{ name: 'PNG', extensions: ['png'] }] }); return chosen.canceled ? null : chosen.filePaths[0]; },
    readClipboard: () => readClipboardReference(clipboard),
    referenceSnapshot: () => taskSession.tileReferenceSnapshot(),
    projectStyle: () => taskSession.taskInfo().projectStyleDefault,
    pickSave: async defaultFileName => { const chosen = await dialog.showSaveDialog(win, { title: '保存联通任务/编译结果', defaultPath: defaultFileName, filters: [{ name: 'ZIP', extensions: ['zip'] }], showOverwriteConfirmation: false }); return chosen.canceled ? null : chosen.filePath; },
  });
  guarded('2dw:tile-catalog', () => tileSession.catalog());
  guarded('2dw:tile-configure', options => tileSession.configure(options));
  guarded('2dw:tile-import', (method, phase) => tileSession.importMaster(method, phase));
  guarded('2dw:tile-scene', input => tileSession.scene(input));
  guarded('2dw:tile-export-task', () => tileSession.exportTask());
  guarded('2dw:tile-export-compiled', () => tileSession.exportCompiled());
  const pipeline = await require('./tile-pipeline.cjs').createTilePipeline({
    directory: path.join(paths.userData, 'tile-workflow'),
    projectStyle: () => taskSession.taskInfo().projectStyleDefault,
    referenceSnapshot: async () => ({ references: await taskSession.tileReferenceSnapshot(), replace: tileReferencesTouched }),
    clearReferenceSelection: async () => {
      for (const reference of taskSession.taskInfo().references) taskSession.removeReference({ token: reference.token });
      tileReferencesTouched = true;
    },
    readClipboard: () => readClipboardReference(clipboard),
    pickPng: async () => { const result = await dialog.showOpenDialog(win, { title: '导入样品 / 正式图层 PNG', properties: ['openFile'], filters: [{ name: 'PNG', extensions: ['png'] }] }); return result.canceled ? null : result.filePaths[0]; },
    pickZip: async () => { const result = await dialog.showOpenDialog(win, { title: '打开联通项目 ZIP', properties: ['openFile'], filters: [{ name: 'ZIP', extensions: ['zip'] }] }); return result.canceled ? null : result.filePaths[0]; },
    pickSave: async defaultPath => { const result = await dialog.showSaveDialog(win, { title: '保存阶段任务 / 联通项目', defaultPath, filters: [{ name: 'ZIP', extensions: ['zip'] }], showOverwriteConfirmation: false }); return result.canceled ? null : result.filePath; },
  });
  guarded('2dw:pipeline-state', () => pipeline.state());
  guarded('2dw:pipeline-action', (name, payload) => pipeline.action(name, payload));
  const dualGrid = await require('./dualgrid-pipeline.cjs').createDualGridPipeline({
    directory: path.join(paths.userData, 'dual-grid-production'), workflow: pipeline.workflow,
    readClipboard: () => readClipboardReference(clipboard),
    pickPng: async () => { const chosen = await dialog.showOpenDialog(win, { title: '导入连续A/B绘画母图', properties: ['openFile'], filters: [{ name: 'PNG', extensions: ['png'] }] }); return chosen.canceled ? null : chosen.filePaths[0]; },
    pickZip: async () => { const chosen = await dialog.showOpenDialog(win, { title: '打开双网格生产工程', properties: ['openFile'], filters: [{ name: 'ZIP', extensions: ['zip'] }] }); return chosen.canceled ? null : chosen.filePaths[0]; },
    pickSave: async defaultPath => { const png=defaultPath.endsWith('.png');const chosen = await dialog.showSaveDialog(win, { title: '保存双网格新文件', defaultPath, filters: [{ name: png?'PNG':'ZIP', extensions: [png?'png':'zip'] }], showOverwriteConfirmation: false }); return chosen.canceled ? null : chosen.filePath; },
  });
  guarded('2dw:dualgrid-state', () => dualGrid.state());
  guarded('2dw:dualgrid-action', (name, payload) => dualGrid.action(name, payload));
  await require('./vfx-ipc.cjs').registerVfxFiles({win, guarded, dialog, profile: paths.userData});
  await win.loadFile(path.join(__dirname, 'index.html'));
});
app.on('window-all-closed', () => app.quit());
