/* global caches, self */
const CACHE_PREFIX = "neverland-erp-offline-";
// Increment when changing the offline page so installed clients fetch the new copy.
const CACHE_NAME = CACHE_PREFIX + "v1";
const OFFLINE_PAGE = "/pwa/offline.html";

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.add(new Request(OFFLINE_PAGE, { cache: "reload", credentials: "omit" }));
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const obsoleteCaches = (await caches.keys()).filter(
      (name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME,
    );
    await Promise.all(obsoleteCaches.map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || request.mode !== "navigate") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  // ERP pages remain network-only. The cache contains just the public offline notice.
  event.respondWith(fetch(request, { cache: "no-store" }).catch(async () => (
    (await caches.match(OFFLINE_PAGE, { cacheName: CACHE_NAME })) ?? Response.error()
  )));
});
