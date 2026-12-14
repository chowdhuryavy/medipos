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
  const isPage = e.request.mode === "navigate" || url.pathname === "/" || /\.html$/.test(url.pathname);
  const isAsset = /\.(js|css|png|svg|jpg|webp|ico)$/.test(url.pathname);
  if (!isPage && !isAsset) return;

  // Pages: network first, so the page always points at the files of the newest release. The saved copy is used only when offline.
  if (isPage) {
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          if (res.ok) caches.open(VERSION).then((c) => c.put(e.request, res.clone()));
          return res;
        })
        .catch(() => caches.match(e.request).then((r) => r || caches.match("/index.html"))),
    );
    return;
  }

  // Scripts, styles and images: answer from the saved copy at once (fast repeat loads), and refresh it in the background.
  // A new release is picked up on the next load after it is deployed.
  e.respondWith(
    caches.open(VERSION).then((cache) =>
      cache.match(e.request).then((cached) => {
        const refresh = fetch(e.request)
          .then((res) => {
            if (res.ok) cache.put(e.request, res.clone());
            return res;
          })
          .catch(() => cached);
        return cached || refresh;
      }),
    ),
  );
});
