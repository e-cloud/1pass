/**
 * 统一入口 Service Worker 模板。
 *
 * 规则（T05）：
 *   - 只预缓存入口自身的静态文件，不代理 /v0、/v1 下的任何请求（子应用各自有 SW）；
 *   - 升级时只清理“上一个入口缓存”，且只在 activate 中删除名字以 onepass-root- 开头、
 *     且不是当前 BUILD_ID 的缓存；v0/v1 的缓存永远不在这里删除；
 *   - 不调用 skipWaiting：更新由页面显式确认后触发。
 */
const BUILD_ID = "{{BUILD_ID}}";
const CACHE_NAME = "onepass-root-" + BUILD_ID;
const PRECACHE = {{PRECACHE}};

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await cache.addAll(PRECACHE);
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      const stale = names.filter((name) => name.startsWith("onepass-root-") && name !== CACHE_NAME);
      await Promise.all(stale.map((name) => caches.delete(name)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // 子应用完全交给各自的 SW；入口 SW 不拦截。
  if (url.pathname.startsWith("/v0/") || url.pathname.startsWith("/v1/")) return;

  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          if (response.ok) return response;
        } catch {
          /* 离线走缓存 */
        }
        const cache = await caches.open(CACHE_NAME);
        // 旧书签的 /pwa.html 是纯重定向页，离线时也返回它，避免落到根壳。
        const fallback = url.pathname.endsWith("/pwa.html") ? "./pwa.html" : "./index.html";
        return (await cache.match(fallback)) || Response.error();
      })(),
    );
    return;
  }

  if (url.pathname === "/" || url.pathname.endsWith(".html") || url.pathname === "/sw.js") {
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok) await cache.put(request, response.clone());
      return response;
    })(),
  );
});

self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type === "root:skip-waiting") {
    self.skipWaiting();
    return;
  }
  if (data.type === "root:delete-caches") {
    const names = Array.isArray(data.names) ? data.names : [];
    event.waitUntil(
      (async () => {
        const removed = [];
        for (const name of names) {
          if (typeof name !== "string" || name === CACHE_NAME) continue;
          if (!name.startsWith("onepass-root-")) continue;
          if (await caches.delete(name)) removed.push(name);
        }
        event.source?.postMessage({ type: "root:caches-deleted", removed });
      })(),
    );
    return;
  }
  if (data.type === "root:ping") {
    event.source?.postMessage({ type: "root:pong", buildId: BUILD_ID });
  }
});
