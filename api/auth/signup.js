'use strict';

// Creates a SwipeStore account from a username, an email and a password and
// signs the visitor in right away. Account data goes to the private data repo.

const auth = require('../../lib/auth');
const { readBody } = require('../../lib/http');

module.exports = async function signup(request, response) {
    response.setHeader('Cache-Control', 'no-store');

    if (request.method !== 'POST') {
        response.status(405).json({ ok: false, error: 'Send sign-ups with POST' });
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
        response.status(400).json({ ok: false, error: 'This sign-up is not valid JSON' });
        return;
    }

    const username = auth.normalizeUsername(body.username);
    const usernameError = auth.usernameProblem(username);
    if (usernameError) {
        response.status(400).json({ ok: false, error: usernameError });
        return;
    }
    const email = auth.normalizeEmail(body.email);
    const emailError = auth.emailProblem(email);
    if (emailError) {
        response.status(400).json({ ok: false, error: emailError });
        return;
    }
    const passwordError = auth.passwordProblem(body.password);
    if (passwordError) {
        response.status(400).json({ ok: false, error: passwordError });
        return;
    }

    try {
        const user = await auth.createUser(username, email, body.password);
        response.setHeader('Set-Cookie', auth.sessionCookie(auth.createSessionToken(user)));
        response.status(200).json({ ok: true, user: user });
    } catch (err) {
        response.status(err.status || 502).json({ ok: false, error: (err && err.message) || 'The account could not be created' });
    }
};
