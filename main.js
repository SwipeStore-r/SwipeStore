'use strict';

const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const installer = require('./installer');
const updater = require('./updater');

// The catalog lives in apps.json on main, so new submissions appear in every
// installed copy of SwipeStore without shipping a new build.
const CATALOG_URL = 'https://raw.githubusercontent.com/SwipeStore-r/SwipeStore/main/apps.json';

let mainWindow = null;
let lastUpdate = null;

function platformContext() {
    return {
        platform: process.platform,
        home: app.getPath('home'),
        userData: app.getPath('userData'),
        appData: process.env.APPDATA || ''
    };
}

function settingsPath() {
    return path.join(app.getPath('userData'), 'settings.json');
}

function storePath() {
    return path.join(app.getPath('userData'), 'installed.json');
}

function readSettings() {
    try {
        const raw = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
        return { localInstaller: !!(raw && raw.localInstaller) };
    } catch (err) {
        return { localInstaller: false };
    }
}

function writeSettings(next) {
    fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
    fs.writeFileSync(settingsPath(), JSON.stringify(next, null, 2));
}

function cleanIcon(value) {
    const icon = String(value || '');
    if (/^https?:\/\//i.test(icon)) return icon;
    if (/^data:image\/(png|jpeg|jpg|gif|webp|svg\+xml);base64,/i.test(icon) && icon.length < 200000) return icon;
    return '';
}

function sanitizeApps(raw) {
    if (!Array.isArray(raw)) return [];
    return raw
        .filter((entry) => entry && typeof entry.id === 'string' && typeof entry.name === 'string' && /^https?:\/\//i.test(String(entry.url || '')))
        .map((entry) => ({
            id: entry.id,
            name: entry.name,
            author: entry.author || 'Unknown',
            description: entry.description || '',
            type: entry.type || 'Web App',
            url: String(entry.url),
            icon: cleanIcon(entry.icon)
        }));
}

async function loadCatalog() {
    let remoteError = null;

    try {
        const response = await fetch(CATALOG_URL, {
            headers: { Accept: 'application/json', 'User-Agent': 'SwipeStore' },
            signal: AbortSignal.timeout(8000)
        });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const remote = sanitizeApps(await response.json());
        if (remote.length) return { apps: remote, source: 'online' };
        remoteError = 'the online catalog is empty';
    } catch (err) {
        remoteError = err.message;
    }

    try {
        const bundled = sanitizeApps(JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'apps.json'), 'utf8')));
        return { apps: bundled, source: 'bundled', error: remoteError };
    } catch (err) {
        return { apps: [], source: 'none', error: remoteError || err.message };
    }
}

async function checkForUpdates() {
    lastUpdate = await updater.checkForUpdate({
        currentVersion: app.getVersion(),
        platform: process.platform
    });

    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('update-available', lastUpdate);
    }

    return lastUpdate;
}

async function applyUpdate() {
    if (!lastUpdate || !lastUpdate.available || !lastUpdate.asset) {
        return { ok: false, error: 'There is no update waiting to be downloaded' };
    }

    const destination = path.join(app.getPath('temp'), lastUpdate.asset.name);
    const downloaded = await updater.download(lastUpdate.asset.url, destination);
    if (!downloaded) return { ok: false, error: 'The update download failed' };

    return Object.assign({ path: destination }, updater.install(destination));
}

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1040,
        height: 760,
        minWidth: 780,
        minHeight: 520,
        backgroundColor: '#f5f5f7',
        title: 'SwipeStore',
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false
        }
    });

    mainWindow.loadFile('app-ui.html');
}

app.whenReady().then(async () => {
    createWindow();

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });

    if (!app.isPackaged) return;

    const result = await checkForUpdates();
    if (!result.ok || !result.available) return;

    const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'info',
        buttons: ['Download update', 'Later'],
        defaultId: 0,
        cancelId: 1,
        title: 'SwipeStore update',
        message: 'SwipeStore ' + result.version + ' is available',
        detail: 'You are running ' + app.getVersion() + '. ' +
            (result.asset ? 'SwipeStore updates itself in place and keeps your installed apps.' : 'Open the releases page to download it.')
    });

    if (response !== 0) return;
    if (result.asset) {
        const applied = await applyUpdate();
        if (!applied.ok) {
            await shell.openExternal(result.pageUrl);
            return;
        }
        if (applied.mode === 'silent') {
            setTimeout(() => app.exit(0), 900);
        }
        return;
    }
    await shell.openExternal(result.pageUrl);
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
});

ipcMain.handle('app:version', () => app.getVersion());

ipcMain.handle('catalog:get', () => loadCatalog());

ipcMain.handle('apps:installed', () => Object.keys(installer.listInstalled(storePath())));

ipcMain.handle('settings:get', () => readSettings());

ipcMain.handle('settings:set', (event, next) => {
    const merged = Object.assign({}, readSettings(), next || {});
    const clean = { localInstaller: !!merged.localInstaller };
    writeSettings(clean);
    return clean;
});

ipcMain.handle('app:install', async (event, entry) => {
    const target = sanitizeApps([entry])[0];
    if (!target) return { ok: false, error: 'This app entry is not valid' };

    if (!readSettings().localInstaller) {
        await shell.openExternal(target.url);
        return { ok: true, mode: 'browser' };
    }

    try {
        const result = await installer.install(target, platformContext(), storePath());
        return Object.assign({ mode: 'local' }, result);
    } catch (err) {
        return { ok: false, error: err.message };
    }
});

ipcMain.handle('app:uninstall', (event, appId) => {
    try {
        return installer.uninstall(String(appId || ''), storePath());
    } catch (err) {
        return { ok: false, error: err.message };
    }
});

ipcMain.handle('app:open', async (event, url) => {
    if (!/^https?:\/\//i.test(String(url || ''))) return { ok: false, error: 'This app has no web address' };
    await shell.openExternal(String(url));
    return { ok: true };
});

ipcMain.handle('updates:check', () => checkForUpdates());

ipcMain.handle('updates:download', () => applyUpdate());

ipcMain.handle('updates:open-page', async () => {
    await shell.openExternal((lastUpdate && lastUpdate.pageUrl) || updater.RELEASES_PAGE);
    return { ok: true };
});
