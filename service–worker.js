/* VEEKORA Service Worker */
'use strict';

const CACHE_NAME = 'veekora-public-v1';

const FILES_TO_CACHE = [
  './',
  './index.html',
  './style.css',
  './manifest.json'
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);

    for (const file of FILES_TO_CACHE) {
      try {
        const response = await fetch(file, { cache: 'reload' });
        if (response.ok && response.type === 'basic') {
          await cache.put(file, response);
        }
      } catch (error) {
        // Retry missing files during a later visit.
      }
    }

    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();

    await Promise.all(
      keys
        .filter(key =>
          key.startsWith('veekora-public-') &&
          key !== CACHE_NAME
        )
        .map(key => caches.delete(key))
    );

    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;

  if (request.method !== 'GET') return;
  if (request.headers.has('authorization')) return;
  if (request.cache === 'no-store') return;

  const url = new URL(request.url);

  if (url.origin !== self.location.origin) return;

  const path = url.pathname.toLowerCase();

  if (
    path.includes('/api/') ||
    path.includes('/__/auth/') ||
    path.includes('/identitytoolkit/') ||
    path.includes('/securetoken/') ||
    path.includes('/functions/') ||
    path.includes('/paystack')
  ) return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        return await fetch(request);
      } catch (error) {
        const cache = await caches.open(CACHE_NAME);

        return await cache.match('./index.html') ||
          new Response(
            'You are offline. Please reconnect to continue.',
            {
              status: 503,
              headers: {
                'Content-Type': 'text/plain; charset=utf-8'
              }
            }
          );
      }
    })());

    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request);

    if (cached) return cached;

    const response = await fetch(request);

    if (response.ok && response.type === 'basic') {
      await cache.put(request, response.clone());
    }

    return response;
  })());
});
