'use strict';

// SwipeStore installs as an app through the browser. This worker only makes
// the site installable: it passes every request to the network so the catalog,
// delete and change files are never stale.
self.addEventListener('install', () => {
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
    if (event.request.method !== 'GET') return;
    if (new URL(event.request.url).origin !== self.location.origin) return;
    event.respondWith(fetch(event.request));
});
