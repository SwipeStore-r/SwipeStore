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
// again after this long, and a download with no new bytes for the shorter
// timeout is dead — its request is aborted so Update can be tapped again.
const STORE_UI_RECHECK_MS = 10 * 60 * 1000;
const STORE_UI_STALL_MS = 30 * 1000;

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

function stopStoreUiWatchdog(job) {
    if (job && job.watchdog) clearTimeout(job.watchdog);
    if (job) job.watchdog = null;
}

// No new bytes for STORE_UI_STALL_MS means the download is dead: mark it
// failed, wipe the partial file and abort its request, so the UI stops spinning
// and Update can be tapped again without restarting SwipeStore.
function armStoreUiWatchdog(job) {
    stopStoreUiWatchdog(job);
    job.watchdog = setTimeout(() => {
        if (storeUiUpdate !== job || job.phase !== 'downloading') return;
        job.phase = 'error';
        job.error = 'The download stalled — tap Update to try again';
        job.progressAt = Date.now();
        if (job.controller) job.controller.abort();
    }, STORE_UI_STALL_MS);
    if (typeof job.watchdog.unref === 'function') job.watchdog.unref();
}

async function prepareStoreUiUpdate() {
    const now = Date.now();
    if (storeUiUpdate && !storeUiCheckIsStale(storeUiUpdate, now)) {
        return Object.assign({ ok: true }, publicStoreUiUpdate());
    }

    // Each new check starts clean, so an old result or a broken download never
    // hides a newer release and a retry always starts over. A download that is
    // still running is aborted first, so a retry never races it for the file.
    if (storeUiUpdate && storeUiUpdate.phase === 'downloading' && storeUiUpdate.controller) {
        storeUiUpdate.controller.abort();
    }
    stopStoreUiWatchdog(storeUiUpdate);
    storeUiUpdate = null;
    storeUiDownload = null;

    const current = app.getVersion();
    const release = await updater.checkForUpdate({ currentVersion: current, arch: process.arch });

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
        progressAt: now,
        controller: new AbortController(),
        watchdog: null
    };
    storeUiUpdate = job;
    armStoreUiWatchdog(job);

    storeUiDownload = Promise.resolve()
        .then(() => updater.download(release.asset.url, job.path, {
            signal: job.controller.signal,
            onProgress: (received, total) => {
                if (storeUiUpdate !== job) return;
                job.received = received;
                job.progressAt = Date.now();
                if (total) job.total = total;
                armStoreUiWatchdog(job);
            }
        }))
        .catch(() => false)
        .then((ok) => {
            stopStoreUiWatchdog(job);
            if (storeUiUpdate !== job) return false;
            if (ok) {
                job.phase = 'ready';
                job.progressAt = Date.now();
                return true;
            }
            // The watchdog may already have reported the stall with its own
            // message, so never overwrite that.
            if (job.phase !== 'error') {
                job.phase = 'error';
                job.progressAt = Date.now();
                job.error = 'The installer download failed';
            }
            return false;
        });

    return Object.assign({ ok: true }, publicStoreUiUpdate());
}

async function installStoreUiUpdate() {
    if (!storeUiUpdate) return { ok: false, error: 'There is no SwipeStoreCs update yet' };

    const job = storeUiUpdate;
    // The watchdog turns a dead download into an error within 30 s, so this
    // loop always ends instead of leaving the installer sheet spinning.
    while (job.phase === 'downloading' && storeUiUpdate === job) {
        await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (storeUiUpdate !== job) {
        return { ok: false, error: 'A newer check replaced this update — tap Update again' };
    }
    if (job.phase !== 'ready') {
        return { ok: false, error: job.error || 'The installer has not finished downloading' };
    }

    const result = updater.install(job.path);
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

// Installation permission: "allow" puts an app on the computer as a
// standalone app, "decline" keeps it inside SwipeStore, and "unset" means
// SwipeStore still has to ask.
const INSTALL_PERMISSIONS = ['allow', 'decline', 'unset'];

function readSettings() {
    try {
        const raw = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
        const permission = raw && INSTALL_PERMISSIONS.indexOf(raw.installPermission) !== -1
            ? raw.installPermission
            // Settings written by 1.1.0 only had this on/off switch.
            : (raw && raw.localInstaller ? 'allow' : 'unset');
        return { installPermission: permission };
    } catch (err) {
        return { installPermission: 'unset' };
    }
}

function writeSettings(next) {
    const permission = next && INSTALL_PERMISSIONS.indexOf(next.installPermission) !== -1
        ? next.installPermission
        : 'unset';
    fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
    fs.writeFileSync(settingsPath(), JSON.stringify({ installPermission: permission }, null, 2));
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
            version: typeof entry.version === 'string' ? entry.version.slice(0, 40) : '',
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

// Installed apps follow the catalog: a newer entry rewrites its launcher in
// place instead of asking anyone to install the app again.
async function syncInstalledApps() {
    const catalog = await loadCatalog();
    const context = platformContext();
    const known = installer.listInstalled(storePath());
    const updated = [];

    for (const app of catalog.apps) {
        if (app.id === STORE_UI_ID || !known[app.id]) continue;
        try {
            const result = await installer.refresh(app, context, storePath());
            if (result.ok && result.changed) {
                updated.push({ id: app.id, name: app.name, version: app.version || '' });
            }
        } catch (err) {
            // One broken app must not stop the others from updating.
        }
    }

    return { updated: updated };
}

async function checkForUpdates() {
    lastUpdate = await updater.checkForUpdate({
        currentVersion: app.getVersion(),
        arch: process.arch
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

// Checks GitHub for a newer SwipeStoreCs without downloading anything, so the
// Store UI shows that a newer release exists as soon as SwipeStore opens.
async function checkStoreUiRelease() {
    const current = app.getVersion();
    const release = await updater.checkForUpdate({
        currentVersion: current,
        arch: process.arch
    });

    return {
        ok: !!release.ok,
        available: !!(release.ok && release.available),
        version: release.version || '',
        currentVersion: current,
        error: release.ok ? '' : release.error || ''
    };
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
            nodeIntegration: false,
            // Apps that refuse to be framed still open inside SwipeStore.
            webviewTag: true
        }
    });

    // The webview only ever shows a page: it never gets SwipeStore's preload,
    // Node or a non-web address, whatever the Store UI asks to attach.
    mainWindow.webContents.on('will-attach-webview', (event, webPreferences, params) => {
        delete webPreferences.preload;
        webPreferences.nodeIntegration = false;
        webPreferences.contextIsolation = true;
        if (!/^https?:\/\//i.test(params.src || '')) event.preventDefault();
    });

    mainWindow.webContents.on('did-attach-webview', (event, contents) => {
        contents.setWindowOpenHandler(({ url }) => {
            if (/^https?:\/\//i.test(url)) shell.openExternal(url);
            return { action: 'deny' };
        });

        // The webview has its own partition, so this session holds only app
        // pages: the Store UI keeps its own session and its defaults. An app page
        // has no reason to use the camera, microphone, location, notifications
        // or a USB, HID or serial device, so it is refused rather than
        // prompted. Web APIs check first and only ask when the check is refused,
        // so both handlers say no; hid, serial and usb are only ever checked.
        const deniedPermissions = ['media', 'geolocation', 'notifications', 'hid', 'serial', 'usb'];
        contents.session.setPermissionRequestHandler((webContents, permission, callback) => {
            callback(deniedPermissions.indexOf(permission) === -1);
        });
        contents.session.setPermissionCheckHandler((webContents, permission) => {
            return deniedPermissions.indexOf(permission) === -1;
        });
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

ipcMain.handle('apps:records', () => installer.listInstalled(storePath()));

ipcMain.handle('apps:sync', () => syncInstalledApps());

ipcMain.handle('settings:get', () => readSettings());

ipcMain.handle('settings:set', (event, next) => {
    writeSettings(Object.assign({}, readSettings(), next || {}));
    return readSettings();
});

ipcMain.handle('app:install', async (event, entry) => {
    const target = sanitizeApps([entry])[0];
    if (!target) return { ok: false, error: 'This app entry is not valid' };
    if (target.id === STORE_UI_ID) {
        return { ok: false, error: 'SwipeStoreCs is the Store UI and already part of SwipeStore' };
    }

    // Without permission the app never lands on the computer: it opens inside
    // SwipeStore instead, and the Store UI asks once before that happens.
    if (readSettings().installPermission !== 'allow') {
        return { ok: true, mode: 'in-app', url: target.url };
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

ipcMain.handle('store-ui:check-release', () => checkStoreUiRelease());

ipcMain.handle('store-ui:status', () => Object.assign({ ok: true }, publicStoreUiUpdate()));

ipcMain.handle('store-ui:install', () => installStoreUiUpdate());

ipcMain.handle('updates:check', () => checkForUpdates());

ipcMain.handle('updates:download', () => applyUpdate());

ipcMain.handle('updates:open-page', async () => {
    await shell.openExternal((lastUpdate && lastUpdate.pageUrl) || updater.RELEASES_PAGE);
    return { ok: true };
});
