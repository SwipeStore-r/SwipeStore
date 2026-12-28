'use strict';

// Private data store for SwipeStore accounts and download counts. The files
// live in the same GitHub repo but are encrypted, so emails and password hashes
// are not readable in the public repo and the files are blocked from the site.
//
// Account data is saved on main (one commit per sign-up). Download counts are
// saved on a separate branch, swipestore-stats, so main gets no commit on every
// download. The encryption key comes from AUTH_SECRET or GITHUB_TOKEN, which
// only the Vercel functions know.

const crypto = require('crypto');
const { REPO, BRANCH, parseJson } = require('./github');

const STATS_FILE = 'private-data/stats.dat';
const STATS_BRANCH = 'swipestore-stats';
const API_BASE = 'https://api.github.com/repos/' + REPO;

function token() {
    return process.env.GITHUB_TOKEN || '';
}

function ready() {
    return !!token();
}

function secret() {
    return process.env.AUTH_SECRET || process.env.GITHUB_TOKEN || '';
}

function key() {
    if (!secret()) throw new Error('The data encryption key is not set');
    return crypto.createHash('sha256').update('swipestore-data-v1:' + secret()).digest();
}

function encrypt(text) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
    const body = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return 'enc:v1:' + iv.toString('base64') + ':' + tag.toString('base64') + ':' + body.toString('base64') + '\n';
}

function decrypt(text) {
    const raw = String(text || '').trim();
    if (!raw || raw.indexOf('enc:v1:') !== 0) return raw;
    const parts = raw.split(':');
    if (parts.length !== 5) throw new Error('The stored data is not valid');
    try {
        const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(parts[2], 'base64'));
        decipher.setAuthTag(Buffer.from(parts[3], 'base64'));
        return Buffer.concat([decipher.update(Buffer.from(parts[4], 'base64')), decipher.final()]).toString('utf8');
    } catch (err) {
        throw new Error('The stored data could not be read. AUTH_SECRET or GITHUB_TOKEN changed.');
    }
}

function branchFor(file) {
    return file === STATS_FILE ? STATS_BRANCH : BRANCH;
}

function contentsUrl(file, ref) {
    return API_BASE + '/contents/' + file + (ref ? '?ref=' + encodeURIComponent(ref) : '');
}

function headers() {
    const list = {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'SwipeStore-Site',
        'X-GitHub-Api-Version': '2022-11-28'
    };
    if (token()) list.Authorization = 'Bearer ' + token();
    return list;
}

async function readFile(file) {
    const branch = branchFor(file);
    const response = await fetch(contentsUrl(file, branch), { headers: headers() });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error('GitHub answered ' + response.status + ' while reading ' + file);

    const data = await response.json();
    return {
        sha: data.sha,
        text: decrypt(Buffer.from(data.content || '', 'base64').toString('utf8'))
    };
}

async function saveFile(file, text, message, sha, branch) {
    if (!token()) throw Object.assign(new Error('The data store is not set up'), { status: 503 });

    const body = {
        message: message,
        content: Buffer.from(encrypt(text), 'utf8').toString('base64'),
        branch: branch || branchFor(file)
    };
    if (sha) body.sha = sha;

    return fetch(contentsUrl(file), {
        method: 'PUT',
        headers: Object.assign(headers(), { 'Content-Type': 'application/json' }),
        body: JSON.stringify(body)
    });
}

// The download-count branch does not exist until the first count is saved.
// It starts at the same commit as main.
async function ensureBranch(branch) {
    if (!branch || branch === BRANCH) return;

    const check = await fetch(API_BASE + '/git/ref/heads/' + encodeURIComponent(branch), { headers: headers() });
    if (check.ok) return;
    if (check.status !== 404) throw new Error('GitHub answered ' + check.status + ' while checking the stats branch');

    const main = await fetch(API_BASE + '/git/ref/heads/' + encodeURIComponent(BRANCH), { headers: headers() });
    if (!main.ok) throw new Error('GitHub answered ' + main.status + ' while reading the main branch');
    const mainData = await main.json();
    const sha = mainData && mainData.object && mainData.object.sha;
    if (!sha) throw new Error('The main branch has no latest commit');

    const created = await fetch(API_BASE + '/git/refs', {
        method: 'POST',
        headers: Object.assign(headers(), { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ ref: 'refs/heads/' + branch, sha: sha })
    });
    // 422 means another request made the branch at the same moment.
    if (!created.ok && created.status !== 422) {
        throw new Error('GitHub answered ' + created.status + ' while making the stats branch');
    }
}

// Read, change and write with a few retries.
async function updateFile(file, message, change) {
    const branch = branchFor(file);
    for (let attempt = 0; attempt < 5; attempt++) {
        let current = null;
        try {
            current = await readFile(file);
        } catch (err) {
            if (/could not be read/.test(err.message || '')) throw err;
            current = null;
        }
        const next = change(current ? current.text : null);
        if (next === null || next === undefined) return;

        await ensureBranch(branch);
        const response = await saveFile(file, next, message, current && current.sha, branch);
        if (response.ok) return;
        if (response.status === 401 || response.status === 403) {
            throw Object.assign(new Error('The GitHub token cannot save data to ' + REPO + '. Give it contents write access.'), { status: 503 });
        }
        if (response.status !== 409 && response.status !== 422) {
            throw new Error('GitHub answered ' + response.status + ' while saving ' + file);
        }
    }
    throw new Error('The file ' + file + ' changed too often; try again');
}

module.exports = {
    STATS_FILE: STATS_FILE,
    STATS_BRANCH: STATS_BRANCH,
    ready: ready,
    encrypt: encrypt,
    decrypt: decrypt,
    readFile: readFile,
    saveFile: saveFile,
    updateFile: updateFile,
    parseJson: parseJson
};
