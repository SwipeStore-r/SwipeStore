'use strict';

// Takes a submission from the SwipeStore site and adds it to the catalog on
// main, so a submitted app shows up in Browse without anyone editing apps.json
// by hand. The GitHub token lives in this Vercel project's environment
// variables as GITHUB_TOKEN; the browser never sees it.

const REPO = process.env.GITHUB_REPO || 'SwipeStore-r/SwipeStore';
const BRANCH = process.env.GITHUB_BRANCH || 'main';
const TOKEN = process.env.GITHUB_TOKEN;
// SwipeDroid is the Android store. It has its own catalog files, so an app sent
// to SwipeDroid never shows up in the desktop catalog by accident. The badge
// list holds one entry per app, and the delete file lists the apps that stay,
// one id per line, so a new app needs a line there too.
const STORES = {
    swipe: { name: 'SwipeStore', catalog: 'apps.json', verification: 'verification.json', keep: 'delete', icon: 'icons/' },
    swipedroid: { name: 'SwipeDroid', catalog: 'swipedroid-apps.json', verification: 'swipedroid-verification.json', keep: 'swipedroid-delete', icon: 'icons/droid-' }
};
const MAX_ICON_BYTES = 768 * 1024;
const CONTENTS_API = 'https://api.github.com/repos/' + REPO + '/contents/';

function slug(value) {
    return String(value || 'app')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || 'app';
}

function headers() {
    return {
        Accept: 'application/vnd.github+json',
        Authorization: 'Bearer ' + TOKEN,
        'User-Agent': 'SwipeStore-Submit',
        'X-GitHub-Api-Version': '2022-11-28'
    };
}

async function readFile(file) {
    const response = await fetch(CONTENTS_API + file + '?ref=' + encodeURIComponent(BRANCH), { headers: headers() });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error('GitHub answered ' + response.status + ' while reading ' + file);

    const data = await response.json();
    return { sha: data.sha, text: Buffer.from(data.content || '', 'base64').toString('utf8') };
}

async function saveFile(file, base64, message, sha) {
    const body = { message: message, content: base64, branch: BRANCH };
    if (sha) body.sha = sha;

    const response = await fetch(CONTENTS_API + file, {
        method: 'PUT',
        headers: Object.assign(headers(), { 'Content-Type': 'application/json' }),
        body: JSON.stringify(body)
    });
    if (!response.ok) throw new Error('GitHub answered ' + response.status + ' while saving ' + file);
}

function textBody(raw) {
    if (!raw) return {};
    if (typeof raw === 'object') return raw;
    try {
        return JSON.parse(String(raw));
    } catch (err) {
        return null;
    }
}

module.exports = async function submit(request, response) {
    response.setHeader('Cache-Control', 'no-store');

    if (request.method !== 'POST') {
        response.status(405).json({ ok: false, error: 'Send submissions with POST' });
        return;
    }

    if (!TOKEN) {
        response.status(503).json({
            ok: false,
            error: 'Submissions are not set up yet: add GITHUB_TOKEN to this Vercel project.'
        });
        return;
    }

    const body = textBody(request.body);
    if (!body) {
        response.status(400).json({ ok: false, error: 'This submission is not valid JSON' });
        return;
    }

    const name = String(body.name || '').trim().slice(0, 60);
    const author = String(body.author || '').trim().slice(0, 60) || 'Unknown';
    const description = String(body.description || '').trim().slice(0, 200);
    const store = body.store === 'swipedroid' ? STORES.swipedroid : STORES.swipe;
    const type = store === STORES.swipedroid
        ? (body.type === 'Web App' ? 'Web App' : 'Android App')
        : (body.type === 'Desktop App' ? 'Desktop App' : 'Web App');
    const url = String(body.url || '').trim();
    const version = (String(body.version || '1.0.0').match(/\d+\.\d+\.\d+/) || ['1.0.0'])[0];

    if (name.length < 2) {
        response.status(400).json({ ok: false, error: 'Give the app a name' });
        return;
    }
    if (!/^https:\/\/[^\s]+$/i.test(url)) {
        response.status(400).json({ ok: false, error: 'The app needs an https:// link' });
        return;
    }

    const icon = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(body.icon || ''));
    if (!icon) {
        response.status(400).json({ ok: false, error: 'Choose a PNG or JPG icon' });
        return;
    }

    const iconBytes = Buffer.from(icon[2], 'base64');
    if (!iconBytes.length || iconBytes.length > MAX_ICON_BYTES) {
        response.status(413).json({ ok: false, error: 'That icon is too large; use an image under 768 KB' });
        return;
    }

    const id = slug(name);
    const iconFile = store.icon + id + '.' + (icon[1] === 'png' ? 'png' : icon[1] === 'webp' ? 'webp' : 'jpg');

    try {
        const existingIcon = await readFile(iconFile);
        await saveFile(iconFile, icon[2], 'Add the ' + name + ' icon', existingIcon && existingIcon.sha);

        const catalogFile = await readFile(store.catalog);
        // SwipeStore's catalog always exists. SwipeDroid's does not exist until
        // the first app arrives, so that first submission starts it.
        if (!catalogFile && store !== STORES.swipedroid) throw new Error('The catalog is missing from the repository');

        let apps = [];
        try {
            apps = JSON.parse((catalogFile && catalogFile.text) || '');
        } catch (err) {
            apps = [];
        }
        if (!Array.isArray(apps)) apps = [];

        const entry = {
            id: id,
            name: name,
            author: author,
            description: description,
            type: type,
            version: version,
            url: url,
            icon: 'https://raw.githubusercontent.com/' + REPO + '/' + BRANCH + '/' + iconFile
        };

        const found = apps.findIndex((app) => app && app.id === id);
        if (found === -1) apps.push(entry);
        else apps[found] = Object.assign({}, apps[found], entry);

        await saveFile(
            store.catalog,
            Buffer.from(JSON.stringify(apps, null, 2) + '\n').toString('base64'),
            'Add ' + name + ' from the ' + store.name + ' website',
            catalogFile && catalogFile.sha
        );

        // Write the badge list after the catalog, so an entry only exists for an
        // app the catalog really has. A new app starts unverified, and the badge
        // of an app that is already listed is never changed here.
        const verificationFile = await readFile(store.verification);
        let badges = {};
        if (verificationFile) {
            try {
                badges = JSON.parse(verificationFile.text);
            } catch (err) {
                badges = null;
            }
        }
        if (!badges || typeof badges !== 'object' || Array.isArray(badges)) badges = {};

        for (const app of apps) {
            if (!app || !app.id) continue;
            const known = badges[app.id];
            if (!known || typeof known !== 'object') {
                badges[app.id] = { name: app.name || app.id, verified: false };
            }
        }

        const badgeText = JSON.stringify(badges, null, 2) + '\n';
        if (!verificationFile || badgeText !== verificationFile.text) {
            await saveFile(
                store.verification,
                Buffer.from(badgeText).toString('base64'),
                'Keep the badge list in step with the catalog',
                verificationFile && verificationFile.sha
            );
        }

        // The delete file only lists apps that stay, so the new app goes in it
        // too. A missing SwipeStore delete file means every app stays, so
        // nothing to add there. SwipeDroid starts its file with its first app.
        const keepFile = await readFile(store.keep);
        const freshKeep = '# Apps that stay in ' + store.name + '\n# One app id per line. An empty file removes nothing.\n';
        const keepSource = keepFile ? keepFile.text : (store === STORES.swipedroid ? freshKeep : null);
        if (keepSource !== null) {
            const lines = keepSource.split(/\r?\n/).map((line) => line.trim());
            if (lines.indexOf(id) === -1) {
                const keepText = keepSource.replace(/\s*$/, '\n') + id + '\n';
                await saveFile(
                    store.keep,
                    Buffer.from(keepText).toString('base64'),
                    'Keep ' + name + ' in ' + store.name,
                    keepFile && keepFile.sha
                );
            }
        }

        response.status(200).json({ ok: true, store: store.name, app: entry });
    } catch (err) {
        response.status(502).json({ ok: false, error: (err && err.message) || 'The submission could not be saved' });
    }
};
