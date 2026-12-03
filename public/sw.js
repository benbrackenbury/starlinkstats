const CACHE = "starlink-stats-v2";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim())
      .catch(() => {}),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === "/sw.js") return;

  event.respondWith(networkFirst(event));
});

function isCacheable(request, response) {
  if (!response.ok) return false;
  if (new URL(request.url).pathname.startsWith("/api/")) return false;
  const control = response.headers.get("Cache-Control") || "";
  if (/\bno-store\b/i.test(control) || /\bprivate\b/i.test(control)) return false;
  return true;
}

async function networkFirst(event) {
  const request = event.request;
  try {
    const response = await fetch(request);
    if (isCacheable(request, response)) {
      const copy = response.clone();
      event.waitUntil(
        caches
          .open(CACHE)
          .then((cache) => cache.put(request, copy))
          .catch(() => {}),
      );
    }
    return response;
  } catch (error) {
    try {
      const cache = await caches.open(CACHE);
      const cached = await cache.match(request);
      if (cached) return cached;
      if (request.mode === "navigate") {
        const home = await cache.match("/");
        if (home) return home;
      }
    } catch {
      /* cache unavailable */
    }
    throw error;
  }
}
