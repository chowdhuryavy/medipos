// Offline shell. Caches the app's own files so the app can open without a connection.
// Business data is never cached here: it lives in Firestore, and API calls are never stored.
const VERSION = "medipos-shell-v2";

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(["/", "/index.html"]).catch(() => {})));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  const appFile = e.request.mode === "navigate" || url.pathname === "/" || /\.(js|css|png|svg|jpg|webp|ico|html)$/.test(url.pathname);
  // Network first, so updates arrive as soon as they are deployed. The saved copy is used only when offline.
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok && appFile) caches.open(VERSION).then((c) => c.put(e.request, res.clone()));
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match("/index.html"))),
  );
});
