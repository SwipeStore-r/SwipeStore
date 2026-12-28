'use strict';

// Accounts for the SwipeStore site: email and password, kept in the repository
// as data/users.json through the GitHub token the Vercel project already has.
// Passwords are never stored: each user keeps a random salt and a scrypt hash.
// A session is a signed HttpOnly cookie that lasts 30 days.

const crypto = require('crypto');
const { readFile, updateFile, parseJson } = require('./github');

const USERS_FILE = 'data/users.json';
const COOKIE_NAME = 'swipe_session';
const SESSION_DAYS = 30;
const MIN_PASSWORD = 6;
const MAX_PASSWORD = 200;

function secret() {
    return process.env.AUTH_SECRET || process.env.GITHUB_TOKEN || '';
}

function normalizeEmail(value) {
    return String(value || '').trim().toLowerCase();
}

function emailProblem(email) {
    if (!email) return 'Type your email address';
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return 'Type a valid email address';
    return '';
}

function passwordProblem(password) {
    const text = String(password || '');
    if (text.length < MIN_PASSWORD) return 'Use at least ' + MIN_PASSWORD + ' characters for the password';
    if (text.length > MAX_PASSWORD) return 'That password is too long';
    return '';
}

function hashPassword(password, salt) {
    return crypto.scryptSync(String(password), String(salt), 64).toString('hex');
}

function readUsersText(text) {
    const users = parseJson(text || '[]', []);
    if (!Array.isArray(users)) return [];
    return users.filter((user) => user && user.id && user.email && user.salt && user.hash);
}

function publicUser(user) {
    return {
        id: user.id,
        email: user.email,
        createdAt: user.createdAt || ''
    };
}

async function readUsers() {
    const file = await readFile(USERS_FILE);
    return readUsersText(file && file.text);
}

async function createUser(email, password) {
    const clean = normalizeEmail(email);
    const salt = crypto.randomBytes(16).toString('hex');
    const user = {
        id: crypto.randomUUID(),
        email: clean,
        salt: salt,
        hash: hashPassword(password, salt),
        createdAt: new Date().toISOString()
    };

    let duplicate = false;
    await updateFile(USERS_FILE, 'Create the SwipeStore account ' + clean, (text) => {
        const users = readUsersText(text);
        if (users.some((existing) => normalizeEmail(existing.email) === clean)) {
            duplicate = true;
            return null;
        }
        users.push(user);
        return JSON.stringify(users, null, 2) + '\n';
    });

    if (duplicate) {
        throw Object.assign(new Error('An account with this email already exists. Log in instead.'), { status: 409 });
    }
    return publicUser(user);
}

function sameHash(a, b) {
    const left = Buffer.from(String(a || ''), 'hex');
    const right = Buffer.from(String(b || ''), 'hex');
    if (!left.length || left.length !== right.length) return false;
    return crypto.timingSafeEqual(left, right);
}

// Returns the user when the email and password match, otherwise null.
async function checkLogin(email, password) {
    const clean = normalizeEmail(email);
    const users = await readUsers();
    const user = users.find((entry) => normalizeEmail(entry.email) === clean);
    if (!user) {
        // Do the same work for an unknown email, so the answer time gives no hint.
        hashPassword(password, 'not-a-real-salt');
        return null;
    }
    if (!sameHash(hashPassword(password, user.salt), user.hash)) return null;
    return publicUser(user);
}

function sign(value) {
    return crypto.createHmac('sha256', secret()).update(value).digest('base64url');
}

function createSessionToken(user) {
    const payload = Buffer.from(JSON.stringify({
        uid: user.id,
        exp: Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000
    })).toString('base64url');
    return payload + '.' + sign(payload);
}

function readCookie(request, name) {
    const header = String((request && request.headers && request.headers.cookie) || '');
    for (const part of header.split(';')) {
        const eq = part.indexOf('=');
        if (eq === -1) continue;
        if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
    }
    return '';
}

function sessionUserId(request) {
    if (!secret()) return '';
    const token = readCookie(request, COOKIE_NAME);
    const dot = token.lastIndexOf('.');
    if (dot <= 0) return '';

    const payload = token.slice(0, dot);
    const given = token.slice(dot + 1);
    const expected = sign(payload);
    if (given.length !== expected.length) return '';
    if (!crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected))) return '';

    const data = parseJson(Buffer.from(payload, 'base64url').toString('utf8'), null);
    if (!data || !data.uid || typeof data.exp !== 'number' || data.exp < Date.now()) return '';
    return String(data.uid);
}

function cookieSuffix(maxAge) {
    const secure = process.env.VERCEL || process.env.NODE_ENV === 'production';
    return '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + maxAge + (secure ? '; Secure' : '');
}

function sessionCookie(token) {
    return COOKIE_NAME + '=' + token + cookieSuffix(SESSION_DAYS * 24 * 60 * 60);
}

function clearCookie() {
    return COOKIE_NAME + '=' + cookieSuffix(0);
}

async function currentUser(request) {
    const uid = sessionUserId(request);
    if (!uid) return null;
    const users = await readUsers();
    const found = users.find((user) => user.id === uid);
    return found ? publicUser(found) : null;
}

module.exports = {
    COOKIE_NAME: COOKIE_NAME,
    normalizeEmail: normalizeEmail,
    emailProblem: emailProblem,
    passwordProblem: passwordProblem,
    hashPassword: hashPassword,
    readUsersText: readUsersText,
    readUsers: readUsers,
    createUser: createUser,
    checkLogin: checkLogin,
    createSessionToken: createSessionToken,
    sessionCookie: sessionCookie,
    clearCookie: clearCookie,
    sessionUserId: sessionUserId,
    currentUser: currentUser
};
