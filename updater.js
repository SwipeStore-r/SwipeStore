'use strict';

// Lightweight updater: compares the running app version with the newest GitHub
// release of swipestore, hands back the installer asset for this platform and
// then applies that installer over the existing installation in place, so users
// never have to reinstall SwipeStore by hand.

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

function pickAsset(assets, platform, version, arch) {
    const list = Array.isArray(assets)
        ? assets
            .filter((asset) => asset && /^https:\/\/github\.com\//i.test(asset.browser_download_url || ''))
            .filter((asset) => !/\.(blockmap|yml|yaml|json)$/i.test(asset.name || ''))
        : [];

    // Prefer installers stamped with this release's version, so a leftover
    // asset from an older build is never handed out.
    const stamp = String(version || '').replace(/^v/i, '');
    const stamped = stamp ? list.filter((asset) => (asset.name || '').indexOf(stamp) !== -1) : [];
    const pool = stamped.length ? stamped : list;

    // Releases also carry arm64 (Chromebook) packages, so prefer the package
    // built for this computer and only fall back when no name says which one it is.
    const tokens = (arch || process.arch) === 'arm64'
        ? ['arm64', 'aarch64']
        : ['amd64', 'x64', 'x86_64', 'intel'];
    const forArch = pool.filter((asset) => tokens.some((token) => (asset.name || '').toLowerCase().indexOf(token) !== -1));
    // Only Linux packages spell their architecture in the file name; Windows
    // and macOS installers do not, so they keep the whole pool.
    const matching = platform === 'linux' && forArch.length ? forArch : pool;

    const patterns = platform === 'win32'
        ? [/SwipeStore[\s.-].*Setup.*\.exe$/i, /\.exe$/i, /\.msi$/i]
        : platform === 'darwin'
            ? [/\.dmg$/i, /\.zip$/i]
            : [/\.deb$/i, /\.AppImage$/i];

    for (const pattern of patterns) {
        const asset = matching.find((entry) => pattern.test(entry.name || ''));
        if (asset) return { name: asset.name, url: asset.browser_download_url, size: asset.size || 0 };
    }

    return null;
}

async function checkForUpdate(options) {
    const settings = options || {};
    const currentVersion = settings.currentVersion || '0.0.0';
    const platform = settings.platform || process.platform;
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

        return {
            ok: true,
            version: version,
            currentVersion: currentVersion,
            available: isNewer(version, currentVersion),
            asset: pickAsset(release.assets, platform, version, arch),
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

// Starts the downloaded installer over the existing installation. Windows runs
// the NSIS setup silently, Linux uses pkexec + dpkg when polkit is installed,
// and anything else falls back to the system's package opener.
function install(assetPath, options) {
    const settings = options || {};
    const platform = settings.platform || process.platform;
    const spawnImpl = settings.spawnImpl || childProcess.spawn;
    const file = String(assetPath || '');

    if (!file || !fs.existsSync(file)) {
        return { ok: false, error: 'The downloaded installer is missing' };
    }

    const launch = (command, args) => {
        try {
            const child = spawnImpl(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
            if (!child || !child.pid) return false;
            if (typeof child.unref === 'function') child.unref();
            return true;
        } catch (err) {
            return false;
        }
    };

    if (platform === 'win32') {
        if (!launch(file, ['/S'])) {
            return { ok: false, error: 'The SwipeStore setup could not be started' };
        }
        return { ok: true, mode: 'silent', note: 'SwipeStore quits and updates itself in place.' };
    }

    if (platform === 'darwin') {
        if (!launch('open', [file])) {
            return { ok: false, error: 'The SwipeStore installer could not be opened' };
        }
        return { ok: true, mode: 'open', note: 'Finish the installer to update SwipeStore in place.' };
    }

    if (/\.deb$/i.test(file) && fs.existsSync('/usr/bin/pkexec')) {
        if (launch('pkexec', ['dpkg', '--install', file])) {
            return { ok: true, mode: 'silent', note: 'SwipeStore quits and updates itself in place.' };
        }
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
