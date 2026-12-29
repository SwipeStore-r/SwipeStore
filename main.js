'use strict';

const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const installer = require('./installer');
const updater = require('./updater');

// Set by Flatpak for apps that run inside its sandbox. A Flatpak updates
// through Flathub and its launchers ask Flatpak to start SwipeStore.
const IS_FLATPAK = !!process.env.FLATPAK_ID;

// The catalog lives in apps.json on main, so new submissions appear in every
// installed copy of SwipeStore without shipping a new build.
const REPO = 'SwipeStore-r/SwipeStore';
const BRANCH = 'main';
const RAW_URL = 'https://raw.githubusercontent.com/' + REPO + '/' + BRANCH + '/';
// The catalog is apps.json. verification.json is the badge list, keyed by app
// id: an app shows the verified check only when its entry says "verified": true.
// The file named delete lists the apps that stay, one id per line.
// The file named change lists new app names, one app per line: id = New name.
//
// The contents API answers with the file as it is now, while the raw file server
// can hand out a five-minute-old copy. A badge, delete or name change would show late
// through the raw copy, so the API goes first and the raw file is the fallback.
const CONTENTS_API = 'https://api.github.com/repos/' + REPO + '/contents/';

async function readRepoFile(file) {
    try {
        const response = await fetch(CONTENTS_API + file + '?ref=' + BRANCH + '&v=' + Date.now(), {
            headers: {
                Accept: 'application/vnd.github+json',
                'User-Agent': 'SwipeStore',
                'X-GitHub-Api-Version': '2022-11-28'
            },
            signal: AbortSignal.timeout(8000)
        });
        if (response.ok) {
            const data = await response.json();
            if (data && typeof data.content === 'string') {
                return Buffer.from(data.content, 'base64').toString('utf8');
            }
        }
    } catch (err) {
        // The API can refuse a burst of requests; the raw copy below still works.
    }

    try {
        const response = await fetch(RAW_URL + file + '?v=' + Date.now(), {
            headers: { 'User-Agent': 'SwipeStore' },
            signal: AbortSignal.timeout(8000)
        });
        return response.ok ? await response.text() : null;
    } catch (err) {
        return null;
    }
}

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
        appData: process.env.APPDATA || '',
        // Launchers start this same binary with --app-id, so an installed app
        // opens in its own SwipeStore window instead of the browser.
        execPath: process.execPath,
        appPath: app.getAppPath(),
        isPackaged: app.isPackaged,
        protocolRegistered: typeof app.isDefaultProtocolClient === 'function'
            ? app.isDefaultProtocolClient(installer.APP_PROTOCOL)
            : false,
        flatpakId: process.env.FLATPAK_ID || ''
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
    if (IS_FLATPAK) {
        return { ok: false, error: 'SwipeStore updates through Flathub — use your software store' };
    }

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

    // Windows: the setup waits for SwipeStore to quit, replaces it and starts it
    // again itself, so this copy only has to get out of the way.
    if (result.mode === 'installer') {
        setTimeout(() => app.exit(0), 400);
        return { ok: true, relaunching: true, version: job.version, note: result.note };
    }

    return { ok: true, relaunching: false, version: job.version, note: result.note };
}

// Installation permission: "allow" puts an app on the computer as a
// standalone app, "decline" keeps it inside SwipeStore, and "unset" means
// SwipeStore still has to ask.
const INSTALL_PERMISSIONS = ['allow', 'decline', 'unset'];
// "sky" is White Blue Sky, the default. "night" is Blue NightFalls.
const THEMES = ['sky', 'night'];

function readSettings() {
    try {
        const raw = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
        const permission = raw && INSTALL_PERMISSIONS.indexOf(raw.installPermission) !== -1
            ? raw.installPermission
            // Settings written by 1.1.0 only had this on/off switch.
            : (raw && raw.localInstaller ? 'allow' : 'unset');
        const theme = raw && THEMES.indexOf(raw.theme) !== -1 ? raw.theme : 'sky';
        return { installPermission: permission, theme: theme };
    } catch (err) {
        return { installPermission: 'unset', theme: 'sky' };
    }
}

function writeSettings(next) {
    const permission = next && INSTALL_PERMISSIONS.indexOf(next.installPermission) !== -1
        ? next.installPermission
        : 'unset';
    const theme = next && THEMES.indexOf(next.theme) !== -1 ? next.theme : 'sky';
    fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
    fs.writeFileSync(settingsPath(), JSON.stringify({ installPermission: permission, theme: theme }, null, 2));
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
            icon: cleanIcon(entry.icon),
            // Carried so the app window can show the verified badge.
            verified: entry.verified === true
        }));
}

// Only apps with an explicit true in verification.json are marked verified, so
// a typo or a missing app means no badge rather than a wrong badge.
async function loadVerified() {
    const text = await readRepoFile('verification.json');
    if (text === null) return {};

    try {
        const raw = JSON.parse(text);
        const verified = {};
        for (const id of Object.keys(raw || {})) {
            if (raw[id] && raw[id].verified === true) verified[id] = true;
        }
        return verified;
    } catch (err) {
        return {};
    }
}

function withBadges(apps, verified) {
    return apps.map((app) => Object.assign({}, app, { verified: verified[app.id] === true }));
}

// The delete file is read as plain text, so a removed line is all it takes to
// drop an app. A file that cannot be read gives null, and null removes nothing.
async function loadKeepList() {
    const text = await readRepoFile('delete');
    if (text === null) return { keep: null, empty: false };

    const keep = new Set();
    for (const line of text.split(/\r?\n/)) {
        const id = line.trim();
        if (!id || id.startsWith('#')) continue;
        keep.add(id);
    }

    // A file with no app lines would remove every app. That is almost always a
    // mistake, so the list is ignored and the Store UI says so. SwipeStoreCs is
    // part of SwipeStore itself and is never removed either way.
    if (keep.size === 0) return { keep: null, empty: true };
    return { keep: keep, empty: false };
}

function keepOnly(apps, keep) {
    if (!keep) return apps;
    return apps.filter((app) => app.id === STORE_UI_ID || keep.has(app.id));
}

// The change file is plain text: one "app id = New name" line per app. Blank
// lines, comments and lines without a name are ignored, and an unreadable file
// changes no name.
function parseNameChanges(text) {
    const changes = Object.create(null);
    if (!text) return changes;

    for (const line of String(text).split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eq = trimmed.indexOf('=');
        if (eq <= 0) continue;
        const id = trimmed.slice(0, eq).trim();
        const name = trimmed.slice(eq + 1).trim().slice(0, 100);
        if (!id || !name) continue;
        changes[id] = name;
    }

    return changes;
}

async function loadNameChanges() {
    return parseNameChanges(await readRepoFile('change'));
}

function applyNameChanges(apps, changes) {
    return apps.map((app) => {
        if (app.id === STORE_UI_ID || !Object.prototype.hasOwnProperty.call(changes, app.id)) return app;
        return Object.assign({}, app, { name: changes[app.id] });
    });
}

// An app removed from the delete file also leaves this computer: its launcher,
// its icon and its entry in installed.json are removed.
async function removeUnlisted(keep) {
    if (!keep) return [];

    const context = platformContext();
    const installed = installer.listInstalled(storePath());
    const removed = [];

    for (const id of Object.keys(installed)) {
        if (id === STORE_UI_ID || keep.has(id)) continue;
        try {
            installer.uninstall(id, storePath(), context);
            removed.push(id);
        } catch (err) {
            // One stuck app must not stop the others from being removed.
        }
    }

    return removed;
}

// One refresh reads the catalog twice: first for the cards, then to sync the
// installed apps. The second read reuses the first one's files, so a refresh
// costs four GitHub reads instead of eight. A refresh itself always reads again,
// so a new badge still shows at once.
const CATALOG_REUSE_MS = 15000;
let catalogCache = null;

async function loadCatalog(options) {
    if (options && options.reuse === true && catalogCache && Date.now() - catalogCache.at < CATALOG_REUSE_MS) {
        return Object.assign({}, catalogCache.result);
    }

    // The badge list, delete file and change file download while the catalog
    // does, so a slow or missing GitHub file never holds up Browse.
    const verification = loadVerified();
    const keepList = loadKeepList();
    const nameChanges = loadNameChanges();
    let apps = [];
    let source = 'none';
    let remoteError = null;

    try {
        const text = await readRepoFile('apps.json');
        if (text === null) throw new Error('the online catalog could not be read');
        const parsed = JSON.parse(text);
        // An empty list is a valid catalog: the store shows no apps. Only a
        // file that is not a list counts as a broken catalog.
        if (!Array.isArray(parsed)) throw new Error('the online catalog is not a list of apps');
        apps = sanitizeApps(parsed);
        source = 'online';
    } catch (err) {
        remoteError = err.message;
    }

    // A catalog that could not be read falls back to the copy inside the app.
    if (source !== 'online') {
        try {
            apps = sanitizeApps(JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'apps.json'), 'utf8')));
            source = 'bundled';
        } catch (err) {
            remoteError = remoteError || err.message;
        }
    }

    const listed = await keepList;
    const named = applyNameChanges(keepOnly(apps, listed.keep), await nameChanges);
    const result = { apps: withBadges(withStoreUi(named), await verification), source: source };
    if (source !== 'online') result.error = remoteError;
    if (listed.empty && apps.length) result.warning = 'The delete file has no app lines, so nothing was removed.';
    result.keep = listed.keep;

    catalogCache = { at: Date.now(), result: result };
    return Object.assign({}, result);
}

// Installed apps follow the catalog: a newer entry rewrites its launcher in
// place instead of asking anyone to install the app again.
async function syncInstalledApps() {
    // Reuse the cards' reads: this runs right after a refresh asked for them.
    const catalog = await loadCatalog({ reuse: true });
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
        // A Flatpak updates through Flathub, so no in-app update is offered.
        available: !IS_FLATPAK && !!(release.ok && release.available),
        version: release.version || '',
        name: release.name || '',
        notes: release.notes || '',
        pageUrl: release.pageUrl || updater.RELEASES_PAGE,
        currentVersion: current,
        error: release.ok ? '' : release.error || ''
    };
}

// App pages — the webview inside the Store UI and a standalone app window —
// share one partition and one set of refusals. An app page has no reason to use
// the camera, microphone, location, notifications or a USB, HID or serial
// device, so it is refused rather than prompted. Web APIs check first and only
// ask when the check is refused, so both handlers say no; hid, serial and usb
// are only ever checked.
const DENIED_APP_PERMISSIONS = ['media', 'geolocation', 'notifications', 'hid', 'serial', 'usb'];
const APP_PARTITION = 'persist:apps';

function hardenAppPage(contents, options) {
    const settings = options || {};

    if (settings.popups === 'window') {
        // A sign-in popup belongs in a small SwipeStore window, not in whatever
        // browser happens to be the default.
        contents.setWindowOpenHandler(() => ({
            action: 'allow',
            overrideBrowserWindowOptions: {
                autoHideMenuBar: true,
                backgroundColor: '#ffffff',
                webPreferences: {
                    devTools: false,
                    nodeIntegration: false,
                    contextIsolation: true
                }
            }
        }));
    } else {
        contents.setWindowOpenHandler(({ url }) => {
            if (/^https?:\/\//i.test(url)) shell.openExternal(url);
            return { action: 'deny' };
        });
    }

    contents.session.setPermissionRequestHandler((webContents, permission, callback) => {
        callback(DENIED_APP_PERMISSIONS.indexOf(permission) === -1);
    });
    contents.session.setPermissionCheckHandler((webContents, permission) => {
        return DENIED_APP_PERMISSIONS.indexOf(permission) === -1;
    });
}

// Installed apps and apps opened from the Store UI get their own window: no
// Store UI chrome, no menu and no developer tools, so only the app is visible.
const appWindows = new Map();

function appWindowIcon(record) {
    const icon = record && record.iconPath;
    return icon && fs.existsSync(icon) ? icon : path.join(__dirname, 'assets', 'icon.png');
}

// The Store UI's Open hands over an app that is usually not installed yet, so
// its own icon is fetched and cached first; only an app with no icon at all
// falls back to SwipeStore's.
const iconJobs = new Map();

function iconForApp(entry, record) {
    if (record && record.iconPath && fs.existsSync(record.iconPath)) return Promise.resolve(record.iconPath);
    if (!entry || !/^https?:\/\//i.test(entry.icon || '')) return Promise.resolve('');

    const key = String(entry.id || entry.url);
    if (!iconJobs.has(key)) {
        const job = installer.cacheIcon(entry, platformContext())
            .catch(() => null)
            .then((iconPath) => {
                if (!iconPath) iconJobs.delete(key);
                return iconPath || '';
            });
        iconJobs.set(key, job);
    }
    return iconJobs.get(key);
}

// A webview is only a page: it never gets SwipeStore's preload, Node or a
// non-web address, whatever the host page asks to attach.
function guardWebview(host, options) {
    host.on('will-attach-webview', (event, webPreferences, params) => {
        delete webPreferences.preload;
        webPreferences.nodeIntegration = false;
        webPreferences.contextIsolation = true;
        if (!/^https?:\/\//i.test(params.src || '')) event.preventDefault();
    });

    host.on('did-attach-webview', (event, contents) => {
        // The webview has its own partition, so this session holds only app
        // pages: the Store UI keeps its own session and its defaults.
        hardenAppPage(contents, options);
    });
}

function openAppWindow(entry) {
    const key = String(entry.id || entry.url);
    const existing = appWindows.get(key);
    if (existing && !existing.isDestroyed()) {
        if (existing.isMinimized()) existing.restore();
        existing.focus();
        return { ok: true, focused: true };
    }

    const window = new BrowserWindow({
        width: 1100,
        height: 780,
        minWidth: 420,
        minHeight: 360,
        title: entry.name || 'SwipeStore app',
        icon: appWindowIcon(entry),
        backgroundColor: '#ffffff',
        autoHideMenuBar: true,
        show: false,
        webPreferences: {
            partition: APP_PARTITION,
            devTools: false,
            nodeIntegration: false,
            contextIsolation: true,
            // The app runs in a webview under the name bar, so this window needs
            // the same webview settings the store window uses.
            webviewTag: true
        }
    });

    // No menu means no developer tools or reload entries, and the page has no
    // Node access, so the window shows nothing but the name bar and the app.
    window.removeMenu();
    window.setMenuBarVisibility(false);
    guardWebview(window.webContents, { popups: 'window' });

    window.once('ready-to-show', () => window.show());
    window.on('closed', () => {
        if (appWindows.get(key) === window) appWindows.delete(key);
    });
    appWindows.set(key, window);
    // The name bar carries the app name and, for a verified app, the badge that
    // verification.json sets.
    window.loadFile('app-window.html', {
        query: {
            url: String(entry.url || ''),
            name: String(entry.name || 'SwipeStore app'),
            verified: entry.verified === true ? '1' : '0'
        }
    });
    return { ok: true };
}

// A launcher starts SwipeStore with --app-id, so this copy opens that app's
// window and nothing else.
function appIdFromArgv(argv) {
    const flag = (argv || []).find((arg) => /^--app-id=./.test(String(arg)));
    return flag ? String(flag).slice('--app-id='.length) : '';
}

function appIdFromProtocol(url) {
    const match = /^swipestore:\/\/app\/([^/?#]+)/i.exec(String(url || ''));
    if (!match) return '';
    try {
        return decodeURIComponent(match[1]);
    } catch (err) {
        return '';
    }
}

// Windows and macOS hand a swipestore:// link over as a plain argument, while
// Linux launchers pass --app-id, so both spellings mean the same app.
function appIdFromArgs(argv) {
    const fromFlag = appIdFromArgv(argv);
    if (fromFlag) return fromFlag;

    const link = (argv || []).find((arg) => /^swipestore:\/\//i.test(String(arg)));
    return link ? appIdFromProtocol(link) : '';
}

async function resolveAppById(appId) {
    const id = String(appId || '');
    if (!id || id === STORE_UI_ID) return null;

    const records = installer.listInstalled(storePath());
    if (records[id] && /^https?:\/\//i.test(records[id].url || '')) return Object.assign({}, records[id]);

    const catalog = await loadCatalog({ reuse: true });
    return catalog.apps.find((app) => app.id === id) || null;
}

async function openAppFromArgv(argv) {
    const id = appIdFromArgs(argv);
    if (!id) return false;
    const entry = await resolveAppById(id);
    if (!entry) return false;
    openAppWindow(entry);
    return true;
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

    guardWebview(mainWindow.webContents, { popups: 'external' });

    mainWindow.loadFile('app-ui.html');
}

// A launcher starts another copy of SwipeStore. That copy hands its app to the
// window that is already open instead of fighting it for the same profile.
if (typeof app.requestSingleInstanceLock === 'function') {
    if (app.requestSingleInstanceLock()) {
        app.on('second-instance', (event, argv) => {
            const id = appIdFromArgs(argv);
            if (id) {
                resolveAppById(id).then((entry) => {
                    if (entry) return openAppWindow(entry);
                    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();
                });
                return;
            }

            // Launched with no app (the Store UI's own icon): show the store,
            // even when this copy was started as a single app window.
            if (mainWindow && !mainWindow.isDestroyed()) {
                if (mainWindow.isMinimized()) mainWindow.restore();
                mainWindow.focus();
                return;
            }
            createWindow();
        });
    } else {
        app.quit();
    }
}

// macOS delivers swipestore:// links this way instead of through argv.
app.on('open-url', (event, url) => {
    const id = appIdFromProtocol(url);
    if (!id) return;
    event.preventDefault();
    resolveAppById(id).then((entry) => {
        if (entry) openAppWindow(entry);
    });
});

app.whenReady().then(async () => {
    noteStoreUiVersion();

    // Registered so a Windows or macOS launcher can hand an app back here.
    // A Flatpak cannot register a host URL scheme, so it skips this.
    if (app.isPackaged && !IS_FLATPAK && typeof app.setAsDefaultProtocolClient === 'function') {
        app.setAsDefaultProtocolClient(installer.APP_PROTOCOL);
    }

    const openedAsApp = await openAppFromArgv(process.argv);
    if (!openedAsApp) createWindow();

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });

    if (!app.isPackaged || !mainWindow) return;
    // Flathub delivers updates for a Flatpak, so it never asks here.
    if (IS_FLATPAK) return;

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
            (result.asset ? 'SwipeStore updates itself in place and keeps your installed apps.' : 'Open the releases page to download it.') +
            (result.notes ? '\n\nWhat changed:\n' + result.notes : '')
    });

    if (response !== 0) return;
    if (result.asset) {
        const applied = await applyUpdate();
        if (!applied.ok) {
            await shell.openExternal(result.pageUrl);
            return;
        }
        if (applied.mode === 'silent' || applied.mode === 'installer') {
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

ipcMain.handle('catalog:get', async () => {
    // A refresh always reads the files again, so a badge change is never hidden
    // by the reuse cache.
    const result = await loadCatalog();
    // Removing a line in the delete file also scraps the app from this computer.
    // A name in the change file is already applied by loadCatalog.
    const removed = await removeUnlisted(result.keep);
    delete result.keep;
    return Object.assign(result, { removed: removed });
});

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

// Tells the SwipeStore site that an app was installed, so the dashboard can
// show the apps people download most. A failed count never blocks the install.
function trackAppInstall(appId) {
    if (!appId) return;
    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4000);
        Promise.resolve(fetch('https://swiipestore.vercel.app/api/stats', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ app: String(appId) }),
            signal: controller.signal
        })).catch(() => {}).then(() => clearTimeout(timer));
    } catch (err) {
        // Offline or an old runtime without fetch: the install still works.
    }
}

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
        trackAppInstall(target.id);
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
        return installer.uninstall(String(appId || ''), storePath(), platformContext());
    } catch (err) {
        return { ok: false, error: err.message };
    }
});

// Opening an app never leaves SwipeStore: it gets its own window with no
// browser chrome, no menu and no developer tools.
ipcMain.handle('app:open', (event, entry) => {
    const target = sanitizeApps([entry])[0];
    if (!target) return { ok: false, error: 'This app has no web address' };

    const record = installer.listInstalled(storePath())[target.id] || {};
    return iconForApp(target, record).then((iconPath) => {
        return openAppWindow(Object.assign({}, target, { iconPath: iconPath }));
    });
});

ipcMain.handle('app:open-external', async (event, url) => {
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
