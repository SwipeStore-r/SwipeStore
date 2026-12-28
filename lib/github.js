'use strict';

// Small read/write helper for the SwipeStore repository files. The site's Vercel
// functions use the GITHUB_TOKEN environment variable, so the browser never
// sees a token. Reads work without a token on the public repository; writes
// need one.

const REPO = process.env.GITHUB_REPO || 'SwipeStore-r/SwipeStore';
const BRANCH = process.env.GITHUB_BRANCH || 'main';
const API_BASE = 'https://api.github.com/repos/' + REPO;
const CONTENTS_API = API_BASE + '/contents/';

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

async function gitRequest(method, path, body) {
    const response = await fetch(API_BASE + path, {
        method: method,
        headers: Object.assign(headers(), { 'Content-Type': 'application/json' }),
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    let data = null;
    try {
        data = await response.json();
    } catch (err) {
        data = null;
    }
    return { response: response, data: data };
}

// Saves many files (and deletes) in one commit through the GitHub Git Data API.
// A file list is built on top of the current main tree, so existing files stay.
// If main moves while the commit is built, the tree and commit are made again.
async function commitChanges(changes) {
    const adds = Array.isArray(changes && changes.adds) ? changes.adds : [];
    const deletes = Array.isArray(changes && changes.deletes) ? changes.deletes : [];
    if (!adds.length && !deletes.length) return '';
    if (!token()) throw Object.assign(new Error('GITHUB_TOKEN is not set'), { status: 503 });

    const entries = [];
    for (const add of adds) {
        const blob = await gitRequest('POST', '/git/blobs', {
            content: String(add.contentBase64 || ''),
            encoding: 'base64'
        });
        if (!blob.response.ok || !blob.data || !blob.data.sha) {
            throw new Error('GitHub answered ' + blob.response.status + ' while saving ' + add.path);
        }
        entries.push({ path: add.path, mode: '100644', type: 'blob', sha: blob.data.sha });
    }
    for (const path of deletes) {
        entries.push({ path: path, mode: '100644', type: 'blob', sha: null });
    }

    for (let attempt = 0; attempt < 3; attempt++) {
        const ref = await gitRequest('GET', '/git/ref/heads/' + encodeURIComponent(BRANCH));
        if (!ref.response.ok || !ref.data || !ref.data.object || !ref.data.object.sha) {
            throw new Error('GitHub answered ' + ref.response.status + ' while reading the main branch');
        }
        const baseCommit = await gitRequest('GET', '/git/commits/' + encodeURIComponent(ref.data.object.sha));
        if (!baseCommit.response.ok || !baseCommit.data || !baseCommit.data.tree || !baseCommit.data.tree.sha) {
            throw new Error('GitHub answered ' + baseCommit.response.status + ' while reading the latest commit');
        }

        const tree = await gitRequest('POST', '/git/trees', {
            base_tree: baseCommit.data.tree.sha,
            tree: entries
        });
        if (!tree.response.ok || !tree.data || !tree.data.sha) {
            throw new Error('GitHub answered ' + tree.response.status + ' while building the file list');
        }

        const commit = await gitRequest('POST', '/git/commits', {
            message: (changes && changes.message) || 'Update files',
            tree: tree.data.sha,
            parents: [ref.data.object.sha]
        });
        if (!commit.response.ok || !commit.data || !commit.data.sha) {
            throw new Error('GitHub answered ' + commit.response.status + ' while saving the files');
        }

        const update = await gitRequest('PATCH', '/git/refs/heads/' + encodeURIComponent(BRANCH), {
            sha: commit.data.sha,
            force: false
        });
        if (update.response.ok) return commit.data.sha;
        if (update.response.status !== 409 && update.response.status !== 422) {
            throw new Error('GitHub answered ' + update.response.status + ' while updating main');
        }
    }
    throw new Error('The repository changed too often; try again');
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
    commitChanges: commitChanges,
    updateFile: updateFile,
    parseJson: parseJson,
    REPO: REPO,
    BRANCH: BRANCH
};
