'use strict';

const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const installer = require('./installer');
const updater = require('./updater');

// The catalog lives in apps.json on main, so new submissions appear in every
// installed copy of SwipeStore without shipping a new build.
const CATALOG_URL = 'https://raw.githubusercontent.com/SwipeStore-r/SwipeStore/main/apps.json';

// SwipeStoreCs is the Store UI itself. Every copy of SwipeStore ships with it
// already installed, and it is the one app SwipeStore never deletes.
const STORE_UI_ID = 'swipestore-cs';
const STORE_UI_APP = {
    id: STORE_UI_ID,
    name: 'SwipeStoreCs',
    author: 'SwipeStore',
    description: 'The SwipeStore Store UI. It installs your apps, updates SwipeStore and opens everything else, so it ships with SwipeStore and stays installed.',
    type: 'Store UI',
    url: 'https://swiipestore.vercel.app',
    icon: 'assets/icon.png'
};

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

function storeUiStatePath() {
    return path.join(app.getPath('userData'), 'storeui.json');
}

function readStoreUiState() {
    try {
        const raw = JSON.parse(fs.readFileSync(storeUiStatePath(), 'utf8'));
        return { lastVersion: raw && raw.lastVersion ? String(raw.lastVersion) : '' };
    } catch (err) {
        return { lastVersion: '' };
    }
}

function writeStoreUiState(next) {
    fs.mkdirSync(path.dirname(storeUiStatePath()), { recursive: true });
    fs.writeFileSync(storeUiStatePath(), JSON.stringify(next, null, 2));
}

let storeUiUpdatedTo = null;
let storeUiUpdate = null;
let storeUiDownload = null;

// A cached check or download is reused only while it is fresh: GitHub is asked
// again after this long, and a download that stopped moving counts as failed.
const STORE_UI_RECHECK_MS = 10 * 60 * 1000;
const STORE_UI_STALL_MS = 150 * 1000;

function storeUiVersion() {
    return app.getVersion();
}

function storeUiEntry() {
    return Object.assign({ builtin: true, version: storeUiVersion() }, STORE_UI_APP);
}

function withStoreUi(apps) {
    return [storeUiEntry()].concat(apps.filter((entry) => entry.id !== STORE_UI_ID));
}

// SwipeStoreCs is updated by running the newest release's installer over this
// copy, so this notices when SwipeStore reopens on a different version.
function noteStoreUiVersion() {
    const current = app.getVersion();
    const state = readStoreUiState();
    if (state.lastVersion && state.lastVersion !== current) storeUiUpdatedTo = current;
    if (state.lastVersion !== current) writeStoreUiState({ lastVersion: current });
}

function publicStoreUiUpdate() {
    if (!storeUiUpdate) return { phase: 'idle', version: '', received: 0, total: 0, error: '' };
    return {
        phase: storeUiUpdate.phase,
        version: storeUiUpdate.version,
        received: storeUiUpdate.received,
        total: storeUiUpdate.total,
        error: storeUiUpdate.error || ''
    };
}

function storeUiCheckIsStale(update, now) {
    if (!update) return true;
    if (update.phase === 'error') return true;
    if (update.phase === 'downloading') {
        return now - (update.progressAt || update.checkedAt || 0) > STORE_UI_STALL_MS;
    }
    return now - (update.checkedAt || 0) > STORE_UI_RECHECK_MS;
}

async function prepareStoreUiUpdate() {
    const now = Date.now();
    if (storeUiUpdate && !storeUiCheckIsStale(storeUiUpdate, now)) {
        return Object.assign({ ok: true }, publicStoreUiUpdate());
    }

    // Each new check starts clean, so an old result or a broken download never
    // hides a newer release and a retry always starts over.
    storeUiUpdate = null;
    storeUiDownload = null;

    const current = app.getVersion();
    const release = await updater.checkForUpdate({ currentVersion: current, platform: process.platform });

    if (!release.ok) return { ok: false, error: release.error };
    if (!release.available) {
        return { ok: true, phase: 'current', version: current };
    }
    if (!release.asset) {
        return { ok: false, error: 'Release ' + release.version + ' has no installer for this computer yet' };
    }

    const job = {
        phase: 'downloading',
        version: release.version,
        received: 0,
        total: release.asset.size || 0,
        path: path.join(app.getPath('temp'), release.asset.name),
        error: '',
        checkedAt: now,
        progressAt: now
    };
    storeUiUpdate = job;

    storeUiDownload = Promise.resolve()
        .then(() => updater.download(release.asset.url, job.path, {
            onProgress: (received, total) => {
                if (storeUiUpdate !== job) return;
                job.received = received;
                job.progressAt = Date.now();
                if (total) job.total = total;
            }
        }))
        .catch(() => false)
        .then((ok) => {
            if (storeUiUpdate !== job) return false;
            job.phase = ok ? 'ready' : 'error';
            job.progressAt = Date.now();
            if (!ok) job.error = 'The installer download failed';
            return ok;
        });

    return Object.assign({ ok: true }, publicStoreUiUpdate());
}

async function installStoreUiUpdate() {
    if (!storeUiUpdate) return { ok: false, error: 'There is no SwipeStoreCs update yet' };

    const job = storeUiUpdate;
    if (job.phase === 'downloading' && storeUiDownload) await storeUiDownload;
    if (storeUiUpdate !== job) {
        return { ok: false, error: 'A newer check replaced this update — tap Update again' };
    }
    if (job.phase !== 'ready') {
        return { ok: false, error: job.error || 'The installer has not finished downloading' };
    }

    const result = updater.install(job.path, { platform: process.platform });
    if (!result.ok) return { ok: false, error: result.error };

    if (result.mode === 'silent') {
        setTimeout(() => {
            app.relaunch();
            app.exit(0);
        }, 400);
        return { ok: true, relaunching: true, version: job.version, note: result.note };
    }

    return { ok: true, relaunching: false, version: job.version, note: result.note };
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
        if (remote.length) return { apps: withStoreUi(remote), source: 'online' };
        remoteError = 'the online catalog is empty';
    } catch (err) {
        remoteError = err.message;
    }

    try {
        const bundled = sanitizeApps(JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'apps.json'), 'utf8')));
        return { apps: withStoreUi(bundled), source: 'bundled', error: remoteError };
    } catch (err) {
        return { apps: withStoreUi([]), source: 'none', error: remoteError || err.message };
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
        icon: path.join(__dirname, 'assets', 'icon.png'),
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false
        }
    });

    mainWindow.loadFile('app-ui.html');
}

app.whenReady().then(async () => {
    noteStoreUiVersion();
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

ipcMain.handle('apps:installed', () => {
    const installed = Object.keys(installer.listInstalled(storePath()));
    return installed.indexOf(STORE_UI_ID) === -1 ? [STORE_UI_ID].concat(installed) : installed;
});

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
    if (target.id === STORE_UI_ID) {
        return { ok: false, error: 'SwipeStoreCs is the Store UI and already part of SwipeStore' };
    }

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
    // SwipeStoreCs is the Store UI, so SwipeStore never removes it.
    if (String(appId || '') === STORE_UI_ID) {
        return { ok: false, error: 'SwipeStoreCs is the Store UI, so SwipeStore keeps it installed' };
    }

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

ipcMain.handle('store-ui:info', () => ({
    version: storeUiVersion(),
    updatedTo: storeUiUpdatedTo,
    appVersion: app.getVersion()
}));

ipcMain.handle('store-ui:prepare-update', () => prepareStoreUiUpdate());

ipcMain.handle('store-ui:status', () => Object.assign({ ok: true }, publicStoreUiUpdate()));

ipcMain.handle('store-ui:install', () => installStoreUiUpdate());

ipcMain.handle('updates:check', () => checkForUpdates());

ipcMain.handle('updates:download', () => applyUpdate());

ipcMain.handle('updates:open-page', async () => {
    await shell.openExternal((lastUpdate && lastUpdate.pageUrl) || updater.RELEASES_PAGE);
    return { ok: true };
});
