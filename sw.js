/* Offline shell for the PEBC web hub.
 * Network first, so a published update is used as soon as the device is online;
 * the cached copy is used only when the network is unavailable.
 * Private study content is never handled here (see web/shim.js). */
const SHELL = "pebc-shell-v1";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin ||
      !url.pathname.startsWith(new URL(self.registration.scope).pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(SHELL);
    const key = url.origin + url.pathname;              // ignore ?profile=… when caching pages
    try {
      const response = await fetch(request);
      if (response.ok) cache.put(key, response.clone());
      return response;
    } catch (error) {
      const cached = await cache.match(key);
      if (cached) return cached;
      throw error;
    }
  })());
});
