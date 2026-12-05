const CACHE = "reborn-v1"; // bump on every release

// Every site that serves your files. Add your R2 custom domain here later.
const ASSET_HOSTS = [
  "https://pub-7c0681a5854f4b12a0d773a3c0ad8f17.r2.dev",
  // "https://assets.yourgame.com",
];

const HEAVY = /\.(glb|gltf|png|jpe?g|webp|svg|mp3|ogg|wav|woff2?)$/i;

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["/", "/index.html"])));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || req.headers.has("range")) return;

  const url = new URL(req.url);
  const isR2 = ASSET_HOSTS.includes(url.origin);
  const isOwn = url.origin === location.origin;
  if (!isR2 && !isOwn) return; // Railway, database, etc. are left alone
  if (isOwn && url.pathname.startsWith("/api")) return;

  if (isR2 || HEAVY.test(url.pathname)) {
    // Models, animations, images, icons: cache first
    e.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(CACHE).then((c) => c.put(req, copy));
            }
            return res;
          })
      )
    );
  } else {
    // Your code (html, js, css): show cached copy now, refresh in background
    e.respondWith(
      caches.open(CACHE).then((c) =>
        c.match(req).then((hit) => {
          const net = fetch(req).then((res) => {
            if (res.ok) c.put(req, res.clone());
            return res;
          });
          return hit || net;
        })
      )
    );
  }
});