/* PEBC Plan offline shell.
 * App files: network first, cached copy when offline. The plan and progress are kept by the
 * app itself in IndexedDB, so this worker never sees private data. */
const SHELL = "pebcplan-shell-v2";
const FILES = ["./", "index.html", "styles.css", "manifest.webmanifest", "icon-192.png",
  "js/app.js", "js/screens.js", "js/data.js", "js/remote.js", "js/store.js",
  "exam-dates.json", "js/model.js", "js/edits.js", "js/tree.js", "js/planner.js", "js/badges.js", "js/notes.js", "js/util.js"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(SHELL).then(cache => cache.addAll(FILES)).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith("pebcplan-shell-") && k !== SHELL).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  const scope = new URL(self.registration.scope);
  if (request.method !== "GET" || url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(SHELL);
    const key = url.origin + url.pathname;
    try {
      const response = await fetch(request, { cache: "no-cache" });
      if (response.ok) cache.put(key, response.clone());
      return response;
    } catch (error) {
      return (await cache.match(key)) || (await cache.match(scope.href)) || Response.error();
    }
  })());
});
