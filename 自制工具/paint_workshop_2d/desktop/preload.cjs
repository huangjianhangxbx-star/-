const { contextBridge, ipcRenderer } = require('electron');

const call = name => async (...args) => {
  const result = await ipcRenderer.invoke(`paint:${name}`, ...args);
  if (result?.ok !== true) throw Object.assign(new Error(result?.message ?? '工坊操作失败。'), { code: result?.code });
  return result.value;
};

const onAssetChanged = callback => {
  const receive = (_event, item) => callback(item);
  ipcRenderer.on('paint:asset-changed', receive);
  return () => ipcRenderer.removeListener('paint:asset-changed', receive);
};

contextBridge.exposeInMainWorld('workshop', {
  chooseAssetFolder: call('chooseAssetFolder'), scanAssetFolder: call('scanAssetFolder'), readAsset: call('readAsset'),
  readExternalPng: call('readExternalPng'), pinAsset: call('pinAsset'), onAssetChanged,
  openAsset: call('openAsset'), revealAsset: call('revealAsset'), openWorkspace: call('openWorkspace'), openExample: call('openExample'),
  saveWorkspace: call('saveWorkspace'), readWorkspace: call('readWorkspace'), recentWorkspaces: call('recentWorkspaces'),
  exportPng: call('exportPng'),
  unity: {
    connect: call('unityConnect'), state: call('unity:state'), targets: call('unity:targets'), frame: call('unity:frame'),
    preview: call('unity:preview'), cancel: call('unity:cancel'), commit: call('unity:commit'), disconnect: call('unity:disconnect'),
  },
});
