'use strict';

// Small read/write helper for the SwipeStore repository files. The site's Vercel
// functions use the GITHUB_TOKEN environment variable, so the browser never
// sees a token. Reads work without a token on the public repository; writes
// need one.

const REPO = process.env.GITHUB_REPO || 'SwipeStore-r/SwipeStore';
const BRANCH = process.env.GITHUB_BRANCH || 'main';
const CONTENTS_API = 'https://api.github.com/repos/' + REPO + '/contents/';

function token() {
    return process.env.GITHUB_TOKEN || '';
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
    const response = await fetch(CONTENTS_API + file + '?ref=' + encodeURIComponent(BRANCH), { headers: headers() });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error('GitHub answered ' + response.status + ' while reading ' + file);

    const data = await response.json();
    return {
        sha: data.sha,
        text: Buffer.from(data.content || '', 'base64').toString('utf8')
    };
}

async function saveFile(file, text, message, sha) {
    if (!token()) throw Object.assign(new Error('GITHUB_TOKEN is not set'), { status: 503 });

    const body = {
        message: message,
        content: Buffer.from(String(text), 'utf8').toString('base64'),
        branch: BRANCH
    };
    if (sha) body.sha = sha;

    return fetch(CONTENTS_API + file, {
        method: 'PUT',
        headers: Object.assign(headers(), { 'Content-Type': 'application/json' }),
        body: JSON.stringify(body)
    });
}

async function deleteFile(file, message, sha) {
    if (!token()) throw Object.assign(new Error('GITHUB_TOKEN is not set'), { status: 503 });

    const response = await fetch(CONTENTS_API + file, {
        method: 'DELETE',
        headers: Object.assign(headers(), { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ message: message, sha: sha, branch: BRANCH })
    });
    if (!response.ok && response.status !== 404) {
        throw new Error('GitHub answered ' + response.status + ' while deleting ' + file);
    }
    return response;
}

// Read, change and write with a few retries. Two requests that arrive at the
// same moment can read the same version; GitHub rejects the older write with a
// conflict, and the change runs again on the newer file.
async function updateFile(file, message, change) {
    for (let attempt = 0; attempt < 5; attempt++) {
        const current = await readFile(file);
        const next = change(current ? current.text : null);
        if (next === null || next === undefined) return;

        const response = await saveFile(file, next, message, current && current.sha);
        if (response.ok) return;
        if (response.status !== 409 && response.status !== 422) {
            throw new Error('GitHub answered ' + response.status + ' while saving ' + file);
        }
    }
    throw new Error('The file ' + file + ' changed too often; try again');
}

function parseJson(text, fallback) {
    try {
        const value = JSON.parse(text);
        return value === null || value === undefined ? fallback : value;
    } catch (err) {
        return fallback;
    }
}

module.exports = {
    readFile: readFile,
    saveFile: saveFile,
    deleteFile: deleteFile,
    updateFile: updateFile,
    parseJson: parseJson,
    REPO: REPO,
    BRANCH: BRANCH
};
