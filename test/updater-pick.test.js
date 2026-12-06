'use strict';

// Guards the release picker: the Chromebook .deb is published in the same
// release and its name also carries amd64/arm64, so the desktop package must
// win for the desktop app and a wrong-architecture build is never offered.

const assert = require('assert');
const { pickAsset } = require('../updater');

function assets(names) {
    return names.map((name) => ({
        name: name,
        size: 1024,
        browser_download_url: 'https://github.com/SwipeStore-r/SwipeStore/releases/download/v1.2.0/' + name
    }));
}

const shipped = assets([
    'swipestorechrome_1.2.0_amd64.deb',
    'swipestorechrome_1.2.0_arm64.deb',
    'swipestore_1.2.0_amd64.deb'
]);

assert.strictEqual(pickAsset(shipped, '1.2.0', 'x64').name, 'swipestore_1.2.0_amd64.deb');
assert.strictEqual(pickAsset(shipped, '1.2.0', 'arm64'), null);

const withOldBuild = assets([
    'swipestorechrome_1.2.0_amd64.deb',
    'swipestore_1.1.0_amd64.deb',
    'swipestore_1.2.0_amd64.deb'
]);
assert.strictEqual(pickAsset(withOldBuild, '1.2.0', 'x64').name, 'swipestore_1.2.0_amd64.deb');

const chromeOnly = assets(['swipestorechrome_1.2.0_amd64.deb', 'swipestorechrome_1.2.0_arm64.deb']);
assert.strictEqual(pickAsset(chromeOnly, '1.2.0', 'x64').name, 'swipestorechrome_1.2.0_amd64.deb');

const noise = [
    { name: 'notes.txt', browser_download_url: 'https://github.com/SwipeStore-r/SwipeStore/releases/download/v1.2.0/notes.txt' },
    { name: 'swipestore_1.2.0_amd64.deb.zip', browser_download_url: 'https://github.com/SwipeStore-r/SwipeStore/releases/download/v1.2.0/swipestore_1.2.0_amd64.deb.zip' }
];
assert.strictEqual(pickAsset(noise, '1.2.0', 'x64'), null);

console.log('ok - the updater picks the desktop .deb for this computer');
