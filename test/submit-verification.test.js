'use strict';

// Submission tests: a signed-in account adds apps by website, GitHub repo or
// VS Code project, the username is shown as the author, the badge list stays
// complete, SwipeDroid keeps its own files, and an owner can remove an app.
// Run with `npm test`; the GitHub API is faked, so no token is needed.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

process.env.GITHUB_TOKEN = 'test-token';

const PUBLIC_REPO = 'SwipeStore-r/SwipeStore';
const files = new Map();
const blobs = new Map();
const commitLog = [];
const putPaths = [];
let blobSeq = 0;
let treeSeq = 0;
const dataLayer = require('../lib/data.js');

function answer(status, payload) {
    return { ok: status >= 200 && status < 300, status: status, json: async () => payload };
}

const repoMeta = {
    'blueowner/blue-repo': {
        name: 'Blue Repo',
        description: 'An app from GitHub',
        html_url: 'https://github.com/blueowner/blue-repo',
        default_branch: 'main',
        owner: { avatar_url: 'https://avatars.example.com/u/1' }
    }
};
const repoPackage = {
    displayName: 'Blue Tool',
    name: 'blue-tool',
    version: '2.1.0',
    description: 'A VS Code helper',
    icon: 'images/icon.png'
};
const repoTree = {
    'blueowner/blue-repo': {
        tree: [
            { path: 'index.html', type: 'blob', size: 45 },
            { path: 'style.css', type: 'blob', size: 20 },
            { path: 'assets/logo.png', type: 'blob', size: 12 },
            { path: 'README.md', type: 'blob', size: 30 },
            { path: '.github/workflows/check.yml', type: 'blob', size: 10 }
        ]
    }
};
const repoFiles = {
    'blueowner/blue-repo/index.html': '<!doctype html><h1>Blue Repo</h1><link rel="stylesheet" href="style.css">',
    'blueowner/blue-repo/style.css': 'h1 { color: blue; }',
    'blueowner/blue-repo/assets/logo.png': 'png-bytes',
    'blueowner/blue-repo/README.md': 'Not part of the web app'
};

global.fetch = async (url, options = {}) => {
    const target = new URL(url);

    // A website submission reads the page for its title, description and icon.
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

    if (/\/git\/ref\/heads\//.test(target.pathname)) return answer(200, { object: { sha: 'main-sha' } });
    if (/\/git\/refs$/.test(target.pathname) && options.method === 'POST') return answer(201, { ref: 'refs/heads/swipestore-stats' });

    // Git Data API calls used to save app files in one commit.
    const gitPart = /^\/repos\/([^/]+\/[^/]+)\/git\/(.+)$/.exec(target.pathname);
    if (gitPart) {
        const gitRepo = gitPart[1];
        const gitPath = gitPart[2];
        if (gitPath === 'blobs' && options.method === 'POST') {
            const body = JSON.parse(options.body || '{}');
            const sha = 'blob-' + (++blobSeq);
            blobs.set(sha, String(body.content || ''));
            return answer(201, { sha: sha });
        }
        if (gitPath === 'trees' && options.method === 'POST') {
            const body = JSON.parse(options.body || '{}');
            const entries = Array.isArray(body.tree) ? body.tree : [];
            for (const entry of entries) {
                const full = gitRepo + '/' + entry.path;
                if (entry.sha === null) files.delete(full);
                else if (blobs.has(entry.sha)) files.set(full, Buffer.from(blobs.get(entry.sha), 'base64').toString('utf8'));
            }
            treeSeq += 1;
            return answer(201, { sha: 'tree-' + treeSeq });
        }
        if (gitPath === 'commits' && options.method === 'POST') {
            const body = JSON.parse(options.body || '{}');
            commitLog.push({ repo: gitRepo, message: body.message, parents: body.parents || [] });
            return answer(201, { sha: 'commit-' + commitLog.length });
        }
        if (/^commits\/[^/]+$/.test(gitPath) && options.method === 'GET') {
            return answer(200, { tree: { sha: 'base-tree' } });
        }
        if (/^refs\/heads\//.test(gitPath) && options.method === 'PATCH') {
            const body = JSON.parse(options.body || '{}');
            return answer(200, { object: { sha: body.sha } });
        }
    }

    // Repository metadata for GitHub repo and VS Code project submissions.
    const meta = /^\/repos\/([^/]+\/[^/]+)$/.exec(target.pathname);
    if (meta) {
        const found = repoMeta[meta[1]];
        return found ? answer(200, found) : answer(404, { message: 'Not Found' });
    }

    // The file tree of a GitHub repository submission.
    const tree = /^\/repos\/([^/]+\/[^/]+)\/git\/trees\/[^/]+$/.exec(target.pathname);
    if (tree) {
        const found = repoTree[tree[1]];
        return found ? answer(200, found) : answer(404, { message: 'Not Found' });
    }

    // package.json of a VS Code project.
    const pkg = /^\/repos\/([^/]+\/[^/]+)\/contents\/package\.json$/.exec(target.pathname);
    if (pkg) {
        if (pkg[1] !== 'blueowner/blue-repo') return answer(404, { message: 'Not Found' });
        return answer(200, { content: Buffer.from(JSON.stringify(repoPackage)).toString('base64') });
    }

    const match = /^\/repos\/([^/]+\/[^/]+)\/contents\/(.+)$/.exec(target.pathname);
    if (!match) return answer(404, { message: 'Not Found' });
    const key = match[1] + '/' + decodeURIComponent(match[2]);

    // Files that come from the submitted GitHub repository.
    if (match[1] === 'blueowner/blue-repo') {
        const repoPath = decodeURIComponent(match[2]);
        if (!Object.prototype.hasOwnProperty.call(repoFiles, key)) return answer(404, { message: 'Not Found' });
        return answer(200, { content: Buffer.from(repoFiles[key]).toString('base64'), sha: 'blob-' + repoPath });
    }

    if (options.method === 'PUT') {
        const saved = Buffer.from(JSON.parse(options.body).content, 'base64').toString('utf8');
        files.set(key, saved);
        putPaths.push(key);
        return answer(201, { commit: {} });
    }
    if (options.method === 'DELETE') {
        files.delete(key);
        return answer(200, { commit: {} });
    }

    if (!files.has(key)) return answer(404, { message: 'Not Found' });
    return answer(200, { sha: 'sha-' + key, content: Buffer.from(files.get(key)).toString('base64') });
};

const submit = require('../api/submit.js');
const auth = require('../lib/auth.js');
const remove = require('../api/remove.js');
const myApps = require('../api/my-apps.js');

let sessionCookie = '';
let otherCookie = '';

function call(handler, body, withCookie) {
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
    const headers = withCookie === false || !sessionCookie ? {} : { cookie: withCookie || sessionCookie };
    const request = { method: 'POST', body: body, headers: headers };
    if (handler === myApps) request.method = 'GET';
    return handler(request, response).then(() => result);
}

const icon = 'data:image/png;base64,' + Buffer.from('png').toString('base64');

async function main() {
    files.set(PUBLIC_REPO + '/apps.json', JSON.stringify([
        { id: 'quizkeen', name: 'Quizkeen', url: 'https://quizkeen.vercel.app/' }
    ], null, 2));
    files.set(PUBLIC_REPO + '/delete', '# apps that stay\nquizkeen\n');
    files.set(PUBLIC_REPO + '/private-data/accounts.dat', dataLayer.encrypt(JSON.stringify([
        { id: 'user-1', username: 'ann', email: 'ann@example.com', salt: 'salt', hash: 'hash', createdAt: '2026-01-01T00:00:00.000Z' },
        { id: 'user-2', username: 'bo', email: 'bo@example.com', salt: 'salt', hash: 'hash', createdAt: '2026-01-01T00:00:00.000Z' }
    ], null, 2)));
    sessionCookie = auth.COOKIE_NAME + '=' + auth.createSessionToken({ id: 'user-1' });
    otherCookie = auth.COOKIE_NAME + '=' + auth.createSessionToken({ id: 'user-2' });

    // A signed-in account is needed to submit.
    const anonymous = await call(submit, {
        name: 'No Account', author: 'Ann', description: 'A game', url: 'https://blue.example.com', icon: icon
    }, false);
    assert.equal(anonymous.code, 401, 'a submission without an account is refused');
    assert.ok(/log in/i.test(anonymous.body.error), 'the refusal says to log in');

    // No badge list yet: the first submission creates one with every app in it.
    const first = await call(submit, {
        name: 'Blue Bird', description: 'A game', url: 'https://blue.example.com', icon: icon
    });
    assert.equal(first.code, 200, JSON.stringify(first.body));
    assert.equal(first.body.app.author, 'ann', 'the username is shown as the author');
    assert.equal(first.body.app.ownerId, 'user-1');
    assert.equal(first.body.app.ownerUsername, 'ann');
    assert.equal(first.body.app.source, 'website');

    let badges = JSON.parse(files.get(PUBLIC_REPO + '/verification.json'));
    assert.deepEqual(badges['quizkeen'], { name: 'Quizkeen', verified: false }, 'a listed app gets its entry');
    assert.deepEqual(badges['blue-bird'], { name: 'Blue Bird', verified: false }, 'a new app starts unverified');

    const keepLines = files.get(PUBLIC_REPO + '/delete').split('\n').map((line) => line.trim());
    assert.ok(keepLines.indexOf('blue-bird') !== -1, 'the new app gets a line in the delete file');
    assert.ok(keepLines.indexOf('quizkeen') !== -1, 'an app already listed keeps its line');

    // A badge the owner already granted must survive the next submission.
    badges['quizkeen'].verified = true;
    files.set(PUBLIC_REPO + '/verification.json', JSON.stringify(badges, null, 2) + '\n');
    files.set(PUBLIC_REPO + '/apps.json', JSON.stringify([
        { id: 'quizkeen', name: 'Quizkeen', url: 'https://quizkeen.vercel.app/' },
        {
            id: 'blue-bird', name: 'Blue Bird', url: 'https://blue.example.com',
            author: 'ann', ownerId: 'user-1', ownerUsername: 'ann',
            icon: 'https://raw.githubusercontent.com/' + PUBLIC_REPO + '/main/icons/blue-bird.png'
        }
    ], null, 2));

    const second = await call(submit, {
        name: 'Red Fox', description: 'A tool', url: 'https://red.example.com', icon: icon
    });
    assert.equal(second.code, 200, JSON.stringify(second.body));

    badges = JSON.parse(files.get(PUBLIC_REPO + '/verification.json'));
    assert.equal(badges['quizkeen'].verified, true, 'a granted badge is not taken away');
    assert.ok(files.get(PUBLIC_REPO + '/delete').split('\n').map((line) => line.trim()).indexOf('red-fox') !== -1, 'the new app is kept');
    assert.equal(badges['blue-bird'].verified, false);
    assert.deepEqual(badges['red-fox'], { name: 'Red Fox', verified: false });
    assert.equal(Object.keys(badges).length, 3, 'every catalog app has exactly one entry');

    // A broken badge list is replaced with a good one, not treated as an error.
    files.set(PUBLIC_REPO + '/verification.json', 'not json');
    const third = await call(submit, {
        name: 'Green Owl', description: 'A page', url: 'https://green.example.com', icon: icon
    });
    assert.equal(third.code, 200, JSON.stringify(third.body));

    badges = JSON.parse(files.get(PUBLIC_REPO + '/verification.json'));
    assert.equal(badges['green-owl'].verified, false);
    assert.equal(badges['quizkeen'].verified, false, 'a broken list starts every badge at false');

    // Submitting a GitHub repository builds the app from the repository's web
    // files and hosts it on the SwipeStore site, not on the GitHub page.
    const githubApp = await call(submit, {
        source: 'github', url: 'https://github.com/blueowner/blue-repo'
    });
    assert.equal(githubApp.code, 200, JSON.stringify(githubApp.body));
    assert.equal(githubApp.body.app.name, 'Blue Repo');
    assert.equal(githubApp.body.app.description, 'An app from GitHub');
    assert.equal(githubApp.body.app.icon, 'https://avatars.example.com/u/1');
    assert.equal(githubApp.body.app.url, 'https://swiipestore.vercel.app/hosted/blue-repo/index.html');
    assert.equal(/^https:\/\/github\.com\//.test(githubApp.body.app.url), false, 'the app does not open the GitHub page');
    assert.equal(githubApp.body.app.author, 'ann');
    assert.equal(githubApp.body.app.source, 'github');
    assert.equal(githubApp.body.app.repo, 'https://github.com/blueowner/blue-repo');
    assert.equal(files.get(PUBLIC_REPO + '/hosted/blue-repo/index.html'), repoFiles['blueowner/blue-repo/index.html'], 'the app page is copied from the repo');
    assert.equal(files.get(PUBLIC_REPO + '/hosted/blue-repo/style.css'), repoFiles['blueowner/blue-repo/style.css'], 'the stylesheet is copied from the repo');
    assert.equal(files.get(PUBLIC_REPO + '/hosted/blue-repo/assets/logo.png'), repoFiles['blueowner/blue-repo/assets/logo.png'], 'web assets are copied from the repo');
    assert.equal(files.has(PUBLIC_REPO + '/hosted/blue-repo/README.md'), false, 'files that are not part of the web app are skipped');
    assert.deepEqual(githubApp.body.app.hosted, [
        'hosted/blue-repo/index.html',
        'hosted/blue-repo/style.css',
        'hosted/blue-repo/assets/logo.png'
    ]);
    assert.equal(putPaths.filter((p) => p.indexOf('/hosted/blue-repo/') !== -1).length, 0, 'app files are not saved one commit per file');
    const appFileCommits = commitLog.filter((commit) => commit.message === 'Add the Blue Repo app files');
    assert.equal(appFileCommits.length, 1, 'all app files are saved in one commit');
    assert.equal(appFileCommits[0].parents.length, 1);

    // A VS Code project reads package.json, including its version and icon.
    const vscodeApp = await call(submit, {
        source: 'vscode', url: 'https://github.com/blueowner/blue-repo'
    });
    assert.equal(vscodeApp.code, 200, JSON.stringify(vscodeApp.body));
    assert.equal(vscodeApp.body.app.name, 'Blue Tool');
    assert.equal(vscodeApp.body.app.version, '2.1.0');
    assert.equal(vscodeApp.body.app.type, 'VS Code Project');
    assert.equal(vscodeApp.body.app.icon, 'https://raw.githubusercontent.com/blueowner/blue-repo/main/images/icon.png');
    assert.equal(vscodeApp.body.app.source, 'vscode');

    // Another account cannot replace an app with the same name.
    const taken = await call(submit, {
        source: 'github', url: 'https://github.com/blueowner/blue-repo'
    }, otherCookie);
    assert.equal(taken.code, 409, 'an app name belongs to its owner');

    // SwipeDroid has its own files: a submission from its page must not touch the
    // desktop catalog, and the first one starts the SwipeDroid files.
    const swipeCatalog = files.get(PUBLIC_REPO + '/apps.json');
    const swipeBadges = files.get(PUBLIC_REPO + '/verification.json');
    const swipeKeep = files.get(PUBLIC_REPO + '/delete');
    assert.equal(files.has(PUBLIC_REPO + '/swipedroid-apps.json'), false, 'SwipeDroid starts with no catalog');

    // One link is enough: the function reads the website and builds the app.
    const droid = await call(submit, { store: 'swipedroid', url: 'https://droid.example.com' });
    assert.equal(droid.code, 200, JSON.stringify(droid.body));
    assert.equal(droid.body.store, 'SwipeDroid');
    assert.equal(droid.body.app.author, 'ann', 'SwipeDroid also shows the username');

    const droidApps = JSON.parse(files.get(PUBLIC_REPO + '/swipedroid-apps.json'));
    assert.equal(droidApps[0].id, 'droid-one');
    assert.equal(droidApps[0].name, 'Droid One', 'the name comes from the page title');
    assert.equal(droidApps[0].description, 'A store for the phone');
    assert.equal(droidApps[0].type, 'Web App');
    assert.equal(droidApps[0].url, 'https://droid.example.com');
    assert.equal(droidApps[0].icon, 'https://droid.example.com/icon.png', 'the icon comes from the website');
    assert.equal(files.has(PUBLIC_REPO + '/icons/droid-droid-one.png'), false, 'no icon file is written');

    // A link that is not a public https site is refused before any file changes.
    const badSite = await call(submit, { store: 'swipedroid', url: 'http://droid.example.com' });
    assert.equal(badSite.code, 400, 'a plain http link is refused');
    assert.ok(files.get(PUBLIC_REPO + '/swipedroid-delete').indexOf('droid-one') !== -1, 'the app is kept in SwipeDroid');
    assert.deepEqual(JSON.parse(files.get(PUBLIC_REPO + '/swipedroid-verification.json'))['droid-one'],
        { name: 'Droid One', verified: false }, 'the app gets a badge entry');

    assert.equal(files.get(PUBLIC_REPO + '/apps.json'), swipeCatalog, 'the desktop catalog is not changed');
    assert.equal(files.get(PUBLIC_REPO + '/verification.json'), swipeBadges, 'the desktop badge list is not changed');
    assert.equal(files.get(PUBLIC_REPO + '/delete'), swipeKeep, 'the desktop delete file is not changed');

    // The dashboard lists the signed-in account's own apps.
    const mine = await call(myApps, undefined, sessionCookie);
    assert.equal(mine.code, 200, JSON.stringify(mine.body));
    assert.ok(mine.body.apps.some((app) => app.id === 'blue-bird' && app.store === 'swipe'));
    assert.ok(mine.body.apps.some((app) => app.id === 'droid-one' && app.store === 'swipedroid'));
    assert.equal((await call(myApps, undefined, false)).code, 401, 'guests see no private app list');

    // Another account cannot remove an app it did not add.
    const refused = await call(remove, { id: 'blue-bird' }, otherCookie);
    assert.equal(refused.code, 403, 'only the owner can remove an app');
    assert.ok(files.get(PUBLIC_REPO + '/apps.json').indexOf('blue-bird') !== -1, 'the app stays after a refused removal');

    // The owner removes the app: catalog, badge, keep list and icon all go.
    const removed = await call(remove, { id: 'blue-bird' }, sessionCookie);
    assert.equal(removed.code, 200, JSON.stringify(removed.body));
    assert.equal(JSON.parse(files.get(PUBLIC_REPO + '/apps.json')).some((app) => app.id === 'blue-bird'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(JSON.parse(files.get(PUBLIC_REPO + '/verification.json')), 'blue-bird'), false);
    assert.equal(files.get(PUBLIC_REPO + '/delete').split('\n').map((line) => line.trim()).indexOf('blue-bird'), -1);
    assert.equal(files.has(PUBLIC_REPO + '/icons/blue-bird.png'), false, 'the uploaded icon is removed');

    // A removed app cannot be removed a second time.
    const again = await call(remove, { id: 'blue-bird' }, sessionCookie);
    assert.equal(again.code, 404);

    // Removing a GitHub repo app also removes the web files built from the repo.
    const removedRepo = await call(remove, { id: 'blue-repo' }, sessionCookie);
    assert.equal(removedRepo.code, 200, JSON.stringify(removedRepo.body));
    assert.equal(files.has(PUBLIC_REPO + '/hosted/blue-repo/index.html'), false, 'the hosted app page is removed');
    assert.equal(files.has(PUBLIC_REPO + '/hosted/blue-repo/style.css'), false, 'the hosted stylesheet is removed');
    assert.equal(files.has(PUBLIC_REPO + '/hosted/blue-repo/assets/logo.png'), false, 'the hosted asset is removed');
    const hostedRemovalCommits = commitLog.filter((commit) => commit.message === 'Remove the Blue Repo app files');
    assert.equal(hostedRemovalCommits.length, 1, 'all hosted app files are removed in one commit');

    // Hosted apps run sandboxed, away from SwipeStore accounts.
    const vercel = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'));
    const hostedRule = (vercel.headers || []).find((rule) => rule.source === '/hosted/:path*');
    const csp = hostedRule && hostedRule.headers.find((header) => header.key === 'Content-Security-Policy');
    assert.ok(csp && /\bsandbox\b/.test(csp.value), 'hosted apps use a CSP sandbox');
    assert.equal(/allow-same-origin/.test(csp.value), false, 'hosted apps do not share the SwipeStore origin');

    console.log('ok - a submission also writes its badge entry');
    console.log('ok - a SwipeDroid submission writes the SwipeDroid files');
    console.log('ok - apps submit by website, GitHub repo or VS Code project with the username shown');
    console.log('ok - a GitHub repo app is built from the repo web files and does not open the GitHub page');
    console.log('ok - an owner can remove an app from the catalog');
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
