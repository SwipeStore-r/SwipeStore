'use strict';

// Reads a JSON body from a Vercel function request. Vercel already parses
// application/json, but a raw string or Buffer can arrive too.
function readBody(request) {
    const raw = request && request.body;
    if (raw === null || raw === undefined || raw === '') return {};
    if (typeof raw === 'object' && !Buffer.isBuffer(raw)) return raw;
    try {
        const value = JSON.parse(Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw));
        return value && typeof value === 'object' ? value : null;
    } catch (err) {
        return null;
    }
}

module.exports = { readBody: readBody };
