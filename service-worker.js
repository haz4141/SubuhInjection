// Cleanup worker. An old version of this app installed a cache-first service
// worker that keeps serving outdated code. This one replaces it, deletes its
// cache and unregisters itself. It must stay deployed so old devices pick it up.
self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((names) => Promise.all(names.map((name) => caches.delete(name))))
            .then(() => self.registration.unregister())
    );
});
