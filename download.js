'use strict';

// Shared HTTPS download helper for installer.js (app icons) and updater.js
// (release installers). Follows redirects, enforces a timeout and removes
// partial files when a download fails. Callers can pass onProgress to follow
// the bytes of a large installer.

const fs = require('fs');
const path = require('path');
const https = require('https');

const MAX_REDIRECTS = 5;

function download(url, destination, options) {
    const settings = options || {};
    const timeoutMs = settings.timeoutMs || 15000;
    const makeDirectory = !!settings.mkdir;
    const onProgress = typeof settings.onProgress === 'function' ? settings.onProgress : null;
    const signal = settings.signal || null;

    function attempt(target, hops) {
        return new Promise((resolve) => {
            if (!/^https?:\/\//i.test(String(target || ''))) return resolve(false);
            if (signal && signal.aborted) return resolve(false);

            let settled = false;
            const finish = (value) => {
                if (settled) return;
                settled = true;
                resolve(value);
            };

            const request = https.get(target, (response) => {
                const location = response.headers.location;
                if (response.statusCode >= 300 && response.statusCode < 400 && location && hops < MAX_REDIRECTS) {
                    response.resume();
                    return resolve(attempt(new URL(location, target).toString(), hops + 1));
                }
                if (response.statusCode !== 200) {
                    response.resume();
                    fs.rmSync(destination, { force: true });
                    return finish(false);
                }
                if (makeDirectory) fs.mkdirSync(path.dirname(destination), { recursive: true });
                const total = Number(response.headers['content-length']) || 0;
                const file = fs.createWriteStream(destination);
                if (onProgress) {
                    let received = 0;
                    response.on('data', (chunk) => {
                        received += chunk.length;
                        onProgress(received, total);
                    });
                }
                response.pipe(file);
                file.on('finish', () => file.close(() => finish(true)));
                file.on('error', () => {
                    fs.rmSync(destination, { force: true });
                    finish(false);
                });
            });

            // A caller that gives up (a stalled installer, a replaced update)
            // aborts the request and wipes the partial file, so no half
            // download is ever treated as an installer.
            if (signal) {
                signal.addEventListener('abort', () => {
                    request.destroy();
                    fs.rmSync(destination, { force: true });
                    finish(false);
                }, { once: true });
            }

            request.on('error', () => {
                fs.rmSync(destination, { force: true });
                finish(false);
            });
            request.setTimeout(timeoutMs, () => {
                request.destroy();
                fs.rmSync(destination, { force: true });
                finish(false);
            });
        });
    }

    return attempt(url, 0);
}

module.exports = {
    download: download
};
