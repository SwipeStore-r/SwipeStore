'use strict';

// Account and download-count API tests: sign up with email and password, log
// out, log back in, ask who is signed in, and count downloads for the dashboard.
// The GitHub API is faked, so no token is needed.

const assert = require('assert');

process.env.GITHUB_TOKEN = 'test-token';

const files = new Map();

function answer(status, payload) {
    return { ok: status >= 200 && status < 300, status: status, json: async () => payload };
}

global.fetch = async (url, options = {}) => {
    const target = new URL(url);
    const prefix = '/repos/SwipeStore-r/SwipeStore/contents/';
    const file = decodeURIComponent(target.pathname.slice(prefix.length));

    if (options.method === 'PUT') {
        const body = JSON.parse(options.body);
        files.set(file, Buffer.from(body.content, 'base64').toString('utf8'));
        return answer(201, { commit: {} });
    }

    if (!files.has(file)) return answer(404, { message: 'Not Found' });
    return answer(200, { sha: 'sha-' + file, content: Buffer.from(files.get(file)).toString('base64') });
};

const signup = require('../api/auth/signup.js');
const login = require('../api/auth/login.js');
const logout = require('../api/auth/logout.js');
const me = require('../api/auth/me.js');
const stats = require('../api/stats.js');

async function call(handler, options) {
    const settings = options || {};
    const result = { code: 0, body: null, headers: {} };
    const response = {
        setHeader(key, value) { result.headers[key.toLowerCase()] = value; },
        status(code) { result.code = code; return this; },
        json(payload) { result.body = payload; return this; }
    };
    const request = {
        method: settings.method || 'GET',
        body: settings.body,
        headers: settings.cookie ? { cookie: settings.cookie } : {}
    };
    await handler(request, response);
    return result;
}

function cookieFrom(result) {
    const raw = result.headers['set-cookie'] || '';
    return raw.split(';')[0];
}

async function main() {
    files.set('data/users.json', '[]\n');
    files.set('data/stats.json', JSON.stringify({ downloads: {}, desktopDownloads: 0 }, null, 2) + '\n');
    files.set('apps.json', JSON.stringify([
        { id: 'quizkeen', name: 'Quizkeen', author: 'Quiz', type: 'Web App', version: '1.0.0', url: 'https://quizkeen.vercel.app/' },
        { id: 'knits', name: 'Knits', author: 'Knits AB', type: 'Web App', version: '2.0.0', url: 'https://knits.example.com' }
    ], null, 2) + '\n');
    files.set('verification.json', JSON.stringify({ quizkeen: { name: 'Quizkeen', verified: true } }, null, 2) + '\n');
    files.set('change', '# app id = New name\n');

    // Bad input is refused before any account is written.
    const badEmail = await call(signup, { method: 'POST', body: { email: 'not-an-email', password: 'secret1' } });
    assert.equal(badEmail.code, 400);
    const shortPassword = await call(signup, { method: 'POST', body: { email: 'ann@example.com', password: '123' } });
    assert.equal(shortPassword.code, 400);
    assert.deepEqual(JSON.parse(files.get('data/users.json')), [], 'no account is saved on a refused sign-up');

    // Sign up: the visitor is signed in right away, and no plain password is stored.
    const created = await call(signup, { method: 'POST', body: { email: ' Ann@Example.com ', password: 'secret1' } });
    assert.equal(created.code, 200, JSON.stringify(created.body));
    assert.equal(created.body.user.email, 'ann@example.com', 'the email is stored lower-case');
    const signupCookie = cookieFrom(created);
    assert.ok(signupCookie.indexOf('swipe_session=') === 0, 'sign-up sets the session cookie');

    const saved = JSON.parse(files.get('data/users.json'));
    assert.equal(saved.length, 1);
    assert.notEqual(saved[0].hash, 'secret1');
    assert.ok(saved[0].hash.length === 128, 'the password is stored as a scrypt hash');
    assert.ok(saved[0].salt.length >= 16, 'every account has its own salt');
    assert.equal(files.get('data/users.json').indexOf('secret1'), -1, 'the plain password is not saved');

    // The same email cannot sign up twice.
    const duplicate = await call(signup, { method: 'POST', body: { email: 'ann@example.com', password: 'another1' } });
    assert.equal(duplicate.code, 409);

    // A wrong password is refused; the right one signs in again with a new cookie.
    const wrong = await call(login, { method: 'POST', body: { email: 'ann@example.com', password: 'wrong-password' } });
    assert.equal(wrong.code, 401);
    const known = await call(login, { method: 'POST', body: { email: 'ANN@example.com', password: 'secret1' } });
    assert.equal(known.code, 200, JSON.stringify(known.body));
    const loginCookie = cookieFrom(known);
    assert.ok(loginCookie.indexOf('swipe_session=') === 0, 'login sets the session cookie');

    // Who is signed in: the cookie answers, and no cookie means no one.
    const who = await call(me, { cookie: loginCookie });
    assert.equal(who.code, 200);
    assert.equal(who.body.user.email, 'ann@example.com');
    assert.equal((await call(me)).body.user, null);
    assert.equal((await call(me, { cookie: 'swipe_session=forged.token' })).body.user, null, 'a forged cookie is refused');

    // Log out clears the cookie, and logging back in works after it.
    const out = await call(logout, { method: 'POST', cookie: loginCookie });
    assert.equal(out.code, 200);
    assert.ok(/Max-Age=0/.test(out.headers['set-cookie'] || ''), 'logout expires the cookie');
    assert.equal((await call(me, { cookie: cookieFrom(out) })).body.user, null);
    const again = await call(login, { method: 'POST', body: { email: 'ann@example.com', password: 'secret1' } });
    assert.equal(again.code, 200, 'an account can log back in after logout');
    assert.equal((await call(me, { cookie: cookieFrom(again) })).body.user.email, 'ann@example.com');

    // Download counts: an app install, a second one, and a desktop download.
    const badCount = await call(stats, { method: 'POST', body: { app: 'bad id!' } });
    assert.equal(badCount.code, 400);
    const one = await call(stats, { method: 'POST', body: { app: 'quizkeen' } });
    assert.equal(one.code, 200, JSON.stringify(one.body));
    assert.equal(one.body.downloads, 1);
    const two = await call(stats, { method: 'POST', body: { app: 'quizkeen' } });
    assert.equal(two.body.downloads, 2);
    const desktop = await call(stats, { method: 'POST', body: { desktop: true } });
    assert.equal(desktop.code, 200);
    assert.equal(desktop.body.downloads, 1);

    const board = await call(stats);
    assert.equal(board.code, 200, JSON.stringify(board.body));
    assert.equal(board.body.totals.apps, 2);
    assert.equal(board.body.totals.downloads, 2);
    assert.equal(board.body.totals.desktopDownloads, 1);
    assert.equal(board.body.totals.members, 1);
    assert.equal(board.body.totals.verified, 1);
    assert.equal(board.body.topApps[0].id, 'quizkeen');
    assert.equal(board.body.topApps[0].downloads, 2);
    assert.equal(board.body.topApps[1].downloads, 0, 'apps with no downloads are listed too');
    assert.equal(board.body.recentApps.length, 2);
    assert.equal(board.body.byType['Web App'], 2);

    console.log('ok - an account signs up, logs out and logs back in');
    console.log('ok - the dashboard shows download counts and totals');
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
