'use strict';

// Account and download-count API tests: sign up with a username, an email and
// a password, log out, log back in with the username or the email, ask who is
// signed in, and count downloads for the dashboard. Account data must be
// encrypted and download counts must stay off main. The GitHub API is faked,
// so no token is needed.

const assert = require('assert');

process.env.GITHUB_TOKEN = 'test-token';

const PUBLIC_REPO = 'SwipeStore-r/SwipeStore';

// Keyed by "repo/file".
const files = new Map();
const branches = new Map();

function answer(status, payload) {
    return { ok: status >= 200 && status < 300, status: status, json: async () => payload };
}

global.fetch = async (url, options = {}) => {
    const target = new URL(url);

    if (/\/git\/ref\/heads\//.test(target.pathname)) return answer(200, { object: { sha: 'main-sha' } });
    if (/\/git\/refs$/.test(target.pathname) && options.method === 'POST') return answer(201, { ref: 'refs/heads/swipestore-stats' });

    const match = /^\/repos\/([^/]+\/[^/]+)\/contents\/(.+)$/.exec(target.pathname);
    if (!match) return answer(404, { message: 'Not Found' });
    const key = match[1] + '/' + decodeURIComponent(match[2]);

    if (options.method === 'PUT') {
        const body = JSON.parse(options.body);
        files.set(key, Buffer.from(body.content, 'base64').toString('utf8'));
        branches.set(key, body.branch);
        return answer(201, { commit: {} });
    }

    if (!files.has(key)) return answer(404, { message: 'Not Found' });
    return answer(200, { sha: 'sha-' + key, content: Buffer.from(files.get(key)).toString('base64') });
};

const dataLayer = require('../lib/data.js');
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
    const usersKey = PUBLIC_REPO + '/private-data/accounts.dat';
    const statsKey = PUBLIC_REPO + '/private-data/stats.dat';
    files.set(usersKey, dataLayer.encrypt('[]\n'));
    files.set(statsKey, dataLayer.encrypt(JSON.stringify({ downloads: {}, desktopDownloads: 0 }, null, 2) + '\n'));
    files.set(PUBLIC_REPO + '/apps.json', JSON.stringify([
        { id: 'quizkeen', name: 'Quizkeen', author: 'Quiz', type: 'Web App', version: '1.0.0', url: 'https://quizkeen.vercel.app/' },
        { id: 'knits', name: 'Knits', author: 'Knits AB', type: 'Web App', version: '2.0.0', url: 'https://knits.example.com' }
    ], null, 2) + '\n');
    files.set(PUBLIC_REPO + '/verification.json', JSON.stringify({ quizkeen: { name: 'Quizkeen', verified: true } }, null, 2) + '\n');
    files.set(PUBLIC_REPO + '/change', '# app id = New name\n');

    // Bad input is refused before any account is written.
    const noUsername = await call(signup, { method: 'POST', body: { email: 'ann@example.com', password: 'secret1' } });
    assert.equal(noUsername.code, 400, 'a username is required');
    const badUsername = await call(signup, { method: 'POST', body: { username: 'a!', email: 'ann@example.com', password: 'secret1' } });
    assert.equal(badUsername.code, 400, 'a bad username is refused');
    const badEmail = await call(signup, { method: 'POST', body: { username: 'ann', email: 'not-an-email', password: 'secret1' } });
    assert.equal(badEmail.code, 400);
    const shortPassword = await call(signup, { method: 'POST', body: { username: 'ann', email: 'ann@example.com', password: '123' } });
    assert.equal(shortPassword.code, 400);
    assert.deepEqual(JSON.parse(dataLayer.decrypt(files.get(usersKey))), [], 'no account is saved on a refused sign-up');

    // Sign up: the visitor is signed in right away, and no plain password is stored.
    const created = await call(signup, { method: 'POST', body: { username: ' Ann ', email: ' Ann@Example.com ', password: 'secret1' } });
    assert.equal(created.code, 200, JSON.stringify(created.body));
    assert.equal(created.body.user.username, 'Ann', 'the username is saved');
    assert.equal(created.body.user.email, 'ann@example.com', 'the email is stored lower-case');
    const signupCookie = cookieFrom(created);
    assert.ok(signupCookie.indexOf('swipe_session=') === 0, 'sign-up sets the session cookie');

    const storedUsers = files.get(usersKey);
    assert.ok(storedUsers.indexOf('enc:v1:') === 0, 'account data is saved encrypted');
    assert.equal(storedUsers.indexOf('ann@example.com'), -1, 'the email is not readable in the repo');
    assert.equal(storedUsers.indexOf('secret1'), -1, 'the plain password is not saved');
    assert.equal(storedUsers.indexOf('"hash"'), -1, 'the password hash is not readable in the repo');
    assert.equal(branches.get(usersKey), 'main', 'account data is saved on main');
    const saved = JSON.parse(dataLayer.decrypt(storedUsers));
    assert.equal(saved.length, 1);
    assert.notEqual(saved[0].hash, 'secret1');
    assert.ok(saved[0].hash.length === 128, 'the password is stored as a scrypt hash');
    assert.ok(saved[0].salt.length >= 16, 'every account has its own salt');
    assert.equal(files.has(PUBLIC_REPO + '/data/users.json'), false, 'data/users.json is not in the public repo');

    // The same username and the same email cannot sign up twice.
    const duplicateName = await call(signup, { method: 'POST', body: { username: 'ann', email: 'other@example.com', password: 'another1' } });
    assert.equal(duplicateName.code, 409, 'a username is unique, even in other letter cases');
    assert.ok(/username/i.test(duplicateName.body.error));
    const duplicateEmail = await call(signup, { method: 'POST', body: { username: 'anna', email: 'ann@example.com', password: 'another1' } });
    assert.equal(duplicateEmail.code, 409, 'an email cannot sign up twice');

    // A wrong password is refused; the username and the email both log in.
    const wrong = await call(login, { method: 'POST', body: { identifier: 'ann', password: 'wrong-password' } });
    assert.equal(wrong.code, 401);
    const known = await call(login, { method: 'POST', body: { identifier: 'ANN', password: 'secret1' } });
    assert.equal(known.code, 200, JSON.stringify(known.body));
    const loginCookie = cookieFrom(known);
    assert.ok(loginCookie.indexOf('swipe_session=') === 0, 'login sets the session cookie');
    const byEmail = await call(login, { method: 'POST', body: { identifier: 'ann@example.com', password: 'secret1' } });
    assert.equal(byEmail.code, 200, 'the email still logs in');
    assert.equal(byEmail.body.user.username, 'Ann');

    // Who is signed in: the cookie answers, and no cookie means no one.
    const who = await call(me, { cookie: loginCookie });
    assert.equal(who.code, 200);
    assert.equal(who.body.user.username, 'Ann');
    assert.equal(who.body.user.email, 'ann@example.com');
    assert.equal((await call(me)).body.user, null);
    assert.equal((await call(me, { cookie: 'swipe_session=forged.token' })).body.user, null, 'a forged cookie is refused');

    // Log out clears the cookie, and logging back in works after it.
    const out = await call(logout, { method: 'POST', cookie: loginCookie });
    assert.equal(out.code, 200);
    assert.ok(/Max-Age=0/.test(out.headers['set-cookie'] || ''), 'logout expires the cookie');
    assert.equal((await call(me, { cookie: cookieFrom(out) })).body.user, null);
    const again = await call(login, { method: 'POST', body: { identifier: 'ann', password: 'secret1' } });
    assert.equal(again.code, 200, 'an account can log back in after logout');
    assert.equal((await call(me, { cookie: cookieFrom(again) })).body.user.username, 'Ann');

    // Download counts go to the stats branch, so main gets no commit per download.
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
    assert.equal(files.has(PUBLIC_REPO + '/data/stats.json'), false, 'no download count is kept in data/stats.json');
    assert.equal(branches.get(statsKey), 'swipestore-stats', 'download counts are saved off main');
    assert.ok(files.get(statsKey).indexOf('enc:v1:') === 0, 'download counts are saved encrypted');
    assert.equal(JSON.parse(dataLayer.decrypt(files.get(statsKey))).downloads.quizkeen, 2, 'the count is saved on the stats branch');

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

    console.log('ok - an account signs up with a username, logs out and logs back in');
    console.log('ok - the dashboard shows download counts and totals from the encrypted store');
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
