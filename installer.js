'use strict';

// Creates and removes real launchers for SwipeStore apps:
//  - Linux:   ~/.local/share/applications/swipestore-<id>.desktop
//  - Windows: Desktop and Start Menu internet shortcuts (.url)
//  - macOS:   ~/Applications/<name>.webloc
// Installed apps are tracked in userData/installed.json with the catalog
// details they were installed from, so they can be updated in place and
// removed again.

const fs = require('fs');
const path = require('path');
const { download } = require('./download');

function slugify(value) {
    return String(value || 'app')
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^[.-]+|[.-]+$/g, '') || 'app';
}

function fileSafe(value) {
    return String(value || 'app')
        .replace(/[\\/:*?"<>|]/g, '-')
        .replace(/^\.+/, '')
        .trim() || 'app';
}

function iconExtension(url) {
    const match = /\.(png|jpe?g|ico|svg|webp)(?:[?#]|$)/i.exec(String(url || ''));
    return match ? '.' + match[1].toLowerCase() : '.png';
}

function escapeXml(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function launcherTargets(app, context) {
    const name = fileSafe(app.name);

    if (context.platform === 'win32') {
        const roaming = context.appData || path.join(context.home, 'AppData', 'Roaming');
        return [
            path.join(context.home, 'Desktop', name + '.url'),
            path.join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'SwipeStore', name + '.url')
        ];
    }

    if (context.platform === 'darwin') {
        return [path.join(context.home, 'Applications', name + '.webloc')];
    }

    return [path.join(context.home, '.local', 'share', 'applications', 'swipestore-' + slugify(app.id) + '.desktop')];
}

function launcherContent(app, context, iconPath) {
    if (context.platform === 'win32') {
        return '[InternetShortcut]\r\nURL=' + app.url + '\r\n';
    }

    if (context.platform === 'darwin') {
        return '<?xml version="1.0" encoding="UTF-8"?>\n' +
            '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
            '<plist version="1.0">\n<dict>\n' +
            '    <key>URL</key>\n' +
            '    <string>' + escapeXml(app.url) + '</string>\n' +
            '</dict>\n</plist>\n';
    }

    const icon = iconPath || (/^https?:\/\//i.test(app.icon || '') ? app.icon : '');
    return [
        '[Desktop Entry]',
        'Type=Application',
        'Version=1.5',
        'Name=' + app.name,
        'Comment=' + (app.description || app.name),
        'Exec=xdg-open "' + app.url + '"',
        icon ? 'Icon=' + icon : null,
        'Terminal=false',
        'Categories=Network;Utility;',
        'StartupNotify=true',
        'X-SwipeStore-App=' + app.id
    ].filter(Boolean).join('\n') + '\n';
}

function readStore(storePath) {
    try {
        const data = JSON.parse(fs.readFileSync(storePath, 'utf8'));
        return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    } catch (err) {
        return {};
    }
}

function writeStore(storePath, store) {
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    fs.writeFileSync(storePath, JSON.stringify(store, null, 2));
}

function listInstalled(storePath) {
    return readStore(storePath);
}

// Writes the launcher files for one app and returns where they went, so both a
// first install and an in-place update go through the same code.
async function writeLaunchers(app, context, previous) {
    const iconDir = path.join(context.userData, 'icons');
    fs.mkdirSync(iconDir, { recursive: true });

    let iconPath = null;
    if (/^https?:\/\//i.test(app.icon || '')) {
        const destination = path.join(iconDir, slugify(app.id) + iconExtension(app.icon));
        if (await download(app.icon, destination)) iconPath = destination;
    }

    const files = launcherTargets(app, context);
    const content = launcherContent(app, context, iconPath);
    for (const file of files) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content, 'utf8');
    }

    if (previous && previous.iconPath && previous.iconPath !== iconPath && fs.existsSync(previous.iconPath)) {
        fs.rmSync(previous.iconPath, { force: true });
    }

    return { files: files, iconPath: iconPath };
}

async function install(app, context, storePath) {
    const store = readStore(storePath);
    const previous = store[app.id];
    const written = await writeLaunchers(app, context, previous);
    const now = new Date().toISOString();

    store[app.id] = {
        id: app.id,
        name: app.name,
        description: app.description || '',
        url: app.url,
        version: typeof app.version === 'string' ? app.version : '',
        icon: app.icon || '',
        iconPath: written.iconPath,
        files: written.files,
        installedAt: (previous && previous.installedAt) || now,
        updatedAt: now
    };
    writeStore(storePath, store);

    return { ok: true, files: written.files, iconPath: written.iconPath, updated: !!previous };
}

// Installed apps follow the catalog: when an app's name, url, version, copy or
// icon changes, its launcher is rewritten in place, so updating an app never
// asks anyone to install it again.
async function refresh(app, context, storePath) {
    const store = readStore(storePath);
    const record = store[app.id];
    if (!record) return { ok: false, error: 'Not installed' };

    const same = record.url === app.url
        && record.name === app.name
        && (record.description || '') === (app.description || '')
        && (record.version || '') === (app.version || '')
        && (record.icon || '') === (app.icon || '');
    if (same) return { ok: true, changed: false };

    const result = await install(app, context, storePath);
    return Object.assign({}, result, { ok: true, changed: true });
}

function uninstall(appId, storePath) {
    const store = readStore(storePath);
    const record = store[appId];
    if (!record) return { ok: true, removed: [] };

    const removed = [];
    for (const file of record.files || []) {
        if (fs.existsSync(file)) {
            fs.rmSync(file, { force: true });
            removed.push(file);
        }
    }
    if (record.iconPath && fs.existsSync(record.iconPath)) {
        fs.rmSync(record.iconPath, { force: true });
    }

    delete store[appId];
    writeStore(storePath, store);

    return { ok: true, removed: removed };
}

module.exports = {
    install: install,
    refresh: refresh,
    uninstall: uninstall,
    listInstalled: listInstalled,
    launcherTargets: launcherTargets
};
