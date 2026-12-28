'use strict';

// Lists the apps the signed-in account added, so the dashboard can show a
// Remove button for each one.

const auth = require('../lib/auth');
const { readFile, parseJson } = require('../lib/github');

const STORES = [
    { id: 'swipe', name: 'SwipeStore', catalog: 'apps.json' },
    { id: 'swipedroid', name: 'SwipeDroid', catalog: 'swipedroid-apps.json' }
];

async function readCatalog(file) {
    try {
        const found = await readFile(file);
        const apps = parseJson(found && found.text, []);
        return Array.isArray(apps) ? apps : [];
    } catch (err) {
        return [];
    }
}

module.exports = async function myApps(request, response) {
    response.setHeader('Cache-Control', 'no-store');

    if (request.method !== 'GET') {
        response.status(405).json({ ok: false, error: 'Read your apps with GET' });
        return;
    }

    let user = null;
    try {
        user = await auth.currentUser(request);
    } catch (err) {
        user = null;
    }
    if (!user) {
        response.status(401).json({ ok: false, error: 'Log in to your SwipeStore account' });
        return;
    }

    try {
        const lists = await Promise.all(STORES.map((store) => readCatalog(store.catalog)));
        const apps = [];
        STORES.forEach((store, index) => {
            for (const app of lists[index]) {
                if (!app || app.ownerId !== user.id) continue;
                apps.push({
                    id: app.id,
                    name: app.name || app.id,
                    store: store.id,
                    storeName: store.name,
                    type: app.type || 'Web App',
                    version: app.version || '1.0.0',
                    icon: app.icon || ''
                });
            }
        });
        response.status(200).json({ ok: true, apps: apps });
    } catch (err) {
        response.status(502).json({ ok: false, error: 'Your apps could not be read right now' });
    }
};
