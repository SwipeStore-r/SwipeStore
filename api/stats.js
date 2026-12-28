'use strict';

// Download counts for the SwipeStore dashboard. Every install or download
// adds one to data/stats.json in the private data repo, so the public main
// branch gets no commit per download. GET returns the numbers the dashboard
// shows, joined with the catalog, the badge list and the member count.

const { readFile, parseJson } = require('../lib/github');
const data = require('../lib/data');
const auth = require('../lib/auth');
const { readBody } = require('../lib/http');

const STATS_FILE = 'data/stats.json';
const APP_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function normalizeStats(value) {
    const base = { downloads: {}, desktopDownloads: 0 };
    if (!value || typeof value !== 'object' || Array.isArray(value)) return base;

    const source = value.downloads && typeof value.downloads === 'object' && !Array.isArray(value.downloads)
        ? value.downloads : {};
    for (const key of Object.keys(source)) {
        const count = Math.floor(Number(source[key]));
        if (APP_ID.test(key) && Number.isFinite(count) && count > 0) base.downloads[key] = count;
    }
    base.desktopDownloads = Math.max(0, Math.floor(Number(value.desktopDownloads) || 0));
    return base;
}

function parseChanges(text) {
    const changes = Object.create(null);
    String(text || '').split(/\r?\n/).forEach((line) => {
        const trimmed = line.trim();
        if (!trimmed || trimmed.charAt(0) === '#') return;
        const eq = trimmed.indexOf('=');
        if (eq <= 0) return;
        const id = trimmed.slice(0, eq).trim();
        const name = trimmed.slice(eq + 1).trim().slice(0, 100);
        if (id && name) changes[id] = name;
    });
    return changes;
}

async function readOptional(file) {
    try {
        return await readFile(file);
    } catch (err) {
        return null;
    }
}

async function readDataOptional(file) {
    try {
        return await data.readFile(file);
    } catch (err) {
        return null;
    }
}

async function dashboard() {
    const files = await Promise.all([
        readDataOptional(STATS_FILE),
        readOptional('apps.json'),
        readOptional('verification.json'),
        readOptional('change'),
        readDataOptional('data/users.json')
    ]);

    const stats = normalizeStats(parseJson(files[0] && files[0].text, {}));
    const rawApps = parseJson(files[1] && files[1].text, []);
    const apps = Array.isArray(rawApps) ? rawApps.filter((app) => app && app.id) : [];
    const badges = parseJson(files[2] && files[2].text, {});
    const changes = parseChanges(files[3] && files[3].text);
    const users = auth.readUsersText(files[4] && files[4].text);

    const rows = apps.map((app) => ({
        id: app.id,
        name: changes[app.id] || app.name || app.id,
        author: app.author || 'Unknown',
        type: app.type || 'Web App',
        version: app.version || '1.0.0',
        icon: app.icon || '',
        verified: !!(badges && badges[app.id] && badges[app.id].verified),
        downloads: stats.downloads[app.id] || 0
    }));

    const topApps = rows.slice().sort((a, b) => (b.downloads - a.downloads) || a.name.localeCompare(b.name)).slice(0, 10);

    const byType = {};
    let verified = 0;
    for (const row of rows) {
        byType[row.type] = (byType[row.type] || 0) + 1;
        if (row.verified) verified += 1;
    }

    const recorded = Object.keys(stats.downloads).reduce((sum, key) => sum + stats.downloads[key], 0);
    const recentApps = rows.slice(-5).reverse().map((row) => ({
        id: row.id,
        name: row.name,
        author: row.author,
        type: row.type,
        version: row.version
    }));

    return {
        ok: true,
        generatedAt: new Date().toISOString(),
        totals: {
            apps: rows.length,
            downloads: recorded,
            desktopDownloads: stats.desktopDownloads,
            members: users.length,
            verified: verified
        },
        topApps: topApps,
        recentApps: recentApps,
        byType: byType
    };
}

module.exports = async function stats(request, response) {
    response.setHeader('Cache-Control', 'no-store');

    if (request.method === 'GET') {
        try {
            response.status(200).json(await dashboard());
        } catch (err) {
            response.status(502).json({ ok: false, error: 'The dashboard data could not be read right now' });
        }
        return;
    }

    if (request.method !== 'POST') {
        response.status(405).json({ ok: false, error: 'Read counts with GET and send downloads with POST' });
        return;
    }

    if (!data.ready()) {
        response.status(503).json({ ok: false, error: 'Download counts are not set up yet: create the private data repo and set GITHUB_DATA_TOKEN in this Vercel project.' });
        return;
    }

    const body = readBody(request);
    if (!body) {
        response.status(400).json({ ok: false, error: 'This request is not valid JSON' });
        return;
    }

    const desktop = body.desktop === true;
    const appId = String(body.app || '');
    if (!desktop && !APP_ID.test(appId)) {
        response.status(400).json({ ok: false, error: 'Send an app id or desktop=true' });
        return;
    }

    try {
        let counted = 0;
        await data.updateFile(STATS_FILE, desktop ? 'Count a SwipeStore desktop download' : 'Count a download of ' + appId, (text) => {
            const current = normalizeStats(parseJson(text, {}));
            if (desktop) {
                current.desktopDownloads += 1;
                counted = current.desktopDownloads;
            } else {
                current.downloads[appId] = (current.downloads[appId] || 0) + 1;
                counted = current.downloads[appId];
            }
            return JSON.stringify(current, null, 2) + '\n';
        });
        response.status(200).json({ ok: true, app: desktop ? 'desktop' : appId, downloads: counted });
    } catch (err) {
        response.status(err.status || 502).json({ ok: false, error: (err && err.message) || 'The download could not be counted' });
    }
};
