'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('swipeStoreNative', {
    getVersion: () => ipcRenderer.invoke('app:version'),
    getCatalog: () => ipcRenderer.invoke('catalog:get'),
    getInstalled: () => ipcRenderer.invoke('apps:installed'),
    getInstalledRecords: () => ipcRenderer.invoke('apps:records'),
    syncInstalled: () => ipcRenderer.invoke('apps:sync'),
    installApp: (app) => ipcRenderer.invoke('app:install', app),
    uninstallApp: (id) => ipcRenderer.invoke('app:uninstall', id),
    openApp: (app) => ipcRenderer.invoke('app:open', app),
    openUrl: (url) => ipcRenderer.invoke('app:open-external', url),
    getStoreUi: () => ipcRenderer.invoke('store-ui:info'),
    checkStoreUiRelease: () => ipcRenderer.invoke('store-ui:check-release'),
    prepareStoreUiUpdate: () => ipcRenderer.invoke('store-ui:prepare-update'),
    getStoreUiUpdate: () => ipcRenderer.invoke('store-ui:status'),
    installStoreUiUpdate: () => ipcRenderer.invoke('store-ui:install'),
    getSettings: () => ipcRenderer.invoke('settings:get'),
    setSettings: (next) => ipcRenderer.invoke('settings:set', next),
    checkForUpdates: () => ipcRenderer.invoke('updates:check'),
    downloadUpdate: () => ipcRenderer.invoke('updates:download'),
    openReleasesPage: () => ipcRenderer.invoke('updates:open-page'),
    onUpdateAvailable: (callback) => {
        ipcRenderer.on('update-available', (_event, info) => callback(info));
    }
});
