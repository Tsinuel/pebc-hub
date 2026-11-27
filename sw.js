/* The first hub has been retired. Devices that installed its offline shell pick up this
 * version, which deletes the old cached pages and removes itself. PEBC Plan has its own
 * worker under plan/ and is not affected. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    await caches.delete("pebc-shell-v1");
    await self.registration.unregister();
  })());
});
