/* VEEKORA service worker
 * Caches only the public app shell and safe static assets.
 * Never cache authenticated pages, account pages, user data, payment
 * responses, social API responses, or Firebase requests.
 */
"use strict";

// Bump this value whenever the public cache contents or caching rules change.
// The activate handler removes older VEEKORA caches automatically.
const CACHE_VERSION = "veekora-static-v2";

const APP_SHELL = [
  "./",
  "./index.html",
  "./style.css",
  "./manifest.json",
  "./assets/icons/icon-192.png",
  "./assets/icons/icon-512.png",
  "./assets/icons/favicon.png",
  "./assets/favicon.png",
  "./assets/social/tiktok.svg",
  "./assets/social/instagram.svg",
  "./assets/social/facebook.svg",
  "./assets/social/youtube.svg",
  "./assets/social/x.svg",
  "./assets/social/whatsapp.svg",
  "./assets/social/linkedin.svg",
  "./assets/social/threads.svg",
  "./assets/social/pinterest.svg"
];

// These pages must always be requested from the network and must never be
// added to Cache Storage. Matching is case-insensitive and ignores queries.
const PRIVATE_PAGE_PATTERN = /\/(?:signup|register|login|dashboard|create|calendar|wallet|accounts|settings|profile|billing|checkout|history|notifications)(?:\.html)?\/?$/i;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.startsWith("veekora-") && key !== CACHE_VERSION)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

function isSensitiveRequest(request, url) {
  const path = url.pathname;

  return request.method !== "GET" ||
    request.headers.has("authorization") ||
    request.cache === "no-store" ||
    url.origin !== self.location.origin ||
    PRIVATE_PAGE_PATTERN.test(path) ||
    /\/(?:api|auth|oauth|webhooks?)(?:\/|$)/i.test(path) ||
    /(?:firebase|googleapis|paystack|identitytoolkit|securetoken|firestore|cloudfunctions)/i.test(url.href) ||
    /\/(?:firebase|accounts|dashboard|wallet|billing|auth)[^/]*\.js$/i.test(path);
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  let url;

  try {
    url = new URL(request.url);
  } catch (_) {
    return;
  }

  // Do not intercept or cache sensitive, authenticated, or third-party traffic.
  if (isSensitiveRequest(request, url)) return;

  // Navigation is network-first and is never written to Cache Storage.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(async () => {
        const cache = await caches.open(CACHE_VERSION);
        return (await cache.match("./index.html")) ||
          new Response("VEEKORA is offline. Please reconnect and try again.", {
            status: 503,
            headers: { "Content-Type": "text/plain; charset=utf-8" }
          });
      })
    );
    return;
  }

  // Cache only safe public styles, images, icons, and fonts.
  // JavaScript is deliberately network-only so account/auth logic is not stale.
  const allowedStaticAsset = /\.(?:css|png|svg|webp|jpe?g|gif|ico|woff2?)$/i.test(url.pathname) ||
    /\/manifest\.json$/i.test(url.pathname);

  if (!allowedStaticAsset) return;

  event.respondWith(
    caches.match(request).then(async (cached) => {
      if (cached) return cached;

      try {
        const response = await fetch(request);
        if (response.ok && response.type === "basic") {
          const cache = await caches.open(CACHE_VERSION);
          await cache.put(request, response.clone());
        }
        return response;
      } catch (_) {
        return new Response("This resource is unavailable offline.", {
          status: 503,
          headers: { "Content-Type": "text/plain; charset=utf-8" }
        });
      }
    })
  );
});
