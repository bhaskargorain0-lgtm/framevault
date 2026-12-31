const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('framevaultAPI', {
  getSystemMeta: () => ipcRenderer.invoke('system:getMeta'),
  getDrives: () => ipcRenderer.invoke('system:getDrives'),

  selectFolders: () => ipcRenderer.invoke('folders:select'),
  authorizeFolders: (folders) => ipcRenderer.invoke('folders:authorize', folders),
  scanFolders: (folders, options) => ipcRenderer.invoke('folders:scan', folders, options),
  cancelScan: () => ipcRenderer.invoke('folders:cancelScan'),

  getCacheBulk: (keys) => ipcRenderer.invoke('cache:getBulk', keys),
  saveThumbnail: (payload) => ipcRenderer.invoke('cache:saveThumb', payload),
  pruneCache: (activeKeys) => ipcRenderer.invoke('cache:prune', activeKeys),

  onScanProgress: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('scan:progress', handler);
    return () => ipcRenderer.removeListener('scan:progress', handler);
  },

  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowToggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
  windowClose: () => ipcRenderer.invoke('window:close')
});
