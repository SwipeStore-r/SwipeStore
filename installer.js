'use strict';

// Creates and removes real launchers for SwipeStore apps:
//  - Linux:   ~/.local/share/applications/swipestore-<id>.desktop
//  - Windows: Desktop and Start Menu shortcuts (.url)
//  - macOS:   ~/Applications/<name>.webloc
// A launcher starts SwipeStore itself with --app-id, so an installed app opens
// in its own SwipeStore window with no browser and no address bar. Installed
// apps are tracked in userData/installed.json with the catalog details they
// were installed from, so they can be updated in place and removed again.

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { download } = require('./download');

const APP_PROTOCOL = 'swipestore';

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

// Desktop Entry values are double-quoted and only \ and " are escaped inside
// the quotes; anything else would break the Exec line.
function quoteExecArg(value) {
    return '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

// The command a launcher runs: SwipeStore itself, told which app to show. In a
// development checkout the electron binary needs the app directory first. A
// Flatpak launcher lives on the host, where /app does not exist, so it asks
// Flatpak to start this same app with the app id instead.
function appCommand(app, context) {
    if (context.flatpakId) {
        return ['flatpak', 'run', quoteExecArg(context.flatpakId), quoteExecArg('--app-id=' + app.id)].join(' ');
    }

    if (!context.execPath) return null;
    const parts = [quoteExecArg(context.execPath)];
    if (!context.isPackaged && context.appPath) parts.push(quoteExecArg(context.appPath));
    parts.push(quoteExecArg('--app-id=' + app.id));
    return parts.join(' ');
}

// Windows and macOS launchers cannot carry arguments, so they use SwipeStore's
// URL scheme when it is registered and fall back to the web address when it is
// not, rather than creating a launcher that does nothing.
function launcherUrl(app, context) {
    if (context.protocolRegistered) return APP_PROTOCOL + '://app/' + encodeURIComponent(app.id);
    return app.url;
}

function launcherContent(app, context, iconPath) {
    if (context.platform === 'win32') {
        const lines = ['[InternetShortcut]', 'URL=' + launcherUrl(app, context)];
        if (iconPath) lines.push('IconFile=' + iconPath, 'IconIndex=0');
        return lines.join('\r\n') + '\r\n';
    }

    if (context.platform === 'darwin') {
        return '<?xml version="1.0" encoding="UTF-8"?>\n' +
            '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
            '<plist version="1.0">\n<dict>\n' +
            '    <key>URL</key>\n' +
            '    <string>' + escapeXml(launcherUrl(app, context)) + '</string>\n' +
            '</dict>\n</plist>\n';
    }

    const icon = iconPath || (/^https?:\/\//i.test(app.icon || '') ? app.icon : '');
    return [
        '[Desktop Entry]',
        'Type=Application',
        'Version=1.5',
        'Name=' + app.name,
        'Comment=' + (app.description || app.name),
        'Exec=' + (appCommand(app, context) || 'xdg-open ' + quoteExecArg(app.url)),
        icon ? 'Icon=' + icon : null,
        'Terminal=false',
        'Categories=Network;Utility;',
        'StartupNotify=true',
        'StartupWMClass=SwipeStore',
        'X-SwipeStore-App=' + app.id
    ].filter(Boolean).join('\n') + '\n';
}

// Desktop environments cache the applications folder, so a new or deleted
// launcher does not appear or disappear until this runs. Best effort on Linux:
// a missing helper only means the menu catches up on its own.
function refreshDesktopDatabase(context) {
    if (!context || context.platform !== 'linux') return;
    const dir = path.join(context.home, '.local', 'share', 'applications');
    try {
        execFile('update-desktop-database', [dir], { timeout: 5000 }, () => {});
    } catch (err) {
        // No helper installed; nothing to do.
    }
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

// Downloads an app's own icon into userData/icons and returns it, or null when
// the app has no web icon or it cannot be fetched. The Store UI uses the same
// file for an app that is not installed, so its window carries the app's icon.
async function cacheIcon(app, context) {
    if (!/^https?:\/\//i.test(app.icon || '')) return null;

    const iconDir = path.join(context.userData, 'icons');
    fs.mkdirSync(iconDir, { recursive: true });
    const destination = path.join(iconDir, slugify(app.id) + iconExtension(app.icon));
    return (await download(app.icon, destination)) ? destination : null;
}

// Writes the launcher files for one app and returns where they went, so both a
// first install and an in-place update go through the same code.
async function writeLaunchers(app, context, previous) {
    const iconPath = await cacheIcon(app, context);

    const files = launcherTargets(app, context);
    const content = launcherContent(app, context, iconPath);
    for (const file of files) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content, 'utf8');
    }
    // A renamed Windows or macOS app gets a new launcher path, so remove the
    // old launcher files instead of leaving both the old and new shortcuts.
    for (const file of (previous && previous.files) || []) {
        if (files.indexOf(file) === -1 && fs.existsSync(file)) fs.rmSync(file, { force: true });
    }
    refreshDesktopDatabase(context);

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

// A launcher written by an older SwipeStore (one that opened the site) or with
// a stale icon no longer matches what this copy writes, so it is rewritten.
function launcherIsCurrent(app, context, record) {
    const files = record.files || [];
    if (!files.length) return false;

    try {
        const expected = launcherContent(app, context, record.iconPath);
        return files.every((file) => fs.existsSync(file) && fs.readFileSync(file, 'utf8') === expected);
    } catch (err) {
        return false;
    }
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
    if (same && launcherIsCurrent(app, context, record)) return { ok: true, changed: false };

    const result = await install(app, context, storePath);
    return Object.assign({}, result, { ok: true, changed: true });
}

// Delete removes every launcher the app could have: the recorded files plus the
// paths its current name and id resolve to, so a renamed app never leaves a
// shortcut behind in the desktop or the Start Menu.
function uninstall(appId, storePath, context) {
    const store = readStore(storePath);
    const record = store[appId];
    if (!record) return { ok: true, removed: [] };

    const files = new Set(record.files || []);
    if (context) {
        launcherTargets({ id: record.id || appId, name: record.name || appId }, context).forEach((file) => files.add(file));
    }

    const removed = [];
    for (const file of files) {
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
    refreshDesktopDatabase(context);

    return { ok: true, removed: removed };
}

module.exports = {
    APP_PROTOCOL: APP_PROTOCOL,
    cacheIcon: cacheIcon,
    install: install,
    refresh: refresh,
    uninstall: uninstall,
    listInstalled: listInstalled,
    launcherTargets: launcherTargets,
    launcherContent: launcherContent
};
