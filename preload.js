const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('swipeStoreNative', {
  checkDmaRegion: () => ipcRenderer.invoke('check-dma-region'),
  installApp: (appMeta) => ipcRenderer.invoke('install-app', appMeta),
  onInstallStatus: (callback) => {
    ipcRenderer.on('install-status', (_event, status) => callback(status));
  }
});
