'use strict';

// Removes an app from the catalog when the account that added it asks. The
// session cookie is checked on the server, and only the owner can remove an app.

const auth = require('../lib/auth');
const { readFile, saveFile, deleteFile, commitChanges, parseJson } = require('../lib/github');
const { readBody } = require('../lib/http');

const STORES = {
    swipe: { name: 'SwipeStore', catalog: 'apps.json', verification: 'verification.json', keep: 'delete' },
    swipedroid: { name: 'SwipeDroid', catalog: 'swipedroid-apps.json', verification: 'swipedroid-verification.json', keep: 'swipedroid-delete' }
};
const APP_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

module.exports = async function remove(request, response) {
    response.setHeader('Cache-Control', 'no-store');

    if (request.method !== 'POST') {
        response.status(405).json({ ok: false, error: 'Remove an app with POST' });
        return;
    }

    const body = readBody(request);
    if (!body) {
        response.status(400).json({ ok: false, error: 'This request is not valid JSON' });
        return;
    }

    let account = null;
    try {
        account = await auth.currentUser(request);
    } catch (err) {
        account = null;
    }
    if (!account) {
        response.status(401).json({ ok: false, error: 'Log in to your SwipeStore account to remove an app' });
        return;
    }

    const id = String(body.id || body.app || '').trim();
    if (!APP_ID.test(id)) {
        response.status(400).json({ ok: false, error: 'Send the app id to remove' });
        return;
    }
    const store = body.store === 'swipedroid' ? STORES.swipedroid : STORES.swipe;

    try {
        const catalogFile = await readFile(store.catalog);
        const apps = parseJson(catalogFile && catalogFile.text, []);
        if (!catalogFile || !Array.isArray(apps)) {
            response.status(404).json({ ok: false, error: 'The catalog is missing from the repository' });
            return;
        }

        const found = apps.findIndex((app) => app && app.id === id);
        if (found === -1) {
            response.status(404).json({ ok: false, error: 'That app is not in the catalog' });
            return;
        }
        const app = apps[found];
        if (!app.ownerId || app.ownerId !== account.id) {
            response.status(403).json({ ok: false, error: 'Only the account that added this app can remove it' });
            return;
        }

        apps.splice(found, 1);
        await saveFile(
            store.catalog,
            JSON.stringify(apps, null, 2) + '\n',
            'Remove ' + (app.name || id) + ' from the ' + store.name + ' website',
            catalogFile.sha
        );

        // Drop the badge entry too, so a removed app leaves no trace behind.
        const verificationFile = await readFile(store.verification);
        if (verificationFile) {
            const badges = parseJson(verificationFile.text, {});
            if (badges && typeof badges === 'object' && !Array.isArray(badges) && Object.prototype.hasOwnProperty.call(badges, id)) {
                delete badges[id];
                await saveFile(
                    store.verification,
                    JSON.stringify(badges, null, 2) + '\n',
                    'Remove the badge entry for ' + (app.name || id),
                    verificationFile.sha
                );
            }
        }

        // Take the id line out of the keep file, so the app stays gone.
        const keepFile = await readFile(store.keep);
        if (keepFile) {
            const lines = keepFile.text.split(/\r?\n/);
            const kept = lines.filter((line) => line.trim() !== id);
            if (kept.length !== lines.length) {
                const keepText = kept.join('\n').replace(/\s*$/, '\n');
                await saveFile(
                    store.keep,
                    keepText,
                    'Remove ' + (app.name || id) + ' from the ' + store.name + ' list',
                    keepFile.sha
                );
            }
        }

        // A GitHub repository app has its web files under hosted/<id>/. Delete
        // them in one commit too, so a removed app leaves no page behind.
        if (Array.isArray(app.hosted)) {
            const hostedDeletes = [];
            for (const file of app.hosted) {
                if (typeof file !== 'string' || !/^hosted\/[A-Za-z0-9._-]+\/.+/.test(file) || file.indexOf('..') !== -1) continue;
                try {
                    const hostedFile = await readFile(file);
                    if (hostedFile) hostedDeletes.push(file);
                } catch (err) {
                    hostedDeletes.push(file);
                }
            }
            if (hostedDeletes.length) {
                try {
                    await commitChanges({
                        message: 'Remove the ' + (app.name || id) + ' app files',
                        deletes: hostedDeletes
                    });
                } catch (err) {
                    // The app is already gone from the catalog; a leftover file is fine.
                }
            }
        }

        // An uploaded icon lives under icons/ in this repo. Delete it when the
        // app used one, and ignore a missing icon.
        const iconMatch = /^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[^/]+\/(icons\/[A-Za-z0-9._-]+)$/i.exec(String(app.icon || ''));
        if (iconMatch) {
            try {
                const iconFile = await readFile(iconMatch[1]);
                if (iconFile) await deleteFile(iconMatch[1], 'Remove the ' + (app.name || id) + ' icon', iconFile.sha);
            } catch (err) {
                // The app is already gone from the catalog; a leftover icon is fine.
            }
        }

        response.status(200).json({ ok: true, id: id, store: store.name });
    } catch (err) {
        response.status(err.status || 502).json({ ok: false, error: (err && err.message) || 'The app could not be removed' });
    }
};
