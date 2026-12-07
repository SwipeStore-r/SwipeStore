'use strict';

// Guards installed apps: a launcher must start SwipeStore itself, so an app
// opens in its own window instead of the browser, and Delete must remove the
// launcher at once even when the app was renamed after it was installed.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const installer = require('../installer');

const app = {
    id: 'knits',
    name: 'Knits',
    url: 'https://knits.example.com',
    description: 'A new OS as an app',
    version: '1.0.0',
    icon: ''
};

function sandbox() {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'swipestore-launcher-'));
    const userData = path.join(home, '.config', 'SwipeStore');

    return {
        home,
        storePath: path.join(userData, 'installed.json'),
        linux: {
            platform: 'linux',
            home,
            userData,
            appData: '',
            execPath: '/opt/SwipeStore/swipestore',
            appPath: '/opt/SwipeStore/resources/app.asar',
            isPackaged: true,
            protocolRegistered: true
        },
        windows: {
            platform: 'win32',
            home,
            userData,
            appData: path.join(home, 'AppData', 'Roaming'),
            execPath: 'C:\\Program Files\\SwipeStore\\SwipeStore.exe',
            appPath: 'C:\\Program Files\\SwipeStore\\resources\\app.asar',
            isPackaged: true,
            protocolRegistered: true
        }
    };
}

(async () => {
    const box = sandbox();

    await installer.install(app, box.linux, box.storePath);
    const launcher = path.join(box.home, '.local', 'share', 'applications', 'swipestore-knits.desktop');
    const desktop = fs.readFileSync(launcher, 'utf8');

    assert.match(desktop, /^Exec="\/opt\/SwipeStore\/swipestore" "--app-id=knits"$/m,
        'a launcher starts SwipeStore itself');
    assert.doesNotMatch(desktop, /xdg-open/, 'a launcher never falls back to the browser');
    assert.match(desktop, /^X-SwipeStore-App=knits$/m);

    // A development checkout needs the app directory before the flag.
    const dev = installer.launcherContent(app, Object.assign({}, box.linux, { isPackaged: false }), null);
    assert.match(dev, /^Exec="[^"]+" "[^"]*" "--app-id=knits"$/m);

    // A launcher written by an older copy (one that opened the site) is upgraded
    // on the next catalog sync instead of keeping the browser behaviour.
    fs.writeFileSync(launcher, '[Desktop Entry]\nExec=xdg-open "https://knits.example.com"\n', 'utf8');
    const refreshed = await installer.refresh(app, box.linux, box.storePath);
    assert.equal(refreshed.ok, true);
    assert.equal(refreshed.changed, true, 'a legacy launcher is rewritten');
    assert.match(fs.readFileSync(launcher, 'utf8'), /^Exec="\/opt\/SwipeStore\/swipestore" "--app-id=knits"$/m);

    // The catalog follows an app: a renamed app must not leave its old shortcut
    // behind, so Delete removes both the recorded files and the current paths.
    const store = JSON.parse(fs.readFileSync(box.storePath, 'utf8'));
    store.knits.name = 'Knits Pro';
    store.knits.files = [path.join(box.home, 'stale', 'Knits Pro.url')];
    fs.writeFileSync(box.storePath, JSON.stringify(store));

    const removed = installer.uninstall('knits', box.storePath, box.linux);
    assert.equal(removed.ok, true);
    assert.equal(fs.existsSync(launcher), false, 'Delete removes the launcher at once');
    assert.equal(JSON.parse(fs.readFileSync(box.storePath, 'utf8')).knits, undefined);

    // Windows shortcuts cannot carry arguments, so they hand the app back to
    // SwipeStore through its own scheme instead of opening the site.
    await installer.install(app, box.windows, box.storePath);
    const shortcut = path.join(box.home, 'Desktop', 'Knits.url');
    assert.match(fs.readFileSync(shortcut, 'utf8'), /^URL=swipestore:\/\/app\/knits$/m);

    const winStore = JSON.parse(fs.readFileSync(box.storePath, 'utf8'));
    winStore.knits.name = 'Knits Pro';
    fs.writeFileSync(box.storePath, JSON.stringify(winStore));

    installer.uninstall('knits', box.storePath, box.windows);
    assert.equal(fs.existsSync(shortcut), false, 'Delete removes a renamed Windows shortcut too');

    console.log('ok - launchers open apps in SwipeStore and Delete removes them');
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
