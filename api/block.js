'use strict';

// Blocks the encrypted data files from being served on the site. They are also
// encrypted, so even the copy in the GitHub repo is not readable.

module.exports = function block(request, response) {
    response.setHeader('Cache-Control', 'no-store');
    response.status(404).json({ ok: false, error: 'Not found' });
};
