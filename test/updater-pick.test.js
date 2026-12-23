'use strict';

// Guards the release picker: the Chromebook .deb is published in the same
// release and its name also carries amd64/arm64, so the desktop package must
// win for the desktop app and a wrong-architecture build is never offered.
// Windows updates in place through the NSIS setup, so that one has to be found
// on Windows and never handed to a Linux copy.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pickAsset, install } = require('../updater');

function assets(names) {
    return names.map((name) => ({
        name: name,
        size: 1024,
        browser_download_url: 'https://github.com/SwipeStore-r/SwipeStore/releases/download/v1.3.0/' + name
    }));
}

const shipped = assets([
    'swipestorechrome_1.3.0_amd64.deb',
    'swipestorechrome_1.3.0_arm64.deb',
    'swipestore_1.3.0_amd64.deb',
    'SwipeStore-Setup-1.3.0.exe'
]);

assert.strictEqual(pickAsset(shipped, '1.3.0', 'linux', 'x64').name, 'swipestore_1.3.0_amd64.deb');
assert.strictEqual(pickAsset(shipped, '1.3.0', 'linux', 'arm64'), null);

const withOldBuild = assets([
    'swipestorechrome_1.2.0_amd64.deb',
    'swipestore_1.1.0_amd64.deb',
    'swipestore_1.2.0_amd64.deb',
    'SwipeStore-Setup-1.2.0.exe',
    'SwipeStore-Setup-1.1.0.exe'
]);
assert.strictEqual(pickAsset(withOldBuild, '1.2.0', 'linux', 'x64').name, 'swipestore_1.2.0_amd64.deb');

const chromeOnly = assets(['swipestorechrome_1.3.0_amd64.deb', 'swipestorechrome_1.3.0_arm64.deb']);
assert.strictEqual(pickAsset(chromeOnly, '1.3.0', 'linux', 'x64').name, 'swipestorechrome_1.3.0_amd64.deb');

// Windows gets the stamped setup, even when the release also holds an older
// .exe and the old dotted artifact name.
assert.strictEqual(pickAsset(shipped, '1.3.0', 'win32', 'x64').name, 'SwipeStore-Setup-1.3.0.exe');
assert.strictEqual(pickAsset(withOldBuild, '1.2.0', 'win32', 'x64').name, 'SwipeStore-Setup-1.2.0.exe');

const onlyWindows = assets(['swipestore_1.3.0_amd64.deb', 'SwipeStore-Setup-1.3.0.exe']);
assert.strictEqual(pickAsset(onlyWindows, '1.3.0', 'linux', 'x64').name, 'swipestore_1.3.0_amd64.deb');
assert.strictEqual(pickAsset(assets(['swipestore_1.3.0_amd64.deb']), '1.3.0', 'win32', 'x64'), null,
    'a Linux release without a Windows build offers no Windows update');

const noise = [
    { name: 'notes.txt', browser_download_url: 'https://github.com/SwipeStore-r/SwipeStore/releases/download/v1.3.0/notes.txt' },
    { name: 'swipestore_1.3.0_amd64.deb.zip', browser_download_url: 'https://github.com/SwipeStore-r/SwipeStore/releases/download/v1.3.0/swipestore_1.3.0_amd64.deb.zip' },
    { name: 'SwipeStore-Setup-1.3.0.exe.blockmap', browser_download_url: 'https://github.com/SwipeStore-r/SwipeStore/releases/download/v1.3.0/SwipeStore-Setup-1.3.0.exe.blockmap' }
];
assert.strictEqual(pickAsset(noise, '1.3.0', 'linux', 'x64'), null);
assert.strictEqual(pickAsset(noise, '1.3.0', 'win32', 'x64'), null);

// The Windows installer runs itself with no wizard, as an upgrade, and starts
// SwipeStore again when it is done, the same way electron-updater does.
const setup = path.join(os.tmpdir(), 'SwipeStore-Setup-1.3.0.exe');
fs.writeFileSync(setup, 'exe');

let spawned = null;
const silent = install(setup, {
    platform: 'win32',
    spawnImpl: (command, args) => {
        spawned = { command: command, args: args };
        return { pid: 1234, unref() {} };
    }
});
assert.strictEqual(silent.ok, true);
assert.strictEqual(silent.mode, 'installer');
assert.strictEqual(spawned.command, setup);
assert.deepStrictEqual(spawned.args, ['/S', '--updated', '--force-run']);
assert.strictEqual(install(setup, { platform: 'linux', spawnImpl: () => ({ pid: 1 }) }).ok, false,
    'a Windows setup is never run on Linux');

// A Flatpak is read-only, so it never runs a downloaded installer; it updates
// through Flathub instead.
const inFlatpak = install(setup, { platform: 'linux', flatpak: true, spawnImpl: () => ({ pid: 1 }) });
assert.strictEqual(inFlatpak.ok, false, 'a Flatpak never runs an installer');
assert.match(inFlatpak.error, /Flathub/i, 'a Flatpak points at Flathub for updates');
fs.unlinkSync(setup);

console.log('ok - the updater picks the desktop .deb or the Windows setup for this computer');
