'use strict';

// Signs the visitor out by clearing the session cookie.

const auth = require('../../lib/auth');

module.exports = async function logout(request, response) {
    response.setHeader('Cache-Control', 'no-store');

    if (request.method !== 'POST') {
        response.status(405).json({ ok: false, error: 'Send logouts with POST' });
        return;
    }

    response.setHeader('Set-Cookie', auth.clearCookie());
    response.status(200).json({ ok: true });
};
