'use strict';

// The submission API must keep the badge list complete: a new app gets a
// verified:false entry, and a badge that is already set is never changed. A
// SwipeDroid submission writes the SwipeDroid files instead of the desktop
// ones. Run with `npm test`; the GitHub API is faked, so no token is needed.

const assert = require('assert');

process.env.GITHUB_TOKEN = 'test-token';

const files = new Map();

function answer(status, payload) {
    return { ok: status >= 200 && status < 300, status: status, json: async () => payload };
}

global.fetch = async (url, options = {}) => {
    const target = new URL(url);

    // SwipeDroid builds its app from the website, so anything that is not the
    // GitHub API is a small page with a title, a description and an icon.
    if (target.hostname !== 'api.github.com') {
        return {
            ok: true,
            status: 200,
            url: target.href,
            headers: { get: () => 'text/html; charset=utf-8' },
            text: async () => '<html><head><title>Droid One</title>' +
                '<meta name="description" content="A store for the phone">' +
                '<meta property="og:site_name" content="Di Labs">' +
                '<link rel="apple-touch-icon" sizes="180x180" href="/icon.png">' +
                '</head><body>Hello</body></html>'
        };
    }

    const prefix = '/repos/SwipeStore-r/SwipeStore/contents/';
    const file = decodeURIComponent(target.pathname.slice(prefix.length));

    if (options.method === 'PUT') {
        const saved = Buffer.from(JSON.parse(options.body).content, 'base64').toString('utf8');
        files.set(file, saved);
        return answer(201, { commit: {} });
    }

    if (!files.has(file)) return answer(404, { message: 'Not Found' });
    return answer(200, { sha: 'sha-' + file, content: Buffer.from(files.get(file)).toString('base64') });
};

const submit = require('../api/submit.js');
const auth = require('../lib/auth.js');

let sessionCookie = '';

function call(body, withCookie) {
    const result = { code: 0, body: null, headers: {} };
    const response = {
        setHeader: (key, value) => { result.headers[key] = value; },
        status(code) {
            result.code = code;
            return this;
        },
        json(payload) {
            result.body = payload;
            return this;
        }
    };
    const headers = withCookie === false || !sessionCookie ? {} : { cookie: sessionCookie };
    return submit({ method: 'POST', body: body, headers: headers }, response).then(() => result);
}

const icon = 'data:image/png;base64,' + Buffer.from('png').toString('base64');

async function main() {
    files.set('apps.json', JSON.stringify([
        { id: 'quizkeen', name: 'Quizkeen', url: 'https://quizkeen.vercel.app/' }
    ], null, 2));
    files.set('delete', '# apps that stay\nquizkeen\n');

    // A signed-in account is needed to submit. The cookie is the same signed
    // session the login and sign-up functions give out.
    files.set('data/users.json', JSON.stringify([{
        id: 'user-1', email: 'ann@example.com', salt: 'salt', hash: 'hash', createdAt: '2026-01-01T00:00:00.000Z'
    }], null, 2));
    sessionCookie = auth.COOKIE_NAME + '=' + auth.createSessionToken({ id: 'user-1' });

    const anonymous = await call({
        name: 'No Account', author: 'Ann', description: 'A game', url: 'https://blue.example.com', icon: icon
    }, false);
    assert.equal(anonymous.code, 401, 'a submission without an account is refused');
    assert.ok(/log in/i.test(anonymous.body.error), 'the refusal says to log in');

    // No badge list yet: the first submission creates one with every app in it.
    const first = await call({
        name: 'Blue Bird', author: 'Ann', description: 'A game', url: 'https://blue.example.com', icon: icon
    });
    assert.equal(first.code, 200, JSON.stringify(first.body));

    let badges = JSON.parse(files.get('verification.json'));
    assert.deepEqual(badges['quizkeen'], { name: 'Quizkeen', verified: false }, 'a listed app gets its entry');
    assert.deepEqual(badges['blue-bird'], { name: 'Blue Bird', verified: false }, 'a new app starts unverified');

    const keepLines = files.get('delete').split('\n').map((line) => line.trim());
    assert.ok(keepLines.indexOf('blue-bird') !== -1, 'the new app gets a line in the delete file');
    assert.ok(keepLines.indexOf('quizkeen') !== -1, 'an app already listed keeps its line');

    // A badge the owner already granted must survive the next submission.
    badges['quizkeen'].verified = true;
    files.set('verification.json', JSON.stringify(badges, null, 2) + '\n');
    files.set('apps.json', JSON.stringify([
        { id: 'quizkeen', name: 'Quizkeen', url: 'https://quizkeen.vercel.app/' },
        { id: 'blue-bird', name: 'Blue Bird', url: 'https://blue.example.com' }
    ], null, 2));

    const second = await call({
        name: 'Red Fox', author: 'Bo', description: 'A tool', url: 'https://red.example.com', icon: icon
    });
    assert.equal(second.code, 200, JSON.stringify(second.body));

    badges = JSON.parse(files.get('verification.json'));
    assert.equal(badges['quizkeen'].verified, true, 'a granted badge is not taken away');
    assert.ok(files.get('delete').split('\n').map((line) => line.trim()).indexOf('red-fox') !== -1, 'the new app is kept');
    assert.equal(badges['blue-bird'].verified, false);
    assert.deepEqual(badges['red-fox'], { name: 'Red Fox', verified: false });
    assert.equal(Object.keys(badges).length, 3, 'every catalog app has exactly one entry');

    // A broken badge list is replaced with a good one, not treated as an error.
    files.set('verification.json', 'not json');
    const third = await call({
        name: 'Green Owl', author: 'Cy', description: 'A page', url: 'https://green.example.com', icon: icon
    });
    assert.equal(third.code, 200, JSON.stringify(third.body));

    badges = JSON.parse(files.get('verification.json'));
    assert.equal(badges['green-owl'].verified, false);
    assert.equal(badges['quizkeen'].verified, false, 'a broken list starts every badge at false');

    // SwipeDroid has its own files: a submission from its page must not touch the
    // desktop catalog, and the first one starts the SwipeDroid files.
    const swipeCatalog = files.get('apps.json');
    const swipeBadges = files.get('verification.json');
    const swipeKeep = files.get('delete');
    assert.equal(files.has('swipedroid-apps.json'), false, 'SwipeDroid starts with no catalog');

    // One link is enough: the function reads the website and builds the app.
    const droid = await call({ store: 'swipedroid', url: 'https://droid.example.com' });
    assert.equal(droid.code, 200, JSON.stringify(droid.body));
    assert.equal(droid.body.store, 'SwipeDroid');

    const droidApps = JSON.parse(files.get('swipedroid-apps.json'));
    assert.equal(droidApps[0].id, 'droid-one');
    assert.equal(droidApps[0].name, 'Droid One', 'the name comes from the page title');
    assert.equal(droidApps[0].author, 'Di Labs', 'the author comes from the site name');
    assert.equal(droidApps[0].description, 'A store for the phone');
    assert.equal(droidApps[0].type, 'Web App');
    assert.equal(droidApps[0].url, 'https://droid.example.com');
    assert.equal(droidApps[0].icon, 'https://droid.example.com/icon.png', 'the icon comes from the website');
    assert.equal(files.has('icons/droid-droid-one.png'), false, 'no icon file is written');

    // A link that is not a public https site is refused before any file changes.
    const badSite = await call({ store: 'swipedroid', url: 'http://droid.example.com' });
    assert.equal(badSite.code, 400, 'a plain http link is refused');
    assert.ok(files.get('swipedroid-delete').indexOf('droid-one') !== -1, 'the app is kept in SwipeDroid');
    assert.deepEqual(JSON.parse(files.get('swipedroid-verification.json'))['droid-one'],
        { name: 'Droid One', verified: false }, 'the app gets a badge entry');

    assert.equal(files.get('apps.json'), swipeCatalog, 'the desktop catalog is not changed');
    assert.equal(files.get('verification.json'), swipeBadges, 'the desktop badge list is not changed');
    assert.equal(files.get('delete'), swipeKeep, 'the desktop delete file is not changed');

    console.log('ok - a submission also writes its badge entry');
    console.log('ok - a SwipeDroid submission writes the SwipeDroid files');
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
