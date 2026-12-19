/*
 * VEEKORA PRODUCTION SERVICE WORKER
 *
 * Public offline shell only.
 *
 * IMPORTANT:
 * - Never cache authenticated or account-specific pages.
 * - Never cache Firebase, payment, API or backend responses.
 * - Never use the public landing page as a fallback for private routes.
 */

"use strict";

const CACHE_PREFIX = "veekora-";
const CACHE_NAME = "veekora-public-v3";

const APP_SHELL = [
  "./",
  "./index.html",
  "./style.css",
  "./app.js",
  "./manifest.json",
  "./assets/veekora-logo.png"
];

const PRIVATE_PAGE_PATTERN =
  /\/(login|dashboard|create|calendar|wallet|settings)(?:\.html)?\/?$/i;

const PRIVATE_PATH_PATTERN =
  /\/(account|admin|user|users|private|auth|api|functions|cloudfunctions|payments|paystack|r2)(?:\/|$)/i;

const BACKEND_HOST_PATTERN =
  /firebase|googleapis|identitytoolkit|securetoken|firestore|cloudfunctions|paystack/i;

// Only explicitly approved public files are eligible for runtime caching.
function isPublicStaticAsset(url) {
  const path = url.pathname.toLowerCase();

  return (
    /\.(?:css|js|png|jpg|jpeg|webp|svg|ico|woff2?)$/i.test(path) ||
    /\/manifest\.json$/i.test(path)
  );
}

// Requests that must bypass this service worker's cache.
function mustBypassCache(request, url) {
  if (request.method !== "GET") return true;

  if (request.headers.has("authorization")) return true;

  if (request.cache === "no-store") return true;

  if (url.origin !== self.location.origin) return true;

  if (BACKEND_HOST_PATTERN.test(url.hostname)) return true;

  if (PRIVATE_PAGE_PATTERN.test(url.pathname)) return true;

  if (PRIVATE_PATH_PATTERN.test(url.pathname)) return true;

  return false;
}

// Install: cache available public shell files individually.
// A missing optional file must not break installation.
self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);

    await Promise.all(
      APP_SHELL.map(async (path) => {
        try {
          const response = await fetch(path, {
            cache: "reload"
          });

          if (response.ok && response.type === "basic") {
            await cache.put(path, response);
          }
        } catch (error) {
          // Retry naturally when the resource is requested online.
        }
      })
    );

    await self.skipWaiting();
  })());
});

// Activate: delete only older VEEKORA-owned caches.
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();

    await Promise.all(
      keys
        .filter((key) =>
          key.startsWith(CACHE_PREFIX) &&
          key !== CACHE_NAME
        )
        .map((key) => caches.delete(key))
    );

    await self.clients.claim();
  })());
});

// Navigation handling.
self.addEventListener("fetch", (event) => {
  const request = event.request;
  let url;

  try {
    url = new URL(request.url);
  } catch (error) {
    return;
  }

  if (mustBypassCache(request, url)) return;

  // Never intercept non-navigation requests unless they are approved assets.
  if (request.mode === "navigate") {

    // Only the public homepage may use an offline fallback.
    const isPublicHomepage =
      url.pathname === "/" ||
      url.pathname.endsWith("/index.html");

    event.respondWith((async () => {
      try {
        return await fetch(request);
      } catch (error) {
        if (!isPublicHomepage) {
          return new Response(
            "This page requires an internet connection.",
            {
              status: 503,
              headers: {
                "Content-Type": "text/plain; charset=utf-8",
                "Cache-Control": "no-store"
              }
            }
          );
        }

        const cache = await caches.open(CACHE_NAME);

        const cachedPage = await cache.match("./index.html");

        if (cachedPage) return cachedPage;

        return new Response(
          "VEEKORA is offline. Please reconnect and try again.",
          {
            status: 503,
            headers: {
              "Content-Type": "text/plain; charset=utf-8",
              "Cache-Control": "no-store"
            }
          }
        );
      }
    })());

    return;
  }

  // Cache only approved public static assets.
  if (!isPublicStaticAsset(url)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);

    const cachedResponse = await cache.match(request);

    if (cachedResponse) return cachedResponse;

    try {
      const response = await fetch(request);

      if (
        response.ok &&
        response.type === "basic" &&
        !response.headers.has("Set-Cookie")
      ) {
        await cache.put(request, response.clone());
      }

      return response;
    } catch (error) {
      return new Response(
        "This resource is unavailable offline.",
        {
          status: 503,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "no-store"
          }
        }
      );
    }
  })());
});
