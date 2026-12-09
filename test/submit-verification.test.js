'use strict';

// The submission API must keep the badge list complete: a new app gets a
// verified:false entry, and a badge that is already set is never changed. Run
// with `npm test`; the GitHub API is faked, so no network or token is needed.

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
        const saved = Buffer.from(JSON.parse(options.body).content, 'base64').toString('utf8');
        files.set(file, saved);
        return answer(201, { commit: {} });
    }

    if (!files.has(file)) return answer(404, { message: 'Not Found' });
    return answer(200, { sha: 'sha-' + file, content: Buffer.from(files.get(file)).toString('base64') });
};

const submit = require('../api/submit.js');

function call(body) {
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
    return submit({ method: 'POST', body: body }, response).then(() => result);
}

const icon = 'data:image/png;base64,' + Buffer.from('png').toString('base64');

async function main() {
    files.set('apps.json', JSON.stringify([
        { id: 'quizkeen', name: 'Quizkeen', url: 'https://quizkeen.vercel.app/' }
    ], null, 2));
    files.set('delete', '# apps that stay\nquizkeen\n');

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

    console.log('ok - a submission also writes its badge entry');
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
