'use strict';

// Private data store for SwipeStore accounts and download counts. The files
// live in a separate private GitHub repository (DATA_REPO), never in the public
// the website repo, so emails and password hashes are not served by the site
// and not readable by anyone on GitHub. Commits that count downloads also go
// to this private repo, so the public main branch gets no commit per download.

const crypto = require('./github').parseJson;

const DEFAULT_REPO = 'SwipeStore-r/SwipeStore-data';
const DEFAULT_BRANCH = 'main';

function token() {
    return process.env.GITHUB_DATA_TOKEN || process.env.GITHUB_TOKEN || '';
}

function config() {
    return {
        repo: process.env.DATA_REPO || DEFAULT_REPO,
        branch: process.env.DATA_BRANCH || DEFAULT_BRANCH,
        token: token()
    };
}

function ready() {
    return !!token();
}

function contentsUrl(repo, file, ref) {
    return 'https://api.github.com/repos/' + repo + '/contents/' + file + (ref ? '?ref=' + encodeURIComponent(ref) : '');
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
    const { repo, branch } = config();
    const response = await fetch(contentsUrl(repo, file, branch), { headers: headers() });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error('GitHub answered ' + response.status + ' while reading ' + file);

    const data = await response.json();
    return {
        sha: data.sha,
        text: Buffer.from(data.content || '', 'base64').toString('utf8')
    };
}

async function saveFile(file, text, message, sha) {
    if (!token()) throw Object.assign(new Error('The private data store is not set up'), { status: 503 });
    const { repo, branch } = config();

    const body = {
        message: message,
        content: Buffer.from(String(text), 'utf8').toString('base64'),
        branch: branch
    };
    if (sha) body.sha = sha;

    return fetch(contentsUrl(repo, file), {
        method: 'PUT',
        headers: Object.assign(headers(), { 'Content-Type': 'application/json' }),
        body: JSON.stringify(body)
    });
}

// Read, change and write with a few retries, like the public catalog helper.
async function updateFile(file, message, change) {
    for (let attempt = 0; attempt < 5; attempt++) {
        let current = null;
        try {
            current = await readFile(file);
        } catch (err) {
            // A missing private repo answers 404 like a missing file. A write
            // will then explain what is wrong with a clear message.
            current = null;
        }
        const next = change(current ? current.text : null);
        if (next === null || next === undefined) return;

        const response = await saveFile(file, next, message, current && current.sha);
        if (response.ok) return;
        if (response.status === 404) {
            throw Object.assign(new Error('The private data repo ' + config().repo +
                ' was not found. Create it as a private repo, or set DATA_REPO to your private repo.'), { status: 503 });
        }
        if (response.status === 401 || response.status === 403) {
            throw Object.assign(new Error('The GitHub token cannot write to the private data repo ' +
                config().repo + '. Give the token access to it, or set GITHUB_DATA_TOKEN.'), { status: 503 });
        }
        if (response.status !== 409 && response.status !== 422) {
            throw new Error('GitHub answered ' + response.status + ' while saving ' + file);
        }
    }
    throw new Error('The file ' + file + ' changed too often; try again');
}

module.exports = {
    DEFAULT_REPO: DEFAULT_REPO,
    config: config,
    ready: ready,
    readFile: readFile,
    saveFile: saveFile,
    updateFile: updateFile,
    parseJson: crypto
};
