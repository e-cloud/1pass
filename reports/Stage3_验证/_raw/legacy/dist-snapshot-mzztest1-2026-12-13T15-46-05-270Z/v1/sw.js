/* OnePass v1 Service Worker（scope /v1/，版本化缓存空间）。
 *
 * 缓存命名：onepass-v1-<BUILD_ID>。升级时 install 只写新命名空间，
 * activate 不删除任何旧缓存 —— 正在被其它标签页使用的版本不会被误删。
 * 旧版本缓存由设置页在用户确认后按版本命名空间清理（CacheStorage 同源可见）。
 *
 * 预缓存清单与构建号在构建时由 vite.config.ts 注入，运行时不做网络枚举。
 */
const CACHE_NAME = "onepass-v1-mxlywmgn";
const BUILD_ID = "mxlywmgn";
const PRECACHE = [
  "./assets/index-DpuOa4yr.js",
  "./assets/index-pI8SRULY.css",
  "./assets/no-simd-ByNQZFmN.wasm",
  "./assets/simd-D3K7xn2B.wasm",
  "./assets/worker-BZJBIE99.js",
  "./favicon.ico",
  "./icons/icon-192.png",
  "./icons/icon-310.png",
  "./icons/icon-512.png",
  "./index.html",
  "./manifest.webmanifest"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await cache.addAll(PRECACHE);
    })(),
  );
});

self.addEventListener("activate", (event) => {
  // 不删除旧版本缓存：升级期间旧标签页仍可能依赖它们。
  event.waitUntil(self.clients.claim());
});

function isSameOrigin(url) {
  return url.origin === self.location.origin;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (!isSameOrigin(url)) return;

  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          return await fetch(request);
        } catch {
          const cache = await caches.open(CACHE_NAME);
          const hit = await cache.match("./index.html");
          return hit || Response.error();
        }
      })(),
    );
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const hit = await cache.match(request);
      if (hit) return hit;
      try {
        const response = await fetch(request);
        if (response.ok && response.type === "basic") {
          cache.put(request, response.clone());
        }
        return response;
      } catch {
        return Response.error();
      }
    })(),
  );
});

self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type === "v1:skip-waiting") {
    self.skipWaiting();
  }
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "v1:ping") {
    event.source?.postMessage({ type: "v1:pong", buildId: BUILD_ID, cacheName: CACHE_NAME });
  }
});
