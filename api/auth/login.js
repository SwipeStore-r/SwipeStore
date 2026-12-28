'use strict';

// Signs a visitor in with the username or the email and the password of an
// existing account.

const auth = require('../../lib/auth');
const { readBody } = require('../../lib/http');

module.exports = async function login(request, response) {
    response.setHeader('Cache-Control', 'no-store');

    if (request.method !== 'POST') {
        response.status(405).json({ ok: false, error: 'Send logins with POST' });
        return;
    }
    if (!auth.dataReady()) {
        response.status(503).json({
            ok: false,
            error: 'Accounts are not set up yet: create the private data repo and set GITHUB_DATA_TOKEN in this Vercel project.'
        });
        return;
    }

    const body = readBody(request);
    if (!body) {
        response.status(400).json({ ok: false, error: 'This login is not valid JSON' });
        return;
    }

    const identifier = String(body.identifier || body.username || body.email || '').trim();
    if (!identifier) {
        response.status(400).json({ ok: false, error: 'Type your username or email' });
        return;
    }
    if (!body.password) {
        response.status(400).json({ ok: false, error: 'Type your password' });
        return;
    }

    try {
        const user = await auth.checkLogin(identifier, body.password);
        if (!user) {
            response.status(401).json({ ok: false, error: 'That username or email and password do not match an account' });
            return;
        }
        response.setHeader('Set-Cookie', auth.sessionCookie(auth.createSessionToken(user)));
        response.status(200).json({ ok: true, user: user });
    } catch (err) {
        response.status(502).json({ ok: false, error: (err && err.message) || 'The login could not be checked' });
    }
};
