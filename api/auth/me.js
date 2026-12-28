'use strict';

// Tells the site who is signed in. The answer is null when no one is.

const auth = require('../../lib/auth');

module.exports = async function me(request, response) {
    response.setHeader('Cache-Control', 'no-store');

    if (request.method !== 'GET') {
        response.status(405).json({ ok: false, error: 'Read the account with GET' });
        return;
    }

    try {
        const user = await auth.currentUser(request);
        response.status(200).json({ ok: true, user: user });
    } catch (err) {
        response.status(502).json({ ok: false, error: 'The account could not be read right now', user: null });
    }
};
