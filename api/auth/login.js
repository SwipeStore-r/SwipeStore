'use strict';

// Signs a visitor in with the email and password of an existing account.

const auth = require('../../lib/auth');
const { readBody } = require('../../lib/http');

module.exports = async function login(request, response) {
    response.setHeader('Cache-Control', 'no-store');

    if (request.method !== 'POST') {
        response.status(405).json({ ok: false, error: 'Send logins with POST' });
        return;
    }
    if (!process.env.GITHUB_TOKEN) {
        response.status(503).json({
            ok: false,
            error: 'Accounts are not set up yet: add GITHUB_TOKEN to this Vercel project.'
        });
        return;
    }

    const body = readBody(request);
    if (!body) {
        response.status(400).json({ ok: false, error: 'This login is not valid JSON' });
        return;
    }

    const email = auth.normalizeEmail(body.email);
    const emailError = auth.emailProblem(email);
    if (emailError) {
        response.status(400).json({ ok: false, error: emailError });
        return;
    }
    if (!body.password) {
        response.status(400).json({ ok: false, error: 'Type your password' });
        return;
    }

    try {
        const user = await auth.checkLogin(email, body.password);
        if (!user) {
            response.status(401).json({ ok: false, error: 'That email and password do not match an account' });
            return;
        }
        response.setHeader('Set-Cookie', auth.sessionCookie(auth.createSessionToken(user)));
        response.status(200).json({ ok: true, user: user });
    } catch (err) {
        response.status(502).json({ ok: false, error: (err && err.message) || 'The login could not be checked' });
    }
};
