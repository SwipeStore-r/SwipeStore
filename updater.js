'use strict';

// Lightweight updater: compares the running app version with the newest GitHub
// release of swipestore, hands back the installer for this computer (.deb on
// Linux, the NSIS setup .exe on Windows) and then applies that installer over
// the existing installation in place, so users never have to reinstall
// SwipeStore by hand.

const fs = require('fs');
const childProcess = require('child_process');
const { download: transfer } = require('./download');

const REPO = 'SwipeStore-r/SwipeStore';
const RELEASE_API = 'https://api.github.com/repos/' + REPO + '/releases/latest';
const RELEASES_PAGE = 'https://github.com/' + REPO + '/releases';

function parseVersion(value) {
    const match = /(\d+)\.(\d+)\.(\d+)/.exec(String(value || ''));
    if (!match) return null;
    return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function isNewer(candidate, current) {
    const next = parseVersion(candidate);
    const running = parseVersion(current);
    if (!next || !running) return false;
    for (let index = 0; index < 3; index += 1) {
        if (next[index] !== running[index]) return next[index] > running[index];
    }
    return false;
}

// Installers are picked for this computer's platform: the desktop .deb on
// Linux, the NSIS setup .exe on Windows. Installers stamped with this release's
// version win over a leftover file from an older build, and the Linux package
// built for this computer's architecture wins over the other one.
function pickAsset(assets, version, platform, arch) {
    const target = platform || process.platform;
    const targetArch = arch || process.arch;
    const list = Array.isArray(assets)
        ? assets
            .filter((asset) => asset && /^https:\/\/github\.com\//i.test(asset.browser_download_url || ''))
        : [];

    const stamp = String(version || '').replace(/^v/i, '');
    const preferStamped = (candidates) => {
        const stamped = stamp ? candidates.filter((asset) => (asset.name || '').indexOf(stamp) !== -1) : [];
        return stamped.length ? stamped : candidates;
    };

    if (target === 'win32') {
        const setups = preferStamped(list.filter((asset) => /\.exe$/i.test(asset.name || '')));
        // electron-builder names the setup SwipeStore-Setup-<version>.exe, so a
        // setup of any other name is only used when it is the only one there.
        const asset = setups.find((entry) => /^swipestore[-_.]setup[-_.]/i.test(entry.name || '')) ||
            setups.find((entry) => /setup/i.test(entry.name || '')) ||
            setups[0];
        return asset ? { name: asset.name, url: asset.browser_download_url, size: asset.size || 0 } : null;
    }

    const pool = preferStamped(list.filter((asset) => /\.deb$/i.test(asset.name || '')));

    // The Chromebook build ships in the same release and its .deb name also
    // carries amd64/arm64, so the desktop package (swipestore_<version>_<arch>
    // .deb) has to win whenever the release has one.
    const desktop = pool.filter((asset) => /^swipestore[_-]/i.test(asset.name || ''));
    const candidates = desktop.length ? desktop : pool;

    const tokens = targetArch === 'arm64' ? ['arm64', 'aarch64'] : ['amd64', 'x64', 'x86_64', 'intel'];
    const forArch = candidates.filter((asset) => tokens.some((token) => (asset.name || '').toLowerCase().indexOf(token) !== -1));
    // A desktop build for another architecture is not an installer for this
    // computer: point at the releases page instead of installing the wrong one.
    const asset = forArch[0] || (desktop.length ? null : candidates[0]);

    return asset ? { name: asset.name, url: asset.browser_download_url, size: asset.size || 0 } : null;
}

async function checkForUpdate(options) {
    const settings = options || {};
    const currentVersion = settings.currentVersion || '0.0.0';
    const arch = settings.arch || process.arch;
    const fetchImpl = settings.fetchImpl || fetch;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), settings.timeoutMs || 8000);

    try {
        const response = await fetchImpl(RELEASE_API, {
            headers: {
                Accept: 'application/vnd.github+json',
                'User-Agent': 'SwipeStore-Updater'
            },
            signal: controller.signal
        });

        if (!response.ok) {
            return { ok: false, error: 'GitHub responded with HTTP ' + response.status, pageUrl: RELEASES_PAGE };
        }

        const release = await response.json();
        const version = String(release.tag_name || release.name || '').replace(/^v/i, '');
        if (!parseVersion(version)) {
            return { ok: false, error: 'The newest release has no version tag', pageUrl: RELEASES_PAGE };
        }

        // The release description written when drafting the release becomes the
        // release log the installed app shows. Line endings are made uniform so
        // the text reads the same on every platform.
        const notes = typeof release.body === 'string'
            ? release.body.replace(/\r\n?/g, '\n').trim().slice(0, 20000)
            : '';

        return {
            ok: true,
            version: version,
            name: typeof release.name === 'string' ? release.name.trim() : '',
            notes: notes,
            currentVersion: currentVersion,
            available: isNewer(version, currentVersion),
            asset: pickAsset(release.assets, version, arch),
            pageUrl: release.html_url || RELEASES_PAGE
        };
    } catch (err) {
        return {
            ok: false,
            error: err && err.name === 'AbortError' ? 'The update check timed out' : (err && err.message) || 'The update check failed',
            pageUrl: RELEASES_PAGE
        };
    } finally {
        clearTimeout(timer);
    }
}

function download(url, destination, options) {
    const settings = options || {};
    return transfer(url, destination, {
        mkdir: true,
        timeoutMs: 120000,
        signal: settings.signal,
        onProgress: settings.onProgress
    });
}

// Starts the downloaded installer over the existing installation in place:
//  - Windows: the NSIS setup replaces this copy silently and starts it again.
//  - Linux:   pkexec + dpkg when polkit is installed, otherwise the system's
//             package installer.
function install(assetPath, options) {
    const settings = options || {};
    const platform = settings.platform || process.platform;
    const spawnImpl = settings.spawnImpl || childProcess.spawn;
    const file = String(assetPath || '');

    if (!file || !fs.existsSync(file)) {
        return { ok: false, error: 'The downloaded installer is missing' };
    }

    // A Flatpak is read-only and updates come from Flathub, so a downloaded
    // .deb or .exe can never be applied inside it.
    if (settings.flatpak || process.env.FLATPAK_ID) {
        return { ok: false, error: 'SwipeStore updates through Flathub. Update it from your software store.' };
    }

    const launch = (command, args) => {
        try {
            const child = spawnImpl(command, args, { detached: true, stdio: 'ignore' });
            if (!child || !child.pid) return false;
            if (typeof child.unref === 'function') child.unref();
            return true;
        } catch (err) {
            return false;
        }
    };

    if (/\.exe$/i.test(file)) {
        if (platform !== 'win32') return { ok: false, error: 'That installer is for Windows' };
        // The same arguments electron-updater uses: /S installs with no wizard,
        // --updated says this is an upgrade of an existing copy, and --force-run
        // starts SwipeStore again when the setup is done. SwipeStore quits right
        // after this, so the setup is free to replace its files.
        if (!launch(file, ['/S', '--updated', '--force-run'])) {
            return { ok: false, error: 'The Windows installer could not be started' };
        }
        return { ok: true, mode: 'installer', note: 'SwipeStore restarts itself when the update is installed.' };
    }

    if (!/\.deb$/i.test(file)) {
        return { ok: false, error: 'SwipeStore only ships .deb and .exe installers' };
    }

    if (fs.existsSync('/usr/bin/pkexec') && launch('pkexec', ['dpkg', '--install', file])) {
        return { ok: true, mode: 'silent', note: 'SwipeStore quits and updates itself in place.' };
    }

    if (!launch('xdg-open', [file])) {
        return { ok: false, error: 'The package installer could not be opened' };
    }
    return { ok: true, mode: 'open', note: 'Finish the installer to update SwipeStore in place.' };
}

module.exports = {
    REPO: REPO,
    RELEASES_PAGE: RELEASES_PAGE,
    parseVersion: parseVersion,
    isNewer: isNewer,
    pickAsset: pickAsset,
    checkForUpdate: checkForUpdate,
    download: download,
    install: install
};
