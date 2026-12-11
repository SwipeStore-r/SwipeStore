'use strict';

// Tells SwipeDroid if a website lets another page show it in a frame. A site
// with X-Frame-Options or a frame-ancestors rule refuses, and its frame stays
// empty, so SwipeDroid opens that app on its own page instead.

const TIMEOUT_MS = 6000;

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

// The reply says why the site stays out of the frame, or an empty string when
// it gives no rule at all.
function refuseReason(headers) {
    const xfo = String(headers.get('x-frame-options') || '').toLowerCase();
    if (xfo.indexOf('deny') !== -1) return 'The website blocks other pages from showing it.';
    if (xfo.indexOf('sameorigin') !== -1) return 'The website lets only its own pages show it.';
    if (xfo.indexOf('allow-from') !== -1) return 'The website limits which pages may show it.';

    const csp = String(headers.get('content-security-policy') || '').toLowerCase();
    const rule = /frame-ancestors([^;]*)/.exec(csp);
    if (rule) {
        const sources = rule[1].trim().split(/\s+/).filter(Boolean);
        if (sources.indexOf('*') === -1) return 'The website lets only its own pages show it.';
    }
    return '';
}

module.exports = async function frame(request, response) {
    response.setHeader('Cache-Control', 'no-store');

    if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.status(405).json({ ok: false, error: 'Ask for a frame check with GET' });
        return;
    }

    let target = '';
    try {
        target = new URL(request.url, 'https://swiipestore.vercel.app').searchParams.get('url') || '';
    } catch (err) {
        target = '';
    }

    let page;
    try {
        page = new URL(target);
    } catch (err) {
        response.status(400).json({ ok: false, error: 'That link is not a web address' });
        return;
    }
    if (page.protocol !== 'https:') {
        response.status(400).json({ ok: false, error: 'The app website must start with https://' });
        return;
    }
    if (!isPublicHost(page.hostname)) {
        response.status(400).json({ ok: false, error: 'That link is not a public website' });
        return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

    try {
        const answer = await fetch(page.href, {
            method: 'HEAD',
            redirect: 'follow',
            headers: { 'User-Agent': 'SwipeDroid (+https://swiipestore.vercel.app)' },
            signal: controller.signal
        });

        // A site that refuses HEAD leaves the answer open; the page then tries
        // the frame and falls back on its own timer.
        if (!answer.ok) {
            response.status(200).json({ ok: true, allowed: null, reason: '' });
            return;
        }

        const reason = refuseReason(answer.headers);
        response.status(200).json({ ok: true, allowed: !reason, reason: reason });
    } catch (err) {
        response.status(200).json({ ok: true, allowed: null, reason: '' });
    } finally {
        clearTimeout(timer);
    }
};
