'use strict';

// Takes a submission from the SwipeStore site and adds it to the catalog on
// main, so a submitted app shows up in Browse without anyone editing apps.json
// by hand. The GitHub token lives in this Vercel project's environment
// variables as GITHUB_TOKEN; the browser never sees it.

const auth = require('../lib/auth');
const { commitChanges } = require('../lib/github');

const REPO = process.env.GITHUB_REPO || 'SwipeStore-r/SwipeStore';
const BRANCH = process.env.GITHUB_BRANCH || 'main';
const TOKEN = process.env.GITHUB_TOKEN;
// SwipeDroid is the Android store. It has its own catalog files, so an app sent
// to SwipeDroid never shows up in the desktop catalog by accident. The badge
// list holds one entry per app, and the delete file lists the apps that stay,
// one id per line, so a new app needs a line there too.
const STORES = {
    swipe: { name: 'SwipeStore', catalog: 'apps.json', verification: 'verification.json', keep: 'delete', icon: 'icons/' },
    swipedroid: { name: 'SwipeDroid', catalog: 'swipedroid-apps.json', verification: 'swipedroid-verification.json', keep: 'swipedroid-delete', icon: 'icons/droid-' }
};
const MAX_ICON_BYTES = 768 * 1024;
const CONTENTS_API = 'https://api.github.com/repos/' + REPO + '/contents/';
const WEBSITE_TIMEOUT_MS = 9000;
const MAX_WEBSITE_BYTES = 512 * 1024;
const SITE_URL = String(process.env.SITE_URL || 'https://swiipestore.vercel.app').replace(/\/+$/, '');
const MAX_HOSTED_FILES = 160;
const MAX_HOSTED_TOTAL_BYTES = 8 * 1024 * 1024;
const HOSTED_EXTENSIONS = [
    'html', 'htm', 'css', 'js', 'jsx', 'mjs', 'ts', 'tsx', 'prisma', 'json', 'webmanifest',
    'svg', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'avif', 'woff', 'woff2', 'ttf',
    'otf', 'eot', 'mp3', 'wav', 'ogg', 'm4a', 'mp4', 'webm', 'wasm', 'txt', 'xml', 'csv', 'map'
];

// A SwipeDroid submission is one website link, so the function reads that page
// and builds the app from it: the name, the icon and the description.
function isPublicHost(host) {
    const name = String(host || '').toLowerCase();
    if (!name) return false;
    if (name === 'localhost' || /\.local$/.test(name) || /\.internal$/.test(name)) return false;
    if (name === '::1' || name === '[::1]') return false;

    const ip = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(name);
    if (!ip) return true;
    const parts = ip.slice(1, 5).map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return false;
    if (parts[0] === 169 && parts[1] === 254) return false;
    if (parts[0] === 192 && parts[1] === 168) return false;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return false;
    return true;
}

function decodeEntities(value) {
    return String(value || '')
        .replace(/&#(\d+);/g, (all, code) => String.fromCharCode(Number(code)))
        .replace(/&#x([0-9a-f]+);/gi, (all, code) => String.fromCharCode(parseInt(code, 16)))
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&nbsp;/gi, ' ')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&amp;/gi, '&');
}

function metaTags(html) {
    const found = {};
    const tags = /<meta\b[^>]*>/gi;
    let tag;
    while ((tag = tags.exec(html))) {
        const key = /(?:name|property|itemprop)=["']([^"']+)["']/i.exec(tag[0]);
        const value = /content=["']([^"']*)["']/i.exec(tag[0]);
        if (!key || !value) continue;
        const name = key[1].toLowerCase();
        if (!found[name]) found[name] = value[1].trim();
    }
    return found;
}

// The biggest icon the page offers: a touch icon first, then the largest size.
function iconLinks(html) {
    const found = [];
    const tags = /<link\b[^>]*>/gi;
    let tag;
    while ((tag = tags.exec(html))) {
        const rel = /rel=["']([^"']+)["']/i.exec(tag[0]);
        const href = /href=["']([^"']+)["']/i.exec(tag[0]);
        if (!rel || !href) continue;

        const kind = rel[1].toLowerCase();
        if (kind.indexOf('apple-touch-icon') === -1 && kind.indexOf('icon') === -1) continue;

        const size = /sizes=["'](\d+)x\d+["']/i.exec(tag[0]);
        found.push({
            href: href[1].trim(),
            size: size ? Number(size[1]) : 0,
            touch: kind.indexOf('apple-touch-icon') !== -1 ? 1 : 0
        });
    }
    found.sort((a, b) => (b.touch - a.touch) || (b.size - a.size));
    return found;
}

async function readWebsite(target) {
    let page;
    try {
        page = new URL(target);
    } catch (err) {
        throw new Error('That link is not a web address');
    }
    if (page.protocol !== 'https:') throw new Error('The app website must start with https://');
    if (!isPublicHost(page.hostname)) throw new Error('That link is not a public website');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), WEBSITE_TIMEOUT_MS);
    let html = '';
    let address = page.href;

    try {
        const response = await fetch(address, {
            headers: {
                Accept: 'text/html,application/xhtml+xml',
                'User-Agent': 'SwipeDroid (+https://swiipestore.vercel.app)'
            },
            redirect: 'follow',
            signal: controller.signal
        });
        if (!response.ok) throw new Error('That website answered ' + response.status);

        const type = String(response.headers.get('content-type') || '').toLowerCase();
        if (type && type.indexOf('html') === -1) throw new Error('That link is not a web page');

        html = (await response.text()).slice(0, MAX_WEBSITE_BYTES);
        address = response.url || address;
    } catch (err) {
        if (err && err.name === 'AbortError') throw new Error('That website took too long to answer');
        if (err && /^That (website|link)/.test(err.message || '')) throw err;
        throw new Error('That website could not be read');
    } finally {
        clearTimeout(timer);
    }

    const meta = metaTags(html);
    const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
    const title = decodeEntities(meta['og:title'] || meta['twitter:title'] || (titleTag && titleTag[1]) || '')
        .replace(/\s+/g, ' ').trim();
    const host = page.hostname.replace(/^www\./i, '');
    const description = decodeEntities(meta['og:description'] || meta['description'] || meta['twitter:description'] || '')
        .replace(/\s+/g, ' ').trim();
    const author = decodeEntities(meta['og:site_name'] || meta['author'] || meta['application-name'] || '')
        .replace(/\s+/g, ' ').trim() || host;

    let icon = '';
    const absolute = (value) => {
        try {
            const made = new URL(value, address);
            return made.protocol === 'https:' ? made.href : '';
        } catch (err) {
            return '';
        }
    };

    for (const link of iconLinks(html)) {
        icon = absolute(link.href);
        if (icon) break;
    }
    const social = meta['og:image'] || meta['twitter:image'];
    if (!icon && social) icon = absolute(social);
    if (!icon) icon = absolute('/favicon.ico');

    return {
        name: (title || host).slice(0, 60),
        author: author.slice(0, 60),
        description: description.slice(0, 200),
        icon: icon
    };
}

function slug(value) {
    return String(value || 'app')
        // "Lär" and "Tävla" keep their letters, so an id stays readable.
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || 'app';
}

function headers() {
    return {
        Accept: 'application/vnd.github+json',
        Authorization: 'Bearer ' + TOKEN,
        'User-Agent': 'SwipeStore-Submit',
        'X-GitHub-Api-Version': '2022-11-28'
    };
}

async function readFile(file) {
    const response = await fetch(CONTENTS_API + file + '?ref=' + encodeURIComponent(BRANCH), { headers: headers() });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error('GitHub answered ' + response.status + ' while reading ' + file);

    const data = await response.json();
    return { sha: data.sha, text: Buffer.from(data.content || '', 'base64').toString('utf8') };
}

async function saveFile(file, base64, message, sha) {
    const body = { message: message, content: base64, branch: BRANCH };
    if (sha) body.sha = sha;

    const response = await fetch(CONTENTS_API + file, {
        method: 'PUT',
        headers: Object.assign(headers(), { 'Content-Type': 'application/json' }),
        body: JSON.stringify(body)
    });
    if (!response.ok) throw new Error('GitHub answered ' + response.status + ' while saving ' + file);
}

function textBody(raw) {
    if (!raw) return {};
    if (typeof raw === 'object') return raw;
    try {
        return JSON.parse(String(raw));
    } catch (err) {
        return null;
    }
}

// A GitHub link like https://github.com/owner/repo becomes the two names the
// GitHub API needs. Anything else is not a repository link.
function githubRepo(value) {
    let target;
    try {
        target = new URL(String(value || '').trim());
    } catch (err) {
        return null;
    }
    if (target.protocol !== 'https:' || target.hostname.toLowerCase() !== 'github.com') return null;

    const parts = target.pathname.replace(/^\/+|\/+$/g, '').split('/');
    if (parts.length !== 2) return null;
    const owner = parts[0];
    const repo = parts[1].replace(/\.git$/i, '');
    if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) return null;
    return { owner: owner, repo: repo, url: 'https://github.com/' + owner + '/' + repo };
}

async function githubRead(url) {
    const list = {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'SwipeStore-Submit',
        'X-GitHub-Api-Version': '2022-11-28'
    };
    if (TOKEN) list.Authorization = 'Bearer ' + TOKEN;
    const response = await fetch(url, { headers: list });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error('GitHub answered ' + response.status);
    return response.json();
}

function badRequest(message) {
    return Object.assign(new Error(message), { status: 400 });
}

// A GitHub repository submission: the API gives the name, the description and
// the owner's picture.
async function readRepoMeta(value) {
    const parsed = githubRepo(value);
    if (!parsed) throw badRequest('Type a GitHub link like https://github.com/owner/repo');
    const info = await githubRead('https://api.github.com/repos/' + parsed.owner + '/' + parsed.repo);
    if (!info) throw badRequest('That GitHub repository was not found or is private');
    return { parsed: parsed, info: info };
}

function pathIsIgnored(path) {
    return path.split('/').some((part) => !part || part === 'node_modules' || part === '__MACOSX' || part.charAt(0) === '.');
}

function pathIsHosted(path) {
    if (pathIsIgnored(path)) return false;
    const name = path.split('/').pop();
    const dot = name.lastIndexOf('.');
    if (dot <= 0) return false;
    return HOSTED_EXTENSIONS.indexOf(name.slice(dot + 1).toLowerCase()) !== -1;
}

function pathDepth(path) {
    return path.split('/').length;
}

function findIndexEntry(files) {
    const byLower = new Map();
    for (const file of files) {
        if (file && typeof file.path === 'string' && !pathIsIgnored(file.path)) {
            byLower.set(file.path.toLowerCase(), file);
        }
    }
    const preferred = [
        'index.html', 'index.htm', 'dist/index.html', 'dist/index.htm',
        'build/index.html', 'build/index.htm', 'public/index.html', 'site/index.html',
        'www/index.html', 'web/index.html'
    ];
    for (const name of preferred) {
        if (byLower.has(name)) return byLower.get(name);
    }
    const candidates = files.filter((file) => file && typeof file.path === 'string' &&
        !pathIsIgnored(file.path) && /(^|\/)(index|default)\.html?$/i.test(file.path));
    candidates.sort((a, b) => pathDepth(a.path) - pathDepth(b.path) || a.path.localeCompare(b.path));
    return candidates[0] || null;
}

async function readRepoContent(owner, repo, path, branch) {
    const url = 'https://api.github.com/repos/' + owner + '/' + repo + '/contents/' +
        path.split('/').map(encodeURIComponent).join('/') + '?ref=' + encodeURIComponent(branch);
    const file = await githubRead(url);
    if (!file || typeof file.content !== 'string') {
        throw badRequest('Could not read ' + path + ' from the GitHub repository');
    }
    return String(file.content).replace(/\s+/g, '');
}

// A GitHub repository submission builds a web app from the repository code:
// the site files are copied to the SwipeStore site and the app opens from there,
// not from the GitHub page.
async function readRepo(value) {
    const { parsed, info } = await readRepoMeta(value);
    const branch = String(info.default_branch || 'main');
    const tree = await githubRead('https://api.github.com/repos/' + parsed.owner + '/' + parsed.repo +
        '/git/trees/' + encodeURIComponent(branch) + '?recursive=1');
    if (!tree || !Array.isArray(tree.tree)) {
        throw badRequest('That GitHub repository has no readable files');
    }

    const entry = findIndexEntry(tree.tree);
    if (!entry) {
        throw badRequest('That GitHub repository has no index.html page, so SwipeStore cannot build it as an app');
    }

    const baseDir = entry.path.slice(0, entry.path.length - entry.path.split('/').pop().length);
    const files = tree.tree
        .filter((file) => file && file.type === 'blob' && typeof file.path === 'string' &&
            file.path.indexOf(baseDir) === 0 && pathIsHosted(file.path))
        .map((file) => ({
            path: file.path.slice(baseDir.length),
            source: file.path,
            size: Number(file.size) || 0
        }));

    if (files.length > MAX_HOSTED_FILES) {
        throw badRequest('That repository has too many web files to build (max ' + MAX_HOSTED_FILES + ').');
    }
    const total = files.reduce((sum, file) => sum + file.size, 0);
    if (total > MAX_HOSTED_TOTAL_BYTES) {
        throw badRequest('That repository is too large to build as an app (max 8 MB of web files).');
    }

    return {
        name: String(info.name || parsed.repo).slice(0, 60),
        description: String(info.description || '').slice(0, 200),
        icon: String((info.owner && info.owner.avatar_url) || ''),
        url: String(info.html_url || parsed.url),
        branch: branch,
        owner: parsed.owner,
        repo: parsed.repo,
        repoUrl: String(info.html_url || parsed.url),
        entry: entry.path.slice(baseDir.length),
        files: files.map((file) => ({ path: file.path, source: file.source }))
    };
}

// A VS Code project is a GitHub repository with package.json. The file gives
// the display name, the version, the description and maybe the icon.
async function readVscode(value) {
    const { parsed, info } = await readRepoMeta(value);
    const branch = String(info.default_branch || 'main');
    let pkg = null;
    try {
        const file = await githubRead('https://api.github.com/repos/' + parsed.owner + '/' + parsed.repo +
            '/contents/package.json?ref=' + encodeURIComponent(branch));
        if (file && file.content) {
            pkg = JSON.parse(Buffer.from(String(file.content).replace(/\s+/g, ''), 'base64').toString('utf8'));
        }
    } catch (err) {
        pkg = null;
    }
    if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) {
        throw badRequest('That repository has no package.json, so it does not look like a VS Code project');
    }

    let icon = String((info.owner && info.owner.avatar_url) || '');
    if (typeof pkg.icon === 'string' && pkg.icon) {
        const path = pkg.icon.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
        icon = 'https://raw.githubusercontent.com/' + parsed.owner + '/' + parsed.repo + '/' +
            encodeURIComponent(branch) + '/' + path;
    }
    const version = (String(pkg.version || '').match(/\d+\.\d+\.\d+/) || [''])[0];
    const url = String(info.html_url || parsed.url);
    return {
        name: String(pkg.displayName || pkg.name || info.name).slice(0, 60),
        description: String(pkg.description || info.description || '').slice(0, 200),
        version: version,
        icon: icon,
        url: url,
        repo: url
    };
}

module.exports = async function submit(request, response) {
    response.setHeader('Cache-Control', 'no-store');

    if (request.method !== 'POST') {
        response.status(405).json({ ok: false, error: 'Send submissions with POST' });
        return;
    }

    if (!TOKEN) {
        response.status(503).json({
            ok: false,
            error: 'Submissions are not set up yet: add GITHUB_TOKEN to this Vercel project.'
        });
        return;
    }

    const body = textBody(request.body);
    if (!body) {
        response.status(400).json({ ok: false, error: 'This submission is not valid JSON' });
        return;
    }

    // Only a signed-in SwipeStore account can add an app, so every submission
    // has a real person behind it. The session cookie is checked on the server.
    let account = null;
    try {
        account = await auth.currentUser(request);
    } catch (err) {
        account = null;
    }
    if (!account) {
        response.status(401).json({ ok: false, error: 'Log in to your SwipeStore account to submit an app' });
        return;
    }

    const store = body.store === 'swipedroid' ? STORES.swipedroid : STORES.swipe;
    const droid = store === STORES.swipedroid;
    const rawUrl = String(body.url || '').trim();
    // SwipeStore accepts three ways: a website, a GitHub repository and a VS
    // Code project. SwipeDroid is always one website link.
    const source = droid ? 'website' : (body.source === 'github' || body.source === 'vscode' ? body.source : 'website');

    if (!/^https:\/\/[^\s]+$/i.test(rawUrl)) {
        response.status(400).json({ ok: false, error: 'The app needs an https:// link' });
        return;
    }

    let site = { name: '', description: '', icon: '', url: rawUrl, version: '', repo: '' };
    try {
        if (source === 'website') {
            // The website fills in the fields the form leaves empty. For
            // SwipeDroid one link is enough, so a page that cannot be read is
            // refused there.
            try {
                site = Object.assign(site, await readWebsite(rawUrl));
            } catch (err) {
                if (droid) throw err;
            }
        } else if (source === 'github') {
            site = await readRepo(rawUrl);
        } else {
            site = await readVscode(rawUrl);
        }
    } catch (err) {
        response.status(err.status || 400).json({ ok: false, error: (err && err.message) || 'That source could not be read' });
        return;
    }

    const version = (String(body.version || site.version || '1.0.0').match(/\d+\.\d+\.\d+/) || ['1.0.0'])[0];
    const name = (String(body.name || '').trim() || site.name).slice(0, 60);
    // The username is shown as the author of every app the account submits.
    const author = account.username.slice(0, 60);
    const description = (String(body.description || '').trim() || site.description).slice(0, 200);
    const type = droid ? 'Web App' : source === 'vscode' ? 'VS Code Project'
        : (body.type === 'Desktop App' ? 'Desktop App' : 'Web App');

    if (name.length < 2) {
        response.status(400).json({ ok: false, error: 'Give the app a name' });
        return;
    }

    const icon = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(body.icon || ''));
    const iconSource = icon ? '' : String(site.icon || '');
    if (!icon && !droid && !/^https:\/\//i.test(iconSource)) {
        response.status(400).json({ ok: false, error: 'Choose a PNG or JPG icon' });
        return;
    }

    const id = slug(name);
    let iconFile = '';
    if (icon) {
        const iconBytes = Buffer.from(icon[2], 'base64');
        if (!iconBytes.length || iconBytes.length > MAX_ICON_BYTES) {
            response.status(413).json({ ok: false, error: 'That icon is too large; use an image under 768 KB' });
            return;
        }
        iconFile = store.icon + id + '.' + (icon[1] === 'png' ? 'png' : icon[1] === 'webp' ? 'webp' : 'jpg');
    }
    const iconUrl = iconFile
        ? 'https://raw.githubusercontent.com/' + REPO + '/' + BRANCH + '/' + iconFile
        : iconSource;

    try {
        const catalogFile = await readFile(store.catalog);
        // SwipeStore's catalog always exists. SwipeDroid's does not exist until
        // the first app arrives, so that first submission starts it.
        if (!catalogFile && store !== STORES.swipedroid) throw new Error('The catalog is missing from the repository');

        let apps = [];
        try {
            apps = JSON.parse((catalogFile && catalogFile.text) || '');
        } catch (err) {
            apps = [];
        }
        if (!Array.isArray(apps)) apps = [];

        const found = apps.findIndex((app) => app && app.id === id);
        if (found !== -1 && (!apps[found] || apps[found].ownerId !== account.id)) {
            response.status(409).json({ ok: false, error: 'An app with that name is already in the store. Choose another name.' });
            return;
        }

        if (iconFile) {
            const existingIcon = await readFile(iconFile);
            await saveFile(iconFile, icon[2], 'Add the ' + name + ' icon', existingIcon && existingIcon.sha);
        }

        // A GitHub repository app is built from the repository's web files.
        // All files are copied under hosted/<id>/ in one commit, so the site
        // never serves a half-saved app. The files are sandboxed by vercel.json
        // and never run on the same origin as SwipeStore accounts.
        const hostedPaths = [];
        if (source === 'github' && Array.isArray(site.files)) {
            const additions = [];
            for (const file of site.files) {
                const content = await readRepoContent(site.owner, site.repo, file.source, site.branch);
                additions.push({ path: 'hosted/' + id + '/' + file.path, contentBase64: content });
            }
            if (additions.length) {
                await commitChanges({
                    message: 'Add the ' + name + ' app files',
                    adds: additions
                });
            }
            for (const addition of additions) hostedPaths.push(addition.path);
        }
        const appUrl = source === 'github'
            ? SITE_URL + '/hosted/' + id + '/' + String(site.entry || 'index.html').split('/').map(encodeURIComponent).join('/')
            : (site.url || rawUrl);

        const entry = {
            id: id,
            name: name,
            author: author,
            description: description,
            type: type,
            version: version,
            url: appUrl,
            icon: iconUrl,
            ownerId: account.id,
            ownerUsername: account.username,
            source: source
        };
        if (hostedPaths.length) entry.hosted = hostedPaths;
        if (site.repo) entry.repo = site.repoUrl || site.repo;

        if (found === -1) apps.push(entry);
        else apps[found] = Object.assign({}, apps[found], entry);

        await saveFile(
            store.catalog,
            Buffer.from(JSON.stringify(apps, null, 2) + '\n').toString('base64'),
            'Add ' + name + ' from the ' + store.name + ' website',
            catalogFile && catalogFile.sha
        );

        // Write the badge list after the catalog, so an entry only exists for an
        // app the catalog really has. A new app starts unverified, and the badge
        // of an app that is already listed is never changed here.
        const verificationFile = await readFile(store.verification);
        let badges = {};
        if (verificationFile) {
            try {
                badges = JSON.parse(verificationFile.text);
            } catch (err) {
                badges = null;
            }
        }
        if (!badges || typeof badges !== 'object' || Array.isArray(badges)) badges = {};

        for (const app of apps) {
            if (!app || !app.id) continue;
            const known = badges[app.id];
            if (!known || typeof known !== 'object') {
                badges[app.id] = { name: app.name || app.id, verified: false };
            }
        }

        const badgeText = JSON.stringify(badges, null, 2) + '\n';
        if (!verificationFile || badgeText !== verificationFile.text) {
            await saveFile(
                store.verification,
                Buffer.from(badgeText).toString('base64'),
                'Keep the badge list in step with the catalog',
                verificationFile && verificationFile.sha
            );
        }

        // The delete file only lists apps that stay, so the new app goes in it
        // too. A missing SwipeStore delete file means every app stays, so
        // nothing to add there. SwipeDroid starts its file with its first app.
        const keepFile = await readFile(store.keep);
        const freshKeep = '# Apps that stay in ' + store.name + '\n# One app id per line. An empty file removes nothing.\n';
        const keepSource = keepFile ? keepFile.text : (store === STORES.swipedroid ? freshKeep : null);
        if (keepSource !== null) {
            const lines = keepSource.split(/\r?\n/).map((line) => line.trim());
            if (lines.indexOf(id) === -1) {
                const keepText = keepSource.replace(/\s*$/, '\n') + id + '\n';
                await saveFile(
                    store.keep,
                    Buffer.from(keepText).toString('base64'),
                    'Keep ' + name + ' in ' + store.name,
                    keepFile && keepFile.sha
                );
            }
        }

        response.status(200).json({ ok: true, store: store.name, app: entry });
    } catch (err) {
        response.status(502).json({ ok: false, error: (err && err.message) || 'The submission could not be saved' });
    }
};
