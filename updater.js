'use strict';

// Lightweight updater: compares the running app version with the newest GitHub
// release of swipestore and hands back the installer asset for this platform.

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

function pickAsset(assets, platform) {
    const list = Array.isArray(assets)
        ? assets.filter((asset) => asset && /^https:\/\/github\.com\//i.test(asset.browser_download_url || ''))
        : [];
    const find = (pattern) => list.find((asset) => pattern.test(asset.name || '')) || null;

    let asset = null;
    if (platform === 'win32') {
        asset = find(/\.exe$/i) || find(/\.msi$/i);
    } else if (platform === 'darwin') {
        asset = find(/\.dmg$/i) || find(/\.zip$/i);
    } else {
        asset = find(/\.deb$/i) || find(/\.AppImage$/i);
    }

    return asset ? { name: asset.name, url: asset.browser_download_url, size: asset.size || 0 } : null;
}

async function checkForUpdate(options) {
    const settings = options || {};
    const currentVersion = settings.currentVersion || '0.0.0';
    const platform = settings.platform || process.platform;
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
            asset: pickAsset(release.assets, platform),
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

function download(url, destination) {
    return transfer(url, destination, { mkdir: true, timeoutMs: 120000 });
}

module.exports = {
    REPO: REPO,
    RELEASES_PAGE: RELEASES_PAGE,
    parseVersion: parseVersion,
    isNewer: isNewer,
    pickAsset: pickAsset,
    checkForUpdate: checkForUpdate,
    download: download
};
