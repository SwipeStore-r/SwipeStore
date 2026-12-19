// Checks that the app webview is hardened and that its own session refuses the
// permissions an app page has no reason to use, while the Store UI session is
// untouched. Run with `npm test`; no display or network is needed.

const assert = require('assert');
const fs = require('fs');
const Module = require('module');
const path = require('path');

const stubPath = path.join(__dirname, 'electron-stub.js');
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
    if (request === 'electron') return stubPath;
    return resolve.call(this, request, ...rest);
};

const stub = require(stubPath);
require(path.join(__dirname, '..', 'main.js'));

(async () => {
    await new Promise((done) => setImmediate(done));
    const host = stub.state.window.webContents;

    // will-attach-webview: no preload, no Node, http(s) only.
    let prevented = false;
    const guestPrefs = { preload: 'file:///preload.js', nodeIntegration: true };
    host.emit('will-attach-webview',
        { preventDefault: () => { prevented = true; } },
        guestPrefs,
        { src: 'https://app.example.com' });
    assert.equal(guestPrefs.preload, undefined);
    assert.equal(guestPrefs.nodeIntegration, false);
    assert.equal(guestPrefs.contextIsolation, true);
    assert.equal(prevented, false);

    host.emit('will-attach-webview',
        { preventDefault: () => { prevented = true; } },
        { preload: '' },
        { src: 'file:///etc/passwd' });
    assert.equal(prevented, true, 'non-web src must be refused');

    // did-attach-webview: the guest gets its own session, and only that session
    // is restricted.
    const guest = new stub.FakeWebContents();
    host.emit('did-attach-webview', {}, guest);
    assert.notEqual(guest.session, host.session, 'the guest has its own session');
    assert.ok(guest.session.requestHandler, 'guest request handler installed');
    assert.ok(guest.session.checkHandler, 'guest check handler installed');
    assert.equal(host.session.requestHandler, null, 'the Store UI session is untouched');
    assert.equal(host.session.checkHandler, null, 'the Store UI session is untouched');

    const request = guest.session.requestHandler;
    const check = guest.session.checkHandler;
    const ask = (permission) => {
        let allowed = null;
        request(null, permission, (value) => { allowed = value; });
        return allowed;
    };

    for (const permission of ['media', 'geolocation', 'notifications', 'hid', 'serial', 'usb']) {
        assert.equal(ask(permission), false, permission + ' must be refused');
        assert.equal(check(null, permission), false, permission + ' check must be refused');
    }
    for (const permission of ['fullscreen', 'pointerLock', 'clipboard-sanitized-write', 'midi']) {
        assert.equal(ask(permission), true, permission + ' must be untouched');
        assert.equal(check(null, permission), true, permission + ' check must be untouched');
    }

    // Popups leave for the browser.
    const opened = [];
    stub.shell.openExternal = async (url) => { opened.push(url); };
    assert.deepEqual(guest.windowOpenHandler({ url: 'https://app.example.com/x' }), { action: 'deny' });
    await new Promise((done) => setImmediate(done));
    assert.deepEqual(opened, ['https://app.example.com/x']);
    assert.deepEqual(guest.windowOpenHandler({ url: 'file:///etc/passwd' }), { action: 'deny' });
    await new Promise((done) => setImmediate(done));
    assert.deepEqual(opened, ['https://app.example.com/x'], 'non-web popups stay closed');

    // Opening an app gives it its own window: no browser, no menu, no devtools.
    opened.length = 0;
    // The window icon is fetched first, so this answers asynchronously.
    const openedApp = await stub.handlers['app:open']({}, {
        id: 'knits',
        name: 'Knits',
        url: 'https://knits.example.com',
        description: 'A new OS as an app',
        type: 'Web App',
        version: '1.0.0',
        icon: '',
        verified: true
    });
    assert.equal(openedApp.ok, true);

    const appWindow = stub.state.windows[stub.state.windows.length - 1];
    assert.equal(appWindow.options.webPreferences.devTools, false, 'devtools are off in an app window');
    assert.equal(appWindow.options.webPreferences.nodeIntegration, false);
    assert.equal(appWindow.options.webPreferences.webviewTag, true, 'the app runs in a webview');
    assert.equal(appWindow.menuRemoved, true, 'the app window has no menu');
    assert.equal(appWindow.menuHidden, true, 'the app window has no menu bar');
    assert.ok(appWindow.webContents.listenerCount('will-attach-webview') > 0, 'the app window guards its webview');
    assert.equal(appWindow.loadedFile, 'app-window.html', 'the app window has the name bar');
    assert.equal(appWindow.loadedQuery.url, 'https://knits.example.com');
    assert.equal(appWindow.loadedQuery.name, 'Knits');
    assert.equal(appWindow.loadedQuery.verified, '1', 'a verified app shows the badge');
    assert.deepEqual(opened, [], 'opening an app never leaves SwipeStore');

    // A launcher started while SwipeStore is already running hands its app to
    // the open copy instead of opening a second store: that copy opens the
    // app's window and leaves its store window alone.
    // The userData folder is one level under the stub's temp root.
    fs.mkdirSync(path.join(stub.base, 'userData'), { recursive: true });
    fs.writeFileSync(path.join(stub.base, 'userData', 'installed.json'), JSON.stringify({
        quizkeen: { id: 'quizkeen', name: 'Quizkeen', url: 'https://quizkeen.example.com', iconPath: '' }
    }));
    const storeWindow = stub.state.windows[0];
    const before = stub.state.windows.length;
    stub.listeners['second-instance']({}, ['/opt/SwipeStore/swipestore', '--app-id=quizkeen']);
    for (let waited = 0; waited < 2000 && stub.state.windows.length === before; waited += 20) {
        await new Promise((done) => setTimeout(done, 20));
    }

    assert.equal(stub.state.windows.length, before + 1, 'the running copy opens the app window');
    const handedWindow = stub.state.windows[stub.state.windows.length - 1];
    assert.equal(handedWindow.loadedFile, 'app-window.html');
    assert.equal(handedWindow.loadedQuery.url, 'https://quizkeen.example.com');
    assert.equal(handedWindow.loadedQuery.verified, '0', 'an unverified app shows no badge');
    assert.equal(handedWindow.options.webPreferences.devTools, false);
    assert.equal(storeWindow.loadedUrl, undefined, 'the store window is not replaced');

    // A second launch with no app (the store's own icon) only brings the store
    // forward; it never opens an extra window.
    stub.listeners['second-instance']({}, ['/opt/SwipeStore/swipestore']);
    await new Promise((done) => setTimeout(done, 20));
    assert.equal(stub.state.windows.length, before + 1, 'a plain launch opens no window');

    // verification.json decides the badge: only an explicit true marks an app
    // verified, and a badge list that cannot be read leaves the catalog alone.
    const realFetch = global.fetch;
    const catalogBody = [
        { id: 'knits', name: 'Knits', url: 'https://knits.example.com' },
        { id: 'quizkeen', name: 'Quizkeen', url: 'https://quizkeen.example.com' }
    ];

    const fetched = [];
    // GitHub answers with the file content, base64 encoded, in the contents API.
    const repoFile = (text) => ({ ok: true, status: 200, json: async () => ({ content: Buffer.from(text).toString('base64') }) });
    const rawFile = (text) => ({ ok: true, status: 200, text: async () => text });
    // The delete file lists the apps that stay, one id per line. The change
    // file lists new app names, one "app id = New name" per line.
    const serve = (keepLines, changeLines) => async (url) => {
        fetched.push(String(url));
        if (String(url).indexOf('verification.json') !== -1) {
            return repoFile(JSON.stringify({ knits: { verified: true }, quizkeen: { verified: 'yes' } }));
        }
        if (String(url).indexOf('/contents/delete?') !== -1) {
            return repoFile(keepLines.join('\n') + '\n');
        }
        if (String(url).indexOf('/contents/change?') !== -1) {
            return repoFile(((changeLines || ['# app names']).join('\n')) + '\n');
        }
        return repoFile(JSON.stringify(catalogBody));
    };

    const names = ['# app names', 'knits = Knits Deluxe', 'bad line without equals', 'quizkeen =', '= Nameless'];
    global.fetch = serve(['# apps that stay', 'knits', 'quizkeen'], names);
    const catalog = await stub.handlers['catalog:get']();
    assert.equal(catalog.source, 'online');
    assert.equal(fetched.length, 4, 'the catalog, badge list, delete file and change file are read');
    assert.ok(fetched.every((url) => url.indexOf('api.github.com') !== -1), 'the current file comes from the API, not a cached raw copy');
    assert.equal(catalog.apps.find((app) => app.id === 'knits').name, 'Knits Deluxe', 'the change file sets the new name');
    assert.equal(catalog.apps.find((app) => app.id === 'quizkeen').name, 'Quizkeen', 'a malformed change line is ignored');

    // If the API refuses, the raw file still loads the catalog, badge and name.
    global.fetch = async (url) => {
        if (String(url).indexOf('api.github.com') !== -1) throw new Error('rate limited');
        if (String(url).indexOf('verification.json') !== -1) return rawFile(JSON.stringify({ knits: { verified: true } }));
        if (String(url).indexOf('/delete?') !== -1) return rawFile('knits\nquizkeen\n');
        if (String(url).indexOf('/change?') !== -1) return rawFile('knits = Raw Knits\n');
        return rawFile(JSON.stringify(catalogBody));
    };
    const raw = await stub.handlers['catalog:get']();
    assert.equal(raw.source, 'online');
    assert.equal(raw.apps.find((app) => app.id === 'knits').verified, true, 'the raw fallback keeps badges');
    assert.equal(raw.apps.find((app) => app.id === 'knits').name, 'Raw Knits', 'the raw fallback keeps new names');
    assert.deepEqual(raw.apps.map((app) => app.id).sort(), ['knits', 'quizkeen', 'swipestore-cs']);
    assert.equal(catalog.apps.find((app) => app.id === 'knits').verified, true, 'verified true shows the badge');
    assert.equal(catalog.apps.find((app) => app.id === 'quizkeen').verified, false, 'only a real true gets a badge');

    // A refresh loads the cards and then syncs installed apps. The sync reuses
    // the four files, so one refresh costs four GitHub reads, not eight.
    fetched.length = 0;
    global.fetch = serve(['# apps that stay', 'knits', 'quizkeen']);
    await stub.handlers['catalog:get']();
    assert.equal(fetched.length, 4, 'a refresh reads the four files once');
    await stub.handlers['apps:sync']();
    assert.equal(fetched.length, 4, 'the sync reuses the refresh reads');

    // A new refresh reads the files again, so a badge change shows at once.
    await stub.handlers['catalog:get']();
    assert.equal(fetched.length, 8, 'a refresh reads fresh files');

    // A removed line scraps the app: it leaves Browse and its local copy goes.
    global.fetch = serve(['# apps that stay', 'knits']);
    const trimmed = await stub.handlers['catalog:get']();
    assert.deepEqual(trimmed.apps.map((app) => app.id).sort(), ['knits', 'swipestore-cs'], 'an app with no line is gone');
    assert.ok(trimmed.removed.indexOf('quizkeen') !== -1, 'the installed copy is removed');
    const left = JSON.parse(fs.readFileSync(path.join(stub.base, 'userData', 'installed.json'), 'utf8'));
    assert.equal(left.quizkeen, undefined, 'the app is scrapped from this computer');

    // A delete or change file that cannot be read changes nothing, so an outage is safe.
    global.fetch = async (url) => {
        if (String(url).indexOf('verification.json') !== -1) throw new Error('offline');
        if (String(url).indexOf('/delete?') !== -1) throw new Error('offline');
        if (String(url).indexOf('/change?') !== -1) throw new Error('offline');
        return repoFile(JSON.stringify(catalogBody));
    };

    const unbadged = await stub.handlers['catalog:get']();
    assert.equal(unbadged.apps.find((app) => app.id === 'knits').verified, false, 'no badge list means no badges');
    assert.equal(unbadged.apps.find((app) => app.id === 'knits').name, 'Knits', 'no change file keeps the catalog name');
    assert.equal(unbadged.apps.length, catalogBody.length + 1, 'an unreadable delete file keeps every app');

    // A delete file with every app line removed would empty the store, so it is
    // ignored: the apps stay, SwipeStoreCs stays, and the app warns instead.
    global.fetch = serve(['# apps that stay, but no app lines']);
    const guarded = await stub.handlers['catalog:get']();
    assert.equal(guarded.apps.length, catalogBody.length + 1, 'no app lines keeps every app');
    assert.ok(guarded.apps.some((app) => app.id === 'swipestore-cs'), 'SwipeStoreCs always stays');
    assert.deepEqual(guarded.removed, [], 'nothing is removed from this computer');
    assert.match(guarded.warning || '', /nothing was removed/i, 'the app says that nothing was removed');
    global.fetch = realFetch;

    // The page itself asks for the partition, and no iframe is left.
    const html = fs.readFileSync(path.join(__dirname, '..', 'app-ui.html'), 'utf8');
    assert.match(html, /<webview[^>]*id="viewer-frame"[^>]*partition="persist:apps"/);
    assert.doesNotMatch(html, /<iframe/i);
    assert.match(html, /verified-badge/, 'the Store UI draws the verified badge');

    // The app window has its own name bar, and it carries the same badge.
    const appWindowHtml = fs.readFileSync(path.join(__dirname, '..', 'app-window.html'), 'utf8');
    assert.match(appWindowHtml, /assets\/verified\.png/, 'the app window shows the badge picture');
    assert.match(appWindowHtml, /id="app-badge"/);
    assert.match(appWindowHtml, /<webview[^>]*partition="persist:apps"/);
    assert.match(html, /if \(app\.verified\) el\.viewerTitle\.appendChild/, 'the in-store viewer shows the badge');

    console.log('ok - app page permissions are refused');
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
